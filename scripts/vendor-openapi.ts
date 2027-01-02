// Refreshes the committed copies of vendors' own OpenAPI documents for packages whose vendor
// publishes them only somewhere a live URL source cannot use: an undocumented docs-site asset that
// may move (TomTom), a zip (Apple), a docs page behind a bot challenge (Lodgify v2) or, since ReadMe
// closed its API registry, only one operation per docs page (Hover, Mural, Walmart).
//
// Each output is the vendor's document, converted from YAML or unzipped where needed, with
// `info.x-executor-source` recording every source URL, its SHA-256 and the retrieval date. A rerun
// always regenerates the file and rewrites it only when its bytes differ; unchanged sources keep
// their recorded retrieval date, so a rerun on unchanged sources leaves a correct file as it is. Some outputs assemble several of the
// vendor's documents into one so tool names stay stable (TomTom's Search, Geocoding and Reverse
// Geocoding documents were one Search API before): their paths are disjoint, and a component that
// two documents define differently is renamed in the later one (`<prefix><name>`), with its refs.
//
// Usage: node scripts/vendor-openapi.ts <package> [--lodgify-v2 <file>] [--pages <dir>]
//   tomtom           fetches TomTom's API Explorer documents (YAML, converted with js-yaml via npx).
//   hover, mural, walmart
//                    puts the definitions together from the reference pages of their ReadMe docs sites.
//                    Walmart's site turns away a second run soon after the first (HTTP 418): leave it
//                    alone for a while, or pass the pages of an earlier run with --pages <dir>, one
//                    JSON file per page with `uri` and `schema` as `data.api` of the page has them.
//   apple-app-store  fetches Apple's App Store Connect OpenAPI zip and unpacks it with `unzip`.
//   lodgify          fetches the v1 document from Lodgify's ReadMe API registry. The v2 document is
//                    only served to a browser that passed docs.lodgify.com's Cloudflare check: open
//                    https://docs.lodgify.com/reference/getallpropertiesasync, run
//                    `copy(JSON.stringify((await (await fetch("/lodgify/api-next/v2/branches/1.0/reference/getallpropertiesasync?reduce=false")).json()).data.api))`
//                    in the developer console, save the clipboard to a file and pass it as
//                    --lodgify-v2. Without the flag, only the v1 document is refreshed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const isObject = (value: Json | undefined): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const root = new URL("..", import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), "vendor-openapi-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

type Fetched = { readonly url: string; readonly sha256: string; readonly document: JsonObject };
type Part = { readonly fetched: Fetched; readonly prefix?: string };
type Output = { readonly file: string; readonly parts: readonly (() => Promise<Part>)[] };

const download = async (url: string): Promise<Buffer> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

const asDocument = (url: string, value: unknown): JsonObject => {
  if (!isObject(value as Json) || typeof (value as JsonObject).openapi !== "string")
    throw new Error(`${url}: not an OpenAPI 3 document`);
  return value as JsonObject;
};

const json = async (url: string): Promise<Fetched> => {
  const bytes = await download(url);
  return { url, sha256: sha256(bytes), document: asDocument(url, JSON.parse(bytes.toString("utf8"))) };
};

const yaml = async (url: string): Promise<Fetched> => {
  const bytes = await download(url);
  const file = join(work, "document.yml");
  writeFileSync(file, bytes);
  const text = execFileSync("npx", ["--yes", "js-yaml@4.1.0", file], { encoding: "utf8", maxBuffer: 1 << 28 });
  return { url, sha256: sha256(bytes), document: asDocument(url, JSON.parse(text)) };
};

const zipped = async (url: string, entry: string): Promise<Fetched> => {
  const bytes = await download(url);
  const file = join(work, "document.zip");
  writeFileSync(file, bytes);
  const text = execFileSync("unzip", ["-p", file, entry], { encoding: "utf8", maxBuffer: 1 << 28 });
  return { url, sha256: sha256(bytes), document: asDocument(url, JSON.parse(text)) };
};

/** A document saved from a page that only a browser can load (see the header). */
const saved = (url: string, file: string, uri: string): Fetched => {
  const text = readFileSync(file, "utf8");
  const api = JSON.parse(text) as { uri?: string; schema?: unknown };
  if (api.uri !== uri) throw new Error(`${file}: expected the API definition ${uri}, got ${api.uri}`);
  const document = asDocument(file, api.schema);
  return { url, sha256: sha256(JSON.stringify(document)), document };
};

const option = (name: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};

