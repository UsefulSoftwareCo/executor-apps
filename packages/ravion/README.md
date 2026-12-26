# Ravion

Projects, environments, CI/CD pipelines, deployments, Terraform stacks, modules, sandboxes, GitHub Actions runners, logs, metrics, and organization settings on [Ravion](https://www.ravion.com). 469 tools, 216 of them mutations (each requires approval).

## Interface

Ravion's official OpenAPI 3.0 description at `https://api.ravion.com/openapi.yaml` (also redirected from `https://www.ravion.com/openapi.yaml`), served against `https://api.ravion.com`.

## Auth

- **API key**: Create a personal API key or service-account API key in the Ravion dashboard under **Settings > API Keys** or **Settings > Service Accounts** at https://app.ravion.com. Keys are sent as `Authorization: Bearer <token>` and are scoped to a single Ravion organization.
- Health check calls `GET /auth/whoami`, which returns the organization ID and name for both personal and service-account API keys.
- OAuth is not offered for third-party web clients: Ravion's OAuth 2.1 PKCE endpoints only accept loopback redirect URIs (`http://127.0.0.1:<port>/callback` or `http://localhost:<port>/callback`) for CLI login.

## Known gaps

- `/ws/events` is documented in the OpenAPI spec for schema generation but requires a WebSocket upgrade rather than a standard HTTP request.
- Session/cookie login, passkey, and MFA endpoints in the `Auth` tag are intended for browser sessions rather than API-key clients.
