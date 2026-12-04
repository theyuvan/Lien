import { getAddress, type Address, type Hex, concat, toHex, size, keccak256, toBytes } from "viem";
import { packetToBytes } from "viem/ens";

/** 0.0.N → long-zero EVM address (works for tokens and contracts without an EVM alias). */
export function entityToEvm(id: string): Address {
  const parts = id.split(".");
  if (parts.length !== 3) throw new Error(`not a Hedera entity id: ${id}`);
  return getAddress("0x" + BigInt(parts[2]).toString(16).padStart(40, "0"));
}

/** long-zero EVM address → 0.0.N, or null for an alias/real EVM address. */
export function evmToEntity(addr: string): string | null {
  const a = addr.toLowerCase().replace(/^0x/, "");
  if (!/^0{24}/.test(a)) return null;
  return `0.0.${BigInt("0x" + a.slice(24))}`;
}

export const isEntityId = (s: string) => /^\d+\.\d+\.\d+$/.test(s);

/** DNS wire encoding of an ENS name (what ENSv2 PermissionedResolver setters take). */
export function dnsEncode(name: string): Hex {
  return toHex(packetToBytes(name));
}

export function labelhash(label: string): bigint {
  return BigInt(keccak256(toBytes(label)));
}

/** ENSIP-11 coin type for an EVM chain. */
export const evmCoinType = (chainId: number) => BigInt((0x80000000 | chainId) >>> 0);

/**
 * ERC-7930 interoperable address (v1) for an EIP-155 chain: version 0x0001, chain type 0x0000,
 * chain reference length + big-endian chain id, address length + address. Used by ENSIP-25/31.
 * Pass `address = null` for a chain identifier (native asset in ENSIP-31).
 */
export function erc7930(chainId: number, address: Address | null): Hex {
  let ref = BigInt(chainId).toString(16);
  if (ref.length % 2) ref = "0" + ref;
  const refHex = ("0x" + ref) as Hex;
  const addr = address ?? "0x";
  return (concat([
    "0x0001",
    "0x0000",
    toHex(size(refHex), { size: 1 }),
    refHex,
    toHex(address ? 20 : 0, { size: 1 }),
    addr as Hex,
  ]).toLowerCase()) as Hex;
}
