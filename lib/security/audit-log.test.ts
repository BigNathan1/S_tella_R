import assert from "node:assert/strict";
import { computeAuditEntryHash, hashActorIp } from "./audit-log";

const ipHash = hashActorIp("203.0.113.42");
assert.ok(ipHash && ipHash.length === 64);
assert.equal(hashActorIp("203.0.113.42"), ipHash);
assert.equal(hashActorIp(""), null);

const h1 = computeAuditEntryHash({
  prevHash: null,
  userId: "user-1",
  eventType: "pin_set",
  actorIpHash: ipHash,
  createdAt: "2026-12-18T10:00:00Z",
});
const h2 = computeAuditEntryHash({
  prevHash: h1,
  userId: "user-1",
  eventType: "account_frozen",
  actorIpHash: ipHash,
  createdAt: "2026-12-18T10:05:00Z",
});
assert.equal(h1.length, 64);
assert.equal(h2.length, 64);
assert.notEqual(h1, h2);

console.log("[test] lib/security/audit-log.test.ts passed");
