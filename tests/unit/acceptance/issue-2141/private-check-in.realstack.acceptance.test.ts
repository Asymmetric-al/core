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
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { guideOrg, member } from "../issue-2147/starting-guide-harness";
import { migrationBody } from "../issue-2674/harness";
import { createProviderSession } from "../shared/provider-session";

const OFFERED = "select public.check_ins_offered(p_tenant_id => $1) as r";
const READ = "select public.read_check_in_draft(p_tenant_id => $1) as r";

const SAVE =
  "select public.save_check_in_draft(p_tenant_id => $1, p_body => $2, p_expected_revision => $3, p_operation_id => $4) as r";

const DELETE_EXPIRED = "select public.delete_expired_check_in_drafts() as r";

const TABLE = "private.check_in_drafts";
const OPERATIONS = "private.check_in_draft_operations";

const ROLLBACK =
  "supabase/migrations/rollback_20270357366691_al2141_private_check_in.sql";

const DAYS = 90;
const PERSON = "👩🏽‍⚕️";
const ACCENT = "e\u0301";

const answerSchema = z.strictObject({
  outcome: z.enum(["offered", "ready", "saved", "conflict", "not_offered"]),
  days: z.number().optional(),
  read_only: z.literal(true).optional(),
  revision: z.uuid().optional(),
  blank_revision: z.uuid().optional(),
  operation_id: z.uuid().nullable().optional(),
  draft: z
    .strictObject({
      body: z.string().min(1),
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
  operation: string | null = randomUUID(),
) => await call(db, who, SAVE, [tenant, body, expected, operation]);

const read = async (db: Client, who: Staff) =>
  answerSchema.parse(await refusedRead(db, who));

async function openReadOnly(db: Client, who: Staff) {
  const session = await createProviderSession(db, who.user);
  await db.query("BEGIN READ ONLY");

  try {
    await role(db, "authenticated");
    await db.query(
      `select set_config('request.jwt.claims', $1, true),
              set_config('request.headers', $2, true)`,
      [
        JSON.stringify({
          sub: who.user,
          role: "authenticated",
          session_id: session,
        }),
        JSON.stringify({
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
        }),
      ],
    );
    const result = await db.query<{ r: unknown }>(READ, [who.tenant]);

    return answerSchema.parse(result.rows[0]?.r);
  } finally {
    await db.query("ROLLBACK");
  }
}

const save = async (
  db: Client,
  who: Staff,
  body: string,
  expected: string | null,
  operation: string = randomUUID(),
) =>
  answerSchema.parse(
    await refusedSave(db, who, body, expected, who.tenant, operation),
  );

async function reserve(
  db: Client,
  who: Staff,
  operation: string = randomUUID(),
) {
  const ready = await save(db, who, "", null, operation);
  assert.equal(ready.outcome, "ready");
  assert.ok(ready.revision);
  assert.deepEqual(ready, { outcome: "ready", revision: ready.revision });

  return ready.revision;
}

async function first(
  db: Client,
  who: Staff,
  body: string,
  operation: string = randomUUID(),
) {
  const { draft, outcome } = await save(
    db,
    who,
    body,
    await reserve(db, who),
    operation,
  );

  assert.equal(outcome, "saved");
  assert.ok(draft);

  return draft;
}

async function stored(db: Client, who: Staff) {
  await role(db, null);

  const result = await db.query<{
    body: string;
    revision: string;
    operation_id: string;
    expected_revision: string | null;
    saved_at: Date;
    kept_until: Date;
  }>(
    `select body, revision, operation_id, expected_revision, saved_at, kept_until
       from ${TABLE} where tenant_id = $1 and user_id = $2`,
    [who.tenant, who.user],
  );

  const row = result.rows[0];
  assert.ok(row);

  return row;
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
  await db.query(
    `update ${OPERATIONS} set expires_at = expires_at - $3::interval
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

    async function withWriters(
      run: (one: Client, two: Client, writer: Staff) => Promise<void>,
    ) {
      const one = new Client({ connectionString: ADMIN_URL });
      const two = new Client({ connectionString: ADMIN_URL });
      const org = await guideOrg(db);
      committed.tenants.push(org.tenant);
      committed.users.push(
        org.curator.user,
        org.colleague.user,
        org.missionary.user,
      );
      await setPeriod(db, DAYS);

      try {
        await one.connect();
        await two.connect();
        await run(one, two, org.missionary);
      } finally {
        await Promise.all([one.end(), two.end()]);
        await setPeriod(db, null);
        await db.query(`delete from ${TABLE} where tenant_id = $1`, [
          org.tenant,
        ]);
      }
    }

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
        await expect(save(db, missionary, "", null)).resolves.toEqual({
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
        await expect(rows(db, tenant)).resolves.toEqual([]);
      });
    });

    it("replays only the current reservation and never clears stored writing by reserving", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        await setPeriod(db, DAYS);
        await expect(save(db, missionary, "No base", null)).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: null,
          operation_id: null,
        });
        await expect(rows(db, tenant)).resolves.toEqual([]);
        const reservation = randomUUID();
        const revision = await reserve(db, missionary, reservation);
        const marker = await stored(db, missionary);
        expect(marker).toMatchObject({
          body: "",
          revision,
          operation_id: reservation,
          expected_revision: null,
        });
        expect(marker.kept_until.getTime() - marker.saved_at.getTime()).toBe(
          DAYS * 86_400_000,
        );
        await expect(reserve(db, missionary, reservation)).resolves.toBe(
          revision,
        );
        await expect(read(db, missionary)).resolves.toEqual({
          outcome: "offered",
          days: DAYS,
          draft: null,
          blank_revision: revision,
        });

        const conflict = {
          outcome: "conflict",
          days: DAYS,
          draft: null,
          blank_revision: revision,
          operation_id: reservation,
        };

        await expect(save(db, missionary, "", null)).resolves.toEqual(conflict);
        await expect(
          save(db, missionary, "Changed command", revision, reservation),
        ).resolves.toEqual(conflict);
        await expect(stored(db, missionary)).resolves.toEqual(marker);
        const operation = randomUUID();

        const saved = await save(
          db,
          missionary,
          "Private",
          revision,
          operation,
        );

        expect(saved.outcome).toBe("saved");
        expect(saved).not.toHaveProperty("blank_revision");
        await expect(
          save(db, missionary, "", null, reservation),
        ).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: saved.draft,
          operation_id: operation,
        });
        expect((await read(db, missionary)).draft).toEqual(saved.draft);
      });
    });

    it("keeps the reservation deadline through a period change and never offers an empty row while disabled", async () => {
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const operation = randomUUID();
        const revision = await reserve(db, missionary, operation);
        await age(db, missionary, "89 days");
        const marker = await stored(db, missionary);
        await setPeriod(db, 7);
        await expect(reserve(db, missionary, operation)).resolves.toBe(
          revision,
        );
        await expect(read(db, missionary)).resolves.toEqual({
          outcome: "offered",
          days: 7,
          draft: null,
          blank_revision: revision,
        });
        await setPeriod(db, null);
        await expect(offered(db, missionary)).resolves.toBe(false);
        await expect(read(db, missionary)).resolves.toEqual({
          outcome: "not_offered",
        });
        await expect(reserve(db, missionary, operation)).resolves.toBe(
          revision,
        );
        await expect(save(db, missionary, "", null)).resolves.toEqual({
          outcome: "not_offered",
        });
        await expect(save(db, missionary, "New", revision)).resolves.toEqual({
          outcome: "not_offered",
        });
        await expect(stored(db, missionary)).resolves.toEqual(marker);
        await age(db, missionary, "1 day");
        await expect(
          save(db, missionary, "", null, operation),
        ).resolves.toEqual({
          outcome: "not_offered",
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

        const saved = await save(
          db,
          missionary,
          body,
          await reserve(db, missionary),
        );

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
        const operation = randomUUID();

        const again = await save(
          db,
          missionary,
          "One",
          written.revision,
          operation,
        );

        assert.ok(again.draft);
        const { draft } = again;
        expect(draft).toEqual({ ...written, revision: draft.revision });
        expect(draft.revision).not.toBe(written.revision);

        for (const expected of [written.revision, null, randomUUID()]) {
          await expect(save(db, missionary, "One", expected)).resolves.toEqual({
            outcome: "conflict",
            days: DAYS,
            draft,
            operation_id: operation,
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

        const operation = randomUUID();

        const newer = await save(
          db,
          missionary,
          "On the laptop",
          old.revision,
          operation,
        );

        for (const [body, expected] of [
          ["Late, from the phone", old.revision],
          ["Written as if there were none", null],
          ["", old.revision],
        ] as const) {
          await expect(save(db, missionary, body, expected)).resolves.toEqual({
            outcome: "conflict",
            days: DAYS,
            draft: newer.draft,
            operation_id: operation,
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
        const operation = randomUUID();
        const again = await save(db, missionary, "Kept", revision, operation);

        await expect(
          save(db, missionary, "Kept, and a sentence taken out", revision),
        ).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: again.draft,
          operation_id: operation,
        });
        await expect(rows(db, tenant)).resolves.toEqual([
          { user_id: missionary.user, body: "Kept" },
        ]);
      });
    });

    it("rejects delayed first text and stale reservations after another device wrote and cleared", async () => {
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const reservation = randomUUID();
        const base = await reserve(db, missionary, reservation);

        const { draft: old } = await save(
          db,
          missionary,
          "From the laptop",
          base,
        );

        assert.ok(old);
        const cleared = randomUUID();
        await save(db, missionary, "", old.revision, cleared);
        const marker = await stored(db, missionary);

        const conflict = {
          outcome: "conflict",
          days: DAYS,
          draft: null,
          blank_revision: marker.revision,
          operation_id: cleared,
        };

        for (const operation of [reservation, randomUUID(), cleared]) {
          await expect(
            save(db, missionary, "", null, operation),
          ).resolves.toEqual(conflict);
        }

        for (const expected of [null, base, old.revision]) {
          await expect(save(db, missionary, "Late", expected)).resolves.toEqual(
            conflict,
          );
        }

        expect(marker.revision).not.toBe(base);
        await expect(stored(db, missionary)).resolves.toEqual(marker);
      });
    });

    it("refuses a lost reservation reply after a second tab reads its blank, writes and clears (AC28-C30-03)", async () => {
      await withWriters(async (one, two, writer) => {
        const lost = randomUUID();
        await one.query("BEGIN");
        await save(one, writer, "", null, lost);
        await one.query("COMMIT");

        const opened = await openReadOnly(two, writer);
        assert.ok(opened.blank_revision);
        expect(opened.draft).toBeNull();
        await two.query("BEGIN");

        const { draft } = await save(
          two,
          writer,
          "On the laptop",
          opened.blank_revision,
        );

        assert.ok(draft);
        const operation = randomUUID();
        const cleared = await save(two, writer, "", draft.revision, operation);
        assert.ok(cleared.blank_revision);
        expect(cleared.outcome).toBe("saved");
        expect(cleared.blank_revision).not.toBe(opened.blank_revision);
        await two.query("COMMIT");

        const marker = await stored(db, writer);
        await one.query("BEGIN");
        await expect(save(one, writer, "", null, lost)).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: null,
          blank_revision: cleared.blank_revision,
          operation_id: operation,
        });
        await one.query("COMMIT");
        await expect(stored(db, writer)).resolves.toEqual(marker);
        const fresh = await openReadOnly(two, writer);
        assert.ok(fresh.blank_revision);
        expect(fresh).toEqual({
          outcome: "offered",
          days: DAYS,
          draft: null,
          blank_revision: cleared.blank_revision,
        });
        await two.query("BEGIN");
        await expect(
          save(two, writer, "Fresh writing", fresh.blank_revision),
        ).resolves.toMatchObject({
          outcome: "saved",
          draft: { body: "Fresh writing" },
        });
        await two.query("COMMIT");
      });
    });

    it("never treats equal text as proof of a lost save after another device wrote it", async () => {
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const old = await first(db, missionary, "Before");
        const lost = randomUUID();
        const newer = randomUUID();
        const mine = await save(db, missionary, "After", old.revision, lost);
        assert.ok(mine.draft);

        const theirs = await save(
          db,
          missionary,
          "After",
          mine.draft.revision,
          newer,
        );

        await expect(
          save(db, missionary, "After", old.revision, lost),
        ).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: theirs.draft,
          operation_id: newer,
        });
        expect((await read(db, missionary)).draft).toEqual(theirs.draft);
      });
    });

    it("rejects a lost operation after the text changes from A to B and back to A", async () => {
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const base = await reserve(db, missionary);
        const lost = randomUUID();
        const latest = randomUUID();
        const firstA = await save(db, missionary, "A", base, lost);
        assert.ok(firstA.draft);
        const b = await save(db, missionary, "B", firstA.draft.revision);
        assert.ok(b.draft);
        const lastA = await save(db, missionary, "A", b.draft.revision, latest);
        assert.ok(lastA.draft);
        expect(lastA.draft.revision).not.toBe(firstA.draft.revision);
        await expect(save(db, missionary, "A", base, lost)).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: lastA.draft,
          operation_id: latest,
        });
        await expect(
          save(db, missionary, "", firstA.draft.revision),
        ).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: lastA.draft,
          operation_id: latest,
        });
      });
    });

    it("sees a disable committed while waiting for the writer lock", async () => {
      await withWriters(async (one, two, writer) => {
        await one.query("BEGIN");
        const old = await first(one, writer, "Before");
        await one.query("COMMIT");
        await one.query("BEGIN");
        await one.query(
          "select pg_advisory_xact_lock(hashtextextended('check_in_draft:' || $1 || ':' || $2, 0))",
          [writer.tenant, writer.user],
        );
        await two.query("BEGIN");
        const pid = await pidOf(two);
        const waiting = save(two, writer, "Late", old.revision);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await setPeriod(one, null);
        await one.query("COMMIT");
        await expect(waiting).resolves.toEqual({ outcome: "not_offered" });
        await two.query("COMMIT");
        await expect(rows(db, writer.tenant)).resolves.toEqual([
          { user_id: writer.user, body: "Before" },
        ]);
      });
    });

    it("erases the text on clear and replays only the last clear, even when two devices both cleared", async () => {
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const old = await first(db, missionary, "To be deleted");
        await age(db, missionary, "89 days");
        const before = await stored(db, missionary);
        const mine = randomUUID();
        const theirs = randomUUID();
        const replay = () => save(db, missionary, "", old.revision, mine);
        const deleted = await replay();
        const cleared = await stored(db, missionary);
        expect(deleted).toEqual({
          outcome: "saved",
          days: DAYS,
          draft: null,
          blank_revision: cleared.revision,
        });
        expect(cleared).toEqual({
          ...before,
          body: "",
          revision: cleared.revision,
          operation_id: mine,
          expected_revision: old.revision,
        });
        expect(cleared.revision).not.toBe(old.revision);
        await expect(read(db, missionary)).resolves.toEqual({
          ...deleted,
          outcome: "offered",
        });
        await expect(replay()).resolves.toEqual(deleted);
        await expect(stored(db, missionary)).resolves.toEqual(cleared);
        const again = await save(db, missionary, "", cleared.revision, theirs);
        const second = await stored(db, missionary);
        expect(again).toEqual({ ...deleted, blank_revision: second.revision });
        expect(second.revision).not.toBe(cleared.revision);
        expect(second.kept_until).toEqual(before.kept_until);
        await expect(replay()).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: null,
          blank_revision: second.revision,
          operation_id: theirs,
        });

        const { draft: fresh } = await save(
          db,
          missionary,
          "A new one",
          second.revision,
        );

        assert.ok(fresh);
        await expect(
          save(db, missionary, "Written before", old.revision),
        ).resolves.toMatchObject({
          outcome: "conflict",
          days: DAYS,
          draft: fresh,
        });
      });
    });

    it("recovers the exact operation once, and refuses a different body or base under that identity", async () => {
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const base = await reserve(db, missionary);
        const operation = randomUUID();
        const send = () => save(db, missionary, "Kept", base, operation);
        const accepted = await send();
        assert.ok(accepted.draft);
        expect(accepted.outcome).toBe("saved");
        const current = accepted.draft.revision;
        expect(current).not.toBe(base);
        const receipt = await stored(db, missionary);
        expect(receipt).toMatchObject({
          operation_id: operation,
          expected_revision: base,
        });
        await expect(send()).resolves.toEqual(accepted);

        for (const [body, expected] of [
          ["Different", base],
          ["Kept", current],
          ["Different", current],
          ["", current],
        ] as const) {
          await expect(
            save(db, missionary, body, expected, operation),
          ).resolves.toEqual({
            outcome: "conflict",
            days: DAYS,
            draft: accepted.draft,
            operation_id: operation,
          });
        }

        await expect(stored(db, missionary)).resolves.toEqual(receipt);
        await expect(
          refusedSave(db, missionary, "", current, missionary.tenant, null),
        ).resolves.toMatchObject({ code: "22023" });
        await expect(stored(db, missionary)).resolves.toEqual(receipt);
      });
    });

    it("rejects a lost operation ID even against the latest revision after another device saves (AC28-Q12-03)", async () => {
      await withWriters(async (one, two, writer) => {
        const lost = randomUUID();
        const latest = randomUUID();
        await one.query("BEGIN");
        const base = await reserve(one, writer);
        const firstSave = await save(one, writer, "Phone", base, lost);
        assert.ok(firstSave.draft);
        await one.query("COMMIT");

        await two.query("BEGIN");
        const expected = firstSave.draft.revision;
        const updated = await save(two, writer, "Laptop", expected, latest);
        assert.ok(updated.draft);
        await two.query("COMMIT");

        const receipt = await stored(db, writer);
        await one.query("BEGIN");

        for (const body of ["Changed", "Phone", "Laptop", ""]) {
          await expect(
            save(one, writer, body, receipt.revision, lost),
          ).resolves.toEqual({
            outcome: "conflict",
            days: DAYS,
            draft: updated.draft,
            operation_id: latest,
          });
        }

        await expect(
          save(one, writer, "Laptop", expected, latest),
        ).resolves.toEqual(updated);
        await one.query("COMMIT");
        await expect(stored(db, writer)).resolves.toEqual(receipt);
      });
    });

    it("keeps the draft row fixed in size and expires superseded IDs during active writing", async () => {
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const oldest = randomUUID();
        const original = await first(db, missionary, "One", oldest);

        const size = async () => {
          await role(db, null);

          const result = await db.query<{ bytes: number }>(
            `select pg_column_size(d) as bytes from ${TABLE} d where user_id = $1`,
            [missionary.user],
          );

          return result.rows[0]?.bytes;
        };

        const before = await size();
        const clear = randomUUID();
        const blank = await save(db, missionary, "", original.revision, clear);
        assert.ok(blank.blank_revision);
        const recent = randomUUID();

        const next = await save(
          db,
          missionary,
          "Two",
          blank.blank_revision,
          recent,
        );

        assert.ok(next.draft);
        await expect(size()).resolves.toBe(before);

        const receipts = async () => {
          await role(db, null);

          const result = await db.query<{ operation_id: string }>(
            `select operation_id from ${OPERATIONS} where user_id = $1`,
            [missionary.user],
          );

          return result.rows.map(({ operation_id }) => operation_id);
        };

        await expect(receipts()).resolves.toHaveLength(3);

        const expired = await db.query(
          `update ${OPERATIONS} set expires_at = now() - interval '1 day'
            where user_id = $1 and expires_at = $2`,
          [missionary.user, original.kept_until],
        );

        expect(expired.rowCount).toBe(2);
        const changed = await save(db, missionary, "Now", next.draft.revision);
        assert.ok(changed.draft);
        await expect(receipts()).resolves.toContain(recent);
        await expect(receipts()).resolves.not.toContain(oldest);
        await expect(receipts()).resolves.not.toContain(clear);
        await expect(
          save(db, missionary, "", changed.draft.revision, recent),
        ).resolves.toMatchObject({
          outcome: "conflict",
          draft: changed.draft,
        });
        await expect(
          save(db, missionary, "New", changed.draft.revision, oldest),
        ).resolves.toMatchObject({
          outcome: "saved",
        });
        await expect(size()).resolves.toBe(before);
      });
    });

    it("recovers a committed save on another connection after a lost reply, without moving the deadline", async () => {
      await withWriters(async (one, two, writer) => {
        await one.query("BEGIN");
        const base = await reserve(one, writer);
        const operation = randomUUID();
        await save(one, writer, "Before", base, operation);
        await one.query("COMMIT");

        const receipt = await stored(db, writer);
        expect(receipt.operation_id).toBe(operation);
        await setPeriod(db, 7);
        await two.query("BEGIN");
        const current = await read(two, writer);
        expect(current.days).toBe(7);
        const replay = () => save(two, writer, "Before", base, operation);

        const recovered = {
          outcome: "saved",
          days: DAYS,
          draft: current.draft,
        };

        await expect(replay()).resolves.toEqual(recovered);
        await two.query("COMMIT");
        await setPeriod(db, null);
        await two.query("BEGIN");
        await expect(replay()).resolves.toEqual(recovered);
        await expect(
          save(two, writer, "Before", receipt.revision),
        ).resolves.toEqual({
          outcome: "not_offered",
        });
        await two.query("COMMIT");
        await expect(stored(db, writer)).resolves.toEqual(receipt);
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

        const reservation = randomUUID();
        const base = await reserve(db, org.missionary, reservation);

        for (const who of [peer, elsewhere]) {
          await expect(read(db, who)).resolves.toEqual({
            outcome: "offered",
            days: DAYS,
            draft: null,
          });
          await expect(
            save(db, who, "Overwrite", base, reservation),
          ).resolves.toEqual({
            outcome: "conflict",
            days: DAYS,
            draft: null,
            operation_id: null,
          });
        }

        const { draft } = await save(db, org.missionary, "Only mine", base);
        assert.ok(draft);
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
          ).resolves.toEqual({
            outcome: "conflict",
            days: DAYS,
            draft: null,
            operation_id: null,
          });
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
            [SAVE, [org.tenant, "x", draft.revision, randomUUID()]],
            [`select * from ${TABLE}`, []],
            ["select * from private.check_in_draft_period", []],
            ["select private.share_lock_check_in_draft_period()", []],
          ] as const) {
            expect((await attempt(db, sql, [...values])).code).toBe("42501");
          }
        }

        for (const who of [org.missionary, org.curator]) {
          expect((await asCaller(db, who, `select * from ${TABLE}`)).code).toBe(
            "42501",
          );
          expect((await asCaller(db, who, DELETE_EXPIRED)).code).toBe("42501");
          expect(
            (
              await asCaller(
                db,
                who,
                "select private.share_lock_check_in_draft_period()",
              )
            ).code,
          ).toBe("42501");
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

    it("limits the guard to the caller's row on both sides of an update and gives it no control over the period", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        const other = await guideOrg(db);
        const peer = await member(db, tenant, "missionary");
        await setPeriod(db, DAYS);
        await first(db, missionary, "Own");
        await first(db, peer, "Peer");
        await first(db, other.missionary, "Other");
        await role(db, "tenant_guard");
        await db.query(
          "select set_config('request.jwt.claims', $1, true), tenant_guard.enter($2)",
          [JSON.stringify({ sub: missionary.user }), tenant],
        );
        expect((await db.query(`select body from ${TABLE}`)).rows).toEqual([
          { body: "Own" },
        ]);
        expect(
          (
            await db.query(
              `update ${TABLE} set body = '' where user_id <> $1`,
              [missionary.user],
            )
          ).rowCount,
        ).toBe(0);

        expect(
          (await db.query(`select user_id from ${OPERATIONS}`)).rows,
        ).toEqual([{ user_id: missionary.user }]);
        expect(
          (
            await db.query(`delete from ${OPERATIONS} where user_id <> $1`, [
              missionary.user,
            ])
          ).rowCount,
        ).toBe(0);

        for (const [sql, params] of [
          [
            `insert into ${OPERATIONS} (tenant_id, user_id, operation_id, draft_id, expires_at)
            values ($1, $2, gen_random_uuid(), gen_random_uuid(), now())`,
            [tenant, peer.user],
          ],
          [
            `insert into ${OPERATIONS} (tenant_id, user_id, operation_id, draft_id, expires_at)
            values ($1, $2, gen_random_uuid(), gen_random_uuid(), now())`,
            [other.tenant, missionary.user],
          ],
          [`update ${OPERATIONS} set expires_at = now()`, []],
          [`truncate ${OPERATIONS}`, []],
          [`update ${TABLE} set user_id = $1`, [peer.user]],
          [`update ${TABLE} set tenant_id = $1`, [other.tenant]],
          [
            `insert into ${TABLE} (tenant_id, user_id, body, revision, operation_id, operation_days, saved_at, kept_until)
            values ($1, $2, '', gen_random_uuid(), gen_random_uuid(), 1, now(), now() + interval '1 day')`,
            [other.tenant, missionary.user],
          ],
          [`delete from ${TABLE}`, []],
          ["insert into private.check_in_draft_period (days) values (2)", []],
          ["update private.check_in_draft_period set days = 1", []],
          ["delete from private.check_in_draft_period", []],
          ["truncate private.check_in_draft_period", []],
        ] as const) {
          expect((await attempt(db, sql, [...params])).code).toBe("42501");
        }

        expect(
          (
            await db.query(
              "select private.share_lock_check_in_draft_period() as days",
            )
          ).rows,
        ).toEqual([{ days: DAYS }]);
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
        const operation = randomUUID();
        const reservation = randomUUID();
        const base = await reserve(db, missionary, reservation);
        await reserve(db, missionary, reservation);
        await read(db, missionary);
        await save(db, missionary, "", null);
        const send = () => save(db, missionary, "Quiet", base, operation);
        const { draft } = await send();
        assert.ok(draft);
        await send();
        await read(db, missionary);
        await save(db, missionary, "", draft.revision);
        await read(db, missionary);
        await save(db, missionary, "", null, reservation);

        const changed = [...(await written())].flatMap(([name, writes]) => {
          const more = writes - (earlier.get(name) ?? 0);

          return more === 0 ? [] : [[name, more]];
        });

        expect(changed).toHaveLength(2);
        expect(changed).toEqual(
          expect.arrayContaining([
            [TABLE, 3],
            [OPERATIONS, 2],
          ]),
        );
      });
    });

    it("no other function, view, trigger or publication touches the text", async () => {
      await role(db, null);

      const old = await db.query(
        `select to_regprocedure('public.save_check_in_draft(uuid,text,uuid)') as wrapper,
                to_regprocedure('tenant_guard.save_check_in_draft(uuid,text,uuid)') as command`,
      );

      expect(old.rows).toEqual([{ wrapper: null, command: null }]);

      const { rows: functions } = await db.query<{ name: string }>(
        `select p.oid::regprocedure::text as name
           from pg_catalog.pg_proc p
          where p.prosrc ~ 'check_in_draft' order by 1`,
      );

      expect(functions.map(({ name }) => name)).toEqual([
        "delete_expired_check_in_drafts()",
        "private.share_lock_check_in_draft_period()",
        "read_check_in_draft(uuid)",
        "save_check_in_draft(uuid,text,uuid,uuid)",
        "tenant_guard.check_ins_offered(uuid)",
        "tenant_guard.read_check_in_draft(uuid)",
        "tenant_guard.save_check_in_draft(uuid,text,uuid,uuid)",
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
        ).resolves.toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: null,
          operation_id: null,
        });

        await role(db, "service_role");
        expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([{ r: 2 }]);
        expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([{ r: 0 }]);
        await expect(rows(db, org.tenant)).resolves.toEqual([
          { user_id: peer.user, body: "Nearly" },
        ]);
        await expect(rows(db, other.tenant)).resolves.toHaveLength(1);
      });
    });

    it("deletes at most 100 expired rows per call without scanning another organization's live drafts (AC28-Q26-03)", async () => {
      await inTx(db, async () => {
        const due = await guideOrg(db);
        const live = await guideOrg(db);

        const fill = async (tenant: string, count: number, until: string) => {
          await role(db, null);
          await db.query(
            `with writers as (
               insert into auth.users (id, email)
               select gen_random_uuid(), gen_random_uuid()::text || '@example.test'
                 from generate_series(1, $2::int)
               returning id
             )
             insert into ${TABLE} (tenant_id, user_id, body, revision, operation_id, operation_days, saved_at, kept_until)
             select $1, id, '', gen_random_uuid(), gen_random_uuid(), 1, now() - interval '2 days', now() + $3::interval
               from writers`,
            [tenant, count, until],
          );
        };

        const reads = async () => {
          const result = await db.query<{ n: number }>(
            `select (seq_tup_read + idx_tup_fetch)::int as n
               from pg_stat_xact_user_tables where relid = $1::regclass`,
            [TABLE],
          );

          return z.number().parse(result.rows[0]?.n);
        };

        const liveCount = 2048;
        await fill(live.tenant, liveCount, "1 day");

        for (const [pending, batch, remaining] of [
          [99, 99, 0],
          [100, 100, 0],
          [101, 100, 1],
        ] as const) {
          await fill(due.tenant, pending, "-1 day");
          await db.query(`analyze ${TABLE}`);
          const before = await reads();
          await role(db, "service_role");
          expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([
            { r: batch },
          ]);
          expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([
            { r: remaining },
          ]);
          expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([{ r: 0 }]);
          await role(db, null);
          expect((await reads()) - before).toBeLessThan(liveCount);
          await expect(rows(db, due.tenant)).resolves.toEqual([]);
        }

        await expect(rows(db, live.tenant)).resolves.toHaveLength(liveCount);
      });
    });

    it("bounds receipt cleanup for active writers and leaves live IDs protected (AC28-Q26-03)", async () => {
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const reservation = randomUUID();
        const base = await reserve(db, missionary, reservation);
        const current = await save(db, missionary, "Still here", base);
        assert.ok(current.draft);
        await role(db, null);

        const add = async (count: number, days: number) => {
          await db.query(
            `insert into ${OPERATIONS} (tenant_id, user_id, draft_id, operation_id, expires_at)
             select tenant_id, user_id, draft_id, gen_random_uuid(), now() + make_interval(days => $3)
             from ${TABLE}, generate_series(1, $2::int) where user_id = $1`,
            [missionary.user, count, days],
          );
        };

        const reads = async () => {
          const result = await db.query<{ n: number }>(
            `select (seq_tup_read + idx_tup_fetch)::int as n
             from pg_stat_xact_user_tables where relid = $1::regclass`,
            [OPERATIONS],
          );

          return z.number().parse(result.rows[0]?.n);
        };

        const liveCount = 2048;
        await add(liveCount, 1);

        for (const pending of [99, 100, 101]) {
          await add(pending, -1);
          await db.query(`analyze ${OPERATIONS}`);
          const before = await reads();
          await role(db, "service_role");
          expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([
            { r: Math.min(pending, 100) },
          ]);
          expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([
            { r: Math.max(0, pending - 100) },
          ]);
          await role(db, null);
          expect((await reads()) - before).toBeLessThan(liveCount);
        }

        await add(101, -1);
        const before = await reads();
        await expect(
          save(db, missionary, "", current.draft.revision, reservation),
        ).resolves.toMatchObject({ outcome: "conflict" });

        const saved = await save(
          db,
          missionary,
          "Again",
          current.draft.revision,
        );

        assert.ok(saved.draft);
        await role(db, null);
        expect((await reads()) - before).toBeLessThan(liveCount);
        await role(db, "service_role");
        expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([{ r: 99 }]);
        await expect(read(db, missionary)).resolves.toMatchObject({
          draft: saved.draft,
        });
      });
    });

    it.each([false, true])(
      "starts a fresh draft after a shorter period ends, even with older receipts pending cleanup (%s)",
      async (cleanup) => {
        await inTx(db, async () => {
          const { missionary } = await guideOrg(db);
          await setPeriod(db, DAYS);
          const operation = randomUUID();
          const old = await first(db, missionary, "Long", operation);
          await setPeriod(db, 1);
          const last = await save(db, missionary, "Short", old.revision);
          assert.ok(last.draft);
          await age(db, missionary, "2 days");

          if (cleanup) {
            await role(db, "service_role");
            await db.query(DELETE_EXPIRED);
          }

          await expect(rows(db, missionary.tenant)).resolves.toHaveLength(
            cleanup ? 0 : 1,
          );
          const fresh = await reserve(db, missionary, operation);
          await expect(
            save(db, missionary, "Old", last.draft.revision),
          ).resolves.toMatchObject({
            outcome: "conflict",
            blank_revision: fresh,
          });
          const renewed = await save(db, missionary, "New", fresh);
          assert.ok(renewed.draft);
          await expect(
            save(db, missionary, "Other", renewed.draft.revision, operation),
          ).resolves.toMatchObject({
            outcome: "conflict",
            draft: renewed.draft,
          });
        });
      },
    );

    it("skips a locked replacement and cleans up another organization without waiting (AC28-Q26-03)", async () => {
      await withWriters(async (one, two, writer) => {
        await one.query("BEGIN");
        await first(one, writer, "Expired");
        await age(one, writer, "91 days");
        await one.query("COMMIT");
        await one.query("BEGIN");
        const replacement = await first(one, writer, "New");

        await inTx(two, async () => {
          const other = await guideOrg(two);
          await first(two, other.missionary, "Also expired");
          await age(two, other.missionary, "91 days");
          await two.query("set local lock_timeout = '1s'");
          await role(two, "service_role");
          expect((await attempt(two, DELETE_EXPIRED)).rows).toEqual([{ r: 2 }]);
          await expect(rows(two, other.tenant)).resolves.toEqual([]);
        });

        await one.query("COMMIT");
        await expect(openReadOnly(two, writer)).resolves.toMatchObject({
          draft: replacement,
        });
      });
    });

    it("expires reservations and clear receipts before cleanup and never revives either after cleanup", async () => {
      await inTx(db, async () => {
        const { missionary, tenant } = await guideOrg(db);
        const peer = await member(db, tenant, "missionary");
        const live = await member(db, tenant, "missionary");
        await setPeriod(db, DAYS);
        const reservation = randomUUID();
        const abandoned = await reserve(db, missionary, reservation);
        const old = await first(db, peer, "Private");
        const operation = randomUUID();
        const clear = () => save(db, peer, "", old.revision, operation);
        const { blank_revision: blank } = await clear();
        assert.ok(blank);
        const kept = await reserve(db, live);
        await age(db, missionary, "91 days");
        await age(db, peer, "91 days");

        const expired = {
          outcome: "conflict",
          days: DAYS,
          draft: null,
          operation_id: null,
        };

        const late = () => save(db, missionary, "Late", abandoned);

        for (const writer of [missionary, peer]) {
          await expect(read(db, writer)).resolves.toEqual({
            outcome: "offered",
            days: DAYS,
            draft: null,
          });
        }

        await expect(late()).resolves.toEqual(expired);
        await expect(clear()).resolves.toEqual(expired);
        await expect(save(db, peer, "Late", blank)).resolves.toEqual(expired);
        await role(db, "service_role");
        expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([{ r: 4 }]);
        expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([{ r: 0 }]);
        await expect(rows(db, tenant)).resolves.toEqual([
          { user_id: live.user, body: "" },
        ]);
        expect((await read(db, live)).blank_revision).toBe(kept);
        await expect(late()).resolves.toEqual(expired);
        await expect(clear()).resolves.toEqual(expired);
        const fresh = await reserve(db, missionary, reservation);
        expect(fresh).not.toBe(abandoned);
        await expect(reserve(db, peer)).resolves.not.toBe(blank);
        await expect(late()).resolves.toEqual({
          ...expired,
          blank_revision: fresh,
          operation_id: reservation,
        });
      });
    });

    it.each([false, true])(
      "an expired reservation retry creates only a new blank and old writes still conflict with cleanup set to %s",
      async (cleanup) => {
        await inTx(db, async () => {
          const { missionary, tenant } = await guideOrg(db);
          await setPeriod(db, DAYS);
          const reservation = randomUUID();
          const original = await reserve(db, missionary, reservation);
          const operation = randomUUID();

          const write = () =>
            save(db, missionary, "Old writing", original, operation);

          const { draft } = await write();
          assert.ok(draft);
          const clearId = randomUUID();
          const clear = () => save(db, missionary, "", draft.revision, clearId);
          const cleared = await clear();
          assert.ok(cleared.blank_revision);
          await age(db, missionary, "91 days");

          if (cleanup) {
            await role(db, "service_role");
            await db.query(DELETE_EXPIRED);
          }

          await expect(rows(db, tenant)).resolves.toHaveLength(cleanup ? 0 : 1);
          await expect(write()).resolves.toEqual({
            outcome: "conflict",
            days: DAYS,
            draft: null,
            operation_id: null,
          });
          const fresh = await reserve(db, missionary, reservation);
          expect(fresh).not.toBe(original);
          expect(fresh).not.toBe(cleared.blank_revision);
          const blank = await stored(db, missionary);

          const conflict = {
            outcome: "conflict",
            days: DAYS,
            draft: null,
            blank_revision: fresh,
            operation_id: reservation,
          };

          await expect(write()).resolves.toEqual(conflict);
          await expect(clear()).resolves.toEqual(conflict);
          await expect(
            save(db, missionary, "Late", cleared.blank_revision),
          ).resolves.toEqual(conflict);
          await expect(stored(db, missionary)).resolves.toEqual(blank);
          await expect(rows(db, tenant)).resolves.toEqual([
            { user_id: missionary.user, body: "" },
          ]);
        });
      },
    );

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
          expect((await attempt(db, DELETE_EXPIRED)).rows).toEqual([{ r: 2 }]);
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
        const operation = randomUUID();
        const old = await first(db, org.missionary, "Before", operation);
        const draft = await first(db, peer, "Of a colleague");
        await setPeriod(db, null);
        const { missionary } = org;

        await expect(save(db, missionary, "", null)).resolves.toEqual({
          outcome: "not_offered",
        });
        await expect(
          save(
            db,
            missionary,
            "Before",
            (await stored(db, missionary)).expected_revision,
            operation,
          ),
        ).resolves.toMatchObject({
          outcome: "saved",
          draft: old,
        });
        await expect(read(db, missionary)).resolves.toEqual({
          outcome: "offered",
          days: DAYS,
          read_only: true,
          draft: old,
        });
        await expect(
          save(db, missionary, "Before, and more", old.revision),
        ).resolves.toEqual({ outcome: "not_offered" });
        await expect(save(db, missionary, "", draft.revision)).resolves.toEqual(
          {
            outcome: "conflict",
            days: DAYS,
            draft: old,
            operation_id: operation,
          },
        );
        await expect(rows(db, org.tenant)).resolves.toHaveLength(2);
        const cleared = randomUUID();
        const clear = () => save(db, missionary, "", old.revision, cleared);
        const deleted = await clear();
        const marker = await stored(db, missionary);
        expect(deleted).toEqual({
          outcome: "saved",
          days: DAYS,
          draft: null,
          blank_revision: marker.revision,
        });
        await expect(clear()).resolves.toEqual(deleted);
        await expect(stored(db, missionary)).resolves.toEqual(marker);
        await expect(rows(db, org.tenant)).resolves.toEqual([
          { user_id: missionary.user, body: "" },
          { user_id: peer.user, body: "Of a colleague" },
        ]);
        await expect(offered(db, missionary)).resolves.toBe(false);
        await expect(read(db, missionary)).resolves.toEqual({
          outcome: "not_offered",
        });
        await expect(save(db, missionary, "New", null)).resolves.toEqual({
          outcome: "not_offered",
        });
        await expect(save(db, missionary, "", null)).resolves.toEqual({
          outcome: "not_offered",
        });
        await expect(
          save(db, missionary, "New", marker.revision),
        ).resolves.toEqual({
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
        expect(
          (
            await db.query(`select 1 from ${OPERATIONS} where user_id = $1`, [
              missionary.user,
            ])
          ).rows,
        ).toEqual([]);
      });
    });

    it("serializes simultaneous reservations, saves and duplicate deliveries on the same revision", async () => {
      await withWriters(async (one, two, writer) => {
        const together = async (
          a: string,
          b: string,
          on: string | null,
          duplicate = false,
        ) => {
          await one.query("BEGIN");
          await two.query("BEGIN");
          const pid = await pidOf(two);
          const operation = randomUUID();
          const won = await save(one, writer, a, on, operation);

          const waiting = save(
            two,
            writer,
            b,
            on,
            duplicate ? operation : randomUUID(),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await one.query("COMMIT");
          const other = await waiting;
          await two.query("COMMIT");

          return { won, other, operation };
        };

        const reservation = await together("", "", null);
        assert.ok(reservation.won.revision);
        expect(reservation.won.outcome).toBe("ready");
        expect(reservation.other).toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: null,
          blank_revision: reservation.won.revision,
          operation_id: reservation.operation,
        });

        const created = await together(
          "First window",
          "Second window",
          reservation.won.revision,
        );

        assert.ok(created.won.draft);
        expect(created.won.outcome).toBe("saved");
        expect(created.other).toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: created.won.draft,
          operation_id: created.operation,
        });

        const changed = await together(
          "Same",
          "Same",
          created.won.draft.revision,
        );

        assert.ok(changed.won.draft);
        expect(changed.other).toEqual({
          outcome: "conflict",
          days: DAYS,
          draft: changed.won.draft,
          operation_id: changed.operation,
        });

        const duplicate = await together(
          "Last",
          "Last",
          changed.won.draft.revision,
          true,
        );

        expect(duplicate.won.outcome).toBe("saved");
        expect(duplicate.other).toEqual(duplicate.won);
        await expect(rows(db, writer.tenant)).resolves.toEqual([
          { user_id: writer.user, body: "Last" },
        ]);
      });
    });

    it("serializes the period and the save in either commit order", async () => {
      await withWriters(async (one, two, writer) => {
        await one.query("BEGIN");
        await two.query("BEGIN");
        const pid = await pidOf(two);
        const old = await first(one, writer, "Stored first");
        const removing = setPeriod(two, null);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await one.query("COMMIT");
        await removing;
        await two.query("COMMIT");

        await setPeriod(db, DAYS);
        await one.query("BEGIN");
        await two.query("BEGIN");
        await setPeriod(one, null);
        const waiting = save(two, writer, "Late", old.revision);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await one.query("COMMIT");
        await expect(waiting).resolves.toEqual({ outcome: "not_offered" });
        await two.query("COMMIT");
        await expect(rows(db, writer.tenant)).resolves.toEqual([
          { user_id: writer.user, body: "Stored first" },
        ]);
      });
    });

    it.each([false, true])(
      "checks expiry after a row wait with cleanup set to %s",
      async (cleanup) => {
        await withWriters(async (one, two, writer) => {
          await one.query("BEGIN");
          const base = await reserve(one, writer);
          const operation = randomUUID();
          await save(one, writer, "Now expired", base, operation);
          await one.query("COMMIT");
          await one.query("BEGIN");
          await age(one, writer, "91 days");

          if (cleanup) {
            await role(one, "service_role");
            await one.query(DELETE_EXPIRED);
          }

          await two.query("BEGIN");
          const pid = await pidOf(two);
          const retry = save(two, writer, "Now expired", base, operation);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await one.query("COMMIT");
          await expect(retry).resolves.toEqual({
            outcome: "conflict",
            days: DAYS,
            draft: null,
            operation_id: null,
          });
          await expect(read(two, writer)).resolves.toEqual({
            outcome: "offered",
            days: DAYS,
            draft: null,
          });
          await two.query("COMMIT");
          await expect(rows(db, writer.tenant)).resolves.toHaveLength(
            cleanup ? 0 : 1,
          );
        });
      },
    );

    it("dates a live edit after a receipt wait and replays exactly that save (AC28-Q15-03)", async () => {
      await withWriters(async (one, two, writer) => {
        await one.query("BEGIN");
        const original = await first(one, writer, "First");
        await role(one, null);
        await one.query(
          `update ${OPERATIONS} set expires_at = now() - interval '1 day' where user_id = $1`,
          [writer.user],
        );
        await one.query("COMMIT");
        await one.query("BEGIN");
        await role(one, "service_role");
        expect((await one.query(DELETE_EXPIRED)).rows).toEqual([{ r: 1 }]);
        await two.query("BEGIN");
        const pid = await pidOf(two);
        const operation = randomUUID();

        const write = () =>
          save(two, writer, "Later", original.revision, operation);

        const waiting = write();
        await expect(blockedBy(db, pid)).resolves.toBe(true);

        const release = await one.query<{ at: string }>(
          "select clock_timestamp()::text as at",
        );

        await one.query("COMMIT");
        const saved = await waiting;
        expect(saved.outcome).toBe("saved");
        await expect(write()).resolves.toEqual(saved);
        await two.query("COMMIT");

        const actual = await db.query(
          `select saved_at >= $2 as after_wait, kept_until - saved_at = interval '90 days' as full_period
             from ${TABLE} where user_id = $1`,
          [writer.user, release.rows[0]?.at],
        );

        expect(actual.rows).toEqual([{ after_wait: true, full_period: true }]);
      });
    });

    it.each([
      { action: "an edit", body: "Later", days: DAYS },
      { action: "an unchanged save", body: "First", days: DAYS },
      { action: "a clear after withdrawal", body: "", days: null },
    ])(
      "refuses $action that waits on receipt cleanup past expiry (AC28-Q15-03)",
      async ({ body, days }) => {
        await withWriters(async (one, two, writer) => {
          await one.query("BEGIN");
          const original = await first(one, writer, "First");
          await age(one, writer, "91 days");
          await setPeriod(one, days);
          await one.query(
            `update ${TABLE}
                set kept_until = statement_timestamp() + interval '2 seconds',
                    saved_at = statement_timestamp() + interval '2 seconds' - interval '90 days'
              where user_id = $1`,
            [writer.user],
          );
          const before = await stored(one, writer);
          await one.query("COMMIT");

          await one.query("BEGIN");
          await role(one, "service_role");
          expect((await one.query(DELETE_EXPIRED)).rows).toEqual([{ r: 1 }]);
          await two.query("BEGIN");
          const pid = await pidOf(two);
          const operation = randomUUID();

          const write = () =>
            save(two, writer, body, original.revision, operation);

          const waiting = write();
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await db.query(
            `select pg_sleep_until(kept_until) from ${TABLE} where user_id = $1`,
            [writer.user],
          );
          await one.query("COMMIT");

          const refused =
            days === null
              ? { outcome: "not_offered" }
              : { outcome: "conflict", days, draft: null, operation_id: null };

          await expect(waiting).resolves.toEqual(refused);
          await expect(write()).resolves.toEqual(refused);
          await two.query("COMMIT");
          await expect(stored(db, writer)).resolves.toEqual(before);

          const receipts = await db.query(
            `select operation_id from ${OPERATIONS} where user_id = $1`,
            [writer.user],
          );

          expect(receipts.rows).toEqual([]);

          await one.query("BEGIN");
          await role(one, "service_role");
          expect((await one.query(DELETE_EXPIRED)).rows).toEqual([{ r: 1 }]);
          await one.query("COMMIT");
          await inTx(two, async () => {
            await expect(write()).resolves.toEqual(refused);
            await expect(rows(two, writer.tenant)).resolves.toEqual([]);
          });
        });
      },
    );

    it("refuses a lost reply when the writer's assignment is revoked before the retry", async () => {
      await withWriters(async (one, two, writer) => {
        await one.query("BEGIN");
        const base = await reserve(one, writer);
        const operation = randomUUID();
        const saved = await save(one, writer, "Private", base, operation);
        expect(saved.outcome).toBe("saved");
        await one.query("COMMIT");

        await one.query("BEGIN");
        await one.query(
          "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
          [writer.assignment],
        );
        await two.query("BEGIN");
        const pid = await pidOf(two);

        const retry = refusedSave(
          two,
          writer,
          "Private",
          base,
          writer.tenant,
          operation,
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await one.query("COMMIT");
        await expect(retry).resolves.toMatchObject({ code: "42501" });
        await expect(refusedRead(two, writer)).resolves.toMatchObject({
          code: "42501",
        });
        await two.query("COMMIT");
      });
    });

    it("refuses rollback with actual writing, even if expired, and allows empty markers alone", async () => {
      const down = migrationBody(ROLLBACK);
      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        await first(db, missionary, "Still private");
        await role(db, null);
        await db.query("savepoint before_down");
        await expect(db.query(down)).rejects.toMatchObject({ code: "55000" });
        await db.query("rollback to savepoint before_down");
        await age(db, missionary, "91 days");
        await expect(db.query(down)).rejects.toMatchObject({ code: "55000" });
      });

      await inTx(db, async () => {
        const { missionary } = await guideOrg(db);
        await setPeriod(db, DAYS);
        const saved = await first(db, missionary, "Gone");
        await save(db, missionary, "", saved.revision);
        await role(db, null);
        await db.query(down);

        const result = await db.query(
          `select to_regclass('private.check_in_drafts') as drafts,
                  to_regclass('private.check_in_draft_operations') as operations,
                  to_regclass('private.check_in_draft_period') as period,
                  to_regprocedure('private.share_lock_check_in_draft_period()') as helper,
                  to_regprocedure('public.save_check_in_draft(uuid,text,uuid,uuid)') as wrapper,
                  to_regprocedure('tenant_guard.save_check_in_draft(uuid,text,uuid,uuid)') as command`,
        );

        expect(result.rows).toEqual([
          {
            drafts: null,
            operations: null,
            period: null,
            helper: null,
            wrapper: null,
            command: null,
          },
        ]);
      });
    });
  },
);
