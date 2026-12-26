# 0002. Reuse proven RDAP service URLs within one website recheck page

[AL-3954](https://github.com/Asymmetric-al/core/issues/3954) reduces repeated
downloads of IANA's public RDAP directory. Each call to
[`recheckPage`](../../src/workflows/functions/website-recheck.ts) creates a
[lookup](../../src/domains/registration-expiry.ts) that tracks the HTTPS
service observed for each top-level domain. The next page, a retried step and
each direct `registrationExpiry` call start fresh.

## When a URL becomes reusable

Each host gets eight seconds for its own directory and domain requests
combined. Hosts run in batches of four. A host without a proven URL for its
exact top-level domain reads the directory immediately, even when a peer is
already reading it. Both requests reject redirects and limit the response
body to 256 KiB. The chosen service must use HTTPS without credentials.

Only a successful domain response with a matching name and a usable
expiration establishes the URL for later lookups. A successful `.co.uk`
lookup says nothing about the directory's `.org` entry. Each generation
still gets a separate domain request and observation, including when
multiple hosts share a registrable domain.

If two directory reads select different URLs for the same top-level
domain, the worker disables reuse for that suffix for the rest of the
page. This can happen during a registry handover. The conflict takes
effect as soon as the second URL is observed, even if its domain record
later fails validation. A late success cannot reinstate a disputed URL.
Each later lookup for that suffix reads the directory independently.
Other suffixes remain eligible.

For a page of 20 hosts whose top-level domains all succeed in the first
batch with consistent mappings, the worker reads the directory four times.
With 20 distinct top-level domains, it reads the directory 20 times.

## When a request fails

A dropped, malformed or slow directory response affects only its caller.
A missing or HTTP-only service, failed request, mismatched domain or
missing expiration yields `unknown` with a null expiration. The worker
does not cache errors or domain records. Each host makes at most one
directory request. No host waits for another host's retry or spends part
of its deadline on a peer's request.

The [offline tests](../../../../tests/unit/packages/api/workflows/website-recheck.test.ts)
check page boundaries, failure recovery, deadlines and independent observations.
