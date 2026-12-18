import assert from "node:assert/strict";
import { SlidingWindowRateLimiter } from "./webhook-rate-limit";

let clock = 1_000_000;
const limiter = new SlidingWindowRateLimiter({
  maxRequests: 3,
  windowMs: 10_000,
  now: () => clock,
});

// 1. Burst up to maxRequests is allowed
assert.equal(limiter.check("meta:+234801").allowed, true);
assert.equal(limiter.check("meta:+234801").allowed, true);
assert.equal(limiter.check("meta:+234801").allowed, true);

// 2. 4th request within window is throttled
const blocked = limiter.check("meta:+234801");
assert.equal(blocked.allowed, false);
assert.equal(blocked.remaining, 0);
assert.ok(blocked.retryAfterMs > 0);

// 3. Different externalId is unaffected
assert.equal(limiter.check("meta:+234999").allowed, true);

// 4. Window resets after windowMs elapses
clock += 10_001;
const afterReset = limiter.check("meta:+234801");
assert.equal(afterReset.allowed, true);
assert.equal(afterReset.remaining, 2);

console.log("[test] lib/messaging/webhook-rate-limit.test.ts passed");
