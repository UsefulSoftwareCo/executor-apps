import type { OpenapiToolNamesOptions } from "apps/openapi";

// PagerDuty's official REST API v2 description. API keys are sent as `Token token=<key>`;
// OAuth access tokens are sent as bearer tokens.
export const options = {
  source: {
    url: "https://raw.githubusercontent.com/PagerDuty/api-schema/main/reference/REST/openapiv3.json",
  },
  allowedOrigin: "https://api.pagerduty.com",
  securitySchemes: {
    api_key: { type: "apiKey", in: "header", name: "Authorization" },
    oauth2: { type: "http", scheme: "bearer" },
  },
  fallbackSecurity: [{ api_key: [] }],
  methods: {
    apiKey: [{ scheme: "api_key", field: "token", part: "value", prefix: "Token token=" }],
    oauth: [{ scheme: "oauth2", field: "access_token", part: "value", prefix: "" }],
  },
  oauth: [],
  // The document asks for the API key alone. PagerDuty takes an OAuth token on the same operations, and
  // without this an account that signed in with OAuth has no tools.
  patches: [{ op: "add", path: "/security", value: [{ api_key: [] }, { oauth2: [] }] as never }],
} satisfies OpenapiToolNamesOptions;
