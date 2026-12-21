import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ethers } from "ethers";
import { useWeb3 } from "../context/Web3Context";
import { useUGF } from "../context/UGFContext";
import { useToast } from "../components/Toast";
import Icon from "../components/Icon";
import UGFBadge from "../components/UGFBadge";
import ConnectGate from "../components/ConnectGate";
import {
  GasMethodBadge,
  ContractMethodBadge,
  OnChainBadge,
  EpochCadenceIndicator,
  FractionalOwnershipBar,
  explorerUrlForTx,
} from "../components/ScreenPrimitives";
import { CONTRACT_ADDRESSES, RENTAL_DISTRIBUTION_ABI, BACKEND_URL } from "../config/contracts";

// ─────────────────────────────────────────────────────────────────────────────
// "Claim Rent" page — granular per-property view (route stays /dividends).
//
// Shows each investor:
//   - Their EXACT pro-rata rent share at the epoch snapshot (from
//     ERC20Votes.getPastVotes / getPastTotalSupply), NOT the building total.
//   - The total building-wide pool alongside as secondary context.
//   - Off-chain itemized rent breakdown statements (Gross - Maint. = Net + Note)
//     saved via MongoDB or the local fallback store.
//   - Real claim timestamp + clickable BaseScan tx link recovered from either
//     backend claim logs OR on-chain DividendClaimed / AllDividendsClaimed events.
// ─────────────────────────────────────────────────────────────────────────────

const RENTAL_IFACE = new ethers.Interface(RENTAL_DISTRIBUTION_ABI);
const DIVIDEND_CLAIMED_TOPIC = RENTAL_IFACE.getEvent("DividendClaimed").topicHash;
const ALL_CLAIMED_TOPIC = RENTAL_IFACE.getEvent("AllDividendsClaimed").topicHash;

