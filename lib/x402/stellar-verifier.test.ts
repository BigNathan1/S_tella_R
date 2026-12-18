import assert from "node:assert/strict";
import {
  InMemoryReplayStore,
  STELLAR_USDC_CONSTANTS,
  buildX402PaymentRequirements,
  parseX402PaymentHeader,
  signPolicyCheckResponse,
  verifyX402PaymentReceipt,
} from "./stellar-verifier";

async function run() {
  // 1. Pubnet requirements separate classic USDC issuer from Circle USDC SAC
  const req = buildX402PaymentRequirements({
    resource: "https://s-tella-r.vercel.app/api/x402/policy-check",
    network: "stellar:pubnet",
  });
  assert.equal(req.network, "stellar:pubnet");
  assert.equal(req.asset, STELLAR_USDC_CONSTANTS.pubnet.sacContractId);
  assert.equal(req.extra.sacContractId, STELLAR_USDC_CONSTANTS.pubnet.sacContractId);
  assert.equal(req.extra.classicIssuer, STELLAR_USDC_CONSTANTS.pubnet.classicIssuer);
  assert.notEqual(req.extra.classicIssuer, req.extra.sacContractId);

  // 2. Parse base64 X-PAYMENT header and verify settled receipt
  const txHash = "a".repeat(64);
  const rawReceipt = {
    txHash,
    network: "stellar:pubnet",
    asset: STELLAR_USDC_CONSTANTS.pubnet.sacContractId,
    amount: "100000",
  };
  const headerB64 = Buffer.from(JSON.stringify(rawReceipt), "utf8").toString("base64");
  const parsed = parseX402PaymentHeader(headerB64);
  assert.equal(parsed.txHash, txHash);

  const replayStore = new InMemoryReplayStore();
  const settledResult = await verifyX402PaymentReceipt(parsed, req, {
    replayStore,
    fetchTransaction: async () => ({ settled: true, ledger: 55_000_001 }),
  });
  assert.equal(settledResult.ok, true);
  assert.equal(settledResult.ledger, 55_000_001);

  // 3. Replay protection blocks second redemption of the same txHash
  const replayResult = await verifyX402PaymentReceipt(parsed, req, {
    replayStore,
    fetchTransaction: async () => ({ settled: true, ledger: 55_000_001 }),
  });
  assert.equal(replayResult.ok, false);
  assert.equal(replayResult.code, "REPLAY_DETECTED");

  // 4. Rejects underpayment, wrong asset, and wrong network
  const underpaid = await verifyX402PaymentReceipt(
    { ...parsed, txHash: "b".repeat(64), amount: "50000" },
    req,
    { replayStore, fetchTransaction: async () => ({ settled: true }) },
  );
  assert.equal(underpaid.ok, false);
  assert.equal(underpaid.code, "INSUFFICIENT_AMOUNT");

  const wrongAsset = await verifyX402PaymentReceipt(
    { ...parsed, txHash: "c".repeat(64), asset: STELLAR_USDC_CONSTANTS.testnet.sacContractId },
    req,
    { replayStore, fetchTransaction: async () => ({ settled: true }) },
  );
  assert.equal(wrongAsset.ok, false);
  assert.equal(wrongAsset.code, "ASSET_MISMATCH");

  const wrongNetwork = await verifyX402PaymentReceipt(
    { ...parsed, txHash: "d".repeat(64), network: "stellar:testnet" },
    req,
    { replayStore, fetchTransaction: async () => ({ settled: true }) },
  );
  assert.equal(wrongNetwork.ok, false);
  assert.equal(wrongNetwork.code, "NETWORK_MISMATCH");

  // 5. Response signing is deterministic
  const sig1 = signPolicyCheckResponse({ ok: true, address: "G..." });
  const sig2 = signPolicyCheckResponse({ ok: true, address: "G..." });
  assert.equal(sig1, sig2);
  assert.equal(sig1.length, 64);

  console.log("[test] lib/x402/stellar-verifier.test.ts passed");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
