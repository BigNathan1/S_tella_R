/**
 * Idempotent sync of the @TellaStellarBot `/` command menu.
 *
 * Calls Telegram `setMyCommands` with TELEGRAM_BOT_COMMANDS from
 * lib/telegram/client.ts. Safe to re-run: Telegram replaces the whole list.
 *
 *   pnpm tsx --env-file=.env scripts/sync-telegram-commands.ts
 *   pnpm tsx scripts/sync-telegram-commands.ts --dry-run   # no token, no network
 *
 * TELEGRAM_BOT_TOKEN is read from the environment only and never printed.
 */
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  TELEGRAM_BOT_COMMANDS,
  setTelegramCommands,
  validateTelegramCommands,
  type TelegramBotCommand,
} from "@/lib/telegram/client";

export interface SyncDeps {
  env: Record<string, string | undefined>;
  log: (line: string) => void;
  error: (line: string) => void;
  setCommands: (commands: readonly TelegramBotCommand[]) => Promise<void>;
}

export function buildCommandsPayload(
  commands: readonly TelegramBotCommand[] = TELEGRAM_BOT_COMMANDS,
): { commands: readonly TelegramBotCommand[] } {
  validateTelegramCommands(commands);
  return { commands };
}

/** Returns the process exit code. */
export async function runSync(argv: string[], deps: SyncDeps): Promise<number> {
  const dryRun = argv.includes("--dry-run");

  let payload: { commands: readonly TelegramBotCommand[] };
  try {
    payload = buildCommandsPayload();
  } catch (err) {
    deps.error(err instanceof Error ? err.message : String(err));
    return 1;
  }

  if (dryRun) {
    deps.log(JSON.stringify(payload, null, 2));
    return 0;
  }

  if (!deps.env.TELEGRAM_BOT_TOKEN) {
    deps.error(
      "Missing TELEGRAM_BOT_TOKEN. Run with env loaded: pnpm tsx --env-file=.env scripts/sync-telegram-commands.ts (or pass --dry-run).",
    );
    return 1;
  }

  try {
    await deps.setCommands(payload.commands);
  } catch (err) {
    // Telegram errors carry only the API description, never the token.
    deps.error(err instanceof Error ? err.message : String(err));
    return 1;
  }

  deps.log(`Registered ${payload.commands.length} Telegram commands:`);
  for (const c of payload.commands) {
    deps.log(`  /${c.command.padEnd(10)} ${c.description}`);
  }
  return 0;
}

const isMainModule =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  runSync(process.argv.slice(2), {
    env: process.env,
    log: (l) => console.log(l),
    error: (l) => console.error(l),
    setCommands: setTelegramCommands,
  }).then((code) => process.exit(code));
}
