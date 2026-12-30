import { allowUnitLoopback } from "../../setup/unit-network.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { strictLocalE2eEnv } from "../../../scripts/cms/lib/strict-e2e-env.mjs";
import {
  authMailEnvFromStatus,
  authMailRunEnv,
} from "../../../scripts/e2e/run-auth-mail.mjs";
import { serverEnvironment as givingProofEnvironment } from "../../../scripts/e2e/run-giving-stripe-test-proof.mts";
import {
  guestGivingEnvFromStatus,
  guestGivingRunEnv,
} from "../../../scripts/e2e/run-guest-giving.mjs";
import {
  appEnvironment,
  freshSecrets,
  proofEnvironment,
  proofPorts,
  serverEnvironment,
  stackValuesFromStatus,
} from "../../../scripts/e2e/run-n2-on-proof.mts";
import {
  publicReleaseEnvFromStatus,
  publicReleaseRunEnv,
} from "../../../scripts/e2e/run-public-release.mjs";
import {
  runnerEnv,
  runnerPorts,
} from "../../../scripts/e2e/run-staff-idle-limit.mjs";
import {
  environment,
  HOSTED_SUPABASE,
  LOCAL_SUPABASE,
  planted,
  plantedNames,
  startedWith,
} from "../helpers/planted-credentials";

const ROOT = path.resolve(import.meta.dirname, "../../..");

const LOCAL_DATABASE =
  "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const STATUS = [
  `API_URL="${LOCAL_SUPABASE}"`,
  'ANON_KEY="stack-anon"',
  'SERVICE_ROLE_KEY="stack-service"',
  'SECRET_KEY="stack-secret"',
  'MAILPIT_URL="http://127.0.0.1:54324"',
  `DB_URL="${LOCAL_DATABASE}"`,
].join("\n");

const listening = z.object({ port: z.number() });

const shell = {
  ...process.env,
  ...planted,
  NEXT_PUBLIC_SUPABASE_URL: HOSTED_SUPABASE,
  PLAYWRIGHT_WORKERS: "2",
};

