/**
 * OpenZeppelin Relayer adapter tests.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import {
  buildCap51AuthChallenge,
  derToCompactSecp256r1,
  isOzRelayerConfigured,
  submitViaOzRelayer,
} from "./smart-account";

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
