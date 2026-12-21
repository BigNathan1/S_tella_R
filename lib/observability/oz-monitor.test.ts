import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  WATCHED_POLICY_EVENTS,
  parseOzMonitorPayload,
  verifyOzMonitorAuth,
} from "./oz-monitor";

const SECRET = "oz-monitor-test-secret";
const BODY = JSON.stringify({
  eventName: "ContractPausedEvent",
  contractId: "CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5",
  txHash: "a".repeat(64),
  ledger: 55_000_000,
});

// 1. Fails closed when secret is unset
assert.equal(
  verifyOzMonitorAuth(BODY, { authorization: "Bearer x", signature: null }, ""),
  false,
);

// 2. Bearer secret verification
assert.equal(
  verifyOzMonitorAuth(BODY, { authorization: `Bearer ${SECRET}`, signature: null }, SECRET),
  true,
);
assert.equal(
  verifyOzMonitorAuth(BODY, { authorization: "Bearer wrong", signature: null }, SECRET),
  false,
);

// 3. HMAC-SHA256 signature verification
const goodSig =
  "sha256=" + crypto.createHmac("sha256", SECRET).update(BODY).digest("hex");
assert.equal(
  verifyOzMonitorAuth(BODY, { authorization: null, signature: goodSig }, SECRET),
  true,
);
assert.equal(
  verifyOzMonitorAuth(BODY, { authorization: null, signature: "sha256=" + "0".repeat(64) }, SECRET),
  false,
);

// 4. Payload parsing & watched event routing
const parsed = parseOzMonitorPayload(JSON.parse(BODY));
assert.ok(!("error" in parsed));
assert.equal(parsed.eventName, "ContractPausedEvent");
assert.equal(WATCHED_POLICY_EVENTS.has(parsed.eventName), true);
assert.equal(WATCHED_POLICY_EVENTS.has("ContractUpgradedEvent"), true);
assert.equal(WATCHED_POLICY_EVENTS.has("AccountFrozenEvent"), true);

const malformed = parseOzMonitorPayload({ foo: "bar" });
assert.ok("error" in malformed);

console.log("[test] lib/observability/oz-monitor.test.ts passed");
