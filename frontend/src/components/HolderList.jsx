import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import Icon from "./Icon";
import { useWeb3 } from "../context/Web3Context";
import { BACKEND_URL } from "../config/contracts";
import { explorerUrlForAddress } from "./ScreenPrimitives";

// ─────────────────────────────────────────────────────────────────────────────
// HolderList — top token holders for a single PropertyToken contract.
//
// Strategy:
//   1. Try the indexer-backed `GET /api/properties/:id/holders` first (O(1)).
//   2. Fall back to replaying ERC20 Transfer logs via the dedicated app read
//      provider (`getReadProvider()`, NOT a potentially locked/wrong-chain
//      `window.ethereum` MetaMask provider).
//   3. Resolve human-readable wallet labels from `GET /api/users/labels` plus
//      local Sandbox / Owner / You rules so holders never appear nameless.
// ─────────────────────────────────────────────────────────────────────────────

const TRANSFER_TOPIC = ethers.id("Transfer(address,address,uint256)");
const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
];

const LOCAL_FALLBACK_LABELS = (() => {
  const m = {};
  const add = (addr, entry) => {
    if (!addr || typeof addr !== "string") return;
    const key = addr.trim().toLowerCase();
    if (/^0x[a-f0-9]{40}$/.test(key)) m[key] = entry;
  };
  add(import.meta.env.VITE_DEMO_OWNER_ADDRESS, { label: "Demo Owner", role: "owner", tag: "Sandbox" });
  add(import.meta.env.VITE_DEMO_INVESTOR_ADDRESS, { label: "Demo Investor", role: "investor", tag: "Sandbox" });
  add("0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266", { label: "Demo Owner", role: "owner", tag: "Sandbox" });
  add("0x70997970c51812dc3a010c7d01b50e0d17dc79c8", { label: "Demo Investor", role: "investor", tag: "Sandbox" });
  return m;
})();

