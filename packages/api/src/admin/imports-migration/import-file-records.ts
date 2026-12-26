import type { RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import type { JobAuthority } from "./acting-person";
import { headerReadSchema } from "./column-schemas";
import type { HeaderRead } from "./header-reads";
import { answered as answeredToJob } from "./import-job-records";
import type { Anchor, Reply } from "./import-job-records";
import type { SealedFile } from "./import-owners";
import {
  answered,
  FILE_TYPES,
  savedSchema,
  SEPARATORS,
} from "./import-records";
import type { EditTarget } from "./import-records";
import { outcomeCode } from "./outcome-codes";
import type { OutcomeCode } from "./outcome-codes";
import type { RowFacts } from "./row-facts";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { identifier } from "./telemetry";

const FILE_STATES = [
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

const fileSchema = z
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
    samples: z.array(z.string()).nullable(),
    sheets: z.array(sheetSchema).nullable(),
    sheet: z.int().positive().nullable(),
    formula_cells: count.nullable(),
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
    samples: row.samples ?? undefined,
    sheets: row.sheets ?? undefined,
    sheet: row.sheet ?? undefined,
    formulaCells: row.formula_cells ?? undefined,
  }));

export type StoredFile = Readonly<z.output<typeof fileSchema>>;

export type ReadEncoding = (typeof TEXT_ENCODINGS)[number];

const uploadSchema = savedSchema.extend({ upload: fileSchema });

const requestedSchema = uploadSchema.extend({
  request_id: z.guid().nullable(),
});

const foundSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  file: fileSchema.nullable(),
  reading: z.boolean(),
});

const headerSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  judged: z.literal(true),
  header: headerReadSchema.nullable(),
});

const firstRowSchema = z.object({
  row: z.int().positive(),
  cells: z.array(z.string()),
});

export interface FirstRow {
  readonly row: number;
  readonly cells: readonly string[];
}

const firstRowsSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  rows: z.array(firstRowSchema),
});

export interface NewFile {
  readonly name: string;
  readonly type: string;
  readonly sizeBytes: number;
  readonly profile: { readonly id: string; readonly version: string };
}

