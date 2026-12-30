import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  readColumn,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  migrationBody,
} from "../issue-2674/harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import { fixture, insertFixture, PEOPLE, run } from "./sealed-care-fixture";
import type { Answer, Call, FixtureIds, Person } from "./sealed-care-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const FILES = "20270357366684_al2899_case_files.sql";

const REASON = "She called in tears and nobody on the team can be reached.";

const NAME = "Lantern-word letter.pdf";

const PDF = "application/pdf";

const SHA = "a".repeat(64);

const NOT_FOUND = { code: "P0002", message: "Not found" };

const NO_SUCH_UPLOAD = { code: "P0002", message: "File not found" };

const tenantOf = (id: FixtureIds, who: Person) => readText(id[PEOPLE[who][0]]);

async function done(
  db: Client,
  id: FixtureIds,
  who: Person,
  fn: string,
  args: readonly unknown[] = [],
) {
  const answer = await run(db, id, who, fn, args);
  expect(answer.code, answer.message).toBeNull();

  return readRow(answer.r);
}

async function startUpload(db: Client, id: FixtureIds, who: Person) {
  const started = await done(db, id, who, "start_sealed_care_file", [
    "case-file",
    PDF,
    100,
  ]);

  return readText(started.file_id);
}

async function arrive(db: Client, id: FixtureIds, who: Person, file: string) {
  await db.query(
    "insert into storage.objects (id, bucket_id, name) values ($1, 'private-files', $2)",
    [randomUUID(), `${tenantOf(id, who)}/${file}`],
  );

  const pending = await done(db, id, who, "pending_sealed_care_file", [file]);
  await db.query("set local role service_role");
  await db.query("select public.record_checked_file($1, $2, 100, $3, $4)", [
    file,
    PDF,
    SHA,
    pending.object_generation,
  ]);
  await db.query("reset role");
}

async function uploaded(db: Client, id: FixtureIds, who: Person) {
  const file = await startUpload(db, id, who);
  await arrive(db, id, who, file);

  return file;
}

async function caseOf(db: Client, id: FixtureIds, worker = "WORKER") {
  const started = await done(db, id, "LEAD", "start_sealed_care_case", [
    id[worker],
    "Support after a loss",
  ]);

  const sealed = readText(started.id);
  await done(db, id, "LEAD", "set_sealed_care_participant", [
    sealed,
    id.COUN,
    "counselor",
  ]);

  return sealed;
}

async function addTo(
  db: Client,
  id: FixtureIds,
  sealed: string,
  who: Person = "LEAD",
) {
  const file = await uploaded(db, id, who);
  await done(db, id, who, "add_sealed_care_file", [sealed, file, NAME]);

  return file;
}

async function fileLines(db: Client, sealed: string) {
  const { rows } = await db.query(
    `select p.display_name || ': ' || l.action as line, l.file_id, l.emergency_id
       from private.sealed_care_log l
       join public.profiles p on p.user_id = l.actor_user_id
      where l.case_id = $1 and l.action like 'file\\_%' order by l.logged_at, l.id`,
    [sealed],
  );

  return readRows(rows);
}

