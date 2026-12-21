import assert from "node:assert/strict";
import { decodeMuxedDepositEvent } from "./stellar-stream";

const USDC = {
  code: "USDC",
  issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
};

// 1. Decodes MuxedDepositRouted
const routed = decodeMuxedDepositEvent(
  {
    id: "0001-routed",
    txHash: "a".repeat(64),
    topicName: "muxed_deposit_routed",
    topics: ["muxed_deposit_routed", BigInt(42), "GSENDER123"],
    value: { recipient: "GRECIPIENT456", amount: BigInt(15_500_000) },
  },
  USDC,
);
assert.ok(routed);
assert.equal(routed.sourceEvent, "muxed_deposit_routed");
assert.equal(routed.muxedId, "42");
assert.equal(routed.from, "GSENDER123");
assert.equal(routed.to, "GRECIPIENT456");
assert.equal(routed.amount, "1.55");
assert.equal(routed.assetCode, "USDC");

// 2. Decodes MuxedDepositCredited
const credited = decodeMuxedDepositEvent(
  {
    id: "0002-credited",
    txHash: "b".repeat(64),
    topicName: "muxed_deposit_credited",
    topics: ["muxed_deposit_credited", BigInt(99), "GSENDER789"],
    value: { amount: BigInt(250_000_000), new_balance: BigInt(250_000_000) },
  },
  USDC,
);
assert.ok(credited);
assert.equal(credited.sourceEvent, "muxed_deposit_credited");
assert.equal(credited.muxedId, "99");
assert.equal(credited.to, "muxed:99");
assert.equal(credited.amount, "25");

// 3. Ignores unrelated events
const ignored = decodeMuxedDepositEvent(
  {
    id: "0003-other",
    txHash: "c".repeat(64),
    topicName: "route_registered",
    topics: ["route_registered", BigInt(42)],
    value: { recipient: "GRECIPIENT456" },
  },
  USDC,
);
assert.equal(ignored, null);

console.log("[test] lib/wallet/stellar-stream-muxed.test.ts passed");
