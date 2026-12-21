const hre = require("hardhat");
const { ethers } = hre;
const fs = require("fs");

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deployer:", deployer.address);

  // Optional mode switch: DISTRIBUTION_MODE=v1|v2 (default: v1)
  const mode = (process.env.DISTRIBUTION_MODE || "v1").toLowerCase();
  const useV2 = mode === "v2";

  // ── Step 1: Deploy MockUSDC ───────────────────────────────────────────────
  console.log("\n[1/3] Deploying MockUSDC...");
  const USDC = await ethers.getContractFactory("MockUSDC");
  const usdc = await USDC.deploy(deployer.address);
  await usdc.waitForDeployment();
  const usdcAddr = await usdc.getAddress();
  console.log("MockUSDC deployed to:", usdcAddr);

  // ── Step 2: Deploy PropertyFactory (with USDC address) ───────────────────
  console.log("\n[2/3] Deploying PropertyFactory...");
  const Factory = await ethers.getContractFactory("PropertyFactory");
  const factory = await Factory.deploy(usdcAddr);
  await factory.waitForDeployment();
  const factoryAddr = await factory.getAddress();
  console.log("PropertyFactory deployed to:", factoryAddr);
  console.log("Distribution mode:", useV2 ? "V2 (constant-time claims)" : "V1 (epoch-loop claims)");

  // ── Step 3: Create 2 Realistic Properties ────────────────────────────────
  console.log("\n[3/3] Creating initial properties...");
  // Price per token in USDC (6 decimals):
  const PRICE_1 = 10_000_000n;   // $10.00 USDC / token (100 tokens = $1,000 demo tranche)
  const PRICE_2 = 25_000_000n;   // $25.00 USDC / token (100 tokens = $2,500 demo tranche)

  let tx1 = useV2
    ? await factory.createPropertyWithMode(
        "Palm Heights Residency",
        "Bandra West, Mumbai",
        1_00_00_00_000n,   // ₹1 Cr in paise
        PRICE_1,
        true
      )
    : await factory.createProperty(
        "Palm Heights Residency",
        "Bandra West, Mumbai",
        1_00_00_00_000n,   // ₹1 Cr in paise
        PRICE_1
      );
  await tx1.wait();
  console.log("  -> Palm Heights Residency created! ($10.00 USDC/token, ₹1 Cr)");

  let tx2 = useV2
    ? await factory.createPropertyWithMode(
        "Ocean View Villas",
        "Goa, India",
        2_50_00_00_000n,   // ₹2.5 Cr in paise
        PRICE_2,
        true
      )
    : await factory.createProperty(
        "Ocean View Villas",
        "Goa, India",
        2_50_00_00_000n,   // ₹2.5 Cr in paise
        PRICE_2
      );
  await tx2.wait();
  console.log("  -> Ocean View Villas created! ($25.00 USDC/token, ₹2.5 Cr)");

  // Auto-approve both Marketplaces so primary sales work immediately
  console.log("\n[3b] Approving marketplaces for primary token supply...");
  for (let i = 0; i < 2; i++) {
    const p = await factory.properties(i);
    const pt = await ethers.getContractAt("PropertyToken", p.propertyToken, deployer);
    const appTx = await pt.approve(p.marketplace, ethers.MaxUint256);
    await appTx.wait();
    console.log(`  -> Approved Marketplace for #${i} (${p.name})`);
  }

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log("\n╔══════════════════════════════════════════════════════════╗");
  console.log(`║  MockUSDC:       ${usdcAddr}  ║`);
  console.log(`║  Factory:        ${factoryAddr}  ║`);
  console.log("╚══════════════════════════════════════════════════════════╝");
  console.log("\nPaste these into frontend/src/config/contracts.js");

  // ── Write to deployed-addresses.json ────────────────────────────────────
  const addresses = {
    network: hre.network.name,
    distributionMode: useV2 ? "v2" : "v1",
    mockUsdc: usdcAddr,
    factory: factoryAddr,
    deployedAt: new Date().toISOString(),
  };
  fs.writeFileSync("deployed-addresses.json", JSON.stringify(addresses, null, 2));
  console.log("\nAddresses saved to deployed-addresses.json");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
