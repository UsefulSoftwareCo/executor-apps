import { defineProvider, jsonSchema, oauth2, ProviderError, query, router } from "apps";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { catalogTools } from "./catalog-tools.ts";

// Shopify's Global Catalog: product search across Shopify stores over its UCP MCP server.
// https://shopify.dev/docs/agents/catalog/global-catalog
const catalogUrl = "https://catalog.shopify.com/api/ucp/mcp";

// Every call must name a public UCP agent profile declaring the catalog capabilities.
// Shopify's hosted sample declares them; https://shopify.dev/docs/agents/get-started/profile
const agentProfile = "https://shopify.dev/ucp/agent-profiles/examples/2026-08-25/valid-with-capabilities.json";

// The JSON-RPC reply to tools/call. A 422 still carries one, such as "UCP discovery failed".
const CatalogReply = Schema.Struct({
  result: Schema.optionalKey(
    Schema.Struct({
      structuredContent: Schema.optionalKey(Schema.Unknown),
      isError: Schema.optionalKey(Schema.Boolean),
      content: Schema.optionalKey(Schema.Array(Schema.Struct({ text: Schema.optionalKey(Schema.String) }))),
    }),
  ),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Number, message: Schema.String })),
});
const decodeCatalogReply = Schema.decodeUnknownEffect(Schema.fromJsonString(CatalogReply));

// A linked catalog key. Executor hands the app an opaque token handle; its outbound proxy swaps in
// the real token.
export interface CatalogKey {
  readonly id: NonNullable<ProviderError["accountId"]>;
  readonly token: string;
}

export interface CatalogCall {
  readonly tool: string;
  readonly catalog: unknown;
  readonly key: CatalogKey | undefined;
}

// One stateless JSON-RPC tools/call per tool call. mcpRouter can't add the required `meta`
// argument, so the tools post directly. Without a token Shopify serves the call anonymously.
export class GlobalCatalog extends Context.Service<
  GlobalCatalog,
  { readonly call: (input: CatalogCall) => Effect.Effect<unknown, ProviderError> }
>()("@executor.sh/shopify/GlobalCatalog", {
  make: Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;

    const call = Effect.fn("shopify.catalog.call")(function* ({ tool, catalog, key }: CatalogCall) {
      yield* Effect.annotateCurrentSpan({ tool });
      const request = HttpClientRequest.post(catalogUrl).pipe(
        HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
        HttpClientRequest.bodyJsonUnsafe({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: tool, arguments: { meta: { "ucp-agent": { profile: agentProfile } }, catalog } },
        }),
        (request) =>
          key === undefined ? request : HttpClientRequest.setHeader(request, "authorization", `Bearer ${key.token}`),
      );
      const response = yield* http.execute(request);
      const { status } = response;
      // Shopify's token response has no expires_in, so Executor keeps the 60-minute token until a
      // call reports it rejected. Naming the key's account lets Executor exchange the key again and
      // retry the call.
      if (status === 401 || status === 403)
        return yield* new ProviderError({ reason: "unauthorized", status, ...(key === undefined ? {} : { accountId: key.id }) });
      if (status === 429) return yield* new ProviderError({ reason: "rate_limited", status });
      if (status >= 500) return yield* new ProviderError({ reason: "unavailable", status });

      // Shopify answers in JSON, or in server-sent events when it picks that transport.
      const text = yield* response.text;
      const data = text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5);
      const reply = yield* decodeCatalogReply(data ?? text);
      if (reply.error !== undefined)
        return yield* new ProviderError({
          reason: "rejected",
          status,
          upstream: { code: reply.error.code, message: reply.error.message },
        });
      if (reply.result?.isError === true)
        return yield* new ProviderError({
          reason: "rejected",
          upstream: {
            code: "tool_error",
            message: (reply.result.content ?? []).map((part) => part.text ?? "").join("\n"),
          },
        });
      return reply.result?.structuredContent ?? null;
    });

    const unavailable = (error: unknown) =>
      Effect.logError("Shopify Global Catalog call failed", error).pipe(
        Effect.andThen(Effect.fail(new ProviderError({ reason: "unavailable" }))),
      );

    return {
      // Transport and decode failures are logged with their detail, then reported as the
      // service being unavailable, the one failure the framework lets the agent act on.
      call: (input) =>
        call(input).pipe(
          Effect.catchTags({
            HttpClientError: (error) => unavailable(error),
            SchemaError: (error) => unavailable(error),
          }),
        ),
    };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}

// The Promise boundary the framework calls. Requests go through the invocation's own fetch, which
// carries Executor's outbound proxy and the call's cancellation.
export const callCatalog = (fetch: typeof globalThis.fetch, signal: AbortSignal, input: CatalogCall) =>
  Effect.runPromise(
    GlobalCatalog.use((catalog) => catalog.call(input)).pipe(
      Effect.provide(GlobalCatalog.layer.pipe(Layer.provide(FetchHttpClient.layer))),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    ),
    { signal },
  );

// A catalog API key moves calls from the anonymous tier to the key's own quota.
export const catalogProvider = defineProvider({
  name: "Shopify Global Catalog",
  hosts: ["catalog.shopify.com"],
  auth: {
    // Client ID and secret of an agent identity: Dev Dashboard, Agents (or Catalogs), Get an API key.
    // Executor exchanges them for a 60-minute token and exchanges again when it expires.
    // https://shopify.dev/docs/agents/get-started/authentication
    oauth: oauth2({
      grant: "client_credentials",
      tokenUrl: "https://api.shopify.com/auth/access_token",
      tokenEndpointAuthMethod: "client_secret_post",
      tokenRequestFormat: "json",
      scopes: [],
    }),
  },
  // The catalog also answers anonymously, so only a call that sends the token proves it: Shopify
  // answers an invalid token with HTTP 401.
  async health({ account, fetch, signal }) {
    await callCatalog(fetch, signal, {
      tool: "search_catalog",
      catalog: { query: "gift", pagination: { limit: 1 } },
      key: { id: account.id, token: account.fields.access_token },
    });
  },
});

// The framework has already checked the input against the tool's schema; this only narrows its type.
const decodeToolInput = Schema.decodeUnknownSync(Schema.Struct({ catalog: Schema.Unknown }));

export const catalogRouter = (key: CatalogKey | undefined) =>
  router(
    Object.fromEntries(
      catalogTools.map(({ name, description, catalog }) => {
        // search_catalog requires one of query, like or filters through a top-level anyOf, which
        // Executor renders as `unknown`, hiding every field. Shopify still enforces it.
        const { anyOf, ...schema } = catalog;
        if (anyOf !== undefined)
          schema.description = `${String(schema.description)} Provide at least one of query (non-empty), like, or filters (non-empty).`;
        return [
          name,
          query(
            {
              description,
              input: jsonSchema({ type: "object", properties: { catalog: schema }, required: ["catalog"] }),
              annotations: { readOnlyHint: true, openWorldHint: true },
            },
            (ctx, input) =>
              callCatalog(ctx.fetch, ctx.signal, { tool: name, catalog: decodeToolInput(input).catalog, key }),
          ),
        ];
      }),
    ),
    {
      title: "Global Catalog",
      description: "Search, look up and read products across Shopify stores in Shopify's Global Catalog.",
    },
  );
