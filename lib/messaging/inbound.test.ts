/**
 * Inbound pipeline tests: deduplication and Telegram group-chat isolation.
 * Runner-free — run with `pnpm test`. Exits non-zero on any failure.
 *
 * Two invariants are pinned here:
 *   1. Webhook redeliveries with an already-claimed (provider, messageId) are
 *      ignored idempotently — never running the agent or sending a second
 *      reply — while transient processing failures release the claim so a
 *      retry can succeed.
 *   2. Telegram group, supergroup, and channel chats (whether identified by
 *      chatType or by a negative/non-positive chat ID) are strictly ignored
 *      before any claim, user lookup, agent call, or reply occurs.
 */
import {
  handleInbound,
  isNonPrivateTelegramChat,
  type InboundDeps,
  type InboundMessage,
} from "./inbound";
import { messageKey, type MessageProvider } from "./processed-messages";
import type { Provider } from "./providers";
import type { tellaUser } from "@/lib/supabase/types";

const failures: string[] = [];
let passed = 0;
let total = 0;

function check(label: string, actual: unknown, expected: unknown) {
  total++;
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
  } else {
    failures.push(
      `  ✗ ${label}\n      got:      ${JSON.stringify(actual)}\n      expected: ${JSON.stringify(expected)}`,
    );
  }
}

const USER = {
  id: "user-1",
  whatsapp_number: "telegram:123456789",
  whatsapp_channel: "meta",
} as tellaUser;

interface Recorded {
  claims: string[];
  releases: string[];
  telegramLookups: Array<{ chatId: string; displayName?: string | null }>;
  whatsappLookups: Array<{ whatsappNumber: string; channel?: "twilio" | "meta" }>;
  handlerCalls: Array<{ text: string; origin?: MessageProvider }>;
  rendered: Array<{ to: string; reply: string }>;
  sentTexts: Array<{ to: string; body: string }>;
}

function makeProvider(
  id: MessageProvider,
  recorded: Recorded,
  overrides: Partial<Provider> = {},
): Provider {
  return {
    id,
    label: id === "telegram" ? "Telegram" : "WhatsApp",
    selfEnrolling: true,
    freezeSource: id === "telegram" ? "telegram" : "whatsapp",
    normalizeId:
      id === "meta"
        ? (raw) => `whatsapp:+${raw.replace(/^whatsapp:/, "").replace(/^\+/, "")}`
        : id === "twilio"
          ? (raw) => (raw.startsWith("whatsapp:") ? raw : `whatsapp:${raw}`)
          : (raw) => raw,
    returnUrl: () => null,
    sendText: async ({ to, body }) => {
      recorded.sentTexts.push({ to, body });
      return "msg-sent";
    },
    sendImage: async () => "img-sent",
    ...overrides,
  };
}

/**
 * In-memory deps backed by a real Set of claimed message keys so duplicate
 * delivery and release-then-retry paths behave identically to Postgres's
 * unique constraint on tella_processed_message.key.
 */
function makeDeps(overrides: Partial<InboundDeps> = {}): {
  deps: InboundDeps;
  recorded: Recorded;
  claimedKeys: Set<string>;
} {
  const claimedKeys = new Set<string>();
  const recorded: Recorded = {
    claims: [],
    releases: [],
    telegramLookups: [],
    whatsappLookups: [],
    handlerCalls: [],
    rendered: [],
    sentTexts: [],
  };

  const deps: InboundDeps = {
    claimMessage: async ({ provider, messageId }) => {
      const key = messageKey(provider, messageId);
      recorded.claims.push(key);
      if (claimedKeys.has(key)) return false;
      claimedKeys.add(key);
      return true;
    },
    releaseMessage: async ({ provider, messageId }) => {
      const key = messageKey(provider, messageId);
      recorded.releases.push(key);
      claimedKeys.delete(key);
    },
    providerFor: (id) => makeProvider(id, recorded),
    findOrCreateTelegramUser: async ({ chatId, displayName }) => {
      recorded.telegramLookups.push({ chatId, displayName });
      return { user: USER, isNew: false };
    },
    findOrCreateUser: async ({ whatsappNumber, channel }) => {
      recorded.whatsappLookups.push({ whatsappNumber, channel });
      return { user: USER, isNew: false };
    },
    findChannel: async () => null,
    findUserById: async () => null,
    handleIncomingMessage: async ({ text, origin }) => {
      recorded.handlerCalls.push({ text, origin });
      return { reply: `ack:${text}` };
    },
    renderResult: async ({ to, result }) => {
      recorded.rendered.push({ to, reply: result.reply });
    },
    provisionWalletForUser: async () => true,
    getSupabaseAdmin: (() => {
      throw new Error("getSupabaseAdmin not expected in this test");
    }) as unknown as InboundDeps["getSupabaseAdmin"],
    createResetToken: (async () => {
      throw new Error("createResetToken not expected in this test");
    }) as unknown as InboundDeps["createResetToken"],
    buildResetUrl: (id) => `https://example.test/reset/${id}`,
    ...overrides,
  };

  return { deps, recorded, claimedKeys };
}

