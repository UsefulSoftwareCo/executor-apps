import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

// Strale's own OpenAPI document. The x402 pay-per-call routes are paid with USDC instead of an
// API key, so document.ts drops them, and the account lifecycle routes. The remaining /v1 routes are exposed: the BearerAuth ones plus
// the public read-only capability, solution, suggest and verify routes.
export const options = {
  source: { url: "https://api.strale.io/openapi.json" },
  allowedOrigin: "https://api.strale.io",
  securitySchemes: { BearerAuth: { type: "http", scheme: "bearer" } },
  methods: { apiKey: [{ scheme: "BearerAuth", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