describe("FR-106: what each runner starts receives the values the runner names, and no credential of its shell", () => {
  it("the auth email journeys: the stack's own keys, and the caller's test settings", () => {
    const received = startedWith(
      authMailRunEnv(authMailEnvFromStatus(STATUS, { linkIssuers: true }), {
        ...shell,
        AUTH_MAIL_ADMIN_PORT: "3901",
      }),
    );

    expect(plantedNames(received)).toEqual([]);
    expect(received).toMatchObject({
      NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
      SUPABASE_SERVICE_ROLE_KEY: "stack-service",
      SUPABASE_SECRET_KEY: "stack-secret",
      E2E_AUTH_MAIL_DB_URL: LOCAL_DATABASE,
      AUTH_MAIL_ADMIN_PORT: "3901",
      PLAYWRIGHT_WORKERS: "2",
    });
    expect(received).not.toHaveProperty("CMS_BASE_URL");
  });

  it("the auth email journeys with the strict CMS case: the stack's database for Payload", () => {
    const received = startedWith(
      authMailRunEnv(authMailEnvFromStatus(STATUS, { linkIssuers: true }), {
        ...shell,
        CMS_LOCAL_STRICT: "1",
      }),
    );

    expect(plantedNames(received)).toEqual([]);
    expect(received).toMatchObject({
      CMS_LOCAL_STRICT: "1",
      PAYLOAD_DATABASE_URI: LOCAL_DATABASE,
    });
  });

  it("the guest giving journey: Stripe blanked, and never the opt-in Stripe proof", () => {
    const received = startedWith(
      guestGivingRunEnv(guestGivingEnvFromStatus(STATUS), {
        ...shell,
        GIVING_STRIPE_TEST_PROOF: "1",
      }),
    );

    expect(plantedNames(received)).toEqual([]);
    expect(received).toMatchObject({
      STRIPE_SECRET_KEY: "",
      SUPABASE_SERVICE_ROLE_KEY: "stack-service",
      GUEST_GIVING_E2E_DB_URL: LOCAL_DATABASE,
    });
    expect(received).not.toHaveProperty("GIVING_STRIPE_TEST_PROOF");
    expect(received).not.toHaveProperty("SUPABASE_SECRET_KEY");
  });

  it("the public release journey", () => {
    const received = startedWith(
      publicReleaseRunEnv(publicReleaseEnvFromStatus(STATUS), shell),
    );

    expect(plantedNames(received)).toEqual([]);
    expect(received).toMatchObject({
      SUPABASE_SERVICE_ROLE_KEY: "stack-service",
      PUBLIC_RELEASE_E2E_DB_URL: LOCAL_DATABASE,
    });
  });

  it("the staff idle limit journey", () => {
    const received = startedWith(runnerEnv(runnerPorts({}), shell));

    expect(plantedNames(received)).toEqual([]);
    expect(received).toMatchObject({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:24397",
      PLAYWRIGHT_REUSE_EXISTING_SERVER: "1",
    });
  });

  it("the proof of organization names: its builds, its three servers and its specs", () => {
    const stack = stackValuesFromStatus(STATUS);
    const ports = proofPorts({});
    const secrets = freshSecrets();
    const app = appEnvironment(stack, ports, secrets, shell);

    for (const env of [
      app,
      serverEnvironment("donor", app, secrets),
      serverEnvironment("admin", app, secrets),
      serverEnvironment("missionary", app, secrets),
    ]) {
      const received = startedWith(env);
      expect(plantedNames(received)).toEqual([]);
      expect(received).toMatchObject({
        SUPABASE_SERVICE_ROLE_KEY: "stack-service",
        PAYLOAD_DATABASE_URI: LOCAL_DATABASE,
      });
    }

    const specs = startedWith(proofEnvironment(ports, secrets, shell));
    expect(plantedNames(specs)).toEqual([]);
    expect(specs.N2_ON_PASSWORD).toBe(secrets.password);
  });

  it("the opt-in Stripe test proof: the test values it was given, by name, and no other credential", () => {
    const received = startedWith(
      givingProofEnvironment(
        {
          secretKey: "the-run's-test-key",
          publishableKey: "the-run's-publishable-key",
          accounts: { A1: "acct_a1", A2: "acct_a2", B1: "acct_b1" },
        },
        "the-run's-signing-secret",
        shell,
      ),
    );

    expect(plantedNames(received)).toEqual([]);
    expect(received).toMatchObject({
      GIVING_STRIPE_TEST_PROOF: "1",
      STRIPE_SECRET_KEY: "the-run's-test-key",
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "the-run's-publishable-key",
      STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET: "the-run's-signing-secret",
    });
  });

  it("the strict local CMS run: the three apps' addresses, the missionary app's for the bodyless-delete case, and never a hosted database or stack key", () => {
    const received = startedWith(
      strictLocalE2eEnv({
        ...shell,
        PLAYWRIGHT_ADMIN_BASE_URL: "http://localhost:3901",
        PLAYWRIGHT_BASE_URL: "http://localhost:3902",
        PLAYWRIGHT_MISSIONARY_BASE_URL: "http://localhost:3903",
      }),
    );

    expect(received).not.toHaveProperty("CMS_BASE_URL");

    expect(plantedNames(received)).toEqual([]);
    expect(received).toMatchObject({
      CMS_LOCAL_STRICT: "1",
      E2E_AUTH_BYPASS: "false",
      PLAYWRIGHT_ADMIN_BASE_URL: "http://localhost:3901",
      PLAYWRIGHT_BASE_URL: "http://localhost:3902",
      PLAYWRIGHT_MISSIONARY_BASE_URL: "http://localhost:3903",
    });
    expect(
      startedWith(
        strictLocalE2eEnv({
          ...shell,
          NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
          SUPABASE_SERVICE_ROLE_KEY: "stack-service",
          PAYLOAD_DATABASE_URI: LOCAL_DATABASE,
        }),
      ),
    ).toMatchObject({
      SUPABASE_SERVICE_ROLE_KEY: "stack-service",
      PAYLOAD_DATABASE_URI: LOCAL_DATABASE,
    });
  });
});

