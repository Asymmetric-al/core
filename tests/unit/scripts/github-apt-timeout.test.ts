import { assert, describe, expect, it, test } from "vitest";

import {
  aptFixture,
  aptScripts,
  describeLinux,
  installCases,
  malformedTimeouts,
  POSITIVE_INSTALL_TIMEOUT_PATTERN,
  POSITIVE_UPDATE_TIMEOUT_PATTERN,
  readScript,
  TIMEOUT_FLAG,
  updateCalls,
} from "./support/github-apt-fixture";

// Bash fixtures require Linux process and path semantics.
// Exercise the unmodified Bash entrypoints. Only privilege escalation, package
// management, GNU timeout and elapsed time are faked at their process boundaries.
// APT_ETC_DIR selects fixture files; production defaults remain /etc/apt.
// These guards are defense in depth, not a substitute for execution isolation.

function jobBlock(workflow: string, jobId: string): string {
  const jobsStart = workflow.indexOf("jobs:\n");
  expect(jobsStart).toBeGreaterThanOrEqual(0);

  const jobsYaml = workflow.slice(jobsStart);
  const headers = [...jobsYaml.matchAll(/^ {2}([a-z0-9][a-z0-9-]*):/gm)];
  const index = headers.findIndex((match) => match[1] === jobId);
  expect(index).toBeGreaterThanOrEqual(0);

  const header = headers[index];
  assert.isDefined(header);

  const blockStart = header.index;
  const blockEnd = headers[index + 1]?.index ?? jobsYaml.length;

  return jobsYaml.slice(blockStart, blockEnd);
}

function expectJobLevelTimeout(block: string, jobId: string, minutes: number) {
  expect(block).toMatch(
    new RegExp(`^  ${jobId}:\\n(?:  .*\\n)*    timeout-minutes: ${minutes}\\n`),
  );
}

function expectTimeoutWrappedInstall(script: string) {
  expect(script).toMatch(
    /sudo timeout --kill-after=10s "\$\{attempt_timeout\}s" \\\n\s+apt-get install -y/,
  );
  expect(script).toMatch(
    /if ! bounded_apt_install; then\n(?:.*\n)*? {2}bash scripts\/github\/prepare-apt\.sh \|\| refresh_status=\$\?\n(?:.*\n)*? {2}if ! bounded_apt_install; then/,
  );
}

function expectPositiveInstallTimeoutValidatedBeforeRetry(script: string) {
  const defaultIndex = script.indexOf(
    `APT_GET_INSTALL_TIMEOUT_SECONDS="\${APT_GET_INSTALL_TIMEOUT_SECONDS:-240}"`,
  );

  const validationIndex = script.indexOf(POSITIVE_INSTALL_TIMEOUT_PATTERN);
  const retryIndex = script.indexOf("if ! bounded_apt_install; then");

  expect(defaultIndex).toBeGreaterThanOrEqual(0);
  expect(validationIndex).toBeGreaterThan(defaultIndex);
  expect(retryIndex).toBeGreaterThan(validationIndex);
  expect(script).toContain("must be a positive integer");
}

function expectPositiveUpdateTimeoutValidatedBeforeRetry(script: string) {
  const defaultIndex = script.indexOf(
    `APT_GET_TIMEOUT_SECONDS="\${APT_GET_TIMEOUT_SECONDS:-180}"`,
  );

  const validationIndex = script.indexOf(POSITIVE_UPDATE_TIMEOUT_PATTERN);
  const retryIndex = script.indexOf("if ! bounded_apt_get update; then");

  expect(defaultIndex).toBeGreaterThanOrEqual(0);
  expect(validationIndex).toBeGreaterThan(defaultIndex);
  expect(retryIndex).toBeGreaterThan(validationIndex);
  expect(script).toContain(
    "APT_GET_TIMEOUT_SECONDS must be a positive integer",
  );
}

