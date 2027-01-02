import type { OpenapiToolNamesOptions } from "apps/openapi";

// MailSlurp's own OpenAPI 3 document, served by the API at /v2/api-docs.
export const options = {
  source: { url: "https://api.mailslurp.com/v2/api-docs" },
  allowedOrigin: "https://api.mailslurp.com",
  securitySchemes: { API_KEY: { type: "apiKey", in: "header", name: "x-api-key" } },
  methods: { apiKey: [{ scheme: "API_KEY", field: "token", part: "value", prefix: "" }] },
  oauth: [],
} satisfies OpenapiToolNamesOptions;
