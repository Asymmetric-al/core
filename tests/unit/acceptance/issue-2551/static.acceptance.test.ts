import { beforeAll, describe, expect, it, vi } from "vitest";

import { importProfiles } from "@asym/lib/import/profiles";
import type { ImportProfile } from "@asym/lib/import/profiles";

import { migrationSources } from "../issue-2546/source-rules";
import { DOMAIN, repositorySources } from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { selfImportVersion, withSetting } from "./fixtures";
import type { SettingTree } from "./fixtures";
import { profileProblems } from "./profile-rules";
import {
  callerProblems,
  libraryProblems,
  limitProblems,
  selfImportTableProblems,
} from "./reader-rules";

const staff = importProfiles.exact("staff-import", "1");
const everyVersion = [...importProfiles.versions, selfImportVersion];

function later(changes: SettingTree): ImportProfile {
  let profile = withSetting(staff, "version", "2");

  for (const [setting, value] of Object.entries(changes)) {
    profile = withSetting(profile, setting, value);
  }

  return profile;
}

const raised = {
  chunkRows: 200,
  "change.changedValues": [{ setting: "chunkRows", from: 100, to: 200 }],
};

describe("#2551 profile record", () => {
  it("holds for every registered profile and the self-import fixture", () => {
    expect(importProfiles.versions.length).toBeGreaterThan(0);
    expect(profileProblems(importProfiles.versions)).toEqual([]);
    expect(profileProblems([selfImportVersion])).toEqual([]);
  });

  it("accepts a later version that records what it changed", () => {
    expect(profileProblems([staff, later(raised)])).toEqual([]);
  });

  it.each([
    ["no reason", { "change.reason": " " }, "has no reason"],
    ["no evidence", { "change.evidence": [] }, "has no evidence"],
    [
      "no reason for a value",
      { "change.valueReasons.chunkRows": "" },
      "has no reason for chunkRows",
    ],
    [
      "a person's handle as operator",
      { limitOperator: "cobmojo" },
      "names a limit operator that is not a role",
    ],
    [
      "a setting that skips the File safety check",
      { skipFileSafetyCheck: true },
      "has the setting skipFileSafetyCheck",
    ],
    [
      "a scan exception for one type",
      { fileSafety: { txt: "structure_only" } },
      "has the setting fileSafety.txt",
    ],
    [
      "a hold review on a profile that queues",
      { holdReviewDays: 90 },
      "has the setting holdReviewDays",
    ],
    [
      "a refused second job",
      { secondHeavyJob: "refused" },
      "has no holdReviewDays",
    ],
  ])("refuses a version with %s", (_name, changes, problem) => {
    const first = later({ version: "1", ...changes });

    expect(profileProblems([first])).toContain(`staff-import 1 ${problem}`);
  });

  it.each([
    [
      "wrong changed values",
      {
        ...raised,
        "change.changedValues": [{ setting: "chunkRows", from: 100, to: 300 }],
      },
      "records other changed values than it has",
    ],
    [
      "no changed values",
      { chunkRows: 200 },
      "records other changed values than it has",
    ],
    ["nothing changed", {}, "changes nothing"],
    ["a repeated number", { ...raised, version: "1" }, "is out of order"],
    ["a skipped number", { ...raised, version: "3" }, "is out of order"],
  ])("refuses a later version with %s", (_name, changes, problem) => {
    expect(
      profileProblems([staff, later(changes)]).map((found) =>
        found.replace(/^staff-import \d /, ""),
      ),
    ).toContain(problem);
  });

  it.each([
    [
      "no reason for zipFileBytes",
      { "change.valueReasons.zipFileBytes": "" },
      "has no reason for zipFileBytes",
    ],
    [
      "no reason for archive.maxExpandedBytes",
      { "change.valueReasons.archive.maxExpandedBytes": "" },
      "has no reason for archive.maxExpandedBytes",
    ],
    [
      "no reason for switchTotals.maxTotalBytes",
      { "change.valueReasons.switchTotals.maxTotalBytes": "" },
      "has no reason for switchTotals.maxTotalBytes",
    ],
    [
      "no reason for switchTotals.maxTotalRows",
      { "change.valueReasons.switchTotals.maxTotalRows": "" },
      "has no reason for switchTotals.maxTotalRows",
    ],
  ])("refuses a switch-import version with %s", (_name, changes, problem) => {
    let broken = importProfiles.exact("switch-import", "1");

    for (const [setting, value] of Object.entries(changes)) {
      broken = withSetting(broken, setting, value);
    }

    expect(profileProblems([broken])).toContain(`switch-import 1 ${problem}`);
  });
});

