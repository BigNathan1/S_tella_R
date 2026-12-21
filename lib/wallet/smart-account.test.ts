/**
 * OpenZeppelin Relayer & CAP-51 P-256 WebAuthn signature/key adapter tests.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import {
  buildCap51AuthChallenge,
  derToCompactP256Signature,
  derToCompactSecp256r1,
  extractUncompressedP256PublicKey,
  isOzRelayerConfigured,
  submitViaOzRelayer,
} from "./smart-account";

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

// NIST P-256 generator G encoded as COSE_Key {1: 2, 3: -7, -1: 1, -2: Gx, -3: Gy}
const COSE_P256_G_HEX =
  "a50102032620012158206b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2962258204fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";
const UNCOMPRESSED_P256_G_HEX =
  "046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";

// DER signature where s = n - low_s (high-S > n/2) must normalize to low_s
const DER_HIGH_S_HEX =
  "3046022100934b1e7b8e1f0a2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4022100eeddccbaaa99887866554433221100ffabc4c76951b126fc5a0f0ef61e742651";
const DER_LOW_S_HEX =
  "3045022100934b1e7b8e1f0a2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a40220112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00";
const EXPECTED_COMPACT_LOW_S_HEX =
  "934b1e7b8e1f0a2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4112233445566778899aabbccddeeff00112233445566778899aabbccddeeff00";

async function run() {
  const savedUrl = process.env.OZ_RELAYER_URL;
  const savedKey = process.env.OZ_RELAYER_API_KEY;
  let passed = 0;
  const failures: string[] = [];

  async function check(name: string, fn: () => Promise<boolean> | boolean) {
    try {
      const ok = await fn();
      if (ok) passed++;
      else failures.push(`  ✗ ${name}`);
    } catch (err) {
      failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    }
  }

  try {
    delete process.env.OZ_RELAYER_URL;
    delete process.env.OZ_RELAYER_API_KEY;

    await check("reports unconfigured when env vars missing", () => !isOzRelayerConfigured());
    await check("fails closed when submitting without config", async () => {
      try {
        await submitViaOzRelayer({ xdr: "AAAA" });
        return false;
      } catch (err) {
        return (err as Error).message.includes("not configured");
      }
    });

    process.env.OZ_RELAYER_URL = "https://relayer.example.com/";
    process.env.OZ_RELAYER_API_KEY = "test-secret-key";

    await check("reports configured when URL + API key set", () => isOzRelayerConfigured());

    await check("POSTs XDR with Bearer auth to OZ Relayer endpoint", async () => {
      let seenUrl = "";
      let seenAuth = "";
      const fakeFetch: typeof fetch = async (input, init) => {
        seenUrl = String(input);
        seenAuth = (init?.headers as Record<string, string>)?.Authorization ?? "";
        return new Response(
          JSON.stringify({ id: "rel-1", hash: "abc123", status: "submitted" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      };
      const out = await submitViaOzRelayer({ xdr: "AAAA", fetchImpl: fakeFetch });
      return (
        seenUrl === "https://relayer.example.com/api/v1/relayers/stellar/transactions" &&
        seenAuth === "Bearer test-secret-key" &&
        out.transactionId === "rel-1" &&
        out.hash === "abc123"
      );
    });

    await check("normalizes high-S DER signature to canonical 64-byte low-S", () => {
      const compact = derToCompactP256Signature(hexToBytes(DER_HIGH_S_HEX));
      return compact.length === 64 && bytesToHex(compact) === EXPECTED_COMPACT_LOW_S_HEX;
    });

    await check("preserves canonical low-S DER signature byte-for-byte", () => {
      const compact = derToCompactP256Signature(hexToBytes(DER_LOW_S_HEX));
      return compact.length === 64 && bytesToHex(compact) === EXPECTED_COMPACT_LOW_S_HEX;
    });

    await check("rejects malformed DER padding, trailing bytes, and zero scalars", () => {
      const nonMinimalR = hexToBytes("30080203000102020101");
      const trailing = hexToBytes(DER_LOW_S_HEX + "00");
      const zeroScalar = hexToBytes("3006020100020101");
      return (
        throws(() => derToCompactP256Signature(nonMinimalR)) &&
        throws(() => derToCompactP256Signature(trailing)) &&
        throws(() => derToCompactP256Signature(zeroScalar))
      );
    });

    await check("extracts 65-byte uncompressed secp256r1 key from COSE WebAuthn key", () => {
      const pub = extractUncompressedP256PublicKey(hexToBytes(COSE_P256_G_HEX));
      return pub.length === 65 && bytesToHex(pub) === UNCOMPRESSED_P256_G_HEX;
    });

    await check("accepts valid 65-byte SEC1 key and rejects off-curve coordinates", () => {
      const valid = extractUncompressedP256PublicKey(hexToBytes(UNCOMPRESSED_P256_G_HEX));
      const bad = hexToBytes(UNCOMPRESSED_P256_G_HEX);
      bad[64] ^= 0x01;
      return (
        bytesToHex(valid) === UNCOMPRESSED_P256_G_HEX &&
        throws(() => extractUncompressedP256PublicKey(bad))
      );
    });

    await check("builds CAP-51 WebAuthn base64url challenge from Soroban preimage", () => {
      const payload = buildCap51AuthChallenge({
        smartAccountId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        networkPassphrase: "Test SDF Network ; September 2015",
        authEntryPreimageXdr: Buffer.from("soroban-auth-preimage").toString("base64"),
        signatureExpirationLedger: 500_000,
      });
      return payload.challengeBase64Url.length > 0 && payload.signatureExpirationLedger === 500_000;
    });

    await check("converts ASN.1 DER P-256 signature to 64-byte compact low-S format", () => {
      // Minimal valid DER sequence: 0x30 0x06 0x02 0x01 0x05 0x02 0x01 0x07
      const der = new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x05, 0x02, 0x01, 0x07]);
      const compact = derToCompactSecp256r1(der);
      return compact.length === 64 && compact[31] === 5 && compact[63] === 7;
    });
  } finally {
    if (savedUrl === undefined) delete process.env.OZ_RELAYER_URL;
    else process.env.OZ_RELAYER_URL = savedUrl;
    if (savedKey === undefined) delete process.env.OZ_RELAYER_API_KEY;
    else process.env.OZ_RELAYER_API_KEY = savedKey;
  }

  console.log(`smart-account: ${passed}/${passed + failures.length} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

run();
