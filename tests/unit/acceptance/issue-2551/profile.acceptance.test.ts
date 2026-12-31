import { afterEach, describe, expect, it, test, vi } from "vitest";

import {
  checkImportArchiveEntry,
  checkImportFile,
  checkSwitchTotals,
  createImportProfiles,
  importFileTooLargeText,
  importProfiles,
  switchTotalsExceededText,
} from "@asym/lib/import/profiles";
import type {
  ImportArchiveEntryType,
  ImportFileType,
  ImportProfile,
} from "@asym/lib/import/profiles";
import type {
  ImportTargetProfile,
  ImportTextSource,
} from "@asym/lib/import/text";

import { comma, sourceOf } from "../issue-2083/fixtures";
import { recordedReader } from "../issue-3649/in-parts";
import { fields, selfImportVersion, settingsIn, withSetting } from "./fixtures";

const { readText, expectSameInParts } = recordedReader();

afterEach(expectSameInParts);

const staff = importProfiles.exact("staff-import", "1");
const staffWorkbook = importProfiles.exact("staff-import", "3");

const TWO_GB = 2_000_000_000;
const FIFTY_MB = 50_000_000;
const ONE_GB = 1_000_000_000;
const TEN_GB = 10_000_000_000;
const TWENTY_MILLION = 20_000_000;

function openFile(
  reader: typeof readText,
  profile: ImportProfile,
  file: { readonly type: ImportFileType; readonly sizeBytes: number },
  source: ImportTextSource,
) {
  const check = checkImportFile(profile, file, fields);

  return check.ok ? reader(source, comma, check.target) : check;
}

const readStaff = (content: string) => {
  const source = sourceOf(content);

  return openFile(
    readText,
    staff,
    { type: "csv", sizeBytes: source.bytes.length },
    source,
  );
};

test("bounds new staff files at the measured row count without changing older files or column limits", () => {
  const prior = importProfiles.exact("staff-import", "3");
  const current = importProfiles.current("staff-import");
  expect(prior.bounds.maxRows).toBe(20_000_000);
  expect(current.version).toBe("4");
  expect(current.bounds).toEqual({ ...prior.bounds, maxRows: 100_000 });
  expect(current.workbook).toEqual(prior.workbook);
});

describe("#2551 staff-import version 1", () => {
  it("holds exactly the values it was registered with", () => {
    const { change: _change, ...settings } = importProfiles.exact(
      "staff-import",
      "1",
    );

    expect(settings).toEqual({
      id: "staff-import",
      version: "1",
      purpose: "everyday-import",
      maxFileBytes: {
        csv: 2_000_000_000,
        tsv: 2_000_000_000,
        txt: 2_000_000_000,
        xlsx: 50_000_000,
      },
      bounds: {
        maxRows: 20_000_000,
        maxSlots: 2_000_000_000,
        maxCellBytes: 98_301,
        maxColumns: 16_384,
      },
      chunkRows: 100,
      leaseSeconds: 120,
      secondHeavyJob: "waiting_to_start",
      limitOperator: "phase_30_product_owner",
    });
  });

  it("is registered beside switch-import and the profiles of Accounting, and holds no fields", () => {
    expect(importProfiles.versions.map(({ id }) => id)).toEqual([
      "staff-import",
      "staff-import",
      "staff-import",
      "staff-import",
      "switch-import",
      "bank-statement",
      "opening-lines",
    ]);
    expect(staff).not.toHaveProperty("fields");
  });

  it("makes a second heavy job wait in every version", () => {
    const versions = importProfiles.versions.filter(
      ({ id }) => id === "staff-import",
    );

    expect(versions.length).toBeGreaterThan(0);
    expect(versions.map(({ secondHeavyJob }) => secondHeavyJob)).toEqual(
      versions.map(() => "waiting_to_start"),
    );
  });
});

