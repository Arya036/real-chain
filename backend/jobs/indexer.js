// ─────────────────────────────────────────────────────────────────────────────
// indexer.js — periodic chain-event scanner.
//
// Scans the relevant log topics from each property's contract trio, persists
// authoritative records into Mongo, and replaces the unauthenticated client
// POST flow for analytics. Runs as a setInterval inside the same Node process
// as the API server (fine for our scale; spin out into a worker dyno later).
//
// Runs every 12 seconds when ENABLE_INDEXER=true and Mongo is connected.
//
// Indexed events:
//   PropertyFactory.PropertyCreated       → Property row
//   PropertyToken.Transfer                → Holding rows + transfer count
//   RentalDistribution.RentalDeposited    → Transaction(type=deposit)
//   RentalDistribution.AllDividendsClaimed→ Transaction(type=claim)
//   Marketplace.TokensBought              → Transaction(type=buy)
//   Marketplace.ListingCreated            → Transaction(type=listing)
//   Marketplace.ListingCancelled          → Transaction(type=cancel)
//
// Checkpointing is per (chainId, contractAddress, eventName) so any single
// event can be re-indexed independently without losing the others.
// ─────────────────────────────────────────────────────────────────────────────

const path = require("path");
const fs = require("fs");
const { ethers } = require("ethers");
const mongoose = require("mongoose");

const Property = require("../models/Property");
const Transaction = require("../models/Transaction");
const Holding = require("../models/Holding");
const Epoch = require("../models/Epoch");
const IndexerCheckpoint = require("../models/IndexerCheckpoint");
const logger = require("../logger");

const POLL_MS = 20_000;
const UNREACHABLE_BACKOFF_MS = 5 * 60_000; // when RPC is down, sleep 5 minutes before retrying
const CHUNK_BLOCKS = Number(process.env.INDEXER_CHUNK_BLOCKS) || 190; // fits Base Sepolia public RPC 200-block cap; auto-shrinks on stricter RPCs
const MAX_INITIAL_LOOKBACK = Number(process.env.INDEXER_MAX_LOOKBACK) || 2000; // prevents 300k+ block catch-up stall on fresh DB
const CHUNK_DELAY_MS = 300;  // pause between chunks to avoid Alchemy 429s
const RETRY_DELAY_MS = 3000; // backoff on rate-limit before retrying
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const START_BLOCK = Number(process.env.INDEXER_START_BLOCK) || 0; // set near deploy block to avoid scanning from genesis
const ZERO = ethers.ZeroAddress;

// Detects "RPC endpoint not reachable" so we can downgrade the log level and
// back off instead of spamming ERROR every 20s when the local Hardhat node
// isn't running. Covers ECONNREFUSED, ENOTFOUND, ETIMEDOUT, and ethers'
// SERVER_ERROR / NETWORK_ERROR codes.
function isRpcUnreachable(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  if (err?.code === "ECONNREFUSED" || err?.code === "ENOTFOUND" || err?.code === "ETIMEDOUT") return true;
  if (err?.code === "NETWORK_ERROR" || err?.code === "SERVER_ERROR") return true;
  return (
    msg.includes("econnrefused") ||
    msg.includes("enotfound") ||
    msg.includes("etimedout") ||
    msg.includes("failed to fetch") ||
    msg.includes("could not detect network")
  );
}

const ABI_FACTORY = [
  "event PropertyCreated(uint256 indexed propertyId,string name,address propertyToken,address rentalDistribution,address marketplace,address owner)",
  "function getPropertiesCount() view returns (uint256)",
  "function properties(uint256) view returns (string name,string location,uint256 valueInr,address propertyToken,address rentalDistribution,address marketplace,address owner)",
];
const ABI_TOKEN = [
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
];
const ABI_RENTAL = [
  "event RentalDeposited(uint256 indexed epochIndex,uint256 amount,uint256 timestamp)",
  "event AllDividendsClaimed(address indexed user,uint256 totalAmount,uint256 epochCount)",
  "event DividendsClaimed(address indexed user,uint256 amount)",
  "function epochCount() view returns (uint256)",
  "function getEpoch(uint256) view returns (uint256 totalAmount,uint256 snapshotTime,uint256 timestamp)",
];
const ABI_MARKET = [
  "event TokensBought(address indexed buyer,address indexed seller,uint256 tokenAmount,uint256 usdcCost)",
  "event ListingCreated(uint256 indexed listingId,address indexed seller,uint256 amount,uint256 pricePerToken)",
  "event ListingCancelled(uint256 indexed listingId,address indexed seller)",
  "function pricePerToken() view returns (uint256)",
];

