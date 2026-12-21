import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import pkg from "@/package.json";
import {
  buildUserMuxedDeposit,
  isValidMuxedContractAddress,
} from "@/lib/wallet/muxed-deposit";
import {
  formatHelp,
  getCliVersion,
  getFlag,
  getInvokedAs,
  getManifest,
  getRpcUrl,
  resolveNetwork,
  runCli,
  type CliIo,
} from "./tella-cli";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function captureIo(): { io: CliIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      log: (line) => out.push(line),
      error: (line) => err.push(line),
    },
    out,
    err,
  };
}

let passed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

async function run() {
  await test("package.json exposes executable stellar-tella bin entrypoint", () => {
    const binEntry = (pkg as { bin?: Record<string, string> }).bin?.[
      "stellar-tella"
    ];
    assert.ok(binEntry, "package.json must define bin['stellar-tella']");
    const binPath = resolve(REPO_ROOT, binEntry);
    accessSync(binPath, constants.R_OK | constants.X_OK);
    const content = readFileSync(binPath, "utf8");
    assert.ok(
      /^#!\/usr\/bin\/env node\r?\n/.test(content),
      "bin entrypoint must start with #!/usr/bin/env node",
    );
  });

  await test("getFlag parses space-separated and equals-separated flags", () => {
    assert.equal(getFlag(["--user", "@alice"], "--user"), "@alice");
    assert.equal(getFlag(["--user=@alice"], "--user"), "@alice");
    assert.equal(getFlag(["-u", "@bob"], "-u"), "@bob");
    assert.equal(getFlag(["--user"], "--user"), null);
    assert.equal(getFlag(["--user", "--network", "mainnet"], "--user"), null);
    assert.equal(getFlag(["--user="], "--user"), null);
    assert.equal(getFlag([], "--user"), null);
  });

  await test("resolveNetwork handles flags, aliases, env fallback, and invalid values", () => {
    assert.equal(resolveNetwork([], {}), "TESTNET");
    assert.equal(resolveNetwork([], { STELLAR_NETWORK: "PUBLIC" }), "PUBLIC");
    assert.equal(resolveNetwork(["--network", "mainnet"], {}), "PUBLIC");
    assert.equal(resolveNetwork(["--network=public"], {}), "PUBLIC");
    assert.equal(
      resolveNetwork(["--network", "testnet"], { STELLAR_NETWORK: "PUBLIC" }),
      "TESTNET",
    );
    assert.throws(
      () => resolveNetwork(["--network", "futurenet"], {}),
      /Invalid --network value/,
    );
  });

  await test("getRpcUrl and getManifest resolve defaults and env overrides", () => {
    assert.equal(getRpcUrl("PUBLIC", {}), "https://mainnet.sorobanrpc.com");
    assert.equal(
      getRpcUrl("PUBLIC", { STELLAR_RPC_URL: "https://rpc.example.com" }),
      "https://rpc.example.com",
    );
    assert.equal(
      getRpcUrl("TESTNET", {}),
      "https://soroban-testnet.stellar.org",
    );
    assert.equal(
      getRpcUrl("TESTNET", {
        STELLAR_TESTNET_RPC_URL: "https://testnet.example.com",
      }),
      "https://testnet.example.com",
    );
    assert.equal(getManifest("TESTNET").network, "TESTNET");
    assert.equal(getManifest("PUBLIC").network, "PUBLIC");
  });

  await test("runCli handles help, version, and unknown commands", async () => {
    for (const args of [[], ["--help"], ["-h"], ["help"]]) {
      const cap = captureIo();
      const code = await runCli(args, cap.io, {
        TELLA_CLI_INVOKED_AS: "stellar tella",
      });
      assert.equal(code, 0);
      assert.ok(cap.out.join("\n").includes("stellar tella <command>"));
    }

    for (const flag of ["--version", "-V", "-v"]) {
      const cap = captureIo();
      const code = await runCli([flag], cap.io, {});
      assert.equal(code, 0);
      assert.equal(cap.out[0], `stellar-tella ${getCliVersion()}`);
    }

    const unknownCap = captureIo();
    const unknownCode = await runCli(["nonexistent"], unknownCap.io, {});
    assert.equal(unknownCode, 1);
    assert.ok(unknownCap.out.join("\n").includes(formatHelp(getInvokedAs({}))));
  });

  await test("runCli supports subcommand --help and help <subcommand>", async () => {
    for (const cmd of ["status", "muxed", "policy", "send"]) {
      const cap1 = captureIo();
      assert.equal(await runCli([cmd, "--help"], cap1.io, {}), 0);
      assert.ok(cap1.out.join("\n").includes(`Usage: pnpm tella ${cmd}`));

      const cap2 = captureIo();
      assert.equal(await runCli(["help", cmd], cap2.io, {}), 0);
      assert.ok(cap2.out.join("\n").includes(`Usage: pnpm tella ${cmd}`));
    }
  });

  await test("runCli muxed derives deterministic CAP-0084 W... address and validates args", async () => {
    const cap = captureIo();
    const code = await runCli(
      ["muxed", "--user=@alice", "--network=testnet"],
      cap.io,
      {},
    );
    assert.equal(code, 0);
    const parsed = JSON.parse(cap.out.join("\n"));
    assert.equal(parsed.network, "TESTNET");
    assert.equal(parsed.userIdentifier, "@alice");
    assert.equal(parsed.zeroReserve, true);
    assert.equal(isValidMuxedContractAddress(parsed.muxedDepositAddress), true);

    const shortFlag = captureIo();
    assert.equal(await runCli(["muxed", "-u", "@alice"], shortFlag.io, {}), 0);
    assert.equal(
      JSON.parse(shortFlag.out.join("\n")).muxedDepositAddress,
      parsed.muxedDepositAddress,
    );

    await assert.rejects(
      () => runCli(["muxed"], captureIo().io, {}),
      /Usage:.*muxed --user/,
    );
  });

  await test("runCli send handles @handle, G..., W..., and rejects invalid amounts", async () => {
    // 1. @handle -> muxed_deposit_router
    const handleCap = captureIo();
    assert.equal(
      await runCli(
        ["send", "--to", "@alice", "--usdc", "5.25", "--dry-run"],
        handleCap.io,
        {},
      ),
      0,
    );
    const handleRes = JSON.parse(handleCap.out.join("\n"));
    assert.equal(handleRes.dryRun, true);
    assert.equal(handleRes.mode, "muxed_deposit_router");
    assert.equal(handleRes.method, "deposit");
    assert.equal(handleRes.amountStroops, "52500000");
    assert.equal(isValidMuxedContractAddress(handleRes.resolvedTarget), true);

    // 2. G... -> policy_send_or_hold
    const recipient = Keypair.random().publicKey();
    const gCap = captureIo();
    assert.equal(
      await runCli(["send", "--to", recipient, "--usdc", "10"], gCap.io, {}),
      0,
    );
    const gRes = JSON.parse(gCap.out.join("\n"));
    assert.equal(gRes.mode, "policy_send_or_hold");
    assert.equal(gRes.method, "send_or_hold");
    assert.equal(gRes.resolvedTarget, recipient);
    assert.equal(gRes.muxedMeta, null);
    assert.equal(gRes.dryRun, true);

    // 3. W... -> muxed_deposit_router preserving decoded muxedMeta
    const manifest = getManifest("TESTNET");
    const routerId = manifest.depositRouterContractId || manifest.contractId;
    const derived = buildUserMuxedDeposit("@bob", routerId);
    const wCap = captureIo();
    assert.equal(
      await runCli(
        ["send", "--to", derived.muxedAddress, "--usdc", "1", "--dry-run"],
        wCap.io,
        { TELLA_CLI_SECRET: "S_DUMMY_NOT_USED_IN_DRY_RUN" },
      ),
      0,
    );
    const wRes = JSON.parse(wCap.out.join("\n"));
    assert.equal(wRes.dryRun, true);
    assert.equal(wRes.mode, "muxed_deposit_router");
    assert.equal(wRes.resolvedTarget, derived.muxedAddress);
    assert.equal(wRes.muxedMeta.muxedId, derived.muxedId);
    assert.equal(wRes.muxedMeta.routerContractId, routerId);

    // 4. Error cases
    await assert.rejects(
      () => runCli(["send", "--to", "@alice"], captureIo().io, {}),
      /Usage:.*send --to/,
    );
    await assert.rejects(
      () =>
        runCli(["send", "--to", "@alice", "--usdc", "0"], captureIo().io, {}),
      /greater than zero/,
    );
    await assert.rejects(
      () =>
        runCli(
          ["send", "--to", "@alice", "--usdc", "not-a-number"],
          captureIo().io,
          {},
        ),
      /Invalid USDC amount/,
    );
  });

  await test("runCli policy rejects missing or invalid --owner", async () => {
    await assert.rejects(
      () => runCli(["policy"], captureIo().io, {}),
      /Usage:.*policy --owner/,
    );
    await assert.rejects(
      () => runCli(["policy", "--owner", "NOT_A_G_KEY"], captureIo().io, {}),
      /Usage:.*policy --owner/,
    );
  });

  await test("bin/stellar-tella.mjs runs cleanly via symlink from an external working directory", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "stellar-tella-test-"));
    try {
      const binTarget = resolve(REPO_ROOT, "bin", "stellar-tella.mjs");
      let cmd = join(tempDir, "stellar-tella");
      let baseArgs: string[] = [];
      if (process.platform === "win32") {
        cmd = process.execPath;
        baseArgs = [binTarget];
      } else {
        symlinkSync(binTarget, cmd);
      }

      const versionRes = spawnSync(cmd, [...baseArgs, "--version"], {
        cwd: tempDir,
        encoding: "utf8",
      });
      assert.equal(versionRes.status, 0, versionRes.stderr);
      assert.equal(
        versionRes.stdout.trim(),
        `stellar-tella ${getCliVersion()}`,
      );

      const helpRes = spawnSync(cmd, [...baseArgs, "--help"], {
        cwd: tempDir,
        encoding: "utf8",
      });
      assert.equal(helpRes.status, 0, helpRes.stderr);
      assert.ok(helpRes.stdout.includes("stellar tella <command>"));

      const muxedRes = spawnSync(
        cmd,
        [...baseArgs, "muxed", "--user", "@alice", "--network", "testnet"],
        {
          cwd: tempDir,
          encoding: "utf8",
        },
      );
      assert.equal(muxedRes.status, 0, muxedRes.stderr);
      const parsed = JSON.parse(muxedRes.stdout);
      assert.equal(
        isValidMuxedContractAddress(parsed.muxedDepositAddress),
        true,
      );

      const badCmdRes = spawnSync(cmd, [...baseArgs, "unknown-subcommand"], {
        cwd: tempDir,
        encoding: "utf8",
      });
      assert.equal(badCmdRes.status, 1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  console.log(`tella-cli: ${passed}/${passed} passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
