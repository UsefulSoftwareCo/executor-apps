import type { OpenapiToolNamesOptions } from "apps/openapi";

// Only the api.logo.dev JSON operations are exposed. allowedOrigin skips the img.logo.dev image
// CDN operations (publishable key, image responses) as multiple_hosts.
export const options = {
  source: { url: "https://www.logo.dev/docs/openapi.json" },
  allowedOrigin: "https://api.logo.dev",
  securitySchemes: { secretKey: { type: "http", scheme: "bearer" } },
  methods: { apiKey: [{ scheme: "secretKey", field: "token", part: "value", prefix: "" }] },
  oauth: [],
} satisfies OpenapiToolNamesOptions;