function loadDeployedAddresses() {
  const p = path.resolve(__dirname, "../../deployed-addresses.json");
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, "utf8")); }
  catch (e) { logger.warn({ err: e.message }, "indexer: deployed-addresses parse failed"); return null; }
}

function getRpcUrl(addrs) {
  const net = String(addrs?.network || "").toLowerCase();
  if (net === "localhost" || net === "hardhat") {
    return process.env.LOCAL_RPC_URL || "http://127.0.0.1:8545";
  }
  return process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org";
}

function getProvider(addrs) {
  return new ethers.JsonRpcProvider(getRpcUrl(addrs));
}

async function getCheckpoint(chainId, addr, event, latest) {
  const row = await IndexerCheckpoint.findOne({
    chainId, contractAddress: addr.toLowerCase(), eventName: event,
  });
  if (row?.lastBlock != null) return row.lastBlock;
  if (Number.isFinite(latest) && latest > 0) {
    return Math.max(START_BLOCK, latest - MAX_INITIAL_LOOKBACK);
  }
  return START_BLOCK;
}
async function setCheckpoint(chainId, addr, event, block) {
  await IndexerCheckpoint.findOneAndUpdate(
    { chainId, contractAddress: addr.toLowerCase(), eventName: event },
    { lastBlock: block },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
  );
}

// Generic chunked log scanner. Adapts chunk size automatically when RPC
// providers enforce smaller eth_getLogs block ranges (e.g. Alchemy free tier
// = 10 blocks, Base Sepolia public RPC = 200 blocks).
async function scanLogs(provider, contract, eventName, fromBlock, latest, handler, ctx) {
  let cursor = fromBlock;
  let chunk = CHUNK_BLOCKS;
  while (cursor <= latest) {
    const to = Math.min(cursor + chunk - 1, latest);
    let logs = [];
    let retries = 0;
    let shrunk = false;
    while (retries < 3) {
      try {
        logs = await contract.queryFilter(eventName, cursor, to);
        break; // success
      } catch (e) {
        const msg = String(e?.error?.message || e?.message || "");
        const capMatch = msg.match(/limited to a (\d+) range/i) || msg.match(/up to a (\d+) block range/i) || msg.match(/max block range (\d+)/i);
        if (capMatch) {
          const cap = Math.max(1, Number(capMatch[1]));
          if (cap < chunk) {
            chunk = cap;
            shrunk = true;
            break; // retry outer loop immediately with smaller chunk
          }
        }
        if (/block range|range too large|exceeds max/i.test(msg) && chunk > 10) {
          chunk = 10;
          shrunk = true;
          break;
        }
        const is429 = msg.includes("429") || msg.includes("exceeded");
        if (is429 && retries < 2) {
          retries++;
          await sleep(RETRY_DELAY_MS * retries);
          continue;
        }
        logger.warn({ event: eventName, range: [cursor, to] }, "indexer: queryFilter failed; retry next tick");
        return; // bail out; next tick will retry the same range
      }
    }
    if (shrunk) continue;
    for (const log of logs) {
      try { await handler(log, ctx); }
      catch (e) { logger.warn({ event: eventName, txHash: log.transactionHash, err: e.message }, "indexer: handler failed"); }
    }
    await setCheckpoint(ctx.chainId, contract.target, eventName, to);
    cursor = to + 1;
    if (cursor <= latest) await sleep(CHUNK_DELAY_MS); // pace requests
  }
}

