import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import ts from "typescript";
import { afterEach, assert, expect, test, vi } from "vitest";

import { CMS_SCOPE } from "../../../scripts/cms/lib/local-data.mjs";
import { localStackStorageKey } from "../../../scripts/e2e/server-env.mjs";
import {
  seedStrictScopeCore,
  seedStrictScopeDocuments,
} from "../../../scripts/cms/lib/scope-seed.mjs";
import StrictCmsReporter, {
  happyFile,
  scopeFile,
} from "../../../scripts/cms/lib/strict-reporter.mjs";
import {
  checkCaseResults,
  manualCases,
  requiredCases,
  runStrictCases,
} from "../../../scripts/cms/lib/strict-cases.mjs";
import { classifyEditorStall } from "../../e2e/helpers/cms-editor-stall";
import {
  checkLedger,
  checkScopeRows,
  requireStrictSettings,
  selectedScopePeople,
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

function makeTempDir() {
  const folder = mkdtempSync(path.join(tmpdir(), "strict-cms-unit-"));
  tempFolders.push(folder);

  return folder;
}

const settings = {
  CI: "1",
  PAYLOAD_DATABASE_URI: db,
  SUPABASE_DB_URL: db,
  NEXT_PUBLIC_SUPABASE_URL: "http://localhost:3900",
  PLAYWRIGHT_ADMIN_BASE_URL: "http://localhost:3902",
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
    ["PLAYWRIGHT_ADMIN_BASE_URL", undefined],
    ["PLAYWRIGHT_ADMIN_BASE_URL", "https://example.org"],
    ["PLAYWRIGHT_BASE_URL", "https://example.org"],
    ["PLAYWRIGHT_MISSIONARY_BASE_URL", "https://example.org"],
    ["E2E_AUTH_BYPASS", "true"],
    ["E2E_SUPABASE_STUB_URL", "http://localhost:9000"],
    ["PLAYWRIGHT_ADMIN_URL", "https://example.org"],
    ["PLAYWRIGHT_DONOR_BASE_URL", "https://example.org"],
    ["PLAYWRIGHT_DONOR_URL", "https://example.org"],
    ["DEMO_PASSWORD", " "],
    ["DEMO_ADMIN_EMAIL", undefined],
  ] as const) {
    expect(() => requireStrictSettings({ ...settings, [key]: value })).toThrow(
      key,
    );
  }
});

