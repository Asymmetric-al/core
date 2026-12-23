import type { ImportProfileEntry } from "./types";

export const staffImport: ImportProfileEntry = {
  id: "staff-import",
  versions: [
    {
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
          "The accepted starting limits for People imports and Gift files. The values with their own reason below are starting values that nobody has measured yet; #2619 measures them.",
        evidence: [
          "docs/features/imports-migration/grill/decision-log.md Q15 clause 13 and Q21",
          "docs/features/imports-migration/grill/q15-retention-scale/research/q15-r2-external-retention-scale.md",
          "https://support.microsoft.com/en-us/office/excel-specifications-and-limits-1672b34d-7043-467e-8e27-269d656771c3",
          "packages/api/src/admin/crm/imports/contract.ts",
          "https://github.com/Asymmetric-al/core/issues/2619",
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
            "A chunk's writes and its row outcomes commit in one transaction, so a chunk stays small. The import that works today takes 25 rows, or 5 gifts of up to 20 lines. At 100 rows, the #2619 target of 10,000 rows in 60 seconds leaves 0.6 seconds for each chunk.",
          leaseSeconds:
            "The import that works today holds 60 seconds for 25 rows. A chunk here has more rows, so it gets twice the time, and the rows of a stopped worker are free again after two minutes. A longer chunk renews its lease (#2547).",
          limitOperator:
            "The Phase 30 product owner answers for the staff limits. This is the role name that the Phase 30 signals use.",
        },
      },
    },
  ],
};
