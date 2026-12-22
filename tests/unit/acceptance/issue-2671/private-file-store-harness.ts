import type { Json } from "@asym/database/types";
import type pg from "pg";
import { z } from "zod";

import { readColumn, readText } from "../../../fixtures/pg-results";
import { callAsActor, callAsService } from "../issue-2686/wp13-0-harness";
import type { ImportActor, SqlResult } from "../issue-2686/wp13-0-harness";

export const PDF_TYPE = "application/pdf";
export const SHA = "a".repeat(64);
export const OTHER_SHA = "b".repeat(64);

type Row = { r: Json };

const startedSchema = z.strictObject({
  file_id: z.uuid(),
  bucket: z.string(),
  object_key: z.string(),
});

export const claimSchema = z.strictObject({
  bucket: z.string(),
  object_key: z.string(),
  attempt: z.number().int(),
});

export function refusal<T>(result: SqlResult<T>) {
  return result.ok ? "accepted" : `${result.code}: ${result.message}`;
}

export function answer(result: SqlResult<Row>): Json {
  if (!result.ok) {
    throw new Error(refusal(result));
  }

  return result.rows[0]?.r ?? null;
}

export function filesFor(db: pg.Client) {
  const human = (
    actor: ImportActor,
    sql: string,
    params: unknown[],
    headers?: Record<string, string>,
  ) =>
    callAsActor<Row>(db, actor, `SELECT public.${sql} AS r`, params, headers);

  const worker = (sql: string, params: unknown[]) =>
    callAsService<Row>(db, `SELECT public.${sql} AS r`, params);

  const files = {
    human,
    worker,
    start: (
      actor: ImportActor,
      { name = "handbook.pdf", type = PDF_TYPE, size = 100 } = {},
    ) => human(actor, "start_staff_document($1, $2, $3)", [name, type, size]),
    pending: (actor: ImportActor, id: string) =>
      human(actor, "pending_staff_document($1)", [id]),
    add: (actor: ImportActor, id: string, title = "Handbook") =>
      human(actor, "add_staff_document($1, $2)", [id, title]),
    list: (actor: ImportActor) => human(actor, "list_staff_documents()", []),
    open: (actor: ImportActor, id: string, headers?: Record<string, string>) =>
      human(actor, "open_staff_document($1)", [id], headers),
    remove: (actor: ImportActor, id: string) =>
      human(actor, "remove_staff_document($1)", [id]),
    check: (id: string, { type = PDF_TYPE, size = 100, sha = SHA } = {}) =>
      worker("record_checked_file($1, $2, $3, $4)", [id, type, size, sha]),
    discard: (id: string, reason: string) =>
      worker("discard_file($1, $2)", [id, reason]),
    claim: (id: string) => worker("claim_file_removal($1)", [id]),
    finish: (id: string, attempt: number, problem: string | null = null) =>
      worker("finish_file_removal($1, $2, $3)", [id, attempt, problem]),

    async started(actor: ImportActor) {
      return startedSchema.parse(answer(await files.start(actor)));
    },

    async added(actor: ImportActor) {
      const { file_id: id } = await files.started(actor);
      answer(await files.check(id));
      answer(await files.add(actor, id));

      return id;
    },

    async status(id: string) {
      const { rows } = await db.query(
        "SELECT status FROM private.stored_files WHERE id = $1",
        [id],
      );

      return rows.length === 0 ? null : readText(readColumn(rows[0], "status"));
    },

    async endUpload(id: string) {
      await db.query("ALTER TABLE private.stored_files DISABLE TRIGGER USER");
      await db.query(
        "UPDATE private.stored_files SET upload_ends_at = now() - interval '1 second' WHERE id = $1",
        [id],
      );
      await db.query("ALTER TABLE private.stored_files ENABLE TRIGGER USER");
    },

    async due(limit = 10_000) {
      const result = await callAsService<{ file_id: string; task: string }>(
        db,
        "SELECT file_id, task FROM public.due_file_cleanup($1)",
        [limit],
      );

      if (!result.ok) {
        throw new Error(refusal(result));
      }

      return result.rows;
    },
  };

  return files;
}
