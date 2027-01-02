/**
 * What a call showed about the tool's approval. Only the request for it proves that a tool asks, and
 * only its own work that it runs without asking. Any other failure may have come before the decision.
 */
export const decided = (called: { readonly ok: boolean; readonly error?: { readonly _tag?: string } }, acted: boolean): "asks" | "blocked" | "runs" | "unknown" => {
  const tag = called.ok ? undefined : called.error?._tag;
  if (tag === "HostToolApprovalRequired") return "asks";
  if (tag === "HostToolBlocked") return "blocked";
  return called.ok || (acted && (tag === "HostOperationFailed" || !String(tag ?? "Host").startsWith("Host"))) ? "runs" : "unknown";
};
