import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import type pg from "pg";
import { z } from "zod";

import type { FileKindRule } from "../../../../packages/api/src/files/kinds";
import { readColumn, readRows, readText } from "../../../fixtures/pg-results";
import { callAsActor, callAsService } from "../issue-2686/wp13-0-harness";
import type { ImportActor, SqlResult } from "../issue-2686/wp13-0-harness";

export const CSV_TYPE = "text/csv";
export const SHA = "a".repeat(64);
export const OTHER_SHA = "b".repeat(64);
export const KIND = "al2437_statement";
export const OTHER_KIND = "al2437_other";
export const PURPOSE = "al2437_review";
export const MAX_BYTES = 1000;

export const KIND_ROW = {
  bucket: "private-files",
  addBy: ["people.manage_members"],
  readBy: ["admin.dashboard.access"],
  holdBy: ["people.manage_members"],
  retentionClass: "al2437_test_evidence",
  maxBytes: MAX_BYTES,
  contentTypes: [CSV_TYPE, "application/pdf"],
} as const satisfies Omit<FileKindRule, "commands">;

type Row = { r: Json };

const startedSchema = z.strictObject({
  file_id: z.uuid(),
  bucket: z.string(),
  object_key: z.string(),
});

const pendingSchema = z.looseObject({ object_generation: z.string() });

export const claimSchema = z.strictObject({
  bucket: z.string(),
  object_key: z.string(),
  attempt: z.number().int(),
});

const COMMANDS = [
  {
    name: "start",
    takes: "p_file_name text, p_content_type text, p_byte_size bigint",
    types: "text, text, bigint",
    gives: "p_file_name, p_content_type, p_byte_size",
    body: `RETURN tenant_guard.start_file(v_ctx, '${KIND}', p_file_name, p_content_type, p_byte_size);`,
  },
  {
    name: "pending",
    takes: "p_file_id uuid",
    types: "uuid",
    gives: "p_file_id",
    body: `RETURN tenant_guard.pending_file(v_ctx, '${KIND}', p_file_id);`,
  },
  {
    name: "keep",
    takes: "p_file_id uuid",
    types: "uuid",
    gives: "p_file_id",
    body: `v_kept := pg_catalog.to_jsonb(tenant_guard.keep_file(v_ctx, '${KIND}', p_file_id));
           INSERT INTO private.al2437_uses (tenant_id, kind, file_id)
           VALUES (v_ctx.tenant_id, '${KIND}', p_file_id);
           RETURN v_kept;`,
  },
  {
    name: "open",
    takes: "p_file_id uuid",
    types: "uuid",
    gives: "p_file_id",
    body: `RETURN tenant_guard.open_file(v_ctx, '${KIND}', p_file_id, '${PURPOSE}');`,
  },
  {
    name: "open_other",
    takes: "p_file_id uuid",
    types: "uuid",
    gives: "p_file_id",
    body: `RETURN tenant_guard.open_file(v_ctx, '${OTHER_KIND}', p_file_id, '${PURPOSE}');`,
  },
  {
    name: "hold",
    takes: "p_file_id uuid, p_reason text",
    types: "uuid, text",
    gives: "p_file_id, p_reason",
    body: `RETURN pg_catalog.to_jsonb(tenant_guard.hold_file(v_ctx, '${KIND}', p_file_id, p_reason));`,
  },
  {
    name: "release",
    takes: "p_hold uuid, p_reason text",
    types: "uuid, text",
    gives: "p_hold, p_reason",
    body: `PERFORM tenant_guard.release_file_hold(v_ctx, '${KIND}', p_hold, p_reason);
           RETURN pg_catalog.to_jsonb(p_hold);`,
  },
] as const;

const plantedNames = COMMANDS.flatMap(({ name, types }) => [
  `public.al2437_${name}(${types})`,
  `tenant_guard.al2437_${name}(uuid, ${types})`,
]);

export async function removeTestKind(db: pg.Client) {
  for (const name of plantedNames) {
    await db.query(`DROP FUNCTION IF EXISTS ${name}`);
  }

  await db.query("DROP TABLE IF EXISTS private.al2437_uses");
  await db.query("BEGIN");

  for (const [table, trigger] of KEPT_BY) {
    await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
    await db.query(`DELETE FROM ${table} WHERE kind = ANY ($1)`, [
      [KIND, OTHER_KIND],
    ]);
    await db.query(`ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${trigger}`);
  }

  await db.query("COMMIT");
  await db.query("DELETE FROM private.file_removals");
  await db.query("DELETE FROM storage.objects WHERE bucket_id = $1", [
    KIND_ROW.bucket,
  ]);
  await db.query("DELETE FROM private.file_kinds WHERE kind = ANY ($1)", [
    [KIND, OTHER_KIND],
  ]);
}

