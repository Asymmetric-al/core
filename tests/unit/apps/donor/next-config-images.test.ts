import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

const { hasLocalMatch } = require(
  require.resolve("next/dist/shared/lib/match-local-pattern", {
    paths: [fileURLToPath(new URL("../../../../apps/donor/", import.meta.url))],
  }),
) as {
  hasLocalMatch: (
    patterns: Array<{ pathname?: string; search?: string }> | undefined,
    url: string,
  ) => boolean;
};

const nextConfigPath = fileURLToPath(
  new URL("../../../../apps/donor/next.config.ts", import.meta.url),
);

describe("apps/donor next.config images", () => {
  it("allows quality 85 for next/image (Next 16+ allowlist)", async () => {
    const mod = (await import(nextConfigPath)) as {
      default: {
        images?: {
          contentDispositionType?: string;
          dangerouslyAllowSVG?: boolean;
          qualities?: number[];
        };
      };
    };

    const qualities = mod.default.images?.qualities;
    expect(qualities).toBeDefined();
    expect(qualities).toContain(85);
  }, 60_000);

  it("keeps SVG optimization disabled and attachments enforced", async () => {
    const mod = (await import(nextConfigPath)) as {
      default: {
        images?: {
          contentDispositionType?: string;
          dangerouslyAllowSVG?: boolean;
        };
      };
    };

    expect(mod.default.images?.dangerouslyAllowSVG).not.toBe(true);
    expect(mod.default.images?.contentDispositionType).toBe("attachment");
  }, 60_000);

  it.each(["donor", "admin", "missionary"])(
    "%s permits only bundled local images through the optimizer",
    async (app) => {
      const appDir = fileURLToPath(
        new URL(`../../../../apps/${app}/`, import.meta.url),
      );

      const mod = await import(`${appDir}next.config.ts`);

      const loadConfig = require(
        require.resolve("next/dist/server/config", { paths: [appDir] }),
      ).default;

      const { normalizeConfig } = require(
        require.resolve("next/dist/server/config-shared", { paths: [appDir] }),
      );

      const configured = await normalizeConfig(
        "phase-production-server",
        mod.default,
      );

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
        expect(hasLocalMatch(patterns, dir + "logo.0a1b2c.png")).toBe(true);
        expect(hasLocalMatch(patterns, dir + "logo.0a1b2c.png?extra=1")).toBe(
          false,
        );
      }
    },
    60_000,
  );
});
