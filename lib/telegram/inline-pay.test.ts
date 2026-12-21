import assert from "node:assert/strict";
import {
  buildPayDeepLink,
  parseInlinePaymentQuery,
  parsePayStartPayload,
} from "./inline-pay";

// 1. Valid inline queries
assert.deepEqual(parseInlinePaymentQuery("request 10"), { amountUsdc: "10" });
assert.deepEqual(parseInlinePaymentQuery("5 USDC"), { amountUsdc: "5" });
assert.deepEqual(parseInlinePaymentQuery("request 12.50 usdc"), { amountUsdc: "12.50" });
assert.deepEqual(parseInlinePaymentQuery("0.25"), { amountUsdc: "0.25" });

// 2. Invalid inline queries (zero, negative, >2 decimals, non-numeric)
assert.equal(parseInlinePaymentQuery("0"), null);
assert.equal(parseInlinePaymentQuery("-5"), null);
assert.equal(parseInlinePaymentQuery("1.234"), null);
assert.equal(parseInlinePaymentQuery("hello world"), null);
assert.equal(parseInlinePaymentQuery(""), null);

// 3. Deep link generation & round-trip parsing
const linkInt = buildPayDeepLink("@alice_dev", "10", "TellaStellarBot");
assert.equal(linkInt, "https://t.me/TellaStellarBot?start=pay_alice_dev_10");
assert.deepEqual(parsePayStartPayload("pay_alice_dev_10"), {
  handle: "alice_dev",
  amountUsdc: "10",
});

const linkDec = buildPayDeepLink("bob99", "5.25", "TellaStellarBot");
assert.equal(linkDec, "https://t.me/TellaStellarBot?start=pay_bob99_5_25");
assert.deepEqual(parsePayStartPayload("pay_bob99_5_25"), {
  handle: "bob99",
  amountUsdc: "5.25",
});

// 4. Rejects malformed start payloads
assert.equal(parsePayStartPayload("link_abc"), null);
assert.equal(parsePayStartPayload("pay_alice_0"), null);
assert.equal(parsePayStartPayload("pay_alice_1_234"), null);

console.log("[test] lib/telegram/inline-pay.test.ts passed");