test("verify-local enforces non-server strict checks even without CMS_LOCAL_STRICT", () => {
  const folder = makeTempDir();
  const markerFile = path.join(folder, "psql-called.log");
  const driverPath = path.join(folder, "fake-psql.mjs");

  writeFileSync(
    driverPath,
    [
      'import { writeFileSync } from "node:fs";',
      `writeFileSync(${JSON.stringify(markerFile)}, "called");`,
      "process.exit(1);",
    ].join("\n"),
  );

  const binPath = path.join(folder, "fake-psql.sh");

  writeFileSync(
    binPath,
    `#!/usr/bin/env sh\nexec "${process.execPath}" "${driverPath}" "$@"\n`,
    { mode: 0o755 },
  );

  const baseEnv = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "local-anon",
    SUPABASE_SERVICE_ROLE_KEY: "local-service",
    SUPABASE_DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    PAYLOAD_DATABASE_URI:
      "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
    PAYLOAD_SECRET: "local-secret",
    NEXT_PUBLIC_DONOR_URL: "http://127.0.0.1:3000",
    DONOR_APP_URL: "http://127.0.0.1:3000",
    ALLOW_DEMO_ACCOUNTS: "true",
    DEMO_ADMIN_EMAIL: CMS_SCOPE.people.staffB.email,
    DEMO_PASSWORD: "demo-password",
    E2E_AUTH_BYPASS: "false",
    CMS_LOCAL_DEFAULT_TENANT_SLUG: "give-hope-demo",
    PSQL_BIN: binPath,
  };

  for (const [override, expected] of [
    [
      { E2E_SUPABASE_STUB_URL: "http://127.0.0.1:54399" },
      "E2E_SUPABASE_STUB_URL",
    ],
    [{ E2E_AUTH_BYPASS: "true" }, "E2E_AUTH_BYPASS"],
    [
      {
        SUPABASE_DB_URL:
          "postgresql://postgres:postgres@127.0.0.1:54329/postgres",
      },
      "SUPABASE_DB_URL",
    ],
    [{ DEMO_ADMIN_EMAIL: "other@example.test" }, "DEMO_ADMIN_EMAIL"],
    [{ DEMO_PASSWORD: "   " }, "DEMO_PASSWORD"],
    [{ PLAYWRIGHT_ADMIN_URL: "https://example.org" }, "PLAYWRIGHT_ADMIN_URL"],
    [{ PLAYWRIGHT_DONOR_URL: "https://example.org" }, "PLAYWRIGHT_DONOR_URL"],
    [{ NEXT_PUBLIC_DONOR_URL: "https://example.org" }, "NEXT_PUBLIC_DONOR_URL"],
  ] as const) {
    const result = spawnSync(
      process.execPath,
      [path.resolve("scripts/cms/verify-local.mjs")],
      {
        cwd: process.cwd(),
        encoding: "utf-8",
        env: { ...baseEnv, ...override },
      },
    );

    expect(result.status, expected).not.toBe(0);
    expect(result.stderr, expected).toContain(expected);
    expect(existsSync(markerFile), expected).toBe(false);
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

  const rowA1 = {
    ...A1,
    pageId: crypto.randomUUID(),
    menuId: crypto.randomUUID(),
  };

  const rowA2 = {
    ...A2,
    pageId: crypto.randomUUID(),
    menuId: crypto.randomUUID(),
  };

  const rowB1 = {
    ...B1,
    pageId: crypto.randomUUID(),
    menuId: crypto.randomUUID(),
  };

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
  const listed = [...requiredCases, ...manualCases];

  const declared = [scopeFile, happyFile].flatMap((file) =>
    readDeclaredTestTitles(path.join("tests", "e2e", file)).map((title) => ({
      file,
      title,
    })),
  );

  expect(declared).toHaveLength(listed.length);
  expect(declared.filter(({ title }) => title.includes("@manual"))).toEqual(
    manualCases.map(({ file, name }) => ({ file, title: name })),
  );

  for (const { file, title } of declared) {
    const matches = listed.filter(
      (entry) =>
        entry.file === file &&
        (file === scopeFile
          ? title === entry.name
          : title.startsWith(entry.name)),
    );

    expect(matches, `${file} — ${title}`).toHaveLength(1);
  }

  for (const entry of listed) {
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

type ReportedCase = {
  file: string;
  title: string;
  project: string;
  status: string;
  reloads?: number;
  skippedStep?: boolean;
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
          steps: item.skippedStep
            ? [
                {
                  annotations: [],
                  steps: [{ annotations: [{ type: "skip" }], steps: [] }],
                },
              ]
            : [],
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
  const firstCase = requiredCases[0];
  assert.isDefined(firstCase);

  recordWithReporter(
    [
      {
        file: scopeFile,
        title: firstCase.name,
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
        title: firstCase.name,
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

  const [firstPassed] = allPassed;
  assert.isDefined(firstPassed);

  const logSpy = vi.spyOn(console, "log").mockReturnValue(undefined);

  type StrictRunEnv = {
    CMS_LOCAL_RESULTS: string;
    CMS_LOCAL_RUN_ID: string;
  };

  const ok = runStrictCases(settings, [`tests/e2e/${scopeFile}`], {
    run: (_args: string[], childEnv: StrictRunEnv) => {
      recordWithReporter(
        allPassed.map((row, index) => ({
          ...row,
          reloads: index === 0 ? 1 : 0,
        })),
        childEnv,
      );
    },
  });

  const local = [
    ...allPassed,
    ...manualCases.map(({ file, name }) => ({
      file,
      title: name,
      project: "auth-mail-admin",
      status: "passed",
      reloads: 0,
    })),
  ];

  expect(() => checkCaseResults(local)).toThrow("unlisted");
  expect(() => checkCaseResults(allPassed, true)).toThrow(
    "missing or filtered",
  );

  const extended = runStrictCases({ ...settings, CI: undefined }, [], {
    run: (_args: string[], childEnv: StrictRunEnv) => {
      recordWithReporter(local, childEnv);
    },
  });

  expect(extended).toEqual({ passed: local.length, reloads: 0 });
  expect(ok).toEqual({ passed: requiredCases.length, reloads: 1 });
  expect(logSpy).toHaveBeenCalledWith(
    `[ok] ${requiredCases.length} required CMS cases passed once (1 second loads).`,
  );
  expect(logSpy).toHaveBeenCalledWith(
    "Each second load followed a page script failing with net::ERR_NETWORK_CHANGED on an unhydrated editor.",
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
          run: (_args: string[], childEnv: StrictRunEnv) => {
            writeFileSync(childEnv.CMS_LOCAL_RESULTS, content);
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
      run: (_args: string[], childEnv: StrictRunEnv) => {
        writeFileSync(
          childEnv.CMS_LOCAL_RESULTS,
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
      "skipped step in a passing case",
      "was skipped",
      (rows: typeof allPassed) =>
        rows.map((row) =>
          row.file === scopeFile ? { ...row, skippedStep: true } : row,
        ),
    ],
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
    ["repeated", "Found 2", (rows: typeof allPassed) => [...rows, firstPassed]],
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
          run: (_args: string[], childEnv: StrictRunEnv) => {
            recordWithReporter(mutate(allPassed), childEnv);
          },
        }),
      label,
    ).toThrow(expectedError);
  }
});

test("strict scope fixtures and people run only when CMS_LOCAL_STRICT=1", async () => {
  const seedCore = vi.fn(async () => undefined);
  const seedDocs = vi.fn(async () => undefined);
  const verifySites = vi.fn(() => undefined);

  await expect(seedStrictScopeCore(db, {}, seedCore)).resolves.toBe(false);
  expect(seedCore).not.toHaveBeenCalled();

  await expect(
    seedStrictScopeCore(db, { CMS_LOCAL_STRICT: "1" }, seedCore),
  ).resolves.toBe(true);
  expect(seedCore).toHaveBeenCalledExactlyOnceWith(db);

  const summary: Record<string, string> = {};

  await expect(
    seedStrictScopeDocuments({}, db, summary, { seedDocs, verifySites }, {}),
  ).resolves.toBe(false);
  expect(seedDocs).not.toHaveBeenCalled();
  expect(verifySites).not.toHaveBeenCalled();
  expect(summary).toEqual({});

  await expect(
    seedStrictScopeDocuments(
      {},
      db,
      summary,
      { seedDocs, verifySites },
      { CMS_LOCAL_STRICT: "1" },
    ),
  ).resolves.toBe(true);
  expect(seedDocs).toHaveBeenCalledOnce();
  expect(verifySites).toHaveBeenCalledExactlyOnceWith(db);
  expect(summary).toEqual({ "verified scope fixtures": "A1, A2, B1" });

  expect(selectedScopePeople(false)).toEqual(["staffB"]);
  expect(selectedScopePeople(true)).toEqual([
    "staffA",
    "staffB",
    "both",
    "donor",
  ]);

  expect(
    localStackStorageKey({
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_SERVICE_ROLE_KEY: "local-storage-key",
    }),
  ).toBe("local-storage-key");
  expect(
    localStackStorageKey({
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "hosted-storage-key",
    }),
  ).toBeUndefined();
});

test("auth-mail Playwright config leaves browser channel unset", async () => {
  vi.stubEnv("PLAYWRIGHT_CHROME_CHANNEL", "chrome");
  vi.resetModules();

  const { default: config } =
    await import("../../../playwright.auth-mail.config");

  expect(config.use?.channel).toBeUndefined();
});

test("classifyEditorStall reloads once only after a script net::ERR_NETWORK_CHANGED on an unhydrated editor", () => {
  const scriptInterrupted = classifyEditorStall({
    url: "http://localhost:21065/web-studio/collections/pages/1",
    marker: "HarborJuniper",
    hydrated: false,
    disabled: true,
    loadingVisible: true,
    lockNoticeVisible: false,
    failedRequests: [
      "GET /_next/static/chunks/app.js [script] (net::ERR_NETWORK_CHANGED)",
    ],
    consoleErrors: [],
    networkLog: [
      "GET /web-studio/collections/pages/1 [document] -> 200",
      "FAILED GET /_next/static/chunks/app.js [script] (net::ERR_NETWORK_CHANGED)",
    ],
    consoleLog: [],
  });

  expect(scriptInterrupted.action).toBe("reload");
  expect(scriptInterrupted.diagnostic).toContain(
    "Reloading unhydrated HarborJuniper editor at http://localhost:21065/web-studio/collections/pages/1 because a page script failed with net::ERR_NETWORK_CHANGED.",
  );
  expect(scriptInterrupted.diagnostic).toContain(
    "GET /_next/static/chunks/app.js [script] (net::ERR_NETWORK_CHANGED)",
  );

  for (const [label, failedRequests] of [
    ["no network error", []],
    [
      "picture only",
      ["GET /api/media/hero.png [image] (net::ERR_NETWORK_CHANGED)"],
    ],
    [
      "font only",
      ["GET /_next/static/media/inter.woff2 [font] (net::ERR_NETWORK_CHANGED)"],
    ],
    [
      "script 500 without network change",
      ["GET /_next/static/chunks/app.js [script] -> 500"],
    ],
  ] as const) {
    expect(
      () =>
        classifyEditorStall({
          url: "http://localhost:21065/web-studio/collections/pages/1",
          marker: "HarborJuniper",
          hydrated: false,
          disabled: true,
          loadingVisible: true,
          lockNoticeVisible: false,
          failedRequests: [...failedRequests],
          consoleErrors: ["chunk failed"],
          networkLog: [],
          consoleLog: [],
        }),
      label,
    ).toThrow(
      /pages\/1.*hydrated=false.*disabled=true.*scriptNetworkChanged=false.*loading=true.*lockNotice=false.*chunk failed/,
    );
  }

  expect(() =>
    classifyEditorStall({
      url: "http://localhost:21065/web-studio/collections/pages/2",
      marker: "HopeCypress",
      hydrated: true,
      disabled: true,
      loadingVisible: true,
      lockNoticeVisible: true,
      failedRequests: [
        "GET /_next/static/chunks/app.js [script] (net::ERR_NETWORK_CHANGED)",
        "POST /web-studio/api/pages/2 [fetch] -> 500",
      ],
      consoleErrors: ["hydration error"],
      networkLog: [],
      consoleLog: [],
    }),
  ).toThrow(
    /pages\/2.*hydrated=true.*disabled=true.*loading=true.*lockNotice=true.*500.*hydration error/,
  );
});