export function createFileRecords(client: RpcClient, tenantId: string) {
  const own = <
    Answer extends
      | z.output<typeof uploadSchema>
      | z.output<typeof requestedSchema>,
  >(
    answer: Answer | Refused,
  ): Answer | Refused =>
    "upload" in answer &&
    (answer.import.tenantId !== tenantId || answer.upload.tenantId !== tenantId)
      ? refuse("unexpected_failure")
      : answer;

  const place = (importId: string, uploadId: string) => ({
    p_tenant_id: tenantId,
    p_import_id: importId,
    p_upload_id: uploadId,
  });

  return {
    start: async (
      { operationId, importId, expectedRevision }: EditTarget,
      { name, type, sizeBytes, profile }: NewFile,
    ) =>
      own(
        answered(
          uploadSchema,
          await client.rpc(
            "start_data_import_upload",
            rpcArgs("start_data_import_upload", {
              p_tenant_id: tenantId,
              p_operation_id: operationId,
              p_import_id: importId,
              p_expected_revision: expectedRevision,
              p_file_name: name,
              p_file_type: type,
              p_file_bytes: sizeBytes,
              p_profile_id: profile.id,
              p_profile_version: profile.version,
            }),
          ),
        ),
      ),

    recordPart: async (
      importId: string,
      uploadId: string,
      from: number,
      receivedBytes: number,
    ) =>
      own(
        answered(
          uploadSchema,
          await client.rpc(
            "record_data_import_upload_part",
            rpcArgs("record_data_import_upload_part", {
              ...place(importId, uploadId),
              p_from_byte: from,
              p_received_bytes: receivedBytes,
            }),
          ),
        ),
      ),

    finish: async (
      importId: string,
      uploadId: string,
      { digest, generation }: SealedFile,
    ) =>
      own(
        answered(
          requestedSchema,
          await client.rpc(
            "finish_data_import_upload",
            rpcArgs("finish_data_import_upload", {
              ...place(importId, uploadId),
              p_file_sha256: digest,
              p_generation: generation,
            }),
          ),
        ),
      ),

    cancel: async (importId: string, uploadId: string) =>
      own(
        answered(
          uploadSchema,
          await client.rpc(
            "cancel_data_import_upload",
            rpcArgs("cancel_data_import_upload", place(importId, uploadId)),
          ),
        ),
      ),

    read: async (
      importId: string,
    ): Promise<
      | {
          readonly outcome: "found";
          readonly file: StoredFile | undefined;
          readonly reading: boolean;
        }
      | Refused
    > => {
      const found = answered(
        foundSchema,
        await client.rpc(
          "read_data_import_file",
          rpcArgs("read_data_import_file", {
            p_tenant_id: tenantId,
            p_import_id: importId,
          }),
        ),
      );

      if (found.outcome === "refused") {
        return found;
      }

      return found.tenant_id === tenantId
        ? {
            outcome: "found",
            file: found.file ?? undefined,
            reading: found.reading,
          }
        : refuse("unexpected_failure");
    },

    readHeader: async (
      importId: string,
      { id, readRevision }: Pick<StoredFile, "id" | "readRevision">,
      headerRow: number,
    ): Promise<
      | { readonly outcome: "found"; readonly header: HeaderRead | null }
      | Refused
    > => {
      const found = answered(
        headerSchema,
        await client.rpc(
          "read_data_import_header",
          rpcArgs("read_data_import_header", {
            ...place(importId, id),
            p_read_revision: readRevision ?? 0,
            p_header_row: headerRow,
          }),
        ),
      );

      if (found.outcome === "refused") {
        return found;
      }

      return found.tenant_id === tenantId
        ? { outcome: "found", header: found.header }
        : refuse("unexpected_failure");
    },

    firstRows: async (
      importId: string,
      { id, readRevision, rowCount }: StoredFile,
    ): Promise<
      | { readonly outcome: "found"; readonly rows: readonly FirstRow[] }
      | Refused
    > => {
      if (rowCount === undefined) {
        return { outcome: "found", rows: [] };
      }

      const found = answered(
        firstRowsSchema,
        await client.rpc(
          "read_data_import_first_rows",
          rpcArgs("read_data_import_first_rows", {
            ...place(importId, id),
            p_read_revision: readRevision ?? 0,
          }),
        ),
      );

      if (found.outcome === "refused") {
        return found;
      }

      return found.tenant_id === tenantId
        ? { outcome: "found", rows: found.rows }
        : refuse("unexpected_failure");
    },

    requestRead: async (
      { operationId, importId, expectedRevision }: EditTarget,
      uploadId: string,
      { separator, sheet }: Partial<Pick<StoredFile, "separator" | "sheet">>,
    ) =>
      own(
        answered(
          requestedSchema,
          await client.rpc(
            "request_data_import_file_read",
            rpcArgs("request_data_import_file_read", {
              ...place(importId, uploadId),
              p_operation_id: operationId,
              p_expected_revision: expectedRevision,
              p_separator: separator ?? null,
              p_sheet: sheet ?? null,
            }),
          ),
        ),
      ),

    confirmEncoding: async (importId: string, uploadId: string) =>
      own(
        answered(
          uploadSchema,
          await client.rpc(
            "confirm_data_import_file_encoding",
            rpcArgs(
              "confirm_data_import_file_encoding",
              place(importId, uploadId),
            ),
          ),
        ),
      ),
  };
}

const replacedSchema = z.object({ outcome: z.literal("replaced") });

const jobSchema = z.object({
  outcome: z.literal("found"),
  tenant_id: z.guid(),
  acting_profile_id: z.guid(),
  file: fileSchema,
});

const verdictSchema = z.object({
  outcome: z.literal("recorded"),
  tenant_id: z.guid(),
  state: z.enum(FILE_STATES),
});

const doneSchema = z.object({
  outcome: z.enum(["recorded", "stopped"]),
  tenant_id: z.guid(),
});

