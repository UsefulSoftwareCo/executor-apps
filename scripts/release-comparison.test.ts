import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalRules, asksAtLeastAsMuch } from "./release/approvals.ts";
import { differences, standInTools, type Description } from "./release/compare.ts";
import { comparedByHand } from "./release/record.ts";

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

test("a version compared by hand may move only to the one version named, while its tools don't load", () => {
  const entries = { desk: { from: ["old"], to: "new", why: "a reason" } };
  const gone = "desk: apiKey, two accounts: its tools could not all be listed (earlier version: no answer)";
  assert.equal(comparedByHand(entries, "desk", "old", "new", [gone, gone]), true);
  for (const [name, earlier, digest, reasons] of [
    ["other", "old", "new", [gone]],
    ["toString", "old", "new", [gone]],
    ["desk", "older", "new", [gone]],
    ["desk", "old", "newer", [gone]],
    ["desk", "old", "new", [gone, "desk: apiKey: list is gone"]],
    ["desk", "old", "new", ["its sign-in, service addresses or account setup differ"]],
    ["desk", "old", "new", ["desk: apiKey: its tools could not all be listed (no answer)"]],
    ["desk", "old", "new", ["not compared"]],
  ] as const) assert.equal(comparedByHand(entries, name, earlier, digest, reasons), false, `${name} ${earlier} ${digest} ${reasons}`);
});