describe.skipIf(process.platform !== "linux")(
  "FR-106: what each shell launcher starts, run against programs that only record their environment",
  () => {
    let root = "";

    const at = (...parts: string[]) => path.join(root, ...parts);

    const freePorts = async (count: number) => {
      const servers = Array.from({ length: count }, () => createServer());

      const ports = await Promise.all(
        servers.map(
          (server) =>
            new Promise<number>((resolve) => {
              server.listen(0, "127.0.0.1", () => {
                resolve(listening.parse(server.address()).port);
              });
            }),
        ),
      );

      await Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => {
              server.close(() => resolve());
            }),
        ),
      );

      return ports;
    };

    const recorded = () =>
      readdirSync(at("records"))
        .sort()
        .map((file) => ({
          name: file.replace(/-\d+\.json$/, ""),
          env: environment.parse(
            JSON.parse(readFileSync(at("records", file), "utf-8")),
          ),
        }));

    beforeEach(() => {
      root = mkdtempSync(path.join(tmpdir(), "core-browser-runner-"));

      for (const directory of [
        "bin",
        "records",
        "scripts/e2e",
        "scripts/github",
        "packages",
        "tests/e2e/fixtures",
        "node_modules/@playwright/test",
        "apps/admin",
        "apps/donor",
        "apps/missionary",
      ]) {
        mkdirSync(at(directory), { recursive: true });
      }

      for (const script of [
        "e2e/content-policy-production.sh",
        "e2e/tenant-address-production.sh",
        "github/e2e-dev-server.sh",
      ]) {
        copyFileSync(path.join(ROOT, "scripts", script), at("scripts", script));
      }

      for (const shared of ["run-with-ci-env.mjs", "lib"]) {
        symlinkSync(path.join(ROOT, "scripts", shared), at("scripts", shared));
      }

      const record = (name: string) =>
        `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(at("records"))} + "/" + ${name} + "-" + process.pid + ".json", JSON.stringify(process.env));
`;

      writeFileSync(
        at("bin/bun.mjs"),
        `import { createServer } from "node:http";
${record('(process.argv.includes("build") ? "build" : "server")')}
const port = process.argv.indexOf("--port");
if (port !== -1) {
  createServer((request, response) => response.end("ready")).listen(Number(process.argv[port + 1]), "127.0.0.1");
}
`,
      );
      writeFileSync(
        at("bin/bun"),
        `#!/usr/bin/env bash\nexec "${process.execPath}" "${at("bin/bun.mjs")}" "$@"\n`,
        { mode: 0o755 },
      );
      writeFileSync(
        at("node_modules/@playwright/test/cli.js"),
        `import("node:fs").then(({ writeFileSync }) => writeFileSync(${JSON.stringify(at("records"))} + "/specs-" + process.pid + ".json", JSON.stringify({ ...process.env, SPEC_ARGUMENTS: process.argv.slice(2).join(" ") })));\n`,
      );

      for (const [file, port] of [
        ["supabase-stub.mjs", "SUPABASE_STUB_PORT"],
        ["error-ingest-stub.mjs", "CONTENT_POLICY_ERROR_PORT"],
      ] as const) {
        writeFileSync(
          at("tests/e2e/fixtures", file),
          `import { createServer } from "node:http";
createServer((request, response) => response.end("ready")).listen(Number(process.env.${port}), "127.0.0.1");
`,
        );
      }
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    });

    const launch = (script: string, args: string[], env: NodeJS.ProcessEnv) =>
      spawnSync("bash", [at("scripts", script), ...args], {
        cwd: root,
        encoding: "utf-8",
        timeout: 50_000,
        env: {
          ...shell,
          PATH: `${at("bin")}:${process.env.PATH ?? ""}`,
          ...env,
        },
      });

    it("the CI dev-server launcher: the job's own test values, and no credential", async () => {
      const [port] = await freePorts(1);

      const job = {
        RUNNER_TEMP: root,
        ASYM_E2E_AUTH_SURFACE: "admin",
        ASYM_E2E_REQUIRE_HERMETIC_SUPABASE: "1",
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        PAYLOAD_DATABASE_URI: LOCAL_DATABASE,
        PAYLOAD_SECRET: "ci-payload-secret",
      };

      try {
        const started = launch(
          "github/e2e-dev-server.sh",
          ["admin", "start", String(port)],
          job,
        );

        expect(started.status, started.stderr).toBe(0);

        const deadline = Date.now() + 20_000;

        while (recorded().length === 0 && Date.now() < deadline) {
          spawnSync("sleep", ["0.1"]);
        }
      } finally {
        launch("github/e2e-dev-server.sh", ["admin", "stop"], job);
      }

      const [server] = recorded();
      expect(server?.name).toBe("server");
      expect(plantedNames(server?.env ?? {})).toEqual([]);
      expect(server?.env).toMatchObject({
        ASYM_E2E_AUTH_SURFACE: "admin",
        E2E_AUTH_BYPASS: "true",
        EVE_BASE_URL: "http://127.0.0.1:9",
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        PAYLOAD_DATABASE_URI: LOCAL_DATABASE,
        PAYLOAD_SECRET: "ci-payload-secret",
      });
      expect(server?.env.NODE_OPTIONS).toContain(
        "--dns-result-order=ipv4first",
      );
    }, 60_000);

    it("the tenant address proof: its build and its server read the stub and a local database", async () => {
      const [stub, admin] = await freePorts(2);

      const run = launch("e2e/tenant-address-production.sh", ["admin"], {
        PAYLOAD_DATABASE_URI: LOCAL_DATABASE,
        TENANT_E2E_STUB_PORT: String(stub),
        TENANT_E2E_ADMIN_PORT: String(admin),
      });

      expect(run.status, run.stderr).toBe(0);

      const started = recorded().filter(({ name }) => name !== "specs");
      expect(started.map(({ name }) => name)).toEqual(["build", "server"]);

      for (const { name, env } of started) {
        expect(plantedNames(env), name).toEqual([]);
        expect(env, name).toMatchObject({
          NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${stub}`,
          PAYLOAD_DATABASE_URI: LOCAL_DATABASE,
          EXPOSE_TESTING_API: "1",
        });
      }
    }, 60_000);

    it.each(["admin", "missionary"])(
      "the tenant address proof of %s: only its build is a preview deployment, and only its server gets a service key, the stub's own (FR-105)",
      async (app) => {
        const [stub, port] = await freePorts(2);

        const run = launch("e2e/tenant-address-production.sh", [app], {
          PAYLOAD_DATABASE_URI: LOCAL_DATABASE,
          TENANT_E2E_STUB_PORT: String(stub),
          [`TENANT_E2E_${app.toUpperCase()}_PORT`]: String(port),
          VERCEL_ENV: "production",
        });

        expect(run.status, run.stderr).toBe(0);

        const started = recorded();
        expect(
          started.map(({ name, env }) => ({
            name,
            deployment: env.VERCEL_ENV,
          })),
        ).toEqual([
          { name: "build", deployment: "preview" },
          { name: "server", deployment: undefined },
          { name: "specs", deployment: undefined },
        ]);

        const [build, server, specs] = started;
        expect(build?.env).not.toHaveProperty("SUPABASE_SERVICE_ROLE_KEY");
        expect(server?.env.SUPABASE_SERVICE_ROLE_KEY).toBe(
          "stub-service-role-key",
        );
        expect(plantedNames(specs?.env ?? {})).not.toContain(
          "SUPABASE_SERVICE_ROLE_KEY",
        );
        expect(specs?.env.SPEC_ARGUMENTS?.split(" ")).toContain("--workers=1");
      },
      60_000,
    );

    it.each(["admin", "missionary"] as const)(
      "the tenant address specs' second %s server, bound to 127.0.0.1: no deployment and no credential of the shell (FR-105)",
      async (app) => {
        const [port] = await freePorts(1);
        assert.isDefined(port);

        for (const [name, value] of Object.entries({
          ...planted,
          NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
          VERCEL_ENV: "preview",
          EXPOSE_TESTING_API: "1",
          PATH: `${at("bin")}:${process.env.PATH ?? ""}`,
        })) {
          vi.stubEnv(name, value);
        }

        allowUnitLoopback(`http://127.0.0.1:${port}`);

        const { withServerBoundToLoopbackLiteral } =
          await import("../../e2e/helpers/tenant-address");

        const answered: string[] = [];
        await withServerBoundToLoopbackLiteral(app, port, async (baseURL) => {
          answered.push(await (await fetch(baseURL)).text());
        });

        expect(answered).toEqual(["ready"]);

        const [server, ...others] = recorded();
        expect(others).toEqual([]);
        expect(server?.name).toBe("server");
        expect(plantedNames(server?.env ?? {})).toEqual([]);
        expect(server?.env).not.toHaveProperty("VERCEL_ENV");
        expect(server?.env).toMatchObject({
          NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
          NODE_ENV: "production",
        });
      },
      60_000,
    );

    it("the tenant address proof refuses a database that is not on this machine, and starts nothing", () => {
      const run = launch("e2e/tenant-address-production.sh", ["admin"], {
        PAYLOAD_DATABASE_URI:
          "postgresql://postgres:secret@db.abcdefghijklmnopqrst.supabase.co:5432/postgres",
      });

      expect(run.status).toBe(2);
      expect(run.stderr).toContain("PAYLOAD_DATABASE_URI");
      expect(run.stderr).not.toContain("secret");
      expect(recorded()).toEqual([]);
    }, 60_000);

    it("the content policy proof: every build and server, the front-prefixed donor included", async () => {
      const [stub, errors, donor, dashboard, front] = await freePorts(5);

      const run = launch("e2e/content-policy-production.sh", ["donor"], {
        CONTENT_POLICY_STUB_PORT: String(stub),
        CONTENT_POLICY_ERROR_PORT: String(errors),
        CONTENT_POLICY_DONOR_PORT: String(donor),
        CONTENT_POLICY_DASHBOARD_STUB_PORT: String(dashboard),
        CONTENT_POLICY_DONOR_FRONT_PORT: String(front),
      });

      expect(run.status, run.stderr).toBe(0);

      const started = recorded().filter(({ name }) => name !== "specs");
      expect(started.map(({ name }) => name)).toEqual([
        "build",
        "build",
        "server",
        "server",
      ]);

      for (const { name, env } of started) {
        expect(plantedNames(env), name).toEqual([]);
        expect(env, name).toMatchObject({
          NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${stub}`,
          NEXT_PUBLIC_SENTRY_DSN: `http://proof@127.0.0.1:${errors}/1`,
          PDF_STUDIO_NATIVE_BUILDER_ENABLED: "true",
        });
      }

      const fronted = started.filter(
        ({ env }) => env.CORE_SERVE_UNDER_PATHS === "1",
      );

      expect(fronted.map(({ name }) => name)).toEqual(["build", "server"]);

      for (const { env } of fronted) {
        expect(env).toMatchObject({
          FRONT_ADMIN_ORIGIN: `http://127.0.0.1:${dashboard}`,
          FRONT_MISSIONARY_ORIGIN: `http://127.0.0.1:${dashboard}`,
          FRONT_STAMP_KEY: "content-policy-front-stamp-key-0123456789",
        });
      }
    }, 60_000);
  },
);

describe("FR-106: the wrapper's app-server mode", () => {
  const wrapped = (option: string) =>
    spawnSync(
      process.execPath,
      [
        path.join(ROOT, "scripts/run-with-ci-env.mjs"),
        option,
        "--",
        process.execPath,
        "-e",
        "process.stdout.write(JSON.stringify(process.env))",
      ],
      {
        cwd: tmpdir(),
        encoding: "utf-8",
        env: { ...shell, FRONT_STAMP_KEY: "named", VERCEL_ENV: "preview" },
      },
    );

  it("passes the variables it is told by name, and only those", () => {
    const run = wrapped("--app-server=FRONT_STAMP_KEY");
    expect(run.status, run.stderr).toBe(0);

    const env = environment.parse(JSON.parse(run.stdout));
    expect(plantedNames(env)).toEqual([]);
    expect(env.FRONT_STAMP_KEY).toBe("named");
    expect(env).not.toHaveProperty("VERCEL_ENV");
  });

  it.each([
    "--app-server=",
    "--app-server=FRONT_STAMP_KEY,",
    "--app-server=a b",
  ])("refuses %s, which names no variable, and runs nothing", (option) => {
    const run = wrapped(option);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("Unknown variable name");
    expect(run.stdout).toBe("");
  });
});

describe("FR-106: no browser launcher hands its whole environment on", () => {
  const WHOLE_ENVIRONMENT =
    /\.\.\.\s*process\.env\b|\benv\s*[:=]\s*process\.env\s*[,;}]/g;

  const NOT_AN_APP_SERVER = {
    "scripts/e2e/run-giving-stripe-test-proof.mts": {
      times: 3,
      reason: "the Stripe CLI, which is given the run's own test key",
    },
    "scripts/e2e/run-operator-mfa.mjs": {
      times: 1,
      reason: "a Vitest suite against the local stack; it starts no server",
    },
    "tests/e2e/auth-members-invitations.spec.ts": {
      times: 2,
      reason:
        "a one-shot worker of a journey, inside the environment its runner built",
    },
    "tests/e2e/auth-operator-area.spec.ts": {
      times: 1,
      reason:
        "a one-shot database command of a journey, inside the environment its runner built",
    },
  } satisfies Record<string, { times: number; reason: string }>;

  const launchers = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--",
      ":(glob)playwright*.config.ts",
      ":(glob)apps/*/playwright*.config.ts",
      ":(glob)scripts/e2e/**",
      ":(glob)scripts/cms/**/*e2e*",
      ":(glob)tests/e2e/**/*.ts",
      ":(glob)tests/e2e/**/*.mjs",
      ":(glob)tests/perf/**/*.ts",
      ":(glob)tests/fixtures/**/playwright*.config.ts",
    ],
    { cwd: ROOT, encoding: "utf-8" },
  )
    .split("\0")
    .filter((file) => file !== "" && existsSync(path.join(ROOT, file)));

  it("reads every launcher", () => {
    expect(launchers).toEqual(
      expect.arrayContaining([
        "playwright.config.ts",
        "scripts/cms/run-local-e2e.mjs",
        "scripts/e2e/run-auth-mail.mjs",
        "tests/e2e/helpers/tenant-address.ts",
        "tests/e2e/member-comments.config.ts",
        "tests/e2e/playwright-shared.ts",
      ]),
    );
  });

  it("spreads or passes the shell's environment only where no app server is started", () => {
    const found: Record<string, number> = {};

    for (const file of launchers) {
      const times = [
        ...readFileSync(path.join(ROOT, file), "utf-8").matchAll(
          WHOLE_ENVIRONMENT,
        ),
      ].length;

      if (times > 0) {
        found[file] = times;
      }
    }

    expect(found).toEqual(
      Object.fromEntries(
        Object.entries(NOT_AN_APP_SERVER).map(([file, { times }]) => [
          file,
          times,
        ]),
      ),
    );
  });

  it("every Playwright config that starts a server builds that server's environment here", () => {
    const configs = launchers.filter((file) => {
      const source = readFileSync(path.join(ROOT, file), "utf-8");

      return /\bwebServer\s*:\s*(?!undefined)[[{\w]/.test(source);
    });

    expect(configs.length).toBeGreaterThan(5);

    for (const file of configs) {
      const source = readFileSync(path.join(ROOT, file), "utf-8");
      const reuses = source.includes("playwright.public-release.config");
      expect(reuses || source.includes("playwrightServerEnv("), file).toBe(
        true,
      );
    }
  });

  it("every shell launcher starts its app through the wrapper's app-server mode", () => {
    for (const file of [
      "scripts/github/e2e-dev-server.sh",
      "scripts/e2e/tenant-address-production.sh",
      "scripts/e2e/content-policy-production.sh",
    ]) {
      const joined = readFileSync(path.join(ROOT, file), "utf-8").replaceAll(
        /\\\n\s*/g,
        "",
      );

      const starts = joined
        .split("\n")
        .filter((line) => /-- *bun run --cwd/.test(line));

      expect(starts.length, file).toBeGreaterThan(0);

      for (const line of starts) {
        const option =
          /run-with-ci-env\.mjs (?:(--app-server)|"\$([a-z_]+)") --/.exec(line);

        const [, literal, variable] = option ?? [];
        expect(literal ?? variable, `${file}: ${line}`).toBeDefined();

        const values = joined
          .split("\n")
          .filter((assigned) => assigned.startsWith(`${variable}=`));

        expect(
          literal !== undefined || values.length > 0,
          `${file}: ${variable} is assigned`,
        ).toBe(true);

        for (const value of values) {
          expect(value, file).toMatch(
            /[=](?:--app-server=|"\$\{app_server\},)[A-Z0-9_,]+"?$/,
          );
        }
      }
    }
  });
});
