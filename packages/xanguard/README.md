# Xanguard

Xanguard provides sub-second X (Twitter) monitoring, public profile and tweet lookups, tweet search, and B2B stream target and webhook management. This package exposes its documented REST endpoints as Executor tools.

## Interface

Official OpenAPI 3.0.3 document: https://docs.xanguard.tech/openapi.json (API base `https://api.xanguard.tech`, documentation at https://docs.xanguard.tech/b2b/).

## Auth

- **API key**: create a B2B `dt_` key via `@B2B_Xanguard_bot` (`/apikey`) or a Tweet Alerts `xg_` key at https://xanguard.tech/api-keys, then paste it into the **API key** sign-in form. Xanguard validates the key against `GET https://api.xanguard.tech/oapi/my/info` (0 credits charged) and authenticates requests with `X-API-Key` or `Authorization: Bearer` depending on the endpoint. Xanguard has no OAuth flow.

## Known gaps

- WebSocket streaming routes (`/v1/ws`, `/v1/dt/ws`, `/v1/dt/realtime/ws`) and cookie-authenticated dashboard endpoints are not invoked as request/response tools.
- Legacy paused module routes using separate legacy key schemes are omitted.
- Mutations (adding or removing monitored targets, configuring webhooks) require approval.
