// AL-2675 (WP2c, part 1): the runner of the operators' second-factor proof
// reads the stack's values from `supabase status`, refuses a stack that is
// not on this machine, and makes the suite fail rather than skip.
import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  SUITE,
  operatorMfaEnvFromStatus,
  runOperatorMfa,
  statusArguments,
} from "../../../scripts/e2e/run-operator-mfa.mjs";
import { localSupabaseStarts } from "../helpers/local-supabase-trigger";
import { loadWorkflowJobs } from "../helpers/workflow-yaml";

const STATUS = [
  'API_URL="http://127.0.0.1:26321"',
  'ANON_KEY="anon-fixture"',
  'SERVICE_ROLE_KEY="service-fixture"',
  'DB_URL="postgresql://postgres:postgres@127.0.0.1:26322/postgres"',
  'MAILPIT_URL="http://127.0.0.1:26324"',
].join("\n");

describe("run-operator-mfa", () => {
  it("bounds both child processes within the ten-minute job step", () => {
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ status: 0, stdout: STATUS })
      .mockReturnValueOnce({ status: 0 });

    expect(runOperatorMfa([], spawn)).toBe(0);
    const timeouts = spawn.mock.calls.map(([, , options]) => options.timeout);
    expect(timeouts).toHaveLength(2);

    for (const timeout of timeouts) {
      expect(timeout).toBeGreaterThan(0);
    }

    expect(timeouts[0] + timeouts[1]).toBeLessThan(600_000);
  });

  it("reports a suite startup error without logging stack credentials", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const spawn = vi
        .fn()
        .mockReturnValueOnce({ status: 0, stdout: STATUS })
        .mockReturnValueOnce({
          status: null,
          error: { code: "ETIMEDOUT", message: STATUS },
        });

      expect(runOperatorMfa([], spawn)).toBe(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining("ETIMEDOUT"));
      expect(error.mock.calls.flat().join(" ")).not.toContain(
        "service-fixture",
      );
    } finally {
      error.mockRestore();
    }
  });

  it("hands the suite the stack's values and requires them", () => {
    expect(operatorMfaEnvFromStatus(STATUS)).toEqual({
      OPERATOR_MFA_API_URL: "http://127.0.0.1:26321",
      OPERATOR_MFA_ANON_KEY: "anon-fixture",
      OPERATOR_MFA_SERVICE_KEY: "service-fixture",
      OPERATOR_MFA_DB_URL:
        "postgresql://postgres:postgres@127.0.0.1:26322/postgres",
      OPERATOR_MFA_REQUIRED: "1",
    });
  });

  it("reads a stack started with --workdir", () => {
    expect(
      statusArguments({ OPERATOR_MFA_SUPABASE_WORKDIR: "/tmp/slot" }),
    ).toEqual(["status", "-o", "env", "--workdir", "/tmp/slot"]);
    expect(statusArguments({})).toEqual(["status", "-o", "env"]);
  });

  it.each([
    ["a missing value", STATUS.replace(/^DB_URL=.*$/m, "")],
    [
      "a hosted API",
      STATUS.replace("127.0.0.1:26321", "abcdefghijklmnopqrst.supabase.co"),
    ],
    [
      "a hosted database",
      STATUS.replace(
        "127.0.0.1:26322",
        "db.abcdefghijklmnopqrst.supabase.co:5432",
      ),
    ],
    [
      "a database address with a routing override",
      STATUS.replace('/postgres"', '/postgres?host=db.example.com"'),
    ],
  ])("refuses %s, naming no value", (_what, status) => {
    let message = "";

    try {
      operatorMfaEnvFromStatus(status);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).not.toBe("");
    expect(message).not.toContain("fixture");
  });

  it("runs the suite that fails without the values, and the suite is not one CI's migrate job picks up", () => {
    expect(SUITE).toBe(
      "tests/unit/acceptance/issue-2675/operator-mfa.localstack.test.ts",
    );
    expect(SUITE).not.toMatch(/\.realstack\.acceptance\.test\.ts$/);
    const suite = readFileSync(SUITE, "utf-8");
    expect(suite).toContain('process.env.OPERATOR_MFA_REQUIRED === "1"');
    expect(suite).toMatch(/test\.runIf\(REQUIRED && !READY\)/);
  });

  it("is run by the Local Supabase Stack workflow after the stack starts, and the stack starts when the runner, the platform scripts, the operator check or the suite changes (D-18, AL-2671 lane A3: read through the pull request trigger, which now starts on every change)", () => {
    const steps = loadWorkflowJobs(".github/workflows/local-supabase.yml")[
      "local-supabase"
    ]!.steps!;

    const compare = steps.findIndex(
      (s) => s.name === "The replay fingerprints exactly as the stack does",
    );

    const proof = steps.findIndex(
      (s) => s.run === "node scripts/e2e/run-operator-mfa.mjs",
    );

    expect(compare).toBeGreaterThan(steps.findIndex((s) => s.id === "stack"));
    expect(proof).toBeGreaterThan(compare);

    for (const path of [
      "scripts/e2e/run-operator-mfa.mjs",
      "scripts/platform/**",
      "packages/api/src/shared/platform-operator.ts",
      "tests/unit/acceptance/issue-2675/operator-mfa.localstack.test.ts",
    ]) {
      expect(localSupabaseStarts(path), path).toBe(true);
    }
  });
});
