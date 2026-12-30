import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalRules, asksAtLeastAsMuch, differences, standInTools, type Description } from "./release/compare.ts";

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
  "a new tool that changes things without asking": [version(), version({ tools: { read: tool, write: { ...tool, readOnly: false } } })],
  "a new tool that was not seen asking": [version(), version({ tools: { read: tool, write: { ...tool, readOnly: false, approval: "unknown" } } })],
  "another server": [version(), version({ addresses: ["MCP https://other.example/mcp"] })],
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

test("the stand-in server offers the names a package treats in its own way", () => {
  const names = standInTools(['mcpRouter({ kinds: { search: "query", "get-page": "query" }, hide: ["dropTable"] })'], "desk-app");
  for (const name of ["search", "get-page", "dropTable", "desk_app_list_things"]) assert.ok(names.includes(name), name);
});
