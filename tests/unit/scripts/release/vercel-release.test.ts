import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, expect, it, vi } from "vitest";

import {
  PRODUCTION_HOSTS,
  assertStagingEnabled,
  checkDeploymentHealth,
  deployRelease,
  runCli,
  selectReleaseApps,
  stageDeployment,
} from "../../../../scripts/release/vercel-release.mjs";
import {
  PROBE_FIXTURE_PATH,
  PROJECT_REF as ref,
  RELEASE_SHA as sha,
  fakeHealth,
  fakeVercel,
  forbidNetwork,
  healthy,
  noSleep,
  oneRoute,
  silent,
} from "./support/vercel-release-fixtures";

forbidNetwork();

const NO_NETWORK_PRELOAD =
  "data:text/javascript,globalThis.fetch=()=>{throw new Error('network disabled in unit test')}";

describe("release job: Vercel steps", () => {
  it("refuses to deploy while production domains are assigned on deploy", async () => {
    const { call } = fakeVercel({ autoAssign: true });
    await expect(assertStagingEnabled({ call, app: "admin" })).rejects.toThrow(
      /before its health check.*docs\/ops\/release-job\.md, step 3/,
    );
  });

  it("stages a production-target build of the exact SHA on the production branch", async () => {
    const { call, calls } = fakeVercel();

    const staged = await stageDeployment({
      call,
      app: "donor",
      sha,
      sleep: noSleep,
    });

    expect(staged).toMatchObject({ app: "donor", id: "dpl_1" });
    const create = calls.find((c) => c.method === "POST")!;
    expect(create.body).toMatchObject({
      target: "production",
      gitSource: { ref: "production", sha },
      build: { env: { CORE_RELEASE_FORCE_BUILD_SHA: sha } },
    });
    expect(calls.some((c) => c.path.includes("/promote/"))).toBe(false);
  });

  it("stops when a staged build fails, and promotes nothing", async () => {
    const { call, calls } = fakeVercel({ finalState: "ERROR" });
    await expect(
      deployRelease({
        apps: ["admin", "donor"],
        sha,
        projectRef: ref,
        env: {},
        call,
        request: fakeHealth({ "*": healthy() }),
        sleep: noSleep,
        log: silent,
      }),
    ).rejects.toThrow(/ended ERROR/);
    expect(calls.some((c) => c.path.includes("/promote/"))).toBe(false);
  });

  it("does not promote any app when one staged deployment's database is behind its build, though every route probe passes (836 a, B4-P1-3d)", async () => {
    const { call, calls } = fakeVercel();

    const health = fakeHealth({
      "admin-1.vercel.app": healthy({
        release: { commit: sha, deploymentId: "dpl_1" },
      }),
      "missionary-3.vercel.app": healthy({
        release: { commit: sha, deploymentId: "dpl_3" },
      }),
      "donor-2.vercel.app": {
        status: 503,
        body: {
          status: "behind",
          migrations: { supabase: { state: "behind" } },
        },
      },
    });

    const request = vi.fn(async (input: URL | string) =>
      new URL(String(input)).pathname === PROBE_FIXTURE_PATH
        ? new Response(null, { status: 401 })
        : await health(input),
    );

    const outcome = await deployRelease({
      apps: ["admin", "donor", "missionary"],
      sha,
      projectRef: ref,
      env: {},
      call,
      request: request as unknown as typeof fetch,
      routes: oneRoute,
      sleep: noSleep,
      log: silent,
    }).then(
      () => null,
      (error: unknown) => error,
    );

    expect(calls.filter((c) => c.path.includes("/promote/"))).toHaveLength(0);
    expect(request.mock.calls.map(([input]) => String(input))).toContainEqual(
      `https://admin-1.vercel.app${PROBE_FIXTURE_PATH}`,
    );
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toMatch(/behind this build/);
  });

  it("promotes every staged deployment only after all pass, then confirms each production domain", async () => {
    const { call, calls } = fakeVercel();

    const request = fakeHealth({
      "admin-1.vercel.app": healthy({
        release: { commit: sha, deploymentId: "dpl_1" },
      }),
      "missionary-2.vercel.app": healthy({
        release: { commit: sha, deploymentId: "dpl_2" },
      }),
      [PRODUCTION_HOSTS.admin]: healthy({
        release: { commit: sha, deploymentId: "dpl_1" },
      }),
      [PRODUCTION_HOSTS.missionary]: healthy({
        release: { commit: sha, deploymentId: "dpl_2" },
      }),
    });

    const staged = await deployRelease({
      apps: ["admin", "missionary"],
      sha,
      projectRef: ref,
      env: { VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET: "bypass" },
      call,
      request,
      sleep: noSleep,
      log: silent,
    });

    expect(staged.map((s) => s.id)).toEqual(["dpl_1", "dpl_2"]);

    const order = calls.map((c) =>
      c.path.includes("/promote/")
        ? "promote"
        : c.method === "POST"
          ? "stage"
          : "read",
    );

    expect(order.lastIndexOf("stage")).toBeLessThan(order.indexOf("promote"));
    expect(calls.filter((c) => c.path.includes("/promote/"))).toHaveLength(2);

    const hosts = request.mock.calls.map(
      ([input]) => new URL(String(input)).host,
    );

    expect(hosts).toContain(PRODUCTION_HOSTS.admin);
    expect(hosts).toContain(PRODUCTION_HOSTS.missionary);

    const adminCheck = request.mock.calls.find(([input]) =>
      String(input).includes("admin-1.vercel.app"),
    )!;

    expect((adminCheck[1] as RequestInit).headers).toEqual({
      "x-vercel-protection-bypass": "bypass",
    });

    // Council round 2, A6f: the route gives its detail only to the bypass
    // header, so the production domain's check sends it too.
    const liveCheck = request.mock.calls.find(([input]) =>
      String(input).includes(PRODUCTION_HOSTS.admin),
    )!;

    expect((liveCheck[1] as RequestInit).headers).toEqual({
      "x-vercel-protection-bypass": "bypass",
    });
  });

  it("stops, and does not promote, when a health route answers without its detail", async () => {
    await expect(
      checkDeploymentHealth({
        url: "https://x.vercel.app",
        bypassSecret: "bypass",
        sha,
        projectRef: ref,
        request: fakeHealth({ "*": { status: 200, body: { status: "ok" } } }),
        sleep: noSleep,
        attempts: 1,
      }),
    ).rejects.toThrow(/without its detail.*not promoted/);
  });

  // Council round 2, A6g: nothing called the single-app steps.
  it.each(["stage", "promote", "verify-live", "anything"])(
    "offers no %s step",
    async (step) => {
      await expect(
        runCli([step, "--app", "admin"], { VERCEL_TOKEN: "token-fixture" }),
      ).rejects.toThrow(
        "Usage: vercel-release.mjs plan|preflight|deploy|check|probe|register-jobs",
      );
    },
  );

  it("rejects a staged deployment that reads another Supabase project or another commit", async () => {
    await expect(
      checkDeploymentHealth({
        url: "https://x.vercel.app",
        sha,
        projectRef: ref,
        request: fakeHealth({
          "*": healthy({
            database: { supabaseProjectRef: "btewedpsxwsjczvmegby" },
          }),
        }),
        sleep: noSleep,
      }),
    ).rejects.toThrow(/reads Supabase project btewedpsxwsjczvmegby/);
    await expect(
      checkDeploymentHealth({
        url: "https://x.vercel.app",
        sha,
        projectRef: ref,
        request: fakeHealth({
          "*": healthy({ release: { commit: "b".repeat(40) } }),
        }),
        sleep: noSleep,
      }),
    ).rejects.toThrow(/different commit/);
  });

  it("retries a cold or erroring health route, then gives up without promoting", async () => {
    const request = fakeHealth({
      "*": {
        status: 503,
        body: { status: "error", error: { code: "PGRST202" } },
      },
    });

    await expect(
      checkDeploymentHealth({
        url: "https://x.vercel.app",
        sha,
        projectRef: ref,
        request,
        sleep: noSleep,
        attempts: 3,
      }),
    ).rejects.toThrow(/PGRST202/);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("builds only the apps whose files changed since the commit each serves", () => {
    const live = "b".repeat(40);

    const plan = selectReleaseApps({
      liveCommits: { admin: live, donor: live, missionary: null },
      listChangedFiles: () => [
        "apps/admin/app/page.tsx",
        "docs/ops/release-job.md",
      ],
    });

    expect(plan.map((item) => [item.app, item.build])).toEqual([
      ["admin", true],
      ["donor", false],
      ["missionary", true],
    ]);
  });

  it("builds all three apps when buildAll is true regardless of live commits", () => {
    const live = "b".repeat(40);

    const cases: {
      name: string;
      liveCommits: Record<string, string | null | undefined>;
      listChangedFiles: (commit: string) => string[];
    }[] = [
      {
        name: "live commits equal to the release commit",
        liveCommits: { admin: sha, donor: sha, missionary: sha },
        listChangedFiles: () => [],
      },
      {
        name: "live commits behind with no app-affecting changes",
        liveCommits: { admin: live, donor: live, missionary: live },
        listChangedFiles: () => ["docs/ops/release-job.md"],
      },
      {
        name: "unknown live commits",
        liveCommits: { admin: null, donor: undefined, missionary: "unknown" },
        listChangedFiles: () => [],
      },
    ];

    for (const testCase of cases) {
      const plan = selectReleaseApps({
        liveCommits: testCase.liveCommits,
        listChangedFiles: testCase.listChangedFiles,
        buildAll: true,
      });

      expect(plan, testCase.name).toEqual([
        {
          app: "admin",
          build: true,
          reason: "release input requested all apps",
        },
        {
          app: "donor",
          build: true,
          reason: "release input requested all apps",
        },
        {
          app: "missionary",
          build: true,
          reason: "release input requested all apps",
        },
      ]);
    }
  });

  it("keeps byte-for-byte existing selectReleaseApps results when buildAll is omitted or false", () => {
    const live = "b".repeat(40);

    const args = {
      liveCommits: { admin: sha, donor: live, missionary: null },
      listChangedFiles: (commit: string) =>
        commit === sha ? [] : ["docs/ops/release-job.md"],
    };

    const withoutFlag = selectReleaseApps(args);
    const withFalse = selectReleaseApps({ ...args, buildAll: false });
    expect(withoutFlag).toEqual([
      { app: "admin", build: false, reason: "already serving this commit" },
      {
        app: "donor",
        build: false,
        reason: "changed files do not affect this Vercel app",
      },
      { app: "missionary", build: true, reason: "live commit unknown" },
    ]);
    expect(withFalse).toEqual(withoutFlag);
  });

  it("plan CLI reads RELEASE_APPS_MODE=all and writes all three apps to GITHUB_OUTPUT without reading live commits", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "vercel-release-plan-"));

    try {
      const outputFile = path.join(dir, "github-output");
      const logs: string[] = [];

      const request = vi.fn(async () => ({
        status: 200,
        json: async () => ({ observability: { release: { commit: sha } } }),
      }));

      await runCli(
        ["plan"],
        {
          RELEASE_SHA: sha,
          RELEASE_APPS_MODE: "all",
          GITHUB_OUTPUT: outputFile,
        },
        (line: string) => {
          logs.push(line);
        },
        {
          request: request as unknown as typeof fetch,
          listChangedFiles: () => [],
        },
      );
      expect(request).not.toHaveBeenCalled();
      expect(readFileSync(outputFile, "utf-8")).toBe(
        "apps=admin,donor,missionary\n",
      );
      expect(logs).toEqual([
        "admin: build - release input requested all apps",
        "donor: build - release input requested all apps",
        "missionary: build - release input requested all apps",
      ]);

      const subOut = path.join(dir, "sub-output");

      const result = spawnSync(
        process.execPath,
        [
          "--import",
          NO_NETWORK_PRELOAD,
          path.resolve("scripts/release/vercel-release.mjs"),
          "plan",
        ],
        {
          encoding: "utf-8",
          env: {
            ...process.env,
            RELEASE_SHA: sha,
            RELEASE_APPS_MODE: "all",
            GITHUB_OUTPUT: subOut,
          },
        },
      );

      expect(result.status).toBe(0);
      expect(readFileSync(subOut, "utf-8")).toBe(
        "apps=admin,donor,missionary\n",
      );
      expect(result.stdout).toContain(
        "admin: build - release input requested all apps",
      );
      expect(result.stdout).toContain(
        "donor: build - release input requested all apps",
      );
      expect(result.stdout).toContain(
        "missionary: build - release input requested all apps",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["absent", undefined],
    ["changed", "changed"],
  ])(
    "plan CLI keeps changed-only behaviour when RELEASE_APPS_MODE is %s",
    async (_label, mode) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "vercel-release-plan-"));

      try {
        const live = "b".repeat(40);
        const outputFile = path.join(dir, "github-output");
        const logs: string[] = [];

        const liveByHost: Record<string, string> = {
          [PRODUCTION_HOSTS.admin]: live,
          [PRODUCTION_HOSTS.donor]: sha,
          [PRODUCTION_HOSTS.missionary]: live,
        };

        const request = vi.fn(async (input: URL | string) => {
          const host = new URL(String(input)).host;

          return {
            status: 200,
            json: async () => ({
              observability: { release: { commit: liveByHost[host] } },
            }),
          } as Response;
        });

        const env: Record<string, string> = {
          RELEASE_SHA: sha,
          GITHUB_OUTPUT: outputFile,
        };

        if (mode !== undefined) {
          env.RELEASE_APPS_MODE = mode;
        }

        await runCli(
          ["plan"],
          env,
          (line: string) => {
            logs.push(line);
          },
          {
            request: request as unknown as typeof fetch,
            listChangedFiles: (commit: string) =>
              commit === sha
                ? []
                : ["apps/admin/app/page.tsx", "docs/ops/release-job.md"],
          },
        );
        expect(readFileSync(outputFile, "utf-8")).toBe("apps=admin\n");
        expect(logs).toEqual([
          "admin: build - changed app file: apps/admin/app/page.tsx",
          "donor: skip - already serving this commit",
          "missionary: skip - changed files do not affect this Vercel app",
        ]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.each(["", " ", "ALL", "admin", "everything"])(
    "plan CLI refuses invalid RELEASE_APPS_MODE %j with exit code 1 and writes no output",
    async (badValue) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "vercel-release-bad-"));

      try {
        const outputFile = path.join(dir, "github-output");
        const request = vi.fn();
        await expect(
          runCli(
            ["plan"],
            {
              RELEASE_SHA: sha,
              RELEASE_APPS_MODE: badValue,
              GITHUB_OUTPUT: outputFile,
            },
            silent,
            { request: request as unknown as typeof fetch },
          ),
        ).rejects.toThrow(/RELEASE_APPS_MODE/);
        expect(request).not.toHaveBeenCalled();
        expect(existsSync(outputFile)).toBe(false);

        const result = spawnSync(
          process.execPath,
          [
            "--import",
            NO_NETWORK_PRELOAD,
            path.resolve("scripts/release/vercel-release.mjs"),
            "plan",
          ],
          {
            encoding: "utf-8",
            env: {
              ...process.env,
              RELEASE_SHA: sha,
              RELEASE_APPS_MODE: badValue,
              GITHUB_OUTPUT: outputFile,
            },
          },
        );

        expect(result.status).toBe(1);
        expect(result.stderr).toContain("RELEASE_APPS_MODE");
        expect(existsSync(outputFile)).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("characterises unchanged default selectReleaseApps for non-ancestor commits and shared runtime inputs", () => {
    const live = "b".repeat(40);

    const nonAncestor = selectReleaseApps({
      liveCommits: { admin: live, donor: live, missionary: live },
      listChangedFiles: () => {
        throw new Error("not an ancestor");
      },
    });

    expect(nonAncestor).toEqual([
      { app: "admin", build: true, reason: "live commit is not an ancestor" },
      { app: "donor", build: true, reason: "live commit is not an ancestor" },
      {
        app: "missionary",
        build: true,
        reason: "live commit is not an ancestor",
      },
    ]);

    const sharedInput = selectReleaseApps({
      liveCommits: { admin: live, donor: live, missionary: live },
      listChangedFiles: () => ["packages/api/src/index.ts"],
    });

    expect(sharedInput).toEqual([
      {
        app: "admin",
        build: true,
        reason: "changed shared runtime input: packages/api/src/index.ts",
      },
      {
        app: "donor",
        build: true,
        reason: "changed shared runtime input: packages/api/src/index.ts",
      },
      {
        app: "missionary",
        build: true,
        reason: "changed shared runtime input: packages/api/src/index.ts",
      },
    ]);
  });

  it.each([
    ["omitted", undefined],
    ["empty", ""],
    ["whitespace", "   "],
    ["invalid", "not-a-ref"],
  ])(
    "refuses to deploy when RELEASE_SUPABASE_PROJECT_REF is %s",
    async (_label, badRef) => {
      const { call } = fakeVercel();
      await expect(
        deployRelease({
          apps: ["admin"],
          sha,
          projectRef: badRef,
          env: {},
          call,
          request: fakeHealth({ "*": healthy() }),
          sleep: noSleep,
          log: silent,
        }),
      ).rejects.toThrow(/RELEASE_SUPABASE_PROJECT_REF/);
      expect(call).not.toHaveBeenCalled();

      const env: Record<string, string> = {
        RELEASE_APPS: "admin",
        RELEASE_SHA: sha,
        VERCEL_TOKEN: "token-fixture",
      };

      if (badRef !== undefined) {
        env.RELEASE_SUPABASE_PROJECT_REF = badRef;
      }

      await expect(runCli(["deploy"], env, silent)).rejects.toThrow(
        /RELEASE_SUPABASE_PROJECT_REF/,
      );
    },
  );

  it("distinguishes a non-ancestor live commit from an unreadable git diff, building on both", async () => {
    const ancestorLive = "b".repeat(40);
    const divergedLive = "c".repeat(40);

    const plan = selectReleaseApps({
      liveCommits: {
        admin: ancestorLive,
        donor: divergedLive,
        missionary: ancestorLive,
      },
      isAncestor: (commit: string) => commit === ancestorLive,
      listChangedFiles: () => {
        throw new Error("git diff failed: ENOBUFS");
      },
    });

    expect(plan).toEqual([
      {
        app: "admin",
        build: true,
        reason: "could not read git diff from live commit",
      },
      { app: "donor", build: true, reason: "live commit is not an ancestor" },
      {
        app: "missionary",
        build: true,
        reason: "could not read git diff from live commit",
      },
    ]);

    const dir = mkdtempSync(path.join(os.tmpdir(), "vercel-release-diff-err-"));

    try {
      const outputFile = path.join(dir, "github-output");
      const logs: string[] = [];

      const liveByHost: Record<string, string> = {
        [PRODUCTION_HOSTS.admin]: ancestorLive,
        [PRODUCTION_HOSTS.donor]: divergedLive,
        [PRODUCTION_HOSTS.missionary]: ancestorLive,
      };

      const request = vi.fn(async (input: URL | string) => {
        const host = new URL(String(input)).host;

        return {
          status: 200,
          json: async () => ({
            observability: { release: { commit: liveByHost[host] } },
          }),
        } as Response;
      });

      await runCli(
        ["plan"],
        { RELEASE_SHA: sha, GITHUB_OUTPUT: outputFile },
        (line: string) => {
          logs.push(line);
        },
        {
          request: request as unknown as typeof fetch,
          isAncestor: (commit: string) => commit === ancestorLive,
          listChangedFiles: () => {
            throw new Error("git diff failed");
          },
        },
      );
      expect(readFileSync(outputFile, "utf-8")).toBe(
        "apps=admin,donor,missionary\n",
      );
      expect(logs).toEqual([
        "admin: build - could not read git diff from live commit",
        "donor: build - live commit is not an ancestor",
        "missionary: build - could not read git diff from live commit",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("AL-2671 release job: every route of a staged deployment is asked before promotion", () => {
  const routes = (app: string) => [
    { app, path: "/api/health", file: `apps/${app}/app/api/health/route.ts` },
    { app, path: "/api/posts", file: `apps/${app}/app/api/posts/route.ts` },
  ];

  function stagedAnswers(posts: number) {
    return vi.fn(async (input: URL | string) => {
      const url = new URL(String(input));

      if (url.pathname.endsWith("/api/health/migrations")) {
        const deploymentId = url.host.startsWith("admin") ? "dpl_1" : "dpl_2";

        return {
          status: 200,
          json: async () =>
            healthy({ release: { commit: sha, deploymentId } }).body,
        } as Response;
      }

      if (url.pathname === "/api/posts" && url.host.endsWith(".vercel.app")) {
        return new Response(null, { status: posts });
      }

      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    });
  }

  it("stops before any promotion when a route of a staged deployment answers an empty 500, and names the app and the route", async () => {
    const { call, calls } = fakeVercel();
    const logs: string[] = [];
    await expect(
      deployRelease({
        apps: ["admin", "missionary"],
        sha,
        projectRef: ref,
        env: {},
        call,
        request: stagedAnswers(500),
        routes,
        sleep: noSleep,
        log: (line: string) => {
          logs.push(line);
        },
      }),
    ).rejects.toThrow(
      /admin: the route probe stopped the promotion: \/api\/posts answered HTTP 500 with an empty body; not promoted\./,
    );
    expect(calls.filter((c) => c.path.includes("/promote/"))).toEqual([]);
    expect(logs).toContain("admin: migration health check passed.");
  });

  it("asks each route of each staged deployment once, after its health check, and promotes when every route answers", async () => {
    const { call, calls } = fakeVercel();
    const request = stagedAnswers(401);
    const logs: string[] = [];
    await deployRelease({
      apps: ["admin", "missionary"],
      sha,
      projectRef: ref,
      env: { VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET: "bypass" },
      call,
      request: request as unknown as typeof fetch,
      routes,
      sleep: noSleep,
      log: (line: string) => {
        logs.push(line);
      },
    });
    expect(calls.filter((c) => c.path.includes("/promote/"))).toHaveLength(2);

    const asked = request.mock.calls
      .map(([input]) => new URL(String(input)))
      .filter(
        (url) =>
          url.host.endsWith(".vercel.app") &&
          !url.pathname.includes("/health/migrations"),
      )
      .map((url) => `${url.host}${url.pathname}`);

    expect(asked.sort()).toEqual([
      "admin-1.vercel.app/api/health",
      "admin-1.vercel.app/api/posts",
      "missionary-2.vercel.app/api/health",
      "missionary-2.vercel.app/api/posts",
    ]);
    expect(logs.indexOf("admin: migration health check passed.")).toBeLessThan(
      logs.indexOf("admin: route probe passed (2 routes)."),
    );
    expect(
      logs.indexOf("missionary: route probe passed (2 routes)."),
    ).toBeLessThan(logs.findIndex((line) => line.includes("promoted")));
  });

  it("runs the same probe by hand against any deployment, with the project's protection header, and fails naming the routes", async () => {
    const logs: string[] = [];
    await expect(
      runCli(
        ["probe", "--app", "donor", "--url", "https://donor-dev.vercel.app"],
        { VERCEL_DONOR_AUTOMATION_BYPASS_SECRET: "bypass" },
        (line: string) => {
          logs.push(line);
        },
        {
          request: stagedAnswers(500) as unknown as typeof fetch,
          routes,
          checkoutCommit: () => sha,
        },
      ),
    ).rejects.toThrow(
      /donor: the route probe found .*\/api\/posts answered HTTP 500 with an empty body/,
    );
    await runCli(
      ["probe", "--app", "donor", "--url", "https://donor-dev.vercel.app"],
      {},
      (line: string) => {
        logs.push(line);
      },
      {
        request: stagedAnswers(405) as unknown as typeof fetch,
        routes,
        checkoutCommit: () => sha,
      },
    );
    expect(logs).toContain("donor: route probe passed (2 routes).");
  });
});

describe("AL-2671 route probe fix round: the release job", () => {
  const IDS: Record<string, string> = {
    admin: "dpl_1",
    donor: "dpl_2",
    missionary: "dpl_3",
  };

  const routes = (app: string) => [
    { app, path: "/api/health", file: `apps/${app}/app/api/health/route.ts` },
    { app, path: "/api/posts", file: `apps/${app}/app/api/posts/route.ts` },
  ];

  function answers({
    failing = "",
    status = 500,
    routeStatus = 401,
    serveUnderPaths = false,
    reached = true,
    cmsPool = "runtime",
  }: {
    failing?: string;
    status?: number;
    routeStatus?: number;
    serveUnderPaths?: boolean;
    reached?: boolean;
    cmsPool?: string | null;
  }) {
    return vi.fn(async (input: URL | string, _init?: RequestInit) => {
      const url = new URL(String(input));
      const app = url.host.split(/[-.]/)[0]!;

      if (url.pathname.endsWith("/api/health/migrations")) {
        if (!reached) {
          return new Response("<html>401</html>", { status: 401 });
        }

        const body: Record<string, unknown> = healthy({
          release: {
            commit: sha,
            deploymentId: IDS[app] ?? "dpl_dev",
            serveUnderPaths,
          },
          cmsPool,
        }).body;

        if (cmsPool === null) {
          delete body.cmsPool;
        }

        return { status: 200, json: async () => body } as Response;
      }

      if (
        url.pathname.endsWith("/api/posts") &&
        url.host.endsWith(".vercel.app") &&
        app === failing
      ) {
        return new Response(null, { status });
      }

      return new Response(null, { status: routeStatus });
    });
  }

  const deploy = (
    request: ReturnType<typeof answers>,
    env: Record<string, string>,
    logs: string[],
    call: ReturnType<typeof fakeVercel>["call"],
  ) =>
    deployRelease({
      apps: ["admin", "donor", "missionary"],
      sha,
      projectRef: ref,
      env,
      call,
      request: request as unknown as typeof fetch,
      routes,
      sleep: noSleep,
      log: (line: string) => {
        logs.push(line);
      },
    });

  describe.each(["donor", "missionary"])("%s", (failing) => {
    it(`stops before any promotion when the ${failing === "donor" ? "second" : "third"} app's probe fails (R6)`, async () => {
      const { call, calls } = fakeVercel();
      await expect(deploy(answers({ failing }), {}, [], call)).rejects.toThrow(
        new RegExp(`${failing}: the route probe stopped the promotion`),
      );
      expect(calls.filter((c) => c.path.includes("/promote/"))).toEqual([]);
    });
  });

  it("with the switch on, still asks, never says passed, and says the front answers before most handlers load (R2)", async () => {
    const { call, calls } = fakeVercel();
    const logs: string[] = [];
    await deploy(
      answers({ routeStatus: 403, serveUnderPaths: true }),
      { CORE_SERVE_UNDER_PATHS: "1" },
      logs,
      call,
    );
    expect(calls.filter((c) => c.path.includes("/promote/"))).toHaveLength(3);
    expect(logs.some((line) => line.includes("route probe passed"))).toBe(
      false,
    );
    expect(logs).toContain(
      "admin: the route probe asked 2 routes; with CORE_SERVE_UNDER_PATHS on, the front answers before most handlers load, so this is not proof that they load.",
    );
  });

  describe.each([
    ["on", { CORE_SERVE_UNDER_PATHS: "1" }, 403, true],
    ["off", {}, 401, false],
  ] as const)("%s", (state, env, routeStatus, serveUnderPaths) => {
    it.each([
      [
        "missing",
        null,
        /The staged deployment's health answer carries no verdict on Payload's database pool, so this release holds no evidence that a live connection of that pool runs as cms_runtime; not promoted\./,
      ],
      [
        "a refusal",
        "refused",
        /The staged deployment's Payload pool refused its database session: a live connection ran the role check and did not run as cms_runtime\. Set PAYLOAD_DATABASE_URI to the cms_runtime Supavisor session pooler URL; not promoted\./,
      ],
      [
        "unchecked",
        "unchecked",
        /The migration health check did not pass: Payload's pool answered unchecked \(its role check failed or did not answer\); not promoted\./,
      ],
      [
        "unavailable",
        "unavailable",
        /The migration health check did not pass: Payload's pool answered unavailable \(Payload could not start on its database or check out a connection\); not promoted\./,
      ],
      [
        "outside the closed list",
        "cms_owner@db.internal.example",
        /The staged deployment's health answer carries an unknown verdict on Payload's database pool; not promoted\./,
      ],
    ])(
      `with the switch ${state}, promotes nothing when the staged admin's verdict on its Payload pool is %s (832)`,
      async (_case, cmsPool, reason) => {
        const { call, calls } = fakeVercel();

        const stopped = await deploy(
          answers({ routeStatus, serveUnderPaths, cmsPool }),
          { ...env },
          [],
          call,
        ).then(
          () => null,
          (error: unknown) => error as Error,
        );

        expect(stopped?.message).toMatch(reason);
        expect(stopped?.message).not.toContain("db.internal.example");
        expect(calls.filter((c) => c.path.includes("/promote/"))).toEqual([]);
      },
    );

    it(`with the switch ${state}, promotes all three once the staged admin's Payload pool ran its role check as cms_runtime (832)`, async () => {
      const { call, calls } = fakeVercel();
      const logs: string[] = [];
      await deploy(
        answers({ routeStatus, serveUnderPaths, cmsPool: "runtime" }),
        { ...env },
        logs,
        call,
      );
      expect(calls.filter((c) => c.path.includes("/promote/"))).toHaveLength(3);
      expect(logs).toContain(
        "admin: Payload's pool ran its role check on a live connection, as cms_runtime.",
      );
    });
  });

  it("with the switch on, a 500 still stops the promotion (R2)", async () => {
    const { call, calls } = fakeVercel();
    await expect(
      deploy(
        answers({ failing: "admin", routeStatus: 403, serveUnderPaths: true }),
        { CORE_SERVE_UNDER_PATHS: "1" },
        [],
        call,
      ),
    ).rejects.toThrow(/admin: the route probe stopped the promotion/);
    expect(calls.filter((c) => c.path.includes("/promote/"))).toEqual([]);
  });

  it("by hand, sends the protection header to the deployment's own origin, after proving it reached the app (R3, R6)", async () => {
    const request = answers({ routeStatus: 405 });
    const logs: string[] = [];
    await runCli(
      ["probe", "--app", "donor", "--url", "https://donor-dev.vercel.app"],
      { VERCEL_DONOR_AUTOMATION_BYPASS_SECRET: "bypass" },
      (line: string) => {
        logs.push(line);
      },
      {
        request: request as unknown as typeof fetch,
        routes,
        sleep: noSleep,
        checkoutCommit: () => sha,
      },
    );

    const calls = request.mock.calls.map(([input, init]) => ({
      url: new URL(String(input)),
      headers: (init as RequestInit).headers,
    }));

    const call1 = calls[0];
    assert.isDefined(call1);
    expect(call1.url.pathname).toBe("/api/health/migrations");
    const asked = calls.slice(1);
    expect(asked.map((c) => c.url.href).sort()).toEqual([
      "https://donor-dev.vercel.app/api/health",
      "https://donor-dev.vercel.app/api/posts",
    ]);

    for (const c of asked) {
      expect(c.headers).toEqual({ "x-vercel-protection-bypass": "bypass" });
    }

    expect(logs).toContain("donor: route probe passed (2 routes).");
  });

  it("by hand, stops with a plain sentence and asks no route when it cannot prove it reached the app (R3)", async () => {
    const request = answers({ reached: false });
    await expect(
      runCli(
        ["probe", "--app", "donor", "--url", "https://donor-dev.vercel.app"],
        {},
        silent,
        { request: request as unknown as typeof fetch, routes, sleep: noSleep },
      ),
    ).rejects.toThrow(/donor: the probe could not prove it reached the app/);
    expect(
      request.mock.calls.filter(
        ([input]) => !String(input).includes("/api/health/migrations"),
      ),
    ).toEqual([]);
  });

  it("by hand, with the switch on in its environment, says what it could not see instead of passed (R2)", async () => {
    const logs: string[] = [];
    await runCli(
      ["probe", "--app", "donor", "--url", "https://donor-dev.vercel.app"],
      { CORE_SERVE_UNDER_PATHS: "1" },
      (line: string) => {
        logs.push(line);
      },
      {
        request: answers({
          routeStatus: 404,
          serveUnderPaths: true,
        }) as unknown as typeof fetch,
        routes,
        sleep: noSleep,
        checkoutCommit: () => sha,
      },
    );
    expect(logs.some((line) => line.includes("passed"))).toBe(false);
    expect(logs.at(-1)).toMatch(/not proof that they load/);
  });

  it("by hand and in the health check, refuses to send the protection value over plain http (R1)", async () => {
    const request = answers({});
    await expect(
      runCli(
        ["probe", "--app", "donor", "--url", "http://donor-dev.vercel.app"],
        { VERCEL_DONOR_AUTOMATION_BYPASS_SECRET: "bypass" },
        silent,
        { request: request as unknown as typeof fetch, routes, sleep: noSleep },
      ),
    ).rejects.toThrow(/only over https/);
    await expect(
      checkDeploymentHealth({
        url: "http://donor-dev.vercel.app",
        bypassSecret: "bypass",
        request: request as unknown as typeof fetch,
        sleep: noSleep,
        attempts: 1,
      }),
    ).rejects.toThrow(/only over https/);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("AL-2671 route probe bot fixes: a probe that found no route has not passed, and by hand it asks the commit the deployment serves (T1, T3)", () => {
  const OTHER = "b".repeat(40);

  const routes = (app: string) => [
    { app, path: "/api/posts", file: `apps/${app}/app/api/posts/route.ts` },
  ];

  const unread = () => {
    throw new Error("the route probe could not read apps/admin/app (ENOENT)");
  };

  function serving(commit: string) {
    return vi.fn(async (input: URL | string, _init?: RequestInit) => {
      const url = new URL(String(input));

      if (url.pathname.endsWith("/api/health/migrations")) {
        return {
          status: 200,
          json: async () =>
            healthy({ release: { commit, deploymentId: "dpl_1" } }).body,
        } as Response;
      }

      return new Response(null, { status: 401 });
    });
  }

  const askedRoutes = (request: ReturnType<typeof serving>) =>
    request.mock.calls.filter(
      ([input]) => !String(input).includes("/api/health/migrations"),
    );

  it.each([
    [
      "an empty route list",
      () => [],
      /^admin: the route probe found no route handlers to ask, so it proved nothing; not promoted\. See docs\/ops\/release-job\.md, If the route probe stops a promotion\.$/,
    ],
    [
      "a route list it could not read",
      unread,
      /^admin: the route probe could not read apps\/admin\/app \(ENOENT\); not promoted\. See docs\/ops\/release-job\.md, If the route probe stops a promotion\.$/,
    ],
  ])(
    "stops the release on %s, before anything is staged or promoted (T1)",
    async (_label, list, reason) => {
      const { call, calls } = fakeVercel();
      const request = serving(sha);
      await expect(
        deployRelease({
          apps: ["admin"],
          sha,
          projectRef: ref,
          env: {},
          call,
          request: request as unknown as typeof fetch,
          routes: list,
          sleep: noSleep,
          log: silent,
        }),
      ).rejects.toThrow(reason);
      expect(calls).toEqual([]);
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "an empty route list",
      () => [],
      /^donor: the route probe found no route handlers to ask, so it proved nothing\. Nothing was asked\.$/,
    ],
    [
      "a route list it could not read",
      unread,
      /^donor: the route probe could not read apps\/admin\/app \(ENOENT\)\. Nothing was asked\.$/,
    ],
  ])(
    "by hand, stops on %s and asks no route (T1)",
    async (_label, list, reason) => {
      const request = serving(sha);
      await expect(
        runCli(
          ["probe", "--app", "donor", "--url", "https://donor-dev.vercel.app"],
          {},
          silent,
          {
            request: request as unknown as typeof fetch,
            routes: list,
            sleep: noSleep,
            checkoutCommit: () => sha,
          },
        ),
      ).rejects.toThrow(reason);
      expect(askedRoutes(request)).toEqual([]);
    },
  );

  it("by hand, stops naming both commits when the deployment serves another commit than the checkout, and asks no route (T3)", async () => {
    const request = serving(OTHER);
    await expect(
      runCli(
        ["probe", "--app", "donor", "--url", "https://donor-dev.vercel.app"],
        {},
        silent,
        {
          request: request as unknown as typeof fetch,
          routes,
          sleep: noSleep,
          checkoutCommit: () => sha,
        },
      ),
    ).rejects.toThrow(
      `donor: the deployment serves ${OTHER}, but this checkout is at ${sha}; run the probe from a checkout at the deployment's commit. Nothing was asked.`,
    );
    expect(askedRoutes(request)).toEqual([]);
  });
});
