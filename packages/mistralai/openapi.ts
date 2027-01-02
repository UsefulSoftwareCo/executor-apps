import type { OpenapiToolNamesOptions } from "apps/openapi";
import { documentFetch } from "./document.ts";

// The two connector addresses keep the definitions they had: Mistral's own no longer lists an optional
// input that is in use. Both only add, so they cannot fail when Mistral changes the document.
const patches = [
  { op: "add", path: "/paths/~1v1~1connectors~1{connector_id_or_name}", value: {"get":{"operationId":"connector_get_v1","summary":"Get a connector.","description":"Get a connector by its ID or name.","tags":["beta.connectors"],"parameters":[{"name":"connector_id_or_name","in":"path","required":true,"schema":{"anyOf":[{"type":"string","format":"uuid"},{"type":"string"}],"title":"Connector Id Or Name"}},{"name":"fetch_user_data","in":"query","description":"Fetch the user-level data associated with the connector (e.g. connection credentials).","required":false,"schema":{"type":"boolean","title":"Fetch User Data","description":"Fetch the user-level data associated with the connector (e.g. connection credentials).","default":false}},{"name":"fetch_customer_data","in":"query","description":"Fetch the customer data associated with the connector (e.g. customer secrets / config).","required":false,"schema":{"type":"boolean","title":"Fetch Customer Data","description":"Fetch the customer data associated with the connector (e.g. customer secrets / config).","default":false}}],"responses":{"200":{"description":"Successful Response","content":{"application/json":{"schema":{"$ref":"#/components/schemas/Connector"}}}},"422":{"description":"Validation Error","content":{"application/json":{"schema":{"$ref":"#/components/schemas/HTTPValidationError"}}}}}}} },
  { op: "add", path: "/paths/~1v1~1connectors~1{connector_id}", value: {"patch":{"operationId":"connector_update_v1","summary":"Update a connector.","description":"Update a connector by its ID.","tags":["beta.connectors"],"parameters":[{"name":"connector_id","in":"path","required":true,"schema":{"type":"string","title":"Connector Id","format":"uuid"}}],"requestBody":{"content":{"application/json":{"schema":{"oneOf":[{"$ref":"#/components/schemas/ConnectorMCPPublicUpdate"},{"$ref":"#/components/schemas/UpdateHTTPConnectorRequest"}],"discriminator":{"propertyName":"protocol","mapping":{"mcp":"#/components/schemas/ConnectorMCPPublicUpdate","http":"#/components/schemas/UpdateHTTPConnectorRequest"}},"title":"Payload"}}},"required":true},"responses":{"200":{"description":"Successful Response","content":{"application/json":{"schema":{"$ref":"#/components/schemas/Connector"}}}},"422":{"description":"Validation Error","content":{"application/json":{"schema":{"$ref":"#/components/schemas/HTTPValidationError"}}}}}},"delete":{"operationId":"connector_delete_v1","summary":"Delete a connector.","description":"Delete a connector by its ID.","tags":["beta.connectors"],"parameters":[{"name":"connector_id","in":"path","required":true,"schema":{"type":"string","title":"Connector Id","format":"uuid"}}],"responses":{"200":{"description":"Successful Response","content":{"application/json":{"schema":{"$ref":"#/components/schemas/MessageResponse"}}}},"422":{"description":"Validation Error","content":{"application/json":{"schema":{"$ref":"#/components/schemas/HTTPValidationError"}}}}}}} },
] as unknown as NonNullable<OpenapiToolNamesOptions["patches"]>;

// Source: Mistral's official OpenAPI description, served from its docs site. document.ts makes it
// usable first: without that, every operation that can also stream, chat completions included, is left out.
export const options = {
  source: { url: "https://docs.mistral.ai/openapi.yaml" },
  allowedOrigin: "https://api.mistral.ai",
  securitySchemes: {
    ApiKey: { type: "http", scheme: "bearer" },
    AdminApiKey: { type: "http", scheme: "bearer" },
    DashboardUserContextAuth: { type: "apiKey", name: "x-api-key", in: "header" },
  },
  methods: {
    apiKey: [{ scheme: "ApiKey", field: "token", part: "value", prefix: "" }],
  },
  oauth: [],
  patches,
  // For scripts/tools.ts, which reads the document without the app. index.ts passes its own.
  fetch: documentFetch((input, init) => fetch(input, init)),
} satisfies OpenapiToolNamesOptions;
