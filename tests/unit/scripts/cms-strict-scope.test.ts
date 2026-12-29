import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import ts from "typescript";
import { afterEach, expect, test, vi } from "vitest";

import { CMS_SCOPE } from "../../../scripts/cms/lib/local-data.mjs";
import StrictCmsReporter, {
  happyFile,
  scopeFile,
} from "../../../scripts/cms/lib/strict-reporter.mjs";
import {
  checkCaseResults,
  requiredCases,
  runStrictCases,
} from "../../../scripts/cms/lib/strict-cases.mjs";
import {
  checkLedger,
  checkScopeRows,
  requireStrictSettings,
} from "../../../scripts/cms/lib/strict-scope.mjs";

const db = "postgresql://postgres@localhost:3901/postgres";
const tempFolders: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();

  for (const folder of tempFolders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

const settings = {
  PAYLOAD_DATABASE_URI: db,
  SUPABASE_DB_URL: db,
  NEXT_PUBLIC_SUPABASE_URL: "http://localhost:3900",
  CMS_BASE_URL: "http://localhost:3902",
  PLAYWRIGHT_BASE_URL: "http://localhost:3903",
  PLAYWRIGHT_MISSIONARY_BASE_URL: "http://localhost:3904",
  E2E_AUTH_BYPASS: "false",
  DEMO_ADMIN_EMAIL: "demo-owner@givehope.test",
  DEMO_PASSWORD: "demo-password",
};

test("requires live sign-in and the same local database before probing anything", () => {
  expect(requireStrictSettings(settings)).toEqual({
    database: db,
    adminEmail: CMS_SCOPE.people.staffB.email,
  });

  for (const [key, value] of [
    ["SUPABASE_DB_URL", db.replace("3901", "3909")],
    ["CMS_BASE_URL", "https://example.org"],
    ["PLAYWRIGHT_BASE_URL", "https://example.org"],
    ["PLAYWRIGHT_MISSIONARY_BASE_URL", "https://example.org"],
    ["E2E_AUTH_BYPASS", "true"],
    ["E2E_SUPABASE_STUB_URL", "http://localhost:9000"],
    ["PLAYWRIGHT_ADMIN_BASE_URL", "https://example.org"],
    ["DEMO_PASSWORD", " "],
    ["DEMO_ADMIN_EMAIL", undefined],
  ] as const) {
    expect(() => requireStrictSettings({ ...settings, [key]: value })).toThrow(
      key,
    );
  }
});

test.each(["Core", "Payload"])(
  "a missing middle migration stops %s even when the latest ran",
  (side) => {
    expect(() => checkLedger(side, ["a", "b", "c"], ["a", "c"])).toThrow(
      `${side} migration b`,
    );
  },
);

test("two sites in one organization and one in another cannot trade documents or lose a menu", () => {
  const { A1, A2, B1 } = CMS_SCOPE.sites;
  expect(A1.tenantId).toBe(A2.tenantId);
  expect(B1.tenantId).not.toBe(A1.tenantId);
  expect(new Set([A1.siteId, A2.siteId, B1.siteId]).size).toBe(3);

  const [rowA1, rowA2, rowB1] = Object.values(CMS_SCOPE.sites).map((site) => ({
    ...site,
    pageId: crypto.randomUUID(),
    menuId: crypto.randomUUID(),
  }));

  const rows = [rowA1, rowA2, rowB1];

  expect(checkScopeRows(rows)).toEqual({ A1: rowA1, A2: rowA2, B1: rowB1 });
  expect(() => checkScopeRows(rows.slice(1))).toThrow("A1");
  expect(() => checkScopeRows([...rows, rowA1])).toThrow("A1");
  expect(() =>
    checkScopeRows(rows.map((row) => ({ ...row, tenantId: B1.tenantId }))),
  ).toThrow("A1");
  expect(() =>
    checkScopeRows(rows.map((row) => ({ ...row, menuId: null }))),
  ).toThrow("A1");
  expect(() =>
    checkScopeRows([
      { ...rowA1, marker: rowA2.marker },
      { ...rowA2, marker: rowA1.marker },
      rowB1,
    ]),
  ).toThrow("A1");
  expect(() =>
    checkScopeRows([
      { ...rowA1, mediaId: rowA2.mediaId },
      { ...rowA2, mediaId: rowA1.mediaId },
      rowB1,
    ]),
  ).toThrow("A1");
  expect(() =>
    checkScopeRows([
      {
        ...rowA1,
        marker: rowA2.marker,
        mediaId: rowA2.mediaId,
        pageId: rowA2.pageId,
      },
      {
        ...rowA2,
        marker: rowA1.marker,
        mediaId: rowA1.mediaId,
        pageId: rowA1.pageId,
      },
      rowB1,
    ]),
  ).toThrow("A1");
  expect(() =>
    checkScopeRows([rowA1, { ...rowA2, pageId: rowA1.pageId }, rowB1]),
  ).toThrow("page");
  expect(() =>
    checkScopeRows([rowA1, { ...rowA2, menuId: rowA1.menuId }, rowB1]),
  ).toThrow("menu");
  expect(() =>
    checkScopeRows([rowA1, rowA2, { ...rowB1, pageId: rowA1.pageId }]),
  ).toThrow("page");
  expect(() =>
    checkScopeRows([rowA1, rowA2, { ...rowB1, menuId: rowA1.menuId }]),
  ).toThrow("menu");
});

test("the strict runner rejects a missing, skipped, filtered, duplicated, unlisted or misdirected case", () => {
  const passed = requiredCases.map(({ file, name }) => ({
    file,
    title: name,
    status: "passed",
    project: "auth-mail-admin",
  }));

  expect(checkCaseResults(passed)).toEqual({
    passed: requiredCases.length,
    reloads: 0,
  });

  for (const change of [
    { status: "skipped" },
    { status: "failed" },
    { project: "auth-mail-donor" },
    { title: "different case" },
  ]) {
    expect(() =>
      checkCaseResults(
        passed.map((row, index) => (index === 0 ? { ...row, ...change } : row)),
      ),
    ).toThrow("Strict CMS");
  }

  expect(() =>
    checkCaseResults([
      ...passed,
      { ...passed[0], title: "unlisted passing case", status: "passed" },
    ]),
  ).toThrow("unlisted passing case");

  expect(() =>
    checkCaseResults([
      ...passed,
      { ...passed[0], title: "a new case", status: "skipped" },
    ]),
  ).toThrow("Strict CMS");

  expect(() => checkCaseResults(passed.slice(1))).toThrow("Strict CMS");
  expect(() => checkCaseResults([...passed, ...passed])).toThrow("Strict CMS");

  expect(
    checkCaseResults(
      passed.map((row, index) => ({
        ...row,
        reloads: index < 2 ? 1 : 0,
      })),
    ),
  ).toEqual({
    passed: requiredCases.length,
    reloads: 2,
  });

  const overLimitReloads = [2, 1];

  expect(() =>
    checkCaseResults(
      passed.map((row, index) => ({
        ...row,
        reloads: overLimitReloads[index] ?? 0,
      })),
    ),
  ).toThrow("second loads");
});

function readDeclaredTestTitles(filePath: string) {
  const source = ts.createSourceFile(
    filePath,
    readFileSync(filePath, "utf-8"),
    ts.ScriptTarget.Latest,
    true,
  );

  const titles: string[] = [];

  const testModifiers = new Set(["only", "skip", "fixme", "fail"]);

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;

      const isCaseCall =
        (ts.isIdentifier(callee) && callee.text === "test") ||
        (ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(callee.expression) &&
          callee.expression.text === "test" &&
          testModifiers.has(callee.name.text));

      const firstArg = node.arguments[0];

      if (
        isCaseCall &&
        firstArg &&
        (ts.isStringLiteral(firstArg) ||
          ts.isNoSubstitutionTemplateLiteral(firstArg))
      ) {
        titles.push(firstArg.text);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  return titles;
}

test("requiredCases matches every test title declared in both strict CMS spec files", () => {
  const declared = [scopeFile, happyFile].flatMap((file) =>
    readDeclaredTestTitles(path.join("tests", "e2e", file)).map((title) => ({
      file,
      title,
    })),
  );

  expect(declared).toHaveLength(requiredCases.length);

  for (const { file, title } of declared) {
    const matches = requiredCases.filter(
      (entry) =>
        entry.file === file &&
        (file === scopeFile
          ? title === entry.name
          : title.startsWith(entry.name)),
    );

    expect(matches, `${file} — ${title}`).toHaveLength(1);
  }

  for (const entry of requiredCases) {
    const matches = declared.filter(
      (item) =>
        item.file === entry.file &&
        (entry.file === scopeFile
          ? item.title === entry.name
          : item.title.startsWith(entry.name)),
    );

    expect(matches, `${entry.file} — ${entry.name}`).toHaveLength(1);
  }
});

function makeTempDir() {
  const folder = mkdtempSync(path.join(tmpdir(), "strict-cms-unit-"));
  tempFolders.push(folder);

  return folder;
}

type ReportedCase = {
  file: string;
  title: string;
  project: string;
  status: string;
  reloads?: number;
};

function recordWithReporter(
  cases: ReportedCase[],
  env: { CMS_LOCAL_RESULTS?: string; CMS_LOCAL_RUN_ID?: string },
) {
  const previousResults = process.env.CMS_LOCAL_RESULTS;
  const previousRunId = process.env.CMS_LOCAL_RUN_ID;

  if (env.CMS_LOCAL_RESULTS === undefined) {
    delete process.env.CMS_LOCAL_RESULTS;
  } else {
    process.env.CMS_LOCAL_RESULTS = env.CMS_LOCAL_RESULTS;
  }

  if (env.CMS_LOCAL_RUN_ID === undefined) {
    delete process.env.CMS_LOCAL_RUN_ID;
  } else {
    process.env.CMS_LOCAL_RUN_ID = env.CMS_LOCAL_RUN_ID;
  }

  try {
    const reporter = new StrictCmsReporter();

    for (const item of cases) {
      reporter.onTestEnd(
        {
          location: { file: path.join("tests", "e2e", item.file) },
          title: item.title,
          parent: { project: () => ({ name: item.project }) },
          annotations: [],
        },
        {
          status: item.status,
          annotations: Array.from({ length: item.reloads ?? 0 }, () => ({
            type: "reload",
            description: "unhydrated",
          })),
        },
      );
    }

    reporter.onEnd();
  } finally {
    if (previousResults === undefined) {
      delete process.env.CMS_LOCAL_RESULTS;
    } else {
      process.env.CMS_LOCAL_RESULTS = previousResults;
    }

    if (previousRunId === undefined) {
      delete process.env.CMS_LOCAL_RUN_ID;
    } else {
      process.env.CMS_LOCAL_RUN_ID = previousRunId;
    }
  }
}

test("StrictCmsReporter writes only strict CMS specs, counts reloads and fails closed when output is unwritable", () => {
  const folder = makeTempDir();
  const outputFile = path.join(folder, "cases.json");

  recordWithReporter(
    [
      {
        file: scopeFile,
        title: requiredCases[0].name,
        project: "auth-mail-admin",
        status: "passed",
        reloads: 1,
      },
      {
        file: "auth-password-recovery.spec.ts",
        title: "unrelated auth spec",
        project: "auth-mail-admin",
        status: "passed",
        reloads: 5,
      },
    ],
    { CMS_LOCAL_RESULTS: outputFile, CMS_LOCAL_RUN_ID: "run-123" },
  );

  expect(JSON.parse(readFileSync(outputFile, "utf-8"))).toEqual({
    runId: "run-123",
    cases: [
      {
        file: scopeFile,
        title: requiredCases[0].name,
        project: "auth-mail-admin",
        status: "passed",
        reloads: 1,
      },
    ],
  });

  expect(() =>
    recordWithReporter([], { CMS_LOCAL_RESULTS: undefined }),
  ).toThrow("CMS_LOCAL_RESULTS");

  const blocked = path.join(folder, "directory-not-file");
  mkdirSync(blocked);

  expect(() =>
    recordWithReporter([], {
      CMS_LOCAL_RESULTS: blocked,
      CMS_LOCAL_RUN_ID: "run-456",
    }),
  ).toThrow(/EISDIR|directory/i);
});

test("runStrictCases prints second loads on success and fails closed on missing, empty, broken, old, crashed, skipped, filtered, renamed, repeated or over-reloaded runs", () => {
  const allPassed = requiredCases.map(({ file, name }) => ({
    file,
    title: name,
    project: "auth-mail-admin",
    status: "passed",
    reloads: 0,
  }));

  const logSpy = vi.spyOn(console, "log").mockReturnValue(undefined);

  const ok = runStrictCases(settings, [`tests/e2e/${scopeFile}`], {
    run: (_label, _cmd, _args, options) => {
      recordWithReporter(
        allPassed.map((row, index) => ({
          ...row,
          reloads: index === 0 ? 1 : 0,
        })),
        options.env,
      );
    },
  });

  expect(ok).toEqual({ passed: requiredCases.length, reloads: 1 });
  expect(logSpy).toHaveBeenCalledWith(
    `[ok] ${requiredCases.length} required CMS cases passed once (1 second loads).`,
  );

  expect(() =>
    runStrictCases(settings, [], {
      run: () => undefined,
    }),
  ).toThrow("missing");

  for (const [content, expectedError] of [
    ["", "empty"],
    ["   ", "empty"],
    ["[]", "expected object"],
    ["{broken", "broken JSON"],
    ['{"runId":1}', "expected string"],
  ] as const) {
    expect(
      () =>
        runStrictCases(settings, [], {
          run: (_label, _cmd, _args, options) => {
            writeFileSync(options.env.CMS_LOCAL_RESULTS, content);
          },
        }),
      `content=${content}`,
    ).toThrow(expectedError);
  }

  const staleFolder = makeTempDir();
  const staleFile = path.join(staleFolder, "old-cases.json");

  recordWithReporter(allPassed, {
    CMS_LOCAL_RESULTS: staleFile,
    CMS_LOCAL_RUN_ID: "old-run-id",
  });

  expect(() =>
    runStrictCases({ ...settings, CMS_LOCAL_RESULTS: staleFile }, [], {
      run: () => undefined,
    }),
  ).toThrow("missing");

  expect(() =>
    runStrictCases(settings, [], {
      run: (_label, _cmd, _args, options) => {
        writeFileSync(
          options.env.CMS_LOCAL_RESULTS,
          readFileSync(staleFile, "utf-8"),
        );
      },
    }),
  ).toThrow("earlier run");

  expect(() =>
    runStrictCases(settings, [], {
      run: () => {
        throw new Error("StrictCmsReporter crashed in onEnd");
      },
    }),
  ).toThrow("crashed");

  for (const [label, expectedError, mutate] of [
    [
      "skipped",
      "was skipped",
      (rows: typeof allPassed) =>
        rows.map((row, index) =>
          index === 0 ? { ...row, status: "skipped" } : row,
        ),
    ],
    [
      "filtered",
      "missing or filtered",
      (rows: typeof allPassed) => rows.slice(1),
    ],
    [
      "renamed",
      "renamed strict case",
      (rows: typeof allPassed) =>
        rows.map((row, index) =>
          index === 0 ? { ...row, title: "renamed strict case" } : row,
        ),
    ],
    ["repeated", "Found 2", (rows: typeof allPassed) => [...rows, rows[0]]],
    [
      "over-reloaded",
      "second loads",
      (rows: typeof allPassed) =>
        rows.map((row, index) => ({
          ...row,
          reloads: index === 0 ? 3 : 0,
        })),
    ],
  ] as const) {
    expect(
      () =>
        runStrictCases(settings, [], {
          run: (_label, _cmd, _args, options) => {
            recordWithReporter(mutate(allPassed), options.env);
          },
        }),
      label,
    ).toThrow(expectedError);
  }
});
