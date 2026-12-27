import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { guideOrg, member } from "../issue-2147/starting-guide-harness";

const OFFERED = "select public.check_ins_offered(p_tenant_id => $1) as r";
const READ = "select public.read_check_in_draft(p_tenant_id => $1) as r";

const SAVE =
  "select public.save_check_in_draft(p_tenant_id => $1, p_body => $2, p_expected_revision => $3) as r";

const DELETE_EXPIRED = "select public.delete_expired_check_in_drafts() as r";

const TABLE = "private.check_in_drafts";
const DAYS = 90;
const PERSON = "👩🏽‍⚕️";
const ACCENT = "e\u0301";

const answerSchema = z.object({
  outcome: z.enum(["offered", "saved", "conflict", "not_offered"]),
  days: z.number().optional(),
  draft: z
    .object({
      body: z.string(),
      revision: z.uuid(),
      saved_at: z.string(),
      kept_until: z.string(),
    })
    .nullish(),
});

async function setPeriod(db: Client, days: number | null) {
  await role(db, null);
  await db.query("delete from private.check_in_draft_period");

  if (days !== null) {
    await db.query(
      "insert into private.check_in_draft_period (days) values ($1)",
      [days],
    );
  }
}

async function call(db: Client, who: Staff, sql: string, values: unknown[]) {
  const answer = await asCaller(db, who, sql, values);

  return answer.ok
    ? answer.rows[0]?.r
    : { code: answer.code, message: answer.message };
}

const offered = async (db: Client, who: Staff, tenant = who.tenant) =>
  await call(db, who, OFFERED, [tenant]);

const refusedRead = async (db: Client, who: Staff, tenant = who.tenant) =>
  await call(db, who, READ, [tenant]);

const refusedSave = async (
  db: Client,
  who: Staff,
  body: string | null,
  expected: string | null,
  tenant = who.tenant,
) => await call(db, who, SAVE, [tenant, body, expected]);

const read = async (db: Client, who: Staff) =>
  answerSchema.parse(await refusedRead(db, who));

const save = async (
  db: Client,
  who: Staff,
  body: string,
  expected: string | null,
) => answerSchema.parse(await refusedSave(db, who, body, expected));

async function first(db: Client, who: Staff, body: string) {
  const { draft } = await save(db, who, body, null);
  assert.ok(draft);

  return draft;
}

async function rows(db: Client, tenant: string) {
  await role(db, null);

  const { rows: found } = await db.query<{ user_id: string; body: string }>(
    `select user_id, body from ${TABLE} where tenant_id = $1 order by body`,
    [tenant],
  );

  return found;
}

