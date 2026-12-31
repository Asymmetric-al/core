import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { JsonObject } from "@asym/database/types";
import { importProfiles } from "@asym/lib/import/profiles";
import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { asService, asServiceWithin, call } from "../issue-2547/database-world";
import { claimArgs, dataOf } from "../issue-2547/harness";
import { giveImportRights } from "../issue-2543/import-rights";
import type { Arguments } from "../issue-2552/harness";
import { age, editing, sweeping } from "../issue-2555/sweep-world";
import {
  MATCHES,
  saved,
  stage,
  start,
  target,
  toColumns,
  toReview,
  turnOn,
  upload as sendWhole,
  pressConfirm,
} from "../issue-2557/harness";
import {
  addMember,
  callAs,
  codeOf,
  committedRows,
  realWorld,
  removeWorld,
} from "../issue-2557/real-world";
import type { Member, RealWorld } from "../issue-2557/real-world";
import { stepsAfter } from "../issue-2674/harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const UPLOADS = "public.imports_migration_uploads";
const ROLLBACK = "rollback_20270357366599_al2558_import_files.sql";
const FORWARD = "20270357366599_al2558_import_files.sql";

const beforeRights = [
  "cancel_data_import_upload(uuid,uuid,uuid)",
  "confirm_data_import(uuid,uuid,uuid,integer,integer,boolean,jsonb,jsonb)",
  "confirm_data_import_file_encoding(uuid,uuid,uuid)",
  "count_data_import_people(uuid,uuid,jsonb)",
  "end_data_import(uuid,uuid,uuid,text)",
  "finish_data_import_plan(uuid,uuid,uuid,integer)",
  "finish_data_import_upload(uuid,uuid,uuid,text,text)",
  "list_import_legal_holds(uuid)",
  "list_imports_source_namespaces(uuid)",
  "open_data_import_plan(uuid,uuid,uuid,integer,text)",
  "place_import_legal_hold(uuid,uuid,text,uuid,text,date)",
  "read_data_import(uuid,uuid)",
  "read_data_import_file(uuid,uuid)",
  "read_data_import_first_rows(uuid,uuid,uuid,integer)",
  "read_data_import_header(uuid,uuid,uuid,integer,integer)",
  "read_data_import_outcomes(uuid,uuid,text,integer,integer)",
  "read_data_import_plan(uuid,uuid,integer)",
  "read_data_import_problems(uuid,uuid,integer,integer)",
  "read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)",
  "read_imports_source_namespace(uuid,uuid)",
  "read_imports_switches(uuid)",
  "record_data_import_columns(uuid,uuid,uuid,integer,integer,text,text,jsonb,boolean,uuid)",
  "record_data_import_file(uuid,uuid,uuid,integer,uuid,text,text,bigint)",
  "record_data_import_upload_part(uuid,uuid,uuid,bigint,bigint)",
  "register_imports_source_namespace(uuid,text,text,text)",
  "release_import_legal_hold(uuid,uuid,uuid,text)",
  "request_data_import_file_read(uuid,uuid,uuid,integer,uuid,integer,text,integer)",
  "request_data_import_plan(uuid,uuid,uuid,integer)",
  "stage_data_import_rows(uuid,uuid,integer,integer,jsonb)",
  "start_data_import(uuid,uuid,text)",
  "start_data_import_upload(uuid,uuid,uuid,integer,text,text,bigint,text,text)",
];

const CORRECTIONS = "20270357366709_al2567_plan_edits.sql";
const LATER = "20270357366678_al2564_xlsx_files.sql";

const DIGEST = "a".repeat(64);
const ANY_ID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gu;
const OTHER_DIGEST = "b".repeat(64);

const STATES = [
  "receiving",
  "cancelled",
  "waiting",
  "clean",
  "refused",
  "infected",
] as const;

const FORWARD_STEPS = new Set([
  "receiving>cancelled",
  "receiving>waiting",
  "waiting>clean",
  "waiting>refused",
  "waiting>infected",
]);

const answerSchema = z.looseObject({
  outcome: z.string(),
  import: z.looseObject({ id: z.string(), revision: z.number() }).optional(),
  upload: z
    .looseObject({
      id: z.string(),
      state: z.string(),
      received_bytes: z.number(),
    })
    .optional(),
  request_id: z.string().nullable().optional(),
});

type Answer = z.output<typeof answerSchema>;

const inMigration = (name: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", name),
    "utf-8",
  );

