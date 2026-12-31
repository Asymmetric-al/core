import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { z } from "zod";

import type {
  Answer,
  RequestRow,
  World as WorkflowWorld,
} from "../issue-2547/harness";
import { LEASE_LOST } from "../issue-2547/harness";
import type { Arguments } from "../issue-2552/harness";

const text = z.string();
const whole = z.number().int();

const sheetsSchema = z.array(
  z.object({ ordinal: whole, name: text, hidden: z.boolean() }),
);

const headersSchema = z.array(z.record(z.string(), z.json()));

const placeSchema = z.object({
  planRevision: whole,
  actorId: text.optional(),
});

interface FileRow {
  tenant_id: string;
  id: string;
  import_id: string;
  operation_id: string;
  import_revision: number;
  started_by: string;
  started_at: string;
  state: string;
  file_name: string | null;
  file_type: string;
  file_bytes: number;
  received_bytes: number;
  profile_id: string;
  profile_version: string;
  file_sha256: string | null;
  generation: string | null;
  finished_at: string | null;
  read_revision: number | null;
  read_operation_id: string | null;
  read_for: string | null;
  read_actor_id: string | null;
  read_assignment_id: string | null;
  read_stopped: string | null;
  separator: string | null;
  text_encoding: string | null;
  encoding_confirmed: boolean;
  row_count: number | null;
  column_ends: Json;
  samples: Json;
  header_reads: Json;
  sheets: Json;
  sheet: number | null;
  formula_cells: number | null;
  retention_class: string;
}

interface ImportRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly revision: number;
  readonly file_id: string | null;
  readonly file_name: string | null;
  readonly confirmed_at: string | null;
}

export interface FileCall {
  readonly previous: () => Json[];
  readonly row: () => ImportRow;
  readonly person: string;
  readonly member: { readonly user: string; readonly assignment: string };
  readonly recordFile: (file: Arguments) => Json;
  readonly recordLetters: () => void;
}

const UPLOAD_COMMANDS = new Set([
  "start_data_import_upload",
  "record_data_import_upload_part",
  "finish_data_import_upload",
  "cancel_data_import_upload",
  "read_data_import_file",
  "read_data_import_header",
  "read_data_import_first_rows",
  "request_data_import_file_read",
  "confirm_data_import_file_encoding",
]);

const FILE_JOB_COMMANDS = new Set([
  "read_import_file_job",
  "record_import_file_verdict",
  "finish_import_file_read",
  "stop_import_file_read",
]);

export const isUploadCommand = (name: string) => UPLOAD_COMMANDS.has(name);

export const isFileJobCommand = (name: string) => FILE_JOB_COMMANDS.has(name);

const CHANGED = { outcome: "changed_elsewhere" };

