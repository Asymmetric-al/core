import { Client, DatabaseError } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { FILE_KINDS } from "../../../../packages/api/src/files/kinds";
import { readColumn, readRowId, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  callAsAnon,
  demoteAssignment,
  revokeAssignment,
  seedImportWorld,
} from "../issue-2686/wp13-0-harness";
import type {
  ImportTenantFixture,
  ImportWorld,
} from "../issue-2686/wp13-0-harness";
import {
  OTHER_SHA,
  SHA,
  answer,
  claimSchema,
  filesFor,
  refusal,
} from "./private-file-store-harness";

const NOT_FOUND = "P0002: File not found";
const NO_RIGHT = /^42501: tenant_guard: /;
const ENDED = "55000: This removal attempt has ended";
const ONE_BUCKET = /^\(\(bucket_id = '([^']+)'::text\) AND /;
const byText = (left: string, right: string) => (left < right ? -1 : 1);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)("AL-3564: the shared private file store", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const other = new Client({ connectionString: ADMIN_URL });
  const files = filesFor(db);
  let world: ImportWorld;
  let A: ImportTenantFixture;
  let B: ImportTenantFixture;

  beforeAll(async () => {
    await Promise.all([db.connect(), other.connect()]);
  });

  beforeEach(async () => {
    world = await seedImportWorld(db);
    ({ A, B } = world);
  });

  afterAll(async () => {
    await Promise.all([db.end(), other.end()]);
  });

  async function errorCodeOn(client: Client, sql: string, params: unknown[]) {
    try {
      await client.query(sql, params);

      return "accepted";
    } catch (error) {
      if (!(error instanceof DatabaseError)) {
        throw error;
      }

      return error.code;
    }
  }

  const errorCode = async (sql: string, params: unknown[] = []) =>
    await errorCodeOn(db, sql, params);

  async function inRollback(run: () => Promise<void>) {
    await db.query("BEGIN");

    try {
      await run();
    } finally {
      await db.query("ROLLBACK");
    }
  }

  async function pidOf(client: Client) {
    const { rows } = await client.query("SELECT pg_backend_pid() AS pid");

    return readColumn(rows[0], "pid");
  }

  async function policiesReaching(bucket: string) {
    const { rows } = await db.query<{
      name: string;
      read: string | null;
      written: string | null;
    }>(
      `SELECT policyname AS name, qual AS read, with_check AS written
         FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects'
          AND permissive = 'PERMISSIVE'`,
    );

    return rows
      .filter(({ read, written }) =>
        [read, written].some((rule) => {
          if (rule === null) {
            return false;
          }

          const only = ONE_BUCKET.exec(rule)?.[1];

          return only === undefined || only === bucket;
        }),
      )
      .map(({ name }) => name);
  }

  async function backendWaits(pid: unknown) {
    await expect
      .poll(async () => {
        const { rows } = await db.query(
          "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'",
          [pid],
        );

        return rows.length;
      })
      .toBe(1);
  }

  describe("the rule for each kind", () => {
    it("is the same in the code and in the database, in both directions", async () => {
      const { rows } = await db.query<{ kind: string }>(
        `SELECT kind, bucket, add_by, read_by, remove_by, max_bytes::int, content_types
           FROM private.file_kinds`,
      );

      expect(rows.sort((a, b) => byText(a.kind, b.kind))).toEqual(
        Object.entries(FILE_KINDS)
          .sort(([left], [right]) => byText(left, right))
          .map(([kind, rule]) => ({
            kind,
            bucket: rule.bucket,
            add_by: [...rule.addBy],
            read_by: [...rule.readBy],
            remove_by: [...rule.removeBy],
            max_bytes: rule.maxBytes,
            content_types: [...rule.contentTypes],
          })),
      );
    });

    it("has its commands, and only signed-in callers may run them", async () => {
      const commands = Object.values(FILE_KINDS).flatMap((rule) =>
        Object.values(rule.commands),
      );

      const { rows } = await db.query<{ name: string }>(
        `SELECT p.proname AS name,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') AS person,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS anyone,
                has_function_privilege('service_role', p.oid, 'EXECUTE') AS service
           FROM pg_proc AS p
          WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY ($1)`,
        [commands],
      );

      expect(rows.sort((a, b) => byText(a.name, b.name))).toEqual(
        [...commands].sort(byText).map((name) => ({
          name,
          person: true,
          anyone: false,
          service: false,
        })),
      );
    });

    it("lives in a private bucket that holds every type and size of the kind and that no policy reaches", async () => {
      for (const rule of Object.values(FILE_KINDS)) {
        const { rows } = await db.query(
          `SELECT public, file_size_limit >= $2 AS size, allowed_mime_types @> $3 AS types
             FROM storage.buckets WHERE id = $1`,
          [rule.bucket, rule.maxBytes, rule.contentTypes],
        );

        expect(rows).toEqual([{ public: false, size: true, types: true }]);

        await expect(policiesReaching(rule.bucket)).resolves.toEqual([]);
      }
    });

    it.each([
      ["names the bucket", "bucket_id = 'private-files' AND name <> ''"],
      ["names no bucket", "name <> ''"],
      ["names another bucket or none", "bucket_id = 'media' OR name <> ''"],
      ["names two buckets", "bucket_id IN ('media', 'private-files')"],
    ])("would fail on a Storage policy that %s", async (_label, condition) => {
      await inRollback(async () => {
        await db.query(
          `CREATE POLICY al3564_probe ON storage.objects FOR SELECT TO authenticated USING (${condition})`,
        );
        await expect(policiesReaching("private-files")).resolves.toEqual([
          "al3564_probe",
        ]);
      });
    });

    it("must exist before a file of the kind can", async () => {
      await expect(
        errorCode(
          `INSERT INTO private.stored_files (tenant_id, kind, bucket, file_name, content_type, byte_size, created_by)
           VALUES ($1, 'no_such_kind', 'private-files', 'a.pdf', 'application/pdf', 1, $2)`,
          [A.tenant, A.admin.user],
        ),
      ).resolves.toBe("23503");
    });

    it("gives no right to another kind", async () => {
      const id = await files.added(A.admin);

      await inRollback(async () => {
        await db.query(
          `INSERT INTO private.file_kinds (kind, bucket, add_by, read_by, remove_by, max_bytes, content_types)
           VALUES ('care_note', 'private-files', '{care.access}', '{care.access}', '{}', 1000, '{application/pdf}')`,
        );

        const { rows } = await db.query(
          `INSERT INTO private.stored_files (tenant_id, kind, bucket, status, file_name, content_type, byte_size, sha256, ready_at, created_by)
           VALUES ($1, 'care_note', 'private-files', 'ready', 'a.pdf', 'application/pdf', 1, $2, now(), $3) RETURNING id`,
          [A.tenant, SHA, A.admin.user],
        );

        const careFile = readRowId(rows[0]);

        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          A.tenant,
        ]);
        await db.query("SET LOCAL ROLE tenant_guard");

        const context =
          "ROW($1::uuid, $2::uuid, $3::uuid, 'staff', NULL, true)::tenant_guard.command_context";

        const attempts = [
          ["open_file", "staff_document", careFile, "P0002"],
          ["remove_file", "staff_document", careFile, "P0002"],
          ["open_file", "care_note", careFile, "42501"],
          ["remove_file", "care_note", careFile, "42501"],
          ["open_file", "care_note", id, "42501"],
          ["open_file", "no_such_kind", id, "42501"],
          ["open_file", "staff_document", id, "accepted"],
        ] as const;

        for (const [command, kind, file, expected] of attempts) {
          await db.query("SAVEPOINT attempt");

          const outcome = await errorCode(
            `SELECT tenant_guard.${command}(${context}, $4, $5)`,
            [A.admin.user, A.tenant, A.admin.assignment, kind, file],
          );

          await db.query("ROLLBACK TO SAVEPOINT attempt");
          expect({ command, kind, outcome }).toEqual({
            command,
            kind,
            outcome: expected,
          });
        }
      });
    });
  });

  describe("rights", () => {
    it("lets an administrator add and remove, and ordinary staff only list and open", async () => {
      const id = await files.added(A.admin);

      expect(answer(await files.list(A.finance))).toMatchObject([
        { file_id: id, title: "Handbook", content_type: "application/pdf" },
      ]);
      expect(answer(await files.open(A.finance, id))).toMatchObject({
        object_key: `${A.tenant}/${id}`,
        file_name: "handbook.pdf",
        byte_size: 100,
      });

      for (const attempt of [
        await files.start(A.finance),
        await files.pending(A.finance, id),
        await files.add(A.finance, id),
        await files.remove(A.finance, id),
      ]) {
        expect(refusal(attempt)).toMatch(NO_RIGHT);
      }

      answer(await files.remove(A.secondAdmin, id));
      expect(refusal(await files.open(A.finance, id))).toBe(NOT_FOUND);
    });

    it("gives a donor and a visitor nothing", async () => {
      const id = await files.added(A.admin);

      for (const attempt of [
        await files.list(A.donor),
        await files.open(A.donor, id),
        await files.start(A.donor),
        await files.remove(A.donor, id),
        await callAsAnon(db, "SELECT public.open_staff_document($1)", [id]),
        await callAsAnon(db, "SELECT * FROM private.stored_files"),
      ]) {
        expect(refusal(attempt)).toMatch(/^42501: /);
      }
    });

    it("ends the moment the reader's membership or the administrator's right ends", async () => {
      const id = await files.added(A.admin);
      answer(await files.open(A.finance, id));
      await revokeAssignment(db, A.finance.assignment);
      expect(refusal(await files.open(A.finance, id))).toMatch(NO_RIGHT);

      const { file_id: pending } = await files.started(A.admin);
      answer(await files.check(pending));
      await demoteAssignment(db, A.admin.assignment);
      expect(refusal(await files.add(A.admin, pending))).toMatch(NO_RIGHT);
      expect(refusal(await files.remove(A.admin, id))).toMatch(NO_RIGHT);
      answer(await files.open(A.admin, id));
    });

    it.each(["start", "add", "remove"] as const)(
      "is judged again when it ends while the person's %s command runs",
      async (step) => {
        const kept = await files.added(A.admin);
        const { file_id: checked } = await files.started(A.admin);
        answer(await files.check(checked));

        const elsewhere = filesFor(other);
        const pid = await pidOf(other);

        const steps = {
          start: () => elsewhere.start(A.admin),
          add: () => elsewhere.add(A.admin, checked),
          remove: () => elsewhere.remove(A.admin, kept),
        };

        await db.query("BEGIN");
        await revokeAssignment(db, A.admin.assignment);

        const attempt = steps[step]();

        try {
          await backendWaits(pid);
        } finally {
          await db.query("COMMIT");
        }

        expect(refusal(await attempt)).toMatch(NO_RIGHT);
        await expect(files.status(kept)).resolves.toBe("ready");
        await expect(files.status(checked)).resolves.toBe("checked");
      },
    );

    it("never crosses organizations", async () => {
      const id = await files.added(A.admin);

      expect(answer(await files.list(B.admin))).toEqual([]);
      expect(refusal(await files.open(B.admin, id))).toBe(NOT_FOUND);
      expect(refusal(await files.remove(B.admin, id))).toBe(NOT_FOUND);
      expect(
        refusal(
          await files.open(B.admin, id, {
            "x-asym-tenant": A.tenant,
            "x-asym-assignment": B.admin.assignment,
          }),
        ),
      ).toMatch(NO_RIGHT);
      await expect(
        errorCode(
          "INSERT INTO private.staff_documents (file_id, tenant_id, title, added_by) VALUES ($1, $2, 'x', $3)",
          [(await files.started(A.admin)).file_id, B.tenant, B.admin.user],
        ),
      ).resolves.toBe("23503");
    });

    it("lets only the uploader finish an upload", async () => {
      const { file_id: id } = await files.started(A.admin);
      expect(refusal(await files.pending(A.secondAdmin, id))).toBe(NOT_FOUND);
      answer(await files.check(id));
      expect(refusal(await files.add(A.secondAdmin, id))).toBe(NOT_FOUND);
      answer(await files.add(A.admin, id));
    });
  });

  describe("what a file may be", () => {
    it.each([
      ["another type", { type: "text/html" }, "file_type_not_allowed"],
      ["nothing", { size: 0 }, "file_size_not_allowed"],
      [
        "one byte too many",
        { size: 15 * 1024 * 1024 + 1 },
        "file_size_not_allowed",
      ],
      ["an empty name", { name: "" }, "file_name_not_allowed"],
      ["a name with a line break", { name: "a\nb" }, "file_name_not_allowed"],
    ])("refuses %s", async (_label, input, message) => {
      expect(refusal(await files.start(A.admin, input))).toBe(
        `22023: ${message}`,
      );
    });

    it("keeps the name and the person out of the storage path", async () => {
      const { file_id: id, object_key: key } = await files.started(A.admin);
      expect(key).toBe(`${A.tenant}/${id}`);
    });

    it("refuses content that differs from what was declared", async () => {
      const { file_id: id } = await files.started(A.admin);

      for (const found of [{ type: "image/png" }, { size: 101 }]) {
        expect(refusal(await files.check(id, found))).toBe(
          "22023: file_content_differs",
        );
      }

      expect(refusal(await files.add(A.admin, id))).toBe(
        "55000: file_not_checked",
      );
    });

    it("takes the check from Core's server only", async () => {
      const { file_id: id } = await files.started(A.admin);

      expect(
        refusal(
          await files.human(
            A.admin,
            "record_checked_file($1, 'application/pdf', 100, $2)",
            [id, SHA],
          ),
        ),
      ).toMatch(/^42501: /);
    });
  });

  it("is written once", async () => {
    const id = await files.added(A.admin);

    expect(refusal(await files.check(id, { sha: OTHER_SHA }))).toBe(NOT_FOUND);

    for (const change of [
      `sha256 = '${OTHER_SHA}'`,
      "status = 'uploading', sha256 = NULL, ready_at = NULL",
      "byte_size = 5",
      "kind = kind",
      "file_name = 'other.pdf'",
      "bucket = 'media'",
    ]) {
      await expect(
        errorCode(`UPDATE private.stored_files SET ${change} WHERE id = $1`, [
          id,
        ]),
      ).resolves.toBe("55000");
    }

    const { file_id: checked } = await files.started(A.admin);
    answer(await files.check(checked));
    answer(await files.check(checked));
    expect(refusal(await files.check(checked, { sha: OTHER_SHA }))).toBe(
      "55000: A stored file is written once",
    );
  });

  describe("a document whose answer was lost", () => {
    const added = "staff_document.added";

    async function actionsFor(id: string) {
      const { rows } = await db.query(
        "SELECT action FROM public.audit_logs WHERE resource_id = $1",
        [id],
      );

      return rows.map((row) => readText(readColumn(row, "action")));
    }

    it("can be added again by the same person, and is added once", async () => {
      const id = await files.added(A.admin);

      for (const title of ["Handbook", " Handbook "]) {
        expect(answer(await files.add(A.admin, id, title))).toEqual({
          file_id: id,
        });
      }

      expect(answer(await files.list(A.admin))).toHaveLength(1);
      await expect(actionsFor(id)).resolves.toEqual([added]);
    });

    it("is not added again under another title, by another person, or after its removal", async () => {
      const id = await files.added(A.admin);

      expect(refusal(await files.add(A.admin, id, "Other"))).toBe(
        "55000: file_not_checked",
      );
      expect(refusal(await files.add(A.secondAdmin, id))).toBe(NOT_FOUND);

      answer(await files.remove(A.admin, id));
      expect(refusal(await files.add(A.admin, id))).toBe(NOT_FOUND);
    });

    it("waits for a first attempt that is still running, and then finds it done", async () => {
      const { file_id: id } = await files.started(A.admin);
      answer(await files.check(id));

      const pid = await pidOf(other);

      await db.query("BEGIN");
      await db.query(
        "UPDATE private.stored_files SET status = 'ready', ready_at = now() WHERE id = $1",
        [id],
      );
      await db.query(
        "INSERT INTO private.staff_documents (file_id, tenant_id, title, added_by) VALUES ($1, $2, 'Handbook', $3)",
        [id, A.tenant, A.admin.user],
      );

      const repeat = filesFor(other).add(A.admin, id);

      try {
        await backendWaits(pid);
      } finally {
        await db.query("COMMIT");
      }

      expect(answer(await repeat)).toEqual({ file_id: id });
      await expect(actionsFor(id)).resolves.toEqual([]);
    });
  });

  describe("a file in use", () => {
    it("cannot be removed while anything still refers to it", async () => {
      const id = await files.added(A.admin);

      await db.query(
        `CREATE TABLE private.al3564_hold (
           tenant_id uuid, kind text, file_id uuid,
           FOREIGN KEY (tenant_id, kind, file_id) REFERENCES private.stored_files (tenant_id, kind, id)
         )`,
      );

      try {
        await db.query(
          "INSERT INTO private.al3564_hold VALUES ($1, 'staff_document', $2)",
          [A.tenant, id],
        );
        expect(refusal(await files.remove(A.admin, id))).toBe(
          "55000: file_in_use",
        );
        answer(await files.open(A.finance, id));
        await expect(files.due()).resolves.not.toContainEqual({
          file_id: id,
          task: "remove",
        });

        await db.query("DELETE FROM private.al3564_hold");
        answer(await files.remove(A.admin, id));
      } finally {
        await db.query("DROP TABLE private.al3564_hold");
      }
    });

    it("survives a removal that races a new use, in both orders", async () => {
      const insert =
        "INSERT INTO private.staff_documents (file_id, tenant_id, title, added_by) VALUES ($1, $2, 'x', $3)";

      const ready = async () => {
        const id = await files.added(A.admin);
        await db.query(
          "DELETE FROM private.staff_documents WHERE file_id = $1",
          [id],
        );

        return id;
      };

      const pid = await pidOf(other);

      const used = await ready();
      await db.query("BEGIN");
      await db.query(insert, [used, A.tenant, A.admin.user]);

      const removal = errorCodeOn(
        other,
        "DELETE FROM private.stored_files WHERE id = $1",
        [used],
      );

      await backendWaits(pid);
      await db.query("COMMIT");
      await expect(removal).resolves.toBe("23503");

      const removed = await ready();
      await db.query("BEGIN");
      await db.query("DELETE FROM private.stored_files WHERE id = $1", [
        removed,
      ]);

      const use = errorCodeOn(other, insert, [removed, A.tenant, A.admin.user]);

      await backendWaits(pid);
      await db.query("COMMIT");
      await expect(use).resolves.toBe("23503");
    });
  });

  describe("cleanup", () => {
    it("discards an abandoned upload after its link has ended, and not before", async () => {
      const { file_id: uploading } = await files.started(A.admin);
      const { file_id: checked } = await files.started(A.admin);
      answer(await files.check(checked));

      for (const id of [uploading, checked]) {
        expect(answer(await files.discard(id, "abandoned"))).toEqual({
          discarded: false,
        });
        await files.endUpload(id);
        await expect(files.due()).resolves.toContainEqual({
          file_id: id,
          task: "discard",
        });
        expect(refusal(await files.add(A.admin, id))).toBe(
          "55000: file_not_checked",
        );
        expect(answer(await files.discard(id, "abandoned"))).toEqual({
          discarded: true,
        });
        await expect(files.status(id)).resolves.toBeNull();
        await expect(files.due()).resolves.toContainEqual({
          file_id: id,
          task: "remove",
        });
      }
    });

    it("never discards a file that is kept", async () => {
      const id = await files.added(A.admin);
      await files.endUpload(id);

      for (const reason of ["abandoned", "refused"]) {
        expect(answer(await files.discard(id, reason))).toEqual({
          discarded: false,
        });
      }

      const due = await files.due();
      expect(due.filter((row) => row.file_id === id)).toEqual([]);
      await expect(files.status(id)).resolves.toBe("ready");
    });

    it("deletes the bytes at once and again after the upload link has ended", async () => {
      const id = await files.added(A.admin);
      answer(await files.remove(A.admin, id));

      const first = claimSchema.parse(answer(await files.claim(id)));
      expect(first).toEqual({
        bucket: "private-files",
        object_key: `${A.tenant}/${id}`,
        attempt: 1,
      });
      expect(answer(await files.claim(id))).toBeNull();
      expect(answer(await files.finish(id, 1))).toEqual({ done: false });
      expect(answer(await files.claim(id))).toBeNull();

      await db.query(
        "UPDATE private.file_removals SET upload_ends_at = now(), next_at = now() WHERE file_id = $1",
        [id],
      );
      expect(answer(await files.claim(id))).toMatchObject({ attempt: 2 });
      expect(refusal(await files.finish(id, 1))).toBe(ENDED);
      expect(answer(await files.finish(id, 2))).toEqual({ done: true });
      expect(answer(await files.claim(id))).toBeNull();
      expect(refusal(await files.finish(id, 2))).toBe(ENDED);
    });

    it("keeps no record of a file once its bytes are gone for good", async () => {
      const id = await files.added(A.admin);
      answer(await files.remove(A.admin, id));

      const records = async () => {
        const { rows } = await db.query(
          "SELECT 1 FROM private.file_removals WHERE file_id = $1",
          [id],
        );

        return rows.length;
      };

      answer(await files.claim(id));
      expect(answer(await files.finish(id, 1))).toEqual({ done: false });
      await expect(records()).resolves.toBe(1);

      await db.query(
        "UPDATE private.file_removals SET upload_ends_at = now(), next_at = now() WHERE file_id = $1",
        [id],
      );
      answer(await files.claim(id));
      expect(answer(await files.finish(id, 2))).toEqual({ done: true });
      await expect(records()).resolves.toBe(0);
    });

    it("hands a removal to one run at a time, and to the next when a run never came back", async () => {
      const id = await files.added(A.admin);
      answer(await files.remove(A.admin, id));

      const isDue = async () =>
        (await files.due()).some((row) => row.file_id === id);

      await expect(isDue()).resolves.toBe(true);
      expect(answer(await files.claim(id))).toMatchObject({ attempt: 1 });
      await expect(isDue()).resolves.toBe(false);
      expect(answer(await files.claim(id))).toBeNull();

      await db.query(
        "UPDATE private.file_removals SET lease_until = now() - interval '1 second' WHERE file_id = $1",
        [id],
      );
      expect(refusal(await files.finish(id, 1))).toBe(ENDED);
      await expect(isDue()).resolves.toBe(true);
      expect(answer(await files.claim(id))).toMatchObject({ attempt: 2 });
      expect(refusal(await files.finish(id, 1))).toBe(ENDED);
      expect(answer(await files.finish(id, 2))).toEqual({ done: false });
    });

    it("tries a failed deletion again later", async () => {
      const id = await files.added(A.admin);
      answer(await files.remove(A.admin, id));
      answer(await files.claim(id));
      expect(answer(await files.finish(id, 1, "storage_failed"))).toEqual({
        done: false,
      });

      const { rows } = await db.query(
        `SELECT problem, next_at > now() + interval '5 minutes' AS later
           FROM private.file_removals WHERE file_id = $1`,
        [id],
      );

      expect(rows).toEqual([{ problem: "storage_failed", later: true }]);
    });

    it("takes turns between organizations", async () => {
      await db.query("DELETE FROM private.staff_documents");
      await db.query("DELETE FROM private.stored_files");
      await db.query("DELETE FROM private.file_removals");

      for (let n = 0; n < 3; n += 1) {
        await files.endUpload((await files.started(A.admin)).file_id);
      }

      const { file_id: lone } = await files.started(B.admin);
      await files.endUpload(lone);

      await expect(files.due(2)).resolves.toContainEqual({
        file_id: lone,
        task: "discard",
      });
    });

    it("starts every step for an organization through the common guard", async () => {
      const { file_id: uploading } = await files.started(A.admin);
      const removed = await files.added(A.admin);
      answer(await files.remove(A.admin, removed));

      await inRollback(async () => {
        await db.query(
          `CREATE OR REPLACE FUNCTION tenant_guard.enter(p_tenant_id uuid) RETURNS void
           LANGUAGE plpgsql SET search_path = '' AS
           $$ BEGIN RAISE EXCEPTION 'fenced' USING ERRCODE = '55P03'; END; $$`,
        );
        await db.query("SET LOCAL ROLE service_role");

        for (const [call, params] of [
          [
            "record_checked_file($1, 'application/pdf', 100, $2)",
            [uploading, SHA],
          ],
          ["discard_file($1, 'refused')", [uploading]],
          ["claim_file_removal($1)", [removed]],
          ["finish_file_removal($1, 1, NULL)", [removed]],
        ] as const) {
          await db.query("SAVEPOINT attempt");
          await expect(
            errorCode(`SELECT public.${call}`, [...params]),
          ).resolves.toBe("55P03");
          await db.query("ROLLBACK TO SAVEPOINT attempt");
        }
      });
    });
  });

  it("records who added and removed a document, without its name", async () => {
    const id = await files.added(A.admin);
    answer(await files.remove(A.secondAdmin, id));

    const { rows } = await db.query(
      "SELECT action, user_id, details FROM public.audit_logs WHERE resource_id = $1 ORDER BY created_at",
      [id],
    );

    expect(rows).toEqual([
      {
        action: "staff_document.added",
        user_id: A.admin.user,
        details: {
          assignment_id: A.admin.assignment,
          content_type: "application/pdf",
          byte_size: 100,
          sha256: SHA,
        },
      },
      {
        action: "staff_document.removed",
        user_id: A.secondAdmin.user,
        details: { assignment_id: A.secondAdmin.assignment },
      },
    ]);
  });
});
