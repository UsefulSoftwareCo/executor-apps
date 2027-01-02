import type { OpenapiToolNamesOptions } from "apps/openapi";
import document from "./document.json" with { type: "json" };

type Document = Extract<OpenapiToolNamesOptions["source"], { document: unknown }>["document"];

// Mural publishes its definition only one operation per page of its docs site. scripts/vendor-openapi.ts puts them
// together and records the source in info.x-executor-source. The definition's server URL carries a {version} variable, so the base URL is pinned to v1.
export const options = {
  source: { document: document as unknown as Document },
  allowedOrigin: "https://app.mural.co",
  baseUrl: "https://app.mural.co/api/public/v1",
  securitySchemes: { oauth2: { type: "http", scheme: "bearer" } },
  fallbackSecurity: [{ oauth2: [] }],
  methods: {
    oauth: [{ scheme: "oauth2", field: "access_token", part: "value", prefix: "" }],
  },
  oauth: [],
} satisfies OpenapiToolNamesOptions;
