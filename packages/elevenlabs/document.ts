import type { AppCache, CacheGetOptions } from "apps";

type Json = { [key: string]: unknown };
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Drops the `xi-api-key` header from the inputs of every operation the document has today, so the
 * account's key is the only one sent, and the redirect to the documentation website. It needs none
 * of them to be there, so an operation ElevenLabs adds or removes changes only its own tool.
 */
export const adjustDocument = (document: unknown): unknown => {
  if (!isObject(document)) return document;
  /** What a reference stands for. One that leads nowhere in this document could hide the key, so it is refused. */
  const resolve = (value: unknown, depth = 0): unknown => {
    if (!isObject(value) || typeof value.$ref !== "string") return value;
    let target: unknown = value.$ref.startsWith("#/") && depth < 20 ? document : undefined;
    for (const part of value.$ref.slice(2).split("/"))
      target = (target as Json | undefined)?.[decodeURIComponent(part).replaceAll("~1", "/").replaceAll("~0", "~")];
    if (target === undefined) throw new Error(`The API description refers to ${value.$ref}, which it does not hold`);
    return resolve(target, depth + 1);
  };
  const isKey = (value: unknown): boolean => {
    const parameter = resolve(value);
    return isObject(parameter) && parameter.in === "header" && String(parameter.name).toLowerCase() === "xi-api-key";
  };
  if (isObject(document.paths)) delete document.paths["/docs"];
  // Every parameter list there is: of an operation, a path, or something only referenced. What goes is decided before
  // anything is changed, because a reference may count places in a list.
  const lists: [Json, unknown[]][] = [];
  const references: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!isObject(value)) return;
    if (typeof value.$ref === "string") references.push(value.$ref);
    if (Array.isArray(value.parameters)) lists.push([value, value.parameters.filter((parameter) => !isKey(parameter))]);
    Object.values(value).forEach(visit);
  };
  visit(document);
  if (references.some((reference) => /\/parameters\/\d+(?:\/|$)/u.test(decodeURIComponent(reference))))
    throw new Error("The API description refers to a place in a parameter list, so the key cannot be taken out safely");
  for (const [owner, parameters] of lists) owner.parameters = parameters;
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
