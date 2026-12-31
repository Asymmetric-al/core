import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect, it } from "vitest";
import { z } from "zod";

import { guideOrg, member } from "../issue-2147/starting-guide-harness";
import { attempt, inTx, role } from "../issue-2681/wp8a-rest2a-harness";
import {
  DAYS,
  DELETE_EXPIRED,
  OPERATIONS,
  TABLE,
  age,
  first,
  offered,
  openReadOnly,
  read,
  reserve,
  rows,
  save,
  setPeriod,
  stored,
} from "./private-check-in-harness";
import type { WithWriters } from "./private-check-in-harness";

export function registerRetentionTests(db: Client, withWriters: WithWriters) {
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

      const saved = await save(db, missionary, "Again", current.draft.revision);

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
      await expect(save(db, missionary, "", draft.revision)).resolves.toEqual({
        outcome: "conflict",
        days: DAYS,
        draft: old,
        operation_id: operation,
      });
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
      await db.query("delete from auth.users where id = $1", [missionary.user]);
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
}
