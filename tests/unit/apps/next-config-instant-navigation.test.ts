import "../helpers/isolated-next-config";
import { describe, expect, it } from "vitest";

const APP_CONFIGS = [
  { app: "admin", load: () => import("../../../apps/admin/next.config") },
  { app: "donor", load: () => import("../../../apps/donor/next.config") },
  {
    app: "missionary",
    load: () => import("../../../apps/missionary/next.config"),
  },
];

/**
 * Config lock only: asserts the three Next.js apps keep Cache Components and
 * Partial Prefetching enabled. Route-level Instant Navigation compliance is
 * guarded elsewhere: `instant` validation runs in development (`next dev`
 * reports violations in the overlay and terminal; with the default settings
 * `next build` is unaffected), and tests/e2e/instant-navigation.spec.ts runs
 * the `instant()` guards against a production build in the `instant-nav` job.
 * `next build` itself only fails on blocking-prerender errors.
 */
describe("Instant Navigation config (Next.js 16.3)", () => {
  it.each(APP_CONFIGS)(
    "apps/$app enables Cache Components and Partial Prefetching",
    async ({ load }) => {
      // Prefer the named `nextConfig`: admin's default export is
      // `withEve(withSentryConfig(withPayload(nextConfig)))`, and `withEve`
      // returns Next's function form `(phase, ctx) => config`, so reading
      // `.default` directly reports every flag as `undefined`. Calling it
      // would also run withEve's Vercel-output side effects inside a unit
      // test. This locks the source config; that the flags survive the
      // plugins is what `next build` proves.
      const mod = await load();
      const config = "nextConfig" in mod ? mod.nextConfig : mod.default;

      expect(config.cacheComponents).toBe(true);
      expect(config.partialPrefetching).toBe(true);
    },
    60_000,
  );

  it("leaves it to Web Studio to empty a page that is kept out of sight", async () => {
    const { nextConfig, payloadConfig } =
      await import("../../../apps/admin/next.config");

    const { withPayload } =
      await import("../../../apps/admin/node_modules/@payloadcms/next/dist/withPayload/withPayload.js");

    const choice = "PAYLOAD_CACHE_COMPONENTS_ENABLED";

    expect(withPayload(nextConfig).env?.[choice]).toBe("true");
    expect(payloadConfig.env?.[choice]).toBe("false");
  }, 60_000);
});
