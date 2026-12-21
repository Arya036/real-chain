import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { AuthProvider } from "./context/AuthContext";
import { Web3Provider } from "./context/Web3Context";
import { UGFContextProvider } from "./context/UGFContext";
import { SmartAgentProvider } from "./context/SmartAgentContext";
import { ThemeProvider } from "./context/ThemeContext";
import { ToastProvider } from "./components/Toast";
import { PrivyShell } from "./context/PrivyBridge";
import "./index.css";

// ── Lightweight ErrorBoundary so unexpected render crashes show a recovery
//    card instead of an empty black screen. ──────────────────────────────────
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    console.error("[RealChain ErrorBoundary]", error, info);
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{
          minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center",
          padding: 24, background: "#0b0d12", color: "#f3f4f6", fontFamily: "system-ui, sans-serif",
        }}>
          <div style={{
            maxWidth: 520, width: "100%", padding: 28, borderRadius: 16,
            background: "#161922", border: "1px solid #2b3040",
          }}>
            <h1 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>Something went wrong</h1>
            <p style={{ fontSize: 14, color: "#9ca3af", marginBottom: 16 }}>
              {String(this.state.error?.message || this.state.error || "Unexpected render error.")}
            </p>
            <div style={{ display: "flex", gap: 10 }}>
              <button
                onClick={() => window.location.reload()}
                style={{
                  padding: "9px 16px", borderRadius: 8, border: "none", cursor: "pointer",
                  background: "#B9FF66", color: "#191A23", fontWeight: 700,
                }}
              >
                Reload page
              </button>
              <button
                onClick={() => {
                  try { window.sessionStorage.removeItem("realchain.sandbox.role"); } catch {}
                  window.location.href = "/";
                }}
                style={{
                  padding: "9px 16px", borderRadius: 8, border: "1px solid #374151", cursor: "pointer",
                  background: "transparent", color: "#f3f4f6", fontWeight: 600,
                }}
              >
                Back to home
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// ── Provider tree ────────────────────────────────────────────────────────────
ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ErrorBoundary>
      <ThemeProvider>
        <PrivyShell>
          <BrowserRouter>
            <AuthProvider>
              <Web3Provider>
                <UGFContextProvider>
                  <SmartAgentProvider>
                    <ToastProvider>
                      <App />
                    </ToastProvider>
                  </SmartAgentProvider>
                </UGFContextProvider>
              </Web3Provider>
            </AuthProvider>
          </BrowserRouter>
        </PrivyShell>
      </ThemeProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
