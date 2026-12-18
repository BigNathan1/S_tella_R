import { createHmac, pbkdf2Sync } from "node:crypto";
import { Keypair, StrKey } from "@stellar/stellar-sdk";

/**
 * SEP-0005: Key Derivation Methods for Stellar Keys (SLIP-0010 Ed25519).
 *
 * Derivation path: m/44'/148'/<accountIndex>'
 * Matches Freighter, Lobstr, and the official SEP-0005 test vectors without
 * requiring external BIP-39 / ed25519-hd-key npm packages.
 */

const ED25519_CURVE = "ed25519 seed";
const HARDENED_OFFSET = 0x80000000;
const STELLAR_COIN_TYPE = 148;
const BIP44_PURPOSE = 44;

export interface ParsedWalletSecret {
  publicKey: string;
  secretKey: string;
  source: "mnemonic" | "secret_key";
  normalizedMnemonic?: string;
}

/**
 * Normalizes a BIP-39 mnemonic phrase per NFKD + single-space separation.
 */
export function normalizeMnemonic(phrase: string): string {
  return phrase
    .normalize("NFKD")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/**
 * Validates that a mnemonic has 12 or 24 non-empty ASCII word tokens.
 */
export function isValidMnemonicFormat(phrase: string): boolean {
  const normalized = normalizeMnemonic(phrase);
  if (!normalized) return false;
  const words = normalized.split(" ");
  if (words.length !== 12 && words.length !== 24) return false;
  return words.every((w) => /^[a-z]+$/.test(w));
}

/**
 * Converts a BIP-39 mnemonic + optional passphrase into a 64-byte seed
 * using PBKDF2-HMAC-SHA512 (2048 iterations).
 */
export function mnemonicToSeedSync(mnemonic: string, passphrase = ""): Buffer {
  const normalizedMnemonic = normalizeMnemonic(mnemonic);
  const salt = `mnemonic${passphrase.normalize("NFKD")}`;
  return pbkdf2Sync(normalizedMnemonic, salt, 2048, 64, "sha512");
}

function getMasterKeyFromSeed(seed: Buffer): { key: Buffer; chainCode: Buffer } {
  const digest = createHmac("sha512", ED25519_CURVE).update(seed).digest();
  return {
    key: digest.subarray(0, 32),
    chainCode: digest.subarray(32),
  };
}

function deriveHardenedChild(
  parentKey: Buffer,
  parentChainCode: Buffer,
  index: number,
): { key: Buffer; chainCode: Buffer } {
  const indexBuffer = Buffer.alloc(4);
  indexBuffer.writeUInt32BE((index + HARDENED_OFFSET) >>> 0, 0);
  const data = Buffer.concat([Buffer.from([0x00]), parentKey, indexBuffer]);
  const digest = createHmac("sha512", parentChainCode).update(data).digest();
  return {
    key: digest.subarray(0, 32),
    chainCode: digest.subarray(32),
  };
}

/**
 * Derives a Stellar Keypair using SEP-0005 path `m/44'/148'/<accountIndex>'`.
 */
export function deriveSep0005Keypair(
  mnemonic: string,
  accountIndex = 0,
  passphrase = "",
): Keypair {
  if (!Number.isInteger(accountIndex) || accountIndex < 0) {
    throw new Error(`Invalid SEP-0005 accountIndex: ${accountIndex}`);
  }
  if (!isValidMnemonicFormat(mnemonic)) {
    throw new Error("Mnemonic must be a valid 12-word or 24-word recovery phrase.");
  }

  const seed = mnemonicToSeedSync(mnemonic, passphrase);
  let node = getMasterKeyFromSeed(seed);
  for (const segment of [BIP44_PURPOSE, STELLAR_COIN_TYPE, accountIndex]) {
    node = deriveHardenedChild(node.key, node.chainCode, segment);
  }
  return Keypair.fromRawEd25519Seed(node.key);
}

/**
 * Parses and validates user-supplied wallet import material: either a Stellar
 * `S...` secret key or a 12/24-word SEP-0005 mnemonic phrase.
 */
export function parseWalletSecretInput(
  rawInput: string,
  accountIndex = 0,
): ParsedWalletSecret {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error("Enter a 12/24-word recovery phrase or a Stellar S... secret key.");
  }

  if (StrKey.isValidEd25519SecretSeed(trimmed)) {
    const kp = Keypair.fromSecret(trimmed);
    return {
      publicKey: kp.publicKey(),
      secretKey: kp.secret(),
      source: "secret_key",
    };
  }

  if (isValidMnemonicFormat(trimmed)) {
    const normalized = normalizeMnemonic(trimmed);
    const kp = deriveSep0005Keypair(normalized, accountIndex);
    return {
      publicKey: kp.publicKey(),
      secretKey: kp.secret(),
      source: "mnemonic",
      normalizedMnemonic: normalized,
    };
  }

  throw new Error(
    "Invalid wallet secret. Provide a valid 12- or 24-word SEP-0005 recovery phrase or a Stellar S... secret key.",
  );
}