describe("#2551 reader code", () => {
  let sources: Sources;

  beforeAll(() => {
    sources = repositorySources();
  });

  const reader = "packages/lib/import/text/reader.ts";
  const workbookReader = "packages/lib/import/xlsx/reader.ts";
  const profiles = "packages/lib/import/profiles/index.ts";
  const phase30 = `${DOMAIN}fixture.ts`;

  const withLine = (file: string, line: string): Sources =>
    new Map([...sources, [file, `${sources.get(file) ?? ""}\n${line}`]]);

  it("states no profile limit and imports no file library", () => {
    expect([...sources.keys()]).toEqual(
      expect.arrayContaining([reader, workbookReader, profiles]),
    );
    expect(limitProblems(sources, everyVersion)).toEqual([]);
    expect(libraryProblems(sources)).toEqual([]);
  });

  it.each([
    [reader, "const limit = 2_000_000_000;"],
    [reader, "const limit = 2 * 1000 ** 3;"],
    [reader, "const limit = 98301;"],
    [workbookReader, "const limit = 50_000_000;"],
    [workbookReader, "const limit = 1_000_000_000;"],
    [workbookReader, "const limit = 100_000_000;"],
    [workbookReader, "const limit = 4096;"],
    [phase30, "export const limit = 16_384;"],
    [phase30, "export const limit = 50 * 1_000_000;"],
    [phase30, "export const limit = 1_000_000_000;"],
    [phase30, "export const limit = 10_000_000_000;"],
    [phase30, "export const limit = 20_000_000;"],
    [phase30, "export const limit = 100_000;"],
    [phase30, "export const limit = 10_000;"],
    [phase30, "export const limit = 1024 * 1024;"],
    [phase30, "export const limit = 20 * 524_288;"],
  ])("refuses a limit written in %s: %s", (file, line) => {
    expect(limitProblems(withLine(file, line), everyVersion)).toEqual([
      expect.stringContaining(`${file}: states the profile limit`),
    ]);
  });

  it("tells the length of a name from a limit of a file", () => {
    const line = (name: string) => `export const ${name} = 120;`;

    expect(
      limitProblems(
        withLine(phase30, line("MAPPING_NAME_LIMIT")),
        everyVersion,
      ),
    ).toEqual([]);
    expect(
      limitProblems(withLine(phase30, line("COLUMN_LIMIT")), everyVersion),
    ).toEqual([`${phase30}: states the profile limit 120`]);
  });

  it.each([
    [phase30, 'import { parse } from "csv-parse/sync";'],
    [phase30, 'import { read } from "xlsx";'],
    [phase30, 'const zip = await import("jszip");'],
    [profiles, 'import { inflateRawSync } from "node:zlib";'],
    [profiles, 'const { unzipSync } = require("fflate");'],
  ])("refuses a file library in %s: %s", (file, line) => {
    expect(libraryProblems(withLine(file, line))).toEqual([
      expect.stringContaining(`${file}: imports`),
    ]);
  });

  it("accepts Core's own CSV writer and shared reader", () => {
    const line =
      'import { readText } from "@asym/lib/import/text"; import "@asym/lib/csv";';

    expect(libraryProblems(withLine(phase30, line))).toEqual([]);
  });

  const outside = "packages/api/src/anything/read-file.ts";

  const caller = (
    body: string,
  ) => `import * as text from "@asym/lib/import/text";
import { proposeSeparator, proposeSeparatorInParts as propose, readFirstRows, readText, readText as read, readTextInParts, readTextInParts as readParts } from "@asym/lib/import/text";
import { readFirstWorkbookRows, readWorkbookInParts, readWorkbookSheets, readWorkbookSheets as sheetsOf } from "@asym/lib/import/xlsx";
import { checkImportArchiveEntry, checkImportFile, createImportProfiles, importProfiles } from "@asym/lib/import/profiles";
import type { ImportArchiveEntryAccepted, ImportFileAccepted } from "@asym/lib/import/profiles";
${body}`;

  const checked =
    'const check = checkImportFile(importProfiles.current("staff-import"), file, fields);';

  const checkedEntry =
    'const entry = checkImportArchiveEntry(importProfiles.current("switch-import"), member, fields);';

  it("finds no caller that goes past the check", () => {
    expect(callerProblems(sources)).toEqual([]);
  });

  it("checks current import targets without resolving unrelated dependencies", () => {
    const file = "packages/lib/run.ts";

    const body =
      'import "./other"; import "./import"; const options = { bounds: 1 };';

    const files = new Map([[file, body]]);
    using has = vi.spyOn(files, "has");

    expect(callerProblems(files)).toEqual([]);

    files.set("packages/lib/import/index.ts", "");
    expect(callerProblems(files)).toEqual([`${file}: sets bounds`]);

    files.set("packages/lib/import.ts", "");
    expect(callerProblems(files)).toEqual([]);

    files.delete("packages/lib/import.ts");
    files.set(file, body.replace("bounds", "maxRows"));
    expect(callerProblems(files)).toEqual([`${file}: sets maxRows`]);

    files.delete("packages/lib/import/index.ts");
    expect(callerProblems(files)).toEqual([]);
    expect(has).not.toHaveBeenCalledWith("packages/lib/other.ts");
  });

  it("includes direct domain importers only while their relative target resolves", () => {
    const file = "packages/api/src/admin/run.ts";

    const body =
      'import "./imports-migration/fixture.js"; import "xlsx"; const limit = 16_384;';

    const files = new Map([
      [file, body],
      ["packages/lib/run.ts", body],
      [phase30, ""],
    ]);

    expect(libraryProblems(files)).toEqual([`${file}: imports xlsx`]);
    expect(limitProblems(files, everyVersion)).toEqual([
      `${file}: states the profile limit 16384`,
    ]);
    expect(limitProblems(files, [])).toEqual([]);

    files.delete(phase30);
    expect(libraryProblems(files)).toEqual([]);
    expect(limitProblems(files, everyVersion)).toEqual([]);
  });

  it.each([
    `${checked} if (check.ok) { readText(source, options, check.target); }`,
    `${checked} if (check.ok) { text.readText(source, options, check.target); }`,
    `${checked} if (check.ok) { readTextInParts(source, options, check.target); }`,
    "const run = (accepted: ImportFileAccepted) => readText(source, options, accepted.target);",
    `${checked} if (check.ok) { readFirstRows(source, options, check.target); }`,
    `${checked} if (check.ok) { readWorkbookSheets(source, check.target); }`,
    `${checked} if (check.ok) { readFirstWorkbookRows(source, sheet, check.target); }`,
    `${checked} if (check.ok) { readWorkbookInParts(source, options, check.target); }`,
    `${checkedEntry} if (entry.ok) { readText(source, options, entry.target); }`,
    `${checkedEntry} if (entry.ok) { readWorkbookInParts(source, options, entry.target); }`,
    "const runEntry = (accepted: ImportArchiveEntryAccepted) => readText(source, options, accepted.target);",
    `${checked} if (check.ok) { propose(source, { fileType: check.type }); }`,
    'const shown = { limit: importProfiles.current("staff-import").maxFileBytes.csv };',
    "const { bounds, maxFileBytes } = profile;",
  ])("accepts a caller that keeps to the check: %s", (body) => {
    for (const file of [phase30, outside]) {
      expect(callerProblems(withLine(file, caller(body)))).toEqual([]);
    }
  });

  const READS = "reads a file with a profile that no check handed out";

  const PROPOSES = "proposes a separator for a file type no check accepted";

  it.each([
    [
      'readText(source, options, { ...importProfiles.current("staff-import"), fields });',
      READS,
    ],
    ["read(source, options, profile);", READS],
    ["text.readText(source, options, profile);", READS],
    ["readTextInParts(source, options, profile);", READS],
    ["readParts(source, options, profile);", READS],
    ["text.readTextInParts(source, options, profile);", READS],
    ["readText(source, options);", READS],
    ["readFirstRows(source, options, profile);", READS],
    ["readWorkbookSheets(source, profile);", READS],
    ["sheetsOf(source, profile);", READS],
    [
      `${checked} if (check.ok) { readWorkbookSheets(source, profile, check.target); }`,
      READS,
    ],
    ["readFirstWorkbookRows(source, sheet, profile);", READS],
    ["readWorkbookInParts(source, options, profile);", READS],
    ['proposeSeparator(source, { fileType: "csv" });', PROPOSES],
    ["propose(source, options);", PROPOSES],
    [
      "text.proposeSeparatorInParts(source, { fileType: file.type });",
      PROPOSES,
    ],
    ["readText(...args);", READS],
    ["readText(source, options, event.target);", READS],
    ["const made = { target }; readText(source, options, made.target);", READS],
    [
      `${checked} const other = (check: Made) => readText(source, options, check.target);`,
      READS,
    ],
    ["const loose = { ...profile, maxFileBytes };", "sets maxFileBytes"],
    ["const loose = { bounds: { ...bounds } };", "sets bounds"],
    ["const loose = { maxExpansionRatio: 9e9 };", "sets maxExpansionRatio"],
    ["const loose = { maxHeldBytes: 9e9 };", "sets maxHeldBytes"],
    ["const loose = { maxRows: 40_000_000 };", "sets maxRows"],
    ['const loose = { "maxSlots": 9e9 };', "sets maxSlots"],
    ['const loose = { ["maxCellBytes"]: 9e9 };', "sets maxCellBytes"],
    ["const loose = { maxColumns: 1_000_000 };", "sets maxColumns"],
    ["const loose = { maxRowBytes: 9e9 };", "sets maxRowBytes"],
    ["const loose = { archive: { ...archive } };", "sets archive"],
    ["const loose = { entryMaxBytes: { csv: 1 } };", "sets entryMaxBytes"],
    ["const loose = { switchTotals: { ...totals } };", "sets switchTotals"],
    ["const loose = { maxTotalBytes: 9e9 };", "sets maxTotalBytes"],
    ["const loose = { maxTotalRows: 9e9 };", "sets maxTotalRows"],
    ["createImportProfiles([loose]);", "makes its own list of profiles"],
  ])("refuses a caller that goes past the check: %s", (body, problem) => {
    for (const file of [phase30, outside]) {
      expect(callerProblems(withLine(file, caller(body)))).toEqual([
        `${file}: ${problem}`,
      ]);
    }
  });

  it("leaves a file that uses neither the reader nor the profiles", () => {
    expect(
      callerProblems(withLine(outside, "export const map = { bounds: 1 };")),
    ).toEqual([]);
  });
});

