import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";

import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, assert, describe, expect, it, test, vi } from "vitest";

import { loadWorkflowDocument } from "./helpers/workflow-yaml";
import { isString } from "./helpers/workflow-values";
import { adminServerLogFile } from "../e2e/helpers/auth-mail";

/**
 * The auth email journeys' dev servers (playwright.auth-mail.config.ts).
 * Mission Control and the missionary workspace serve every signed-in page
 * through their proxy's rewrite of the tenant address (AL-2675, record D-19).
 * On a server bound to a loopback IP literal, Next sends that rewrite out of
 * the server and the proxy answers 500, so those two apps bind the loopback
 * name, resolved IPv4 first, as scripts/github/e2e-dev-server.sh does for CI.
 * They still answer on 127.0.0.1, where the readiness probes and the email
 * links' redirect allowlist expect them.
 */

const { default: config } = await import("../../playwright.auth-mail.config");

function serversOf(loaded: typeof config) {
  const servers = Array.isArray(loaded.webServer)
    ? loaded.webServer
    : [loaded.webServer];

  return servers.map((serverConfig) => {
    assert.isDefined(serverConfig);
    const { url } = serverConfig;
    assert.isDefined(url);

    return { ...serverConfig, url };
  });
}

function server(app: string, loaded: typeof config = config) {
  const servers = serversOf(loaded);
  const found = servers.find((s) => s.command.includes(`apps/${app} `));

  if (!found) {
    throw new Error(`no web server for ${app}`);
  }

  return found;
}

function uploadedPaths(): string[] {
  const uploads: string[] = [];

  for (const file of readdirSync(".github/workflows").filter((name) =>
    /\.ya?ml$/.test(name),
  )) {
    const document = loadWorkflowDocument(`.github/workflows/${file}`);

    for (const job of Object.values(document.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (!(step.uses ?? "").startsWith("actions/upload-artifact")) {
          continue;
        }

        const uploadPath = step.with?.path ?? "";

        if (!isString(uploadPath)) {
          throw new TypeError("Expected a workflow upload path");
        }

        for (const line of uploadPath.split(/\r?\n/)) {
          const entry = line.trim();

          if (entry && !entry.startsWith("!")) {
            uploads.push(entry);
          }
        }
      }
    }
  }

  return uploads;
}

test("caps each auth-mail case at four minutes and gives it one attempt", () => {
  expect(config.timeout).toBeGreaterThan(0);
  expect(config.timeout).toBeLessThanOrEqual(240_000);
  expect(config.retries).toBe(0);
  expect(config.workers).toBe(1);
});

test("summarizes a timed-out mail case with its project and a local-stack rerun", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "mail-summary-"));
  const summary = path.join(scratch, "summary.md");

  try {
    vi.stubEnv("GITHUB_STEP_SUMMARY", summary);
    vi.stubEnv("VITEST_WORKER_ID", undefined);
    vi.resetModules();
    const { default: mail } = await import("../../playwright.auth-mail.config");
    const reporters = mail.reporter;

    if (!Array.isArray(reporters)) {
      throw new TypeError("Expected a list of mail reporters");
    }

    expect(reporters.map(([name]) => path.basename(name))).toEqual([
      "list",
      "guarded-failure-summary.cjs",
    ]);
    const summaryReporter = reporters[1];
    assert.isDefined(summaryReporter);
    const reporterFile = summaryReporter[0];
    expect(reporterFile).toBe(
      path.resolve("scripts/ci/guarded-failure-summary.cjs"),
    );

    const { default: Reporter } =
      await import("../../scripts/ci/guarded-failure-summary.cjs");

    const reporter = new Reporter();
    const file = "tests/e2e/auth-session-cookie.spec.ts";
    await reporter.onBegin(
      { configFile: path.resolve("playwright.auth-mail.config.ts") },
      {
        allTests: () => [
          {
            title: "session cookie round trip",
            outcome: () => "unexpected",
            results: [{ status: "timedOut" }],
            parent: { project: () => ({ name: "auth-mail-admin" }) },
            location: { file: path.resolve(file), line: 25 },
          },
        ],
      },
    );
    await reporter.onEnd({ status: "failed" });
    const text = readFileSync(summary, "utf-8");
    expect(text).toContain("session cookie round trip");
    expect(text).toContain(
      "bun run test:e2e:auth-mail --project 'auth-mail-admin' --retries=0 'tests/e2e/auth-session-cookie.spec.ts:25'",
    );
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    rmSync(scratch, { recursive: true, force: true });
  }
});

