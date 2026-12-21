import assert from "node:assert/strict";
import testnetManifest from "@/.deployments/testnet.json";
import mainnetManifest from "@/.deployments/mainnet.json";
import { validateManifest, runVerification } from "./verify-deployments";

async function run() {
  // 1. Live repo manifests pass
  const testnetRes = validateManifest("testnet", testnetManifest);
  assert.equal(testnetRes.ok, true, `testnet manifest should be valid: ${testnetRes.errors.join("; ")}`);
  assert.equal(testnetRes.network, "TESTNET");

  const mainnetRes = validateManifest("mainnet", mainnetManifest);
  assert.equal(mainnetRes.ok, true, `mainnet manifest should be valid: ${mainnetRes.errors.join("; ")}`);
  assert.equal(mainnetRes.network, "PUBLIC");

  // 2. Passes cleanly when status is pending_deploy and contractId is empty
  const pendingRes = validateManifest("staging", {
    network: "TESTNET",
    protocol: 30,
    contractName: "tella-policy",
    contractId: "",
    usdcSacId: testnetManifest.usdcSacId,
    status: "pending_deploy",
  });
  assert.equal(pendingRes.ok, true, `pending_deploy manifest should pass: ${pendingRes.errors.join("; ")}`);
  assert.equal(pendingRes.contractId, null);

  // 3. Fails on empty contractId when status is not pending_deploy
  const badEmptyRes = validateManifest("bad-empty", {
    network: "TESTNET",
    contractName: "tella-policy",
    contractId: "",
    usdcSacId: testnetManifest.usdcSacId,
    status: "deployed",
  });
  assert.equal(badEmptyRes.ok, false);
  assert.ok(badEmptyRes.errors.some((e) => e.includes("pending_deploy")));

  // 4. Fails on malformed StrKeys (contractId, usdcSacId, depositRouterContractId, admin)
  const badStrKeyRes = validateManifest("bad-strkey", {
    network: "TESTNET",
    contractName: "tella-policy",
    contractId: "NOT_A_VALID_CONTRACT_ID",
    usdcSacId: "CINVALID",
    depositRouterContractId: "G_NOT_A_CONTRACT",
    admin: "BAD_ADMIN_KEY",
    wasmHash: testnetManifest.wasmHash,
    deployedAt: "2026-12-12T00:00:00Z",
    status: "deployed",
  });
  assert.equal(badStrKeyRes.ok, false);
  assert.ok(badStrKeyRes.errors.some((e) => e.includes("usdcSacId")));
  assert.ok(badStrKeyRes.errors.some((e) => e.includes("contractId")));
  assert.ok(badStrKeyRes.errors.some((e) => e.includes("depositRouterContractId")));
  assert.ok(badStrKeyRes.errors.some((e) => e.includes("admin")));

  // 5. Fails on missing required fields
  const missingFieldsRes = validateManifest("missing", {});
  assert.equal(missingFieldsRes.ok, false);
  assert.ok(missingFieldsRes.errors.some((e) => e.includes("network")));
  assert.ok(missingFieldsRes.errors.some((e) => e.includes("contractName")));
  assert.ok(missingFieldsRes.errors.some((e) => e.includes("status")));
  assert.ok(missingFieldsRes.errors.some((e) => e.includes("usdcSacId")));

  // 6. runVerification returns structured JSON summary
  const summary = await runVerification({ live: false, json: true });
  assert.equal(summary.ok, true);
  assert.equal(summary.mode, "offline");
  assert.equal(summary.manifests.length, 2);

  console.log("[test] scripts/verify-deployments.test.ts passed");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
