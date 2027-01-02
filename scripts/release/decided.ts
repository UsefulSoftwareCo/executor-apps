/** Failures while a package connects to its service or reads what the service offers. */
const preparing = new Set(["connect", "discover", "schema", "source_fetch", "invalid_definition"]);

/**
 * What a call showed about the tool's approval. Only the request for it proves that a tool asks, and
 * only its own work (`acted`) that it runs without asking. Any other failure may have come before
 * the decision.
 */
export const decided = (
  called: { readonly ok: boolean; readonly error?: { readonly _tag?: string; readonly phase?: unknown; readonly reason?: unknown; readonly code?: unknown } },
  acted: boolean,
): "asks" | "blocked" | "runs" | "unknown" => {
  if (called.ok) return "runs";
  const { _tag: tag = "Host", phase, reason, code } = called.error ?? {};
  if (tag === "HostToolApprovalRequired") return "asks";
  if (tag === "HostToolBlocked") return "blocked";
  if (!acted || [phase, reason, code].some((each) => typeof each === "string" && preparing.has(each))) return "unknown";
  return tag === "HostOperationFailed" || !tag.startsWith("Host") ? "runs" : "unknown";
};
