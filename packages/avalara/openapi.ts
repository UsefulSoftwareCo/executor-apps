import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

// Avalara serves its official AvaTax REST v2 Swagger 2.0 document from the API host itself.
export const options = {
  source: { url: "https://rest.avatax.com/swagger/v2/swagger.json" },
  baseUrl: "https://rest.avatax.com",
  allowedOrigin: "https://rest.avatax.com",
  securitySchemes: { UserSecurity: { type: "http", scheme: "basic" } },
  methods: {
    apiKey: [
      { scheme: "UserSecurity", field: "username", part: "username", prefix: "" },
      { scheme: "UserSecurity", field: "password", part: "password", prefix: "" },
    ],
  },
  // The document lists Basic, Bearer and OAuth as one combined requirement on every operation; Basic is
  // what this package signs with, so document.ts narrows each operation to it.
  oauth: [],
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