describe("#2551 switch-import version 1", () => {
  const switchImport = () => importProfiles.exact("switch-import", "1");

  it("holds exactly the values it was registered with", () => {
    const { change: _change, ...settings } = switchImport();

    expect(settings).toEqual({
      id: "switch-import",
      version: "1",
      purpose: "switch-import",
      maxFileBytes: {
        csv: TWO_GB,
        tsv: TWO_GB,
        txt: TWO_GB,
        xlsx: FIFTY_MB,
        zip: TEN_GB,
      },
      bounds: {
        maxRows: TWENTY_MILLION,
        maxSlots: TWO_GB,
        maxCellBytes: 98_301,
        maxColumns: 16_384,
        maxRowBytes: 1_048_576,
      },
      workbook: {
        maxMembers: 4096,
        maxExpandedBytes: ONE_GB,
        maxExpansionRatio: 100,
        maxHeldBytes: 268_435_456,
        maxRowBytes: 1_048_576,
        maxXmlDepth: 32,
        maxXmlAttributes: 64,
        maxXmlPrefixes: 64,
        maxNameLength: 255,
        maxFormatLength: 255,
        maxMergedAreas: 100_000,
        maxFormulaAreas: 100_000,
        maxFilledSlots: 100_000_000,
        maxTextBytes: TWO_GB,
      },
      archive: {
        maxMembers: 4096,
        maxNameLength: 255,
        maxExpandedBytes: TEN_GB,
        maxExpansionRatio: 100,
      },
      switchTotals: {
        maxTotalBytes: TEN_GB,
        maxTotalRows: TWENTY_MILLION,
      },
      chunkRows: 100,
      leaseSeconds: 120,
      secondHeavyJob: "waiting_to_start",
      limitOperator: "phase_30_product_owner",
    });
    expect(importProfiles.current("switch-import")).toBe(switchImport());
    expect(switchImport()).not.toHaveProperty("fields");
  });

  it("makes a second heavy job wait in every version", () => {
    const versions = importProfiles.versions.filter(
      ({ id }) => id === "switch-import",
    );

    expect(versions.length).toBeGreaterThan(0);
    expect(versions.map(({ secondHeavyJob }) => secondHeavyJob)).toEqual(
      versions.map(() => "waiting_to_start"),
    );
  });

  it.each([
    ["csv", TWO_GB],
    ["tsv", TWO_GB],
    ["txt", TWO_GB],
    ["xlsx", FIFTY_MB],
    ["zip", TEN_GB],
  ] as const)(
    "accepts a %s file at exactly %i bytes and refuses one byte more",
    (type, limitBytes) => {
      const profile = switchImport();

      const accepted = checkImportFile(
        profile,
        { type, sizeBytes: limitBytes },
        fields,
      );

      expect(accepted).toMatchObject({
        ok: true,
        profileId: "switch-import",
        profileVersion: "1",
        type,
        sizeBytes: limitBytes,
        limitBytes,
      });

      const refused = checkImportFile(
        profile,
        { type, sizeBytes: limitBytes + 1 },
        fields,
      );

      expect(refused).toEqual({
        ok: false,
        code: "file_too_large",
        profileId: "switch-import",
        profileVersion: "1",
        type,
        sizeBytes: limitBytes + 1,
        limitBytes,
      });
    },
  );
});

describe("#1086 bank-statement version 1", () => {
  it("holds exactly the values it was registered with", () => {
    const { change: _change, ...settings } = importProfiles.exact(
      "bank-statement",
      "1",
    );

    expect(settings).toEqual({
      id: "bank-statement",
      version: "1",
      purpose: "bank-statement",
      maxFileBytes: {
        csv: 15_728_640,
        tsv: 15_728_640,
        txt: 15_728_640,
        xlsx: 15_728_640,
      },
      bounds: {
        maxRows: 50_000,
        maxSlots: 2_000_000,
        maxCellBytes: 8192,
        maxColumns: 120,
      },
      chunkRows: 50_000,
      leaseSeconds: 60,
      secondHeavyJob: "waiting_to_start",
      limitOperator: "phase_20_product_owner",
    });
  });
});

describe("#3702 opening-lines version 1", () => {
  it("holds exactly the values it was registered with", () => {
    const { change: _change, ...settings } = importProfiles.exact(
      "opening-lines",
      "1",
    );

    expect(settings).toEqual({
      id: "opening-lines",
      version: "1",
      purpose: "opening-lines",
      maxFileBytes: {
        csv: 2_097_152,
        tsv: 2_097_152,
        txt: 2_097_152,
        xlsx: 2_097_152,
      },
      bounds: {
        maxRows: 501,
        maxSlots: 20_040,
        maxCellBytes: 4096,
        maxColumns: 40,
      },
      chunkRows: 501,
      leaseSeconds: 60,
      secondHeavyJob: "waiting_to_start",
      limitOperator: "phase_20_product_owner",
    });
  });
});

