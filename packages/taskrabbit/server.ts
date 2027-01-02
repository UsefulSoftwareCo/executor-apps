import { array, dynamicRouter, json, jsonSchema, mutation, object, query, record, string, ValidationError, type JsonObject } from "apps";

// Taskrabbit's MCP server accepts only MCP 2026-07-28, which has no sessions: every request names the version and the
// client itself. `mcpRouter` speaks the versions before it and is refused, so this app sends the two requests it needs
// itself. Once `mcpRouter` speaks 2026-07-28, it can replace this file.
const url = "https://mcp.taskrabbit.com/mcp";
const version = "2026-07-28";
const timeoutMs = 60_000;
const maxCharacters = 4_000_000;

const Reply = object({
  result: record(json()).optional(),
  error: object({ message: string() }).optional(),
});
const Tools = object({
  tools: array(
    object({
      name: string(),
      title: string().optional(),
      description: string().optional(),
      inputSchema: record(json()),
      annotations: record(json()).optional(),
    }),
  ),
  nextCursor: string().optional(),
});
/** What a tool returns, as `mcpRouter` declares it. */
const answer: JsonObject = {
  type: "object",
  properties: {
    content: { type: "array", items: { type: "object" } },
    structuredContent: { type: "object" },
    isError: { type: "boolean" },
    _meta: { type: "object" },
  },
  required: ["content"],
};

/** The messages in a reply: one as JSON, or any number as server-sent events, which may begin with notifications. */
async function* messages(response: Response): AsyncGenerator<unknown> {
  const events = response.headers.get("content-type")?.startsWith("text/event-stream") === true;
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (reader === undefined) return;
  try {
    let text = "";
    for (let read = 0; ; ) {
      const { done, value = "" } = await reader.read();
      read += value.length;
      if (read > maxCharacters) throw new Error("Taskrabbit's reply is too long");
      text += value;
      if (events) {
        // An event ends with an empty line. A line break cut in half waits for its other half.
        const parts = (done ? `${text}\n\n` : text).split(/\r\n\r\n|\n\n|\r\r(?!$)/u);
        text = done ? "" : parts.pop()!;
        for (const part of parts) {
          const data = part.split(/\r\n|\n|\r/u).flatMap((line) => (line.startsWith("data:") ? [line.slice(5).replace(/^ /u, "")] : []));
          if (data.join("") !== "") yield JSON.parse(data.join("\n"));
        }
      }
      if (done) break;
    }
    if (!events) yield JSON.parse(text);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

const ask = async (fetch: typeof globalThis.fetch, signal: AbortSignal | undefined, method: string, params: JsonObject) => {
  const id = crypto.randomUUID();
  const response = await fetch(url, {
    method: "POST",
    signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal === undefined ? [] : [signal])]),
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": version,
      "mcp-method": method,
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientInfo": { name: "Executor", version: "2" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const refused = (why: string) => new Error(`Taskrabbit refused ${method} (HTTP ${response.status}): ${why}`);
  try {
    for await (const message of messages(response)) {
      // A refusal of a request the server could not read has no id. Anything else without ours is not the reply.
      const { id: of, error: failed } = message as { id?: unknown; error?: unknown };
      if (of !== id && !(failed !== undefined && (of === undefined || of === null))) continue;
      const { result, error } = Reply.parse(message);
      if (error !== undefined || result === undefined || !response.ok) throw refused(error?.message ?? "no result");
      // The server may also ask the user something, which needs a capability this app does not claim.
      if (result.resultType !== undefined && result.resultType !== "complete")
        throw new Error(`Taskrabbit answered ${method} with ${JSON.stringify(result.resultType)}, which this app cannot handle`);
      return result;
    }
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof ValidationError) throw refused("its reply cannot be read");
    throw error;
  }
  throw refused("no reply");
};

/**
 * An input without the list of which fields must come together ("city and state, or a postal code"). With it, agents
 * see no fields at all. The server checks it itself, and its descriptions say it.
 */
const readable = ({ anyOf, ...schema }: JsonObject): JsonObject =>
  anyOf === undefined || (schema.properties !== undefined && Array.isArray(anyOf) && anyOf.every((one) => Object.keys(one as object).join() === "required"))
    ? schema
    : { ...schema, anyOf };

/** The server's tools, as it lists them now, with its own names, inputs, texts and read-only marks. */
export const serverTools = (fetch: typeof globalThis.fetch, signal: AbortSignal | undefined) => {
  const load = async () => {
    const found = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const { tools, nextCursor } = Tools.parse(await ask(fetch, signal, "tools/list", cursor === undefined ? {} : { cursor }));
      found.push(...tools);
      cursor = nextCursor;
      if (cursor === undefined)
        return found.map(({ name, title, description, inputSchema, annotations = {} }) => ({
          name,
          ...(title === undefined ? {} : { title }),
          description: description ?? title ?? name,
          inputSchema: readable(inputSchema),
          outputSchema: answer,
          // Only what the server marks as read-only is a query; everything else asks for approval in index.ts.
          readOnly: annotations.readOnlyHint === true,
          annotations: { ...annotations, readOnlyHint: annotations.readOnlyHint === true },
        }));
    }
    throw new Error("Taskrabbit lists more tools than this app reads");
  };
  let loaded: ReturnType<typeof load> | undefined;
  const list = () => (loaded ??= load());
  return dynamicRouter({
    list,
    resolve: async (name) => {
      const tool = (await list()).find((one) => one.name === name);
      if (tool === undefined) return undefined;
      const options = { description: tool.description, input: jsonSchema(tool.inputSchema), output: jsonSchema(answer), annotations: tool.annotations };
      const run = async (_context: unknown, input: unknown) => {
        // `resultType` and `_meta` belong to the exchange, the rest is the tool's answer.
        const { resultType: _type, _meta, ...result } = await ask(fetch, signal, "tools/call", { name, arguments: input as JsonObject });
        // Thrown, so that the call counts as failed; the server's text says what to change.
        if (result.isError === true)
          throw new Error((Array.isArray(result.content) ? result.content : []).flatMap((part) => ((part as JsonObject)?.type === "text" ? [String((part as JsonObject).text)] : [])).join("\n") || `${name} failed`);
        return result;
      };
      return tool.readOnly ? query(options, run) : mutation(options, run);
    },
  });
};
