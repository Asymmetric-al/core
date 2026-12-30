import type { ImportProfile, ImportWorkbookLimits } from "./types";

const first = {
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
  change: {
    reason:
      "The accepted starting limits for People imports and Gift files. The values with their own reason below are starting values that nobody has measured yet.",
    evidence: [
      "docs/features/imports-migration/grill/decision-log.md Q15 clause 13 and Q21",
      "docs/features/imports-migration/grill/q15-retention-scale/research/q15-r2-external-retention-scale.md",
      "https://support.microsoft.com/en-us/office/excel-specifications-and-limits-1672b34d-7043-467e-8e27-269d656771c3",
      "packages/api/src/admin/crm/imports/contract.ts",
    ],
    valueReasons: {
      txtFileBytes:
        "Q15 names CSV and TSV. The same reader reads a TXT file as the same kind of table, so it has the same limit.",
      maxRows:
        "A gift row takes at least about 150 bytes in the research note, so a file at the size limit holds about 13 million rows. This leaves half as much again for shorter rows.",
      maxSlots:
        "Every cell after the first takes at least one byte, so this refuses no file with data that the size limit allows.",
      maxCellBytes:
        "An Excel cell holds at most 32,767 characters, and each takes at most 3 bytes in UTF-8. A full cell saved as CSV still fits.",
      maxColumns:
        "An Excel sheet has at most 16,384 columns. A sheet saved as CSV still fits.",
      chunkRows:
        "A chunk's writes and its row outcomes commit in one transaction, so a chunk stays small. The import that works today takes 25 rows, or 5 gifts of up to 20 lines. A file at the size limit, about 13 million gift rows, is about 130,000 chunks; at 20 million rows it is 200,000. No accepted target covers the time of a commit.",
      leaseSeconds:
        "The import that works today holds 60 seconds for 25 rows. A chunk here has more rows, so it gets twice the time, and the rows of a stopped worker are free again after two minutes. A longer chunk renews its lease (#2547).",
      limitOperator:
        "The Phase 30 product owner answers for the staff limits. This is the role name that the Phase 30 signals use.",
    },
  },
} as const satisfies ImportProfile;

const MAX_ROW_BYTES = 1_048_576;

const second = {
  ...first,
  version: "2",
  bounds: { ...first.bounds, maxRowBytes: MAX_ROW_BYTES },
  change: {
    reason:
      "The reader holds one whole row in memory, and version 1 let a row be as large as all its columns full of the largest cell, about 1.6 GB. Version 2 limits the row itself. No other value changes.",
    evidence: [
      "https://github.com/Asymmetric-al/core/issues/2558",
      "docs/features/imports-migration/import-text-reader.md",
    ],
    valueReasons: {
      ...first.change.valueReasons,
      maxRowBytes:
        "A starting value that nobody has measured yet. A row of ten full Excel cells still fits, and so does a row that fills every column an Excel sheet can have with 64 bytes. A stored row stays far below what the database takes in one value.",
    },
    changedValues: [
      {
        setting: "bounds.maxRowBytes",
        from: null,
        to: MAX_ROW_BYTES,
      },
    ],
  },
} as const satisfies ImportProfile;

const WORKBOOK = {
  maxMembers: 4096,
  maxExpandedBytes: 1_000_000_000,
  maxExpansionRatio: 100,
  maxHeldBytes: 268_435_456,
  maxRowBytes: MAX_ROW_BYTES,
  maxXmlDepth: 32,
  maxXmlAttributes: 64,
  maxXmlPrefixes: 64,
  maxNameLength: 255,
  maxFormatLength: 255,
  maxMergedAreas: 100_000,
  maxFormulaAreas: 100_000,
  maxFilledSlots: 100_000_000,
  maxTextBytes: 2_000_000_000,
} as const satisfies ImportWorkbookLimits;

const third = {
  ...second,
  version: "3",
  workbook: WORKBOOK,
  change: {
    reason:
      "Excel files can be read now, so version 3 adds the limits for what is inside one. The limits for text files don't change. The three limits that a person reads about, 50 MB, 1 GB unpacked and 100 times, are the accepted ones. The others are starting values that nobody has measured yet.",
    evidence: [
      "https://github.com/Asymmetric-al/core/issues/2564",
      "docs/features/imports-migration/grill/decision-log.md Q15 clause 13",
      "docs/features/imports-migration/xlsx-reader.md",
      "docs/features/imports-migration/parser-qualification.md",
      "https://support.microsoft.com/en-us/office/excel-specifications-and-limits-1672b34d-7043-467e-8e27-269d656771c3",
    ],
    valueReasons: {
      ...second.change.valueReasons,
      workbook: {
        maxMembers:
          "A starting value that nobody has measured yet. A workbook has a few parts for each sheet, so this leaves room for more than a thousand sheets or pictures.",
        maxExpandedBytes: "Accepted in #2564: at most 1 GB unpacked.",
        maxExpansionRatio:
          "Accepted in #2564: at most 100 times the size of the file.",
        maxHeldBytes:
          "A starting value. 600,000 different texts took about 50 MB in the reader's own measurement, so this holds a few million and still bounds the memory of the job.",
        maxRowBytes:
          "The same as for a row of a text file, because a stored row has the same limit.",
        maxXmlDepth:
          "A starting value. The parts of a workbook nest fewer than ten elements, and Excel's extensions a few more.",
        maxXmlAttributes:
          "A starting value. The widest elements of the format have about thirty attributes.",
        maxXmlPrefixes:
          "A starting value. Excel declares about ten to twenty prefixes in one part.",
        maxNameLength:
          "The names, types and addresses of the format are shorter than 255 characters.",
        maxFormatLength: "Excel allows 255 characters in a number format.",
        maxMergedAreas:
          "A starting value. It leaves room for a merged area in each of 100,000 rows.",
        maxFormulaAreas:
          "A starting value. It leaves room for an array formula in each of 100,000 rows.",
        maxFilledSlots:
          "A starting value. The full 1,048,576 rows of a sheet can each have 95 gaps. The reader takes about 0.1 seconds for a million gaps, so this is about ten seconds.",
        maxTextBytes:
          "The same as the size limit of a CSV file, because this is the text the sheet would have as one.",
      },
    },
    changedValues: Object.entries(WORKBOOK).map(([limit, to]) => ({
      setting: `workbook.${limit}`,
      from: null,
      to,
    })),
  },
} as const satisfies ImportProfile;

const MAX_ROWS = 100_000;

export const staffImport: readonly ImportProfile[] = [
  first,
  second,
  third,
  {
    ...third,
    version: "4",
    bounds: { ...third.bounds, maxRows: MAX_ROWS },
    change: {
      reason:
        "When a person cannot edit every field, Confirm must count people again without those fields. At a million rows this exceeds the eight seconds available to the request.",
      evidence: [
        "supabase/migrations/20270357366704_al2543_long_files.sql",
        "tests/unit/acceptance/issue-2561/review-scenarios.ts",
      ],
      valueReasons: {
        ...third.change.valueReasons,
        maxRows:
          "Counting 100,000 new people with last name left out took 1.47 seconds on a three-column plan. This leaves time for permission checks and recording the confirmation.",
      },
      changedValues: [
        { setting: "bounds.maxRows", from: third.bounds.maxRows, to: MAX_ROWS },
      ],
    },
  },
];
