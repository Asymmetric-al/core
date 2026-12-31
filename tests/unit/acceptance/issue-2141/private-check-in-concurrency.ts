import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect, it } from "vitest";

import {
  blockedBy,
  inTx,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { blockedOrSettled } from "../shared/postgres";
import {
  DAYS,
  DELETE_EXPIRED,
  OPERATIONS,
  TABLE,
  age,
  first,
  read,
  refusedRead,
  refusedSave,
  reserve,
  rows,
  save,
  setPeriod,
  stored,
} from "./private-check-in-harness";
import type { WithWriters } from "./private-check-in-harness";

async function queueWriteOnLiveDraft(
  db: Client,
  writer: Staff,
  pid: number,
  write: () => ReturnType<typeof save>,
) {
  const holder = await pidOf(db);
  await db.query("BEGIN");

  try {
    await db.query(
      `declare live_draft cursor for
         select revision from ${TABLE} where tenant_id = $1 and user_id = $2 for update`,
      [writer.tenant, writer.user],
    );
    expect((await db.query("fetch next from live_draft")).rowCount).toBe(1);
    const waiting = write();
    await expect(blockedOrSettled(db, waiting, pid, holder)).resolves.toBe(
      true,
    );

    await db.query(
      `update ${TABLE}
          set kept_until = statement_timestamp() + interval '500 milliseconds',
              saved_at = statement_timestamp() + interval '500 milliseconds' - interval '90 days'
        where current of live_draft;
       commit`,
    );

    return { waiting };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export function registerConcurrencyTests(db: Client, withWriters: WithWriters) {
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
        await setPeriod(one, days);
        await one.query(
          `update ${OPERATIONS} set expires_at = now() - interval '1 day' where user_id = $1`,
          [writer.user],
        );
        await one.query("COMMIT");

        await one.query("BEGIN");
        const cleanupPid = await pidOf(one);
        await role(one, "service_role");
        expect((await one.query(DELETE_EXPIRED)).rows).toEqual([{ r: 1 }]);
        await two.query("BEGIN");
        const pid = await pidOf(two);
        const operation = randomUUID();

        const write = () =>
          save(two, writer, body, original.revision, operation);

        const { waiting } = await queueWriteOnLiveDraft(db, writer, pid, write);

        const before = await stored(db, writer);
        await expect(
          blockedOrSettled(db, waiting, pid, cleanupPid),
        ).resolves.toBe(true);
        await db.query(
          `select pg_sleep_until(kept_until) from ${TABLE} where user_id = $1`,
          [writer.user],
        );

        const wait = await db.query(
          `select l.waitstart < d.kept_until as live_at_wait,
                    d.kept_until <= clock_timestamp() as expired,
                    $3 = any(pg_blocking_pids(l.pid)) as held_by_cleanup
               from pg_locks l cross join ${TABLE} d
              where d.user_id = $1 and l.pid = $2
                and l.locktype = 'transactionid' and not l.granted`,
          [writer.user, pid, cleanupPid],
        );

        expect(wait.rows).toEqual([
          { live_at_wait: true, expired: true, held_by_cleanup: true },
        ]);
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
}
