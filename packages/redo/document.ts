import type { AppCache, CacheGetOptions } from "apps";

type Json = { [key: string]: unknown };
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Operations that work without an account. The vendor may remove any of them. */
const publicOperations = [
  "get /stores/{storeId}/customer-portal",
  "get /stores/{storeId}/coverage-info",
  "get /stores/{storeId}/checkout-buttons-ui",
  "post /stores/{storeId}/coverage-products",
];

/** Keeps the account's credential off the public operations the document still has. */
export const adjustDocument = (document: unknown): unknown => {
  if (!isObject(document) || !isObject(document.paths)) return document;
  for (const entry of publicOperations) {
    const [method, path] = entry.split(" ") as [string, string];
    const item = document.paths[path];
    const operation = isObject(item) ? item[method] : undefined;
    if (isObject(operation)) operation.security = [];
  }
  return document;
};

/** `apps` refuses a longer document itself, so reading stops there. */
const maxBytes = 40_000_000;

/** A document that is too long goes on unchanged, and `apps` refuses it. */
const adjust = async (response: Response): Promise<Response> => {
  if (!response.ok || response.body === null) return response;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (bytes <= maxBytes) {
    const chunk = await reader.read();
    if (chunk.done) {
      let document: unknown;
      try {
        document = await new Response(new Blob(chunks as BlobPart[])).json();
      } catch {
        // What cannot be adjusted must not become tools, even if `apps` could read it, such as YAML.
        throw new Error("The API description is not JSON, so its tools cannot be prepared");
      }
      return Response.json(adjustDocument(document));
    }
    chunks.push(chunk.value);
    bytes += chunk.value.byteLength;
  }
  await reader.cancel();
  return new Response(new Blob(chunks as BlobPart[]), { status: response.status });
};

/** A download that hands on the vendor's document adjusted. */
export const documentFetch = (load: typeof fetch): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) => adjust(await load(input, init))) as typeof fetch;

/** A cache whose loads, which only ever fetch the vendor's document, receive it adjusted. */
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
