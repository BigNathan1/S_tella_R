/**
 * /admin network + contract card tests (no network I/O).
 * Run with `pnpm test`. Exits non-zero on any failure.
 */

import { Address, xdr } from "@stellar/stellar-sdk";
import testnetManifest from "@/.deployments/testnet.json";
import mainnetManifest from "@/.deployments/mainnet.json";
import {
  approxTtlDays,
  buildContractCards,
  explorerContractUrl,
  liveErrorReason,
  liveStateFromEntry,
  ttlLedgers,
} from "./contract-status";

const POLICY = "CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L";
const ROUTER = "CCNCWOFBLTFJALKCOLFWH2QHHQL7XH7FOVXQ7HGDWCE4L7WKZRUN3ATO";
const OTHER = "CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5";

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  [
    "testnet: Testnet MVP badge, manifest protocol, both contracts deployed with hashes",
    () => {
      const s = buildContractCards({
        network: "TESTNET",
        manifest: testnetManifest,
        policyContractId: testnetManifest.contractId,
        routerContractId: testnetManifest.depositRouterContractId,
      });
      const [policy, router] = s.contracts;
      return (
        s.label === "Testnet MVP" &&
        s.protocol === testnetManifest.protocol &&
        policy.name === "tella-policy" &&
        policy.status === "deployed" &&
        policy.wasmHash === testnetManifest.wasmHash &&
        policy.explorerUrl ===
          `https://stellar.expert/explorer/testnet/contract/${testnetManifest.contractId}` &&
        router.name === "tella-deposit-router" &&
        router.status === "deployed" &&
        router.wasmHash === testnetManifest.depositRouterWasmHash
      );
    },
  ],
  [
    "mainnet: Mainnet badge, public explorer, router pending_deploy with no link or hash",
    () => {
      const s = buildContractCards({
        network: "PUBLIC",
        manifest: mainnetManifest,
        policyContractId: mainnetManifest.contractId,
        routerContractId: null,
      });
      const [policy, router] = s.contracts;
      return (
        s.label === "Mainnet" &&
        policy.explorerUrl?.startsWith("https://stellar.expert/explorer/public/contract/") === true &&
        policy.wasmHash === mainnetManifest.wasmHash &&
        router.status === "pending_deploy" &&
        router.contractId === null &&
        router.explorerUrl === null &&
        router.wasmHash === null
      );
    },
  ],
  [
    "empty contractId is pending_deploy, never a placeholder",
    () => {
      const s = buildContractCards({
        network: "TESTNET",
        manifest: { contractId: "", protocol: 30, wasmHash: "abc" },
        policyContractId: "  ",
        routerContractId: null,
      });
      return s.contracts.every(
        (c) => c.status === "pending_deploy" && c.contractId === null && c.wasmHash === null,
      );
    },
  ],
  [
    "env override to a different contract drops the manifest hash",
    () => {
      const s = buildContractCards({
        network: "TESTNET",
        manifest: { contractId: POLICY, wasmHash: "aa", depositRouterContractId: ROUTER, depositRouterWasmHash: "bb" },
        policyContractId: OTHER,
        routerContractId: ROUTER,
      });
      return s.contracts[0].contractId === OTHER && s.contracts[0].wasmHash === null && s.contracts[1].wasmHash === "bb";
    },
  ],
  [
    "missing protocol in a manifest is null, not guessed",
    () =>
      buildContractCards({
        network: "TESTNET",
        manifest: {},
        policyContractId: null,
        routerContractId: null,
      }).protocol === null,
  ],
  [
    "explorer URL per network",
    () =>
      explorerContractUrl("PUBLIC", POLICY) ===
        `https://stellar.expert/explorer/public/contract/${POLICY}` &&
      explorerContractUrl("TESTNET", POLICY) ===
        `https://stellar.expert/explorer/testnet/contract/${POLICY}`,
  ],
  [
    "TTL never negative; approximate days at ~5s ledgers",
    () =>
      ttlLedgers(100, 150) === 0 &&
      ttlLedgers(17_380, 100) === 17_280 &&
      approxTtlDays(17_280) === 1 &&
      approxTtlDays(0) === 0,
  ],
  [
    "reads TTL and the executed WASM hash from a contract instance entry",
    () => {
      const hash = "1dfaece8b717458be0721e21158fdcdf5bace45055a40ab4438f5bd52ad0d205";
      const entry = (executable: xdr.ContractExecutable) =>
        xdr.LedgerEntryData.contractData(
          new xdr.ContractDataEntry({
            ext: xdr.ExtensionPoint.v0(),
            contract: new Address(ROUTER).toScAddress(),
            key: xdr.ScVal.scvLedgerKeyContractInstance(),
            durability: xdr.ContractDataDurability.persistent,
            val: xdr.ScVal.scvContractInstance(
              new xdr.ScContractInstance({ executable, storage: null }),
            ),
          }),
        );
      const wasm = liveStateFromEntry(
        entry(xdr.ContractExecutable.contractExecutableWasm(hash)),
        2_000,
        1_500,
      );
      const sac = liveStateFromEntry(
        entry(xdr.ContractExecutable.contractExecutableStellarAsset()),
        1_000,
        1_500,
      );
      return (
        wasm.onChainWasmHash === hash &&
        wasm.ttlLedgers === 500 &&
        wasm.liveUntilLedger === 2_000 &&
        wasm.latestLedger === 1_500 &&
        sac.onChainWasmHash === null &&
        sac.ttlLedgers === 0
      );
    },
  ],
  [
    "live errors are reduced to fixed reasons (no RPC URL leaks)",
    () =>
      liveErrorReason(new Error("Missing STELLAR_RPC_URL environment variable for Stellar Mainnet")) ===
        "STELLAR_RPC_URL is not set" &&
      liveErrorReason(new Error("timed out after 4000ms")) === "RPC timed out" &&
      liveErrorReason(new Error("fetch failed https://rpc.example/?apikey=secret123")) ===
        "RPC lookup failed",
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  let ok = false;
  try {
    ok = fn();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`admin contract-status: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
