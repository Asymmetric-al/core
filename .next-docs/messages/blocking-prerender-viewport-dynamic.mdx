---
title: Next.js encountered uncached data in generateViewport()
kind: error
---

<div
  style={{
    padding: '1.25rem 1.5rem',
    border: '1px solid var(--ds-gray-400)',
    borderRadius: '12px',
    background: 'var(--ds-background-200)',
    margin: '1.5rem 0 2rem',
    fontSize: '0.95rem',
    lineHeight: '1.6',
  }}
>
  This error is part of the [Instant
  Navigations](https://nextjs.org/blog/next-16-3-instant-navigations) feature
  introduced in Next.js 16.3. If you're new to it, start with the [Ensuring
  instant navigations](../app/guides/instant-navigation.md) guide for an
  overview of what instant navigations are and how Next.js validates them, then
  come back here for the specific fix.
</div>

During [prerendering](../app/glossary.md#prerendering), [`generateViewport()`](../app/api-reference/functions/generate-viewport.md) performed an uncached data access ([`fetch()`](https://developer.mozilla.org/en-US/docs/Web/API/Window/fetch), database call, [`await connection()`](../app/api-reference/functions/connection.md)). With [Cache Components](../app/api-reference/config/next-config-js/cacheComponents.md) enabled, viewport metadata can't be deferred behind a [`<Suspense>`](https://react.dev/reference/react/Suspense) boundary because it affects the initial page load. The page can't be prerendered, so navigations block instead of being [instant](../app/guides/instant-navigation.md).

During `next build`, Next.js may link to this page when it cannot distinguish uncached data from runtime data. For a short cache, [extend the cache lifetime](blocking-prerender-viewport-runtime.md#extend-the-cache-lifetime).

Request-bound reads ([`cookies()`](../app/api-reference/functions/cookies.md), [`headers()`](../app/api-reference/functions/headers.md), [`params`](../app/api-reference/file-conventions/page.md#params-optional), [`searchParams`](../app/api-reference/file-conventions/page.md#searchparams-optional)) in `generateViewport()` have different fixes. See [Next.js encountered runtime data in `generateViewport()`](blocking-prerender-viewport-runtime.md). The metadata equivalent is handled at [Uncached data in `generateMetadata()`](blocking-prerender-metadata-dynamic.md). For errors in the page body rather than viewport, see [Next.js encountered uncached data during prerendering](blocking-prerender-dynamic.md).

## Ways to fix this

<FixCardGrid>
  <FixCard
    group="cache"
    title="Cache the viewport data"
    href="#cache-the-viewport-data"
    snippets={[
      { text: 'async function generateViewport() {' },
      { text: '  "use cache"', highlight: true },
      { text: '  return await db.getViewport(…)' },
    ]}
  />
  <FixCard
    group="block"
    title="Allow blocking route"
    href="#allow-blocking-route"
    snippets={[
      { text: '// page.tsx or layout.tsx' },
      { text: 'export const instant = false', highlight: true },
    ]}
  />
</FixCardGrid>

## Cache the viewport data

Choose this fix when the viewport values come from an external source (database, CMS) but don't need to change on every request. Add the [`use cache`](../app/api-reference/directives/use-cache.md) directive as the first statement inside [`generateViewport()`](../app/api-reference/functions/generate-viewport.md). Next.js caches the returned viewport object and includes it in the prerender.

This fix does not apply to [`connection()`](../app/api-reference/functions/connection.md). The point of `connection()` is to opt into per-request rendering, so caching it would defeat the purpose. Use [Allow blocking route](#allow-blocking-route) instead.

### Patterns

#### Add `use cache` to `generateViewport`

Mark the function as cacheable. The viewport is evaluated once per cache window and reused.

```jsx filename="app/layout.js"
import { db } from './db'

export async function generateViewport() {
  'use cache'
  const { width, initialScale } = await db.query('viewport-config')
  return { width, initialScale }
}

export default function RootLayout({ children }) {
  return (
    <html>
      <body>{children}</body>
    </html>
  )
}
```

Learn more: [Caching with `use cache`](../app/api-reference/directives/use-cache.md).

### Trade-off

Freshness depends on the cache configuration. The viewport stays the same until [`cacheLife`](../app/api-reference/functions/cacheLife.md) expires or [`cacheTag`](../app/api-reference/functions/cacheTag.md) is invalidated.

### Gotchas

- Inside a [`use cache`](../app/api-reference/directives/use-cache.md) scope, you can't call [`cookies()`](../app/api-reference/functions/cookies.md) or [`headers()`](../app/api-reference/functions/headers.md). If the viewport needs a request-bound value (a theme color from a cookie), use [Allow blocking route](#allow-blocking-route) instead.

## Allow blocking route

Choose this fix when the viewport data is genuinely uncacheable. Setting [`instant`](../app/api-reference/file-conventions/route-segment-config/instant.md) to `false` exempts the segment from instant-navigation validation. The page renders on every request and the navigation blocks until that render completes.

Unlike page body content, viewport metadata can't be deferred behind [`<Suspense>`](https://react.dev/reference/react/Suspense) because it affects the initial HTML `<head>`. Making the viewport dynamic means the entire page navigation blocks.

### Patterns

#### Opt the layout out

Set [`instant`](../app/api-reference/file-conventions/route-segment-config/instant.md) to `false` on the layout that defines `generateViewport`. This allows that layout segment to block while descendant segments remain independently validated. Apply this to the nested layout that owns the dynamic viewport, not the root layout, so the opt-out is scoped to the affected segment.

```jsx filename="app/dashboard/layout.js"
import { db } from './db'

export const instant = false

export async function generateViewport() {
  const { width, initialScale } = await db.query('viewport-config')
  return { width, initialScale }
}

export default function DashboardLayout({ children }) {
  return children
}
```

Learn more: [Route segment `instant` config](../app/api-reference/file-conventions/route-segment-config/instant.md).

Use this pattern when:

- The viewport data is uncacheable and must be fetched on every request.
- You're migrating a route incrementally and want to defer the lifetime decision without changing how the page renders today.

Don't use this to dismiss the error. Choose [Cache the viewport data](#cache-the-viewport-data) when feasible.

### Trade-off

Navigations to this route are not instant. The user waits for the full server render before any HTML arrives. Use this only when that latency is necessary for the route to function.

### Gotchas

- Setting [`instant`](../app/api-reference/file-conventions/route-segment-config/instant.md) to `false` opts only the segment that exports it out. Descendant segments are still validated by the global default.
- This export does not disable [prerendering](../app/glossary.md#prerendering). The route still prerenders if it can. It only disables instant-navigation validation for the route.
- Framework-synthesized routes (`/_not-found`, `/_global-error`) inherit the root layout's `generateViewport` and must be statically prerendered. [`instant = false`](../app/api-reference/file-conventions/route-segment-config/instant.md) opts the route out of validation but does not let those routes through, so the build still fails when they prerender. If your root layout's `generateViewport` depends on request data, [Cache the viewport data](#cache-the-viewport-data) instead, or move to [`global-not-found.js`](../app/api-reference/file-conventions/not-found.md#global-not-foundjs-experimental), which bypasses the root layout entirely and avoids inheriting its `generateViewport`.

## Verifying the fix

After applying a fix, reload the route and confirm the page immediately paints meaningful UI, with any `<Suspense>` fallbacks covering only the regions that stream in. A [`<Suspense>`](https://react.dev/reference/react/Suspense) boundary placed around the whole page body can pass validation with an empty shell, which defeats the point of an instant navigation.

In [`next dev`](../app/api-reference/cli/next.md#next-dev-options), the error overlay points at the failing component with file paths and line numbers. When working from a build instead, the default [`next build`](../app/api-reference/cli/next.md#next-build-options) output is more abbreviated. Run `next build --debug-prerender` for full user-frame stack traces and `next build --debug-build-paths /dashboard /settings` to iterate on specific routes.

## Don't want this validation?

Instant-navigation validation runs by default in [Cache Components](../app/api-reference/config/next-config-js/cacheComponents.md) apps and is what surfaces this error.

- **One segment**: add [`export const instant = false`](../app/api-reference/file-conventions/route-segment-config/instant.md) to the page or layout file. This opts out the segment itself. Child segments are still validated during client navigations.
- **Entire app**: set [`experimental.instantInsights.validationLevel`](../app/api-reference/file-conventions/route-segment-config/instant.md#configuring-validation-defaults) to `'manual-warning'` in `next.config`. This limits validation to segments that explicitly export `instant`.

See [Ensuring instant navigations](../app/guides/instant-navigation.md) for the full model.

## Related validation errors

See [Instant Navigation validation errors](instant-navigation-validation.md) for the complete reference.
