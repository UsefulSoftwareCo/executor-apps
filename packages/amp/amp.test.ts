import assert from "node:assert/strict";
import { test } from "node:test";
import { ampFetch, declareErrors } from "./openapi.ts";

const API_URL = "https://ampcode.com/api/v2/threads";
const answer = ({ status, body, contentType = "application/json" }: { status: number; body: string; contentType?: string }) =>
  ampFetch(async () => new Response(body, { status, headers: { "content-type": contentType } }));

test("an Amp error body gains the declared tag and keeps its reason", async () => {
  const response = await answer({ status: 404, body: '{"error":"Project not found"}' })(API_URL);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    _tag: "AmpError",
    message: "Project not found",
    error: "Project not found",
  });
});

test("a rewritten error keeps Amp's headers and other fields, but not the old body's length", async () => {
  const response = await ampFetch(async () =>
    new Response('{"error":"Rate limit exceeded","code":"rate_limited"}', {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "12", "x-ratelimit-remaining": "0", "content-length": "53", "content-encoding": "gzip" },
    }),
  )(API_URL);
  assert.equal(response.headers.get("retry-after"), "12");
  assert.equal(response.headers.get("x-ratelimit-remaining"), "0");
  assert.equal(response.headers.get("content-length"), null);
  assert.equal(response.headers.get("content-encoding"), null);
  assert.deepEqual(await response.json(), { error: "Rate limit exceeded", code: "rate_limited", _tag: "AmpError", message: "Rate limit exceeded" });
});

test("successes and non-JSON errors pass through unchanged", async () => {
  assert.equal(await (await answer({ status: 200, body: '{"error":"not an error"}' })(API_URL)).text(), '{"error":"not an error"}');
  assert.equal(await (await answer({ status: 502, body: "<html>Bad gateway</html>", contentType: "text/html" })(API_URL)).text(), "<html>Bad gateway</html>");
});

test("the document declares every JSON error response as the tagged error schema", async () => {
  const document = {
    paths: {
      "/api/v2/threads": {
        post: {
          responses: {
            "201": { content: { "application/json": { schema: { type: "object" } } } },
            "404": {
              content: {
                "application/json": { schema: { type: "object", properties: { error: { type: "string" } } } },
              },
            },
          },
        },
      },
    },
    components: { schemas: { Other: { type: "string" } } },
  };
  const loaded = declareErrors(document) as typeof document & { components: { schemas: Record<string, any> } };
  const responses: Record<string, any> = loaded.paths["/api/v2/threads"].post.responses;
  assert.deepEqual(responses["404"].content["application/json"].schema, { $ref: "#/components/schemas/v2.ErrorResponse" });
  assert.deepEqual(responses["201"].content["application/json"].schema, { type: "object" });
  assert.deepEqual(loaded.components.schemas.Other, { type: "string" });
  assert.deepEqual(loaded.components.schemas["v2.ErrorResponse"].required, ["_tag", "message"]);
  assert.equal(loaded.components.schemas["v2.ErrorResponse"].properties._tag.const, "AmpError");
});
