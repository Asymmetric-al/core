import { beforeAll, describe, expect, it } from "vitest";

import { importProfiles } from "@asym/lib/import/profiles";
import type { ImportProfile } from "@asym/lib/import/profiles";

import { DOMAIN, repositorySources } from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { selfImportVersion, withSetting } from "./fixtures";
import type { SettingTree } from "./fixtures";
import { profileProblems } from "./profile-rules";
import { libraryProblems, limitProblems } from "./reader-rules";

const staff = importProfiles.exact("staff-import", "1");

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
    ["a skipped number", { ...raised, version: "3" }, "is out of order"],
  ])("refuses a later version with %s", (_name, changes, problem) => {
    expect(
      profileProblems([staff, later(changes)]).map((found) =>
        found.replace(/^staff-import \d /, ""),
      ),
    ).toContain(problem);
  });
});

describe("#2551 reader code", () => {
  let sources: Sources;

  beforeAll(() => {
    sources = repositorySources();
  });

  const reader = "packages/lib/import/text/reader.ts";
  const profiles = "packages/lib/import/profiles/index.ts";
  const phase30 = `${DOMAIN}fixture.ts`;

  const withLine = (file: string, line: string): Sources =>
    new Map([...sources, [file, `${sources.get(file) ?? ""}\n${line}`]]);

  it("states no profile limit and imports no file library", () => {
    expect([...sources.keys()]).toEqual(
      expect.arrayContaining([reader, profiles]),
    );
    expect(limitProblems(sources, importProfiles.versions)).toEqual([]);
    expect(libraryProblems(sources)).toEqual([]);
  });

  it.each([
    [reader, "const limit = 2_000_000_000;"],
    [reader, "const limit = 2 * 1000 ** 3;"],
    [reader, "const limit = 98301;"],
    [phase30, "export const limit = 16_384;"],
    [phase30, "export const limit = 50 * 1_000_000;"],
  ])("refuses a limit written in %s: %s", (file, line) => {
    expect(
      limitProblems(withLine(file, line), importProfiles.versions),
    ).toEqual([expect.stringContaining(`${file}: states the profile limit`)]);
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
});