export function memoryFiles(
  workflows: Pick<WorkflowWorld, "create" | "requests">,
) {
  const files: FileRow[] = [];

  const keyOf = (file: FileRow) =>
    `workflow-chunk/import_file/${file.id}/${file.read_revision}/1`;

  const reading = async (file: FileRow) =>
    (await workflows.requests()).some(
      (request) =>
        request.idempotency_key === keyOf(file) &&
        (request.status === "pending" ||
          request.status === "processing" ||
          (request.status === "failed" && request.dispatch_attempts < 10) ||
          (request.status === "dispatched" &&
            request.lease_expires_at !== null)),
    );

  const hasEnded = async (file: FileRow) =>
    file.row_count === null &&
    (file.state === "refused" ||
      file.state === "infected" ||
      file.read_stopped !== null ||
      !(await workflows.requests()).some(
        (request) =>
          request.idempotency_key === keyOf(file) &&
          (["pending", "processing", "dispatched"].includes(request.status) ||
            (request.status === "failed" && request.dispatch_attempts < 10)),
      ));

  const requestIn = async (file: FileRow, statuses: readonly string[]) => {
    const requests = await workflows.requests();

    return (
      requests.find(
        ({ idempotency_key: key, status }) =>
          key === keyOf(file) && statuses.includes(status),
      )?.id ?? null
    );
  };

  const ask = async (file: FileRow, person: string) => {
    const added = await workflows.create({
      tenantId: file.tenant_id,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import_file", id: file.id },
      idempotencyKey: keyOf(file),
      context: {
        planRevision: file.read_revision ?? 0,
        chunk: 1,
        actorId: person,
      },
    });

    return added?.id ?? null;
  };

  const answer = (outcome: string, call: FileCall, file: FileRow) => ({
    outcome,
    import: { ...call.row() },
    upload: { ...file },
  });

  const progress = async (outcome: string, call: FileCall, file: FileRow) => ({
    ...answer(outcome, call, file),
    request_id:
      call.row().file_id === file.id
        ? await requestIn(file, ["pending"])
        : null,
  });

  const start = async (args: Arguments, call: FileCall) => {
    const operation = text.parse(args.p_operation_id);
    const known = files.find((file) => file.operation_id === operation);
    const { id, tenant_id: tenant, revision, confirmed_at: at } = call.row();

    if (known !== undefined) {
      return await progress("existing", call, known);
    }

    if (revision !== args.p_expected_revision || at !== null) {
      return CHANGED;
    }

    const file: FileRow = {
      tenant_id: tenant,
      id: randomUUID(),
      import_id: id,
      operation_id: operation,
      import_revision: revision,
      started_by: call.person,
      started_at: new Date().toISOString(),
      state: "receiving",
      file_name: text.parse(args.p_file_name),
      file_type: text.parse(args.p_file_type),
      file_bytes: whole.parse(args.p_file_bytes),
      received_bytes: 0,
      profile_id: text.parse(args.p_profile_id),
      profile_version: text.parse(args.p_profile_version),
      file_sha256: null,
      generation: null,
      finished_at: null,
      read_revision: null,
      read_operation_id: null,
      read_for: null,
      read_actor_id: null,
      read_assignment_id: null,
      read_stopped: null,
      separator: null,
      text_encoding: null,
      encoding_confirmed: false,
      row_count: null,
      column_ends: null,
      samples: null,
      header_reads: null,
      sheets: null,
      sheet: null,
      formula_cells: null,
      retention_class: "unfinished_upload",
    };

    files.push(file);

    return await progress("recorded", call, file);
  };

  const finish = async (args: Arguments, call: FileCall, file: FileRow) => {
    if (file.state !== "receiving") {
      return {
        ...answer("existing", call, file),
        request_id: await requestIn(file, ["pending"]),
      };
    }

    const row = call.row();

    if (row.revision !== file.import_revision || row.confirmed_at !== null) {
      return CHANGED;
    }

    call.recordFile({
      p_operation_id: file.operation_id,
      p_file_id: file.id,
      p_file_name: file.file_name,
      p_file_type: file.file_type,
      p_file_bytes: file.file_bytes,
    });

    for (const other of files) {
      if (other.import_id === file.import_id) {
        Object.assign(other, {
          samples: null,
          header_reads: null,
          sheets: null,
          ...(other !== file &&
            other.state === "receiving" && {
              state: "cancelled",
              file_name: null,
            }),
        });
      }
    }

    Object.assign(file, {
      state: "waiting",
      file_name: null,
      file_sha256: text.parse(args.p_file_sha256),
      generation: text.parse(args.p_generation),
      finished_at: new Date().toISOString(),
      read_revision: 1,
      read_for: call.person,
      read_actor_id: call.member.user,
      read_assignment_id: call.member.assignment,
      retention_class: "import_file",
    });

    return {
      ...answer("recorded", call, file),
      request_id: await ask(file, call.person),
    };
  };

  const requestRead = async (
    args: Arguments,
    call: FileCall,
    file: FileRow,
  ): Promise<Json | undefined> => {
    const row = call.row();
    const operation = text.parse(args.p_operation_id);
    const separator = text.nullable().parse(args.p_separator);
    const sheet = whole.nullable().parse(args.p_sheet ?? null);

    if (row.file_id !== file.id || row.confirmed_at !== null) {
      return CHANGED;
    }

    if (file.read_operation_id === operation) {
      if (
        (sheet ?? file.sheet) !== file.sheet ||
        (separator ?? file.separator) !== file.separator
      ) {
        return undefined;
      }

      return {
        ...answer("existing", call, file),
        request_id: await requestIn(file, ["pending"]),
      };
    }

    if (
      file.read_revision !== args.p_read_revision ||
      row.revision !== args.p_expected_revision ||
      !["waiting", "clean"].includes(file.state)
    ) {
      return CHANGED;
    }

    if (
      (separator !== null && file.file_type === "xlsx") ||
      (sheet !== null &&
        !sheetsSchema
          .parse(file.sheets ?? [])
          .some(({ ordinal }) => ordinal === sheet))
    ) {
      return CHANGED;
    }

    if (
      (separator !== null && separator !== file.separator) ||
      (sheet !== null && sheet !== file.sheet)
    ) {
      const chosenSheetName =
        sheet === null
          ? null
          : (sheetsSchema
              .parse(file.sheets ?? [])
              .find(({ ordinal }) => ordinal === sheet)?.name ?? null);

      call.recordFile({
        p_operation_id: operation,
        p_file_id: file.id,
        p_file_name: row.file_name,
        p_file_type: file.file_type,
        p_file_bytes: file.file_bytes,
        ...(chosenSheetName !== null && { p_sheet_name: chosenSheetName }),
      });
    }

    Object.assign(file, {
      read_revision: (file.read_revision ?? 0) + 1,
      read_operation_id: operation,
      read_for: call.person,
      read_actor_id: call.member.user,
      read_assignment_id: call.member.assignment,
      separator: separator ?? file.separator,
      sheet: sheet ?? file.sheet,
      formula_cells: null,
      read_stopped: null,
      text_encoding: file.encoding_confirmed ? file.text_encoding : null,
      row_count: null,
      column_ends: null,
      samples: null,
      header_reads: null,
    });

    return {
      ...answer("recorded", call, file),
      request_id: await ask(file, call.person),
    };
  };

  const human = async (
    name: string,
    args: Arguments,
    call: FileCall,
  ): Promise<Json | undefined> => {
    if (name === "start_data_import_upload") {
      return await start(args, call);
    }

    const row = call.row();

    if (name === "read_data_import_file") {
      const file = files.find(({ id }) => id === row.file_id);

      return {
        outcome: "found",
        tenant_id: row.tenant_id,
        import_revision: row.revision,
        file_id: row.file_id,
        header_counts: Object.fromEntries(
          headersSchema
            .parse(file?.header_reads ?? [])
            .filter((header) => "rowCount" in header)
            .map((header) => [whole.parse(header.row), header.rowCount]),
        ),
        file: file === undefined ? null : { ...file },
        reading: file !== undefined && (await reading(file)),
      };
    }

    if (
      name === "read_data_import_header" ||
      name === "read_data_import_first_rows"
    ) {
      const file = files.find(
        ({ id, read_revision: revision, row_count: count }) =>
          id === args.p_upload_id &&
          id === row.file_id &&
          revision === args.p_read_revision &&
          count !== null,
      );

      if (file !== undefined && name === "read_data_import_first_rows") {
        return {
          outcome: "found",
          tenant_id: row.tenant_id,
          rows: headersSchema
            .parse(file.header_reads ?? [])
            .map(({ row: number, cells }) => ({
              row: number ?? null,
              cells: cells ?? [],
            })),
        };
      }

      return file === undefined
        ? CHANGED
        : {
            outcome: "found",
            tenant_id: row.tenant_id,
            judged: file.header_reads !== null,
            previous: call.previous(),
            header:
              headersSchema
                .parse(file.header_reads ?? [])
                .find((header) => header.row === args.p_header_row) ?? null,
          };
    }

    const isRead = [
      "request_data_import_file_read",
      "confirm_data_import_file_encoding",
    ].includes(name);

    const file = files.find(
      (each) =>
        each.id === args.p_upload_id &&
        each.import_id === row.id &&
        (isRead || each.started_by === call.person),
    );

    if (file === undefined) {
      return { outcome: "not_found" };
    }

    switch (name) {
      case "record_data_import_upload_part": {
        if (
          file.state === "cancelled" ||
          (file.state === "receiving" && file.import_revision !== row.revision)
        ) {
          return CHANGED;
        }

        const from = whole.parse(args.p_from_byte);
        const received = whole.parse(args.p_received_bytes);

        if (
          file.state === "receiving" &&
          file.received_bytes === from &&
          received > from
        ) {
          file.received_bytes = received;
        }

        return await progress("recorded", call, file);
      }

      case "finish_data_import_upload": {
        return file.state === "cancelled"
          ? CHANGED
          : await finish(args, call, file);
      }

      case "cancel_data_import_upload": {
        if (!["receiving", "cancelled"].includes(file.state)) {
          return CHANGED;
        }

        Object.assign(file, { state: "cancelled", file_name: null });

        return answer("recorded", call, file);
      }

      case "request_data_import_file_read": {
        return await requestRead(args, call, file);
      }

      default: {
        if (
          row.file_id !== file.id ||
          row.confirmed_at !== null ||
          file.row_count === null ||
          file.file_type === "xlsx"
        ) {
          return CHANGED;
        }

        if (file.encoding_confirmed) {
          return answer("existing", call, file);
        }

        Object.assign(file, { encoding_confirmed: true, samples: null });
        call.recordLetters();

        return answer("recorded", call, file);
      }
    }
  };

  const worker = (
    name: string,
    args: Arguments,
    request: RequestRow,
    importOf: (importId: string) => ImportRow | undefined,
    hasLease: boolean,
    isProved: (assignmentId: string | null) => boolean,
  ): Answer => {
    if (request.subject_type === "import_plan") {
      const row = importOf(request.subject_id);
      const file = files.find(({ id }) => id === row?.file_id);

      return {
        data:
          file === undefined || name !== "read_import_file_job"
            ? { outcome: "not_found" }
            : {
                outcome: "found",
                tenant_id: file.tenant_id,
                acting_profile_id: file.read_for,
                file: { ...file },
              },
      };
    }

    const file = files.find(({ id }) => id === request.subject_id);

    if (file === undefined) {
      return { data: { outcome: "not_found" } };
    }

    if (
      (name === "finish_import_file_read" ||
        (name === "stop_import_file_read" &&
          args.p_fencing_token !== undefined)) &&
      !hasLease
    ) {
      return LEASE_LOST;
    }

    const row = importOf(file.import_id);
    const { planRevision, actorId } = placeSchema.parse(request.context);

    if (
      row === undefined ||
      row.file_id !== file.id ||
      row.confirmed_at !== null ||
      file.read_revision !== planRevision ||
      file.read_for !== actorId ||
      file.row_count !== null ||
      file.read_stopped !== null
    ) {
      return { data: { outcome: "replaced" } };
    }

    const stopReading = (reason: string) => {
      if (file.state === "waiting" || file.state === "clean") {
        file.read_stopped = reason;
      }
    };

    if (!isProved(file.read_assignment_id)) {
      stopReading("authority_lost");

      return { data: { outcome: "authority_lost" } };
    }

    const { tenant_id: tenant } = file;

    switch (name) {
      case "read_import_file_job": {
        return {
          data: {
            outcome: "found",
            tenant_id: tenant,
            acting_profile_id: file.read_for,
            file: { ...file },
          },
        };
      }

      case "record_import_file_verdict": {
        if (file.state === "waiting") {
          file.state = text.parse(args.p_verdict);
        }

        return {
          data: { outcome: "recorded", tenant_id: tenant, state: file.state },
        };
      }

      case "finish_import_file_read": {
        const encoding = text.nullable().parse(args.p_text_encoding);

        const isSure =
          file.encoding_confirmed ||
          encoding !== "windows-1252" ||
          args.p_samples === null;

        Object.assign(file, {
          separator: text.nullable().parse(args.p_separator),
          sheet: whole.nullable().parse(args.p_sheet ?? null),
          sheets: args.p_sheets ?? null,
          formula_cells: whole.nullable().parse(args.p_formula_cells ?? null),
          text_encoding: encoding,
          encoding_confirmed: isSure,
          row_count: whole.parse(args.p_row_count),
          column_ends: args.p_column_ends,
          samples: isSure ? null : args.p_samples,
          header_reads: args.p_header_reads,
        });

        return { data: { outcome: "recorded", tenant_id: tenant } };
      }

      default: {
        stopReading(text.parse(args.p_code));
        file.sheets = args.p_sheets ?? file.sheets;

        return { data: { outcome: "stopped", tenant_id: tenant } };
      }
    }
  };

  const forget = (importId: string) => {
    for (const file of files) {
      if (file.import_id === importId) {
        Object.assign(file, {
          samples: null,
          header_reads: null,
          sheets: null,
        });
      }
    }
  };

  const sheetOf = (fileId: string | null) => {
    const file = files.find(({ id }) => id === fileId);

    return (
      sheetsSchema
        .parse(file?.sheets ?? [])
        .find(({ ordinal }) => ordinal === file?.sheet) ?? null
    );
  };

  return {
    human,
    worker,
    describe: (fileId: string | null) => {
      const file = files.find(({ id }) => id === fileId);

      return file === undefined ? null : { ...file, header_reads: undefined };
    },
    lose: (importId: string) => {
      const kept = files.filter(({ import_id: owner }) => owner !== importId);
      files.splice(0, files.length, ...kept);
    },
    forget,
    sheetOf,
    isEnded: async (fileId: string | null) => {
      const file = files.find(({ id }) => id === fileId);

      return file !== undefined && (await hasEnded(file));
    },
    readRevisionOf: (fileId: string | null) =>
      files.find(({ id }) => id === fileId)?.read_revision ?? null,
    isReadAgain: (fileId: string | null, operation: string) =>
      files.some(({ id }) => id === fileId) &&
      files.every(({ operation_id: sent }) => sent !== operation),
    recorded: () => files.map((file) => ({ ...file })),
  };
}
