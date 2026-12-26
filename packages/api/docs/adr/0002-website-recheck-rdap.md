# 0002. Reuse proven RDAP service URLs within one website recheck page

[AL-3954](https://github.com/Asymmetric-al/core/issues/3954) reduces repeated
downloads of IANA's public RDAP directory. Each call to
[`recheckPage`](../../src/workflows/functions/website-recheck.ts) creates a
[lookup](../../src/domains/registration-expiry.ts) that keeps the first
complete directory response and proven HTTPS service URLs for that page.
The next page, a retried step and each direct `registrationExpiry` call
start fresh.

## When a URL becomes reusable

Each host gets eight seconds for its own directory and domain requests
combined. Hosts run in batches of four. A host without a proven URL for its
exact top-level domain reads the directory immediately, even when a peer is
already reading it. Both requests reject redirects and limit the response
body to 256 KiB. The worker selects the first HTTPS entry, as before.
If that entry is malformed or includes credentials, the result stays
unknown. The worker never tries a different service from that list.

Only a successful domain response with a matching name and a usable
expiration establishes the URL for its own top-level domain. Each
generation still gets a separate domain request and observation, even
when multiple hosts share a registrable domain.

Every complete directory response must match the first response text
exactly. A difference disables reuse for the rest of the page, before
the worker selects a service or validates a domain record. For example,
a directory fetched for `.com` can reveal that the `.org` registry moved
or withdrew HTTPS support. That directory can invalidate an earlier
`.org` URL, but only a successful `.org` lookup can establish one.

Each lookup already in flight finishes with its own response and deadline.
A late success cannot restore reuse. Later lookups read the directory
independently. Even a formatting change or unrelated update can cause
extra reads. This conservative rule also handles missing services and
avoids guessing which publication is newer.

For a page of 20 hosts whose top-level domains all succeed in the first
batch with identical directories, the worker reads the directory four times.
With 20 distinct top-level domains, it reads the directory 20 times.

## When a request fails

A dropped or stalled directory read affects only its caller. A complete
malformed response can also disable reuse if its text differs.
A missing or HTTP-only service, failed request, mismatched domain or
missing expiration yields `unknown` with a null expiration. The worker
does not cache errors or domain records. Each host makes at most one
directory request. No host waits for another host's retry or spends part
of its deadline on a peer's request.

The [offline tests](../../../../tests/unit/packages/api/workflows/website-recheck.test.ts)
check page boundaries, failure recovery, deadlines and independent observations.
