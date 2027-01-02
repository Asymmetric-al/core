# 0026. Decide on the page a path names, not on its spelling

**Status:** Recorded on 2027-01-02 with AL-2676. It describes the code as it
is and ratifies no product intent. Accepted platform intent is in
[`docs/adr/`](../../../../docs/adr/README.md).

## Context

A request can spell one page in many ways: `/checkout`, `/%63heckout`,
`/checkout/`, `/checkout.rsc` and `/checkout.segments/_tree.segment.rsc`. The
donor proxy resolved them to one path for its own checks and then passed the
request on. `createAuthMiddleware` compared the address as it was sent, so a
signed-out visitor at an encoded or suffixed spelling of a protected page was
let through. Whether Next.js then serves the page depends on the spelling and
the host: `next dev` serves the segment form and answers an encoded static
route with the not-found page. The guard does not depend on that.

## Decisions

1. **`resolveRoutePath` in `route-path.ts` is the one reader of a path's
   spelling.** It decodes once and takes off the trailing slash and the
   Next.js transport suffixes. It returns `null` for a path with no single
   reading: a malformed escape, a second layer of encoding, an encoded slash,
   a backslash, an empty segment, a dot segment or an encoded suffix. The
   donor app's `resolveDonorPath` adds only its refusal of dashboard
   addresses.

2. **The middleware resolves the path itself.** No app has to pass it. The
   public, sign-in, protected, doorway, designation and donor account
   decisions all use the resolved path. A path that resolves to `null` is
   answered `404 no-store` before the session is read.

3. **An app with `tenantAddress` keeps the address as it was sent.** Mission
   Control and the missionary workspace protect `/`, so every spelling is
   already protected, and an unlisted spelling of a public page asks for a
   sign-in. They also rewrite to the path they were given, and decoding it
   would change a dynamic segment.

4. **The return path is the resolved page, encoded again.** `next` still goes
   through `safeNextParam`
   ([0005](0005-redirects-and-rewrites-stay-on-origin.md)). The
   `x-asym-pathname` header keeps the path as it was sent, because a decoded
   path may hold characters a header cannot.

5. **The checkout page has no gate of its own.** While guest giving is off,
   every gift, payment, restart and configuration handler refuses through
   `isGuestGivingOpen`. The page shows a form that cannot give. The proxy
   alone decides who sees it.

## Consequences

- A new guard in the middleware reads `pathname`, never
  `request.nextUrl.pathname`.
- When Next.js adds a transport suffix, `route-path.ts` is the one file to
  change. `tests/unit/front/donor-admission/transport-paths.test.ts` ties its
  constants to the installed version.
