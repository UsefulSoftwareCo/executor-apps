import type { OpenapiToolNamesOptions } from "apps/openapi";

// Docupilot's V2 document declares an apiKey scheme on the Authorization header. Its help docs
// send the base64 of "key:secret" as a Bearer token, so the prefix is "Bearer ".
export const options = {
  source: { url: "https://api.docupilot.app/api/v2/schema/" },
  allowedOrigin: "https://api-us1.docupilot.app",
  securitySchemes: { tokenAuth: { type: "apiKey", in: "header", name: "Authorization" } },
  // The account's credential also goes to an operation that declares no security.
  fallbackSecurity: [{ tokenAuth: [] }],
  methods: { apiKey: [{ scheme: "tokenAuth", field: "token", part: "value", prefix: "Bearer " }] },
  oauth: [],
} satisfies OpenapiToolNamesOptions;
