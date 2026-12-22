import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { assert, describe, expect, it, test, vi } from "vitest";

import {
  PROJECT_REF as ref,
  RELEASE_SHA as sha,
  fakeVercel,
  forbidNetwork,
  healthy,
  noSleep,
  oneRoute,
  runCli,
  silent,
  urlOf,
} from "./support/vercel-release-fixtures";
import {
  PRODUCTION_HOSTS,
  TEAM,
  BYPASS_SECRETS,
  checkDeploymentHealth,
  deployRelease,
  readLiveCommit,
  readLiveRelease,
  registerJobFunctions,
  verifyLive,
} from "../../../../scripts/release/vercel-release.mjs";
import { EXPECTED_PROJECTS } from "../../../../scripts/verify/vercel-build-controls.mjs";

forbidNetwork();

const RELEASE_PROOF_ENV = {
  VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET: "made-up-admin-proof",
};

const COULD_NOT_REACH =
  "The migration health check did not pass: the health route could not be reached; not promoted.";

type Answer = { status: number; body: unknown };

const projectIdOf = (app: string) => {
  const project = EXPECTED_PROJECTS.find((candidate) => candidate.key === app);
  assert.isDefined(project, app);

  return project.projectId;
};

const notFoundPage = () =>
  new Response("<!DOCTYPE html><html><body>Not found</body></html>", {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8" },
  });

const json = ({ status, body }: Answer) => Response.json(body, { status });

function answersAt(answers: Record<string, Answer | Answer[]>) {
  const seen = new Map<string, number>();

  return vi.fn(async (input: URL | RequestInfo, _init?: RequestInit) => {
    const url = urlOf(input);
    const answer = answers[url];

    if (answer === undefined) {
      return notFoundPage();
    }

    if (!Array.isArray(answer)) {
      return json(answer);
    }

    const index = seen.get(url) ?? 0;
    seen.set(url, index + 1);

    const next = answer[Math.min(index, answer.length - 1)];
    assert.isDefined(next, url);

    return json(next);
  });
}

function vercelThen(
  call: ReturnType<typeof fakeVercel>["call"],
  deployments: ReturnType<typeof answersAt>,
) {
  return vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(urlOf(input));

    if (url.host !== "api.vercel.com") {
      return await deployments(input, init);
    }

    const sent = await new Response(init?.body).text();

    const body = await call(
      `${url.pathname}${url.search}`,
      init?.method ?? "GET",
      sent === "" ? undefined : JSON.parse(sent),
    );

    return body instanceof Response
      ? body
      : Response.json(body, { status: 200 });
  });
}

