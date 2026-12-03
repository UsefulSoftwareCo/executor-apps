import assert from "node:assert/strict";
import { test } from "node:test";
import { CatalogUnavailable, describeEngine, engineId, listEngines, mainParameter, maxListedOptions, queryParameter, readEngine, readResource } from "./catalog.ts";

type Call = { url: string; init: RequestInit };

const server = (respond: (uri: string) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const fetcher = (async (input: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    const { params } = JSON.parse(String(init.body)) as { params: { uri: string } };
    return respond(params.uri);
  }) as typeof fetch;
  return { calls, fetcher };
};

const rpc = (payload: unknown, type = "application/json") => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, ...(payload as object) }), { headers: { "content-type": type } });
const resource = (uri: string, document: unknown) => rpc({ result: { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(document) }] } });
const unknownEngine = () => rpc({ error: { code: -32602, message: "Unknown engine: 'nope'. See serpapi://engines for the full list." } });

const index = { count: 4, engines: ["amazon", "google", "google_maps", "google_maps_reviews"], schema: {} };
const common = { engine: { description: "Set to the engine id.", group: "serpapi_parameters", required: true }, no_cache: { description: "Skip the cache.", group: "serpapi_parameters", type: "checkbox" } };
const google = {
  engine: "google",
  params: {
    q: { description: "The query.", group: "search_query", required: true },
    location: { description: "Where to search from.", group: "geographic_location", type: "location" },
    gl: { description: "Country.", group: "localization", type: "select", options: Array.from({ length: 244 }, (_, i) => `c${i}`) },
    tbm: { description: "Kind of search.", group: "advanced", type: "select", options: [["isch", "Images - isch"], ["nws", "News - nws"]] },
  },
  common_params: common,
};
const flightsCalendar = {
  engine: "google_flights_calendar",
  params: {
    departure_id: { description: "Where from.", group: "search_query", required: true },
    arrival_id: { description: "Where to.", group: "search_query", required: true },
    currency: { description: "Currency.", group: "localization", type: "select", options: ["USD", "EUR"] },
  },
  common_params: common,
};

test("lists engine ids, and filters them by text", async () => {
  const { calls, fetcher } = server((uri) => resource(uri, index));
  assert.deepEqual(await listEngines(fetcher, undefined), { count: 4, engines: index.engines });
  assert.deepEqual(await listEngines(fetcher, undefined, " MAPS "), { count: 2, engines: ["google_maps", "google_maps_reviews"] });
  assert.deepEqual(await listEngines(fetcher, undefined, "bing"), { count: 0, engines: [] });
  assert.equal(JSON.parse(String(calls[0].init.body)).params.uri, "serpapi://engines");
});

test("asks the MCP server without any credentials", async () => {
  const { calls, fetcher } = server((uri) => resource(uri, google));
  await readEngine(fetcher, undefined, "google");
  const [{ url, init }] = calls;
  assert.equal(url, "https://mcp.serpapi.com/mcp");
  assert.equal(init.method, "POST");
  assert.deepEqual(Object.keys(init.headers as Record<string, string>).sort(), ["accept", "content-type", "mcp-protocol-version"]);
  assert.deepEqual(JSON.parse(String(init.body)), { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "serpapi://engines/google" } });
});

test("an engine the catalog does not list reads as undefined", async () => {
  const { calls, fetcher } = server(unknownEngine);
  assert.equal(await readEngine(fetcher, undefined, "nope"), undefined);
  assert.equal(calls.length, 1);
});

test("text that cannot be an engine id is never sent to the server", async () => {
  const { calls, fetcher } = server(unknownEngine);
  for (const engine of ["Google", "google maps", "../engines", "google/x", "", "google?x=1"]) assert.equal(await readEngine(fetcher, undefined, engine), undefined, engine);
  assert.equal(calls.length, 0);
});

