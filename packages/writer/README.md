# Writer

Writer enterprise AI platform: chat and text completions with Palmyra models, Knowledge Graphs (create, query, attach files), files, applications and jobs, web search, PDF parsing and vision.

**Interface:** OpenAPI, Writer's own description from its docs: https://dev.writer.com/api-reference/gateway-api-schema.yaml. API base is `https://api.writer.com`.

**Auth:** API key (bearer token). An admin creates it in Writer's Control Center (https://app.writer.com/controlcenter) under Security & compliance > API Keys (https://dev.writer.com/api-reference/api-keys). Legacy keys from the earlier API agents stopped working on January 1, 2027. Writer offers no OAuth for the public API.

**Gaps:** Writer took web search (`POST /v1/tools/web-search`) and Palmyra Vision (`POST /v1/vision`, whose model is deprecated) out of its description and docs. Its official Python SDK still has both, so `openapi.ts` adds them after the SDK; Writer may switch them off. All 27 operations of the description are generated under `api.*`. The four that can also stream (`POST /v1/chat`, `/v1/completions`, `/v1/graphs/question`, `/v1/applications/{application_id}`) exist a second time, hand-written, under `text.*` (`chat`, `completions`, `askGraph`, `generateFromApplication`), from when the router left them out. Those always send `stream: false`. Only the public REST API is covered; no-code agent builder, Writer Framework and Writer Agent features are not exposed. The icon is a hand-drawn vector redraw of Writer's official W mark (writer.com), since the vendor publishes it only as a PNG.
