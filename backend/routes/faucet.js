const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

// ─────────────────────────────────────────────────────────────────────────────
// /api/faucet/usdc — server-side mint of 100 mock USDC.
// Works on both Base Sepolia (uses PRIVATE_KEY) and local Hardhat (Account #0).
// ─────────────────────────────────────────────────────────────────────────────

const COOLDOWN_MS = 60 * 60 * 1000; // 1 hour per wallet
const _lastMint = new Map();        // in-memory rate limit
const LOCAL_DEFAULT_OWNER_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

function loadDeployed() {
  const p = path.resolve(__dirname, "../../deployed-addresses.json");
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, "utf8")); }
  catch { return null; }
}

const MOCK_USDC_ABI = [
  "function mint(address,uint256) external",
  "function transfer(address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
];

function getEnv(name, fallback) {
  return process.env[name] && process.env[name].length > 0 ? process.env[name] : fallback;
}

router.post("/usdc", async (req, res) => {
  try {
    const { wallet } = req.body || {};
    if (!wallet || !/^0x[a-fA-F0-9]{40}$/.test(wallet)) {
      return res.status(400).json({ error: "Valid wallet address required" });
    }

    const now = Date.now();
    const last = _lastMint.get(wallet.toLowerCase()) || 0;
    if (now - last < COOLDOWN_MS) {
      const minsLeft = Math.ceil((COOLDOWN_MS - (now - last)) / 60000);
      return res.status(429).json({ error: `Cooldown — try again in ${minsLeft}m` });
    }

    const deployed = loadDeployed();
    const mode = (process.env.VITE_NETWORK_MODE || deployed?.network || "baseSepolia").toLowerCase();
    const isLocal = mode === "local" || mode === "localhost" || mode === "hardhat";

    const pk = isLocal
      ? getEnv("LOCAL_OWNER_PRIVATE_KEY", LOCAL_DEFAULT_OWNER_PK)
      : getEnv("FAUCET_PRIVATE_KEY", getEnv("PRIVATE_KEY", null));
    if (!pk) {
      return res.status(503).json({
        error: "Faucet not configured",
        hint: "Set FAUCET_PRIVATE_KEY in .env to enable backend minting",
      });
    }

    const usdcAddress = getEnv("VITE_MOCK_USDC_ADDRESS", deployed?.mockUsdc || null);
    if (!usdcAddress) {
      return res.status(503).json({ error: "VITE_MOCK_USDC_ADDRESS not set" });
    }

    const rpcUrl = isLocal
      ? getEnv("LOCAL_RPC_URL", "http://127.0.0.1:8545")
      : getEnv("BASE_SEPOLIA_RPC_URL", "https://sepolia.base.org");
    const provider = new ethers.JsonRpcProvider(rpcUrl, undefined, { cacheTimeout: -1 });
    const signer = new ethers.Wallet(pk.startsWith("0x") ? pk : `0x${pk}`, provider);
    const usdc = new ethers.Contract(usdcAddress, MOCK_USDC_ABI, signer);

    const amount = 100n * 10n ** 6n; // 100 USDC (6 decimals)
    const tx = await usdc.mint(wallet, amount);
    await tx.wait();

    _lastMint.set(wallet.toLowerCase(), now);
    res.json({ message: "Minted 100 USDC", txHash: tx.hash });
  } catch (err) {
    console.error("[faucet]", err?.message || err);
    res.status(500).json({ error: err?.shortMessage || err?.message || "Faucet error" });
  }
});

router.get("/usdc/:wallet", (req, res) => {
  const wallet = (req.params.wallet || "").toLowerCase();
  const last = _lastMint.get(wallet) || 0;
  const now = Date.now();
  const remaining = Math.max(0, COOLDOWN_MS - (now - last));
  res.json({
    available: remaining === 0,
    nextAvailableInMs: remaining,
    cooldownMs: COOLDOWN_MS,
  });
});

module.exports = router;
