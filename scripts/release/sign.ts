// The one list Executor trusts before it moves an installed app. It names the update record of every
// app by its SHA-256, says when it was signed and when it stops counting, and is signed with a key
// that only the publish job on `main` can read. Access to the bucket alone cannot make one, and an
// old one cannot be put back: Executor keeps the newest `signedAt` it has seen.
//
// Replacing the key: run `bun scripts/release/new-key.ts`, add the public key it prints to Executor's
// list and deploy that, publish once, then remove the old public key from Executor. Between the first
// and the second step Executor refuses the new lists and moves nothing, which is safe; running the
// script again is safe too. If the key may have leaked: first stop updates with Executor's own
// control, which needs no key, then replace the key and remove the old public key in one deploy.
// Every list the old key signed is refused from then on.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

export const purpose = "executor-catalog-updates";
/** The publish job signs again every day, so a list this old means publishing has stopped. */
export const validFor = 7 * 24 * 60 * 60 * 1000;

export interface UpdateList {
  readonly purpose: typeof purpose;
  readonly version: 1;
  /** Milliseconds since 1970. */
  readonly signedAt: number;
  readonly expiresAt: number;
  /** App ID to the SHA-256 of its `updates/<id>.json`. */
  readonly apps: Readonly<Record<string, string>>;
}
export interface SignedList {
  /** The list as JSON text: exactly what the signature covers. */
  readonly signed: string;
  readonly signature: string;
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** `key` is an Ed25519 private key as base64 PKCS #8. */
export const signList = (apps: Readonly<Record<string, string>>, key: string, now = Date.now()): SignedList => {
  const list: UpdateList = { purpose, version: 1, signedAt: now, expiresAt: now + validFor, apps };
  const signed = JSON.stringify(list);
  const secret = createPrivateKey({ key: Buffer.from(key, "base64"), format: "der", type: "pkcs8" });
  if (secret.asymmetricKeyType !== "ed25519") throw new Error("the signing key is not an Ed25519 key");
  return { signed, signature: sign(null, Buffer.from(signed), secret).toString("base64") };
};

/** `key` is the public key as base64 SPKI. */
export const isSigned = ({ signed, signature }: SignedList, key: string) =>
  verify(null, Buffer.from(signed), createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" }), Buffer.from(signature, "base64"));
