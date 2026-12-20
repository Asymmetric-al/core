# 0001. A refused visitor lands on `/no-access`, which is public

**Status:** Recorded on 2026-12-17 from code comments
([#2751](https://github.com/Asymmetric-al/core/issues/2751)). It describes the
code as it is and ratifies no product intent. Accepted platform intent is in
[`docs/adr/`](../../../../docs/adr/README.md).

## Context

The missionary workspace's proxy protects every page. `createAuthMiddleware`
in `apps/missionary/lib/proxy-pipeline.ts` is configured with
`protectedRoutePrefixes: ["/"]`, and `/` is the dashboard. A signed-in person
whose role the workspace does not allow is redirected to the configured
`unauthorizedRedirectTo`.

## Decision

`unauthorizedRedirectTo` is `/no-access`, not `/`, and `/no-access` is listed
in `MISSIONARY_PUBLIC_ROUTES` in `apps/missionary/lib/route-policy.ts`. With
the dashboard protected, sending a refused visitor to `/` re-enters the same
failing role check on every hop and ends in a redirect loop
(`ERR_TOO_MANY_REDIRECTS`). `/no-access` is public and terminal. Mission
Control's proxy options in `apps/admin/lib/proxy-pipeline.ts` use the same
value.

`tests/unit/apps/missionary/route-gate-contract.test.ts` ("bounces a rejected
visitor somewhere terminal") holds the option and the public entry.
