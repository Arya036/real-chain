const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const router = express.Router();
const { ethers } = require("ethers");
const { issueNonce, SIWE_PREFIX } = require("../middleware/siwe");
const AuthUser = require("../models/AuthUser");
const AuthNonce = require("../models/AuthNonce");
const User = require("../models/User");

const LOCAL_DEFAULT_WALLETS = [
  "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266",
  "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
];

function getReservedSandboxWallets() {
  const set = new Set();
  const add = (addr) => {
    if (typeof addr === "string" && WALLET_RX.test(addr.trim())) {
      set.add(addr.trim().toLowerCase());
    }
  };
  let isLocal = false;
  try {
    const addrPath = path.resolve(__dirname, "../../deployed-addresses.json");
    if (fs.existsSync(addrPath)) {
      const deployed = JSON.parse(fs.readFileSync(addrPath, "utf8"));
      add(deployed.demoOwner);
      add(deployed.demoInvestor);
      const net = String(deployed.network || "").toLowerCase();
      isLocal = net === "localhost" || net === "hardhat";
    }
  } catch { /* ignore */ }
  const mode = String(process.env.VITE_NETWORK_MODE || "").toLowerCase();
  if (mode === "local" || mode === "localhost" || mode === "hardhat") isLocal = true;
  add(process.env.VITE_DEMO_OWNER_ADDRESS);
  add(process.env.VITE_DEMO_INVESTOR_ADDRESS);
  if (isLocal) {
    LOCAL_DEFAULT_WALLETS.forEach(add);
  }
  return set;
}

const JWT_ALG = "HS256";
const JWT_TTL_SECONDS = 7 * 24 * 60 * 60;
const PASSWORD_MIN_LENGTH = 6;
const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const WALLET_RX = /^0x[a-fA-F0-9]{40}$/;
const ROLES = new Set(["owner", "investor", "tenant"]);

function getJwtSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET environment variable must be set in production");
  }
  return "realchain-dev-jwt-secret-change-me";
}

function base64url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64urlJson(obj) {
  return base64url(JSON.stringify(obj));
}

function signJwt(payload) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: JWT_ALG, typ: "JWT" };
  const body = {
    ...payload,
    iat: now,
    exp: now + JWT_TTL_SECONDS,
  };
  const unsigned = `${base64urlJson(header)}.${base64urlJson(body)}`;
  const sig = crypto
    .createHmac("sha256", getJwtSecret())
    .update(unsigned)
    .digest("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return `${unsigned}.${sig}`;
}

function decodeBase64url(raw) {
  const normalized = String(raw).replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 ? "=".repeat(4 - (normalized.length % 4)) : "";
  return Buffer.from(normalized + pad, "base64").toString("utf8");
}

function verifyJwt(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("Invalid token");
  const [headerRaw, payloadRaw, sig] = parts;
  const unsigned = `${headerRaw}.${payloadRaw}`;
  const expected = crypto
    .createHmac("sha256", getJwtSecret())
    .update(unsigned)
    .digest("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error("Invalid token signature");
  }

  const header = JSON.parse(decodeBase64url(headerRaw));
  if (header.alg !== JWT_ALG) throw new Error("Unsupported token algorithm");

  const payload = JSON.parse(decodeBase64url(payloadRaw));
  const now = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp < now) throw new Error("Token expired");
  return payload;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored || "").split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function publicUser(user) {
  return {
    id: String(user._id),
    email: user.email,
    role: user.role,
    assetWallet: user.assetWallet || "",
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };
}

function authResponse(user) {
  const clean = publicUser(user);
  return {
    user: clean,
    token: signJwt({
      sub: clean.id,
      email: clean.email,
      role: clean.role,
      assetWallet: clean.assetWallet || "",
    }),
    expiresIn: JWT_TTL_SECONDS,
  };
}

function requireDbReady(res) {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({
    error: "Database not connected",
    hint: "Start MongoDB or set MONGODB_URI before using email login.",
  });
  return false;
}

