<div align="center">

# RealChain

### Fractional Real-Estate Settlement · Snapshot-Secured USDC Yield · O(1) Dividend Engine

[![Network](https://img.shields.io/badge/Network-Base_Sepolia_(84532)-0052FF?style=for-the-badge&logo=ethereum)](https://sepolia.basescan.org)
[![Tests](https://img.shields.io/badge/Hardhat_Tests-35_Passing-22c55e?style=for-the-badge)](test/)
[![Backend](https://img.shields.io/badge/API-Express_5_+_MongoDB-16a34a?style=for-the-badge)](backend/)
[![Frontend](https://img.shields.io/badge/UI-React_18_+_Vite_7-2563eb?style=for-the-badge)](frontend/)
[![License](https://img.shields.io/badge/License-Apache_2.0-64748b?style=for-the-badge)](LICENSE)

**Split any property into 100 fractional ERC-20 shares · Distribute net monthly rent in USDC · Trade peer-to-peer anytime**

Try real Base Sepolia smart contracts in one click with **Sandbox Mode** (pre-funded **Demo Owner** & **Demo Investor** personas — zero MetaMask install or test ETH required).

</div>

---

## Why RealChain Exists

Co-owning rental real estate breaks down around three concrete problems:

1. **Illiquidity Trap:** When multiple investors co-own one property, an owner who needs capital early is stuck until everyone agrees to sell the entire building. Tokenizing each property into **100 fungible `PROP` shares (`1 PROP = 1%`)** lets any holder sell their slice anytime on a peer-to-peer marketplace.
2. **Dividend Timing & Accounting Disputes:** Tracking who owned shares on rent day — and proving that maintenance deductions are honest — breaks down in spreadsheets. Worse, naive dividend smart contracts that read **live** balances allow attackers to buy shares *after* rent arrives, claim unearned dividends, and sell immediately.
3. **High-Friction Web3 Onboarding:** Asking non-crypto users or recruiters to install MetaMask, save a seed phrase, switch networks, and fund testnet ETH blocks real product evaluation.

### Why a 2-Role Model (`Owner` + `Investor`), Not 3?

RealChain intentionally models **Property Owner / Asset Manager** and **Fractional Investor** — matching commercial RWA platforms like RealT, Lofty, and Strata/WiseX:
- Real tenants pay rent off-chain (bank transfer, UPI, ACH), creating a natural fiat-to-chain custody boundary.
- Variable expenses (plumbing repairs, property tax, insurance) must be deducted **before** depositing net distributable USDC, because the dividend contract permanently locks 100% of every deposit for token holders.
- Owners bridge that transparency gap with **Itemized Monthly Rent Breakdown Statements** (`Gross Rent − Maintenance = Net Pool` + notes) stored alongside each immutable on-chain epoch.

### Why Hybrid CQRS (On-Chain L2 + Off-Chain Read Model)?

| Concern | On-Chain (Base Sepolia L2) | Off-Chain (Express 5 + MongoDB / Fallback) | Why This Split Matters |
|---|---|---|---|
| **Ownership & Custody** | `PropertyToken` (`ERC20Votes`) | Mirrored in `Holding` | Prevents DB tampering; queries stay O(1) |
| **Settlement & Atomicity** | `RentalDistribution` (V1/V2), `Marketplace` | Indexed in `Epoch`, `Transaction` | Atomic swaps; zero double-claims |
| **Rent Breakdown Slips** | `(total, snapshotTime, ts)` | `monthLabel`, `grossRent`, `maintenanceCost`, `note` | Keeps gas cheap while making deductions auditable |
| **Feeds & Analytics** | Raw logs (200-block public RPC cap) | Keyset cursor pagination + `timeseries` | Instant loads without scanning thousands of blocks |
| **Human Labels** | Only `0x...` addresses | `User`, `AuthUser`, `GET /api/users/labels` | Never leaks emails/PII on a public ledger |
| **Demo Onboarding** | Receives signed testnet txs | `POST /api/sandbox/execute` allowlisted signer | Real on-chain demos with zero MetaMask setup |

---

## End-to-End Product Workflows

- **Property Tokenization:** Owners deploy an isolated 3-contract suite (`PropertyToken`, `RentalDistribution`, `Marketplace`) via `PropertyFactory`. Exactly **100 `PROP`** are minted to the owner with automatic self-delegation enabled from genesis.
- **Primary & Non-Custodial Secondary Trading:** Investors buy primary shares directly from the owner or list/buy shares P2P. Secondary listings are **allowance-based rather than token-escrowed** — keeping tokens in the seller's wallet preserves their `ERC20Votes` voting/dividend checkpoints so rent is never trapped inside the marketplace while listed.
- **Monthly Rent Deposits + Itemized Statements:** Owners deposit net USDC rent (minimum `1 USDC` anti-spam guard) and attach optional itemized statements (`monthLabel`, `grossRent`, `maintenanceCost`, `note`) — or add/edit statements retroactively on existing epochs.
- **Exact Pro-Rata Rent Claims:** On `/dividends`, investors see **their exact historical snapshot share** (e.g., `$300.00 · 30.00%`) distinctly from the **building-wide total pool** (`$1,000.00`), claim per epoch or 1-tap `Claim All`, and view collection timestamps plus clickable BaseScan transaction proofs.
- **1-Click Sandbox Mode:** Flip between **Demo Owner** and **Demo Investor** directly from the navbar to execute real Base Sepolia transactions without installing a browser wallet.

---

## System Architecture

### 1. Full-Stack Hybrid (CQRS) Architecture

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'fontFamily': 'ui-sans-serif, system-ui, sans-serif', 'fontSize': '13px', 'lineColor': '#475569', 'primaryTextColor': '#0f172a', 'edgeLabelBackground': '#f8fafc'}}}%%
flowchart TB
  subgraph Client["Client Tier — Browser"]
    SPA["React 18 SPA (Owner & Investor Views)"]
    MM["MetaMask Signer (Optional)"]
  end

  subgraph Backend["API & Worker Tier — Node.js / Express 5"]
    REST["Express 5 REST API (Rate Limit · SIWE · Cache)"]
    SBX["1-Click Sandbox Signer (/api/sandbox)"]
    IDX["Event Indexer (20s Checkpointed Poll)"]
  end

  subgraph Storage["Read Store Tier — Persistence"]
    MDB[("MongoDB (8 Indexed Collections)")]
    FBK[("JSON Fallback Store (Offline Safe)")]
  end

  subgraph Chain["Settlement Tier — Base Sepolia L2 (84532)"]
    FAC["PropertyFactory + MockUSDC"]
    TRIO["Isolated Property Trio (100 PROP · Rental V1/V2 · Market)"]
  end

  SPA -- "1. O(1) reads & statements" --> REST
  REST --> MDB
  REST -. "Offline fallback" .-> FBK
  SPA -- "2a. 1-click demo tx" --> SBX
  SPA -. "2b. Self-custody tx" .-> MM
  SBX -- "Allowlisted tx" --> TRIO
  MM -- "Signed tx" --> TRIO
  FAC -- "Deploys per building" --> TRIO
  TRIO -- "3. Contract events" --> IDX
  IDX -- "4. Idempotent upserts" --> MDB
  SPA -. "Fallback RPC reads" .-> TRIO

  classDef clientNode fill:#ffffff,stroke:#2563eb,stroke-width:1.5px,color:#0f172a
  classDef apiNode fill:#ffffff,stroke:#16a34a,stroke-width:1.5px,color:#0f172a
  classDef dbNode fill:#ffffff,stroke:#d97706,stroke-width:1.5px,color:#0f172a
  classDef chainNode fill:#ffffff,stroke:#4f46e5,stroke-width:1.5px,color:#0f172a

  class SPA,MM clientNode
  class REST,SBX,IDX apiNode
  class MDB,FBK dbNode
  class FAC,TRIO chainNode

  style Client fill:#eff6ff,stroke:#93c5fd,stroke-width:1.5px,color:#1e3a8a
  style Backend fill:#f0fdf4,stroke:#86efac,stroke-width:1.5px,color:#14532d
  style Storage fill:#fffbeb,stroke:#fcd34d,stroke-width:1.5px,color:#92400e
  style Chain fill:#eef2ff,stroke:#a5b4fc,stroke-width:1.5px,color:#312e81
```

- **1. Read path (solid arrows):** Fast `O(1)` queries hit MongoDB through Express; if MongoDB is offline, `/epochs`, `/transactions`, and `/users` fall back to the local JSON store, and `HolderList` falls back to direct RPC reads.
- **2. Write path (`2a` Sandbox vs `2b` MetaMask):** Every action routes through one unified frontend hook — Sandbox hits the allowlisted server signer (no wallet needed), while self-custody signs locally in MetaMask.
- **3–4. Event sync:** `indexer.js` polls Base Sepolia every `20s` from saved block checkpoints and idempotently upserts MongoDB.

### 2. Transaction & Sync Lifecycle

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'fontFamily': 'ui-sans-serif, system-ui, sans-serif', 'actorBkg': '#0f172a', 'actorTextColor': '#f8fafc', 'actorBorder': '#334155', 'signalColor': '#334155', 'signalTextColor': '#0f172a', 'labelBoxBkgColor': '#f1f5f9', 'labelTextColor': '#0f172a', 'noteBkgColor': '#fef3c7', 'noteTextColor': '#78350f', 'activationBkgColor': '#dbeafe'}}}%%
sequenceDiagram
  autonumber
  participant UI as React SPA
  participant API as Express 5 API
  participant L2 as Base Sepolia L2
  participant DB as MongoDB / Fallback

  rect rgb(238, 242, 255)
    Note over UI,L2: Phase 1 — On-Chain Settlement
    alt 1-Click Sandbox (No Wallet)
      UI->>API: POST /api/sandbox/execute
      API->>L2: Resolve target via PropertyFactory(id) + auto-approve + sign
      L2-->>API: Tx receipt (status: 1)
      API-->>UI: 200 OK { hash, gasMethod: "sandbox" }
    else Self-Custody (MetaMask)
      UI->>L2: User signs & broadcasts directly
      L2-->>UI: Tx receipt (status: 1)
    end
  end

  rect rgb(236, 253, 245)
    Note over UI,DB: Phase 2 — Fast-Path Metadata (Instant UI Update)
    UI->>API: POST /api/transactions (txHash, epochIds)
    API->>DB: Dedup by txHash & update user totals
    opt Rent Deposit / Statement Edit
      UI->>API: POST /api/properties/:id/epochs (Gross - Maint = Net)
      API->>DB: Upsert itemized statement
    end
  end

  rect rgb(255, 251, 235)
    Note over L2,DB: Phase 3 — Authoritative Reconciliation (Every 20s)
    API->>L2: queryFilter(checkpoint..latest)
    L2-->>API: Verified contract logs
    API->>DB: Idempotent upsert
  end
```

- **Phase 1 (Indigo):** On-chain execution either via the allowlisted Sandbox signer or direct MetaMask signature.
- **Phase 2 (Green):** Immediate off-chain write so itemized rent statements and claim `epochIds` show up right away without waiting for the next indexer poll.
- **Phase 3 (Amber):** Background indexer reconciles authoritative on-chain events every `20s`, guaranteeing consistency even if the user closes their tab mid-transaction.

---

## Core Systems Engineering Pillars

### 1. Financial Security — Snapshot Timing Attack Mitigation
- Reproduced a **"buy-after-deposit → claim → sell" exploit** on `BrokenRentalDistribution.sol` (`test/SnapshotAttack.test.js`): attacker steals **300 of 1,000 USDC** while the legitimate seller receives `0`.
- Eliminated the exploit using OpenZeppelin v5 `ERC20Votes` historical checkpoints with an `ERC-6372` timestamp clock, querying `getPastVotes(user, block.timestamp - 1)` (blocking same-block flash buys) and auto-delegating every new recipient inside `PropertyToken._update()`.
- Hardened `RentalDistribution.sol` with `onlyOwner`, `MIN_DEPOSIT_AMOUNT = 1e6` (`1 USDC` anti-dust epoch griefing), `nonReentrant`, CEI ordering, and `SafeERC20`.
- Hardened `Marketplace.sol` with `SafeERC20`, owner self-buy guard (`msg.sender != owner()`), and `isListingFillable(id)` view helper to filter phantom listings without breaking seller voting checkpoints.

### 2. Algorithmic Cost Optimization — $O(n)$ → $O(1)$ Settlement Engine
- Benchmarked V1 loop-based `claimAll()` gas scaling: `85,461` gas (1 epoch) → `1,571,527` gas (48 epochs), an **18.39×** linear growth (`~42,867` gas per additional epoch).
- Engineered `RentalDistributionV2.sol` using a global cumulative `accRewardPerToken` accumulator (`PRECISION = 1e24`), `IDistributionHook` transfer callbacks (`onBeforeTokenTransfer` / `onAfterTokenTransfer`), and exact `totalDust` rounding conservation (`totalDeposited == totalClaimed + unclaimed + totalDust`).
- Extracted `RentalDistributionV2Deployer.sol` so `PropertyFactory` stays under Ethereum's **EIP-170 `24 KB`** runtime bytecode limit.

| Unclaimed Epochs | V1 Claim Gas ($O(n)$) | V2 Claim Gas ($O(1)$) | Result |
|---:|---:|---:|---|
| 1 | `102,561` | `137,616` | V1 cheaper (`1.34×`) |
| 3 | `165,797` | `137,616` | **V2 wins (`1.20×`)** |
| 6 | `260,651` | `137,616` | **1.89× savings** |
| 12 | `450,360` | `137,616` | **3.27× savings** |
| 24 | `829,780` | `137,616` | **6.03× savings** |
| **48** | **`1,588,627`** | **`137,616`** | **11.54× savings** |

*Measured directly via `npx hardhat test` (`test/V1VsV2Benchmark.test.js`). V2 tradeoff: `+28,128` deposit gas and `+47,607` transfer hook overhead (`161,219 → 208,826`), making V2 ideal once properties pass the 3-epoch crossover.*

### 3. Event-Driven CQRS Backend & Offline Resilience
- **Checkpointed Block-Log Indexer (`backend/jobs/indexer.js`):** Polls every `20s` in `10`-block chunks with `300ms` pacing, `429` retry/backoff (`3s`/`6s`), `5m` unreachable-RPC sleep, per-`(chainId, contractAddress, eventName)` checkpoints, and support for both V1 `AllDividendsClaimed` and V2 `DividendsClaimed`.
- **8 Normalized MongoDB Collections:** `Property`, `Holding` (`18dp` BigInt decimal strings to avoid IEEE-754 precision loss), `Epoch`, `Transaction`, `User`, `AuthUser` (partial unique `assetWallet` index), `AuthNonce`, and `IndexerCheckpoint`.
- **Zero-Dependency Offline Fallback (`backend/utils/fallbackStore.js`):** Atomically persists `Epoch` statements, `Transaction` records (with `epochIds`), and `User` labels to gitignored `backend/.data/fallback-store.json` (falling back to `os.tmpdir()` / memory on read-only containers) whenever MongoDB is disconnected — eliminating `503` errors and 10s Mongoose buffer hangs.
- **Resilient Frontend Reads:** Dedicated `getReadProvider()` ignores locked/wrong-network MetaMask extensions; `HolderList.jsx` and `Dividends.jsx` auto-detect RPC `eth_getLogs` range caps (e.g., Base Sepolia public RPC's **`200`-block cap**) and shrink chunk size dynamically.

### 4. Hardened Sandbox Signer & Cryptographic Auth
- **Allowlisted Action Dispatcher (`POST /api/sandbox/execute`):** Accepts only `{ persona, action, propertyId, args }` across **9 allowlisted actions** (`createProperty`, `approveMarketplace`, `depositRental`, `claimAll`, `claimEpoch`, `buyFromOwner`, `createListing`, `buyFromListing`, `cancelListing`). Never accepts client-supplied contract addresses or raw calldata; resolves targets exclusively from on-chain `PropertyFactory.properties(propertyId)` and sets `cacheTimeout: -1` so back-to-back `approve` + action calls never reuse stale nonces.
- **Auth & Security:** SIWE single-use nonce verification (`ethers.verifyMessage`), `scrypt` salted password hashing, constant-time `crypto.timingSafeEqual` HMAC-SHA256 JWTs (7d), strict production `JWT_SECRET` & CORS guards, and tiered IP rate limiting (`600 req/min` global, `60 req/min` writes/sandbox/faucet).

---

## Repository Structure

```text
Real-Chain/
├── contracts/
│   ├── PropertyFactory.sol            # Atomic 3-contract deployer (V1 & V2 modes)
│   ├── PropertyToken.sol              # 100 PROP ERC20Votes token + auto-delegation + hook
│   ├── RentalDistribution.sol         # V1 snapshot-safe dividend vault (block.timestamp - 1)
│   ├── RentalDistributionV2.sol       # V2 O(1) global accumulator + dust conservation
│   ├── RentalDistributionV2Deployer.sol # Separates V2 bytecode (EIP-170 24 KB limit)
│   ├── IDistributionHook.sol          # Transfer-time accounting hook interface
│   ├── Marketplace.sol                # Primary sale + non-custodial P2P orderbook
│   ├── MockUSDC.sol                   # 6-decimal ERC-20 testnet stablecoin
│   └── BrokenRentalDistribution.sol   # Research-only vulnerable live-balance baseline
├── scripts/                           # deploy.js, seedDemo.js, mintUsdc.js, approveMarketplace.js
├── test/                              # 7 Hardhat test suites (35 passing)
├── backend/
│   ├── server.js, logger.js           # Express 5, CORS, pino-http, tiered rate limiters
│   ├── jobs/indexer.js                # Checkpointed 20s block-log event scanner
│   ├── middleware/                    # db.js, siwe.js
│   ├── models/                        # 8 Mongoose schemas & compound indexes
│   ├── routes/                        # auth, faucet, market, properties, sandbox, stats, transactions, users
│   └── utils/fallbackStore.js         # Zero-dependency atomic JSON fallback store
└── frontend/
    └── src/
        ├── config/contracts.js        # Network mode, RPCs, deployed addresses & ABIs
        ├── context/                   # AuthContext, Web3Context, UGFContext, ThemeContext, SmartAgentContext
        ├── pages/                     # Landing, Home, Property, OwnerDashboard, InvestorDashboard, Dividends, Activity, Analytics
        └── components/                # HolderList, ScreenPrimitives, CostBanner, FaucetPanel, ROICalculator
```

---

## REST API Overview

| Module | Key Endpoints | Highlights |
|---|---|---|
| **Sandbox** | `GET /api/sandbox/personas`, `POST /api/sandbox/execute` | Public demo addresses (no keys); 9 allowlisted server-signed actions |
| **Properties** | `GET /api/properties`, `GET /:id/holders`, `GET/POST /:id/epochs`, `POST /sync` | Holder rankings, itemized rent statements (Mongo + fallback mirror) |
| **Transactions** | `GET /api/transactions`, `POST /`, `GET /stats`, `GET /timeseries`, `GET /stats/:wallet` | Keyset cursor pagination (`createdAt + _id`), `txHash` dedup, `epochIds` |
| **Users** | `GET /api/users/labels`, `POST /connect`, `GET /:wallet/summary`, `GET /leaderboard/top` | Public wallet labels (no emails), one-shot dashboard payload |
| **Auth** | `GET /api/auth/nonce`, `POST /wallet-login`, `POST /signup`, `POST /login`, `GET/PATCH /me` | SIWE single-use nonce auth, `scrypt` + HMAC-SHA256 JWT |
| **Utilities** | `POST /api/faucet/usdc`, `GET /api/market/price`, `GET /api/stats`, `GET /api/health` | 1h faucet cooldown, `5m` CoinGecko cache, `30s` KPI cache |

---

## Live Deployment (Base Sepolia — Chain ID `84532`)

| Entity | Address |
|---|---|
| **MockUSDC** | `0xB662899df58B6422d2001a7F6e3964541298B4cC` |
| **PropertyFactory** | `0x07E57389099040B7d86126BA4ef7a859AD0710B7` |
| Demo Owner | `0x6fd2a4eF6C7f8a2825bf5B9Ec5CE091235495ed3` |
| Demo Investor | `0xecb8f426f558bdA4019BDf2a2a8a464D5518B7f8` |
| Property `#0` Token (*Palm Heights Residency*) | `0x3e1512f35ca9469cAb4F478E2adfb388225d4d3f` |
| Property `#0` Rental | `0x4E558BfA76f523EbD5259d4eD00dD0d1045A03Ae` |
| Property `#0` Marketplace | `0xd2ad7bA4B764C070F5283ef8A71115200Ca8486a` |

---

## Quick Start

### Prerequisites
- **Node.js 18+** (20+ recommended)
- *Optional:* **MongoDB** (local or Atlas M0 free tier — app runs smoothly offline via `fallbackStore.js`)
- *Optional:* **MetaMask** (not required when using 1-Click Sandbox Mode)

### 1. Install & Configure
```bash
npm install
cd backend && npm install && cd ..
cd frontend && npm install --legacy-peer-deps && cd ..
cp .env.example .env
```
Key `.env` variables:
- `VITE_NETWORK_MODE` (`baseSepolia` or `local`), `VITE_BACKEND_URL` (`http://localhost:5000`)
- `BASE_SEPOLIA_RPC_URL` (defaults to `https://sepolia.base.org`; use a free Alchemy/QuickNode URL for faster indexing)
- `MONGODB_URI` (optional; defaults to `mongodb://localhost:27017/realchain`)
- `ENABLE_INDEXER=true` (optional; enables the 20s background scanner when MongoDB is connected)
- `PRIVATE_KEY`, `DEMO_INVESTOR_PRIVATE_KEY` (required only for deploying contracts or Sandbox/Faucet server signing — **never commit `.env`**)

### 2. Run Smart Contract Test Suite (35 Passing)
```bash
npx hardhat test
```
Covers `RealEstatePlatform.test.js` (17), `SnapshotAttack.test.js` (5), `Hardening.test.js` (4), `GasBenchmark.test.js` (3), `DistributionV2.test.js` (3), `FactoryDistributionMode.test.js` (2), and `V1VsV2Benchmark.test.js` (1).

### 3A. Run Against Live Base Sepolia (Recommended)
```bash
# Terminal 1 — Backend API (port 5000)
cd backend && node server.js

# Terminal 2 — Frontend SPA (port 5173)
cd frontend && npm run dev
```
Open `http://localhost:5173` and click **Try Sandbox** in the navbar.

### 3B. Run 100% Offline (Local Hardhat Node)
```bash
# Terminal 1 — Local EVM
npx hardhat node

# Terminal 2 — Deploy & mint test USDC
npx hardhat run scripts/deploy.js --network localhost
npx hardhat run scripts/mintUsdc.js --network localhost

# Terminal 3 — Backend (set VITE_NETWORK_MODE=local in .env)
cd backend && node server.js

# Terminal 4 — Frontend
cd frontend && npm run dev
```

---

## License

Licensed under the [Apache License 2.0](LICENSE).
