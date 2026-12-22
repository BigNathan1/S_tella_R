import assert from "node:assert/strict";
import {
  connectLobstrWallet,
  connectMetaMaskStellar,
  connectVarialWallet,
  createPasskeyCredential,
  detectAvailableWallets,
} from "./wallets-kit";

/**
 * wallets-kit tests. Runner-free — run with `pnpm test`.
 * Browser providers are mocked on globalThis.window; navigator is mocked via
 * defineProperty because Node 21+ exposes it as a getter.
 */

const G_KEY = "GC3FNZPBFMOPMQSVREPP7IDAUYTTRW2RZNWI7VZO7ANW33OG5P2STLAQ";

const g = globalThis as Record<string, unknown>;
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

function setWindow(win: Record<string, unknown> | undefined): void {
  if (win === undefined) delete g.window;
  else g.window = win;
}

function setNavigator(nav: unknown): void {
  Object.defineProperty(globalThis, "navigator", {
    value: nav,
    configurable: true,
    writable: true,
  });
}

function reset(): void {
  delete g.window;
  if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
  else delete g.navigator;
}

function detected(id: string): boolean {
  const w = detectAvailableWallets().find((x) => x.id === id);
  assert.ok(w, `wallet ${id} should be listed`);
  return w.detected;
}

async function rejects(p: Promise<unknown>, re: RegExp, label: string) {
  await assert.rejects(p, re, label);
}

