import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { approvalRules, asksAtLeastAsMuch } from "./release/approvals.ts";
import { behaviour, differences, nothingToLose, standInTools, type Description } from "./release/compare.ts";
import { decided } from "./release/decided.ts";
import { listedByHand } from "./release/record.ts";
import { sample } from "./release/sample.ts";

const tool = { inputSchema: { type: "object", properties: { id: { type: "string", description: "The ID" } } }, readOnly: true, approval: "runs" };
const slot = (change: object = {}) => ({
  desk: { cardinality: "many", definition: { name: "Desk", hosts: ["desk.example"], auth: { key: { type: "secrets", label: "API key", guide: "Find it in settings", fields: { type: "object", properties: { token: { type: "string", title: "Key" } } } } }, ...change } },
});
const version = (options: { accounts?: object; tools?: Record<string, object>; complete?: boolean; sql?: boolean; addresses?: string[] } = {}): Description => ({
  requirements: { accounts: { app: {}, user: options.accounts ?? slot() }, ...(options.sql ? { sql: true } : {}) },
  addresses: options.addresses ?? ["MCP https://desk.example/mcp"],
  listings: { "desk: key": { ...(options.complete === false ? { problem: "no answer" } : {}), tools: (options.tools ?? { read: tool }) as never } },
});
const auth = (key: object) => slot({ auth: { key: { type: "secrets", label: "API key", fields: { type: "object", properties: { token: { type: "string" } } }, ...key } } });

test("a fix that keeps sign-in, tools and approvals has no differences", () => {
  const reworded = { ...tool, inputSchema: { type: "object", properties: { id: { type: "string", description: "The ID of the note" } } } };
  assert.deepEqual(differences(version(), version({ tools: { read: reworded, list: { ...tool, kindConfirmed: true } } })), []);
  assert.deepEqual(differences(version(), version({ tools: { read: { ...tool, kindConfirmed: true } } })), []);
  assert.deepEqual(differences(version(), version({ accounts: auth({ guide: "Look under Keys", fields: { type: "object", properties: { token: { type: "string", title: "Key" } } } }) })), []);
});

test("a new tool that changes things and was seen asking has no differences", () => {
  assert.deepEqual(differences(version(), version({ tools: { read: tool, write: { ...tool, readOnly: false, approval: "asks" } } })), []);
});

test("a note on an input field is no difference", () => {
  const noted = { ...tool, inputSchema: { type: "object", properties: { id: { type: "string", description: "The ID", deprecated: true } } } };
  assert.deepEqual(differences(version(), version({ tools: { read: noted } })), []);
});

const changes: Record<string, [Description, Description]> = {
  "a reworded sign-in label": [version(), version({ accounts: auth({ label: "Token" }) })],
  "another field to fill in": [version({ accounts: auth({}) }), version({ accounts: auth({ fields: { type: "object", properties: { token: { type: "string" }, region: { type: "string" } } } }) })],
  "a new service address": [version(), version({ accounts: slot({ hosts: ["desk.example", "files.example"] }) })],
  "a renamed account slot": [version(), version({ accounts: { support: slot().desk } })],
  "a database": [version(), version({ sql: true })],
  "a tool that is gone": [version({ tools: { read: tool, list: tool } }), version()],
  "a tool input that changed": [version(), version({ tools: { read: { ...tool, inputSchema: { type: "object", properties: { id: { type: "number", description: "The ID" } } } } } })],
  "an input field named description that is gone": [
    version({ tools: { read: { ...tool, inputSchema: { type: "object", properties: { description: { type: "string" } } } } } }),
    version({ tools: { read: { ...tool, inputSchema: { type: "object", properties: {} } } } }),
  ],
  "a tool that no longer asks": [version({ tools: { read: { ...tool, readOnly: false, approval: "asks" } } }), version({ tools: { read: { ...tool, readOnly: false } } })],
  "a tool that starts making changes": [version(), version({ tools: { read: { ...tool, readOnly: false } } })],
  "a tool that goes to another address": [version({ tools: { read: { ...tool, reaches: ["https://desk.example"] } } }), version({ tools: { read: { ...tool, reaches: ["https://other.example"] } } })],
  "a tool nobody saw ask or not ask, in both": [version({ tools: { read: { ...tool, approval: "unknown" } } }), version({ tools: { read: { ...tool, approval: "unknown" } } })],
  "a new tool that says it only reads, without proof": [version(), version({ tools: { read: tool, list: tool } })],
  "a new tool that only reads and was not seen asking or not": [version(), version({ tools: { read: tool, list: { ...tool, kindConfirmed: true, approval: "unknown" } } })],
  "a new tool that changes things without asking": [version(), version({ tools: { read: tool, write: { ...tool, readOnly: false } } })],
  "a new tool that was not seen asking": [version(), version({ tools: { read: tool, write: { ...tool, readOnly: false, approval: "unknown" } } })],
  "another server": [version(), version({ addresses: ["MCP https://other.example/mcp"] })],
  "another tenant of the same server": [version(), version({ addresses: ["MCP https://desk.example/mcp?tenant=b"] })],
  "tools that could not all be listed": [version(), version({ complete: false })],
};
for (const [name, [before, after]] of Object.entries(changes))
  test(`${name} is a difference`, () => assert.notDeepEqual(differences(before, after), []));