describe("the auth email suite's dev servers", () => {
  it.each(["admin", "donor", "missionary"])(
    "binds %s, whose proxy rewrites to its own origin (the tenant address; the donor's not-found page), by the loopback name resolved IPv4 first (record D-19)",
    (app) => {
      const { command, url, env } = server(app);
      expect(command).toMatch(/--hostname localhost$/);
      expect(env?.NODE_OPTIONS ?? "").toContain("--dns-result-order=ipv4first");
      expect(new URL(url).hostname).toBe("127.0.0.1");
    },
  );
});

describe("AL-2671 FR-59: the donor account address journey", () => {
  const donorPort = Number(process.env.AUTH_MAIL_DONOR_PORT || 3105);

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ["1", `account.localhost:${donorPort}`],
    ["", undefined],
  ])(
    "gives the donor server alone its zone when the run asks for it (%j), whatever the shell exports",
    async (asked, zone) => {
      vi.stubEnv("AUTH_MAIL_DONOR_ACCOUNT_ADDRESSES", asked);
      vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.example");
      vi.resetModules();

      const { default: fresh } =
        await import("../../playwright.auth-mail.config");

      expect(server("donor", fresh).env?.DONOR_ACCOUNT_ZONE).toBe(zone);
      expect(server("admin", fresh).env?.DONOR_ACCOUNT_ZONE).toBeUndefined();
      expect(
        server("missionary", fresh).env?.DONOR_ACCOUNT_ZONE,
      ).toBeUndefined();
    },
  );
});