export default function HolderList({ propertyId, tokenAddress, ownerAddress, limit = 10 }) {
  const { account, fmtAddr, fmtProp, getReadProvider } = useWeb3();
  const [holders, setHolders] = useState(null);
  const [labels, setLabels] = useState(LOCAL_FALLBACK_LABELS);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [source, setSource] = useState(null); // "indexer" | "on-chain"
  const [refreshTick, setRefreshTick] = useState(0);

  // Re-fetch immediately after any purchase/listing/transfer tx dispatched in app
  useEffect(() => {
    const onTx = () => setRefreshTick((t) => t + 1);
    window.addEventListener("realchain:tx", onTx);
    return () => window.removeEventListener("realchain:tx", onTx);
  }, []);

  useEffect(() => {
    if (!tokenAddress) return undefined;
    let alive = true;
    setLoading(true);
    setError(null);

    (async () => {
      // Always use the app's configured network read provider (Base Sepolia or Localhost).
      // Previously this used window.ethereum, which broke Sandbox/read-only views whenever
      // MetaMask was locked or switched to Ethereum Mainnet.
      const provider = getReadProvider();

      // Fetch human-readable holder labels in parallel (fail-soft).
      const labelsPromise = fetch(`${BACKEND_URL}/api/users/labels`)
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({}));

      let tokenDeployed = false;
      try {
        const code = await provider.getCode(tokenAddress);
        tokenDeployed = !!code && code !== "0x" && code !== "0x0";
      } catch { tokenDeployed = false; }

      const safeTotalSupply = async () => {
        if (!tokenDeployed) return 0n;
        try {
          const token = new ethers.Contract(tokenAddress, ERC20_ABI, provider);
          return await token.totalSupply();
        } catch { return 0n; }
      };

      // 1) Try backend indexer first — fast O(1) Mongo lookup.
      if (propertyId !== undefined && propertyId !== null) {
        try {
          const r = await fetch(`${BACKEND_URL}/api/properties/${propertyId}/holders?limit=${limit}`);
          if (r.ok) {
            const data = await r.json();
            const rows = Array.isArray(data?.holders) ? data.holders : Array.isArray(data) ? data : [];
            if (rows.length > 0) {
              const [totalSupply, apiLabels] = await Promise.all([safeTotalSupply(), labelsPromise]);
              if (!alive) return;
              const enriched = rows.map((row) => {
                const bal = (() => { try { return BigInt(row.balance); } catch { return 0n; } })();
                const pct = (typeof row.sharePct === "number")
                  ? row.sharePct
                  : (totalSupply > 0n ? (Number(bal) / Number(totalSupply)) * 100 : 0);
                return { address: String(row.wallet || "").toLowerCase(), balance: bal, pct };
              });
              setLabels({ ...LOCAL_FALLBACK_LABELS, ...(apiLabels || {}) });
              setHolders(enriched);
              setSource("indexer");
              setLoading(false);
              return;
            }
          }
        } catch { /* indexer offline — fall through to on-chain */ }
      }

      // 2) On-chain fallback — replay Transfer events using app read provider.
      if (!tokenDeployed) {
        const apiLabels = await labelsPromise;
        if (alive) {
          setLabels({ ...LOCAL_FALLBACK_LABELS, ...(apiLabels || {}) });
          setHolders([]);
          setSource("on-chain");
          setLoading(false);
        }
        return;
      }

      try {
        // Public RPCs cap eth_getLogs aggressively (e.g. Base Sepolia public RPC = 200 blocks).
        // Start with 1,900 and adapt automatically if the provider advertises a smaller cap.
        let chunk = 1_900;
        const maxChunks = 30;
        const latest = await provider.getBlockNumber();
        const logs = [];
        let toBlock = latest;
        for (let i = 0; i < maxChunks && toBlock >= 0; i++) {
          const fromBlock = Math.max(0, toBlock - chunk + 1);
          try {
            const batch = await provider.getLogs({
              address: tokenAddress,
              topics: [TRANSFER_TOPIC],
              fromBlock,
              toBlock,
            });
            logs.push(...batch);
            if (fromBlock === 0) break;
            toBlock = fromBlock - 1;
          } catch (chunkErr) {
            const msg = String(chunkErr?.error?.message || chunkErr?.message || "");
            const capMatch = msg.match(/limited to a (\d+) range/i) || msg.match(/max block range (\d+)/i);
            if (capMatch) {
              const cap = Math.max(10, Number(capMatch[1]));
              if (cap < chunk) {
                chunk = cap;
                i--; // retry same toBlock with the discovered cap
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

        const balances = new Map();
        for (const log of logs) {
          if (!log?.topics || log.topics.length < 3) continue;
          const from = ethers.getAddress("0x" + log.topics[1].slice(26)).toLowerCase();
          const to = ethers.getAddress("0x" + log.topics[2].slice(26)).toLowerCase();
          const amt = BigInt(log.data || "0x0");
          if (from !== "0x0000000000000000000000000000000000000000") {
            balances.set(from, (balances.get(from) ?? 0n) - amt);
          }
          if (to !== "0x0000000000000000000000000000000000000000") {
            balances.set(to, (balances.get(to) ?? 0n) + amt);
          }
        }

        // Safety net: ensure the property owner balance is always checked directly
        // even if the genesis mint event fell outside the log scan window.
        const token = new ethers.Contract(tokenAddress, ERC20_ABI, provider);
        if (ownerAddress && !balances.has(ownerAddress.toLowerCase())) {
          try {
            const ownerBal = await token.balanceOf(ownerAddress);
            if (ownerBal > 0n) balances.set(ownerAddress.toLowerCase(), ownerBal);
          } catch { /* ignore */ }
        }
        // Also ensure currently connected wallet appears if holding tokens
        if (account && !balances.has(account.toLowerCase())) {
          try {
            const myBal = await token.balanceOf(account);
            if (myBal > 0n) balances.set(account.toLowerCase(), myBal);
          } catch { /* ignore */ }
        }

        const ranked = [...balances.entries()]
          .filter(([, bal]) => bal > 0n)
          .sort((a, b) => (b[1] > a[1] ? 1 : -1))
          .slice(0, limit);

        const [totalSupply, apiLabels] = await Promise.all([safeTotalSupply(), labelsPromise]);
        const enriched = ranked.map(([address, balance]) => ({
          address,
          balance,
          pct: totalSupply > 0n ? (Number(balance) / Number(totalSupply)) * 100 : 0,
        }));

        if (alive) {
          setLabels({ ...LOCAL_FALLBACK_LABELS, ...(apiLabels || {}) });
          setHolders(enriched);
          setSource("on-chain");
        }
      } catch (e) {
        if (alive) setError(e?.message || "Could not load holders");
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => { alive = false; };
  }, [propertyId, tokenAddress, ownerAddress, account, limit, refreshTick, getReadProvider]);

  const ownerLc = (ownerAddress || "").toLowerCase();
  const meLc = (account || "").toLowerCase();

  function resolveHolderInfo(address) {
    const lc = address.toLowerCase();
    const meta = labels[lc] || null;
    const isOwner = lc === ownerLc;
    const isMe = lc === meLc;
    const displayName = meta?.label
      || (isOwner ? "Property Owner" : `Investor #${lc.slice(-4).toUpperCase()}`);
    return {
      displayName,
      tag: meta?.tag || null,
      isOwner,
      isMe,
    };
  }

  if (loading) {
    return <div className="skeleton" style={{ height: 220 }} />;
  }

  if (error) {
    return (
      <div className="banner banner-warn">
        <Icon name="info" size={14} /> Could not pull holder list: {error}
      </div>
    );
  }

  if (!holders || holders.length === 0) {
    return (
      <div className="empty-state" style={{ padding: 32 }}>
        <span className="emoji" style={{ width: 56, height: 56 }}><Icon name="users" size={20} /></span>
        <h3>No holders yet</h3>
        <p>Once tokens are bought, holders will appear here.</p>
      </div>
    );
  }

  return (
    <div className="card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 16px", borderBottom: "1px solid var(--border-soft)" }}>
        <div style={{ fontSize: "var(--text-sm)", fontWeight: 600 }}>Top {holders.length} holders</div>
        {source && (
          <span className={`badge ${source === "indexer" ? "badge-success" : "badge-muted"}`} title={source === "indexer" ? "From backend indexer" : "Replayed from chain logs"}>
            <Icon name={source === "indexer" ? "check" : "history"} size={11} />
            {source === "indexer" ? "indexed" : "on-chain"}
          </span>
        )}
      </div>
      <div className="table-wrap" style={{ border: "none" }}>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Holder</th>
              <th>Balance</th>
              <th>Ownership</th>
              <th>Role / Tag</th>
            </tr>
          </thead>
          <tbody>
            {holders.map((h, i) => {
              const info = resolveHolderInfo(h.address);
              const explorerUrl = explorerUrlForAddress(h.address);
              return (
                <tr key={h.address}>
                  <td className="text-muted text-sm">{i + 1}</td>
                  <td>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>{info.displayName}</div>
                    <div className="font-mono text-xs text-muted" style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
                      <span>{fmtAddr(h.address)}</span>
                      {explorerUrl && (
                        <a href={explorerUrl} target="_blank" rel="noreferrer" title="View wallet on explorer" style={{ color: "var(--fg-muted)" }}>
                          <Icon name="external" size={10} />
                        </a>
                      )}
                    </div>
                  </td>
                  <td className="font-bold">{fmtProp(h.balance)} PROP</td>
                  <td>
                    <div className="holder-bar" aria-hidden="true">
                      <div className="holder-bar-fill" style={{ width: `${Math.min(100, h.pct)}%` }} />
                    </div>
                    <span className="text-xs text-muted">{h.pct.toFixed(2)}%</span>
                  </td>
                  <td>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {info.isOwner && <span className="badge badge-gold">Property Owner</span>}
                      {!info.isOwner && <span className="badge badge-muted">Investor</span>}
                      {info.isMe && <span className="badge badge-success">You</span>}
                      {info.tag === "Sandbox" && <span className="badge badge-accent">Sandbox</span>}
                      {info.tag === "Verified" && <span className="badge badge-success">Verified</span>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
