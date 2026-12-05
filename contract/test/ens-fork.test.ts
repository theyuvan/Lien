import { expect } from "chai";
import { ethers, network } from "hardhat";

/**
 * Runs the vault's resolver steps against the live ENSv2 PermissionedResolver on a Sepolia fork.
 *   FORK=1 npx hardhat test test/ens-fork.test.ts
 */
const FACTORY = "0xDa70306C98E97eCe36F997a21368e53298572991";
const RESOLVER_IMPL = "0x115eb53F0c60696633855F90b138178Fb40b2b2C";
const COIN_HEDERA_TESTNET = 0x80000000n | 296n;

function dnsEncode(name: string): string {
  const bytes: number[] = [];
  for (const p of name.split(".")) {
    const b = Buffer.from(p, "utf8");
    bytes.push(b.length, ...b);
  }
  bytes.push(0);
  return ethers.hexlify(Uint8Array.from(bytes));
}

const describeFork = process.env.FORK ? describe : describe.skip;

describeFork("LienVault resolver steps on live ENSv2 (Sepolia fork)", function () {
  this.timeout(300_000);

  before(async () => {
    await network.provider.request({
      method: "hardhat_reset",
      params: [{ forking: { jsonRpcUrl: process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com" } }],
    });
  });

  it("locks the Hedera address and lets the borrower edit text only", async () => {
    const [, borrower] = await ethers.getSigners();
    const probe = await (await ethers.getContractFactory("ResolverProbe")).deploy();
    const dns = dnsEncode("agent.eth");
    const split = "0x00000000000000000000000000000000000a1b2c";
    await (await probe.lock(FACTORY, RESOLVER_IMPL, dns, COIN_HEDERA_TESTNET, split, borrower.address)).wait();

    const resolver = new ethers.Contract(
      await probe.resolver(),
      [
        "function setText(bytes name, string key, string value)",
        "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
        "function setData(bytes name, string key, bytes value)",
        "function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)",
        "function resolve(bytes name, bytes data) view returns (bytes)",
      ],
      borrower,
    );
    const node = ethers.namehash("agent.eth");
    const iface = new ethers.Interface(["function addr(bytes32,uint256) view returns (bytes)", "function text(bytes32,string) view returns (string)"]);
    const addrOut = await resolver.resolve(dns, iface.encodeFunctionData("addr", [node, COIN_HEDERA_TESTNET]));
    expect(iface.decodeFunctionResult("addr", addrOut)[0]).to.equal(split);

    // borrower: text yes, address/data no
    await (await resolver.setText(dns, "agent-endpoint[mcp]", "https://x.example/mcp")).wait();
    const textOut = await resolver.resolve(dns, iface.encodeFunctionData("text", [node, "agent-endpoint[mcp]"]));
    expect(iface.decodeFunctionResult("text", textOut)[0]).to.equal("https://x.example/mcp");
    await expect(resolver.setAddress(dns, COIN_HEDERA_TESTNET, borrower.address)).to.be.reverted;
    await expect(resolver.setData(dns, "payment-preference", "0x")).to.be.reverted;

    // release hands the resolver to the borrower
    await (await probe.release(borrower.address)).wait();
    expect(await resolver.hasRootRoles(1n, borrower.address)).to.equal(true);
    expect(await resolver.hasRootRoles(1n, await probe.getAddress())).to.equal(false);
  });
});

describeFork("LienVault full flow on the live .eth registry (Sepolia fork)", function () {
  this.timeout(300_000);
  const ETH_REGISTRY = "0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4";
  const ETH_REGISTRAR = "0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3";

  before(async () => {
    await network.provider.request({
      method: "hardhat_reset",
      params: [{ forking: { jsonRpcUrl: process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com" } }],
    });
  });

  it("locks, then releases a real ENSv2 name", async () => {
    const [lender, borrower] = await ethers.getSigners();
    const label = `lienfork${Date.now()}`;
    const name = `${label}.eth`;
    const dns = dnsEncode(name);
    const labelHash = BigInt(ethers.id(label));

    // Register a fresh name by impersonating the ETH registrar (it holds ROLE_REGISTRAR).
    await network.provider.request({ method: "hardhat_impersonateAccount", params: [ETH_REGISTRAR] });
    await network.provider.send("hardhat_setBalance", [ETH_REGISTRAR, "0x56BC75E2D63100000"]);
    const registrar = await ethers.getSigner(ETH_REGISTRAR);
    const registry = new ethers.Contract(
      ETH_REGISTRY,
      [
        "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
        "function getTokenId(uint256 anyId) view returns (uint256)",
        "function getResolver(string label) view returns (address)",
        "function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource))",
        "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
        "function setResolver(uint256 anyId, address resolver)",
      ],
      registrar,
    );
    // owner roles: set-resolver (+admin), set-subregistry (+admin), renew, can-transfer admin
    const SET_RESOLVER = 1n << 24n, SET_SUB = 1n << 20n, RENEW = 1n << 16n, CAN_TRANSFER_ADMIN = (1n << 28n) << 128n;
    const roles = SET_RESOLVER | (SET_RESOLVER << 128n) | SET_SUB | (SET_SUB << 128n) | RENEW | CAN_TRANSFER_ADMIN;
    const expiry = BigInt(Math.floor(Date.now() / 1000) + 365 * 86400);
    await (await registry.register(label, borrower.address, ethers.ZeroAddress, ethers.ZeroAddress, roles, expiry)).wait();
    expect((await registry.getState(labelHash)).latestOwner).to.equal(borrower.address);

    const keys = ["agent-context", "agent-endpoint[mcp]", "description"];
    const vault = await (await ethers.getContractFactory("LienVault")).deploy(lender.address, lender.address, FACTORY, RESOLVER_IMPL, keys);
    await vault.setAllowedRegistry(ETH_REGISTRY, true);
    const now = (await ethers.provider.getBlock("latest"))!.timestamp;
    const split = "0x00000000000000000000000000000000000a1b2c";
    await (await vault.expectLock(1n, borrower.address, ETH_REGISTRY, labelHash, dns, split, "0x0001", now + 3600, now + 86400)).wait();

    const tokenId = await registry.getTokenId(labelHash);
    await (await (registry.connect(borrower) as typeof registry).safeTransferFrom(borrower.address, await vault.getAddress(), tokenId, 1, ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [1n]))).wait();
    expect((await vault.getLoan(1n)).status).to.equal(2n); // Received

    await (await vault.activate(1n, label)).wait();
    const loan = await vault.getLoan(1n);
    expect(loan.status).to.equal(3n); // Locked
    expect(await registry.getResolver(label)).to.equal(loan.lockResolver);
    // the borrower can no longer move the resolver
    await expect((registry.connect(borrower) as typeof registry).setResolver(labelHash, borrower.address)).to.be.reverted;

    // Enhanced Access Control, per record, on the live PermissionedResolver
    const lr = new ethers.Contract(
      loan.lockResolver,
      [
        "function setText(bytes name, string key, string value)",
        "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
        "function setData(bytes name, string key, bytes value)",
        "function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)",
        "function resolve(bytes name, bytes data) view returns (bytes)",
      ],
      borrower,
    );
    await (await lr.setText(dns, "agent-endpoint[mcp]", "https://shop.example/mcp")).wait(); // delegated key
    await (await lr.setAddress(dns, 60n, borrower.address)).wait(); // delegated coin type
    await expect(lr.setText(dns, "lien.status", "released")).to.be.reverted; // vault's record
    await expect(lr.setText(dns, "com.twitter", "x")).to.be.reverted; // not delegated
    await expect(lr.setAddress(dns, COIN_HEDERA_TESTNET, borrower.address)).to.be.reverted; // locked payment address
    await expect(lr.setData(dns, "payment-preference", "0x")).to.be.reverted;
    const iface = new ethers.Interface(["function text(bytes32,string) view returns (string)"]);
    const out = await lr.resolve(dns, iface.encodeFunctionData("text", [ethers.namehash(name), "agent-endpoint[mcp]"]));
    expect(iface.decodeFunctionResult("text", out)[0]).to.equal("https://shop.example/mcp");
    const mcpResource = BigInt(ethers.keccak256(ethers.toUtf8Bytes("agent-endpoint[mcp]")));
    expect(await lr.hasRoles(mcpResource, 1n << 4n, borrower.address)).to.equal(true);

    // lien.repay: only Lien's record agent (the lender by default) may write it, by per-record role
    await expect(lr.setText(dns, "lien.repay", "{}")).to.be.reverted; // not the borrower
    const asLien = lr.connect(lender) as typeof lr;
    await (await asLien.setText(dns, "lien.repay", '{"shareBps":2000}')).wait();
    await expect(asLien.setText(dns, "lien.status", "x")).to.be.reverted; // only that one record

    await vault.markFunded(1n);
    const deadline = BigInt(now + 3600);
    const { chainId } = await ethers.provider.getNetwork();
    const sig = await lender.signTypedData(
      { name: "LienVault", version: "1", chainId, verifyingContract: await vault.getAddress() },
      { LoanClosed: [{ name: "loanId", type: "uint256" }, { name: "deadline", type: "uint256" }] },
      { loanId: 1n, deadline },
    );
    await (await vault.release(1n, deadline, sig)).wait();
    // per-record grants were revoked before the hand-over
    // roles(resource, account) reads only that record's own grant (hasRoles would also count root,
    // and the borrower now holds root roles as the new owner of the resolver).
    const lr2 = new ethers.Contract(loan.lockResolver, ["function roles(uint256 resource, address account) view returns (uint256)"], borrower);
    expect(await lr2.roles(BigInt(ethers.keccak256(ethers.toUtf8Bytes("agent-endpoint[mcp]"))), borrower.address)).to.equal(0n);
    expect(await lr2.roles(BigInt(ethers.keccak256(ethers.toUtf8Bytes("lien.repay"))), lender.address)).to.equal(0n);
    expect((await registry.getState(labelHash)).latestOwner).to.equal(borrower.address);
    expect(await registry.getResolver(label)).to.equal(ethers.ZeroAddress); // original resolver restored
  });
});