describe("AL-2675 WP2c part 2a, T7: the operator area journey", () => {
  const adminPort = Number(process.env.AUTH_MAIL_ADMIN_PORT || 3130);

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ["**/auth-password-recovery.spec.ts", "an earlier journey"],
    ["**/auth-signup-confirmation.spec.ts", "an earlier journey"],
    ["**/auth-two-organizations.spec.ts", "an earlier journey"],
    ["**/auth-request-scope-reads.spec.ts", "an earlier journey"],
    ["**/auth-crm-reads.spec.ts", "an earlier journey"],
    ["**/auth-member-care.spec.ts", "an earlier journey"],
    ["**/auth-sealed-care.spec.ts", "AL-2899, sealed Member Care cases"],
    ["**/auth-support-reply.spec.ts", "AL-1743, one Support reply by email"],
    [
      "**/auth-worker-record.spec.ts",
      "AL-2678 r2b1, the worker record, from develop with pull request 2833",
    ],
    ["**/auth-members-invitations.spec.ts", "an earlier journey"],
    ["**/auth-agents-settings.spec.ts", "AL-2898, program connections"],
    ["**/auth-sites-settings.spec.ts", "an earlier journey"],
    ["**/auth-operator-area.spec.ts", "AL-2675 WP2c part 2a, this journey"],
    ["**/auth-session-cookie.spec.ts", "AL-2671 N6 pull request 1"],
  ])("runs %s beside the operator area journey (%s)", (pattern) => {
    expect(config.testMatch).toContain(pattern);
  });

  it("gives only Mission Control's server an operations address, its own localhost port", () => {
    expect(server("admin").env?.OPERATIONS_NAMES).toBe(
      `localhost:${adminPort}`,
    );
    expect(server("donor").env?.OPERATIONS_NAMES).toBeUndefined();
    expect(server("missionary").env?.OPERATIONS_NAMES).toBeUndefined();
  });

  it("lets only Mission Control's server take files, for the bank journey", () => {
    const allowed = (app: string) =>
      server(app).env?.UNSCANNED_FILE_UPLOADS_ENABLED;

    expect(allowed("admin")).toBe("true");
    expect(allowed("donor")).toBeUndefined();
    expect(allowed("missionary")).toBeUndefined();
  });

  it("lets only Mission Control's server send Support replies and read the run's signed mail reports", async () => {
    const secret = `whsec_${"c".repeat(32)}`;
    vi.stubEnv("AUTH_MAIL_RESEND_WEBHOOK_SECRET", secret);
    vi.stubEnv("RESEND_API_KEY", "re_from_the_shell");
    vi.resetModules();

    const { default: loaded } =
      await import("../../playwright.auth-mail.config");

    expect(server("admin", loaded).env).toMatchObject({
      SUPPORT_REPLY_SENDING_ENABLED: "true",
      RESEND_API_KEY: "re_fixture_not_a_key",
      RESEND_WEBHOOK_SECRET: secret,
    });

    for (const app of ["donor", "missionary"]) {
      const { env } = server(app, loaded);
      expect(env?.SUPPORT_REPLY_SENDING_ENABLED).toBeUndefined();
      expect(env?.RESEND_API_KEY).toBeUndefined();
      expect(env?.RESEND_WEBHOOK_SECRET).toBeUndefined();
    }
  });

  it("B12: sets its own operations list whatever the shell exports, admitting localhost and not 127.0.0.1", async () => {
    vi.stubEnv("OPERATIONS_NAMES", "evil.example,127.0.0.1:3130");
    vi.resetModules();

    const { default: fresh } =
      await import("../../playwright.auth-mail.config");

    expect(server("admin", fresh).env?.OPERATIONS_NAMES).toBe(
      `localhost:${adminPort}`,
    );
    expect(server("donor", fresh).env?.OPERATIONS_NAMES).toBeUndefined();
    expect(server("missionary", fresh).env?.OPERATIONS_NAMES).toBeUndefined();
  });

  it("F5: gives each server process the operations list the config names, whatever the shell exports, in the environment Playwright 1.63 starts it with (process.env, then the server's env)", async () => {
    vi.stubEnv("OPERATIONS_NAMES", "evil.example,127.0.0.1:3130");
    vi.resetModules();

    const { default: fresh } =
      await import("../../playwright.auth-mail.config");

    const seenBy = (app: string) =>
      spawnSync(
        process.execPath,
        [
          "-e",
          "process.stdout.write(process.env.OPERATIONS_NAMES ?? '<unset>')",
        ],
        {
          encoding: "utf-8",
          env: { ...process.env, ...server(app, fresh).env },
        },
      ).stdout;

    expect(seenBy("admin")).toBe(`localhost:${adminPort}`);
    expect(seenBy("donor")).toBe("<unset>");
    expect(seenBy("missionary")).toBe("<unset>");
  });

  it("R1: keeps the admin server's log, which can hold forwarded browser output, outside every path a workflow uploads", () => {
    const log = adminServerLogFile({ NODE_ENV: "test" });
    expect(log).toBe(".e2e-logs/auth-mail-admin-server.log");
    const uploads = uploadedPaths();
    expect(uploads).toContain("test-results/auth-mail/");

    for (const entry of uploads) {
      if (entry.startsWith(`\${{ runner.temp }}/`)) {
        continue;
      }

      const prefix = entry.replace(/[*?[{$].*$/, "");
      expect(prefix, entry).not.toBe("");
      expect(log.startsWith(prefix), entry).toBe(false);
    }
  });

  it("F6: leaves no page snapshot of the operator journey in the uploaded results, because the journey closes its pages after a failure", () => {
    expect(config.outputDir).toBe("test-results/auth-mail");
    expect(uploadedPaths()).toContain("test-results/auth-mail/");
    const spec = readFileSync("tests/e2e/auth-operator-area.spec.ts", "utf-8");
    expect(spec).toMatch(
      /test\.afterEach\(\s*async\s*\(\{\s*page\s*\},\s*testInfo\)\s*=>\s*(?:await\s+)?closePagesAfterFailure\(testInfo,\s*page\.context\(\)\)/,
    );
  });

  it("mirrors Mission Control's server output to the log file the journey reads, and starts it the same way", () => {
    const { command, env } = server("admin");
    expect(command).toContain(
      "node scripts/e2e/tee-dev-server.mjs bun run --cwd apps/admin dev:playwright",
    );
    expect(command).toMatch(/--hostname localhost$/);
    expect(env?.AUTH_MAIL_ADMIN_LOG_FILE).toBe(
      process.env.AUTH_MAIL_ADMIN_LOG_FILE?.trim() ||
        ".e2e-logs/auth-mail-admin-server.log",
    );

    for (const app of ["donor", "missionary"]) {
      expect(server(app).command).not.toContain("tee-dev-server");
    }
  });
});

describe("AL-2671: the servers send the organization's mail to the journeys' catcher", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("points every server's mail at the catcher's port and gives it the run's sealing key", async () => {
    vi.stubEnv("AUTH_MAIL_MAIL_PORT", "34199");
    vi.stubEnv("AUTH_MAIL_RESEND_ENCRYPTION_KEY", "r".repeat(64));
    vi.resetModules();

    const { default: loaded } =
      await import("../../playwright.auth-mail.config");

    for (const app of ["donor", "admin", "missionary"]) {
      expect(server(app, loaded).env).toMatchObject({
        RESEND_BASE_URL: "http://localhost:34199",
        RESEND_ENCRYPTION_KEY: "r".repeat(64),
      });
    }
  });
});
