import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { decryptSecretKey, encryptSecretKey } from "./secret-envelope";

const SAMPLE_SECRET = "SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN";
const prevKey = process.env.STELLAR_WALLET_MASTER_KEY_V1;

function flipFirstBitBase64(b64: string): string {
  const buf = Buffer.from(b64, "base64");
  buf[0] ^= 0x01;
  return buf.toString("base64");
}

try {
  // 1. Missing master key fails closed
  delete process.env.STELLAR_WALLET_MASTER_KEY_V1;
  assert.throws(
    () => encryptSecretKey(SAMPLE_SECRET),
    /Missing STELLAR_WALLET_MASTER_KEY_V1/,
  );

  // 2. Wrong-length master key fails closed
  process.env.STELLAR_WALLET_MASTER_KEY_V1 = randomBytes(16).toString("base64");
  assert.throws(
    () => encryptSecretKey(SAMPLE_SECRET),
    /must decode to exactly 32 bytes/,
  );

  // 3. Valid 32-byte master key round-trip & random IV uniqueness
  process.env.STELLAR_WALLET_MASTER_KEY_V1 = randomBytes(32).toString("base64");
  const env1 = encryptSecretKey(SAMPLE_SECRET);
  const env2 = encryptSecretKey(SAMPLE_SECRET);
  assert.notEqual(env1, env2, "Encrypting the same secret twice must produce distinct ciphertexts");
  assert.equal(decryptSecretKey(env1), SAMPLE_SECRET);
  assert.equal(decryptSecretKey(env2), SAMPLE_SECRET);

  // 4. Flipping 1 bit of ciphertext throws
  const parts = env1.split("$");
  assert.equal(parts.length, 5);
  const tamperedCiphertext = [
    parts[0],
    parts[1],
    parts[2],
    parts[3],
    flipFirstBitBase64(parts[4]),
  ].join("$");
  assert.throws(() => decryptSecretKey(tamperedCiphertext));

  // 5. Flipping 1 bit of auth tag throws
  const tamperedAuthTag = [
    parts[0],
    parts[1],
    parts[2],
    flipFirstBitBase64(parts[3]),
    parts[4],
  ].join("$");
  assert.throws(() => decryptSecretKey(tamperedAuthTag));

  // 6. Flipping 1 bit of IV throws
  const tamperedIv = [
    parts[0],
    parts[1],
    flipFirstBitBase64(parts[2]),
    parts[3],
    parts[4],
  ].join("$");
  assert.throws(() => decryptSecretKey(tamperedIv));

  // 7. Malformed envelope throws
  assert.throws(() => decryptSecretKey("v2$v1$abc$def$ghi"), /Malformed secret envelope/);
  assert.throws(() => decryptSecretKey("not-an-envelope"), /Malformed secret envelope/);

  console.log("[test] lib/wallet/secret-envelope.test.ts passed");
} finally {
  if (prevKey === undefined) {
    delete process.env.STELLAR_WALLET_MASTER_KEY_V1;
  } else {
    process.env.STELLAR_WALLET_MASTER_KEY_V1 = prevKey;
  }
}
