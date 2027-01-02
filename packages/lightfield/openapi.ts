import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

// Lightfield's own description, served by its docs site.
export const options = {
  source: {
    url: "https://docs.lightfield.app/openapi.json",
  },
  allowedOrigin: "https://api.lightfield.app",
  baseUrl: "https://api.lightfield.app",
  securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
  methods: { apiKey: [{ scheme: "bearerAuth", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
