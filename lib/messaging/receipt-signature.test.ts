import assert from "node:assert/strict";
import {
  buildSignedReceiptImageUrl,
  signReceiptParams,
  verifyReceiptSignature,
} from "./receipt-signature";

const SECRET = "test-receipt-hmac-secret";
const params = {
  amount: "25.00",
  token: "USDC",
  sender: "@alice",
  balances: "100.00 USDC",
};

const sig = signReceiptParams(params, SECRET);
assert.ok(sig && sig.length === 64);
assert.equal(verifyReceiptSignature(params, sig, SECRET), true);
assert.equal(verifyReceiptSignature({ ...params, amount: "9999.00" }, sig, SECRET), false);
assert.equal(verifyReceiptSignature(params, "0".repeat(64), SECRET), false);
assert.equal(verifyReceiptSignature(params, null, SECRET), false);

const signedUrl = buildSignedReceiptImageUrl("https://s-tella-r.vercel.app", params, SECRET);
const parsed = new URL(signedUrl);
assert.equal(parsed.searchParams.get("sig"), sig);

console.log("[test] lib/messaging/receipt-signature.test.ts passed");
