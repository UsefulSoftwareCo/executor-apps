import type { AppCache, CacheGetOptions } from "apps";

type Json = { [key: string]: unknown };
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const objects = (value: unknown): Json[] => (isObject(value) ? Object.values(value).filter(isObject) : []);

/** Drops the `apiKey` property of an input, also where the input is a choice between several. */
const withoutKey = (schema: unknown): void => {
  if (!isObject(schema)) return;
  if (isObject(schema.properties)) delete schema.properties.apiKey;
  if (Array.isArray(schema.required))
    schema.required = schema.required.filter((name) => name !== "apiKey");
  for (const choices of [schema.allOf, schema.anyOf, schema.oneOf])
    if (Array.isArray(choices)) choices.forEach(withoutKey);
};

/**
 * Binds the document to the `x-api-key` header and drops the `apiKey` query parameter or body
 * property from every operation it has today, so the credential never enters a tool's input. It names
 * no path, so an operation the vendor adds or removes changes only its own tool.
 */
export const adjustDocument = (document: unknown): unknown => {
  if (!isObject(document) || !isObject(document.paths)) return document;
  document.security = [{ apiKeyAuth: [] }];
  // A path's own parameters count for each of its operations.
  for (const operation of objects(document.paths).flatMap((item) => [item, ...objects(item)])) {
    if (Array.isArray(operation.parameters))
      operation.parameters = operation.parameters.filter(
        (parameter) => !(isObject(parameter) && parameter.in === "query" && parameter.name === "apiKey"),
      );
    if (!isObject(operation.requestBody)) continue;
    for (const body of objects(operation.requestBody.content)) withoutKey(body.schema);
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