describe("#2551 the check before a file is read", () => {
  it.each(["csv", "tsv", "txt"] as const)(
    "accepts a %s file of exactly 2 GB and refuses one byte more",
    (type) => {
      const facts = {
        profileId: "staff-import",
        profileVersion: "1",
        type,
        limitBytes: TWO_GB,
      };

      expect(
        checkImportFile(staff, { type, sizeBytes: TWO_GB }, fields),
      ).toEqual({
        ok: true,
        ...facts,
        sizeBytes: TWO_GB,
        target: {
          id: "staff-import",
          version: "1",
          purpose: "everyday-import",
          fields,
          bounds: staff.bounds,
        },
      });
      expect(
        checkImportFile(staff, { type, sizeBytes: 2_000_000_001 }, fields),
      ).toEqual({
        ok: false,
        code: "file_too_large",
        ...facts,
        sizeBytes: 2_000_000_001,
      });
    },
  );

  it("holds an XLSX file to 50 MB and hands out no reader profile for it", () => {
    const facts = {
      ok: false,
      profileId: "staff-import",
      profileVersion: "1",
      type: "xlsx",
      limitBytes: 50_000_000,
    };

    expect(
      checkImportFile(staff, { type: "xlsx", sizeBytes: 50_000_000 }, fields),
    ).toEqual({ ...facts, code: "format_not_readable", sizeBytes: 50_000_000 });
    expect(
      checkImportFile(staff, { type: "xlsx", sizeBytes: 50_000_001 }, fields),
    ).toEqual({ ...facts, code: "file_too_large", sizeBytes: 50_000_001 });
  });

  it("calls no reader after a refusal", () => {
    const reader = vi.fn(readText);
    const source = sourceOf("Name\nAna");

    openFile(reader, staff, { type: "csv", sizeBytes: TWO_GB + 1 }, source);
    openFile(reader, staff, { type: "xlsx", sizeBytes: 1 }, source);

    expect(reader).not.toHaveBeenCalled();
  });

  it("gives the reader exactly the limits of the profile", () => {
    const reader = vi.fn(readText);
    const source = sourceOf("Name\nAna");

    openFile(reader, staff, { type: "csv", sizeBytes: 8 }, source);

    expect(reader).toHaveBeenCalledExactlyOnceWith(
      source,
      comma,
      expect.objectContaining({
        bounds: {
          maxRows: 20_000_000,
          maxSlots: 2_000_000_000,
          maxCellBytes: 98_301,
          maxColumns: 16_384,
        },
      }),
    );
  });

  it("reads a full Excel cell and refuses one byte more", () => {
    const full = "€".repeat(32_767);

    expect(readStaff(`Name\n${full}`)).toMatchObject({ ok: true });
    expect(readStaff(`Name\n${full}a`)).toEqual({
      ok: false,
      code: "cell_exceeded",
    });
  });

  it("reads 16,384 columns and refuses one more", () => {
    const header = (columns: number) =>
      Array.from({ length: columns }, () => "a").join(",");

    expect(readStaff(header(16_384))).toMatchObject({ ok: true });
    expect(readStaff(header(16_385))).toEqual({
      ok: false,
      code: "columns_exceeded",
    });
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])(
    "treats a size of %s as a fault in the caller",
    (sizeBytes) => {
      expect(() =>
        checkImportFile(staff, { type: "csv", sizeBytes }, fields),
      ).toThrow(TypeError);
    },
  );

  it("refuses a ZIP file under staff-import with a typed code", () => {
    expect(
      checkImportFile(staff, { type: "zip", sizeBytes: 1 }, fields),
    ).toEqual({
      ok: false,
      code: "file_type_not_allowed",
      profileId: "staff-import",
      profileVersion: "1",
      type: "zip",
      sizeBytes: 1,
    });
    expect(
      checkImportFile(staffWorkbook, { type: "zip", sizeBytes: 1 }, fields),
    ).toEqual({
      ok: false,
      code: "file_type_not_allowed",
      profileId: "staff-import",
      profileVersion: "3",
      type: "zip",
      sizeBytes: 1,
    });
  });

  it.each(["rar", "constructor"])(
    "treats the unknown type %s as a fault in the caller",
    (type) => {
      const file = { type: "csv", sizeBytes: 1 } as const;

      Reflect.set(file, "type", type);

      expect(() => checkImportFile(staff, file, fields)).toThrow(TypeError);
    },
  );
});

