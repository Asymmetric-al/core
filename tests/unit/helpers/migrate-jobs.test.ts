import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";

import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, expect, test } from "vitest";
import { z } from "zod";

import { MIGRATION_JOBS } from "./migrate-jobs";

const suite =
  "tests/unit/acceptance/issue-2680/cms-publish-restore.realstack.acceptance.test.ts";

const guard = "migrate supplies its database";
const reports = mkdtempSync(path.join(tmpdir(), "migrate-job-reports-"));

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
    const reportFile = path.join(reports, `${job}.json`);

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

    const report = z
      .object({
        testResults: z.array(
          z.object({
            assertionResults: z.array(
              z.object({ title: z.string(), status: z.string() }),
            ),
          }),
        ),
      })
      .parse(JSON.parse(readFileSync(reportFile, "utf-8")));

    const assertion = report.testResults[0]?.assertionResults.find(
      (candidate) => candidate.title === guard,
    );

    const migration = MIGRATION_JOBS.includes(job);
    expect(assertion?.status).toMatch(
      migration ? /^failed$/ : /^(pending|skipped)$/,
    );
    expect(result.status).toBe(migration ? 1 : 0);
  },
  120_000,
);

test("test files use the shared migration job guard", () => {
  const literal =
    /\bGITHUB_JOB\b(?:["']\])?\s*[!=]==?\s*["']migrate["']|["']migrate["']\s*[!=]==?\s*(?:process\.env(?:\.|\[["']))?GITHUB_JOB\b/;

  const shared = path.resolve("tests/unit/helpers/migrate-jobs.ts");

  const files = readdirSync("tests", { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));

  expect(
    files.filter(
      (file) =>
        path.resolve(file) !== shared &&
        literal.test(readFileSync(file, "utf-8")),
    ),
  ).toEqual([]);
});