async function run() {
  /* ---------- 1. messageKey namespacing ---------- */
  check("messageKey namespaces telegram ids", messageKey("telegram", "42"), "telegram:42");
  check("messageKey namespaces meta ids", messageKey("meta", "wamid.1"), "meta:wamid.1");
  check(
    "same messageId under different providers yields distinct keys",
    messageKey("twilio", "shared-id") !== messageKey("meta", "shared-id"),
    true,
  );

  /* ---------- 2. isNonPrivateTelegramChat predicate ---------- */
  check(
    "private telegram chat with positive id is allowed",
    isNonPrivateTelegramChat({ provider: "telegram", externalId: "123456789", chatType: "private" }),
    false,
  );
  check(
    "telegram chat with positive id and omitted chatType is allowed",
    isNonPrivateTelegramChat({ provider: "telegram", externalId: "987654321" }),
    false,
  );
  check(
    "telegram chat with positive id and null chatType is allowed",
    isNonPrivateTelegramChat({ provider: "telegram", externalId: "42", chatType: null }),
    false,
  );
  check(
    "telegram group chatType is rejected",
    isNonPrivateTelegramChat({ provider: "telegram", externalId: "123456789", chatType: "group" }),
    true,
  );
  check(
    "telegram supergroup chatType is rejected",
    isNonPrivateTelegramChat({
      provider: "telegram",
      externalId: "-1001234567890",
      chatType: "supergroup",
    }),
    true,
  );
  check(
    "telegram channel chatType is rejected",
    isNonPrivateTelegramChat({
      provider: "telegram",
      externalId: "-100999888777",
      chatType: "channel",
    }),
    true,
  );
  check(
    "telegram empty chatType is rejected",
    isNonPrivateTelegramChat({ provider: "telegram", externalId: "123456789", chatType: "" }),
    true,
  );
  check(
    "negative telegram group id is rejected even when chatType is omitted",
    isNonPrivateTelegramChat({ provider: "telegram", externalId: "-456789" }),
    true,
  );
  check(
    "negative telegram supergroup id is rejected even if chatType claims private",
    isNonPrivateTelegramChat({
      provider: "telegram",
      externalId: "-1001234567890",
      chatType: "private",
    }),
    true,
  );
  check(
    "zero telegram chat id is rejected",
    isNonPrivateTelegramChat({ provider: "telegram", externalId: "0", chatType: "private" }),
    true,
  );
  check(
    "empty telegram chat id is rejected",
    isNonPrivateTelegramChat({ provider: "telegram", externalId: "   ", chatType: "private" }),
    true,
  );
  check(
    "telegram channel handle is rejected",
    isNonPrivateTelegramChat({ provider: "telegram", externalId: "@public_channel" }),
    true,
  );
  check(
    "meta whatsapp messages are not rejected by telegram chat guard",
    isNonPrivateTelegramChat({ provider: "meta", externalId: "2348012345678" }),
    false,
  );
  check(
    "twilio whatsapp messages are not rejected by telegram chat guard",
    isNonPrivateTelegramChat({ provider: "twilio", externalId: "whatsapp:+14155551234" }),
    false,
  );

  /* ---------- 3. Duplicate webhook delivery suppression ---------- */
  {
    const { deps, recorded } = makeDeps();
    const msg: InboundMessage = {
      provider: "meta",
      externalId: "2348012345678",
      text: "balance",
      messageId: "wamid.dup-001",
      profileName: "Ada",
    };

    await handleInbound(msg, deps);
    await handleInbound(msg, deps);

    check("duplicate delivery attempts claim twice", recorded.claims.length, 2);
    check("duplicate delivery resolves user only once", recorded.whatsappLookups.length, 1);
    check("duplicate delivery runs agent only once", recorded.handlerCalls.length, 1);
    check("duplicate delivery renders reply only once", recorded.rendered.length, 1);
    check("duplicate delivery never releases the claim", recorded.releases.length, 0);
    check(
      "meta externalId is normalized before lookup and render",
      recorded.whatsappLookups[0]?.whatsappNumber,
      "whatsapp:+2348012345678",
    );
    check("meta reply targets normalized id", recorded.rendered[0]?.to, "whatsapp:+2348012345678");
  }

  /* ---------- 4. Same messageId across distinct providers is NOT a duplicate ---------- */
  {
    const { deps, recorded } = makeDeps();

    await handleInbound(
      { provider: "meta", externalId: "2348012345678", text: "hi", messageId: "shared-99" },
      deps,
    );
    await handleInbound(
      {
        provider: "twilio",
        externalId: "whatsapp:+14155551234",
        text: "hi",
        messageId: "shared-99",
      },
      deps,
    );
    await handleInbound(
      {
        provider: "telegram",
        externalId: "123456789",
        text: "hi",
        messageId: "shared-99",
        chatType: "private",
      },
      deps,
    );

    check("all three providers process the same raw messageId independently", recorded.handlerCalls.length, 3);
    check("three distinct namespaced keys are claimed", recorded.claims, [
      "meta:shared-99",
      "twilio:shared-99",
      "telegram:shared-99",
    ]);
  }

  /* ---------- 5. Transient processing error releases claim so retry succeeds ---------- */
  {
    let failOnce = true;
    const { deps, recorded } = makeDeps({
      providerFor: (id) => {
        if (failOnce) {
          failOnce = false;
          throw new Error("transient provider lookup failure");
        }
        return makeProvider(id, recorded);
      },
    });

    const msg: InboundMessage = {
      provider: "telegram",
      externalId: "123456789",
      text: "balance",
      messageId: "tg-retry-1",
      chatType: "private",
    };

    let threw = false;
    try {
      await handleInbound(msg, deps);
    } catch {
      threw = true;
    }

    check("processing error rethrows to caller", threw, true);
    check("processing error releases claim", recorded.releases, ["telegram:tg-retry-1"]);
    check("failed attempt did not run agent", recorded.handlerCalls.length, 0);

    // Redelivery after release must be claimed and processed normally.
    await handleInbound(msg, deps);
    check("redelivery after release is processed", recorded.handlerCalls.length, 1);
    check("redelivery after release renders reply", recorded.rendered.length, 1);
  }

  /* ---------- 6. Fail-closed claimMessage error ---------- */
  {
    const { deps, recorded } = makeDeps({
      claimMessage: async () => {
        throw new Error("database unavailable");
      },
    });

    let threw = false;
    try {
      await handleInbound(
        { provider: "meta", externalId: "2348012345678", text: "send 5", messageId: "wamid.db-down" },
        deps,
      );
    } catch {
      threw = true;
    }

    check("claimMessage error fails closed and propagates", threw, true);
    check("claimMessage error does not call releaseMessage", recorded.releases.length, 0);
    check("claimMessage error does not invoke agent", recorded.handlerCalls.length, 0);
    check("claimMessage error sends no reply", recorded.rendered.length + recorded.sentTexts.length, 0);
  }

  /* ---------- 7. Telegram non-private chat isolation in handleInbound ---------- */
  {
    const { deps, recorded } = makeDeps();
    const rejectedCases: Array<{ label: string; msg: InboundMessage }> = [
      {
        label: "group chatType",
        msg: {
          provider: "telegram",
          externalId: "-456789",
          text: "/balance",
          messageId: "tg-grp-1",
          chatType: "group",
        },
      },
      {
        label: "supergroup chatType",
        msg: {
          provider: "telegram",
          externalId: "-1001234567890",
          text: "send 10 to @alice",
          messageId: "tg-super-1",
          chatType: "supergroup",
        },
      },
      {
        label: "channel chatType",
        msg: {
          provider: "telegram",
          externalId: "-100999888777",
          text: "/help",
          messageId: "tg-chan-1",
          chatType: "channel",
        },
      },
      {
        label: "negative chat id without chatType",
        msg: {
          provider: "telegram",
          externalId: "-100555666777",
          text: "balance",
          messageId: "tg-neg-1",
        },
      },
    ];

    for (const c of rejectedCases) {
      await handleInbound(c.msg, deps);
    }

    check("non-private telegram chats never touch claimMessage", recorded.claims.length, 0);
    check("non-private telegram chats never look up or create users", recorded.telegramLookups.length, 0);
    check("non-private telegram chats never invoke the agent", recorded.handlerCalls.length, 0);
    check(
      "non-private telegram chats never send any reply",
      recorded.rendered.length + recorded.sentTexts.length,
      0,
    );
  }

  /* ---------- 8. Private Telegram chat is processed normally ---------- */
  {
    const { deps, recorded } = makeDeps();
    await handleInbound(
      {
        provider: "telegram",
        externalId: "555123456",
        text: "/balance",
        messageId: "tg-priv-1",
        profileName: "alice",
        chatType: "private",
      },
      deps,
    );

    check("private telegram chat is claimed", recorded.claims, ["telegram:tg-priv-1"]);
    check("private telegram chat resolves telegram user", recorded.telegramLookups, [
      { chatId: "555123456", displayName: "alice" },
    ]);
    check("private telegram chat invokes agent", recorded.handlerCalls, [
      { text: "/balance", origin: "telegram" },
    ]);
    check("private telegram chat renders reply", recorded.rendered, [
      { to: "555123456", reply: "ack:/balance" },
    ]);
  }

  /* ---------- 9. Unlinked non-self-enrolling channel ---------- */
  {
    const { deps, recorded } = makeDeps({
      providerFor: (id) => makeProvider(id, recorded, { selfEnrolling: false }),
      findChannel: async () => null,
    });

    await handleInbound(
      {
        provider: "telegram",
        externalId: "777888999",
        text: "hello",
        messageId: "tg-unlinked-1",
        chatType: "private",
      },
      deps,
    );

    check("unlinked user does not invoke agent", recorded.handlerCalls.length, 0);
    check("unlinked user receives instructions via sendText", recorded.sentTexts.length, 1);
    check(
      "unlinked instructions mention WhatsApp",
      recorded.sentTexts[0]?.body.includes("WhatsApp"),
      true,
    );
  }

  /* ---------- 10. User lookup & agent failures send fallback without releasing claim ---------- */
  {
    const { deps, recorded } = makeDeps({
      findOrCreateTelegramUser: async () => {
        throw new Error("supabase timeout");
      },
    });

    await handleInbound(
      {
        provider: "telegram",
        externalId: "123456",
        text: "balance",
        messageId: "tg-user-err-1",
        chatType: "private",
      },
      deps,
    );

    check("user lookup error sends fallback text", recorded.sentTexts.length, 1);
    check(
      "user lookup fallback reassures user",
      recorded.sentTexts[0]?.body.includes("your funds are safe"),
      true,
    );
    check("user lookup error does not release claim", recorded.releases.length, 0);
  }
  {
    const { deps, recorded } = makeDeps({
      handleIncomingMessage: async () => {
        throw new Error("agent crashed");
      },
    });

    await handleInbound(
      {
        provider: "telegram",
        externalId: "123456",
        text: "balance",
        messageId: "tg-agent-err-1",
        chatType: "private",
      },
      deps,
    );

    check("agent error sends fallback text", recorded.sentTexts.length, 1);
    check("agent error does not release claim", recorded.releases.length, 0);
  }
  {
    const { deps, recorded } = makeDeps({
      renderResult: async () => {
        throw new Error("channel unreachable");
      },
    });

    await handleInbound(
      {
        provider: "telegram",
        externalId: "123456",
        text: "balance",
        messageId: "tg-render-err-1",
        chatType: "private",
      },
      deps,
    );

    check("render error does not release claim", recorded.releases.length, 0);
    check("render error does not send duplicate fallback", recorded.sentTexts.length, 0);
  }

  console.log(`inbound: ${passed}/${total} passed`);
  if (failures.length) {
    console.error("\nFailures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

void run();