const withoutTransaction = (sql: string) =>
  sql.replace(/^BEGIN;$/mu, "").replace(/^COMMIT;$/mu, "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2558: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

const asked = async (
  client: pg.Client,
  member: Member,
  name: string,
  args: Arguments,
): Promise<Answer> => {
  const answer = await callAs(client, member, name, {
    p_tenant_id: member.tenant,
    ...args,
  });

  return answerSchema.parse(
    "code" in answer
      ? { outcome: `${answer.code} ${answer.message}` }
      : answer.data,
  );
};

const committed = async (
  client: pg.Client,
  member: Member,
  name: string,
  args: Arguments,
): Promise<Answer> => {
  await client.query("begin");
  const answer = await asked(client, member, name, args);
  await client.query("commit");

  return answer;
};

type Ask = (member: Member, name: string, args: Arguments) => Promise<Answer>;

const newImport = async (ask: Ask, member: Member) => {
  const importId = randomUUID();

  await ask(member, "start_data_import", {
    p_operation_id: importId,
    p_kind: "people_import",
  });

  return importId;
};

const startArgs = (importId: string, changes: Arguments = {}): Arguments => ({
  p_operation_id: randomUUID(),
  p_import_id: importId,
  p_expected_revision: 1,
  p_file_name: "People of Bangkok.csv",
  p_file_type: "csv",
  p_file_bytes: 10,
  p_profile_id: "staff-import",
  p_profile_version: "2",
  ...changes,
});

const startIn = async (
  ask: Ask,
  member: Member,
  importId: string,
  changes: Arguments = {},
) => {
  const { upload } = await ask(
    member,
    "start_data_import_upload",
    startArgs(importId, changes),
  );

  return { p_import_id: importId, p_upload_id: upload?.id ?? "" };
};

const partArgs = (session: Arguments, from: number, received: number) => ({
  ...session,
  p_from_byte: from,
  p_received_bytes: received,
});

const sealed = { p_file_sha256: DIGEST, p_generation: "g1" };

const sentIn = async (
  ask: Ask,
  member: Member,
  importId: string,
  changes: Arguments = {},
) => {
  const session = await startIn(ask, member, importId, changes);
  await ask(member, "record_data_import_upload_part", partArgs(session, 0, 10));

  return session;
};

const finishedIn = async (
  ask: Ask,
  member: Member,
  importId: string,
  changes: Arguments = {},
) => {
  const session = await sentIn(ask, member, importId, changes);

  const finished = await ask(member, "finish_data_import_upload", {
    ...session,
    ...sealed,
  });

  return { session, finished, request: finished.request_id ?? "" };
};

const HEADERS = [
  { row: 1, rowCount: 2, columns: [{ column: 1, header: "Name" }] },
  { row: 3, code: "header_row_not_usable" },
];

const FOUND = {
  p_separator: ",",
  p_text_encoding: "windows-1252",
  p_row_count: 3,
  p_column_ends: [3, 0],
  p_samples: ["José"],
  p_header_reads: HEADERS,
};

describe.skipIf(!ADMIN_URL)(
  "#2558 the files of an import on a real database",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    beforeEach(async () => {
      await db.query("begin");
    });

    afterEach(async () => {
      await db.query("rollback");
    });

    afterAll(async () => {
      await db.end();
    });

    const ask: Ask = async (member, name, args) =>
      await asked(db, member, name, args);

    const attempt = async (
      sql: string,
      values: unknown[] = [],
      as = "postgres",
    ) => {
      await db.query("savepoint attempt");

      try {
        await db.query(`set local role ${as}`);
        await db.query(sql, values);
        await db.query("reset role");
        await db.query("release savepoint attempt");

        return "";
      } catch (error) {
        await db.query("rollback to savepoint attempt");

        return codeOf(error);
      }
    };

    const rowOf = async (id: unknown) => {
      const { rows } = await db.query(
        `select to_jsonb(u) as row from ${UPLOADS} u where u.id = $1`,
        [id],
      );

      return z.object({ row: z.record(z.string(), z.json()) }).parse(rows[0])
        .row;
    };

    const importOf = async (id: string) => {
      const { rows } = await db.query(
        "select to_jsonb(i) as row from public.imports_migration_imports i where i.id = $1",
        [id],
      );

      return z.object({ row: z.record(z.string(), z.json()) }).parse(rows[0])
        .row;
    };

    const opened = async () => {
      const world = await realWorld(db);
      await turnOn(world);
      await turnOn(world, world.B);
      const member = world.staffOf(world.A);

      return { world, member, importId: await newImport(ask, member) };
    };

    const service = async (world: RealWorld, name: string, args: JsonObject) =>
      z
        .looseObject({ outcome: z.string() })
        .parse(dataOf(await world.work.rpc(name, args)));

    const claim = async (world: RealWorld, request: string, seconds = 120) =>
      z.object({ fencing_token: z.number() }).parse(
        dataOf(
          await world.work.rpc("claim_workflow_chunk", {
            ...claimArgs(world.A, request),
            p_lease_seconds: seconds,
            p_chunk_size: 100,
          }),
        ),
      ).fencing_token;

    const verdict = async (
      world: RealWorld,
      request: string,
      state = "clean",
    ) =>
      await service(world, "record_import_file_verdict", {
        p_dispatch_request_id: request,
        p_verdict: state,
      });

    const read = async (
      world: RealWorld,
      request: string,
      changes: JsonObject = {},
    ) => {
      await verdict(world, request);

      return await service(world, "finish_import_file_read", {
        p_dispatch_request_id: request,
        p_fencing_token: await claim(world, request),
        ...FOUND,
        ...changes,
      });
    };

    it("gives no client role and no worker a way to the table", async () => {
      for (const as of ["anon", "authenticated", "service_role"]) {
        for (const sql of [
          `select 1 from ${UPLOADS}`,
          `update ${UPLOADS} set state = 'clean'`,
          `delete from ${UPLOADS}`,
          `insert into ${UPLOADS} default values`,
        ]) {
          await expect(attempt(sql, [], as)).resolves.toBe("42501");
        }
      }
    });

    it("starts the 24 hours and the class of an unfinished upload with its first moment", async () => {
      const { member, importId } = await opened();
      const before = new Date();
      const { p_upload_id: id } = await startIn(ask, member, importId);
      const row = await rowOf(id);

      expect(row).toMatchObject({
        state: "receiving",
        retention_class: "unfinished_upload",
        received_bytes: 0,
        profile_id: "staff-import",
        profile_version: "2",
        file_sha256: null,
        started_by: member.user,
      });
      expect(
        Date.parse(z.string().parse(row.started_at)),
      ).toBeGreaterThanOrEqual(before.getTime() - 5000);

      for (const change of [
        "started_at = now()",
        "retention_class = 'import_file'",
        "retention_class = null",
      ]) {
        await expect(
          attempt(`update ${UPLOADS} set ${change} where id = $1`, [id]),
        ).resolves.toMatch(/^23/u);
      }
    });

    it("cancels the first unfinished upload on discard and keeps its original 24 hours", async () => {
      const { member, importId } = await opened();
      const session = await startIn(ask, member, importId);
      const before = await rowOf(session.p_upload_id);

      await expect(
        ask(member, "discard_data_import", {
          p_import_id: importId,
          p_operation_id: randomUUID(),
          p_expected_revision: 1,
        }),
      ).resolves.toMatchObject({ outcome: "recorded" });

      const stopped = await rowOf(session.p_upload_id);

      expect(stopped).toMatchObject({
        state: "cancelled",
        file_name: null,
        retention_class: "unfinished_upload",
        started_at: before.started_at,
      });
      await expect(
        ask(member, "record_data_import_upload_part", partArgs(session, 0, 10)),
      ).resolves.toMatchObject({ outcome: "changed_elsewhere" });
      await expect(rowOf(session.p_upload_id)).resolves.toEqual(stopped);
    });

    it("stores no upload without its class, and none that does not start empty", async () => {
      const { member, importId, world } = await opened();

      const insert = async (
        retention: string | null,
        state = "receiving",
        receivedBytes = 0,
      ) =>
        await attempt(
          `insert into ${UPLOADS} (tenant_id, environment, import_id, origin_import_id, operation_id, import_revision, started_by, file_name, file_type, file_bytes, profile_id, profile_version, retention_class, state, received_bytes)
         values ($1, 'preview', $2, $2, $3, 1, $4, $5, 'csv', 1, 'staff-import', '2', $6, $7, $8)`,
          [
            world.A,
            importId,
            randomUUID(),
            member.user,
            state === "receiving" ? "a.csv" : null,
            retention,
            state,
            receivedBytes,
          ],
        );

      await expect(insert(null)).resolves.toBe("23502");
      await expect(insert("import_file")).resolves.toBe("23514");
      await expect(insert("unfinished_upload")).resolves.toBe("");
      await expect(insert("unfinished_upload", "cancelled")).resolves.toBe(
        "23514",
      );
      await expect(insert("unfinished_upload", "receiving", 1)).resolves.toBe(
        "23514",
      );
    });

    it("moves a file forward only", async () => {
      const { member, importId } = await opened();
      const { session } = await finishedIn(ask, member, importId);

      await db.query(
        `alter table ${UPLOADS} disable trigger imports_migration_uploads_guard`,
      );

      const constraints = await db.query(
        `select conname from pg_constraint where conrelid = '${UPLOADS}'::regclass and contype = 'c' and conname like '%\\_check'`,
      );

      for (const row of constraints.rows) {
        const { conname } = z.object({ conname: z.string() }).parse(row);
        await db.query(`alter table ${UPLOADS} drop constraint ${conname}`);
      }

      for (const from of STATES) {
        for (const to of STATES) {
          await db.query("savepoint pair");
          await db.query("set local session_replication_role = replica");
          await db.query(
            `alter table ${UPLOADS} disable trigger imports_migration_uploads_forward_only`,
          );
          await db.query(`update ${UPLOADS} set state = $2 where id = $1`, [
            session.p_upload_id,
            from,
          ]);
          await db.query(
            `alter table ${UPLOADS} enable always trigger imports_migration_uploads_forward_only`,
          );

          const isAllowed = from === to || FORWARD_STEPS.has(`${from}>${to}`);

          await expect(
            attempt(`update ${UPLOADS} set state = $2 where id = $1`, [
              session.p_upload_id,
              to,
            ]),
            `${from} to ${to}`,
          ).resolves.toBe(isAllowed ? "" : "23514");
          await db.query("rollback to savepoint pair");
        }
      }
    });

    it("fixes the size, the digest and the generation of a finished file", async () => {
      const { member, importId } = await opened();
      const { session } = await finishedIn(ask, member, importId);

      for (const change of [
        `file_sha256 = '${OTHER_DIGEST}'`,
        "generation = 'g2'",
        "file_bytes = 11, received_bytes = 11",
        "finished_at = now() + interval '1 day'",
        "profile_version = '1'",
        "id = gen_random_uuid()",
      ]) {
        await expect(
          attempt(`update ${UPLOADS} set ${change} where id = $1`, [
            session.p_upload_id,
          ]),
          change,
        ).resolves.toBe("23514");
      }

      await expect(
        ask(member, "finish_data_import_upload", {
          ...session,
          ...sealed,
          p_file_sha256: OTHER_DIGEST,
        }),
      ).resolves.toEqual({
        outcome: "22023 imports: the bytes of a file never change",
      });
    });

    it("rejects an operation used by an earlier step before taking any bytes", async () => {
      const { member, importId } = await opened();
      await expect(
        ask(
          member,
          "start_data_import_upload",
          startArgs(importId, { p_operation_id: importId }),
        ),
      ).resolves.toEqual({ outcome: "22023 operation_id_is_used" });
      expect(
        (
          await db.query(
            "select id from public.imports_migration_uploads where import_id=$1",
            [importId],
          )
        ).rows,
      ).toEqual([]);
    });

    it("gives a repeated start its first session, and another person none", async () => {
      const { world, member, importId } = await opened();
      const args = startArgs(importId);
      const first = await ask(member, "start_data_import_upload", args);

      const session = {
        p_import_id: importId,
        p_upload_id: first.upload?.id ?? "",
      };

      await ask(
        member,
        "record_data_import_upload_part",
        partArgs(session, 0, 4),
      );

      await expect(
        ask(member, "start_data_import_upload", args),
      ).resolves.toMatchObject({
        outcome: "existing",
        upload: { id: first.upload?.id, received_bytes: 4 },
      });
      await expect(
        ask(member, "start_data_import_upload", { ...args, p_file_bytes: 11 }),
      ).resolves.toMatchObject({ outcome: "22023 operation_id_is_used" });

      const colleague = await addMember(db, world.A, { admin: true });

      await expect(
        ask(colleague, "start_data_import_upload", args),
      ).resolves.toMatchObject({ outcome: "22023 operation_id_is_used" });

      for (const [name, more] of [
        [
          "record_data_import_upload_part",
          { p_from_byte: 4, p_received_bytes: 10 },
        ],
        ["finish_data_import_upload", sealed],
        ["cancel_data_import_upload", {}],
      ] as const) {
        await expect(
          ask(colleague, name, { ...session, ...more }),
        ).resolves.toEqual({
          outcome: "not_found",
        });
      }
    });

    it("does not advance a replacement under the lock after a mapping edit", async () => {
      const { world, member } = await opened();
      const s = stage(world);
      const draft = await toColumns(s);

      const open = await startIn(ask, member, draft.id, {
        p_expected_revision: draft.revision,
      });

      const edited = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(draft),
          columns: MATCHES,
        }),
      );

      expect(edited.revision).toBeGreaterThan(draft.revision);
      await expect(
        ask(member, "record_data_import_upload_part", partArgs(open, 0, 10)),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });
      await expect(rowOf(open.p_upload_id)).resolves.toMatchObject({
        received_bytes: 0,
      });
    });

    it("takes a part only where the last one ended", async () => {
      const { member, importId } = await opened();
      const session = await startIn(ask, member, importId);

      const part = async (from: number, received: number) => {
        const answer = await ask(
          member,
          "record_data_import_upload_part",
          partArgs(session, from, received),
        );

        return answer.upload?.received_bytes ?? answer.outcome;
      };

      await expect(part(0, 4)).resolves.toBe(4);
      await expect(part(0, 6)).resolves.toBe(4);
      await expect(part(6, 8)).resolves.toBe(4);
      await expect(part(4, 4)).resolves.toBe(4);
      await expect(part(4, 11)).resolves.toMatch(/^23514/u);
      await expect(part(4, 10)).resolves.toBe(10);
    });

    it("makes a finished upload the file of the import and asks for its read, or neither", async () => {
      const { world, member, importId } = await opened();
      const short = await startIn(ask, member, importId);

      const early = await ask(member, "finish_data_import_upload", {
        ...short,
        ...sealed,
      });

      expect(early.outcome).toMatch(/^23514/u);
      await expect(importOf(importId)).resolves.toMatchObject({
        status: "draft",
        file_id: null,
        revision: 1,
      });

      const { session, finished, request } = await finishedIn(
        ask,
        member,
        importId,
      );

      expect(finished).toMatchObject({
        outcome: "recorded",
        import: { revision: 2 },
        upload: { state: "waiting", retention_class: "import_file" },
      });
      await expect(rowOf(session.p_upload_id)).resolves.toMatchObject({
        file_name: null,
      });
      await expect(importOf(importId)).resolves.toMatchObject({
        status: "checking_file",
        file_id: session.p_upload_id,
        file_name: "People of Bangkok.csv",
        file_bytes: 10,
      });

      const [row] = await world.work.requests();

      expect(row).toMatchObject({
        id: request,
        product_area: "imports-migration",
        subject_type: "import_file",
        subject_id: session.p_upload_id,
        context: {
          planRevision: 1,
          chunk: 1,
          actorId: world.personOf(world.A),
        },
      });

      const kept = JSON.stringify(row).replaceAll(ANY_ID, "");

      expect(kept).not.toMatch(/Bangkok|csv/u);
      expect(kept).not.toContain(DIGEST.slice(0, 4));

      await expect(
        ask(member, "finish_data_import_upload", { ...session, ...sealed }),
      ).resolves.toMatchObject({
        outcome: "existing",
        import: { revision: 2 },
        request_id: request,
      });
      await expect(world.work.requests()).resolves.toHaveLength(1);
    });

    it("changes nothing when the import got another file after the upload began", async () => {
      const { member, importId } = await opened();
      const late = await sentIn(ask, member, importId);
      const { session } = await finishedIn(ask, member, importId);

      await expect(
        ask(member, "finish_data_import_upload", { ...late, ...sealed }),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });
      await expect(importOf(importId)).resolves.toMatchObject({
        file_id: session.p_upload_id,
        revision: 2,
      });
      await expect(rowOf(late.p_upload_id)).resolves.toMatchObject({
        state: "cancelled",
      });
      await expect(
        ask(member, "start_data_import_upload", startArgs(importId)),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });
    });

    it("gives up an unfinished upload, and never a finished one", async () => {
      const { member, importId } = await opened();
      const session = await sentIn(ask, member, importId);

      for (const _ of [1, 2]) {
        await expect(
          ask(member, "cancel_data_import_upload", session),
        ).resolves.toMatchObject({ outcome: "recorded" });
      }

      await expect(rowOf(session.p_upload_id)).resolves.toMatchObject({
        state: "cancelled",
        file_name: null,
        retention_class: "unfinished_upload",
      });
      await expect(
        ask(
          member,
          "record_data_import_upload_part",
          partArgs(session, 10, 10),
        ),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });
      await expect(
        ask(member, "finish_data_import_upload", { ...session, ...sealed }),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });

      const { session: kept } = await finishedIn(ask, member, importId);

      await expect(
        ask(member, "cancel_data_import_upload", kept),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });
    });

    it("answers another ministry as if the upload were not there", async () => {
      const { world, member, importId } = await opened();
      const { session } = await finishedIn(ask, member, importId);
      const stranger = world.staffOf(world.B);
      const own = await newImport(ask, stranger);

      for (const [name, args] of [
        ["start_data_import_upload", startArgs(importId)],
        ["record_data_import_upload_part", partArgs(session, 0, 10)],
        ["finish_data_import_upload", { ...session, ...sealed }],
        ["cancel_data_import_upload", session],
        ["read_data_import_file", { p_import_id: importId }],
        [
          "request_data_import_file_read",
          {
            ...session,
            p_operation_id: randomUUID(),
            p_expected_revision: 2,
            p_read_revision: 1,
            p_separator: ";",
          },
        ],
        ["confirm_data_import_file_encoding", session],
      ] satisfies [string, Arguments][]) {
        const others = [
          args,
          { ...args, p_import_id: randomUUID() },
          ...("p_upload_id" in args ? [{ ...args, p_import_id: own }] : []),
        ];

        for (const given of others) {
          await expect(ask(stranger, name, given), name).resolves.toEqual({
            outcome: "not_found",
          });
        }
      }
    });

    it("finds no upload of one import in another import of the same person", async () => {
      const { member, importId } = await opened();
      const { session } = await finishedIn(ask, member, importId);

      const open = await sentIn(ask, member, importId, {
        p_expected_revision: 2,
      });

      const other = await newImport(ask, member);

      for (const [name, args] of [
        ["record_data_import_upload_part", partArgs(open, 0, 10)],
        ["finish_data_import_upload", { ...open, ...sealed }],
        ["cancel_data_import_upload", open],
        [
          "request_data_import_file_read",
          {
            ...session,
            p_operation_id: randomUUID(),
            p_expected_revision: 1,
            p_read_revision: 1,
            p_separator: ";",
          },
        ],
        ["confirm_data_import_file_encoding", session],
      ] satisfies [string, Arguments][]) {
        await expect(
          ask(member, name, { ...args, p_import_id: other }),
          name,
        ).resolves.toEqual({ outcome: "not_found" });
      }

      await expect(rowOf(open.p_upload_id)).resolves.toMatchObject({
        state: "receiving",
        import_id: importId,
      });
    });

    it("needs the switch for every command", async () => {
      const world = await realWorld(db);
      await turnOn(world);
      const member = world.staffOf(world.A);
      const importId = await newImport(ask, member);
      const { session } = await finishedIn(ask, member, importId);

      await db.query(
        `insert into public.imports_migration_switch_changes
       select (jsonb_populate_record(s, jsonb_build_object('revision', s.revision + 1, 'was_on', true, 'is_on', false, 'id', gen_random_uuid(), 'operation_id', gen_random_uuid()))).*
         from public.imports_migration_switch_changes s where s.tenant_id = $1 and s.target = 'people_import' order by s.revision desc limit 1`,
        [world.A],
      );

      for (const [name, args] of [
        ["start_data_import_upload", startArgs(importId)],
        ["record_data_import_upload_part", partArgs(session, 0, 10)],
        ["finish_data_import_upload", { ...session, ...sealed }],
        ["cancel_data_import_upload", session],
        [
          "request_data_import_file_read",
          {
            ...session,
            p_operation_id: randomUUID(),
            p_expected_revision: 2,
            p_read_revision: 1,
            p_separator: ";",
          },
        ],
        ["confirm_data_import_file_encoding", session],
      ] satisfies [string, Arguments][]) {
        await expect(ask(member, name, args), name).resolves.toEqual({
          outcome: "not_switched_on",
        });
      }
    });

    it("stores a verdict once, and no other one after it", async () => {
      const { world, member, importId } = await opened();
      const { session, request } = await finishedIn(ask, member, importId);

      await expect(verdict(world, request, "infected")).resolves.toMatchObject({
        outcome: "recorded",
        state: "infected",
      });
      await expect(verdict(world, request, "clean")).resolves.toMatchObject({
        state: "infected",
      });
      await expect(rowOf(session.p_upload_id)).resolves.toMatchObject({
        state: "infected",
      });
      await expect(
        ask(member, "request_data_import_file_read", {
          ...session,
          p_operation_id: randomUUID(),
          p_expected_revision: 2,
          p_read_revision: 1,
          p_separator: ";",
        }),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });
    });

    it("keeps what was read only for a clean file, and only from the worker that holds the lease", async () => {
      const { world, member, importId } = await opened();
      const { session, request } = await finishedIn(ask, member, importId);
      const token = await claim(world, request);

      const finish = async (fencing: number) =>
        await world.work.rpc("finish_import_file_read", {
          p_dispatch_request_id: request,
          p_fencing_token: fencing,
          ...FOUND,
        });

      await expect(finish(token)).resolves.toMatchObject({ code: "23514" });
      await verdict(world, request);
      await expect(finish(token + 1)).resolves.toMatchObject({
        code: "55000",
        message: "workflow_chunk_lease_lost",
      });
      await expect(finish(token)).resolves.toMatchObject({
        data: { outcome: "recorded" },
      });
      await expect(rowOf(session.p_upload_id)).resolves.toMatchObject({
        state: "clean",
        row_count: 3,
        column_ends: [3, 0],
        encoding_confirmed: false,
        samples: ["José"],
      });
      await expect(finish(token)).resolves.toMatchObject({
        data: { outcome: "replaced" },
      });
    });

    it("ignores stops from before the claim and from the expired worker", async () => {
      const { world, member, importId } = await opened();
      const { session, request } = await finishedIn(ask, member, importId);
      await verdict(world, request);
      const old = await claim(world, request, 1);
      await db.query("select pg_sleep(1.1)");
      const live = await claim(world, request);
      expect(live).toBeGreaterThan(old);

      const stop = {
        p_dispatch_request_id: request,
        p_code: "file_being_checked",
      };

      await expect(
        service(world, "stop_import_file_read", stop),
      ).resolves.toEqual({ outcome: "replaced" });
      await expect(
        world.work.rpc("stop_import_file_read", {
          ...stop,
          p_fencing_token: old,
        }),
      ).resolves.toMatchObject({
        code: "55000",
        message: "workflow_chunk_lease_lost",
      });
      await expect(
        service(world, "finish_import_file_read", {
          p_dispatch_request_id: request,
          p_fencing_token: live,
          ...FOUND,
        }),
      ).resolves.toMatchObject({ outcome: "recorded" });
      await expect(rowOf(session.p_upload_id)).resolves.toMatchObject({
        read_stopped: null,
        row_count: 3,
      });
    });

    const headerOf = async (
      member: Member,
      session: Arguments,
      row: number,
      revision = 1,
    ) =>
      await ask(member, "read_data_import_header", {
        ...session,
        p_read_revision: revision,
        p_header_row: row,
      });

    it("gives what was found below one row of names, and never all of it with the file", async () => {
      const { world, member, importId } = await opened();
      const { session, request } = await finishedIn(ask, member, importId);

      await expect(headerOf(member, session, 1)).resolves.toEqual({
        outcome: "changed_elsewhere",
      });
      await read(world, request);

      for (const [row, header] of [
        [1, HEADERS[0]],
        [3, HEADERS[1]],
        [2, null],
      ] as const) {
        await expect(headerOf(member, session, row)).resolves.toEqual({
          outcome: "found",
          tenant_id: world.A,
          judged: true,
          row_count: row === 1 ? 2 : null,
        });

        await expect(
          asServiceWithin(db, "read_import_file_values", {
            p_actor_user_id: member.user,
            p_membership_id: member.assignment ?? null,
            p_import_id: importId,
            p_upload_id: session.p_upload_id ?? null,
            p_part: "header",
            p_header_row: row,
            p_read_revision: 1,
          }),
        ).resolves.toEqual({
          data: {
            outcome: "found",
            tenant_id: world.A,
            judged: true,
            previous: [],
            header,
          },
        });
      }

      const seen = await callAs(db, member, "read_data_import_file", {
        p_tenant_id: member.tenant,
        p_import_id: importId,
      });

      expect(seen).toMatchObject({ data: { file: { row_count: 3 } } });
      expect(JSON.stringify(seen)).not.toMatch(/header_reads|Name/u);

      await expect(
        ask(member, "confirm_data_import_file_encoding", session),
      ).resolves.not.toHaveProperty("upload.header_reads");
      await expect(headerOf(member, session, 1, 2)).resolves.toEqual({
        outcome: "changed_elsewhere",
      });
      await expect(
        headerOf(world.staffOf(world.B), session, 1),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });

      await db.query(
        `update ${UPLOADS} set header_reads = null where id = $1`,
        [session.p_upload_id],
      );
      await expect(headerOf(member, session, 1)).resolves.toMatchObject({
        judged: false,
      });
    });

    it("forgets what came out of a file when another one takes its place", async () => {
      const { world, member, importId } = await opened();
      const { session, request } = await finishedIn(ask, member, importId);
      await read(world, request);

      const next = await sentIn(ask, member, importId, {
        p_expected_revision: 2,
      });

      await expect(rowOf(session.p_upload_id)).resolves.toMatchObject({
        samples: ["José"],
        header_reads: HEADERS,
        header_counts: { 1: 2 },
      });
      await ask(member, "finish_data_import_upload", { ...next, ...sealed });

      await expect(rowOf(session.p_upload_id)).resolves.toMatchObject({
        import_id: importId,
        file_sha256: DIGEST,
        samples: null,
        header_reads: null,
        header_counts: null,
      });
    });

    it("forgets what came out of a file when the import is confirmed", async () => {
      const { world } = await opened();
      const s = stage(world);
      const record = await toReview(s);
      const fileId = (await importOf(record.id)).file_id;

      const before = await rowOf(fileId);
      expect(before.header_reads).toHaveLength(5);

      const confirmed = await pressConfirm(s, record.id, { planRevision: 1 });

      expect(confirmed.outcome).toBe("recorded");
      await expect(rowOf(fileId)).resolves.toMatchObject({
        import_id: record.id,
        row_count: before.row_count,
        header_reads: null,
        header_counts: null,
      });
    });

    it.each(["is confirmed", "takes another file"])(
      "forgets the name of a file that somebody stopped sending when the import %s",
      async (change) => {
        const { world, member } = await opened();
        const s = stage(world);
        const record = await toReview(s);
        const colleague = await addMember(db, world.A, { admin: true });

        const left = await startIn(ask, colleague, record.id, {
          p_expected_revision: record.revision,
          p_file_name: "Gift list of John Smith.csv",
        });

        const parts = partArgs(left, 0, 4);
        await ask(colleague, "record_data_import_upload_part", parts);
        const before = await rowOf(left.p_upload_id);
        expect(before).toMatchObject({ state: "receiving" });

        await expect(
          change === "is confirmed"
            ? ask(member, "confirm_data_import", {
                p_operation_id: randomUUID(),
                p_import_id: record.id,
                p_plan_revision: 1,
                p_expected_revision: record.revision,
                p_may_wait: true,
                p_left_out_fields: [],
              })
            : finishedIn(ask, member, record.id, {
                p_expected_revision: record.revision,
              }).then(({ finished }) => finished),
        ).resolves.toMatchObject({ outcome: "recorded" });

        await expect(rowOf(left.p_upload_id)).resolves.toEqual({
          ...before,
          state: "cancelled",
          file_name: null,
        });
        await expect(
          ask(
            colleague,
            "record_data_import_upload_part",
            partArgs(left, 4, 10),
          ),
        ).resolves.toEqual({ outcome: "changed_elsewhere" });
      },
    );

    it("keeps the origin, the file name and the findings below each row internal", async () => {
      const { member, importId } = await opened();

      const { upload } = await ask(
        member,
        "start_data_import_upload",
        startArgs(importId),
      );

      const {
        header_reads: found,
        header_counts: counts,
        origin_import_id: origin,
        file_name: name,
        ...told
      } = await rowOf(upload?.id);

      expect(origin).toBe(importId);

      expect(name).toBe(startArgs(importId).p_file_name);
      expect(found).toBeNull();
      expect(counts).toBeNull();
      expect(Object.keys(upload ?? {}).toSorted()).toEqual(
        Object.keys(told).toSorted(),
      );
    });

    it("takes no operation again whose import was deleted", async () => {
      const { member, importId } = await opened();
      const args = startArgs(importId);
      const first = await ask(member, "start_data_import_upload", args);

      await db.query(`update ${UPLOADS} set import_id = null where id = $1`, [
        first.upload?.id,
      ]);

      await expect(
        ask(member, "start_data_import_upload", {
          ...args,
          p_import_id: await newImport(ask, member),
        }),
      ).resolves.toEqual({ outcome: "22023 operation_id_is_used" });
    });

    it("keeps which bytes custody holds when a draft is swept, and nothing of what they say", async () => {
      const { world, member } = await opened();
      const s = stage(world);
      const draft = saved(await sendWhole(s, await start(s), "Name\nAna\n"));
      const fileId = (await importOf(draft.id)).file_id;

      const open = await startIn(ask, member, draft.id, {
        p_expected_revision: draft.revision,
        p_profile_version: importProfiles.current("staff-import").version,
      });

      const pending = await s.commands.nextPart(s.caller(), {
        importId: draft.id,
        uploadId: open.p_upload_id,
      });

      if (
        pending.outcome === "refused" ||
        pending.upload.nextPart === undefined
      ) {
        throw new Error("No open place before the sweep");
      }

      const before = await rowOf(fileId);
      const sweeps = sweeping(db, world);

      await age(db, draft.id, 15);
      await editing(db, ["uploads"], async () => {
        await db.query(
          `update ${UPLOADS} set started_at = now() - interval '25 hours' where id = $1`,
          [open.p_upload_id],
        );
      });
      await sweeps.startDeleting("import_draft");
      await sweeps.sweep();

      await expect(
        s.put(pending.upload.nextPart.address, new Uint8Array(10)),
      ).resolves.toBe(403);

      const { rows } = await db.query(
        "select status, file_id from public.imports_migration_imports where id = $1",
        [draft.id],
      );

      expect(rows).toEqual([{ status: "discarded", file_id: null }]);
      await expect(rowOf(fileId)).resolves.toEqual({
        ...before,
        import_id: draft.id,
        samples: null,
        header_reads: null,
        header_counts: null,
      });
      await expect(rowOf(open.p_upload_id)).resolves.toMatchObject({
        import_id: draft.id,
        state: "cancelled",
        file_name: null,
      });
      await expect(
        ask(member, "record_data_import_upload_part", partArgs(open, 0, 10)),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });
      await expect(
        s.queries.readImport(s.caller(), draft.id),
      ).resolves.toMatchObject({
        outcome: "found",
        status: { code: "discarded" },
      });
    });

    it("leaves nothing of what a file says in a row without an import, whoever takes it away", async () => {
      const { world, member, importId } = await opened();
      const { session, request } = await finishedIn(ask, member, importId);
      await read(world, request);

      await db.query(`update ${UPLOADS} set import_id = null where id = $1`, [
        session.p_upload_id,
      ]);

      await expect(rowOf(session.p_upload_id)).resolves.toMatchObject({
        import_id: null,
        file_sha256: DIGEST,
        row_count: 3,
        samples: null,
        header_reads: null,
        header_counts: null,
      });
    });

    it("gives an upload to no other import, and stores none without one", async () => {
      const { member, importId } = await opened();
      const session = await startIn(ask, member, importId);
      const other = await newImport(ask, member);

      await expect(
        attempt(`update ${UPLOADS} set origin_import_id = $2 where id = $1`, [
          session.p_upload_id,
          other,
        ]),
      ).resolves.toBe("23514");
      await expect(
        attempt(`update ${UPLOADS} set import_id = $2 where id = $1`, [
          session.p_upload_id,
          other,
        ]),
      ).resolves.toBe("23514");
      await expect(
        attempt(
          `insert into ${UPLOADS} (tenant_id, environment, origin_import_id, operation_id, import_revision, started_by, file_name, file_type, file_bytes, profile_id, profile_version, retention_class)
           select tenant_id, environment, origin_import_id, gen_random_uuid(), 1, started_by, file_name, file_type, 0, profile_id, profile_version, retention_class
             from ${UPLOADS} where id = $1`,
          [session.p_upload_id],
        ),
      ).resolves.toBe("23514");

      await db.query(`update ${UPLOADS} set import_id = null where id = $1`, [
        session.p_upload_id,
      ]);
      await expect(
        attempt(`update ${UPLOADS} set origin_import_id = $2 where id = $1`, [
          session.p_upload_id,
          other,
        ]),
      ).resolves.toBe("23514");
      await expect(
        attempt(`update ${UPLOADS} set import_id = $2 where id = $1`, [
          session.p_upload_id,
          importId,
        ]),
      ).resolves.toBe("23514");
    });

    it("answers no command with a file name for Prepare alone, first or repeated, and keeps the name stored", async () => {
      const { world, member: manager, importId } = await opened();
      const preparer = await addMember(db, world.A);
      await giveImportRights(db, preparer.user, world.A, ["imports.prepare"]);
      const said: string[] = [];
      const named: string[] = [];

      const tell = async (
        name: string,
        args: Arguments,
        times = 1,
      ): Promise<Answer> => {
        const answer = await ask(preparer, name, args);
        said.push(`${name} ${answer.outcome}`);

        if (JSON.stringify(answer).includes("Bangkok")) {
          named.push(`${name} ${answer.outcome}`);
        }

        return times === 1 ? answer : await tell(name, args, times - 1);
      };

      const uploadHere = async (revision: number) => {
        const { upload } = await tell(
          "start_data_import_upload",
          startArgs(importId, { p_expected_revision: revision }),
          2,
        );

        const session = {
          p_import_id: importId,
          p_upload_id: upload?.id ?? "",
        };

        await tell("record_data_import_upload_part", partArgs(session, 0, 10));

        return session;
      };

      const { session, request } = await finishedIn(ask, manager, importId);
      await tell("start_data_import", {
        p_operation_id: importId,
        p_kind: "people_import",
      });
      await read(world, request);
      await tell("confirm_data_import_file_encoding", session, 2);

      const again = await tell(
        "request_data_import_file_read",
        {
          ...session,
          p_operation_id: randomUUID(),
          p_expected_revision: 3,
          p_read_revision: 1,
          p_separator: ";",
        },
        2,
      );

      await tell("request_data_import_file_read", {
        ...session,
        p_operation_id: randomUUID(),
        p_expected_revision: 4,
        p_read_revision: 2,
        p_separator: null,
      });
      expect(again.import?.revision).toBe(4);

      for (const [index, confirmed] of [false, true].entries()) {
        await tell(
          "record_data_import_columns",
          {
            p_operation_id: randomUUID(),
            p_import_id: importId,
            p_expected_revision: 4 + index,
            p_header_row: 1,
            p_separator: ";",
            p_text_encoding: null,
            p_columns: [],
            p_confirmed: confirmed,
            p_source_namespace_id: null,
          },
          2,
        );
      }

      const plan = {
        p_operation_id: randomUUID(),
        p_import_id: importId,
        p_expected_revision: 6,
      };

      await tell("request_data_import_plan", plan, 2);
      await expect(
        ask(manager, "request_data_import_plan", plan),
      ).resolves.toMatchObject({
        outcome: "existing",
        import: { file_name: null },
      });
      await expect(importOf(importId)).resolves.toMatchObject({
        file_name: "People of Bangkok.csv",
      });
      await tell("cancel_data_import_upload", await uploadHere(7), 2);
      await tell(
        "finish_data_import_upload",
        { ...(await uploadHere(7)), ...sealed },
        2,
      );

      const uploaded = [
        "start_data_import_upload recorded",
        "start_data_import_upload existing",
        "record_data_import_upload_part recorded",
      ];

      expect(said).toEqual([
        "start_data_import existing",
        "confirm_data_import_file_encoding recorded",
        "confirm_data_import_file_encoding existing",
        "request_data_import_file_read recorded",
        "request_data_import_file_read existing",
        "request_data_import_file_read recorded",
        "record_data_import_columns recorded",
        "record_data_import_columns existing",
        "record_data_import_columns recorded",
        "record_data_import_columns existing",
        "request_data_import_plan recorded",
        "request_data_import_plan existing",
        ...uploaded,
        "cancel_data_import_upload recorded",
        "cancel_data_import_upload recorded",
        ...uploaded,
        "finish_data_import_upload recorded",
        "finish_data_import_upload existing",
      ]);
      expect(named).toEqual([]);
    });

    it("asks for the encoding only when it is not certain, and forgets the samples with the answer", async () => {
      const { world, member, importId } = await opened();
      const { session, request } = await finishedIn(ask, member, importId);

      await expect(
        ask(member, "confirm_data_import_file_encoding", session),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });
      await read(world, request);

      for (const outcome of ["recorded", "existing"]) {
        await expect(
          ask(member, "confirm_data_import_file_encoding", session),
        ).resolves.toMatchObject({
          outcome,
          upload: { encoding_confirmed: true, samples: null },
        });
      }

      const second = await opened();
      const other = await finishedIn(ask, second.member, second.importId);
      await read(second.world, other.request, { p_text_encoding: "utf-8" });

      await expect(rowOf(other.session.p_upload_id)).resolves.toMatchObject({
        encoding_confirmed: true,
        samples: null,
      });

      const third = await opened();
      const plain = await finishedIn(ask, third.member, third.importId);
      await read(third.world, plain.request, { p_samples: null });

      await expect(rowOf(plain.session.p_upload_id)).resolves.toMatchObject({
        text_encoding: "windows-1252",
        encoding_confirmed: true,
      });
    });

    it("reads a file again for another separator, and the earlier read then has no place", async () => {
      const { world, member, importId } = await opened();
      const { session, request } = await finishedIn(ask, member, importId);
      await read(world, request);
      await ask(member, "confirm_data_import_file_encoding", session);

      const again = {
        ...session,
        p_operation_id: randomUUID(),
        p_expected_revision: 3,
        p_read_revision: 1,
        p_separator: ";",
      };

      const asked2 = await ask(member, "request_data_import_file_read", again);

      expect(asked2).toMatchObject({
        outcome: "recorded",
        upload: {
          state: "clean",
          separator: ";",
          read_revision: 2,
          row_count: null,
          text_encoding: "windows-1252",
          encoding_confirmed: true,
        },
      });
      await expect(
        ask(member, "request_data_import_file_read", again),
      ).resolves.toMatchObject({
        outcome: "existing",
        request_id: asked2.request_id,
        upload: { read_revision: 2 },
      });
      await expect(
        service(world, "read_import_file_job", {
          p_dispatch_request_id: request,
        }),
      ).resolves.toEqual({ outcome: "replaced" });
      await expect(importOf(importId)).resolves.toMatchObject({
        revision: 4,
        status: "checking_file",
        file_id: session.p_upload_id,
        file_name: "People of Bangkok.csv",
        mapping_version: null,
        plan_revision: null,
      });
      await expect(
        ask(member, "request_data_import_file_read", {
          ...again,
          p_operation_id: randomUUID(),
        }),
      ).resolves.toEqual({ outcome: "changed_elsewhere" });
      await expect(
        service(world, "read_import_file_job", {
          p_dispatch_request_id: asked2.request_id ?? "",
        }),
      ).resolves.toMatchObject({
        outcome: "found",
        acting_profile_id: world.personOf(world.A),
        file: { file_sha256: DIGEST, profile_version: "2" },
      });
    });

    it("stops a read with its code, and lets a person ask for it again", async () => {
      const { world, member, importId } = await opened();
      const { session, request } = await finishedIn(ask, member, importId);
      await verdict(world, request);

      const stop = async () =>
        await service(world, "stop_import_file_read", {
          p_dispatch_request_id: request,
          p_code: "file_not_readable",
        });

      await expect(stop()).resolves.toMatchObject({ outcome: "stopped" });
      await expect(stop()).resolves.toEqual({ outcome: "replaced" });
      await expect(rowOf(session.p_upload_id)).resolves.toMatchObject({
        read_stopped: "file_not_readable",
        row_count: null,
      });
      await expect(
        ask(member, "request_data_import_file_read", {
          ...session,
          p_operation_id: randomUUID(),
          p_expected_revision: 2,
          p_read_revision: 1,
          p_separator: null,
        }),
      ).resolves.toMatchObject({
        import: { revision: 2 },
        upload: { read_stopped: null, read_revision: 2 },
      });
    });

    it("gives the worker of an import no file of another import, and no answer without a request", async () => {
      const { world, member, importId } = await opened();
      const { request } = await finishedIn(ask, member, importId);

      await finishedIn(ask, member, importId, { p_expected_revision: 2 });

      for (const [name, args] of [
        ["read_import_file_job", {}],
        ["record_import_file_verdict", { p_verdict: "clean" }],
        ["stop_import_file_read", { p_code: "file_not_readable" }],
      ] as const) {
        await expect(
          service(world, name, { p_dispatch_request_id: request, ...args }),
          name,
        ).resolves.toEqual({ outcome: "replaced" });
        await expect(
          service(world, name, {
            p_dispatch_request_id: randomUUID(),
            ...args,
          }),
          name,
        ).resolves.toEqual({ outcome: "unknown_anchor" });
      }
    });

    it("gives the worker no file of a confirmed import, even when a read was asked for", async () => {
      const { world, member } = await opened();
      const record = await toReview(stage(world));
      const uploadId = record.file?.id ?? "";

      const { rows } = await db.query<{ id: string }>(
        "select id from public.workflow_dispatch_requests where idempotency_key = $1",
        [`workflow-chunk/import_file/${uploadId}/1/1`],
      );

      const request = { p_dispatch_request_id: rows[0]?.id ?? "" };

      const askForTheRead = async () => {
        await db.query("set local session_replication_role = replica");
        await db.query(
          `update ${UPLOADS} set row_count = null, column_ends = null, samples = null, header_reads = null where id = $1`,
          [uploadId],
        );
        await db.query("set local session_replication_role = origin");
      };

      await db.query("savepoint unconfirmed");
      await askForTheRead();
      await expect(
        service(world, "read_import_file_job", request),
      ).resolves.toMatchObject({ outcome: "found" });
      await db.query("rollback to savepoint unconfirmed");

      await expect(
        ask(member, "confirm_data_import", {
          p_operation_id: randomUUID(),
          p_import_id: record.id,
          p_plan_revision: 1,
          p_expected_revision: record.revision,
          p_may_wait: true,
          p_left_out_fields: [],
        }),
      ).resolves.toMatchObject({ outcome: "recorded" });
      await askForTheRead();
      await expect(
        service(world, "read_import_file_job", request),
      ).resolves.toEqual({ outcome: "replaced" });
    });

    it("stores whose assignment a read is for, and gives each entry nothing once it ended", async () => {
      const { world, member, importId } = await opened();
      const { session, request } = await finishedIn(ask, member, importId);
      const token = await claim(world, request);

      const reader = {
        read_actor_id: member.user,
        read_assignment_id: member.assignment,
        read_for: world.personOf(world.A),
      };

      await expect(rowOf(session.p_upload_id)).resolves.toMatchObject(reader);

      for (const column of ["read_actor_id", "read_assignment_id"]) {
        await expect(
          attempt(`update ${UPLOADS} set ${column} = gen_random_uuid()`),
          column,
        ).resolves.toBe("23514");
      }

      await world.endAssignment(world.A);

      for (const [name, args] of [
        ["read_import_file_job", {}],
        ["record_import_file_verdict", { p_verdict: "clean" }],
        ["finish_import_file_read", { p_fencing_token: token, ...FOUND }],
        [
          "stop_import_file_read",
          { p_fencing_token: token, p_code: "file_not_readable" },
        ],
      ] as const) {
        await db.query("savepoint ended");
        await expect(
          service(world, name, { p_dispatch_request_id: request, ...args }),
          name,
        ).resolves.toEqual({ outcome: "authority_lost" });
        await expect(rowOf(session.p_upload_id), name).resolves.toMatchObject({
          state: "waiting",
          row_count: null,
          read_stopped: "authority_lost",
        });
        await expect(
          service(world, name, { p_dispatch_request_id: request, ...args }),
          name,
        ).resolves.toEqual({ outcome: "replaced" });
        await db.query("rollback to savepoint ended");
      }
    });

    it.each(["infected", "refused"])(
      "keeps what the check said about a file that is %s, for a read that ends and one that stops",
      async (state) => {
        const { world, member, importId } = await opened();
        const { session, request } = await finishedIn(ask, member, importId);
        const token = await claim(world, request);
        await expect(verdict(world, request, state)).resolves.toMatchObject({
          state,
        });

        const stopped = {
          p_dispatch_request_id: request,
          p_fencing_token: token,
          p_code: "file_not_readable",
        };

        await db.query("savepoint told");
        await expect(
          service(world, "stop_import_file_read", stopped),
        ).resolves.toMatchObject({ outcome: "stopped" });
        await expect(rowOf(session.p_upload_id)).resolves.toMatchObject({
          state,
          read_stopped: null,
        });
        await db.query("rollback to savepoint told");
        await world.endAssignment(world.A);

        for (const [name, args] of [
          ["read_import_file_job", {}],
          ["record_import_file_verdict", { p_verdict: "clean" }],
          ["finish_import_file_read", { p_fencing_token: token, ...FOUND }],
          [
            "stop_import_file_read",
            { p_fencing_token: token, p_code: "file_not_readable" },
          ],
        ] as const) {
          await expect(
            service(world, name, { p_dispatch_request_id: request, ...args }),
            name,
          ).resolves.toEqual({ outcome: "authority_lost" });
          await expect(rowOf(session.p_upload_id), name).resolves.toMatchObject(
            { state, row_count: null, read_stopped: null },
          );
        }
      },
    );

    it("says whether somebody is still reading", async () => {
      const { member, importId } = await opened();

      const reading = async () => {
        const answer = await callAs(db, member, "read_data_import_file", {
          p_tenant_id: member.tenant,
          p_import_id: importId,
        });

        return z
          .object({
            data: z.looseObject({ reading: z.boolean(), file: z.json() }),
          })
          .parse(answer).data;
      };

      await expect(reading()).resolves.toMatchObject({
        file: null,
        reading: false,
      });
      const { request } = await finishedIn(ask, member, importId);
      await expect(reading()).resolves.toMatchObject({ reading: true });
      await db.query(
        "update public.workflow_dispatch_requests set status = 'dispatched', lease_expires_at = null where id = $1",
        [request],
      );
      await expect(reading()).resolves.toMatchObject({ reading: false });
      await db.query(
        "update public.workflow_dispatch_requests set status = 'dead_letter', dead_letter_at = now() where id = $1",
        [request],
      );
      await expect(reading()).resolves.toMatchObject({ reading: false });
    });

    it("refuses its rollback over an upload, and else leaves nothing behind", async () => {
      const { member, importId } = await opened();
      await startIn(ask, member, importId);
      const rollback = withoutTransaction(inMigration(ROLLBACK));

      await db.query("savepoint kept");
      await expect(db.query(rollback)).rejects.toThrow("An upload is recorded");
      await db.query("rollback to savepoint kept");

      await db.query("set local session_replication_role = replica");
      await db.query(
        `alter table ${UPLOADS} disable trigger user; delete from ${UPLOADS}; alter table ${UPLOADS} enable trigger user`,
      );
      await db.query("set constraints all immediate");

      const names = async () => {
        await db.query("set local search_path = ''");

        const { rows } = await db.query<{ name: string }>(
          `select p.oid::regprocedure::text as name from pg_proc p where p.proname ~ 'import_(upload|file|header)|imports_migration_(upload|file_content)'
         union all select tgname::text from pg_trigger where tgname = 'imports_migration_imports_forget_file_content'
         union all select c.oid::regclass::text from pg_class c where c.relname like 'imports_migration_uploads%'
         union all select record_type || '.' || field_key || '.' || surface from public.field_policies where record_type = 'imports_migration_uploads'
         order by 1`,
        );

        return rows;
      };

      const expectClosed = async (installed: number) => {
        const { rows } = await db.query(
          `select count(*)::int as installed,
                  count(*) filter (where has_function_privilege('anon', p.oid, 'execute')
                                      or has_function_privilege('authenticated', p.oid, 'execute')
                                      or has_function_privilege('service_role', p.oid, 'execute'))::int as callable
             from unnest($1::text[]) as s(signature)
             join pg_proc p on p.oid = to_regprocedure('public.' || s.signature)`,
          [beforeRights],
        );

        expect(rows).toEqual([{ installed, callable: 0 }]);
      };

      await db.query("set local search_path = ''");
      const before = await names();
      expect(before.length).toBeGreaterThan(100);
      await db.query(stepsAfter(CORRECTIONS).back);
      const afterCorrections = await names();
      await expectClosed(beforeRights.length);
      await db.query(withoutTransaction(inMigration(`rollback_${LATER}`)));
      await db.query(rollback);

      await expectClosed(beforeRights.length - 9);
      const kept = await names();

      expect(
        kept.map((row) => z.object({ name: z.string() }).parse(row).name),
      ).toEqual([
        "public.issue_import_upload(text,uuid)",
        "public.record_data_import_file(uuid,uuid,uuid,integer,uuid,text,text,bigint)",
        "tenant_guard.issue_import_upload(uuid,text,uuid)",
        "tenant_guard.record_data_import_file(uuid,uuid,uuid,integer,uuid,text,text,bigint)",
      ]);
      await db.query(withoutTransaction(inMigration(FORWARD)));
      await db.query(withoutTransaction(inMigration(LATER)));
      await expect(names()).resolves.toEqual(afterCorrections);
      await expectClosed(beforeRights.length);
      await db.query(stepsAfter(CORRECTIONS).forward);
      await expect(names()).resolves.toEqual(before);
    });
  },
);

