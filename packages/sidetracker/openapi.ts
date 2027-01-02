import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

// Sidetracker's description declares no servers and names its scheme "tokenAuth" in the
// components but "TokenAuth" on operations; both map to `Authorization: Token <key>`.
// The address answers in JSON, which document.ts reads, only when asked for it.
export const options = {
  source: { url: "https://app.sidetracker.io/api/schema?format=json" },
  allowedOrigin: "https://app.sidetracker.io",
  baseUrl: "https://app.sidetracker.io",
  securitySchemes: {
    tokenAuth: { type: "apiKey", in: "header", name: "Authorization" },
    TokenAuth: { type: "apiKey", in: "header", name: "Authorization" },
  },
  fallbackSecurity: [{ TokenAuth: [] }],
  methods: { apiKey: [{ scheme: "TokenAuth", field: "token", part: "value", prefix: "Token " }] },
  oauth: [],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
