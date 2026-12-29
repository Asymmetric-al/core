import type {
  ImportArchiveLimits,
  ImportProfile,
  ImportSwitchTotals,
  ImportWorkbookLimits,
} from "./types";

const WORKBOOK = {
  maxMembers: 4096,
  maxExpandedBytes: 1_000_000_000,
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
  maxTextBytes: 2_000_000_000,
} as const satisfies ImportWorkbookLimits;

const ARCHIVE = {
  maxMembers: 4096,
  maxNameLength: 255,
  maxExpandedBytes: 10_000_000_000,
  maxExpansionRatio: 100,
} as const satisfies ImportArchiveLimits;

const SWITCH_TOTALS = {
  maxTotalBytes: 10_000_000_000,
  maxTotalRows: 20_000_000,
} as const satisfies ImportSwitchTotals;

export const switchImport: readonly ImportProfile[] = [
  {
    id: "switch-import",
    version: "1",
    purpose: "switch-import",
    maxFileBytes: {
      csv: 2_000_000_000,
      tsv: 2_000_000_000,
      txt: 2_000_000_000,
      xlsx: 50_000_000,
      zip: 10_000_000_000,
    },
    bounds: {
      maxRows: 20_000_000,
      maxSlots: 2_000_000_000,
      maxCellBytes: 98_301,
      maxColumns: 16_384,
      maxRowBytes: 1_048_576,
    },
    workbook: WORKBOOK,
    archive: ARCHIVE,
    switchTotals: SWITCH_TOTALS,
    chunkRows: 100,
    leaseSeconds: 120,
    secondHeavyJob: "waiting_to_start",
    limitOperator: "phase_30_product_owner",
    change: {
      reason:
        "The accepted starting Size profile for a Switch (#2551). File sizes, workbook expansion limits and per-Switch totals come from Q15 clause 13 and #2551. Every other bound takes the value staff-import uses until measured against a production-shaped practice run.",
      evidence: [
        "https://github.com/Asymmetric-al/core/issues/2551",
        "docs/features/imports-migration/grill/decision-log.md Q15 clause 13 and Q21",
        "docs/features/imports-migration/import-profiles.md",
        "openspec/changes/add-imports-migration/specs/imports-migration/spec.md",
      ],
      valueReasons: {
        txtFileBytes:
          "Takes the value staff-import uses: Q15 names CSV and TSV, and the same reader reads TXT as the same kind of table.",
        zipFileBytes:
          "Bounded by the accepted 10 GB per-Switch total from Q15 clause 13 and #2551; each entry inside the ZIP is held to the limit for its own type.",
        maxRows:
          "Matches the accepted 20 million rows per Switch limit from Q15 clause 13 and takes the value staff-import uses.",
        maxSlots:
          "Takes the value staff-import uses so no file with data within the 2 GB file limit is refused.",
        maxCellBytes:
          "Takes the value staff-import uses: a full 32,767-character Excel cell in UTF-8 still fits.",
        maxColumns:
          "Takes the value staff-import uses: an Excel sheet has at most 16,384 columns.",
        maxRowBytes:
          "Takes the value staff-import uses (version 2): bounds one whole row held in memory to 1 MiB.",
        workbook: {
          maxMembers:
            "Takes the value staff-import uses (version 3): room for more than a thousand sheets or parts.",
          maxExpandedBytes:
            "Accepted in Q15 clause 13 and #2551: at most 1 GB uncompressed.",
          maxExpansionRatio:
            "Accepted in Q15 clause 13 and #2551: at most 100:1 expansion ratio.",
          maxHeldBytes:
            "Takes the value staff-import uses (version 3): bounds shared-string and table memory per job.",
          maxRowBytes:
            "Takes the value staff-import uses (version 3): same 1 MiB row cap as text files.",
          maxXmlDepth:
            "Takes the value staff-import uses (version 3): bounds XML element nesting inside workbook parts.",
          maxXmlAttributes:
            "Takes the value staff-import uses (version 3): bounds attributes per XML element.",
          maxXmlPrefixes:
            "Takes the value staff-import uses (version 3): bounds XML namespace prefixes per part.",
          maxNameLength:
            "Takes the value staff-import uses (version 3): bounds workbook part names and addresses.",
          maxFormatLength:
            "Takes the value staff-import uses (version 3): Excel allows 255 characters in a number format.",
          maxMergedAreas:
            "Takes the value staff-import uses (version 3): bounds merged cell ranges.",
          maxFormulaAreas:
            "Takes the value staff-import uses (version 3): bounds array formula ranges.",
          maxFilledSlots:
            "Takes the value staff-import uses (version 3): bounds filled-slot gap expansion.",
          maxTextBytes:
            "Takes the value staff-import uses (version 3): matches the 2 GB text file limit.",
        },
        archive: {
          maxMembers:
            "Takes the value staff-import uses for workbook.maxMembers (the same in-repo ZIP reader bounds archive directory entries).",
          maxNameLength:
            "Takes the value staff-import uses for workbook.maxNameLength (the same in-repo ZIP reader bounds entry paths).",
          maxExpandedBytes:
            "Accepted in Q15 clause 13 and #2551: unpacked entries in one Switch archive cannot exceed the 10 GB per-Switch cap.",
          maxExpansionRatio:
            "Takes the accepted 100:1 expansion ratio from Q15 clause 13 and staff-import (version 3) to stop zip bombs.",
        },
        switchTotals: {
          maxTotalBytes:
            "Accepted in Q15 clause 13 and #2551: at most 10,000,000,000 bytes (10 GB) per Switch.",
          maxTotalRows:
            "Accepted in Q15 clause 13 and #2551: at most 20,000,000 rows per Switch.",
        },
        chunkRows:
          "Takes the value staff-import uses until measured against the Switch Size profile.",
        leaseSeconds:
          "Takes the value staff-import uses until measured against the Switch Size profile.",
        limitOperator:
          "Takes the value staff-import uses: the Phase 30 product owner role answers for Size profile limits.",
      },
    },
  },
];
