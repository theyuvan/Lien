import { expect } from "chai";
import { ethers, network } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { LienSplit, MockUSDC } from "../typechain-types";

const USDC = (n: number) => BigInt(Math.round(n * 1e6));

async function signTerms(
  borrower: HardhatEthersSigner,
  split: LienSplit,
  t: { loanId: bigint; principal: bigint; debt: bigint; shareBps: number; stepShareBps?: number; defaultShareBps: number; dueAt: bigint; deadline: bigint },
) {
  const { chainId } = await ethers.provider.getNetwork();
  return borrower.signTypedData(
    { name: "LienSplit", version: "1", chainId, verifyingContract: await split.getAddress() },
    {
      Terms: [
        { name: "split", type: "address" },
        { name: "loanId", type: "uint256" },
        { name: "principal", type: "uint256" },
        { name: "debt", type: "uint256" },
        { name: "shareBps", type: "uint16" },
        { name: "stepShareBps", type: "uint16" },
        { name: "defaultShareBps", type: "uint16" },
        { name: "dueAt", type: "uint64" },
        { name: "deadline", type: "uint256" },
      ],
    },
    { split: await split.getAddress(), ...t, stepShareBps: t.stepShareBps ?? t.shareBps },
  );
}

describe("LienSplit", () => {
  let lender: HardhatEthersSigner, borrower: HardhatEthersSigner, customer: HardhatEthersSigner, other: HardhatEthersSigner;
  let usdc: MockUSDC;
  let split: LienSplit;

  beforeEach(async () => {
    [lender, borrower, customer, other] = await ethers.getSigners();
    const hts = await (await ethers.getContractFactory("MockHTS")).deploy();
    await network.provider.send("hardhat_setCode", ["0x0000000000000000000000000000000000000167", await ethers.provider.getCode(await hts.getAddress())]);
    usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
    const factory = await (await ethers.getContractFactory("LienSplitFactory")).deploy(await usdc.getAddress(), lender.address, true);
    await factory.createSplit(borrower.address);
    split = await ethers.getContractAt("LienSplit", await factory.splitOf(borrower.address));
    await usdc.mint(lender.address, USDC(1000));
    await usdc.mint(customer.address, USDC(1000));
  });

  async function open(principal = USDC(5), debt = USDC(5.5), shareBps = 2000, defaultShareBps = 5000, stepShareBps = shareBps) {
    const dueAt = BigInt((await time.latest()) + 7 * 86400);
    const deadline = BigInt((await time.latest()) + 600);
    const t = { loanId: 1n, principal, debt, shareBps, stepShareBps, defaultShareBps, dueAt, deadline };
    const sig = await signTerms(borrower, split, t);
    await usdc.connect(lender).approve(await split.getAddress(), principal);
    await split.connect(lender).openLoan(t.loanId, principal, debt, shareBps, stepShareBps, defaultShareBps, dueAt, deadline, sig);
    return t;
  }

  it("associates USDC at deploy and rejects factory misuse", async () => {
    expect(await split.associated()).to.equal(true);
    const factory = await ethers.getContractAt("LienSplitFactory", await (await ethers.getContractFactory("LienSplitFactory")).deploy(await usdc.getAddress(), lender.address, false).then((c) => c.getAddress()));
    await expect(factory.connect(other).createSplit(other.address)).to.be.revertedWithCustomError(factory, "NotLender");
  });

  it("passes everything to the borrower when there is no loan", async () => {
    await usdc.connect(customer).transfer(await split.getAddress(), USDC(1));
    await expect(split.distribute()).to.changeTokenBalances(usdc, [borrower, lender], [USDC(1), 0n]);
  });

  it("opens a loan atomically: principal moves only with the borrower's signature", async () => {
    const [l0, b0] = [await usdc.balanceOf(lender.address), await usdc.balanceOf(borrower.address)];
    await open();
    expect(await usdc.balanceOf(lender.address)).to.equal(l0 - USDC(5));
    expect(await usdc.balanceOf(borrower.address)).to.equal(b0 + USDC(5));
    expect(await split.debt()).to.equal(USDC(5.5));
  });

  it("refuses terms the borrower did not sign", async () => {
    const dueAt = BigInt((await time.latest()) + 86400);
    const deadline = BigInt((await time.latest()) + 600);
    const t = { loanId: 1n, principal: USDC(5), debt: USDC(5.5), shareBps: 2000, defaultShareBps: 5000, dueAt, deadline };
    const sig = await signTerms(borrower, split, t);
    await usdc.connect(lender).approve(await split.getAddress(), USDC(5));
    // lender tries to inflate the debt
    await expect(
      split.connect(lender).openLoan(1n, USDC(5), USDC(9), 2000, 2000, 5000, dueAt, deadline, sig),
    ).to.be.revertedWithCustomError(split, "BadSignature");
    await expect(
      split.connect(other).openLoan(1n, USDC(5), USDC(5.5), 2000, 2000, 5000, dueAt, deadline, sig),
    ).to.be.revertedWithCustomError(split, "NotLender");
  });

  it("takes the agreed share of each payment until the debt clears", async () => {
    await open();
    await usdc.connect(customer).transfer(await split.getAddress(), USDC(10));
    await expect(split.connect(other).distribute()).to.changeTokenBalances(usdc, [lender, borrower], [USDC(2), USDC(8)]);
    expect(await split.debt()).to.equal(USDC(3.5));

    await usdc.connect(customer).transfer(await split.getAddress(), USDC(100));
    // share would be 20, capped at remaining debt 3.5
    await expect(split.distribute()).to.emit(split, "LoanRepaid").withArgs(1n, USDC(5.5));
    expect(await split.debt()).to.equal(0n);
    expect(await split.currentShareBps()).to.equal(0);
  });

  it("switches to the default share after the due date", async () => {
    await open();
    await time.increase(8 * 86400);
    await usdc.connect(customer).transfer(await split.getAddress(), USDC(4));
    await expect(split.distribute()).to.changeTokenBalances(usdc, [lender, borrower], [USDC(2), USDC(2)]);
  });

  it("adds Lien Pay draws only with a borrower signature", async () => {
    await open();
    const { chainId } = await ethers.provider.getNetwork();
    const deadline = BigInt((await time.latest()) + 600);
    const ref = ethers.id("x402-receipt-1");
    const value = { split: await split.getAddress(), loanId: 1n, amount: USDC(0.21), ref, nonce: 0n, deadline };
    const sig = await borrower.signTypedData(
      { name: "LienSplit", version: "1", chainId, verifyingContract: await split.getAddress() },
      {
        Draw: [
          { name: "split", type: "address" },
          { name: "loanId", type: "uint256" },
          { name: "amount", type: "uint256" },
          { name: "ref", type: "bytes32" },
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint256" },
        ],
      },
      value,
    );
    await split.drawDebt(USDC(0.21), ref, deadline, sig);
    expect(await split.debt()).to.equal(USDC(5.71));
    // replay fails: nonce moved
    await expect(split.drawDebt(USDC(0.21), ref, deadline, sig)).to.be.revertedWithCustomError(split, "BadSignature");
  });

  it("guardian steps up only to the share the borrower signed for, and back down", async () => {
    await open(USDC(5), USDC(5.5), 2000, 5000, 3000);
    await expect(split.connect(other).stepUp()).to.be.revertedWithCustomError(split, "NotLender");
    await expect(split.stepUp()).to.emit(split, "ShareChanged").withArgs(1n, 3000, true);
    await usdc.connect(customer).transfer(await split.getAddress(), USDC(10));
    await expect(split.distribute()).to.changeTokenBalances(usdc, [lender, borrower], [USDC(3), USDC(7)]);
    await expect(split.stepDown()).to.emit(split, "ShareChanged").withArgs(1n, 2000, false);
    expect(await split.currentShareBps()).to.equal(2000);
  });

  it("rejects a step-up share outside base..default", async () => {
    const dueAt = BigInt((await time.latest()) + 86400);
    const deadline = BigInt((await time.latest()) + 600);
    const t = { loanId: 1n, principal: USDC(5), debt: USDC(5.5), shareBps: 2000, stepShareBps: 6000, defaultShareBps: 5000, dueAt, deadline };
    const sig = await signTerms(borrower, split, t);
    await usdc.connect(lender).approve(await split.getAddress(), USDC(5));
    await expect(split.openLoan(1n, USDC(5), USDC(5.5), 2000, 6000, 5000, dueAt, deadline, sig)).to.be.revertedWithCustomError(split, "BadTerms");
  });

  it("blocks a second loan while one is open", async () => {
    await open();
    await expect(open()).to.be.revertedWithCustomError(split, "LoanAlreadyOpen");
  });
});
