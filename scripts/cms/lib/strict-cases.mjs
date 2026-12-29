import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";

import { runCommand } from "./process.mjs";
import { repoRoot } from "./paths.mjs";
import { requireStrictSettings } from "./strict-scope.mjs";

import { happyFile, scopeFile } from "./strict-reporter.mjs";

export { happyFile, scopeFile } from "./strict-reporter.mjs";

export const requiredCases = [
  {
    file: scopeFile,
    name: "staff edit, publish, switch organizations and lose access",
  },
  ...[
    "bodyless browser deletes",
    "picker lookups load media options",
    "FR-88: a page typed offline",
    "FR-143: what a person types",
    "FR-88: the browser asks nothing",
    "the signed-in Reports screen",
    "redirects unauthenticated Web Studio users",
    "returns 404 on retired public CMS routes",
    "loads seeded Web Studio collections",
    "an editor uploads an image",
  ].map((name) => ({ name, file: happyFile })),
];

const caseResult = z.object({
  file: z.string(),
  title: z.string(),
  project: z.string(),
  status: z.string(),
});

export function checkCaseResults(input) {
  const results = z.array(caseResult).parse(input);

  for (const row of results) {
    if (row.project !== "auth-mail-admin" || row.status !== "passed") {
      throw new Error(
        `Strict CMS case ${row.title} was ${row.status} in ${row.project}.`,
      );
    }
  }

  for (const { file, name } of requiredCases) {
    const matches = results.filter(
      (row) =>
        row.file === file &&
        (file === scopeFile ? row.title === name : row.title.startsWith(name)),
    );

    if (matches.length !== 1) {
      throw new Error(
        `Strict CMS requires one passing auth-mail-admin case for ${file} — ${name}. Found ${matches.length} (${matches[0]?.status ?? "missing or filtered"}).`,
      );
    }
  }

  return { passed: results.length, reloads: 0 };
}

export function runStrictCases(env, args) {
  requireStrictSettings(env);
  const folder = mkdtempSync(path.join(tmpdir(), "cms-results-"));
  const file = path.join(folder, "cases.json");

  try {
    runCommand(
      "run strict CMS cases",
      process.execPath,
      [
        "node_modules/@playwright/test/cli.js",
        "test",
        "-c",
        "playwright.auth-mail.config.ts",
        ...args,
      ],
      { cwd: repoRoot, env: { ...env, CMS_LOCAL_RESULTS: file } },
    );

    checkCaseResults(JSON.parse(readFileSync(file, "utf-8")));
    console.log(`[ok] ${requiredCases.length} required CMS cases passed once.`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
