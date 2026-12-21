/**
 * /status formatting tests. Run with `pnpm test`. Exits non-zero on failure.
 */

import { formatAccountStatus, truncateAddress, type AccountStatus } from "./replies";

const ADDRESS = "GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ";

const BASE: AccountStatus = {
  network: "PUBLIC",
  telegramUsername: "ada_obi",
  walletStatus: "active",
  address: ADDRESS,
  trustline: true,
  pinSet: true,
  passkeyEnrolled: false,
  frozen: false,
};

const has = (overrides: Partial<AccountStatus>, ...lines: string[]) => {
  const out = formatAccountStatus({ ...BASE, ...overrides });
  return lines.every((line) => out.includes(line));
};

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  ["truncates the address", () => truncateAddress(ADDRESS) === "GC3FNZ…2STLAQ"],
  ["never prints the full address", () => !formatAccountStatus(BASE).includes(ADDRESS)],
  [
    "shows every field for a healthy account",
    () =>
      has(
        {},
        "Network: Stellar Mainnet",
        "Telegram: `@ada_obi`",
        "Wallet: active",
        "Address: `GC3FNZ…2STLAQ`",
        "USDC trustline: ready",
        "PIN: set",
        "Passkey: not enrolled",
        "Freeze: not frozen",
      ),
  ],
  [
    "shows an unprovisioned testnet account",
    () =>
      has(
        {
          network: "TESTNET",
          telegramUsername: null,
          walletStatus: "none",
          address: null,
          trustline: false,
          pinSet: false,
        },
        "Network: Stellar Testnet",
        "Telegram: not linked",
        "Wallet: not set up",
        "Address: none yet",
        "USDC trustline: missing",
        "PIN: not set",
      ),
  ],
  ["shows a freeze with the way out", () => has({ frozen: true }, "*FROZEN*", "*unfreeze*")],
  [
    "does not report a failed lookup as a negative",
    () =>
      has(
        { trustline: null, passkeyEnrolled: null },
        "USDC trustline: couldn't check right now",
        "Passkey: couldn't check right now",
      ),
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  if (fn()) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`replies: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
