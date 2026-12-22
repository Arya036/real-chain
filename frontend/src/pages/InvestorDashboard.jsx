import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ethers } from "ethers";
import { useAuth } from "../context/AuthContext";
import { useWeb3 } from "../context/Web3Context";
import { useUGF } from "../context/UGFContext";
import { useToast } from "../components/Toast";
import Icon from "../components/Icon";
import UGFBadge from "../components/UGFBadge";
import CostBanner from "../components/CostBanner";
import ConnectGate from "../components/ConnectGate";
import AgentSuggestions from "../components/AgentSuggestions";
import { FractionalOwnershipBar } from "../components/ScreenPrimitives";
import { RENTAL_DISTRIBUTION_ABI, MARKETPLACE_ABI, BACKEND_URL } from "../config/contracts";
import PortfolioChart from "../components/PortfolioChart";
import EpochCountdown from "../components/EpochCountdown";
import OnboardingChecklist from "../components/OnboardingChecklist";

// ─────────────────────────────────────────────────────────────────────────────
// InvestorDashboard — the demo centerpiece.
// Hero: total pending rent across all holdings.
// Body: per-property cards with "Claim" actions (UGF-wrapped).
// Sidebar: cost banner + recent epochs + quick links.
// ─────────────────────────────────────────────────────────────────────────────

