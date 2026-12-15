import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";

import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterAll, expect, test } from "vitest";

import { MIGRATION_JOBS } from "./migrate-jobs";

const suite =
  "tests/unit/acceptance/issue-2680/cms-publish-restore.realstack.acceptance.test.ts";

const guard = "migrate supplies its database";
const reports = mkdtempSync(join(tmpdir(), "migrate-job-reports-"));

afterAll(() => rmSync(reports, { recursive: true, force: true }));

test.each([...MIGRATION_JOBS, "test-unit"])(
  "%s handles a missing database address",
  (job) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      VITEST: "",
      GITHUB_ACTIONS: "true",
      GITHUB_JOB: job,
    };

    delete env.TENANT_GUARD_IT_ADMIN_DATABASE_URL;
    const reportFile = join(reports, `${job}.json`);

    const result = spawnSync(
      process.execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        suite,
        "--testNamePattern",
        guard,
        "--reporter=json",
        "--outputFile",
        reportFile,
      ],
      { encoding: "utf-8", env },
    );

    const report = JSON.parse(readFileSync(reportFile, "utf-8"));

    const assertion = report.testResults[0].assertionResults.find(
      (candidate: { title: string }) => candidate.title === guard,
    );

    if (MIGRATION_JOBS.includes(job)) {
      expect(assertion?.status).toBe("failed");
      expect(result.status).toBe(1);
    } else {
      expect(assertion?.status).toMatch(/^(pending|skipped)$/);
      expect(result.status).toBe(0);
    }
  },
  120_000,
);

test("test files use the shared migration job guard", () => {
  const literal =
    /\bGITHUB_JOB\b(?:["']\])?\s*[!=]==?\s*["']migrate["']|["']migrate["']\s*[!=]==?\s*(?:process\.env(?:\.|\[["']))?GITHUB_JOB\b/;

  const shared = resolve("tests/unit/helpers/migrate-jobs.ts");

  const files = readdirSync("tests", { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

  expect(
    files.filter(
      (file) =>
        resolve(file) !== shared && literal.test(readFileSync(file, "utf-8")),
    ),
  ).toEqual([]);
});
