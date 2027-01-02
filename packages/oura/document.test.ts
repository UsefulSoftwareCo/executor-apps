// How the package finds the description Oura's docs page names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { documentFetch } from "./document.ts";

const site = (page: string, seen: string[] = []) =>
  documentFetch((async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return String(input).endsWith("/v2/docs") ? new Response(page) : Response.json({ openapi: "3.1.0" });
  }) as typeof fetch);

test("loads whichever version the docs page names, from Oura's own host", async () => {
  const seen: string[] = [];
  const response = await site('<redoc spec-url="/v2/static/json/openapi-2.0.json"></redoc>', seen)("https://cloud.ouraring.com/v2/docs");
  assert.deepEqual(await response.json(), { openapi: "3.1.0" });
  assert.deepEqual(seen, ["https://cloud.ouraring.com/v2/docs", "https://cloud.ouraring.com/v2/static/json/openapi-2.0.json"]);
});

test("follows no address on another host", async () => {
  await assert.rejects(site('<redoc spec-url="https://elsewhere.example/v2/static/json/openapi-2.0.json"></redoc>')("https://cloud.ouraring.com/v2/docs"), /names no API description/u);
});
