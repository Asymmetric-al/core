import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  failedAppsRecordPath,
  findStaleNextLockFiles,
  getAppBuildStep,
  getDebugPrerenderStep,
  getProcessListCommand,
  getRequestedApps,
  getSharedPackageBuildSteps,
  getSleepCommand,
  planDebugPrerender,
  resolveTurboBin,
} from "../../../scripts/verify/ci-build.mjs";

const buildStepSchema = z.object({
  label: z.string(),
  command: z.string(),
  args: z.array(z.string()),
  env: z.record(z.string(), z.string()).optional(),
});

const turboDryRunSchema = z.object({
  tasks: z.array(
    z.object({
      taskId: z.string(),
      inputs: z.record(z.string(), z.string()),
      resolvedTaskDefinition: z.object({
        env: z.array(z.string()),
        outputs: z.array(z.string()),
      }),
    }),
  ),
});

const packageJsonSchema = z.object({
  scripts: z.record(z.string(), z.string()),
});

describe("ci-build command planning", () => {
  it.each(["linux", "win32"] as const)(
    "captures a product app's production bundle in its own build on %s",
    (platform) => {
      const apps = getRequestedApps(["--app", "donor", "--analyze"]);
      expect(
        getAppBuildStep(apps[0], { platform, strict: true, analyze: true }),
      ).toMatchObject({
        command: "bun",
        args: ["run", "--cwd", "apps/donor", "build", "--analyze"],
        env: { CORE_EVE_BUILD_MODE: "artifacts" },
      });
      expect(
        z
          .array(buildStepSchema)
          .parse(getSharedPackageBuildSteps({ platform, apps }))
          .flatMap((s) => s.args),
      ).not.toContain("--analyze");
    },
  );

  it("rejects bundle analysis for the webpack console before building", () => {
    expect(() =>
      getRequestedApps(["--analyze", "--app", "factory-console"]),
    ).toThrow(/Turbopack/);
  });

  it("hashes the build inputs and keeps saved analyzer reports out of each product app's Turbo cache", () => {
    const apps = getRequestedApps();

    const output = execFileSync(
      resolveTurboBin(),
      [
        "run",
        "build",
        "--only",
        "--dry=json",
        "--filter=@asym/api",
        ...apps.map((app) => `--filter=${app.filter}`),
      ],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] },
    );

    const { tasks } = turboDryRunSchema.parse(JSON.parse(output));
    const api = tasks.find(({ taskId }) => taskId === "@asym/api#build");
    assert.isDefined(api);

    const sharedInputs = [
      "../../.bun-version",
      "../../.node-version",
      "../../package.json",
      "../../tooling/quality/typecheck.mts",
      "../../scripts/lib/invoked-directly.mjs",
      "../../scripts/repair-workspace-links.mjs",
      "../../scripts/run-with-ci-env.mjs",
      "../../scripts/verify/ci-build.mjs",
      "../../scripts/verify/ci-build-policy.mjs",
      ...readdirSync("vendor/react-pdf-packages")
        .filter((name) => name.endsWith(".tgz"))
        .map((name) => `../../vendor/react-pdf-packages/${name}`),
    ];

    expect(Object.keys(api.inputs)).toEqual(
      expect.arrayContaining(sharedInputs),
    );
    expect(api.resolvedTaskDefinition.env).not.toContain("GITHUB_SHA");

    for (const app of apps) {
      const task = tasks.find(({ taskId }) => taskId === `${app.filter}#build`);
      assert.isDefined(task);

      expect(task.resolvedTaskDefinition.env, app.id).toEqual(
        expect.arrayContaining([
          "EXPOSE_TESTING_API",
          "VERCEL_GIT_COMMIT_SHA",
          "GIT_SHA",
          "GITHUB_SHA",
          ...(app.id === "donor" ? ["CMS_BASE_URL"] : []),
        ]),
      );
      expect(Object.keys(task.inputs), app.id).toEqual(
        expect.arrayContaining([
          ...sharedInputs,
          "../../scripts/sentry/next-config.mjs",
          "../../scripts/resolve-monorepo-root.mjs",
          ...(app.id === "missionary"
            ? []
            : ["../../scripts/copy-maplibre-worker-assets.mjs"]),
          ...(app.id === "donor"
            ? ["../../scripts/cms/public-media-remote-pattern.mjs"]
            : []),
        ]),
      );
      expect(task.resolvedTaskDefinition.outputs, app.id).toEqual(
        expect.arrayContaining([".next/**", "!.next/diagnostics/analyze/**"]),
      );
    }
  });

  it("marks web dependency and app builds as Eve artifacts only", () => {
    const app = {
      id: "admin",
      filter: "@asym/admin",
      cwd: "apps/admin",
      nextDir: "apps/admin/.next",
    };

    for (const platform of ["linux", "win32"] as const) {
      for (const strict of [false, true]) {
        const steps = [
          ...getSharedPackageBuildSteps({ platform, strict, apps: [app] }),
          getAppBuildStep(app, { platform, strict }),
        ];

        for (const step of steps) {
          expect(step.env).toEqual({ CORE_EVE_BUILD_MODE: "artifacts" });
        }
      }
    }
  });

  it("keeps the workspace-link repair wired into CI and postinstall", () => {
    // CI correctness depends on these two call sites, but neither is reachable
    // from a unit test - only the repair script's own tests exercise the logic.
    // Without this contract, deleting either call passes the whole suite.
    const ciBuildSource = readFileSync(
      path.resolve("scripts/verify/ci-build.mjs"),
      "utf-8",
    );

    const packageJson = packageJsonSchema.parse(
      JSON.parse(readFileSync(path.resolve("package.json"), "utf-8")),
    );

    expect(ciBuildSource).toContain("repairWorkspaceLinks(REPO_ROOT)");
    // Once at entry, and again inside the per-app loop: a turbo cache hit
    // during an earlier app's build can re-hollow a junction mid-pipeline.
    expect(
      ciBuildSource.split("repairAndLogWorkspaceLinks()").length - 1,
    ).toBeGreaterThanOrEqual(2);
    expect(packageJson.scripts.postinstall).toContain(
      "node scripts/repair-workspace-links.mjs",
    );
  });

  it("routes app package build scripts through ci-build link repair", () => {
    const packageJson = packageJsonSchema.parse(
      JSON.parse(readFileSync(path.resolve("package.json"), "utf-8")),
    );

    expect(packageJson.scripts["build:strict"]).toBe(
      "node scripts/verify/ci-build.mjs --strict",
    );
    expect(packageJson.scripts["build:admin"]).toBe(
      "node scripts/verify/ci-build.mjs --app admin",
    );
    // The `:strict` variants must forward `--strict` so ci-build skips the CI
    // env defaults; without it they are indistinguishable from the plain
    // scripts and the distinction is silently lost.
    expect(packageJson.scripts["build:admin:strict"]).toBe(
      "node scripts/verify/ci-build.mjs --app admin --strict",
    );
    expect(packageJson.scripts["build:donor"]).toBe(
      "node scripts/verify/ci-build.mjs --app donor",
    );
    expect(packageJson.scripts["build:donor:strict"]).toBe(
      "node scripts/verify/ci-build.mjs --app donor --strict",
    );
    expect(packageJson.scripts["build:missionary"]).toBe(
      "node scripts/verify/ci-build.mjs --app missionary",
    );
    expect(packageJson.scripts["build:missionary:strict"]).toBe(
      "node scripts/verify/ci-build.mjs --app missionary --strict",
    );
    expect(packageJson.scripts["build:factory-console"]).toBe(
      "node scripts/verify/ci-build.mjs --app factory-console",
    );
    expect(packageJson.scripts["build:factory-console:strict"]).toBe(
      "node scripts/verify/ci-build.mjs --app factory-console --strict",
    );
  });

  it("uses the first available Windows Turbo binary candidate", () => {
    // resolveTurboBin builds paths with the OS-native separator, so on Windows
    // `result` and the mocked candidates use "\\". Normalize to forward slashes
    // so the candidate lookup and the assertion are path-separator agnostic and
    // pass on both Windows and the Linux CI runner.
    const existingPaths = new Set([
      "/repo/node_modules/.bin/turbo.cmd",
      "/repo/node_modules/.bin/turbo",
    ]);

    const result = resolveTurboBin({
      platform: "win32",
      exists: (candidate) =>
        existingPaths.has(
          String(candidate)
            .replaceAll("\\", "/")
            .replace(/^.*node_modules/, "/repo/node_modules"),
        ),
    });

    expect(result.replaceAll("\\", "/")).toMatch(
      /node_modules\/\.bin\/turbo\.cmd$/,
    );
  });

  it("builds shared packages without Turbo on Windows", () => {
    const steps = z.array(buildStepSchema).parse(
      getSharedPackageBuildSteps({
        platform: "win32",
        turboBin: "node_modules/.bin/turbo.cmd",
      }),
    );

    expect(steps).toContainEqual({
      label: "api",
      env: { CORE_EVE_BUILD_MODE: "artifacts" },
      command: "node",
      args: [
        "scripts/run-with-ci-env.mjs",
        "--",
        "bun",
        "run",
        "--cwd",
        "packages/api",
        "build",
      ],
    });
    const uiStep = steps.find((step) => step.label === "ui");
    expect(uiStep?.args).toContain("packages/ui");
    expect(steps.flatMap((step) => step.args)).not.toContain(
      "node_modules/.bin/turbo.cmd",
    );
  });

  it("keeps the Turbo shared-package build on non-Windows platforms", () => {
    expect(
      getSharedPackageBuildSteps({
        platform: "linux",
        turboBin: "node_modules/.bin/turbo",
      }),
    ).toEqual([
      {
        label: "shared packages",
        env: { CORE_EVE_BUILD_MODE: "artifacts" },
        command: "node",
        args: [
          "scripts/run-with-ci-env.mjs",
          "--",
          "node_modules/.bin/turbo",
          "run",
          "build",
          "--filter=@asym/admin^...",
          "--filter=@asym/donor^...",
          "--filter=@asym/missionary-app^...",
          "--concurrency=1",
        ],
      },
    ]);
  });

  it("keeps strict builds off CI env defaults while using ci-build repair", () => {
    expect(
      getSharedPackageBuildSteps({
        platform: "linux",
        strict: true,
        turboBin: "node_modules/.bin/turbo",
      }),
    ).toEqual([
      {
        label: "shared packages",
        env: { CORE_EVE_BUILD_MODE: "artifacts" },
        command: "node_modules/.bin/turbo",
        args: [
          "run",
          "build",
          "--filter=@asym/admin^...",
          "--filter=@asym/donor^...",
          "--filter=@asym/missionary-app^...",
          "--concurrency=1",
        ],
      },
    ]);
  });

  it("runs app builds directly through Bun on Windows", () => {
    expect(
      getAppBuildStep(
        {
          id: "admin",
          filter: "@asym/admin",
          cwd: "apps/admin",
          nextDir: "apps/admin/.next",
        },
        { platform: "win32", turboBin: "node_modules/.bin/turbo.cmd" },
      ),
    ).toEqual({
      label: "admin",
      command: "node",
      env: { CORE_EVE_BUILD_MODE: "artifacts" },
      args: [
        "scripts/run-with-ci-env.mjs",
        "--",
        "bun",
        "run",
        "--cwd",
        "apps/admin",
        "build",
      ],
    });
  });

  it("selects one app when --app is provided", () => {
    const apps = [
      {
        id: "admin",
        filter: "@asym/admin",
        cwd: "apps/admin",
        nextDir: "apps/admin/.next",
      },
      {
        id: "donor",
        filter: "@asym/donor",
        cwd: "apps/donor",
        nextDir: "apps/donor/.next",
      },
    ];

    expect(getRequestedApps(["--app", "admin"], apps)).toEqual([apps[0]]);
    expect(getRequestedApps([], apps)).toEqual(apps);
  });

  it("builds the operator Console only on request, never in the product build", () => {
    const productApps = getRequestedApps([]);
    expect(productApps.map((app: { id: string }) => app.id)).toEqual([
      "admin",
      "donor",
      "missionary",
    ]);
    const [console] = getRequestedApps(["--app", "factory-console"]);
    assert.isDefined(console);
    expect(console).toEqual({
      id: "factory-console",
      filter: "@asym/factory-console",
      cwd: "apps/factory-console",
      nextDir: "apps/factory-console/.next",
      defaultBuild: false,
    });

    const entry = getSharedPackageBuildSteps({
      platform: "linux",
      strict: true,
      turboBin: "node_modules/.bin/turbo",
      apps: [console],
    })[0];

    assert.isDefined(entry);
    expect(entry.args).toEqual([
      "run",
      "build",
      "--filter=@asym/factory-console^...",
      "--concurrency=1",
    ]);
    expect(
      getAppBuildStep(console, {
        platform: "linux",
        strict: true,
        turboBin: "node_modules/.bin/turbo",
      }).args,
    ).toEqual([
      "run",
      "build",
      "--filter=@asym/factory-console",
      "--concurrency=1",
    ]);
  });

  it("rejects unknown app ids", () => {
    expect(() =>
      getRequestedApps(
        ["--app", "unknown"],
        [
          {
            id: "admin",
            filter: "@asym/admin",
            cwd: "apps/admin",
            nextDir: "apps/admin/.next",
          },
        ],
      ),
    ).toThrow('Unknown app "unknown". Expected one of: admin.');
  });

  it("uses native Windows process and sleep commands for lock coordination", () => {
    expect(getProcessListCommand("win32")).toEqual({
      command: "powershell",
      args: [
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object -ExpandProperty CommandLine",
      ],
    });

    expect(getSleepCommand(0.1, "win32")).toEqual({
      command: "powershell",
      args: ["-NoProfile", "-Command", "Start-Sleep -Seconds 1"],
    });
  });
});