describe("github apt install scripts bound hung metadata fetches", () => {
  it("wraps apt-get update with GNU timeout and retries once", () => {
    const prepare = readScript("scripts/github/prepare-apt.sh");

    expect(prepare).toContain(TIMEOUT_FLAG);
    expect(prepare).toContain('apt-get "$@"');
    expect(prepare).toContain("bounded_apt_get update");
    expect(prepare).toContain("retrying once");
    expect(prepare).toContain("APT_GET_TIMEOUT_SECONDS");
  });

  it("wraps canvas and postgres client installs with a bounded GNU timeout and retries once after refreshing the index", () => {
    const canvas = readScript("scripts/github/install-canvas-deps.sh");
    const postgres = readScript("scripts/github/install-postgresql-client.sh");

    expectTimeoutWrappedInstall(canvas);
    expectTimeoutWrappedInstall(postgres);
    expect(canvas).toContain("APT_GET_INSTALL_TIMEOUT_SECONDS");
    expect(canvas).toContain(":-240");
    expect(canvas).toContain("APT_STEP_TIMEOUT_SECONDS");
    expect(canvas).toContain(":-480");
    expect(canvas).toContain("retrying once");
    expect(postgres).toContain("APT_GET_INSTALL_TIMEOUT_SECONDS");
    expect(postgres).toContain(":-240");
    expect(postgres).toContain("APT_STEP_TIMEOUT_SECONDS");
    expect(postgres).toContain(":-480");
    expect(postgres).toContain("retrying once");
  });

  it("rejects non-positive update timeouts before retrying apt-get update", () => {
    expect.assertions(4);
    expectPositiveUpdateTimeoutValidatedBeforeRetry(
      readScript("scripts/github/prepare-apt.sh"),
    );
  });

  it("rejects non-positive install timeouts before retrying apt-get install", () => {
    const canvas = readScript("scripts/github/install-canvas-deps.sh");
    const postgres = readScript("scripts/github/install-postgresql-client.sh");

    expect.assertions(8);
    expectPositiveInstallTimeoutValidatedBeforeRetry(canvas);
    expectPositiveInstallTimeoutValidatedBeforeRetry(postgres);
  });

  it("caps lint, migrate and smoke jobs and keeps the apt step budget below the smallest pinned job cap", () => {
    const ci = readScript(".github/workflows/ci.yml");
    const integration = readScript(".github/workflows/ci-integration.yml");

    expectJobLevelTimeout(jobBlock(ci, "lint"), "lint", 25);
    expectJobLevelTimeout(jobBlock(integration, "migrate"), "migrate", 50);
    expectJobLevelTimeout(jobBlock(integration, "smoke"), "smoke", 10);

    for (const scriptName of [
      "install-canvas-deps.sh",
      "install-postgresql-client.sh",
    ] as const) {
      const text = readScript(`scripts/github/${scriptName}`);

      const match =
        /APT_STEP_TIMEOUT_SECONDS="\$\{APT_STEP_TIMEOUT_SECONDS:-(\d+)\}"/.exec(
          text,
        );

      assert.isNotNull(match, scriptName);
      expect(Number(match[1])).toBeLessThan(10 * 60);
    }
  });

  it("never weakens apt package signature or TLS verification in any path", () => {
    const forbidden = [
      /--allow-unauthenticated/i,
      /\btrusted\s*=\s*yes\b/i,
      /AllowInsecureRepositories/i,
      /AllowDowngradeToInsecureRepositories/i,
      /--no-check-certificate/i,
      /Acquire::https::Verify-Peer/i,
      /Acquire::https::Verify-Host/i,
    ];

    for (const scriptName of aptScripts) {
      const text = readScript(`scripts/github/${scriptName}`);

      for (const pattern of forbidden) {
        expect(text, `${scriptName} must not match ${pattern}`).not.toMatch(
          pattern,
        );
      }
    }
  });
});