test("a server that is down, slow or confused is CatalogUnavailable, never 'not listed'", async () => {
  const failures: [string, () => Response | Promise<Response>][] = [
    ["HTTP 503", () => new Response("upstream down", { status: 503 })],
    ["did not answer", () => Promise.reject(new TypeError("fetch failed"))],
    ["cannot read", () => new Response("<html>hello</html>", { headers: { "content-type": "text/html" } })],
    ["reported an error", () => rpc({ error: { code: -32603, message: "Internal error" } })],
    ["document this app cannot read", () => rpc({ result: { contents: [{ text: "not json" }] } })],
    ["document this app cannot read", () => rpc({ result: { contents: [] } })],
    ["engine description this app cannot read", () => resource("serpapi://engines/google", { engine: "google" })],
  ];
  for (const [expected, respond] of failures) {
    const { fetcher } = server(respond);
    await assert.rejects(readEngine(fetcher, undefined, "google"), (error: unknown) => {
      assert.ok(error instanceof CatalogUnavailable, expected);
      assert.match(error.message, /^SerpApi's engine catalog could not be read \(/);
      assert.ok(error.message.includes(expected), `${error.message} should mention: ${expected}`);
      return true;
    });
  }
  const { fetcher } = server(() => resource("serpapi://engines", { count: 0 }));
  await assert.rejects(listEngines(fetcher, undefined), CatalogUnavailable);
});

test("a cancelled call stays cancelled instead of reading as an outage", async () => {
  const controller = new AbortController();
  const cancelled = new DOMException("The operation was aborted.", "AbortError");
  const { fetcher } = server(() => {
    controller.abort(cancelled);
    return Promise.reject(cancelled);
  });
  await assert.rejects(readEngine(fetcher, controller.signal, "google"), (error: unknown) => error === cancelled);
});

test("a server that never answers is cut off, and reads as an outage", async () => {
  const neverAnswers = ((_input: unknown, init: RequestInit = {}) =>
    new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as typeof fetch;
  // With and without a signal from the caller, which is combined with the time limit.
  for (const signal of [undefined, new AbortController().signal]) {
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const stillWaiting = new Promise<string>((resolve) => {
      giveUp = setTimeout(() => resolve("still waiting"), 2_000);
    });
    const outcome = await Promise.race([readResource(neverAnswers, signal, "serpapi://engines", 5).catch((error: unknown) => error), stillWaiting]);
    clearTimeout(giveUp);
    assert.ok(outcome instanceof CatalogUnavailable, String(outcome));
    assert.match(outcome.message, /its server did not answer/);
  }
});

test("reads a reply sent as an event stream", async () => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { contents: [{ text: JSON.stringify(google) }] } });
  const { fetcher } = server(() => new Response(`event: message\r\ndata: ${body}\r\n\r\n`, { headers: { "content-type": "text/event-stream" } }));
  assert.deepEqual(Object.keys((await readEngine(fetcher, undefined, "google"))?.params ?? {}), ["q", "location", "gl", "tbm"]);
});

test("an engine id is read in lower case, without the spaces around it", () => {
  assert.equal(engineId(" Google_Maps\n"), "google_maps");
});

test("the main query parameter is the first one in the search_query group", () => {
  assert.deepEqual(mainParameter(google.params), { name: "q" });
  // The group's first parameter, even when it is not marked required (Google Flights).
  assert.deepEqual(mainParameter({ departure_id: { group: "search_query" }, arrival_id: { group: "search_query" }, hl: { group: "localization" } }), { name: "departure_id" });
  // Order in the document decides, not order of the groups.
  assert.deepEqual(mainParameter({ hl: { group: "localization" }, k: { group: "search_query", required: true } }), { name: "k" });
});

test("an engine needing more than one, or with no search_query group, has no main parameter", () => {
  assert.deepEqual(mainParameter(flightsCalendar.params), { name: undefined, required: ["departure_id", "arrival_id"] });
  assert.deepEqual(mainParameter({ token: { group: "advanced", required: true }, hl: { group: "localization" } }), { name: undefined, required: ["token"] });
  assert.deepEqual(mainParameter({}), { name: undefined, required: [] });
});

