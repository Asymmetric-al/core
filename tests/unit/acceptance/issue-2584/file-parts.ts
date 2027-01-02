import { readFileSync } from "node:fs";

import { z } from "zod";

import { RESULTS_RECORD } from "../../../../packages/api/src/admin/imports-migration/results-record";

export const ORIGIN = "http://localhost:3030";

export const policyRow = z.object({
  record_type: z.string(),
  field_key: z.string(),
  surface: z.string(),
  tenant_id: z.string().nullable(),
  visible: z.boolean(),
  editable: z.boolean(),
  exportable: z.boolean(),
  sensitivity_category: z.string(),
});

export type PolicyRow = z.output<typeof policyRow>;

const manifest = z.object({
  derived_record_types: z.object({
    import_result_rows: z.record(
      z.string(),
      z.looseObject({ category: z.string(), mission_control: z.string() }),
    ),
  }),
});

export function rowsOfManifest(): readonly PolicyRow[] {
  const { derived_record_types: derived } = manifest.parse(
    JSON.parse(
      readFileSync("docs/security/field-policies/manifest.json", "utf-8"),
    ),
  );

  return Object.entries(derived.import_result_rows).map(
    ([key, { category, mission_control: flags }]) => ({
      record_type: RESULTS_RECORD.recordType,
      field_key: key,
      surface: RESULTS_RECORD.surface,
      tenant_id: null,
      visible: flags.includes("v"),
      editable: flags.includes("e"),
      exportable: flags.includes("x"),
      sensitivity_category: category,
    }),
  );
}

export function csvIn(bytes: Buffer): string[][] {
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);

  if (text.codePointAt(0) !== 0xfe_ff || !text.endsWith("\r\n")) {
    throw new Error("Not the file a spreadsheet expects");
  }

  const rows: string[][] = [];
  let row: string[] = [];

  for (const [, value = "", end] of text
    .slice(1)
    .matchAll(/"((?:[^"]|"")*)"(,|\r\n)/gu)) {
    row.push(value.replaceAll('""', '"'));

    if (end !== ",") {
      rows.push(row);
      row = [];
    }
  }

  return rows;
}
