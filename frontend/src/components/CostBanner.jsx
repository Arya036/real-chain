import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import Icon from "./Icon";
import { useWeb3 } from "../context/Web3Context";
import useMarketPrice from "../hooks/useMarketPrice";

// ─────────────────────────────────────────────────────────────────────────────
// CostBanner — shows real-time estimated Base Sepolia L2 gas cost (or notes
// that Sandbox Mode signs using the pre-funded testnet demo wallet).
// ─────────────────────────────────────────────────────────────────────────────

export default function CostBanner({ target, abi, fnName, args = [], value = 0n, estimate, className = "" }) {
  const { provider, account, isSandbox } = useWeb3();
  const ethUsdRate = useMarketPrice();
  const [ethCost, setEthCost] = useState(null);
  const [gasUnits, setGasUnits] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const iface = new ethers.Interface(abi);
        const data = iface.encodeFunctionData(fnName, args);
        const tx = { to: target, data, value, from: account || undefined };
        const rp = provider || null;

        let gas = estimate;
        try {
          if (rp && account) gas = await rp.estimateGas(tx);
        } catch (_) { /* keep estimate fallback */ }
        if (!gas) gas = 120_000n;

        let gasPrice = 6_000_000n; // ~0.006 gwei typical Base Sepolia L2
        try {
          if (rp) {
            const raw = await rp.send("eth_gasPrice", []);
            gasPrice = BigInt(raw);
          }
        } catch (_) { /* keep default */ }

        const wei = gas * gasPrice;
        const eth = Number(ethers.formatEther(wei));
        const usd = eth * (ethUsdRate || 2000);
        if (!cancelled) {
          setEthCost(usd);
          setGasUnits(Number(gas));
        }
      } catch (_) {
        if (!cancelled) { setEthCost(null); setGasUnits(null); }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, fnName, JSON.stringify(args?.map(String)), account, ethUsdRate]);

  const fmtUsd = (n) => {
    if (n == null) return "—";
    if (n < 0.01 && n > 0) return "< $0.01";
    return `$${n.toFixed(2)}`;
  };

  return (
    <div className={`cost-banner ${className}`} role="group" aria-label="Estimated network fee">
      <div className="cost-row is-active">
        <div className="cost-label">
          <Icon name={isSandbox ? "bolt" : "shield"} size={12} />{" "}
          {isSandbox ? "Sandbox Testnet Signer (free for demo)" : "Estimated Base Sepolia L2 fee"}
        </div>
        <div className="cost-value tabular">{isSandbox ? "$0.00" : fmtUsd(ethCost)}</div>
        <div className="cost-meta">
          <Icon name="check" size={11} />{" "}
          {gasUnits ? `~${gasUnits.toLocaleString()} gas units` : "estimating…"}
          <span className="text-muted"> · Base Sepolia L2</span>
        </div>
      </div>
    </div>
  );
}