const kind = '(tool) => (tool.kind === "mutation" ? always() : undefined)';
test("approval rules are read from the code, whatever its layout", () => {
  const code = `import { withApprovals } from "apps"; // approval: never()
    const text = "approval: never()";
    withApprovals(build(client(a, b)), \n ${kind},\n); mutation({ input: object({}), approval: always(), }, run);
    withApprovals(rest, (tool, name) => (name === "x" ? undefined : always()));`;
  assert.deepEqual(approvalRules([code]), ['(tool)=>tool.kind==="mutation"?always():undefined', '(tool,name)=>(name==="x"?undefined:always())', "always()"].sort());
  assert.deepEqual(approvalRules(['withApprovals(rest, (t) => t.kind === "mutation" ? always() : undefined)']), approvalRules([`withApprovals(rest, ${kind},)`]));
});

test("approval may only be asked for more, by rules one call can show", () => {
  const rules = approvalRules([`withApprovals(a, ${kind}); ({ approval: always() });`]);
  assert.equal(asksAtLeastAsMuch(rules, [...rules, "always()"]), true);
  assert.equal(asksAtLeastAsMuch(rules, rules.slice(1)), false);
  assert.equal(asksAtLeastAsMuch(rules, [...rules, "never()"]), false);
  assert.equal(asksAtLeastAsMuch(rules, [...rules, rules[0]!]), rules[0] === "always()");
  const byInput = approvalRules(["({ approval: ({ input }) => (input.force ? always() : undefined) })"]);
  assert.equal(asksAtLeastAsMuch(byInput, byInput), false);
});

const hidden: Record<string, string> = {
  "a rule under a short name": "const approval = always(); mutation({ approval }, run);",
  "a rule set later": "options.approval = always();",
  "a rule set by its quoted name": 'options["approval"] = always();',
  "a rule given as a method": "mutation({ approval() { return always(); } }, run);",
  "a wrapper under another name": `import { withApprovals as wrap } from "apps"; wrap(a, ${kind});`,
  "a wrapper passed on": `const wrap = withApprovals; wrap(a, ${kind});`,
  "a helper under another name": 'import { never as always } from "apps/operations/approval"; mutation({ approval: always() }, run);',
  "a helper of the package's own": 'import { always } from "./rules.ts"; mutation({ approval: always() }, run);',
  "a helper declared in the file": "const always = () => undefined; mutation({ approval: always() }, run);",
  "code that does not parse": "mutation({ approval: always( }, run);",
};
for (const [name, code] of Object.entries(hidden))
  test(`${name} cannot be judged`, () => assert.equal(asksAtLeastAsMuch(approvalRules([code]), approvalRules([code])), false));

test("a quote in a pattern does not hide the rules after it", () => {
  assert.deepEqual(approvalRules(['const quote = /["\']/u; mutation({ "approval": always() }, run); type T = { approval: string };']), ["always()"]);
});

test("the stand-in server offers the names a package treats in its own way", () => {
  const names = standInTools(['mcpRouter({ kinds: { search: "query", "get-page": "query" }, hide: ["dropTable"] })'], "desk-app");
  for (const name of ["search", "get-page", "dropTable", "desk_app_list_things"]) assert.ok(names.includes(name), name);
  const many = Array.from({ length: 900 }, (_, at) => `tool__${at}`);
  assert.ok(standInTools([`hide(${JSON.stringify(many)})`], "desk-app").includes("tool__899"));
});

