import type { OpenapiToolNamesOptions } from "apps/openapi";

export const options = {
  source: { url: "https://docs.xanguard.tech/openapi.json" },
  allowedOrigin: "https://api.xanguard.tech",
  securitySchemes: {
    xApiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
    dtAuth: { type: "http", scheme: "bearer" },
    bearerAuth: { type: "http", scheme: "bearer" },
  },
  methods: {
    apiKey: [
      { scheme: "xApiKeyAuth", field: "token", part: "value", prefix: "" },
      { scheme: "dtAuth", field: "token", part: "value", prefix: "" },
      { scheme: "bearerAuth", field: "token", part: "value", prefix: "" },
    ],
  },
  oauth: [],
} satisfies OpenapiToolNamesOptions;
