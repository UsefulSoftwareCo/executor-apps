import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTimeZone, lastFiring, nextFiring, parseCron } from "./cron.ts";
import { ampFetch, declareErrors } from "./openapi.ts";

const at = (iso: string) => Date.parse(iso);
const next = ({ cron, timeZone, after }: { cron: string; timeZone: string; after: string }) => {
  const ms = nextFiring(parseCron(cron), timeZone, at(after));
  return ms === null ? null : new Date(ms).toISOString();
};

test("a cron fires at its wall-clock time in its time zone, across daylight saving", () => {
  // Berlin is UTC+1 in winter and UTC+2 in summer.
  assert.equal(next({ cron: "0 2 * * MON", timeZone: "Europe/Berlin", after: "2026-12-12T09:00:00Z" }), "2026-12-14T01:00:00.000Z");
  assert.equal(next({ cron: "0 2 * * MON", timeZone: "Europe/Berlin", after: "2027-07-01T00:00:00Z" }), "2027-07-05T00:00:00.000Z");
  assert.equal(next({ cron: "1 0 * * *", timeZone: "Europe/Berlin", after: "2026-12-12T09:00:00Z" }), "2026-12-12T23:01:00.000Z");
});

test("when both day fields are restricted, either one matches", () => {
  // 2026-12-13 is a Sunday, so only the day of the month matches.
  assert.equal(next({ cron: "0 0 13 * FRI", timeZone: "UTC", after: "2026-12-12T00:00:00Z" }), "2026-12-13T00:00:00.000Z");
});

test("a dispatch window finds the firing inside it and nothing after it", () => {
  const daily = parseCron("1 0 * * *");
  assert.equal(lastFiring(daily, "Europe/Berlin", at("2026-12-12T23:00:00Z"), at("2026-12-12T23:02:00Z")), at("2026-12-12T23:01:00Z"));
  assert.equal(lastFiring(daily, "Europe/Berlin", at("2026-12-12T23:01:00Z"), at("2026-12-12T23:02:00Z")), null);
});

test("a malformed cron or unknown time zone is refused", () => {
  assert.throws(() => parseCron("0 2 * *"), /five fields/);
  assert.throws(() => parseCron("0 25 * * *"), /out of range 0-23/);
  assert.throws(() => checkTimeZone("Mars/Olympus"), RangeError);
});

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
