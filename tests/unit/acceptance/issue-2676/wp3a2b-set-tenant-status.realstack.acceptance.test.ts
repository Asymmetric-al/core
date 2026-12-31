import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
  migration,
  read,
} from "../issue-2675/harness";
import type { Outcome } from "../issue-2675/harness";
import { jsonInstant } from "../shared/json-instant";
import { fixtureSessionId } from "../shared/provider-session";
import {
  claim,
  guardIntake,
  paymentIntent,
  report,
  replica,
  seedTwoTenants,
} from "../issue-2681/wp8a-p2r1a-harness";
import { giftIntake, pay, storeEvent } from "../issue-2681/wp8a-rest1-harness";
import {
  readColumn,
  readRequiredRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { readMembershipIds } from "./membership-ids";

const NO_CALLER = "platform: a platform command needs a signed-in caller";
const NOT_OPERATOR = "platform: the caller is not a platform operator";

const NO_SECOND_FACTOR =
  "platform: a platform command needs a session verified with a second factor";

const DENIED = "permission denied for function set_tenant_status";
const SIGNATURE = "(uuid,text,text)";
const FUNCTIONS = ["public.set_tenant_status", "platform.set_tenant_status"];

type Who = {
  sub?: string | null;
  aal?: string;
  headers?: Record<string, string>;
};

function downSqlFromMigration(file: string) {
  const lines = read(file).split(/\r?\n/);
  const start = lines.findIndex((line) => /^--\s*Down\b/i.test(line));
  expect(start, `${file} must declare a -- Down block`).toBeGreaterThanOrEqual(
    0,
  );
  const sqlLines: string[] = [];

  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    assert.isDefined(line);

    if (!line.startsWith("--")) {
      break;
    }

    sqlLines.push(line.replace(/^--\s?/, ""));
  }

  const body = sqlLines.join("\n").trim();
  expect(
    body.length,
    `${file} -- Down block must not be empty`,
  ).toBeGreaterThan(0);

  return body;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2676 WP3a part 2b: platform.set_tenant_status lifecycle transitions (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = readMembershipIds(fixtureIds());

    for (const key of [
      "UOP",
      "UMIS",
      "mMisA",
      "donorA",
      "donorB",
      "misA",
      "misB",
      "donA",
      "donB",
      "leA",
      "fundA",
      "bindA",
      "evtA",
      "postedA",
      "outboxA",
    ]) {
      id[key] = randomUUID();
    }

    const OPERATOR: Who = { sub: "UOP", aal: "aal2" };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    function fixture() {
      const q = (k: string) => `'${id[k]}'`;

      return `${fixtureSql(id)}
        insert into auth.users (id) values (${q("UOP")}), (${q("UMIS")});
        delete from authz.memberships where user_id in (${q("UOP")}, ${q("UMIS")});
        insert into authz.platform_operators (user_id, added_by, reason)
          values (${q("UOP")}, 'acc2676 status', 'WP3a part 2b acceptance operator');
        insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active)
          values (${q("mMisA")}, ${q("UMIS")}, ${q("TA")}, 'missionary', null, false, true);
        insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
          values (${q("leA")}, ${q("TA")}, 'acc2676 A', 'US', 'usd', 'acc2676 A');
        insert into public.funds (id, tenant_id, legal_entity_id, name)
          values (${q("fundA")}, ${q("TA")}, ${q("leA")}, 'General');
        with party as (
          insert into public.parties (id, tenant_id, display_name)
          values (${q("misA")}, ${q("TA")}, 'Missionary Alpha')
          returning id
        )
        insert into public.missionaries (id, tenant_id, profile_id, legal_entity_id, party_id)
          select ${q("misA")}, ${q("TA")}, p.id, ${q("leA")}, party.id
            from public.profiles p, party
           where p.user_id = ${q("UMIS")};
        insert into public.account_links (tenant_id, user_id, party_id, linked_via)
          select m.tenant_id, ${q("UMIS")}, m.party_id, 'profile_backfill'
            from public.missionaries m where m.id = ${q("misA")};
        insert into public.donors (id, tenant_id, party_id, profile_id, name)
          select ${q("donorA")}, ${q("TA")}, public.donor_party_for_insert(${q("TA")}, p.id, null, 'Drew Donor'), p.id, 'Drew Donor'
            from public.profiles p where p.user_id = ${q("UDON")};
        insert into public.account_links (tenant_id, user_id, party_id, linked_via)
          select d.tenant_id, ${q("UDON")}, d.party_id, 'profile_backfill'
            from public.donors d where d.id = ${q("donorA")};
        insert into public.donors (id, tenant_id, party_id, profile_id, name)
          select ${q("donorB")}, ${q("TB")}, public.donor_party_for_insert(${q("TB")}, p.id, null, 'Drew Donor'), p.id, 'Drew Donor'
            from public.profiles p where p.user_id = ${q("UDON")};
        insert into public.account_links (tenant_id, user_id, party_id, linked_via)
          select d.tenant_id, ${q("UDON")}, d.party_id, 'profile_backfill'
            from public.donors d where d.id = ${q("donorB")};
        insert into public.donations (id, tenant_id, donor_id, missionary_id, fund_id, amount, status)
          values (${q("donA")}, ${q("TA")}, ${q("donorA")}, ${q("misA")}, ${q("fundA")}, 2550, 'completed'),
                 (${q("donB")}, ${q("TB")}, ${q("donorB")}, null, null, 1825, 'completed');`;
    }

    async function tx(fn: () => Promise<void>) {
      await db.query("begin");

      try {
        await db.query(fixture());
        await fn();
      } finally {
        await db.query("rollback");
      }
    }

    async function act(
      role: string,
      who: Who,
      sql: string,
      params: unknown[] = [],
    ): Promise<Outcome> {
      await db.query("savepoint acc2676s");

      let rows: unknown[];

      try {
        const sessionId = await fixtureSessionId(
          db,
          role,
          who.sub ? id[who.sub] : null,
          who.headers?.["x-asym-tenant"],
        );

        await db.query(`set local role ${role}`);

        const claims = JSON.stringify({
          session_id: sessionId,
          role,
          sub: who.sub ? id[who.sub] : undefined,
          aal: who.aal || undefined,
        });

        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [claims, who.headers ? JSON.stringify(who.headers) : ""],
        );
        rows = (await db.query(sql, params)).rows;
        await db.query("reset role");
        await db.query("release savepoint acc2676s");
      } catch (error) {
        await db.query("rollback to savepoint acc2676s");
        const err = isRecord(error) ? error : undefined;

        return {
          rows: [],
          code: readText(err?.code ?? "?"),
          message: readText(err?.message ?? String(error)),
        };
      }

      return {
        rows: readRows(rows),
        code: null,
        message: "",
      };
    }

    function callStatus(
      who: Who,
      tenantId: string | null,
      status: string | null,
      reason: string | null,
      fn = "public.set_tenant_status",
      role = "authenticated",
    ) {
      return act(role, who, `select ${fn}($1::uuid, $2::text, $3::text) as r`, [
        tenantId,
        status,
        reason,
      ]);
    }

    async function tenantState(tenantId: string) {
      return readRequiredRow(
        (
          await db.query<{ status: string; updated_at: Date }>(
            "select status, updated_at from public.tenants where id = $1",
            [tenantId],
          )
        ).rows[0],
      );
    }

    async function statusAuditRows(tenantId: string) {
      return readRows(
        (
          await db.query(
            `select tenant_id, user_id, action, resource_type, resource_id, details
             from public.audit_logs
            where tenant_id = $1 and action = 'tenant_status_changed'
            order by created_at, id`,
            [tenantId],
          )
        ).rows,
      );
    }

    it("enforces catalog posture and exact EXECUTE grants for platform and public functions", () =>
      tx(async () => {
        expect(
          (
            await db.query(
              `select p.oid::regprocedure::text as fn,
                      pg_get_userbyid(p.proowner) as owner,
                      p.prosecdef as definer,
                      p.provolatile as volatility,
                      p.proconfig as config,
                      (select coalesce(array_agg(g.name order by g.name), '{}')
                         from (select case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end as name
                                 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner) g) as execute
                 from pg_proc p
                where p.oid in ('platform.set_tenant_status${SIGNATURE}'::regprocedure,
                                'public.set_tenant_status${SIGNATURE}'::regprocedure)
                order by 1`,
            )
          ).rows,
        ).toEqual([
          {
            fn: "platform.set_tenant_status(uuid,text,text)",
            owner: "postgres",
            definer: true,
            volatility: "v",
            config: ['search_path=""'],
            execute: ["authenticated"],
          },
          {
            fn: "set_tenant_status(uuid,text,text)",
            owner: "postgres",
            definer: false,
            volatility: "v",
            config: ['search_path=""'],
            execute: ["authenticated"],
          },
        ]);
      }));

    it("refuses unauthenticated, non-operator, and aal1 operator callers with 42501 before any input check and writes nothing", () =>
      tx(async () => {
        const refusals: [Who, string][] = [
          [{ sub: null }, NO_CALLER],
          [{ sub: null, aal: "aal2" }, NO_CALLER],
          [{ sub: "UDEV", aal: "aal2" }, NOT_OPERATOR],
          [
            {
              sub: "UADM",
              aal: "aal2",
              headers: {
                "x-asym-tenant": id.TA,
                "x-asym-assignment": id.mAdm,
              },
            },
            NOT_OPERATOR,
          ],
          [{ sub: "UOP", aal: "aal1" }, NO_SECOND_FACTOR],
          [{ sub: "UOP" }, NO_SECOND_FACTOR],
        ];

        for (const fn of FUNCTIONS) {
          for (const [who, expectedMessage] of refusals) {
            for (const args of [
              [id.TA, "suspended", "Compliance review"],
              [null, null, null],
            ] as const) {
              const out = await callStatus(who, args[0], args[1], args[2], fn);
              expect([fn, who.sub, who.aal, out.code, out.message]).toEqual([
                fn,
                who.sub,
                who.aal,
                "42501",
                expectedMessage,
              ]);
            }
          }
        }

        for (const role of ["anon", "service_role"]) {
          const out = await callStatus(
            OPERATOR,
            id.TA,
            "suspended",
            "Compliance review",
            "public.set_tenant_status",
            role,
          );

          expect([role, out.code, out.message]).toEqual([
            role,
            "42501",
            DENIED,
          ]);
        }

        expect((await tenantState(id.TA)).status).toBe("active");
        await expect(statusAuditRows(id.TA)).resolves.toEqual([]);
      }));

    it("validates inputs (22023) and missing tenant (P0002) without mutating state", () =>
      tx(async () => {
        const invalidCases: [string | null, string | null, string | null][] = [
          [null, "suspended", "Valid reason"],
          [id.TA, null, "Valid reason"],
          [id.TA, "", "Valid reason"],
          [id.TA, "ACTIVE", "Valid reason"],
          [id.TA, "archived", "Valid reason"],
          [id.TA, "suspended", null],
          [id.TA, "suspended", ""],
          [id.TA, "suspended", " \t\n\u00A0 "],
          [id.TA, "suspended", "r".repeat(501)],
        ];

        for (const [tenantId, status, reason] of invalidCases) {
          const out = await callStatus(OPERATOR, tenantId, status, reason);
          expect(out.code, `${tenantId}/${status}/${reason?.length}`).toBe(
            "22023",
          );
        }

        const missing = await callStatus(
          OPERATOR,
          randomUUID(),
          "suspended",
          "Unknown tenant",
        );

        expect(missing.code).toBe("P0002");
        expect((await tenantState(id.TA)).status).toBe("active");
        await expect(statusAuditRows(id.TA)).resolves.toEqual([]);
      }));

    it("suspends an active tenant, cuts off staff/donor/missionary access while keeping Tenant B unaffected, handles idempotent no-op, and reactivates access (AL-2671: donors and missionaries read their gifts through donor_own_donations and missionary_own_legacy_gifts, which refuse a suspended tenant)", () =>
      tx(async () => {
        const staffA: Who = {
          sub: "UADM",
          headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mAdm },
        };

        const donorA: Who = {
          sub: "UDON",
          headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mDonA },
        };

        const missionaryA: Who = {
          sub: "UMIS",
          headers: {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": readText(id.mMisA),
          },
        };

        const staffB: Who = {
          sub: "UB",
          headers: { "x-asym-tenant": id.TB, "x-asym-assignment": id.mB },
        };

        const donorB: Who = {
          sub: "UDON",
          headers: { "x-asym-tenant": id.TB, "x-asym-assignment": id.mDonB },
        };

        const staffGifts = "select id from public.donations";

        const donorGifts =
          "select gift ->> 'id' as id from jsonb_array_elements(public.donor_own_donations()) as gift";

        const missionaryGifts =
          "select id from public.missionary_own_legacy_gifts()";

        const readersOfA = [
          { caller: staffA, sql: staffGifts, suspendedCode: null },
          { caller: donorA, sql: donorGifts, suspendedCode: "42501" },
          { caller: missionaryA, sql: missionaryGifts, suspendedCode: "42501" },
        ];

        for (const { caller, sql } of readersOfA) {
          const current = await act(
            "authenticated",
            caller,
            "select authz.current_tenant_id() as tid",
          );

          expect(current.code).toBeNull();
          expect(current.rows).toEqual([{ tid: id.TA }]);

          const gifts = await act("authenticated", caller, sql);

          expect(gifts.code).toBeNull();
          expect(gifts.rows).toEqual([{ id: id.donA }]);
        }

        const suspend = await callStatus(
          OPERATOR,
          id.TA,
          "suspended",
          "  Compliance review hold \t",
        );

        expect(suspend.code, suspend.message).toBeNull();
        const suspendedAt: unknown = expect.any(String);

        expect(readColumn(suspend.rows[0], "r")).toEqual({
          tenantId: id.TA,
          previousStatus: "active",
          status: "suspended",
          changed: true,
          updatedAt: suspendedAt,
        });
        const afterSuspend = await tenantState(id.TA);
        expect(afterSuspend.status).toBe("suspended");

        await db.query(
          "update public.tenants set updated_at = '2001-02-03T04:05:06Z' where id = $1",
          [id.TA],
        );

        const noopSuspend = await callStatus(
          OPERATOR,
          id.TA,
          "suspended",
          "Repeated suspend call",
        );

        expect(noopSuspend.code, noopSuspend.message).toBeNull();
        expect(
          readColumn(noopSuspend.rows[0], "r"),
          "AL-2671 lane A4 (wp3a #2): a now() write inside this one transaction equals the suspension's own time, so the repeated call is compared with a time no write in it could produce",
        ).toEqual({
          tenantId: id.TA,
          previousStatus: "suspended",
          status: "suspended",
          changed: false,
          updatedAt: await jsonInstant(db, "2001-02-03T04:05:06Z"),
        });
        expect((await tenantState(id.TA)).updated_at.toISOString()).toBe(
          "2001-02-03T04:05:06.000Z",
        );
        await expect(statusAuditRows(id.TA)).resolves.toEqual([
          {
            tenant_id: id.TA,
            user_id: id.UOP,
            action: "tenant_status_changed",
            resource_type: "tenant",
            resource_id: id.TA,
            details: {
              operator_user_id: id.UOP,
              tenant_id: id.TA,
              previous_status: "active",
              new_status: "suspended",
              reason: "Compliance review hold",
            },
          },
        ]);

        for (const { caller, sql, suspendedCode } of readersOfA) {
          const current = await act(
            "authenticated",
            caller,
            "select authz.current_tenant_id() as tid",
          );

          expect(current.code).toBeNull();
          expect(current.rows).toEqual([{ tid: null }]);

          const gifts = await act("authenticated", caller, sql);

          expect(gifts.code, sql).toBe(suspendedCode);
          expect(gifts.rows, sql).toEqual([]);
        }

        const guardSuspended = await act(
          "tenant_guard",
          staffA,
          `select (tenant_guard.begin_human_command('${id.TA}', 'people.manage_members')).assignment_id`,
        );

        expect(guardSuspended.code).toBe("42501");

        for (const { caller, sql } of [
          { caller: staffB, sql: staffGifts },
          { caller: donorB, sql: donorGifts },
        ]) {
          const current = await act(
            "authenticated",
            caller,
            "select authz.current_tenant_id() as tid",
          );

          expect(current.code).toBeNull();
          expect(current.rows).toEqual([{ tid: id.TB }]);

          const gifts = await act("authenticated", caller, sql);

          expect(gifts.code).toBeNull();
          expect(gifts.rows).toEqual([{ id: id.donB }]);
        }

        const reactivate = await callStatus(
          OPERATOR,
          id.TA,
          "active",
          "Compliance review cleared",
        );

        expect(reactivate.code, reactivate.message).toBeNull();
        const reactivatedAt: unknown = expect.any(String);

        expect(readColumn(reactivate.rows[0], "r")).toEqual({
          tenantId: id.TA,
          previousStatus: "suspended",
          status: "active",
          changed: true,
          updatedAt: reactivatedAt,
        });
        expect((await tenantState(id.TA)).status).toBe("active");

        const guardReactivated = await act(
          "tenant_guard",
          staffA,
          `select (tenant_guard.begin_human_command('${id.TA}', 'people.manage_members')).assignment_id`,
        );

        expect(guardReactivated.code, guardReactivated.message).toBeNull();

        for (const { caller, sql } of readersOfA) {
          const current = await act(
            "authenticated",
            caller,
            "select authz.current_tenant_id() as tid",
          );

          expect(current.code).toBeNull();
          expect(current.rows).toEqual([{ tid: id.TA }]);

          const gifts = await act("authenticated", caller, sql);

          expect(gifts.code).toBeNull();
          expect(gifts.rows).toEqual([{ id: id.donA }]);
        }

        await expect(statusAuditRows(id.TA)).resolves.toHaveLength(2);
      }));

    it("refuses closing while active recurring pledges, unsettled staged gifts, pending correction requests, or pending refund attempts exist, ignores Tenant B obligations, and closes once cleared", () =>
      tx(async () => {
        await db.query(
          `insert into public.donor_pledges (tenant_id, donor_id, amount, status)
           values ($1, $2, 5000, 'active')`,
          [id.TB, id.donorB],
        );

        for (const pledgeStatus of ["active", "past_due", "paused"]) {
          await db.query("savepoint pledge_case");
          await db.query(
            `insert into public.donor_pledges (tenant_id, donor_id, amount, status)
             values ($1, $2, 2500, $3)`,
            [id.TA, id.donorA, pledgeStatus],
          );

          const out = await callStatus(
            OPERATOR,
            id.TA,
            "closed",
            "Offboarding tenant",
          );

          expect([pledgeStatus, out.code, out.message]).toEqual([
            pledgeStatus,
            "40001",
            "tenant_has_active_obligations",
          ]);
          expect((await tenantState(id.TA)).status).toBe("active");
          await db.query("rollback to savepoint pledge_case");
        }

        for (const stagedStatus of [
          "received",
          "needs_review",
          "ready_to_post",
        ]) {
          await db.query("savepoint staged_case");
          const donId = randomUUID();
          await db.query(
            `insert into public.donations (id, tenant_id, donor_id, amount, status)
             values ($1, $2, $3, 1500, 'completed')`,
            [donId, id.TA, id.donorA],
          );
          await db.query(
            `insert into public.staged_gifts (tenant_id, donation_id, donor_id, amount, currency, status)
             values ($1, $2, $3, 1500, 'usd', $4)`,
            [id.TA, donId, id.donorA, stagedStatus],
          );

          const out = await callStatus(
            OPERATOR,
            id.TA,
            "closed",
            "Offboarding tenant",
          );

          expect([stagedStatus, out.code, out.message]).toEqual([
            stagedStatus,
            "40001",
            "tenant_has_active_obligations",
          ]);
          expect((await tenantState(id.TA)).status).toBe("active");
          await db.query("rollback to savepoint staged_case");
        }

        await db.query("savepoint correction_case");
        await db.query(
          `insert into public.contribution_correction_requests (
             tenant_id, donation_id, action_type, reason, source_surface, status
           ) values ($1, $2, 'fund_correction', 'Reassign gift', 'contribution_hub', 'pending')`,
          [id.TA, id.donA],
        );

        const blockedByCorrection = await callStatus(
          OPERATOR,
          id.TA,
          "closed",
          "Offboarding tenant",
        );

        expect([blockedByCorrection.code, blockedByCorrection.message]).toEqual(
          ["40001", "tenant_has_active_obligations"],
        );
        await db.query("rollback to savepoint correction_case");

        await db.query("savepoint refund_claimed_case");
        await db.query(
          `insert into public.contribution_refund_attempts (
             tenant_id, donation_id, idempotency_key, requested_amount, state
           ) values ($1, $2, $3, 1000, 'claimed')`,
          [id.TA, id.donA, `ref-${randomUUID()}`],
        );

        const blockedByClaimedRefund = await callStatus(
          OPERATOR,
          id.TA,
          "closed",
          "Offboarding tenant",
        );

        expect([
          blockedByClaimedRefund.code,
          blockedByClaimedRefund.message,
        ]).toEqual(["40001", "tenant_has_active_obligations"]);
        await db.query("rollback to savepoint refund_claimed_case");

        await db.query("savepoint refund_pending_case");
        await db.query(
          `insert into public.contribution_refund_attempts (
             tenant_id, donation_id, idempotency_key, requested_amount, state, provider_outcome, finalized_at
           ) values ($1, $2, $3, 1000, 'finalized', '{"status":"pending"}'::jsonb, now())`,
          [id.TA, id.donA, `ref-${randomUUID()}`],
        );

        const blockedByPendingRefund = await callStatus(
          OPERATOR,
          id.TA,
          "closed",
          "Offboarding tenant",
        );

        expect([
          blockedByPendingRefund.code,
          blockedByPendingRefund.message,
        ]).toEqual(["40001", "tenant_has_active_obligations"]);
        await db.query("rollback to savepoint refund_pending_case");

        await db.query("savepoint connected_refund_case");
        await db.query(
          `insert into private.gift_refunds (
             tenant_id, donation_id, account, livemode, refund_id, amount, currency, state
           ) values ($1, $2, 'acct_test123', false, 're_pending123', 1000, 'usd', 'pending')`,
          [id.TA, id.donA],
        );

        const blockedByConnectedRefund = await callStatus(
          OPERATOR,
          id.TA,
          "closed",
          "Offboarding tenant",
        );

        expect([
          blockedByConnectedRefund.code,
          blockedByConnectedRefund.message,
        ]).toEqual(["40001", "tenant_has_active_obligations"]);
        await db.query("rollback to savepoint connected_refund_case");

        await db.query("savepoint direct_close_case");

        const directClosed = await callStatus(
          OPERATOR,
          id.TA,
          "closed",
          "Direct close from active",
        );

        expect(directClosed.code, directClosed.message).toBeNull();
        expect(readColumn(directClosed.rows[0], "r")).toMatchObject({
          tenantId: id.TA,
          previousStatus: "active",
          status: "closed",
          changed: true,
        });
        await db.query("rollback to savepoint direct_close_case");

        await db.query(
          `insert into public.donor_pledges (tenant_id, donor_id, amount, status)
           values ($1, $2, 2500, 'cancelled')`,
          [id.TA, id.donorA],
        );
        await db.query(
          `insert into public.contribution_correction_requests (
             tenant_id, donation_id, action_type, reason, source_surface, status
           ) values ($1, $2, 'fund_correction', 'Done', 'contribution_hub', 'approved')`,
          [id.TA, id.donA],
        );
        await db.query(
          `insert into public.contribution_refund_attempts (
             tenant_id, donation_id, idempotency_key, requested_amount, state, provider_outcome, finalized_at
           ) values ($1, $2, $3, 1000, 'finalized', '{"status":"succeeded"}'::jsonb, now())`,
          [id.TA, id.donA, `ref-${randomUUID()}`],
        );

        const suspended = await callStatus(
          OPERATOR,
          id.TA,
          "suspended",
          "Preparing offboarding",
        );

        expect(suspended.code, suspended.message).toBeNull();

        const closed = await callStatus(
          OPERATOR,
          id.TA,
          "closed",
          "Offboarding completed",
        );

        expect(closed.code, closed.message).toBeNull();
        const closedAt: unknown = expect.any(String);

        expect(readColumn(closed.rows[0], "r")).toEqual({
          tenantId: id.TA,
          previousStatus: "suspended",
          status: "closed",
          changed: true,
          updatedAt: closedAt,
        });
        expect((await tenantState(id.TA)).status).toBe("closed");

        const noopClose = await callStatus(
          OPERATOR,
          id.TA,
          "closed",
          "Idempotent retry",
        );

        expect(noopClose.code, noopClose.message).toBeNull();
        expect(readColumn(noopClose.rows[0], "r")).toMatchObject({
          tenantId: id.TA,
          previousStatus: "closed",
          status: "closed",
          changed: false,
        });

        for (const target of ["active", "suspended"]) {
          const refused = await callStatus(
            OPERATOR,
            id.TA,
            target,
            "Attempt to reopen closed tenant",
          );

          expect([target, refused.code, refused.message]).toEqual([
            target,
            "40001",
            "tenant_closed_is_terminal",
          ]);
        }

        expect((await tenantState(id.TA)).status).toBe("closed");
        await expect(statusAuditRows(id.TA)).resolves.toHaveLength(2);
      }));

    async function expectClosure(tenant: string, allowed: boolean) {
      await db.query("savepoint close_attempt");

      const out = await callStatus(
        OPERATOR,
        tenant,
        "closed",
        "End operations",
      );

      const expected = allowed
        ? { result: { tenantId: tenant, status: "closed", changed: true } }
        : { message: "tenant_has_active_obligations" };

      expect(out.code, out.message).toBe(allowed ? null : "40001");
      expect({ result: out.rows[0]?.r, message: out.message }).toMatchObject(
        expected,
      );

      await db.query("rollback to savepoint close_attempt");
    }

    it.each(["pending", "processing", "completed", "abandoned"] as const)(
      "checks a linked PaymentIntent on a %s intake before any gift is staged",
      (status) =>
        tx(async () => {
          const { A } = await seedTwoTenants(db);
          const intake = await guardIntake(db, A);
          const pi = paymentIntent();
          await expect(claim(db, intake.operationId)).resolves.toMatchObject({
            outcome: "claimed",
          });
          await expect(
            report(db, intake.operationId, 1, {
              result: "succeeded",
              provider_object_id: pi,
            }),
          ).resolves.toMatchObject({ outcome: "linked" });
          expect(
            (
              await db.query(
                `update public.donations set status=$2, abandoned_by=case when $2::text='abandoned' then 'staff' end
            where id=$1 and stripe_payment_intent_id=$3 returning status`,
                [intake.donationId, status, pi],
              )
            ).rows,
          ).toEqual([{ status }]);
          expect(
            (
              await db.query(
                "select id from public.staged_gifts where donation_id=$1",
                [intake.donationId],
              )
            ).rows,
          ).toEqual([]);
          await expectClosure(id.TA, true);
          await expectClosure(
            A.tenant,
            status === "completed" || status === "abandoned",
          );
        }),
    );

    it.each([
      "queued",
      "sending",
      "retry_wait",
      "parked",
      "dead_letter",
      "refused",
      "adopted",
      "abandoned",
    ] as const)(
      "checks a %s provider operation independently of donation status",
      (status) =>
        tx(async () => {
          const { A } = await seedTwoTenants(db);
          const intake = await guardIntake(db, A);
          expect(
            (
              await db.query(
                "update public.donations set status='completed' where id=$1",
                [intake.donationId],
              )
            ).rowCount,
          ).toBe(1);

          const queued = status === "queued";
          const claims = queued ? [] : [await claim(db, intake.operationId)];
          expect(claims).toMatchObject(queued ? [] : [{ outcome: "claimed" }]);

          const transitions = queued
            ? []
            : await replica(
                db,
                `update public.donation_saga_outbox set status=$2,
              lease_expires_at=case when $2='sending' then lease_expires_at end,
              outcome_unknown=$2 in ('parked','retry_wait'),
              parked_at=case when $2 in ('parked','adopted','abandoned') then now() end,
              park_reason=case when $2 in ('parked','adopted','abandoned') then 'outcome_unknown' end,
              provider_object_id=case when $2='adopted' then 'pi_adopted' end
              where id=$1 returning status`,
                [intake.operationId, status],
              );

          expect(transitions).toEqual(queued ? [] : [{ status }]);

          await expectClosure(id.TA, true);
          await expectClosure(
            A.tenant,
            ["refused", "adopted", "abandoned"].includes(status),
          );
        }),
    );

    it.each(["pending", "processing", "failed", "dead_letter", "completed"])(
      "checks a %s legacy saga",
      (status) =>
        tx(async () => {
          expect.hasAssertions();
          await db.query(
            `insert into public.donation_saga_outbox(tenant_id,donation_id,donor_id,amount,currency,idempotency_key,status)
          values ($1,$2,$3,2550,'usd',$4,$5)`,
            [id.TA, id.donA, id.donorA, randomUUID(), status],
          );
          await expectClosure(id.TB, true);
          await expectClosure(id.TA, status === "completed");
        }),
    );

    it.each([
      "received",
      "processing",
      "failed",
      "dead_letter",
      "deferred",
      "processed",
      "ignored",
    ])("checks a %s connected-account event", (status) =>
      tx(async () => {
        const { A } = await seedTwoTenants(db);
        const event = await storeEvent(db, A, {});
        expect(
          (
            await db.query(
              `update public.stripe_connect_events set processing_status=$2,
          lease_expires_at=case when $2='processing' then now()+interval '1 minute' end,
          dead_letter_at=case when $2='dead_letter' then now() end where id=$1`,
              [event.id, status],
            )
          ).rowCount,
        ).toBe(1);
        await expectClosure(id.TA, true);
        await expectClosure(
          A.tenant,
          ["processed", "ignored"].includes(status),
        );
      }),
    );

    it.each([
      "received",
      "processing",
      "failed",
      "dead_letter",
      "processed",
      "ignored",
    ])("checks a %s legacy Stripe event", (status) =>
      tx(async () => {
        await expect(
          replica(
            db,
            `insert into public.stripe_raw_events(tenant_id,stripe_event_id,event_type,payload_sha256,processing_status)
          values ($1,$2,'refund.updated',repeat('a',64),$3) returning processing_status`,
            [id.TA, randomUUID(), status],
          ),
        ).resolves.toEqual([{ processing_status: status }]);
        await expectClosure(id.TB, true);
        await expectClosure(id.TA, ["processed", "ignored"].includes(status));
      }),
    );

    it("waits for an unposted dispute loss", () =>
      tx(async () => {
        const { A } = await seedTwoTenants(db);
        const intake = await giftIntake(db, A, { status: "completed" });
        const event = await storeEvent(db, A, {});
        await db.query(
          "update public.stripe_connect_events set processing_status='processed' where id=$1",
          [event.id],
        );
        await db.query(
          "update public.donations set stripe_payment_intent_id=$2 where id=$1",
          [intake.donationId, event.pi],
        );

        const loss = await db.query(
          `insert into public.gift_disputes(tenant_id,donation_id,provider_account_ref,livemode,payment_intent_id,dispute_id,amount_cents,gift_cents,currency,status,last_event_id,observed_at)
        values ($1,$2,$3,false,$4,'dp_loss',100,100,'usd','lost',$5,now()) returning id`,
          [A.tenant, intake.donationId, A.account, event.pi, event.id],
        );

        await expectClosure(A.tenant, false);
        expect(
          (
            await db.query(
              "update public.gift_disputes set loss_posted=true where id=$1",
              [readRowId(loss.rows[0])],
            )
          ).rowCount,
        ).toBe(1);
        await expectClosure(A.tenant, true);
      }));

    it("waits for the exact refund whose local update failed", () =>
      tx(async () => {
        const { A } = await seedTwoTenants(db);
        const { donationId } = await giftIntake(db, A, { status: "completed" });
        await db.query(
          `insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state,provider_reference_id,provider_outcome,finalized_at)
        values ($1,$2,'refund',1000,'finalized','re_expected','{"status":"local_update_failed"}',now())`,
          [A.tenant, donationId],
        );

        const recordRefund = (reference: string) =>
          db.query(
            `insert into private.gift_refunds(tenant_id,donation_id,account,livemode,refund_id,amount,currency,state,posted)
           values ($1,$2,$3,false,$4,1000,'usd','confirmed',true)`,
            [A.tenant, donationId, A.account, reference],
          );

        expect((await recordRefund("re_other")).rowCount).toBe(1);
        await expectClosure(A.tenant, false);
        expect((await recordRefund("re_expected")).rowCount).toBe(1);
        await expectClosure(A.tenant, true);
      }));

    it("recognizes a fully refunded legacy donation only for its recorded refund ID", () =>
      tx(async () => {
        await db.query(
          `insert into public.contribution_refund_attempts
          (tenant_id, donation_id, idempotency_key, requested_amount, state, provider_reference_id, provider_outcome, finalized_at)
          values ($1, $2, 'legacy-refund', 2550, 'finalized', 're_expected', '{"status":"local_update_failed"}', now())`,
          [id.TA, id.donA],
        );
        expect(
          (
            await db.query(
              `update public.donations set status='refunded', refund_amount=amount,
          stripe_refund_ids=array['re_other'] where id=$1`,
              [id.donA],
            )
          ).rowCount,
        ).toBe(1);
        await expectClosure(id.TA, false);
        expect(
          (
            await db.query(
              "update public.donations set stripe_refund_ids=array['re_expected'] where id=$1",
              [id.donA],
            )
          ).rowCount,
        ).toBe(1);
        await expectClosure(id.TA, true);
      }));

    it("allows a full pre-post refund once signed evidence settles the staged gift", () =>
      tx(async () => {
        const { A } = await seedTwoTenants(db);
        const intake = await giftIntake(db, A);
        const { pi } = await pay(db, intake);
        const event = await storeEvent(db, A, { type: "refund.updated", pi });

        const refund = {
          id: "re_beforeposting",
          object: "refund",
          amount: intake.amount,
          currency: "usd",
          status: "succeeded",
          payment_intent: pi,
        };

        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          A.tenant,
        ]);
        expect(
          (
            await db.query(
              "select private.apply_refund_evidence($1,$2,$3,$4,$5,null) as outcome",
              [A.tenant, event.id, refund, intake.donationId, pi],
            )
          ).rows,
        ).toEqual([{ outcome: "confirmed" }]);
        expect(
          (
            await db.query(
              "update public.stripe_connect_events set processing_status='processed' where id=$1",
              [event.id],
            )
          ).rowCount,
        ).toBe(1);
        expect(
          (
            await db.query(
              `select s.status, f.state,f.posted,p.id as posted_gift from public.staged_gifts s
        join private.gift_refunds f using (tenant_id,donation_id) left join public.posted_gifts p using (tenant_id,donation_id)
        where s.tenant_id=$1 and s.donation_id=$2`,
              [A.tenant, intake.donationId],
            )
          ).rows,
        ).toEqual([
          {
            status: "refunded",
            state: "confirmed",
            posted: false,
            posted_gift: null,
          },
        ]);
        await expectClosure(A.tenant, true);
        expect(
          (
            await db.query(
              "update private.gift_refunds set state='pending' where tenant_id=$1 and donation_id=$2",
              [A.tenant, intake.donationId],
            )
          ).rowCount,
        ).toBe(1);
        await expectClosure(A.tenant, false);
      }));

    it("blocks a confirmed unposted refund on a non-refunded staged gift", () =>
      tx(async () => {
        expect.hasAssertions();
        await db.query(
          `insert into public.staged_gifts (tenant_id, donation_id, donor_id, amount, currency, status)
          values ($1, $2, $3, 2550, 'usd', 'failed')`,
          [id.TA, id.donA, id.donorA],
        );
        await expectClosure(id.TA, true);
        await db.query(
          `insert into private.gift_refunds(tenant_id,donation_id,account,livemode,refund_id,amount,currency,state)
        values($1,$2,'acct_test',false,'re_unposted',1000,'usd','confirmed')`,
          [id.TA, id.donA],
        );
        await expectClosure(id.TA, false);
      }));

    it("executes the migration -- Down rollback cleanly inside a rolled-back transaction", () =>
      tx(async () => {
        const downSql = downSqlFromMigration(
          migration("wp3a2b_set_tenant_status"),
        );

        await db.query("savepoint down_check");

        try {
          await db.query(downSql);
          expect(
            (
              await db.query(
                `select to_regprocedure('public.set_tenant_status${SIGNATURE}') as pub,
                        to_regprocedure('platform.set_tenant_status${SIGNATURE}') as plat`,
              )
            ).rows,
          ).toEqual([{ pub: null, plat: null }]);
        } finally {
          await db.query("rollback to savepoint down_check");
        }
      }));
  },
);