describe("#2551 recording reader doubles for workbook and ZIP limits", () => {
  it("passes XLSX uncompressed and ratio limits through the seam untouched and never calls the reader on refusal", () => {
    const workbookReader = vi.fn<(target: ImportTargetProfile) => string>(
      () => "ok",
    );

    const openWorkbook = (profile: ImportProfile, sizeBytes: number) => {
      const check = checkImportFile(
        profile,
        { type: "xlsx", sizeBytes },
        fields,
      );

      return check.ok ? workbookReader(check.target) : check;
    };

    const switchProfile = importProfiles.exact("switch-import", "1");

    expect(openWorkbook(staffWorkbook, FIFTY_MB + 1)).toMatchObject({
      ok: false,
      code: "file_too_large",
    });
    expect(openWorkbook(switchProfile, FIFTY_MB + 1)).toMatchObject({
      ok: false,
      code: "file_too_large",
    });
    expect(workbookReader).not.toHaveBeenCalled();

    expect(openWorkbook(staffWorkbook, FIFTY_MB)).toBe("ok");
    expect(openWorkbook(switchProfile, FIFTY_MB)).toBe("ok");
    expect(workbookReader).toHaveBeenCalledTimes(2);

    const [firstCall, secondCall] = workbookReader.mock.calls;

    expect(firstCall?.[0].workbook).toEqual({
      ...staffWorkbook.workbook,
      maxFileBytes: FIFTY_MB,
    });
    expect(firstCall?.[0].workbook).toMatchObject({
      maxFileBytes: FIFTY_MB,
      maxExpandedBytes: ONE_GB,
      maxExpansionRatio: 100,
    });
    expect(secondCall?.[0].workbook).toEqual({
      ...switchProfile.workbook,
      maxFileBytes: FIFTY_MB,
    });
  });

  it("passes ZIP archive and per-entry limits through the seam and enforces exact N and N+1 boundaries", () => {
    const archiveReader = vi.fn<(target: ImportTargetProfile) => string>(
      () => "ok",
    );

    const entryReader = vi.fn<(target: ImportTargetProfile) => string>(
      () => "ok",
    );

    const switchProfile = importProfiles.exact("switch-import", "1");

    const refusedArchive = checkImportFile(
      switchProfile,
      { type: "zip", sizeBytes: TEN_GB + 1 },
      fields,
    );

    expect(refusedArchive).toEqual({
      ok: false,
      code: "file_too_large",
      profileId: "switch-import",
      profileVersion: "1",
      type: "zip",
      sizeBytes: TEN_GB + 1,
      limitBytes: TEN_GB,
    });

    const acceptedArchive = checkImportFile(
      switchProfile,
      { type: "zip", sizeBytes: TEN_GB },
      fields,
    );

    if (!acceptedArchive.ok) {
      throw new Error(acceptedArchive.code);
    }

    archiveReader(acceptedArchive.target);
    expect(archiveReader).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: "switch-import",
        version: "1",
        archive: {
          maxFileBytes: TEN_GB,
          maxMembers: 4096,
          maxNameLength: 255,
          maxExpandedBytes: TEN_GB,
          maxExpansionRatio: 100,
          entryMaxBytes: {
            csv: TWO_GB,
            tsv: TWO_GB,
            txt: TWO_GB,
            xlsx: FIFTY_MB,
          },
        },
        workbook: {
          ...switchProfile.workbook,
          maxFileBytes: FIFTY_MB,
        },
      }),
    );

    const cases: readonly (readonly [ImportArchiveEntryType, number])[] = [
      ["csv", TWO_GB],
      ["tsv", TWO_GB],
      ["txt", TWO_GB],
      ["xlsx", FIFTY_MB],
    ];

    for (const [type, limitBytes] of cases) {
      const atLimit = checkImportArchiveEntry(
        switchProfile,
        {
          type,
          compressedBytes: limitBytes,
          uncompressedBytes: limitBytes,
        },
        fields,
      );

      expect(atLimit).toMatchObject({
        ok: true,
        profileId: "switch-import",
        profileVersion: "1",
        type,
        compressedBytes: limitBytes,
        uncompressedBytes: limitBytes,
        limitBytes,
        maxExpansionRatio: 100,
      });

      if (atLimit.ok) {
        entryReader(atLimit.target);
      }

      const overLimit = checkImportArchiveEntry(
        switchProfile,
        {
          type,
          compressedBytes: limitBytes + 1,
          uncompressedBytes: limitBytes + 1,
        },
        fields,
      );

      expect(overLimit).toEqual({
        ok: false,
        code: "entry_too_large",
        profileId: "switch-import",
        profileVersion: "1",
        type,
        compressedBytes: limitBytes + 1,
        uncompressedBytes: limitBytes + 1,
        limitBytes,
      });
    }

    expect(entryReader).toHaveBeenCalledTimes(cases.length);
    expect(entryReader.mock.calls[3]?.[0].workbook).toEqual({
      ...switchProfile.workbook,
      maxFileBytes: FIFTY_MB,
    });

    const atRatio = checkImportArchiveEntry(
      switchProfile,
      { type: "csv", compressedBytes: 1000, uncompressedBytes: 100_000 },
      fields,
    );

    expect(atRatio).toMatchObject({ ok: true, maxExpansionRatio: 100 });

    const overRatio = checkImportArchiveEntry(
      switchProfile,
      { type: "csv", compressedBytes: 1000, uncompressedBytes: 100_001 },
      fields,
    );

    expect(overRatio).toEqual({
      ok: false,
      code: "entry_ratio_exceeded",
      profileId: "switch-import",
      profileVersion: "1",
      type: "csv",
      compressedBytes: 1000,
      uncompressedBytes: 100_001,
      limitBytes: TWO_GB,
      maxExpansionRatio: 100,
    });

    expect(
      checkImportArchiveEntry(
        switchProfile,
        { type: "csv", compressedBytes: 0, uncompressedBytes: 0 },
        fields,
      ),
    ).toMatchObject({ ok: true });

    expect(
      checkImportArchiveEntry(
        switchProfile,
        { type: "csv", compressedBytes: 0, uncompressedBytes: 1 },
        fields,
      ),
    ).toMatchObject({ ok: false, code: "entry_ratio_exceeded" });

    const nestedZip = {
      type: "csv" as ImportArchiveEntryType,
      compressedBytes: 10,
      uncompressedBytes: 10,
    };

    Reflect.set(nestedZip, "type", "zip");

    expect(checkImportArchiveEntry(switchProfile, nestedZip, fields)).toEqual({
      ok: false,
      code: "entry_type_not_allowed",
      profileId: "switch-import",
      profileVersion: "1",
      compressedBytes: 10,
      uncompressedBytes: 10,
    });

    expect(
      checkImportArchiveEntry(
        staffWorkbook,
        { type: "csv", compressedBytes: 10, uncompressedBytes: 10 },
        fields,
      ),
    ).toEqual({
      ok: false,
      code: "format_not_readable",
      profileId: "staff-import",
      profileVersion: "3",
      type: "csv",
      compressedBytes: 10,
      uncompressedBytes: 10,
    });
  });
});

