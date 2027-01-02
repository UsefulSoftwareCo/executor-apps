# Taskrabbit

Finds local Taskrabbit services and prepares a booking (home repair, moving, cleaning, handyman, furniture assembly): list the services offered in a location, check availability, pricing and scoping questions for a service, and generate a pre-filled booking deep link.

Interface: Taskrabbit's official remote MCP server (`taskrabbit-booking-assistant`) at `https://mcp.taskrabbit.com/mcp` (Streamable HTTP), listed on integrations.sh. The server accepts only MCP 2026-07-28, which `mcpRouter` does not speak yet, so `server.ts` lists and calls its tools itself. The list is read live; on January 2, 2027 it has `list_supported_services` and `check_service_availability`, which only read, and `generate_deep_link`, which creates a job draft and so asks for approval, like any later tool the server does not mark as read-only.

Auth: none. The server answers without credentials, so the package declares no account and needs no key or OAuth app.

Gaps: the MCP server only helps scope a task and produces a link; the booking itself is completed by the user on taskrabbit.com. Taskrabbit's partner APIs (Dolly delivery, Home Services) need partner-issued credentials and are not covered.

Icon: Taskrabbit's official app icon (512px, from the App Store listing); Taskrabbit publishes no standalone mark SVG and Simple Icons has none.
