import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { assert, describe, expect, it, vi } from "vitest";

import manifest from "../../../package.json" with { type: "json" };
import { loadWorkflowJobs } from "../helpers/workflow-yaml";
import {
  clearBuildOutput,
  runnerEnv,
  runnerPorts,
  runSpecs,
  specArguments,
  stopTree,
} from "../../../scripts/e2e/run-staff-idle-limit.mjs";

describe("the staff idle limit runner", () => {
  it("builds, serves and tests Mission Control against the stub on ports below 49152", () => {
    const ports = runnerPorts({});
    expect(ports).toEqual({ stub: 24_397, admin: 24_452 });
    expect(
      runnerPorts({
        STAFF_IDLE_E2E_STUB_PORT: "34400",
        STAFF_IDLE_E2E_ADMIN_PORT: "34410",
      }),
    ).toEqual({ stub: 34_400, admin: 34_410 });
    expect(runnerEnv(ports, {})).toMatchObject({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:24397",
      E2E_SUPABASE_STUB_URL: "http://127.0.0.1:24397",
      PLAYWRIGHT_ADMIN_BASE_URL: "http://localhost:24452",
      PLAYWRIGHT_REUSE_EXISTING_SERVER: "1",
    });
  });

  it("drops the instant-nav job's VERCEL_ENV, which would name the session cookie the stub's sign-in does not set", () => {
    const env = runnerEnv(runnerPorts({}), {
      VERCEL_ENV: "preview",
      EXPOSE_TESTING_API: "1",
    });

    expect(env).not.toHaveProperty("VERCEL_ENV");
    expect(env).not.toHaveProperty("EXPOSE_TESTING_API");
  });

  it("runs its one spec in the Mission Control project, without retries", () => {
    expect(specArguments(["--workers=1"])).toEqual(
      expect.arrayContaining([
        "playwright.admin.config.ts",
        "tests/e2e/staff-idle-limit.spec.ts",
        "--project=admin-boneyard",
        "--retries=0",
        "--workers=1",
      ]),
    );
  });

  describe("the tenant address spec on the same build", () => {
    const IDLE = "tests/e2e/staff-idle-limit.spec.ts";
    const TENANT = "tests/e2e/admin-tenant-address.spec.ts";

    async function record(args: string[], failing?: string) {
      const steps: string[] = [];

      const code = await runSpecs(args, {
        runSpec: (command) => {
          const spec = command.find((word) => word.endsWith(".spec.ts")) ?? "";
          steps.push(spec);

          return spec === failing ? 1 : 0;
        },
        resetStub: () => {
          steps.push("reset");

          return Promise.resolve();
        },
      });

      return { steps, code };
    }

    it("follows the idle limit spec, once the stub has its rows and its clock back", async () => {
      await expect(record([])).resolves.toEqual({
        steps: [IDLE, "reset", TENANT],
        code: 0,
      });
      expect(specArguments([], TENANT)).toEqual(
        expect.arrayContaining([
          "playwright.admin.config.ts",
          TENANT,
          "--project=admin-boneyard",
          "--retries=0",
          "--output=test-results/admin-tenant-address",
        ]),
      );
      expect(specArguments([], TENANT)).not.toContain(IDLE);
    });

    it.each([IDLE, TENANT])(
      "fails when %s fails, and runs both",
      async (spec) => {
        await expect(record([], spec)).resolves.toEqual({
          steps: [IDLE, "reset", TENANT],
          code: 1,
        });
      },
    );

    it("is left out when a person passes arguments, which name idle limit cases", async () => {
      await expect(record(["--grep", "60 minutes"])).resolves.toEqual({
        steps: [IDLE],
        code: 0,
      });
    });
  });

  it("runs in the instant-nav job on its own scope decision, by its package script", () => {
    expect(manifest.scripts["test:e2e:staff-idle-limit:production"]).toBe(
      "node scripts/e2e/run-staff-idle-limit.mjs",
    );

    const steps = loadWorkflowJobs(".github/workflows/ci-integration.yml")[
      "instant-nav"
    ]?.steps;

    assert.isDefined(steps);

    const guards = steps.find((s) => s.name === "Instant navigation guards");

    const idle = steps.find(
      (s) => s.run === "bun run test:e2e:staff-idle-limit:production",
    );

    expect(idle?.if).toContain("steps.scope.outputs.idle != 'false'");
    expect(idle?.if).not.toContain("steps.scope.outputs.run");
    assert.isDefined(guards);
    expect(guards.if).not.toContain("steps.scope.outputs.idle");
  });
});

