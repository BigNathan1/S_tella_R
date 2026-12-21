import assert from "node:assert/strict";
import { evaluateFactorsPredating } from "./factors";

const FROZEN_AT = "2026-12-18T10:00:00.000Z";
const BEFORE = "2026-12-18T09:59:59.000Z";
const AFTER = "2026-12-18T10:00:01.000Z";

// 1. PIN set before frozen_at -> allowed
assert.deepEqual(
  evaluateFactorsPredating({ pin_hash: "hash", pin_set_at: BEFORE }, null, FROZEN_AT),
  { pin: true, passkey: false, any: true },
);

// 2. PIN reset after frozen_at -> rejected (post-theft reset cannot unfreeze)
assert.deepEqual(
  evaluateFactorsPredating({ pin_hash: "hash", pin_set_at: AFTER }, null, FROZEN_AT),
  { pin: false, passkey: false, any: false },
);

// 3. PIN set at exact frozen_at timestamp -> rejected (strict <)
assert.deepEqual(
  evaluateFactorsPredating({ pin_hash: "hash", pin_set_at: FROZEN_AT }, null, FROZEN_AT),
  { pin: false, passkey: false, any: false },
);

// 4. Passkey created before frozen_at -> allowed; after -> rejected
assert.deepEqual(
  evaluateFactorsPredating({ pin_hash: null, pin_set_at: null }, BEFORE, FROZEN_AT),
  { pin: false, passkey: true, any: true },
);
assert.deepEqual(
  evaluateFactorsPredating({ pin_hash: null, pin_set_at: null }, AFTER, FROZEN_AT),
  { pin: false, passkey: false, any: false },
);

// 5. Missing pin_set_at fails closed even if pin_hash exists
assert.deepEqual(
  evaluateFactorsPredating({ pin_hash: "hash", pin_set_at: null }, null, FROZEN_AT),
  { pin: false, passkey: false, any: false },
);

console.log("[test] lib/auth/factors.test.ts passed");
