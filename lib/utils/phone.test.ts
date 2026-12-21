/**
 * E.164 phone normalization and Stellar address helper tests.
 * Runner-free — run with `pnpm test` or `tsx lib/utils/phone.test.ts`.
 */
import { isStellarAddress, normalizePhone } from "./phone";

const failures: string[] = [];
let passed = 0;

function check(label: string, ok: boolean, detail?: string) {
  if (ok) passed++;
  else failures.push(`  ✗ ${label}${detail ? ` — got ${detail}` : ""}`);
}

// Leading '+' E.164 numbers (Nigeria, US, UK, Kenya)
{
  const cases: Array<[string, string, string]> = [
    ["Nigerian +234 compact", "+2348012345678", "+2348012345678"],
    ["US +1 compact", "+14155552671", "+14155552671"],
    ["UK +44 compact", "+447911123456", "+447911123456"],
    ["Kenyan +254 compact", "+254712345678", "+254712345678"],
  ];

  for (const [label, input, expected] of cases) {
    const actual = normalizePhone(input);
    check(label, actual === expected, String(actual));
  }
}

// Formatting characters (whitespace, dashes, parentheses, dots)
{
  const cases: Array<[string, string, string]> = [
    ["Nigerian with spaces and dashes", "  +234 801-234-5678  ", "+2348012345678"],
    ["US with parens and dots", "+1 (415) 555.2671", "+14155552671"],
    ["UK with spaces", "+44 7911 123 456", "+447911123456"],
    ["Kenyan with dashes", "+254-712-345-678", "+254712345678"],
    ["Tabs and newlines stripped", "\t+234\n801 234 5678\r", "+2348012345678"],
  ];

  for (const [label, input, expected] of cases) {
    const actual = normalizePhone(input);
    check(label, actual === expected, String(actual));
  }
}

// International 00-prefixed format converted to leading '+'
{
  const cases: Array<[string, string, string]> = [
    ["Nigerian 00-prefixed", "002348012345678", "+2348012345678"],
    ["US 00-prefixed with dashes", "001-415-555-2671", "+14155552671"],
    ["UK 00-prefixed with spaces and parens", "00 44 (7911) 123-456", "+447911123456"],
    ["Kenyan 00-prefixed with spaces", "00254 712 345 678", "+254712345678"],
  ];

  for (const [label, input, expected] of cases) {
    const actual = normalizePhone(input);
    check(label, actual === expected, String(actual));
  }
}

// Local 0-prefixed formats without explicit international prefix return null
// so accounts from different countries cannot silently collide.
{
  const locals = [
    ["Nigerian local 080", "08012345678"],
    ["Nigerian local with dashes", "080-1234-5678"],
    ["UK local 07", "07911123456"],
    ["Kenyan local 07", "0712345678"],
    ["Bare international digits without + or 00", "2348012345678"],
  ];

  for (const [label, input] of locals) {
    const actual = normalizePhone(input);
    check(`${label} returns null`, actual === null, String(actual));
  }
}

// E.164 digit length boundaries (8..15 digits)
{
  check("minimum 8 digits with + accepted", normalizePhone("+12345678") === "+12345678");
  check("maximum 15 digits with + accepted", normalizePhone("+123456789012345") === "+123456789012345");
  check("7 digits with + rejected", normalizePhone("+1234567") === null);
  check("16 digits with + rejected", normalizePhone("+1234567890123456") === null);
  check("minimum 8 digits with 00 accepted", normalizePhone("0012345678") === "+12345678");
  check("maximum 15 digits with 00 accepted", normalizePhone("00123456789012345") === "+123456789012345");
  check("7 digits with 00 rejected", normalizePhone("001234567") === null);
  check("16 digits with 00 rejected", normalizePhone("001234567890123456") === null);
}

// Malformed and invalid inputs
{
  const invalids = [
    ["empty string", ""],
    ["whitespace only", "   "],
    ["only plus", "+"],
    ["double plus", "++2348012345678"],
    ["letters embedded", "+23480abc5678"],
    ["whatsapp prefix", "whatsapp:+2348012345678"],
    ["plus in middle", "234+8012345678"],
    ["slashes", "+234/801/234/5678"],
    ["extension text", "+1-415-555-2671 ext 12"],
  ];

  for (const [label, input] of invalids) {
    const actual = normalizePhone(input);
    check(`invalid (${label}) returns null`, actual === null, String(actual));
  }
}

// Stellar ed25519 address helper sanity checks
{
  const validG = "GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ";
  const contractC = "CBZAPWINBEP3OD5OJGF53R5FHTHDPRMU5ANA3YEKLIQBIPB42DEGMFX5";
  const badChecksumG = "GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAA";

  check("accepts valid G... ed25519 address", isStellarAddress(validG) === true);
  check("trims surrounding whitespace on valid G... address", isStellarAddress(`  ${validG}\n`) === true);
  check("rejects Soroban C... contract address", isStellarAddress(contractC) === false);
  check("rejects G... address with bad CRC16 checksum", isStellarAddress(badChecksumG) === false);
  check("rejects phone number", isStellarAddress("+2348012345678") === false);
  check("rejects empty string", isStellarAddress("") === false);
}

const total = passed + failures.length;
console.log(`phone: ${passed}/${total} passed`);
if (failures.length) {
  console.error("\nFailures:\n" + failures.join("\n"));
  process.exit(1);
}
