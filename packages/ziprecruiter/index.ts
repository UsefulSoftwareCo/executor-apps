import { defineApp, router, toolAnnotations, withApprovals } from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";

// Public server: it answers without credentials, so no account is declared.
const url = "https://api.ziprecruiter.com/mcp";

export default defineApp({ user: { accounts: {} }, icons }, async ({ cache, signal }) => ({
  tools: router(
    withApprovals(
      await mcpRouter({ url, cache, ...(signal === undefined ? {} : { signal }) }),
      (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
    ),
    {
      title: "ZipRecruiter",
      description: "Search job listings across ZipRecruiter's marketplace by role, location and salary.",
      icons,
    },
  ),
}));
