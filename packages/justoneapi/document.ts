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
    for (const { schema } of objects(operation.requestBody.content)) {
      if (!isObject(schema) || !isObject(schema.properties)) continue;
      delete schema.properties.token;
      if (Array.isArray(schema.required))
        schema.required = schema.required.filter((name) => name !== "token");
    }
  }
  return document;
};

/** A cache whose loads, which only ever fetch the vendor's document, receive it without the token. */
export const documentCache = (cache: AppCache): AppCache => {
  const adjusted = <A>(read: CacheGetOptions<A>): CacheGetOptions<A> => ({
    ...read,
    load: (context) =>
      read.load({
        ...context,
        fetch: async (input, init) => {
          const response = await context.fetch(input, init);
          return response.ok ? Response.json(withoutToken(await response.json())) : response;
        },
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
