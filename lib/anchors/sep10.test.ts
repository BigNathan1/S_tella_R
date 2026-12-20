import assert from "node:assert/strict";
import { Keypair, Networks, WebAuth } from "@stellar/stellar-sdk";
import {
  authenticateWithAnchor,
  discoverAnchorConfig,
  verifyAndSignSep10Challenge,
} from "./sep10";
import { startSep24Withdrawal } from "./sep24";

async function run() {
  const serverKp = Keypair.random();
  const clientKp = Keypair.random();
  const homeDomain = "anchor.example.com";

  // 1. SEP-1 stellar.toml discovery
  const sampleToml = `
SIGNING_KEY="${serverKp.publicKey()}"
WEB_AUTH_ENDPOINT="https://anchor.example.com/auth"
TRANSFER_SERVER_SEP0024="https://anchor.example.com/sep24"
`;
  const anchor = await discoverAnchorConfig(homeDomain, async () => {
    return new Response(sampleToml, { status: 200 });
  });
  assert.equal(anchor.signingKey, serverKp.publicKey());
  assert.equal(anchor.webAuthEndpoint, "https://anchor.example.com/auth");
  assert.equal(anchor.transferServerSep24, "https://anchor.example.com/sep24");

  // 2. Build real SEP-10 challenge & verify + sign
  const challengeXdr = WebAuth.buildChallengeTx(
    serverKp,
    clientKp.publicKey(),
    homeDomain,
    300,
    Networks.TESTNET,
    homeDomain,
  );

  // Wrong network passphrase must fail closed
  assert.throws(() =>
    verifyAndSignSep10Challenge({
      challengeXdr,
      serverSigningKey: serverKp.publicKey(),
      networkPassphrase: Networks.PUBLIC,
      homeDomain,
      clientKeypair: clientKp,
    }),
  );

  // Full SEP-10 auth flow with mocked HTTP
  const jwt = await authenticateWithAnchor({
    anchor,
    clientKeypair: clientKp,
    networkPassphrase: Networks.TESTNET,
    fetchImpl: async (_url, init) => {
      if (!init || init.method !== "POST") {
        return new Response(JSON.stringify({ transaction: challengeXdr }), { status: 200 });
      }
      return new Response(JSON.stringify({ token: "eyJ.mock.jwt" }), { status: 200 });
    },
  });
  assert.equal(jwt, "eyJ.mock.jwt");

  // 3. SEP-24 interactive withdrawal start
  const sep24 = await startSep24Withdrawal({
    anchor,
    jwtToken: jwt,
    assetCode: "USDC",
    account: clientKp.publicKey(),
    amount: "50",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          type: "interactive_customer_info_needed",
          url: "https://anchor.example.com/sep24/interactive?id=tx-1",
          id: "tx-1",
        }),
        { status: 200 },
      ),
  });
  assert.equal(sep24.id, "tx-1");
  assert.ok(sep24.url.startsWith("https://anchor.example.com/sep24/interactive"));

  console.log("[test] lib/anchors/sep10.test.ts passed");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
