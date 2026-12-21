import assert from "node:assert/strict";
import {
  deriveSep0005Keypair,
  isValidMnemonicFormat,
  parseWalletSecretInput,
} from "./sep0005";

// Official SEP-0005 Test Vector 1 (12-word mnemonic, matches Freighter / Lobstr)
// https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0005.md#test-cases
const VECTOR_1_MNEMONIC =
  "illness spike retreat truth genius clock brain pass fit cave bargain toe";

const kp0 = deriveSep0005Keypair(VECTOR_1_MNEMONIC, 0);
assert.equal(
  kp0.publicKey(),
  "GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6",
  "SEP-0005 vector 1 index 0 public key mismatch",
);
assert.equal(
  kp0.secret(),
  "SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN",
  "SEP-0005 vector 1 index 0 secret key mismatch",
);

const kp1 = deriveSep0005Keypair(VECTOR_1_MNEMONIC, 1);
assert.equal(
  kp1.publicKey(),
  "GBAW5XGWORWVFE2XTJYDTLDHXTY2Q2MO73HYCGB3XMFMQ562Q2W2GJQX",
  "SEP-0005 vector 1 index 1 public key mismatch",
);
assert.ok(kp1.secret().startsWith("S") && kp1.secret().length === 56);

// Deterministic 24-word mnemonic derivation (m/44'/148'/0')
const VECTOR_2_MNEMONIC =
  "bench hurt jump file august wise shallow faculty impulse spring exact slush walnut mean kitchen jurassic bacon subtle coconut hint desktop spider horizontal laptop";
const kp2 = deriveSep0005Keypair(VECTOR_2_MNEMONIC, 0);
assert.equal(
  kp2.publicKey(),
  "GDY5RDLP45Z6WGOTPES27S4GWL23R7IGFCUJRK3DTQGWFQCCYBPX4SCO",
  "24-word mnemonic index 0 public key mismatch",
);
assert.equal(
  kp2.secret(),
  "SAG37BMZD6ERNXQ7I5SH43ZS3OSZK4QNXQCCIJJ763D56YIQKWSELP3J",
  "24-word mnemonic index 0 secret key mismatch",
);

// parseWalletSecretInput handles both mnemonic and S... secret key
const parsedMnemonic = parseWalletSecretInput(`  ${VECTOR_1_MNEMONIC.toUpperCase()}  `);
assert.equal(parsedMnemonic.source, "mnemonic");
assert.equal(parsedMnemonic.publicKey, kp0.publicKey());
assert.equal(parsedMnemonic.secretKey, kp0.secret());

const parsedSecret = parseWalletSecretInput(kp0.secret());
assert.equal(parsedSecret.source, "secret_key");
assert.equal(parsedSecret.publicKey, kp0.publicKey());
assert.equal(parsedSecret.secretKey, kp0.secret());

// Validation rejects malformed inputs
assert.equal(isValidMnemonicFormat("too few words"), false);
assert.throws(() => parseWalletSecretInput("not-a-valid-key"));
assert.throws(() => deriveSep0005Keypair(VECTOR_1_MNEMONIC, -1));

console.log("[test] lib/wallet/sep0005.test.ts passed");
