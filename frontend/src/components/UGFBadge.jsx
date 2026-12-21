import React from "react";
import Icon from "./Icon";
import { useWeb3 } from "../context/Web3Context";

// ─────────────────────────────────────────────────────────────────────────────
// Network/Execution badge (replaces legacy UGF mock-USD badge).
// Honestly communicates whether actions sign via Sandbox Testnet Signer or
// the user's own MetaMask/Privy wallet on Base Sepolia L2.
// ─────────────────────────────────────────────────────────────────────────────

export default function UGFBadge({ className = "" }) {
  const { isSandbox } = useWeb3();
  if (isSandbox) {
    return (
      <span className={`ugf-badge ${className}`} role="status">
        <span className="gem"><Icon name="bolt" size={11} /></span>
        Sandbox Testnet Signer · No MetaMask needed
      </span>
    );
  }
  return (
    <span className={`eth-badge ${className}`} role="status">
      <Icon name="shield" size={12} />
      Base Sepolia L2 · Direct wallet signature
    </span>
  );
}
