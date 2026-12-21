const express = require("express");
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const logger = require("../logger");

const router = express.Router();

// ─────────────────────────────────────────────────────────────────────────────
// /api/sandbox — 1-Click Recruiter Sandbox Signer (Testnet / Local only)
//
// Lets recruiters and non-Web3 reviewers test REAL on-chain actions
// (buy, deposit rent, claim rent, list, cancel) as either Demo Owner or
// Demo Investor WITHOUT installing MetaMask or holding test ETH.
//
// Security boundaries:
//   - Private keys stay strictly in server .env and are NEVER returned.
//   - Targets are resolved exclusively from on-chain PropertyFactory(id),
//     never from arbitrary client-supplied contract addresses or calldata.
//   - Actions are strictly allowlisted and role-scoped (owner vs investor).
//   - Rate-limited by writeLimiter in server.js.
// ─────────────────────────────────────────────────────────────────────────────

const FACTORY_ABI = [
  "function getPropertiesCount() view returns (uint256)",
  "function properties(uint256) view returns (string name,string location,uint256 valueInr,address propertyToken,address rentalDistribution,address marketplace,address owner)",
  "function createProperty(string,string,uint256,uint256) external",
];

const ERC20_ABI = [
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
];

const RENTAL_ABI = [
  "function depositRental(uint256) external",
  "function claimAll() external",
  "function claimEpoch(uint256) external",
];

const MARKETPLACE_ABI = [
  "function pricePerToken() view returns (uint256)",
  "function buyFromOwner(uint256) external",
  "function createListing(uint256,uint256) external returns (uint256)",
  "function buyFromListing(uint256) external",
  "function cancelListing(uint256) external",
  "function getListing(uint256) view returns (address seller,uint256 amount,uint256 price,bool active)",
];

function loadDeployed() {
  const addrPath = path.resolve(__dirname, "../../deployed-addresses.json");
  if (!fs.existsSync(addrPath)) return null;
  try { return JSON.parse(fs.readFileSync(addrPath, "utf8")); }
  catch { return null; }
}

