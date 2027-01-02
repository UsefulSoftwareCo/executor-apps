import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalRules, asksAtLeastAsMuch } from "./release/approvals.ts";
import { differences, differencesAfterRepair, lostItsTools, standInTools, type Description } from "./release/compare.ts";
import { putBack } from "./release/put-back.ts";
import { sample } from "./release/sample.ts";
import { waitsFrom } from "./release/updates.ts";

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
  assert.deepEqual(differences(version(), version({ tools: { read: reworded, list: tool } })), []);
  assert.deepEqual(differences(version(), version({ tools: { read: { ...tool, kindConfirmed: true } } })), []);
  assert.deepEqual(differences(version(), version({ accounts: auth({ guide: "Look under Keys", fields: { type: "object", properties: { token: { type: "string", title: "Key" } } } }) })), []);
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

const described = (input: object, change: object = {}) => ({ inputSchema: { type: "object", properties: { input: { type: "object", properties: input, required: Object.keys(input), additionalProperties: false } } }, readOnly: false, approval: "asks", reaches: ["https://desk.example"], ...change });
const place = (fields: object, required: string[] = []) => ({ type: "object", properties: fields, required, additionalProperties: false });
const text = { type: "string" };
const write = described({ headers: place({ "X-Api-Key": text, language: text }, ["language"]) });
const key = [{ in: "header", name: "x-api-key" }];
const filling = (tools: Record<string, object>, fills: object[] = key): Description => ({ ...version({ tools }), listings: { "desk: key": { tools: tools as never, fills: fills as never } } });
const repaired = (old: Record<string, object>, now: Record<string, object>, options: { put?: Record<string, object>; accepted?: string[]; fills?: object[] } = {}) =>
  differencesAfterRepair([filling({ ...old, ...options.put }, options.fills), filling({ ...now, ...options.put }, options.fills)], filling(now, options.fills), options.accepted);

test("a repair that keeps what the tools were has no differences", () => {
  assert.deepEqual(repaired({ write, read: tool }, { write, read: tool }), []);
  assert.deepEqual(repaired({ write }, { write }, { put: { "old.removedByTheService1": described({}) } }), [], "an operation only the put-back description has");
});

test("a repair may drop the field the app fills in and add fields that may be left out", () => {
  assert.deepEqual(repaired({ write }, { write: described({ headers: place({ language: text }, ["language"]) }) }), []);
  assert.deepEqual(repaired({ write }, { write: described({ headers: place({ language: text, region: text }, ["language"]) }) }), []);
  const onlyKey = described({ headers: place({ "x-api-key": text }, ["x-api-key"]) });
  assert.deepEqual(repaired({ write: onlyKey }, { write: described({}) }), []);
});

const pointing = (form: object) => {
  const inner = { oneOf: [{ $ref: "#/$defs/Form" }, place({ c: text })] };
  const { inputSchema, ...rest } = described({ body: { $ref: "#/$defs/Body" } });
  return { ...rest, inputSchema: { ...inputSchema, $defs: { Body: place({ inner }), Form: form } } };
};
test("a repair may add fields that may be left out to one of several forms, also by reference", () => {
  const forms = (fields: object) => described({ body: { anyOf: [place(fields), { type: "null" }] } });
  assert.deepEqual(repaired({ write: forms({ a: text }) }, { write: forms({ a: text, b: text }) }), []);
  const pointed = (fields: object) => ({ ...described({}), inputSchema: { type: "object", properties: { input: { $ref: "#/$defs/Body" } }, $defs: { Body: place(fields) } } });
  assert.deepEqual(repaired({ write: pointed({ a: text }) }, { write: pointed({ a: text, b: text }) }), []);
});

test("a version counts as offering nothing only when a place it needs was missing", () => {
  const source = "https://desk.example/api.json";
  const described = { [source]: ["/paths/~1old/post/parameters"] };
  const broken = { ...version({ complete: false, tools: {} }), described };
  const back = (restored: string[]): Description => ({ ...version(), restored: { [source]: restored } });
  assert.equal(lostItsTools(broken, back(["/paths/~1old/post/parameters"])), true);
  assert.equal(lostItsTools(broken, back([])), false, "nothing was missing: it failed for another reason");
  assert.equal(lostItsTools(broken, back(["/paths/~1other/get"])), false, "only another version's place was missing");
  assert.equal(lostItsTools(version(), back(["/paths/~1old/post/parameters"])), false);
});

