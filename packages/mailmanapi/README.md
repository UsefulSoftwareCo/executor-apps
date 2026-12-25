# MailmanAPI

Print and mail real letters, Certified Mail (with or without an electronic return receipt), Priority Mail and postcards by USPS to U.S. addresses with [MailmanAPI](https://mailmanapi.com): price a piece, draft it, send it, follow it, and get the signed receipt.

## Interface

Two routers:

- `mcp`: the official remote MCP server, `https://mailmanapi.com/mcp`, used **without an account**. `send_mail` makes a free draft and returns an `approval_url`, the private page where a person checks the page images and pays by card. Nothing is printed, mailed or charged before that. The other tools list services, quote, check an address, read a draft or letter by its `mail_url`, cancel, and put several drafts on one payment page.
- `api`: the official OpenAPI document, `https://mailmanapi.com/openapi.json`, for API key accounts. All 24 operations compile (14 mutations), none skipped: draft, send, list, read, cancel, receipts, page images, balance and top-up, webhooks.

Quotes and address checks run without approval: they are POST calls that only compute an answer. Every other mutation asks first.

## Auth

API key, sent as `Authorization: Bearer`. Sign in at https://mailmanapi.com/account/keys (Google, or email and password) and make one. A test key prints nothing and costs nothing. A live key pays from the account's prepaid balance; it can send without a person's approval only after the owner turns that on for the key. There is no OAuth.

## Known gaps

- The MCP server also accepts an API key. Its three tools that need one (`list_mail`, `get_balance`, `approve_mail`) are left out of `mcp`, because `api` covers them.
- A draft made through `mcp` belongs to no account, so `api` doesn't list it. Keep its `mail_url`.
- `getMailPreview`, `getMailReceipt` and `getMailRecord` return PDF files and `getMailPage` a PNG, not JSON.
- U.S. addresses only.