const fileAnswer = <Answer extends { readonly tenant_id: string }>(
  schema: z.ZodType<Answer>,
  reply: Reply,
  tenantId: string,
) =>
  reply.error === null && replacedSchema.safeParse(reply.data).success
    ? "replaced"
    : answeredToJob(schema, reply, tenantId);

export type FileFacts = RowFacts &
  (
    | {
        readonly separator: NonNullable<StoredFile["separator"]>;
        readonly encoding: ReadEncoding;
        readonly samples: readonly string[];
        readonly sheet?: undefined;
      }
    | {
        readonly sheet: number;
        readonly sheets: readonly FileSheet[];
        readonly formulaCells: number;
      }
  );

const readAs = (facts: FileFacts) =>
  facts.sheet === undefined
    ? {
        p_separator: facts.separator,
        p_text_encoding: facts.encoding,
        p_samples: facts.samples.length === 0 ? null : [...facts.samples],
      }
    : {
        p_separator: null,
        p_text_encoding: null,
        p_samples: null,
        p_sheet: facts.sheet,
        p_sheets: z.json().parse(facts.sheets),
        p_formula_cells: facts.formulaCells,
      };

interface Unread {
  readonly code: OutcomeCode;
  readonly sheets?: readonly FileSheet[] | undefined;
}

const readJob = async (
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
) =>
  fileAnswer(
    jobSchema,
    await client.rpc(
      "read_import_file_job",
      rpcArgs("read_import_file_job", {
        p_dispatch_request_id: dispatchRequestId,
      }),
    ),
    tenantId,
  );

export async function readJobFile(
  client: RpcClient,
  anchor: Anchor,
): Promise<
  StoredFile | "authority_lost" | "lease_lost" | "refused" | "replaced"
> {
  const answer = await readJob(client, anchor);

  return answer instanceof Object ? answer.file : answer;
}

export async function readFileJob(
  client: RpcClient,
  anchor: Anchor,
): Promise<
  | (JobAuthority & { readonly file: StoredFile })
  | "authority_lost"
  | "replaced"
  | undefined
> {
  const answer = await readJob(client, anchor);

  if (answer === "authority_lost" || answer === "replaced") {
    return answer;
  }

  return answer === "lease_lost" || answer === "refused"
    ? undefined
    : {
        actingPerson: {
          tenantId: identifier(answer.tenant_id),
          personId: identifier(answer.acting_profile_id),
        },
        needs: [{ key: "imports.prepare" }],
        file: answer.file,
      };
}

export const recordVerdict = async (
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
  verdict: "clean" | "infected" | "refused",
) =>
  fileAnswer(
    verdictSchema,
    await client.rpc(
      "record_import_file_verdict",
      rpcArgs("record_import_file_verdict", {
        p_dispatch_request_id: dispatchRequestId,
        p_verdict: verdict,
      }),
    ),
    tenantId,
  );

export const stopFileRead = async (
  client: RpcClient,
  { tenantId, dispatchRequestId }: Anchor,
  { code, sheets }: Unread,
) =>
  fileAnswer(
    doneSchema,
    await client.rpc(
      "stop_import_file_read",
      rpcArgs("stop_import_file_read", {
        p_dispatch_request_id: dispatchRequestId,
        p_code: code,
        p_sheets: sheets === undefined ? null : z.json().parse(sheets),
      }),
    ),
    tenantId,
  );

export const openFileChunk = (
  client: RpcClient,
  anchor: Anchor & { readonly fencingToken: number },
) => ({
  readFile: async () => await readJobFile(client, anchor),

  finish: async (facts: FileFacts) =>
    fileAnswer(
      doneSchema,
      await client.rpc(
        "finish_import_file_read",
        rpcArgs("finish_import_file_read", {
          p_dispatch_request_id: anchor.dispatchRequestId,
          p_fencing_token: anchor.fencingToken,
          ...readAs(facts),
          p_row_count: facts.rowCount,
          p_column_ends: [...facts.columnEnds],
          p_header_reads: z.json().parse(facts.headerReads),
        }),
      ),
      anchor.tenantId,
    ),

  stop: async (unread: Unread) => await stopFileRead(client, anchor, unread),
});
