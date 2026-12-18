// A gog command's tool input, and the command line one call's input becomes. Both are pure.
import { Predicate } from "effect";
import { globalFlags, type GogCommand, type GogField } from "./commands.js";

type JsonSchema = { readonly [key: string]: unknown };

/** One input field and the gog argument it fills. */
export interface PlannedField {
  readonly key: string;
  readonly field: GogField;
  readonly positional: boolean;
}

export interface Plan {
  readonly fields: readonly PlannedField[];
  readonly inputSchema: JsonSchema;
}

const camelCase = (name: string) => name.replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());

/** A command's dot path as a tool path: `sheets.delete-dimension` -> `sheets.deleteDimension`. */
export const toolPath = (command: GogCommand) => command.path.split(".").map(camelCase);

/** Inputs the gateway takes beside gog's arguments. */
const transport: Readonly<Record<string, JsonSchema>> = {
  stdin: { type: "string", description: "Text written to gog's stdin, for flags that read `-`. If stdinBase64 is also given, stdinBase64 is used." },
  stdinBase64: { type: "string", description: "Bytes written to gog's stdin, base64-encoded." },
  timeoutSeconds: {
    type: "integer",
    minimum: 1,
    maximum: 300,
    description: "Seconds the gateway lets gog run before it kills the run and the tool fails with status 504 (default 60). Executor ends a code execution after about 60 seconds.",
  },
};

// Reserved now for the transport inputs later releases add, so no field is renamed when they arrive.
const laterTransport = ["files", "background", "keepStdinOpen"];
const taken = new Set([...Object.keys(transport), ...laterTransport, ...globalFlags.map((flag) => camelCase(flag.name))]);

const scalar = (type: string) => {
  const goType = type.replace(/^\*/, "");
  if (goType === "bool") return "boolean";
  if (goType === "int" || goType === "int64") return "integer";
  if (goType === "float64") return "number";
  return "string";
};

const typedDefault = (field: GogField, type: string) => {
  if (field.default === undefined || type === "array") return {};
  if (type === "boolean") return field.default === "true" || field.default === "false" ? { default: field.default === "true" } : {};
  if (type === "integer" || type === "number") return Number.isFinite(Number(field.default)) && field.default !== "" ? { default: Number(field.default) } : {};
  return { default: field.default };
};

const fieldSchema = (field: GogField, description: string | undefined): JsonSchema => {
  const array = field.type.startsWith("[]") || field.cumulative === true;
  const item = scalar(field.type.replace(/^\[\]/, ""));
  const type = array ? "array" : item;
  return {
    ...(array ? { type, items: { type: item } } : { type }),
    ...(field.enum !== undefined && type === "string" ? { enum: field.enum } : {}),
    ...typedDefault(field, type),
    ...(description === undefined ? {} : { description }),
  };
};

// Only `account` and `json` keep gog's help on every tool; the app's instructions carry the rest.
const globalDescription = (field: GogField) => {
  if (field.name === "account") return field.help;
  if (field.name === "json") return `${field.help}. The app passes --json unless this is false.`;
  return undefined;
};
const globalSchema = (field: GogField) => ({
  ...fieldSchema(field, globalDescription(field)),
  ...(field.name === "json" ? { default: true } : {}),
});

/**
 * A command's input: its positionals, its flags, the transport inputs, then gog's global flags.
 * A positional or flag whose name a transport input or global flag already has gets `Arg` or
 * `Flag` appended, so `account` always means `--account`.
 */
export const plan = (command: GogCommand): Plan => {
  const fields = [
    ...command.positionals.map((field) => ({ field, positional: true, key: camelCase(field.name), suffix: "Arg" })),
    ...command.flags.map((field) => ({ field, positional: false, key: camelCase(field.name), suffix: "Flag" })),
  ].map(({ field, positional, key, suffix }) => ({ field, positional, key: taken.has(key) ? `${key}${suffix}` : key }));
  const globals = globalFlags.map((field) => ({ field, positional: false, key: camelCase(field.name) }));
  const required = fields.filter(({ field }) => field.required === true).map(({ key }) => key);
  const properties = {
    ...Object.fromEntries(fields.map(({ key, field }) => [key, fieldSchema(field, field.help)])),
    ...transport,
    ...Object.fromEntries(globals.map(({ key, field }) => [key, globalSchema(field)])),
  };
  return {
    fields: [...fields, ...globals],
    inputSchema: { type: "object", properties, ...(required.length === 0 ? {} : { required }), additionalProperties: false },
  };
};

const words = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [String(value)]);

/**
 * gog's command line for one call: the command words, each given flag as `--name=value` in
 * schema order with global flags last, then `--` and the positionals. `--json` is on unless the
 * input sets `json: false`.
 */
export const argv = (command: GogCommand, input: { readonly [key: string]: unknown }): string[] => {
  const given: { readonly [key: string]: unknown } = { json: true, ...input };
  const { fields } = plan(command);
  const flags = fields
    .filter(({ positional, key }) => !positional && !Predicate.isUndefined(given[key]))
    .flatMap(({ key, field }) => {
      const value = given[key];
      if (value === true) return [`--${field.name}`];
      return words(value).map((word) => `--${field.name}=${word}`);
    });
  const positionals = fields.filter(({ positional, key }) => positional && !Predicate.isUndefined(given[key])).flatMap(({ key }) => words(given[key]));
  const path = command.path.split(".");
  return positionals.length === 0 ? [...path, ...flags] : [...path, ...flags, "--", ...positionals];
};
