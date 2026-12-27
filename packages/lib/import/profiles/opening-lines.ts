import type { ImportProfile } from "./types";

export const openingLines: readonly ImportProfile[] = [
  {
    id: "opening-lines",
    version: "1",
    purpose: "opening-lines",
    maxFileBytes: {
      csv: 2 * 1024 * 1024,
      tsv: 2 * 1024 * 1024,
      txt: 2 * 1024 * 1024,
      xlsx: 2 * 1024 * 1024,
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
    change: {
      reason:
        "The starting limits for the balances that a person brings into an opening from a spreadsheet (#3702). The browser reads the file, and the lines are saved in one version or not at all.",
      evidence: [
        "https://github.com/Asymmetric-al/core/issues/3702",
        "packages/api/src/admin/accounting/opening-package.ts",
      ],
      valueReasons: {
        txtFileBytes:
          "Five hundred lines with every text at its longest are about 1 MB in plain letters. Only CSV files are offered today.",
        maxRows:
          "An opening holds at most 500 lines. One more is read, so that the page can say that the file is too long.",
        maxSlots: "Forty columns in every one of 501 lines.",
        maxCellBytes:
          "The longest text of a line has at most 500 characters, so a longer cell is a broken file.",
        maxColumns:
          "The file has 13 columns. Forty leaves room and still catches a file of another kind.",
        chunkRows: "All lines are saved together, so one chunk is the file.",
        leaseSeconds:
          "No worker holds a lease on it, because the browser reads the file.",
        limitOperator:
          "The Phase 20 product owner answers for the limits of Accounting.",
      },
    },
  },
];