describe.skipIf(!ADMIN_URL)("#2558 two at the same moment", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const first = new pg.Client({ connectionString: ADMIN_URL });
  const second = new pg.Client({ connectionString: ADMIN_URL });
  const worlds: RealWorld[] = [];
  let before: Record<string, number> = {};

  beforeAll(async () => {
    await Promise.all([db.connect(), first.connect(), second.connect()]);
  });

  beforeEach(async () => {
    before = await committedRows(db);
  });

  afterEach(async () => {
    await first.query("rollback");
    await second.query("rollback");

    for (const world of worlds.splice(0)) {
      await removeWorld(db, world);
    }

    const left = await committedRows(db);

    if (!isDeepStrictEqual(left, before)) {
      throw new Error(`Rows were left behind: ${JSON.stringify(left)}`);
    }
  });

  afterAll(async () => {
    await Promise.all([db.end(), first.end(), second.end()]);
  });

  const ask: Ask = async (member, name, args) =>
    await committed(db, member, name, args);

  const opened = async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);
    await turnOn(world);
    const member = world.staffOf(world.A);

    return { world, member, importId: await newImport(ask, member) };
  };

  const waitsFor = async (client: pg.Client) => {
    const { rows } = await client.query("select pg_backend_pid() as pid");
    const { pid } = z.object({ pid: z.number() }).parse(rows[0]);

    return async () => {
      await expect
        .poll(async () => {
          const found = await db.query(
            "select cardinality(pg_blocking_pids($1)) as blockers",
            [pid],
          );

          return z.object({ blockers: z.number() }).parse(found.rows[0])
            .blockers;
        })
        .toBeGreaterThan(0);
    };
  };

  const race = async <Early>(
    one: (client: pg.Client) => Promise<Early>,
    two: (client: pg.Client) => Promise<Answer>,
  ) => {
    const isWaiting = await waitsFor(second);
    await first.query("begin");
    const early = await one(first);
    const late = two(second);
    await isWaiting();
    await first.query("commit");

    return { early, late: await late };
  };

  const stateOf = async (id: unknown) => {
    const { rows } = await db.query(
      `select state from ${UPLOADS} where id = $1`,
      [id],
    );

    return z.object({ state: z.string() }).parse(rows[0]).state;
  };

  it("lets either the end or the cancel of an upload win", async () => {
    const { member, importId } = await opened();
    const finish = { p_file_sha256: DIGEST, p_generation: "g1" };
    const one = await sentIn(ask, member, importId);

    await expect(
      race(
        async (client) =>
          await asked(client, member, "cancel_data_import_upload", one),
        async (client) =>
          await committed(client, member, "finish_data_import_upload", {
            ...one,
            ...finish,
          }),
      ),
    ).resolves.toMatchObject({
      early: { outcome: "recorded" },
      late: { outcome: "changed_elsewhere" },
    });
    await expect(stateOf(one.p_upload_id)).resolves.toBe("cancelled");

    const two = await sentIn(ask, member, importId);

    await expect(
      race(
        async (client) =>
          await asked(client, member, "finish_data_import_upload", {
            ...two,
            ...finish,
          }),
        async (client) =>
          await committed(client, member, "cancel_data_import_upload", two),
      ),
    ).resolves.toMatchObject({
      early: { outcome: "recorded" },
      late: { outcome: "changed_elsewhere" },
    });
    await expect(stateOf(two.p_upload_id)).resolves.toBe("waiting");
  });

  it("confirms no plan of a file that is just being read with another separator, and reads no confirmed one again", async () => {
    const world = await realWorld(db, { commits: true });
    worlds.push(world);
    await turnOn(world);
    const member = world.staffOf(world.A);

    const reviewed = async () => {
      const record = await toReview(stage(world));

      const confirm = {
        p_operation_id: randomUUID(),
        p_import_id: record.id,
        p_plan_revision: 1,
        p_expected_revision: record.revision,
        p_may_wait: true,
        p_left_out_fields: [],
      };

      const again = {
        p_operation_id: randomUUID(),
        p_import_id: record.id,
        p_expected_revision: record.revision,
        p_upload_id: record.file?.id ?? "",
        p_read_revision: 1,
        p_separator: ";",
      };

      return { confirm, again };
    };

    const one = await reviewed();

    await expect(
      race(
        async (client) =>
          await asked(
            client,
            member,
            "request_data_import_file_read",
            one.again,
          ),
        async (client) =>
          await committed(client, member, "confirm_data_import", one.confirm),
      ),
    ).resolves.toMatchObject({
      early: { outcome: "recorded" },
      late: { outcome: "changed_elsewhere" },
    });

    const two = await reviewed();

    await expect(
      race(
        async (client) =>
          await asked(client, member, "confirm_data_import", two.confirm),
        async (client) =>
          await committed(
            client,
            member,
            "request_data_import_file_read",
            two.again,
          ),
      ),
    ).resolves.toMatchObject({
      early: { outcome: "recorded" },
      late: { outcome: "changed_elsewhere" },
    });
  });

  it.each([
    [
      "part",
      "record_data_import_upload_part",
      { p_from_byte: 5, p_received_bytes: 10 },
      5,
    ],
    ["end", "finish_data_import_upload", sealed, 10],
  ] satisfies [string, string, Arguments, number][])(
    "takes no %s of a file from a person whose assignment just ended",
    async (_what, name, args, received) => {
      const { member, importId } = await opened();
      const session = await startIn(ask, member, importId);

      await ask(
        member,
        "record_data_import_upload_part",
        partArgs(session, 0, received),
      );

      const { late } = await race(
        async (client) =>
          await client.query(
            "update authz.memberships set is_active = false where id = $1",
            [member.assignment],
          ),
        async (client) =>
          await committed(client, member, name, {
            ...session,
            ...args,
          }),
      );

      expect(late.outcome).toMatch(/^42501 /u);

      const { rows } = await db.query(
        `select state, received_bytes::int as received from ${UPLOADS} where id = $1`,
        [session.p_upload_id],
      );

      expect(rows).toEqual([{ state: "receiving", received }]);
    },
  );

  it("ends one upload once, and of two uploads only the first", async () => {
    const { world, member, importId } = await opened();
    const one = await sentIn(ask, member, importId);
    const two = await sentIn(ask, member, importId);

    const finish = async (client: pg.Client, session: Arguments) =>
      await asked(client, member, "finish_data_import_upload", {
        ...session,
        ...sealed,
      });

    const finishAlone = async (client: pg.Client, session: Arguments) =>
      await committed(client, member, "finish_data_import_upload", {
        ...session,
        ...sealed,
      });

    await expect(
      race(
        async (client) => await finish(client, one),
        async (client) => await finishAlone(client, one),
      ),
    ).resolves.toMatchObject({
      early: { outcome: "recorded" },
      late: { outcome: "existing", import: { revision: 2 } },
    });
    await expect(world.work.requests()).resolves.toHaveLength(1);
    await expect(finishAlone(second, two)).resolves.toEqual({
      outcome: "changed_elsewhere",
    });
    await expect(stateOf(two.p_upload_id)).resolves.toBe("cancelled");
  });

  it("stores no verdict for a file that was just replaced", async () => {
    const { member, importId } = await opened();
    const { session, request } = await finishedIn(ask, member, importId);

    const next = await sentIn(ask, member, importId, {
      p_expected_revision: 2,
    });

    const { late } = await race(
      async (client) =>
        await asked(client, member, "finish_data_import_upload", {
          ...next,
          ...sealed,
        }),
      async (client) =>
        answerSchema.parse(
          dataOf(
            await asService(client, "record_import_file_verdict", {
              p_dispatch_request_id: request,
              p_verdict: "clean",
            }),
          ),
        ),
    );

    expect(late).toEqual({ outcome: "replaced" });
    await expect(stateOf(session.p_upload_id)).resolves.toBe("waiting");

    const { rows } = await db.query(
      "select id from public.workflow_dispatch_requests where subject_id = $1",
      [next.p_upload_id],
    );

    const { id } = z.object({ id: z.string() }).parse(rows[0]);

    const third = await sentIn(ask, member, importId, {
      p_expected_revision: 3,
    });

    const { early } = await race(
      async (client) => {
        await client.query("set local role service_role");

        const answer = await call(client, "record_import_file_verdict", {
          p_dispatch_request_id: id,
          p_verdict: "clean",
        });

        await client.query("reset role");

        return answer;
      },
      async (client) =>
        await committed(client, member, "finish_data_import_upload", {
          ...third,
          ...sealed,
        }),
    );

    expect(early).toMatchObject({ outcome: "recorded", state: "clean" });
    await expect(stateOf(third.p_upload_id)).resolves.toBe("waiting");
    await expect(stateOf(next.p_upload_id)).resolves.toBe("clean");
  });
});
