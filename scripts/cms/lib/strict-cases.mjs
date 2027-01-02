import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";

import { runCommand } from "./process.mjs";
import { repoRoot } from "./paths.mjs";
import { requireStrictSettings } from "./strict-scope.mjs";

import { happyFile, scopeFile } from "./strict-reporter.mjs";

export { happyFile, scopeFile } from "./strict-reporter.mjs";

export const MAX_SECOND_LOADS = 2;

export const requiredCases = [
  {
    file: scopeFile,
    name: "staff edit, publish, switch organizations and lose access",
  },
  {
    file: scopeFile,
    name: "a signed-in editor can stay with unsaved words, a copied block and a selected page, or leave them behind on a website switch",
  },
  ...[
    "copies a live page into an article draft",
    "bodyless browser deletes",
    "picker lookups load media options",
    "FR-88: a page typed offline",
    "FR-143: what a person types",
    "a publisher fixes one old web address",
    "a publisher sees what happens to old links",
    "FR-88: the browser asks once",
    "the signed-in Reports screen",
    "redirects unauthenticated Web Studio users",
    "returns 404 on retired public CMS routes",
    "loads seeded Web Studio collections",
    "an editor watches preparation across a reload",
    "an editor recovers one picture across lost replies",
    "a publisher qualifies an uploaded picture",
    "an editor uploads an image",
    "moves a published page branch through the real review dialog",
    "a publisher resumes a large move after signing out",
    "a publisher repairs a refused page in the editor and a visitor reads the corrected text",
  ].map((name) => ({ name, file: happyFile })),
];

export const manualCases = [
  "an editor recovers an acknowledged draft in another browser and restores a private version without changing the public page @manual",
  "a publisher adds a page to the public menu by keyboard at 390 and 1440 pixels @manual",
].map((name) => ({ name, file: happyFile }));

const caseResult = z.object({
  file: z.string(),
  title: z.string(),
  project: z.string(),
  status: z.string(),
  reloads: z.number().int().min(0).default(0),
});

const caseReport = z.object({
  runId: z.string().min(1),
  cases: z.array(caseResult),
});

function matchesRequiredCase(row, required) {
  return (
    row.file === required.file &&
    (required.file === scopeFile
      ? row.title === required.name
      : row.title.startsWith(required.name))
  );
}

export function checkCaseResults(input, includeManual = false) {
  const expectedCases = includeManual
    ? [...requiredCases, ...manualCases]
    : requiredCases;

  const results = z.array(caseResult).parse(input);

  for (const row of results) {
    if (row.project !== "auth-mail-admin" || row.status !== "passed") {
      throw new Error(
        `Strict CMS case ${row.title} was ${row.status} in ${row.project}.`,
      );
    }
  }

  const unlisted = results.filter(
    (row) =>
      !expectedCases.some((required) => matchesRequiredCase(row, required)),
  );

  if (unlisted.length > 0) {
    const names = unlisted
      .map((row) => `${row.file} — ${row.title}`)
      .join(", ");

    throw new Error(
      `Strict CMS saw unlisted case result(s): ${names}. Register each case in the strict CMS list.`,
    );
  }

  for (const required of expectedCases) {
    const matches = results.filter((row) => matchesRequiredCase(row, required));

    if (matches.length !== 1) {
      throw new Error(
        `Strict CMS requires one passing auth-mail-admin case for ${required.file} — ${required.name}. Found ${matches.length} (${matches[0]?.status ?? "missing or filtered"}).`,
      );
    }
  }

  if (results.length !== expectedCases.length) {
    throw new Error(
      `Strict CMS expected ${expectedCases.length} case results, found ${results.length}.`,
    );
  }

  const reloads = results.reduce((total, row) => total + row.reloads, 0);

  if (reloads > MAX_SECOND_LOADS) {
    throw new Error(
      `Strict CMS saw ${reloads} second loads (at most ${MAX_SECOND_LOADS} allowed in one run).`,
    );
  }

  return { passed: results.length, reloads };
}

export function readCaseResultsFile(
  file,
  expectedRunId,
  includeManual = false,
) {
  if (!existsSync(file)) {
    throw new Error(`Strict CMS result file is missing (${file}).`);
  }

  const raw = readFileSync(file, "utf-8").trim();

  if (!raw) {
    throw new Error(`Strict CMS result file is empty (${file}).`);
  }

  let parsed;

  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Strict CMS result file is broken JSON (${file}).`, {
      cause: error,
    });
  }

  const report = caseReport.parse(parsed);

  if (report.runId !== expectedRunId) {
    throw new Error(
      "Strict CMS result file belongs to an earlier run and cannot be reused.",
    );
  }

  return checkCaseResults(report.cases, includeManual);
}

function runPlaywrightCommand(playArgs, playEnv) {
  runCommand("run strict CMS cases", process.execPath, playArgs, {
    cwd: repoRoot,
    env: playEnv,
  });
}

export function runStrictCases(env, args, { run = runPlaywrightCommand } = {}) {
  requireStrictSettings(env);
  const folder = mkdtempSync(path.join(tmpdir(), "cms-results-"));
  const file = path.join(folder, "cases.json");
  const runId = randomUUID();

  try {
    run(
      [
        "node_modules/@playwright/test/cli.js",
        "test",
        "-c",
        "playwright.auth-mail.config.ts",
        ...args,
      ],
      {
        ...env,
        CMS_LOCAL_RESULTS: file,
        CMS_LOCAL_RUN_ID: runId,
      },
    );

    const summary = readCaseResultsFile(file, runId, !env.CI);

    console.log(
      `[ok] ${summary.passed} required CMS cases passed once (${summary.reloads} second loads).`,
    );

    if (summary.reloads > 0) {
      console.log(
        "Each second load followed a page script failing with net::ERR_NETWORK_CHANGED on an unhydrated editor.",
      );
    }

    return summary;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
