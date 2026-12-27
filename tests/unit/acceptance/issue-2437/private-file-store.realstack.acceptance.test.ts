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
import type { FileKindRule } from "../../../../packages/api/src/files/kinds";
import { readColumn, readRows, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  callAsAnon,
  demoteAssignment,
  revokeAssignment,
  seedImportWorld,
} from "../issue-2686/wp13-0-harness";
import type {
  ImportActor,
  ImportTenantFixture,
  ImportWorld,
} from "../issue-2686/wp13-0-harness";
import {
  CSV_TYPE,
  KIND,
  KIND_ROW,
  MAX_BYTES,
  OTHER_KIND,
  OTHER_SHA,
  PURPOSE,
  SHA,
  answer,
  claimSchema,
  filesFor,
  plantTestKind,
  refusal,
  removeTestKind,
} from "./private-file-store-harness";

const NOT_FOUND = "P0002: File not found";
const NO_RIGHT = /^42501: tenant_guard: /;
const ENDED = "55000: This removal attempt has ended";
const ONCE = "55000: A stored file is written once";
const byText = (left: string, right: string) => (left < right ? -1 : 1);
const refused = (reason: string) => ({ opened: false, refusal: reason });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)("AL-2437: the private file store", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const other = new Client({ connectionString: ADMIN_URL });
  const files = filesFor(db);
  const elsewhere = filesFor(other);
  let world: ImportWorld;
  let A: ImportTenantFixture;
  let B: ImportTenantFixture;

  beforeAll(async () => {
    await Promise.all([db.connect(), other.connect()]);
    await plantTestKind(db);
  });

  beforeEach(async () => {
    world = await seedImportWorld(db);
    ({ A, B } = world);
  });

  afterAll(async () => {
    await removeTestKind(db);
    await Promise.all([db.end(), other.end()]);
  });

  async function errorOf(client: Client, sql: string, params: unknown[] = []) {
    try {
      await client.query(sql, params);

      return "accepted";
    } catch (error) {
      if (!(error instanceof DatabaseError)) {
        throw error;
      }

      return `${error.code}: ${error.message}`;
    }
  }

  async function inRollback(run: () => Promise<void>) {
    await db.query("BEGIN");

    try {
      await run();
    } finally {
      await db.query("ROLLBACK");
    }
  }

  async function otherWaits() {
    const { rows } = await other.query("SELECT pg_backend_pid() AS pid");
    const pid = readColumn(rows[0], "pid");

    return async () => {
      await expect
        .poll(async () => {
          const waiting = await db.query(
            "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'",
            [pid],
          );

          return waiting.rows.length;
        })
        .toBe(1);
    };
  }

  async function duringTransaction<First, T>(
    first: () => Promise<First>,
    second: () => Promise<T>,
  ) {
    const waits = await otherWaits();
    await db.query("BEGIN");
    await first();
    const attempt = second();

    try {
      await waits();
    } finally {
      await db.query("COMMIT");
    }

    return await attempt;
  }

  const keepDirectly = async (id: string) =>
    await db.query(
      "UPDATE private.stored_files SET status = 'ready', ready_at = now() WHERE id = $1",
      [id],
    );

  describe("the rule for each kind", () => {
    it("is the same in the code and in the database, in both directions", async () => {
      const { rows } = await db.query<{ kind: string }>(
        `SELECT kind, bucket, add_by, read_by, hold_by, retention_class,
                max_bytes::int, content_types
           FROM private.file_kinds WHERE kind NOT LIKE 'al2437%'`,
      );

      expect(rows.toSorted((a, b) => byText(a.kind, b.kind))).toEqual(
        Object.entries<FileKindRule>(FILE_KINDS)
          .toSorted(([left], [right]) => byText(left, right))
          .map(([kind, rule]) => ({
            kind,
            bucket: rule.bucket,
            add_by: [...rule.addBy],
            read_by: [...rule.readBy],
            hold_by: [...rule.holdBy],
            retention_class: rule.retentionClass,
            max_bytes: rule.maxBytes,
            content_types: [...rule.contentTypes],
          })),
      );
    });

    it("lets signed-in people, and nobody else, run the commands a kind names", async () => {
      const commands = Object.values<FileKindRule>(FILE_KINDS).flatMap((rule) =>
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

      expect(rows.toSorted((a, b) => byText(a.name, b.name))).toEqual(
        commands.toSorted(byText).map((name) => ({
          name,
          person: true,
          anyone: false,
          service: false,
        })),
      );
    });

    it("lives in a private bucket that no Storage policy reaches", async () => {
      const { rows } = await db.query(
        "SELECT public, file_size_limit::int AS size, allowed_mime_types AS types FROM storage.buckets WHERE id = 'private-files'",
      );

      expect(rows).toEqual([
        {
          public: false,
          size: 15 * 1024 * 1024,
          types: ["application/pdf", "image/jpeg", "image/png", CSV_TYPE],
        },
      ]);

      const reaching = async () =>
        (
          await db.query<{ policyname: string }>(
            `SELECT policyname FROM pg_policies
              WHERE schemaname = 'storage' AND tablename = 'objects'
                AND permissive = 'PERMISSIVE'
                AND COALESCE(qual, with_check) !~ '^\\(\\(bucket_id = ''(?!private-files'')[^'']+''::text\\) AND '`,
          )
        ).rows.map(({ policyname }) => policyname);

      await expect(reaching()).resolves.toEqual([]);

      for (const condition of [
        "bucket_id = 'private-files' AND name <> ''",
        "name <> ''",
        "bucket_id = 'cms-media' OR name <> ''",
      ]) {
        await inRollback(async () => {
          await db.query(
            `CREATE POLICY al2437_probe ON storage.objects FOR SELECT TO authenticated USING (${condition})`,
          );
          await expect(reaching()).resolves.toEqual(["al2437_probe"]);
        });
      }
    });

    it("must exist before a file of the kind can", async () => {
      await expect(
        errorOf(
          db,
          `INSERT INTO private.stored_files (tenant_id, kind, bucket, file_name, content_type, byte_size, retention_class, created_by)
           VALUES ($1, 'no_such_kind', 'private-files', 'a.csv', 'text/csv', 1, 'x_y', $2)`,
          [A.tenant, A.admin.user],
        ),
      ).resolves.toMatch(/^23503: /);
    });
  });

  it.each([
    ["another bucket", { bucket: "cms-media" }],
    ["no limit of the bucket's own size", { max_bytes: 15 * 1024 * 1024 + 1 }],
    ["an empty limit", { max_bytes: 0 }],
  ])("takes no kind with %s", async (_label, change) => {
    const [column, value] = Object.entries(change)[0] ?? [];

    await inRollback(async () => {
      await expect(
        errorOf(
          db,
          `UPDATE private.file_kinds SET ${column} = $1 WHERE kind = $2`,
          [value, KIND],
        ),
      ).resolves.toMatch(/^23514: /);
    });
  });

  describe("rights", () => {
    it("lets an administrator add, and ordinary staff only open", async () => {
      const id = await files.kept(A.admin);

      expect(answer(await files.open(A.finance, id))).toEqual({
        opened: true,
        file_id: id,
        bucket: "private-files",
        object_key: `${A.tenant}/${id}`,
        file_name: "march.csv",
        content_type: CSV_TYPE,
        byte_size: 100,
        sha256: SHA,
      });

      for (const attempt of [
        await files.start(A.finance),
        await files.pending(A.finance, id),
        await files.keep(A.finance, id),
        await files.hold(A.finance, id),
      ]) {
        expect(refusal(attempt)).toMatch(NO_RIGHT);
      }
    });

    it("gives a donor and a visitor nothing", async () => {
      const id = await files.kept(A.admin);

      expect(answer(await files.open(A.donor, id))).toEqual(
        refused("not_permitted"),
      );
      expect(refusal(await files.start(A.donor))).toMatch(NO_RIGHT);

      for (const attempt of [
        await callAsAnon(db, "SELECT public.al2437_open($1)", [id]),
        await callAsAnon(db, "SELECT * FROM private.stored_files"),
      ]) {
        expect(refusal(attempt)).toMatch(/^42501: /);
      }
    });

    it("gives no right to another kind, and none through another kind's command", async () => {
      const id = await files.kept(A.admin);

      expect(answer(await files.openOther(A.admin, id))).toEqual(
        refused("not_permitted"),
      );

      await db.query(
        "UPDATE private.file_kinds SET read_by = '{admin.dashboard.access}' WHERE kind = $1",
        [OTHER_KIND],
      );

      try {
        expect(answer(await files.openOther(A.admin, id))).toEqual(
          refused("not_found"),
        );
      } finally {
        await db.query(
          "UPDATE private.file_kinds SET read_by = '{care.access}' WHERE kind = $1",
          [OTHER_KIND],
        );
      }
    });

    it("ends the moment the reader's membership or the administrator's right ends", async () => {
      const id = await files.kept(A.admin);
      answer(await files.open(A.finance, id));
      await revokeAssignment(db, A.finance.assignment);
      expect(refusal(await files.open(A.finance, id))).toMatch(NO_RIGHT);

      const pending = await files.checked(A.admin);
      await demoteAssignment(db, A.admin.assignment);
      expect(refusal(await files.keep(A.admin, pending))).toMatch(NO_RIGHT);
      await expect(files.status(pending)).resolves.toBe("checked");
    });

    it.each(["start", "keep", "hold"] as const)(
      "is judged again when it ends while the person's %s command runs",
      async (step) => {
        const kept = await files.kept(A.admin);
        const checked = await files.checked(A.admin);

        const steps = {
          start: () => elsewhere.start(A.admin),
          keep: () => elsewhere.keep(A.admin, checked),
          hold: () => elsewhere.hold(A.admin, kept),
        };

        const attempt = await duringTransaction(
          () => revokeAssignment(db, A.admin.assignment),
          steps[step],
        );

        expect(refusal(attempt)).toMatch(NO_RIGHT);
        await expect(files.status(checked)).resolves.toBe("checked");
      },
    );

    it("never crosses organizations", async () => {
      const id = await files.kept(A.admin);
      const checked = await files.checked(A.admin);

      expect(answer(await files.open(B.admin, id))).toEqual(
        refused("not_found"),
      );

      for (const attempt of [
        await files.pending(B.admin, checked),
        await files.keep(B.admin, checked),
        await files.hold(B.admin, id),
      ]) {
        expect(refusal(attempt)).toBe(NOT_FOUND);
      }

      expect(
        refusal(
          await files.open(B.admin, id, {
            "x-asym-tenant": A.tenant,
            "x-asym-assignment": B.admin.assignment,
          }),
        ),
      ).toMatch(NO_RIGHT);
      await expect(
        errorOf(
          db,
          "INSERT INTO private.al2437_uses (tenant_id, kind, file_id) VALUES ($1, $2, $3)",
          [B.tenant, KIND, id],
        ),
      ).resolves.toMatch(/^23503: /);
    });

    it("lets only the uploader finish an upload", async () => {
      const id = await files.checked(A.admin);
      expect(refusal(await files.pending(A.secondAdmin, id))).toBe(NOT_FOUND);
      expect(refusal(await files.keep(A.secondAdmin, id))).toBe(NOT_FOUND);
      answer(await files.keep(A.admin, id));
    });
  });

  describe("what a file may be", () => {
    it.each([
      ["another type", { type: "text/html" }, "file_type_not_allowed"],
      ["nothing", { size: 0 }, "file_size_not_allowed"],
      ["one byte too many", { size: MAX_BYTES + 1 }, "file_size_not_allowed"],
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
      await files.arrives(A.admin, id);

      for (const found of [{ type: "image/png" }, { size: 101 }]) {
        expect(refusal(await files.check(A.admin, id, found))).toBe(
          "22023: file_content_differs",
        );
      }

      expect(refusal(await files.keep(A.admin, id))).toBe(
        "55000: file_not_checked",
      );
    });

    it("takes the check from Core's server only", async () => {
      const { file_id: id } = await files.started(A.admin);

      expect(
        refusal(
          await files.human(
            A.admin,
            "record_checked_file($1, 'text/csv', 100, $2, 'x')",
            [id, SHA],
          ),
        ),
      ).toMatch(/^42501: /);
    });
  });

  describe("unfinished uploads", () => {
    const LIMIT = 20;
    const TOO_MANY = "55000: too_many_unfinished_uploads";

    async function startSeveral(count: number) {
      const ids: string[] = [];

      for (let n = 0; n < count; n += 1) {
        ids.push((await files.started(A.admin)).file_id);
      }

      return ids;
    }

    it("stop at twenty for one person, and hinder nobody else", async () => {
      const [first = ""] = await startSeveral(LIMIT);
      expect(refusal(await files.start(A.admin))).toBe(TOO_MANY);
      await files.started(A.secondAdmin);
      await files.started(B.admin);

      await files.arrives(A.admin, first);
      answer(await files.check(A.admin, first));
      expect(refusal(await files.start(A.admin))).toBe(TOO_MANY);
      answer(await files.keep(A.admin, first));
      await files.started(A.admin);
      expect(refusal(await files.start(A.admin))).toBe(TOO_MANY);
    });

    it("count while their link works, also after a refusal, and no longer", async () => {
      const [first = "", second = ""] = await startSeveral(LIMIT);
      expect(answer(await files.discard(first, "refused"))).toEqual({
        discarded: true,
      });
      expect(refusal(await files.start(A.admin))).toBe(TOO_MANY);

      await db.query(
        "UPDATE private.file_removals SET upload_ends_at = now() WHERE file_id = $1",
        [first],
      );
      await files.started(A.admin);
      expect(refusal(await files.start(A.admin))).toBe(TOO_MANY);

      await files.endUpload(second);
      await files.started(A.admin);
      expect(refusal(await files.start(A.admin))).toBe(TOO_MANY);
    });

    it("stop at twenty for two sessions at once", async () => {
      await startSeveral(LIMIT - 1);

      const attempt = await duringTransaction(
        async () => {
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [A.tenant],
          );
          await db.query("SET LOCAL ROLE tenant_guard");
          await db.query(
            `SELECT tenant_guard.start_file(
               ROW($1::uuid, $2::uuid, $3::uuid, 'staff', NULL, true)::tenant_guard.command_context,
               $4, 'march.csv', $5, 100)`,
            [A.admin.user, A.tenant, A.admin.assignment, KIND, CSV_TYPE],
          );
          await db.query("RESET ROLE");
        },
        () => elsewhere.start(A.admin),
      );

      expect(refusal(attempt)).toBe(TOO_MANY);
    });
  });

  describe("the bytes that were checked", () => {
    it("must be there to be checked", async () => {
      const { file_id: id } = await files.started(A.admin);
      expect(answer(await files.pending(A.admin, id))).toMatchObject({
        object_generation: null,
      });
      expect(
        refusal(await files.check(A.admin, id, { generation: "none" })),
      ).toBe("55000: file_changed");
    });

    it("must still be there when the check is recorded", async () => {
      const { file_id: id } = await files.started(A.admin);
      await files.arrives(A.admin, id);
      const generation = await files.generation(A.admin, id);
      await files.swapped(A.admin, id);
      expect(refusal(await files.check(A.admin, id, { generation }))).toBe(
        "55000: file_changed",
      );
      await expect(files.status(id)).resolves.toBe("uploading");
    });

    it.each(["swapped", "deleted"] as const)(
      "cannot be %s between the check and the keeping",
      async (change) => {
        const id = await files.checked(A.admin);

        await (change === "swapped"
          ? files.swapped(A.admin, id)
          : db.query("DELETE FROM storage.objects WHERE name = $1", [
              `${A.tenant}/${id}`,
            ]));

        expect(refusal(await files.keep(A.admin, id))).toBe(
          "55000: file_changed",
        );
        await expect(files.status(id)).resolves.toBe("checked");
      },
    );

    it("are written once", async () => {
      const id = await files.kept(A.admin);

      for (const change of [
        `sha256 = '${OTHER_SHA}'`,
        "status = 'uploading', sha256 = NULL, object_generation = NULL, ready_at = NULL",
        "status = 'checked', ready_at = NULL",
        "byte_size = 5",
        "kind = kind",
        "file_name = 'other.csv'",
        "bucket = 'cms-media'",
        "retention_class = 'another_class'",
      ]) {
        await expect(
          errorOf(
            db,
            `UPDATE private.stored_files SET ${change} WHERE id = $1`,
            [id],
          ),
        ).resolves.toBe(ONCE);
      }

      const checked = await files.checked(A.admin);
      answer(await files.check(A.admin, checked));
      expect(
        refusal(await files.check(A.admin, checked, { sha: OTHER_SHA })),
      ).toBe(ONCE);
      await expect(
        errorOf(
          db,
          `UPDATE private.stored_files SET status = 'ready', ready_at = now(), sha256 = '${OTHER_SHA}' WHERE id = $1`,
          [checked],
        ),
      ).resolves.toBe(ONCE);
    });
  });

  describe("a kept file", () => {
    const deleteOne = "DELETE FROM private.stored_files WHERE id = $1";
    const noRule = "55000: no_disposal_rule";

    it("carries its digest and its retention class", async () => {
      const id = await files.kept(A.admin);

      const { rows } = await db.query(
        "SELECT sha256, retention_class FROM private.stored_files WHERE id = $1",
        [id],
      );

      expect(rows).toEqual([
        { sha256: SHA, retention_class: KIND_ROW.retentionClass },
      ]);
    });

    it("keeps the retention class it began with when the kind's changes", async () => {
      const id = await files.kept(A.admin);

      await inRollback(async () => {
        await db.query(
          "UPDATE private.file_kinds SET retention_class = 'later_class' WHERE kind = $1",
          [KIND],
        );

        const { rows } = await db.query(
          "SELECT retention_class FROM private.stored_files WHERE id = $1",
          [id],
        );

        expect(rows).toEqual([{ retention_class: KIND_ROW.retentionClass }]);
      });
    });

    it("can be deleted by nobody, the database owner included", async () => {
      const id = await files.kept(A.admin);
      await db.query("DELETE FROM private.al2437_uses WHERE file_id = $1", [
        id,
      ]);

      await expect(errorOf(db, deleteOne, [id])).resolves.toBe(noRule);
      await expect(
        errorOf(db, "TRUNCATE private.stored_files CASCADE"),
      ).resolves.toBe(noRule);

      await inRollback(async () => {
        await db.query("SET LOCAL session_replication_role = replica");
        await expect(errorOf(db, deleteOne, [id])).resolves.toBe(noRule);
      });

      await inRollback(async () => {
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          A.tenant,
        ]);
        await db.query("SET LOCAL ROLE tenant_guard");
        await expect(errorOf(db, deleteOne, [id])).resolves.toBe(noRule);
      });

      await expect(files.status(id)).resolves.toBe("ready");
    });
  });

  describe("holds", () => {
    const holdsOn = async (id: string) => {
      const { rows } = await db.query(
        `SELECT reason, placed_by, placed_by_assignment_id, released_by,
                  release_reason,
                  released_at IS NOT NULL AS released
             FROM private.file_holds WHERE file_id = $1 ORDER BY placed_at`,
        [id],
      );

      return readRows(rows);
    };

    it("stand apart, and one release ends one hold only", async () => {
      const id = await files.kept(A.admin);

      const first = readText(
        answer(await files.hold(A.admin, id, "Audit of March")),
      );

      answer(await files.hold(A.secondAdmin, id, "Court order"));

      answer(await files.release(A.secondAdmin, first, "Audit closed"));

      await expect(holdsOn(id)).resolves.toEqual([
        {
          reason: "Audit of March",
          placed_by: A.admin.user,
          placed_by_assignment_id: A.admin.assignment,
          released_by: A.secondAdmin.user,
          release_reason: "Audit closed",
          released: true,
        },
        {
          reason: "Court order",
          placed_by: A.secondAdmin.user,
          placed_by_assignment_id: A.secondAdmin.assignment,
          released_by: null,
          release_reason: null,
          released: false,
        },
      ]);
      expect(refusal(await files.release(A.admin, first))).toBe(
        "P0002: Hold not found",
      );
      await expect(holdsOn(id)).resolves.toMatchObject([
        { released_by: A.secondAdmin.user },
        { released: false },
      ]);
    });

    it("are not changed, deleted or released from another organization", async () => {
      const id = await files.kept(A.admin);
      const hold = readText(answer(await files.hold(A.admin, id)));

      expect(refusal(await files.release(B.admin, hold))).toBe(
        "P0002: Hold not found",
      );
      expect(refusal(await files.release(A.finance, hold))).toMatch(NO_RIGHT);

      for (const sql of [
        "UPDATE private.file_holds SET reason = 'x' WHERE id = $1",
        "UPDATE private.file_holds SET reason = 'x', released_at = now(), release_reason = 'x', released_by = placed_by, released_by_assignment_id = placed_by_assignment_id WHERE id = $1",
        "DELETE FROM private.file_holds WHERE id = $1",
      ]) {
        await expect(errorOf(db, sql, [hold])).resolves.toBe(
          "55000: A hold is placed once and released once",
        );
      }
    });

    it.each(["", "   ", "x".repeat(501), null])(
      "end only with a reason, not with %j",
      async (reason) => {
        const id = await files.kept(A.admin);
        const hold = readText(answer(await files.hold(A.admin, id)));

        expect(
          refusal(
            await files.human(A.admin, "al2437_release($1, $2)", [
              hold,
              reason,
            ]),
          ),
        ).toBe("22023: hold_reason_not_allowed");
        await expect(
          errorOf(
            db,
            `UPDATE private.file_holds
                SET released_at = now(), released_by = placed_by,
                    released_by_assignment_id = placed_by_assignment_id,
                    release_reason = $2
              WHERE id = $1`,
            [hold, reason],
          ),
        ).resolves.toMatch(/^23514: /);
      },
    );

    it("need a kept file and a reason, and tell a reader nothing", async () => {
      const checked = await files.checked(A.admin);
      expect(refusal(await files.hold(A.admin, checked))).toBe(NOT_FOUND);

      const id = await files.kept(A.admin);
      expect(refusal(await files.hold(A.admin, id, "  "))).toBe(
        "22023: hold_reason_not_allowed",
      );

      const before = answer(await files.open(A.finance, id));
      answer(await files.hold(A.admin, id));
      expect(answer(await files.open(A.finance, id))).toEqual(before);
    });
  });

  describe("the facts of a kept file", () => {
    it("answers its uploader outside an opening with its status only", async () => {
      const id = await files.kept(A.admin);

      expect(answer(await files.pending(A.admin, id))).toEqual({
        status: "ready",
      });
      await expect(files.openings(id)).resolves.toEqual([]);
    });

    it("gives the feature that keeps it the recorded facts", async () => {
      const id = await files.checked(A.admin);

      expect(answer(await files.pending(A.admin, id))).toMatchObject({
        status: "checked",
        sha256: SHA,
      });
      expect(answer(await files.keep(A.admin, id))).toEqual({
        content_type: CSV_TYPE,
        byte_size: 100,
        sha256: SHA,
      });
    });
  });

  describe("the record of openings", () => {
    const entry = (actor: ImportActor, why: string | null) => ({
      tenant_id: actor.tenant,
      user_id: actor.user,
      action:
        why === null
          ? "private_file.opening_allowed"
          : "private_file.opening_refused",
      resource_type: "private_file",
      details: {
        kind: KIND,
        purpose: PURPOSE,
        assignment_id: actor.assignment,
        ...(why !== null && { refusal: why }),
      },
      ip_address: null,
      user_agent: null,
      timed: true,
    });

    it("has every opening, allowed or refused, and no name, address or link", async () => {
      const id = await files.kept(A.admin);
      answer(await files.open(A.finance, id));
      answer(await files.open(A.finance, id));
      answer(await files.open(A.donor, id));
      answer(await files.open(B.admin, id));

      const openings = await files.openings(id);

      expect(openings).toEqual([
        entry(A.finance, null),
        entry(A.finance, null),
        entry(A.donor, "not_permitted"),
        entry(B.admin, "not_found"),
      ]);

      const text = JSON.stringify(openings);
      expect(text).not.toContain("march.csv");
      expect(text).not.toContain(`/${id}`);
      expect(text).not.toContain("private-files");
    });

    it("gives the address only in the transaction that records the opening", async () => {
      const id = await files.kept(A.admin);

      await inRollback(async () => {
        await db.query(
          `CREATE FUNCTION pg_temp.al2437_no_record() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN RAISE EXCEPTION 'no record' USING ERRCODE = '55P03'; END; $$;
           GRANT EXECUTE ON FUNCTION pg_temp.al2437_no_record() TO tenant_guard;
           CREATE TRIGGER al2437_no_record BEFORE INSERT ON public.audit_logs
             FOR EACH ROW EXECUTE FUNCTION pg_temp.al2437_no_record();`,
        );
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          A.tenant,
        ]);
        await db.query("SET LOCAL ROLE tenant_guard");
        await expect(
          errorOf(
            db,
            `SELECT tenant_guard.open_file(
               ROW($1::uuid, $2::uuid, $3::uuid, 'staff', NULL, true)::tenant_guard.command_context,
               $4, $5, $6)`,
            [A.admin.user, A.tenant, A.admin.assignment, KIND, id, PURPOSE],
          ),
        ).resolves.toBe("55P03: no record");
      });
    });

    it.each(["authenticated", "service_role", "tenant_guard", "anon"])(
      "cannot be changed or deleted by %s",
      async (requestRole) => {
        for (const sql of [
          "UPDATE public.audit_logs SET action = 'x'",
          "DELETE FROM public.audit_logs",
          "TRUNCATE public.audit_logs",
        ]) {
          await inRollback(async () => {
            await db.query(`SET LOCAL ROLE ${requestRole}`);
            await expect(errorOf(db, sql)).resolves.toMatch(/^42501: /);
          });
        }
      },
    );

    it.each([null, "", "March statement", "a/b"])(
      "takes no purpose like %j",
      async (purpose) => {
        await inRollback(async () => {
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [A.tenant],
          );
          await db.query("SET LOCAL ROLE tenant_guard");
          await expect(
            errorOf(
              db,
              `SELECT tenant_guard.record_file_opening(
                 ROW($1::uuid, $2::uuid, $3::uuid, 'staff', NULL, true)::tenant_guard.command_context,
                 $4, gen_random_uuid(), $5, NULL)`,
              [A.admin.user, A.tenant, A.admin.assignment, KIND, purpose],
            ),
          ).resolves.toMatch(/^22023: /);
        });
      },
    );
  });

  describe("cleanup", () => {
    it("discards an abandoned upload after its link has ended, and not before", async () => {
      const { file_id: uploading } = await files.started(A.admin);
      const checked = await files.checked(A.admin);

      for (const id of [uploading, checked]) {
        expect(answer(await files.discard(id, "abandoned"))).toEqual({
          discarded: false,
        });
        await files.endUpload(id);
        await expect(files.due()).resolves.toContainEqual({
          file_id: id,
          task: "discard",
        });
        expect(refusal(await files.keep(A.admin, id))).toBe(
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

    it("discards nothing that was kept after its list was read", async () => {
      const id = await files.checked(A.admin);
      await files.endUpload(id);
      const listed = await files.due();
      expect(listed).toContainEqual({ file_id: id, task: "discard" });

      await keepDirectly(id);

      for (const reason of ["abandoned", "refused"]) {
        expect(answer(await files.discard(id, reason))).toEqual({
          discarded: false,
        });
      }

      const due = await files.due();
      expect(due.filter((row) => row.file_id === id)).toEqual([]);
      await expect(files.status(id)).resolves.toBe("ready");
    });

    it("gives no address for a kept file that its removal list still names", async () => {
      const id = await files.kept(A.admin);
      await db.query(
        `INSERT INTO private.file_removals (file_id, tenant_id, created_by, bucket, upload_ends_at)
         VALUES ($1, $2, $3, 'private-files', now())`,
        [id, A.tenant, A.admin.user],
      );
      await expect(files.due()).resolves.toContainEqual({
        file_id: id,
        task: "remove",
      });

      expect(answer(await files.claim(id))).toBeNull();
      const due = await files.due();
      expect(due.filter((row) => row.file_id === id)).toEqual([]);
      expect(answer(await files.open(A.admin, id))).toMatchObject({
        opened: true,
      });
    });

    it("lets one of a keeping and a discard win, in both orders", async () => {
      const kept = await files.checked(A.admin);
      await files.endUpload(kept);

      const discard = await duringTransaction(
        () => keepDirectly(kept),
        () => elsewhere.discard(kept, "abandoned"),
      );

      expect(answer(discard)).toEqual({ discarded: false });
      await expect(files.status(kept)).resolves.toBe("ready");

      const discarded = await files.checked(A.admin);

      const keeping = await duringTransaction(
        () =>
          db.query("DELETE FROM private.stored_files WHERE id = $1", [
            discarded,
          ]),
        () => elsewhere.keep(A.admin, discarded),
      );

      expect(refusal(keeping)).toBe(NOT_FOUND);
      await expect(files.status(discarded)).resolves.toBeNull();
    });

    it("deletes the bytes at once, and again for an upload that arrives later", async () => {
      const id = await files.abandoned(A.admin);

      await db.query(
        "UPDATE private.file_removals SET upload_ends_at = now() + interval '1 hour' WHERE file_id = $1",
        [id],
      );

      const first = claimSchema.parse(answer(await files.claim(id)));
      expect(first).toEqual({
        bucket: "private-files",
        object_key: `${A.tenant}/${id}`,
        attempt: 1,
      });
      expect(answer(await files.claim(id))).toBeNull();
      expect(answer(await files.finish(id, 1))).toEqual({ done: false });
      expect(answer(await files.claim(id))).toBeNull();

      await files.arrives(A.admin, id);
      expect(refusal(await files.pending(A.admin, id))).toBe(NOT_FOUND);
      expect(refusal(await files.keep(A.admin, id))).toBe(NOT_FOUND);
      expect(answer(await files.open(A.admin, id))).toEqual(
        refused("not_found"),
      );

      await db.query(
        "UPDATE private.file_removals SET upload_ends_at = now(), next_at = now() WHERE file_id = $1",
        [id],
      );
      expect(answer(await files.claim(id))).toMatchObject({ attempt: 2 });
      expect(refusal(await files.finish(id, 1))).toBe(ENDED);
      expect(answer(await files.finish(id, 2))).toEqual({ done: false });
      expect(answer(await files.claim(id))).toBeNull();
    });

    it("looks once more a day after the link ended, for an upload that ended late", async () => {
      const id = await files.abandoned(A.admin);
      answer(await files.claim(id));
      expect(answer(await files.finish(id, 1))).toEqual({ done: false });

      const { rows } = await db.query(
        `SELECT next_at = upload_ends_at + interval '1 day' AS a_day_later
           FROM private.file_removals WHERE file_id = $1`,
        [id],
      );

      expect(rows).toEqual([{ a_day_later: true }]);

      await db.query(
        `UPDATE private.file_removals
            SET upload_ends_at = now() - interval '1 day', next_at = now()
          WHERE file_id = $1`,
        [id],
      );
      expect(answer(await files.claim(id))).toMatchObject({ attempt: 2 });
      expect(answer(await files.finish(id, 2))).toEqual({ done: true });
      expect(answer(await files.claim(id))).toBeNull();
      expect(refusal(await files.finish(id, 2))).toBe(ENDED);
    });

    it("is planned for every deleted record, also while triggers are held back", async () => {
      const { file_id: id } = await files.started(A.admin);

      await inRollback(async () => {
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query("DELETE FROM private.stored_files WHERE id = $1", [id]);
        await db.query("SET LOCAL session_replication_role = origin");
        await expect(files.planned(id)).resolves.toBe(true);
      });
    });

    it("hands a removal to one run at a time, and to the next when a run never came back", async () => {
      const id = await files.abandoned(A.admin);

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
    });

    it("tries a failed deletion again later", async () => {
      const id = await files.abandoned(A.admin);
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
      for (let n = 0; n < 3; n += 1) {
        await files.endUpload((await files.started(A.admin)).file_id);
      }

      const { file_id: lone } = await files.started(B.admin);
      await files.endUpload(lone);

      const due = await files.due();
      const mine = due.findIndex((row) => row.file_id === lone);

      const theirs = await db.query<{ id: string }>(
        "SELECT id FROM private.stored_files WHERE tenant_id = $1",
        [A.tenant],
      );

      const after = due
        .slice(mine + 1)
        .filter((row) => theirs.rows.some(({ id }) => id === row.file_id));

      expect(mine).toBeGreaterThanOrEqual(0);
      expect(after.length).toBeGreaterThanOrEqual(2);
    });

    it("starts every step for an organization through the common guard", async () => {
      const { file_id: uploading } = await files.started(A.admin);
      const removed = await files.abandoned(A.admin);

      await inRollback(async () => {
        await db.query(
          `CREATE OR REPLACE FUNCTION tenant_guard.enter(p_tenant_id uuid) RETURNS void
           LANGUAGE plpgsql SET search_path = '' AS
           $$ BEGIN RAISE EXCEPTION 'fenced' USING ERRCODE = '55P03'; END; $$`,
        );
        await db.query("SET LOCAL ROLE service_role");

        for (const [call, params] of [
          [
            "record_checked_file($1, 'text/csv', 100, $2, 'x')",
            [uploading, SHA],
          ],
          ["discard_file($1, 'refused')", [uploading]],
          ["claim_file_removal($1)", [removed]],
          ["finish_file_removal($1, 1, NULL)", [removed]],
        ] as const) {
          await db.query("SAVEPOINT attempt");
          await expect(
            errorOf(db, `SELECT public.${call}`, [...params]),
          ).resolves.toBe("55P03: fenced");
          await db.query("ROLLBACK TO SAVEPOINT attempt");
        }
      });
    });
  });

  it("tells the generation of a recorded file only to its own organization", async () => {
    const id = await files.kept(A.admin);

    const generation = async (tenant: string, file: string) => {
      const { rows } = await db.query(
        "SELECT private.stored_object_generation($1, $2) AS found",
        [tenant, file],
      );

      return readColumn(rows[0], "found");
    };

    await expect(generation(A.tenant, id)).resolves.toEqual(expect.any(String));
    await expect(generation(B.tenant, id)).resolves.toBeNull();

    const { rows } = await db.query(
      `INSERT INTO storage.objects (id, bucket_id, name)
       SELECT id, 'private-files', $1 || '/' || id FROM gen_random_uuid() AS id
       RETURNING id`,
      [A.tenant],
    );

    await expect(
      generation(A.tenant, readText(readColumn(rows[0], "id"))),
    ).resolves.toBeNull();
  });
});
