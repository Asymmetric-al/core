import type { ImportProfile } from "./types";

export const bankStatement: readonly ImportProfile[] = [
  {
    id: "bank-statement",
    version: "1",
    purpose: "bank-statement",
    maxFileBytes: {
      csv: 15 * 1024 * 1024,
      tsv: 15 * 1024 * 1024,
      txt: 15 * 1024 * 1024,
      xlsx: 15 * 1024 * 1024,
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
    change: {
      reason:
        "The starting limits for a bank statement that a person imports in Accounting (#1086). A statement is admitted whole or not at all, while the person waits.",
      evidence: [
        "https://github.com/Asymmetric-al/core/issues/1086",
        "supabase/migrations/20270357357500_al1086_bank_evidence.sql",
      ],
      valueReasons: {
        txtFileBytes:
          "The private file store takes at most 15 MB, whatever the type. Only CSV files are offered today.",
        maxRows:
          "Measured on a busy machine: 50,000 rows are checked in about 3 seconds and admitted in 7 to 10. A longer period is imported as several files.",
        maxSlots:
          "Forty columns in every one of 50,000 rows. The bank exports we know have fewer than twenty.",
        maxCellBytes:
          "A bank's description is a line or two. Core keeps at most 1,000 characters of it, so a longer cell is a broken file.",
        maxColumns:
          "The bank exports we know have fewer than twenty columns. A hundred and twenty leaves room and still catches a file that is not a statement.",
        chunkRows:
          "A statement is written in one transaction, so its one chunk is the whole file.",
        leaseSeconds:
          "No worker holds a lease on it. This is the time that the database gives one import before it stops it.",
        limitOperator:
          "The Phase 20 product owner answers for the limits of Accounting.",
      },
    },
  },
];
