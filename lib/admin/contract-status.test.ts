/**
 * /admin network badge + policy contract card tests (no network I/O).
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import testnetManifest from "@/.deployments/testnet.json";
import mainnetManifest from "@/.deployments/mainnet.json";
import { buildContractCards, explorerContractUrl } from "./contract-status";

const POLICY = "CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L";

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  [
    "testnet: Testnet MVP badge and a testnet StellarExpert link",
    () => {
      const s = buildContractCards({
        network: "TESTNET",
        policyContractId: testnetManifest.contractId,
      });
      const [policy] = s.contracts;
      return (
        s.label === "Testnet MVP" &&
        policy.name === "tella-policy" &&
        policy.status === "deployed" &&
        policy.contractId === testnetManifest.contractId &&
        policy.explorerUrl ===
          `https://stellar.expert/explorer/testnet/contract/${testnetManifest.contractId}`
      );
    },
  ],
  [
    "mainnet: Mainnet badge and a public StellarExpert link",
    () => {
      const s = buildContractCards({
        network: "PUBLIC",
        policyContractId: mainnetManifest.contractId,
      });
      return (
        s.label === "Mainnet" &&
        s.contracts[0].explorerUrl ===
          `https://stellar.expert/explorer/public/contract/${mainnetManifest.contractId}`
      );
    },
  ],
  [
    "empty contractId is pending_deploy with no link, never a placeholder",
    () =>
      [null, "", "   "].every((id) => {
        const [c] = buildContractCards({ network: "TESTNET", policyContractId: id }).contracts;
        return c.status === "pending_deploy" && c.contractId === null && c.explorerUrl === null;
      }),
  ],
  [
    "explorer URL per network",
    () =>
      explorerContractUrl("PUBLIC", POLICY) ===
        `https://stellar.expert/explorer/public/contract/${POLICY}` &&
      explorerContractUrl("TESTNET", POLICY) ===
        `https://stellar.expert/explorer/testnet/contract/${POLICY}`,
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  let ok = false;
  try {
    ok = fn();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`admin contract-status: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