export async function plantTestKind(db: pg.Client) {
  await db.query(
    "SELECT set_config('storage.allow_delete_query', 'true', FALSE)",
  );

  const { rows } = await db.query(
    "SELECT 1 FROM private.file_kinds WHERE kind = $1",
    [KIND],
  );

  if (rows.length > 0) {
    await removeTestKind(db);
  }

  await db.query(
    `INSERT INTO private.file_kinds
       (kind, bucket, add_by, read_by, hold_by, retention_class, max_bytes, content_types)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8),
            ($9, $2, '{care.access}', '{care.access}', '{}', $6, $7, $8)`,
    [
      KIND,
      KIND_ROW.bucket,
      KIND_ROW.addBy,
      KIND_ROW.readBy,
      KIND_ROW.holdBy,
      KIND_ROW.retentionClass,
      KIND_ROW.maxBytes,
      KIND_ROW.contentTypes,
      OTHER_KIND,
    ],
  );
  await db.query(
    `CREATE TABLE private.al2437_uses (
       tenant_id uuid, kind text, file_id uuid,
       FOREIGN KEY (tenant_id, kind, file_id)
         REFERENCES private.stored_files (tenant_id, kind, id)
     );
     GRANT INSERT ON private.al2437_uses TO tenant_guard;
     GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;`,
  );

  for (const { name, takes, types, gives, body } of COMMANDS) {
    await db.query(
      `SET ROLE tenant_guard;
       CREATE FUNCTION tenant_guard.al2437_${name}(p_tenant_id uuid, ${takes})
       RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $f$
       DECLARE v_ctx tenant_guard.command_context; v_kept jsonb;
       BEGIN
         v_ctx := tenant_guard.begin_human_command(p_tenant_id);
         ${body}
       END $f$;
       GRANT EXECUTE ON FUNCTION tenant_guard.al2437_${name}(uuid, ${types}) TO authenticated;
       RESET ROLE;
       CREATE FUNCTION public.al2437_${name}(${takes})
       RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $f$
         SELECT tenant_guard.al2437_${name}(authz.request_tenant_id(), ${gives})
       $f$;
       GRANT EXECUTE ON FUNCTION public.al2437_${name}(${types}) TO authenticated;`,
    );
  }

  await db.query("REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard");
}

const KEPT_BY = [
  ["private.file_holds", "file_hold_is_released_once"],
  ["private.stored_files", "stored_file_is_kept"],
] as const;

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
      { name = "march.csv", type = CSV_TYPE, size = 100 } = {},
    ) => human(actor, "al2437_start($1, $2, $3)", [name, type, size]),
    pending: (actor: ImportActor, id: string) =>
      human(actor, "al2437_pending($1)", [id]),
    keep: (actor: ImportActor, id: string) =>
      human(actor, "al2437_keep($1)", [id]),
    open: (actor: ImportActor, id: string, headers?: Record<string, string>) =>
      human(actor, "al2437_open($1)", [id], headers),
    openOther: (actor: ImportActor, id: string) =>
      human(actor, "al2437_open_other($1)", [id]),
    hold: (actor: ImportActor, id: string, reason = "Audit of March") =>
      human(actor, "al2437_hold($1, $2)", [id, reason]),
    release: (actor: ImportActor, id: string, reason = "Audit finished") =>
      human(actor, "al2437_release($1, $2)", [id, reason]),
    discard: (id: string, reason: string) =>
      worker("discard_file($1, $2)", [id, reason]),
    claim: (id: string) => worker("claim_file_removal($1)", [id]),
    finish: (id: string, attempt: number, problem: string | null = null) =>
      worker("finish_file_removal($1, $2, $3)", [id, attempt, problem]),

    async generation(actor: ImportActor, id: string) {
      return pendingSchema.parse(answer(await files.pending(actor, id)))
        .object_generation;
    },

    async check(
      actor: ImportActor,
      id: string,
      {
        type = CSV_TYPE,
        size = 100,
        sha = SHA,
        generation = "",
      }: {
        type?: string;
        size?: number;
        sha?: string;
        generation?: string;
      } = {},
    ) {
      return await worker("record_checked_file($1, $2, $3, $4, $5)", [
        id,
        type,
        size,
        sha,
        generation || (await files.generation(actor, id)),
      ]);
    },

    async arrives(actor: ImportActor, id: string) {
      await db.query(
        "INSERT INTO storage.objects (id, bucket_id, name) VALUES ($1, $2, $3)",
        [randomUUID(), KIND_ROW.bucket, `${actor.tenant}/${id}`],
      );
    },

    async swapped(actor: ImportActor, id: string) {
      await db.query(
        "DELETE FROM storage.objects WHERE bucket_id = $1 AND name = $2",
        [KIND_ROW.bucket, `${actor.tenant}/${id}`],
      );
      await files.arrives(actor, id);
    },

    async started(actor: ImportActor) {
      return startedSchema.parse(answer(await files.start(actor)));
    },

    async checked(actor: ImportActor) {
      const { file_id: id } = await files.started(actor);
      await files.arrives(actor, id);
      answer(await files.check(actor, id));

      return id;
    },

    async kept(actor: ImportActor) {
      const id = await files.checked(actor);
      answer(await files.keep(actor, id));

      return id;
    },

    async status(id: string) {
      const { rows } = await db.query(
        "SELECT status FROM private.stored_files WHERE id = $1",
        [id],
      );

      return rows.length === 0 ? null : readText(readColumn(rows[0], "status"));
    },

    async planned(id: string) {
      const { rows } = await db.query(
        "SELECT 1 FROM private.file_removals WHERE file_id = $1",
        [id],
      );

      return rows.length > 0;
    },

    async endUpload(id: string) {
      await db.query(
        "ALTER TABLE private.stored_files DISABLE TRIGGER stored_file_is_written_once",
      );
      await db.query(
        "UPDATE private.stored_files SET upload_ends_at = now() - interval '1 second' WHERE id = $1",
        [id],
      );
      await db.query(
        "ALTER TABLE private.stored_files ENABLE ALWAYS TRIGGER stored_file_is_written_once",
      );
    },

    async abandoned(actor: ImportActor) {
      const { file_id: id } = await files.started(actor);
      await files.endUpload(id);
      answer(await files.discard(id, "abandoned"));

      return id;
    },

    async openings(id: string) {
      const { rows } = await db.query(
        `SELECT tenant_id, user_id, action, resource_type, details,
                ip_address, user_agent, created_at IS NOT NULL AS timed
           FROM public.audit_logs WHERE resource_id = $1 ORDER BY created_at`,
        [id],
      );

      return readRows(rows);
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