describe("#2551 Phase 30 migrations", () => {
  it("add no self-import-named custody, plan, run or source table", () => {
    expect(selfImportTableProblems(migrationSources())).toEqual([]);
  });

  it.each([
    [
      "public.self_import_custody",
      "-- Phase 30\nCREATE TABLE public.self_import_custody (id uuid);",
    ],
    [
      "public.imports_migration_self_import_plans",
      "-- P30-F11\nCREATE TABLE public.imports_migration_self_import_plans (id uuid);",
    ],
    [
      "public.missionary_self_import_runs",
      "-- Phase 30\nCREATE TABLE IF NOT EXISTS public.missionary_self_import_runs (id uuid);",
    ],
    [
      "public.self_import_sources",
      "-- imports_migration_\nCREATE TABLE public.self_import_sources (id uuid);",
    ],
    [
      "public.preparation_contacts_runs",
      "-- Phase 30\nCREATE TABLE public.preparation_contacts_runs (id uuid);",
    ],
    [
      "public.self_import_plans",
      "-- Phase 30\nALTER TABLE public.imports_migration_imports RENAME TO self_import_plans;",
    ],
  ])("refuses a Phase 30 migration adding %s", (table, sql) => {
    expect(selfImportTableProblems(new Map([["x.sql", sql]]))).toEqual([
      `x.sql: creates self-import table ${table}`,
    ]);
  });

  it("ignores non-Phase-30 migrations and normal Phase 30 tables", () => {
    expect(
      selfImportTableProblems(
        new Map([
          [
            "p28.sql",
            "-- Phase 28\nCREATE TABLE public.missionary_self_import_runs (id uuid);",
          ],
          [
            "p30.sql",
            "-- Phase 30\nCREATE TABLE public.imports_migration_uploads (id uuid);",
          ],
        ]),
      ),
    ).toEqual([]);
  });
});