describe.skipIf(!ADMIN_URL)(
  "AL-2899: the files of a sealed case (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let id: FixtureIds = {};

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function tx(body: () => Promise<void>) {
      id = fixture();
      await db.query("begin");

      try {
        await insertFixture(db, id);
        await body();
      } finally {
        await db.query("rollback");
      }
    }

    const call = (
      who: Person,
      fn: string,
      args: readonly unknown[] = [],
      opts: Call = {},
    ) => run(db, id, who, fn, args, opts);

    const ok = (who: Person, fn: string, args: readonly unknown[] = []) =>
      done(db, id, who, fn, args);

    const list = (who: Person, sealed: string, opts: Call = {}) =>
      call(who, "sealed_care_case_files", [sealed, null, null], opts);

    const open = (who: Person, file: string, opts: Call = {}) =>
      call(who, "open_sealed_care_file", [file], opts);

    it("keeps a file with the case, lists it, and opens it for each participant", () =>
      tx(async () => {
        const sealed = await caseOf(db, id);
        await expect(list("COUN", sealed)).resolves.toMatchObject({
          r: { items: [], has_more: false },
        });
        const file = await addTo(db, id, sealed);

        const { items, has_more } = readRow((await list("COUN", sealed)).r);
        const [listed] = readRows(Array.isArray(items) ? items : []);
        expect(items).toHaveLength(1);
        expect(has_more).toBe(false);
        expect(listed).toEqual({
          id: file,
          file_name: NAME,
          content_type: PDF,
          byte_size: 100,
          added_by_name: "Lee Lead",
          added_at: readText(listed?.added_at),
        });

        const opened = await open("COUN", file);
        expect(opened).toMatchObject({
          code: null,
          r: {
            opened: true,
            file_id: file,
            bucket: "private-files",
            object_key: `${id.TA}/${file}`,
            file_name: NAME,
            content_type: PDF,
            byte_size: 100,
            sha256: SHA,
          },
        });
        await open("COUN", file);

        await expect(fileLines(db, sealed)).resolves.toEqual(
          [
            "Lee Lead: file_added",
            "Cam Counselor: file_opened",
            "Cam Counselor: file_opened",
          ].map((line) => ({ line, file_id: file, emergency_id: null })),
        );
      }));

    it("leaves no trace of a file outside the care records: not in the audit log, and no name in the file store", () =>
      tx(async () => {
        const traces = async () => {
          const { rows } = await db.query(
            `select (select count(*)::int from public.audit_logs where tenant_id = $1) as audit,
                    (select count(*)::int from public.crm_command_logs where tenant_id = $1) as commands,
                    (select count(*)::int from public.member_care_activities where tenant_id = $1) as activities`,
            [id.TA],
          );

          return readRows(rows);
        };

        const before = await traces();
        const sealed = await caseOf(db, id);
        const file = await addTo(db, id, sealed);
        await open("LEAD", file);
        await ok("SECOND", "start_sealed_care_emergency", [id.WORKER, REASON]);
        await expect(open("SECOND", file)).resolves.toMatchObject({
          code: null,
        });
        await expect(open("OUT", file)).resolves.toMatchObject(NOT_FOUND);
        await expect(traces()).resolves.toEqual(before);

        const { rows } = await db.query(
          "select to_jsonb(f)::text as stored from private.stored_files f where f.id = $1",
          [file],
        );

        const stored = readText(readColumn(rows[0], "stored"));
        expect(stored).toContain("case-file");
        expect(stored).not.toContain("Lantern-word");
        expect(stored).not.toContain(sealed);
      }));

    it.each<{ who: Person; opts?: Call }>([
      { who: "OUT" },
      { who: "SELF" },
      { who: "UB" },
      { who: "OUT", opts: { schema: "tenant_guard" } },
    ])(
      "answers $who about a file and its case as about no file and no case",
      ({ who, opts }) =>
        tx(async () => {
          const sealed = await caseOf(db, id);
          const file = await addTo(db, id, sealed);
          const own = await uploaded(db, id, who);

          for (const [fn, there, nowhere] of [
            [
              "sealed_care_case_files",
              [sealed, null, null],
              [randomUUID(), null, null],
            ],
            [
              "add_sealed_care_file",
              [sealed, own, NAME],
              [randomUUID(), own, NAME],
            ],
            ["open_sealed_care_file", [file], [randomUUID()]],
          ] as const) {
            const closed = await call(who, fn, there, opts);
            await expect(call(who, fn, nowhere, opts), fn).resolves.toEqual(
              closed,
            );
            expect(closed, fn).toMatchObject(NOT_FOUND);
          }

          const pending = await call(
            who,
            "pending_sealed_care_file",
            [file],
            opts,
          );

          await expect(
            call(who, "pending_sealed_care_file", [randomUUID()], opts),
          ).resolves.toEqual(pending);
          expect(pending).toMatchObject(NO_SUCH_UPLOAD);

          await expect(fileLines(db, sealed)).resolves.toHaveLength(1);
          await expect(
            ok(who, "pending_sealed_care_file", [own]),
          ).resolves.toMatchObject({ status: "checked" });
        }),
    );

    it("refuses an administrator without Member Care access, and the service key at the functions and the table", () =>
      tx(async () => {
        const sealed = await caseOf(db, id);
        const file = await addTo(db, id, sealed);

        for (const [fn, args] of [
          ["start_sealed_care_file", ["case-file", PDF, 100]],
          ["pending_sealed_care_file", [file]],
          ["add_sealed_care_file", [sealed, file, NAME]],
          ["sealed_care_case_files", [sealed, null, null]],
          ["open_sealed_care_file", [file]],
        ] as const) {
          await expect(call("ADM", fn, args), fn).resolves.toMatchObject({
            code: "42501",
          });
        }

        for (const sql of [
          `select public.open_sealed_care_file('${file}')`,
          `select public.sealed_care_case_files('${sealed}', null, null)`,
          "select * from private.sealed_care_files",
        ]) {
          await db.query("savepoint service");
          await db.query("set local role service_role");
          await expect(db.query(sql)).rejects.toMatchObject({ code: "42501" });
          await db.query("rollback to savepoint service");
        }
      }));

    it("ends with the place on the case: a removed participant opens nothing", () =>
      tx(async () => {
        const sealed = await caseOf(db, id);
        const file = await addTo(db, id, sealed, "COUN");
        await ok("LEAD", "set_sealed_care_participant", [
          sealed,
          id.COUN,
          null,
        ]);
        await expect(list("COUN", sealed)).resolves.toMatchObject(NOT_FOUND);
        await expect(open("COUN", file)).resolves.toMatchObject(NOT_FOUND);
        await expect(
          call("COUN", "add_sealed_care_file", [sealed, file, NAME]),
        ).resolves.toMatchObject(NOT_FOUND);
        await expect(open("LEAD", file)).resolves.toMatchObject({ code: null });
      }));

    it("lets emergency access open a file on its own record, add none, and end", () =>
      tx(async () => {
        const sealed = await caseOf(db, id);
        const file = await addTo(db, id, sealed);
        await expect(open("SECOND", file)).resolves.toMatchObject(NOT_FOUND);

        const use = await ok("SECOND", "start_sealed_care_emergency", [
          id.WORKER,
          REASON,
        ]);

        await expect(list("SECOND", sealed)).resolves.toMatchObject({
          r: { items: [{ id: file }] },
        });
        await expect(open("SECOND", file)).resolves.toMatchObject({
          code: null,
        });
        const own = await uploaded(db, id, "SECOND");
        await expect(
          call("SECOND", "add_sealed_care_file", [sealed, own, NAME]),
        ).resolves.toMatchObject({ hint: "SEALED_CARE_READ_ONLY" });

        await ok("SECOND", "end_sealed_care_emergency", [use.id]);
        await expect(list("SECOND", sealed)).resolves.toMatchObject(NOT_FOUND);
        await expect(open("SECOND", file)).resolves.toMatchObject(NOT_FOUND);
        await expect(fileLines(db, sealed)).resolves.toMatchObject([
          { line: "Lee Lead: file_added", emergency_id: null },
          {
            line: "Sol Second: file_opened_in_emergency",
            emergency_id: use.id,
          },
        ]);
      }));

    it("adds nothing to a closed case, and still lists and opens what it holds", () =>
      tx(async () => {
        const sealed = await caseOf(db, id);
        const file = await addTo(db, id, sealed);
        const late = await uploaded(db, id, "COUN");
        await ok("LEAD", "set_sealed_care_case_closed", [sealed, true]);
        await expect(
          call("COUN", "add_sealed_care_file", [sealed, late, NAME]),
        ).resolves.toMatchObject({ hint: "SEALED_CARE_CLOSED" });
        await expect(list("COUN", sealed)).resolves.toMatchObject({
          r: { items: [{ id: file }] },
        });
        await expect(open("COUN", file)).resolves.toMatchObject({ code: null });
        await expect(
          ok("LEAD", "add_sealed_care_file", [sealed, file, NAME]),
        ).resolves.toEqual({ file_id: file });
      }));

    it("adds a file once when the same request comes again, and refuses it for anything else", () =>
      tx(async () => {
        const sealed = await caseOf(db, id);
        const elsewhere = await caseOf(db, id, "PLAIN");
        const file = await addTo(db, id, sealed);
        await expect(
          ok("LEAD", "add_sealed_care_file", [sealed, file, ` ${NAME} `]),
        ).resolves.toEqual({ file_id: file });

        for (const args of [
          [sealed, file, "Another name.pdf"],
          [elsewhere, file, NAME],
        ]) {
          await expect(
            call("LEAD", "add_sealed_care_file", args),
          ).resolves.toMatchObject({ hint: "SEALED_CARE_REQUEST_REUSED" });
        }

        await expect(fileLines(db, sealed)).resolves.toHaveLength(1);
        await expect(fileLines(db, elsewhere)).resolves.toEqual([]);
      }));

    it("takes only an upload of one’s own that was checked", () =>
      tx(async () => {
        const sealed = await caseOf(db, id);
        const kept = await addTo(db, id, sealed);
        const waiting = await uploaded(db, id, "LEAD");

        for (const file of [kept, waiting, randomUUID()]) {
          await expect(
            call("COUN", "add_sealed_care_file", [sealed, file, NAME]),
          ).resolves.toMatchObject(NO_SUCH_UPLOAD);
        }

        const unfinished = await startUpload(db, id, "COUN");
        await expect(
          call("COUN", "add_sealed_care_file", [sealed, unfinished, NAME]),
        ).resolves.toMatchObject({ message: "file_not_checked" });

        for (const name of ["", "  ", "a\nb.pdf", "a".repeat(256), null]) {
          await expect(
            call("LEAD", "add_sealed_care_file", [sealed, waiting, name]),
          ).resolves.toMatchObject({ message: "file_name_not_allowed" });
        }

        for (const [name, type, size, refusal] of [
          [NAME, PDF, 100, "file_name_not_allowed"],
          ["case-file", "text/html", 100, "file_type_not_allowed"],
          ["case-file", PDF, 15_728_641, "file_size_not_allowed"],
          ["case-file", PDF, 0, "file_size_not_allowed"],
        ] as const) {
          await expect(
            call("LEAD", "start_sealed_care_file", [name, type, size]),
          ).resolves.toMatchObject({ message: refusal });
        }
      }));

    it("names the file in the log, which only a lead reads", () =>
      tx(async () => {
        const sealed = await caseOf(db, id);
        const file = await addTo(db, id, sealed);
        await open("COUN", file);

        const { items } = await ok("LEAD", "sealed_care_case_log", [
          sealed,
          null,
          null,
        ]);

        expect(
          readRows(Array.isArray(items) ? items : []).map((line) => [
            line.action,
            line.actor_name,
            line.file_name,
          ]),
        ).toEqual([
          ["file_opened", "Cam Counselor", NAME],
          ["file_added", "Lee Lead", NAME],
          ["participant_added", "Lee Lead", null],
          ["case_started", "Lee Lead", null],
        ]);
        await expect(
          call("COUN", "sealed_care_case_log", [sealed, null, null]),
        ).resolves.toMatchObject(NOT_FOUND);
      }));

    it("reads the files fifty at a time, newest first", () =>
      tx(async () => {
        const sealed = await caseOf(db, id);
        await db.query("set local session_replication_role = replica");
        await db.query(
          `insert into private.sealed_care_files
             (file_id, tenant_id, case_id, file_name, content_type, byte_size, added_by, added_by_name_snapshot, added_at)
           select gen_random_uuid(), $1, $2, 'page ' || n, $3, 1, $4, 'Lee Lead', now() - make_interval(mins => n)
             from generate_series(1, 51) n`,
          [id.TA, sealed, PDF, id.LEAD],
        );
        await db.query("set local session_replication_role = origin");

        const page = async (before: unknown, last: unknown) => {
          const answer = await ok("COUN", "sealed_care_case_files", [
            sealed,
            before,
            last,
          ]);

          return {
            items: readRows(Array.isArray(answer.items) ? answer.items : []),
            more: answer.has_more,
          };
        };

        const first = await page(null, null);
        expect(first.items).toHaveLength(50);
        expect(first.items[0]).toMatchObject({ file_name: "page 1" });
        expect(first.more).toBe(true);
        const last = first.items.at(-1);
        await expect(page(last?.added_at, last?.id)).resolves.toMatchObject({
          items: [{ file_name: "page 51" }],
          more: false,
        });
      }));

    it("goes back only without files, and goes forward again", async () => {
      const back = migrationBody(`supabase/migrations/rollback_${FILES}`);

      const state = async () => {
        const { rows } = await db.query(
          `select to_regclass('private.sealed_care_files')::text as files,
                  (select count(*)::int from pg_proc where proname like '%sealed\\_care\\_%file%') as functions,
                  (select count(*)::int from private.file_kinds where kind = 'sealed_care_file') as kinds,
                  (select count(*)::int from pg_attribute where attrelid = 'private.sealed_care_log'::regclass and attname = 'file_id' and not attisdropped) as mark,
                  (select pg_get_functiondef('tenant_guard.sealed_care_case_log(uuid, uuid, timestamptz, uuid)'::regprocedure) like '%file_name%') as names_files,
                  (select pg_get_constraintdef(oid) like '%file_opened%' from pg_constraint where conname = 'sealed_care_log_action_check') as logs_files,
                  (select proowner::regrole::text from pg_proc where oid = 'tenant_guard.sealed_care_case_log(uuid, uuid, timestamptz, uuid)'::regprocedure) as log_owner`,
        );

        return readRow(rows[0]);
      };

      await tx(async () => {
        await startUpload(db, id, "LEAD");
        await expect(db.query(back)).rejects.toThrow(
          "Files of sealed cases exist: this migration cannot be rolled back",
        );
      });

      await db.query("begin");

      try {
        const forward = await state();
        expect(forward).toEqual({
          files: "private.sealed_care_files",
          functions: 10,
          kinds: 1,
          mark: 1,
          names_files: true,
          logs_files: true,
          log_owner: "tenant_guard",
        });
        await db.query(back);
        await expect(state()).resolves.toEqual({
          files: null,
          functions: 0,
          kinds: 0,
          mark: 0,
          names_files: false,
          logs_files: false,
          log_owner: "tenant_guard",
        });
        await db.query(migrationBody(`supabase/migrations/${FILES}`));
        await expect(state()).resolves.toEqual(forward);
      } finally {
        await db.query("rollback");
      }
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2899: a case file meets something else at the same moment (real stack)",
  { timeout: 60_000 },
  () => {
    const id = fixture();
    const db = new Client({ connectionString: ADMIN_URL });
    const other = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
      await other.connect();
      await insertFixture(db, id);
    });

    afterAll(async () => {
      const committed = {
        tenants: [id.TA, id.TB].map(readText),
        users: Object.keys(PEOPLE).map((person) => readText(id[person])),
      };

      try {
        await removeTenantsAndLogins(db, committed);

        const left = await leftovers(db, committed);
        const { orphans } = await foreignKeyOrphans(db);

        assert.deepEqual(left, {});
        assert.deepEqual(orphans, []);
      } finally {
        await db.end();
        await other.end();
      }
    });

    async function saved<T>(work: () => Promise<T>) {
      await db.query("begin");

      try {
        const answer = await work();
        await db.query("commit");

        return answer;
      } finally {
        await db.query("rollback");
      }
    }

    async function whileHeld(
      hold: () => Promise<object>,
      ask: () => Promise<Answer>,
    ) {
      await db.query("begin");
      await other.query("begin");

      try {
        const { rows } = await other.query("select pg_backend_pid() as pid");
        const pid = readInteger(readColumn(rows[0], "pid"));
        await hold();
        const asked = ask();
        await expect
          .poll(
            async () => {
              const blocked = await db.query(
                "select cardinality(pg_blocking_pids($1)) > 0 as blocked",
                [pid],
              );

              return readColumn(blocked.rows[0], "blocked");
            },
            { timeout: 20_000 },
          )
          .toBe(true);
        await db.query("commit");
        const answer = await asked;
        await other.query("commit");

        return answer;
      } finally {
        await db.query("rollback");
        await other.query("rollback");
      }
    }

    async function withoutWaiting(
      hold: () => Promise<object>,
      ask: () => Promise<Answer>,
    ) {
      await db.query("begin");
      await other.query("begin");

      try {
        await hold();
        await other.query("set local lock_timeout = '2s'");

        return await ask();
      } finally {
        await db.query("rollback");
        await other.query("rollback");
      }
    }

    const caseWithFile = () =>
      saved(async () => {
        const sealed = await caseOf(db, id, "PLAIN");

        return { sealed, file: await addTo(db, id, sealed) };
      });

    const emergency = () =>
      saved(() =>
        done(db, id, "SECOND", "start_sealed_care_emergency", [
          id.PLAIN,
          REASON,
        ]),
      );

    const writeEntry = (sealed: string) =>
      done(db, id, "LEAD", "add_sealed_care_entry", [sealed, "In use", null]);

    const place = (sealed: string, role: string | null) =>
      done(db, id, "LEAD", "set_sealed_care_participant", [
        sealed,
        id.SECOND,
        role,
      ]);

    async function openingsWhile(
      { sealed, file }: { sealed: string; file: string },
      hold: () => Promise<object>,
    ) {
      const answer = await whileHeld(hold, () =>
        run(other, id, "SECOND", "open_sealed_care_file", [file]),
      );

      expect(answer).toMatchObject({ code: null, r: { file_id: file } });
      const lines = await fileLines(db, sealed);

      return lines.filter(({ line }) => line !== "Lee Lead: file_added");
    }

    it("records one opening, as a participant, when emergency access became a place on the case while the file was opening", async () => {
      const kept = await caseWithFile();
      await emergency();

      await expect(
        openingsWhile(kept, () => place(kept.sealed, "carer")),
      ).resolves.toEqual([
        {
          line: "Sol Second: file_opened",
          file_id: kept.file,
          emergency_id: null,
        },
      ]);
    });

    it("records one opening, under emergency access, when the place on the case ended while the file was opening", async () => {
      const kept = await caseWithFile();
      const use = await emergency();
      await saved(() => place(kept.sealed, "carer"));

      await expect(
        openingsWhile(kept, () => place(kept.sealed, null)),
      ).resolves.toEqual([
        {
          line: "Sol Second: file_opened_in_emergency",
          file_id: kept.file,
          emergency_id: use.id,
        },
      ]);
    });

    it("records one opening, under the emergency access that is left, when another one ended while the file was opening", async () => {
      const kept = await caseWithFile();
      const left = await emergency();
      const ended = await emergency();

      await expect(
        openingsWhile(kept, async () => {
          await writeEntry(kept.sealed);

          return await done(db, id, "SECOND", "end_sealed_care_emergency", [
            ended.id,
          ]);
        }),
      ).resolves.toEqual([
        {
          line: "Sol Second: file_opened_in_emergency",
          file_id: kept.file,
          emergency_id: left.id,
        },
      ]);
    });

    it("does not open a file to a person who was removed while it was opening", async () => {
      const { sealed, file } = await caseWithFile();

      const answer = await whileHeld(
        () =>
          done(db, id, "LEAD", "set_sealed_care_participant", [
            sealed,
            id.COUN,
            null,
          ]),
        () => run(other, id, "COUN", "open_sealed_care_file", [file]),
      );

      expect(answer).toMatchObject(NOT_FOUND);
      await expect(fileLines(db, sealed)).resolves.toHaveLength(1);
    });

    it("does not open a file when emergency access ended while it was opening", async () => {
      const { sealed, file } = await caseWithFile();
      const use = await emergency();

      const answer = await whileHeld(
        async () => {
          await writeEntry(sealed);
          await db.query(
            "update private.sealed_care_emergencies set ended_at = clock_timestamp() where user_id = $1 and id <> $2 and ended_at is null",
            [id.SECOND, use.id],
          );

          return await done(db, id, "SECOND", "end_sealed_care_emergency", [
            use.id,
          ]);
        },
        () => run(other, id, "SECOND", "open_sealed_care_file", [file]),
      );

      expect(answer).toMatchObject(NOT_FOUND);
      await expect(fileLines(db, sealed)).resolves.toHaveLength(1);
    });

    it("does not open a file when emergency access ended while the opening was being recorded", async () => {
      const { sealed, file } = await caseWithFile();
      const use = await emergency();

      const answer = await whileHeld(
        async () => {
          await db.query(
            "select 1 from private.sealed_care_files where file_id = $1 for update",
            [file],
          );

          return await done(db, id, "SECOND", "end_sealed_care_emergency", [
            use.id,
          ]);
        },
        () => run(other, id, "SECOND", "open_sealed_care_file", [file]),
      );

      expect(answer).toMatchObject(NOT_FOUND);
      await expect(fileLines(db, sealed)).resolves.toHaveLength(1);
    });

    it("tells somebody outside the case at once that there is no such file while the case is in use", async () => {
      const { sealed, file } = await caseWithFile();

      await expect(
        withoutWaiting(
          () => writeEntry(sealed),
          () => run(other, id, "OUT", "open_sealed_care_file", [file]),
        ),
      ).resolves.toMatchObject(NOT_FOUND);
    });

    it("opens a file for two people on the case at the same moment", async () => {
      const { file } = await caseWithFile();

      await expect(
        withoutWaiting(
          () => done(db, id, "LEAD", "open_sealed_care_file", [file]),
          () => run(other, id, "COUN", "open_sealed_care_file", [file]),
        ),
      ).resolves.toMatchObject({ code: null, r: { file_id: file } });
    });

    it("adds one file when the same request arrives twice at the same moment", async () => {
      const { sealed, args } = await saved(async () => {
        const started = await caseOf(db, id, "PLAIN");
        const upload = await uploaded(db, id, "LEAD");

        return { sealed: started, args: [started, upload, NAME] };
      });

      const second = await whileHeld(
        () => done(db, id, "LEAD", "add_sealed_care_file", args),
        () => run(other, id, "LEAD", "add_sealed_care_file", args),
      );

      expect(second).toMatchObject({ code: null, r: { file_id: args[1] } });
      await expect(fileLines(db, sealed)).resolves.toHaveLength(1);
    });

    it("adds no file to a case that was closed while the file was being added", async () => {
      const { sealed, upload } = await saved(async () => ({
        sealed: await caseOf(db, id, "PLAIN"),
        upload: await uploaded(db, id, "COUN"),
      }));

      const answer = await whileHeld(
        () =>
          done(db, id, "LEAD", "set_sealed_care_case_closed", [sealed, true]),
        () =>
          run(other, id, "COUN", "add_sealed_care_file", [
            sealed,
            upload,
            NAME,
          ]),
      );

      expect(answer).toMatchObject({ hint: "SEALED_CARE_CLOSED" });
      await expect(fileLines(db, sealed)).resolves.toEqual([]);
    });
  },
);
