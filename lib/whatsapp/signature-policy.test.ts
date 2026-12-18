import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  redactNumber,
  verifyMetaWebhookSignature,
} from "./signature-policy";

const SECRET = "meta-app-secret-test";
const BODY = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
const VALID_SIG =
  "sha256=" + crypto.createHmac("sha256", SECRET).update(BODY).digest("hex");

// 1. Valid signature accepted
assert.equal(verifyMetaWebhookSignature(BODY, VALID_SIG, SECRET), true);

// 2. Tampered payload rejected
assert.equal(verifyMetaWebhookSignature(BODY + " ", VALID_SIG, SECRET), false);

// 3. Wrong secret rejected
assert.equal(verifyMetaWebhookSignature(BODY, VALID_SIG, "wrong-secret"), false);

// 4. Missing header, missing secret, or bad prefix rejected
assert.equal(verifyMetaWebhookSignature(BODY, null, SECRET), false);
assert.equal(verifyMetaWebhookSignature(BODY, "", SECRET), false);
assert.equal(verifyMetaWebhookSignature(BODY, "sha1=abc", SECRET), false);
assert.equal(verifyMetaWebhookSignature(BODY, VALID_SIG, ""), false);

// 5. Phone redaction
assert.equal(redactNumber("+2349043580863"), "+234…0863");
assert.equal(redactNumber(null), "(none)");
assert.equal(redactNumber("123"), "(short)");

console.log("[test] lib/whatsapp/signature-policy.test.ts passed");
