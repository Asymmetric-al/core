import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { staffCancelArgs } from "../../../../packages/api/src/admin/recurring/service";
import {
  claimArgs,
  reportArgs,
} from "../../../../packages/api/src/donate/recurring-operations/run";
import { subscriptionApplyArgs } from "../../../../packages/api/src/stripe/payment-event-types";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { donorAssignment } from "../issue-2671/n5-2-signed-in-checkout-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  inTx,
  outcomeOf,
  person,
  requiredFixture,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
} from "./wp8a-rest1-harness";

import type { Side, Staff } from "./wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const HOUR = 3600;
const MONTH = 30 * 24 * HOUR;

const LIVE_REPORTS = [
  "active",
  "past_due",
  "trialing",
  "paused",
  "unpaid",
] as const;

const STOP_RECORD = [
  "public.audit_logs",
  "public.mission_control_tasks",
  "public.recurring_groups",
  "public.recurring_occurrences",
  "public.recurring_provider_ops",
];

type Gift = {
  side: Side;
  donor: Staff;
  group: string;
  leg: string;
  sub: string;
};

const sid = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;

describe.skipIf(!ADMIN_URL)(
  "WP12-A39: a late provider report never restarts a monthly gift that was asked to stop or has ended",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const seededTenants = new Set<string>();
    const seededUsers = new Set<string>();

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function rows(sql: string, params: unknown[] = []) {
      await db.query("RESET ROLE");

      return readRows((await db.query(sql, params)).rows);
    }

    async function tenantRows(tenants: string[], only?: string[]) {
      const tables = await rows(
        `SELECT format('%I.%I', n.nspname, c.relname) AS name
           FROM pg_catalog.pg_class AS c
           JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
           JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
          WHERE c.relkind = 'r' AND a.attname = 'tenant_id' AND NOT a.attisdropped
            AND n.nspname IN ('public', 'private', 'authz')`,
      );

      const names = tables
        .map((table) => readText(table.name))
        .filter((name) => !only || only.includes(name));

      expect(names.length).toBeGreaterThanOrEqual(only?.length ?? 1);

      const [found] = await rows(
        `SELECT jsonb_object_agg(name, content) FILTER (WHERE content IS NOT NULL) AS held
           FROM (${names
             .map(
               (name) =>
                 `SELECT '${name}' AS name, jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) AS content
                    FROM ${name} AS t WHERE t.tenant_id::text = ANY($1::text[])`,
             )
             .join(" UNION ALL ")}) AS held`,
        [tenants],
      );

      return readRow(requiredFixture(found).held ?? {});
    }

    const stopRecord = (side: Side) => tenantRows([side.tenant], STOP_RECORD);

    async function organizations() {
      const { A, B } = await seedTwoTenants(db);
      seededTenants.add(A.tenant).add(B.tenant);

      return { A, B };
    }

    async function financeStaff(side: Side) {
      const finance = await staff(db, side, "finance");
      seededUsers.add(finance.user);

      return finance;
    }

    async function now() {
      const [clock] = await rows(
        "SELECT extract(epoch FROM date_trunc('second', now()))::int AS at",
      );

      return readInteger(requiredFixture(clock).at);
    }

    async function monthlyGift(
      side: Side,
      options: { status?: string; sub?: string; cents?: number } = {},
    ): Promise<Gift> {
      const status = options.status ?? "active";
      const cents = options.cents ?? 2750;
      const login = await person(db, side, { link: true, donor: true });
      seededUsers.add(login.user);

      const donor = {
        user: login.user,
        tenant: side.tenant,
        assignment: await donorAssignment(db, side.tenant, login.user),
      };

      const group = randomUUID();
      const cohort = randomUUID();
      const leg = randomUUID();
      const line = randomUUID();
      const epoch = randomUUID();
      const sub = options.sub ?? sid("sub");

      await rows(
        `INSERT INTO public.recurring_groups
           (id, tenant_id, party_id, donor_id, legal_entity_id, binding_id, provider_account_id, livemode,
            currency, cadence, cover_fees, pm_class, is_anonymous, surface, key_digest, req_digest,
            needs_proof, commitment_status, commitment_revision)
         VALUES ($1, $2, $3, $4, $5, $6, $7, false, 'usd', 'monthly', false, 'card', false, 'donor_account',
                 $1::uuid::text, 'digest', false, $8, 1)`,
        [
          group,
          side.tenant,
          login.party,
          login.donor,
          side.entity,
          side.binding,
          side.account,
          status,
        ],
      );
      await rows(
        `INSERT INTO public.recurring_lines
           (id, tenant_id, group_id, legal_entity_id, line_num, fund_id, is_fee_cover, status)
         VALUES ($1, $2, $3, $4, 1, $5, false, 'active')`,
        [line, side.tenant, group, side.entity, side.fund],
      );
      await rows(
        `INSERT INTO public.recurring_line_terms
           (tenant_id, group_id, line_id, term_rev, version_num, fund_id, is_fee_cover, amount_cents,
            effective_date, by_kind)
         VALUES ($1, $2, $3, 1, 1, $4, false, $5, current_date, 'intake')`,
        [side.tenant, group, line, side.fund, cents],
      );
      await rows(
        `INSERT INTO public.recurring_cohorts
           (id, tenant_id, group_id, binding_id, provider_account_id, livemode, customer_id, ctrl_state, cohort_rev)
         VALUES ($1, $2, $3, $4, $5, false, $6, 'managed', 1)`,
        [cohort, side.tenant, group, side.binding, side.account, sid("cus")],
      );
      await rows(
        `INSERT INTO public.recurring_schedule_epochs
           (id, tenant_id, cohort_id, epoch_num, cadence, giving_tz, anchor_date, anchor_day, effective_date)
         VALUES ($1, $2, $3, 1, 'monthly', 'UTC', current_date, extract(day FROM current_date), current_date)`,
        [epoch, side.tenant, cohort],
      );
      await rows(
        `INSERT INTO public.recurring_execution_legs
           (id, tenant_id, cohort_id, leg_index, binding_epoch, provider_account_id, livemode, sub_id,
            p_status, last_event_at, is_current)
         VALUES ($1, $2, $3, 1, 1, $4, false, $5, $6, to_timestamp($7), true)`,
        [
          leg,
          side.tenant,
          cohort,
          side.account,
          sub,
          status === "pending" ? "incomplete" : status,
          (await now()) - 24 * HOUR,
        ],
      );
      await rows(
        `INSERT INTO public.recurring_item_bindings
           (tenant_id, leg_id, line_id, item_id, active_cents, is_current)
         VALUES ($1, $2, $3, $4, $5, true)`,
        [side.tenant, leg, line, sid("si"), cents],
      );
      await rows(
        `INSERT INTO public.recurring_occurrences
           (tenant_id, cohort_id, leg_id, epoch_id, term_rev, occ_num, scheduled_date, expected_cents, status)
         VALUES ($1, $2, $3, $4, 1, 1, current_date + 30, $5, 'scheduled')`,
        [side.tenant, cohort, leg, epoch, cents],
      );

      return { side, donor, group, leg, sub };
    }

    async function asService(sql: string, params: unknown[]) {
      await rows("SELECT set_config('app.current_tenant_id', '', true)");
      await role(db, "service_role");
      const answer = await attempt(db, sql, params);
      await role(db, null);

      return outcomeOf(answer);
    }

    async function report(
      gift: Gift,
      status: string,
      hours: number,
      type = "customer.subscription.updated",
    ) {
      const created = (await now()) + hours * HOUR;

      const stored = await storeEvent(db, gift.side, {
        type,
        created,
        payload: (event) => ({
          ...event,
          data: {
            object: {
              id: gift.sub,
              object: "subscription",
              status,
              livemode: false,
              items: {
                object: "list",
                data: [
                  {
                    object: "subscription_item",
                    current_period_start: created,
                    current_period_end: created + MONTH,
                  },
                ],
              },
              cancellation_details: { reason: null },
            },
          },
        }),
      });

      const claimed = await claimEvent(db, stored.id);

      const args = subscriptionApplyArgs(
        stored.id,
        readInteger(claimed.attempt),
      );

      return await asService(
        "SELECT public.apply_subscription_state(p_event => $1::uuid, p_attempt => $2::integer) AS r",
        [args.p_event, args.p_attempt],
      );
    }

    async function legOf(gift: Gift) {
      const [leg] = await rows(
        `SELECT p_status, extract(epoch FROM last_event_at - date_trunc('second', now()))::int / 3600.0 AS hours
           FROM public.recurring_execution_legs WHERE tenant_id = $1 AND id = $2`,
        [gift.side.tenant, gift.leg],
      );

      const found = requiredFixture(leg);

      return { status: found.p_status, hours: Number(found.hours) };
    }

    async function groupOf(gift: Gift) {
      const [group] = await rows(
        `SELECT commitment_status AS status, commitment_revision AS revision, cancel_kind, cancel_user_id,
                cancel_at IS NOT NULL AS stop_recorded, ended_at IS NOT NULL AS ended, ended_reason
           FROM public.recurring_groups WHERE tenant_id = $1 AND id = $2`,
        [gift.side.tenant, gift.group],
      );

      return requiredFixture(group);
    }

    async function donorStops(gift: Gift) {
      const answer = outcomeOf(
        await asCaller(
          db,
          gift.donor,
          "SELECT public.cancel_recurring(p_tenant => $1, p_group => $2, p_rev => 1, p_key => $3) AS r",
          [gift.side.tenant, gift.group, randomUUID()],
        ),
      );

      expect(answer).toMatchObject({
        group_id: gift.group,
        status: "stop_pending",
      });
      await expect(groupOf(gift)).resolves.toEqual({
        status: "stop_pending",
        revision: 2,
        cancel_kind: "donor",
        cancel_user_id: gift.donor.user,
        stop_recorded: true,
        ended: false,
        ended_reason: null,
      });

      return readText(answer.op_id);
    }

    async function staffStops(gift: Gift, finance: Staff) {
      const args = staffCancelArgs(gift.side.tenant, gift.group, {
        reason: "Donor phoned the office",
        revision: 1,
        key: randomUUID(),
      });

      const answer = outcomeOf(
        await asCaller(
          db,
          finance,
          "SELECT public.cancel_recurring_staff($1, $2, $3, $4, $5) AS r",
          [args.p_tenant, args.p_group, args.p_reason, args.p_rev, args.p_key],
        ),
      );

      expect(answer).toMatchObject({
        outcome: "stop_requested",
        status: "stop_pending",
      });
      await expect(groupOf(gift)).resolves.toEqual({
        status: "stop_pending",
        revision: 2,
        cancel_kind: "staff",
        cancel_user_id: finance.user,
        stop_recorded: true,
        ended: false,
        ended_reason: null,
      });

      return readText(answer.op_id);
    }

    async function providerConfirms(gift: Gift, op: string) {
      const claim = claimArgs(op);

      const claimed = await asService(
        "SELECT public.claim_recurring_op($1, $2) AS r",
        [claim.p_op, claim.p_lease],
      );

      const done = reportArgs(op, readInteger(claimed.attempt), {
        result: "succeeded",
        providerObjectId: gift.sub,
        status: "canceled",
      });

      await expect(
        asService("SELECT public.record_recurring_op_result($1, $2, $3) AS r", [
          done.p_op,
          done.p_attempt,
          JSON.stringify(done.p_res),
        ]),
      ).resolves.toMatchObject({ status: "linked" });
    }

    async function listed(who: Staff, sql: string, params: unknown[]) {
      const answer = await asCaller(db, who, sql, params);
      expect(answer, `${answer.code} ${answer.message}`).toMatchObject({
        ok: true,
      });

      return readRows([answer.rows[0]?.r].flat()).map((gift) => [
        gift.group_id,
        gift.status,
      ]);
    }

    const portalList = (gift: Gift) =>
      listed(
        gift.donor,
        "SELECT public.donor_recurring_commitments($1, 50) AS r",
        [gift.side.tenant],
      );

    const liveList = (gift: Gift) =>
      listed(
        gift.donor,
        "SELECT public.donor_live_recurring_commitments($1, 50) AS r",
        [gift.side.tenant],
      );

    const staffList = (finance: Staff, status: string | null = null) =>
      listed(
        finance,
        "SELECT public.staff_recurring_commitments($1, NULL, $2, 50) AS r",
        [finance.tenant, status],
      );

    describe("a donor's own stop", () => {
      it.each(["active", "past_due"])(
        "stays pending for the donor and staff when an active report follows the stop of a gift that was %s",
        (status) =>
          inTx(db, async () => {
            const { A } = await organizations();
            const finance = await financeStaff(A);
            const gift = await monthlyGift(A, { status });
            await donorStops(gift);
            const before = await stopRecord(A);

            const answer = await report(gift, "active", 1);

            await expect(groupOf(gift)).resolves.toMatchObject({
              status: "stop_pending",
            });
            await expect(stopRecord(A)).resolves.toEqual(before);
            expect(answer).toMatchObject({
              outcome: "applied",
              status: "stop_pending",
            });
            await expect(legOf(gift)).resolves.toEqual({
              status: "active",
              hours: 1,
            });

            const pending = [[gift.group, "stop_pending"]];
            await expect(portalList(gift)).resolves.toEqual(pending);
            await expect(liveList(gift)).resolves.toEqual(pending);
            await expect(staffList(finance)).resolves.toEqual(pending);
            await expect(staffList(finance, "active")).resolves.toEqual([]);
          }),
      );

      it.each(LIVE_REPORTS)(
        "survives a later %s report and ends when the provider reports the cancellation",
        (status) =>
          inTx(db, async () => {
            const { A } = await organizations();
            const gift = await monthlyGift(A);
            await donorStops(gift);
            const before = await stopRecord(A);

            await report(gift, status, 1);

            await expect(groupOf(gift)).resolves.toMatchObject({
              status: "stop_pending",
            });
            await expect(stopRecord(A)).resolves.toEqual(before);
            await expect(legOf(gift)).resolves.toEqual({ status, hours: 1 });

            await expect(report(gift, "canceled", 2)).resolves.toMatchObject({
              outcome: "applied",
              status: "cancelled",
            });
            await expect(groupOf(gift)).resolves.toEqual({
              status: "cancelled",
              revision: 3,
              cancel_kind: "donor",
              cancel_user_id: gift.donor.user,
              stop_recorded: true,
              ended: true,
              ended_reason: "donor_cancelled",
            });
            await expect(portalList(gift)).resolves.toEqual([
              [gift.group, "cancelled"],
            ]);
            await expect(liveList(gift)).resolves.toEqual([]);
          }),
      );
    });

    it("a staff stop stays pending in each organization when an active report follows it, and changes nothing in the other", () =>
      inTx(db, async () => {
        const { A, B } = await organizations();
        const sub = sid("sub");
        const giftA = await monthlyGift(A, { sub, cents: 2750 });
        const giftB = await monthlyGift(B, { sub, cents: 4125 });
        const running = await monthlyGift(B, { cents: 6310 });
        const financeA = await financeStaff(A);
        const financeB = await financeStaff(B);
        await staffStops(giftA, financeA);
        await staffStops(giftB, financeB);

        for (const [mine, theirs] of [
          [giftA, giftB],
          [giftB, giftA],
        ] as const) {
          const stop = await stopRecord(mine.side);
          const other = await tenantRows([theirs.side.tenant]);

          expect(Object.keys(other)).toEqual(
            expect.arrayContaining([
              "public.recurring_groups",
              "public.recurring_provider_ops",
            ]),
          );
          await expect(groupOf(theirs)).resolves.toMatchObject({
            status: "stop_pending",
          });

          const answer = await report(mine, "active", 1);

          await expect(groupOf(mine)).resolves.toMatchObject({
            status: "stop_pending",
          });
          await expect(stopRecord(mine.side)).resolves.toEqual(stop);
          await expect(tenantRows([theirs.side.tenant])).resolves.toEqual(
            other,
          );
          expect(answer).toMatchObject({
            outcome: "applied",
            group_id: mine.group,
            status: "stop_pending",
          });
          await expect(legOf(mine)).resolves.toEqual({
            status: "active",
            hours: 1,
          });
        }

        await expect(staffList(financeA)).resolves.toEqual([
          [giftA.group, "stop_pending"],
        ]);
        await expect(staffList(financeB, "stop_pending")).resolves.toEqual([
          [giftB.group, "stop_pending"],
        ]);
        await expect(staffList(financeB, "active")).resolves.toEqual([
          [running.group, "active"],
        ]);
        await expect(portalList(giftA)).resolves.toEqual([
          [giftA.group, "stop_pending"],
        ]);
      }));

    describe("a monthly gift that has ended", () => {
      const endings: [string, string, (gift: Gift) => Promise<void>][] = [
        [
          "the provider's report of a donor's stop",
          "donor_cancelled",
          async (gift) => {
            await donorStops(gift);
            await report(gift, "canceled", 2);
          },
        ],
        [
          "the provider's deletion report of a donor's stop",
          "donor_cancelled",
          async (gift) => {
            await donorStops(gift);
            await report(gift, "canceled", 2, "customer.subscription.deleted");
          },
        ],
        [
          "the provider's answer to a staff stop",
          "staff_cancelled",
          async (gift) => {
            const op = await staffStops(gift, await financeStaff(gift.side));
            await providerConfirms(gift, op);
          },
        ],
        [
          "failed collection with no stop requested",
          "provider_unpaid",
          async (gift) => {
            await report(gift, "unpaid", 2);
          },
        ],
      ];

      it.each(endings)(
        "by %s stays ended (%s) whatever live report comes next, newer or older",
        (_name, reason, end) =>
          inTx(db, async () => {
            const { A } = await organizations();
            const finance = await financeStaff(A);
            const gift = await monthlyGift(A);
            await end(gift);
            await expect(groupOf(gift)).resolves.toMatchObject({
              status: "cancelled",
              ended: true,
              ended_reason: reason,
            });
            const before = await stopRecord(A);
            const leg = await legOf(gift);

            for (const [status, hours, newer] of [
              ["active", 48, true],
              ["past_due", 49, true],
              ["trialing", 50, true],
              ["active", -1, false],
            ] as const) {
              expect(hours > leg.hours).toBe(newer);

              const answer = await report(gift, status, hours);

              await expect(groupOf(gift)).resolves.toMatchObject({
                status: "cancelled",
              });
              await expect(stopRecord(A)).resolves.toEqual(before);
              expect(answer).toMatchObject({
                outcome: "stale",
                status: "cancelled",
              });
              await expect(legOf(gift)).resolves.toEqual(leg);
            }

            await expect(portalList(gift)).resolves.toEqual([
              [gift.group, "cancelled"],
            ]);
            await expect(liveList(gift)).resolves.toEqual([]);
            await expect(staffList(finance)).resolves.toEqual([
              [gift.group, "cancelled"],
            ]);
          }),
      );
    });

    it("a donor's stop made while the organization is suspended stays pending through an active report, during the suspension and after it", () =>
      inTx(db, async () => {
        const { A } = await organizations();
        const finance = await financeStaff(A);
        const gift = await monthlyGift(A);

        const setStatus = (status: string) =>
          rows("UPDATE public.tenants SET status = $2 WHERE id = $1", [
            A.tenant,
            status,
          ]);

        await setStatus("suspended");
        await donorStops(gift);
        const before = await stopRecord(A);
        const pending = [[gift.group, "stop_pending"]];

        for (const [status, hours] of [
          ["suspended", 1],
          ["active", 2],
        ] as const) {
          await setStatus(status);
          const answer = await report(gift, "active", hours);

          await expect(groupOf(gift)).resolves.toMatchObject({
            status: "stop_pending",
          });
          await expect(stopRecord(A)).resolves.toEqual(before);
          expect(answer).toMatchObject({
            outcome: "applied",
            status: "stop_pending",
          });
          await expect(legOf(gift)).resolves.toEqual({
            status: "active",
            hours,
          });
          await expect(liveList(gift)).resolves.toEqual(pending);
        }

        await expect(portalList(gift)).resolves.toEqual(pending);
        await expect(staffList(finance)).resolves.toEqual(pending);
      }));

    describe("a gift nobody asked to stop", () => {
      it.each(["past_due", "pending"])(
        "becomes active when an active report arrives while it is %s, and another donor's pending stop does not move",
        (status) =>
          inTx(db, async () => {
            const { A } = await organizations();
            const finance = await financeStaff(A);
            const gift = await monthlyGift(A, { status, cents: 2750 });
            const stopping = await monthlyGift(A, { cents: 4125 });
            await donorStops(stopping);
            const stopped = await groupOf(stopping);

            const answer = await report(gift, "active", 1);

            await expect(groupOf(gift)).resolves.toEqual({
              status: "active",
              revision: 2,
              cancel_kind: null,
              cancel_user_id: null,
              stop_recorded: false,
              ended: false,
              ended_reason: null,
            });
            expect(answer).toMatchObject({
              outcome: "applied",
              status: "active",
            });
            await expect(legOf(gift)).resolves.toEqual({
              status: "active",
              hours: 1,
            });
            await expect(portalList(gift)).resolves.toEqual([
              [gift.group, "active"],
            ]);
            await expect(staffList(finance, "active")).resolves.toEqual([
              [gift.group, "active"],
            ]);
            await expect(groupOf(stopping)).resolves.toEqual(stopped);
          }),
      );

      it("goes past due and recovers as the provider reports each state", () =>
        inTx(db, async () => {
          const { A } = await organizations();
          const gift = await monthlyGift(A);

          await expect(report(gift, "past_due", 1)).resolves.toMatchObject({
            outcome: "applied",
            status: "past_due",
          });
          await expect(portalList(gift)).resolves.toEqual([
            [gift.group, "past_due"],
          ]);
          await expect(report(gift, "active", 2)).resolves.toMatchObject({
            outcome: "applied",
            status: "active",
          });
          await expect(portalList(gift)).resolves.toEqual([
            [gift.group, "active"],
          ]);
        }));
    });

    it("leaves no organization, sign-in or tenant row behind", async () => {
      const tenants = [...seededTenants];

      await expect(tenantRows(tenants)).resolves.toEqual({});
      await expect(
        rows("SELECT id FROM public.tenants WHERE id = ANY($1::uuid[])", [
          tenants,
        ]),
      ).resolves.toEqual([]);
      await expect(
        rows("SELECT id FROM auth.users WHERE id = ANY($1::uuid[])", [
          [...seededUsers],
        ]),
      ).resolves.toEqual([]);
    });
  },
);
