// The spec rewrite and refusal parsing, through the app in an in-process host. Run with `bun test packages/factory`.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { factoryOperationIds, factorySpecExcerpt, hostFactory } from "./fake-factory.ts";
import { parseRefusal, refusalStatuses, rewriteSpec, unmatchedNotes } from "./spec.ts";

describe("generated tools", () => {
  let host: Awaited<ReturnType<typeof hostFactory>>;
  before(async () => {
    host = await hostFactory();
  });
  after(() => host.close());

  test("given Factory's 402 problem details, the tool fails as FactoryRefusal with status 402 and Factory's words", async () => {
    host.answerWith(() =>
      Response.json(
        { detail: "The audit log requires an enterprise plan", status: 402, title: "Payment Required", requestId: "pdx1::req-audit" },
        { status: 402 },
      ),
    );

    const result = await host.call("api.organization.listOrganizationAuditEvents", { accountId: "acc_test1", input: {} });

    assert.equal(result.ok, false);
    assert.deepEqual(
      result.ok ? undefined : { tag: result.error._tag, code: result.error.code, status: result.error.status, message: result.error.message },
      {
        tag: "OpenapiResponseError",
        code: "FactoryRefusal",
        status: 402,
        message: "Factory answered 402 http_402: The audit log requires an enterprise plan",
      },
    );
  });

  test("given a platform 413 sent as text, the tool still fails as FactoryRefusal 413 with that text", async () => {
    host.answerWith(() => new Response("FUNCTION_PAYLOAD_TOO_LARGE", { status: 413 }));

    const result = await host.call("api.organization.listOrganizationAuditEvents", { accountId: "acc_test1", input: {} });

    assert.equal(result.ok ? undefined : result.error.message, "Factory answered 413 http_413: FUNCTION_PAYLOAD_TOO_LARGE");
  });

  test("searchSessions, a POST that only reads, is a query, and createComputer is a write", async () => {
    const tools = await host.tools();
    const readOnly = (name: string) => tools.find((tool) => tool.name === name)?.readOnly;

    assert.equal(readOnly("api.sessions.searchSessions"), true);
    assert.equal(readOnly("api.computers.createComputer"), false);
  });

  test("the key goes to Factory as a Bearer token on the US host", async () => {
    host.answerWith(() => Response.json({ events: [] }));

    await host.call("api.organization.listOrganizationAuditEvents", { accountId: "acc_test1", input: {} });

    const last = host.requests.at(-1);
    assert.equal(last?.url, "https://api.factory.ai/api/v0/organization/audit");
    assert.equal(last?.headers.get("authorization"), "Bearer fk-synthetic-test-key");
  });
});

describe("an account set to the EU region", () => {
  let host: Awaited<ReturnType<typeof hostFactory>>;
  before(async () => {
    host = await hostFactory({ region: "EU" });
  });
  after(() => host.close());

  test("given Factory's 451, the refusal tells the agent to reconnect with Region: US", async () => {
    host.answerWith(() =>
      Response.json(
        { detail: "This organization is hosted in another region.", status: 451, title: "Unavailable For Legal Reasons" },
        { status: 451 },
      ),
    );

    const result = await host.call("api.organization.listOrganizationAuditEvents", { accountId: "acc_test1", input: {} });

    assert.equal(host.requests.at(-1)?.url, "https://api.eu.factory.ai/api/v0/organization/audit");
    assert.equal(result.ok, false);
    assert.equal(result.ok ? undefined : result.error.status, 451);
    assert.equal(result.ok ? undefined : result.error.recovery?.action, "Reconnect this account with Region: US.");
  });
});

describe("parseRefusal", () => {
  test("given validation's {message, errors[]}, the message names the field and Factory's reason", () => {
    const body = { message: "Invalid query parameters.", errors: [{ code: "custom", message: "Limit must be a number between 1 and 100", path: ["limit"] }] };

    const refusal = parseRefusal(400, JSON.stringify(body), "us");

    assert.equal(refusal.code, "custom");
    assert.equal(refusal.message, "Factory answered 400 custom: Invalid query parameters. limit: Limit must be a number between 1 and 100");
  });

  test("given a 409 with a nested error {code, message}, code and reason come from the problem details first", () => {
    const body = {
      detail: "This service account belongs to an agent profile",
      status: 409,
      title: "Conflict",
      error: { code: "agent_profile_owned", message: "owned by a profile" },
    };

    const refusal = parseRefusal(409, JSON.stringify(body), "us");

    assert.deepEqual([refusal.code, refusal.message], ["agent_profile_owned", "Factory answered 409 agent_profile_owned: This service account belongs to an agent profile"]);
  });

  test("given the HTML 404 page of an unknown route, the message carries the page's text without markup", () => {
    const page = "<!DOCTYPE html><html><head><title>404</title><style>body{}</style></head><body><h1>Not Found</h1></body></html>";

    assert.equal(parseRefusal(404, page, "us").message, "Factory answered 404 http_404: 404 Not Found");
  });

  test("given a 451 on a US account, the recovery says Region: EU", () => {
    const refusal = parseRefusal(451, JSON.stringify({ detail: "hosted in another region", status: 451, title: "x" }), "us");

    assert.equal(refusal.recovery?.action, "Reconnect this account with Region: EU.");
  });
});

describe("rewriteSpec", () => {
  test("declares FactoryRefusal for every refusal status and drops Factory's own error responses, keeping the success response", () => {
    const rewritten = rewriteSpec(factorySpecExcerpt) as any;
    const responses = rewritten.paths["/api/v0/organization/audit"].get.responses;

    assert.deepEqual(Object.keys(responses).sort(), ["200", ...refusalStatuses.map(String)].sort());
    assert.deepEqual(responses["413"].content, { "application/json": { schema: { $ref: "#/components/schemas/FactoryRefusal" } } });
    assert.deepEqual(rewritten.components.schemas.FactoryRefusal.required, ["_tag", "message", "status", "code"]);
  });

  test("refuses a document whose rewrite exceeds 1.8 MB, before the cache would", () => {
    const twoMegabytes = "x".repeat(2_000_000);

    assert.throws(() => rewriteSpec({ ...factorySpecExcerpt, info: { title: twoMegabytes, version: "0.1.0" } }), /over the 1800000 the app caches/);
  });
});

describe("description notes", () => {
  test("every note names an operation in Factory's spec as of 2026-12-19", () => {
    const specWithEveryOperation = {
      paths: Object.fromEntries(factoryOperationIds.map((operationId) => [`/${operationId}`, { get: { operationId } }])),
    };

    assert.deepEqual(unmatchedNotes(specWithEveryOperation), []);
  });

  test("given createComputer, the rewrite appends its note to Factory's summary, which agents read as the description", async () => {
    const host = await hostFactory();
    try {
      const tools = await host.tools();

      assert.equal(
        tools.find((tool) => tool.name === "api.computers.createComputer")?.description,
        "Create a computer. Send an environment (source) or a remoteUser; one of them is required.",
      );
      assert.equal(tools.find((tool) => tool.name === "api.sessions.searchSessions")?.description, "Search sessions");
    } finally {
      host.close();
    }
  });
});
