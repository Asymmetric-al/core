import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  caller,
  eveOrg,
  inTx,
} from "../issue-2681/eve-human-commands-harness";
import type { Answer, Caller } from "../issue-2681/eve-human-commands-harness";
import {
  donorMoves,
  afterDonorMoves,
  migrationBody,
} from "../issue-2674/harness";
import { MIG } from "../issue-2678/harness";
import { fewestBlocks } from "../shared/steady-blocks";
import {
  readColumn,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const SAVE =
  "SELECT public.create_crm_note($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, NULL) AS r";

const RECORD =
  "SELECT id, type, title, description, amount, date, created_at FROM public.staff_donor_activities($1::uuid, $2)";

const LIST =
  "SELECT public.crm_notes_page($1::uuid, $2, 'createdAt', true, 0, 100) AS r";

const AUTHORS = "SELECT profile_id, name FROM authz.crm_note_author_names()";

const AUTHOR_MIGRATION = "20270357366584_al2671_note_author_on_record.sql";

const buffers = z.object({
  "Shared Hit Blocks": z.number(),
  "Shared Read Blocks": z.number(),
});

type Staff = Caller & { assignment: string };

type Row = ReturnType<typeof readRows>[number];

type NoteInput = {
  body: string;
  title?: string;
  visibility?: "standard" | "restricted";
  linkedId?: string | null;
  linkedType?: string | null;
  label?: string | null;
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the person-record notes database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-206: a note written on a person's CRM record is shown on that record, and the notes list names its person and its author (real stack, every test rolled back)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function insertedId(sql: string, params: unknown[]) {
      return readRowId((await db.query(sql, params)).rows[0]);
    }

    const party = (tenant: string, name: string) =>
      insertedId(
        "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, $2) RETURNING id",
        [tenant, name],
      );

    async function person(tenant: string, name: string) {
      return await insertedId(
        "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, $3) RETURNING id",
        [tenant, await party(tenant, name || "Unnamed"), name],
      );
    }

    async function named(
      who: Staff,
      names: {
        display?: string | null;
        full?: string | null;
        first?: string | null;
        last?: string | null;
      },
    ) {
      await db.query(
        "UPDATE public.profiles SET display_name = $2, full_name = $3, first_name = $4, last_name = $5 WHERE id = $1",
        [
          who.user,
          names.display ?? null,
          names.full ?? null,
          names.first ?? null,
          names.last ?? null,
        ],
      );

      return who;
    }

    async function ownRecord(
      who: Staff,
      level: string,
      alias: string | null,
      recordName: string,
    ) {
      const id = await party(who.tenant, recordName);
      await db.query(
        "INSERT INTO private.party_restricted (party_id, tenant_id, legal_name) VALUES ($1, $2, $3)",
        [id, who.tenant, `Legal ${recordName}`],
      );
      await db.query("SET LOCAL session_replication_role = 'replica'");
      await db.query(
        "UPDATE public.parties SET security_level = $2, security_level_source = 'manual', public_alias = $3 WHERE id = $1",
        [id, level, alias],
      );
      await db.query("SET LOCAL session_replication_role = 'origin'");
      await db.query(
        "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'invitation')",
        [who.tenant, who.user, id],
      );
    }

    async function world() {
      const A = await eveOrg(db, "Notes A");
      const B = await eveOrg(db, "Notes B");

      return {
        A,
        B,
        admin: await named(await caller(db, A, "admin"), {
          display: "Adaeze Okonkwo",
        }),
        staff: await named(await caller(db, A, "staff"), {
          display: "Fina Ledger",
        }),
        donor: await caller(db, A, "donor"),
        worker: await caller(db, A, "missionary"),
        adminB: await named(await caller(db, B, "admin"), {
          display: "Bram Visser",
        }),
        iris: await person(A, "Íris Åkesson"),
        tomas: await person(A, "Tomás Núñez"),
        other: await person(B, "Otto Brandt"),
      };
    }

    async function accepted(answer: Promise<Answer>) {
      const { ok, message, rows } = await answer;
      expect(ok, message ?? "").toBe(true);

      return rows;
    }

    async function save(who: Staff, input: NoteInput) {
      const rows = await accepted(
        asCaller(db, who, SAVE, [
          who.tenant,
          randomUUID(),
          input.title ?? "Call",
          input.body,
          input.visibility ?? "standard",
          input.linkedId ?? null,
          input.linkedType === undefined ? "donor_profile" : input.linkedType,
          input.label ?? null,
        ]),
      );

      return readRowId(readColumn(rows[0], "r", "note"));
    }

    async function writtenAt(note: string, minutesAgo: number) {
      await db.query(
        "UPDATE public.crm_notes SET created_at = now() - make_interval(mins => $2), updated_at = now() - make_interval(mins => $2) WHERE id = $1",
        [note, minutesAgo],
      );
    }

    function recordRequest(
      who: Staff,
      donor: string,
      limit: number,
      notes: string | null = "1",
    ) {
      return asCaller(
        db,
        who,
        RECORD,
        [donor, limit],
        notes === null
          ? null
          : {
              "x-asym-tenant": who.tenant,
              "x-asym-assignment": who.assignment,
              "x-asym-crm-notes": notes,
            },
      );
    }

    async function onRecord(who: Staff, donor: string, limit = 50) {
      return readRows(await accepted(recordRequest(who, donor, limit)));
    }

    async function listed(who: Caller, tenant: string, search?: string) {
      const rows = await accepted(
        asCaller(db, who, LIST, [tenant, search ?? null]),
      );

      const page = readRow(readColumn(rows[0], "r"));
      const pageRows: unknown = page.rows;

      if (!Array.isArray(pageRows)) {
        throw new TypeError("Expected the rows of a notes page");
      }

      return {
        total: readInteger(page.totalCount),
        rows: readRows(pageRows),
      };
    }

    const idsOf = (rows: Row[]) => rows.map((row) => readRowId(row)).toSorted();

    const plain = (id: string) => id.replaceAll("-", "").toLowerCase();

    const linkedTo = (rows: Row[], donor: string) =>
      rows.filter(
        (row) =>
          row.linked_record_id !== null &&
          plain(readText(row.linked_record_id).replaceAll(/[{}]/g, "")) ===
            plain(donor) &&
          row.linked_record_type !== "missionary_profile",
      );

    const notesOn = (rows: Row[]) => rows.filter((row) => row.title === null);

    const noteContent = (row: Row) =>
      z
        .object({ title: z.string(), body: z.string(), author: z.string() })
        .parse(JSON.parse(readText(row.description)));

    it("returns only donor activities within the limit unless x-asym-crm-notes is exactly 1, even for a tenant admin", () =>
      inTx(db, async () => {
        const { A, admin, staff, adminB, iris } = await world();

        const letter = (minutesAgo: number) =>
          insertedId(
            "INSERT INTO public.donor_activities (tenant_id, donor_id, type, title, date) VALUES ($1, $2, 'note', 'Letter sent', now() - make_interval(mins => $3)) RETURNING id",
            [A, iris, minutesAgo],
          );

        const older = await letter(40);
        const newer = await letter(20);
        const open = await save(staff, { body: "Open", linkedId: iris });

        const restricted = await save(admin, {
          body: "Closed",
          visibility: "restricted",
          linkedId: iris,
        });

        await writtenAt(open, 30);
        await writtenAt(restricted, 10);

        for (const header of [null, "true", "01"]) {
          for (const who of [admin, staff]) {
            const rows = await accepted(recordRequest(who, iris, 50, header));

            expect(rows.map((row) => [row.id, row.type])).toEqual([
              [newer, "note"],
              [older, "note"],
            ]);

            const first = await accepted(recordRequest(who, iris, 1, header));
            expect(idsOf(first)).toEqual([newer]);
          }

          await expect(
            accepted(recordRequest(adminB, iris, 50, header)),
          ).resolves.toEqual([]);
        }

        expect(
          (await onRecord(admin, iris, 3)).map((row) => [row.id, row.type]),
        ).toEqual([
          [restricted, "crm_note_restricted"],
          [newer, "note"],
          [open, "crm_note"],
        ]);
        expect((await onRecord(staff, iris, 2)).map((row) => row.id)).toEqual([
          newer,
          open,
        ]);
        await expect(onRecord(adminB, iris)).resolves.toEqual([]);
      }));

    it("keeps the 50 activities and the next row intact for older callers, including after an app rollback", () =>
      inTx(db, async () => {
        const { A, admin, iris } = await world();
        await db.query(
          `INSERT INTO public.donor_activities (tenant_id, donor_id, type, title, date)
           SELECT $1, $2, 'note', 'Letter ' || i, now() - make_interval(mins => i)
           FROM generate_series(1, 52) AS i`,
          [A, iris],
        );
        const titles = Array.from({ length: 51 }, (_, i) => `Letter ${i + 1}`);
        const earlier = () => accepted(recordRequest(admin, iris, 51, null));
        const before = await earlier();
        expect(before.map((row) => row.title)).toEqual(titles);

        const note = await save(admin, {
          body: "Restricted",
          linkedId: iris,
          visibility: "restricted",
        });

        const current = await onRecord(admin, iris, 51);
        expect(current[0]).toMatchObject({
          id: note,
          type: "crm_note_restricted",
        });
        expect(current.slice(1)).toEqual(before.slice(0, 50));
        await expect(earlier()).resolves.toEqual(before);
      }));

    it("uses the displayed time before limiting a mixed timeline and keeps the legacy undated window intact", () =>
      inTx(db, async () => {
        const { A, staff, iris } = await world();

        await db.query(
          `INSERT INTO public.donor_activities (tenant_id, donor_id, type, title, date, created_at)
           SELECT $1, $2, 'call', 'Call ' || i, NULL, now() - make_interval(mins => i)
             FROM generate_series(1, 51) AS i`,
          [A, iris],
        );

        const missing = await insertedId(
          "INSERT INTO public.donor_activities (tenant_id, donor_id, type, title, date, created_at) VALUES ($1, $2, 'call', 'No time', NULL, NULL) RETURNING id",
          [A, iris],
        );

        const dated = await insertedId(
          "INSERT INTO public.donor_activities (tenant_id, donor_id, type, title, date, created_at) VALUES ($1, $2, 'call', 'Backdated', now() - interval '1 day', now()) RETURNING id",
          [A, iris],
        );

        const previous = await accepted(recordRequest(staff, iris, 51, null));

        const saved = await save(staff, {
          body: "Today's visit",
          linkedId: iris,
        });

        const first = await onRecord(staff, iris, 51);

        expect(first[0]?.id).toBe(saved);
        expect(first.slice(1).map((row) => row.title)).toEqual(
          Array.from({ length: 50 }, (_, i) => `Call ${i + 1}`),
        );
        expect(first[1]?.date).toEqual(first[1]?.created_at);

        const all = await onRecord(staff, iris, 100);

        expect(all.slice(-2).map((row) => row.id)).toEqual([dated, missing]);
        expect(all.at(-1)?.date).toEqual(new Date(0));
        expect(previous).toHaveLength(51);
        expect(previous.every((row) => row.date === null)).toBe(true);
        await expect(
          accepted(recordRequest(staff, iris, 51, null)),
        ).resolves.toEqual(previous);
      }));

    it("uses the ID to break time ties, then puts a note before an activity with the very same ID", () =>
      inTx(db, async () => {
        const { A, staff, iris } = await world();
        const note = await save(staff, { body: "Today", linkedId: iris });

        await db.query(
          `INSERT INTO public.donor_activities (id, tenant_id, donor_id, type, title, date)
           SELECT id, $1, $2, 'call', 'Called', now()
             FROM unnest($3::uuid[]) AS activity(id)`,
          [
            A,
            iris,
            [
              "ffffffff-ffff-ffff-ffff-ffffffffffff",
              note,
              "00000000-0000-0000-0000-000000000001",
            ],
          ],
        );

        const first = await onRecord(staff, iris, 2);

        expect(first.map((row) => [row.id, row.type])).toEqual([
          ["00000000-0000-0000-0000-000000000001", "call"],
          [note, "crm_note"],
        ]);
      }));

    it("shows a saved note on the person's record with its words and its time, newest first among the person's other activity", () =>
      inTx(db, async () => {
        const { A, staff, iris } = await world();

        const call = await save(staff, {
          body: "Called Íris about the façade appeal, 100% keen",
          title: "Donor care note: Íris Åkesson",
          linkedId: iris,
        });

        const visit = await save(staff, { body: "Visited", linkedId: iris });
        await writtenAt(call, 30);
        await writtenAt(visit, 10);

        const letter = await insertedId(
          "INSERT INTO public.donor_activities (tenant_id, donor_id, type, title, description, date) VALUES ($1, $2, 'note', 'Letter sent', 'Year-end letter', now() - interval '20 minutes') RETURNING id",
          [A, iris],
        );

        const rows = await onRecord(staff, iris);

        expect(rows.map((row) => [row.id, row.type])).toEqual([
          [visit, "crm_note"],
          [letter, "note"],
          [call, "crm_note"],
        ]);
        expect(rows[2]).toMatchObject({
          id: call,
          type: "crm_note",
          title: null,
          amount: null,
        });
        expect(noteContent(readRow(rows[2]))).toEqual({
          title: "Donor care note: Íris Åkesson",
          body: "Called Íris about the façade appeal, 100% keen",
          author: "Fina Ledger",
        });
        expect(rows[2]?.date).toEqual(rows[2]?.created_at);
        expect((await onRecord(staff, iris, 2)).map((row) => row.id)).toEqual([
          visit,
          letter,
        ]);
      }));

    it("shows on the record every note stored with the person's link, however the ID is spelled, and none of another person's or of a worker's", () =>
      inTx(db, async () => {
        const { A, staff, iris, tomas } = await world();

        const stored: string[] = [];

        for (const [linkedId, linkedType] of [
          [iris, "donor_profile"],
          [iris, "organization"],
          [iris, null],
          [iris.toUpperCase(), "donor_profile"],
          [`{${iris}}`, "donor_profile"],
          [iris.replaceAll("-", ""), "donor_profile"],
        ] as const) {
          stored.push(
            await insertedId(
              "INSERT INTO public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type) VALUES ($1, 'Stored', 'Stored before', 'standard', $2, $3) RETURNING id",
              [A, linkedId, linkedType],
            ),
          );
        }

        await save(staff, { body: "About Tomás", linkedId: tomas });
        await save(staff, { body: "About nobody", linkedType: null });
        await db.query(
          "INSERT INTO public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type) VALUES ($1, 'Worker', 'Typed as a worker', 'standard', $2, 'missionary_profile')",
          [A, iris],
        );

        const odd = await insertedId(
          "INSERT INTO public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type) VALUES ($1, 'Odd', 'Not an ID', 'standard', $2, 'donor_profile') RETURNING id",
          [A, `-${iris}`],
        );

        expect(idsOf(notesOn(await onRecord(staff, iris)))).toEqual(
          stored.toSorted(),
        );
        expect(
          (await listed(staff, A)).rows.find((row) => row.id === odd),
        ).toMatchObject({ linked_record_label: null });
      }));

    it("shows a person's notes on the record to exactly the readers the notes list shows them to", () =>
      inTx(db, async () => {
        const { A, B, admin, staff, donor, worker, adminB, iris, other } =
          await world();

        const standard = await save(staff, { body: "Open", linkedId: iris });

        const restricted = await save(admin, {
          body: "Closed",
          visibility: "restricted",
          linkedId: iris,
        });

        const theirs = await save(adminB, { body: "Theirs", linkedId: other });

        const expected: [Staff, string, string, string[]][] = [
          [admin, A, iris, [standard, restricted]],
          [staff, A, iris, [standard]],
          [adminB, B, other, [theirs]],
          [adminB, B, iris, []],
          [admin, A, other, []],
        ];

        for (const [who, tenant, donorId, notes] of expected) {
          const record = notesOn(await onRecord(who, donorId));
          const list = linkedTo((await listed(who, tenant)).rows, donorId);

          expect(idsOf(record)).toEqual(notes.toSorted());
          expect(idsOf(record)).toEqual(idsOf(list));
        }

        expect(
          notesOn(await onRecord(admin, iris)).map((row) => [row.id, row.type]),
        ).toEqual(
          expect.arrayContaining([
            [standard, "crm_note"],
            [restricted, "crm_note_restricted"],
          ]),
        );

        for (const who of [donor, worker]) {
          await expect(recordRequest(who, iris, 50)).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
          await expect(listed(who, A)).resolves.toEqual({ total: 0, rows: [] });
        }
      }));

    it("gives a restricted note on the record to an administrator of its organization under its own type, and to no other reader under any type", () =>
      inTx(db, async () => {
        const { admin, staff, donor, worker, adminB, iris } = await world();

        const restricted = await save(admin, {
          body: "Zanzibar bequest",
          title: "Sealed matter",
          visibility: "restricted",
          linkedId: iris,
        });

        const open = await save(staff, { body: "Open", linkedId: iris });
        await writtenAt(restricted, 10);
        await writtenAt(open, 20);

        expect(
          (await onRecord(admin, iris)).map((row) => [
            row.id,
            row.type,
            row.title,
            noteContent(row),
          ]),
        ).toEqual([
          [
            restricted,
            "crm_note_restricted",
            null,
            {
              title: "Sealed matter",
              body: "Zanzibar bequest",
              author: "Adaeze Okonkwo",
            },
          ],
          [
            open,
            "crm_note",
            null,
            { title: "Call", body: "Open", author: "Fina Ledger" },
          ],
        ]);

        for (const [who, theirs] of [
          [staff, [open]],
          [adminB, []],
        ] as const) {
          const rows = await onRecord(who, iris);
          const answered = JSON.stringify(rows);

          expect(rows.map((row) => row.id)).toEqual(theirs);
          expect(answered).not.toContain(restricted);
          expect(answered).not.toContain("Sealed matter");
          expect(answered).not.toContain("Zanzibar bequest");
          expect(answered).not.toContain("Adaeze");
        }

        for (const who of [donor, worker]) {
          await expect(
            asCaller(db, who, RECORD, [iris, 50]),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }

        expect(
          readText(
            readColumn(
              (
                await db.query(
                  "SELECT pg_catalog.pg_get_function_result('public.staff_donor_activities(uuid, integer)'::regprocedure) AS answer",
                )
              ).rows[0],
              "answer",
            ),
          ),
        ).toBe(
          "TABLE(id uuid, type text, title text, description text, amount bigint, date timestamp with time zone, created_at timestamp with time zone)",
        );
      }));

    it("names and links the person of a note saved without a label, in the list and in its search, and keeps a label that was stored", () =>
      inTx(db, async () => {
        const { A, B, staff, adminB, iris, tomas, other } = await world();

        const unlabelled = await save(staff, { body: "One", linkedId: iris });

        const spelled = await save(staff, {
          body: "Two",
          linkedId: `{${tomas.toUpperCase()}}`,
        });

        const labelled = await save(staff, {
          body: "Three",
          linkedId: iris,
          label: "The Åkesson household",
        });

        const unlinked = await save(staff, { body: "Four", linkedType: null });

        const nameless = await save(staff, {
          body: "Five",
          linkedId: await person(A, ""),
        });

        await save(adminB, { body: "Six", linkedId: other });

        const page = await listed(staff, A);

        const labels = new Map(
          page.rows.map((row) => [readRowId(row), row.linked_record_label]),
        );

        expect(page.total).toBe(5);
        expect(labels.get(unlabelled)).toBe("Íris Åkesson");
        expect(labels.get(spelled)).toBe("Tomás Núñez");
        expect(labels.get(labelled)).toBe("The Åkesson household");
        expect(labels.get(unlinked)).toBeNull();
        expect(labels.get(nameless)).toBeNull();
        expect(idsOf((await listed(staff, A, "íris åk")).rows)).toEqual([
          unlabelled,
        ]);
        expect(idsOf((await listed(staff, A, "IRIS AKESSON")).rows)).toEqual([
          unlabelled,
        ]);
        expect(idsOf((await listed(staff, A, "tomas nunez")).rows)).toEqual([
          spelled,
        ]);
        expect(idsOf((await listed(staff, A, "household")).rows)).toEqual([
          labelled,
        ]);
        expect((await listed(staff, A, "otto")).total).toBe(0);
        expect(JSON.stringify(await listed(adminB, B))).not.toContain("kesson");
      }));

    it("returns a route-ready ID and type for a readable person while retaining any stored label", () =>
      inTx(db, async () => {
        const { A, staff, iris, other } = await world();
        const braced = `{${iris.toUpperCase()}}`;
        const compact = iris.replaceAll("-", "");

        const linked = (
          linkedId: string,
          linkedType: string | null,
          label: string | null = null,
        ) => save(staff, { body: "Called", linkedId, linkedType, label });

        const donor = await linked(braced, "donor_profile");
        const org = await linked(compact, "organization");
        const missing = await linked(iris, null);
        const labelled = await linked(braced, null, "Stored");

        const stored = (id: string, type: string | null) =>
          insertedId(
            "INSERT INTO public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type) VALUES ($1, 'Visit', 'Called', 'standard', $2, $3) RETURNING id",
            [A, id, type],
          );

        const worker = await stored(compact, "missionary_profile");
        const unknown = await stored(braced, "other");
        const malformed = await stored("not-an-id", null);
        const foreign = await stored(other, null);
        const nameless = await stored(await person(A, ""), null);

        for (const term of [undefined, "iris akesson"]) {
          const { rows } = await listed(staff, A, term);

          for (const [id, type] of [
            [donor, "donor_profile"],
            [org, "organization"],
            [missing, "donor_profile"],
          ]) {
            expect(rows.find((row) => row.id === id)).toMatchObject({
              linked_record_id: iris,
              linked_record_type: type,
              linked_record_label: "Íris Åkesson",
            });
          }
        }

        const { rows } = await listed(staff, A);
        expect(rows.find((row) => row.id === labelled)).toMatchObject({
          linked_record_id: iris,
          linked_record_type: "donor_profile",
          linked_record_label: "Stored",
        });
        expect(idsOf((await listed(staff, A, "Stored")).rows)).toEqual([
          labelled,
        ]);
        expect(
          idsOf((await listed(staff, A, "iris akesson")).rows),
        ).not.toContain(labelled);
        expect(rows.find((row) => row.id === worker)).toMatchObject({
          linked_record_id: compact,
          linked_record_type: "missionary_profile",
          linked_record_label: null,
        });
        expect(rows.find((row) => row.id === unknown)).toMatchObject({
          linked_record_id: braced,
          linked_record_type: "other",
          linked_record_label: null,
        });

        for (const id of [foreign, nameless, malformed]) {
          expect(rows.find((row) => row.id === id)).toMatchObject({
            linked_record_type: null,
            linked_record_label: null,
          });
        }

        const saved = await db.query(
          "SELECT linked_record_id, linked_record_type FROM public.crm_notes WHERE id = $1",
          [labelled],
        );

        expect(saved.rows).toEqual([
          { linked_record_id: braced, linked_record_type: null },
        ]);
      }));

    it("keeps untyped worker links as text even if a donor shares the worker's ID", () =>
      inTx(db, async () => {
        const { A, staff, iris } = await world();

        await db.query(
          "INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) VALUES ($1, $1, 'Links', 'US', 'usd', 'Links')",
          [A],
        );

        const worker = (id: string) =>
          party(A, "Worker").then((partyId) =>
            insertedId(
              "INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $3, $2) RETURNING id",
              [id, A, partyId],
            ),
          );

        const onlyWorker = await worker(randomUUID());
        await worker(iris);

        const linked = (linkedId: string, label?: string) =>
          save(staff, { body: "Called", linkedId, linkedType: null, label });

        const untyped = await linked(iris);
        const ambiguous = await linked(iris, "Saved name");
        const workerOnly = await linked(onlyWorker, "Saved name");
        const explicit = await save(staff, { body: "Visit", linkedId: iris });
        const { rows } = await listed(staff, A);

        for (const id of [ambiguous, workerOnly]) {
          expect(rows.find((row) => row.id === id)).toMatchObject({
            linked_record_label: "Saved name",
            linked_record_type: null,
          });
        }

        expect(rows.find((row) => row.id === untyped)).toMatchObject({
          linked_record_label: null,
          linked_record_type: null,
        });
        expect(idsOf((await listed(staff, A, "iris akesson")).rows)).toEqual([
          explicit,
        ]);
        expect(idsOf(notesOn(await onRecord(staff, iris)))).toEqual([explicit]);
      }));

    it("does not name a note typed as a worker's by the person whose ID it carries, in the list or in its search", () =>
      inTx(db, async () => {
        const { A, staff, iris } = await world();

        const persons = await save(staff, {
          body: "A person's",
          linkedId: iris,
        });

        const workers = await insertedId(
          "INSERT INTO public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type) VALUES ($1, 'Worker', 'Typed as a worker', 'standard', $2, 'missionary_profile') RETURNING id",
          [A, iris],
        );

        const page = await listed(staff, A);

        const labels = new Map(
          page.rows.map((row) => [readRowId(row), row.linked_record_label]),
        );

        expect(page.total).toBe(2);
        expect(labels.get(persons)).toBe("Íris Åkesson");
        expect(labels.get(workers)).toBeNull();
        expect(idsOf((await listed(staff, A, "iris akesson")).rows)).toEqual([
          persons,
        ]);
      }));

    it("reads the organization's people for the rows of a page and once for a search, not once for every note", () =>
      inTx(db, async () => {
        const { A, staff } = await world();

        await db.query(
          `WITH added AS (
             INSERT INTO public.parties (tenant_id, display_name)
             SELECT $1, 'Guest ' || n FROM generate_series(1, 2000) AS n
             RETURNING id, display_name
           )
           INSERT INTO public.donors (tenant_id, party_id, name)
           SELECT $1, id, display_name FROM added`,
          [A],
        );

        const zoe = await person(A, "Zoë Lindqvist");

        const notes = (count: number) =>
          db.query(
            `INSERT INTO public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type)
             SELECT $1, 'Visit ' || n, 'Visited at home', 'standard', $2, 'donor_profile'
               FROM generate_series(1, $3::int) AS n`,
            [A, zoe, count],
          );

        const pages = async (rows: number, search?: string) => {
          const explained = await accepted(
            asCaller(
              db,
              staff,
              "EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) SELECT public.crm_notes_page($1::uuid, $2, 'createdAt', true, 0, $3)",
              [A, search ?? null, rows],
            ),
          );

          const [plan] = z
            .array(z.object({ Plan: buffers }))
            .parse(readRow(explained[0])["QUERY PLAN"]);

          return (
            (plan?.Plan["Shared Hit Blocks"] ?? Number.NaN) +
            (plan?.Plan["Shared Read Blocks"] ?? Number.NaN)
          );
        };

        await notes(200);
        await db.query("ANALYZE public.donors, public.crm_notes");

        const one = await fewestBlocks(() => pages(1));
        const full = await fewestBlocks(() => pages(100));
        const few = await fewestBlocks(() => pages(100, "zoe lindqvist"));
        await notes(400);
        const many = await fewestBlocks(() => pages(100, "zoe lindqvist"));

        expect((full - one) / 99).toBeLessThan(10);
        expect((many - few) / 400).toBeLessThan(2);
        expect((await listed(staff, A, "zoe lindqvist")).total).toBe(600);
      }));

    it("names the member of staff who wrote each note, in the list and in its search, and keeps 'Mission Control' for a note with no author", () =>
      inTx(db, async () => {
        const { A, B, admin, staff, adminB, iris, other } = await world();

        const full = await named(await caller(db, A, "staff"), {
          full: "Gwen Full",
        });

        const parts = await named(await caller(db, A, "staff"), {
          first: "Hal",
          last: "Parts",
        });

        const unnamed = await named(await caller(db, A, "staff"), {});

        const byStaff = await save(staff, { body: "One", linkedId: iris });
        const byAdmin = await save(admin, { body: "Two", linkedId: iris });
        const byFull = await save(full, { body: "Three", linkedId: iris });
        const byParts = await save(parts, { body: "Four", linkedId: iris });
        const byUnnamed = await save(unnamed, { body: "Five", linkedId: iris });

        const authorless = await insertedId(
          "INSERT INTO public.crm_notes (tenant_id, title, body, visibility) VALUES ($1, 'System', 'Six', 'standard') RETURNING id",
          [A],
        );

        const typed = await insertedId(
          "INSERT INTO public.crm_notes (tenant_id, title, body, visibility, author_name) VALUES ($1, 'Imported', 'Seven', 'standard', 'Legacy Importer') RETURNING id",
          [A],
        );

        await save(adminB, { body: "Eight", linkedId: other });

        await db.query(
          "UPDATE public.crm_notes SET author_name = 'Mission Control' WHERE author_profile_id IS NOT NULL",
        );

        for (const who of [staff, admin]) {
          const page = await listed(who, A);

          const authors = new Map(
            page.rows.map((row) => [readRowId(row), row.author_name]),
          );

          expect(Object.fromEntries(authors)).toEqual({
            [byStaff]: "Fina Ledger",
            [byAdmin]: "Adaeze Okonkwo",
            [byFull]: "Gwen Full",
            [byParts]: "Hal Parts",
            [byUnnamed]: "Name not set",
            [authorless]: "Mission Control",
            [typed]: "Legacy Importer",
          });
        }

        expect(idsOf((await listed(staff, A, "fina")).rows)).toEqual([byStaff]);
        expect(idsOf((await listed(staff, A, "HAL PARTS")).rows)).toEqual([
          byParts,
        ]);
        expect(idsOf((await listed(staff, A, "mission control")).rows)).toEqual(
          [authorless],
        );
        expect(idsOf((await listed(staff, A, "legacy imp")).rows)).toEqual([
          typed,
        ]);
        expect((await listed(staff, A, "bram")).total).toBe(0);
        expect(JSON.stringify(await listed(adminB, B))).toContain(
          "Bram Visser",
        );
        expect(JSON.stringify(await listed(adminB, B))).not.toContain("Fina");
      }));

    it("names an author whose own record is restricted or high risk by the public alias, or as withheld, to every reader, and never by the sign-in name", () =>
      inTx(db, async () => {
        const { A, B, admin, staff, adminB, iris } = await world();

        const aliased = await named(await caller(db, A, "staff"), {
          display: "Rosalind Verhoeven",
          full: "Rosalind Verhoeven",
          first: "Rosalind",
          last: "Verhoeven",
        });

        const bare = await named(await caller(db, A, "staff"), {
          display: "Casimir Dragomir",
          full: "Casimir Dragomir",
          first: "Casimir",
          last: "Dragomir",
        });

        const sensitive = await named(await caller(db, A, "staff"), {
          display: "Sunniva Halden",
        });

        const elsewhere = await named(await caller(db, A, "staff"), {
          display: "Ines Marchetti",
        });

        await ownRecord(aliased, "restricted", "Sister R", "Rosalind V");
        await ownRecord(bare, "high_risk", null, "Casimir D");
        await ownRecord(sensitive, "sensitive", "Sister S", "Sunniva H");
        await ownRecord(
          { ...elsewhere, tenant: B },
          "restricted",
          "Sister I",
          "Ines M",
        );

        const byAliased = await save(aliased, { body: "One", linkedId: iris });
        const byBare = await save(bare, { body: "Two", linkedId: iris });
        const byOpen = await save(sensitive, { body: "Three", linkedId: iris });
        const byAway = await save(elsewhere, { body: "Four", linkedId: iris });

        for (const who of [staff, admin, aliased, bare]) {
          const page = await listed(who, A);
          const text = JSON.stringify(page);

          expect(
            Object.fromEntries(
              page.rows.map((row) => [readRowId(row), row.author_name]),
            ),
          ).toEqual({
            [byAliased]: "Sister R",
            [byBare]: "Name withheld",
            [byOpen]: "Sunniva Halden",
            [byAway]: "Ines Marchetti",
          });

          for (const word of [
            "Rosalind",
            "Verhoeven",
            "Casimir",
            "Dragomir",
            "Legal",
          ]) {
            expect(text).not.toContain(word);
          }

          for (const term of ["rosalind", "verhoeven", "casimir", "dragomir"]) {
            expect((await listed(who, A, term)).total).toBe(0);
          }

          expect(idsOf((await listed(who, A, "sister r")).rows)).toEqual([
            byAliased,
          ]);
          expect(idsOf((await listed(who, A, "name withheld")).rows)).toEqual([
            byBare,
          ]);

          const authors = readRows(await accepted(asCaller(db, who, AUTHORS)));

          expect(
            Object.fromEntries(
              authors.map((row) => [
                readText(row.profile_id),
                readText(row.name),
              ]),
            ),
          ).toEqual({
            [aliased.user]: "Sister R",
            [bare.user]: "Name withheld",
            [sensitive.user]: "Sunniva Halden",
            [elsewhere.user]: "Ines Marchetti",
          });
        }

        await expect(listed(adminB, B)).resolves.toEqual({
          total: 0,
          rows: [],
        });
      }));

    const namesFor = async (who: Caller) =>
      Object.fromEntries(
        readRows(await accepted(asCaller(db, who, AUTHORS))).map((row) => [
          readText(row.profile_id),
          readText(row.name),
        ]),
      );

    it("names the author of a note on the person's record exactly as the notes list does: from the profile, by the public alias, as withheld, or as stored", () =>
      inTx(db, async () => {
        const { A, admin, staff, iris } = await world();

        const aliased = await named(await caller(db, A, "staff"), {
          display: "Rosalind Verhoeven",
        });

        const bare = await named(await caller(db, A, "staff"), {
          display: "Casimir Dragomir",
        });

        const unnamed = await named(await caller(db, A, "staff"), {});

        await ownRecord(aliased, "restricted", "Sister R", "Rosalind V");
        await ownRecord(bare, "high_risk", null, "Casimir D");

        const imported = (authorName: string) =>
          insertedId(
            "INSERT INTO public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type, author_name) VALUES ($1, 'Imported', 'Before', 'standard', $2, 'donor_profile', $3) RETURNING id",
            [A, iris, authorName],
          );

        const open = {
          [await save(staff, { body: "One", linkedId: iris })]: "Fina Ledger",
          [await save(aliased, { body: "Two", linkedId: iris })]: "Sister R",
          [await save(bare, { body: "Three", linkedId: iris })]:
            "Name withheld",
          [await save(unnamed, { body: "Four", linkedId: iris })]:
            "Name not set",
          [await imported("  ")]: "Mission Control",
          [await imported("Legacy Importer")]: "Legacy Importer",
        };

        const closed = await save(admin, {
          body: "Closed",
          visibility: "restricted",
          linkedId: iris,
        });

        for (const [who, expected] of [
          [staff, open],
          [aliased, open],
          [admin, { ...open, [closed]: "Adaeze Okonkwo" }],
        ] as const) {
          const rows = notesOn(await onRecord(who, iris));

          expect(
            Object.fromEntries(
              rows.map((row) => [readRowId(row), noteContent(row).author]),
            ),
          ).toEqual(expected);
          expect(
            Object.fromEntries(
              (await listed(who, A)).rows.map((row) => [
                readRowId(row),
                row.author_name,
              ]),
            ),
          ).toEqual(expected);
          expect(JSON.stringify(rows)).not.toMatch(
            /Rosalind|Verhoeven|Casimir|Dragomir|Legal/,
          );
        }
      }));

    it("reads the notes of the person it opens, and no more of them when other people of the organization get notes", () =>
      inTx(db, async () => {
        const { A, staff, admin, iris, tomas } = await world();

        const add = (donor: string, author: string, count: number) =>
          db.query(
            `INSERT INTO public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type, author_profile_id)
             SELECT $1, 'Visit ' || n, repeat('Visited at home. ', 20), 'standard', $2, 'donor_profile', $3
               FROM generate_series(1, $4::int) AS n`,
            [A, donor, author, count],
          );

        const blocks = async () => {
          const explained = await accepted(
            asCaller(
              db,
              staff,
              `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ${RECORD}`,
              [iris, 50],
              {
                "x-asym-tenant": staff.tenant,
                "x-asym-assignment": staff.assignment,
                "x-asym-crm-notes": "1",
              },
            ),
          );

          const [plan] = z
            .array(z.object({ Plan: buffers }))
            .parse(readRow(explained[0])["QUERY PLAN"]);

          return (
            (plan?.Plan["Shared Hit Blocks"] ?? Number.NaN) +
            (plan?.Plan["Shared Read Blocks"] ?? Number.NaN)
          );
        };

        await add(iris, staff.user, 20);
        await add(tomas, admin.user, 500);
        await db.query("ANALYZE public.crm_notes");
        const few = await fewestBlocks(blocks);

        await add(tomas, admin.user, 5000);
        await db.query("ANALYZE public.crm_notes");
        const many = await fewestBlocks(blocks);

        expect(many - few).toBeLessThan(20);
        expect(
          notesOn(await onRecord(staff, iris)).map(
            (row) => noteContent(row).author,
          ),
        ).toEqual(Array.from({ length: 20 }, () => "Fina Ledger"));
      }));

    it("takes the author off the record on a rollback, with the note, its order, the grants and the names of the notes list kept, and forward again gives the same functions", () =>
      inTx(db, async () => {
        const { A, admin, staff, donor, worker, adminB, iris, tomas } =
          await world();

        const aliased = await named(await caller(db, A, "staff"), {
          display: "Rosalind Verhoeven",
        });

        const bare = await named(await caller(db, A, "staff"), {
          display: "Casimir Dragomir",
        });

        await ownRecord(aliased, "restricted", "Sister R", "Rosalind V");
        await ownRecord(bare, "high_risk", null, "Casimir D");
        const note = await save(staff, { body: "One", linkedId: iris });
        await save(aliased, { body: "Two", linkedId: tomas });
        await save(bare, { body: "Three", linkedId: tomas });
        await save(admin, {
          body: "Closed",
          visibility: "restricted",
          linkedId: tomas,
        });

        const inForce = async () =>
          readRows(
            (
              await db.query(
                "SELECT p.oid::regprocedure::text AS name, pg_catalog.pg_get_functiondef(p.oid) AS text, pg_catalog.md5(p.prosrc) AS body, p.proowner::regrole::text AS owner, p.proacl::text AS grants FROM pg_catalog.pg_proc AS p WHERE p.oid = ANY (ARRAY[pg_catalog.to_regprocedure('authz.crm_note_author_names()'), pg_catalog.to_regprocedure('private.crm_note_author_names(uuid,uuid[])'), pg_catalog.to_regprocedure('public.staff_donor_activities(uuid,integer)')]::oid[]) ORDER BY 1",
              )
            ).rows,
          );

        const namesForAll = async () => {
          const names: Record<string, string>[] = [];

          for (const who of [admin, staff, donor, worker, adminB]) {
            names.push(await namesFor(who));
          }

          return names;
        };

        await db.query(afterDonorMoves.back);
        await db.query(donorMoves.back);
        await db.query("SET LOCAL search_path TO DEFAULT");
        const newest = await inForce();
        const names = await namesForAll();
        expect(names).toEqual([
          {
            [staff.user]: "Fina Ledger",
            [aliased.user]: "Sister R",
            [bare.user]: "Name withheld",
            [admin.user]: "Adaeze Okonkwo",
          },
          {
            [staff.user]: "Fina Ledger",
            [aliased.user]: "Sister R",
            [bare.user]: "Name withheld",
          },
          {},
          {},
          {},
        ]);

        await db.query(migrationBody(`${MIG}/rollback_${AUTHOR_MIGRATION}`));

        await expect(inForce()).resolves.toEqual([
          expect.objectContaining({
            name: "authz.crm_note_author_names()",
            body: "337fb392b84ce7d0f710570a2c5511eb",
            owner: "postgres",
            grants: "{postgres=X/postgres,authenticated=X/postgres}",
          }),
          expect.objectContaining({
            name: "staff_donor_activities(uuid,integer)",
            body: "d9891adbe484cd908962e7523c6ef531",
            owner: "postgres",
            grants: "{postgres=X/postgres,authenticated=X/postgres}",
          }),
        ]);
        await expect(namesForAll()).resolves.toEqual(names);

        const [row, ...others] = await onRecord(staff, iris);
        expect(others).toEqual([]);
        expect(row).toMatchObject({ id: note, type: "crm_note" });
        expect(JSON.parse(readText(row?.description))).toEqual({
          title: "Call",
          body: "One",
        });

        await db.query(migrationBody(`${MIG}/${AUTHOR_MIGRATION}`));
        await expect(inForce()).resolves.toEqual(newest);
      }));

    it("hides an author's ID and name from staff until the author writes a note they can read", () =>
      inTx(db, async () => {
        const { admin, staff, iris } = await world();
        await save(admin, {
          body: "Closed",
          visibility: "restricted",
          linkedId: iris,
        });

        const author = { [admin.user]: "Adaeze Okonkwo" };
        await expect(namesFor(admin)).resolves.toEqual(author);
        await expect(namesFor(staff)).resolves.toEqual({});

        await save(admin, { body: "Open", linkedId: iris });
        await expect(namesFor(staff)).resolves.toEqual(author);
      }));

    it("answers the names of note authors to the organization's own staff only, and not through the Data API", () =>
      inTx(db, async () => {
        const { staff, donor, worker, adminB, iris, other } = await world();

        await save(staff, { body: "One", linkedId: iris });
        await save(adminB, { body: "Two", linkedId: other });

        await expect(namesFor(staff)).resolves.toEqual({
          [staff.user]: "Fina Ledger",
        });
        await expect(namesFor(adminB)).resolves.toEqual({
          [adminB.user]: "Bram Visser",
        });

        for (const who of [donor, worker]) {
          await expect(namesFor(who)).resolves.toEqual({});
        }

        for (const role of ["anon", "service_role"]) {
          await db.query("SAVEPOINT authors_grant");
          await db.query(`SET LOCAL ROLE ${role}`);
          await expect(db.query(AUTHORS)).rejects.toMatchObject({
            code: "42501",
          });
          await db.query("ROLLBACK TO SAVEPOINT authors_grant");
        }

        expect(
          readRows(
            (
              await db.query(
                "SELECT 1 FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'graphql_public') AND p.proname = 'crm_note_author_names'",
              )
            ).rows,
          ),
        ).toEqual([]);
      }));
  },
);
