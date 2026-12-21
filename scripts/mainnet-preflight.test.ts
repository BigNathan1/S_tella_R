import assert from "node:assert/strict";
import { Address, Keypair, xdr } from "@stellar/stellar-sdk";
import type { DeploymentManifest } from "@/lib/wallet/policy-contract";
import {
  MIN_ARCHIVAL_RETENTION_LEDGERS,
  MIN_INSTANCE_TTL_LEDGERS,
  OFFICIAL_MAINNET_USDC_ISSUER,
  OFFICIAL_MAINNET_USDC_SAC,
  extractWasmHashFromContractData,
  formatPreflightReport,
  runPreflight,
  sanitizeDetail,
  type PreflightRpcClient,
} from "./mainnet-preflight";

const SAMPLE_WASM_HASH =
  "dee05105aff34198a4d7307685eb79cfccf2dcba7648e5505af632653ee6e20a";
const SAMPLE_CONTRACT_ID =
  "CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5";
const FAKE_SPONSOR_SECRET = Keypair.random().secret();
const FAKE_SUPABASE_KEY = `sb_${"secret"}_super_sensitive_service_role_key_999`;
const FAKE_MASTER_KEY = "bWFzdGVyX2tleV9zZWNyZXRfMzJfYnl0ZXNfZm9yX3Rlc3Q=";
const FAKE_WORKER_SECRET = "worker_secret_token_do_not_print_12345";
const FAKE_CRON_SECRET = "cron_secret_token_do_not_print_67890";
const FAKE_FLY_TOKEN = `FlyV1 ${"fm2"}_super_secret_fly_machine_token_abc`;

function baseManifest(
  overrides: Partial<DeploymentManifest> = {},
): DeploymentManifest {
  return {
    network: "PUBLIC",
    protocol: 30,
    contractName: "tella-policy",
    contractId: SAMPLE_CONTRACT_ID,
    usdcSacId: OFFICIAL_MAINNET_USDC_SAC,
    wasmHash: SAMPLE_WASM_HASH,
    admin: "GCO56Q2P4BQVOKG7K2FNDQBSEQBMWVP4652SDBQHBEYACHTHPYBHOZQQ",
    status: "deployed",
    deployedAt: "2026-12-04T00:07:52Z",
    deployTxHash: "b5dd323a0d571244af75053d64801638424522e3c610d60f76a835cc7742f2d2",
    ...overrides,
  };
}

function baseEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    STELLAR_NETWORK: "PUBLIC",
    NEXT_PUBLIC_STELLAR_NETWORK: "PUBLIC",
    STELLAR_USDC_ISSUER: OFFICIAL_MAINNET_USDC_ISSUER,
    APP_BASE_URL: "https://s-tella-r.vercel.app",
    STELLAR_RPC_URL: "https://mainnet.stellar.validationcloud.io/v1/abc",
    STELLAR_SPONSOR_SECRET_KEY: FAKE_SPONSOR_SECRET,
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: FAKE_SUPABASE_KEY,
    STELLAR_WALLET_MASTER_KEY_V1: FAKE_MASTER_KEY,
    STELLAR_STREAM_WORKER_SECRET: FAKE_WORKER_SECRET,
    CRON_SECRET: FAKE_CRON_SECRET,
    ADMIN_GOOGLE_SUBS: "1234567890",
    FLY_API_TOKEN: FAKE_FLY_TOKEN,
    ...overrides,
  };
}

function healthyRpc(
  overrides: Partial<PreflightRpcClient> = {},
): PreflightRpcClient {
  const latestLedger = 60_000_000;
  return {
    async getHealth() {
      return {
        status: "healthy",
        latestLedger,
        oldestLedger: latestLedger - 120_960,
        ledgerRetentionWindow: 120_960,
      };
    },
    async getVersionInfo() {
      return {
        protocolVersion: 30,
        captiveCoreVersion: "v30.0.0",
      };
    },
    async getContractInstance() {
      return {
        liveUntilLedgerSeq: latestLedger + MIN_INSTANCE_TTL_LEDGERS + 100_000,
        lastModifiedLedgerSeq: latestLedger - 100,
        wasmHash: SAMPLE_WASM_HASH,
      };
    },
    ...overrides,
  };
}

