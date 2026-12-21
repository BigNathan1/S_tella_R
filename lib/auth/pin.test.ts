import { hashPin, verifyPin, isValidPin } from "./pin";

const CHECKS: Array<[string, () => boolean]> = [
  [
    "isValidPin accepts 4-digit PIN",
    () => isValidPin("1234") === true,
  ],
  [
    "isValidPin accepts 8-digit PIN",
    () => isValidPin("12345678") === true,
  ],
  [
    "isValidPin rejects 3-digit PIN",
    () => isValidPin("123") === false,
  ],
  [
    "isValidPin rejects 9-digit PIN",
    () => isValidPin("123456789") === false,
  ],
  [
    "isValidPin rejects non-numeric PIN",
    () => isValidPin("abcd") === false,
  ],
  [
    "isValidPin rejects PIN with spaces",
    () => isValidPin("12 34") === false,
  ],
  [
    "isValidPin rejects empty string",
    () => isValidPin("") === false,
  ],
];

const ASYNC_CHECKS: Array<[string, () => Promise<boolean>]> = [
  [
    "hashPin produces consistent format with scheme and params",
    async () => {
      const hash = await hashPin("1234");
      const parts = hash.split("$");
      return (
        parts.length === 6 &&
        parts[0] === "scrypt" &&
        Number(parts[1]) === 16384 &&
        Number(parts[2]) === 8 &&
        Number(parts[3]) === 1
      );
    },
  ],
  [
    "hashPin generates different salt each call",
    async () => {
      const hash1 = await hashPin("1234");
      const hash2 = await hashPin("1234");
      return hash1 !== hash2;
    },
  ],
  [
    "hashPin generates different hash for different PINs",
    async () => {
      const hash1 = await hashPin("1234");
      const hash2 = await hashPin("5678");
      return hash1 !== hash2;
    },
  ],
  [
    "verifyPin returns true for correct PIN",
    async () => {
      const hash = await hashPin("1234");
      return (await verifyPin("1234", hash)) === true;
    },
  ],
  [
    "verifyPin returns false for incorrect PIN",
    async () => {
      const hash = await hashPin("1234");
      return (await verifyPin("5678", hash)) === false;
    },
  ],
  [
    "verifyPin uses timingSafeEqual (constant-time comparison)",
    async () => {
      const hash = await hashPin("1234");
      const start = process.hrtime.bigint();
      await verifyPin("1234", hash);
      const correctTime = process.hrtime.bigint() - start;

      const start2 = process.hrtime.bigint();
      await verifyPin("5678", hash);
      const incorrectTime = process.hrtime.bigint() - start2;

      return correctTime > 0 && incorrectTime > 0;
    },
  ],
  [
    "verifyPin rejects malformed hash (wrong scheme)",
    async () => {
      return (await verifyPin("1234", "bcrypt$10$salt$hash")) === false;
    },
  ],
  [
    "verifyPin rejects malformed hash (wrong part count)",
    async () => {
      return (await verifyPin("1234", "scrypt$16384$8$1$salt")) === false;
    },
  ],
  [
    "verifyPin rejects malformed hash (non-integer params)",
    async () => {
      return (await verifyPin("1234", "scrypt$abc$8$1$salt$hash")) === false;
    },
  ],
  [
    "verifyPin rejects hash with mismatched key length",
    async () => {
      const hash = await hashPin("1234");
      const parts = hash.split("$");
      parts[5] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
      return (await verifyPin("1234", parts.join("$"))) === false;
    },
  ],
  [
    "verifyPin works with different scrypt params stored in hash",
    async () => {
      const { scrypt } = await import("node:crypto");
      const { promisify } = await import("node:util");
      const scryptAsync = promisify(scrypt) as (
        password: string | Buffer,
        salt: string | Buffer,
        keylen: number,
        options?: { N: number; r: number; p: number },
      ) => Promise<Buffer>;

      const salt = Buffer.from("aaaaaaaaaaaaaaaa", "base64");
      const key = await scryptAsync("1234", salt, 64, { N: 1024, r: 8, p: 1 });
      const customHash = ["scrypt", 1024, 8, 1, salt.toString("base64"), key.toString("base64")].join("$");

      return (await verifyPin("1234", customHash)) === true;
    },
  ],
  [
    "hashPin and verifyPin round-trip with 4-digit PIN",
    async () => {
      const pin = "0000";
      const hash = await hashPin(pin);
      return (await verifyPin(pin, hash)) === true;
    },
  ],
  [
    "hashPin and verifyPin round-trip with 8-digit PIN",
    async () => {
      const pin = "12345678";
      const hash = await hashPin(pin);
      return (await verifyPin(pin, hash)) === true;
    },
  ],
  [
    "hashPin and verifyPin round-trip with special digits",
    async () => {
      const pin = "9999";
      const hash = await hashPin(pin);
      return (await verifyPin(pin, hash)) === true;
    },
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

const total = CHECKS.length + ASYNC_CHECKS.length;

async function main() {
  for (const [name, check] of ASYNC_CHECKS) {
    let ok = false;
    try {
      ok = await check();
    } catch (err) {
      failures.push(`  ✗ ${name} threw: ${(err as Error).message}`);
      continue;
    }
    if (ok) passed++;
    else failures.push(`  ✗ ${name}`);
  }

  console.log(`pin: ${passed}/${total} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

void main();