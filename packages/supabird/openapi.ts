import type { OpenapiToolNamesOptions } from "apps/openapi";

// API keys are sent as Authorization: Bearer <key>. The document's OAuth scheme is for clients
// SupaBird registers itself, so this app leaves it out.
export const options = {
  source: { url: "https://api.supabird.io/v1/openapi.json" },
  allowedOrigin: "https://api.supabird.io",
  securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
  methods: { apiKey: [{ scheme: "bearerAuth", field: "token", part: "value", prefix: "" }] },
  oauth: [],
} satisfies OpenapiToolNamesOptions;
