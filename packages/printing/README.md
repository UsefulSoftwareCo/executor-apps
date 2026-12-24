# printing

Lets agents use Xapids' HP LaserJet Pro 200 color MFP M276nw: read its state and toner, through a print service that runs on a Mac on the printer's network. The app works only with that service, so it is not listed in `catalog/apps.json`.

## Interface

The print service's own HTTP API v1 at `https://printing.xapids.com/v1/`, behind a Cloudflare Tunnel and Cloudflare Access. The service is an Effect program that speaks IPP to the printer; its code and API description live in a private repository.

The service answers every expected refusal with 200 and its reason. Any other status means the call failed:

- **401, or 403 `caller_not_allowed`:** the service token is wrong or not admitted, so the tool fails with `ProviderError` and Executor offers to reconnect the account.
- **530:** Cloudflare has no connection to the service. `status` answers `{ "state": "print service offline" }`.
- **Anything else:** the tool fails with the service's own code and message, or the HTTP status when the body isn't the service's.

The app pins `apps` 0.0.1-beta.158, whose `ResponseStatusError` keeps the message a service states, in case one reaches the agent.

## Auth

One app account, linked once for everyone, with the method **Service token**: the client ID and client secret of a Cloudflare Access service token that the print service's Access policy admits and the service lists in `ACCESS_CLIENTS`. The token's owner keeps it in 1Password and creates it in Cloudflare Zero Trust under Access → Service credentials. The account's health check calls `GET /v1/health`; Cloudflare checks the token there too, so a wrong token fails the check without reaching the printer.

## Tools

- `status`: the printer's state, its reasons, toner levels, how many prints wait in the service's queue, and when the service read them.
- `health`: the service's deployed version.
