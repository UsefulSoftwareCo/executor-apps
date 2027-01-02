import type { AppCache, CacheGetOptions } from "apps";

/** The lines after `start` that belong to its entry: everything indented deeper, and blank lines. */
const endOfEntry = (lines: readonly string[], start: number, indent: number): number => {
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end]!;
    if (line.trim() !== "" && line.length - line.trimStart().length <= indent) break;
    end += 1;
  }
  return end;
};

/**
 * These answer only as an event stream and were tools before, so they stay. The plain answer they are
 * left with is the stream's text. Any other operation of that kind is left out by the compiler.
 */
const streamOnly = new Set([
  "/v1/workflows/executions/{execution_id}/stream",
  "/v1/workflows/executions/{execution_id}/logs/stream",
  "/v1/workflows/events/stream",
  "/v1/workflows/deployments/{name}/logs/stream",
]);

/**
 * Makes Mistral's YAML document usable by rule. Nothing here has to be in the document, so an
 * operation the vendor adds or removes changes only its own tool:
 * - a path key with a "#stream" suffix repeats an operation as a pure event stream and is dropped;
 * - any other "#..." suffix only tells entries for one address apart and is cut off, unless the
 *   address is already taken: a key that appears twice would make the whole document unreadable;
 * - an operation that can also answer as an event stream keeps only its plain answer, because the
 *   compiler leaves out every operation that declares one.
 * It works on the lines, because `apps` offers packages no YAML parser.
 */
export const adjustDocument = (text: string): string => {
  const lines = text.split("\n");
  const taken = new Set(lines.flatMap((line) => /^  (["']?)(\/[^#"':]*)\1:\s*$/u.exec(line)?.[2] ?? []));
  const kept: string[] = [];
  let inPaths = false;
  let address = "";
  for (let index = 0; index < lines.length; ) {
    const line = lines[index]!;
    if (/^\S/u.test(line)) inPaths = /^paths:\s*$/u.test(line);
    if (inPaths) address = /^  (["']?)(\/[^"':]*)\1:\s*$/u.exec(line)?.[2] ?? address;
    const path = inPaths ? /^  (["']?)(\/[^#"']*)#([^"':]*)\1:\s*$/u.exec(line) : null;
    const stream = inPaths ? /^( +)(["']?)text\/event-stream\2:\s*$/u.exec(line) : null;
    if (path !== null && (path[3] === "stream" || taken.has(path[2]!))) {
      index = endOfEntry(lines, index, 2);
    } else if (stream !== null) {
      const end = endOfEntry(lines, index, stream[1]!.length);
      const last = kept.at(-1)!;
      const only = /^\s*content:\s*$/u.test(last) && !lines[end]?.startsWith(stream[1]!);
      if (only && !streamOnly.has(address)) kept.push(...lines.slice(index, end));
      // An answer that was only an event stream keeps an empty content, not a missing one.
      else if (only) kept[kept.length - 1] = `${last.trimEnd()} {}`;
      index = end;
    } else {
      if (path !== null) taken.add(path[2]!);
      kept.push(path === null ? line : `  ${path[2]}:`);
      index += 1;
    }
  }
  return kept.join("\n");
};

/** `apps` refuses a longer document itself, so reading stops there. */
const maxBytes = 40_000_000;

/** A document that is too long goes on unchanged, and `apps` says what is wrong. */
const adjust = async (response: Response): Promise<Response> => {
  if (!response.ok || response.body === null) return response;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (bytes <= maxBytes) {
    const chunk = await reader.read();
    if (chunk.done) {
      const unchanged = new Blob(chunks as BlobPart[]);
      try {
        return new Response(adjustDocument(await unchanged.text()), { headers: { "content-type": "application/yaml" } });
      } catch {
        return new Response(unchanged, { status: response.status });
      }
    }
    chunks.push(chunk.value);
    bytes += chunk.value.byteLength;
  }
  await reader.cancel();
  return new Response(new Blob(chunks as BlobPart[]), { status: response.status });
};

/** A download that hands on the vendor's document adjusted. */
export const documentFetch = (load: typeof fetch): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) => adjust(await load(input, init))) as typeof fetch;

/** A cache whose loads, which only ever fetch the vendor's document, receive it adjusted. */
export const documentCache = (cache: AppCache): AppCache => {
  const adjusted = <A>(read: CacheGetOptions<A>): CacheGetOptions<A> => ({
    ...read,
    load: (context) =>
      read.load({
        ...context,
        fetch: documentFetch(context.fetch),
      }),
  });
  return {
    get: (read) => cache.get(adjusted(read)),
    revalidate: (read) => cache.revalidate(adjusted(read)),
    read: (key, schema) => cache.read(key, schema),
    readMany: (keys, schema) => cache.readMany(keys, schema),
    write: (entries, retention) => cache.write(entries, retention),
    invalidate: (key) => cache.invalidate(key),
    forAccount: (account) => documentCache(cache.forAccount(account)),
  };
};
