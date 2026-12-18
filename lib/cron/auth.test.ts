import assert from "node:assert/strict";
import { isAuthorizedCron } from "./auth";
import { readJson } from "@/lib/http/json";

const prevCronSecret = process.env.CRON_SECRET;

async function run() {
  try {
    // 1. CRON_SECRET unset -> fails closed
    delete process.env.CRON_SECRET;
    assert.equal(
      isAuthorizedCron(
        new Request("https://example.test/api/cron/cleanup", {
          headers: { authorization: "Bearer anything" },
        }),
      ),
      false,
    );

    // 2. Valid bearer token -> authorized
    process.env.CRON_SECRET = "super-secret-cron-token";
    assert.equal(
      isAuthorizedCron(
        new Request("https://example.test/api/cron/cleanup", {
          headers: { authorization: "Bearer super-secret-cron-token" },
        }),
      ),
      true,
    );

    // 3. Wrong token, missing header, wrong scheme -> rejected
    assert.equal(
      isAuthorizedCron(
        new Request("https://example.test/api/cron/cleanup", {
          headers: { authorization: "Bearer wrong-token" },
        }),
      ),
      false,
    );
    assert.equal(
      isAuthorizedCron(new Request("https://example.test/api/cron/cleanup")),
      false,
    );
    assert.equal(
      isAuthorizedCron(
        new Request("https://example.test/api/cron/cleanup", {
          headers: { authorization: "Basic super-secret-cron-token" },
        }),
      ),
      false,
    );

    // 4. readJson valid object
    const okRes = await readJson<{ hello: string }>(
      new Request("https://example.test/api/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ hello: "world" }),
      }),
    );
    assert.equal(okRes.ok, true);
    if (okRes.ok) assert.equal(okRes.body.hello, "world");

    // 5. readJson malformed JSON -> 400
    const badJson = await readJson(
      new Request("https://example.test/api/test", {
        method: "POST",
        body: "{not-json",
      }),
    );
    assert.equal(badJson.ok, false);
    if (!badJson.ok) assert.equal(badJson.response.status, 400);

    // 6. readJson array / null / primitive -> 400
    for (const payload of ["[]", "null", '"str"', "123"]) {
      const nonObj = await readJson(
        new Request("https://example.test/api/test", {
          method: "POST",
          body: payload,
        }),
      );
      assert.equal(nonObj.ok, false);
      if (!nonObj.ok) assert.equal(nonObj.response.status, 400);
    }

    console.log("[test] lib/cron/auth.test.ts passed");
  } finally {
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