async function age(db: Client, who: Staff, interval: string) {
  await role(db, null);
  await db.query(
    `update ${TABLE}
        set saved_at = saved_at - $3::interval,
            kept_until = kept_until - $3::interval
      where tenant_id = $1 and user_id = $2`,
    [who.tenant, who.user, interval],
  );
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2141: a missionary writes a private check-in and finds it again",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const committed = {
      tenants: Array.of<string>(),
      users: Array.of<string>(),
    };

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await setPeriod(db, null);
        await db.query(`delete from ${TABLE} where tenant_id = any($1)`, [
          committed.tenants,
        ]);
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
      } finally {
        await db.end();
      }
    });

    it("the migration sets no period, and without one nothing can be written (AC28-C33-05)", async () => {
      await role(db, null);
      expect(
        (await db.query("select * from private.check_in_draft_period")).rows,
      ).toEqual([]);

      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        await expect(offered(db, missionary)).resolves.toBe(false);
        await expect(read(db, missionary)).resolves.toEqual({
          outcome: "not_offered",
        });
        await expect(save(db, missionary, "Hello", null)).resolves.toEqual({
          outcome: "not_offered",
        });
        await expect(rows(db, tenant)).resolves.toEqual([]);

        await setPeriod(db, DAYS);
        await expect(offered(db, missionary)).resolves.toBe(true);
        await expect(read(db, missionary)).resolves.toEqual({
          outcome: "offered",
          days: DAYS,
          draft: null,
        });
      });
    });

    it.each([0, -1, 3661])("refuses a period of %i days", async (days) => {
      await inTx(db, async () => {
        await expect(setPeriod(db, days)).rejects.toMatchObject({
          code: "23514",
        });
      });
    });

    it("keeps plain text with its line breaks, needs no coach, question or title, and says until when it is kept (AC28-C30-01, AC28-C33-04)", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        await setPeriod(db, DAYS);

        const body =
          "Tired this week.\n\n<b>Not bold</b>\t& https://example.org";

        const saved = await save(db, missionary, body, null);
        assert.ok(saved.draft);
        expect(saved.outcome).toBe("saved");
        expect(saved.draft.body).toBe(body);
        expect(
          Date.parse(saved.draft.kept_until) - Date.parse(saved.draft.saved_at),
        ).toBe(DAYS * 86_400_000);
        await expect(read(db, missionary)).resolves.toEqual({
          outcome: "offered",
          days: DAYS,
          draft: saved.draft,
        });
        await expect(rows(db, tenant)).resolves.toEqual([
          { user_id: missionary.user, body },
        ]);
      });
    });

    it("moves the date with new text only: the same text again is saved and moves no date", async () => {
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const written = await first(db, missionary, "One");
        const again = await save(db, missionary, "One", written.revision);
        assert.ok(again.draft);
        const { draft } = again;
        expect(draft).toEqual({ ...written, revision: draft.revision });

        for (const expected of [written.revision, null, randomUUID()]) {
          await expect(save(db, missionary, "One", expected)).resolves.toEqual({
            outcome: "saved",
            days: DAYS,
            draft,
          });
        }

        const next = await save(db, missionary, "Two", draft.revision);
        expect(next.outcome).toBe("saved");
        expect(next.draft?.revision).not.toBe(draft.revision);
        expect(next.draft?.saved_at).not.toBe(draft.saved_at);
      });
    });

    it("overwrites no newer text: an older revision gets the stored text back and changes nothing (AC28-C30-03)", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const old = await first(db, missionary, "On the phone");

        const newer = await save(db, missionary, "On the laptop", old.revision);

        for (const [body, expected] of [
          ["Late, from the phone", old.revision],
          ["Written as if there were none", null],
          ["", old.revision],
        ] as const) {
          await expect(save(db, missionary, body, expected)).resolves.toEqual({
            outcome: "conflict",
            days: DAYS,
            draft: newer.draft,
          });
        }

        await expect(rows(db, tenant)).resolves.toEqual([
          { user_id: missionary.user, body: "On the laptop" },
        ]);
      });
    });

    it("brings back nothing the writer took out: a save that arrives after the text was saved again meets a conflict (AC28-C30-03)", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const { revision } = await first(db, missionary, "Kept");
        const again = await save(db, missionary, "Kept", revision);

        await expect(
          save(db, missionary, "Kept, and a sentence taken out", revision),
        ).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: again.draft,
        });
        await expect(rows(db, tenant)).resolves.toEqual([
          { user_id: missionary.user, body: "Kept" },
        ]);
      });
    });

    it("removes the check-in with an empty text, and an older window can't bring it back or replace a new one", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const old = await first(db, missionary, "To be deleted");
        const deleted = { outcome: "saved", days: DAYS, draft: null };
        await expect(save(db, missionary, "", old.revision)).resolves.toEqual(
          deleted,
        );
        await expect(rows(db, tenant)).resolves.toEqual([]);
        await expect(save(db, missionary, "", old.revision)).resolves.toEqual(
          deleted,
        );
        await expect(
          save(db, missionary, "Written before", old.revision),
        ).resolves.toEqual({ outcome: "conflict", days: DAYS, draft: null });

        const fresh = await first(db, missionary, "A new one");
        await expect(
          save(db, missionary, "Written before", old.revision),
        ).resolves.toEqual({ outcome: "conflict", days: DAYS, draft: fresh });
      });
    });

    it("counts Unicode characters: 4,000 are kept whole, one more is refused and named nowhere (AC28-C33-02, AC28-C33-03)", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const unit = `${PERSON}${ACCENT}`;
        expect(unit).toMatch(/^.{7}$/su);
        const full = `${unit.repeat(571)}abc`;
        expect(full).toMatch(/^.{4000}$/su);
        const kept = await first(db, missionary, full);
        expect(kept.body).toBe(full);

        const refused = await refusedSave(
          db,
          missionary,
          `${full}Z`,
          kept.revision,
        );

        expect(refused).toMatchObject({ code: "22023" });
        expect(JSON.stringify(refused)).not.toContain("abc");
        await expect(
          refusedSave(db, missionary, null, kept.revision),
        ).resolves.toMatchObject({ code: "22023" });
        await expect(rows(db, tenant)).resolves.toEqual([
          { user_id: missionary.user, body: full },
        ]);
      });
    });

    it("still shows a text that is longer than today's limit (AC28-C33-05)", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        await setPeriod(db, DAYS);
        await first(db, missionary, "Short");
        await role(db, null);
        await db.query(
          `update ${TABLE} set body = repeat('x', 5000) where tenant_id = $1`,
          [tenant],
        );
        const shown = await read(db, missionary);
        expect(shown.draft?.body).toHaveLength(5000);
        await expect(
          save(db, missionary, "Shorter again", shown.draft?.revision ?? null),
        ).resolves.toMatchObject({ outcome: "saved" });
      });
    });

    it("is read and written by the person who wrote it alone, in that organization alone", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        const other = await guideOrg(db);
        await setPeriod(db, DAYS);
        const peer = await member(db, org.tenant, "missionary");
        const donor = await member(db, org.tenant, "donor");
        const left = await member(db, org.tenant, "missionary");
        await role(db, null);

        const { rows: added } = await db.query<{ id: string }>(
          `insert into authz.memberships (user_id, tenant_id, role, is_active)
           values ($1, $2, 'missionary', true) returning id`,
          [org.missionary.user, other.tenant],
        );

        const elsewhere = {
          user: org.missionary.user,
          tenant: other.tenant,
          assignment: added[0]?.id ?? "",
        };

        const draft = await first(db, org.missionary, "Only mine");
        await role(db, null);
        await db.query(
          "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
          [left.assignment],
        );

        for (const who of [peer, elsewhere]) {
          await expect(read(db, who)).resolves.toEqual({
            outcome: "offered",
            days: DAYS,
            draft: null,
          });
          await expect(
            save(db, who, "Overwrite", draft.revision),
          ).resolves.toEqual({ outcome: "conflict", days: DAYS, draft: null });
        }

        for (const who of [org.curator, donor, left]) {
          await expect(offered(db, who)).resolves.toMatchObject({
            code: "42501",
          });
          await expect(refusedRead(db, who)).resolves.toMatchObject({
            code: "42501",
          });
          await expect(
            refusedSave(db, who, "Overwrite", draft.revision),
          ).resolves.toMatchObject({ code: "42501" });
        }

        await expect(
          refusedRead(db, other.missionary, org.tenant),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(
          refusedSave(db, other.missionary, "x", draft.revision, org.tenant),
        ).resolves.toMatchObject({ code: "42501" });

        for (const denied of ["anon", "service_role"]) {
          await role(db, denied);

          for (const [sql, values] of [
            [OFFERED, [org.tenant]],
            [READ, [org.tenant]],
            [SAVE, [org.tenant, "x", draft.revision]],
            [`select * from ${TABLE}`, []],
            ["select * from private.check_in_draft_period", []],
          ] as const) {
            expect((await attempt(db, sql, [...values])).code).toBe("42501");
          }
        }

        for (const who of [org.missionary, org.curator]) {
          expect((await asCaller(db, who, `select * from ${TABLE}`)).code).toBe(
            "42501",
          );
          expect((await asCaller(db, who, DELETE_EXPIRED)).code).toBe("42501");
        }

        await expect(rows(db, org.tenant)).resolves.toEqual([
          { user_id: org.missionary.user, body: "Only mine" },
        ]);
        await db.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [org.tenant],
        );
        await expect(refusedRead(db, org.missionary)).resolves.toMatchObject({
          code: "42501",
        });
        await expect(
          refusedSave(db, org.missionary, "x", draft.revision),
        ).resolves.toMatchObject({ code: "42501" });
      });
    });

    it("leaves no trace anywhere else: no audit entry, task, count or message", async () => {
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);

        const written = async () => {
          await role(db, null);

          return new Map(
            (
              await db.query<{ name: string; writes: string }>(
                `select schemaname || '.' || relname as name,
                        n_tup_ins + n_tup_upd + n_tup_del as writes
                   from pg_catalog.pg_stat_xact_user_tables
                  where schemaname <> 'auth'`,
              )
            ).rows.map(({ name, writes }) => [name, Number(writes)]),
          );
        };

        const earlier = await written();
        const draft = await first(db, missionary, "Quiet");
        await read(db, missionary);
        await save(db, missionary, "", draft.revision);

        expect(
          [...(await written())].flatMap(([name, writes]) => {
            const more = writes - (earlier.get(name) ?? 0);

            return more === 0 ? [] : [[name, more]];
          }),
        ).toEqual([[TABLE, 2]]);
      });
    });

    it("no other function, view, trigger or publication touches the text", async () => {
      await role(db, null);

      const { rows: functions } = await db.query<{ name: string }>(
        `select p.oid::regprocedure::text as name
           from pg_catalog.pg_proc p
          where p.prosrc ~ 'check_in_draft' order by 1`,
      );

      expect(functions.map(({ name }) => name)).toEqual([
        "delete_expired_check_in_drafts()",
        "read_check_in_draft(uuid)",
        "save_check_in_draft(uuid,text,uuid)",
        "tenant_guard.check_ins_offered(uuid)",
        "tenant_guard.read_check_in_draft(uuid)",
        "tenant_guard.save_check_in_draft(uuid,text,uuid)",
      ]);

      const { rows: others } = await db.query<{ found: number }>(
        `select (select count(*) from pg_catalog.pg_depend d
                   join pg_catalog.pg_rewrite r on r.oid = d.objid
                  where d.refobjid = '${TABLE}'::regclass)
              + (select count(*) from pg_catalog.pg_trigger t
                  where t.tgrelid = '${TABLE}'::regclass and not t.tgisinternal)
              + (select count(*) from pg_catalog.pg_publication_tables
                  where schemaname || '.' || tablename = '${TABLE}')::int as found`,
      );

      expect(Number(others[0]?.found)).toBe(0);
    });

    it("ends for the reader at the exact time, and the daily job then deletes that row and no other", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        const other = await guideOrg(db);
        const peer = await member(db, org.tenant, "missionary");
        await setPeriod(db, DAYS);
        const old = await first(db, org.missionary, "Ended");
        await first(db, peer, "Nearly");
        await first(db, other.missionary, "New");
        await age(db, org.missionary, `${DAYS * 24} hours`);
        await age(db, peer, `${DAYS * 24 - 1} hours`);

        await expect(read(db, org.missionary)).resolves.toEqual({
          outcome: "offered",
          days: DAYS,
          draft: null,
        });
        await expect(read(db, peer)).resolves.toMatchObject({
          draft: { body: "Nearly" },
        });
        await expect(
          save(db, org.missionary, "Written on the old one", old.revision),
        ).resolves.toEqual({ outcome: "conflict", days: DAYS, draft: null });

        await role(db, "service_role");
        expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([{ r: 1 }]);
        expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([{ r: 0 }]);
        await expect(rows(db, org.tenant)).resolves.toEqual([
          { user_id: peer.user, body: "Nearly" },
        ]);
        await expect(rows(db, other.tenant)).resolves.toHaveLength(1);
      });
    });

    it.each([1, 3660, null])(
      "keeps the date a check-in was given when the period becomes %s, and deletes it on that date",
      async (days) => {
        await inTx(db, async () => {
          const { missionary, tenant } = await guideOrg(db);
          await setPeriod(db, DAYS);
          await first(db, missionary, "Promised");
          await age(db, missionary, "2 days");
          await setPeriod(db, days);
          await role(db, "service_role");
          expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([{ r: 0 }]);

          await expect(offered(db, missionary)).resolves.toBe(true);
          await expect(read(db, missionary)).resolves.toMatchObject({
            outcome: "offered",
            days: days ?? DAYS,
            draft: { body: "Promised" },
          });

          await age(db, missionary, `${DAYS - 2} days`);
          await role(db, "service_role");
          expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([{ r: 1 }]);
          await expect(rows(db, tenant)).resolves.toEqual([]);
          await expect(offered(db, missionary)).resolves.toBe(days !== null);
        });
      },
    );

    it("without a period, a stored check-in can still be read and deleted by its writer, and takes no new text", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        const peer = await member(db, org.tenant, "missionary");
        await setPeriod(db, DAYS);
        const old = await first(db, org.missionary, "Before");
        const draft = await first(db, peer, "Of a colleague");
        await setPeriod(db, null);
        const { missionary } = org;

        await expect(read(db, missionary)).resolves.toEqual({
          outcome: "offered",
          days: DAYS,
          draft: old,
        });
        await expect(
          save(db, missionary, "Before, and more", old.revision),
        ).resolves.toEqual({ outcome: "not_offered" });
        await expect(save(db, missionary, "", draft.revision)).resolves.toEqual(
          { outcome: "conflict", days: DAYS, draft: old },
        );
        await expect(rows(db, org.tenant)).resolves.toHaveLength(2);
        await expect(save(db, missionary, "", old.revision)).resolves.toEqual({
          outcome: "saved",
          days: DAYS,
          draft: null,
        });
        await expect(rows(db, org.tenant)).resolves.toEqual([
          { user_id: peer.user, body: "Of a colleague" },
        ]);
        await expect(offered(db, missionary)).resolves.toBe(false);
        await expect(read(db, missionary)).resolves.toEqual({
          outcome: "not_offered",
        });
        await expect(save(db, missionary, "New", null)).resolves.toEqual({
          outcome: "not_offered",
        });
      });
    });

    it("starts a new check-in in place of an ended one that the job hasn't deleted yet", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        await setPeriod(db, DAYS);
        await first(db, missionary, "Ended");
        await age(db, missionary, `${DAYS + 1} days`);
        const fresh = await first(db, missionary, "New");
        await expect(read(db, missionary)).resolves.toEqual({
          outcome: "offered",
          days: DAYS,
          draft: fresh,
        });
        await expect(rows(db, tenant)).resolves.toEqual([
          { user_id: missionary.user, body: "New" },
        ]);
      });
    });

    it("goes with the person's sign-in", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        await setPeriod(db, DAYS);
        await first(db, missionary, "Gone");
        await role(db, null);
        await db.query("delete from authz.memberships where user_id = $1", [
          missionary.user,
        ]);
        await db.query("delete from auth.users where id = $1", [
          missionary.user,
        ]);
        await expect(rows(db, tenant)).resolves.toEqual([]);
      });
    });

    it("two windows that save at the same moment: one is saved, the other hears of the conflict", async () => {
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);
      const org = await guideOrg(db);
      committed.tenants.push(org.tenant);
      committed.users.push(
        org.curator.user,
        org.colleague.user,
        org.missionary.user,
      );
      await setPeriod(db, DAYS);

      const together = async (one: string, two: string, on: string | null) => {
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        const pid = await pidOf(s2);
        const won = await save(s1, org.missionary, one, on);
        const waiting = save(s2, org.missionary, two, on);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        const lost = await waiting;
        await s2.query("COMMIT");

        return { won, lost };
      };

      try {
        const created = await together("First window", "Second window", null);
        expect(created.won.outcome).toBe("saved");
        expect(created.lost).toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: created.won.draft,
        });

        const on = created.won.draft?.revision ?? null;
        const changed = await together("Changed first", "Changed second", on);
        expect(changed.lost).toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: changed.won.draft,
        });
        await expect(rows(db, org.tenant)).resolves.toEqual([
          { user_id: org.missionary.user, body: "Changed first" },
        ]);
      } finally {
        await setPeriod(db, null);
        await Promise.all([s1.end(), s2.end()]);
      }
    });
  },
);
