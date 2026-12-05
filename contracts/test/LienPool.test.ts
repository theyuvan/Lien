import { expect } from "chai";
import { ethers, network } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { LienPool, MockUSDC } from "../typechain-types";

const USDC = (n: number) => BigInt(Math.round(n * 1e6));
const REF = ethers.id("loan-1");
const PARAMS = { feeBps: 2000, juniorPremiumBps: 2000, maxUtilBps: 8000, maxLoanBps: 2500, minJuniorBps: 1000 };

describe("LienPool", () => {
  let lien: HardhatEthersSigner, alice: HardhatEthersSigner, bob: HardhatEthersSigner, borrower: HardhatEthersSigner;
  let usdc: MockUSDC;
  let pool: LienPool;

  beforeEach(async () => {
    [lien, alice, bob, borrower] = await ethers.getSigners();
    const hts = await (await ethers.getContractFactory("MockHTS")).deploy();
    await network.provider.send("hardhat_setCode", ["0x0000000000000000000000000000000000000167", await ethers.provider.getCode(await hts.getAddress())]);
    usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
    pool = await (await ethers.getContractFactory("LienPool")).deploy(await usdc.getAddress(), lien.address, PARAMS, true);
    for (const s of [lien, alice, bob, borrower]) {
      await usdc.mint(s.address, USDC(1000));
      await usdc.connect(s).approve(await pool.getAddress(), ethers.MaxUint256);
    }
  });

  async function seed(junior = 20, aliceSenior = 80) {
    await pool.depositJunior(USDC(junior));
    await pool.connect(alice).deposit(USDC(aliceSenior), alice.address);
  }

  it("prices senior shares from booked assets, so a donation can't move them (inflation attack)", async () => {
    await pool.connect(alice).deposit(USDC(1), alice.address);
    const before = await pool.convertToAssets(10n ** 12n);
    await usdc.connect(alice).transfer(await pool.getAddress(), USDC(500)); // donation
    expect(await pool.convertToAssets(10n ** 12n)).to.equal(before);
    await pool.connect(bob).deposit(USDC(1), bob.address);
    expect(await pool.balanceOf(bob.address)).to.be.closeTo(await pool.balanceOf(alice.address), 10n ** 9n);
    expect(await pool.balanceOf("0x000000000000000000000000000000000000dEaD")).to.equal(1000n);
  });

  it("lends within the 80% utilisation and 25% per-loan limits", async () => {
    await seed(); // 100 in the pool
    await expect(pool.borrow(USDC(26), REF)).to.be.revertedWithCustomError(pool, "OverLoanCap");
    await expect(pool.connect(alice).borrow(USDC(1), REF)).to.be.revertedWithCustomError(pool, "NotOperator");
    for (let i = 0; i < 3; i++) await pool.borrow(USDC(25), REF);
    expect(await pool.maxBorrow()).to.equal(USDC(5));
    await expect(pool.borrow(USDC(6), REF)).to.be.revertedWithCustomError(pool, "OverUtilisation");
    expect(await pool.utilisationBps()).to.equal(7500n);
  });

  it("pauses new lending while the junior layer is thin", async () => {
    await seed(5, 95);
    await expect(pool.borrow(USDC(1), REF)).to.be.revertedWithCustomError(pool, "JuniorTooThin");
    expect(await pool.maxBorrow()).to.equal(0n);
  });

  it("splits interest: Lien's fee, then senior pro rata minus the junior premium", async () => {
    await seed(); // junior 20, senior 80
    await pool.borrow(USDC(10), REF);
    await pool.repay(REF, USDC(10), USDC(1)); // interest 1: fee 0.2, net 0.8
    // senior part 0.8*80% = 0.64, premium 20% of that = 0.128 to junior
    expect(await pool.feesEarned()).to.equal(USDC(0.2));
    expect(await pool.seniorAssets()).to.equal(USDC(80.512));
    expect(await pool.juniorAssets()).to.equal(USDC(20.288));
    expect(await pool.lent()).to.equal(0n);
    // Lien kept its fee: it only paid back principal + net interest
    expect(await usdc.balanceOf(await pool.getAddress())).to.equal(USDC(100.8));
  });

  it("junior absorbs a default first; senior only beyond it", async () => {
    await seed(); // junior 20, senior 80
    await pool.borrow(USDC(25), REF);
    await pool.writeOff(REF, USDC(15));
    expect(await pool.juniorAssets()).to.equal(USDC(5));
    expect(await pool.seniorAssets()).to.equal(USDC(80));
    await pool.writeOff(REF, USDC(10));
    expect(await pool.juniorAssets()).to.equal(0n);
    expect(await pool.seniorAssets()).to.equal(USDC(75));
    expect(await pool.seniorLosses()).to.equal(USDC(5));
  });

  it("pays withdrawals from unlent cash and queues the rest until repayments arrive", async () => {
    await seed();
    await pool.borrow(USDC(25), REF);
    await pool.borrow(USDC(25), REF);
    await pool.borrow(USDC(25), REF); // idle 25
    const shares = await pool.balanceOf(alice.address);
    await expect(pool.connect(alice).requestWithdraw(shares / 2n)).to.emit(pool, "WithdrawQueued"); // 40 > idle 25
    expect(await pool.queueLength()).to.equal(1n);
    await pool.repay(REF, USDC(25), 0n); // idle 50 -> queue paid inside repay
    expect(await pool.queueLength()).to.equal(0n);
    expect(await usdc.balanceOf(alice.address)).to.be.closeTo(USDC(1000 - 80 + 40), 2n);
  });

  it("keeps borrowers and their linked accounts out of the lender side (wash lending)", async () => {
    await pool.setBlocked(borrower.address, true);
    await expect(pool.connect(borrower).deposit(USDC(1), borrower.address)).to.be.revertedWithCustomError(pool, "IsBlocked");
    await expect(pool.connect(alice).deposit(USDC(1), borrower.address)).to.be.revertedWithCustomError(pool, "IsBlocked");
  });

  it("delays parameter changes and limits junior withdrawals", async () => {
    await seed();
    await pool.proposeParams({ ...PARAMS, maxUtilBps: 9000 });
    await expect(pool.applyParams()).to.be.revertedWithCustomError(pool, "TooEarly");
    await time.increase(86400);
    await pool.connect(bob).applyParams();
    expect((await pool.params()).maxUtilBps).to.equal(9000n);
    await expect(pool.proposeParams({ ...PARAMS, maxUtilBps: 9500 })).to.be.revertedWithCustomError(pool, "BadParams");
    await pool.borrow(USDC(20), REF);
    await expect(pool.withdrawJunior(USDC(15))).to.be.revertedWithCustomError(pool, "JuniorTooThin");
  });
});
