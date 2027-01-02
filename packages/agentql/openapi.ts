import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

// document.ts keeps only the /v1 operations of the document.
export const options = {
  source: { url: "https://api.agentql.com/openapi.json" },
  baseUrl: "https://api.agentql.com",
  allowedOrigin: "https://api.agentql.com",
  securitySchemes: { APIKeyHeader: { type: "apiKey", name: "X-API-Key", in: "header" } },
  methods: { apiKey: [{ scheme: "APIKeyHeader", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
