import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

// Rocketadmin's published description has no servers entry; the API lives under /api on app.rocketadmin.com.
export const options = {
  source: { url: "https://app.rocketadmin.com/api/docs-json" },
  allowedOrigin: "https://app.rocketadmin.com",
  baseUrl: "https://app.rocketadmin.com/api",
  // Operations reference an undeclared "bearer" scheme; the API actually reads the key from x-api-key.
  securitySchemes: { bearer: { type: "apiKey", in: "header", name: "x-api-key" } },
  fallbackSecurity: [{ bearer: [] }],
  methods: { apiKey: [{ scheme: "bearer", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