const repairs: Record<string, ReadonlyArray<string>> = {
  "another field that is gone": repaired({ write }, { write: described({ headers: place({ "X-Api-Key": text }) }) }),
  "the app's field gone from another place": repaired({ write: described({ query: place({ "x-api-key": text }) }) }, { write: described({ query: place({}) }) }),
  "a field that is now required": repaired({ write }, { write: described({ headers: place({ "X-Api-Key": text, language: text, region: text }, ["language", "region"]) }) }),
  "an optional field that is now required": repaired({ write }, { write: described({ headers: place({ "X-Api-Key": text, language: text }, ["X-Api-Key", "language"]) }) }),
  "the field the app fills in under another sign-in method": repaired({ write }, { write: described({ headers: place({ language: text }, ["language"]) }) }, { fills: [] }),
  "a tool that is gone with what the service removed": repaired({ write }, { write }, { put: { read: tool } }),
  "a field added to one of several exclusive forms": repaired(
    { write: described({ body: { oneOf: [place({ a: text }, ["a"]), place({ b: text })] } }) },
    { write: described({ body: { oneOf: [place({ a: text }, ["a"]), place({ a: text, b: text })] } }) },
  ),
  "a field added to a definition an exclusive form points to": repaired(
    { write: pointing(place({ b: text })) },
    { write: pointing(place({ a: text, b: text })) },
  ),
  "a read nobody saw, in both": repaired({ read: { ...tool, approval: "unknown" } }, { read: { ...tool, approval: "unknown" } }),
  "a field that takes something else": repaired({ write }, { write: described({ headers: place({ language: { type: "number" } }, ["language"]) }) }),
  "a field named where any was taken": repaired(
    { write: described({ body: { type: "object", properties: {} } }) },
    { write: described({ body: { type: "object", properties: { note: text } } }) },
  ),
  "a tool that no longer asks": repaired({ write }, { write: { ...write, approval: "runs" } }),
  "a tool that asks now": repaired({ write: { ...write, approval: "runs" } }, { write }),
  "a change nobody saw ask, in both": repaired({ write: { ...write, approval: "unknown" } }, { write: { ...write, approval: "unknown" } }),
  "a tool at another address": repaired({ write }, { write: { ...write, reaches: ["https://other.example"] } }),
  "a tool that starts making changes": repaired({ read: tool }, { read: { ...tool, readOnly: false } }),
  "a tool that is gone": repaired({ write, read: tool }, { write }),
  "a new tool, even one that only reads": repaired({ write }, { write, read: tool }),
  "a tool that is another one without what the service removed": differencesAfterRepair([filling({ write }), filling({ write })], filling({ write: { ...write, approval: "runs" } })),
  "a version that still lists nothing": differencesAfterRepair([{ ...version({ complete: false }) }, filling({ write })], filling({ write })),
  "a new service address": differencesAfterRepair([filling({ write }), { ...filling({ write }), requirements: version({ accounts: slot({ hosts: ["desk.example", "files.example"] }) }).requirements }], filling({ write })),
};
for (const [name, found] of Object.entries(repairs))
  test(`after a repair, ${name} is a difference`, () => assert.notDeepEqual(found, []));

test("an accepted input change covers only that tool's input", () => {
  const other = described({ headers: place({ language: { type: "number" } }, ["language"]) });
  assert.deepEqual(repaired({ write }, { write: other }, { accepted: ["write"] }), []);
  assert.notDeepEqual(repaired({ write, send: write }, { write: other, send: other }, { accepted: ["write"] }), []);
  assert.notDeepEqual(repaired({ write }, { write: { ...other, approval: "runs" } }, { accepted: ["write"] }), []);
});

test("only what the description lacks is put back", () => {
  const description = { paths: { "/notes/{id}": { get: { operationId: "getNote", parameters: [{ name: "id" }] } } } };
  const { description: put, restored } = putBack(description, ["/paths/~1notes~1{id}/get/parameters", "/paths/~1notes~1{id}/options", "/paths/~1old/post/parameters"]) as { description: any; restored: string[] };
  assert.deepEqual(restored, ["/paths/~1notes~1{id}/options", "/paths/~1old/post/parameters"]);
  assert.deepEqual(put.paths["/notes/{id}"].get, description.paths["/notes/{id}"].get);
  assert.ok(put.paths["/notes/{id}"].options.responses);
  assert.deepEqual(put.paths["/old"].post.parameters, []);
  assert.equal("/old" in description.paths, false, "the service's own answer stays as it was");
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
  ] as const) assert.equal(sample({ type: "string", ...schema }, {}), expected);
  const named = { type: "object", properties: { a: { type: "string" } }, minProperties: 1, additionalProperties: false };
  assert.deepEqual(sample({ allOf: [named, { description: "The body" }] }, {}), { a: "x" });
  const forms = { $defs: { Form: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } } };
  assert.deepEqual(sample({ type: "object", properties: { b: { type: "string" } }, required: ["b"], anyOf: [{ $ref: "#/$defs/Form" }] }, forms), { a: "x", b: "x" });
});

test("only copies that have no tool to lose skip the day of waiting", () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(waitsFrom(5 * day, { follows: ["a", "b"], offeredNothing: ["a", "b"] }), 4 * day);
  assert.equal(waitsFrom(5 * day, { follows: ["a", "b"], offeredNothing: ["a"] }), 5 * day);
  assert.equal(waitsFrom(5 * day, { follows: ["a"] }), 5 * day);
  assert.equal(waitsFrom(5 * day, { follows: [], offeredNothing: [] }), 5 * day);
  assert.equal(waitsFrom(5 * day, undefined), 5 * day);
});