describe("runCli hands its request and sleep to every step that calls out", () => {
  it("register-jobs calls the given request and never the global fetch", async () => {
    const request = vi.fn(
      async (_input: URL | RequestInfo, _init?: RequestInit) =>
        new Response(null, { status: 200 }),
    );

    await runCli(["register-jobs"], RELEASE_PROOF_ENV, silent, {
      request,
    });
    expect(
      request.mock.calls.map(([input, init]) => [urlOf(input), init?.method]),
    ).toEqual([["https://admin.asymmetric.al/api/inngest", "PUT"]]);
  });

  it("register-jobs sends the admin deployment's bypass secret as its proof, with no query", async () => {
    const request = vi.fn(
      async (_input: URL | RequestInfo, _init?: RequestInit) =>
        new Response(null, { status: 200 }),
    );

    await runCli(["register-jobs"], RELEASE_PROOF_ENV, silent, {
      request,
    });
    const [first] = request.mock.calls;
    assert.isDefined(first);
    const [input, init] = first;
    expect(new URL(urlOf(input)).search).toBe("");
    expect(init?.headers).toEqual({
      "x-vercel-protection-bypass": "made-up-admin-proof",
    });
  });

  it("register-jobs without the admin bypass secret stops before any request, naming the variable and no value", async () => {
    const request = vi.fn();
    await expect(
      runCli(["register-jobs"], {}, silent, { request }),
    ).rejects.toThrow(
      "The job-function registration needs VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET; nothing was sent.",
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("release.yml gives the register step the admin bypass secret, and no other secret", () => {
    const workflow = readFileSync(".github/workflows/release.yml", "utf-8");

    const step = workflow.slice(
      workflow.indexOf("- name: Register job functions"),
      workflow.indexOf(
        "run: node scripts/release/vercel-release.mjs register-jobs",
      ),
    );

    expect(step).toContain(
      `VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET: \${{ secrets.VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET }}`,
    );
    expect(step.match(/\$\{\{ secrets\./g)).toHaveLength(1);
  });

  it("check calls the given request and waits with the given sleep", async () => {
    const request = answersAt({});
    const sleep = vi.fn(noSleep);
    await expect(
      runCli(
        ["check", "--app", "donor", "--url", "https://d-1.vercel.app"],
        {},
        silent,
        { request, sleep },
      ),
    ).rejects.toThrow(
      "The migration health check did not pass: the health route could not be reached; not promoted.",
    );
    expect(request.mock.calls.map(([input]) => urlOf(input))).toEqual(
      Array.from(
        { length: 6 },
        () => "https://d-1.vercel.app/api/health/migrations",
      ),
    );
    expect(sleep).toHaveBeenCalledTimes(5);
  });

  it("deploy calls Vercel and checks the staged and live deployments with the given request and sleep", async () => {
    const { call, calls } = fakeVercel();

    const identified = healthy({
      release: { commit: sha, deploymentId: "dpl_1" },
    });

    const health = answersAt({
      "https://admin-1.vercel.app/api/health/migrations": [
        { status: 503, body: { status: "error" } },
        identified,
      ],
      "https://admin.asymmetric.al/api/health/migrations": identified,
    });

    const request = vercelThen(call, health);
    const sleep = vi.fn(noSleep);
    await runCli(
      ["deploy"],
      {
        VERCEL_TOKEN: "token-fixture",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_SHA: sha,
        RELEASE_APPS: "admin",
        VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET: "bypass",
      },
      silent,
      { request, sleep, routes: oneRoute },
    );
    expect(health.mock.calls.map(([input]) => urlOf(input))).toEqual([
      "https://admin-1.vercel.app/api/health/migrations",
      "https://admin-1.vercel.app/api/health/migrations",
      "https://admin-1.vercel.app/api/probe-fixture",
      `https://${PRODUCTION_HOSTS.admin}/api/health/migrations`,
    ]);
    expect(calls.filter((c) => c.path.includes("/promote/"))).toHaveLength(1);
    expect(sleep).toHaveBeenCalledOnce();
  });

  it.each([
    ["unset", {}],
    ["empty", { CORE_SERVE_UNDER_PATHS: "" }],
    ["0", { CORE_SERVE_UNDER_PATHS: "0" }],
  ])(
    "preflight reads each project through the given request, as before, with the switch %s",
    async (_label, switchEnv) => {
      const { call } = fakeVercel();
      const health = answersAt({});
      const request = vercelThen(call, health);
      const logs: string[] = [];
      await runCli(
        ["preflight"],
        { VERCEL_TOKEN: "token-fixture", ...switchEnv },
        (line: string) => {
          logs.push(line);
        },
        { request },
      );
      expect(
        request.mock.calls.map(([input, init]) => [
          init?.method,
          urlOf(input),
          init?.redirect,
          init?.headers,
          init?.body,
        ]),
      ).toEqual(
        ["admin", "donor", "missionary"].map((app) => [
          "GET",
          `https://api.vercel.com/v9/projects/${projectIdOf(app)}?teamId=${TEAM}`,
          "error",
          {
            Authorization: "Bearer token-fixture",
            "Content-Type": "application/json",
          },
          undefined,
        ]),
      );
      expect(health).not.toHaveBeenCalled();
      expect(logs).toEqual([
        "Every project stages production deployments until promotion.",
      ]);
    },
  );
});

const urlsOf = (request: ReturnType<typeof answersAt>) =>
  request.mock.calls.map(([input]) => urlOf(input));

const checkArgs = (app: string, url: string) => [
  "check",
  "--app",
  app,
  "--url",
  url,
];

describe("check reads the migration health route under the prefix its environment states", () => {
  it.each([
    [
      "admin",
      "VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET",
      "https://a-1.vercel.app/admin/api/health/migrations",
    ],
    [
      "missionary",
      "VERCEL_MISSIONARY_AUTOMATION_BYPASS_SECRET",
      "https://m-1.vercel.app/missionary/api/health/migrations",
    ],
  ])(
    "with CORE_SERVE_UNDER_PATHS=1, %s requests exactly the prefixed route with its bypass header and passes",
    async (app, secretName, healthUrl) => {
      const origin = new URL(healthUrl).origin;

      const request = answersAt({
        [healthUrl]: healthy({
          release: { commit: sha, serveUnderPaths: true },
        }),
      });

      const logs: string[] = [];
      await runCli(
        checkArgs(app, origin),
        { CORE_SERVE_UNDER_PATHS: "1", [secretName]: "b" },
        (line: string) => {
          logs.push(line);
        },
        { request, sleep: noSleep },
      );
      expect(urlsOf(request)).toEqual([healthUrl]);
      expect(urlsOf(request)).not.toContain(`${origin}/api/health/migrations`);
      expect(request.mock.calls[0]?.[1]).toMatchObject({
        redirect: "error",
        cache: "no-store",
        headers: { "x-vercel-protection-bypass": "b" },
      });
      expect(logs).toEqual([
        `${app}: migration health ok on ${ref} (disposable).`,
      ]);
    },
  );

  it("with CORE_SERVE_UNDER_PATHS=1, donor still reads the root", async () => {
    const healthUrl = "https://d-1.vercel.app/api/health/migrations";

    const request = answersAt({
      [healthUrl]: healthy({ release: { commit: sha, serveUnderPaths: true } }),
    });

    await runCli(
      checkArgs("donor", "https://d-1.vercel.app"),
      {
        CORE_SERVE_UNDER_PATHS: "1",
        VERCEL_DONOR_AUTOMATION_BYPASS_SECRET: "b",
      },
      silent,
      { request, sleep: noSleep },
    );
    expect(urlsOf(request)).toEqual([healthUrl]);
  });

  it.each([
    ["unset", {}],
    ["empty", { CORE_SERVE_UNDER_PATHS: "" }],
    ["0", { CORE_SERVE_UNDER_PATHS: "0" }],
  ])(
    "with the switch %s, every app reads the root",
    async (_label, switchEnv) => {
      for (const app of ["admin", "missionary", "donor"]) {
        const healthUrl = `https://${app}-1.vercel.app/api/health/migrations`;
        const request = answersAt({ [healthUrl]: healthy() });
        await runCli(
          checkArgs(app, `https://${app}-1.vercel.app`),
          { ...switchEnv },
          silent,
          { request, sleep: noSleep },
        );
        expect(urlsOf(request), app).toEqual([healthUrl]);
      }
    },
  );

  it.each([
    ["1", "https://a-1.vercel.app/admin/api/health/migrations"],
    ["0", "https://a-1.vercel.app/api/health/migrations"],
  ])(
    "with the switch %s, a path in --url is dropped: only its origin counts",
    async (value, healthUrl) => {
      const request = answersAt({
        [healthUrl]: healthy({
          release: { commit: sha, serveUnderPaths: value === "1" },
        }),
      });

      await runCli(
        checkArgs("admin", "https://a-1.vercel.app/x/y?z=1"),
        { CORE_SERVE_UNDER_PATHS: value },
        silent,
        { request, sleep: noSleep },
      );
      expect(urlsOf(request)).toEqual([healthUrl]);
    },
  );

  it.each([
    ["true", 'Invalid CORE_SERVE_UNDER_PATHS value "true"'],
    [" 1", 'Invalid CORE_SERVE_UNDER_PATHS value " 1"'],
  ])(
    "refuses the switch value %j before any request, as the build does",
    async (value, message) => {
      const request = answersAt({});
      await expect(
        runCli(
          checkArgs("admin", "https://a-1.vercel.app"),
          { CORE_SERVE_UNDER_PATHS: value },
          silent,
          { request, sleep: noSleep },
        ),
      ).rejects.toThrow(message);
      expect(request).not.toHaveBeenCalled();
    },
  );
});

describe("a wrong statement of the mode fails closed for the two dashboards", () => {
  it.each([
    ["admin", "/admin"],
    ["missionary", "/missionary"],
  ])(
    "stated on while %s answers only at the root: the check stops and names no success",
    async (app, prefix) => {
      const origin = `https://${app}-1.vercel.app`;

      const request = answersAt({
        [`${origin}/api/health/migrations`]: healthy(),
      });

      const logs: string[] = [];
      await expect(
        runCli(
          checkArgs(app, origin),
          { CORE_SERVE_UNDER_PATHS: "1" },
          (line: string) => {
            logs.push(line);
          },
          { request, sleep: noSleep },
        ),
      ).rejects.toThrow(COULD_NOT_REACH);
      expect(urlsOf(request)).toEqual(
        Array.from(
          { length: 6 },
          () => `${origin}${prefix}/api/health/migrations`,
        ),
      );
      expect(logs).toEqual([]);
    },
  );

  it.each([
    ["admin", "/admin"],
    ["missionary", "/missionary"],
  ])(
    "stated off while %s answers only under its prefix: the check stops and names no success",
    async (app, prefix) => {
      const origin = `https://${app}-1.vercel.app`;

      const request = answersAt({
        [`${origin}${prefix}/api/health/migrations`]: healthy(),
      });

      const logs: string[] = [];
      await expect(
        runCli(
          checkArgs(app, origin),
          {},
          (line: string) => {
            logs.push(line);
          },
          {
            request,
            sleep: noSleep,
          },
        ),
      ).rejects.toThrow(COULD_NOT_REACH);
      expect(urlsOf(request)).toEqual(
        Array.from({ length: 6 }, () => `${origin}/api/health/migrations`),
      );
      expect(logs).toEqual([]);
    },
  );
});

describe("production release selection and registration under paths", () => {
  it.each(["preflight", "plan", "deploy", "register-jobs"])(
    "refuses invalid switch before %s calls out",
    async (step) => {
      const request = answersAt({});
      await expect(
        runCli(
          [step],
          {
            RELEASE_SHA: sha,
            CORE_SERVE_UNDER_PATHS: "true",
          },
          silent,
          { request },
        ),
      ).rejects.toThrow("Invalid CORE_SERVE_UNDER_PATHS");
      expect(request).not.toHaveBeenCalled();
    },
  );

  it("registers on the admin project under its prefix", async () => {
    const url = "https://admin.asymmetric.al/admin/api/inngest";
    const request = answersAt({ [url]: { status: 200, body: {} } });
    await runCli(
      ["register-jobs"],
      { CORE_SERVE_UNDER_PATHS: "1", ...RELEASE_PROOF_ENV },
      silent,
      { request },
    );
    expect(urlsOf(request)).toEqual([url]);
    expect(request.mock.calls[0]?.[1]?.method).toBe("PUT");
  });

  it.each(["preflight", "deploy"])(
    "%s without a token still stops on the token when the switch is unset",
    async (step) => {
      const request = answersAt({});
      await expect(runCli([step], {}, silent, { request })).rejects.toThrow(
        "VERCEL_TOKEN is not set.",
      );
      expect(request).not.toHaveBeenCalled();
    },
  );
});

describe("with the switch off the production steps read today's addresses", () => {
  const OFF: [string, Record<string, string>][] = [
    ["unset", {}],
    ["empty", { CORE_SERVE_UNDER_PATHS: "" }],
    ["0", { CORE_SERVE_UNDER_PATHS: "0" }],
  ];

  it.each(OFF)(
    "plan reads /api/health at each production host (switch %s)",
    async (_label, switchEnv) => {
      const request = vi.fn(
        async (_input: URL | RequestInfo, _init?: RequestInit) =>
          Response.json(
            { observability: { release: { commit: sha } } },
            { status: 200 },
          ),
      );

      await runCli(["plan"], { RELEASE_SHA: sha, ...switchEnv }, silent, {
        request,
        listChangedFiles: () => [],
      });
      expect(request.mock.calls.map(([input]) => urlOf(input))).toEqual([
        "https://admin.asymmetric.al/api/health",
        "https://donor.asymmetric.al/api/health",
        "https://missionary.asymmetric.al/api/health",
      ]);
    },
  );

  it.each(OFF)(
    "deployRelease checks the staged and the live deployment at the root (switch %s)",
    async (_label, switchEnv) => {
      const { call } = fakeVercel();

      const identified = healthy({
        release: { commit: sha, deploymentId: "dpl_1" },
      });

      const request = answersAt({
        "https://admin-1.vercel.app/api/health/migrations": identified,
        "https://admin.asymmetric.al/api/health/migrations": identified,
      });

      await deployRelease({
        apps: ["admin"],
        sha,
        projectRef: ref,
        env: { ...switchEnv },
        call,
        request,
        sleep: noSleep,
        log: silent,
        routes: oneRoute,
      });
      expect(urlsOf(request)).toEqual([
        "https://admin-1.vercel.app/api/health/migrations",
        "https://admin-1.vercel.app/api/probe-fixture",
        "https://admin.asymmetric.al/api/health/migrations",
      ]);
    },
  );

  it.each(OFF)(
    "register-jobs sends PUT https://admin.asymmetric.al/api/inngest (switch %s)",
    async (_label, switchEnv) => {
      const request = vi.fn(
        async (_input: URL | RequestInfo, _init?: RequestInit) =>
          new Response(null, { status: 200 }),
      );

      await runCli(
        ["register-jobs"],
        { ...switchEnv, ...RELEASE_PROOF_ENV },
        silent,
        { request },
      );
      expect(
        request.mock.calls.map(([input, init]) => [init?.method, urlOf(input)]),
      ).toEqual([["PUT", "https://admin.asymmetric.al/api/inngest"]]);
    },
  );
});

describe("each caller puts the prefix it is given between the host and the path", () => {
  it("checkDeploymentHealth reads <origin><prefix>/api/health/migrations", async () => {
    const request = answersAt({
      "https://m-1.vercel.app/missionary/api/health/migrations": healthy(),
    });

    await checkDeploymentHealth({
      bypassSecret: undefined,
      deploymentId: undefined,
      projectRef: undefined,
      sha: undefined,
      url: "https://m-1.vercel.app/elsewhere",
      pathPrefix: "/missionary",
      request,
      sleep: noSleep,
      attempts: 1,
    });
    expect(urlsOf(request)).toEqual([
      "https://m-1.vercel.app/missionary/api/health/migrations",
    ]);
  });

  it("verifyLive reads the production host's <prefix>/api/health/migrations", async () => {
    const request = answersAt({
      "https://admin.asymmetric.al/admin/api/health/migrations": healthy({
        release: { commit: sha, deploymentId: "dpl_1" },
      }),
    });

    await verifyLive({
      bypassSecret: undefined,
      app: "admin",
      sha,
      projectRef: ref,
      deploymentId: "dpl_1",
      pathPrefix: "/admin",
      request,
      sleep: noSleep,
      attempts: 1,
    });
    expect(urlsOf(request)).toEqual([
      "https://admin.asymmetric.al/admin/api/health/migrations",
    ]);
  });

  it("readLiveCommit reads <host><prefix>/api/health, and a miss there is only 'live commit unknown'", async () => {
    const answered = vi.fn(
      async (_input: URL | RequestInfo, _init?: RequestInit) =>
        Response.json(
          { observability: { release: { commit: sha } } },
          { status: 200 },
        ),
    );

    await expect(
      readLiveCommit({
        app: "admin",
        pathPrefix: "/admin",
        request: answered,
      }),
    ).resolves.toBe(sha);
    expect(answered.mock.calls.map(([input]) => urlOf(input))).toEqual([
      "https://admin.asymmetric.al/admin/api/health",
    ]);

    const missed = answersAt({});
    await expect(
      readLiveCommit({
        app: "missionary",
        pathPrefix: "/missionary",
        request: missed,
      }),
    ).resolves.toBeNull();
    expect(urlsOf(missed)).toEqual([
      "https://missionary.asymmetric.al/missionary/api/health",
    ]);
  });

  it("reads the protected live commit and state under the dashboard prefix", async () => {
    const url = "https://admin.asymmetric.al/admin/api/health/migrations";

    const release = {
      commit: sha,
      deploymentId: "dpl_live",
      serveUnderPaths: true,
    };

    const request = answersAt({ [url]: healthy({ release }) });
    await expect(
      readLiveRelease({
        app: "admin",
        pathPrefix: "/admin",
        bypassSecret: "fixture",
        request,
      }),
    ).resolves.toMatchObject(release);
    expect(urlsOf(request)).toEqual([url]);
    expect(request.mock.calls[0]?.[1]?.headers).toEqual({
      "x-vercel-protection-bypass": "fixture",
    });
  });

  it("registerJobFunctions sends PUT <admin host><prefix>/api/inngest", async () => {
    const request = vi.fn(
      async (_input: URL | RequestInfo, _init?: RequestInit) =>
        new Response(null, { status: 200 }),
    );

    await registerJobFunctions({
      pathPrefix: "/admin",
      request,
      bypassSecret: "made-up-admin-proof",
    });
    expect(
      request.mock.calls.map(([input, init]) => [
        init?.method,
        urlOf(input),
        init?.headers,
      ]),
    ).toEqual([
      [
        "PUT",
        "https://admin.asymmetric.al/admin/api/inngest",
        { "x-vercel-protection-bypass": "made-up-admin-proof" },
      ],
    ]);
  });
});

const releaseApps = ["admin", "donor", "missionary"] as const;

describe("release state convergence", () => {
  it.each([
    ["1", [true, true, false], ["admin", "donor", "missionary"]],
    ["1", [true, undefined, true], ["admin", "donor", "missionary"]],
    ["1", [true, true, "unreadable"], ["admin", "donor", "missionary"]],
    ["0", [false, true, false], ["admin", "donor", "missionary"]],
    ["0", [undefined, undefined, undefined], ["donor"]],
    ["0", ["unreadable", false, false], ["admin"]],
  ] as const)(
    "mode %s and live states %j select %j",
    async (mode, states, builds) => {
      const logs: string[] = [];

      const env: Record<string, string> = {};
      env.RELEASE_SHA = sha;
      env.CORE_SERVE_UNDER_PATHS = mode;

      const answers: Record<string, Answer> = {};

      for (const [index, app] of releaseApps.entries()) {
        env[BYPASS_SECRETS[app]] = app;
        const prefix = mode === "1" && app !== "donor" ? `/${app}` : "";
        const url = `https://${PRODUCTION_HOSTS[app]}${prefix}/api/health/migrations`;

        const state = states[index];

        if (state !== "unreadable") {
          answers[url] = healthy({
            release: {
              commit:
                states.every((v) => v === undefined) && app === "donor"
                  ? "b".repeat(40)
                  : sha,
              deploymentId: `dpl_${app}`,
              serveUnderPaths: state,
            },
          });
        }
      }

      const request = answersAt(answers);
      await runCli(
        ["plan"],
        env,
        (line: string) => {
          logs.push(line);
        },
        {
          request,
          listChangedFiles: (live: string) =>
            live === sha ? [] : ["apps/donor/app/page.tsx"],
        },
      );
      expect(request).toHaveBeenCalledTimes(3);

      for (const [index, app] of releaseApps.entries()) {
        expect(request.mock.calls[index]?.[1]?.headers).toMatchObject({
          "x-vercel-protection-bypass": app,
        });
        expect(logs[index]).toContain(
          `${app}: ${builds.some((v) => v === app) ? "build" : "skip"}`,
        );
        expect(logs[index]).toContain(
          `serveUnderPaths=${states[index] ?? "absent"}`,
        );
      }

      const readableApps = releaseApps.filter(
        (_app, index) => states[index] !== "unreadable",
      );

      for (const app of readableApps) {
        expect(logs[releaseApps.indexOf(app)]).toContain(`dpl_${app}`);
      }
    },
  );

  const ORDERS_PROMOTIONS =
    "orders promotions and stops on the first failed call, mode %s, %j (each app is seen live before the next is promoted, so the one promoted before the failure is read once on its production host: F4)";

  function deployWithPromoteAnswers(
    mode: "0" | "1",
    failures: Record<string, number | "transport">,
  ) {
    const { call, calls } = fakeVercel({ promoteAnswers: { ...failures } });
    const answers: Record<string, Answer> = {};
    releaseApps.forEach((app, i) => {
      const prefix = mode === "1" && app !== "donor" ? `/${app}` : "";

      for (const host of [
        PRODUCTION_HOSTS[app],
        `${app}-${i + 1}.vercel.app`,
      ]) {
        answers[`https://${host}${prefix}/api/health/migrations`] = healthy({
          release: {
            commit: sha,
            deploymentId: `dpl_${i + 1}`,
            serveUnderPaths: mode === "1",
          },
        });
      }
    });
    const health = answersAt(answers);

    const run = runCli(
      ["deploy"],
      {
        CORE_SERVE_UNDER_PATHS: mode,
        RELEASE_SHA: sha,
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_APPS: releaseApps.join(","),
        VERCEL_TOKEN: "fixture",
      },
      silent,
      {
        request: vercelThen(call, health),
        sleep: noSleep,
        routes: oneRoute,
      },
    );

    return { run, calls, health };
  }

  const promotedIds = (calls: ReturnType<typeof fakeVercel>["calls"]) =>
    calls
      .filter((c) => c.path.includes("/promote/"))
      .map((c) => /\/promote\/(dpl_\w+)/.exec(c.path)?.[1]);

  it.each([["1", {}, ["dpl_2", "dpl_1", "dpl_3"]]] as const)(
    ORDERS_PROMOTIONS,
    async (mode, failures, expected) => {
      const { run, calls } = deployWithPromoteAnswers(mode, { ...failures });
      await run;

      expect(promotedIds(calls)).toEqual(expected);
      expect(calls.some((c) => /rollback|alias/.test(c.path))).toBe(false);
    },
  );

  it.each([
    ["0", { dpl_3: 500 }, ["dpl_1", "dpl_3"], "missionary: not promoted"],
    ["1", { dpl_1: "transport" }, ["dpl_2", "dpl_1"], "admin: outcome unknown"],
  ] as const)(ORDERS_PROMOTIONS, async (mode, failures, expected, reason) => {
    const { run, calls, health } = deployWithPromoteAnswers(mode, {
      ...failures,
    });

    await expect(run).rejects.toThrow(/^promotion stopped part way:/);
    await expect(run).rejects.toThrow(reason);
    await expect(run).rejects.toThrow(
      mode === "1" ? "donor: promoted dpl_2" : "admin: promoted dpl_1",
    );
    await expect(run).rejects.toThrow(
      mode === "1" ? "missionary: not attempted" : "donor: not attempted",
    );
    await expect(run).rejects.not.toThrow("private");
    const first = mode === "1" ? "donor" : "admin";

    const productionReads = urlsOf(health).filter((url) =>
      Object.values(PRODUCTION_HOSTS).some(
        (host) => host === new URL(url).host,
      ),
    );

    expect(productionReads).toEqual([
      `https://${PRODUCTION_HOSTS[first]}/api/health/migrations`,
    ]);
    expect(
      urlsOf(health).filter((url) => url.endsWith("/api/probe-fixture")),
      "one probe ask per staged app, before any promotion",
    ).toHaveLength(3);
    expect(urlsOf(health)).toHaveLength(7);

    expect(promotedIds(calls)).toEqual(expected);
    expect(calls.some((c) => /rollback|alias/.test(c.path))).toBe(false);
  });

  function promotedThenLive(
    call: ReturnType<typeof fakeVercel>["call"],
    mode: "0" | "1",
    neverLive: string | null,
  ) {
    const events: string[] = [];
    const promoted = new Set<string>();

    const appOf = (id: string) => {
      const app = releaseApps[Number(id.slice(4)) - 1];
      assert.isDefined(app, id);

      return app;
    };

    const answer = (deploymentId: string) =>
      json(
        healthy({
          release: { commit: sha, deploymentId, serveUnderPaths: mode === "1" },
        }),
      );

    const request = vi.fn(
      async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = new URL(urlOf(input));

        if (url.host === "api.vercel.com") {
          const sent = await new Response(init?.body).text();

          const body = await call(
            `${url.pathname}${url.search}`,
            init?.method ?? "GET",
            sent === "" ? undefined : JSON.parse(sent),
          );

          const id = /\/promote\/(dpl_\w+)/.exec(url.pathname)?.[1];

          if (id) {
            events.push(`promote ${appOf(id)}`);
            promoted.add(appOf(id));
          }

          return body instanceof Response
            ? body
            : Response.json(body, { status: 200 });
        }

        const staged = releaseApps.findIndex(
          (app, i) => url.host === `${app}-${i + 1}.vercel.app`,
        );

        if (staged !== -1) {
          return answer(`dpl_${staged + 1}`);
        }

        const app = releaseApps.find((a) => PRODUCTION_HOSTS[a] === url.host);
        assert.isDefined(app, url.host);

        const live =
          promoted.has(app) && app !== neverLive
            ? `dpl_${releaseApps.indexOf(app) + 1}`
            : "dpl_old";

        events.push(`live ${app} ${live}`);

        return answer(live);
      },
    );

    return { request, events };
  }

  const deployEnv = (mode: string) => ({
    CORE_SERVE_UNDER_PATHS: mode,
    RELEASE_SHA: sha,
    RELEASE_SUPABASE_PROJECT_REF: ref,
    RELEASE_APPS: releaseApps.join(","),
    VERCEL_TOKEN: "fixture",
  });

  it.each([
    ["1", ["donor", "admin", "missionary"]],
    ["0", ["admin", "missionary", "donor"]],
  ] as const)(
    "mode %s: requests no promotion before the app promoted before it is seen live, in the order %j",
    async (mode, order) => {
      const { call } = fakeVercel();
      const { request, events } = promotedThenLive(call, mode, null);
      await runCli(["deploy"], deployEnv(mode), silent, {
        request,
        sleep: noSleep,
      });
      expect(events).toEqual(
        order.flatMap((app) => [
          `promote ${app}`,
          `live ${app} dpl_${releaseApps.indexOf(app) + 1}`,
        ]),
      );
    },
  );

  it.each([
    ["1", ["donor", "admin", "missionary"]],
    ["0", ["admin", "missionary", "donor"]],
  ] as const)(
    "mode %s: a first app never seen live stops the job, names all three outcomes and promotes nothing more",
    async (mode, order) => {
      const [first, second, third] = order;
      const { call, calls } = fakeVercel();
      const { request, events } = promotedThenLive(call, mode, first);

      const run = runCli(["deploy"], deployEnv(mode), silent, {
        request,
        sleep: noSleep,
      });

      const id = `dpl_${releaseApps.indexOf(first) + 1}`;
      await expect(run).rejects.toThrow(/^promotion stopped part way:/);
      await expect(run).rejects.toThrow(
        `${first}: promoted ${id}, not seen live`,
      );
      await expect(run).rejects.toThrow(`${second}: not attempted`);
      await expect(run).rejects.toThrow(`${third}: not attempted`);
      await expect(run).rejects.toThrow(
        "Dispatch Release anew from production, operation release, the same apps value; plan builds all three if their switch states differ. Do not roll back.",
      );
      expect(events.filter((e) => e.startsWith("promote"))).toEqual([
        `promote ${first}`,
      ]);
      expect(new Set(events.filter((e) => e.startsWith("live")))).toEqual(
        new Set([`live ${first} dpl_old`]),
      );
      expect(calls.some((c) => /rollback|alias/.test(c.path))).toBe(false);
    },
  );

  it.each([false, undefined])(
    "stops before any promotion when donor has the wrong or missing built state (%s)",
    async (state) => {
      const { call, calls } = fakeVercel();

      const health = answersAt({
        "https://admin-1.vercel.app/admin/api/health/migrations": healthy({
          release: {
            commit: sha,
            deploymentId: "dpl_1",
            serveUnderPaths: true,
          },
        }),
        "https://donor-2.vercel.app/api/health/migrations": healthy({
          release: {
            commit: sha,
            deploymentId: "dpl_2",
            serveUnderPaths: state,
          },
        }),
      });

      await expect(
        deployRelease({
          apps: ["admin", "donor"],
          sha,
          projectRef: ref,
          env: { CORE_SERVE_UNDER_PATHS: "1" },
          call,
          request: health,
          sleep: noSleep,
          log: silent,
        }),
      ).rejects.toThrow(/serveUnderPaths/);
      expect(calls.filter((c) => c.path.includes("/promote/"))).toEqual([]);
    },
  );
});

test("passes the configured state to deployment steps and each existing bypass to plan", () => {
  const source = readFileSync(".github/workflows/release.yml", "utf-8");

  const job = source.slice(
    source.indexOf("    timeout-minutes: 150"),
    source.indexOf("\n  marker:"),
  );

  expect(job.split("    steps:")[0]).toContain(
    `CORE_SERVE_UNDER_PATHS: \${{ vars.CORE_SERVE_UNDER_PATHS }}`,
  );

  const plan = job.slice(
    job.indexOf("        id: plan"),
    job.indexOf(" run: node scripts/release/vercel-release.mjs plan"),
  );

  for (const name of Object.values(BYPASS_SECRETS)) {
    expect(plan).toContain(`${name}: \${{ secrets.${name} }}`);
  }
});

test("exits 1 with a sanitized part-way recovery instruction on the CLI", () => {
  const project = projectIdOf("admin");

  const preload = `
    let built;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      if (url.pathname.includes("/promote/")) return new Response("private failure", {status: 502});
      if (url.pathname.startsWith("/v9/projects/")) return Response.json({id:${JSON.stringify(project)},autoAssignCustomDomains:false,link:{productionBranch:"production"}});
      if (init?.method === "POST") {
        built = JSON.parse(init.body);
        return Response.json({id:"dpl_check",readyState:"QUEUED"});
      }
      if (url.pathname.startsWith("/v13/deployments/")) return Response.json({id:"dpl_check",projectId:built.project,target:"production",gitSource:built.gitSource,readyState:"READY",url:"admin-check.vercel.app"});
      if (url.hostname === "admin-check.vercel.app") return Response.json({status:"ok",database:{supabaseProjectRef:${JSON.stringify(ref)}},release:{commit:${JSON.stringify(sha)},deploymentId:"dpl_check",serveUnderPaths:false},cmsPool:"runtime"});
      throw new Error("unexpected call");
    };
  `;

  const result = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(preload)}`,
      "scripts/release/vercel-release.mjs",
      "deploy",
    ],
    {
      encoding: "utf-8",
      env: {
        RELEASE_APPS: "admin",
        RELEASE_SHA: sha,
        RELEASE_SUPABASE_PROJECT_REF: ref,
        VERCEL_TOKEN: "fixture",
        CORE_SERVE_UNDER_PATHS: "0",
      },
    },
  );

  expect(result.status).toBe(1);
  expect(result.stderr.trim().split("\n").at(-1)).toMatch(
    /^vercel-release: promotion stopped part way:/,
  );
  expect(result.stderr).toContain(
    "Dispatch Release anew from production, operation release, the same apps value; plan builds all three if their switch states differ. Do not roll back. See docs/ops/release-job.md, If a promotion fails part way.",
  );
  expect(result.stderr).not.toContain("private failure");
});
