# InternetData

Look up an IPv4 or IPv6 address, an autonomous system or a domain with InternetData: country and location, time zone, ASN and network, company, hosting, VPN, proxy (residential included), Tor and relay flags, carrier, abuse contact and reverse DNS for an address; name, country, registry, prefixes and peers for an AS; registration and DNS records for a domain. 4 tools.

**Interface:** hand-written tools over the documented lookup API (`GET https://api.internetdata.io/<ip>`, `/myip`, `/asn/<asn>`, `/domain/<domain>` and `/api/v1/entitlement`; docs at https://docs.internetdata.io, OpenAPI at https://s3.internetdata.io/internetdata-public/openapi/openapi.yaml). The OpenAPI document also covers database downloads, account and key management and OAuth on a second origin (`internetdata.io`), none of which an agent's lookups need, so it is not mounted. The `lookupIp` tool takes an optional `ip` (omit for the address Executor calls from, which on Executor Cloud is a server's, not the person's).

**Auth:** API key, created in the InternetData console (https://app.internetdata.io), sent as `Authorization: Bearer <key>`. A free key answers the basics (country, network, reverse DNS, Tor, relays, anycast) on its organization's quota; a paid plan answers more (https://internetdata.io/pricing). The `planAndUsage` tool reports the key's plan and quota use.

**Icon:** the official InternetData mark (`https://s3.internetdata.io/internetdata-public/brand/mark.svg`); the mark is not in Simple Icons.

**Known gaps:** the batch lookup (`POST /batch`) and the database downloads are not exposed. The health check reads the key's plan and usage (`/api/v1/entitlement`).
