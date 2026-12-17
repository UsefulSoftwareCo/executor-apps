// Test helpers: the routers as the deployed app builds them, with an in-memory cache and a fake upstream.
import { Effect, Schema } from "effect";
import { liveOpenapiRouter, type OpenapiSourceOptions } from "apps/openapi";

type RouterOptions = Omit<OpenapiSourceOptions, "cache" | "signal" | "account" | "fetch">;

const signal = new AbortController().signal;

/** Resolves one tool of a router built from `options`, calling `fetch` for the upstream. */
export const routerTool = (options: RouterOptions, name: string, fetch: typeof globalThis.fetch) => {
  const store = new Map<string, unknown>();
  const key = (value: unknown) => JSON.stringify(value);
  const cache: any = {
    get: async (o: any) => {
      if (!store.has(key(o.key))) store.set(key(o.key), await o.load({ cache, signal, fetch }));
      return store.get(key(o.key));
    },
    revalidate: (o: any) => cache.get(o),
    read: async (k: unknown) => store.get(key(k)),
    readMany: async (keys: unknown[]) => keys.map((k) => store.get(key(k))),
    write: async (entries: { key: unknown; value: unknown }[]) => entries.forEach((e) => store.set(key(e.key), e.value)),
    invalidate: async (k: unknown) => store.delete(key(k)),
    forAccount: () => cache,
  };
  const account = { id: "acc_test", method: "apiKey", fields: { token: "t" } } as never;
  return tool(liveOpenapiRouter({ ...options, cache, signal, account, fetch }), name, fetch);
};

/** Resolves one tool of `router`; its handler's context gets `fetch`. */
export const tool = async (router: object, name: string, fetch: typeof globalThis.fetch) => {
  const declaration = (router as any)[Object.getOwnPropertySymbols(router)[0]!];
  // A generated router resolves its tools; a hand-written one lists them.
  const tool: any = declaration.resolve ? await Effect.runPromise(declaration.resolve(name)) : declaration.children[name];
  if (tool === undefined) throw new Error(`No tool ${name}`);
  return {
    /** Runs the tool; the result is its value or its error as JSON. */
    run: (input: object) =>
      Effect.runPromise(tool.run({ signal, fetch }, input)).then(
        (value) => ({ value }),
        (error) => ({ error: JSON.parse(JSON.stringify(error)) }),
      ),
    /** Checks input as Executor does before a call: "ok", or the decoder's problems. */
    check: (input: unknown) => {
      try {
        Schema.decodeUnknownSync(tool.input)(input);
        return "ok";
      } catch (error) {
        return String((error as Error).message);
      }
    },
  };
};
