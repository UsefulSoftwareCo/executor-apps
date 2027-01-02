import type { OpenapiToolNamesOptions } from "apps/openapi";

// The published document declares no security scheme: every operation lists the access token as a
// `token` query parameter or form field. document.ts drops that field from each operation, and the
// account token is injected as the `token` query parameter at call time instead, keeping the
// credential out of the tool input schemas.
export const options = {
  source: { url: "https://docs.justoneapi.com/openapi.json" },
  allowedOrigin: "https://api.justoneapi.com",
  securitySchemes: { tokenAuth: { type: "apiKey", in: "query", name: "token" } },
  fallbackSecurity: [{ tokenAuth: [] }],
  methods: { apiKey: [{ scheme: "tokenAuth", field: "token", part: "value", prefix: "" }] },
  oauth: [],
} satisfies OpenapiToolNamesOptions;
