/**
 * Unit & CLI integration tests for `scripts/tella-cli.ts` (`decode` subcommand).
 *
 * Runner-free — executed by `pnpm test`. Exits non-zero on any failure.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { encodeMuxedContractAddress } from "@/lib/wallet/muxed-deposit";

const CLI_PATH = path.resolve(process.cwd(), "scripts/tella-cli.ts");
const TSX_CLI = path.resolve(
  path.dirname(createRequire(import.meta.url).resolve("tsx/package.json")),
  "dist/cli.mjs",
);

const TESTNET_ROUTER =
  "CCNCWOFBLTFJALKCOLFWH2QHHQL7XH7FOVXQ7HGDWCE4L7WKZRUN3ATO";
const MAINNET_POLICY =
  "CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5";
const SAMPLE_W_ADDRESS =
  "WCNCWOFBLTFJALKCOLFWH2QHHQL7XH7FOVXQ7HGDWCE4L7WKZRUN3Z5UBRMQCSW4BL5CE";

interface CliResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): CliResult {
  try {
    const stdout = execFileSync(process.execPath, [TSX_CLI, CLI_PATH, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      status: typeof e.status === "number" ? e.status : 1,
      stdout: typeof e.stdout === "string" ? e.stdout : "",
      stderr: typeof e.stderr === "string" ? e.stderr : "",
    };
  }
}

type TestCase = [string, () => void];

const TESTS: TestCase[] = [
  [
    "decodes a valid 69-char W... address in human-readable format",
    () => {
      const res = runCli(["decode", SAMPLE_W_ADDRESS]);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, new RegExp(TESTNET_ROUTER));
      assert.match(res.stdout, /Muxed ID \(u64\)\s*:\s*\d+/);
      assert.match(
        res.stdout,
        new RegExp(
          `https://stellar\\.expert/explorer/testnet/contract/${TESTNET_ROUTER}`,
        ),
      );
    },
  ],
  [
    "decodes a valid W... address with --json flag (after and before address)",
    () => {
      for (const argv of [
        ["decode", SAMPLE_W_ADDRESS, "--json"],
        ["decode", "--json", SAMPLE_W_ADDRESS],
      ]) {
        const res = runCli(argv);
        assert.equal(res.status, 0, res.stderr);
        const parsed = JSON.parse(res.stdout) as {
          standard: string;
          network: string;
          muxedAddress: string;
          routerContractId: string;
          muxedId: string;
          stellarExpertUrl: string;
        };
        assert.equal(parsed.muxedAddress, SAMPLE_W_ADDRESS);
        assert.equal(parsed.routerContractId, TESTNET_ROUTER);
        assert.equal(parsed.network, "TESTNET");
        assert.match(parsed.muxedId, /^\d+$/);
        assert.equal(
          parsed.stellarExpertUrl,
          `https://stellar.expert/explorer/testnet/contract/${TESTNET_ROUTER}`,
        );
      }
    },
  ],
  [
    "auto-detects PUBLIC network for mainnet manifest contract and honors --network override",
    () => {
      const mainnetW = encodeMuxedContractAddress(
        MAINNET_POLICY,
        BigInt("9876543210"),
      );
      const autoRes = runCli(["decode", mainnetW, "--json"]);
      assert.equal(autoRes.status, 0, autoRes.stderr);
      const autoJson = JSON.parse(autoRes.stdout) as {
        network: string;
        routerContractId: string;
        muxedId: string;
        stellarExpertUrl: string;
      };
      assert.equal(autoJson.network, "PUBLIC");
      assert.equal(autoJson.routerContractId, MAINNET_POLICY);
      assert.equal(autoJson.muxedId, "9876543210");
      assert.equal(
        autoJson.stellarExpertUrl,
        `https://stellar.expert/explorer/public/contract/${MAINNET_POLICY}`,
      );

      const overrideRes = runCli([
        "decode",
        SAMPLE_W_ADDRESS,
        "--network",
        "mainnet",
        "--json",
      ]);
      assert.equal(overrideRes.status, 0, overrideRes.stderr);
      const overrideJson = JSON.parse(overrideRes.stdout) as {
        network: string;
        stellarExpertUrl: string;
      };
      assert.equal(overrideJson.network, "PUBLIC");
      assert.equal(
        overrideJson.stellarExpertUrl,
        `https://stellar.expert/explorer/public/contract/${TESTNET_ROUTER}`,
      );
    },
  ],
  [
    "exits with code 1 and clear error on corrupted checksum",
    () => {
      const last = SAMPLE_W_ADDRESS[SAMPLE_W_ADDRESS.length - 1];
      const tampered =
        SAMPLE_W_ADDRESS.slice(0, -1) + (last === "A" ? "B" : "A");
      const res = runCli(["decode", tampered]);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /checksum/i);
    },
  ],
  [
    "exits with code 1 and clear error on non-W... input",
    () => {
      for (const bad of [
        TESTNET_ROUTER,
        "GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ",
        "not-a-stellar-address",
      ]) {
        const res = runCli(["decode", bad]);
        assert.equal(res.status, 1);
        assert.match(res.stderr, /expected a CAP-0084 "W\.\.\." address/i);
      }
    },
  ],
  [
    "exits with code 1 and clear error on wrong length or invalid Base32",
    () => {
      const shortRes = runCli(["decode", "WSHORT"]);
      assert.equal(shortRes.status, 1);
      assert.match(shortRes.stderr, /expected 69 characters/i);

      const badChars = "W" + "0".repeat(68);
      const badCharRes = runCli(["decode", badChars]);
      assert.equal(badCharRes.status, 1);
      assert.match(badCharRes.stderr, /Invalid Base32/i);
    },
  ],
  [
    "exits with code 1 and usage message when address argument is missing",
    () => {
      const res = runCli(["decode"]);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /Usage: pnpm tella decode/i);
    },
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of TESTS) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    failures.push(
      `  FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

console.log(`scripts/tella-cli: ${passed}/${TESTS.length} passed`);
if (failures.length > 0) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
