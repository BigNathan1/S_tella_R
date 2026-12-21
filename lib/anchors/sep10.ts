import { Keypair, StrKey, WebAuth } from "@stellar/stellar-sdk";

/**
 * SEP-1 (`stellar.toml`) discovery + SEP-10 Web Authentication client.
 *
 * Dynamically discovers `WEB_AUTH_ENDPOINT`, `TRANSFER_SERVER_SEP0024`, and
 * `SIGNING_KEY` from an anchor's `/.well-known/stellar.toml` and verifies the
 * SEP-10 challenge transaction's network passphrase, home domain, and server
 * signature before signing with the user's keypair.
 */

export interface AnchorTomlConfig {
  homeDomain: string;
  signingKey: string;
  webAuthEndpoint: string;
  transferServerSep24: string | null;
}

export function parseAnchorStellarToml(
  homeDomain: string,
  tomlText: string,
): AnchorTomlConfig {
  const getVal = (key: string): string | null => {
    const match = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, "m").exec(tomlText);
    return match ? match[1].trim() : null;
  };

  const signingKey = getVal("SIGNING_KEY");
  const webAuthEndpoint = getVal("WEB_AUTH_ENDPOINT");
  const transferServerSep24 = getVal("TRANSFER_SERVER_SEP0024");

  if (!signingKey || !StrKey.isValidEd25519PublicKey(signingKey)) {
    throw new Error(`Anchor ${homeDomain} stellar.toml missing valid SIGNING_KEY`);
  }
  if (!webAuthEndpoint || !webAuthEndpoint.startsWith("https://")) {
    throw new Error(`Anchor ${homeDomain} stellar.toml missing HTTPS WEB_AUTH_ENDPOINT`);
  }

  return {
    homeDomain,
    signingKey,
    webAuthEndpoint: webAuthEndpoint.replace(/\/$/, ""),
    transferServerSep24: transferServerSep24
      ? transferServerSep24.replace(/\/$/, "")
      : null,
  };
}

export async function discoverAnchorConfig(
  homeDomain: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AnchorTomlConfig> {
  const cleanDomain = homeDomain.replace(/^https?:\/\//, "").replace(/\/.*$/, "").trim();
  const res = await fetchImpl(`https://${cleanDomain}/.well-known/stellar.toml`);
  if (!res.ok) {
    throw new Error(`Failed to fetch stellar.toml from ${cleanDomain} (HTTP ${res.status})`);
  }
  const text = await res.text();
  return parseAnchorStellarToml(cleanDomain, text);
}

/**
 * Verifies a SEP-10 challenge XDR against the anchor's SIGNING_KEY,
 * networkPassphrase, and homeDomain, then signs it with `clientKeypair`.
 */
export function verifyAndSignSep10Challenge(params: {
  challengeXdr: string;
  serverSigningKey: string;
  networkPassphrase: string;
  homeDomain: string;
  clientKeypair: Keypair;
}): string {
  const { tx, clientAccountID } = WebAuth.readChallengeTx(
    params.challengeXdr,
    params.serverSigningKey,
    params.networkPassphrase,
    params.homeDomain,
    params.homeDomain,
  );

  if (clientAccountID !== params.clientKeypair.publicKey()) {
    throw new Error(
      `SEP-10 challenge clientAccountID mismatch: expected ${params.clientKeypair.publicKey()}, got ${clientAccountID}`,
    );
  }

  tx.sign(params.clientKeypair);
  return tx.toXDR();
}

export async function authenticateWithAnchor(params: {
  anchor: AnchorTomlConfig;
  clientKeypair: Keypair;
  networkPassphrase: string;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const challengeUrl = `${params.anchor.webAuthEndpoint}?account=${encodeURIComponent(
    params.clientKeypair.publicKey(),
  )}`;

  const getRes = await fetchImpl(challengeUrl);
  if (!getRes.ok) {
    throw new Error(`SEP-10 challenge fetch failed (HTTP ${getRes.status})`);
  }
  const challengeBody = (await getRes.json()) as { transaction?: string };
  if (!challengeBody.transaction) {
    throw new Error("SEP-10 response missing transaction XDR");
  }

  const signedXdr = verifyAndSignSep10Challenge({
    challengeXdr: challengeBody.transaction,
    serverSigningKey: params.anchor.signingKey,
    networkPassphrase: params.networkPassphrase,
    homeDomain: params.anchor.homeDomain,
    clientKeypair: params.clientKeypair,
  });

  const postRes = await fetchImpl(params.anchor.webAuthEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transaction: signedXdr }),
  });
  if (!postRes.ok) {
    throw new Error(`SEP-10 token exchange failed (HTTP ${postRes.status})`);
  }
  const tokenBody = (await postRes.json()) as { token?: string };
  if (!tokenBody.token) {
    throw new Error("SEP-10 token response missing JWT token");
  }
  return tokenBody.token;
}
