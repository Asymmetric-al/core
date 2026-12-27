# 0001. Commit the 404 status before streaming the not-found page

**Status:** Accepted, 2026-12-06; amended 2026-12-07 for `/help/site-not-found` and 2026-12-23 for addresses no page may hold.

## Context

On Core's names the donor proxy rewrites a mistyped page address to `/help/not-found`. On an admitted organization Site's name (when `PUBLIC_RELEASES_ENABLED=true` and status-only admission answers the host), the donor proxy rewrites a missing page path to `/help/site-not-found` so the visitor sees the Site's own not-found page inside the Site's layout, while any refusal of the host itself keeps the proxy's empty 404. A visitor and a crawler both need the original address to answer HTTP 404. Next.js keeps the original HTTP status once streaming has begun.

## Decision

Both `/help/not-found` and `/help/site-not-found` opt out of Instant Navigation with `export const instant = false` (explicit Block decision) and call `notFound()` before streaming:

- `/help/not-found` renders Core's global application not-found boundary (`application-not-found.tsx`).
- `/help/site-not-found` renders inside `(public)/layout.tsx` through `(public)/(solid)/not-found.tsx`, showing the Site's own header/footer chrome and a link home, and clearing any retained chrome on soft-navigation `notFound()`.

A proxy HTML response or a route handler serving HTML would require maintaining a second copy of the layout and not-found component markup and styling.

Since 2026-12-23 the same rewrite answers an address no page may hold on an admitted organization name: a reserved name such as `/workers`, a child of a code route that no route serves, a sign-in or dashboard address, and any of these in another case. The proxy makes one status read and no session read. `/api`, `/auth`, `/_next`, the two internal not-found routes, the `.rsc` and `.segments` forms and methods other than `GET` and `HEAD` keep the empty 404 with no read. A refused name, or a read that fails, keeps the empty 404 too, never a 503: such an address is a 404 whatever the read would have said.

## Consequences

Both responses commit HTTP 404, `Cache-Control: no-store`, and `X-Robots-Tag: noindex` before any body bytes stream. Direct requests to `/help/not-found` or `/help/site-not-found` are refused by the proxy so only internal rewrites reach them. A visitor with JavaScript disabled receives the 404 status and an empty page.
