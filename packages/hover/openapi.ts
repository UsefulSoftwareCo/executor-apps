import type { OpenapiToolNamesOptions } from "apps/openapi";
import v3 from "./api-v3.json" with { type: "json" };
import rest from "./rest-api.json" with { type: "json" };

type Document = Extract<OpenapiToolNamesOptions["source"], { document: unknown }>["document"];

/**
 * The address the API answers at. Some of Hover's pages name it with the host in front, without `/api`, with
 * `job_id` as plain text, with an input's name that the page doesn't have, or with the mark of a copied page at the end.
 */
const address = (path: string): string =>
  path
    .replace(/^\/https:\/\/hover\.to/u, "")
    .replace(/^(?=\/v\d+\/)/u, "/api")
    .replace("/jobs/job_id/", "/jobs/{job_id}/")
    .replace("good_id={job_id}", "good_id={good_id}")
    .replace(/-1$/u, "");

// Hover publishes its two definitions only one operation per page of its docs site. scripts/vendor-openapi.ts puts them
// together, without the sign-in endpoints and samples, and records the source in info.x-executor-source.
const paths: Record<string, Record<string, unknown>> = {};
for (const [path, operations] of [...Object.entries(rest.paths), ...Object.entries(v3.paths)])
  if (!path.endsWith(" (COPY)")) paths[address(path)] = { ...operations, ...paths[address(path)] };

/** The pages write a field that takes several values, such as `name[]`, as an object whose one field has no name. */
const lists = (schema: unknown): unknown => {
  if (Array.isArray(schema)) return schema.map(lists);
  if (schema === null || typeof schema !== "object") return schema;
  const { properties, ...rest } = schema as { properties?: Record<string, unknown>; description?: string };
  if (properties === undefined) return Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, lists(value)]));
  if (Object.keys(properties).join() === "" && "" in properties)
    return { type: "array", items: lists(properties[""]), ...(rest.description === undefined ? {} : { description: rest.description }) };
  return { ...rest, properties: Object.fromEntries(Object.entries(properties).map(([name, value]) => [name, lists(value)])) };
};

// Uploading a blueprint has two pages for its two workflows, at the same address. One tool offers both: the second page
// has all the fields of the first and `job_attributes`.
const { post: buildAll } = v3.paths["/api/v1/blueprints"];
const { post: specify } = v3.paths["/api/v1/blueprints (COPY)"];
const workflow = {
  type: "string",
  enum: ["build_all", "specify_details"],
  description:
    "Required. `build_all` builds all elevations. `specify_details` creates the blueprint submission and jobs from `job_attributes[name][]` and `job_attributes[deliverable_id][]`, which it requires.",
};
paths["/api/v1/blueprints"] = {
  post: {
    ...buildAll,
    summary: "Upload a blueprint, to build all elevations or the specified ones",
    requestBody: {
      ...specify.requestBody,
      content: Object.fromEntries(
        Object.entries(specify.requestBody.content).map(([type, { schema }]) => [
          type,
          { schema: lists({ ...schema, properties: { ...schema.properties, workflow } }) },
        ]),
      ),
    },
  },
};

// This page uses `{job_id}` in its address without naming the input.
const testState = paths["/api/v2/jobs/{job_id}/set_test_state.json"]!.patch as { parameters: object[] };
testState.parameters = [
  { name: "job_id", in: "path", required: true, description: "The ID of the job.", schema: { type: "string" } },
  ...testState.parameters,
];

// Nothing of their `security` is taken over: one names an OAuth scheme without addresses. Every operation takes the
// bearer token.
const document = {
  openapi: v3.openapi,
  info: v3.info,
  paths,
  components: { ...(v3 as { components?: object }).components, ...(rest as { components?: object }).components },
};

export const options = {
  source: { document: document as unknown as Document },
  allowedOrigin: "https://hover.to",
  baseUrl: "https://hover.to",
  securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
  fallbackSecurity: [{ bearerAuth: [] }],
  methods: { oauth: [{ scheme: "bearerAuth", field: "access_token", part: "value", prefix: "" }] },
  oauth: [],
} satisfies OpenapiToolNamesOptions;
