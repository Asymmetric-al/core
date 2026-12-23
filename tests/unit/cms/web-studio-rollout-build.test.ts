import "../helpers/isolated-next-config";
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const SWITCHES = [
  "CMS_WEB_STUDIO_NATIVE_MEDIA",
  "CMS_WEB_STUDIO_NATIVE_NAVIGATION",
  "CMS_WEB_STUDIO_NATIVE_PAGES",
] as const;

const buildTask = z.object({
  tasks: z.object({ build: z.object({ env: z.array(z.string()) }) }),
});

async function browserEnvironment() {
  const { nextConfig } = await import("../../../apps/admin/next.config");

  return nextConfig.env ?? {};
}

describe("Web Studio native switches in the admin build", () => {
  beforeEach(() => {
    vi.resetModules();

    for (const name of SWITCHES) {
      vi.stubEnv(name, undefined);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(SWITCHES)(
    "carries %s=false into the browser bundle",
    async (name) => {
      vi.stubEnv(name, "false");

      await expect(browserEnvironment()).resolves.toMatchObject({
        [name]: "false",
      });
    },
    60_000,
  );

  it("fixes an unset switch at build time, so the server cannot read a later value the browser never sees", async () => {
    await expect(browserEnvironment()).resolves.toMatchObject(
      Object.fromEntries(SWITCHES.map((name) => [name, ""])),
    );
  }, 60_000);

  it("rebuilds instead of reusing a cached build when a switch changes", () => {
    const { env } = buildTask.parse(
      JSON.parse(readFileSync("apps/admin/turbo.json", "utf-8")),
    ).tasks.build;

    expect(env).toEqual(expect.arrayContaining([...SWITCHES]));
  });
});
