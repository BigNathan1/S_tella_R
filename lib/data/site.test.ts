/**
 * SITE link formatting and network switching tests. Run with `pnpm test`.
 * Exits non-zero on any failure.
 */

import { SITE, resolveSiteEnv } from "./site";

type Check = [string, () => boolean];

const CHECKS: Check[] = [
  [
    "telegram username without @",
    () =>
      resolveSiteEnv({ telegramBotUsername: "TellaStellarBot" }).telegramLink ===
      "https://t.me/TellaStellarBot",
  ],
  [
    "telegram username with leading @",
    () =>
      resolveSiteEnv({ telegramBotUsername: "@TellaStellarBot" }).telegramLink ===
      "https://t.me/TellaStellarBot",
  ],
  [
    "telegram username with padding and a doubled @",
    () =>
      resolveSiteEnv({ telegramBotUsername: "  @@TellaStellarBot " }).telegramLink ===
      "https://t.me/TellaStellarBot",
  ],
  [
    "telegram link is null when unset, blank or only @",
    () =>
      [undefined, "", "   ", "@"].every(
        (v) => resolveSiteEnv({ telegramBotUsername: v }).telegramLink === null,
      ),
  ],
  [
    "whatsapp number without +",
    () => {
      const r = resolveSiteEnv({ whatsappNumber: "2348012345678" });
      return (
        r.whatsappNumber === "2348012345678" &&
        r.whatsappLink === "https://wa.me/2348012345678?text=Hi%20tella"
      );
    },
  ],
  [
    "whatsapp number with leading + and spaces",
    () => {
      const r = resolveSiteEnv({ whatsappNumber: " +234 801 234 5678 " });
      return (
        r.whatsappNumber === "2348012345678" &&
        r.whatsappLink === "https://wa.me/2348012345678?text=Hi%20tella"
      );
    },
  ],
  [
    "whatsapp number falls back when unset or digit-free",
    () =>
      [undefined, "", "+"].every(
        (v) => resolveSiteEnv({ whatsappNumber: v }).whatsappNumber === "2349043580863",
      ),
  ],
  [
    "PUBLIC selects mainnet, ignoring case and padding",
    () =>
      ["PUBLIC", "public", " Public "].every(
        (v) => resolveSiteEnv({ stellarNetwork: v }).isMainnet,
      ),
  ],
  [
    "unset or invalid network defaults to testnet",
    () =>
      [undefined, "", "TESTNET", "MAINNET", "STELLAR_PUBLIC", "true"].every((v) => {
        const r = resolveSiteEnv({ stellarNetwork: v });
        return !r.isMainnet && r.stellarNetwork === "TESTNET";
      }),
  ],
  [
    "placeholder example emails are replaced by the real inboxes",
    () => {
      const r = resolveSiteEnv({
        privacyEmail: "privacy@example.com",
        legalEmail: "legal@mail.example.org",
      });
      return r.privacyEmail === "privacy@tella.cash" && r.legalEmail === "legal@tella.cash";
    },
  ],
  [
    "real email overrides are kept",
    () => {
      const r = resolveSiteEnv({
        privacyEmail: " dpo@tella.cash ",
        legalEmail: "law@notexample.com",
      });
      return r.privacyEmail === "dpo@tella.cash" && r.legalEmail === "law@notexample.com";
    },
  ],
  [
    "exported SITE is internally consistent",
    () =>
      SITE.isMainnet === (SITE.stellarNetwork === "PUBLIC") &&
      SITE.whatsappLink.startsWith(`https://wa.me/${SITE.whatsappNumber}?`) &&
      !SITE.telegramLink?.includes("@") &&
      ![SITE.privacyEmail, SITE.legalEmail].some((e) => e.endsWith("@example.com")),
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, fn] of CHECKS) {
  if (fn()) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`site: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
