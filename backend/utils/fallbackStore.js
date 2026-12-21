const fs = require("fs");
const os = require("os");
const path = require("path");
const mongoose = require("mongoose");

// ─────────────────────────────────────────────────────────────────────────────
// fallbackStore.js — Zero-dependency JSON-backed fallback store
//
// Keeps itemized rent statements (Epoch metadata), transaction history
// (including claim timestamps & epochIds), and connected user labels working
// seamlessly whenever MongoDB is offline (local dev without mongod, or cold
// serverless containers without an Atlas URI).
//
// Persistence priority:
//   1. <repo>/backend/.data/fallback-store.json (gitignored)
//   2. <os.tmpdir()>/realchain-fallback-store.json (if repo dir is read-only)
//   3. In-memory only (never crashes the request path)
// ─────────────────────────────────────────────────────────────────────────────

const PRIMARY_DIR = path.resolve(__dirname, "../.data");
const PRIMARY_FILE = path.join(PRIMARY_DIR, "fallback-store.json");
const TMP_FILE = path.join(os.tmpdir(), "realchain-fallback-store.json");

const EMPTY_STATE = () => ({
  epochs: {},        // key: `${propertyId}:${epochIndex}`
  transactions: [],  // newest-first or sorted on read
  users: {},         // key: wallet.toLowerCase()
});

let state = null;
let activeFile = null;

function isDbConnected() {
  return mongoose.connection.readyState === 1;
}

function loadFromDisk(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return {
      epochs: parsed.epochs && typeof parsed.epochs === "object" ? parsed.epochs : {},
      transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
      users: parsed.users && typeof parsed.users === "object" ? parsed.users : {},
    };
  } catch {
    return null;
  }
}

function ensureLoaded() {
  if (state) return state;
  const fromPrimary = loadFromDisk(PRIMARY_FILE);
  if (fromPrimary) {
    state = fromPrimary;
    activeFile = PRIMARY_FILE;
    return state;
  }
  const fromTmp = loadFromDisk(TMP_FILE);
  if (fromTmp) {
    state = fromTmp;
    activeFile = TMP_FILE;
    return state;
  }
  state = EMPTY_STATE();
  return state;
}

function persist() {
  const data = ensureLoaded();
  const serialized = JSON.stringify(data, null, 2);
  const candidates = activeFile ? [activeFile, TMP_FILE] : [PRIMARY_FILE, TMP_FILE];
  for (const target of candidates) {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, serialized, "utf8");
      fs.renameSync(tmp, target);
      activeFile = target;
      return true;
    } catch {
      // Try next candidate or keep in-memory
    }
  }
  return false;
}

// ── Epochs (itemized rent statements) ────────────────────────────────────────
function upsertEpoch(propertyId, payload) {
  const data = ensureLoaded();
  const pid = Number(propertyId);
  const idx = Number(payload.epochIndex);
  const key = `${pid}:${idx}`;
  const prev = data.epochs[key] || {};

  const doc = {
    propertyId: pid,
    epochIndex: idx,
    amount: payload.amount != null ? Number(payload.amount) : (prev.amount ?? 0),
    amountRaw: payload.amountRaw || prev.amountRaw || String(Math.round(Number(payload.amount ?? prev.amount ?? 0) * 1e6)),
    timestamp: payload.timestamp != null ? Number(payload.timestamp) : (prev.timestamp ?? Math.floor(Date.now() / 1000)),
    txHash: payload.txHash ?? prev.txHash ?? null,
    depositor: payload.depositor ? String(payload.depositor).toLowerCase() : (prev.depositor ?? null),
    monthLabel: payload.monthLabel !== undefined
      ? (payload.monthLabel ? String(payload.monthLabel).trim().slice(0, 60) : null)
      : (prev.monthLabel ?? null),
    grossRent: payload.grossRent !== undefined
      ? (payload.grossRent != null && Number.isFinite(Number(payload.grossRent)) ? Number(payload.grossRent) : null)
      : (prev.grossRent ?? null),
    maintenanceCost: payload.maintenanceCost !== undefined
      ? (payload.maintenanceCost != null && Number.isFinite(Number(payload.maintenanceCost)) ? Number(payload.maintenanceCost) : 0)
      : (prev.maintenanceCost ?? 0),
    managementFee: payload.managementFee !== undefined
      ? (payload.managementFee != null && Number.isFinite(Number(payload.managementFee)) ? Number(payload.managementFee) : 0)
      : (prev.managementFee ?? 0),
    note: payload.note !== undefined
      ? (payload.note ? String(payload.note).trim().slice(0, 400) : null)
      : (prev.note ?? null),
    updatedAt: new Date().toISOString(),
  };

  data.epochs[key] = doc;
  persist();
  return doc;
}

