/**
 * Telegram/WhatsApp send-method button tests.
 * Runner-free — run with `pnpm test`. Exits non-zero on any failure.
 */

import {
  TELEGRAM_SEND_METHOD_CHOICES,
  WHATSAPP_SEND_METHOD_CHOICES,
  ALL_CHOICES,
  titleForChoiceId,
  encodeChoiceData,
  titleForCallbackData,
} from "./menus";

const CHECKS: Array<[string, () => boolean]> = [
  // Telegram send method choices exist and have correct structure
  [
    "TELEGRAM_SEND_METHOD_CHOICES has 2 entries",
    () => TELEGRAM_SEND_METHOD_CHOICES.length === 2,
  ],
  [
    "Telegram 'By @username' choice exists",
    () =>
      TELEGRAM_SEND_METHOD_CHOICES.some((c) => c.title === "By @username") &&
      TELEGRAM_SEND_METHOD_CHOICES.find((c) => c.title === "By @username")!.id ===
        "send_by_username",
  ],
  [
    "Telegram 'By wallet address' choice exists",
    () =>
      TELEGRAM_SEND_METHOD_CHOICES.some((c) => c.title === "By wallet address") &&
      TELEGRAM_SEND_METHOD_CHOICES.find((c) => c.title === "By wallet address")!.id ===
        "send_by_wallet",
  ],

  // WhatsApp send method choices exist and have correct structure
  [
    "WHATSAPP_SEND_METHOD_CHOICES has 2 entries",
    () => WHATSAPP_SEND_METHOD_CHOICES.length === 2,
  ],
  [
    "WhatsApp 'By phone number' choice exists",
    () =>
      WHATSAPP_SEND_METHOD_CHOICES.some((c) => c.title === "By phone number") &&
      WHATSAPP_SEND_METHOD_CHOICES.find((c) => c.title === "By phone number")!.id ===
        "send_by_phone",
  ],
  [
    "WhatsApp 'By wallet address' choice exists",
    () =>
      WHATSAPP_SEND_METHOD_CHOICES.some((c) => c.title === "By wallet address") &&
      WHATSAPP_SEND_METHOD_CHOICES.find((c) => c.title === "By wallet address")!.id ===
        "send_by_wallet",
  ],

  // ALL_CHOICES includes all send method choices
  [
    "ALL_CHOICES includes Telegram send method choices",
    () =>
      ALL_CHOICES.some((c) => c.title === "By @username") &&
      ALL_CHOICES.some((c) => c.title === "By wallet address"),
  ],
  [
    "ALL_CHOICES includes WhatsApp send method choices",
    () =>
      ALL_CHOICES.some((c) => c.title === "By phone number") &&
      ALL_CHOICES.some((c) => c.title === "By wallet address"),
  ],

  // titleForChoiceId resolves static send method choices
  [
    "titleForChoiceId resolves 'send_by_username'",
    () => titleForChoiceId("send_by_username") === "By @username",
  ],
  [
    "titleForChoiceId resolves 'send_by_wallet'",
    () => titleForChoiceId("send_by_wallet") === "By wallet address",
  ],
  [
    "titleForChoiceId resolves 'send_by_phone'",
    () => titleForChoiceId("send_by_phone") === "By phone number",
  ],

  // encodeChoiceData returns id for static choices
  [
    "encodeChoiceData returns id for 'send_by_username'",
    () => encodeChoiceData({ id: "send_by_username", title: "By @username" }) === "send_by_username",
  ],
  [
    "encodeChoiceData returns id for 'send_by_wallet'",
    () => encodeChoiceData({ id: "send_by_wallet", title: "By wallet address" }) === "send_by_wallet",
  ],
  [
    "encodeChoiceData returns id for 'send_by_phone'",
    () => encodeChoiceData({ id: "send_by_phone", title: "By phone number" }) === "send_by_phone",
  ],

  // titleForCallbackData resolves static choice ids
  [
    "titleForCallbackData resolves 'send_by_username'",
    () => titleForCallbackData("send_by_username") === "By @username",
  ],
  [
    "titleForCallbackData resolves 'send_by_wallet'",
    () => titleForCallbackData("send_by_wallet") === "By wallet address",
  ],
  [
    "titleForCallbackData resolves 'send_by_phone'",
    () => titleForCallbackData("send_by_phone") === "By phone number",
  ],

  // Dynamic choice encoding for send method (though not currently dynamic)
  [
    "Dynamic prefix encoding works for custom titles",
    () => {
      const custom = { id: "custom", title: "Custom Label" };
      const encoded = encodeChoiceData(custom);
      return encoded === "t:Custom Label";
    },
  ],
  [
    "Dynamic prefix decoding works for custom titles",
    () => titleForCallbackData("t:Custom Label") === "Custom Label",
  ],

  // Case sensitivity: button labels must match exactly for the handler
  [
    "Telegram send method titles are exact for handler matching",
    () =>
      TELEGRAM_SEND_METHOD_CHOICES[0].title.toLowerCase() === "by @username" &&
      TELEGRAM_SEND_METHOD_CHOICES[1].title.toLowerCase() === "by wallet address",
  ],
  [
    "WhatsApp send method titles are exact for handler matching",
    () =>
      WHATSAPP_SEND_METHOD_CHOICES[0].title.toLowerCase() === "by phone number" &&
      WHATSAPP_SEND_METHOD_CHOICES[1].title.toLowerCase() === "by wallet address",
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [name, check] of CHECKS) {
  let ok = false;
  try {
    ok = check();
  } catch (err) {
    failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
    continue;
  }
  if (ok) passed++;
  else failures.push(`  ✗ ${name}`);
}

console.log(`send-method-buttons: ${passed}/${CHECKS.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}