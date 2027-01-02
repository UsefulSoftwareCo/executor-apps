import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

// document.ts keeps only the API in the document, without the pages of Lumify's website.
export const options = {
  source: { url: "https://lumify.ai/openapi.json" },
  // The document names the company's new domain as its server. Keys keep going to the host they always went to.
  baseUrl: "https://lumify.ai",
  allowedOrigin: "https://lumify.ai",
  securitySchemes: { ApiKeyBearer: { type: "http", scheme: "bearer" } },
  methods: { apiKey: [{ scheme: "ApiKeyBearer", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
