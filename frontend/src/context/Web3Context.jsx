import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { ethers } from "ethers";
import { useAuth } from "./AuthContext";
import {
  CONTRACT_ADDRESSES, NETWORK_CHAIN_ID, LOCAL_RPC_URL, SEPOLIA_RPC_URL, BACKEND_URL,
  MOCK_USDC_ABI, PROPERTY_FACTORY_ABI,
  PROPERTY_TOKEN_ABI, RENTAL_DISTRIBUTION_ABI, MARKETPLACE_ABI,
} from "../config/contracts";

const Web3Context = createContext(null);
const SANDBOX_KEY = "realchain.sandbox.role";

// ─── Read-only provider (no MetaMask needed — for browsing & Sandbox reads) ───
let _readProvider = null;
function getReadProvider() {
  if (!_readProvider) {
    const rpcUrl = NETWORK_CHAIN_ID === 84532
      ? import.meta.env.VITE_BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org"
      : LOCAL_RPC_URL;
    _readProvider = new ethers.JsonRpcProvider(rpcUrl, NETWORK_CHAIN_ID, { staticNetwork: true });
  }
  return _readProvider;
}

export function Web3Provider({ children }) {
  const { user: authUser, token: authToken, isAuthenticated, updateProfile } = useAuth();
  const [provider, setProvider]       = useState(null);
  const [signer, setSigner]           = useState(null);
  const [walletAccount, setWalletAccount] = useState(null);
  const [walletChainId, setWalletChainId] = useState(null);
  const [usdcBalance, setUsdcBalance] = useState("0");
  const [roleHint, setRoleHint]       = useState(null);
  const [connecting, setConnecting]   = useState(false);
  const [error, setError]             = useState(null);
  const [nodeOnline, setNodeOnline]   = useState(null); // null = checking, true/false

  // ── 1:1 Email <-> Wallet SIWE binding state ────────────────────────────────
  const [walletBindingStatus, setWalletBindingStatus] = useState("none");
  const [walletBindingMessage, setWalletBindingMessage] = useState("");
  const [bindingBusy, setBindingBusy] = useState(false);
  const prevAuthIdRef = useRef(authUser?.id || "");
  const pendingAccountRedirectRef = useRef(false);

  // ── 1-Click Recruiter Sandbox Mode ──────────────────────────────────────────
  const [sandboxRole, setSandboxRole] = useState(() => {
    if (typeof window === "undefined") return null;
    try {
      const v = window.sessionStorage.getItem(SANDBOX_KEY);
      return v === "owner" || v === "investor" ? v : null;
    } catch { return null; }
  });
  const [sandboxPersonas, setSandboxPersonas] = useState(() => {
    const owner = import.meta.env.VITE_DEMO_OWNER_ADDRESS || null;
    const investor = import.meta.env.VITE_DEMO_INVESTOR_ADDRESS || null;
    return {
      enabled: Boolean(owner && investor),
      owner: owner ? { role: "owner", label: "Demo Owner", address: owner } : null,
      investor: investor ? { role: "investor", label: "Demo Investor", address: investor } : null,
    };
  });

  // Hydrate sandbox personas from backend so addresses match active server keys
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await fetch(`${BACKEND_URL}/api/sandbox/personas`, {
          signal: AbortSignal.timeout?.(5_000),
        });
        if (!r.ok) return;
        const data = await r.json();
        if (!alive) return;
        if (data?.personas) {
          setSandboxPersonas({
            enabled: Boolean(data.enabled),
            owner: data.personas.owner || null,
            investor: data.personas.investor || null,
          });
        }
      } catch { /* backend offline — keep env fallbacks */ }
    })();
    return () => { alive = false; };
  }, []);

  const isSandbox = Boolean(
    sandboxRole && sandboxPersonas[sandboxRole]?.address
  );
  // Hide account data entirely when an email user tries to connect a wallet
  // already bound to another user or reserved for 1-Click Sandbox Mode.
  const isBindingBlocked = Boolean(
    isAuthenticated &&
    !isSandbox &&
    (walletBindingStatus === "conflict" || walletBindingStatus === "sandbox_reserved")
  );
  const account = isSandbox
    ? sandboxPersonas[sandboxRole].address
    : (isBindingBlocked ? null : walletAccount);
  const chainId = isSandbox ? NETWORK_CHAIN_ID : walletChainId;
  const isCorrectNetwork = isSandbox ? true : walletChainId === NETWORK_CHAIN_ID;
  const sandboxAvailable = Boolean(sandboxPersonas.enabled || (sandboxPersonas.owner && sandboxPersonas.investor));

  const navigate = useNavigate();
  const location = useLocation();

  function getExpectedNetworkConfig() {
    if (NETWORK_CHAIN_ID === 31337) {
      return {
        chainIdHex: "0x7a69",
        params: {
          chainId: "0x7a69",
          chainName: "Hardhat Local",
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: [LOCAL_RPC_URL],
        },
      };
    }

    if (NETWORK_CHAIN_ID === 11155111) {
      return {
        chainIdHex: "0xaa36a7",
        params: {
          chainId: "0xaa36a7",
          chainName: "Sepolia",
          nativeCurrency: { name: "Sepolia Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: [SEPOLIA_RPC_URL],
          blockExplorerUrls: ["https://sepolia.etherscan.io"],
        },
      };
    }

    if (NETWORK_CHAIN_ID === 84532) {
      return {
        chainIdHex: "0x14a34",
        params: {
          chainId: "0x14a34",
          chainName: "Base Sepolia",
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: [import.meta.env.VITE_BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org"],
          blockExplorerUrls: ["https://sepolia.basescan.org"],
        },
      };
    }

    return {
      chainIdHex: `0x${NETWORK_CHAIN_ID.toString(16)}`,
      params: null,
    };
  }

  // ── Check if the read RPC is reachable ──────────────────────────────────────
  useEffect(() => {
    let alive = true;
    let timer = null;

    async function checkNode() {
      try {
        const rp = getReadProvider();
        await rp.getBlockNumber();
        if (!alive) return;
        setNodeOnline(true);
      } catch {
        if (!alive) return;
        setNodeOnline(false);
        _readProvider = null;
        timer = setTimeout(checkNode, 15_000);
      }
    }

    checkNode();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, []);

  // ── Sandbox Controls ────────────────────────────────────────────────────────
  const enterSandbox = useCallback((role = "investor", { redirect = true } = {}) => {
    const next = role === "owner" ? "owner" : "investor";
    setSandboxRole(next);
    setError(null);
    setRoleHint(next === "owner" ? "Owner" : "Investor");
    try { window.sessionStorage.setItem(SANDBOX_KEY, next); } catch { /* ignore */ }
    if (redirect) {
      navigate(next === "owner" ? "/owner" : "/investor");
    }
  }, [navigate]);

  const exitSandbox = useCallback(() => {
    setSandboxRole(null);
    try { window.sessionStorage.removeItem(SANDBOX_KEY); } catch { /* ignore */ }
    if (!walletAccount) {
      setUsdcBalance("0");
      setRoleHint(null);
    }
  }, [walletAccount]);

  // ── Connect MetaMask / Privy injected wallet ────────────────────────────────
  const hydrateWallet = useCallback(async (ethereum = window.ethereum) => {
    const _provider = new ethers.BrowserProvider(ethereum);
    const _signer   = await _provider.getSigner();
    const _account  = await _signer.getAddress();
    const _network  = await _provider.getNetwork();
    setProvider(_provider);
    setSigner(_signer);
    setWalletAccount(_account);
    setWalletChainId(Number(_network.chainId));
    return { provider: _provider, signer: _signer, account: _account, chainId: Number(_network.chainId) };
  }, []);

  // ── Clear wallet state whenever the logged-in email identity changes ────────
  useEffect(() => {
    const nextAuthId = authUser?.id || "";
    if (prevAuthIdRef.current !== nextAuthId) {
      prevAuthIdRef.current = nextAuthId;
      setProvider(null);
      setSigner(null);
      setWalletAccount(null);
      setWalletChainId(null);
      setUsdcBalance("0");
      setRoleHint(null);
      setWalletBindingStatus("none");
      setWalletBindingMessage("");
      setError(null);
    }
  }, [authUser?.id]);

  // ── Verify 1:1 Email <-> Wallet binding whenever auth or wallet changes ─────
  useEffect(() => {
    if (!isAuthenticated || isSandbox || !walletAccount) {
      setWalletBindingStatus("none");
      setWalletBindingMessage("");
      return undefined;
    }

    const activeLc = walletAccount.toLowerCase();
    const savedLc = (authUser?.assetWallet || "").toLowerCase();

    if (savedLc) {
      if (savedLc === activeLc) {
        setWalletBindingStatus("verified");
        setWalletBindingMessage("");
      } else {
        setWalletBindingStatus("mismatch");
        setWalletBindingMessage(
          `This account is linked to ${savedLc.slice(0, 6)}…${savedLc.slice(-4)}, but MetaMask is on ${activeLc.slice(0, 6)}…${activeLc.slice(-4)}. Switch accounts in MetaMask to continue.`
        );
      }
      return undefined;
    }

    let alive = true;
    setWalletBindingStatus("checking");
    setWalletBindingMessage("");
    (async () => {
      try {
        const headers = authToken ? { Authorization: `Bearer ${authToken}` } : {};
        const r = await fetch(`${BACKEND_URL}/api/auth/wallet-status/${activeLc}`, { headers });
        if (!alive) return;
        if (!r.ok) {
          setWalletBindingStatus("needs_binding");
          setWalletBindingMessage("Sign a free verification message to link this wallet to your account.");
          return;
        }
        const data = await r.json();
        if (!alive) return;
        if (data?.isSandboxReserved) {
          setWalletBindingStatus("sandbox_reserved");
          setWalletBindingMessage(
            "This wallet is reserved for 1-Click Sandbox Mode. Create a personal account in MetaMask (Add Account) to link your own wallet."
          );
        } else if (data?.isLinked && !data?.ownedByCurrentUser) {
          setWalletBindingStatus("conflict");
          setWalletBindingMessage(
            `Wallet ${walletAccount.slice(0, 6)}…${walletAccount.slice(-4)} is already linked to another RealChain account. Switch to your own account in MetaMask.`
          );
        } else {
          setWalletBindingStatus("needs_binding");
          setWalletBindingMessage(
            `Sign a free verification message to permanently link ${walletAccount.slice(0, 6)}…${walletAccount.slice(-4)} to your account.`
          );
        }
      } catch {
        if (!alive) return;
        setWalletBindingStatus("needs_binding");
        setWalletBindingMessage("Sign a free verification message to link this wallet to your account.");
      }
    })();

    return () => { alive = false; };
  }, [isAuthenticated, isSandbox, walletAccount, authUser?.assetWallet, authToken]);

  // ── Cryptographic SIWE wallet linking (zero gas) ────────────────────────────
  const linkConnectedWallet = useCallback(async () => {
    if (!isAuthenticated || isSandbox || !walletAccount || !signer) {
      throw new Error("Log in and connect a MetaMask wallet first.");
    }
    setBindingBusy(true);
    setError(null);
    try {
      const nonceRes = await fetch(`${BACKEND_URL}/api/auth/nonce?wallet=${encodeURIComponent(walletAccount)}`);
      const nonceData = await nonceRes.json().catch(() => ({}));
      if (!nonceRes.ok || !nonceData?.nonce || !nonceData?.message) {
        throw new Error(nonceData?.error || "Could not start wallet verification.");
      }
      const signature = await signer.signMessage(nonceData.message);
      await updateProfile({
        assetWallet: walletAccount,
        nonce: nonceData.nonce,
        signature,
      });
      setWalletBindingStatus("verified");
      setWalletBindingMessage("");
      return true;
    } catch (e) {
      const msg = e?.code === 4001 || e?.code === "ACTION_REJECTED"
        ? "Signature cancelled in MetaMask."
        : (e?.message || "Wallet verification failed.");
      setError(msg);
      throw new Error(msg);
    } finally {
      setBindingBusy(false);
    }
  }, [isAuthenticated, isSandbox, walletAccount, signer, updateProfile]);

  const connect = useCallback(async () => {
    setError(null);
    if (!window.ethereum) {
      setError("MetaMask not detected. Install it or use 1-Click Sandbox Mode to explore.");
      return;
    }
    try {
      setConnecting(true);
      // Exit Sandbox Mode when connecting a real wallet
      setSandboxRole(null);
      try { window.sessionStorage.removeItem(SANDBOX_KEY); } catch { /* ignore */ }

      // On authenticated email sessions, force MetaMask's account picker so a
      // shared browser never silently hands Person A's cached wallet to Person B.
      if (isAuthenticated) {
        try {
          await window.ethereum.request({
            method: "wallet_requestPermissions",
            params: [{ eth_accounts: {} }],
          });
        } catch (permErr) {
          if (permErr?.code === 4001) return;
          if (permErr?.code === -32601) {
            await window.ethereum.request({ method: "eth_requestAccounts" });
          } else {
            throw permErr;
          }
        }
      } else {
        await window.ethereum.request({ method: "eth_requestAccounts" });
      }

      localStorage.removeItem("realchain-disconnected");
      await hydrateWallet(window.ethereum);
      const path = location.pathname || "/";
      if (path === "/" || path === "/login" || path === "/signup") {
        navigate("/marketplace", { replace: true });
      }
    } catch (e) {
      if (e?.code === 4001) return;
      setError(e.message || "Connection failed");
    } finally {
      setConnecting(false);
    }
  }, [hydrateWallet, navigate, location.pathname, isAuthenticated]);

  // ── Auto-restore from MetaMask on mount (skip if disconnected or wrong email binding) ─
  useEffect(() => {
    if (!window.ethereum) return undefined;
    if (localStorage.getItem("realchain-disconnected") === "1") return undefined;
    let alive = true;
    (async () => {
      try {
        const accounts = await window.ethereum.request({ method: "eth_accounts" });
        if (!alive || !accounts?.length) return;
        // When logged in with email/password, only auto-restore if MetaMask's
        // active account matches the user's cryptographically linked wallet.
        if (isAuthenticated) {
          const saved = (authUser?.assetWallet || "").toLowerCase();
          if (!saved || saved !== String(accounts[0]).toLowerCase()) return;
        }
        await hydrateWallet(window.ethereum);
      } catch {
        // Silent restore failure should not block read-only browsing.
      }
    })();
    return () => { alive = false; };
  }, [hydrateWallet, isAuthenticated, authUser?.assetWallet]);

  // ── Switch MetaMask to configured project network ─────────────────────────
  const switchToExpectedNetwork = useCallback(async () => {
    if (isSandbox) return true;
    setError(null);
    if (!window.ethereum) {
      setError("MetaMask not detected. Install it to interact with contracts.");
      return false;
    }

    const target = getExpectedNetworkConfig();

    try {
      try {
        await window.ethereum.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: target.chainIdHex }],
        });
      } catch (switchErr) {
        if (switchErr?.code === 4902 && target.params) {
          await window.ethereum.request({
            method: "wallet_addEthereumChain",
            params: [target.params],
          });
          await window.ethereum.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: target.chainIdHex }],
          });
        } else {
          throw switchErr;
        }
      }

      if (window.ethereum.selectedAddress) {
        await hydrateWallet(window.ethereum);
      } else {
        const _provider = new ethers.BrowserProvider(window.ethereum);
        const _network  = await _provider.getNetwork();
        setWalletChainId(Number(_network.chainId));
      }

      return true;
    } catch (e) {
      setError(e.message || "Failed to switch network");
      return false;
    }
  }, [hydrateWallet, isSandbox]);

  // ── Prompt MetaMask account picker ────────────────────────────────────────
  const switchAccount = useCallback(async () => {
    if (isSandbox) {
      enterSandbox(sandboxRole === "owner" ? "investor" : "owner");
      return true;
    }
    setError(null);
    if (!window.ethereum) {
      setError("MetaMask not detected. Install it to interact with contracts.");
      return false;
    }

    try {
      await window.ethereum.request({
        method: "wallet_requestPermissions",
        params: [{ eth_accounts: {} }],
      });
      await hydrateWallet(window.ethereum);
      return true;
    } catch (e) {
      if (e?.code === 4001) return;
      setError(e.message || "Failed to switch account");
      return false;
    }
  }, [hydrateWallet, isSandbox, enterSandbox, sandboxRole]);

  // ── Disconnect — clears both Sandbox and wallet state ─────────────────────
  const disconnect = useCallback(() => {
    setSandboxRole(null);
    try { window.sessionStorage.removeItem(SANDBOX_KEY); } catch { /* ignore */ }
    setProvider(null);
    setSigner(null);
    setWalletAccount(null);
    setWalletChainId(null);
    setUsdcBalance("0");
    setRoleHint(null);
    setError(null);
    localStorage.setItem("realchain-disconnected", "1");
  }, []);

  // ── Fetch USDC balance (works for BOTH Sandbox readProvider & MetaMask) ───
  const refreshUsdcBalance = useCallback(async () => {
    if (!account) { setUsdcBalance("0"); return; }
    if (!isCorrectNetwork) { setUsdcBalance("0"); return; }
    try {
      const runner = (!isSandbox && signer) ? signer : getReadProvider();
      const usdc = new ethers.Contract(CONTRACT_ADDRESSES.mockUsdc, MOCK_USDC_ABI, runner);
      const bal  = await usdc.balanceOf(account);
      setUsdcBalance((Number(bal) / 1e6).toFixed(2));
    } catch (_) {}
  }, [signer, account, isCorrectNetwork, isSandbox]);

  // ── Derive role hint ──────────────────────────────────────────────────────
  const refreshRoleHint = useCallback(async () => {
    if (!account) { setRoleHint(null); return; }
    if (isSandbox) {
      setRoleHint(sandboxRole === "owner" ? "Owner" : "Investor");
      return;
    }
    if (!isCorrectNetwork) {
      setRoleHint("Unknown");
      return;
    }
    try {
      const runner = signer || getReadProvider();
      const factory = new ethers.Contract(
        CONTRACT_ADDRESSES.propertyFactory,
        PROPERTY_FACTORY_ABI,
        runner
      );
      const count = Number(await factory.getPropertiesCount());
      const me = account.toLowerCase();
      let ownsAnyProperty = false;
      for (let i = 0; i < count; i++) {
        const p = await factory.properties(i);
        if ((p.owner || "").toLowerCase() === me) {
          ownsAnyProperty = true;
          break;
        }
      }
      setRoleHint(ownsAnyProperty ? "Owner" : "Investor");
    } catch (_) {
      setRoleHint("Unknown");
    }
  }, [account, isCorrectNetwork, signer, isSandbox, sandboxRole]);

  useEffect(() => { refreshUsdcBalance(); }, [refreshUsdcBalance]);
  useEffect(() => { refreshRoleHint(); }, [refreshRoleHint]);

  // ── MetaMask event listeners ──────────────────────────────────────────────
  useEffect(() => {
    if (!window.ethereum) return;
    const onAccounts = (accounts) => {
      if (accounts.length === 0) {
        setProvider(null);
        setWalletAccount(null);
        setSigner(null);
        setWalletChainId(null);
        setRoleHint(null);
      } else {
        pendingAccountRedirectRef.current = true;
        hydrateWallet(window.ethereum).catch((e) => setError(e.message || "Connection failed"));
      }
    };
    const onChain = (id) => setWalletChainId(parseInt(id, 16));
    window.ethereum.on("accountsChanged", onAccounts);
    window.ethereum.on("chainChanged", onChain);
    return () => {
      window.ethereum.removeListener("accountsChanged", onAccounts);
      window.ethereum.removeListener("chainChanged", onChain);
    };
  }, [hydrateWallet]);

  // ── Auto-redirect when switching MetaMask accounts in wallet-only mode ─────
  useEffect(() => {
    if (!pendingAccountRedirectRef.current) return;
    if (isSandbox || isAuthenticated || !account || !roleHint || roleHint === "Unknown") return;
    pendingAccountRedirectRef.current = false;
    const p = location.pathname;
    if (roleHint === "Owner" && (p === "/investor" || p === "/dividends")) {
      navigate("/owner", { replace: true });
    } else if (roleHint === "Investor" && (p === "/owner" || p === "/admin")) {
      navigate("/investor", { replace: true });
    }
  }, [account, roleHint, isSandbox, isAuthenticated, location.pathname, navigate]);

  // ── Contract getters ──────────────────────────────────────────────────────
  const getFactory = () =>
    signer ? new ethers.Contract(CONTRACT_ADDRESSES.propertyFactory, PROPERTY_FACTORY_ABI, signer) : null;

  const getUsdc = () =>
    signer ? new ethers.Contract(CONTRACT_ADDRESSES.mockUsdc, MOCK_USDC_ABI, signer) : null;

  const getPropertyContracts = (addresses) => ({
    token:  new ethers.Contract(addresses.propertyToken,      PROPERTY_TOKEN_ABI,      signer),
    rental: new ethers.Contract(addresses.rentalDistribution, RENTAL_DISTRIBUTION_ABI, signer),
    market: new ethers.Contract(addresses.marketplace,        MARKETPLACE_ABI,         signer),
  });

  const getReadFactory = () =>
    new ethers.Contract(CONTRACT_ADDRESSES.propertyFactory, PROPERTY_FACTORY_ABI, getReadProvider());

  const getReadPropertyContracts = (addresses) => ({
    token:  new ethers.Contract(addresses.propertyToken,      PROPERTY_TOKEN_ABI,      getReadProvider()),
    rental: new ethers.Contract(addresses.rentalDistribution, RENTAL_DISTRIBUTION_ABI, getReadProvider()),
    market: new ethers.Contract(addresses.marketplace,        MARKETPLACE_ABI,         getReadProvider()),
  });

  // ── Format helpers ────────────────────────────────────────────────────────
  const toFiniteNumber = (raw, fallback = 0) => {
    if (raw === null || raw === undefined || raw === "") return fallback;
    const n = typeof raw === "bigint" ? Number(raw) : Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };
  const fmtUsdc = (raw) => `$${(toFiniteNumber(raw) / 1e6).toFixed(2)}`;
  const fmtProp = (raw) => {
    try { return Number(ethers.formatEther(raw ?? 0n)).toFixed(2); }
    catch { return "0.00"; }
  };
  const fmtAddr = (addr) => addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "";
  const fmtInr  = (raw) => `₹${(toFiniteNumber(raw) / 100).toLocaleString("en-IN")}`;

  return (
    <Web3Context.Provider value={{
      provider, signer, account, rawWalletAccount: walletAccount, chainId,
      isCorrectNetwork, usdcBalance, roleHint, connecting, error, nodeOnline,
      // 1:1 Email <-> Wallet binding controls
      walletBindingStatus, walletBindingMessage, bindingBusy, linkConnectedWallet,
      // Sandbox controls
      isSandbox, sandboxRole, sandboxAvailable, sandboxPersonas,
      enterSandbox, exitSandbox,
      // Wallet controls
      connect, refreshUsdcBalance, switchToExpectedNetwork, switchAccount, disconnect,
      getReadProvider,
      getFactory, getUsdc, getPropertyContracts,
      getReadFactory, getReadPropertyContracts,
      fmtUsdc, fmtProp, fmtAddr, fmtInr,
    }}>
      {children}
    </Web3Context.Provider>
  );
}

export const useWeb3 = () => {
  const ctx = useContext(Web3Context);
  if (!ctx) throw new Error("useWeb3 must be used inside Web3Provider");
  return ctx;
};
