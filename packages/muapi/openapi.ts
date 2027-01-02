import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

// MuAPI accepts the key in x-api-key (or as a Bearer token). The /app/* routes use web
// session auth, so an API key cannot call them; document.ts drops them.
export const options = {
  source: { url: "https://api.muapi.ai/openapi.json" },
  allowedOrigin: "https://api.muapi.ai",
  securitySchemes: { ApiKeyAuth: { type: "apiKey", in: "header", name: "x-api-key" } },
  fallbackSecurity: [{ ApiKeyAuth: [] }],
  methods: { apiKey: [{ scheme: "ApiKeyAuth", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