async function upsertTransfer(log, ctx) {
  const { propertyId } = ctx;
  const from = log.args.from.toLowerCase();
  const to   = log.args.to.toLowerCase();
  const val  = BigInt(log.args.value);

  // Mints (from = 0) credit only `to`. Burns (to = 0) debit only `from`.
  if (from !== ZERO) {
    const cur = await Holding.findOne({ propertyId, wallet: from });
    const next = (BigInt(cur?.balance || "0") - val).toString();
    await Holding.findOneAndUpdate(
      { propertyId, wallet: from },
      { balance: next, chainId: ctx.chainId },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );
  }
  if (to !== ZERO) {
    const cur = await Holding.findOne({ propertyId, wallet: to });
    const next = (BigInt(cur?.balance || "0") + val).toString();
    await Holding.findOneAndUpdate(
      { propertyId, wallet: to },
      { balance: next, chainId: ctx.chainId },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );
  }
}

async function upsertTransaction(doc) {
  // Idempotent on txHash because of the unique index — duplicate inserts
  // are silently ignored, which lets the indexer be restarted at will.
  try { await Transaction.create(doc); }
  catch (e) {
    if (e.code === 11000) return; // duplicate key — already indexed
    throw e;
  }
}

// Fast direct-read bootstrap for fresh MongoDB Atlas deployments so Properties,
// initial Holdings, and historical Epochs hydrate in < 2s without replaying
// 300k+ historical blocks.
async function bootstrapDirectState(provider, factory, addrs, chainId) {
  const onChainCount = Number(await factory.getPropertiesCount());
  const dbCount = await Property.countDocuments({ chainId });
  if (onChainCount === 0 || dbCount >= onChainCount) return;

  logger.info({ onChainCount, dbCount, chainId }, "indexer: bootstrapping fresh DB via direct contract reads");
  for (let i = 0; i < onChainCount; i++) {
    const p = await factory.properties(i);
    const ownerLc = String(p.owner || "").toLowerCase();
    const token = new ethers.Contract(p.propertyToken, ABI_TOKEN, provider);
    const rental = new ethers.Contract(p.rentalDistribution, ABI_RENTAL, provider);
    const market = new ethers.Contract(p.marketplace, ABI_MARKET, provider);

    const [tsRaw, ownerBalRaw, pptRaw, epochCountRaw] = await Promise.all([
      token.totalSupply().catch(() => 0n),
      token.balanceOf(p.owner).catch(() => 0n),
      market.pricePerToken().catch(() => 0n),
      rental.epochCount().catch(() => 0n),
    ]);
    const totalSupply = Number(ethers.formatEther(tsRaw));
    const tokensRemaining = Math.max(0, Number(ethers.formatEther(ownerBalRaw)));
    const pricePerToken = Number(pptRaw) / 1e6;
    const epochCount = Number(epochCountRaw);

    let totalRentDeposited = 0;
    let lastDepositAt = null;
    for (let j = 0; j < epochCount; j++) {
      try {
        const [amt, , ts] = await rental.getEpoch(j);
        const amountHuman = Number(amt) / 1e6;
        const tsNum = Number(ts);
        totalRentDeposited += amountHuman;
        lastDepositAt = new Date(tsNum * 1000);
        await Epoch.findOneAndUpdate(
          { propertyId: i, epochIndex: j },
          {
            propertyId: i,
            epochIndex: j,
            amount: amountHuman,
            amountRaw: amt.toString(),
            timestamp: tsNum,
            depositor: ownerLc,
            chainId,
          },
          { upsert: true }
        );
      } catch { /* skip single unreadable epoch */ }
    }

    await Property.findOneAndUpdate(
      { propertyId: i },
      {
        propertyId: i,
        name: p.name,
        location: p.location,
        totalValue: Number(p.valueInr),
        tokenAddress: p.propertyToken,
        rentalAddress: p.rentalDistribution,
        marketAddress: p.marketplace,
        owner: ownerLc,
        chainId,
        totalSupply,
        availableSupply: tokensRemaining,
        tokensRemaining,
        pricePerToken,
        epochCount,
        totalRentDeposited,
        lastDepositAt,
      },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );

    const existingHoldings = await Holding.countDocuments({ propertyId: i });
    if (existingHoldings === 0) {
      if (ownerBalRaw > 0n) {
        await Holding.findOneAndUpdate(
          { propertyId: i, wallet: ownerLc },
          { balance: ownerBalRaw.toString(), chainId },
          { upsert: true }
        );
      }
      const demoInv = addrs?.demoInvestor || process.env.VITE_DEMO_INVESTOR_ADDRESS;
      if (demoInv && /^0x[a-fA-F0-9]{40}$/.test(demoInv) && demoInv.toLowerCase() !== ownerLc) {
        const invBal = await token.balanceOf(demoInv).catch(() => 0n);
        if (invBal > 0n) {
          await Holding.findOneAndUpdate(
            { propertyId: i, wallet: demoInv.toLowerCase() },
            { balance: invBal.toString(), chainId },
            { upsert: true }
          );
        }
      }
    }
  }
}

