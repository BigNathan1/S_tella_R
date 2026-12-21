/**
 * RPC & Horizon URL API-key redaction unit tests.
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import { redactUrl, sanitizeRpcError } from "./rpc";

const CHECKS: [string, () => boolean][] = [
  [
    "strips Validation Cloud /v1/<apiKey> path segments keeping protocol + hostname",
    () =>
      redactUrl("https://stellar-mainnet.validationcloud.io/v1/vc_secret_key_12345") ===
      "https://stellar-mainnet.validationcloud.io",
  ],
  [
    "strips QuickNode token paths, query API keys, ports, and basic-auth credentials",
    () =>
      redactUrl("https://user:pass@my-endpoint.stellar-mainnet.quiknode.pro:8443/qn_secret_token/?api_key=abc#frag") ===
      "https://my-endpoint.stellar-mainnet.quiknode.pro",
  ],
  [
    "preserves clean public RPC hostnames without trailing slash",
    () => redactUrl("https://soroban-testnet.stellar.org/") === "https://soroban-testnet.stellar.org",
  ],
  [
    "sanitizes embedded provider URLs inside Error messages before console.error",
    () => {
      const err = new Error(
        "Fetch failed for https://stellar.validationcloud.io/v1/super_secret_token?apiKey=xyz987 (HTTP 502)",
      );
      const out = sanitizeRpcError(err);
      return (
        out.includes("https://stellar.validationcloud.io") &&
        !out.includes("super_secret_token") &&
        !out.includes("xyz987")
      );
    },
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  try {
    if (fn()) passed++;
    else failures.push(`  ✗ ${name}`);
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
  }
}

console.log(`rpc-redact: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
