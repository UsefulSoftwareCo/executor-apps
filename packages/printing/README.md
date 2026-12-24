# printing

Lets agents print PDFs on Xapids' HP LaserJet Pro 200 color MFP M276nw and read its state and toner, through a print service that runs on a Mac on the printer's network. The app works only with that service, so it is not listed in `catalog/apps.json`.

## Interface

The print service's own HTTP API v1 at `https://printing.xapids.com/v1/`, behind a Cloudflare Tunnel and Cloudflare Access. The service is an Effect program that speaks IPP to the printer; its code and API description live in a private repository.

The service answers every expected refusal with 200 and its reason. Any other status means the call failed:

- **401, or 403 `caller_not_allowed`:** the service token is wrong or not admitted, so the tool fails with `ProviderError` and Executor offers to reconnect the account.
- **530:** Cloudflare has no connection to the service. `status` answers `{ "state": "print service offline" }`.
- **429 `rate_limited`:** `print` answers it as a refusal; other tools fail with it.
- **502, 504, 524 or no answer to a print:** the service may have taken the job, so `print` fails with `PrintOutcomeUnknown`, which tells the agent to look for its `requestedBy` in the job list before printing again. This is the one case where a print throws.
- **Anything else:** the tool fails with the service's own code and message, or the HTTP status when the body isn't the service's.

The app pins `apps` 0.0.1-beta.158, whose `ResponseStatusError` keeps the message a service states, in case one reaches the agent.

## Auth

One app account, linked once for everyone, with the method **Service token**: the client ID and client secret of a Cloudflare Access service token that the print service's Access policy admits and the service lists in `ACCESS_CLIENTS`. The token's owner keeps it in 1Password and creates it in Cloudflare Zero Trust under Access → Service credentials. The account's health check calls `GET /v1/health`; Cloudflare checks the token there too, so a wrong token fails the check without reaching the printer.

## Tools

- `status`: the printer's state, its reasons, toner levels, how many prints wait in the service's queue, and when the service read them.
- `health`: the service's deployed version.
- `print`: prints a PDF passed as base64, up to 20 MiB, A4 one-sided, with `copies` (1 to 10) and `colour` (`auto`, `colour` or `monochrome`). `requestedBy` is required, since every agent shares one account. With `check: true` it runs every check, the printer's Validate-Job included, and prints nothing. The app sends the base64 unchanged as the request body and never decodes it, because each copy of a 27 MiB string counts against the Worker's memory.

## Why `print` has no approval

AUTHORING.md gives every mutation `always()`. This app is for one household's printer, and its owner asked for no approval step. Clients that approve automatically, such as Amp in Automatic mode, would approve each print on their own anyway, so an approval would add a step without a person in it.
