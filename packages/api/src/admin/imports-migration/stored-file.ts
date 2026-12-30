import { z } from "zod";

import { FILE_TYPES, SEPARATORS } from "./import-records";
import { outcomeCode } from "./outcome-codes";

export const FILE_STATES = [
  "receiving",
  "cancelled",
  "waiting",
  "clean",
  "refused",
  "infected",
] as const;

const TEXT_ENCODINGS = [
  "utf-8",
  "utf-16le",
  "utf-16be",
  "windows-1252",
] as const;

const count = z.int().nonnegative();

const sheetSchema = z.object({
  ordinal: z.int().positive(),
  name: z.string(),
  hidden: z.boolean(),
});

export type FileSheet = Readonly<z.output<typeof sheetSchema>>;

export const fileSchema = z
  .object({
    tenant_id: z.guid(),
    id: z.guid(),
    import_revision: z.int().positive(),
    state: z.enum(FILE_STATES),
    file_type: z.enum(FILE_TYPES),
    file_bytes: count,
    received_bytes: count,
    profile_id: z.string(),
    profile_version: z.string(),
    file_sha256: z.string().nullable(),
    generation: z.string().nullable(),
    read_revision: z.int().positive().nullable(),
    read_for: z.guid().nullable(),
    read_stopped: outcomeCode.catch("unexpected_failure").nullable(),
    separator: z.enum(SEPARATORS).nullable(),
    text_encoding: z.enum(TEXT_ENCODINGS).nullable(),
    encoding_confirmed: z.boolean(),
    row_count: count.nullable(),
    column_ends: z.array(count).nullable(),
    sheets: z.array(sheetSchema).nullable(),
    sheet: z.int().positive().nullable(),
    formula_cells: count.nullable(),
    samples: z.array(z.string()).nullable(),
  })
  .transform((row) => ({
    tenantId: row.tenant_id,
    id: row.id,
    importRevision: row.import_revision,
    state: row.state,
    type: row.file_type,
    sizeBytes: row.file_bytes,
    receivedBytes: row.received_bytes,
    profile: { id: row.profile_id, version: row.profile_version },
    digest: row.file_sha256,
    generation: row.generation,
    readRevision: row.read_revision,
    readFor: row.read_for,
    stopped: row.read_stopped ?? undefined,
    separator: row.separator ?? undefined,
    encoding: row.text_encoding ?? undefined,
    encodingConfirmed: row.encoding_confirmed,
    rowCount: row.row_count ?? undefined,
    columnEnds: row.column_ends ?? undefined,
    sheets: row.sheets ?? undefined,
    sheet: row.sheet ?? undefined,
    formulaCells: row.formula_cells ?? undefined,
    samples: row.samples ?? undefined,
  }));

export type StoredFile = Readonly<z.output<typeof fileSchema>>;

export type ReadEncoding = (typeof TEXT_ENCODINGS)[number];
