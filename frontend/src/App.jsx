import React, { useState, useEffect, useRef } from "react";
import { Routes, Route, NavLink, Navigate, useNavigate } from "react-router-dom";
import { useAuth } from "./context/AuthContext";
import { useWeb3 } from "./context/Web3Context";
import { useUGF } from "./context/UGFContext";
import { useSmartAgent } from "./context/SmartAgentContext";
import { useTheme } from "./context/ThemeContext";
import Icon from "./components/Icon";
import Logo from "./components/Logo";
import Switch from "./components/Switch";
import GasIndicator from "./components/GasIndicator";
import NotificationBell from "./components/NotificationBell";
import { BACKEND_URL } from "./config/contracts";

import Landing from "./pages/Landing";
import AuthPage from "./pages/AuthPage";
import Home from "./pages/Home";
import Property from "./pages/Property";
// Portfolio merged into InvestorDashboard — /portfolio now redirects
import Dividends from "./pages/Dividends";
import OwnerDashboard from "./pages/OwnerDashboard";
import InvestorDashboard from "./pages/InvestorDashboard";
// TenantDashboard removed — /tenant redirects to /investor
import Watchlist from "./pages/Watchlist";
import Analytics from "./pages/Analytics";
import Activity from "./pages/Activity";
import DemoWalkthrough from "./pages/DemoWalkthrough";
import About from "./pages/About";

// ─────────────────────────────────────────────────────────────────────────────
// Navbar — Positivus-style: white bar, black text, lime accent, rounded buttons.
// Wallet connect now also pings POST /api/users/connect so the backend has a
// row even before the user ever logs a transaction.
// ─────────────────────────────────────────────────────────────────────────────

