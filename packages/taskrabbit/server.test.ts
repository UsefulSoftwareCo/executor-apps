// The server's tools through a stand-in that refuses what Taskrabbit refuses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAppHandler, hostContext } from "apps/host";
import app from "./index.ts";

type Message = Record<string, any>;
const input = { type: "object", properties: { value: { type: "string" } } };
const list = [
  { name: "look", description: "Looks.", inputSchema: input, annotations: { title: "Look", readOnlyHint: true } },
  { name: "draft", inputSchema: input, annotations: { readOnlyHint: false } },
  { name: "things.unmarked", inputSchema: input },
];
const handle = createAppHandler(app);
/** One request to the app, while `answer` stands in for the server. */
const ask = async (body: object, answer: (message: Message) => Response | Message): Promise<Message> => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(url, init);
    const message = (await request.json()) as Message;
    assert.equal(request.url, "https://mcp.taskrabbit.com/mcp");
    assert.equal(request.headers.get("mcp-protocol-version"), "2026-07-28");
    assert.equal(message.params._meta["io.modelcontextprotocol/protocolVersion"], "2026-07-28");
    assert.equal(request.headers.get("mcp-method"), message.method);
    assert.equal(request.headers.get("mcp-name"), message.params.name ?? null);
    const reply = answer(message);
    return reply instanceof Response ? reply : Response.json({ jsonrpc: "2.0", id: message.id, ...reply });
  }) as typeof fetch;
  try {
    return (await (await handle(new Request("https://app.invalid", { method: "POST", body: JSON.stringify(body) }), hostContext({ app: {} } as never))).json()) as Message;
  } finally {
    globalThis.fetch = original;
  }
};
const tools = { result: { resultType: "complete", tools: list } };
const look = (answer: (message: Message) => Response | Message) =>
  ask({ operation: "call", tool: "look", input: {} }, (message) => (message.method === "tools/list" ? tools : answer(message)));
const said = { resultType: "complete", content: [{ type: "text", text: "Hi" }] };

test("lists every page with the server's names, and only what it marks as read-only is a query", async () => {
  const { value } = await ask({ operation: "inspect" }, ({ params: { cursor } }) => ({
    result: cursor === undefined ? { resultType: "complete", tools: list.slice(0, 2), nextCursor: "2" } : { resultType: "complete", tools: list.slice(2) },
  }));
  assert.deepEqual(value.tools.map((tool: Message) => [tool.name, tool.readOnly]), [["look", true], ["draft", false], ["things.unmarked", false]]);
  const endless = await ask({ operation: "inspect" }, () => ({ result: { ...tools.result, nextCursor: "again" } }));
  assert.match(JSON.stringify(endless), /lists more tools/u);
});

test("a tool that changes something asks for approval and sends nothing before", async () => {
  for (const tool of ["draft", "things.unmarked"]) {
    const reply = await ask({ operation: "call", tool, input: {} }, (message) => {
      assert.equal(message.method, "tools/list");
      return tools;
    });
    assert.match(JSON.stringify(reply), /approval/iu);
  }
});

test("reads an answer as JSON, and as events after notifications and other replies", async () => {
  assert.deepEqual((await look(() => ({ result: said }))).value, { content: said.content });
  let cancelled = false;
  const reply = await look(({ id }) => {
    const text = [
      ": hello\r\n\r\n",
      `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}\r\n\r\n`,
      `data: ${JSON.stringify({ jsonrpc: "2.0", id: "other", result: { content: [] } })}\n\n`,
      `event: message\ndata: {"jsonrpc":"2.0","id":"${id}",\ndata: "result":${JSON.stringify(said)}}\n\n`,
    ].join("");
    // The stream stays open and is cut at every place, as a network may do.
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => [...new TextEncoder().encode(text)].forEach((byte) => controller.enqueue(Uint8Array.of(byte))),
      cancel: () => void (cancelled = true),
    });
    return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  });
  assert.deepEqual(reply.value, { content: said.content });
  assert.equal(cancelled, true);
});

test("whatever is not an answer is an error that says why", async () => {
  const cases: [(message: Message) => Response | Message, RegExp][] = [
    [({ id }) => Response.json({ jsonrpc: "2.0", id, error: { code: -32022, message: "Unsupported protocol version" } }, { status: 400 }), /HTTP 400.*Unsupported protocol version/u],
    [() => Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 }), /Parse error/u],
    [() => ({ result: { ...said, isError: true, content: [{ type: "text", text: "City or postal code is missing" }] } }), /City or postal code is missing/u],
    [() => ({ result: { resultType: "input_required" } }), /cannot handle/u],
    [() => ({ result: said, error: { message: "Both" } }), /Both/u],
    [() => ({ id: "other", result: said }), /no reply/u],
    [() => new Response("<html>", { status: 502 }), /HTTP 502.*cannot be read/u],
    [() => new Response(null, { status: 202 }), /no reply|cannot be read/u],
    [() => new Response("x".repeat(4_000_001)), /too long/u],
    [() => ({ result: {} }), /./u],
    [() => ({ result: { content: "Hi" } }), /./u],
  ];
  for (const [answer, why] of cases) {
    const reply = await look(answer);
    assert.equal(reply.ok, false, `${why}`);
    assert.match(JSON.stringify(reply.error), why);
  }
});
