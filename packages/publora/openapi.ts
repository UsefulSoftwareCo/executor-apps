import type { OpenapiToolNamesOptions } from "apps/openapi";

// API keys are sent in the x-publora-key header.
export const options = {
  source: { url: "https://docs.publora.com/openapi.json" },
  allowedOrigin: "https://api.publora.com",
  securitySchemes: { ApiKeyAuth: { type: "apiKey", in: "header", name: "x-publora-key" } },
  methods: { apiKey: [{ scheme: "ApiKeyAuth", field: "token", part: "value", prefix: "" }] },
  oauth: [],
} satisfies OpenapiToolNamesOptions;