describe("Next lock clean-up", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("finds build locks but never a dev server's lock under .next/dev", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ci-build-locks-"));
    roots.push(root);

    for (const file of [
      "apps/donor/.next/lock",
      "apps/donor/.next/dev/lock",
      "apps/donor/.next/dev/cache/turbopack/lock",
      "apps/admin/.next/cache/build/lock",
    ]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), "");
    }

    const found = z
      .array(z.string())
      .parse(findStaleNextLockFiles(root))
      .map((file) => path.relative(root, file).split(path.sep).join("/"))
      .sort();

    expect(found).toEqual([
      "apps/admin/.next/cache/build/lock",
      "apps/donor/.next/lock",
    ]);
  });
});

describe("prerender diagnostics after a failed CI build", () => {
  const donor = getRequestedApps(["--app", "donor"])[0];
  assert.isDefined(donor);

  const github = {
    GITHUB_ACTIONS: "true",
    RUNNER_TEMP: "/runner/tmp",
  };

  it("rebuilds an app with --debug-prerender through the CI env wrapper", () => {
    expect(getDebugPrerenderStep(donor)).toEqual({
      label: "donor (debug prerender)",
      command: "node",
      args: [
        "scripts/run-with-ci-env.mjs",
        "--",
        "bun",
        "run",
        "--cwd",
        "apps/donor",
        "build",
        "--",
        "--debug-prerender",
      ],
      env: { CORE_EVE_BUILD_MODE: "artifacts" },
    });
  });

  it("records a failed app only in GitHub Actions outside Vercel", () => {
    expect(failedAppsRecordPath(github)).toBe(
      path.join("/runner/tmp", "ci-build-failed-apps"),
    );

    for (const env of [
      {},
      { RUNNER_TEMP: "/runner/tmp" },
      { ...github, VERCEL: "1" },
      { GITHUB_ACTIONS: "true" },
    ]) {
      expect(failedAppsRecordPath(env)).toBeNull();
    }
  });

  it("plans debug rebuilds only for recorded, known apps", () => {
    const read = () => "donor\nnot-an-app\ndonor\n";
    expect(planDebugPrerender({ env: github, read })).toEqual({
      steps: [getDebugPrerenderStep(donor)],
      reason: "rebuilding donor with --debug-prerender",
    });
  });

  it("refuses on Vercel or outside GitHub Actions, and explains an empty record", () => {
    const read = () => "donor\n";
    expect(
      planDebugPrerender({ env: { ...github, VERCEL: "1" }, read }).steps,
    ).toEqual([]);
    expect(planDebugPrerender({ env: {}, read }).steps).toEqual([]);

    const none = planDebugPrerender({
      env: github,
      read: () => {
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
    });

    expect(none.steps).toEqual([]);
    expect(none.reason).toMatch(/no app build failed/);
  });

  it("never adds the flag to the normal app build", () => {
    for (const platform of ["linux", "win32"] as const) {
      for (const strict of [false, true]) {
        expect(
          buildStepSchema
            .parse(getAppBuildStep(donor, { platform, strict }))
            .args.join(" "),
        ).not.toContain("debug-prerender");
      }
    }
  });
});

describe("the build command a release runs on Vercel never ends on PUBLIC_RELEASES_ENABLED, so a release cannot stop half way on it after the database job (PR 3028 review B1, note 13)", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const vercelDonorBuild = (value: string) => {
    const noTools = mkdtempSync(path.join(os.tmpdir(), "ci-build-no-tools-"));
    roots.push(noTools);

    const result = spawnSync(
      process.execPath,
      ["scripts/verify/ci-build.mjs", "--app", "donor"],
      {
        encoding: "utf-8",
        env: {
          ...process.env,
          VERCEL: "1",
          VERCEL_ENV: "production",
          VERCEL_TARGET_ENV: "production",
          SKIP_ENV_VALIDATION: "1",
          PUBLIC_RELEASES_ENABLED: value,
          PATH: noTools,
        },
      },
    );

    return `${result.stdout}${result.stderr}`;
  };

  it.skipIf(process.platform === "win32").each(["", "yes", "True", "true"])(
    "%j goes on to the first step of `bun run build:donor`, and nothing names the variable or its value",
    (value) => {
      const out = vercelDonorBuild(value);
      expect(out).toContain("==> CI build: shared packages");
      expect(out).not.toContain("PUBLIC_RELEASES_ENABLED");
    },
  );
});
