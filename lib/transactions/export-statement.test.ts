import assert from "node:assert/strict";
import {
  formatActivityCsv,
  formatActivityJson,
  sanitizeCsvCell,
} from "./export-statement";

// 1. Formula injection escaping
assert.equal(sanitizeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
assert.equal(sanitizeCsvCell("+123456"), "'+123456");
assert.equal(sanitizeCsvCell("-10"), "'-10");
assert.equal(sanitizeCsvCell("@alice"), "'@alice");
assert.equal(sanitizeCsvCell('hello, "world"'), '"hello, ""world"""');
assert.equal(sanitizeCsvCell("normal"), "normal");

// 2. CSV & JSON formatting
const rows = [
  {
    created_at: "2026-12-18T10:00:00Z",
    direction: "sent",
    amount_usdc: "12.50",
    counterparty: "@bob",
    tx_hash: "abc123",
    status: "confirmed",
  },
];
const csv = formatActivityCsv(rows);
assert.ok(csv.startsWith("date,direction,amount_usdc,counterparty,tx_hash,status\n"));
assert.ok(csv.includes("'@bob"), "counterparty leading @ must be escaped");

const json = JSON.parse(formatActivityJson(rows));
assert.equal(json.count, 1);
assert.equal(json.windowDays, 30);

console.log("[test] lib/transactions/export-statement.test.ts passed");
