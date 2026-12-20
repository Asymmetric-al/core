import "../helpers/isolated-next-config";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";

async function checkService() {
  const root = await mkdtemp(path.join(tmpdir(), "eve-config-"));
  const project = path.join(root, ".vercel");
  const output = path.join(root, "output");

  try {
    await mkdir(output);
    await writeFile(path.join(output, "builds.json"), "[]");
    await mkdir(project);
    await writeFile(path.join(project, "project.json"), "{}");
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);

    const { default: configure, nextConfig } =
      await import("../../../apps/admin/next.config");

    cwd.mockRestore();
    await configure("phase-production-build", { defaultConfig: nextConfig });

    const config = z
      .object({
        services: z.object({
          eve: z.object({
            buildCommand: z.string(),
            framework: z.literal("eve"),
          }),
        }),
      })
      .parse(
        JSON.parse(await readFile(path.join(output, "config.json"), "utf-8")),
      );

    return config.services.eve.buildCommand.replace(
      /^cd '(?:[^']|'\\'')+' && export EVE_INTERNAL_BUILD_OUTPUT_DIRECTORY='(?:[^']|'\\'')+' && export EVE_INTERNAL_HOST_BUILD_OUTPUT_DIRECTORY='(?:[^']|'\\'')+' && /u,
      "",
    );
  } finally {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("admin Eve service builds", () => {
  it("uses the target-aware service dispatcher for a hosted preview", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_TARGET_ENV", "preview");

    await expect(checkService()).resolves.toBe("bun run build:service");
  });

  it.each([
    { VERCEL: "1", VERCEL_ENV: "production" },
    {
      VERCEL: "1",
      VERCEL_ENV: "preview",
      VERCEL_TARGET_ENV: "production",
    },
    { VERCEL_ENV: "preview" },
    {},
  ])(
    "keeps the same service dispatcher for a later target (%j)",
    async (environment) => {
      vi.stubEnv("VERCEL", environment.VERCEL);
      vi.stubEnv("VERCEL_ENV", environment.VERCEL_ENV);
      vi.stubEnv("VERCEL_TARGET_ENV", environment.VERCEL_TARGET_ENV);
      vi.stubEnv("CORE_EVE_BUILD_MODE", "artifacts");

      await expect(checkService()).resolves.toBe("bun run build:service");
    },
  );
});
