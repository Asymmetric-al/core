import { randomUUID } from "node:crypto";
import * as pg from "pg";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { isObject } from "../../helpers/workflow-values";
import {
  readInteger,
  readRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";
import {
  answer,
  createStripeProviderFake,
} from "../../../fixtures/stripe-provider-fake";
import { readCommand } from "../issue-2681/postgres-result";
import { firstMonthlyCheckout } from "./monthly-checkout-fixture";
import { recurringCommand } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import {
  claimArgs,
  reportArgs,
  runRecurringOperation,
} from "../../../../packages/api/src/donate/recurring-operations/run";
import { createStripeRecurringAdapter } from "../../../../packages/api/src/donate/recurring-operations/stripe-adapter";
import {
  invoiceApplyArgs,
  subscriptionApplyArgs,
} from "../../../../packages/api/src/stripe/payment-event-types";
import {
  CORE_DONOR_NAME,
  donorAssignment,
  world,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  endClean,
  existingDonor,
  inTx,
  person,
  role,
  staff,
  storeEvent,
} from "../issue-2681/wp8a-rest1-harness";

import type { Database, Json } from "@asym/database/types";
import type { MoneyScheduleRpc } from "../../../../packages/api/src/donate/money-schedule";
import type { RecurringProviderAnswer } from "../../../../packages/api/src/donate/recurring-contract";
import type { StripeProviderFake } from "../../../fixtures/stripe-provider-fake";
import type { Side } from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const T0 = 1_800_000_000;
const MONTH = 30 * 86_400;

const sid = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;

type Caller = { user: string; tenant: string; assignment: string };

type Gift = {
  group: string;
  sub: string;
  customer: string;
  item: string;
  firstInvoice: string;
  firstIntent: string;
};

type Command = keyof Database["public"]["Functions"];

const liveRow = z.object({
  group_id: z.uuid(),
  status: z.string(),
  revision: z.int().nonnegative(),
  amount_cents: z.int(),
  can_edit: z.boolean(),
});

function fakeFetch(fake: StripeProviderFake): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    const reply = await fake.transport.makeRequest(
      url.hostname,
      url.port || "443",
      `${url.pathname}${url.search}`,
      request.method,
      Object.fromEntries(request.headers.entries()),
      await request.text(),
      url.protocol.replace(":", ""),
      10_000,
    );

    return Response.json(await reply.toJSON(), {
      status: reply.getStatusCode(),
      headers: reply.getHeaders(),
    });
  };
}