type ReadmePage = { readonly uri: string; readonly schema: JsonObject };
const portals = new Map<string, Promise<readonly ReadmePage[]>>();

/** Every public reference page of a ReadMe docs site that documents an operation, by name. */
const readmePages = async (api: string): Promise<readonly ReadmePage[]> => {
  const saved = option("--pages");
  if (saved !== undefined)
    return readdirSync(saved)
      .filter((file) => file.endsWith(".json"))
      .sort()
      .map((file) => JSON.parse(readFileSync(join(saved, file), "utf8")) as ReadmePage)
      .filter((page) => page.uri && page.schema);
  const get = async (path: string, attempt = 0): Promise<any> => {
    const response = await fetch(`${api}${path}`, { signal: AbortSignal.timeout(30_000) });
    if (response.ok) return response.json();
    if (attempt === 4 || (response.status !== 429 && response.status < 500)) throw new Error(`${api}${path}: HTTP ${response.status}`);
    await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 1500));
    return get(path, attempt + 1);
  };
  const slugs = new Set<string>();
  for (const category of (await get("/categories/reference?per_page=100")).data)
    for (let page = 1, seen = 0; ; page++) {
      const list = await get(`/categories/reference/${encodeURIComponent(category.title)}/pages?per_page=100&page=${page}`);
      for (const { slug } of list.data) slugs.add(slug);
      seen += list.data.length;
      if (list.data.length === 0 || seen >= list.total) break;
    }
  const pages = new Map<string, ReadmePage>();
  const queue = [...slugs];
  await Promise.all(
    Array.from({ length: 2 }, async () => {
      for (let slug = queue.shift(); slug !== undefined; slug = queue.shift()) {
        const { api: definition } = (await get(`/reference/${slug}?reduce=false`)).data;
        if (definition?.path && definition.schema) pages.set(slug, { uri: definition.uri, schema: definition.schema });
      }
    }),
  );
  return [...slugs].sort((left, right) => (`${left}.json` < `${right}.json` ? -1 : 1)).flatMap((slug) => pages.get(slug) ?? []);
};

/**
 * A definition without its samples: example requests and answers, code samples, sample blocks in descriptions and, for
 * Hover, sample defaults. They hold names, addresses, phone numbers, signed links and tokens, and this repo is public.
 * `named` says that the keys are names the vendor chose, such as a property called `example`.
 */
const withoutSamples = (value: Json, named: boolean, defaults = true): Json => {
  if (Array.isArray(value)) return value.map((item) => withoutSamples(item, false, defaults));
  if (!isObject(value)) return value;
  const out: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    if (!named && (key === "example" || key === "examples" || key.startsWith("x-") || (key === "default" && !defaults))) continue;
    out[key] =
      !named && key === "description" && typeof item === "string"
        ? item.replace(/```[\s\S]*?(?:```|$)|\[block:[\s\S]*?\[\/block\]/gu, "").trim()
        : withoutSamples(item, !named && ["properties", "patternProperties", "schemas", "parameters", "responses", "headers", "requestBodies", "paths", "content", "$defs"].includes(key), defaults);
  }
  return out;
};

/**
 * One API definition of a ReadMe docs site, put together from its pages. Each page holds the
 * definition cut down to its operation and the components that one uses, so nothing is renamed.
 */
const readme = async (
  api: string,
  uri: string,
  options: { readonly defaults?: boolean; readonly omit?: (path: string) => boolean },
): Promise<Fetched> => {
  if (!portals.has(api)) portals.set(api, readmePages(api));
  const pages = (await portals.get(api)!).filter((page) => page.uri === uri);
  if (pages.length === 0) throw new Error(`${api}: no page of ${uri}`);
  const document: JsonObject = {};
  const components: JsonObject = {};
  const paths: JsonObject = {};
  for (const { schema } of pages) {
    for (const [key, value] of Object.entries(schema))
      if (["openapi", "info", "servers", "security"].includes(key)) document[key] ??= value;
    for (const [path, item] of Object.entries(isObject(schema.paths) ? schema.paths : {}))
      if (options.omit?.(path) !== true) paths[path] = { ...(isObject(paths[path]) ? paths[path] : {}), ...(item as JsonObject) };
    for (const [section, entries] of Object.entries(isObject(schema.components) ? schema.components : {})) {
      const all = (components[section] ??= {}) as JsonObject;
      for (const [name, value] of Object.entries(entries as JsonObject)) {
        if (name in all && JSON.stringify(all[name]) !== JSON.stringify(value)) throw new Error(`${uri}: two versions of ${section}/${name}`);
        all[name] = value;
      }
    }
  }
  Object.assign(document, { paths, components });
  return { url: `${api}${uri.replace(/^\/branches\/[^/]+/u, "")}`, sha256: sha256(JSON.stringify(document)), document: asDocument(uri, withoutSamples(document, false, options.defaults) as JsonObject) };
};

