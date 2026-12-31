# Artificial Analysis

Independent AI model benchmarks: LLM intelligence and field-of-work indices, pricing, speed and latency, and arena rankings for text-to-image, image editing, text-to-speech, text-to-video and image-to-video, plus the CritPt grading endpoint.

**Interface:** custom, hand-written tools over the REST API at `https://artificialanalysis.ai/api/v2` (documented at https://artificialanalysis.ai/data-api/docs). The lists are the free ones (`/language/models/free`, `/media/*/models/free`), which accept every key. They replaced `/api/v2/data/*`, which the service retired on November 4, 2026. 7 tools: 6 reads and `critpt.evaluate` (approval required).

**Auth:** API key, sent as the `x-api-key` header. Create one by signing up for the Insights Platform at https://artificialanalysis.ai/ (free plan: 100 requests per 24 hours, shared by all keys of the same user or organization). No OAuth.

**Known gaps:** `critpt.evaluate` needs separate approved access (email critpt@artificialanalysis.ai) and is limited to 10 requests per 24 hours. The lists and fields of the paid plans are not covered. The service no longer publishes a coding or agentic index, and the free lists have no math index, single evaluations, blended price, media ranks, media release dates or media categories. Speed and latency are means under `performance_v3`; the old medians are always null. The API has no account endpoint, so the health check reads the text-to-speech leaderboard, which uses one request. Attribution to https://artificialanalysis.ai/ is required when using the data.
