/**
 * classifyRecipient tests for Telegram @username routing.
 * Runner-free — run with `pnpm test`. Exits non-zero on any failure.
 */

import { classifyRecipient } from "./parse-send";

const CASES: Array<[string, object]> = [
  // Valid Telegram @username (case-insensitive, normalized to lowercase)
  [
    "@alice",
    { kind: "telegram_username", username: "alice" },
  ],
  [
    "@ALICE",
    { kind: "telegram_username", username: "alice" },
  ],
  [
    "@Alice_Bob",
    { kind: "telegram_username", username: "alice_bob" },
  ],
  [
    "@user123",
    { kind: "telegram_username", username: "user123" },
  ],
  [
    "@a_b_c",
    { kind: "telegram_username", username: "a_b_c" },
  ],
  [
    "@username_32_chars_long________",
    { kind: "telegram_username", username: "username_32_chars_long________" },
  ],

  // Invalid @username - too short
  [
    "@ab",
    { kind: "label", label: "@ab" },
  ],
  [
    "@a",
    { kind: "label", label: "@a" },
  ],

  // Invalid @username - too long
  [
    "@" + "a".repeat(33),
    { kind: "label", label: "@" + "a".repeat(33) },
  ],

  // Invalid @username - invalid characters
  [
    "@user-name",
    { kind: "label", label: "@user-name" },
  ],
  [
    "@user.name",
    { kind: "label", label: "@user.name" },
  ],
  [
    "@user name",
    { kind: "label", label: "@user name" },
  ],
  [
    "@user@name",
    { kind: "label", label: "@user@name" },
  ],

  // Not a username - missing @ prefix
  [
    "alice",
    { kind: "label", label: "alice" },
  ],
  [
    "alice_bob",
    { kind: "label", label: "alice_bob" },
  ],

  // Stellar addresses (should be recognized as address)
  [
    "GDJBUPILZLX6VWTSG7SCUT4EDUW4OYQ54W2PRWSL2HJKRAKDIQ3LIXAS",
    { kind: "address", address: "GDJBUPILZLX6VWTSG7SCUT4EDUW4OYQ54W2PRWSL2HJKRAKDIQ3LIXAS" },
  ],

  // WhatsApp phone numbers
  [
    "+2348012345678",
    { kind: "phone", whatsappNumber: "whatsapp:+2348012345678" },
  ],
  [
    "2348012345678",
    { kind: "invalid_phone", typed: "2348012345678" },
  ],

  // Invalid phone numbers (phone-shaped but invalid)
  [
    "+234801",
    { kind: "invalid_phone", typed: "+234801" },
  ],
  [
    "0803 123",
    { kind: "invalid_phone", typed: "0803 123" },
  ],

  // Regular labels (names)
  [
    "Chidi",
    { kind: "label", label: "Chidi" },
  ],
  [
    "Chidi 2",
    { kind: "label", label: "Chidi 2" },
  ],
  [
    "my landlord",
    { kind: "label", label: "my landlord" },
  ],

  // Whitespace handling
  [
    "  @alice  ",
    { kind: "telegram_username", username: "alice" },
  ],
  [
    "  +2348012345678  ",
    { kind: "phone", whatsappNumber: "whatsapp:+2348012345678" },
  ],
  [
    "  GDJBUPILZLX6VWTSG7SCUT4EDUW4OYQ54W2PRWSL2HJKRAKDIQ3LIXAS  ",
    { kind: "address", address: "GDJBUPILZLX6VWTSG7SCUT4EDUW4OYQ54W2PRWSL2HJKRAKDIQ3LIXAS" },
  ],
];

let passed = 0;
const failures: string[] = [];

for (const [input, expected] of CASES) {
  const got = classifyRecipient(input);
  if (JSON.stringify(got) === JSON.stringify(expected)) {
    passed++;
  } else {
    failures.push(
      `  ✗ classifyRecipient(${JSON.stringify(input)}) -> ${JSON.stringify(got)} (expected ${JSON.stringify(expected)})`,
    );
  }
}

console.log(`classifyRecipient (telegram username): ${passed}/${CASES.length} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}