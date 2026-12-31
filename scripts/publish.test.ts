import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { listAll, probePrefix, upload, type FeedFile, type Store } from "./release/upload.ts";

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
/** A whole feed: app files and icons with their text, and the two lists that name them. */
const whole = (contents: Record<string, string>, mark: string) => {
  const ids = Object.keys(contents).filter((key) => key.startsWith("apps/")).map((key) => key.slice(5, -5));
  const icons = Object.keys(contents).filter((key) => key.startsWith("icons/"));
  const records = Object.fromEntries(ids.map((id) => [`updates/${id}.json`, `record of ${id}`]));
  const signed = JSON.stringify({ mark, apps: Object.fromEntries(ids.map((id) => [id, createHash("sha256").update(records[`updates/${id}.json`]!).digest("hex")])) });
  return {
    ...contents,
    ...records,
    "updates.json": JSON.stringify({ signed, signature: "" }),
    "index.json": JSON.stringify({ version: 1, mark, apps: ids.map((id, at) => ({ id, source: `apps/${id}.json`, icons: at === 0 ? icons.map((src) => ({ src })) : [{ src: "https://elsewhere.example/icon.svg" }] })) }),
  } as Record<string, string>;
};
const live = whole({ "apps/a.json": "a1", "apps/b.json": "b1", "apps/gone.json": "x" }, "1");
const next = whole({ "apps/a.json": "a2", "apps/b.json": "b1", "apps/new.json": "n1" }, "2");
const holds = (held: ReadonlyMap<string, string>, files: Record<string, string>) =>
  assert.deepEqual(Object.fromEntries([...held].toSorted()), Object.fromEntries(Object.entries(files).map(([key, text]) => [key, md5(text)] as const).toSorted()));

test("new files go up first, then changed ones, then the lists, and only then old files go", async () => {
  const { store, held, log } = bucketOf(live);
  assert.deepEqual(await upload(store, feed(next)), { uploaded: 3, deleted: 2, unchanged: 3 });
  assert.deepEqual(log, ["put probe", "remove probe", "put apps/new.json", "put updates/new.json", "put apps/a.json", "put updates.json", "put index.json", "remove apps/gone.json", "remove updates/gone.json"]);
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
      await assert.rejects(upload(store, feed(next)), how === "throws" ? /ExpiredToken/u : new RegExp(`1 of 6 files are not in the bucket as they are here: ${key}`, "u"));
      assert.deepEqual([held.get("updates.json"), held.get("index.json"), held.has("apps/gone.json")], [md5(live["updates.json"]!), md5(live["index.json"]!), true]);
      if (key === "apps/new.json" && how === "throws") assert.equal(held.get("apps/a.json"), md5("a1"), "no file in use has changed yet");
    }
});

test("the index stays the old one when the list before it does not arrive", async () => {
  const { store, held } = bucketOf(live, (what, key) => (what === "put" && key === "updates.json" ? "ignored" : undefined));
  await assert.rejects(upload(store, feed(next)), /updates\.json/u);
  assert.equal(held.get("index.json"), md5(live["index.json"]!));
});

test("a file that cannot be deleted makes the publish fail, with the new index live", async () => {
  for (const result of ["refused", "ignored"] as const) {
    const { store, held } = bucketOf(live, (what, key) => (what === "remove" && key === "apps/gone.json" ? result : undefined));
    await assert.rejects(upload(store, feed(next)), new RegExp(`1 of 2 files could not be deleted: apps/gone\\.json \\(${result === "refused" ? "AccessDenied" : "still there"}\\)`, "u"));
    assert.equal(held.get("index.json"), md5(next["index.json"]!));
  }
});

test("a throwaway file left behind and thousands of old files are deleted, nothing new is uploaded", async () => {
  const old = Object.fromEntries(Array.from({ length: 2500 }, (_, at) => [`icons/${at}.svg`, `${at}`]));
  const { store, held } = bucketOf({ ...next, ...old, [`${probePrefix}left.json`]: "left" });
  assert.deepEqual(await upload(store, feed(next)), { uploaded: 0, deleted: 2501, unchanged: 6 });
  holds(held, next);
});