describe("#2551 stateless Switch totals check", () => {
  const switchProfile = () => importProfiles.exact("switch-import", "1");

  it("accepts exactly 10 GB and refuses one byte more before parsing, keeping no state", () => {
    const profile = switchProfile();
    const reader = vi.fn<() => string>(() => "parsed");

    const running = { totalBytes: 8_000_000_000, totalRows: 5_000_000 };

    const atLimit = checkSwitchTotals(profile, running, {
      addedBytes: TWO_GB,
    });

    expect(atLimit).toEqual({
      ok: true,
      profileId: "switch-import",
      profileVersion: "1",
      totals: { totalBytes: TEN_GB, totalRows: 5_000_000 },
      limits: { maxTotalBytes: TEN_GB, maxTotalRows: TWENTY_MILLION },
    });

    const overLimit = checkSwitchTotals(profile, running, {
      addedBytes: TWO_GB + 1,
    });

    if (overLimit.ok) {
      reader();
    }

    expect(reader).not.toHaveBeenCalled();
    expect(overLimit).toEqual({
      ok: false,
      code: "switch_bytes_limit_exceeded",
      profileId: "switch-import",
      profileVersion: "1",
      totalBytes: TEN_GB + 1,
      limitBytes: TEN_GB,
      guidance: "split_by_family_or_year",
    });

    expect(running).toEqual({
      totalBytes: 8_000_000_000,
      totalRows: 5_000_000,
    });
    expect(checkSwitchTotals(profile, running, { addedBytes: TWO_GB })).toEqual(
      atLimit,
    );

    if (overLimit.ok) {
      throw new Error("Expected Switch byte limit refusal");
    }

    expect(switchTotalsExceededText(overLimit)).toBe(
      "This Switch would reach 10.1 GB. The limit is 10 GB. Split the Switch by record family or year.",
    );
  });

  it("accepts exactly 20,000,000 rows and refuses one row more, keeping nothing", () => {
    const profile = switchProfile();
    const kept: number[] = [];

    const running = { totalBytes: 1_000_000, totalRows: 19_999_900 };

    const atLimit = checkSwitchTotals(profile, running, { addedRows: 100 });

    expect(atLimit).toEqual({
      ok: true,
      profileId: "switch-import",
      profileVersion: "1",
      totals: { totalBytes: 1_000_000, totalRows: TWENTY_MILLION },
      limits: { maxTotalBytes: TEN_GB, maxTotalRows: TWENTY_MILLION },
    });

    const overLimit = checkSwitchTotals(profile, running, { addedRows: 101 });

    if (overLimit.ok) {
      kept.push(overLimit.totals.totalRows);
    }

    expect(kept).toEqual([]);
    expect(overLimit).toEqual({
      ok: false,
      code: "switch_rows_limit_exceeded",
      profileId: "switch-import",
      profileVersion: "1",
      totalRows: TWENTY_MILLION + 1,
      limitRows: TWENTY_MILLION,
      guidance: "split_by_family_or_year",
    });
    expect(running).toEqual({ totalBytes: 1_000_000, totalRows: 19_999_900 });

    if (overLimit.ok) {
      throw new Error("Expected Switch row limit refusal");
    }

    expect(switchTotalsExceededText(overLimit)).toBe(
      "This Switch would reach 20,000,001 rows. The limit is 20,000,000 rows. Split the Switch by record family or year.",
    );
  });

  it("refuses a profile without Switch totals and rejects invalid counts", () => {
    const profile = switchProfile();

    expect(() =>
      checkSwitchTotals(staffWorkbook, { totalBytes: 0, totalRows: 0 }, {}),
    ).toThrow(TypeError);

    for (const bad of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      2 ** 53,
    ]) {
      expect(() =>
        checkSwitchTotals(profile, { totalBytes: bad, totalRows: 0 }, {}),
      ).toThrow(TypeError);
      expect(() =>
        checkSwitchTotals(profile, { totalBytes: 0, totalRows: bad }, {}),
      ).toThrow(TypeError);
      expect(() =>
        checkSwitchTotals(
          profile,
          { totalBytes: 0, totalRows: 0 },
          { addedBytes: bad },
        ),
      ).toThrow(TypeError);
      expect(() =>
        checkSwitchTotals(
          profile,
          { totalBytes: 0, totalRows: 0 },
          { addedRows: bad },
        ),
      ).toThrow(TypeError);
    }
  });
});