async function indexFactory(provider, factoryAddr, chainId, addrs) {
  const factory = new ethers.Contract(factoryAddr, ABI_FACTORY, provider);
  await bootstrapDirectState(provider, factory, addrs, chainId).catch((err) => {
    logger.warn({ err: err.message }, "indexer: direct bootstrap failed; continuing with log scan");
  });
  const latest = await provider.getBlockNumber();
  const from = await getCheckpoint(chainId, factoryAddr, "PropertyCreated", latest);
  await scanLogs(provider, factory, "PropertyCreated", from, latest, async (log) => {
    const { propertyId, name, propertyToken, rentalDistribution, marketplace, owner } = log.args;
    let location = "";
    let valueInr = 0;
    try {
      const p = await factory.properties(propertyId);
      location = p.location;
      valueInr = Number(p.valueInr);
    } catch { /* tolerate read failure; metadata can be filled by /sync later */ }
    await Property.findOneAndUpdate(
      { propertyId: Number(propertyId) },
      {
        propertyId: Number(propertyId),
        name,
        location,
        totalValue: valueInr,
        tokenAddress: propertyToken,
        rentalAddress: rentalDistribution,
        marketAddress: marketplace,
        owner: owner.toLowerCase(),
        chainId,
      },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );
  }, { chainId });
}

