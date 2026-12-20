#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = realpathSync(fileURLToPath(import.meta.url));
const repoRoot = resolve(dirname(scriptPath), "..");
const entryScript = resolve(repoRoot, "scripts", "tella-cli.ts");
const tsconfigPath = resolve(repoRoot, "tsconfig.json");

const require = createRequire(scriptPath);
let tsxCli;
try {
  const tsxPkgPath = require.resolve("tsx/package.json");
  tsxCli = resolve(dirname(tsxPkgPath), "dist", "cli.mjs");
} catch (err) {
  console.error(
    "[stellar-tella] Missing dependency 'tsx'. Run `pnpm install` in the repository root.",
    err instanceof Error ? err.message : String(err),
  );
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  [tsxCli, "--tsconfig", tsconfigPath, entryScript, ...process.argv.slice(2)],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      TELLA_CLI_INVOKED_AS: process.env.TELLA_CLI_INVOKED_AS || "stellar tella",
    },
  },
);

if (result.error) {
  console.error(
    "[stellar-tella] Failed to launch CLI:",
    result.error.message,
  );
  process.exit(1);
}

if (result.signal) {
  process.kill(process.pid, result.signal);
}

process.exit(result.status ?? 1);
