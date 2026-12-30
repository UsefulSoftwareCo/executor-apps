import assert from "node:assert/strict";
import { test } from "node:test";
import { asksAtLeastAsMuch, differences, type Description } from "./release/compare.ts";

const tool = { inputSchema: { type: "object", properties: { id: { type: "string", description: "The ID" } } }, readOnly: true, approval: "runs" };
const slot = (change: object = {}) => ({
  desk: { cardinality: "many", definition: { name: "Desk", hosts: ["desk.example"], auth: { key: { type: "secrets", label: "API key", guide: "Find it in settings", fields: { type: "object", properties: { token: { type: "string", title: "Key" } } } } }, ...change } },
});
const version = (options: { accounts?: object; tools?: Record<string, object>; complete?: boolean; sql?: boolean } = {}): Description => ({
  requirements: { accounts: { app: {}, user: options.accounts ?? slot() }, ...(options.sql ? { sql: true } : {}) },
  listings: { "desk: key": { ...(options.complete === false ? { problem: "no answer" } : {}), tools: (options.tools ?? { read: tool }) as never } },
});
const auth = (key: object) => slot({ auth: { key: { type: "secrets", label: "API key", fields: { type: "object", properties: { token: { type: "string" } } }, ...key } } });

test("a fix that keeps sign-in, tools and approvals has no differences", () => {
  const reworded = { ...tool, inputSchema: { type: "object", properties: { id: { type: "string", description: "The ID of the note" } } } };
  assert.deepEqual(differences(version(), version({ tools: { read: reworded, list: tool } })), []);
  assert.deepEqual(differences(version(), version({ tools: { read: { ...tool, kindConfirmed: true } } })), []);
  const asks = { ...tool, readOnly: false, approval: "asks" };
  assert.deepEqual(differences(version({ tools: { old: asks } }), version({ tools: { old: asks, write: { ...asks, approval: "unknown" } } })), []);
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
  "a new tool that may not ask, beside one that does not": [
    version({ tools: { read: tool, old: { ...tool, readOnly: false } } }),
    version({ tools: { read: tool, old: { ...tool, readOnly: false }, write: { ...tool, readOnly: false, approval: "unknown" } } }),
  ],
  "tools that could not all be listed": [version(), version({ complete: false })],
};
for (const [name, [before, after]] of Object.entries(changes))
  test(`${name} is a difference`, () => assert.notDeepEqual(differences(before, after), []));

test("code that decides about approvals may only be added to ask every time", () => {
  const code = ["approval:always(),", "(tool)=>(tool.kind===\"mutation\"?always():undefined),"];
  assert.equal(asksAtLeastAsMuch(code, [...code, "approval:always(),"]), true);
  assert.equal(asksAtLeastAsMuch(code, code.slice(1)), false);
  assert.equal(asksAtLeastAsMuch(code, [...code, "approval:never(),"]), false);
  assert.equal(asksAtLeastAsMuch(code, [code[0]!, "(tool)=>undefined,"]), false);
});
