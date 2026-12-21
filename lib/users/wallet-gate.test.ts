/**
 * Wallet readiness and freeze gating tests. Run with `pnpm test`.
 * Exits non-zero on any failure.
 */

import type { tellaUser, WalletStatus } from "@/lib/supabase/types";
import {
  gateSpend,
  gateWalletReady,
  isFrozen,
  walletGateRemediation,
  type WalletGate,
} from "./wallet-gate";

const ADDRESS = "GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ";

function user(overrides: Partial<tellaUser> = {}): tellaUser {
  return {
    wallet_status: "active",
    wallet_address: ADDRESS,
    frozen_at: null,
    ...overrides,
  } as tellaUser;
}

const frozen = { frozen_at: "2026-01-01T00:00:00Z" };

function refused(gate: WalletGate, reason: string): boolean {
  return !gate.ok && gate.reason === reason;
}

function allowed(gate: WalletGate): boolean {
  return gate.ok && gate.address === ADDRESS;
}

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  ["active wallet may spend", () => allowed(gateSpend(user()))],
  ["active wallet is ready for reads", () => allowed(gateWalletReady(user()))],
  [
    "pending activation blocks spend and reads",
    () =>
      // saveWalletKeys writes the address while still pending, before the
      // trustline exists, so an address alone must not open the gate.
      [ADDRESS, null].every((wallet_address) => {
        const u = user({ wallet_status: "pending", wallet_address });
        return (
          refused(gateSpend(u), "provisioning") &&
          refused(gateWalletReady(u), "provisioning")
        );
      }),
  ],
  [
    "unprovisioned and failed wallets are blocked",
    () =>
      (["none", "failed"] as WalletStatus[]).every((wallet_status) =>
        refused(gateSpend(user({ wallet_status })), "not_provisioned"),
      ),
  ],
  [
    "active without an address is blocked",
    () => refused(gateSpend(user({ wallet_address: null })), "not_provisioned"),
  ],
  ["frozen wallet cannot spend", () => refused(gateSpend(user(frozen)), "frozen")],
  ["frozen wallet can still be read and paid", () => allowed(gateWalletReady(user(frozen)))],
  [
    "freeze is reported ahead of pending activation",
    () => refused(gateSpend(user({ ...frozen, wallet_status: "pending" })), "frozen"),
  ],
  [
    "isFrozen follows frozen_at",
    () =>
      isFrozen(user(frozen)) &&
      !isFrozen(user()) &&
      !isFrozen(user({ frozen_at: undefined as unknown as null })),
  ],
  [
    "frozen remediation names the way out",
    () => walletGateRemediation("frozen", "Ada").includes("*unfreeze*"),
  ],
  [
    "pending remediation asks the user to wait and retry",
    () => /still being activated.*send again/.test(walletGateRemediation("provisioning", "Ada")),
  ],
  [
    "unprovisioned remediation triggers a setup retry",
    () => walletGateRemediation("not_provisioned", "Ada").includes("*balance*"),
  ],
  [
    "every remediation addresses the user by name",
    () =>
      (["frozen", "provisioning", "not_provisioned"] as const).every((reason) =>
        walletGateRemediation(reason, "Ada").includes("Ada"),
      ),
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  if (fn()) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`wallet-gate: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
