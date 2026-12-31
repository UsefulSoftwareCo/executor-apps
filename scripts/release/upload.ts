// The order in which a feed reaches the bucket, so that readers only ever see a complete one:
// 1. a throwaway file is written, found and deleted again, so a token that may not do all of that stops here;
// 2. files no index names yet, then files whose content changed; the bucket must then list each as it is here;
// 3. updates.json, then index.json, each confirmed the same way;
// 4. only now the files the new index no longer names are deleted.
// Anything that fails ends the publish with an error. Up to 3 the old index stays live. App files keep their
// names, so a failure within 2 can leave new content under the old index: publish again.
import { createHash } from "node:crypto";

export interface FeedFile {
  readonly body: Uint8Array;
  readonly type: string;
  readonly md5: string;
}

export interface Store {
  /** Every key with the MD5 of its content. */
  readonly list: () => Promise<ReadonlyMap<string, string>>;
  readonly put: (key: string, file: FeedFile) => Promise<void>;
  /** Deletes up to 1,000 keys and names those it could not delete. */
  readonly remove: (keys: ReadonlyArray<string>) => Promise<ReadonlyArray<string>>;
}

/** No index names a key like this. One left behind is deleted by the next publish. */
export const probePrefix = "publish-check/";
const lists = ["updates.json", "index.json"];

const some = (keys: ReadonlyArray<string>) => `${keys.slice(0, 5).join(", ")}${keys.length > 5 ? ` and ${keys.length - 5} more` : ""}`;

const removeAll = async (store: Store, keys: ReadonlyArray<string>) => {
  const kept: string[] = [];
  for (let start = 0; start < keys.length; start += 1000) kept.push(...(await store.remove(keys.slice(start, start + 1000))));
  const listed = keys.length === 0 ? new Map<string, string>() : await store.list();
  for (const key of keys) if (listed.has(key) && !kept.some((text) => text.startsWith(`${key} `))) kept.push(`${key} (still there)`);
  if (kept.length > 0) throw new Error(`${kept.length} of ${keys.length} files could not be deleted: ${some(kept)}`);
};

const confirm = async (store: Store, files: ReadonlyMap<string, FeedFile>, keys: ReadonlyArray<string>) => {
  const listed = await store.list();
  const wrong = keys.filter((key) => listed.get(key) !== files.get(key)!.md5);
  if (wrong.length > 0) throw new Error(`${wrong.length} of ${keys.length} files are not in the bucket as they are here: ${some(wrong)}`);
};

const putAll = async (store: Store, files: ReadonlyMap<string, FeedFile>, keys: ReadonlyArray<string>) => {
  let next = 0;
  let failed: { readonly error: unknown } | undefined;
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (failed === undefined && next < keys.length) {
        const key = keys[next++]!;
        try {
          await store.put(key, files.get(key)!);
        } catch (error) {
          failed ??= { error };
        }
      }
    }),
  );
  if (failed !== undefined) throw failed.error;
};

const probe = async (store: Store) => {
  const key = `${probePrefix}${crypto.randomUUID()}.json`;
  const body = new TextEncoder().encode(JSON.stringify({ purpose: "A publish checks that it may write and delete here." }));
  const file = { body, type: "application/json", md5: createHash("md5").update(body).digest("hex") };
  await store.put(key, file);
  try {
    await confirm(store, new Map([[key, file]]), [key]);
  } finally {
    await removeAll(store, [key]);
  }
};

export const upload = async (store: Store, files: ReadonlyMap<string, FeedFile>) => {
  if (!files.has("index.json")) throw new Error("the feed has no index.json");
  await probe(store);
  const before = await store.list();
  const content = [...files.keys()].filter((key) => !lists.includes(key));
  const added = content.filter((key) => !before.has(key));
  const changed = content.filter((key) => before.has(key) && before.get(key) !== files.get(key)!.md5);
  await putAll(store, files, added);
  await putAll(store, files, changed);
  await confirm(store, files, content);
  const listed = lists.filter((key) => files.has(key));
  for (const key of listed) {
    await store.put(key, files.get(key)!);
    await confirm(store, files, [key]);
  }
  const stale = [...before.keys()].filter((key) => !files.has(key));
  await removeAll(store, stale);
  const uploaded = added.length + changed.length;
  return { uploaded, deleted: stale.length, unchanged: content.length - uploaded };
};
