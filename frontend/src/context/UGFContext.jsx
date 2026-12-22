import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
} from "react";
import { ethers } from "ethers";
import { useAuth } from "./AuthContext";
import { useWeb3 } from "./Web3Context";
import { BACKEND_URL, NETWORK_CHAIN_ID } from "../config/contracts";

// ─────────────────────────────────────────────────────────────────────────────
// Transaction Execution Context (formerly UGFContext).
//
// The third-party UGF relayer SDK was removed so RealChain has zero external
// sponsor dependencies. Hook name `useUGF` is preserved to keep imports stable.
//
// Routing:
//   - Sandbox Mode (no MetaMask needed): posts allowlisted actions to
//     POST /api/sandbox/execute, which signs on-chain with the pre-funded
//     Demo Owner or Demo Investor server wallet and handles ERC-20 allowances.
//   - Wallet Mode (MetaMask / Privy): executes directly via signer.sendTransaction.
// ─────────────────────────────────────────────────────────────────────────────

const UGFCtx = createContext(null);
const APPROVE_ABI = ["function approve(address,uint256) returns (bool)"];

const SANDBOX_ACTIONS = new Set([
  "createProperty",
  "approveMarketplace",
  "depositRental",
  "claimAll",
  "claimEpoch",
  "buyFromOwner",
  "createListing",
  "buyFromListing",
  "cancelListing",
]);

function serializeArg(v) {
  return typeof v === "bigint" ? v.toString() : v;
}

export function UGFContextProvider({ children }) {
  const { isAuthenticated } = useAuth();
  const { signer, account, isSandbox, sandboxRole, walletBindingStatus, walletBindingMessage, getReadFactory } = useWeb3();

  const resolvePropertyId = useCallback(async (target) => {
    const factory = getReadFactory();
    const count = Number(await factory.getPropertiesCount());
    const needle = String(target || "").toLowerCase();
    for (let i = 0; i < count; i++) {
      const p = await factory.properties(i);
      if (
        (p.propertyToken || "").toLowerCase() === needle ||
        (p.rentalDistribution || "").toLowerCase() === needle ||
        (p.marketplace || "").toLowerCase() === needle
      ) {
        return i;
      }
    }
    throw new Error("Could not resolve property for sandbox transaction");
  }, [getReadFactory]);

  const ugfExecute = useCallback(async (target, abi, fnName, args = [], opts = {}) => {
    // ── Path 1: 1-Click Sandbox Signer (zero MetaMask needed) ──────────────
    if (isSandbox) {
      if (!SANDBOX_ACTIONS.has(fnName)) {
        throw new Error(`Action "${fnName}" is not supported in Sandbox Mode`);
      }
      const propertyId = opts.propertyId != null
        ? Number(opts.propertyId)
        : fnName === "createProperty"
          ? null
          : await resolvePropertyId(target);

      const res = await fetch(`${BACKEND_URL}/api/sandbox/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          persona: sandboxRole,
          action: fnName,
          propertyId,
          args: args.map(serializeArg),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `Sandbox transaction failed (HTTP ${res.status})`);
      }
      return {
        hash: data.hash || data.transactionHash,
        transactionHash: data.transactionHash || data.hash,
        status: data.status ?? 1,
        gasMethod: "sandbox",
      };
    }

    // ── Path 2: Direct MetaMask / Privy Wallet Signer ──────────────────────
    if (isAuthenticated && !isSandbox && walletBindingStatus !== "verified") {
      throw new Error(
        walletBindingMessage || "Please verify and match your linked wallet before submitting transactions."
      );
    }
    if (!signer) throw new Error("Connect your wallet or enter Sandbox Mode first");
    const iface = new ethers.Interface(abi);
    const data = iface.encodeFunctionData(fnName, args);
    const value = opts.value ?? 0n;
    const sent = await signer.sendTransaction({ to: target, data, value });
    return sent.wait();
  }, [signer, isSandbox, sandboxRole, resolvePropertyId, isAuthenticated, walletBindingStatus, walletBindingMessage]);

  const ugfApprove = useCallback(async (tokenAddress, spender, amount, opts = {}) => {
    // Sandbox backend automatically checks & approves ERC-20 allowances server-side
    if (isSandbox) {
      if (opts.propertyId != null && opts.explicitApproveOwner) {
        return ugfExecute(tokenAddress, opts.abi || APPROVE_ABI, "approveMarketplace", [], opts);
      }
      return { skipped: true, status: 1, gasMethod: "sandbox" };
    }
    return ugfExecute(tokenAddress, opts.abi || APPROVE_ABI, "approve", [spender, amount], opts);
  }, [isSandbox, ugfExecute]);

  // Quote placeholder preserved for API compatibility
  const getQuote = useCallback(async () => null, []);

  const logTx = useCallback(async (payload) => {
    try {
      if (BACKEND_URL) {
        await fetch(`${BACKEND_URL}/api/transactions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chainId: NETWORK_CHAIN_ID,
            from: account || null,
            ...payload,
            gasMethod: isSandbox ? "sandbox" : (payload?.gasMethod || "eth"),
          }),
        });
      }
    } catch (_) {
      // Backend is optional during offline RPC demos.
    }
    try {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("realchain:tx", { detail: payload }));
      }
    } catch (_) { /* ignore */ }
  }, [account, isSandbox]);

  const value = useMemo(() => ({
    isUGFEnabled: false,
    setUGFEnabled: () => {},
    sdkReady: true,
    isSandbox,
    gasMethod: isSandbox ? "sandbox" : "eth",
    ugfExecute,
    ugfApprove,
    getQuote,
    logTx,
  }), [isSandbox, ugfExecute, ugfApprove, getQuote, logTx]);

  return <UGFCtx.Provider value={value}>{children}</UGFCtx.Provider>;
}

export function useUGF() {
  const ctx = useContext(UGFCtx);
  if (!ctx) throw new Error("useUGF must be used inside UGFContextProvider");
  return ctx;
}

export default UGFContextProvider;