function Navbar() {
  const { user: authUser, isAuthenticated, logout, dashboardForRole } = useAuth();
  const {
    account, usdcBalance, connecting, connect, error, fmtAddr,
    isCorrectNetwork, roleHint, switchToExpectedNetwork, switchAccount, disconnect,
    walletBindingStatus, walletBindingMessage, bindingBusy, linkConnectedWallet,
    isSandbox, sandboxRole, sandboxAvailable, enterSandbox, exitSandbox,
  } = useWeb3();
  const navigate = useNavigate();
  const [walletOpen, setWalletOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const walletWrapRef = useRef(null);

  // Close wallet dropdown on outside click
  useEffect(() => {
    if (!walletOpen) return undefined;
    function onDown(e) {
      if (walletWrapRef.current && !walletWrapRef.current.contains(e.target)) setWalletOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [walletOpen]);
  const { isUGFEnabled, setUGFEnabled } = useUGF();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const settingsWrapRef = useRef(null);

  // Close the settings popover when the user clicks outside of it. Using a
  // document-level mousedown listener instead of the gear button's onBlur is
  // important — onBlur was firing when focus moved into form controls inside
  // the popover (selects, inputs), which closed the popover on first click.
  useEffect(() => {
    if (!settingsOpen) return undefined;
    function handleDocMouseDown(e) {
      if (settingsWrapRef.current && !settingsWrapRef.current.contains(e.target)) {
        setSettingsOpen(false);
      }
    }
    function handleEsc(e) {
      if (e.key === "Escape") setSettingsOpen(false);
    }
    document.addEventListener("mousedown", handleDocMouseDown);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleDocMouseDown);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [settingsOpen]);

  // Persist the connected wallet to the backend (best-effort, deduplicated).
  const lastReportedRef = useRef("");
  useEffect(() => {
    if (!account) { lastReportedRef.current = ""; return; }
    const key = `${account.toLowerCase()}:${(roleHint || "unknown").toLowerCase()}`;
    if (lastReportedRef.current === key) return;
    lastReportedRef.current = key;
    fetch(`${BACKEND_URL}/api/users/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wallet: account, role: (roleHint || "unknown").toLowerCase() }),
    }).catch(() => { /* backend may be offline */ });
  }, [account, roleHint]);

  async function handleSwitch() {
    setSwitching(true);
    try { await switchToExpectedNetwork(); } finally { setSwitching(false); }
  }

  const dashboardHref = isSandbox
    ? (sandboxRole === "owner" ? "/owner" : "/investor")
    : isAuthenticated
      ? dashboardForRole(authUser?.role)
      : roleHint === "Owner" ? "/owner" : "/investor";
  const isOwnerSession = isAuthenticated && authUser?.role === "owner";
  const isOwnerNav = isSandbox
    ? sandboxRole === "owner"
    : (isOwnerSession || (!isAuthenticated && roleHint === "Owner"));
  const authRoleLabel = authUser?.role === "owner" ? "Owner" : "Investor";

  return (
    <>
      <nav className="navbar">
        <div className="navbar-inner">
          <NavLink to="/" aria-label="RealChain home">
            <Logo size={36} />
          </NavLink>

          <div className="navbar-nav" role="navigation" aria-label="Primary">
            <NavLink to="/marketplace" className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
              Marketplace
            </NavLink>
            {(account || isAuthenticated) && (
              <NavLink to={dashboardHref} className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
                Dashboard
              </NavLink>
            )}
            {!isOwnerNav && (account || isAuthenticated) && (
              <NavLink to="/dividends" className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
                Rent history
              </NavLink>
            )}
            <NavLink to="/demo" className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
              Demo
            </NavLink>
            <NavLink to="/about" className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}>
              About
            </NavLink>
          </div>

          <div className="navbar-actions">
            {/* Live gas pill when Smart Agent gas optimizer is enabled */}
            <GasIndicator />

            {/* Hamburger button — visible only on mobile via CSS */}
            <button
              className="hamburger-btn"
              onClick={() => setMobileOpen((o) => !o)}
              aria-label={mobileOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileOpen}
            >
              <span className={`hamburger-line ${mobileOpen ? "is-open" : ""}`} />
            </button>

            {/* ── 1-Click Recruiter Sandbox Switcher ────────────────── */}
            {isSandbox ? (
              <div
                style={{
                  display: "inline-flex", alignItems: "center", gap: 4,
                  padding: "3px 4px", borderRadius: 999,
                  background: "var(--accent-lime, #B9FF66)",
                  border: "1px solid #191A23", fontSize: 12, fontWeight: 700,
                }}
                role="group"
                aria-label="Sandbox role switcher"
              >
                <span style={{ padding: "0 6px", color: "#191A23", fontSize: 11 }}>Sandbox</span>
                <button
                  type="button"
                  onClick={() => enterSandbox("owner")}
                  style={{
                    padding: "3px 9px", borderRadius: 999, border: "none", cursor: "pointer",
                    fontSize: 11, fontWeight: 700,
                    background: sandboxRole === "owner" ? "#191A23" : "transparent",
                    color: sandboxRole === "owner" ? "#fff" : "#191A23",
                  }}
                >
                  Owner
                </button>
                <button
                  type="button"
                  onClick={() => enterSandbox("investor")}
                  style={{
                    padding: "3px 9px", borderRadius: 999, border: "none", cursor: "pointer",
                    fontSize: 11, fontWeight: 700,
                    background: sandboxRole === "investor" ? "#191A23" : "transparent",
                    color: sandboxRole === "investor" ? "#fff" : "#191A23",
                  }}
                >
                  Investor
                </button>
                <button
                  type="button"
                  onClick={exitSandbox}
                  title="Exit Sandbox Mode"
                  aria-label="Exit Sandbox Mode"
                  style={{
                    padding: "3px 7px", borderRadius: 999, border: "none", cursor: "pointer",
                    background: "transparent", color: "#191A23", fontSize: 12, lineHeight: 1,
                  }}
                >
                  ✕
                </button>
              </div>
            ) : sandboxAvailable ? (
              <button
                type="button"
                className="btn btn-gold btn-sm"
                onClick={() => enterSandbox("investor")}
                title="Explore live Base Sepolia contracts without installing MetaMask"
              >
                <Icon name="bolt" size={12} /> Try Sandbox
              </button>
            ) : null}

            {/* ── Settings popover (Theme + Smart Gas Optimizer) ─────── */}
            <div ref={settingsWrapRef} style={{ position: "relative" }}>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setSettingsOpen((o) => !o)}
                aria-label="Settings"
                aria-expanded={settingsOpen}
                title="Theme & settings"
              >
                <Icon name="settings" size={15} />
              </button>
              {settingsOpen && (
                <SettingsPopover
                  isUGFEnabled={isUGFEnabled}
                  setUGFEnabled={setUGFEnabled}
                  onClose={() => setSettingsOpen(false)}
                />
              )}
            </div>

            {isAuthenticated && !isSandbox ? (
              <>
                <span className={`role-badge ${authUser?.role === "owner" ? "is-owner" : "is-investor"}`} title={authUser?.email}>
                  <Icon name={authUser?.role === "owner" ? "building" : "coins"} size={11} /> {authRoleLabel}
                </span>
                <button className="icon-btn" onClick={() => { logout(); disconnect(); navigate("/"); }} aria-label="Log out">
                  <Icon name="logout" size={16} />
                </button>
              </>
            ) : account && !isSandbox && roleHint && roleHint !== "Unknown" ? (
              <span className={`role-badge ${roleHint === "Owner" ? "is-owner" : "is-investor"}`}>
                <Icon name={roleHint === "Owner" ? "star" : "users"} size={11} /> {roleHint}
              </span>
            ) : !account && !isAuthenticated ? (
              <div className="auth-nav-actions">
                <NavLink to="/login" className="btn btn-ghost btn-sm">Log in</NavLink>
                <NavLink to="/signup" className="btn btn-secondary btn-sm">Sign up</NavLink>
              </div>
            ) : null}
            {!isCorrectNetwork && account && !isSandbox && (
              <button className="btn btn-secondary btn-sm" onClick={handleSwitch} disabled={switching}>
                <Icon name="alert" size={12} /> {switching ? "Switching…" : "Wrong network"}
              </button>
            )}

            {/* ── Wallet button / dropdown ───────────────────────────── */}
            {account && !isSandbox ? (
              <div ref={walletWrapRef} style={{ position: "relative" }}>
                <button
                  className="btn-wallet connected"
                  onClick={() => setWalletOpen((o) => !o)}
                  aria-label={`Wallet: ${fmtAddr(account)}`}
                  aria-expanded={walletOpen}
                >
                  <span className="wallet-dot" />
                  {fmtAddr(account)}
                  <Icon name="chevronDown" size={11} style={{ marginLeft: 4, opacity: 0.7 }} />
                </button>

                {walletOpen && (
                  <div className="wallet-dropdown" role="menu">
                    {/* Balance row */}
                    <div className="wallet-dropdown-balance">
                      <span className="wallet-dropdown-label">Balance</span>
                      <span className="wallet-dropdown-usdc">${usdcBalance} USDC</span>
                    </div>
                    {/* Full address */}
                    <div className="wallet-dropdown-addr" title={account}>
                      {account}
                    </div>
                    <hr className="wallet-dropdown-divider" />
                    {/* Switch account */}
                    <button
                      className="wallet-dropdown-btn"
                      role="menuitem"
                      onClick={async () => {
                        setWalletOpen(false);
                        await switchAccount();
                      }}
                    >
                      <Icon name="users" size={13} /> Switch account
                    </button>
                    {/* Disconnect */}
                    <button
                      className="wallet-dropdown-btn wallet-dropdown-btn--danger"
                      role="menuitem"
                      onClick={() => { setWalletOpen(false); disconnect(); }}
                    >
                      <Icon name="logout" size={13} /> Disconnect
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                className="btn-wallet"
                onClick={connect}
                disabled={connecting}
                aria-label="Connect wallet"
              >
                {connecting
                  ? <><span className="spinner" style={{ width: 14, height: 14, borderWidth: 1.5 }} /> Connecting…</>
                  : <><Icon name="wallet" size={14} /> Connect wallet</>}
              </button>
            )}
          </div>
        </div>
      </nav>

      {isAuthenticated && !isSandbox && walletBindingStatus !== "none" && walletBindingStatus !== "verified" && walletBindingStatus !== "checking" && (
        <WalletBindingBanner
          status={walletBindingStatus}
          message={walletBindingMessage}
          busy={bindingBusy}
          onLink={async () => {
            try { await linkConnectedWallet(); } catch { /* surfaced via ErrorBanner */ }
          }}
          onSwitch={switchAccount}
        />
      )}
      {error && <ErrorBanner error={error} />}

      {/* Mobile nav drawer */}
      {mobileOpen && (
        <div className="mobile-nav-backdrop" onClick={() => setMobileOpen(false)}>
          <div className="mobile-nav-drawer" onClick={(e) => e.stopPropagation()}>
            <NavLink to="/marketplace" className="mobile-nav-link" onClick={() => setMobileOpen(false)}>
              <Icon name="building" size={16} /> Marketplace
            </NavLink>
            {(account || isAuthenticated) && (
              <NavLink to={dashboardHref} className="mobile-nav-link" onClick={() => setMobileOpen(false)}>
                <Icon name="trending" size={16} /> Dashboard
              </NavLink>
            )}
            {!isOwnerNav && (account || isAuthenticated) && (
              <NavLink to="/dividends" className="mobile-nav-link" onClick={() => setMobileOpen(false)}>
                <Icon name="coins" size={16} /> Rent History
              </NavLink>
            )}
            <NavLink to="/demo" className="mobile-nav-link" onClick={() => setMobileOpen(false)}>
              <Icon name="bolt" size={16} /> Demo
            </NavLink>
            <NavLink to="/about" className="mobile-nav-link" onClick={() => setMobileOpen(false)}>
              <Icon name="info" size={16} /> About
            </NavLink>
            <hr style={{ border: "none", borderTop: "1px solid var(--border-soft)", margin: "8px 0" }} />
            {sandboxAvailable && (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
                <button className="btn btn-secondary btn-sm" onClick={() => { enterSandbox("owner"); setMobileOpen(false); }}>
                  Demo Owner
                </button>
                <button className="btn btn-gold btn-sm" onClick={() => { enterSandbox("investor"); setMobileOpen(false); }}>
                  Demo Investor
                </button>
              </div>
            )}
            {!account && (
              <button className="btn btn-primary btn-full" onClick={() => { connect(); setMobileOpen(false); }}>
                <Icon name="wallet" size={14} /> Connect wallet
              </button>
            )}
            {account && (
              <div className="mobile-nav-wallet">
                <span className="badge badge-success"><span className="status-dot" /> {fmtAddr(account)}</span>
                <span className="badge badge-gold">${usdcBalance} USDC</span>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function SettingsPopover({ isUGFEnabled, setUGFEnabled, onClose }) {
  const { smartGas, setSmartGas } = useSmartAgent();
  const { theme, setTheme } = useTheme();

  return (
    <div
      role="dialog"
      aria-label="Settings"
      className="settings-popover"
    >
      <div className="settings-section-head">Appearance</div>

      {/* Theme toggle */}
      <div className="theme-toggle" role="radiogroup" aria-label="Theme">
        <button
          type="button"
          role="radio"
          aria-checked={theme === "light"}
          className={`theme-pill ${theme === "light" ? "is-active" : ""}`}
          onClick={() => setTheme("light")}
        >
          <Icon name="info" size={12} /> Light
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={theme === "dark"}
          className={`theme-pill ${theme === "dark" ? "is-active" : ""}`}
          onClick={() => setTheme("dark")}
        >
          <Icon name="bolt" size={12} /> Dark
        </button>
      </div>

      <div className="settings-section-head" style={{ marginTop: 18 }}>Smart Gas Optimizer</div>

      {/* Smart gas optimizer — no API key needed */}
      <div className="settings-row">
        <div className="settings-row-text">
          <div className="settings-row-title">
            <Icon name="trending" size={12} /> Live gas readings
          </div>
          <div className="settings-row-desc">
            Rolling percentile gas indicator and timing suggestions on Base Sepolia L2.
          </div>
        </div>
        <Switch checked={smartGas} onChange={setSmartGas} id="smart-gas-toggle" />
      </div>

      <button className="btn btn-ghost btn-sm full-width" style={{ marginTop: 14 }} onClick={onClose}>Close</button>
    </div>
  );
}

function WalletBindingBanner({ status, message, busy, onLink, onSwitch }) {
  const needsSign = status === "needs_binding";
  const bg = needsSign ? "rgba(37, 99, 235, 0.09)" : "var(--danger-soft)";
  const border = needsSign ? "#2563eb" : "var(--red-500)";
  const text = needsSign ? "#1e3a8a" : "var(--red-500)";

  return (
    <div role="alert" style={{
      background: bg,
      borderBottom: `1px solid ${border}`,
      padding: "10px 24px",
      fontSize: 13,
      color: text,
      display: "flex", alignItems: "center", gap: 12, justifyContent: "center", flexWrap: "wrap",
    }}>
      <Icon name={needsSign ? "shield" : "alert"} size={15} />
      <span style={{ fontWeight: 500 }}>{message}</span>
      {needsSign ? (
        <button className="btn btn-primary btn-sm" onClick={onLink} disabled={busy}>
          {busy ? "Waiting for signature…" : "Verify & link wallet (free)"}
        </button>
      ) : (
        <button className="btn btn-secondary btn-sm" onClick={onSwitch}>
          Switch MetaMask account
        </button>
      )}
    </div>
  );
}

function ErrorBanner({ error }) {
  return (
    <div role="alert" style={{
      background: "var(--danger-soft)",
      borderBottom: "1px solid var(--red-500)",
      padding: "12px 24px",
      fontSize: 14,
      color: "var(--red-500)",
      display: "flex", alignItems: "center", gap: 12, justifyContent: "center",
    }}>
      <Icon name="alert" size={14} />
      <span>{error}</span>
      {error.toLowerCase().includes("metamask") && (
        <a href="https://metamask.io/download/" target="_blank" rel="noreferrer" style={{ color: "inherit", fontWeight: 700, textDecoration: "underline" }}>
          Install MetaMask →
        </a>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

// Auth guard. Anything wrapped here demands either an authenticated session
// (email/password) OR a connected wallet. Unauthenticated visitors are
// bounced to /login and the original location is preserved on `location.state`
// so the AuthPage can return them after success.
function ProtectedRoute({ children }) {
  const { isAuthenticated } = useAuth();
  const { account } = useWeb3();
  if (!isAuthenticated && !account) {
    return <Navigate to="/login" replace />;
  }
  return children;
}

function OwnerRoute({ children }) {
  const { isAuthenticated, user } = useAuth();
  const { account, isSandbox, sandboxRole } = useWeb3();
  if (!isAuthenticated && !account) return <Navigate to="/login" replace />;
  if (isSandbox && sandboxRole === "investor") return <Navigate to="/investor" replace />;
  if (isAuthenticated && !isSandbox && (user?.role === "tenant" || user?.role === "investor")) {
    return <Navigate to="/investor" replace />;
  }
  return children;
}

// TenantRoute removed — /tenant now redirects to /investor via Navigate

export default function App() {
  return (
    <div className="app-shell">
      <Navbar />
      <main className="page-content">
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={<AuthPage mode="login" />} />
          <Route path="/signup" element={<AuthPage mode="signup" />} />
          <Route path="/demo"  element={<DemoWalkthrough />} />
          <Route path="/about" element={<About />} />
          <Route path="/marketplace"   element={<Home />} />
          <Route path="/admin"         element={<OwnerRoute><OwnerDashboard /></OwnerRoute>} />
          <Route path="/owner"         element={<OwnerRoute><OwnerDashboard /></OwnerRoute>} />
          <Route path="/investor"      element={<ProtectedRoute><InvestorDashboard /></ProtectedRoute>} />
          <Route path="/tenant"        element={<Navigate to="/investor" replace />} />
          <Route path="/property/:id"  element={<Property />} />
          <Route path="/portfolio"     element={<Navigate to="/investor" replace />} />
          <Route path="/dividends"     element={<ProtectedRoute><Dividends /></ProtectedRoute>} />
          <Route path="/watchlist"     element={<ProtectedRoute><Watchlist /></ProtectedRoute>} />
          <Route path="/analytics"     element={<ProtectedRoute><Analytics /></ProtectedRoute>} />
          <Route path="/activity"      element={<ProtectedRoute><Activity /></ProtectedRoute>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
