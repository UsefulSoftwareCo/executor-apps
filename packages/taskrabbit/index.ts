import { defineApp, router, toolAnnotations, withApprovals } from "apps";
import { always } from "apps/operations/approval";
import { icons } from "./icon.js";
import { serverTools } from "./server.js";

// Public server: it answers without credentials, so no account is declared.
export default defineApp({ user: { accounts: {} }, icons }, async ({ fetch, signal }) => ({
  tools: router(
    withApprovals(serverTools(fetch, signal), (tool) =>
      toolAnnotations(tool)?.readOnlyHint === true ? undefined : always(),
    ),
    {
      title: "Taskrabbit",
      description: "Find and book local Taskrabbit services for home repair, moving, cleaning and handyman tasks.",
      icons,
    },
  ),
}));
