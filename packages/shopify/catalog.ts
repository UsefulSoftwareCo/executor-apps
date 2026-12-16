import { defineProvider, jsonSchema, oauth2, ProviderError, query, router } from "apps";
import { catalogTools } from "./catalog-tools.ts";

// Shopify's Global Catalog: product search across Shopify stores over its UCP MCP server.
// https://shopify.dev/docs/agents/catalog/global-catalog
const catalogUrl = "https://catalog.shopify.com/api/ucp/mcp";

// Every call must name a public UCP agent profile declaring the catalog capabilities.
// Shopify's hosted sample declares them; https://shopify.dev/docs/agents/get-started/profile
const agentProfile = "https://shopify.dev/ucp/agent-profiles/examples/2026-08-25/valid-with-capabilities.json";

type Message = {
  result?: { structuredContent?: unknown; content?: unknown; isError?: boolean };
  error?: { code: number; message: string };
};

// One stateless JSON-RPC tools/call. mcpRouter can't add the required `meta` argument, so the
// tools post directly. Without a token Shopify serves the call anonymously at its lowest rate limit.
export const callCatalog = async (
  fetch: typeof globalThis.fetch,
  signal: AbortSignal,
  name: string,
  catalog: unknown,
  token?: string,
): Promise<unknown> => {
  const response = await fetch(catalogUrl, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: { meta: { "ucp-agent": { profile: agentProfile } }, catalog } },
    }),
  });
  if (response.status === 401 || response.status === 403)
    throw new ProviderError({ reason: "unauthorized", status: response.status });
  if (response.status === 429) throw new ProviderError({ reason: "rate_limited", status: 429 });
  if (response.status >= 500) throw new ProviderError({ reason: "unavailable", status: response.status });
  // A 422 still carries a JSON-RPC error body, such as "UCP discovery failed".
  const text = await response.text();
  const data = text
    .split("\n")
    .find((line) => line.startsWith("data:"))
    ?.slice(5);
  const message = JSON.parse(data ?? text) as Message;
  if (message.error !== undefined)
    throw new ProviderError({
      reason: "rejected",
      status: response.status,
      upstream: { code: message.error.code, message: message.error.message },
    });
  if (message.result?.isError === true) {
    const content = Array.isArray(message.result.content) ? (message.result.content as { text?: unknown }[]) : [];
    throw new ProviderError({
      reason: "rejected",
      upstream: { code: "tool_error", message: content.map((part) => String(part.text ?? "")).join("\n") },
    });
  }
  return message.result?.structuredContent ?? null;
};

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
    await callCatalog(fetch, signal, "search_catalog", { query: "gift", pagination: { limit: 1 } }, account.fields.access_token);
  },
});

export const catalogRouter = (token: string | undefined) =>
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
            (ctx, input) => callCatalog(ctx.fetch, ctx.signal, name, (input as { catalog: unknown }).catalog, token) as never,
          ),
        ];
      }),
    ),
    {
      title: "Global Catalog",
      description: "Search, look up and read products across Shopify stores in Shopify's Global Catalog.",
    },
  );
