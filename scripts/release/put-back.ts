// A package may change a service's API description before it reads it, and names the places it changes.
// When the service removes one of them, the package's tools stop loading. This gives the description
// the named places back, so that such a version can still be compared with the one that repairs it.

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const methods = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

/** Names the operations that only the put-back description has, and so the tools made from them. */
const removedOperation = "removedByTheService";
export const isRemovedOperation = (tool: string) => new RegExp(`(?:^|\\.)${removedOperation}\\d+$`, "u").test(tool);

/**
 * The description with every place `paths` (JSON pointers) names and it lacks, and which of them it
 * lacked. What it has stays as it is.
 */
export const putBack = (description: unknown, paths: ReadonlyArray<string>): { readonly description: unknown; readonly restored: ReadonlyArray<string> } => {
  const result: unknown = structuredClone(description);
  const restored: string[] = [];
  paths.forEach((path, at) => {
    const keys = path.split("/").slice(1).map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
    let inside: unknown = result;
    let lacked = false;
    keys.forEach((key, depth) => {
      if (!isObject(inside)) return;
      if (!Object.hasOwn(inside, key)) {
        lacked = true;
        const operation = keys[0] === "paths" && depth === 2 && methods.has(key);
        inside[key] = operation
          ? { operationId: `${removedOperation}${at}`, responses: { "200": { description: "Removed by the service" } } }
          : key === "parameters" || key === "security" ? [] : {};
      }
      inside = inside[key];
    });
    if (lacked) restored.push(path);
  });
  return { description: result, restored };
};
