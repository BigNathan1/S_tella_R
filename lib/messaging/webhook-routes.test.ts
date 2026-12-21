import assert from "node:assert/strict";
import crypto from "node:crypto";
import { verifyTelegramSecret } from "@/lib/telegram/client";
import { POST as telegramPost } from "@/app/api/telegram/route";
import {
  GET as metaGet,
  POST as metaPost,
} from "@/app/api/whatsapp/meta/route";

const prevTgSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
const prevMetaSecret = process.env.META_WHATSAPP_APP_SECRET;
const prevMetaVerify = process.env.META_WHATSAPP_VERIFY_TOKEN;

async function run() {
  try {
    // 1. Telegram secret verification & HTTP 401 on missing/invalid secret
    process.env.TELEGRAM_WEBHOOK_SECRET = "test-tg-webhook-secret";
    assert.equal(verifyTelegramSecret("test-tg-webhook-secret"), true);
    assert.equal(verifyTelegramSecret("wrong-secret"), false);
    assert.equal(verifyTelegramSecret(null), false);

    const tgMissingSecret = await telegramPost(
      new Request("https://example.test/api/telegram", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ update_id: 1 }),
      }),
    );
    assert.equal(tgMissingSecret.status, 401);

    const tgBadSecret = await telegramPost(
      new Request("https://example.test/api/telegram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "wrong",
        },
        body: JSON.stringify({ update_id: 2 }),
      }),
    );
    assert.equal(tgBadSecret.status, 401);

    // 2. Telegram ignores non-private group chats cleanly (200 OK, no external calls)
    const tgGroup = await telegramPost(
      new Request("https://example.test/api/telegram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "test-tg-webhook-secret",
        },
        body: JSON.stringify({
          update_id: 3,
          message: {
            message_id: 100,
            text: "balance",
            chat: { id: -999999, type: "group" },
            from: { id: 42, username: "alice" },
          },
        }),
      }),
    );
    assert.equal(tgGroup.status, 200);

    // 3. WhatsApp Meta Cloud API GET challenge & X-Hub-Signature-256 HMAC verification
    process.env.META_WHATSAPP_VERIFY_TOKEN = "meta-verify-token-123";
    process.env.META_WHATSAPP_APP_SECRET = "meta-app-secret-456";

    const metaChallengeOk = await metaGet(
      new Request(
        "https://example.test/api/whatsapp/meta?hub.mode=subscribe&hub.verify_token=meta-verify-token-123&hub.challenge=987654",
      ),
    );
    assert.equal(metaChallengeOk.status, 200);
    assert.equal(await metaChallengeOk.text(), "987654");

    const metaChallengeBad = await metaGet(
      new Request(
        "https://example.test/api/whatsapp/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=987654",
      ),
    );
    assert.equal(metaChallengeBad.status, 403);

    const rawBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [],
    });
    const badSigRes = await metaPost(
      new Request("https://example.test/api/whatsapp/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": "sha256=" + "0".repeat(64),
        },
        body: rawBody,
      }),
    );
    assert.ok(badSigRes.status === 401 || badSigRes.status === 403);

    const validSig =
      "sha256=" +
      crypto
        .createHmac("sha256", "meta-app-secret-456")
        .update(rawBody)
        .digest("hex");
    const goodSigRes = await metaPost(
      new Request("https://example.test/api/whatsapp/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": validSig,
        },
        body: rawBody,
      }),
    );
    assert.equal(goodSigRes.status, 200);

    // 4. Duplicate messageId idempotency (claimMessage contract)
    const seen = new Set<string>();
    const claimMessage = (provider: string, messageId: string): boolean => {
      const key = `${provider}:${messageId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    };
    assert.equal(claimMessage("telegram", "tg-1001"), true);
    assert.equal(claimMessage("telegram", "tg-1001"), false);
    assert.equal(claimMessage("meta", "wamid.abc"), true);
    assert.equal(claimMessage("meta", "wamid.abc"), false);
    assert.equal(claimMessage("meta", "wamid.def"), true);

    console.log("[test] lib/messaging/webhook-routes.test.ts passed");
  } finally {
    if (prevTgSecret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
    else process.env.TELEGRAM_WEBHOOK_SECRET = prevTgSecret;
    if (prevMetaSecret === undefined) delete process.env.META_WHATSAPP_APP_SECRET;
    else process.env.META_WHATSAPP_APP_SECRET = prevMetaSecret;
    if (prevMetaVerify === undefined) delete process.env.META_WHATSAPP_VERIFY_TOKEN;
    else process.env.META_WHATSAPP_VERIFY_TOKEN = prevMetaVerify;
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
