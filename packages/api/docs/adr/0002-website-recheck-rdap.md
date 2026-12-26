# 0002. Reuse validation of identical RDAP directories within one website recheck page

[AL-3954](https://github.com/Asymmetric-al/core/issues/3954) reduces repeated
JSON parsing and schema validation of IANA's public RDAP directory. Each
[recheck page](../../src/workflows/functions/website-recheck.ts) gets a
[lookup](../../src/domains/registration-expiry.ts) that remembers the text
and parsed value of the last directory that passed validation. A new page,
a retried step and each direct `registrationExpiry` call start fresh.

Each eligible host fetches its own directory and reads the complete response.
The lookup reuses the parsed value only when the decoded text matches exactly.
Even a whitespace change requires a new parse. A different valid response
replaces the previous entry. A failed read or validation returns `unknown`
for that host and leaves the last valid entry untouched. A failed request
never falls back to an earlier directory.

Each lookup selects the first HTTPS service for its own top-level domain
from its own response. A missing, malformed or credentialed first HTTPS
entry yields `unknown`. The worker never tries another service from that
list. Each generation gets its own domain request when a service is usable,
even when several hosts share a registrable domain. A mismatched name or
missing expiration yields `unknown` with a null expiration.

Hosts run in batches of four. Each has eight seconds for its two requests
combined. Both requests reject redirects and limit the response to 256 KiB.
No lookup waits for a peer's request or shares a deadline or domain record.

For 20 eligible hosts with identical responses, the worker still downloads
20 directories and parses and validates one. If every response differs,
the worker parses and validates all 20. The saving is CPU time. Network
traffic stays the same, and slow requests can dominate elapsed time.

The [offline tests](../../../../tests/unit/packages/api/workflows/website-recheck.test.ts)
cover page boundaries, changing registries, failed reads, deadlines and
independent observations.