function mockFetchJson(status: number, body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
}

async function main() {
  // 1. Happy path: all checks pass and zero secrets appear in report
  {
    const results = await runPreflight({
      env: baseEnv(),
      manifest: baseManifest(),
      postDeploy: true,
      createRpcClient: () => healthyRpc(),
      fetchImpl: mockFetchJson(200, [{ id: "m1", state: "started", region: "iad" }]),
    });

    const failed = results.filter((r) => !r.ok);
    assert.equal(failed.length, 0, `expected all checks to pass, failed: ${JSON.stringify(failed)}`);

    const report = formatPreflightReport(results);
    for (const secret of [
      FAKE_SPONSOR_SECRET,
      FAKE_SUPABASE_KEY,
      FAKE_MASTER_KEY,
      FAKE_WORKER_SECRET,
      FAKE_CRON_SECRET,
      FAKE_FLY_TOKEN,
    ]) {
      assert.equal(
        report.includes(secret),
        false,
        "preflight report must never contain any secret value",
      );
    }
  }

  // 2. Protocol < 30 fails with actionable remediation
  {
    const results = await runPreflight({
      env: baseEnv(),
      manifest: baseManifest(),
      postDeploy: true,
      createRpcClient: () =>
        healthyRpc({
          async getVersionInfo() {
            return { protocolVersion: 27, captiveCoreVersion: "v27.1.0" };
          },
        }),
      fetchImpl: mockFetchJson(200, [{ id: "m1", state: "started" }]),
    });

    const protoCheck = results.find((r) => r.name === "STELLAR_RPC_URL (Protocol 30+)");
    assert.ok(protoCheck);
    assert.equal(protoCheck.ok, false);
    assert.ok(protoCheck.remediation?.includes("Protocol 30+"));
  }

  // 3. Archival retention below minimum fails with remediation
  {
    const results = await runPreflight({
      env: baseEnv(),
      manifest: baseManifest(),
      postDeploy: true,
      createRpcClient: () =>
        healthyRpc({
          async getHealth() {
            return {
              status: "healthy",
              latestLedger: 60_000_000,
              oldestLedger: 59_999_000,
              ledgerRetentionWindow: MIN_ARCHIVAL_RETENTION_LEDGERS - 1,
            };
          },
        }),
      fetchImpl: mockFetchJson(200, [{ id: "m1", state: "started" }]),
    });

    const retentionCheck = results.find(
      (r) => r.name === "STELLAR_RPC_URL (archival retention)",
    );
    assert.ok(retentionCheck);
    assert.equal(retentionCheck.ok, false);
    assert.ok(retentionCheck.remediation?.includes("archival retention"));
  }

  // 4. tella-policy instance TTL <= 30 days (boundary check) fails with extend command
  {
    const latestLedger = 60_000_000;
    const results = await runPreflight({
      env: baseEnv(),
      manifest: baseManifest(),
      postDeploy: true,
      createRpcClient: () =>
        healthyRpc({
          async getContractInstance() {
            return {
              liveUntilLedgerSeq: latestLedger + MIN_INSTANCE_TTL_LEDGERS,
              wasmHash: SAMPLE_WASM_HASH,
            };
          },
        }),
      fetchImpl: mockFetchJson(200, [{ id: "m1", state: "started" }]),
    });

    const ttlCheck = results.find((r) => r.name === "tella-policy instance TTL (> 30d)");
    assert.ok(ttlCheck);
    assert.equal(ttlCheck.ok, false);
    assert.ok(ttlCheck.remediation?.includes("stellar contract extend"));
  }

  // 5. SEP-55 WASM hash mismatch fails with remediation
  {
    const results = await runPreflight({
      env: baseEnv(),
      manifest: baseManifest(),
      postDeploy: true,
      createRpcClient: () =>
        healthyRpc({
          async getContractInstance() {
            return {
              liveUntilLedgerSeq: 60_000_000 + MIN_INSTANCE_TTL_LEDGERS + 50_000,
              wasmHash: "0".repeat(64),
            };
          },
        }),
      fetchImpl: mockFetchJson(200, [{ id: "m1", state: "started" }]),
    });

    const hashCheck = results.find((r) => r.name === "tella-policy SEP-55 WASM hash");
    assert.ok(hashCheck);
    assert.equal(hashCheck.ok, false);
    assert.ok(hashCheck.remediation?.includes("SEP-55"));
  }

  // 6. Fly worker health: stopped machines fail; fallback cursor endpoint passes
  {
    const failedFly = await runPreflight({
      env: baseEnv(),
      manifest: baseManifest(),
      postDeploy: true,
      createRpcClient: () => healthyRpc(),
      fetchImpl: mockFetchJson(200, [{ id: "m1", state: "stopped" }]),
    });
    const flyCheck = failedFly.find((r) => r.name === "Fly.io worker health");
    assert.ok(flyCheck);
    assert.equal(flyCheck.ok, false);
    assert.ok(flyCheck.remediation?.includes("fly deploy"));

    const fallbackResults = await runPreflight({
      env: baseEnv({ FLY_API_TOKEN: undefined }),
      manifest: baseManifest(),
      postDeploy: true,
      createRpcClient: () => healthyRpc(),
      fetchImpl: mockFetchJson(200, { cursor: "256412345678901248" }),
    });
    const fallbackCheck = fallbackResults.find(
      (r) => r.name === "Fly.io worker health",
    );
    assert.ok(fallbackCheck);
    assert.equal(fallbackCheck.ok, true);
  }

  // 7. Secret redaction on error messages containing secrets & query strings
  {
    const env = baseEnv();
    const leakyError = `RPC failed for https://rpc.example.com/v1?api_key=xyz123 with sponsor=${FAKE_SPONSOR_SECRET} supa=${FAKE_SUPABASE_KEY} fly=${FAKE_FLY_TOKEN}`;
    const sanitized = sanitizeDetail(leakyError, env);
    assert.equal(sanitized.includes(FAKE_SPONSOR_SECRET), false);
    assert.equal(sanitized.includes(FAKE_SUPABASE_KEY), false);
    assert.equal(sanitized.includes(FAKE_FLY_TOKEN), false);
    assert.equal(sanitized.includes("xyz123"), false);

    const results = await runPreflight({
      env,
      manifest: baseManifest(),
      postDeploy: false,
      createRpcClient: () =>
        healthyRpc({
          async getHealth() {
            throw new Error(leakyError);
          },
        }),
      fetchImpl: mockFetchJson(200, [{ id: "m1", state: "started" }]),
    });
    const report = formatPreflightReport(results);
    assert.equal(report.includes(FAKE_SPONSOR_SECRET), false);
    assert.equal(report.includes(FAKE_SUPABASE_KEY), false);
    assert.equal(report.includes(FAKE_FLY_TOKEN), false);
    assert.equal(report.includes("xyz123"), false);
  }

  // 8. extractWasmHashFromContractData decodes real Soroban XDR contract instance
  {
    const wasmBytes = Buffer.from(SAMPLE_WASM_HASH, "hex");
    const instanceVal = xdr.ScVal.scvContractInstance(
      new xdr.ScContractInstance({
        executable: xdr.ContractExecutable.contractExecutableWasm(wasmBytes),
        storage: null,
      }),
    );
    const ledgerEntryData = xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.v0(),
        contract: new Address(SAMPLE_CONTRACT_ID).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
        val: instanceVal,
      }),
    );

    const extracted = extractWasmHashFromContractData(ledgerEntryData);
    assert.equal(extracted, SAMPLE_WASM_HASH);
  }

  console.log("[test] mainnet-preflight checks passed");
}

main().catch((err) => {
  console.error("[test] mainnet-preflight FAILED:", err);
  process.exit(1);
});