function fmtDateTime(tsSec) {
  if (!tsSec) return null;
  const d = new Date(Number(tsSec) * 1000);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtDateShort(tsSec) {
  if (!tsSec) return "—";
  const d = new Date(Number(tsSec) * 1000);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

// Recover exact claim timestamps & txHashes for an account from backend tx logs
// and recent on-chain claim events (covers pre-existing seeded claims too!).
async function loadClaimProofs(propertyId, rentalAddress, account, provider) {
  const byEpoch = new Map(); // epochIndex -> { claimTs, claimTxHash }
  let latestAllClaim = null; // { claimTs, claimTxHash }

  // 1) Fast path: backend transaction log
  try {
    const r = await fetch(
      `${BACKEND_URL}/api/transactions?wallet=${encodeURIComponent(account)}&action=claim&property=${propertyId}&limit=50`
    );
    if (r.ok) {
      const data = await r.json();
      const rows = Array.isArray(data?.transactions) ? data.transactions : [];
      for (const tx of rows) {
        const claimTs = tx.createdAt ? Math.floor(new Date(tx.createdAt).getTime() / 1000) : null;
        const proof = { claimTs, claimTxHash: tx.txHash || null };
        if (Array.isArray(tx.epochIds) && tx.epochIds.length > 0) {
          for (const eid of tx.epochIds) {
            if (!byEpoch.has(Number(eid))) byEpoch.set(Number(eid), proof);
          }
        } else if (!latestAllClaim && proof.claimTxHash) {
          latestAllClaim = proof;
        }
      }
    }
  } catch { /* backend optional */ }

  // 2) On-chain event scan — adapts automatically to RPC getLogs range caps
  //    (e.g. https://sepolia.base.org caps eth_getLogs at 200 blocks).
  try {
    const userTopic = ethers.zeroPadValue(account.toLowerCase(), 32);
    const latest = await provider.getBlockNumber();
    let chunk = 1_900;
    const maxChunks = 20;
    const blockTsCache = new Map();
    const getBlockTs = async (bn) => {
      if (blockTsCache.has(bn)) return blockTsCache.get(bn);
      try {
        const blk = await provider.getBlock(bn);
        const ts = blk ? Number(blk.timestamp) : null;
        blockTsCache.set(bn, ts);
        return ts;
      } catch {
        return null;
      }
    };

    let toBlock = latest;
    for (let i = 0; i < maxChunks && toBlock >= 0; i++) {
      const fromBlock = Math.max(0, toBlock - chunk + 1);
      try {
        const [singleLogs, allLogs] = await Promise.all([
          provider.getLogs({
            address: rentalAddress,
            topics: [DIVIDEND_CLAIMED_TOPIC, userTopic],
            fromBlock,
            toBlock,
          }),
          provider.getLogs({
            address: rentalAddress,
            topics: [ALL_CLAIMED_TOPIC, userTopic],
            fromBlock,
            toBlock,
          }),
        ]);

        for (const log of singleLogs) {
          try {
            const parsed = RENTAL_IFACE.parseLog(log);
            const eid = Number(parsed.args.epochIndex);
            if (!byEpoch.has(eid)) {
              const claimTs = await getBlockTs(log.blockNumber);
              byEpoch.set(eid, { claimTs, claimTxHash: log.transactionHash });
            }
          } catch { /* ignore malformed log */ }
        }

        if (allLogs.length > 0 && !latestAllClaim) {
          const newest = allLogs[allLogs.length - 1];
          const claimTs = await getBlockTs(newest.blockNumber);
          latestAllClaim = { claimTs, claimTxHash: newest.transactionHash };
        }
        if (fromBlock === 0) break;
        toBlock = fromBlock - 1;
      } catch (chunkErr) {
        const msg = String(chunkErr?.error?.message || chunkErr?.message || "");
        const capMatch = msg.match(/limited to a (\d+) range/i) || msg.match(/max block range (\d+)/i);
        if (capMatch) {
          const cap = Math.max(10, Number(capMatch[1]));
          if (cap < chunk) {
            chunk = cap;
            i--; // retry same toBlock with discovered cap
            continue;
          }
        }
        if (chunk > 190) {
          chunk = 190;
          i--;
          continue;
        }
        if (fromBlock === 0) break;
        toBlock = fromBlock - 1;
      }
    }
  } catch { /* chain scan best-effort */ }

  return { byEpoch, latestAllClaim };
}

export default function Dividends() {
  const { account, isSandbox, getReadFactory, getReadPropertyContracts, getReadProvider, fmtUsdc, fmtProp, refreshUsdcBalance } = useWeb3();
  const { ugfExecute, ugfApprove, isUGFEnabled, logTx } = useUGF();
  const { toast } = useToast();
  const [properties, setProperties] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (account) load();
    else { setLoading(false); setProperties([]); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  // Live refresh — pending rent and epoch state shift on every claim/deposit
  useEffect(() => {
    function onTx() { if (account) load(); }
    window.addEventListener("realchain:tx", onTx);
    return () => window.removeEventListener("realchain:tx", onTx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  async function load() {
    if (properties.length === 0) setLoading(true);
    try {
      const factory = getReadFactory();
      const provider = getReadProvider();
      const count = Number(await factory.getPropertiesCount());
      const ps = [];

      for (let i = 0; i < count; i++) {
        const p = await factory.properties(i);
        const { token, rental } = getReadPropertyContracts({
          propertyToken: p.propertyToken,
          rentalDistribution: p.rentalDistribution,
          marketplace: p.marketplace,
        });

        const [epochCountBn, pending, balance, totalSupply, apiEpochs] = await Promise.all([
          rental.epochCount(),
          rental.pendingDividends(account),
          token.balanceOf(account),
          token.totalSupply(),
          fetch(`${BACKEND_URL}/api/properties/${i}/epochs?limit=100`)
            .then((r) => (r.ok ? r.json() : []))
            .catch(() => []),
        ]);

        const epochCount = Number(epochCountBn);
        const metaById = new Map(
          (Array.isArray(apiEpochs) ? apiEpochs : []).map((e) => [Number(e.id), e])
        );

        // Fetch on-chain epoch records + exact historical snapshot share for every epoch
        let epochs = [];
        if (epochCount > 0) {
          const indices = Array.from({ length: epochCount }, (_, j) => j);
          const [onChainEpochs, proofs] = await Promise.all([
            Promise.all(indices.map(async (j) => {
              const [[total, snapshotTime, ts], isClaimed] = await Promise.all([
                rental.getEpoch(j),
                rental.claimed(j, account),
              ]);
              const snapNum = Number(snapshotTime);
              let userSnapBal = balance;
              let snapSupply = totalSupply;
              if (snapNum > 0) {
                try {
                  [userSnapBal, snapSupply] = await Promise.all([
                    token.getPastVotes(account, snapNum),
                    token.getPastTotalSupply(snapNum),
                  ]);
                } catch {
                  // Fallback to live balance only if snapshot query fails
                  userSnapBal = balance;
                  snapSupply = totalSupply;
                }
              }
              const myShare = snapSupply > 0n ? (userSnapBal * total) / snapSupply : 0n;
              const mySharePct = snapSupply > 0n
                ? (Number(userSnapBal) / Number(snapSupply)) * 100
                : 0;
              const meta = metaById.get(j) || {};
              return {
                id: j,
                total,
                snapshotTime: snapNum,
                ts: Number(ts),
                isClaimed,
                myShare,
                mySharePct,
                depositTxHash: meta.txHash || null,
                monthLabel: meta.monthLabel || null,
                grossRent: meta.grossRent ?? null,
                maintenanceCost: meta.maintenanceCost ?? 0,
                managementFee: meta.managementFee ?? 0,
                note: meta.note || null,
                claimTs: null,
                claimTxHash: null,
              };
            })),
            loadClaimProofs(i, p.rentalDistribution, account, provider),
          ]);

          epochs = onChainEpochs
            .map((e) => {
              if (!e.isClaimed) return e;
              const exactProof = proofs.byEpoch.get(e.id);
              const fallbackProof = proofs.latestAllClaim;
              const picked = exactProof || (
                fallbackProof && fallbackProof.claimTs && fallbackProof.claimTs >= e.ts
                  ? fallbackProof
                  : null
              );
              return picked
                ? { ...e, claimTs: picked.claimTs || null, claimTxHash: picked.claimTxHash || null }
                : e;
            })
            .sort((a, b) => b.id - a.id); // Newest epoch first
        }

        // Compute median cadence over the last 12 deposits
        let cadenceDays = null;
        let lastDepositAt = null;
        if (epochs.length >= 2) {
          const sorted = [...epochs].sort((a, b) => a.ts - b.ts);
          lastDepositAt = sorted[sorted.length - 1].ts * 1000;
          const recent = sorted.slice(-12);
          const gaps = [];
          for (let k = 1; k < recent.length; k++) gaps.push(recent[k].ts - recent[k - 1].ts);
          gaps.sort((a, b) => a - b);
          const median = gaps[Math.floor(gaps.length / 2)];
          cadenceDays = Math.max(1, Math.round(median / 86_400));
        }

        ps.push({
          propId: i, prop: p, pending, balance, totalSupply,
          epochCount, epochs,
          cadenceDays, lastDepositAt,
          isOwner: p.owner.toLowerCase() === account.toLowerCase(),
        });
      }
      setProperties(ps);
    } catch (e) {
      console.error(e);
      toast.error("Could not load rent history", { msg: "Check the network and try again." });
    } finally {
      setLoading(false);
    }
  }

  const totalPending = properties.reduce((s, p) => s + p.pending, 0n);

  if (!account) {
    return (
      <ConnectGate
        title="Connect to claim your rent"
        message="Use 1-Click Sandbox Mode in the top bar or connect MetaMask to see pending rent and your exact payout share across every property."
      />
    );
  }

  return (
    <div className="container reveal">
      <div className="page-header">
        <div className="page-header-row">
          <div>
            <h1>Claim <span className="accent">rent</span></h1>
            <p>Your exact snapshot payout share per rent epoch, itemized owner rent statements, and on-chain collection proof.</p>
          </div>
          <Link to="/investor" className="btn btn-secondary btn-sm">
            <Icon name="grid" size={12} /> One-tap claim-all <Icon name="arrowRight" size={11} />
          </Link>
        </div>
      </div>

      {/* Hero KPI */}
      <div className="hero-kpi" style={{ marginBottom: 32 }}>
        <div className="hero-kpi-label">Total pending rent</div>
        <div className="hero-kpi-value">{fmtUsdc(totalPending)}</div>
        <div className="hero-kpi-meta">Across {properties.length} {properties.length === 1 ? "property" : "properties"}</div>
      </div>

      {loading ? (
        <div style={{ display: "grid", gap: 16 }}>
          {[0, 1].map((i) => <div key={i} className="skeleton" style={{ height: 240 }} />)}
        </div>
      ) : properties.length === 0 ? (
        <div className="empty-state">
          <span className="emoji"><Icon name="receipt" size={28} /></span>
          <h3>No properties yet</h3>
          <p>Once a property is deployed and you hold tokens, rent will show up here.</p>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 18 }}>
          {properties.map((p) => (
            <RentCard
              key={p.propId}
              data={p}
              fmtUsdc={fmtUsdc}
              fmtProp={fmtProp}
              ugfExecute={ugfExecute}
              ugfApprove={ugfApprove}
              isUGFEnabled={isUGFEnabled}
              isSandbox={isSandbox}
              logTx={logTx}
              onRefresh={load}
              refreshUsdcBalance={refreshUsdcBalance}
              toast={toast}
              getReadPropertyContracts={getReadPropertyContracts}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function RentCard({ data, fmtUsdc, fmtProp, ugfExecute, ugfApprove, isSandbox, logTx, onRefresh, refreshUsdcBalance, toast, getReadPropertyContracts }) {
  const { prop, balance, totalSupply, pending, epochCount, epochs, isOwner, propId, cadenceDays, lastDepositAt } = data;
  const [busy, setBusy] = useState(null); // null | "claim" | `epoch-${id}` | "deposit"
  const [depositAmt, setDepositAmt] = useState("");
  const [lastTxHash, setLastTxHash] = useState(null);
  const hasPending = pending > 0n;

  const balanceNum = Number(ethers.formatEther(balance));
  const supplyNum = totalSupply ? Number(ethers.formatEther(totalSupply)) : 0;

  async function handleClaim() {
    setBusy("claim");
    try {
      const unclaimedEpochIds = epochs
        .filter((e) => !e.isClaimed && e.myShare > 0n)
        .map((e) => e.id);
      const receipt = await ugfExecute(prop.rentalDistribution, RENTAL_DISTRIBUTION_ABI, "claimAll", [], { propertyId: propId });
      const txHash = receipt?.hash || receipt?.transactionHash || null;
      setLastTxHash(txHash);
      logTx({
        txHash,
        type: "claim",
        propertyId: propId,
        amount: Number(pending) / 1e6,
        epochIds: unclaimedEpochIds,
        gasMethod: isSandbox ? "sandbox" : "eth",
      });
      toast.success("Rent claimed", { msg: `${fmtUsdc(pending)} arrived in your wallet.` });
      await onRefresh();
      refreshUsdcBalance();
    } catch (e) {
      toast.error("Claim failed", { msg: (e.reason || e.message || "").slice(0, 180) });
    } finally {
      setBusy(null);
    }
  }

  async function handleClaimEpoch(epoch) {
    setBusy(`epoch-${epoch.id}`);
    try {
      const receipt = await ugfExecute(prop.rentalDistribution, RENTAL_DISTRIBUTION_ABI, "claimEpoch", [epoch.id], { propertyId: propId });
      const txHash = receipt?.hash || receipt?.transactionHash || null;
      setLastTxHash(txHash);
      logTx({
        txHash,
        type: "claim",
        propertyId: propId,
        amount: Number(epoch.myShare) / 1e6,
        epochIds: [epoch.id],
        gasMethod: isSandbox ? "sandbox" : "eth",
      });
      toast.success(`Epoch #${epoch.id} claimed`, { msg: `${fmtUsdc(epoch.myShare)} arrived in your wallet.` });
      await onRefresh();
      refreshUsdcBalance();
    } catch (e) {
      toast.error("Claim failed", { msg: (e.reason || e.message || "").slice(0, 180) });
    } finally {
      setBusy(null);
    }
  }

  async function handleDeposit() {
    if (!depositAmt) return;
    const amt = BigInt(Math.floor(parseFloat(depositAmt) * 1e6));
    setBusy("deposit");
    try {
      if (!isSandbox) {
        toast.info("Step 1/2 — Approving USDC", { msg: "Confirm in wallet to allow USDC spending." });
        await ugfApprove(CONTRACT_ADDRESSES.mockUsdc, prop.rentalDistribution, amt, { propertyId: propId });
        toast.info("Step 2/2 — Depositing rent", { msg: "Confirm in wallet to create a new epoch." });
      }
      const receipt = await ugfExecute(prop.rentalDistribution, RENTAL_DISTRIBUTION_ABI, "depositRental", [amt], { propertyId: propId });
      const txHash = receipt?.hash || receipt?.transactionHash || null;
      setLastTxHash(txHash);
      logTx({
        txHash, type: "deposit",
        propertyId: propId,
        amount: parseFloat(depositAmt),
        gasMethod: isSandbox ? "sandbox" : "eth",
      });
      toast.success("Rent deposited", { msg: `${fmtUsdc(amt)} added to a new epoch.` });
      setDepositAmt("");

      // Persist epoch immediately (MongoDB or fallback store)
      try {
        const { rental: rentalRo } = getReadPropertyContracts({
          propertyToken: prop.propertyToken,
          rentalDistribution: prop.rentalDistribution,
          marketplace: prop.marketplace,
        });
        await new Promise((r) => setTimeout(r, 1500));
        const newEpochCount = Number(await rentalRo.epochCount());
        const lastIdx = newEpochCount - 1;
        if (lastIdx >= 0) {
          const [total, , ts] = await rentalRo.getEpoch(lastIdx);
          await fetch(`${BACKEND_URL}/api/properties/${propId}/epochs`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              epochIndex: lastIdx,
              amount: Number(total) / 1e6,
              amountRaw: total.toString(),
              timestamp: Number(ts),
              txHash,
              depositor: prop.owner,
            }),
          });
        }
      } catch (saveErr) {
        console.warn("Epoch save to backend failed (non-fatal):", saveErr);
      }

      await onRefresh();
    } catch (e) {
      toast.error("Deposit failed", { msg: (e.reason || e.message || "").slice(0, 180) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="card card-elevated">
      <div className="card-body">
        {/* Header */}
        <div className="flex items-center justify-between flex-wrap gap-3" style={{ marginBottom: 16 }}>
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 700, letterSpacing: "-0.01em" }}>{prop.name}</h2>
            <div className="text-xs text-muted" style={{ marginTop: 4, display: "flex", alignItems: "center", gap: 4 }}>
              <Icon name="pin" size={12} /> {prop.location}
            </div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 22, fontWeight: 800, color: hasPending ? "var(--amber-400)" : "var(--fg-muted)", letterSpacing: "-0.01em", fontFeatureSettings: "'tnum' on" }}>
              {fmtUsdc(pending)}
            </div>
            <div className="text-xs text-muted">pending</div>
          </div>
        </div>

        {/* Quick stats */}
        <div className="stats-row" style={{ marginBottom: 16 }}>
          <div className="stat-card">
            <div className="stat-label">My tokens</div>
            <div className="stat-value accent" style={{ fontSize: 18 }}>{fmtProp(balance)}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Total epochs</div>
            <div className="stat-value" style={{ fontSize: 18 }}>{epochCount}</div>
          </div>
          <div className="stat-card">
            <div className="stat-label">Claimable now</div>
            <div className="stat-value gold" style={{ fontSize: 18 }}>{fmtUsdc(pending)}</div>
          </div>
        </div>

        {/* Fractional ownership + cadence */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 16, marginBottom: 16, alignItems: "center" }}>
          <FractionalOwnershipBar
            holding={balanceNum}
            totalSupply={supplyNum}
            label="Your share of this property"
          />
          <EpochCadenceIndicator cadenceDays={cadenceDays} lastDepositAt={lastDepositAt} />
        </div>

        {/* Claim CTA */}
        {hasPending && (
          <div className="flex items-center gap-3 flex-wrap" style={{ marginBottom: 16 }}>
            <button className="btn btn-primary" onClick={handleClaim} disabled={busy === "claim"}>
              {busy === "claim"
                ? <><span className="spinner" style={{ width: 13, height: 13, borderWidth: 1.5 }} /> Claiming…</>
                : <><Icon name="bolt" size={13} /> Claim {fmtUsdc(pending)}</>}
            </button>
            <UGFBadge />
            <GasMethodBadge method={isSandbox ? "sandbox" : "eth"} compact />
            <ContractMethodBadge contractName="RentalDistribution" methodName="claimAll" address={prop.rentalDistribution} />
            {lastTxHash && <OnChainBadge txHash={lastTxHash} label="Last claim" />}
          </div>
        )}

        {/* Owner-only deposit */}
        {isOwner && (
          <div style={{
            padding: 16,
            background: "var(--bg-elevated)",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--border)",
            marginBottom: 16,
          }}>
            <h3 style={{ fontSize: 13, fontWeight: 700, marginBottom: 10, display: "flex", alignItems: "center", gap: 6 }}>
              <Icon name="star" size={12} className="text-gold" /> Owner — deposit rent
            </h3>
            <div className="flex gap-3 items-end flex-wrap">
              <div className="form-group" style={{ flex: 1, minWidth: 160 }}>
                <label className="form-label">USDC amount</label>
                <div className="form-input-prefix">
                  <span className="prefix">$</span>
                  <input className="form-input" type="number" min="0" step="0.01" placeholder="500.00"
                    value={depositAmt} onChange={(e) => setDepositAmt(e.target.value)} />
                </div>
              </div>
              <button className="btn btn-secondary" onClick={handleDeposit} disabled={!depositAmt || busy === "deposit"}>
                {busy === "deposit" ? <><span className="spinner" style={{ width: 12, height: 12, borderWidth: 1.5 }} /> Depositing…</> : <>Deposit</>}
              </button>
            </div>
          </div>
        )}

        {/* Epoch history */}
        {epochCount > 0 && (
          <div>
            <h3 style={{ fontSize: 13, fontWeight: 600, marginBottom: 10, color: "var(--fg-muted)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
              <Icon name="history" size={12} style={{ verticalAlign: -2, marginRight: 6 }} /> Rent history
            </h3>
            <div className="table-wrap" style={{ background: "var(--bg-elevated)", borderRadius: "var(--radius-md)", border: "1px solid var(--border)" }}>
              <table>
                <thead>
                  <tr>
                    <th>Epoch & Statement</th>
                    <th>Your Rent Share</th>
                    <th>Building Pool</th>
                    <th>Status & Collected At</th>
                  </tr>
                </thead>
                <tbody>
                  {epochs.map((e) => {
                    const hasStatement = Boolean(e.monthLabel || e.grossRent != null || e.note);
                    const claimUrl = explorerUrlForTx(e.claimTxHash);
                    return (
                      <tr key={e.id}>
                        <td style={{ minWidth: 190 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span className="font-mono text-sm" style={{ fontWeight: 700 }}>#{e.id}</span>
                            {e.monthLabel && <span className="badge badge-accent">{e.monthLabel}</span>}
                          </div>
                          {hasStatement ? (
                            <div
                              style={{
                                marginTop: 6,
                                padding: "6px 8px",
                                borderRadius: 6,
                                background: "var(--bg-card)",
                                border: "1px solid var(--border)",
                                fontSize: 11,
                                color: "var(--fg-muted)",
                              }}
                            >
                              {e.grossRent != null && (
                                <div>
                                  Gross <strong>${Number(e.grossRent).toFixed(2)}</strong>
                                  {" − "}Maint. <strong>${Number(e.maintenanceCost || 0).toFixed(2)}</strong>
                                  {" = "}Net <strong>{fmtUsdc(e.total)}</strong>
                                </div>
                              )}
                              {e.note && <div style={{ marginTop: e.grossRent != null ? 2 : 0 }}>{e.note}</div>}
                            </div>
                          ) : (
                            <div className="text-xs text-muted" style={{ marginTop: 2 }}>No statement attached</div>
                          )}
                        </td>

                        <td>
                          <div className="font-bold" style={{ fontSize: 15, color: e.myShare > 0n ? "#16a34a" : "var(--fg-muted)" }}>
                            {fmtUsdc(e.myShare)}
                          </div>
                          <div className="text-xs text-muted" style={{ marginTop: 2 }}>
                            {e.mySharePct.toFixed(2)}% share at snapshot
                          </div>
                        </td>

                        <td>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{fmtUsdc(e.total)}</div>
                          <div className="text-xs text-muted" style={{ marginTop: 2 }}>
                            Deposited {fmtDateShort(e.ts)}
                          </div>
                        </td>

                        <td>
                          {e.myShare === 0n ? (
                            <span className="badge badge-muted">No tokens at snapshot</span>
                          ) : e.isClaimed ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
                              <span className="badge badge-success"><Icon name="check" size={10} /> Collected</span>
                              {e.claimTs && (
                                <span className="text-xs text-muted">{fmtDateTime(e.claimTs)}</span>
                              )}
                              {claimUrl && (
                                <a href={claimUrl} target="_blank" rel="noreferrer" className="text-xs" style={{ fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 3 }}>
                                  Tx proof <Icon name="external" size={10} />
                                </a>
                              )}
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-start" }}>
                              <span className="badge badge-gold">Pending</span>
                              <button
                                className="btn btn-primary btn-sm"
                                onClick={() => handleClaimEpoch(e)}
                                disabled={busy === `epoch-${e.id}` || busy === "claim"}
                                style={{ fontSize: 11, padding: "4px 10px" }}
                              >
                                {busy === `epoch-${e.id}` ? "Claiming…" : `Claim ${fmtUsdc(e.myShare)}`}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
