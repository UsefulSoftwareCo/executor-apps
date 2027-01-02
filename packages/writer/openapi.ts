import type { OpenapiToolNamesOptions } from "apps/openapi";

const answer = (properties: object, required: readonly string[]) => ({
  200: { description: "OK", content: { "application/json": { schema: { type: "object", properties, required } } } },
});
const body = (properties: object, required: readonly string[]) => ({
  required: true,
  content: { "application/json": { schema: { type: "object", properties, required } } },
});
const text = (description: string) => ({ type: "string", description });
const list = (description: string) => ({ type: "array", items: { type: "string" }, description });

// Writer's description no longer has these two operations, but its API still answers at both addresses and its official
// Python SDK 3 still has them, web search marked as deprecated. They are written after that SDK.
const webSearch = {
  tags: ["Tools API"],
  operationId: "webSearch",
  summary: "Web search",
  description: "Search the web for information about a given query and return relevant results with source URLs. Writer marks this as deprecated.",
  deprecated: true,
  security: [{ bearerAuth: [] }],
  requestBody: body(
    {
      query: text("The search query."),
      topic: { type: "string", enum: ["general", "news"], description: "Use `news` for current events and `general` for broader web search." },
      search_depth: { type: "string", enum: ["basic", "advanced"], description: "`basic` returns fewer, highly relevant results; `advanced` searches deeper." },
      chunks_per_source: { type: "integer", description: "Only for `advanced`: how many text segments to take from each source, at most 3." },
      max_results: { type: "integer", description: "How many sources to return, at most 20." },
      time_range: { type: "string", enum: ["day", "week", "month", "year", "d", "w", "m", "y"], description: "Only content published within this time." },
      days: { type: "integer", description: "For `news`: how many days of coverage to include." },
      include_answer: { type: "boolean", description: "Whether to include a generated answer." },
      include_raw_content: { anyOf: [{ type: "string", enum: ["text", "markdown"] }, { type: "boolean" }], description: "Include each source's content: `text`, `markdown` (same as `true`), or `false` for none." },
      include_domains: list("Domains to include. Default: all."),
      exclude_domains: list("Domains to exclude."),
      country: text("Country to localize results to, as its English name in lower case, such as `united states`. Only for `general`."),
    },
    ["query"],
  ),
  responses: answer(
    {
      query: text("The submitted query."),
      answer: { type: ["string", "null"], description: "Generated answer, if asked for." },
      sources: { type: "array", items: { type: "object", properties: { url: { type: ["string", "null"] }, raw_content: { type: ["string", "null"] } } } },
    },
    ["query", "sources"],
  ),
};
const vision = {
  tags: ["Vision API"],
  operationId: "analyzeImages",
  summary: "Analyze images",
  description:
    "Submit images and a prompt to generate an analysis. Writer has deprecated the model `palmyra-vision`, the only one this takes; a chat with `palmyra-x6` accepts images too.",
  deprecated: true,
  security: [{ bearerAuth: [] }],
  requestBody: body(
    {
      model: { type: "string", enum: ["palmyra-vision"], description: "The model to use." },
      prompt: text("The prompt. It must name each image variable in double curly braces, such as `Describe the difference between {{image_1}} and {{image_2}}`."),
      variables: {
        type: "array",
        description: "The files the prompt names.",
        items: {
          type: "object",
          properties: {
            name: text("The variable's name in the prompt."),
            file_id: text("ID of a file uploaded to Writer: JPG, PNG, PDF or TXT, at most 7 MB."),
          },
          required: ["name", "file_id"],
        },
      },
    },
    ["model", "prompt", "variables"],
  ),
  responses: answer({ data: text("The result of the analysis.") }, ["data"]),
};

export const options = {
  source: {
    url: "https://dev.writer.com/api-reference/gateway-api-schema.yaml",
  },
  allowedOrigin: "https://api.writer.com",
  securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
  methods: { apiKey: [{ scheme: "bearerAuth", field: "token", part: "value", prefix: "" }] },
  oauth: [],
  // Both only add, so they cannot fail when Writer changes the description.
  patches: [
    { op: "add", path: "/paths/~1v1~1tools~1web-search", value: { post: webSearch } as never },
    { op: "add", path: "/paths/~1v1~1vision", value: { post: vision } as never },
  ],
} satisfies OpenapiToolNamesOptions;
