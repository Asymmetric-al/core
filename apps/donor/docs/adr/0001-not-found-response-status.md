# 0001. Commit the 404 status before streaming the not-found page

**Status:** Accepted, 2026-12-06.

## Context

On Core's names the donor proxy rewrites a mistyped page address to `/help/not-found`. A visitor and a crawler both need the original address to answer HTTP 404. Next.js keeps the original HTTP status once streaming has begun.

## Decision

The route opts out of Instant Navigation with `export const instant = false` and calls `notFound()` before streaming. Its React boundary uses the same application not-found component as the global boundary. A proxy HTML response and a route handler serving HTML would each require maintaining a second copy of that component's markup and styling.

## Consequences

The response carries HTTP 404 and noindex. Next.js sends the page content in its React payload. A visitor with JavaScript disabled receives the status and an empty page.
