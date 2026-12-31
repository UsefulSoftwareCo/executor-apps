import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { probePrefix, upload, type FeedFile, type Store } from "./release/upload.ts";

const md5 = (text: string) => createHash("md5").update(text).digest("hex");
const file = (text: string): FeedFile => ({ body: new TextEncoder().encode(text), type: "application/json", md5: md5(text) });
const feed = (files: Record<string, string>) => new Map(Object.entries(files).map(([key, text]) => [key, file(text)]));
const isProbe = (key: string) => key.startsWith(probePrefix);

/** A bucket in memory that writes down what happens to it. `fault` may throw, or say that a call did nothing. */
const bucketOf = (files: Record<string, string>, fault: (what: "put" | "remove", key: string) => "ignored" | "refused" | undefined = () => undefined) => {
  const held = new Map(Object.entries(files).map(([key, text]) => [key, md5(text)]));
  const log: string[] = [];
  const store: Store = {
    list: async () => new Map(held),
    put: async (key, { md5: digest }) => {
      const result = fault("put", key);
      log.push(`put ${isProbe(key) ? "probe" : key}`);
      if (result === undefined) held.set(key, digest);
    },
    remove: async (keys) => {
      assert.ok(keys.length > 0 && keys.length <= 1000);
      const kept: string[] = [];
      for (const key of keys) {
        const result = fault("remove", key);
        log.push(`remove ${isProbe(key) ? "probe" : key}`);
        if (result === "refused") kept.push(`${key} (AccessDenied)`);
        if (result === undefined) held.delete(key);
      }
      return kept;
    },
  };
  return { store, held, log };
};
const live = { "apps/a.json": "a1", "apps/b.json": "b1", "apps/gone.json": "x", "updates.json": "u1", "index.json": "i1" };
const next = { "apps/a.json": "a2", "apps/b.json": "b1", "apps/new.json": "n1", "updates.json": "u2", "index.json": "i2" };
const holds = (held: ReadonlyMap<string, string>, files: Record<string, string>) =>
  assert.deepEqual(Object.fromEntries([...held].toSorted()), Object.fromEntries(Object.entries(files).map(([key, text]) => [key, md5(text)] as const).toSorted()));

test("new files go up first, then changed ones, then the lists, and only then old files go", async () => {
  const { store, held, log } = bucketOf(live);
  assert.deepEqual(await upload(store, feed(next)), { uploaded: 2, deleted: 1, unchanged: 1 });
  assert.deepEqual(log, ["put probe", "remove probe", "put apps/new.json", "put apps/a.json", "put updates.json", "put index.json", "remove apps/gone.json"]);
  holds(held, next);
});

test("a token that may not write or delete stops before anything is touched", async () => {
  const denied = bucketOf(live, (what) => {
    if (what === "put") throw new Error("AccessDenied");
    return undefined;
  });
  await assert.rejects(upload(denied.store, feed(next)), /AccessDenied/u);
  holds(denied.held, live);
  for (const result of ["refused", "ignored"] as const) {
    const { store, held, log } = bucketOf(live, (what) => (what === "remove" ? result : undefined));
    await assert.rejects(upload(store, feed(next)), /1 of 1 files could not be deleted: publish-check\//u);
    assert.deepEqual(log, ["put probe", "remove probe"]);
    holds(new Map([...held].filter(([key]) => !isProbe(key))), live);
  }
});

test("a file that fails or does not arrive keeps the old lists live and deletes nothing", async () => {
  for (const key of ["apps/new.json", "apps/a.json"])
    for (const how of ["throws", "ignored"] as const) {
      const { store, held } = bucketOf(live, (what, at) => {
        if (what !== "put" || at !== key) return undefined;
        if (how === "throws") throw new Error("ExpiredToken");
        return "ignored";
      });
      await assert.rejects(upload(store, feed(next)), how === "throws" ? /ExpiredToken/u : new RegExp(`1 of 3 files are not in the bucket as they are here: ${key}`, "u"));
      assert.deepEqual([held.get("updates.json"), held.get("index.json"), held.has("apps/gone.json")], [md5("u1"), md5("i1"), true]);
      if (key === "apps/new.json" && how === "throws") assert.equal(held.get("apps/a.json"), md5("a1"), "no file in use has changed yet");
    }
});

test("the index stays the old one when the list before it does not arrive", async () => {
  const { store, held } = bucketOf(live, (what, key) => (what === "put" && key === "updates.json" ? "ignored" : undefined));
  await assert.rejects(upload(store, feed(next)), /updates\.json/u);
  assert.equal(held.get("index.json"), md5("i1"));
});

test("a file that cannot be deleted makes the publish fail, with the new index live", async () => {
  for (const result of ["refused", "ignored"] as const) {
    const { store, held } = bucketOf(live, (what, key) => (what === "remove" && key === "apps/gone.json" ? result : undefined));
    await assert.rejects(upload(store, feed(next)), new RegExp(`1 of 1 files could not be deleted: apps/gone\\.json \\(${result === "refused" ? "AccessDenied" : "still there"}\\)`, "u"));
    assert.equal(held.get("index.json"), md5("i2"));
  }
});

test("a throwaway file left behind and thousands of old files are deleted, nothing new is uploaded", async () => {
  const old = Object.fromEntries(Array.from({ length: 2500 }, (_, at) => [`icons/${at}.svg`, `${at}`]));
  const { store, held } = bucketOf({ ...next, ...old, [`${probePrefix}left.json`]: "left" });
  assert.deepEqual(await upload(store, feed(next)), { uploaded: 0, deleted: 2501, unchanged: 3 });
  holds(held, next);
});

test("after a failed upload no worker goes on", async () => {
  const many = Object.fromEntries(Array.from({ length: 200 }, (_, at) => [`apps/${at}.json`, `${at}`]));
  const { store, log } = bucketOf({}, (what, key) => {
    if (what === "put" && key === "apps/0.json") throw new Error("ExpiredToken");
    return undefined;
  });
  await assert.rejects(upload(store, feed({ ...many, "index.json": "i" })), /ExpiredToken/u);
  assert.ok(log.length < 60, `${log.length} calls`);
});