function listEpochs(propertyId, limit = 50) {
  const data = ensureLoaded();
  const pid = Number(propertyId);
  const cap = Math.min(Math.max(Number(limit) || 50, 1), 100);
  return Object.values(data.epochs)
    .filter((e) => Number(e.propertyId) === pid)
    .sort((a, b) => Number(b.epochIndex) - Number(a.epochIndex))
    .slice(0, cap);
}

// ── Users ────────────────────────────────────────────────────────────────────
function upsertUser(wallet, patch = {}) {
  const data = ensureLoaded();
  const w = String(wallet || "").toLowerCase();
  if (!w) return null;
  const prev = data.users[w] || {
    wallet: w,
    role: "unknown",
    displayName: null,
    lastConnected: new Date().toISOString(),
    totalClaimed: 0,
    totalInvested: 0,
    totalDeposited: 0,
    txCount: 0,
  };
  const next = {
    ...prev,
    ...(patch.role ? { role: String(patch.role).toLowerCase() } : {}),
    ...(patch.displayName ? { displayName: String(patch.displayName).trim().slice(0, 60) } : {}),
    lastConnected: patch.lastConnected || new Date().toISOString(),
    totalClaimed: prev.totalClaimed + Number(patch.incClaimed || 0),
    totalInvested: prev.totalInvested + Number(patch.incInvested || 0),
    totalDeposited: prev.totalDeposited + Number(patch.incDeposited || 0),
    txCount: prev.txCount + Number(patch.incTxCount || 0),
  };
  data.users[w] = next;
  persist();
  return next;
}

function getUser(wallet) {
  const data = ensureLoaded();
  return data.users[String(wallet || "").toLowerCase()] || null;
}

function listAllUsers() {
  const data = ensureLoaded();
  return Object.values(data.users);
}

// ── Transactions ─────────────────────────────────────────────────────────────
function insertTransaction(payload) {
  const data = ensureLoaded();
  const txHash = String(payload.txHash || "");
  const existing = data.transactions.find((t) => t.txHash && t.txHash.toLowerCase() === txHash.toLowerCase());
  if (existing) {
    return { duplicate: true, doc: existing };
  }

  const action = String(payload.action || payload.type || "");
  const wallet = String(payload.from || "").toLowerCase();
  const createdAt = payload.createdAt || new Date().toISOString();
  const epochIds = Array.isArray(payload.epochIds)
    ? payload.epochIds.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n >= 0)
    : undefined;

  const doc = {
    _id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    txHash,
    type: action,
    action,
    from: wallet,
    propertyId: payload.propertyId != null ? Number(payload.propertyId) : 0,
    amount: Number(payload.amount || 0),
    tokenAmount: Number(payload.tokenAmount || 0),
    gasMethod: payload.gasMethod || "eth",
    gasCostUsd: Number(payload.gasCostUsd || 0),
    ...(epochIds && epochIds.length > 0 ? { epochIds } : {}),
    chainId: payload.chainId != null ? Number(payload.chainId) : 84532,
    status: "confirmed",
    createdAt,
  };

  data.transactions.push(doc);
  upsertUser(wallet, {
    incTxCount: 1,
    incClaimed: action === "claim" ? doc.amount : 0,
    incInvested: action === "buy" ? doc.amount : 0,
    incDeposited: action === "deposit" ? doc.amount : 0,
  });
  // upsertUser already persists, so no double write needed.
  return { duplicate: false, doc };
}

function parseCursor(raw) {
  if (!raw) return null;
  try {
    const obj = JSON.parse(Buffer.from(String(raw), "utf8").toString("utf8"));
    if (typeof obj?.t !== "string" || typeof obj?.id !== "string") return null;
    return { t: new Date(obj.t).getTime(), id: obj.id };
  } catch {
    return null;
  }
}

function makeCursor(row) {
  if (!row) return null;
  const payload = JSON.stringify({ t: new Date(row.createdAt).toISOString(), id: String(row._id) });
  return Buffer.from(payload, "utf8").toString("base64");
}