async function run() {
  // ── detectAvailableWallets ────────────────────────────────────────────
  setWindow(undefined);
  {
    const list = detectAvailableWallets();
    assert.deepEqual(
      list.map((w) => w.id),
      ["passkey-demo", "varial", "metamask-stellar", "lobstr"],
    );
    assert.ok(list.every((w) => !w.detected), "SSR: nothing detected");
  }

  setWindow({});
  assert.equal(detected("varial"), false);
  assert.equal(detected("metamask-stellar"), false);
  assert.equal(detected("lobstr"), false);
  assert.equal(detected("passkey-demo"), false);

  // Varial is detected through any of its three injected names.
  for (const key of ["varial", "freighterApi", "freighter"]) {
    setWindow({ [key]: {} });
    assert.equal(detected("varial"), true, `varial via window.${key}`);
    assert.equal(
      detectAvailableWallets().find((w) => w.id === "varial")?.badge,
      "Detected",
    );
  }

  // MetaMask requires isMetaMask, not just any ethereum provider.
  setWindow({ ethereum: { request: async () => null } });
  assert.equal(detected("metamask-stellar"), false);
  setWindow({ ethereum: { isMetaMask: true, request: async () => null } });
  assert.equal(detected("metamask-stellar"), true);

  setWindow({ lobstrSigner: {} });
  assert.equal(detected("lobstr"), true);

  setWindow({ PublicKeyCredential: class {} });
  assert.equal(detected("passkey-demo"), true);
  assert.equal(
    detectAvailableWallets().find((w) => w.id === "passkey-demo")?.badge,
    "Recommended",
  );

  // ── Varial ────────────────────────────────────────────────────────────
  setWindow({});
  await rejects(connectVarialWallet("TESTNET"), /Varial \(Freighter\) extension not detected/, "varial missing");

  setWindow({ varial: { requestAccess: async () => ({ address: G_KEY }) } });
  assert.deepEqual(await connectVarialWallet("PUBLIC"), {
    id: "varial",
    name: "Varial (Freighter)",
    publicKey: G_KEY,
    network: "PUBLIC",
  });

  setWindow({ freighter: { requestAccess: async () => G_KEY } });
  assert.equal((await connectVarialWallet("TESTNET")).publicKey, G_KEY, "string requestAccess");

  setWindow({ freighterApi: { getAddress: async () => ({ address: G_KEY }) } });
  assert.equal((await connectVarialWallet("TESTNET")).publicKey, G_KEY, "getAddress fallback");

  setWindow({ varial: { getPublicKey: async () => G_KEY } });
  assert.equal((await connectVarialWallet("TESTNET")).publicKey, G_KEY, "getPublicKey fallback");

  setWindow({ varial: { requestAccess: async () => ({ address: "", error: "User declined access" }) } });
  await rejects(connectVarialWallet("TESTNET"), /User declined access/, "varial surfaces wallet error");

  setWindow({ varial: { requestAccess: async () => ({ address: "0xNotStellar" }) } });
  await rejects(connectVarialWallet("TESTNET"), /valid Stellar G\.\.\. public key/, "varial invalid key");

  setWindow({ varial: {} });
  await rejects(connectVarialWallet("TESTNET"), /valid Stellar G\.\.\. public key/, "varial no methods");

  // ── MetaMask Stellar Snap ─────────────────────────────────────────────
  setWindow({});
  await rejects(connectMetaMaskStellar("TESTNET"), /MetaMask not detected/, "metamask missing");

  {
    const calls: Array<{ method: string; params?: unknown }> = [];
    setWindow({
      ethereum: {
        isMetaMask: true,
        request: async (args: { method: string; params?: unknown }) => {
          calls.push(args);
          return args.method === "wallet_invokeSnap" ? { publicKey: G_KEY } : {};
        },
      },
    });
    const w = await connectMetaMaskStellar("PUBLIC");
    assert.deepEqual(w, { id: "metamask-stellar", name: "MetaMask Stellar", publicKey: G_KEY, network: "PUBLIC" });
    assert.deepEqual(calls.map((c) => c.method), ["wallet_requestSnaps", "wallet_invokeSnap"]);
    const invoke = calls[1].params as { snapId: string; request: { params: { network: string } } };
    assert.equal(invoke.snapId, "npm:@stellar/metamask-stellar-snap");
    assert.equal(invoke.request.params.network, "mainnet");

    await connectMetaMaskStellar("TESTNET");
    const last = calls[calls.length - 1].params as { request: { params: { network: string } } };
    assert.equal(last.request.params.network, "testnet");
  }

  setWindow({ ethereum: { isMetaMask: true, request: async (a: { method: string }) => (a.method === "wallet_invokeSnap" ? G_KEY : {}) } });
  assert.equal((await connectMetaMaskStellar("TESTNET")).publicKey, G_KEY, "plain string result");

  setWindow({ ethereum: { isMetaMask: true, request: async (a: { method: string }) => (a.method === "wallet_invokeSnap" ? { publicKey: "BAD" } : {}) } });
  await rejects(connectMetaMaskStellar("TESTNET"), /did not return a valid Stellar public key/, "metamask invalid key");

  setWindow({ ethereum: { isMetaMask: true, request: async (a: { method: string }) => (a.method === "wallet_invokeSnap" ? null : {}) } });
  await rejects(connectMetaMaskStellar("TESTNET"), /did not return a valid Stellar public key/, "metamask null result");

  setWindow({ ethereum: { isMetaMask: true, request: async () => { throw new Error("Snap install rejected"); } } });
  await rejects(connectMetaMaskStellar("TESTNET"), /Snap install rejected/, "metamask propagates user rejection");

  // ── LOBSTR ────────────────────────────────────────────────────────────
  setWindow({});
  await rejects(connectLobstrWallet("TESTNET"), /LOBSTR Signer extension not detected/, "lobstr missing");

  setWindow({ lobstrSigner: {} });
  await rejects(connectLobstrWallet("TESTNET"), /LOBSTR Signer extension not detected/, "lobstr without getPublicKey");

  setWindow({ lobstrSigner: { getPublicKey: async () => G_KEY } });
  assert.deepEqual(await connectLobstrWallet("TESTNET"), {
    id: "lobstr",
    name: "LOBSTR Signer",
    publicKey: G_KEY,
    network: "TESTNET",
  });

  setWindow({ lobstrSigner: { getPublicKey: async () => "SNOTAPUBLICKEY" } });
  await rejects(connectLobstrWallet("TESTNET"), /did not return a valid Stellar public key/, "lobstr invalid key");

  setWindow({ lobstrSigner: { getPublicKey: async () => "" } });
  await rejects(connectLobstrWallet("TESTNET"), /did not return a valid Stellar public key/, "lobstr empty key");

  // ── Passkey (CAP-0051) ────────────────────────────────────────────────
  // No window: deterministic-format simulated credential.
  setWindow(undefined);
  {
    const r = await createPasskeyCredential("alice");
    assert.equal(r.attestationMode, "simulated-p256");
    assert.match(r.credentialId, /^demo_[A-Za-z0-9_-]+$/);
  }

  // WebAuthn available: uses the authenticator's rawId, ES256, rp from hostname.
  {
    const rawId = new Uint8Array([251, 255, 254, 1, 2, 3]).buffer;
    let captured: { publicKey: { rp: { id: string }; pubKeyCredParams: Array<{ alg: number }>; user: { name: string } } } | undefined;
    setWindow({ PublicKeyCredential: class {}, location: { hostname: "s-tella-r.vercel.app" } });
    setNavigator({
      credentials: {
        create: async (opts: typeof captured) => {
          captured = opts;
          return { rawId };
        },
      },
    });
    const r = await createPasskeyCredential("  alice  ");
    assert.equal(r.attestationMode, "webauthn-p256");
    assert.equal(r.credentialId, "-__-AQID", "base64url, no padding");
    assert.equal(captured?.publicKey.rp.id, "s-tella-r.vercel.app");
    assert.equal(captured?.publicKey.pubKeyCredParams[0].alg, -7);
    assert.equal(captured?.publicKey.user.name, "alice@tella.cash");

    // Blank handle falls back to the demo handle.
    await createPasskeyCredential("   ");
    assert.equal(captured?.publicKey.user.name, "judge-demo@tella.cash");
  }

  // User cancels the biometric prompt: graceful simulated fallback, no throw.
  setNavigator({ credentials: { create: async () => { throw new Error("NotAllowedError"); } } });
  assert.equal((await createPasskeyCredential("alice")).attestationMode, "simulated-p256");

  // Authenticator returns null: simulated fallback.
  setNavigator({ credentials: { create: async () => null } });
  assert.equal((await createPasskeyCredential("alice")).attestationMode, "simulated-p256");

  reset();
  console.log("wallets-kit tests passed");
}

run().catch((e) => {
  reset();
  console.error(e);
  process.exit(1);
});