describe("#2551 asking for a profile", () => {
  const second = withSetting(
    withSetting(staff, "version", "2"),
    "chunkRows",
    200,
  );

  const both = createImportProfiles([staff, second]);

  it("gives the newest version for a new file and keeps the old one", () => {
    expect(both.current("staff-import")).toEqual(second);
    expect(both.exact("staff-import", "1")).toEqual(staff);
  });

  it("finds every version by the id and version that a check records", () => {
    const list = createImportProfiles([
      staff,
      withSetting(staff, "id", "switch-import"),
    ]);

    for (const profile of list.versions) {
      const check = checkImportFile(
        profile,
        { type: "csv", sizeBytes: 1 },
        fields,
      );

      expect(list.exact(check.profileId, check.profileVersion)).toBe(profile);
    }

    expect(list.current("switch-import").id).toBe("switch-import");
  });

  it("finds a later version that is listed after another profile", () => {
    const list = createImportProfiles([staff, selfImportVersion, second]);

    expect(list.current("staff-import")).toEqual(second);
    expect(list.exact("staff-import", "1")).toEqual(staff);
    expect(list.exact("staff-import", "2")).toEqual(second);
    expect(list.current(selfImportVersion.id)).toEqual(selfImportVersion);
  });

  it.each(["", "staff", "toString"])("has no profile %j", (id) => {
    expect(() => importProfiles.current(id)).toThrow(
      new TypeError("This import profile is not registered"),
    );
    expect(() => importProfiles.exact(id, "1")).toThrow(TypeError);
  });

  it.each(["", "0", "5", "latest"])("has no version %j", (version) => {
    expect(() => importProfiles.exact("staff-import", version)).toThrow(
      new TypeError("This import profile version is not registered"),
    );
  });

  it("does not let a caller change a value for the next caller", () => {
    expect(Reflect.set(staff, "chunkRows", 1)).toBe(false);
    expect(Reflect.set(staff.bounds, "maxRows", 1)).toBe(false);
    expect(Reflect.set(staff.maxFileBytes, "csv", 1)).toBe(false);
    expect(Reflect.set(importProfiles.versions, "0", null)).toBe(false);

    const source = structuredClone(staff);

    const list = createImportProfiles([source]);

    Reflect.set(source.bounds, "maxRows", 1);

    expect(list.current("staff-import")).toEqual(staff);
  });
});