const tomtom = (name: string) => `https://docs.tomtom.com/assets/openapi/${name}`;
const lodgifyV2 = option("--lodgify-v2");

const fromReadme = (api: string, file: string, definition: string, options: Parameters<typeof readme>[2] = {}): Output => ({
  file,
  parts: [async () => ({ fetched: await readme(api, `/branches/${api.split("/").at(-1)}/apis/${definition}`, options) })],
});
const hover = (file: string, definition: string) =>
  // The pages under /oauth/ are the sign-in itself, which takes the integration's client secret.
  fromReadme("https://developers.hover.to/hoverapi/api-next/v2/branches/3", file, definition, { defaults: false, omit: (path) => path.startsWith("/oauth/") });
const walmart = (file: string, definition: string) =>
  fromReadme("https://developer.walmart.com/us-marketplace/api-next/v2/branches/1.0", `${file}.json`, `${definition}.json`);

const outputs: Record<string, readonly Output[]> = {
  mural: [fromReadme("https://developers.mural.co/public/api-next/v2/branches/1.0", "document.json", "mural-public-api-1.json")],
  hover: [hover("rest-api.json", "hover-rest-api.json"), hover("api-v3.json", "hover-api-v3.json")],
  walmart: [
    walmart("items", "item-management"),
    walmart("inventory", "inventory-management"),
    walmart("prices", "price-management"),
    walmart("promotions", "promotion-management"),
    walmart("orders", "order-management"),
    walmart("returns", "returns-management"),
    walmart("fulfillment", "fulfillment-management"),
    walmart("feeds", "feed-management"),
    walmart("reports", "on-request-report-management"),
    walmart("settings", "settings-management"),
    walmart("simplifiedShipping", "simplified-shipping-settings-management"),
    walmart("notifications", "notifications-management"),
    walmart("insights", "insights-management"),
    walmart("assortmentRecommendations", "assortment-recommendations-overview"),
    walmart("recommendations", "recommendations-api"),
    walmart("disputes", "disputes-management"),
    walmart("claims", "claims"),
    walmart("lagTime", "lag-time"),
    walmart("reviews", "reviews-acceleration"),
    walmart("shipWithWalmart", "ship-with-walmart"),
    walmart("utilities", "utilities-management"),
    walmart("payments", "payments"),
    walmart("paymentReports", "payment-reports"),
  ],
  tomtom: [
    {
      file: "search.json",
      parts: [
        async () => ({ fetched: await yaml(tomtom("search-api-explorer.yml")) }),
        async () => ({ fetched: await yaml(tomtom("geocoding_api.yml")), prefix: "Geocoding" }),
        async () => ({ fetched: await yaml(tomtom("reverse_geocoding_api.yml")), prefix: "ReverseGeocoding" }),
      ],
    },
    { file: "routing.json", parts: [async () => ({ fetched: await yaml(tomtom("routing_api.yml")) })] },
    { file: "maps.json", parts: [async () => ({ fetched: await yaml(tomtom("maps_api.yml")) })] },
  ],
  "apple-app-store": [
    {
      file: "openapi.json",
      parts: [
        async () => ({
          fetched: await zipped(
            "https://developer.apple.com/sample-code/app-store-connect/app-store-connect-openapi-specification.zip",
            "openapi.oas.json",
          ),
        }),
      ],
    },
  ],
  lodgify: [
    { file: "v1.json", parts: [async () => ({ fetched: await json("https://dash.readme.com/api/v1/api-registry/1r3vdmvp00hhj") })] },
    ...(lodgifyV2 === undefined
      ? []
      : [
          {
            file: "v2.json",
            parts: [
              async () => ({
                fetched: saved(
                  "https://docs.lodgify.com/lodgify/api-next/v2/branches/1.0/reference/getallpropertiesasync?reduce=false",
                  lodgifyV2,
                  "/branches/1.0/apis/lodgify-public-api-v2.json",
                ),
              }),
            ],
          },
        ]),
  ],
};

