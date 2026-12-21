import React, { useState } from "react";
import Icon from "./Icon";
import { useWeb3 } from "../context/Web3Context";
import { useToast } from "./Toast";
import { BACKEND_URL } from "../config/contracts";

// ─────────────────────────────────────────────────────────────────────────────
// FaucetPanel — onboarding helpers for recruiters & developers.
//   1. 1-Click Sandbox Mode (no MetaMask or test ETH needed)
//   2. Mint 100 MockUSDC (backend faucet, 1h cooldown per wallet)
//   3. Base Sepolia test ETH faucet (for direct MetaMask users)
// ─────────────────────────────────────────────────────────────────────────────

export default function FaucetPanel({ onClose }) {
  const { account, connect, refreshUsdcBalance, enterSandbox, sandboxAvailable } = useWeb3();
  const { toast } = useToast();
  const [loadingMint, setLoadingMint] = useState(false);

  async function handleMintUsdc() {
    if (!account) { connect(); return; }
    setLoadingMint(true);
    try {
      const r = await fetch(`${BACKEND_URL}/api/faucet/usdc`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: account }),
      });
      if (!r.ok) {
        const txt = await r.text();
        throw new Error(txt || `HTTP ${r.status}`);
      }
      toast.success("Minted 100 USDC", { msg: "Check your wallet — funds arriving on-chain." });
      setTimeout(() => refreshUsdcBalance?.(), 1500);
    } catch (e) {
      toast.error("Faucet unavailable", { msg: e.message?.slice(0, 140) || "Try again in a minute." });
    } finally {
      setLoadingMint(false);
    }
  }

  return (
    <div className="faucet-card" role="region" aria-label="Sandbox and test fund helpers">
      <div className="flex items-center justify-between" style={{ marginBottom: 8 }}>
        <div>
          <h2 style={{ fontSize: 18, fontWeight: 700, letterSpacing: "-0.01em" }}>
            <Icon name="faucet" size={18} style={{ verticalAlign: "-3px", marginRight: 8 }} />
            Quick-start sandbox & test funds
          </h2>
          <p className="text-sm text-muted" style={{ marginTop: 4 }}>
            No MetaMask? Try 1-Click Sandbox Mode. Using your own wallet? Grab test USDC &amp; Base Sepolia ETH below.
          </p>
        </div>
        {onClose && (
          <button className="icon-btn" aria-label="Dismiss" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        )}
      </div>

      <div className="faucet-grid">
        <div className="faucet-tile">
          <div className="faucet-tile-head">
            <Icon name="bolt" size={16} className="text-accent" />
            1-Click Sandbox Mode
          </div>
          <div className="faucet-tile-meta">
            Switch between pre-funded Demo Owner &amp; Demo Investor wallets backed by real Base Sepolia transactions — zero extension needed.
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              className="btn btn-primary btn-sm"
              disabled={!sandboxAvailable}
              onClick={() => enterSandbox("investor")}
            >
              Demo Investor
            </button>
            <button
              className="btn btn-secondary btn-sm"
              disabled={!sandboxAvailable}
              onClick={() => enterSandbox("owner")}
            >
              Demo Owner
            </button>
          </div>
        </div>

        <div className="faucet-tile">
          <div className="faucet-tile-head">
            <Icon name="dollar" size={16} className="text-success" />
            100 Mock USDC
          </div>
          <div className="faucet-tile-meta">
            Mints 100 Base Sepolia MockUSDC straight to the active wallet. Rate-limited to one request per wallet per hour.
          </div>
          <button
            className="btn btn-success btn-sm"
            onClick={handleMintUsdc}
            disabled={loadingMint}
          >
            {loadingMint ? <><span className="spinner" style={{ width: 12, height: 12, borderWidth: 1.5 }} /> Minting…</> : <>Mint 100 USDC <Icon name="arrowRight" size={13} /></>}
          </button>
        </div>

        <div className="faucet-tile">
          <div className="faucet-tile-head">
            <Icon name="drop" size={16} className="text-gold" />
            Base Sepolia test ETH
          </div>
          <div className="faucet-tile-meta">
            Using your own MetaMask wallet? Grab a tiny amount of free Base Sepolia ETH for L2 transaction fees.
          </div>
          <a
            href="https://www.alchemy.com/faucets/base-sepolia"
            target="_blank"
            rel="noreferrer"
            className="btn btn-secondary btn-sm"
          >
            Open ETH faucet <Icon name="external" size={13} />
          </a>
        </div>
      </div>
    </div>
  );
}