export default function InvestorDashboard() {
  const { user: authUser, isAuthenticated } = useAuth();
  const { account, connect, isSandbox, roleHint, getReadFactory, getReadPropertyContracts, fmtUsdc, fmtProp, fmtAddr, refreshUsdcBalance } = useWeb3();
  const { ugfExecute, ugfApprove, logTx } = useUGF();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [claimingId, setClaimingId] = useState(null);
  const [claimReceipt, setClaimReceipt] = useState(null); // { amount, propertyName, gasMethod, txHash, time }
  const [portfolioEpochs, setPortfolioEpochs] = useState([]);
  const [walletStats, setWalletStats] = useState(null);

  useEffect(() => {
    if (account) {
      load();
      // Fetch P&L stats from backend
      fetch(`${BACKEND_URL}/api/transactions/stats/${account}`)
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d && !Array.isArray(d) && typeof d === "object") setWalletStats(d); })
        .catch(() => {});
    } else { setItems([]); setLoading(false); }
  }, [account]);

  // Live refresh — re-pull holdings + pending rent + USDC after any logTx.
  useEffect(() => {
    function onTx() { if (account) load(); }
    window.addEventListener("realchain:tx", onTx);
    return () => window.removeEventListener("realchain:tx", onTx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  async function load() {
    setLoading(true);
    try {
      const factory = getReadFactory();
      const count = Number(await factory.getPropertiesCount());
      const list = [];
      const allEpochs = [];
      for (let i = 0; i < count; i++) {
        const p = await factory.properties(i);
        const { token, rental } = getReadPropertyContracts({
          propertyToken: p.propertyToken,
          rentalDistribution: p.rentalDistribution,
          marketplace: p.marketplace,
        });
        const [bal, pending, totalSupply, epochCount] = await Promise.all([
          token.balanceOf(account),
          rental.pendingDividends(account),
          token.totalSupply(),
          rental.epochCount(),
        ]);
        // Exclude unsold inventory of properties THIS wallet created so Owner
        // rebates never masquerade as external investor holdings on /investor.
        const isSelfOwnedProperty = (p.owner || "").toLowerCase() === account.toLowerCase();
        if (bal > 0n && !isSelfOwnedProperty) {
          // Also fetch marketplace data for sell UI
          const { market: marketRo } = getReadPropertyContracts({
            propertyToken: p.propertyToken,
            rentalDistribution: p.rentalDistribution,
            marketplace: p.marketplace,
          });
          const [pricePerToken, listCount] = await Promise.all([
            marketRo.pricePerToken(),
            marketRo.getListingCount(),
          ]);
          const myListings = [];
          for (let j = 0; j < Number(listCount); j++) {
            try {
              const [seller, amount, price, active] = await marketRo.getListing(j);
              if (active && seller.toLowerCase() === account.toLowerCase()) {
                myListings.push({ listingId: j, amount, price });
              }
            } catch { /* skip */ }
          }
          const ownershipPct = totalSupply > 0n
            ? (Number(ethers.formatEther(bal)) / Number(ethers.formatEther(totalSupply))) * 100
            : 0;
          list.push({ id: i, property: p, balance: bal, pending, totalSupply, pricePerToken, myListings });

          // Fetch on-chain epoch history AND merge off-chain itemized rent statements
          const apiEpochs = await fetch(`${BACKEND_URL}/api/properties/${i}/epochs?limit=50`)
            .then((r) => (r.ok ? r.json() : []))
            .catch(() => []);
          const metaById = new Map(
            (Array.isArray(apiEpochs) ? apiEpochs : []).map((e) => [Number(e.id), e])
          );

          const propertyEpochs = [];
          const totalEpochsNum = Math.min(Number(epochCount), 50);
          for (let j = 0; j < totalEpochsNum; j++) {
            try {
              const [[total, snapshotTime, ts], isClaimed] = await Promise.all([
                rental.getEpoch(j),
                rental.claimed(j, account),
              ]);
              const meta = metaById.get(j) || {};
              let myShare = (total * bal) / (totalSupply > 0n ? totalSupply : 1n);
              const snapNum = Number(snapshotTime);
              if (snapNum > 0) {
                try {
                  const [snapBal, snapSup] = await Promise.all([
                    token.getPastVotes(account, snapNum),
                    token.getPastTotalSupply(snapNum),
                  ]);
                  if (snapSup > 0n) myShare = (snapBal * total) / snapSup;
                } catch { /* fallback to current share estimate */ }
              }
              propertyEpochs.push({
                propertyName: p.name,
                id: j,
                total,
                myShare,
                ts: Number(ts),
                isClaimed,
                ownershipPct,
                monthLabel: meta.monthLabel || null,
                grossRent: meta.grossRent ?? null,
                maintenanceCost: meta.maintenanceCost ?? 0,
                note: meta.note || null,
              });
            } catch { /* skip bad epochs */ }
          }
          allEpochs.push(...propertyEpochs);
        }
      }
      setItems(list);
      setPortfolioEpochs(allEpochs);
    } catch (e) {
      console.error(e);
      toast.error("Could not load holdings", { msg: "Check the network and try again." });
    } finally {
      setLoading(false);
    }
  }

  const totalPending = useMemo(() => items.reduce((s, it) => s + it.pending, 0n), [items]);
  const totalProp    = useMemo(() => items.reduce((s, it) => s + it.balance, 0n), [items]);
  const claimable    = items.filter((it) => it.pending > 0n);

  async function handleClaimOne(it) {
    setClaimingId(it.id);
    try {
      const receipt = await ugfExecute(
        it.property.rentalDistribution,
        RENTAL_DISTRIBUTION_ABI,
        "claimAll",
        [],
        { propertyId: it.id }
      );
      const txHash = receipt?.hash || receipt?.transactionHash || null;
      const amountUsd = Number(it.pending) / 1e6;
      const gasMethod = isSandbox ? "sandbox" : "eth";
      const unclaimedEpochIds = portfolioEpochs
        .filter((e) => e.propertyName === it.property?.name && !e.isClaimed && e.myShare > 0n)
        .map((e) => e.id);
      logTx({
        txHash,
        type: "claim",
        propertyId: it.id,
        amount: amountUsd,
        epochIds: unclaimedEpochIds,
        gasMethod,
        gasCostUsd: isSandbox ? 0 : null,
      });

      // Show receipt
      setClaimReceipt({
        amount: amountUsd,
        propertyName: it.property?.name || `Property #${it.id}`,
        gasMethod,
        txHash,
        time: new Date().toLocaleTimeString(),
      });
      setTimeout(() => setClaimReceipt(null), 12000);

      toast.success("Rent claimed", { msg: `${fmtUsdc(it.pending)} arrived in your wallet.` });
      await refreshUsdcBalance();
      await load();
    } catch (e) {
      const msg = e?.reason || e?.message || "Transaction failed";
      toast.error("Claim failed", { msg: msg.slice(0, 180) });
    } finally {
      setClaimingId(null);
    }
  }

  async function handleClaimAll() {
    for (const it of claimable) {
      // eslint-disable-next-line no-await-in-loop
      await handleClaimOne(it);
    }
  }

  if (!account) {
    return (
      <ConnectGate
        title="Connect to claim your rent"
        message="Use 1-Click Sandbox Mode in the top bar or connect MetaMask to view holdings and claim USDC rent on Base Sepolia."
      />
    );
  }

  // Loading skeleton
  if (loading) {
    return (
      <div className="container reveal">
        <div className="page-header">
          <h1>Your <span className="accent">portfolio</span></h1>
          <p>Loading on-chain holdings…</p>
        </div>
        <div className="skeleton" style={{ height: 220, marginBottom: 24 }} />
        <div className="property-grid">
          {[0, 1].map((i) => <div key={i} className="skeleton" style={{ height: 240 }} />)}
        </div>
      </div>
    );
  }

  return (
    <div className="container reveal">
      {/* Header */}
      <div className="page-header">
        <div className="page-header-row">
          <div>
            <h1>Your <span className="accent">portfolio</span></h1>
            <p>One click claims every pending rent payment across your properties on Base Sepolia L2.</p>
          </div>
          <div className="flex gap-3 items-center">
            {(() => {
              const isOwnerView = !isSandbox && (
                (isAuthenticated && authUser?.role === "owner") ||
                (!isAuthenticated && roleHint === "Owner")
              );
              return (
                <span className={`role-badge ${isOwnerView ? "is-owner" : "is-investor"}`}>
                  <Icon name={isOwnerView ? "star" : "users"} size={12} /> {isOwnerView ? "Owner" : "Investor"}
                </span>
              );
            })()}
            <span className="badge badge-muted font-mono"><Icon name="wallet" size={12} /> {fmtAddr(account)}</span>
          </div>
        </div>
      </div>

      <div className="layout-two-col">
        {/* MAIN COLUMN */}
        <div>
          {/* Onboarding checklist for new investors */}
          <OnboardingChecklist
            hasHoldings={items.length > 0}
            hasClaimed={walletStats?.claimCount > 0}
          />

          {/* Hero KPI */}
          <div className="hero-kpi reveal" style={{ marginBottom: 24 }}>
            <div className="hero-kpi-label">Total Pending Rent</div>
            <div className="hero-kpi-value">{fmtUsdc(totalPending)}</div>
            <div className="hero-kpi-meta">
              Across {items.length} {items.length === 1 ? "property" : "properties"} · {fmtProp(totalProp)} PROP held
            </div>

            {claimable.length > 0 && (
              <div style={{ marginTop: 28, display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
                <button
                  className="btn btn-gold btn-xl"
                  onClick={handleClaimAll}
                  disabled={Boolean(claimingId)}
                  aria-label={`Claim all rent worth ${fmtUsdc(totalPending)}`}
                >
                  {claimingId
                    ? <><span className="spinner" style={{ width: 16, height: 16, borderWidth: 2 }} /> Claiming…</>
                    : <><Icon name="bolt" size={16} /> Claim all rent · {fmtUsdc(totalPending)}</>}
                </button>
                <UGFBadge />
              </div>
            )}
          </div>

          {/* P&L Summary */}
          {walletStats && (walletStats.totalInvested > 0 || walletStats.totalClaimed > 0) && (
            <div className="section">
              <h2 className="section-title"><Icon name="trending" size={14} /> Profit & Loss</h2>
              <div className="stats-row" style={{ marginBottom: 0 }}>
                <div className="stat-card">
                  <div className="stat-label"><Icon name="dollar" size={12} /> Total invested</div>
                  <div className="stat-value">${Number(walletStats.totalInvested || 0).toLocaleString("en-US", { maximumFractionDigits: 2 })}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-label"><Icon name="coins" size={12} /> Total claimed</div>
                  <div className="stat-value">${Number(walletStats.totalClaimed || 0).toLocaleString("en-US", { maximumFractionDigits: 2 })}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-label"><Icon name="bolt" size={12} /> Net P&L</div>
                  {(() => {
                    const net = (walletStats.totalClaimed || 0) - (walletStats.totalInvested || 0) + Number(totalPending) / 1e6;
                    const isPos = net >= 0;
                    return <div className="stat-value" style={{ color: isPos ? "#22c55e" : "#ef4444" }}>{isPos ? "+" : ""}${Math.abs(net).toLocaleString("en-US", { maximumFractionDigits: 2 })}</div>;
                  })()}
                </div>
                <div className="stat-card">
                  <div className="stat-label"><Icon name="history" size={12} /> Transactions</div>
                  <div className="stat-value">{walletStats.totalTransactions || 0}</div>
                </div>
              </div>
            </div>
          )}

          {/* Portfolio earnings chart */}
          {portfolioEpochs.length > 0 && (
            <div className="section">
              <h2 className="section-title"><Icon name="trending" size={14} /> Earnings over time</h2>
              <div className="card card-elevated">
                <div className="card-body">
                  <PortfolioChart epochs={portfolioEpochs} />
                </div>
              </div>
            </div>
          )}

          {/* Cost banner */}
          {claimable.length > 0 && (
            <div className="section">
              <h2 className="section-title"><Icon name="info" size={14} /> Estimated cost</h2>
              <CostBanner
                target={claimable[0].property.rentalDistribution}
                abi={RENTAL_DISTRIBUTION_ABI}
                fnName="claimAll"
                args={[]}
              />
              <div className="text-xs text-muted" style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 6 }}>
                <Icon name="info" size={11} /> Live Base Sepolia L2 fee estimate for claimAll().
              </div>
            </div>
          )}

          {/* Smart Agent — heuristic suggestions + optional LLM Q&A */}
          <AgentSuggestions
            holdings={items.map((it) => ({
              id: it.id,
              name: it.property?.name || `Property #${it.id}`,
              location: it.property?.location || "",
              pending: it.pending,
              balance: it.balance,
            }))}
          />

          {/* Holdings */}
          <div className="section">
            <h2 className="section-title"><Icon name="building" size={14} /> Holdings</h2>
            {items.length === 0 ? (
              !isSandbox && roleHint === "Owner" ? (
                <div className="empty-state">
                  <span className="emoji"><Icon name="building" size={28} /></span>
                  <h3>This wallet is a property owner</h3>
                  <p>Unsold shares and owner rent rebates are managed in the Owner Control Room — not the investor portfolio.</p>
                  <button className="btn btn-primary mt-6" onClick={() => navigate("/owner")}>
                    Open Owner Dashboard <Icon name="arrowRight" size={13} />
                  </button>
                </div>
              ) : (
                <EmptyHoldings onBrowse={() => navigate("/marketplace")} />
              )
            ) : (
              <div className="property-grid">
                {items.map((it) => (
                  <HoldingCard
                    key={it.id}
                    item={it}
                    fmtUsdc={fmtUsdc}
                    fmtProp={fmtProp}
                    isClaiming={claimingId === it.id}
                    onClaim={() => handleClaimOne(it)}
                    onRefresh={load}
                    ugfExecute={ugfExecute}
                    ugfApprove={ugfApprove}
                    isSandbox={isSandbox}
                    logTx={logTx}
                    toast={toast}
                    epochs={portfolioEpochs.filter(e => e.propertyName === it.property.name)}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        {/* SIDEBAR */}
        <div>
          {/* Claim receipt */}
          {claimReceipt && (
            <div style={{
              marginBottom: 16, padding: "18px 20px", borderRadius: "var(--radius-md, 12px)",
              background: "linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%)",
              border: "2px solid #10b981",
              animation: "fadeIn 0.3s ease-out",
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                <span style={{
                  width: 28, height: 28, borderRadius: "50%", background: "#10b981",
                  display: "flex", alignItems: "center", justifyContent: "center",
                  color: "#fff", fontSize: 16, fontWeight: 800,
                }}>✓</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, fontSize: 14, color: "#065f46" }}>Rent claimed!</div>
                  <div style={{ fontSize: 11, color: "#047857" }}>{claimReceipt.time}</div>
                </div>
                <button onClick={() => setClaimReceipt(null)} style={{
                  background: "none", border: "none", cursor: "pointer",
                  color: "#065f46", fontSize: 16, padding: 4,
                }}>×</button>
              </div>
              <div style={{ fontSize: 24, fontWeight: 800, color: "#065f46", marginBottom: 8 }}>
                +${claimReceipt.amount.toFixed(2)} USDC
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontSize: 12, color: "#065f46" }}>
                <div><span style={{ opacity: 0.7 }}>Property:</span> <strong>{claimReceipt.propertyName}</strong></div>
                <div><span style={{ opacity: 0.7 }}>Execution:</span> <strong>{claimReceipt.gasMethod === "sandbox" ? "Sandbox Testnet Signer" : "Base Sepolia L2 (ETH)"}</strong></div>
              </div>
              {claimReceipt.txHash && (
                <div style={{ marginTop: 8, fontSize: 10, color: "#047857", wordBreak: "break-all" }}>
                  Tx: {claimReceipt.txHash.slice(0, 10)}...{claimReceipt.txHash.slice(-8)}
                </div>
              )}
            </div>
          )}
          <SidebarTips />
        </div>
      </div>
    </div>
  );
}

function HoldingCard({ item, fmtUsdc, fmtProp, isClaiming, onClaim, onRefresh, ugfExecute, ugfApprove, isSandbox, logTx, toast, epochs = [] }) {
  const { property: p, balance, pending, totalSupply, pricePerToken, myListings = [] } = item;
  const pct = (Number(ethers.formatEther(balance)) / 100) * 100;
  const balanceNum = Number(ethers.formatEther(balance));
  const supplyNum = totalSupply ? Number(ethers.formatEther(totalSupply)) : 0;
  const hasPending = pending > 0n;
  const [showSellForm, setShowSellForm] = useState(false);
  const [listAmount, setListAmount] = useState("");
  const [listPrice, setListPrice] = useState("");
  const [busy, setBusy] = useState(null);

  async function handleCreateListing() {
    if (!listAmount || !listPrice) return;
    const amount = BigInt(Math.floor(Number(listAmount)));
    const priceVal = BigInt(Math.floor(parseFloat(listPrice) * 1e6));
    setBusy("create");
    try {
      if (!isSandbox) {
        toast.info("Step 1/2 — Approving PROP", { msg: "Confirm in wallet to allow token transfer." });
        await ugfApprove(p.propertyToken, p.marketplace, amount * BigInt(1e18), { propertyId: item.id });
      }
      toast.info(isSandbox ? "Creating listing (Sandbox)" : "Step 2/2 — Creating listing", {
        msg: isSandbox ? "Server wallet is executing on Base Sepolia…" : "Confirm in wallet to list tokens.",
      });
      const receipt = await ugfExecute(p.marketplace, MARKETPLACE_ABI, "createListing", [amount, priceVal], { propertyId: item.id });
      const txHash = receipt?.hash || receipt?.transactionHash || null;
      logTx({ txHash, type: "listing", propertyId: item.id, amount: parseFloat(listAmount) * parseFloat(listPrice), tokenAmount: Number(amount), gasMethod: isSandbox ? "sandbox" : "eth" });
      toast.success("Listing live", { msg: `${listAmount} PROP @ $${listPrice} each.` });
      setListAmount(""); setListPrice(""); setShowSellForm(false);
      onRefresh();
    } catch (e) {
      toast.error("Listing failed", { msg: (e.reason || e.message || "").slice(0, 160) });
    } finally { setBusy(null); }
  }

  async function handleCancelListing(listingId) {
    setBusy(`cancel-${listingId}`);
    try {
      const receipt = await ugfExecute(p.marketplace, MARKETPLACE_ABI, "cancelListing", [listingId], { propertyId: item.id });
      const txHash = receipt?.hash || receipt?.transactionHash || null;
      logTx({ txHash, type: "cancel", propertyId: item.id, amount: 0, gasMethod: isSandbox ? "sandbox" : "eth" });
      toast.success("Listing cancelled");
      onRefresh();
    } catch (e) {
      toast.error("Cancel failed", { msg: (e.reason || e.message || "").slice(0, 160) });
    } finally { setBusy(null); }
  }

  return (
    <div className="card card-elevated reveal">
      <div className="card-body">
        <div className="flex items-center justify-between" style={{ marginBottom: 14 }}>
          <span className="badge badge-success"><span className="status-dot" /> Live</span>
          <span className="badge badge-muted font-mono">#{p.propertyToken?.slice(2, 6) || "—"}</span>
        </div>

        <h3 style={{ fontSize: 18, fontWeight: 700, letterSpacing: "-0.01em" }}>{p.name}</h3>
        <div className="text-xs text-muted" style={{ marginTop: 4, display: "flex", alignItems: "center", gap: 4 }}>
          <Icon name="pin" size={12} /> {p.location}
        </div>

        {/* Ownership bar */}
        {supplyNum > 0 && (
          <div style={{ marginTop: 14 }}>
            <FractionalOwnershipBar holding={balanceNum} totalSupply={supplyNum} label="Your ownership" />
          </div>
        )}

        {/* Pending rent */}
        <div style={{
          marginTop: 16, padding: 16,
          background: "var(--bg-elevated)",
          borderRadius: "var(--radius-md)",
          border: "1px solid var(--border)",
        }}>
          <div className="flex items-center justify-between" style={{ marginBottom: 6 }}>
            <span className="text-xs text-muted">Pending rent</span>
            <span className="badge badge-gold">USDC</span>
          </div>
          <div style={{ fontSize: 26, fontWeight: 800, color: hasPending ? "var(--amber-400)" : "var(--fg-muted)", letterSpacing: "-0.02em" }}>
            {fmtUsdc(pending)}
          </div>
          <div className="text-xs text-muted" style={{ marginTop: 4 }}>
            From your {fmtProp(balance)} PROP · {pct.toFixed(1)}% ownership
          </div>
        </div>

        {/* Latest rent statement snapshot */}
        {epochs.length > 0 && (() => {
          const latest = epochs.slice().sort((a, b) => b.id - a.id)[0];
          const hasStatement = Boolean(latest.monthLabel || latest.grossRent != null || latest.note);
          return (
            <div style={{
              marginTop: 12,
              padding: "10px 12px",
              borderRadius: "var(--radius-md)",
              background: "var(--bg-elevated)",
              border: "1px solid var(--border)",
              fontSize: 12,
            }}>
              <div className="flex items-center justify-between gap-2">
                <span style={{ fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Icon name="receipt" size={12} /> Latest rent #{latest.id}
                  {latest.monthLabel && <span className="badge badge-accent">{latest.monthLabel}</span>}
                </span>
                <Link to="/dividends" className="text-xs" style={{ fontWeight: 600 }}>Full history →</Link>
              </div>
              <div style={{ marginTop: 6, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                <span>Your share: <strong style={{ color: "#16a34a" }}>{fmtUsdc(latest.myShare)}</strong></span>
                <span className="text-muted">Pool: {fmtUsdc(latest.total)}</span>
              </div>
              {hasStatement ? (
                <div className="text-xs text-muted" style={{ marginTop: 4 }}>
                  {latest.grossRent != null && (
                    <>Gross ${Number(latest.grossRent).toFixed(2)} − Maint. ${Number(latest.maintenanceCost || 0).toFixed(2)}{latest.note ? " · " : ""}</>
                  )}
                  {latest.note && <span>{latest.note}</span>}
                </div>
              ) : (
                <div className="text-xs text-muted" style={{ marginTop: 4 }}>
                  No itemized statement attached yet.
                </div>
              )}
            </div>
          );
        })()}

        {/* Epoch countdown */}
        <div style={{ marginTop: 12 }}>
          <EpochCountdown epochs={epochs} />
        </div>

        {/* Action buttons */}
        <div className="flex gap-2" style={{ marginTop: 14 }}>
          <button
            className="btn btn-primary btn-sm flex-1"
            onClick={onClaim}
            disabled={!hasPending || isClaiming}
          >
            {isClaiming
              ? <><span className="spinner" style={{ width: 12, height: 12, borderWidth: 1.5 }} /> Claiming…</>
              : hasPending
                ? <><Icon name="bolt" size={12} /> Claim {fmtUsdc(pending)}</>
                : <>Nothing to claim</>}
          </button>
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => setShowSellForm(!showSellForm)}
            aria-label="Sell tokens"
          >
            <Icon name="send" size={12} /> {showSellForm ? "Close" : "Sell"}
          </button>
          <Link to={`/property/${item.id}`} className="btn btn-secondary btn-sm" aria-label="View property">
            <Icon name="external" size={12} />
          </Link>
        </div>

        {/* Inline sell form — toggles on click */}
        {showSellForm && (
          <div style={{
            marginTop: 14, padding: 16,
            background: "var(--bg-elevated)",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--border)",
          }}>
            <h4 style={{ fontSize: 13, fontWeight: 700, marginBottom: 10, display: "flex", alignItems: "center", gap: 6 }}>
              <Icon name="send" size={13} className="text-accent" /> Create sell listing
            </h4>
            <div className="flex gap-3 items-end flex-wrap">
              <div className="form-group" style={{ flex: 1, minWidth: 120 }}>
                <label className="form-label">Tokens</label>
                <input className="form-input" type="number" min="1" placeholder="5"
                  value={listAmount} onChange={(e) => setListAmount(e.target.value)} />
              </div>
              <div className="form-group" style={{ flex: 1, minWidth: 140 }}>
                <label className="form-label">Price/token (USDC)</label>
                <div className="form-input-prefix">
                  <span className="prefix">$</span>
                  <input className="form-input" type="number" min="0.01" step="0.01" placeholder="12.00"
                    value={listPrice} onChange={(e) => setListPrice(e.target.value)} />
                </div>
              </div>
              <button className="btn btn-primary btn-sm" onClick={handleCreateListing}
                disabled={!listAmount || !listPrice || busy === "create"}
              >
                {busy === "create" ? <><span className="spinner" style={{ width: 11, height: 11, borderWidth: 1.5 }} /> Listing…</> : <><Icon name="bolt" size={12} /> List</>}
              </button>
            </div>
          </div>
        )}

        {/* Active listings */}
        {myListings.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <h4 style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-muted)", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8 }}>
              <Icon name="list" size={11} style={{ verticalAlign: -1, marginRight: 4 }} /> My listings
            </h4>
            {myListings.map((l) => {
              const total = (l.amount * l.price) / BigInt(1e18);
              return (
                <div key={l.listingId} className="flex items-center justify-between" style={{
                  padding: "8px 12px", background: "var(--bg-elevated)", borderRadius: 8,
                  border: "1px solid var(--border)", marginBottom: 6, fontSize: 13,
                }}>
                  <span><span className="badge badge-accent">{fmtProp(l.amount)}</span> @ {fmtUsdc(l.price)} = <strong style={{ color: "var(--amber-400)" }}>{fmtUsdc(total)}</strong></span>
                  <button className="btn btn-danger btn-sm" onClick={() => handleCancelListing(l.listingId)}
                    disabled={busy === `cancel-${l.listingId}`}
                  >
                    {busy === `cancel-${l.listingId}` ? <span className="spinner" style={{ width: 10, height: 10, borderWidth: 1.5 }} /> : <><Icon name="close" size={10} /> Cancel</>}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function EmptyHoldings({ onBrowse }) {
  return (
    <div className="empty-state">
      <span className="emoji"><Icon name="briefcase" size={28} /></span>
      <h3>No holdings yet</h3>
      <p>Buy fractional ownership in a property to start earning USDC rent.</p>
      <button className="btn btn-primary mt-6" onClick={onBrowse}>
        Browse properties <Icon name="arrowRight" size={13} />
      </button>
    </div>
  );
}

function SidebarTips() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="card">
        <div className="card-body">
          <div className="flex items-center gap-2" style={{ marginBottom: 10 }}>
            <span style={{ width: 28, height: 28, display: "inline-flex", alignItems: "center", justifyContent: "center", borderRadius: 8, background: "var(--accent-soft)", color: "var(--violet-300)" }}>
              <Icon name="info" size={14} />
            </span>
            <h3 style={{ fontSize: 14, fontWeight: 700 }}>How rent works</h3>
          </div>
          <ol style={{ paddingLeft: 18, color: "var(--fg-secondary)", fontSize: 13, lineHeight: 1.7 }}>
            <li>Owners deposit net USDC rent each epoch.</li>
            <li>Your share is locked to your balance at deposit time (snapshot-secured).</li>
            <li>Claim anytime — via 1-Click Sandbox or your Base Sepolia wallet.</li>
          </ol>
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <div className="flex items-center gap-2" style={{ marginBottom: 10 }}>
            <span style={{ width: 28, height: 28, display: "inline-flex", alignItems: "center", justifyContent: "center", borderRadius: 8, background: "var(--gold-soft)", color: "var(--amber-400)" }}>
              <Icon name="shield" size={14} />
            </span>
            <h3 style={{ fontSize: 14, fontWeight: 700 }}>Settlement model</h3>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
            <div className="flex items-center justify-between">
              <span className="text-muted">Rent currency</span>
              <span className="badge badge-gold">USDC</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted">Network</span>
              <span className="badge badge-accent">Base Sepolia L2</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