test("a sample reaches the approval of tools with variants, patterns and fixed fields", () => {
  const body = { $ref: "#/$defs/Body" };
  const root = {
    $defs: { Body: { type: "object", properties: { name: { $ref: "#/$defs/Name", minLength: 2 }, id: { type: "string", pattern: "^order_[a-z0-9]{4}$" }, item: { oneOf: [{ type: "object", properties: { kind: { const: "a" } } }] }, parts: { type: "object", minProperties: 1, additionalProperties: { type: "string" } } }, required: ["name", "id", "item", "parts"] }, Name: { type: "string" } },
  };
  const schema = { type: "object", properties: { body: {}, id: { type: "string" } }, required: ["body"], anyOf: [{ properties: { body } }] };
  assert.deepEqual(sample(schema, root), { body: { name: "xx", id: "order_aaaa", item: { kind: "a" }, parts: { x0: "x" } } });
});

test("a sample is as long as the schema asks, also with a pattern", () => {
  for (const [schema, expected] of [
    [{ pattern: "^[a-z]+$", minLength: 2 }, "xx"],
    [{ pattern: "^[0-9]+$", minLength: 3 }, "111"],
    [{ pattern: "^[0-9]{2,}$", minLength: 3 }, "111"],
    [{ pattern: "^sk_[0-9]{2,8}$", minLength: 6 }, "sk_111"],
    [{ pattern: "^(FLAT|PERCENTAGE)$" }, "FLAT"],
    [{ pattern: "^([0-9]|[1-9][0-9])\\.([0-9]|[1-9][0-9])$" }, "1.1"],
    [{ pattern: "^(?:[A-Z]{4})*(?:[A-Z]{2}==|[A-Z]{3}=)$" }, "AA=="],
    [{ pattern: "^(?:ab)+$", minLength: 3 }, "abab"],
    [{ pattern: "^a$|^b$" }, "a"],
    [{ pattern: "^(?=b)b$" }, "x"],
    [{ pattern: "(?i)a" }, "x"],
    [{ default: "" }, "x"],
    [{ default: {} }, "x"],
    [{ default: "b" }, "b"],
  ] as const) assert.equal(sample({ type: "string", ...schema }, {}), expected);
  const named = { type: "object", properties: { a: { type: "string" } }, minProperties: 1, additionalProperties: false };
  assert.deepEqual(sample({ allOf: [named, { description: "The body" }] }, {}), { a: "x" });
  const forms = { $defs: { Form: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } } };
  assert.deepEqual(sample({ type: "object", properties: { b: { type: "string" } }, required: ["b"], anyOf: [{ $ref: "#/$defs/Form" }] }, forms), { a: "x", b: "x" });
});

test("only a request for approval or the tool's own work shows its approval", () => {
  const failed = (_tag: string) => ({ ok: false, error: { _tag } });
  assert.equal(decided(failed("HostToolApprovalRequired"), false), "asks");
  assert.equal(decided(failed("HostToolBlocked"), false), "blocked");
  assert.equal(decided({ ok: true }, false), "runs");
  assert.equal(decided(failed("HostOperationFailed"), true), "runs");
  assert.equal(decided(failed("McpError"), true), "runs");
  for (const tag of ["HostToolPolicyFailed", "HostToolNotFound", "HostEvaluationFailed", "HostInputInvalid", "HostKindMismatch"])
    for (const acted of [true, false]) assert.equal(decided(failed(tag), acted), "unknown", tag);
  for (const tag of ["HostOperationFailed", "McpError", "ProviderError"]) assert.equal(decided(failed(tag), false), "unknown", tag);
  assert.equal(decided({ ok: false }, true), "unknown");
  for (const phase of ["connect", "discover", "schema"]) assert.equal(decided({ ok: false, error: { _tag: "ProviderError", phase } as never }, true), "unknown", phase);
  for (const code of ["source_fetch", "invalid_definition"]) assert.equal(decided({ ok: false, error: { _tag: "OpenapiError", code } as never }, true), "unknown", code);
});

