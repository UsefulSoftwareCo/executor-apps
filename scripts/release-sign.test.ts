import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { isSigned, sha256, signList, validFor, type UpdateList } from "./release/sign.ts";

const keys = (type: "ed25519" | "ed448" = "ed25519") => {
  const { publicKey, privateKey } = generateKeyPairSync(type as "ed25519");
  return { secret: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"), shared: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
};

test("only the catalog's key signs a list, and any change to it shows", () => {
  const { secret, shared } = keys();
  const list = signList({ desk: sha256("record") }, secret, 1000);
  assert.equal(isSigned(list, shared), true);
  assert.equal(isSigned({ ...list, signed: list.signed.replace("desk", "dusk") }, shared), false);
  assert.equal(isSigned(list, keys().shared), false);
  const read = JSON.parse(list.signed) as UpdateList;
  assert.deepEqual([read.purpose, read.signedAt, read.expiresAt], ["executor-catalog-updates", 1000, 1000 + validFor]);
  assert.throws(() => signList({}, keys("ed448").secret));
});
