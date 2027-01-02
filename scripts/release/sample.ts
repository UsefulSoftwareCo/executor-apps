// The simplest input a tool's schema accepts, so that a call gets as far as the tool's approval rule.

type Json = Record<string, any>;

/** The word a description offers for a field, as in `response is "accepted", "declined" or "tentative"`. */
const offered = (key: string, ...descriptions: ReadonlyArray<unknown>) => {
  const words = new RegExp(`\\b${RegExp.escape(key)}\\b[^."]{0,40}"([A-Za-z][\\w-]*)"`, "u");
  for (const description of descriptions) if (typeof description === "string") {
    const word = words.exec(`${key} ${description}`)?.[1] ?? words.exec(description)?.[1];
    if (word !== undefined) return word;
  }
  return undefined;
};

/** A schema with its own fields and one of its variants: the variant says more about a field both name. */
const together = (own: Json, variant: Json): Json => ({
  ...own,
  ...variant,
  properties: { ...own.properties, ...variant.properties },
  required: [...new Set([...(own.required ?? []), ...(variant.required ?? [])])],
});

/** A text that matches a plain pattern: characters, classes and counts, without groups or choices. */
const matching = (pattern: string) => {
  let text = "";
  const parts = /(\[(?:\\.|[^\]\\])+\]|\\.|[^\\[\](){}*+?|^$])(?:\{(\d+)(?:,\d*)?\}|([*+?]))?/uy;
  const body = pattern.replace(/^\^/u, "").replace(/\$$/u, "");
  while (parts.lastIndex < body.length) {
    const found = parts.exec(body);
    if (found === null) return undefined;
    const [, part, count, sign] = found as unknown as [string, string, string?, string?];
    const one = new RegExp(`^${part}$`, "u");
    const character = part.length === 1 && part !== "." ? part : [..."a1A-_./:@ "].find((each) => one.test(each));
    if (character === undefined) return undefined;
    text += character.repeat(count !== undefined ? Number(count) : sign === "*" || sign === "?" ? 0 : 1);
  }
  return new RegExp(pattern, "u").test(text) ? text : undefined;
};

/** The simplest input a schema accepts, or undefined when this cannot tell. `about` describes the tool. */
export const sample = (schema: Json, root: Json, about = "", depth = 0): unknown => {
  if (depth > 20) return undefined;
  if (typeof schema.$ref === "string") {
    const { $ref, ...own } = schema;
    const target = $ref.split("/").slice(1).reduce((at: any, key: string) => at?.[key.replaceAll("~1", "/").replaceAll("~0", "~")], root);
    return target === undefined ? undefined : sample({ ...target, ...own }, root, about, depth + 1);
  }
  if ("const" in schema) return schema.const;
  if ("default" in schema) return schema.default;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  for (const key of ["anyOf", "oneOf"]) if (Array.isArray(schema[key])) {
    const { [key]: variants, ...own } = schema;
    return sample(own.properties === undefined ? variants[0] : together(own, variants[0]), root, about, depth + 1);
  }
  const all = Array.isArray(schema.allOf) ? schema.allOf.map((part: Json) => sample(part, root, about, depth + 1)) : [];
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === undefined && schema.properties === undefined) {
    const plain = all.find((part: unknown) => part !== undefined && typeof part !== "object");
    if (plain !== undefined) return plain;
  }
  switch (type ?? (schema.properties || all.length > 0 ? "object" : undefined)) {
    case "object": {
      const properties = (schema.properties ?? {}) as Record<string, Json>;
      // A fixed field tells variants apart, also where the schema does not require it.
      const fixed = Object.keys(properties).filter((key) => "const" in properties[key]!);
      const value: Json = Object.assign(
        {},
        ...all.filter((part: unknown) => typeof part === "object"),
        Object.fromEntries([...new Set([...fixed, ...((schema.required ?? []) as string[])])].map((key) => [key, field(key, properties[key] ?? {}, root, about, depth)])),
      );
      for (let more = Object.keys(value).length; more < (schema.minProperties ?? 0); more += 1)
        value[`x${more}`] = sample(typeof schema.additionalProperties === "object" ? schema.additionalProperties : {}, root, about, depth + 1);
      return value;
    }
    case "array":
      return Array.from({ length: schema.minItems ?? 0 }, () => sample(schema.items ?? {}, root, about, depth + 1));
    case "string": {
      const text = typeof schema.pattern === "string" ? matching(schema.pattern) : undefined;
      if (text !== undefined) return text;
      return schema.format === "uuid" ? "00000000-0000-4000-8000-000000000000" : schema.format === "date-time" ? "2026-01-01T00:00:00Z" : schema.format === "date" ? "2026-01-01" : schema.format === "uri" ? "https://example.com" : schema.format === "email" ? "a@example.com" : "x".repeat(Math.max(1, schema.minLength ?? 1));
    }
    case "integer":
    case "number":
      return Math.max(1, schema.minimum ?? 1);
    case "boolean":
      return false;
    case "null":
      return null;
    default:
      return "x";
  }
};

const field = (key: string, schema: Json, root: Json, about: string, depth: number) => {
  const open = schema.type === "string" && !("const" in schema) && !("default" in schema) && !Array.isArray(schema.enum) && schema.format === undefined && schema.pattern === undefined;
  return (open ? offered(key, schema.description, about) : undefined) ?? sample(schema, root, about, depth + 1);
};