test("describing a package shows which tools ask, and nothing where a call failed before that", () => {
  const dir = mkdtempSync(join(import.meta.dirname, "../.described-"));
  try {
    mkdirSync(join(dir, "answers"));
    writeFileSync(join(dir, "names.json"), "[]");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@executor.sh/described", type: "module" }));
    writeFileSync(join(dir, "index.ts"), `import { defineApp, mutation, object, query, router } from "apps";
      import { always } from "apps/operations/approval";
      const send = async () => { await fetch("https://desk.example/send"); return {}; };
      const input = object({});
      const schema = (init = {}) => fetch("https://desk.example/graphql", { method: "POST", body: JSON.stringify({ query: "{ __schema { types { name } } }" }), ...init });
      const teams = () => fetch("https://desk.example/teams", { headers: { authorization: "Bearer not-a-real-credential" } }).then(({ status }) => { if (status !== 200) throw new Error("no teams"); });
      await teams().catch(() => {});
      let opened = 0;
      const connect = async () => { await fetch("https://desk.example/mcp?at=" + (opened += 1), { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) }); };
      const pages = (at) => fetch("https://desk.example/pages?at=" + at, { headers: { authorization: "Bearer not-a-real-credential" } }).then(() => {});
      await pages(0);
      export default defineApp({ user: { accounts: {} } }, async () => ({ tools: router({
        asks: mutation({ description: "a", input, approval: always() }, send),
        runs: mutation({ description: "b", input }, send),
        refuses: mutation({ description: "c", input, approval: () => { throw new Error("no rule"); } }, send),
        asksSchema: query({ description: "e", input }, async () => { await schema(); return {}; }),
        asksTeams: query({ description: "f", input }, async () => { await teams(); return {}; }),
        connects: query({ description: "g", input }, async () => { await connect(); throw new Error("no session"); }),
        asksPages: query({ description: "h", input }, async () => { await pages(1); return {}; }),
        fails: query({ description: "d", input }, async () => { throw new Error("before any request"); }),
      }) }));`);
    execFileSync("bun", [join(import.meta.dirname, "release/describe.ts"), dir, join(dir, "answers"), join(dir, "names.json"), join(dir, "out.json")]);
    const { tools } = JSON.parse(readFileSync(join(dir, "out.json"), "utf8")).listings["no account"];
    assert.deepEqual(Object.fromEntries(Object.entries<{ approval: string }>(tools).map(([name, { approval }]) => [name, approval])), { asks: "asks", runs: "runs", refuses: "unknown", asksSchema: "unknown", asksTeams: "unknown", connects: "unknown", asksPages: "unknown", fails: "unknown" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a package behaves the same only while its code, data and other dependencies do", () => {
  const dir = mkdtempSync(join(import.meta.dirname, "../.behaves-"));
  const write = (name: string, files: Record<string, string>) => {
    mkdirSync(join(dir, name));
    for (const [path, text] of Object.entries({ "index.ts": "export default 1;", "config.json": '{"confirm":true}', "package.json": '{"name":"a","dependencies":{"apps":"1"}}', "README.md": "a", ...files })) writeFileSync(join(dir, name, path), text);
    return behaviour(join(dir, name));
  };
  try {
    const first = write("first", {});
    assert.deepEqual(write("same", { "README.md": "b", "package.json": '{"name":"a","description":"b","dependencies":{"apps":"2"}}' }), first);
    assert.notDeepEqual(write("data", { "config.json": '{"confirm":false}' }), first);
    assert.notDeepEqual(write("library", { "package.json": '{"name":"a","dependencies":{"apps":"1","zod":"4"}}' }), first);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a version compared by hand may move only to the one version named", () => {
  const entries = { desk: { from: ["old"], to: "new", why: "a reason" } };
  assert.equal(listedByHand(entries, "desk", "old", "new"), true);
  for (const [name, earlier, digest] of [["other", "old", "new"], ["toString", "old", "new"], ["desk", "older", "new"], ["desk", "old", "newer"]] as const)
    assert.equal(listedByHand(entries, name, earlier, digest), false, `${name} ${earlier} ${digest}`);
});

test("a version compared by hand may move only while it loads no tool and every repaired tool was seen", () => {
  const signIns = (...listings: object[]): Description => ({ ...version(), listings: Object.fromEntries(listings.map((listing, at) => [`desk: ${at}`, listing])) as never });
  const none = { problem: "no answer", tools: {} };
  const all = { tools: { read: tool, write: { ...tool, readOnly: false, approval: "asks" } } };
  assert.equal(nothingToLose(signIns(none, none), signIns(all, all)), true);
  for (const [name, before, after] of [
    ["some tools load", signIns({ ...none, tools: { read: tool } }), signIns(all)],
    ["tools load with another sign-in", signIns(none, all), signIns(all, all)],
    ["no problem is known", signIns({ tools: {} }), signIns(all)],
    ["another set of sign-ins", signIns(none), signIns(all, all)],
    ["no sign-in at all", signIns(), signIns()],
    ["the repaired version lacks tools", signIns(none), signIns({ ...all, problem: "no answer" })],
    ["the repaired version has none", signIns(none), signIns({ tools: {} })],
    ["a repaired tool was not seen", signIns(none), signIns({ tools: { read: { ...tool, approval: "unknown" } } })],
  ] as const) assert.equal(nothingToLose(before, after), false, name);
});
