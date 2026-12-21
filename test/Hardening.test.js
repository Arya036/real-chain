const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("Contract Hardening — Authority & Edge Cases", function () {
  let owner, alice, bob;
  let usdc, factory, pt, rd, mp;

  const PRICE_PER_TOKEN = 10_000_000n; // $10 USDC
  const RENT_AMOUNT = 1_000_000_000n;  // $1,000 USDC

  async function mineBlock() {
    await ethers.provider.send("evm_increaseTime", [1]);
    await ethers.provider.send("evm_mine");
  }

  beforeEach(async function () {
    [owner, alice, bob] = await ethers.getSigners();

    const USDC = await ethers.getContractFactory("MockUSDC");
    usdc = await USDC.deploy(owner.address);
    await usdc.waitForDeployment();
    await usdc.mint(alice.address, 50_000_000_000n);
    await usdc.mint(bob.address, 50_000_000_000n);

    const Factory = await ethers.getContractFactory("PropertyFactory");
    factory = await Factory.deploy(await usdc.getAddress());
    await factory.waitForDeployment();

    await factory.createProperty("Hardened Heights", "Pune, India", 1_00_00_00_000n, PRICE_PER_TOKEN);
    const prop = await factory.properties(0);
    pt = await ethers.getContractAt("PropertyToken", prop.propertyToken);
    rd = await ethers.getContractAt("RentalDistribution", prop.rentalDistribution);
    mp = await ethers.getContractAt("Marketplace", prop.marketplace);

    await pt.connect(owner).approve(await mp.getAddress(), ethers.MaxUint256);
    await mineBlock();
  });

  it("V1 depositRental reverts for non-owner callers", async function () {
    await usdc.connect(alice).approve(await rd.getAddress(), RENT_AMOUNT);
    await expect(rd.connect(alice).depositRental(RENT_AMOUNT))
      .to.be.revertedWithCustomError(rd, "OwnableUnauthorizedAccount")
      .withArgs(alice.address);
  });

  it("V1 depositRental reverts for dust deposits below 1 USDC", async function () {
    await usdc.connect(owner).approve(await rd.getAddress(), 999_999n);
    await expect(rd.connect(owner).depositRental(999_999n))
      .to.be.revertedWith("Minimum deposit is 1 USDC");
  });

  it("Marketplace.buyFromOwner reverts when owner tries to buy from self", async function () {
    await usdc.connect(owner).approve(await mp.getAddress(), PRICE_PER_TOKEN);
    await expect(mp.connect(owner).buyFromOwner(1))
      .to.be.revertedWith("Cannot buy from yourself");
  });

  it("Marketplace.isListingFillable detects phantom listings after transfer or cancel", async function () {
    // Alice buys 10 PROP and lists 10 PROP
    await usdc.connect(alice).approve(await mp.getAddress(), PRICE_PER_TOKEN * 10n);
    await mp.connect(alice).buyFromOwner(10);
    await pt.connect(alice).approve(await mp.getAddress(), ethers.parseEther("10"));
    await mp.connect(alice).createListing(10, PRICE_PER_TOKEN);

    expect(await mp.isListingFillable(0)).to.equal(true);
    expect(await mp.isListingFillable(99)).to.equal(false);

    // Alice transfers 5 PROP away → remaining balance 5 < listed 10 → unfillable
    await pt.connect(alice).transfer(bob.address, ethers.parseEther("5"));
    expect(await mp.isListingFillable(0)).to.equal(false);

    // Cancel listing → still unfillable
    await mp.connect(alice).cancelListing(0);
    expect(await mp.isListingFillable(0)).to.equal(false);
  });
});
