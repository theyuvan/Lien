import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { LienVault, MockPermissionedRegistry, MockPermissionedResolver } from "../typechain-types";

// DNS-encode "agent.eth"
function dnsEncode(name: string): string {
  const parts = name.split(".");
  const bytes: number[] = [];
  for (const p of parts) {
    const b = Buffer.from(p, "utf8");
    bytes.push(b.length, ...b);
  }
  bytes.push(0);
  return ethers.hexlify(Uint8Array.from(bytes));
}

const COIN_HEDERA_TESTNET = 0x80000000n | 296n;
const BORROWER_KEYS = ["agent-context", "agent-endpoint[mcp]", "agent-endpoint[a2a]", "description", "url", "avatar"];

describe("LienVault", () => {
  let lender: HardhatEthersSigner, borrower: HardhatEthersSigner, stranger: HardhatEthersSigner;
  let registry: MockPermissionedRegistry;
  let vault: LienVault;
  const label = "agent";
  const dns = dnsEncode("agent.eth");
  const labelHash = BigInt(ethers.id(label));
  const split = "0x00000000000000000000000000000000000a1b2c";
  const pref = "0x00010000020128140000000000000000000000000000000000068cda"; // ERC-7930: USDC on chain 296

  beforeEach(async () => {
    [lender, borrower, stranger] = await ethers.getSigners();
    registry = await (await ethers.getContractFactory("MockPermissionedRegistry")).deploy();
    const factory = await (await ethers.getContractFactory("MockVerifiableFactory")).deploy();
    vault = await (await ethers.getContractFactory("LienVault")).deploy(lender.address, lender.address, await factory.getAddress(), ethers.ZeroAddress, BORROWER_KEYS);
    await vault.setAllowedRegistry(await registry.getAddress(), true);
    await registry.register(label, borrower.address, stranger.address /* original resolver */);
  });

  async function expectLock(loanId = 1n) {
    const now = await time.latest();
    await vault.expectLock(loanId, borrower.address, await registry.getAddress(), labelHash, dns, split, pref, now + 3600, now + 30 * 86400);
  }

  async function sendName(loanId = 1n, from = borrower) {
    const tokenId = await registry.getTokenId(labelHash);
    await registry.connect(from).safeTransferFrom(from.address, await vault.getAddress(), tokenId, 1, ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [loanId]));
  }

  async function lock(loanId = 1n): Promise<MockPermissionedResolver> {
    await expectLock(loanId);
    await sendName(loanId);
    await vault.connect(stranger).activate(loanId, label);
    const loan = await vault.getLoan(loanId);
    return ethers.getContractAt("MockPermissionedResolver", loan.lockResolver);
  }

  it("locks the Hedera address on a vault-owned resolver", async () => {
    const r = await lock();
    expect((await vault.getLoan(1n)).status).to.equal(3); // Locked
    expect(await registry.ownerOf(labelHash)).to.equal(await vault.getAddress());
    expect(await registry.getResolver(label)).to.equal(await r.getAddress());
    expect(await r.addr(dns, COIN_HEDERA_TESTNET)).to.equal(split);
    expect(await r.text(dns, "lien.status")).to.equal("locked");
  });

  it("delegates only specific records to the borrower (EAC per-record roles)", async () => {
    const r = await lock();
    await r.connect(borrower).setText(dns, "agent-endpoint[mcp]", "https://agent.example/mcp");
    expect(await r.text(dns, "agent-endpoint[mcp]")).to.equal("https://agent.example/mcp");
    // keys outside the delegated list, and the vault's own lien.* records, are not writable
    await expect(r.connect(borrower).setText(dns, "lien.status", "released")).to.be.revertedWithCustomError(r, "Unauthorized");
    await expect(r.connect(borrower).setText(dns, "com.twitter", "x")).to.be.revertedWithCustomError(r, "Unauthorized");
    // the ETH address is delegated, the Hedera one is not
    await r.connect(borrower).setAddress(dns, 60, borrower.address);
    await expect(r.connect(borrower).setAddress(dns, COIN_HEDERA_TESTNET, stranger.address)).to.be.revertedWithCustomError(r, "Unauthorized");
    await expect(r.connect(borrower).setData(dns, "payment-preference", "0x")).to.be.revertedWithCustomError(r, "Unauthorized");
    await expect(registry.connect(borrower).setResolver(labelHash, borrower.address)).to.be.revertedWith("no SET_RESOLVER");
  });

  it("lets only Lien's record agent edit lien.repay, and clears it on release", async () => {
    await vault.setRecordAgent(stranger.address); // e.g. the fleet hot key
    const r = await lock();
    const rule = '{"lender":"0.0.7098247","payTo":"0.0.11728544","shareBps":2000}';
    await r.connect(stranger).setText(dns, "lien.repay", rule);
    expect(await r.text(dns, "lien.repay")).to.equal(rule);
    // the record agent holds that one record only; the borrower can't touch it
    await expect(r.connect(stranger).setText(dns, "lien.status", "x")).to.be.revertedWithCustomError(r, "Unauthorized");
    await expect(r.connect(borrower).setText(dns, "lien.repay", "{}")).to.be.revertedWithCustomError(r, "Unauthorized");
    await expect(vault.connect(borrower).setBorrowerText(1n, "lien.repay", "{}")).to.be.revertedWithCustomError(vault, "ProtectedRecord");
    await expect(vault.connect(borrower).setRecordAgent(borrower.address)).to.be.revertedWithCustomError(vault, "NotLender");

    await vault.markFunded(1n);
    const deadline = BigInt((await time.latest()) + 600);
    const { chainId } = await ethers.provider.getNetwork();
    const sig = await lender.signTypedData(
      { name: "LienVault", version: "1", chainId, verifyingContract: await vault.getAddress() },
      { LoanClosed: [{ name: "loanId", type: "uint256" }, { name: "deadline", type: "uint256" }] },
      { loanId: 1n, deadline },
    );
    await vault.release(1n, deadline, sig);
    expect(await r.text(dns, "lien.repay")).to.equal("");
    expect(await r.scopedRoles(BigInt(ethers.keccak256(ethers.toUtf8Bytes("lien.repay"))), stranger.address)).to.equal(0n);
  });

  it("protects locked records in the borrower passthroughs", async () => {
    await lock();
    await expect(vault.connect(borrower).setBorrowerAddress(1n, COIN_HEDERA_TESTNET, stranger.address)).to.be.revertedWithCustomError(vault, "ProtectedRecord");
    await expect(vault.connect(borrower).setBorrowerData(1n, "payment-preference", "0x")).to.be.revertedWithCustomError(vault, "ProtectedRecord");
    await vault.connect(borrower).setBorrowerData(1n, "accounts[296]", "0x1234");
    await vault.connect(borrower).setBorrowerText(1n, "com.twitter", "lienshop");
    await expect(vault.connect(borrower).setBorrowerText(1n, "lien.loan", "0")).to.be.revertedWithCustomError(vault, "ProtectedRecord");
    await vault.connect(borrower).setBorrowerAddress(1n, 60, borrower.address);
    await expect(vault.connect(stranger).setBorrowerData(1n, "accounts[296]", "0x")).to.be.revertedWithCustomError(vault, "NotBorrower");
  });

  it("refuses to delegate lien.* keys at deployment", async () => {
    const factory = await (await ethers.getContractFactory("MockVerifiableFactory")).deploy();
    const V = await ethers.getContractFactory("LienVault");
    await expect(V.deploy(lender.address, lender.address, await factory.getAddress(), ethers.ZeroAddress, ["lien.status"])).to.be.revertedWithCustomError(V, "ProtectedRecord");
  });

  it("only accepts the expected name from the expected borrower", async () => {
    await expect(sendName(1n)).to.be.reverted; // nothing expected yet
    await expectLock(2n);
    await registry.register("other", stranger.address, ethers.ZeroAddress);
    const otherId = await registry.getTokenId(BigInt(ethers.id("other")));
    await expect(
      registry.connect(stranger).safeTransferFrom(stranger.address, await vault.getAddress(), otherId, 1, ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [2n])),
    ).to.be.reverted;
  });

  it("releases on a valid LoanClosed signature and restores the original resolver", async () => {
    await lock();
    await vault.markFunded(1n);
    const deadline = BigInt((await time.latest()) + 600);
    const { chainId } = await ethers.provider.getNetwork();
    const sig = await lender.signTypedData(
      { name: "LienVault", version: "1", chainId, verifyingContract: await vault.getAddress() },
      { LoanClosed: [{ name: "loanId", type: "uint256" }, { name: "deadline", type: "uint256" }] },
      { loanId: 1n, deadline },
    );
    const bad = await stranger.signTypedData(
      { name: "LienVault", version: "1", chainId, verifyingContract: await vault.getAddress() },
      { LoanClosed: [{ name: "loanId", type: "uint256" }, { name: "deadline", type: "uint256" }] },
      { loanId: 1n, deadline },
    );
    await expect(vault.release(1n, deadline, bad)).to.be.revertedWithCustomError(vault, "BadSignature");
    const r = await ethers.getContractAt("MockPermissionedResolver", (await vault.getLoan(1n)).lockResolver);
    const mcpResource = BigInt(ethers.keccak256(ethers.toUtf8Bytes("agent-endpoint[mcp]")));
    expect(await r.scopedRoles(mcpResource, borrower.address)).to.equal(16n);
    await vault.connect(borrower).release(1n, deadline, sig);
    expect(await r.scopedRoles(mcpResource, borrower.address)).to.equal(0n); // per-record grant revoked
    expect(await registry.ownerOf(labelHash)).to.equal(borrower.address);
    expect(await registry.getResolver(label)).to.equal(stranger.address);
    expect((await vault.getLoan(1n)).status).to.equal(4); // Released
  });

  it("lets the borrower reclaim if the loan was never funded", async () => {
    await lock();
    await expect(vault.connect(borrower).reclaimUnfunded(1n)).to.be.revertedWithCustomError(vault, "TooEarly");
    await time.increase(3700);
    await vault.connect(borrower).reclaimUnfunded(1n);
    expect(await registry.ownerOf(labelHash)).to.equal(borrower.address);
  });

  it("lets the lender seize only after the default window", async () => {
    await lock();
    await vault.markFunded(1n);
    await expect(vault.seize(1n, lender.address)).to.be.revertedWithCustomError(vault, "TooEarly");
    await time.increase(31 * 86400);
    await expect(vault.connect(stranger).seize(1n, stranger.address)).to.be.revertedWithCustomError(vault, "NotLender");
    await vault.seize(1n, lender.address);
    expect(await registry.ownerOf(labelHash)).to.equal(lender.address);
  });
});