async function indexProperty(provider, doc, chainId) {
  const ctx = { chainId, propertyId: doc.propertyId };
  const token = new ethers.Contract(doc.tokenAddress, ABI_TOKEN, provider);
  const rental = new ethers.Contract(doc.rentalAddress, ABI_RENTAL, provider);
  const market = new ethers.Contract(doc.marketAddress, ABI_MARKET, provider);
  const latest = await provider.getBlockNumber();

  // Holdings ─ Transfer events
  const fromT = await getCheckpoint(chainId, doc.tokenAddress, "Transfer", latest);
  await scanLogs(provider, token, "Transfer", fromT, latest, upsertTransfer, ctx);

  // Rent deposits
  const fromD = await getCheckpoint(chainId, doc.rentalAddress, "RentalDeposited", latest);
  await scanLogs(provider, rental, "RentalDeposited", fromD, latest, async (log) => {
    const epochIdx = Number(log.args.epochIndex);
    const amountRaw = log.args.amount.toString();
    const amountHuman = Number(log.args.amount) / 1e6;
    const ts = Number(log.args.timestamp);

    await upsertTransaction({
      txHash: log.transactionHash,
      type: "deposit",
      from: doc.owner,
      propertyId: doc.propertyId,
      amount: amountHuman,
      gasMethod: "eth",
      status: "confirmed",
      chainId,
    });

    // Persist epoch to the Epoch collection
    await Epoch.findOneAndUpdate(
      { propertyId: doc.propertyId, epochIndex: epochIdx },
      {
        propertyId: doc.propertyId,
        epochIndex: epochIdx,
        amount: amountHuman,
        amountRaw,
        timestamp: ts,
        txHash: log.transactionHash,
        depositor: doc.owner,
        chainId,
      },
      { upsert: true }
    );
  }, ctx);

  // Claims (V1 AllDividendsClaimed + V2 DividendsClaimed)
  const fromC = await getCheckpoint(chainId, doc.rentalAddress, "AllDividendsClaimed", latest);
  await scanLogs(provider, rental, "AllDividendsClaimed", fromC, latest, async (log) => {
    await upsertTransaction({
      txHash: log.transactionHash,
      type: "claim",
      from: log.args.user.toLowerCase(),
      propertyId: doc.propertyId,
      amount: Number(log.args.totalAmount) / 1e6,
      gasMethod: "eth",
      status: "confirmed",
      chainId,
    });
  }, ctx);

  const fromC2 = await getCheckpoint(chainId, doc.rentalAddress, "DividendsClaimed", latest);
  await scanLogs(provider, rental, "DividendsClaimed", fromC2, latest, async (log) => {
    await upsertTransaction({
      txHash: log.transactionHash,
      type: "claim",
      from: log.args.user.toLowerCase(),
      propertyId: doc.propertyId,
      amount: Number(log.args.amount) / 1e6,
      gasMethod: "eth",
      status: "confirmed",
      chainId,
    });
  }, ctx);

  // Marketplace events
  const fromB = await getCheckpoint(chainId, doc.marketAddress, "TokensBought", latest);
  await scanLogs(provider, market, "TokensBought", fromB, latest, async (log) => {
    await upsertTransaction({
      txHash: log.transactionHash,
      type: "buy",
      from: log.args.buyer.toLowerCase(),
      propertyId: doc.propertyId,
      amount: Number(log.args.usdcCost) / 1e6,
      tokenAmount: Number(ethers.formatEther(log.args.tokenAmount)),
      gasMethod: "eth",
      status: "confirmed",
      chainId,
    });
  }, ctx);

  const fromL = await getCheckpoint(chainId, doc.marketAddress, "ListingCreated", latest);
  await scanLogs(provider, market, "ListingCreated", fromL, latest, async (log) => {
    await upsertTransaction({
      txHash: log.transactionHash,
      type: "listing",
      from: log.args.seller.toLowerCase(),
      propertyId: doc.propertyId,
      amount: 0,
      tokenAmount: Number(ethers.formatEther(log.args.amount)),
      gasMethod: "eth",
      status: "confirmed",
      chainId,
    });
  }, ctx);

  const fromX = await getCheckpoint(chainId, doc.marketAddress, "ListingCancelled", latest);
  await scanLogs(provider, market, "ListingCancelled", fromX, latest, async (log) => {
    await upsertTransaction({
      txHash: log.transactionHash,
      type: "cancel",
      from: log.args.seller.toLowerCase(),
      propertyId: doc.propertyId,
      amount: 0,
      gasMethod: "eth",
      status: "confirmed",
      chainId,
    });
  }, ctx);

  // ── Denormalised property snapshot ─────────────────────────────────────
  // Tokens-remaining + price-per-token are read live each tick so the
  // Marketplace card / Owner panel always render fresh values without the
  // frontend having to walk every contract.
  try {
    const [totalSupplyRaw, ownerBalanceRaw, pricePerTokenRaw] = await Promise.all([
      token.totalSupply(),
      token.balanceOf(doc.owner),
      market.pricePerToken().catch(() => 0n),
    ]);
    const totalSupply = Number(ethers.formatEther(totalSupplyRaw));
    const ownerSupply = Number(ethers.formatEther(ownerBalanceRaw));
    // tokensRemaining = owner's unsold primary supply (matches Home.jsx)
    const tokensRemaining = Math.max(0, ownerSupply);
    const pricePerToken = Number(pricePerTokenRaw) / 1e6;

    // Pull rent aggregates from the rows we just persisted so cadence /
    // last-deposit projections come straight off the same source of truth
    // the Claim Rent / Owner screens already consume.
    const [recentDeposits, totalRentRow, epochCountVal] = await Promise.all([
      Transaction.find({ propertyId: doc.propertyId, type: "deposit" })
        .sort({ createdAt: -1 })
        .limit(12),
      Transaction.aggregate([
        { $match: { propertyId: doc.propertyId, type: "deposit" } },
        { $group: { _id: null, total: { $sum: "$amount" } } },
      ]),
      rental.epochCount().then((n) => Number(n)).catch(() => null),
    ]);

    let cadenceDays = null;
    let lastDepositAt = null;
    if (recentDeposits.length >= 1) {
      lastDepositAt = recentDeposits[0].createdAt;
    }
    if (recentDeposits.length >= 2) {
      const sorted = [...recentDeposits].sort((a, b) => a.createdAt - b.createdAt);
      const gaps = [];
      for (let k = 1; k < sorted.length; k++) {
        gaps.push((sorted[k].createdAt - sorted[k - 1].createdAt) / 86_400_000);
      }
      gaps.sort((a, b) => a - b);
      cadenceDays = Math.max(1, Math.round(gaps[Math.floor(gaps.length / 2)]));
    }

    await Property.findOneAndUpdate(
      { propertyId: doc.propertyId },
      {
        totalSupply,
        availableSupply: tokensRemaining,
        tokensRemaining,
        pricePerToken,
        epochCount: epochCountVal ?? doc.epochCount ?? 0,
        totalRentDeposited: totalRentRow[0]?.total || 0,
        lastDepositAt,
        cadenceDays,
      },
      { returnDocument: "after" }
    );
  } catch (err) {
    logger.debug({ propertyId: doc.propertyId, err: err.message }, "indexer: snapshot read failed");
  }
}

