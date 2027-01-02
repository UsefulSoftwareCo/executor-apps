# Lightfield

Work with the Lightfield CRM: accounts, contacts, opportunities, meetings, notes, tasks, lists, emails, files, enrichment runs and sequences.

**Interface:** OpenAPI, Lightfield's own description at https://docs.lightfield.app/openapi.json. `document.ts` turns its `oneOf` into `anyOf`, because the alternatives overlap and ordinary requests would be refused. The description declares no servers, so the package sets `https://api.lightfield.app`.

**Auth:** API key. An admin creates it at https://crm.lightfield.app/crm/settings/api-keys, choosing the scopes (for example `contacts:read`, `emails:create`); tools outside the key's scopes fail. Sent as a Bearer token. Every tool except `workflowRun.status` takes the required `Lightfield-Version` header (`2026-03-01`).

**Known gaps:** Lightfield also runs a remote MCP server (`https://mcp.lightfield.app/mcp`, OAuth 2.1 with dynamic client registration), which is not mounted because the REST API covers the same objects. Lightfield has no user-created OAuth apps for the REST API.