/** Renames `#/components/<section>/<name>` refs inside `value` per `renames`. */
const rewriteRefs = (value: Json, renames: ReadonlyMap<string, string>): Json => {
  if (Array.isArray(value)) return value.map((item) => rewriteRefs(item, renames));
  if (!isObject(value)) return value;
  const out: JsonObject = {};
  for (const [key, item] of Object.entries(value))
    out[key] = key === "$ref" && typeof item === "string" ? (renames.get(item) ?? item) : rewriteRefs(item, renames);
  return out;
};

/** Adds `part`'s paths and components to `target`; see the header for the rules. */
const merge = (target: JsonObject, part: JsonObject, prefix: string) => {
  const components = isObject(target.components) ? target.components : (target.components = {});
  const theirs = isObject(part.components) ? part.components : {};
  const renames = new Map<string, string>();
  for (const [section, entries] of Object.entries(theirs)) {
    if (!isObject(entries)) continue;
    const ours = isObject(components[section]) ? components[section] : {};
    for (const [name, value] of Object.entries(entries))
      if (name in ours && JSON.stringify(ours[name]) !== JSON.stringify(value))
        renames.set(`#/components/${section}/${name}`, `#/components/${section}/${prefix}${name}`);
  }
  const rewritten = rewriteRefs(part, renames) as JsonObject;
  for (const [section, entries] of Object.entries(isObject(rewritten.components) ? rewritten.components : {})) {
    if (!isObject(entries)) continue;
    const ours = isObject(components[section]) ? components[section] : (components[section] = {});
    for (const [name, value] of Object.entries(entries)) {
      const key = renames.has(`#/components/${section}/${name}`) ? `${prefix}${name}` : name;
      if (key in ours && JSON.stringify(ours[key]) !== JSON.stringify(value))
        throw new Error(`component ${section}/${key} is defined twice`);
      ours[key] = value;
    }
  }
  const paths = isObject(target.paths) ? target.paths : (target.paths = {});
  for (const [path, item] of Object.entries(isObject(rewritten.paths) ? rewritten.paths : {})) {
    if (path in paths) throw new Error(`path ${path} is in two documents`);
    paths[path] = item;
  }
  if (JSON.stringify(rewritten.servers) !== JSON.stringify(target.servers))
    throw new Error(`documents disagree on servers`);
};

const name = process.argv[2];
const wanted = name === undefined ? undefined : outputs[name];
if (wanted === undefined) {
  console.error(`Usage: node scripts/vendor-openapi.ts <${Object.keys(outputs).join("|")}> [--lodgify-v2 <file>] [--pages <dir>]`);
  process.exit(1);
}
const retrieved = new Date().toISOString().slice(0, 10);
for (const output of wanted) {
  const parts = [];
  for (const load of output.parts) parts.push(await load());
  const sources = parts.map(({ fetched }) => ({ url: fetched.url, sha256: fetched.sha256 }));
  const file = join(root, "packages", name!, output.file);
  const existing = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  // Unchanged sources keep their recorded retrieval date, so the regenerated file is compared
  // byte for byte with the committed one: an edited file or a generator change is rewritten.
  const recorded =
    existing === undefined
      ? undefined
      : (JSON.parse(existing) as { info?: { "x-executor-source"?: { sources?: unknown; retrieved?: unknown } } }).info?.[
          "x-executor-source"
        ];
  const date =
    JSON.stringify(recorded?.sources) === JSON.stringify(sources) && typeof recorded?.retrieved === "string"
      ? recorded.retrieved
      : retrieved;
  const [first, ...rest] = parts;
  const document = structuredClone(first!.fetched.document);
  for (const part of rest) merge(document, part.fetched.document, part.prefix ?? "");
  const info = isObject(document.info) ? document.info : (document.info = {});
  info["x-executor-source"] = { sources, retrieved: date, generator: "scripts/vendor-openapi.ts" };
  const text = `${JSON.stringify(document)}\n`;
  if (text === existing) {
    console.log(`${name}/${output.file}: unchanged`);
    continue;
  }
  writeFileSync(file, text);
  const operations = Object.values(isObject(document.paths) ? document.paths : {}).reduce<number>(
    (count, item) =>
      count + (isObject(item) ? Object.keys(item).filter((key) => /^(get|put|post|delete|patch|head|options|trace)$/.test(key)).length : 0),
    0,
  );
  console.log(`${name}/${output.file}: ${operations} operations, ${(Buffer.byteLength(JSON.stringify(document)) / 1024).toFixed(0)} KiB`);
}