test("after a failed upload no worker goes on", async () => {
  const many = Object.fromEntries(Array.from({ length: 200 }, (_, at) => [`apps/${at}.json`, `${at}`]));
  const { store, log } = bucketOf({}, (what, key) => {
    if (what === "put" && key === "apps/0.json") throw new Error("ExpiredToken");
    return undefined;
  });
  await assert.rejects(upload(store, feed(whole(many, "1"))), /ExpiredToken/u);
  assert.ok(log.length < 60, `${log.length} calls`);
});

test("a feed that lacks what its own lists name touches nothing", async () => {
  /** The next feed with one more icon, by any address a feed may give it. */
  const linked = (src: string) => {
    const index = JSON.parse(next["index.json"]!);
    index.apps[0].icons.push({ src });
    return { ...next, "index.json": JSON.stringify(index) };
  };
  const { "apps/a.json": _source, ...noSource } = next;
  const { "updates/new.json": _record, ...noRecord } = next;
  const { "updates.json": _signed, ...noSigned } = next;
  const { "index.json": _index, ...noIndex } = next;
  const iconic = whole({ "apps/a.json": "a2", "icons/1.svg": "<svg/>" }, "3");
  const { "icons/1.svg": _icon, ...noIcon } = iconic;
  for (const [files, says] of [
    [noSource, /lacks 1 files its lists name: apps\/a\.json/u],
    [noIcon, /icons\/1\.svg/u],
    [noRecord, /updates\/new\.json/u],
    [{ ...next, "updates/new.json": "another record" }, /updates\/new\.json/u],
    [noSigned, /has no updates\.json/u],
    [noIndex, /has no index\.json/u],
    [whole({}, "4"), /names no app/u],
    [linked("https://catalog.executor.sh/icons/old.svg"), /lacks 1 files its lists name: icons\/old\.svg/u],
    [linked("https://CATALOG.executor.sh:443/icons/old.svg?v=2#x"), /icons\/old\.svg/u],
    [linked("http://catalog.executor.sh/icons/old.svg"), /icons\/old\.svg/u],
    [linked("//catalog.executor.sh/icons/old.svg"), /icons\/old\.svg/u],
    [linked("icons/../icons/%6Fld.svg"), /icons\/old\.svg/u],
    [{ ...linked(`${probePrefix}x.json`), [`${probePrefix}x.json`]: "x" }, /publish-check\/x\.json/u],
  ] as const) {
    const { store, held, log } = bucketOf(live);
    await assert.rejects(upload(store, feed(files as Record<string, string>)), says);
    assert.deepEqual(log, []);
    holds(held, live);
  }
  const { store } = bucketOf({});
  assert.equal((await upload(store, feed(iconic))).uploaded, 3);
  for (const src of ["https://catalog.executor.sh/apps/b.json", "https://elsewhere.example/icons/old.svg", "data:image/svg+xml,x", "https://[oops/icon.svg"])
    assert.equal((await upload(bucketOf(live).store, feed(linked(src)))).uploaded, 3, src);
});

test("a listing is read to its end, and one that does not say where it ends is an error", async () => {
  const of = (Key: string) => ({ Key, ETag: `"${md5(Key)}"` });
  const pages: Record<string, Awaited<ReturnType<Parameters<typeof listAll>[0]>>> = {
    start: { Contents: [of("a"), of("b")], KeyCount: 2, IsTruncated: true, NextContinuationToken: "two" },
    two: { Contents: [of("c")], KeyCount: 1, IsTruncated: false },
  };
  assert.deepEqual([...(await listAll(async (cursor) => pages[cursor ?? "start"]!))], [["a", md5("a")], ["b", md5("b")], ["c", md5("c")]]);
  assert.equal((await listAll(async () => ({ IsTruncated: false, KeyCount: 0 }))).size, 0);
  for (const [answer, says] of [
    [{ Contents: [of("a")], IsTruncated: true }, /where it goes on/u],
    [{ Contents: [of("a")], IsTruncated: true, NextContinuationToken: "again" }, /where it goes on/u],
    [{ Contents: [of("a")] }, /where it goes on/u],
    [{ Contents: [of("a")], KeyCount: 2, IsTruncated: false }, /says 2 files and names 1/u],
    [{ Contents: [{ Key: "a" }], IsTruncated: false }, /without its name or content hash/u],
  ] as const)
    await assert.rejects(listAll(async () => answer), says);
});