async function tick() {
  const addrs = loadDeployedAddresses();
  if (!addrs?.factory) {
    logger.debug("indexer: deployed-addresses.json missing factory; skipping tick");
    return;
  }
  const provider = getProvider(addrs);
  const network = await provider.getNetwork();
  const chainId = Number(network.chainId);

  await indexFactory(provider, addrs.factory, chainId, addrs);

  const properties = await Property.find({ chainId });
  for (let i = 0; i < properties.length; i++) {
    // eslint-disable-next-line no-await-in-loop
    await indexProperty(provider, properties[i], chainId);
    if (i < properties.length - 1) await sleep(500); // pace between properties
  }
}

let timer = null;
let unreachableSince = 0; // ms timestamp of first consecutive unreachable tick; 0 when healthy
function start() {
  if (timer) return;
  if (process.env.ENABLE_INDEXER !== "true") {
    logger.info("indexer: disabled (set ENABLE_INDEXER=true to enable)");
    return;
  }
  if (mongoose.connection.readyState !== 1) {
    logger.warn("indexer: Mongo not connected; will retry when DB comes up");
  }
  logger.info("indexer: starting (poll every " + (POLL_MS / 1000) + "s)");
  const loop = async () => {
    let nextDelay = POLL_MS;
    try {
      if (mongoose.connection.readyState === 1) {
        await tick();
        if (unreachableSince) {
          logger.info("indexer: RPC reachable again, resuming normal polling");
          unreachableSince = 0;
        }
      }
    } catch (e) {
      if (isRpcUnreachable(e)) {
        const url = getRpcUrl(loadDeployedAddresses());
        if (!unreachableSince) {
          unreachableSince = Date.now();
          logger.warn(
            { rpc: url, err: e.message },
            `indexer: RPC unreachable; backing off to ${UNREACHABLE_BACKOFF_MS / 1000}s polling until it responds`
          );
        } else {
          // Stay quiet on subsequent unreachable ticks to keep the log clean.
          logger.debug({ rpc: url, err: e.message }, "indexer: RPC still unreachable");
        }
        nextDelay = UNREACHABLE_BACKOFF_MS;
      } else {
        logger.error({ err: e.message }, "indexer: tick failed");
      }
    } finally {
      timer = setTimeout(loop, nextDelay);
    }
  };
  timer = setTimeout(loop, 1500); // small initial delay so the API binds first
}

function stop() {
  if (timer) { clearTimeout(timer); timer = null; }
}

module.exports = { start, stop, tick };