test("describes an engine, cutting long lists of accepted values", () => {
  const document = { params: google.params, commonParams: google.common_params };
  const description = describeEngine("google", document);
  assert.equal(description.listed, true);
  assert.equal(description.queryParameter, "q");
  assert.deepEqual(description.parameters.map(({ name }) => name), ["q", "location", "gl", "tbm"]);
  assert.deepEqual(description.parameters[0], { name: "q", required: true, group: "search_query", description: "The query." });
  const gl = description.parameters[2];
  assert.equal(gl.options?.length, maxListedOptions);
  assert.equal(gl.optionCount, 244);
  assert.deepEqual(description.parameters[3].options, ["isch", "nws"]);
  assert.deepEqual(description.parameters[3].optionLabels, { isch: "Images - isch", nws: "News - nws" });
  assert.deepEqual(description.commonParameters.map(({ name }) => name), ["engine", "no_cache"]);
  assert.equal(describeEngine("google_flights_calendar", { params: flightsCalendar.params, commonParams: {} }).queryParameter, null);
});

test("describes an engine with the query parameter it is given, in place of the catalog's rule", () => {
  const document = { params: google.params, commonParams: google.common_params };
  assert.equal(describeEngine("google", document, undefined, null).queryParameter, null);
  assert.equal(describeEngine("google", document, "gl", "text").queryParameter, "text");
  assert.equal(describeEngine("google", document, undefined, undefined).queryParameter, "q");
});

test("naming one parameter returns all of its accepted values", () => {
  const document = { params: google.params, commonParams: google.common_params };
  const description = describeEngine("google", document, "gl");
  assert.deepEqual(description.parameters.map(({ name }) => name), ["gl"]);
  assert.equal(description.parameters[0].options?.length, 244);
  assert.equal(description.parameters[0].optionCount, undefined);
  assert.deepEqual(description.commonParameters, []);
  assert.deepEqual(describeEngine("google", document, "no_cache").commonParameters.map(({ name }) => name), ["no_cache"]);
  assert.throws(() => describeEngine("google", document, "nope"), /google engine has no parameter "nope"/);
});

test("a query goes under the engine's main parameter", async () => {
  const { fetcher } = server((uri) => resource(uri, uri.endsWith("/google") ? google : { engine: "amazon", params: { k: { group: "search_query", required: true } }, common_params: {} }));
  assert.equal(await queryParameter(fetcher, undefined, "google"), "q");
  assert.equal(await queryParameter(fetcher, undefined, "amazon"), "k");
});

test("a query for an engine the catalog does not list fails, asking for the engine's own parameter", async () => {
  const { fetcher } = server(unknownEngine);
  await assert.rejects(queryParameter(fetcher, undefined, "brand_new_engine"), {
    name: "Error",
    message:
      'SerpApi\'s engine catalog does not list "brand_new_engine", so query cannot be matched to one of its parameters. If the id is right, the engine is newer than the catalog, which is rebuilt weekly: leave query out and pass the engine\'s own query parameter in params.',
  });
});

test("a query fails the same way when the catalog cannot be read", async () => {
  const { fetcher } = server(() => new Response("down", { status: 502 }));
  await assert.rejects(queryParameter(fetcher, undefined, "google"), {
    name: "Error",
    message:
      "SerpApi's engine catalog could not be read (its server answered HTTP 502). Without it, query cannot be matched to a parameter of google: leave query out and pass the engine's own query parameter in params.",
  });
});

test("a query for an engine with no single query parameter fails, naming what the engine needs", async () => {
  const { fetcher } = server((uri) => resource(uri, uri.endsWith("/google_flights_calendar") ? flightsCalendar : { engine: "x", params: { hl: { group: "localization" } }, common_params: {} }));
  await assert.rejects(queryParameter(fetcher, undefined, "google_flights_calendar"), /has no single query parameter\. Leave query out and pass departure_id, arrival_id in params\./);
  await assert.rejects(queryParameter(fetcher, undefined, "x"), /The x engine takes no query\. Leave query out and pass its parameters in params\./);
});
