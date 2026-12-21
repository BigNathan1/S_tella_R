import assert from "node:assert/strict";
import { parseDelegateArgs, parseRevokeDelegateArgs } from "./delegate-command";

const VALID_G = "GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6";

// 1. Valid delegate command
const ok = parseDelegateArgs(`${VALID_G} 25 100 24`, 1_700_000_000);
assert.ok(!("error" in ok));
assert.equal(ok.delegateAddress, VALID_G);
assert.equal(ok.maxSingleStroops, BigInt(250_000_000));
assert.equal(ok.dailyLimitStroops, BigInt(1_000_000_000));
assert.equal(ok.expiresAt, 1_700_000_000 + 86_400);

// 2. Rejects daily < single
const badCap = parseDelegateArgs(`${VALID_G} 100 25 24`);
assert.ok("error" in badCap);

// 3. Rejects invalid G... address
const badAddr = parseDelegateArgs("NOT_A_KEY 10 50 12");
assert.ok("error" in badAddr);

// 4. Valid & invalid /revoke-delegate
const revokeOk = parseRevokeDelegateArgs(VALID_G);
assert.ok(!("error" in revokeOk));
assert.equal(revokeOk.delegateAddress, VALID_G);

const revokeBad = parseRevokeDelegateArgs("bad");
assert.ok("error" in revokeBad);

console.log("[test] lib/wallet/delegate-command.test.ts passed");
