import { defineApp, router, toolAnnotations, withApprovals } from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";

// Public server: it answers without credentials, so no account is declared.
const url = "https://mcp.dice.com/mcp";

export default defineApp({ user: { accounts: {} }, icons }, async ({ cache, signal }) => ({
  tools: router(
    withApprovals(
      await mcpRouter({ url, cache, ...(signal === undefined ? {} : { signal }) }),
      (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
    ),
    {
      title: "Dice",
      description: "Search Dice's tech job listings by role, company, location and employment type.",
      icons,
    },
  ),
}));
