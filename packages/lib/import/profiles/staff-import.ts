import type { ImportProfile } from "./types";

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

export const staffImport: readonly ImportProfile[] = [
  first,
  {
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
  },
];
