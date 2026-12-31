import type { OpenapiToolNamesOptions } from "apps/openapi";

// Daytona has two platforms with an API each, and one API key works on both:
// - v0 at app.daytona.io, from the specs listed at https://www.daytona.io/docs/en/tools/api/;
// - v2 at api.daytona.com, from the specs behind https://www.daytona.com/docs/api.
// A sandbox lives on one of them and only that one can use it. index.ts mounts v0 as `platform` and
// `toolbox`, the names it always had, and v2 as `v2.platform` and `v2.toolbox`.
//
// Lists, and creating a sandbox, say which platform they cover: an empty list would read as "there is none".
// Agents see an operation's summary, and its description only when it has none, so both are set.
const described = (method: "get" | "post", path: string, value: string) =>
  (["summary", "description"] as const).map(
    (field) => ({ op: "add", path: `/paths/${path.replaceAll("/", "~1")}/${method}/${field}`, value }) as const,
  );

// v0 Platform API: the description declares only http://localhost:3000 as a server, so baseUrl points the
// tools at the hosted API. Its oauth2 scheme is Daytona's own dashboard login, so only the API key
// (bearer) method is wired.
export const platformOptions = {
  source: { url: "https://www.daytona.io/docs/openapi.json" },
  allowedOrigin: "https://app.daytona.io",
  baseUrl: "https://app.daytona.io/api",
  securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
  // The document declares no security; send the account's credential on every operation but the public ones below.
  fallbackSecurity: [{ bearer: [] }],
  methods: { apiKey: [{ scheme: "bearer", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  // Public operations keep no security (catalog/status/daytona.json "credentialFree" says why).
  patches: [
    { op: "add", path: "/paths/~1health/get/security", value: [] },
    { op: "add", path: "/paths/~1config/get/security", value: [] },
    ...described("get", "/sandbox", "Lists the sandboxes on Daytona v0, with filters and ordering. Recent changes may take a moment to show. Sandboxes on Daytona v2 are in v2.platform.sandboxes.searchSandboxes."),
    ...described("post", "/sandbox", "Creates a sandbox on Daytona v0. For new work use Daytona v2: v2.platform.sandboxes.createSandbox."),
    ...described("get", "/snapshots", "Lists the snapshots on Daytona v0. Daytona v2 has the active container snapshots people made as images: v2.platform.images.searchImages."),
    ...described("get", "/volumes", "Lists the volumes on Daytona v0. Those on Daytona v2 are in v2.platform.volumes.searchVolumes."),
    ...described("get", "/secret/paginated", "Lists the secrets on Daytona v0, page by page. Those on Daytona v2 are in v2.platform.secrets.searchSecrets."),
  ],
} satisfies OpenapiToolNamesOptions;

// v0 Toolbox API: runs inside a sandbox through the proxy at https://proxy.app.daytona.io/toolbox/{sandboxId}.
// pathPrefix turns {sandboxId} into a required argument of every tool. The spec's security scheme is an
// apiKey header named Authorization whose value is "Bearer <API key>".
export const toolboxOptions = {
  source: { url: "https://www.daytona.io/docs/toolbox-openapi.json" },
  allowedOrigin: "https://proxy.app.daytona.io",
  baseUrl: "https://proxy.app.daytona.io",
  pathPrefix: "/toolbox/{sandboxId}",
  securitySchemes: { Bearer: { type: "apiKey", in: "header", name: "Authorization" } },
  // The document declares no security; send the account's credential on every operation but the public ones below.
  fallbackSecurity: [{ Bearer: [] }],
  methods: { apiKey: [{ scheme: "Bearer", field: "token", part: "value", prefix: "Bearer " }] },
  oauth: [],
} satisfies OpenapiToolNamesOptions;

const v2Credentials = {
  securitySchemes: { api_key: { type: "http", scheme: "bearer" } },
  methods: { apiKey: [{ scheme: "api_key", field: "token", part: "value", prefix: "" }] },
  oauth: [],
} as const;

// v2 Platform API. Operations that only take a dashboard session (`user_jwt`) or an organization key
// (`org_key`), such as billing and members, are skipped: a project API key cannot call them.
// The event stream is a WebSocket, which a tool cannot hold open, so it and its ticket are removed.
export const v2PlatformOptions = {
  source: { url: "https://www.daytona.com/docs/openapi.json" },
  allowedOrigin: "https://api.daytona.com",
  baseUrl: "https://api.daytona.com",
  ...v2Credentials,
  patches: [
    { op: "remove", path: "/paths/~1events~1{region}" },
    { op: "remove", path: "/paths/~1events~1{region}~1ticket" },
    ...described("get", "/sandboxes", "Deprecated: use searchSandboxes. Lists the sandboxes on Daytona v2. Those on Daytona v0 are in platform.sandbox.listSandboxes."),
    ...described("get", "/sandboxes/search", "Searches the project's sandboxes on Daytona v2 with the given filters. Recent changes may take a moment to show. Sandboxes on Daytona v0 are in platform.sandbox.listSandboxes."),
    ...described("post", "/sandboxes", "Creates a sandbox on Daytona v2. It is deleted 300 seconds after it starts by default, or sooner if the organization's maximum is lower, unless lifecycle_policy, persistent or the project's defaults say otherwise."),
    ...described("get", "/volumes/search", "Searches the project's volumes on Daytona v2 with the given filters. Recent changes may take a moment to show. Those on Daytona v0 are in platform.volumes.listVolumes."),
    ...described("get", "/secrets/search", "Searches the project's secrets on Daytona v2 with the given filters. Recent changes may take a moment to show. Those on Daytona v0 are in platform.secret.listSecretsPaginated."),
  ],
} satisfies OpenapiToolNamesOptions;

// v2 Toolbox API, inside a running sandbox: {toolbox URL}/{sandboxId}. The toolbox URL is the one
// https://api.daytona.com/config publishes as `toolbox_url`. The document declares no security; its
// pages say `Authorization: Bearer <API key>`. Attach is a WebSocket and watch never ends, so both are
// removed; logs and wait cover processes. The document gives both uploads a bare string as their form.
// Upload takes one part named `file`; bulk upload takes numbered pairs of parts, which a tool's input
// cannot declare, so it is removed and files go up one at a time.
export const v2ToolboxOptions = {
  source: { url: "https://www.daytona.com/docs/toolbox-openapi.json" },
  allowedOrigin: "https://api.daytona.com",
  baseUrl: "https://api.daytona.com",
  pathPrefix: "/toolbox/{sandboxId}",
  ...v2Credentials,
  fallbackSecurity: [{ api_key: [] }],
  patches: [
    { op: "remove", path: "/paths/~1processes~1{id}~1attach" },
    { op: "remove", path: "/paths/~1files~1watch" },
    { op: "remove", path: "/paths/~1files~1bulk-upload" },
    {
      op: "replace",
      path: "/paths/~1files~1upload/post/requestBody/content/multipart~1form-data/schema",
      value: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" } } },
    },
  ],
} satisfies OpenapiToolNamesOptions;

// The Analytics API (https://www.daytona.io/docs/analytics-openapi.json) is not mounted: its scheme takes "JWT
// token or Admin API key", and nothing documents that a dashboard API key works there (README).
export const apis = {
  platform: platformOptions,
  toolbox: toolboxOptions,
  v2Platform: v2PlatformOptions,
  v2Toolbox: v2ToolboxOptions,
} as const;

// scripts/tools.ts reads `options`; the v0 Platform API stands for the four.
export const options = platformOptions;