describe("#2551 profiles stand alone", () => {
  const switchProfile = () => importProfiles.exact("switch-import", "1");

  const withAll = (
    staffImport: ImportProfile,
    switchImport: ImportProfile,
    self: ImportProfile,
  ) => createImportProfiles([staffImport, switchImport, self]);

  const settings = (profile: ImportProfile) =>
    [...settingsIn(profile).keys()].filter(
      (path) => path !== "id" && !path.startsWith("change."),
    );

  it("registers the self-import values on the same mechanism beside both staff profiles", () => {
    const sw = switchProfile();
    const list = withAll(staff, sw, selfImportVersion);

    expect(list.current(selfImportVersion.id)).toEqual(selfImportVersion);
    expect(list.current("staff-import")).toEqual(staff);
    expect(list.current("switch-import")).toEqual(sw);
    expect(list.current("staff-import")).toMatchObject({
      chunkRows: 100,
      secondHeavyJob: "waiting_to_start",
    });
    expect(list.current("switch-import")).toMatchObject({
      chunkRows: 100,
      secondHeavyJob: "waiting_to_start",
    });
  });

  it.each(settings(selfImportVersion))(
    "leaves both staff profiles as they were when the self-import changes %s",
    (setting) => {
      const sw = switchProfile();

      const list = withAll(
        staff,
        sw,
        withSetting(selfImportVersion, setting, "changed"),
      );

      expect(list.current(selfImportVersion.id)).not.toEqual(selfImportVersion);
      expect(list.current("staff-import")).toEqual(staff);
      expect(list.current("switch-import")).toEqual(sw);
    },
  );

  it.each(settings(staff))(
    "leaves the self-import and switch-import as they were when staff-import changes %s",
    (setting) => {
      const sw = switchProfile();

      const list = withAll(
        withSetting(staff, setting, "changed"),
        sw,
        selfImportVersion,
      );

      expect(list.current("staff-import")).not.toEqual(staff);
      expect(list.current("switch-import")).toEqual(sw);
      expect(list.current(selfImportVersion.id)).toEqual(selfImportVersion);
    },
  );

  it("leaves the self-import and staff-import as they were when switch-import changes any setting", () => {
    const sw = switchProfile();

    for (const setting of settings(sw)) {
      const list = withAll(
        staff,
        withSetting(sw, setting, "changed"),
        selfImportVersion,
      );

      expect(list.current("switch-import")).not.toEqual(sw);
      expect(list.current("staff-import")).toEqual(staff);
      expect(list.current(selfImportVersion.id)).toEqual(selfImportVersion);
    }
  });
});

describe("#2551 the refusal in words", () => {
  const sentence = (
    sizeBytes: number,
    type: ImportFileType = "csv",
    profile: ImportProfile = staff,
  ) => {
    const check = checkImportFile(profile, { type, sizeBytes }, fields);

    if (check.ok || check.code !== "file_too_large") {
      throw new Error("The file was not refused for its size");
    }

    return importFileTooLargeText(check);
  };

  it.each([
    [2_000_000_001, "2.1 GB"],
    [2_400_000_000, "2.4 GB"],
    [10_000_000_000, "10 GB"],
  ])("states a size of %i bytes as %s", (sizeBytes, size) => {
    expect(sentence(sizeBytes)).toBe(
      `This file is ${size}. The limit is 2 GB. Export by year or split the file.`,
    );
  });

  it("states smaller limits in MB", () => {
    expect(sentence(50_000_001, "xlsx")).toBe(
      "This file is 50.1 MB. The limit is 50 MB. Export by year or split the file.",
    );
    expect(sentence(10_485_761, "csv", selfImportVersion)).toBe(
      "This file is 10.5 MB. The limit is 10.4 MB. Export by year or split the file.",
    );
  });
});
