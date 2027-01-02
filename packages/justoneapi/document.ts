import type { AppCache, CacheGetOptions } from "apps";

type Json = { [key: string]: unknown };
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const objects = (value: unknown): Json[] => (isObject(value) ? Object.values(value).filter(isObject) : []);

/**
 * Drops the access token from the inputs of every operation the document has today. It names no
 * path, so an operation the vendor adds or removes changes only its own tool.
 */
export const withoutToken = (document: unknown): unknown => {
  if (!isObject(document)) return document;
  for (const operation of objects(document.paths).flatMap(objects)) {
    if (Array.isArray(operation.parameters))
      operation.parameters = operation.parameters.filter(
        (parameter) => !(isObject(parameter) && parameter.in === "query" && parameter.name === "token"),
      );
    if (!isObject(operation.requestBody)) continue;
    const form = isObject(operation.requestBody.content)
      ? operation.requestBody.content["application/x-www-form-urlencoded"]
      : undefined;
    const schema = isObject(form) ? form.schema : undefined;
    if (!isObject(schema) || !isObject(schema.properties)) continue;
    delete schema.properties.token;
    if (Array.isArray(schema.required))
      schema.required = schema.required.filter((name) => name !== "token");
  }
  return document;
};

/** `apps` refuses a longer document itself, so reading stops there. */
const maxBytes = 40_000_000;

/** A document that is too long, empty or not JSON goes on unchanged, and `apps` says what is wrong. */
const adjust = async (response: Response): Promise<Response> => {
  if (!response.ok || response.body === null) return response;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (bytes <= maxBytes) {
    const chunk = await reader.read();
    if (chunk.done) {
      const unchanged = new Blob(chunks as BlobPart[]);
      try {
        return Response.json(withoutToken(await new Response(unchanged).json()));
      } catch {
        return new Response(unchanged, { status: response.status });
      }
    }
    chunks.push(chunk.value);
    bytes += chunk.value.byteLength;
  }
  await reader.cancel();
  return new Response(new Blob(chunks as BlobPart[]), { status: response.status });
};

/** A cache whose loads, which only ever fetch the vendor's document, receive it without the token. */
export const documentCache = (cache: AppCache): AppCache => {
  const adjusted = <A>(read: CacheGetOptions<A>): CacheGetOptions<A> => ({
    ...read,
    load: (context) =>
      read.load({
        ...context,
        fetch: async (input, init) => adjust(await context.fetch(input, init)),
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
