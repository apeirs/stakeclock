// Tezos address checks: base58check with the protocol's prefixes, no dependencies.
import { createHash } from 'node:crypto';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** The binary prefix of each address kind (from the protocol's base58 encodings). */
const PREFIXES: Record<string, number[]> = {
  tz1: [6, 161, 159],
  tz2: [6, 161, 161],
  tz3: [6, 161, 164],
  tz4: [6, 161, 166],
  KT1: [2, 90, 121],
};

export function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new Error(`not base58: ${JSON.stringify(ch)}`);
    n = n * 58n + BigInt(v);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of s) {
    if (ch !== '1') break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

function sha256(b: Uint8Array): Uint8Array {
  return createHash('sha256').update(b).digest();
}

export type AddressKind = 'tz1' | 'tz2' | 'tz3' | 'tz4' | 'KT1';

/** Returns the address kind, or throws with a reason a person can act on. */
export function checkAddress(address: string): AddressKind {
  const kind = address.slice(0, 3);
  const prefix = PREFIXES[kind];
  if (!prefix) throw new Error(`${address}: not a Tezos address (expected tz1, tz2, tz3, tz4 or KT1)`);
  let raw: Uint8Array;
  try {
    raw = base58Decode(address);
  } catch (e) {
    throw new Error(`${address}: ${(e as Error).message}`);
  }
  if (raw.length !== prefix.length + 20 + 4) throw new Error(`${address}: wrong length`);
  const body = raw.subarray(0, raw.length - 4);
  const sum = sha256(sha256(body)).subarray(0, 4);
  if (!sum.every((b, i) => b === raw[raw.length - 4 + i])) throw new Error(`${address}: checksum mismatch (typo?)`);
  if (!prefix.every((b, i) => b === raw[i])) throw new Error(`${address}: wrong prefix bytes`);
  return kind as AddressKind;
}
