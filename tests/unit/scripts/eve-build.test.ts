import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { runEveBuild } from "../../../packages/eve-runtime/scripts/build.mjs";

import { spawnFixture } from "./support/spawn-fixture";
import type { CommandFixture } from "./support/spawn-fixture";

afterEach(() => vi.restoreAllMocks());

describe("Eve build dispatch", () => {
  it.each([
    { VERCEL: "1", VERCEL_ENV: "production" },
    { VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "production" },
    { VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: " Production " },
    { VERCEL: "1", VERCEL_ENV: " Preview ", VERCEL_TARGET_ENV: "production" },
    { VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "development" },
    {
      VERCEL: "1",
      VERCEL_ENV: "development",
      VERCEL_TARGET_ENV: "development",
    },
    { VERCEL_ENV: "preview" },
    {},
  ])(
    "keeps service qualification full outside hosted preview when governance does not confirm release_disabled (%j)",
    (env) => {
      vi.spyOn(console, "log").mockReturnValue(undefined);
      const spawn = vi.fn<CommandFixture>(() => ({ status: 1 }));
      runEveBuild({
        environment: {
          ...env,
          CORE_EVE_BUILD_MODE: "artifacts",
        },
        service: true,
        spawn: spawnFixture(spawn),
      });
      expect(spawn).toHaveBeenCalledWith(
        process.execPath,
        [expect.any(String), "build"],
        expect.anything(),
      );
    },
  );

  it.each([
    { VERCEL: "1", VERCEL_ENV: "production" },
    { VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "production" },
    { VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: " Production " },
    { VERCEL: "1", VERCEL_ENV: " Preview ", VERCEL_TARGET_ENV: "production" },
  ])(
    "compiles hosted production service artifacts without sandbox prewarming only when persisted governance confirms release_disabled (%j)",
    (signals) => {
      const log = vi.spyOn(console, "log").mockReturnValue(undefined);
      const spawn = vi.fn<CommandFixture>(() => ({ status: 0 }));

      const resolveProductionGovernance = vi.fn(() => ({
        allowed: false,
        reason: "release_disabled",
      }));

      expect(
        runEveBuild({
          environment: {
            ...signals,
            CORE_EVE_BUILD_MODE: "full",
          },
          service: true,
          spawn: spawnFixture(spawn),
          resolveProductionGovernance,
        }),
      ).toBe(0);
      expect(resolveProductionGovernance).toHaveBeenCalledOnce();
      expect(spawn).toHaveBeenCalledWith(
        process.execPath,
        [expect.any(String), "build", "--skip-sandbox-prewarm"],
        expect.anything(),
      );
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining("release_disabled"),
      );
    },
  );

  it.each([
    { allowed: false, reason: "governance_unavailable" },
    { allowed: false, reason: "emergency_off" },
    { allowed: false, reason: "kill_switch_active" },
    { allowed: false, reason: "policy_not_ready" },
    { allowed: true, reason: "governance_allowed" },
    { allowed: true, reason: "release_disabled" },
    null,
  ])(
    "keeps hosted production service builds on the full prewarm path when governance returns %j",
    (decision) => {
      vi.spyOn(console, "log").mockReturnValue(undefined);
      const spawn = vi.fn<CommandFixture>(() => ({ status: 1 }));
      const resolveProductionGovernance = vi.fn(() => decision);

      expect(
        runEveBuild({
          environment: {
            VERCEL: "1",
            VERCEL_ENV: "production",
            CORE_EVE_BUILD_MODE: "artifacts",
          },
          service: true,
          spawn: spawnFixture(spawn),
          resolveProductionGovernance,
        }),
      ).toBe(1);
      expect(resolveProductionGovernance).toHaveBeenCalledOnce();
      expect(spawn).toHaveBeenCalledWith(
        process.execPath,
        [expect.any(String), "build"],
        expect.anything(),
      );
    },
  );

  it("fails closed to full prewarming when the production governance lookup throws", () => {
    vi.spyOn(console, "log").mockReturnValue(undefined);
    const spawn = vi.fn<CommandFixture>(() => ({ status: 1 }));

    const resolveProductionGovernance = vi.fn(() => {
      throw new Error("database unreachable");
    });

    expect(
      runEveBuild({
        environment: {
          VERCEL: "1",
          VERCEL_ENV: "production",
          CORE_EVE_BUILD_MODE: "artifacts",
        },
        service: true,
        spawn: spawnFixture(spawn),
        resolveProductionGovernance,
      }),
    ).toBe(1);
    expect(spawn).toHaveBeenCalledWith(
      process.execPath,
      [expect.any(String), "build"],
      expect.anything(),
    );
  });

  it("never skips prewarm via governance on explicit full builds or non-Vercel production environments", () => {
    const spawn = vi.fn<CommandFixture>(() => ({ status: 1 }));

    const resolveProductionGovernance = vi.fn(() => ({
      allowed: false,
      reason: "release_disabled",
    }));

    runEveBuild({
      environment: { VERCEL: "1", VERCEL_ENV: "production" },
      mode: "full",
      spawn: spawnFixture(spawn),
      resolveProductionGovernance,
    });
    runEveBuild({
      environment: { VERCEL_ENV: "production" },
      service: true,
      spawn: spawnFixture(spawn),
      resolveProductionGovernance,
    });
    runEveBuild({
      environment: {
        VERCEL: "1",
        VERCEL_ENV: "development",
        VERCEL_TARGET_ENV: "development",
      },
      service: true,
      spawn: spawnFixture(spawn),
      resolveProductionGovernance,
    });

    expect(resolveProductionGovernance).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(3);

    for (const call of spawn.mock.calls) {
      expect(call[1]).toEqual([expect.any(String), "build"]);
    }
  });

  it.each([undefined, "full"])(
    "keeps ordinary/full builds on the required prewarm path (%s)",
    (mode) => {
      const spawn = vi.fn<CommandFixture>(() => ({ status: 1 }));

      const status = runEveBuild({
        environment: { CORE_EVE_BUILD_MODE: mode },
        spawn: spawnFixture(spawn),
      });

      expect(spawn.mock.calls[0]?.[1]).toEqual([
        expect.stringMatching(/[/\\]eve[/\\]bin[/\\]eve\.js$/u),
        "build",
      ]);
      expect(status).toBe(1);
    },
  );

  it("selects the supported skip option only for explicit artifacts", () => {
    vi.spyOn(console, "log").mockReturnValue(undefined);
    const spawn = vi.fn<CommandFixture>(() => ({ status: 0 }));

    expect(
      runEveBuild({
        environment: { CORE_EVE_BUILD_MODE: "artifacts" },
        args: ["--profile", "profile.json"],
        spawn: spawnFixture(spawn),
      }),
    ).toBe(0);
    expect(spawn.mock.calls[0]?.[1]).toEqual([
      expect.any(String),
      "build",
      "--skip-sandbox-prewarm",
      "--profile",
      "profile.json",
    ]);
    expect(spawn.mock.calls[0]?.[2]).toEqual(
      expect.objectContaining({ shell: false }),
    );
  });

  it.each([
    { VERCEL_ENV: "preview" },
    { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview" },
    { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "core-development" },
    { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "staging" },
    { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: " Core-Development " },
    { VERCEL_ENV: " Preview ", VERCEL_TARGET_ENV: "preview" },
  ])(
    "compiles a hosted preview service without sandbox prewarming (%j)",
    (signals) => {
      vi.spyOn(console, "log").mockReturnValue(undefined);
      const spawn = vi.fn<CommandFixture>(() => ({ status: 0 }));
      runEveBuild({
        environment: {
          VERCEL: "1",
          ...signals,
          CORE_EVE_BUILD_MODE: "full",
        },
        service: true,
        spawn: spawnFixture(spawn),
      });
      expect(spawn).toHaveBeenCalledWith(
        process.execPath,
        [expect.any(String), "build", "--skip-sandbox-prewarm"],
        expect.anything(),
      );
    },
  );

  it.each([false, true])(
    "rejects the SDK skip flag in full mode (service=%s)",
    (service) => {
      const spawn = vi.fn<CommandFixture>(() => ({ status: 0 }));
      expect(() =>
        runEveBuild({
          environment: {
            VERCEL: "1",
            VERCEL_ENV: "production",
          },
          service,
          args: ["--skip-sandbox-prewarm"],
          spawn: spawnFixture(spawn),
        }),
      ).toThrow("--skip-sandbox-prewarm is only supported in artifacts mode.");
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it("rejects an unknown mode without starting the SDK", () => {
    const spawn = vi.fn<CommandFixture>();
    expect(() =>
      runEveBuild({
        environment: { CORE_EVE_BUILD_MODE: "other" },
        spawn: spawnFixture(spawn),
      }),
    ).toThrow("CORE_EVE_BUILD_MODE must be full or artifacts.");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("fails when the SDK cannot start or exits without a status", () => {
    const error = new Error("spawn failed");
    expect(() =>
      runEveBuild({
        environment: {},
        spawn: spawnFixture(() => ({ status: null, error })),
      }),
    ).toThrow(error);
    expect(
      runEveBuild({
        environment: {},
        spawn: spawnFixture(() => ({ status: null })),
      }),
    ).toBe(1);
  });

  it("keeps full qualification explicit and distinct from cached artifacts", () => {
    const packageJson = z
      .object({ scripts: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(readFileSync("packages/eve-runtime/package.json", "utf-8")),
      );

    const turbo = z
      .object({
        tasks: z.object({ build: z.object({ env: z.array(z.string()) }) }),
      })
      .parse(JSON.parse(readFileSync("turbo.json", "utf-8")));

    const eveTurbo = z
      .object({
        extends: z.array(z.string()),
        tasks: z.object({ build: z.object({ cache: z.boolean() }) }),
      })
      .parse(
        JSON.parse(readFileSync("packages/eve-runtime/turbo.json", "utf-8")),
      );

    expect(packageJson.scripts["build:full"]).toBe(
      "node scripts/build.mjs --full",
    );
    expect(packageJson.scripts["build:artifacts"]).toBe(
      "node scripts/build.mjs --artifacts",
    );
    expect(packageJson.scripts["build:service"]).toBe(
      "node scripts/build.mjs --service",
    );
    expect(turbo.tasks.build.env).toContain("CORE_EVE_BUILD_MODE");
    expect(eveTurbo.extends).toEqual(["//"]);
    expect(eveTurbo.tasks.build.cache).toBe(false);
  });
});
