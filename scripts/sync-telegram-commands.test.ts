import assert from "node:assert/strict";
import {
  TELEGRAM_BOT_COMMANDS,
  validateTelegramCommands,
} from "@/lib/telegram/client";
import { buildCommandsPayload, runSync, type SyncDeps } from "./sync-telegram-commands";

const SECRET = "123456:TEST-token-must-never-be-printed";

function makeDeps(env: Record<string, string | undefined>, fail?: Error) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: unknown[] = [];
  const deps: SyncDeps = {
    env,
    log: (l) => out.push(l),
    error: (l) => err.push(l),
    setCommands: async (c) => {
      calls.push(c);
      if (fail) throw fail;
    },
  };
  return { deps, out, err, calls };
}

async function run() {
  // Required menu from the issue, in order.
  assert.deepEqual(
    TELEGRAM_BOT_COMMANDS.map((c) => c.command),
    ["start", "balance", "send", "receive", "muxed", "history", "pin", "freeze", "help"],
  );
  assert.doesNotThrow(() => validateTelegramCommands(TELEGRAM_BOT_COMMANDS));
  assert.equal(buildCommandsPayload().commands.length, 9);

  // Validation rejects bad entries.
  assert.throws(() => validateTelegramCommands([]), /between 1 and 100/);
  assert.throws(
    () => validateTelegramCommands([{ command: "Bad", description: "x" }]),
    /not a valid Telegram command/,
  );
  assert.throws(
    () => validateTelegramCommands([{ command: "ok", description: "" }]),
    /1-256/,
  );
  assert.throws(
    () =>
      validateTelegramCommands([
        { command: "a", description: "x" },
        { command: "a", description: "y" },
      ]),
    /Duplicate/,
  );

  // --dry-run: prints JSON, needs no token, makes no API call.
  {
    const t = makeDeps({});
    assert.equal(await runSync(["--dry-run"], t.deps), 0);
    assert.equal(t.calls.length, 0);
    const parsed = JSON.parse(t.out.join("\n"));
    assert.equal(parsed.commands.length, 9);
    assert.equal(parsed.commands[0].command, "start");
  }

  // Fails fast without a token, no API call.
  {
    const t = makeDeps({});
    assert.equal(await runSync([], t.deps), 1);
    assert.equal(t.calls.length, 0);
    assert.match(t.err.join("\n"), /Missing TELEGRAM_BOT_TOKEN/);
  }

  // Success path calls the API once with the full list; token never logged.
  {
    const t = makeDeps({ TELEGRAM_BOT_TOKEN: SECRET });
    assert.equal(await runSync([], t.deps), 0);
    assert.equal(t.calls.length, 1);
    assert.equal((t.calls[0] as unknown[]).length, 9);
    assert.ok(!t.out.join("\n").includes(SECRET));
  }

  // API failure returns non-zero and does not leak the token.
  {
    const t = makeDeps({ TELEGRAM_BOT_TOKEN: SECRET }, new Error("Telegram setMyCommands failed: Unauthorized"));
    assert.equal(await runSync([], t.deps), 1);
    assert.match(t.err.join("\n"), /Unauthorized/);
    assert.ok(!t.err.join("\n").includes(SECRET));
  }

  console.log("sync-telegram-commands tests passed");
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
