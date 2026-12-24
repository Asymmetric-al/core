import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { applyMissionControlCloudEnvDefaults } from "../../../scripts/dev/setup-mission-control-cloud.mjs";
import {
  getSpawnCommand,
  loadLocalEnvFiles,
  normalizeEnvForCommand,
  parseEnvFile,
  shouldUseShellForCommand,
} from "../../../scripts/run-with-ci-env.mjs";

const tempRoots: string[] = [];

async function createTempDir(prefix: string) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
  tempRoots.push(tempRoot);

  return tempRoot;
}

afterEach(async () => {
  for (const tempRoot of tempRoots.splice(0)) {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

describe("run-with-ci-env", () => {
  it("parses dotenv-style content with comments, quotes, and equals signs", () => {
    expect(
      parseEnvFile(
        [
          "# comment",
          "PLAIN=value",
          'DOUBLE_QUOTED="quoted value"',
          "SINGLE_QUOTED='single value'",
          "WITH_EQUALS=left=right",
          "INVALID_LINE",
          "",
        ].join("\n"),
      ),
    ).toEqual({
      PLAIN: "value",
      DOUBLE_QUOTED: "quoted value",
      SINGLE_QUOTED: "single value",
      WITH_EQUALS: "left=right",
    });
  });

  it("falls back to manual env parsing when process.loadEnvFile is unavailable", async () => {
    const tempRoot = await createTempDir("run-with-ci-env");
    await mkdir(tempRoot, { recursive: true });
    await writeFile(
      path.join(tempRoot, ".env.local"),
      ["API_KEY=local-key", "QUOTED='hello world'"].join("\n"),
    );

    const env: Record<string, string> = {};
    loadLocalEnvFiles({ repoRoot: tempRoot, env, loadEnvFile: undefined });

    expect(env).toEqual({
      API_KEY: "local-key",
      QUOTED: "hello world",
    });
  });

  it("does not override existing env values and keeps .env.local precedence", async () => {
    const tempRoot = await createTempDir("run-with-ci-env-order");
    await writeFile(
      path.join(tempRoot, ".env.local"),
      ["EXISTING=local-should-win", "LOCAL_ONLY=", "SHARED=from-local"].join(
        "\n",
      ),
    );
    await writeFile(
      path.join(tempRoot, ".env"),
      [
        "EXISTING=env-should-not-win",
        "LOCAL_ONLY=env-fallback",
        "SHARED=env",
      ].join("\n"),
    );

    const env = { EXISTING: "already-set" };

    loadLocalEnvFiles({ repoRoot: tempRoot, env, loadEnvFile: undefined });

    expect(env.EXISTING).toBe("already-set");
    expect(env).toHaveProperty("LOCAL_ONLY", "");
    expect(env).toHaveProperty("SHARED", "from-local");
  });

  it("keeps explicit fixture mode independent of local credentials", async () => {
    const tempRoot = await createTempDir("run-with-ci-env-fixture");

    for (const file of [".env.local", ".env"]) {
      await writeFile(
        path.join(tempRoot, file),
        "SUPABASE_SERVICE_ROLE_KEY=synthetic-local-secret\nE2E_AUTH_BYPASS=true\n",
      );
    }

    const env = {
      ASYM_USE_CI_ENV_DEFAULTS: "1",
      E2E_AUTH_BYPASS: "false",
    };

    loadLocalEnvFiles({ repoRoot: tempRoot, env, loadEnvFile: undefined });

    expect(env).toEqual({
      ASYM_USE_CI_ENV_DEFAULTS: "1",
      E2E_AUTH_BYPASS: "false",
    });
  });

  it("still loads local inputs when fixture mode is explicitly disabled", async () => {
    const tempRoot = await createTempDir("run-with-ci-env-live");
    await writeFile(path.join(tempRoot, ".env.local"), "LOCAL_INPUT=fixture\n");

    const env = { ASYM_USE_CI_ENV_DEFAULTS: "0" };

    loadLocalEnvFiles({ repoRoot: tempRoot, env, loadEnvFile: undefined });

    expect(env).toHaveProperty("LOCAL_INPUT", "fixture");
  });

  it("removes inherited NO_COLOR when launching Playwright", () => {
    const env: unknown = normalizeEnvForCommand(
      {
        FORCE_COLOR: "",
        NO_COLOR: "1",
      },
      ["node", "node_modules/@playwright/test/cli.js", "test"],
    );

    expect(env).toEqual({ FORCE_COLOR: "" });
  });

  it("uses a shell for Windows command shims but not native binaries", () => {
    expect(
      shouldUseShellForCommand("node_modules/.bin/turbo.cmd", "win32"),
    ).toBe(true);
    expect(shouldUseShellForCommand("scripts/run-check.bat", "win32")).toBe(
      true,
    );
    expect(shouldUseShellForCommand("node", "win32")).toBe(false);
    expect(shouldUseShellForCommand("node_modules/.bin/turbo", "linux")).toBe(
      false,
    );
  });

  it("wraps Windows command shims through cmd.exe", () => {
    const result = getSpawnCommand(
      "C:\\repo with spaces\\node_modules\\.bin\\turbo.cmd",
      ["run", "build", "--filter=!@asym/admin"],
      { platform: "win32", env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" } },
    );

    expect(result).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: [
        "/d",
        "/s",
        "/c",
        '"C:\\repo with spaces\\node_modules\\.bin\\turbo.cmd" "run" "build" "--filter=!@asym/admin"',
      ],
    });
  });
});

describe("run-with-ci-env sets E2E_AUTH_TENANT_ID beside E2E_AUTH_BYPASS (AL-2676)", () => {
  function launchedTenant(env: Record<string, string>) {
    const result = spawnSync(
      process.execPath,
      [
        "scripts/run-with-ci-env.mjs",
        "--",
        process.execPath,
        "-e",
        "process.stdout.write(JSON.stringify([process.env.E2E_AUTH_BYPASS, process.env.E2E_AUTH_TENANT_ID]))",
      ],
      {
        cwd: path.resolve(import.meta.dirname, "../../.."),
        encoding: "utf-8",
        env: {
          PATH: process.env.PATH ?? "",
          ASYM_USE_CI_ENV_DEFAULTS: "1",
          ...env,
        },
      },
    );

    expect(result.status, result.stderr).toBe(0);

    return z
      .tuple([z.string().nullable(), z.string().nullable()])
      .parse(JSON.parse(result.stdout));
  }

  it.each<Record<string, string>>([
    { VERCEL_ENV: "production" },
    { VERCEL_TARGET_ENV: "production" },
    { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "core-development" },
    { VERCEL_TARGET_ENV: " Staging " },
  ])("omits both bypass defaults for protected deployments %o", (env) => {
    expect(launchedTenant(env)).toEqual([null, null]);
  });

  it("passes an explicit bypass through to the production guard", () => {
    expect(
      launchedTenant({ VERCEL_ENV: "production", E2E_AUTH_BYPASS: "true" }),
    ).toEqual(["true", null]);
  });

  it.each<Record<string, string>>([
    {},
    { CI: "true", NODE_ENV: "production" },
    { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview" },
  ])(
    "defaults the launched command to the seed's organization for %o",
    (env) => {
      expect(launchedTenant(env)).toEqual([
        "true",
        "00000000-0000-0000-0000-000000000001",
      ]);
    },
  );

  it("keeps an E2E_AUTH_TENANT_ID the caller set", () => {
    expect(
      launchedTenant({
        E2E_AUTH_TENANT_ID: "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a",
      }),
    ).toEqual(["true", "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a"]);
  });
});

describe("run-with-ci-env asks for the placeholder's signed-in person, as the CI end-to-end jobs do (FR-172, FR-174)", () => {
  function launchedAnswer(env: Record<string, string>) {
    const result = spawnSync(
      process.execPath,
      [
        "scripts/run-with-ci-env.mjs",
        "--",
        process.execPath,
        "-e",
        "process.stdout.write(process.env.ASYM_E2E_REQUIRE_HERMETIC_SUPABASE ?? 'unset')",
      ],
      {
        cwd: path.resolve(import.meta.dirname, "../../.."),
        encoding: "utf-8",
        env: {
          PATH: process.env.PATH ?? "",
          ASYM_USE_CI_ENV_DEFAULTS: "1",
          ...env,
        },
      },
    );

    expect(result.status, result.stderr).toBe(0);

    return result.stdout;
  }

  it("by default", () => {
    expect(launchedAnswer({})).toBe("1");
  });

  it("unless the caller chose otherwise", () => {
    expect(launchedAnswer({ ASYM_E2E_REQUIRE_HERMETIC_SUPABASE: "0" })).toBe(
      "0",
    );
  });
});

describe("setup-mission-control-cloud", () => {
  it("adds Mission Control Cloud Agent defaults without overwriting real secrets or explicit auth bypass choices", () => {
    const result = applyMissionControlCloudEnvDefaults(
      [
        "NEXT_PUBLIC_SUPABASE_URL=https://real-project.supabase.co",
        "NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key",
        "E2E_AUTH_BYPASS=false",
      ].join("\n"),
    );

    expect(result.content).toContain(
      "NEXT_PUBLIC_SUPABASE_URL=https://real-project.supabase.co",
    );
    expect(result.content).toContain(
      "NEXT_PUBLIC_SUPABASE_ANON_KEY=example-anon-key",
    );
    expect(result.content).toContain("E2E_AUTH_BYPASS=false");
    expect(result.content).toContain(
      "E2E_AUTH_TENANT_ID=00000000-0000-0000-0000-000000000001",
    );
    expect(result.content).toContain(
      "PAYLOAD_SECRET=cloud-agent-mission-control-placeholder",
    );
    expect(result.preservedKeys).toContain("NEXT_PUBLIC_SUPABASE_URL");
    expect(result.preservedKeys).toContain("E2E_AUTH_BYPASS");
    expect(result.changedKeys).toContain("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  });

  it("can force auth bypass only when explicitly requested", () => {
    const result = applyMissionControlCloudEnvDefaults(
      "E2E_AUTH_BYPASS=false\n",
      undefined,
      { forceBypass: true },
    );

    expect(result.content).toContain("E2E_AUTH_BYPASS=true");
    expect(result.content).toContain(
      "E2E_AUTH_TENANT_ID=00000000-0000-0000-0000-000000000001",
    );
    expect(result.changedKeys).toContain("E2E_AUTH_BYPASS");
  });

  it("keeps an E2E_AUTH_TENANT_ID the caller set (AL-2676)", () => {
    const result = applyMissionControlCloudEnvDefaults(
      "E2E_AUTH_TENANT_ID=6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a\n",
    );

    expect(result.content).toContain(
      "E2E_AUTH_TENANT_ID=6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a",
    );
    expect(result.content).not.toContain(
      "E2E_AUTH_TENANT_ID=00000000-0000-0000-0000-000000000001",
    );
    expect(result.preservedKeys).toContain("E2E_AUTH_TENANT_ID");
  });
});

describe("run-with-ci-env options for one browser step (AL-2680)", () => {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");

  function runWrapper(
    options: string[],
    script: string,
    env: Record<string, string> = {},
  ) {
    return spawnSync(
      process.execPath,
      [
        "scripts/run-with-ci-env.mjs",
        ...options,
        "--",
        process.execPath,
        "-e",
        script,
      ],
      {
        cwd: repoRoot,
        encoding: "utf-8",
        env: {
          PATH: process.env.PATH ?? "",
          ASYM_USE_CI_ENV_DEFAULTS: "1",
          ...env,
        },
      },
    );
  }

  function startStandIn(): number {
    const started = spawnSync(
      "bash",
      ["-c", "setsid sleep 300 >/dev/null 2>&1 < /dev/null & echo $!"],
      { encoding: "utf-8" },
    );

    return Number(started.stdout.trim());
  }

  function alive(pid: number): boolean {
    try {
      process.kill(pid, 0);

      return true;
    } catch {
      return false;
    }
  }

  function waitGone(pid: number): boolean {
    const deadline = Date.now() + 10_000;

    while (alive(pid) && Date.now() < deadline) {
      spawnSync("sleep", ["0.05"]);
    }

    return !alive(pid);
  }

  it.skipIf(process.platform === "win32")(
    "stops this job's donor and missionary servers before the command, keeps their logs, and keeps Playwright from starting the donor again",
    async () => {
      const runnerTemp = await createTempDir("web-studio-step");
      const pids = { donor: startStandIn(), missionary: startStandIn() };

      try {
        for (const [app, pid] of Object.entries(pids)) {
          expect(alive(pid), app).toBe(true);
          await writeFile(path.join(runnerTemp, `${app}-dev.pid`), `${pid}\n`);
          await writeFile(path.join(runnerTemp, `${app}-dev.log`), `${app}\n`);
        }

        const result = runWrapper(
          ["--stop-e2e-apps=donor,missionary"],
          "process.stdout.write('INCLUDE_DONOR=' + process.env.PLAYWRIGHT_INCLUDE_DONOR)",
          { RUNNER_TEMP: runnerTemp },
        );

        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain("INCLUDE_DONOR=0");
        expect(
          result.stdout.indexOf("Stopped the donor dev server"),
        ).toBeLessThan(result.stdout.indexOf("INCLUDE_DONOR=0"));
        expect(result.stdout).toContain("Stopped the missionary dev server");

        for (const [app, pid] of Object.entries(pids)) {
          expect(waitGone(pid), app).toBe(true);
          expect(existsSync(path.join(runnerTemp, `${app}-dev.pid`))).toBe(
            false,
          );
          expect(
            readFileSync(path.join(runnerTemp, `${app}-dev.log`), "utf-8"),
          ).toBe(`${app}\n`);
        }
      } finally {
        for (const pid of Object.values(pids)) {
          if (alive(pid)) {
            process.kill(-pid, "SIGKILL");
          }
        }
      }
    },
    60_000,
  );

  it("names a server that was not started and runs the command", async () => {
    const runnerTemp = await createTempDir("web-studio-step-none");

    const result = runWrapper(
      ["--stop-e2e-apps=missionary"],
      "process.stdout.write('RAN')",
      { RUNNER_TEMP: runnerTemp },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("No missionary dev server of this job");
    expect(result.stdout).toContain("RAN");
  });

  it("stops nothing outside a CI job, where a pid file could name another clone's server", () => {
    const result = runWrapper(
      ["--stop-e2e-apps=donor"],
      "process.stdout.write('INCLUDE_DONOR=' + process.env.PLAYWRIGHT_INCLUDE_DONOR)",
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("RUNNER_TEMP is not set");
    expect(result.stdout).not.toContain("Stopped the donor dev server");
    expect(result.stdout).toContain("INCLUDE_DONOR=0");
  });

  it("refuses an app it does not know, and runs nothing", () => {
    const result = runWrapper(
      ["--stop-e2e-apps=donor,postgres"],
      "process.stdout.write('RAN')",
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Unknown app "postgres"');
    expect(result.stdout).not.toContain("RAN");
  });

  it("refuses an option it does not know, and runs nothing", () => {
    const result = runWrapper(["--memory"], "process.stdout.write('RAN')");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Unknown option "--memory"');
    expect(result.stdout).not.toContain("RAN");
  });

  it.skipIf(process.platform !== "linux")(
    "prints the machine's memory and its five largest processes before the command and after it, and keeps the command's exit status",
    () => {
      const result = runWrapper(
        ["--memory-report"],
        "process.stdout.write('COMMAND RAN\\n'); process.exit(3)",
      );

      expect(result.status).toBe(3);
      const out = z.string().parse(result.stdout);
      const before = out.search(/^==> Memory before the command$/mu);
      const ran = out.search(/^COMMAND RAN$/mu);
      const after = out.search(/^==> Memory after the command$/mu);
      expect(before).toBeGreaterThanOrEqual(0);
      expect(ran).toBeGreaterThan(before);
      expect(after).toBeGreaterThan(ran);

      for (const report of [out.slice(before, ran), out.slice(after)]) {
        expect(report).toMatch(/^Mem:/m);
        const lines = report.split("\n");
        const header = lines.findIndex((line) => /^\s*PID\s+RSS\b/.test(line));
        expect(header, report).toBeGreaterThan(0);

        const processes = lines
          .slice(header + 1)
          .filter((line) => /^\s*\d+\s+\d+\s/.test(line));

        expect(processes).toHaveLength(5);

        const rss = processes.map((line) =>
          Number(line.trim().split(/\s+/)[1]),
        );

        expect(rss).toEqual([...rss].sort((a, b) => b - a));
      }
    },
  );

  it("adds nothing to a command that asks for neither", () => {
    const result = runWrapper(
      [],
      "process.stdout.write(String(process.env.PLAYWRIGHT_INCLUDE_DONOR))",
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("undefined");
  });
});
