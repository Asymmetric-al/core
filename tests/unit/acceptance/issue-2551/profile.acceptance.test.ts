import { afterEach, describe, expect, it, test, vi } from "vitest";

import {
  checkImportFile,
  createImportProfiles,
  importFileTooLargeText,
  importProfiles,
} from "@asym/lib/import/profiles";
import type { ImportFileType, ImportProfile } from "@asym/lib/import/profiles";
import type { ImportTextSource } from "@asym/lib/import/text";

import { comma, sourceOf } from "../issue-2083/fixtures";
import { recordedReader } from "../issue-3649/in-parts";
import { fields, selfImportVersion, settingsIn, withSetting } from "./fixtures";

const { readText, expectSameInParts } = recordedReader();

afterEach(expectSameInParts);

const staff = importProfiles.exact("staff-import", "1");

const TWO_GB = 2_000_000_000;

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

  it("is registered beside the profiles of Accounting, and holds no fields", () => {
    expect(importProfiles.versions.map(({ id }) => id)).toEqual([
      "staff-import",
      "staff-import",
      "staff-import",
      "staff-import",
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

  it.each(["zip", "constructor"])(
    "treats the unknown type %s as a fault in the caller",
    (type) => {
      const file = { type: "csv", sizeBytes: 1 } as const;

      Reflect.set(file, "type", type);

      expect(() => checkImportFile(staff, file, fields)).toThrow(TypeError);
    },
  );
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
  const withBoth = (staffImport: ImportProfile, self: ImportProfile) =>
    createImportProfiles([staffImport, self]);

  const settings = (profile: ImportProfile) =>
    [...settingsIn(profile).keys()].filter(
      (path) => path !== "id" && !path.startsWith("change."),
    );

  it("registers the self-import values on the same mechanism", () => {
    const list = withBoth(staff, selfImportVersion);

    expect(list.current(selfImportVersion.id)).toEqual(selfImportVersion);
    expect(list.current("staff-import")).toEqual(staff);
    expect(list.current("staff-import")).toMatchObject({
      chunkRows: 100,
      secondHeavyJob: "waiting_to_start",
    });
  });

  it.each(settings(selfImportVersion))(
    "leaves staff-import as it was when the self-import changes %s",
    (setting) => {
      const list = withBoth(
        staff,
        withSetting(selfImportVersion, setting, "changed"),
      );

      expect(list.current(selfImportVersion.id)).not.toEqual(selfImportVersion);
      expect(list.current("staff-import")).toEqual(staff);
    },
  );

  it.each(settings(staff))(
    "leaves the self-import as it was when staff-import changes %s",
    (setting) => {
      const list = withBoth(
        withSetting(staff, setting, "changed"),
        selfImportVersion,
      );

      expect(list.current("staff-import")).not.toEqual(staff);
      expect(list.current(selfImportVersion.id)).toEqual(selfImportVersion);
    },
  );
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
