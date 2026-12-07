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
    patterns: Array<{ pathname?: string; search?: string }>,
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

  it("gives the image optimizer no local path of the media route: no local pattern, nor Next's own default, matches /api/ (AL-2680 WP7 4f part 1, B1)", async () => {
    const mod = (await import(nextConfigPath)) as {
      default: {
        images?: {
          localPatterns?: Array<{ pathname?: string; search?: string }>;
        };
      };
    };
    const listed = mod.default.images?.localPatterns;
    expect(listed).toEqual([]);
    const effective = [
      ...(listed ?? [{ pathname: "**", search: "" }]),
      { pathname: "/_next/static/media/**", search: "" },
      { pathname: "/_next/static/immutable/media/**", search: "" },
    ];
    const asset = "00000000-0000-4000-8000-000000000001";
    for (const url of [
      `/api/media/${asset}`,
      `/api/media/${asset}?variant=w960`,
      `/api/media/${asset}?variant=w1600`,
      "/api/media/",
      "/api/anything",
      "/og-image.png",
    ]) {
      expect(hasLocalMatch(effective, url), url).toBe(false);
    }
    expect(
      hasLocalMatch(effective, "/_next/static/media/logo.0a1b2c.png"),
    ).toBe(true);
  }, 60_000);
});
