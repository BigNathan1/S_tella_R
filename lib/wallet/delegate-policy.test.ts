/**
 * CAP-71 delegate preview tests. Run with `pnpm test`. Exits non-zero on failure.
 */

import { Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  buildDelegatePreview,
  parseAllowlist,
  MAX_ALLOWED_RECIPIENTS,
  type DelegateField,
  type DelegateForm,
} from "./delegate-policy";

const CONTRACT = "CCLQQY5T4EL4X63EBIYVU72Q4XW2WDNZGCVIUQW6PKPSNHDMU6YLGW4L";
const NOW = 1_800_000_000;
const address = () => Keypair.random().publicKey();

const FORM: DelegateForm = {
  owner: address(),
  delegate: address(),
  maxSingle: "5",
  dailyLimit: "20.5",
  expiresAt: NOW + 3600,
  allowlist: "",
};

const build = (overrides: Partial<DelegateForm> = {}) =>
  buildDelegatePreview({ ...FORM, ...overrides }, CONTRACT, NOW);

function rejects(field: DelegateField, overrides: Partial<DelegateForm>): boolean {
  const out = build(overrides);
  return !out.ok && Object.keys(out.errors).join() === field;
}

const recipients = (n: number) => Array.from({ length: n }, address).join("\n");

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  [
    "encodes arguments in contract order with round-tripping values",
    () => {
      const recipient = address();
      const out = build({ allowlist: recipient });
      if (!out.ok) return false;
      const native = out.args.map((a) => scValToNative(xdr.ScVal.fromXDR(a.xdr, "base64")));
      return (
        out.args.map((a) => a.name).join() ===
          "owner,delegate,max_single,daily_limit,expires_at,allowed_recipients" &&
        native[0] === FORM.owner &&
        native[1] === FORM.delegate &&
        native[2] === BigInt(50_000_000) &&
        native[3] === BigInt(205_000_000) &&
        native[4] === BigInt(NOW + 3600) &&
        native[5].join() === recipient
      );
    },
  ],
  [
    "operation invokes authorize_delegate on the contract",
    () => {
      const out = build();
      if (!out.ok) return false;
      const op = xdr.Operation.fromXDR(out.operationXdr, "base64");
      const json = JSON.parse(JSON.stringify(op.toJSON()));
      const call = json.body.invoke_host_function.host_function.invoke_contract;
      return (
        call.contract_address === CONTRACT &&
        call.function_name === "authorize_delegate" &&
        call.args.length === 6
      );
    },
  ],
  ["expiry 0 means no expiry", () => build({ expiresAt: 0 }).ok],
  ["rejects a past expiry", () => rejects("expiresAt", { expiresAt: NOW })],
  ["rejects an unparseable expiry", () => rejects("expiresAt", { expiresAt: NaN })],
  ["rejects a bad owner", () => rejects("owner", { owner: "G123" })],
  ["rejects a contract address as delegate", () => rejects("delegate", { delegate: CONTRACT })],
  [
    "rejects a delegate with a bad checksum",
    () => rejects("delegate", { delegate: `G${"A".repeat(55)}` }),
  ],
  [
    "rejects zero, negative, empty and over-precise amounts",
    () =>
      ["0", "-1", "", "1.00000001", "abc"].every(
        (v) => rejects("maxSingle", { maxSingle: v }) && rejects("dailyLimit", { dailyLimit: v }),
      ),
  ],
  [
    "rejects an amount beyond i128",
    () => rejects("maxSingle", { maxSingle: "1".padEnd(40, "0") }),
  ],
  [
    "accepts exactly the allowlist ceiling",
    () => build({ allowlist: recipients(MAX_ALLOWED_RECIPIENTS) }).ok,
  ],
  [
    "rejects one recipient over the ceiling",
    () => rejects("allowlist", { allowlist: recipients(MAX_ALLOWED_RECIPIENTS + 1) }),
  ],
  ["rejects an invalid recipient", () => rejects("allowlist", { allowlist: "nope" })],
  [
    "rejects a duplicate recipient",
    () => rejects("allowlist", { allowlist: `${FORM.owner}, ${FORM.owner}` }),
  ],
  ["splits on commas and newlines", () => parseAllowlist(" a,b\n\nc , ").join() === "a,b,c"],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  if (fn()) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`delegate-policy: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
