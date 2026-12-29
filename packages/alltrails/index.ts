import { defineApp, router, toolAnnotations, withApprovals } from "apps";
import { mcpRouter } from "apps/mcp";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";

// Public server: it answers without credentials, so no account is declared.
const url = "https://www.alltrails.com/mcp";

export default defineApp({ user: { accounts: {} }, icons }, async ({ cache, signal }) => ({
  tools: router(
    withApprovals(
      await mcpRouter({ url, cache, ...(signal === undefined ? {} : { signal }) }),
      (tool) => (toolAnnotations(tool)?.readOnlyHint === true ? undefined : always()),
    ),
    {
      title: "AllTrails",
      description: "Find hiking, biking and running trails with reviews, photos and route details.",
      icons,
    },
  ),
}));