describe.skipIf(!ADMIN_URL)(
  "a donor stops their own monthly gift while the organization is suspended (plan 5.5, WP12 Stopping)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    afterAll(() => endClean(db));

    async function call(
      who: Caller,
      name: Command,
      args: Record<string, Json>,
    ) {
      const named = Object.keys(args).map((arg, i) => `${arg} => $${i + 1}`);

      const r = await asCaller(
        db,
        who,
        `SELECT public.${name}(${named.join(", ")}) AS r`,
        Object.values(args).map((v) => (isObject(v) ? JSON.stringify(v) : v)),
      );

      return r.ok
        ? { data: r.rows[0]?.r, error: null }
        : { data: null, error: { code: r.code, message: r.message ?? "" } };
    }

    async function tryService(sql: string, params: unknown[]) {
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id','',true)");
      await role(db, "service_role");
      const r = await attempt(db, sql, params);
      await role(db, null);

      return r;
    }

    async function asService(sql: string, params: unknown[]) {
      const r = await tryService(sql, params);
      expect(r, `${r.code} ${r.message}`).toMatchObject({ ok: true });

      return readCommand(r.rows[0]);
    }

    const serviceRpc: MoneyScheduleRpc = async (fn, args) => {
      const named = Object.keys(args).map((arg, i) => `${arg} => $${i + 1}`);

      const r = await tryService(
        `SELECT public.${fn}(${named.join(", ")}) AS r`,
        Object.values(args).map((v) => (isObject(v) ? JSON.stringify(v) : v)),
      );

      return r.ok
        ? { data: r.rows[0]?.r ?? null, error: null }
        : { data: null, error: { code: r.code, message: r.message ?? "" } };
    };

    async function send(
      op: string,
      reply: (
        claimed: ReturnType<typeof readCommand>,
      ) => RecurringProviderAnswer,
    ) {
      const c = claimArgs(op);

      const claimed = await asService(
        "SELECT public.claim_recurring_op($1,$2) AS r",
        [c.p_op, c.p_lease],
      );

      expect(claimed.outcome).toBe("claimed");
      const r = reportArgs(op, readInteger(claimed.attempt), reply(claimed));

      return await asService(
        "SELECT public.record_recurring_op_result($1,$2,$3) AS r",
        [r.p_op, r.p_attempt, JSON.stringify(r.p_res)],
      );
    }

    function startArgs(
      donor: { user: string; email: string },
      worker: string,
      anchorDate: string,
      key: string,
    ) {
      return recurringCommand(
        CORE_DONOR_NAME,
        {
          key,
          surface: "donor_account",
          mode: "signed_in",
          cadence: "monthly",
          anchorDate,
          paymentMethod: "card",
          isAnonymous: false,
          coverFees: false,
          lines: [{ missionaryId: worker, amountCents: 2500 }],
          contact: { email: donor.email, firstName: "Stop", lastName: "Donor" },
          challengeToken: "test",
        },
        { user_id: donor.user, email: donor.email, email_confirmed: true },
      );
    }

    async function start(
      donor: { user: string; email: string },
      worker: string,
      anchorDate: string,
      key = randomUUID(),
    ) {
      const command = startArgs(donor, worker, anchorDate, key);
      const values = Object.entries<Json | undefined>(command.args);

      return await tryService(
        `SELECT public.${command.fn}(${values.map(([n], i) => `${n} => $${i + 1}`).join(",")}) AS r`,
        values.map(([, v]) => (isObject(v) ? JSON.stringify(v) : v)),
      );
    }

    const products = new Map<string, string>();

    async function invoicePaid(
      side: Side,
      gift: Gift,
      cycle: number,
      amount: number,
    ) {
      const id = cycle === 0 ? gift.firstInvoice : sid("in");
      const begins = T0 + cycle * MONTH;
      const pi = cycle === 0 ? gift.firstIntent : sid("pi");

      const object = {
        id,
        object: "invoice",
        amount_due: amount,
        amount_paid: amount,
        currency: "usd",
        livemode: false,
        customer: gift.customer,
        created: begins,
        billing_reason:
          cycle === 0 ? "subscription_create" : "subscription_cycle",
        parent: {
          type: "subscription_details",
          subscription_details: { subscription: gift.sub },
        },
        lines: {
          object: "list",
          has_more: false,
          data: [
            {
              id: sid("il"),
              object: "line_item",
              amount,
              currency: "usd",
              period: { start: begins, end: begins + MONTH },
              parent: {
                type: "subscription_item_details",
                subscription_item_details: { subscription_item: gift.item },
              },
            },
          ],
        },
      };

      const stored = await storeEvent(db, side, {
        type: "invoice.paid",
        payload: (e) => ({ ...e, data: { object } }),
      });

      const claimed = await claimEvent(db, stored.id);

      const args = invoiceApplyArgs(stored.id, readInteger(claimed.attempt), {
        id,
        object: "invoice",
        payments: {
          object: "list",
          data: [
            {
              id: sid("inpay"),
              object: "invoice_payment",
              status: "paid",
              payment: { type: "payment_intent", payment_intent: pi },
            },
          ],
        },
      });

      return await asService(
        "SELECT public.apply_invoice(p_event => $1::uuid, p_attempt => $2::integer, p_payments => $3::jsonb) AS r",
        [args.p_event, args.p_attempt, JSON.stringify(args.p_payments)],
      );
    }

    async function paidGift(
      side: Side,
      donor: { user: string; email: string },
      worker: string,
    ): Promise<Gift> {
      const key = randomUUID();
      const product = products.get(side.tenant) ?? sid("prod");
      products.set(side.tenant, product);

      const { result } = await firstMonthlyCheckout(db, (anchor) =>
        start(donor, worker, anchor, key),
      );

      expect(result, `${result.code} ${result.message}`).toMatchObject({
        ok: true,
      });

      const group = readText(readCommand(result.rows[0]).group_id);

      const gift: Gift = {
        group,
        sub: sid("sub"),
        customer: sid("cus"),
        item: sid("si"),
        firstInvoice: sid("in"),
        firstIntent: sid("pi"),
      };

      await role(db, null);

      const line = readRowId(
        (
          await db.query(
            "SELECT id FROM public.recurring_lines WHERE tenant_id=$1 AND group_id=$2",
            [side.tenant, group],
          )
        ).rows[0],
      );

      const op = readRowId(
        (
          await db.query(
            "SELECT id FROM public.recurring_provider_ops WHERE group_id=$1 AND request_kind='create_subscription'",
            [group],
          )
        ).rows[0],
      );

      await expect(
        send(op, () => ({
          result: "succeeded",
          providerObjectId: gift.sub,
          subscriptionId: gift.sub,
          customerId: gift.customer,
          productId: product,
          latestInvoiceId: gift.firstInvoice,
          paymentIntentId: gift.firstIntent,
          status: "incomplete",
          items: [{ lineId: line, itemId: gift.item, priceId: sid("price") }],
        })),
      ).resolves.toMatchObject({ status: "linked" });

      await expect(invoicePaid(side, gift, 0, 2500)).resolves.toMatchObject({
        outcome: "applied",
      });

      return gift;
    }

    async function setStatus(tenant: string, status: string) {
      await role(db, null);
      await db.query("UPDATE public.tenants SET status=$2 WHERE id=$1", [
        tenant,
        status,
      ]);
    }

    async function subscriptionEnded(side: Side, gift: Gift) {
      const ended = await storeEvent(db, side, {
        type: "customer.subscription.deleted",
        payload: (event) => ({
          ...event,
          data: {
            object: {
              id: gift.sub,
              object: "subscription",
              status: "canceled",
              customer: gift.customer,
              livemode: false,
              cancellation_details: { reason: "cancellation_requested" },
            },
          },
        }),
      });

      const claimed = await claimEvent(db, ended.id);

      const args = subscriptionApplyArgs(
        ended.id,
        z.number().parse(claimed.attempt),
      );

      return await asService(
        "SELECT public.apply_subscription_state(p_event => $1::uuid, p_attempt => $2::integer) AS r",
        [args.p_event, args.p_attempt],
      );
    }

    async function groupRow(group: string) {
      await role(db, null);

      return readRow(
        (
          await db.query(
            `SELECT commitment_status, commitment_revision, cancel_kind, cancel_user_id,
                    cancel_at IS NOT NULL AS stop_recorded,
                    cancel_at BETWEEN transaction_timestamp() AND clock_timestamp() AS stopped_now,
                    (SELECT count(*)::int FROM public.recurring_provider_ops o
                      WHERE o.group_id=g.id AND o.request_kind='cancel_subscription') AS stops,
                    (SELECT count(*)::int FROM public.donations d
                      JOIN public.recurring_invoices i ON i.tenant_id=d.tenant_id AND i.donation_id=d.id
                      WHERE i.group_id=g.id) AS gifts
               FROM public.recurring_groups g WHERE id=$1`,
            [group],
          )
        ).rows[0],
      );
    }

    async function member(side: Side) {
      const login = await person(db, side, { link: true });

      const caller: Caller = {
        user: login.user,
        tenant: side.tenant,
        assignment: await donorAssignment(db, side.tenant, login.user),
      };

      return { login, caller };
    }

    async function suspendedOrganization() {
      const { A, B, workerA, workerB } = await world(db);
      const owner = await member(A);
      const other = await member(A);
      const outsider = await member(B);
      const mine = await paidGift(A, owner.login, workerA);
      const theirs = await paidGift(A, other.login, workerA);
      const outsiderGift = await paidGift(B, outsider.login, workerB);
      await setStatus(A.tenant, "suspended");

      return {
        A,
        B,
        workerA,
        owner,
        other,
        outsider,
        mine,
        theirs,
        outsiderGift,
      };
    }

    const live = (who: Caller, tenant = who.tenant) =>
      call(who, "donor_live_recurring_commitments", {
        p_tenant: tenant,
        p_limit: 50,
      });

    const cancel = (
      who: Caller,
      group: string,
      rev: number,
      tenant = who.tenant,
    ) =>
      call(who, "cancel_recurring", {
        p_tenant: tenant,
        p_group: group,
        p_rev: rev,
        p_key: randomUUID(),
      });

    it("the donor's own cancel accepts a suspended organization and records the stop at once", () =>
      inTx(db, async () => {
        const { owner, mine, theirs } = await suspendedOrganization();
        const before = await groupRow(mine.group);
        expect(before).toMatchObject({
          commitment_status: "active",
          stop_recorded: false,
        });

        const stop = await cancel(
          owner.caller,
          mine.group,
          readInteger(before.commitment_revision),
        );

        expect(stop).toMatchObject({
          error: null,
          data: {
            group_id: mine.group,
            status: "stop_pending",
            outcome: "queued",
          },
        });

        await expect(groupRow(mine.group)).resolves.toMatchObject({
          commitment_status: "stop_pending",
          cancel_kind: "donor",
          cancel_user_id: owner.caller.user,
          stop_recorded: true,
          stopped_now: true,
          stops: 1,
        });
        await expect(groupRow(theirs.group)).resolves.toMatchObject({
          commitment_status: "active",
          stops: 0,
        });
      }));

    it("a donor of two suspended organizations stops one gift at each, and neither stop reaches the other", () =>
      inTx(db, async () => {
        const { A, B, workerA, workerB } = await world(db);
        const { login, caller: atA } = await member(A);
        const donorAtB = await existingDonor(db, B, { name: "Ada Giver" });
        await db.query(
          `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
           SELECT tenant_id, $2, party_id, 'account_claim' FROM public.donors WHERE id = $1`,
          [donorAtB, login.user],
        );

        const atB: Caller = {
          user: login.user,
          tenant: B.tenant,
          assignment: await donorAssignment(db, B.tenant, login.user),
        };

        const giftA = await paidGift(A, login, workerA);
        const giftB = await paidGift(B, login, workerB);
        await setStatus(A.tenant, "suspended");
        await setStatus(B.tenant, "suspended");

        const listed = async (who: Caller) =>
          liveRow.array().parse((await live(who)).data);

        const [rowA, ...moreA] = await listed(atA);
        const [rowB, ...moreB] = await listed(atB);
        assert.isDefined(rowA);
        assert.isDefined(rowB);
        expect([...moreA, ...moreB]).toEqual([]);
        expect([rowA.group_id, rowB.group_id]).toEqual([
          giftA.group,
          giftB.group,
        ]);
        const untouched = await groupRow(giftB.group);
        expect(untouched).toMatchObject({
          commitment_status: "active",
          stops: 0,
          gifts: 1,
        });

        await expect(
          cancel(atA, giftB.group, rowB.revision),
        ).resolves.toMatchObject({ data: null, error: { code: "P0002" } });

        const stopped = {
          commitment_status: "stop_pending",
          stop_recorded: true,
          stops: 1,
        };

        await expect(
          cancel(atA, giftA.group, rowA.revision),
        ).resolves.toMatchObject({
          error: null,
          data: { group_id: giftA.group, status: "stop_pending" },
        });
        await expect(groupRow(giftA.group)).resolves.toMatchObject(stopped);
        await expect(groupRow(giftB.group)).resolves.toEqual(untouched);
        await expect(listed(atB)).resolves.toEqual([rowB]);

        await expect(
          cancel(atB, giftB.group, rowB.revision),
        ).resolves.toMatchObject({
          error: null,
          data: { group_id: giftB.group, status: "stop_pending" },
        });
        await expect(groupRow(giftB.group)).resolves.toMatchObject(stopped);
        await expect(groupRow(giftA.group)).resolves.toMatchObject(stopped);

        const fake = createStripeProviderFake();
        vi.stubGlobal("fetch", fakeFetch(fake));

        for (const [side, gift, who] of [
          [A, giftA, atA],
          [B, giftB, atB],
        ] as const) {
          fake.script(
            answer({
              status: 200,
              body: {
                id: gift.sub,
                object: "subscription",
                livemode: false,
                status: "canceled",
                customer: gift.customer,
              },
            }),
          );
          await role(db, null);

          const { rows } = await db.query(
            "SELECT id FROM public.recurring_provider_ops WHERE group_id=$1 AND request_kind='cancel_subscription'",
            [gift.group],
          );

          await expect(
            runRecurringOperation({
              rpc: serviceRpc,
              adapter: createStripeRecurringAdapter({
                secretKey: "sk_test_provider_fake",
              }),
              opId: readRowId(rows[0]),
            }),
          ).resolves.toMatchObject({ status: "linked" });
          await expect(subscriptionEnded(side, gift)).resolves.toMatchObject({
            group_id: gift.group,
            status: "cancelled",
          });
          await expect(listed(who)).resolves.toEqual([]);
          await expect(listed(atB)).resolves.toHaveLength(who === atA ? 1 : 0);
        }

        expect(
          fake.requests().map(({ path, account }) => [path, account]),
        ).toEqual(
          [[A, giftA] as const, [B, giftB] as const].map(([side, gift]) => [
            `/v1/subscriptions/${gift.sub}?invoice_now=false&prorate=false`,
            side.account,
          ]),
        );
      }));

    const suspendedAssignments = (who: Caller) =>
      asCaller(
        db,
        who,
        "SELECT id, tenant_id, role FROM public.current_user_suspended_donor_assignments()",
      );

    it("names the signed-in donor's own assignment in a suspended organization, and nobody else's", () =>
      inTx(db, async () => {
        const { A, owner, outsider } = await suspendedOrganization();
        const finance = await staff(db, A, "finance");

        await expect(suspendedAssignments(owner.caller)).resolves.toMatchObject(
          {
            ok: true,
            rows: [
              {
                id: owner.caller.assignment,
                tenant_id: A.tenant,
                role: "donor",
              },
            ],
          },
        );

        for (const who of [outsider.caller, finance]) {
          await expect(suspendedAssignments(who)).resolves.toMatchObject({
            ok: true,
            rows: [],
          });
        }

        await setStatus(A.tenant, "active");
        await expect(suspendedAssignments(owner.caller)).resolves.toMatchObject(
          {
            ok: true,
            rows: [],
          },
        );
      }));

    it("the one read lists only the signed-in donor's live monthly gifts, with the stop as the only action", () =>
      inTx(db, async () => {
        const { owner, mine } = await suspendedOrganization();
        const first = await live(owner.caller);
        expect(first.error).toBeNull();
        const rows = liveRow.array().parse(first.data);

        expect(rows).toEqual([
          {
            group_id: mine.group,
            status: "active",
            revision: rows[0]?.revision ?? -1,
            amount_cents: 2500,
            can_edit: false,
          },
        ]);

        await cancel(owner.caller, mine.group, rows[0]?.revision ?? -1);
        const after = liveRow.array().parse((await live(owner.caller)).data);
        expect(after.map((r) => [r.group_id, r.status])).toEqual([
          [mine.group, "stop_pending"],
        ]);
      }));

    it("refuses another donor's gift, a donor of another organization, a revoked membership and a link that does not reach the gift", () =>
      inTx(db, async () => {
        const { A, B, owner, other, outsider, mine, theirs, outsiderGift } =
          await suspendedOrganization();

        const rev = readInteger(
          (await groupRow(theirs.group)).commitment_revision,
        );

        await expect(
          cancel(owner.caller, theirs.group, rev),
        ).resolves.toMatchObject({
          data: null,
          error: { code: "P0002" },
        });
        await expect(
          cancel(owner.caller, outsiderGift.group, rev),
        ).resolves.toMatchObject({ data: null, error: { code: "P0002" } });

        await expect(
          cancel(outsider.caller, mine.group, rev, A.tenant),
        ).resolves.toMatchObject({ data: null, error: { code: "42501" } });
        await expect(
          cancel({ ...outsider.caller, tenant: A.tenant }, mine.group, rev),
        ).resolves.toMatchObject({ data: null, error: { code: "42501" } });
        await expect(
          live({ ...outsider.caller, tenant: A.tenant }),
        ).resolves.toMatchObject({ data: null, error: { code: "42501" } });
        expect(B.tenant).not.toBe(A.tenant);

        const unlinked = await member(A);
        const bare = await person(db, A, {});

        const bareCaller: Caller = {
          user: bare.user,
          tenant: A.tenant,
          assignment: await donorAssignment(db, A.tenant, bare.user),
        };

        for (const who of [unlinked.caller, bareCaller]) {
          await expect(live(who)).resolves.toEqual({ data: [], error: null });
          await expect(cancel(who, mine.group, rev)).resolves.toMatchObject({
            data: null,
            error: { code: "P0002" },
          });
        }

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active=false, revoked_at=now() WHERE id=$1",
          [other.caller.assignment],
        );
        await expect(
          cancel(other.caller, theirs.group, rev),
        ).resolves.toMatchObject({
          data: null,
          error: { code: "42501" },
        });
        await expect(live(other.caller)).resolves.toMatchObject({
          data: null,
          error: { code: "42501" },
        });

        for (const group of [mine.group, theirs.group, outsiderGift.group]) {
          await expect(groupRow(group)).resolves.toMatchObject({
            commitment_status: "active",
            stops: 0,
          });
        }
      }));

    it("keeps every other donor read and command, and the staff stop, refused while the organization is suspended", () =>
      inTx(db, async () => {
        const { A, owner, workerA, mine } = await suspendedOrganization();

        const rev = readInteger(
          (await groupRow(mine.group)).commitment_revision,
        );

        const refused = { data: null, error: { code: "42501" } };

        await expect(
          call(owner.caller, "donor_recurring_commitments", {
            p_tenant: A.tenant,
            p_limit: 50,
          }),
        ).resolves.toMatchObject(refused);
        await expect(
          call(owner.caller, "change_recurring_amount", {
            p_tenant: A.tenant,
            p_group: mine.group,
            p_line: randomUUID(),
            p_cents: 3000,
            p_fee: 0,
            p_rev: rev,
            p_key: randomUUID(),
          }),
        ).resolves.toMatchObject(refused);
        await expect(
          call(owner.caller, "prepare_recurring_pm_setup", {
            p_tenant: A.tenant,
            p_group: mine.group,
            p_rev: rev,
          }),
        ).resolves.toMatchObject(refused);

        await expect(
          call(owner.caller, "donor_own_gift_page", {
            p_after: null,
            p_limit: 50,
          }),
        ).resolves.toMatchObject(refused);

        await expect(
          asCaller(
            db,
            owner.caller,
            "SELECT id FROM public.donors WHERE tenant_id=$1",
            [A.tenant],
          ),
        ).resolves.toMatchObject({ ok: true, rows: [] });

        await expect(
          asCaller(
            db,
            owner.caller,
            "SELECT tenant_id FROM public.current_user_assignments()",
          ),
        ).resolves.toMatchObject({ ok: true, rows: [] });

        const { result: started } = await firstMonthlyCheckout(db, (anchor) =>
          start(owner.login, workerA, anchor),
        );

        expect(started).toMatchObject({
          ok: false,
          code: "55000",
          message: "organization_inactive",
        });
        await role(db, null);

        const groups = await db.query(
          "SELECT count(*)::int AS n FROM public.recurring_groups WHERE tenant_id=$1",
          [A.tenant],
        );

        expect(readInteger(readRow(groups.rows[0]).n)).toBe(2);

        const finance = await staff(db, A, "finance");
        await expect(cancel(finance, mine.group, rev)).resolves.toMatchObject(
          refused,
        );
        await expect(live(finance)).resolves.toMatchObject(refused);
        await expect(
          call(finance, "cancel_recurring_staff", {
            p_tenant: A.tenant,
            p_group: mine.group,
            p_reason: "Donor phoned the office",
            p_rev: rev,
            p_key: randomUUID(),
          }),
        ).resolves.toMatchObject(refused);

        await expect(groupRow(mine.group)).resolves.toMatchObject({
          commitment_status: "active",
          stops: 0,
        });
      }));

    it("a closed organization admits no stop and no read", () =>
      inTx(db, async () => {
        const { A } = await world(db);
        const donor = await member(A);
        await expect(live(donor.caller)).resolves.toEqual({
          data: [],
          error: null,
        });
        await setStatus(A.tenant, "suspended");
        await expect(live(donor.caller)).resolves.toEqual({
          data: [],
          error: null,
        });
        await setStatus(A.tenant, "closed");
        await expect(suspendedAssignments(donor.caller)).resolves.toMatchObject(
          {
            ok: true,
            rows: [],
          },
        );
        await expect(live(donor.caller)).resolves.toMatchObject({
          data: null,
          error: { code: "42501" },
        });
        await expect(
          cancel(donor.caller, randomUUID(), 1),
        ).resolves.toMatchObject({
          data: null,
          error: { code: "42501" },
        });
      }));

    it("an active organization behaves as before: the portal read, the one read and the stop", () =>
      inTx(db, async () => {
        const { A, workerA } = await world(db);
        const owner = await member(A);
        const mine = await paidGift(A, owner.login, workerA);

        await expect(
          call(owner.caller, "donor_recurring_commitments", {
            p_tenant: A.tenant,
            p_limit: 50,
          }),
        ).resolves.toMatchObject({
          error: null,
          data: [{ group_id: mine.group, status: "active", can_edit: true }],
        });
        const [row] = liveRow.array().parse((await live(owner.caller)).data);
        expect(row).toMatchObject({
          group_id: mine.group,
          status: "active",
          can_edit: false,
        });

        await expect(
          cancel(owner.caller, mine.group, row?.revision ?? -1),
        ).resolves.toMatchObject({
          error: null,
          data: { group_id: mine.group, status: "stop_pending" },
        });
      }));

    it("a renewal paid after the stop still records its gift; the provider step runs while suspended and the provider's confirmation ends the gift", () =>
      inTx(db, async () => {
        const { A, owner, mine } = await suspendedOrganization();

        const rev = readInteger(
          (await groupRow(mine.group)).commitment_revision,
        );

        const stop = await cancel(owner.caller, mine.group, rev);
        const op = readText(readRow(stop.data).op_id);

        await expect(invoicePaid(A, mine, 1, 2500)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(groupRow(mine.group)).resolves.toMatchObject({
          commitment_status: "stop_pending",
          gifts: 2,
        });

        const fake = createStripeProviderFake();
        fake.script(
          answer({
            status: 200,
            body: {
              id: mine.sub,
              object: "subscription",
              livemode: false,
              status: "canceled",
              customer: mine.customer,
            },
          }),
        );
        vi.stubGlobal("fetch", fakeFetch(fake));

        await expect(
          runRecurringOperation({
            rpc: serviceRpc,
            adapter: createStripeRecurringAdapter({
              secretKey: "sk_test_provider_fake",
            }),
            opId: op,
          }),
        ).resolves.toMatchObject({ status: "linked" });

        expect(
          fake.requests().map((r) => [r.method, r.path, r.account, r.key]),
        ).toEqual([
          [
            "DELETE",
            `/v1/subscriptions/${mine.sub}?invoice_now=false&prorate=false`,
            A.account,
            `rec:${mine.group}:cancel`,
          ],
        ]);

        await expect(subscriptionEnded(A, mine)).resolves.toMatchObject({
          group_id: mine.group,
          status: "cancelled",
        });

        await expect(live(owner.caller)).resolves.toEqual({
          data: [],
          error: null,
        });
      }));
  },
);