describeLinux("github apt timeout variable validation", () => {
  test.each(malformedTimeouts)(
    "rejects malformed update timeout %j with exit 1, no spawn error, and variable name",
    (value) => {
      const result = aptFixture().run({
        env: { APT_GET_TIMEOUT_SECONDS: value },
      });

      expect({
        status: result.status,
        spawnError: result.error,
        diagnostic: result.stderr.includes(
          "APT_GET_TIMEOUT_SECONDS must be a positive integer",
        ),
        calls: result.calls,
      }).toEqual({
        status: 1,
        spawnError: undefined,
        diagnostic: true,
        calls: [],
      });
    },
  );

  test.each(installCases)(
    "rejects malformed step and install timeouts for %s with exit 1, no spawn error, and variable name",
    (script) => {
      for (const value of malformedTimeouts) {
        const stepRes = aptFixture().run({
          script,
          env: { APT_STEP_TIMEOUT_SECONDS: value },
        });

        expect({
          status: stepRes.status,
          spawnError: stepRes.error,
          diagnostic: stepRes.stderr.includes(
            "APT_STEP_TIMEOUT_SECONDS must be a positive integer",
          ),
          calls: stepRes.calls,
        }).toEqual({
          status: 1,
          spawnError: undefined,
          diagnostic: true,
          calls: [],
        });

        const installRes = aptFixture().run({
          script,
          env: { APT_GET_INSTALL_TIMEOUT_SECONDS: value },
        });

        expect({
          status: installRes.status,
          spawnError: installRes.error,
          diagnostic: installRes.stderr.includes(
            "APT_GET_INSTALL_TIMEOUT_SECONDS must be a positive integer",
          ),
          calls: installRes.calls,
        }).toEqual({
          status: 1,
          spawnError: undefined,
          diagnostic: true,
          calls: updateCalls,
        });
      }
    },
  );

  test.each(["3601", "99999999999999999999"])(
    "rejects out-of-range timeout %s across update, install, step, and deadline variables with exit 1 and variable name",
    (oversized) => {
      const updateRes = aptFixture().run({
        env: { APT_GET_TIMEOUT_SECONDS: oversized },
      });

      const stepRes = aptFixture().run({
        script: "install-canvas-deps.sh",
        env: { APT_STEP_TIMEOUT_SECONDS: oversized },
      });

      const installRes = aptFixture().run({
        script: "install-postgresql-client.sh",
        env: { APT_GET_INSTALL_TIMEOUT_SECONDS: oversized },
      });

      const deadlineRes = aptFixture().run({
        env: { APT_STEP_DEADLINE_SECONDS: "99999999999" },
      });

      expect({
        update: {
          status: updateRes.status,
          error: updateRes.error,
          namesVar: updateRes.stderr.includes("APT_GET_TIMEOUT_SECONDS"),
          noCalls: updateRes.calls.length === 0,
        },
        step: {
          status: stepRes.status,
          error: stepRes.error,
          namesVar: stepRes.stderr.includes("APT_STEP_TIMEOUT_SECONDS"),
          noCalls: stepRes.calls.length === 0,
        },
        install: {
          status: installRes.status,
          error: installRes.error,
          namesVar: installRes.stderr.includes(
            "APT_GET_INSTALL_TIMEOUT_SECONDS",
          ),
          noInstallCalls: installRes.calls.every(
            (call) => !call.includes("apt-get install"),
          ),
        },
        deadline: {
          status: deadlineRes.status,
          error: deadlineRes.error,
          namesVar: deadlineRes.stderr.includes("APT_STEP_DEADLINE_SECONDS"),
          noCalls: deadlineRes.calls.length === 0,
        },
      }).toEqual({
        update: {
          status: 1,
          error: undefined,
          namesVar: true,
          noCalls: true,
        },
        step: {
          status: 1,
          error: undefined,
          namesVar: true,
          noCalls: true,
        },
        install: {
          status: 1,
          error: undefined,
          namesVar: true,
          noInstallCalls: true,
        },
        deadline: {
          status: 1,
          error: undefined,
          namesVar: true,
          noCalls: true,
        },
      });
    },
  );
});
