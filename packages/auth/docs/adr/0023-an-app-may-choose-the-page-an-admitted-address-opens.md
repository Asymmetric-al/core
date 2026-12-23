# 0023. An app may choose the page an admitted address opens

**Status:** Recorded on 2026-12-24 with AL-2556. It describes the code as it
is and ratifies no product intent. Accepted platform intent is in
[`docs/adr/`](../../../../docs/adr/README.md).

## Context

Data Tools must be invisible while its permission module is absent: each of
its addresses must answer exactly as an address Core does not know. A page
cannot give that answer. Mission Control's shell streams, so the status is
already 200 when a page calls `notFound()`. Only the proxy decides before the
first byte.

## Decisions

1. **One hook, after admission.** `createAuthMiddleware` takes `resolvePage`.
   It runs only where the address decision is `allow`, once the organization
   and the assignment are settled and their headers are set. It never runs
   for a refused, signed-out or redirected request, so it cannot admit
   anybody.

2. **It chooses a page, not a person.** It receives the route pathname and
   the request with the settled headers, and returns the pathname to rewrite
   to. It cannot change the organization, the assignment, the session or the
   search part of the address.

3. **Both `allow` cases share one rewrite.** The path under a verified name
   and the path under an organization's ID go through `rewriteToPage`, so an
   app's answer is the same under both.

4. **An error is not caught.** If the hook throws, the request fails. It
   never falls back to the page the hook was asked about.

5. **Mission Control is the only user.**
   `apps/admin/features/data-tools/page-address.ts` returns every address
   outside Data Tools unchanged without reading anything, and sends a hidden
   or unknown Data Tools address to a page that does not exist. While no
   permission module is delivered it answers without reading the person.

## Consequences

- An app that adds a read here adds it to every request for those addresses.
  Keep the hook a string comparison for all others.
- The hook is not the permission check. Each page and each command decides
  again on the server.