describe("stopping the runner's children", () => {
  const running = { pid: 4242, exitCode: null, signalCode: null };

  it("ends the process group with SIGTERM on Linux and macOS", () => {
    const kill = vi.fn();
    expect(stopTree(running, { platform: "linux", kill })).toBeNull();
    expect(kill).toHaveBeenCalledWith(-4242, "SIGTERM");
  });

  it("ends the process tree with taskkill on Windows", () => {
    const runSync = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
    expect(stopTree(running, { platform: "win32", runSync })).toBeNull();
    expect(runSync).toHaveBeenCalledWith(
      "taskkill",
      ["/pid", "4242", "/T", "/F"],
      expect.objectContaining({ encoding: "utf-8" }),
    );
  });

  it("is silent only when the process had already exited", () => {
    const gone = Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
    expect(
      stopTree(running, {
        platform: "linux",
        kill: () => {
          throw gone;
        },
      }),
    ).toBeNull();
    expect(
      stopTree(running, {
        platform: "win32",
        runSync: () => ({
          status: 128,
          stderr: 'ERROR: The process "4242" not found.',
        }),
      }),
    ).toBeNull();
    const kill = vi.fn();
    const runSync = vi.fn();
    expect(
      stopTree({ ...running, exitCode: 0 }, { platform: "linux", kill }),
    ).toBeNull();
    expect(
      stopTree(
        { ...running, signalCode: "SIGTERM" },
        { platform: "win32", runSync },
      ),
    ).toBeNull();
    expect(kill).not.toHaveBeenCalled();
    expect(runSync).not.toHaveBeenCalled();
  });

  it("reports any other failure, naming the process", () => {
    const denied = Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    expect(
      stopTree(running, {
        platform: "linux",
        kill: () => {
          throw denied;
        },
      }),
    ).toMatch(/4242.*EPERM/);
    expect(
      stopTree(running, {
        platform: "win32",
        runSync: () => ({ status: 1, stderr: "ERROR: Access is denied." }),
      }),
    ).toMatch(/4242.*Access is denied/);
    expect(
      stopTree(running, {
        platform: "win32",
        runSync: () => ({
          status: null,
          error: new Error("spawnSync taskkill ENOENT"),
        }),
      }),
    ).toMatch(/4242.*ENOENT/);
  });
});

describe("clearing Mission Control's build output", () => {
  it("removes the previous build and keeps a running dev server's .next/dev and its lock", () => {
    const root = mkdtempSync(path.join(tmpdir(), "staff-idle-runner-"));

    try {
      const next = path.join(root, ".next");
      mkdirSync(path.join(next, "dev"), { recursive: true });
      writeFileSync(path.join(next, "dev", "lock"), "");
      mkdirSync(path.join(next, "server"), { recursive: true });
      writeFileSync(path.join(next, "server", "page.js"), "");
      writeFileSync(path.join(next, "BUILD_ID"), "old");
      writeFileSync(path.join(next, "lock"), "");
      clearBuildOutput(next);
      expect(readdirSync(next)).toEqual(["dev"]);
      expect(readdirSync(path.join(next, "dev"))).toEqual(["lock"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does nothing where there is no build output", () => {
    const root = mkdtempSync(path.join(tmpdir(), "staff-idle-runner-"));

    try {
      expect(() => clearBuildOutput(path.join(root, ".next"))).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