function listTransactions(q = {}) {
  const data = ensureLoaded();
  const VALID_ACTIONS = new Set(["buy", "claim", "deposit", "listing", "cancel", "sell"]);
  const action = q.action || q.type;
  const limit = Math.min(parseInt(q.limit, 10) || 50, 200);
  const cursor = parseCursor(q.cursor);

  let rows = data.transactions.slice().sort((a, b) => {
    const dt = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    if (dt !== 0) return dt;
    return String(b._id).localeCompare(String(a._id));
  });

  rows = rows.filter((t) => {
    if (action && action !== "all" && action !== "*") {
      if (!VALID_ACTIONS.has(action) || t.type !== action) return false;
    }
    if (q.gasMethod && q.gasMethod !== "all") {
      if (t.gasMethod !== q.gasMethod) return false;
    }
    if (q.property != null && q.property !== "" && q.property !== "all") {
      const pid = Number(q.property);
      if (Number.isFinite(pid) && Number(t.propertyId) !== pid) return false;
    }
    if (q.wallet && String(t.from).toLowerCase() !== String(q.wallet).toLowerCase()) {
      return false;
    }
    if (q.txHash && String(t.txHash).toLowerCase() !== String(q.txHash).toLowerCase()) {
      return false;
    }
    if (cursor) {
      const tt = new Date(t.createdAt).getTime();
      if (tt > cursor.t) return false;
      if (tt === cursor.t && String(t._id) >= cursor.id) return false;
    }
    return true;
  });

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    transactions: page.map((r) => ({ ...r, action: r.type })),
    nextCursor: hasMore ? makeCursor(page[page.length - 1]) : null,
    count: page.length,
  };
}

function getGlobalStats() {
  const data = ensureLoaded();
  let totalClaimed = 0, totalInvested = 0, totalDeposited = 0;
  let claimCount = 0, buyCount = 0, depositCount = 0, ugfTransactions = 0;
  const wallets = new Set();
  const props = new Set();

  for (const t of data.transactions) {
    if (t.from) wallets.add(String(t.from).toLowerCase());
    if (t.propertyId != null) props.add(Number(t.propertyId));
    if (t.gasMethod === "ugf") ugfTransactions++;
    if (t.type === "claim") { totalClaimed += Number(t.amount || 0); claimCount++; }
    if (t.type === "buy") { totalInvested += Number(t.amount || 0); buyCount++; }
    if (t.type === "deposit") { totalDeposited += Number(t.amount || 0); depositCount++; }
  }

  const totalTransactions = data.transactions.length;
  return {
    totalTransactions,
    ugfTransactions,
    ethTransactions: Math.max(0, totalTransactions - ugfTransactions),
    ugfShare: totalTransactions > 0 ? Math.round((ugfTransactions / totalTransactions) * 1000) / 1000 : 0,
    totalClaimed,
    totalInvested,
    totalDeposited,
    totalVolume: totalClaimed + totalInvested + totalDeposited,
    claimCount,
    buyCount,
    depositCount,
    distinctWallets: wallets.size,
    distinctProperties: props.size,
  };
}

function getWalletStats(wallet) {
  const data = ensureLoaded();
  const w = String(wallet || "").toLowerCase();
  let totalClaimed = 0, totalInvested = 0, claimCount = 0, buyCount = 0, totalTransactions = 0, ugfTransactions = 0;
  for (const t of data.transactions) {
    if (String(t.from).toLowerCase() !== w) continue;
    totalTransactions++;
    if (t.gasMethod === "ugf") ugfTransactions++;
    if (t.type === "claim") { totalClaimed += Number(t.amount || 0); claimCount++; }
    if (t.type === "buy") { totalInvested += Number(t.amount || 0); buyCount++; }
  }
  return {
    wallet: w,
    totalTransactions,
    ugfTransactions,
    totalClaimed,
    totalInvested,
    claimCount,
    buyCount,
  };
}

function getTimeseries(days = 30, bucket = "day") {
  const data = ensureLoaded();
  const sinceMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const map = new Map();

  for (const t of data.transactions) {
    const dt = new Date(t.createdAt);
    if (dt.getTime() < sinceMs) continue;
    const iso = dt.toISOString();
    const key = bucket === "hour" ? `${iso.slice(0, 13)}:00` : iso.slice(0, 10);
    if (!map.has(key)) {
      map.set(key, { day: key, count: 0, volume: 0, rent: 0, buys: 0, deposits: 0, ugf: 0 });
    }
    const row = map.get(key);
    const amt = Number(t.amount || 0);
    row.count += 1;
    row.volume += amt;
    if (t.type === "claim") row.rent += amt;
    if (t.type === "buy") row.buys += amt;
    if (t.type === "deposit") row.deposits += amt;
    if (t.gasMethod === "ugf") row.ugf += 1;
  }

  return Array.from(map.values()).sort((a, b) => a.day.localeCompare(b.day));
}

function resetForTests() {
  state = EMPTY_STATE();
  activeFile = null;
}

module.exports = {
  isDbConnected,
  upsertEpoch,
  listEpochs,
  upsertUser,
  getUser,
  listAllUsers,
  insertTransaction,
  listTransactions,
  getGlobalStats,
  getWalletStats,
  getTimeseries,
  PRIMARY_FILE,
  resetForTests,
};
