import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";

describe("LienLiveResolver (CCIP-Read)", () => {
  async function deploy() {
    const [owner, gateway, stranger] = await ethers.getSigners();
    const r = await (await ethers.getContractFactory("LienLiveResolver")).deploy("https://lien.example/ccip/{sender}/{data}.json", gateway.address);
    return { r, owner, gateway, stranger };
  }

  // a text(bytes32,string) query and its encoded answer
  const iface = new ethers.Interface(["function text(bytes32 node, string key) view returns (string)"]);
  const query = iface.encodeFunctionData("text", [ethers.namehash("shop.loan.lien.eth"), "lien.debt"]);
  const answer = iface.encodeFunctionResult("text", ["1.250000"]);
  const name = "0x0473686f70046c6f616e046c69656e0365746800"; // \x04shop\x04loan\x04lien\x03eth\x00

  it("defers every lookup to the gateway with OffchainLookup", async () => {
    const { r } = await deploy();
    const callData = r.interface.encodeFunctionData("resolve", [name, query]);
    await expect(r.resolve(name, query))
      .to.be.revertedWithCustomError(r, "OffchainLookup")
      .withArgs(await r.getAddress(), ["https://lien.example/ccip/{sender}/{data}.json"], callData, r.interface.getFunction("resolveWithProof")!.selector, callData);
    expect(await r.supportsInterface("0x9061b923")).to.equal(true);
  });

  it("accepts only fresh answers signed by the gateway key", async () => {
    const { r, stranger } = await deploy();
    const gatewayKey = new ethers.Wallet(ethers.id("gateway"));
    await r.setGateway("https://lien.example/ccip/{sender}/{data}.json", gatewayKey.address);
    const request = r.interface.encodeFunctionData("resolve", [name, query]);
    const expires = BigInt((await time.latest()) + 300);
    const digest = await r.makeSignatureHash(expires, request, answer);
    const sig = gatewayKey.signingKey.sign(digest).serialized;
    const coder = ethers.AbiCoder.defaultAbiCoder();

    const ok = coder.encode(["bytes", "uint64", "bytes"], [answer, expires, sig]);
    expect(await r.resolveWithProof(ok, request)).to.equal(answer);

    // tampered result, other request, wrong key, expired
    const tampered = coder.encode(["bytes", "uint64", "bytes"], [iface.encodeFunctionResult("text", ["0"]), expires, sig]);
    await expect(r.resolveWithProof(tampered, request)).to.be.revertedWithCustomError(r, "BadSignature");
    const otherReq = r.interface.encodeFunctionData("resolve", [name, iface.encodeFunctionData("text", [ethers.namehash("shop.loan.lien.eth"), "lien.status"])]);
    await expect(r.resolveWithProof(ok, otherReq)).to.be.revertedWithCustomError(r, "BadSignature");
    const strangerKey = new ethers.Wallet(ethers.id("stranger"));
    const bad = coder.encode(["bytes", "uint64", "bytes"], [answer, expires, strangerKey.signingKey.sign(digest).serialized]);
    await expect(r.resolveWithProof(bad, request)).to.be.revertedWithCustomError(r, "BadSignature");
    await time.increase(600);
    await expect(r.resolveWithProof(ok, request)).to.be.revertedWithCustomError(r, "Expired");

    await expect(r.connect(stranger).setGateway("x", stranger.address)).to.be.revertedWithCustomError(r, "NotOwner");
  });
});
