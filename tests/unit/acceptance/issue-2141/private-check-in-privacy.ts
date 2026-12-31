import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect, it } from "vitest";

import { guideOrg, member } from "../issue-2147/starting-guide-harness";
import {
  asCaller,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  DAYS,
  DELETE_EXPIRED,
  OFFERED,
  OPERATIONS,
  READ,
  SAVE,
  TABLE,
  first,
  offered,
  read,
  refusedRead,
  refusedSave,
  reserve,
  rows,
  save,
  setPeriod,
} from "./private-check-in-harness";

export function registerPrivacyTests(db: Client) {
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
          await db.query(`update ${TABLE} set body = '' where user_id <> $1`, [
            missionary.user,
          ])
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
}
