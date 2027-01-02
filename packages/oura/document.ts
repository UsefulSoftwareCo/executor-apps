import type { AppCache, CacheGetOptions } from "apps";

/**
 * The address of Oura's API description as its docs page names it, or undefined. The file name
 * carries the version, and Oura deletes the file of the version before.
 */
export const descriptionPath = (page: string): string | undefined =>
  /["'](\/v2\/static\/json\/openapi-[0-9.]+\.json)["']/u.exec(page)?.[1];

/** A download of Oura's docs page that hands on the description the page names, from the same host. */
export const documentFetch = (load: typeof fetch): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    const page = await load(input, init);
    if (!page.ok) return page;
    const path = descriptionPath(await page.text());
    if (path === undefined) throw new Error("Oura's docs page names no API description");
    return load(new URL(path, "https://cloud.ouraring.com"), init);
  }) as typeof fetch;

/** A cache whose loads, which only ever fetch the description, find it through the docs page. */
export const documentCache = (cache: AppCache): AppCache => {
  const adjusted = <A>(read: CacheGetOptions<A>): CacheGetOptions<A> => ({
    ...read,
    load: (context) =>
      read.load({
        ...context,
        fetch: documentFetch(context.fetch),
      }),
  });
  return {
    get: (read) => cache.get(adjusted(read)),
    revalidate: (read) => cache.revalidate(adjusted(read)),
    read: (key, schema) => cache.read(key, schema),
    readMany: (keys, schema) => cache.readMany(keys, schema),
    write: (entries, retention) => cache.write(entries, retention),
    invalidate: (key) => cache.invalidate(key),
    forAccount: (account) => documentCache(cache.forAccount(account)),
  };
};