function getRpcConfig() {
  const deployed = loadDeployed();
  const mode = (process.env.VITE_NETWORK_MODE || deployed?.network || "baseSepolia").toLowerCase();
  const isLocal = mode === "local" || mode === "localhost" || mode === "hardhat";
  return {
    isLocal,
    network: isLocal ? "localhost" : "baseSepolia",
    chainId: isLocal ? 31337 : 84532,
    rpcUrl: isLocal
      ? (process.env.LOCAL_RPC_URL || "http://127.0.0.1:8545")
      : (process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org"),
    mockUsdc: process.env.VITE_MOCK_USDC_ADDRESS || deployed?.mockUsdc || null,
    factory: process.env.VITE_PROPERTY_FACTORY_ADDRESS || deployed?.factory || null,
  };
}

function normalizePk(raw) {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
}

const LOCAL_DEFAULT_OWNER_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";    // Hardhat #0
const LOCAL_DEFAULT_INVESTOR_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // Hardhat #1

function getPersonaPrivateKey(persona, cfg) {
  if (cfg?.isLocal) {
    return persona === "owner"
      ? normalizePk(process.env.LOCAL_OWNER_PRIVATE_KEY || LOCAL_DEFAULT_OWNER_PK)
      : persona === "investor"
        ? normalizePk(process.env.LOCAL_INVESTOR_PRIVATE_KEY || LOCAL_DEFAULT_INVESTOR_PK)
        : null;
  }
  return persona === "owner"
    ? normalizePk(process.env.PRIVATE_KEY)
    : persona === "investor"
      ? normalizePk(process.env.DEMO_INVESTOR_PRIVATE_KEY)
      : null;
}

function getSignerForPersona(persona, provider, cfg) {
  const pk = getPersonaPrivateKey(persona, cfg);
  if (!pk) return null;
  return new ethers.Wallet(pk, provider);
}

async function ensureAllowance(tokenAddr, ownerSigner, spender, neededRaw) {
  const token = new ethers.Contract(tokenAddr, ERC20_ABI, ownerSigner);
  const current = await token.allowance(ownerSigner.address, spender);
  if (current >= neededRaw) return null;
  const tx = await token.approve(spender, ethers.MaxUint256);
  return tx.wait();
}

// ── GET /api/sandbox/personas — Public addresses only (NO private keys) ──────
router.get("/personas", (_req, res) => {
  try {
    const cfg = getRpcConfig();
    const ownerPk = getPersonaPrivateKey("owner", cfg);
    const investorPk = getPersonaPrivateKey("investor", cfg);
    const ownerAddress = ownerPk ? new ethers.Wallet(ownerPk).address : null;
    const investorAddress = investorPk ? new ethers.Wallet(investorPk).address : null;
    const enabled = Boolean(ownerAddress && investorAddress && cfg.factory && cfg.mockUsdc);

    res.json({
      enabled,
      network: cfg.network,
      chainId: cfg.chainId,
      mockUsdc: cfg.mockUsdc,
      factory: cfg.factory,
      personas: {
        owner: ownerAddress ? { role: "owner", label: "Demo Owner", address: ownerAddress } : null,
        investor: investorAddress ? { role: "investor", label: "Demo Investor", address: investorAddress } : null,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Sandbox config error" });
  }
});

// ── POST /api/sandbox/execute — Execute allowlisted action on-chain ──────────
router.post("/execute", async (req, res) => {
  try {
    const { persona, action, propertyId, args = [] } = req.body || {};
    if (persona !== "owner" && persona !== "investor") {
      return res.status(400).json({ error: "persona must be 'owner' or 'investor'" });
    }
    if (!action || typeof action !== "string") {
      return res.status(400).json({ error: "action is required" });
    }

    const cfg = getRpcConfig();
    if (!cfg.factory || !cfg.mockUsdc) {
      return res.status(503).json({ error: "Sandbox contracts are not configured" });
    }

    // cacheTimeout: -1 prevents ethers v6 from returning stale nonces/allowances
    // when ensureAllowance() and the action tx execute back-to-back.
    const provider = new ethers.JsonRpcProvider(cfg.rpcUrl, cfg.chainId, {
      staticNetwork: true,
      cacheTimeout: -1,
    });
    const signer = getSignerForPersona(persona, provider, cfg);
    if (!signer) {
      return res.status(503).json({ error: `Sandbox wallet for '${persona}' is not configured` });
    }

    const factory = new ethers.Contract(cfg.factory, FACTORY_ABI, signer);
    let tx;
    let receipt;

    if (action === "createProperty") {
      if (persona !== "owner") {
        return res.status(403).json({ error: "Only the Demo Owner persona can create properties" });
      }
      const [name, location, valueInr, pricePerToken] = args;
      if (!name || !location || valueInr == null || pricePerToken == null) {
        return res.status(400).json({ error: "createProperty requires [name, location, valueInr, pricePerToken]" });
      }
      const prevCount = Number(await factory.getPropertiesCount());
      tx = await factory.createProperty(String(name), String(location), BigInt(valueInr), BigInt(pricePerToken));
      receipt = await tx.wait();

      // Auto-approve the newly deployed Marketplace for primary supply
      try {
        const nextCount = Number(await factory.getPropertiesCount());
        if (nextCount > prevCount) {
          const newest = await factory.properties(nextCount - 1);
          await ensureAllowance(newest.propertyToken, signer, newest.marketplace, ethers.MaxUint256 / 2n);
        }
      } catch (appErr) {
        logger.warn({ err: appErr.message }, "sandbox: auto-approve after createProperty failed");
      }

      return res.json({
        ok: true,
        hash: receipt.hash,
        transactionHash: receipt.hash,
        status: receipt.status,
        gasMethod: "sandbox",
        from: signer.address,
      });
    }

    // All remaining actions require a valid propertyId on-chain
    const pid = Number(propertyId);
    if (!Number.isInteger(pid) || pid < 0) {
      return res.status(400).json({ error: "Valid integer propertyId is required" });
    }
    const prop = await factory.properties(pid);
    const tokenAddr = prop.propertyToken;
    const rentalAddr = prop.rentalDistribution;
    const marketAddr = prop.marketplace;

    const rental = new ethers.Contract(rentalAddr, RENTAL_ABI, signer);
    const market = new ethers.Contract(marketAddr, MARKETPLACE_ABI, signer);

    switch (action) {
      case "approveMarketplace": {
        if (persona !== "owner") {
          return res.status(403).json({ error: "Only Demo Owner can approve primary supply" });
        }
        const token = new ethers.Contract(tokenAddr, ERC20_ABI, signer);
        tx = await token.approve(marketAddr, ethers.MaxUint256);
        receipt = await tx.wait();
        break;
      }

      case "depositRental": {
        if (persona !== "owner") {
          return res.status(403).json({ error: "Only Demo Owner can deposit rent" });
        }
        const amountRaw = BigInt(args[0] ?? 0);
        if (amountRaw < 1_000_000n) {
          return res.status(400).json({ error: "Minimum deposit is 1 USDC" });
        }
        await ensureAllowance(cfg.mockUsdc, signer, rentalAddr, amountRaw);
        tx = await rental.depositRental(amountRaw);
        receipt = await tx.wait();
        break;
      }

      case "claimAll": {
        tx = await rental.claimAll();
        receipt = await tx.wait();
        break;
      }

      case "claimEpoch": {
        const epochIdx = BigInt(args[0] ?? 0);
        tx = await rental.claimEpoch(epochIdx);
        receipt = await tx.wait();
        break;
      }

      case "buyFromOwner": {
        const amount = BigInt(args[0] ?? 0);
        if (amount <= 0n) {
          return res.status(400).json({ error: "amount must be > 0" });
        }
        if (prop.owner.toLowerCase() === signer.address.toLowerCase()) {
          return res.status(400).json({ error: "Demo Owner cannot buy primary tokens from self — switch to Demo Investor" });
        }
        const pricePerToken = await market.pricePerToken();
        const cost = amount * pricePerToken;
        await ensureAllowance(cfg.mockUsdc, signer, marketAddr, cost);
        tx = await market.buyFromOwner(amount);
        receipt = await tx.wait();
        break;
      }

      case "createListing": {
        const amount = BigInt(args[0] ?? 0);
        const priceRaw = BigInt(args[1] ?? 0);
        if (amount <= 0n || priceRaw <= 0n) {
          return res.status(400).json({ error: "amount and price must be > 0" });
        }
        await ensureAllowance(tokenAddr, signer, marketAddr, amount * 10n ** 18n);
        tx = await market.createListing(amount, priceRaw);
        receipt = await tx.wait();
        break;
      }

      case "buyFromListing": {
        const listingId = BigInt(args[0] ?? 0);
        const listing = await market.getListing(listingId);
        if (!listing.active) {
          return res.status(400).json({ error: "Listing is not active" });
        }
        if (listing.seller.toLowerCase() === signer.address.toLowerCase()) {
          return res.status(400).json({ error: "Cannot buy your own listing — switch persona" });
        }
        const cost = (listing.amount * listing.price) / 10n ** 18n;
        await ensureAllowance(cfg.mockUsdc, signer, marketAddr, cost);
        tx = await market.buyFromListing(listingId);
        receipt = await tx.wait();
        break;
      }

      case "cancelListing": {
        const listingId = BigInt(args[0] ?? 0);
        tx = await market.cancelListing(listingId);
        receipt = await tx.wait();
        break;
      }

      default:
        return res.status(400).json({ error: `Unsupported sandbox action: ${action}` });
    }

    return res.json({
      ok: true,
      hash: receipt.hash,
      transactionHash: receipt.hash,
      status: receipt.status,
      gasMethod: "sandbox",
      from: signer.address,
    });
  } catch (err) {
    const msg = err?.shortMessage || err?.reason || err?.message || "Sandbox transaction failed";
    logger.warn({ err: msg }, "sandbox: execute failed");
    return res.status(400).json({ error: msg });
  }
});

module.exports = router;
