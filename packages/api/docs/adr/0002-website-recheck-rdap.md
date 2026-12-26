# 0002. Share the RDAP directory within one website recheck page

[AL-3954](https://github.com/Asymmetric-al/core/issues/3954) removes repeated
downloads of IANA's public registry directory. Each call to
[`recheckPage`](../../src/workflows/functions/website-recheck.ts) creates a
fresh [registration lookup](../../src/domains/registration-expiry.ts). The
first registrable host starts the request. Up to four hosts run together,
and all batches on that page can use the first validated directory. The next
page, a retried step and each direct `registrationExpiry` call start fresh.

Each host has eight seconds for the directory and its own domain request
combined. Even two hosts under the same registrable domain get separate
requests and observations. Both reads reject redirects and limit the response
body to 256 KiB.

## When a request fails

- A failed directory read gives its initiating host an `unknown` result.
  A waiting host can start a new attempt within its remaining time. Other
  waiters join that attempt. Each host starts at most one directory request.
- Each service must have a name and at least one URL. The page can share
  the directory when all URLs are valid HTTP or HTTPS endpoints without
  credentials. Domain requests use HTTPS only. A missing or HTTP-only
  service yields `unknown` without a domain request or a directory retry.
  If a service is malformed, the initiating host can still use a valid
  entry for its own domain. Waiting hosts fetch a fresh directory.
- After four seconds of waiting for a directory, a host can start a
  fallback. Retries do not reset that timer. A slow original request
  keeps its own deadline, and a successful original cancels an outstanding
  fallback. Other hosts watch both requests. If either fails, one waiting
  host can retry within its remaining budget. At most two directory reads
  are in flight at a time. If both stall, the affected batch can time out.
  The next batch can try again.
- An unsupported top-level domain, failed domain request, mismatched name
  or missing expiration yields `unknown` with a null expiration for that
  host. These outcomes leave the validated directory available.

The [offline tests](../../../../tests/unit/packages/api/workflows/website-recheck.test.ts)
check page boundaries, failure recovery, deadlines and independent observations.
