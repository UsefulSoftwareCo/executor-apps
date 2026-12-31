// How a feed reaches the bucket:
// 0. every file its index and its signed list name must be in the feed, or nothing is touched;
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
  /** Every key with the MD5 of its content. Fails rather than answering with a part. */
  readonly list: () => Promise<ReadonlyMap<string, string>>;
  readonly put: (key: string, file: FeedFile) => Promise<void>;
  /** Deletes up to 1,000 keys and names those it could not delete. */
  readonly remove: (keys: ReadonlyArray<string>) => Promise<ReadonlyArray<string>>;
}

/** No index names a key like this. One left behind is deleted by the next publish. */
export const probePrefix = "publish-check/";
const lists = ["updates.json", "index.json"];

const catalog = "https://catalog.executor.sh/";
/** The file in the bucket that a name in the index leads to, or undefined when it leads elsewhere. */
const fileOf = (name: string) => {
  const { origin, pathname } = new URL(name, catalog);
  return new URL(catalog).origin === origin.replace(/^http:/u, "https:") ? decodeURIComponent(pathname).slice(1) : undefined;
};

/** What the feed's own index and signed list name but the feed does not hold as they say. */
const missing = (files: ReadonlyMap<string, FeedFile>) => {
  const read = (key: string) => JSON.parse(new TextDecoder().decode(files.get(key)!.body));
  const index = read("index.json") as { readonly apps: ReadonlyArray<{ readonly source: string; readonly icons: ReadonlyArray<{ readonly src: string }> }> };
  if (index.apps.length === 0) throw new Error("the feed's index names no app");
  // A reader skips an icon whose address cannot be parsed, so that icon names no file.
  const names = index.apps.flatMap(({ source, icons }) => [source, ...icons.map(({ src }) => src).filter((src) => URL.canParse(src, catalog))]);
  const named = new Set(names.flatMap((name) => fileOf(name) ?? []));
  const signed = JSON.parse((read("updates.json") as { readonly signed: string }).signed) as { readonly apps: Readonly<Record<string, string>> };
  const wrong = Object.entries(signed.apps).flatMap(([id, digest]) => {
    const file = files.get(`updates/${id}.json`);
    return file !== undefined && createHash("sha256").update(file.body).digest("hex") === digest ? [] : [`updates/${id}.json`];
  });
  return [...[...named].filter((key) => !files.has(key) || key.startsWith(probePrefix)), ...wrong];
};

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
  for (const key of lists) if (!files.has(key)) throw new Error(`the feed has no ${key}`);
  const gone = missing(files);
  if (gone.length > 0) throw new Error(`the feed lacks ${gone.length} files its lists name: ${some(gone)}`);
  await probe(store);
  const before = await store.list();
  const content = [...files.keys()].filter((key) => !lists.includes(key));
  const added = content.filter((key) => !before.has(key));
  const changed = content.filter((key) => before.has(key) && before.get(key) !== files.get(key)!.md5);
  await putAll(store, files, added);
  await putAll(store, files, changed);
  await confirm(store, files, content);
  for (const key of lists) {
    await store.put(key, files.get(key)!);
    await confirm(store, files, [key]);
  }
  const stale = [...before.keys()].filter((key) => !files.has(key));
  await removeAll(store, stale);
  const uploaded = added.length + changed.length;
  return { uploaded, deleted: stale.length, unchanged: content.length - uploaded };
};

interface Page {
  readonly Contents?: ReadonlyArray<{ readonly Key?: string | undefined; readonly ETag?: string | undefined }> | undefined;
  readonly IsTruncated?: boolean | undefined;
  readonly KeyCount?: number | undefined;
  readonly NextContinuationToken?: string | undefined;
}

/** Reads a whole S3 listing page by page. An answer that does not say clearly where it ends is an error, not the end. */
export const listAll = async (page: (cursor: string | undefined) => Promise<Page>) => {
  const found = new Map<string, string>();
  const seen = new Set<string>();
  for (let cursor: string | undefined; ; ) {
    const { Contents = [], IsTruncated, KeyCount, NextContinuationToken } = await page(cursor);
    if (KeyCount !== undefined && KeyCount !== Contents.length) throw new Error(`the listing says ${KeyCount} files and names ${Contents.length}`);
    for (const { Key, ETag } of Contents) {
      if (Key === undefined || ETag === undefined) throw new Error("the listing names a file without its name or content hash");
      found.set(Key, ETag.replaceAll('"', ""));
    }
    if (IsTruncated === false) return found;
    if (IsTruncated !== true || !NextContinuationToken || seen.has(NextContinuationToken)) throw new Error("the listing does not say where it goes on");
    seen.add(NextContinuationToken);
    cursor = NextContinuationToken;
  }
};
