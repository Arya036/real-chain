import React, { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { useWeb3 } from "../context/Web3Context";
import Icon from "../components/Icon";
import Logo from "../components/Logo";

// ─────────────────────────────────────────────────────────────────────────────
// DemoWalkthrough — Guided interactive tour at /demo.
// Uses 1-Click Sandbox Mode so recruiters can test real Base Sepolia
// transactions as BOTH Demo Investor and Demo Owner with zero MetaMask setup.
// ─────────────────────────────────────────────────────────────────────────────

const STEPS = [
  {
    id: "sandbox",
    num: 1,
    title: "Enter 1-Click Sandbox Mode",
    desc: "Switch between pre-funded Demo Investor and Demo Owner wallets backed by real Base Sepolia L2 contracts — no browser extension or seed phrase needed.",
    icon: "bolt",
    action: "sandbox-investor",
    actionLabel: "Start as Demo Investor",
  },
  {
    id: "marketplace",
    num: 2,
    title: "Browse tokenized properties",
    desc: "Each property is deployed by PropertyFactory as an isolated trio: PropertyToken (ERC20Votes), RentalDistribution, and Marketplace.",
    icon: "search",
    action: "link",
    linkTo: "/marketplace",
    actionLabel: "Open marketplace",
  },
  {
    id: "buy",
    num: 3,
    title: "Buy fractional shares",
    desc: "Open any property and buy tokens with MockUSDC. Primary supply is auto-approved and non-custodial listing checks block phantom resale offers.",
    icon: "coins",
    action: "link",
    linkTo: "/property/0",
    actionLabel: "View Palm Heights (#0)",
  },
  {
    id: "deposit",
    num: 4,
    title: "Switch to Owner & deposit rent",
    desc: "Flip the top Sandbox pill to Owner and deposit monthly rent with an itemized Proof-of-Yield breakdown (Gross − Maintenance = Net). Only the owner can deposit (onlyOwner, min 1 USDC).",
    icon: "building",
    action: "sandbox-owner",
    actionLabel: "Switch to Demo Owner",
  },
  {
    id: "claim",
    num: 5,
    title: "Claim snapshot-secured rent",
    desc: "Flip back to Investor and click 'Claim all rent'. RentalDistribution uses ERC20Votes.getPastVotes(user, block.timestamp - 1) to block post-deposit timing attacks.",
    icon: "dollar",
    action: "link",
    linkTo: "/investor",
    actionLabel: "Open Investor Dashboard",
  },
  {
    id: "secondary",
    num: 6,
    title: "Exit anytime on secondary market",
    desc: "List your PROP tokens for resale at any price. Other investors can fill listings atomically — and sellers retain earned rent from past epochs.",
    icon: "send",
    action: "link",
    linkTo: "/dividends",
    actionLabel: "View rent statements",
  },
];

function StepCard({ step, active, completed, onAction }) {
  return (
    <div
      className={`demo-step ${active ? "is-active" : ""} ${completed ? "is-done" : ""}`}
      id={`demo-step-${step.id}`}
    >
      <div className="demo-step-num">
        {completed ? <span className="demo-check">✓</span> : step.num}
      </div>
      <div className="demo-step-body">
        <h3 className="demo-step-title">
          <Icon name={step.icon} size={15} /> {step.title}
        </h3>
        <p className="demo-step-desc">{step.desc}</p>
        {active && step.action === "sandbox-investor" && (
          <button className="btn btn-primary btn-sm" onClick={() => onAction("investor")} style={{ marginTop: 10 }}>
            <Icon name="bolt" size={13} /> {step.actionLabel}
          </button>
        )}
        {active && step.action === "sandbox-owner" && (
          <button className="btn btn-gold btn-sm" onClick={() => onAction("owner")} style={{ marginTop: 10 }}>
            <Icon name="star" size={13} /> {step.actionLabel}
          </button>
        )}
        {active && step.action === "link" && (
          <Link to={step.linkTo} className="btn btn-primary btn-sm" style={{ marginTop: 10 }}>
            {step.actionLabel}
          </Link>
        )}
      </div>
    </div>
  );
}

export default function DemoWalkthrough() {
  const { account, usdcBalance, fmtAddr, isSandbox, sandboxRole, enterSandbox } = useWeb3();
  const [currentStep, setCurrentStep] = useState(0);

  useEffect(() => {
    if (isSandbox && currentStep === 0) setCurrentStep(1);
  }, [isSandbox, currentStep]);

  return (
    <div className="container-narrow reveal">
      <div style={{ textAlign: "center", marginBottom: 40, marginTop: 20 }}>
        <Logo size={56} style={{ margin: "0 auto 18px" }} />
        <h1 style={{ fontSize: 32, fontWeight: 800, letterSpacing: "-0.03em", marginBottom: 8 }}>
          Interactive <span className="accent">Sandbox Tour</span>
        </h1>
        <p className="text-secondary" style={{ maxWidth: 560, margin: "0 auto", lineHeight: 1.6 }}>
          Walk through the full RealChain lifecycle on live Base Sepolia L2 contracts in 60 seconds —
          with 1-Click Sandbox Mode or your own MetaMask wallet.
        </p>

        {account && (
          <div className="demo-wallet-strip">
            <div className="demo-wallet-item">
              <span className="demo-wallet-label">Active wallet</span>
              <span className="badge badge-muted font-mono">{fmtAddr(account)}</span>
            </div>
            <div className="demo-wallet-item">
              <span className="demo-wallet-label">Role</span>
              <span className="badge badge-accent">{isSandbox ? `Sandbox ${sandboxRole}` : "Connected Wallet"}</span>
            </div>
            <div className="demo-wallet-item">
              <span className="demo-wallet-label">USDC</span>
              <span className="badge badge-gold">${usdcBalance}</span>
            </div>
            <div className="demo-wallet-item">
              <span className="demo-wallet-label">Network</span>
              <span className="badge badge-success">Base Sepolia L2</span>
            </div>
          </div>
        )}
      </div>

      <div className="demo-progress">
        {STEPS.map((s, i) => (
          <button
            key={s.id}
            className={`demo-progress-dot ${i === currentStep ? "is-active" : ""} ${i < currentStep ? "is-done" : ""}`}
            onClick={() => setCurrentStep(i)}
            aria-label={`Step ${s.num}: ${s.title}`}
          />
        ))}
      </div>

      <div className="demo-steps">
        {STEPS.map((step, i) => (
          <StepCard
            key={step.id}
            step={step}
            active={i === currentStep}
            completed={i < currentStep}
            onAction={(role) => enterSandbox(role)}
          />
        ))}
      </div>

      <div className="flex gap-3 justify-center" style={{ marginTop: 32, marginBottom: 48 }}>
        <button
          className="btn btn-secondary"
          onClick={() => setCurrentStep((s) => Math.max(0, s - 1))}
          disabled={currentStep === 0}
        >
          <Icon name="arrowRight" size={13} style={{ transform: "rotate(180deg)" }} /> Previous
        </button>
        {currentStep < STEPS.length - 1 ? (
          <button className="btn btn-primary" onClick={() => setCurrentStep((s) => s + 1)}>
            Next step <Icon name="arrowRight" size={13} />
          </button>
        ) : (
          <Link to="/marketplace" className="btn btn-gold">
            <Icon name="bolt" size={14} /> Open marketplace →
          </Link>
        )}
      </div>
    </div>
  );
}
