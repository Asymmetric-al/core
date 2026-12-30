import "../../helpers/isolated-next-config";
import loadConfig, { normalizeConfig } from "next/dist/server/config";
import { hasLocalMatch } from "next/dist/shared/lib/match-local-pattern";
import { hasRemoteMatch } from "next/dist/shared/lib/match-remote-pattern";
import { isObject } from "../../helpers/workflow-values";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const configs = {
  donor: () => import("../../../../apps/donor/next.config"),
  admin: () => import("../../../../apps/admin/next.config"),
  missionary: () => import("../../../../apps/missionary/next.config"),
};

describe("apps/donor next.config images", () => {
  it.each([
    "http://127.0.0.1:3030/web-studio/api/media/file/photo.jpg",
    "https://store.public.blob.vercel-storage.com/photo.jpg",
  ])("refuses to optimize a retired Studio image from %s", async (src) => {
    const mod = await configs.donor();
    const patterns = mod.default.images?.remotePatterns ?? [];

    expect(hasRemoteMatch([], patterns, new URL(src))).toBe(false);
  });

  it("allows quality 85 for next/image (Next 16+ allowlist)", async () => {
    const mod = await configs.donor();

    const qualities = mod.default.images?.qualities;
    expect(qualities).toBeDefined();
    expect(qualities).toContain(85);
  }, 60_000);

  it("keeps SVG optimization disabled and attachments enforced", async () => {
    const mod = await configs.donor();

    expect(mod.default.images?.dangerouslyAllowSVG).not.toBe(true);
    expect(mod.default.images?.contentDispositionType).toBe("attachment");
  }, 60_000);

  it.each<keyof typeof configs>(["donor", "admin", "missionary"])(
    "%s permits only bundled local images through the optimizer",
    async (app) => {
      const appDir = fileURLToPath(
        new URL(`../../../../apps/${app}/`, import.meta.url),
      );

      const mod = await configs[app]();

      const configured: unknown = await normalizeConfig(
        "phase-production-server",
        mod.default,
      );

      if (
        !isObject(configured) ||
        !("images" in configured) ||
        !isObject(configured.images) ||
        !("localPatterns" in configured.images)
      ) {
        throw new Error(`Missing local image patterns for ${app}`);
      }

      const config = await loadConfig("phase-production-server", appDir, {
        customConfig: configured,
        silent: true,
      });

      const patterns = config.images.localPatterns;
      const asset = "00000000-0000-4000-8000-000000000001";

      for (const path of [
        `/api/media/${asset}`,
        `/api/media/${asset}?variant=w960`,
        `/api/media/${asset}?variant=w1600`,
        "/api/media/",
        "/api/anything",
        "/og-image.png",
      ]) {
        expect(hasLocalMatch(patterns, path), path).toBe(false);
      }

      expect(configured.images.localPatterns).toEqual([]);

      for (const dir of [
        "/_next/static/media/",
        "/_next/static/immutable/media/",
      ]) {
        expect(hasLocalMatch(patterns, `${dir}logo.0a1b2c.png`)).toBe(true);
        expect(hasLocalMatch(patterns, `${dir}logo.0a1b2c.png?extra=1`)).toBe(
          false,
        );
      }
    },
    60_000,
  );
});
