import {
  AUDITOR_EXPORT_CHECKED,
  AUDITOR_EXPORT_FAULTS,
} from "./auditor-export-answer";
import { bookOf } from "./auditor-export-book";
import { dollars } from "./auditor-export-csv";
import { regionFileName } from "./auditor-export-files";

import type { ExportFile } from "./auditor-export-csv";
import type { ExportedYear } from "./auditor-export-rows";

export interface SealedFile extends ExportFile {
  readonly size: number;
  readonly crc: number;
  readonly sha256: string;
  readonly rows: number;
  readonly totals: readonly number[];
}

const HOW_TO_READ = [
  "Every file is a CSV file in UTF-8 with a header, a comma between cells and CRLF after each record.",
  "Amounts are in US dollars with a point and two digits. Days are days of the organization. Times are UTC.",
  "Text that a spreadsheet would run as a formula has an apostrophe in front.",
  "Names and codes are the ones that were in force when the year was closed. IDs never change.",
  "Reasons, references, labels and names of files are what people of the organization typed.",
  "The file holds what the books knew when the year was closed. An entry of a later year that corrects one of this year, or gives it back, is named only if it was posted before that.",
  "The same year, closed once, gives the same bytes each time. If it is reopened and closed again, a new file names the new close.",
  "A fund that stands for one worker shows no name, no code and no region. The purpose of a restriction that was ever in such a fund is withheld in every fund.",
] as const;

export function manifestOf(
  exported: ExportedYear,
  files: readonly SealedFile[],
) {
  const { year, close, opening } = exported;
  const { nameOf } = bookOf(exported);
  const person = (id: string) => ({ id, name: nameOf(id) });

  const manifest = {
    format: "asym.auditor-export.v2",
    separate_file: {
      name: regionFileName(exported),
      reason:
        "Totals by region are outside this ZIP because they can reveal where a worker lives when few people work in a region.",
    },
    assurance:
      "Asym has no service auditor’s report (SOC 1). This file is here to be tested: nothing in it asks you to rely on Asym.",
    legal_entity: {
      id: exported.legal_entity_id,
      name: year.entity.name,
      legal_name: year.entity.legal_name,
    },
    fiscal_year: { starts_on: year.starts_on, ends_on: year.ends_on },
    books: {
      number: exported.books,
      opened_on: year.opening_date,
      currency: "USD",
      time_zone: year.time_zone,
      opening:
        opening === null
          ? null
          : {
              attested_at: opening.attested_at,
              attested_by: person(opening.attested_by),
              approved_at: opening.decided_at,
              approved_by: person(opening.decided_by),
              reason: opening.reason,
            },
    },
    stands_on: {
      number: close.sequence,
      month: close.period_start.slice(0, 7),
      closed_at: close.closed_at,
      closed_by: person(close.closed_by),
      record_sha256: close.record_sha256,
      chain_sha256: close.chain_sha256,
    },
    how_to_read: HOW_TO_READ,
    checked: AUDITOR_EXPORT_FAULTS.map(
      (fault) => AUDITOR_EXPORT_CHECKED[fault],
    ),
    files: files.map((file) => ({
      name: file.name,
      holds: file.holds,
      columns: file.columns,
      rows: file.rows,
      control_totals: Object.fromEntries(
        file.amounts.map((name, index) => [
          name,
          dollars(file.totals[index] ?? 0),
        ]),
      ),
      bytes: file.size,
      sha256: file.sha256,
    })),
  };

  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
}