async function requireJwt(req, res, next) {
  try {
    const raw = req.header("authorization") || "";
    const token = raw.toLowerCase().startsWith("bearer ") ? raw.slice(7).trim() : "";
    if (!token) return res.status(401).json({ error: "Missing bearer token" });
    req.auth = verifyJwt(token);
    return next();
  } catch (err) {
    return res.status(401).json({ error: err.message || "Invalid token" });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// /api/auth/nonce — issue a single-use nonce for SIWE-style request signing.
// Frontend signs the message "RealChain SIWE: <nonce>" with the connected
// wallet, then includes the signature in subsequent protected requests.
// ─────────────────────────────────────────────────────────────────────────────

router.get("/nonce", async (req, res) => {
  if (!requireDbReady(res)) return;
  try {
    const wallet = (req.query.wallet || "").toString();
    const out = await issueNonce(wallet);
    res.json(out);
  } catch (err) {
    res.status(400).json({ error: err.message || "nonce issue failed" });
  }
});

// ── POST /api/auth/wallet-login — SIWE wallet login returning a bound JWT ───
router.post("/wallet-login", async (req, res) => {
  if (!requireDbReady(res)) return;
  try {
    const wallet = String(req.body?.wallet || "").trim().toLowerCase();
    const signature = String(req.body?.signature || "").trim();
    const nonce = String(req.body?.nonce || "").trim();
    if (!WALLET_RX.test(wallet) || !signature || !nonce) {
      return res.status(400).json({ error: "wallet, signature, and nonce are required" });
    }
    const stored = await AuthNonce.findOne({ wallet });
    if (!stored || stored.nonce !== nonce || stored.expiresAt < new Date()) {
      return res.status(401).json({ error: "Invalid or expired nonce — request a fresh one" });
    }
    const recovered = ethers.verifyMessage(SIWE_PREFIX + nonce, signature);
    if (recovered.toLowerCase() !== wallet) {
      return res.status(401).json({ error: "Signature does not match wallet" });
    }
    await AuthNonce.deleteOne({ _id: stored._id });
    const profile = await User.findOneAndUpdate(
      { wallet },
      { $set: { lastConnected: new Date() } },
      { upsert: true, returnDocument: "after" }
    );
    const role = profile?.role === "owner" ? "owner" : "investor";
    const token = signJwt({ sub: wallet, wallet, role, authType: "siwe", assetWallet: wallet });
    return res.json({
      token,
      expiresIn: JWT_TTL_SECONDS,
      user: { id: wallet, wallet, role, authType: "siwe", assetWallet: wallet },
    });
  } catch (err) {
    return res.status(401).json({ error: err.message || "Wallet login failed" });
  }
});

router.post("/signup", async (req, res) => {
  if (!requireDbReady(res)) return;

  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const role = String(req.body?.role || "").trim().toLowerCase();

    if (!EMAIL_RX.test(email)) {
      return res.status(400).json({ error: "Enter a valid email address" });
    }
    if (password.length < PASSWORD_MIN_LENGTH) {
      return res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters` });
    }
    if (!ROLES.has(role)) {
      return res.status(400).json({ error: "Role must be owner, investor, or tenant" });
    }

    const existing = await AuthUser.findOne({ email });
    if (existing) return res.status(409).json({ error: "Email is already registered" });

    const user = await AuthUser.create({
      email,
      role,
      passwordHash: hashPassword(password),
      lastLoginAt: new Date(),
    });

    return res.status(201).json(authResponse(user));
  } catch (err) {
    return res.status(500).json({ error: err.message || "Signup failed" });
  }
});

router.post("/login", async (req, res) => {
  if (!requireDbReady(res)) return;

  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");

    if (!EMAIL_RX.test(email) || !password) {
      return res.status(400).json({ error: "Email and password are required" });
    }

    const user = await AuthUser.findOne({ email });
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ error: "Invalid email or password" });
    }

    user.lastLoginAt = new Date();
    await user.save();

    return res.json(authResponse(user));
  } catch (err) {
    return res.status(500).json({ error: err.message || "Login failed" });
  }
});

// ── GET /api/auth/wallet-status/:wallet — Check 1:1 binding availability ────
// Never reveals any email address or user PII.
router.get("/wallet-status/:wallet", async (req, res) => {
  try {
    const wallet = String(req.params.wallet || "").trim().toLowerCase();
    if (!WALLET_RX.test(wallet)) {
      return res.status(400).json({ error: "Invalid wallet address" });
    }

    let currentUserId = null;
    const rawAuth = req.header("authorization") || "";
    const bearer = rawAuth.toLowerCase().startsWith("bearer ") ? rawAuth.slice(7).trim() : "";
    if (bearer) {
      try {
        const decoded = verifyJwt(bearer);
        currentUserId = decoded?.sub || null;
      } catch {
        currentUserId = null;
      }
    }

    const isSandboxReserved = getReservedSandboxWallets().has(wallet);
    let ownerDoc = null;
    if (mongoose.connection.readyState === 1) {
      ownerDoc = await AuthUser.findOne({ assetWallet: wallet }).select("_id").lean();
    }

    return res.json({
      wallet,
      isSandboxReserved,
      isLinked: Boolean(ownerDoc),
      ownedByCurrentUser: Boolean(
        ownerDoc && currentUserId && String(ownerDoc._id) === String(currentUserId)
      ),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Wallet status check failed" });
  }
});

router.get("/me", requireJwt, async (req, res) => {
  if (!requireDbReady(res)) return;

  try {
    const user = await AuthUser.findById(req.auth.sub);
    if (!user) return res.status(404).json({ error: "User not found" });
    return res.json({ user: publicUser(user) });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Profile lookup failed" });
  }
});

router.patch("/me", requireJwt, async (req, res) => {
  if (!requireDbReady(res)) return;

  try {
    const user = await AuthUser.findById(req.auth.sub);
    if (!user) return res.status(404).json({ error: "User not found" });

    if (Object.prototype.hasOwnProperty.call(req.body || {}, "assetWallet")) {
      const rawWallet = String(req.body.assetWallet || "").trim();
      if (!rawWallet) {
        user.assetWallet = undefined;
      } else {
        if (!WALLET_RX.test(rawWallet)) {
          return res.status(400).json({ error: "Enter a valid 0x wallet address" });
        }
        const wallet = rawWallet.toLowerCase();
        if (getReservedSandboxWallets().has(wallet)) {
          return res.status(403).json({
            error: "This wallet is reserved for 1-Click Sandbox Mode. Create a personal account in MetaMask (Add Account) to link your own wallet.",
          });
        }
        // Prevent wallet-spoofing / 409 lockout: require cryptographic proof
        // via SIWE signature when linking a new wallet address.
        const signature = String(req.body?.signature || "").trim();
        const nonce = String(req.body?.nonce || "").trim();
        if (user.assetWallet !== wallet) {
          if (!signature || !nonce) {
            return res.status(400).json({
              error: "Linking an owner wallet requires a SIWE signature (signature + nonce)",
            });
          }
          const stored = await AuthNonce.findOne({ wallet });
          if (!stored || stored.nonce !== nonce || stored.expiresAt < new Date()) {
            return res.status(401).json({ error: "Invalid or expired nonce — request a fresh one" });
          }
          let recovered;
          try {
            recovered = ethers.verifyMessage(SIWE_PREFIX + nonce, signature);
          } catch {
            return res.status(401).json({ error: "Signature verification failed" });
          }
          if (recovered.toLowerCase() !== wallet) {
            return res.status(401).json({ error: "Signature does not match the wallet being linked" });
          }
          await AuthNonce.deleteOne({ _id: stored._id });
        }
        const existing = await AuthUser.findOne({
          assetWallet: wallet,
          _id: { $ne: user._id },
        });
        if (existing) {
          return res.status(409).json({ error: "That wallet is already assigned to another admin account" });
        }
        user.assetWallet = wallet;
      }
    }

    await user.save();
    return res.json(authResponse(user));
  } catch (err) {
    return res.status(500).json({ error: err.message || "Profile update failed" });
  }
});

module.exports = router;
