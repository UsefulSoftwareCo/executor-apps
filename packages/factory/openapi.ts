import { decodeJson, json, record } from "apps";
import type { OpenapiToolNamesOptions } from "apps/openapi";
import { readOnlyPosts, regionOrigin, rewriteSpec, specUrl, unmatchedNotes } from "./spec.ts";

export const securitySchemes = {
  BearerAuth: { type: "http", scheme: "bearer" },
  ApiKeyAuth: { type: "http", scheme: "bearer" },
};

/** Both schemes take the account's API key as the Bearer token. */
export const methods = {
  apiKey: [
    { scheme: "BearerAuth", field: "token", part: "value", prefix: "" },
    { scheme: "ApiKeyAuth", field: "token", part: "value", prefix: "" },
  ],
} as const;

export const kinds = Object.fromEntries(readOnlyPosts.map((operationId) => [operationId, "query" as const]));

// Used only by scripts/tools.ts (index.ts loads and caches the document itself): rewrites the
// spec the same way, so the tool count matches what an account sees.
// SAFETY: scripts/tools.ts calls this only as a plain fetch; `preconnect` is never used.
const rewritingFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  const response = await fetch(request);
  if (request.url !== specUrl) return response;
  const document = await decodeJson(response, record(json()));
  const unmatched = unmatchedNotes(document);
  if (unmatched.length > 0) process.stderr.write(`factory: notes.ts names operations Factory's spec no longer has: ${unmatched.join(", ")}\n`);
  return Response.json(rewriteSpec(document), { status: response.status });
}) as typeof fetch;

// Factory publishes its API's OpenAPI document at https://api.factory.ai/api/v0/openapi.json; the
// EU host serves the same bytes (research P11). Keys go in `Authorization: Bearer`.
export const options = {
  source: { url: specUrl },
  fetch: rewritingFetch,
  allowedOrigin: regionOrigin("us"),
  securitySchemes,
  methods,
  oauth: [],
  kinds,
} satisfies OpenapiToolNamesOptions;
