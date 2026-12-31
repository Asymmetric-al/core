import { randomUUID } from "node:crypto";
import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { isObject } from "../../helpers/workflow-values";
import {
  readInteger,
  readRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";
import { readCommand } from "../issue-2681/postgres-result";
import {
  MissionarySupportLine,
  VerifiedDonorCommitment,
} from "../../../../packages/api/src/donate/recurring-contract";
import {
  adoptInvoiceCase,
  cancelCommitmentAsStaff,
  listStaffCommitments,
} from "../../../../packages/api/src/admin/recurring/service";
import { firstMonthlyCheckout } from "./monthly-checkout-fixture";
import { recurringCommand } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import {
  claimArgs,
  reportArgs,
} from "../../../../packages/api/src/donate/recurring-operations/run";
import { readInvoicePayments } from "../../../../packages/api/src/donate/recurring-operations/invoice-payments";
import { donorRecurring } from "../../../../packages/api/src/donor-portal/recurring";
import { supportArgs } from "../../../../packages/api/src/missionary-portal/recurring-support";
import {
  invoiceApplyArgs,
  storedEventPayload,
  subscriptionApplyArgs,
} from "../../../../packages/api/src/stripe/payment-event-types";
import {
  CORE_DONOR_NAME,
  donorAssignment,
  revoke,
  suspend,
  website,
  world,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import { migrationBody } from "../issue-2674/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  endClean,
  inTx,
  person,
  requiredFixture,
  role,
  staff,
  storeEvent,
} from "../issue-2681/wp8a-rest1-harness";
import { deferredFixtures } from "../issue-2681/wp8c2-deferred-harness";

import type { Database, Json } from "@asym/database/types";
import type { DonorRecurringRpc } from "../../../../packages/api/src/donor-portal/recurring";
import type { RecurringSession } from "../../../../packages/api/src/admin/recurring/service";
import type { RecurringProviderAnswer } from "../../../../packages/api/src/donate/recurring-contract";
import type { Side, Staff } from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const T0 = 1_800_000_000;
const MONTH = 30 * 86_400;

type CallerCommand =
  | Parameters<DonorRecurringRpc>[0]
  | Parameters<RecurringSession["rpc"]>[0]
  | "missionary_recurring_support";

const sid = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;

type Method = {
  id: string;
  type: string;
  card?: {
    brand: string;
    last4: string;
    exp_month: number;
    exp_year: number;
  };
};

const cardMethod = (
  brand: string,
  last4: string,
  exp_month: number,
  exp_year: number,
  id = sid("pm"),
): Method => ({
  id,
  type: "card",
  card: { brand, last4, exp_month, exp_year },
});

const shownCard = (
  pm_brand: string | null,
  pm_last4: string | null,
  pm_exp_month: number | null,
  pm_exp_year: number | null,
) => ({ pm_brand, pm_last4, pm_exp_month, pm_exp_year });

const noCard = shownCard(null, null, null, null);

type Gift = {
  group: string;
  sub: string;
  customer: string;
  item: string;
  firstInvoice: string;
  firstIntent: string;
};

describe.skipIf(!ADMIN_URL)("monthly giving from checkout to support", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  const session = (who: Staff) => ({
    rpc: async <Name extends CallerCommand>(
      name: Name,
      args: Database["public"]["Functions"][Name]["Args"],
    ) => {
      const named = Object.keys(args).map((arg, i) => `${arg} => $${i + 1}`);

      const r = await asCaller(
        db,
        who,
        `SELECT public.${name}(${named.join(", ")}) AS r`,
        Object.values(args).map((v) => (isObject(v) ? JSON.stringify(v) : v)),
      );

      return {
        data: r.rows[0]?.r,
        error: r.ok ? null : { code: r.code, message: r.message ?? "" },
      };
    },
  });

  async function tryService(sql: string, params: unknown[]) {
    await role(db, null);
    await db.query("SELECT set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const r = await attempt(db, sql, params);
    await role(db, null);

    return r;
  }

  function serviceValue(r: Awaited<ReturnType<typeof tryService>>) {
    expect(r, `${r.code} ${r.message}`).toMatchObject({ ok: true });

    return readCommand(r.rows[0]);
  }

  async function asService(sql: string, params: unknown[]) {
    return serviceValue(await tryService(sql, params));
  }

  async function opOf(group: string, kind: string) {
    await role(db, null);

    return readRowId(
      (
        await db.query(
          "SELECT id FROM public.recurring_provider_ops WHERE group_id=$1 AND request_kind=$2 ORDER BY cohort_seq DESC LIMIT 1",
          [group, kind],
        )
      ).rows[0],
    );
  }

  async function send(
    op: string,
    answer: (
      claimed: ReturnType<typeof readCommand>,
    ) => RecurringProviderAnswer,
  ) {
    const c = claimArgs(op);

    const claimed = await asService(
      "SELECT public.claim_recurring_op($1,$2) AS r",
      [c.p_op, c.p_lease],
    );

    expect(claimed.outcome).toBe("claimed");
    const r = reportArgs(op, readInteger(claimed.attempt), answer(claimed));

    return {
      claimed,
      recorded: await asService(
        "SELECT public.record_recurring_op_result($1,$2,$3) AS r",
        [r.p_op, r.p_attempt, JSON.stringify(r.p_res)],
      ),
    };
  }

  async function checkout(
    side: Side,
    donor: { user: string; email: string },
    worker: string,
    provider: { customer: string; product: string },
    host = CORE_DONOR_NAME,
  ) {
    const guest = host !== CORE_DONOR_NAME;
    const key = randomUUID();

    const create = (anchorDate: string) => {
      const command = recurringCommand(
        host,
        {
          key,
          surface: guest ? "website" : "donor_account",
          mode: guest ? "guest" : "signed_in",
          cadence: "monthly",
          anchorDate,
          paymentMethod: "card",
          isAnonymous: false,
          coverFees: false,
          lines: [{ missionaryId: worker, amountCents: 2500 }],
          contact: { email: donor.email, firstName: "Walk", lastName: "Donor" },
          challengeToken: "test",
        },
        guest
          ? null
          : { user_id: donor.user, email: donor.email, email_confirmed: true },
      );

      const values = Object.entries<Json | undefined>(command.args);

      return tryService(
        `SELECT public.${command.fn}(${values.map(([n], i) => `${n} => $${i + 1}`).join(",")}) AS r`,
        values.map(([, v]) => (isObject(v) ? JSON.stringify(v) : v)),
      );
    };

    const { result, anchor } = await firstMonthlyCheckout(db, create);
    const started = serviceValue(result);
    const replay = async () => serviceValue(await create(anchor));
    const group = readText(started.group_id);
    const sub = sid("sub");
    const { customer, product } = provider;
    const item = sid("si");
    const firstInvoice = sid("in");
    const firstIntent = sid("pi");

    const line = readRowId(
      (
        await db.query(
          "SELECT id FROM public.recurring_lines WHERE tenant_id=$1 AND group_id=$2",
          [side.tenant, group],
        )
      ).rows[0],
    );

    const created = await send(
      await opOf(group, "create_subscription"),
      () => ({
        result: "succeeded",
        providerObjectId: sub,
        subscriptionId: sub,
        customerId: customer,
        productId: product,
        latestInvoiceId: firstInvoice,
        paymentIntentId: firstIntent,
        status: "incomplete",
        items: [{ lineId: line, itemId: item, priceId: sid("price") }],
      }),
    );

    return {
      paymentState: async ({
        actor = guest ? null : donor.user,
        site = host,
        checkoutKey = key,
        id = group,
        intent = null,
        designation = worker,
        accountOrganization = null,
      }: {
        actor?: string | null;
        site?: string;
        checkoutKey?: string;
        id?: string | null;
        intent?: string | null;
        designation?: string;
        accountOrganization?: string | null;
      } = {}) => {
        const reading = await tryService(
          "SELECT public.checkout_payment_state($1,$2,$3,$4,true,NULL,$5,$6,$7) AS state",
          [
            site,
            checkoutKey,
            id,
            actor,
            designation,
            accountOrganization,
            intent,
          ],
        );

        expect(reading.ok, reading.message).toBe(true);

        return readText(readRow(reading.rows[0]).state);
      },
      started,
      created,
      replay,
      gift: { group, sub, customer, item, firstInvoice, firstIntent },
    };
  }

  async function invoicePaid(
    side: Side,
    gift: Gift,
    cycle: number,
    amount: number,
    due = amount,
    paidWith: { method?: Method; at?: number; saved?: Method | null } = {},
  ) {
    const { method, at, saved = method } = paidWith;
    const id = cycle === 0 ? gift.firstInvoice : sid("in");
    const start = T0 + cycle * MONTH;
    const pi = cycle === 0 ? gift.firstIntent : sid("pi");

    const object = {
      id,
      object: "invoice",
      amount_due: due,
      amount_paid: amount,
      currency: "usd",
      livemode: false,
      customer: gift.customer,
      created: start,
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
            period: { start, end: start + MONTH },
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
      created: at,
      payload: (e) => ({ ...e, data: { object } }),
    });

    const claimed = await claimEvent(db, stored.id);

    const read = await readInvoicePayments(async () => ({
      id,
      object: "invoice",
      parent: {
        subscription_details: {
          subscription: { id: gift.sub, default_payment_method: saved ?? null },
        },
      },
      payments: {
        object: "list",
        data: [
          {
            id: sid("inpay"),
            object: "invoice_payment",
            status: "paid",
            payment: {
              type: "payment_intent",
              payment_intent: method
                ? { id: pi, payment_method: method.id }
                : pi,
            },
          },
        ],
      },
    }));

    const args = invoiceApplyArgs(
      stored.id,
      readInteger(claimed.attempt),
      read,
    );

    return await asService(
      "SELECT public.apply_invoice(p_event => $1::uuid, p_attempt => $2::integer, p_payments => $3::jsonb) AS r",
      [args.p_event, args.p_attempt, JSON.stringify(args.p_payments)],
    );
  }

  async function firstCheckout() {
    const { A, workerA } = await world(db);
    const owner = await person(db, A, { link: true });
    await donorAssignment(db, A.tenant, owner.user);

    const start = await checkout(A, owner, workerA, {
      customer: sid("cus"),
      product: sid("prod"),
    });

    return { A, ...start };
  }

  describe("AL-3627: the card that pays the monthly gift", () => {
    async function donorGift() {
      const { A, workerA } = await world(db);
      const owner = await person(db, A, { link: true });

      const caller = session({
        user: owner.user,
        tenant: A.tenant,
        assignment: await donorAssignment(db, A.tenant, owner.user),
      });

      const { gift } = await checkout(A, owner, workerA, {
        customer: sid("cus"),
        product: sid("prod"),
      });

      let next: Method | undefined;

      const portal = donorRecurring({
        rpc: caller.rpc,
        tenantId: A.tenant,
        adapter: {
          createSetupIntent: async () => ({
            setupIntentId: sid("seti"),
            clientSecret: "fixture",
          }),
          retrieveSetupIntent: async ({ setupIntentId }) => ({
            id: setupIntentId,
            status: "succeeded",
            customer: gift.customer,
            usage: "off_session",
            livemode: false,
            payment_method: {
              ...requiredFixture(next),
              customer: gift.customer,
            },
          }),
        },
      });

      async function changeCard(method: Method, answered?: Method) {
        next = method;
        const { revision } = requiredFixture((await portal.list())[0]);

        const { setupId, setupIntentId } = await portal.setup(gift.group, {
          revision,
        });

        const change = await portal.confirm(gift.group, {
          revision,
          key: randomUUID(),
          setupId,
          setupIntentId,
        });

        await send(change.op_id, () => ({
          result: "succeeded",
          providerObjectId: gift.sub,
          paymentMethod: answered,
        }));
      }

      const storeCardReport = (
        method: Method,
        at: number,
        name = "payment_method.automatically_updated",
      ) =>
        storeEvent(db, A, {
          type: name,
          created: at,
          payload: (event) =>
            readRow(
              storedEventPayload(name, {
                ...event,
                data: {
                  object: {
                    ...method,
                    object: "payment_method",
                    customer: gift.customer,
                    billing_details: { name: "Private Name" },
                    card: { ...method.card, fingerprint: "PrivatePrint" },
                  },
                },
              }),
            ),
        });

      async function applyCardReport(id: string, attemptNo: number) {
        const args = subscriptionApplyArgs(id, attemptNo);

        return await asService(
          "SELECT public.apply_subscription_state(p_event => $1::uuid, p_attempt => $2::integer) AS r",
          [args.p_event, args.p_attempt],
        );
      }

      async function cardReport(...report: Parameters<typeof storeCardReport>) {
        const stored = await storeCardReport(...report);
        const claimed = await claimEvent(db, stored.id);

        return {
          stored,
          result: await applyCardReport(
            stored.id,
            readInteger(claimed.attempt),
          ),
        };
      }

      async function deadLetter(id: string): Promise<number> {
        const maxAttempts = 8;

        for (let attemptNo = 1; attemptNo <= maxAttempts; attemptNo += 1) {
          const claimed = await claimEvent(db, id);

          expect(claimed).toMatchObject({ claimed: true, attempt: attemptNo });

          const failed = await asService(
            "SELECT public.record_provider_event_failure($1::uuid, $2::integer, 'XX000', 'Database unavailable', true, 0) AS r",
            [id, attemptNo],
          );

          expect(failed.outcome).toBe(
            attemptNo === maxAttempts ? "dead_letter" : "failed",
          );
        }

        return maxAttempts;
      }

      const pays = async (
        cycle: number,
        method: Method | undefined,
        at: number,
        saved = method,
      ) => {
        await expect(
          invoicePaid(A, gift, cycle, 2500, 2500, {
            method,
            at,
            saved: saved ?? null,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
      };

      return {
        A,
        gift,
        portal,
        changeCard,
        storeCardReport,
        applyCardReport,
        cardReport,
        deadLetter,
        pays,
      };
    }

    const now = () => Math.floor(Date.now() / 1000);

    it("the first paid month shows the donor the card that paid", () =>
      inTx(db, async () => {
        const { portal, pays } = await donorGift();
        await pays(0, cardMethod("visa", "4242", 1, 2027), now());
        await expect(portal.list()).resolves.toMatchObject([
          shownCard("visa", "4242", 1, 2027),
        ]);
      }));

    it("a confirmed change shows the new card, and no card while its details are unknown", () =>
      inTx(db, async () => {
        const { changeCard, portal, pays } = await donorGift();
        await pays(0, cardMethod("visa", "4242", 1, 2027), now() - 60);
        const second = cardMethod("mastercard", "4444", 11, 2030);
        await changeCard(second, second);
        await expect(portal.list()).resolves.toMatchObject([
          shownCard("mastercard", "4444", 11, 2030),
        ]);
        const third = cardMethod("amex", "0005", 8, 2031);
        await changeCard(third);
        await expect(portal.list()).resolves.toMatchObject([noCard]);
        await pays(1, third, now() + 60);
        await expect(portal.list()).resolves.toMatchObject([
          shownCard("amex", "0005", 8, 2031),
        ]);
      }));

    it("a late payment report of the previous card does not undo a confirmed change", () =>
      inTx(db, async () => {
        const { portal, changeCard, cardReport, pays } = await donorGift();
        const old = cardMethod("visa", "4242", 1, 2027);
        await pays(0, old, now() - 120);
        const replacement = cardMethod("mastercard", "4444", 11, 2030);
        await changeCard(replacement, replacement);
        await pays(1, old, now() - 60);
        await expect(portal.list()).resolves.toMatchObject([
          shownCard("mastercard", "4444", 11, 2030),
        ]);

        const late = await cardReport(
          { ...old, card: { ...requiredFixture(old.card), exp_year: 2032 } },
          now() + 60,
        );

        expect(late.result).toMatchObject({ outcome: "not_recurring" });
        await expect(portal.list()).resolves.toMatchObject([
          shownCard("mastercard", "4444", 11, 2030),
        ]);
      }));

    it.each(["payment_method.automatically_updated", "payment_method.updated"])(
      "the gift follows %s, and an older or repeated one changes nothing",
      (type) =>
        inTx(db, async () => {
          const { portal, cardReport, pays } = await donorGift();
          const card = cardMethod("visa", "4242", 1, 2027);
          const at = now();
          await pays(0, card, at);

          const beforePayment = await cardReport(
            cardMethod("visa", "4242", 1, 2030, card.id),
            at - 10,
            type,
          );

          expect(beforePayment.result).toMatchObject({ outcome: "unchanged" });
          await expect(portal.list()).resolves.toMatchObject([
            shownCard("visa", "4242", 1, 2027),
          ]);

          const elsewhere = await donorGift();
          await elsewhere.pays(0, card, at);

          const renewed = cardMethod("visa", "1881", 1, 2031, card.id);
          const { stored, result } = await cardReport(renewed, at + 20, type);
          expect(result).toMatchObject({ outcome: "applied" });
          expect(JSON.stringify(stored.payload)).not.toContain("Private");
          await expect(portal.list()).resolves.toMatchObject([
            shownCard("visa", "1881", 1, 2031),
          ]);

          const older = await cardReport(card, at + 10, type);
          expect(older.result).toMatchObject({ outcome: "unchanged" });
          const repeated = await cardReport(renewed, at + 20, type);
          expect(repeated.result).toMatchObject({ outcome: "unchanged" });
          await expect(portal.list()).resolves.toMatchObject([
            shownCard("visa", "1881", 1, 2031),
          ]);

          await expect(elsewhere.portal.list()).resolves.toMatchObject([
            shownCard("visa", "4242", 1, 2027),
          ]);
        }),
    );

    it.each([
      {
        name: "keeps the newer card when the retried report is the older one",
        parked: { seconds: 10, last4: "1111", year: 2029 },
        meanwhile: { seconds: 20, last4: "1881", year: 2031 },
        outcome: "unchanged",
      },
      {
        name: "shows the retried report when it is the newer one",
        parked: { seconds: 20, last4: "1881", year: 2031 },
        meanwhile: { seconds: 10, last4: "1111", year: 2029 },
        outcome: "applied",
      },
    ] as const)(
      "staff retry of a dead-lettered card report $name",
      ({ parked, meanwhile, outcome }) =>
        inTx(db, async () => {
          const donor = await donorGift();
          const admin = await staff(db, donor.A, "admin");
          const card = cardMethod("visa", "4242", 1, 2027);
          const at = now();
          const newest = [shownCard("visa", "1881", 1, 2031)];

          const reportOf = ({
            last4,
            year,
          }: typeof parked | typeof meanwhile) =>
            cardMethod("visa", last4, 1, year, card.id);

          await donor.pays(0, card, at);

          const late = await donor.storeCardReport(
            reportOf(parked),
            at + parked.seconds,
          );

          const generation = await donor.deadLetter(late.id);

          await expect(donor.portal.list()).resolves.toMatchObject([
            shownCard("visa", "4242", 1, 2027),
          ]);

          const other = await donor.cardReport(
            reportOf(meanwhile),
            at + meanwhile.seconds,
          );

          expect(other.result).toMatchObject({ outcome: "applied" });
          await expect(donor.portal.list()).resolves.toMatchObject([
            shownCard("visa", meanwhile.last4, 1, meanwhile.year),
          ]);

          const retry = async () => {
            const answer = await asCaller(
              db,
              admin,
              "SELECT public.resolve_parked_provider_work('event', $1, $2, 'retry', 'Database recovered', true, NULL, NULL) AS r",
              [late.id, generation],
            );

            return serviceValue(answer);
          };

          await expect(retry()).resolves.toEqual({
            outcome: "retried",
            replayed: false,
          });

          const claimed = await claimEvent(db, late.id);
          expect(claimed).toMatchObject({
            claimed: true,
            attempt: generation + 1,
          });
          await expect(
            donor.applyCardReport(late.id, generation + 1),
          ).resolves.toMatchObject({ outcome, replayed: false });
          await expect(donor.portal.list()).resolves.toMatchObject(newest);

          await expect(retry()).resolves.toEqual({
            outcome: "retried",
            replayed: true,
          });
          await expect(
            donor.applyCardReport(late.id, generation + 1),
          ).resolves.toMatchObject({ outcome, replayed: true });
          await expect(
            donor.applyCardReport(other.stored.id, 1),
          ).resolves.toMatchObject({ outcome: "applied", replayed: true });
          await expect(donor.portal.list()).resolves.toMatchObject(newest);
        }),
    );

    it("a month paid with another card shows it once it is the saved one", () =>
      inTx(db, async () => {
        const { portal, pays } = await donorGift();
        const at = now();
        await pays(0, cardMethod("visa", "4242", 1, 2027), at);
        await pays(1, cardMethod("mastercard", "4444", 11, 2030), at + 10);
        await expect(portal.list()).resolves.toMatchObject([
          shownCard("mastercard", "4444", 11, 2030),
        ]);
      }));

    it("a month paid with another card keeps the saved one while that stays saved", () =>
      inTx(db, async () => {
        const { portal, pays } = await donorGift();
        const saved = cardMethod("visa", "4242", 1, 2027);
        const other = cardMethod("mastercard", "4444", 11, 2030);
        const at = now();
        await pays(0, saved, at);
        await pays(1, other, at + 10, saved);
        await expect(portal.list()).resolves.toMatchObject([
          shownCard("visa", "4242", 1, 2027),
        ]);
      }));

    it("a payment read before a renewal does not put the earlier expiry back", () =>
      inTx(db, async () => {
        const { portal, cardReport, pays } = await donorGift();
        const card = cardMethod("visa", "4242", 1, 2027);
        const at = now();
        await pays(0, card, at);
        const renewed = cardMethod("visa", "4242", 1, 2031, card.id);
        await cardReport(renewed, at + 20);
        await pays(1, card, at + 10);
        await expect(portal.list()).resolves.toMatchObject([
          shownCard("visa", "4242", 1, 2031),
        ]);
      }));

    it("reports of an earlier month do not replace the card of a later one", () =>
      inTx(db, async () => {
        const { portal, pays } = await donorGift();
        const at = now();
        await pays(1, cardMethod("mastercard", "4444", 11, 2030), at);
        await pays(0, cardMethod("visa", "4242", 1, 2027), at - 100);
        await expect(portal.list()).resolves.toMatchObject([
          shownCard("mastercard", "4444", 11, 2030),
        ]);
      }));

    it("a month paid without a card empties the card, and one without details changes nothing", () =>
      inTx(db, async () => {
        const { portal, cardReport, pays } = await donorGift();
        const at = now();
        const card = cardMethod("visa", "4242", 1, 2027);
        await pays(0, undefined, at);
        await expect(portal.list()).resolves.toMatchObject([noCard]);
        await pays(1, card, at + 10);
        await expect(portal.list()).resolves.toMatchObject([
          shownCard("visa", "4242", 1, 2027),
        ]);
        await pays(2, undefined, at + 20);
        await pays(3, card, at + 30, { id: card.id, type: "card" });
        await cardReport({ id: card.id, type: "card" }, at + 40);
        await expect(portal.list()).resolves.toMatchObject([
          shownCard("visa", "4242", 1, 2027),
        ]);
        await pays(4, { id: sid("pm"), type: "us_bank_account" }, at + 50);
        await expect(portal.list()).resolves.toMatchObject([noCard]);
      }));

    it("a card report for a payment method no monthly gift uses is not a monthly gift's", () =>
      inTx(db, async () => {
        const { cardReport } = await donorGift();

        const report = await cardReport(
          cardMethod("visa", "4242", 1, 2027),
          now(),
        );

        expect(report.result).toMatchObject({ outcome: "not_recurring" });
      }));
  });

  it.each(["guest", "signed in"])(
    "the monthly checkout read follows the first collection for its original giver and designation (%s)",
    (mode) =>
      inTx(db, async () => {
        const { A, B, workerA, siteA } = await world(db);
        const otherSite = await website(db, A, false);
        const other = await person(db, A, { worker: true });
        await donorAssignment(db, A.tenant, other.user);
        const owner = await person(db, A, { link: true });
        const assignment = await donorAssignment(db, A.tenant, owner.user);
        await donorAssignment(db, B.tenant, owner.user);
        const guest = mode === "guest";

        const { gift, paymentState } = await checkout(
          A,
          owner,
          workerA,
          { customer: sid("cus"), product: sid("prod") },
          guest ? siteA.host : CORE_DONOR_NAME,
        );

        const legacy = { id: null, intent: gift.firstIntent };
        await expect(paymentState()).resolves.toBe("pending");
        await expect(paymentState(legacy)).resolves.toBe("pending");
        await invoicePaid(A, gift, 0, 2500);
        await expect(paymentState()).resolves.toBe("paid");
        await expect(paymentState(legacy)).resolves.toBe("paid");
        await expect(
          paymentState({ ...legacy, intent: sid("pi") }),
        ).resolves.toBe("pending");
        await expect(
          paymentState({ ...legacy, checkoutKey: randomUUID() }),
        ).resolves.toBe("pending");
        await expect(
          paymentState({ ...legacy, actor: other.user }),
        ).resolves.toBe("pending");
        await expect(
          paymentState({ ...legacy, site: otherSite.host }),
        ).resolves.toBe(guest ? "pending" : "paid");
        await expect(
          paymentState({ ...legacy, accountOrganization: B.tenant }),
        ).resolves.toBe(guest ? "paid" : "pending");
        await expect(
          paymentState({ accountOrganization: A.tenant }),
        ).resolves.toBe("paid");
        await expect(
          paymentState({ accountOrganization: B.tenant }),
        ).resolves.toBe(guest ? "paid" : "pending");
        await expect(paymentState({ checkoutKey: randomUUID() })).resolves.toBe(
          "pending",
        );
        await expect(paymentState({ id: randomUUID() })).resolves.toBe(
          "pending",
        );
        await expect(
          paymentState({ designation: requiredFixture(other.worker) }),
        ).resolves.toBe("pending");
        await expect(paymentState({ actor: other.user })).resolves.toBe(
          "pending",
        );

        await expect(paymentState({ site: otherSite.host })).resolves.toBe(
          guest ? "pending" : "paid",
        );

        await role(db, null);
        await suspend(db, A.tenant);
        await expect(paymentState()).resolves.toBe("paid");
        await role(db, null);
        await revoke(db, assignment);
        await expect(paymentState()).resolves.toBe(guest ? "paid" : "pending");
        await expect(paymentState(legacy)).resolves.toBe(
          guest ? "paid" : "pending",
        );
      }),
  );

  it("retries confirm the collected first invoice while its allocation stays in review without a gift", () =>
    inTx(db, async () => {
      const { A, gift, replay, paymentState } = await firstCheckout();
      await expect(paymentState()).resolves.toBe("pending");
      const held = await invoicePaid(A, gift, 0, 2700);
      const caseId: unknown = expect.any(String);
      expect(held).toMatchObject({
        outcome: "reconciliation",
        case_id: caseId,
      });
      await expect(invoicePaid(A, gift, 0, 2700)).resolves.toMatchObject({
        outcome: "already_recorded",
      });

      await expect(paymentState({ actor: randomUUID() })).resolves.toBe(
        "pending",
      );
      await expect(paymentState()).resolves.toBe("paid");

      for (const retry of [await replay(), await replay()]) {
        expect(retry).toMatchObject({
          outcome: "replayed",
          group_id: gift.group,
          latest_invoice_id: gift.firstInvoice,
          first_invoice_paid: true,
        });
      }

      const review = await db.query(
        `SELECT c.id, c.resolved_at, i.invoice_status, i.donation_id,
                (SELECT count(*)::int FROM public.donations WHERE tenant_id=$1) AS gifts
           FROM public.recurring_invoices i
           JOIN public.recurring_invoice_cases c ON c.tenant_id=i.tenant_id AND c.inv_row_id=i.id
          WHERE i.tenant_id=$1 AND i.group_id=$2`,
        [A.tenant, gift.group],
      );

      expect(review.rows).toEqual([
        {
          id: held.case_id,
          resolved_at: null,
          invoice_status: "reconciliation_needed",
          donation_id: null,
          gifts: 0,
        },
      ]);
    }));

  it("a payment report for zero cents in review does not confirm an unpaid checkout", () =>
    inTx(db, async () => {
      const { A, gift, replay } = await firstCheckout();
      await expect(invoicePaid(A, gift, 0, 0, 2500)).resolves.toMatchObject({
        outcome: "reconciliation",
      });
      await expect(replay()).resolves.toMatchObject({
        first_invoice_paid: false,
      });
    }));

  it("neither a zero-due first invoice nor a collected renewal confirms the first checkout", () =>
    inTx(db, async () => {
      const { A, gift, replay } = await firstCheckout();
      await expect(invoicePaid(A, gift, 0, 0)).resolves.toMatchObject({
        outcome: "recorded",
      });
      await expect(replay()).resolves.toMatchObject({
        first_invoice_paid: false,
      });
      await expect(invoicePaid(A, gift, 1, 2700)).resolves.toMatchObject({
        outcome: "reconciliation",
      });
      await expect(replay()).resolves.toMatchObject({
        first_invoice_paid: false,
      });
    }));

  it("a different paid invoice using the first occurrence cannot confirm the unpaid checkout invoice", () =>
    inTx(db, async () => {
      const { A, gift, replay, paymentState } = await firstCheckout();
      await expect(paymentState()).resolves.toBe("pending");

      const other = {
        ...gift,
        firstInvoice: sid("in"),
        firstIntent: sid("pi"),
      };

      await expect(invoicePaid(A, other, 0, 2500)).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(paymentState()).resolves.toBe("pending");
      await expect(
        paymentState({ id: null, intent: other.firstIntent }),
      ).resolves.toBe("pending");
      await expect(replay()).resolves.toMatchObject({
        latest_invoice_id: gift.firstInvoice,
        first_invoice_paid: false,
      });
    }));

  it.each(["succeeded", "refund", "dispute"] as const)(
    "keeps invoice handling for a %s event on the checkout payment before the invoice arrives",
    (kind) =>
      inTx(db, async () => {
        const { A, gift, replay } = await firstCheckout();

        await (kind === "succeeded"
          ? storeEvent(db, A, {
              type: "payment_intent.succeeded",
              pi: gift.firstIntent,
              amount: 2500,
            })
          : deferredFixtures(db).defer(A, gift.firstIntent, kind, {
              amount: 2500,
            }));

        await expect(replay()).resolves.toMatchObject({
          first_invoice_paid: false,
        });

        const down = migrationBody(
          "supabase/migrations/rollback_20270232010000_wp12_reducers.sql",
        );

        const repairForward: unknown = expect.stringMatching(/repair forward/i);
        await expect(db.query(down)).rejects.toMatchObject({
          code: "55000",
          message: repairForward,
        });
      }),
  );

  it("a linked person with no previous donor record can see and stop their first paid monthly gift", () =>
    inTx(db, async () => {
      const { A, workerA } = await world(db);
      const owner = await person(db, A, { link: true });

      const caller = session({
        user: owner.user,
        tenant: A.tenant,
        assignment: await donorAssignment(db, A.tenant, owner.user),
      });

      const { gift } = await checkout(A, owner, workerA, {
        customer: sid("cus"),
        product: sid("prod"),
      });

      await expect(invoicePaid(A, gift, 0, 2500)).resolves.toMatchObject({
        outcome: "applied",
      });

      const list = await caller.rpc("donor_recurring_commitments", {
        p_tenant: A.tenant,
        p_limit: 50,
      });

      expect(list).toMatchObject({
        error: null,
        data: [{ group_id: gift.group, status: "active", amount_cents: 2500 }],
      });

      const [{ revision }] = z
        .tuple([z.object({ revision: z.int().nonnegative() })])
        .parse(list.data);

      await expect(
        caller.rpc("cancel_recurring", {
          p_tenant: A.tenant,
          p_group: gift.group,
          p_rev: revision,
          p_key: randomUUID(),
        }),
      ).resolves.toMatchObject({
        error: null,
        data: { group_id: gift.group, status: "stop_pending" },
      });
    }));

  it("a donor starts, pays, changes and stops a monthly gift; staff see, stop and adopt; the missionary sees the support", () =>
    inTx(db, async () => {
      const walk: [string, string, string][] = [];
      const { A, workerA } = await world(db);
      const donor = await person(db, A, { link: true, donor: true });

      const login = readRowId(
        (
          await db.query(
            "INSERT INTO authz.memberships(tenant_id,user_id,role,is_active) VALUES ($1,$2,'donor',true) RETURNING id",
            [A.tenant, donor.user],
          )
        ).rows[0],
      );

      const donorCaller = {
        user: donor.user,
        tenant: A.tenant,
        assignment: login,
      };

      const msnPerson = await person(db, A, { link: true, worker: true });

      const msn = {
        user: msnPerson.user,
        tenant: A.tenant,
        assignment: readRowId(
          (
            await db.query(
              "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1,$2,'missionary',true) RETURNING id",
              [msnPerson.user, A.tenant],
            )
          ).rows[0],
        ),
      };

      expect(workerA).toBeTruthy();

      const provider = { customer: sid("cus"), product: sid("prod") };
      const worker = requiredFixture(msnPerson.worker);
      const first = await checkout(A, donor, worker, provider);
      expect(first.started).toMatchObject({
        outcome: "created",
        status: "pending",
      });
      expect(first.created.recorded).toMatchObject({ status: "linked" });
      walk.push([
        "1 checkout",
        "begin_recurring_gift, then the create_subscription send",
        `${String(first.started.outcome)} ${String(first.started.status)}, op ${String(first.created.recorded.status)}`,
      ]);

      await expect(first.replay()).resolves.toMatchObject({
        outcome: "replayed",
        first_invoice_paid: false,
      });
      const paid = await invoicePaid(A, first.gift, 0, 2500);
      expect(paid).toMatchObject({ outcome: "applied" });
      await expect(first.replay()).resolves.toMatchObject({
        outcome: "replayed",
        first_invoice_paid: true,
      });
      await role(db, null);

      const posted = (
        await db.query(
          "SELECT d.amount, d.is_recurring, d.donor_id, s.donor_match_status FROM public.donations d JOIN public.staged_gifts s ON s.donation_id=d.id WHERE d.tenant_id=$1",
          [A.tenant],
        )
      ).rows;

      expect(posted).toEqual([
        {
          amount: "2500",
          is_recurring: true,
          donor_id: donor.donor,
          donor_match_status: "matched",
        },
      ]);
      const posting = readRow(posted[0]);

      walk.push([
        "2 first invoice",
        "apply_invoice (invoice.paid)",
        `${String(paid.outcome)}; ${posted.length} gift, ${readText(posting.amount)} cents, ${readText(posting.donor_match_status)}`,
      ]);

      const portal = donorRecurring({
        rpc: session(donorCaller).rpc,
        tenantId: A.tenant,
        adapter: {
          createSetupIntent: async () => ({
            setupIntentId: "seti_Walk",
            clientSecret: "fixture",
          }),
          retrieveSetupIntent: async () => ({
            id: "seti_Walk",
            status: "succeeded",
            customer: first.gift.customer,
            usage: "off_session",
            livemode: false,
            payment_method: {
              id: "pm_Walk",
              customer: first.gift.customer,
              type: "card",
              card: {
                brand: "visa",
                last4: "4242",
                exp_month: 5,
                exp_year: 2031,
              },
            },
          }),
        },
      });

      const [mine] = await portal.list();
      const gift = VerifiedDonorCommitment.parse(mine);
      expect(gift).toMatchObject({
        group_id: first.gift.group,
        status: "active",
        amount_cents: 2500,
      });
      const lineId = requiredFixture(gift.lines[0]).line_id;

      const raised = await portal.amount(first.gift.group, {
        revision: gift.revision,
        key: randomUUID(),
        lineId,
        cents: 3000,
        fee: 0,
      });

      const amountSent = await send(raised.op_id, () => ({
        result: "succeeded",
        providerObjectId: first.gift.sub,
        items: [
          {
            lineId,
            itemId: first.gift.item,
            priceId: sid("price"),
          },
        ],
      }));

      expect(amountSent.recorded).toMatchObject({ status: "linked" });
      walk.push([
        "3a donor amount",
        "change_recurring_amount, then its send",
        `${raised.outcome} to ${raised.new_total_cents} cents, op ${String(amountSent.recorded.status)}`,
      ]);

      const setup = await portal.setup(first.gift.group, {
        revision: raised.revision,
      });

      const card = await portal.confirm(first.gift.group, {
        revision: raised.revision,
        key: randomUUID(),
        setupId: setup.setupId,
        setupIntentId: setup.setupIntentId,
      });

      const cardSent = await send(card.op_id, (c) => {
        expect(c.request).toMatchObject({
          customer_id: first.gift.customer,
          setup_intent_id: "seti_Walk",
          pm_id: "pm_Walk",
        });

        return { result: "succeeded", providerObjectId: first.gift.sub };
      });

      expect(cardSent.recorded).toMatchObject({ status: "linked" });
      walk.push([
        "3b donor card",
        "prepare/attach setup, set_recurring_pm, then its send",
        `${card.outcome}, sent with the gift's customer, op ${String(cardSent.recorded.status)}`,
      ]);

      const stop = await portal.cancel(first.gift.group, {
        revision: card.revision,
        key: randomUUID(),
      });

      expect(stop).toMatchObject({ outcome: "queued", status: "stop_pending" });

      const stopSent = await send(stop.op_id, () => ({
        result: "succeeded",
        providerObjectId: first.gift.sub,
        status: "canceled",
      }));

      expect(stopSent.recorded).toMatchObject({ status: "linked" });

      const ended = await storeEvent(db, A, {
        type: "customer.subscription.deleted",
        payload: (event) => ({
          ...event,
          data: {
            object: {
              id: first.gift.sub,
              object: "subscription",
              status: "canceled",
              customer: first.gift.customer,
              livemode: false,
              cancellation_details: { reason: "cancellation_requested" },
            },
          },
        }),
      });

      const claimed = await claimEvent(db, ended.id);
      const claimAttempt = z.number().parse(claimed.attempt);
      const cancelArgs = subscriptionApplyArgs(ended.id, claimAttempt);

      const confirmed = await asService(
        "SELECT public.apply_subscription_state(p_event => $1::uuid, p_attempt => $2::integer) AS r",
        [cancelArgs.p_event, cancelArgs.p_attempt],
      );

      expect(confirmed).toMatchObject({
        group_id: first.gift.group,
        status: "cancelled",
      });
      await expect(portal.list()).resolves.toMatchObject([
        { group_id: first.gift.group, status: "cancelled", next_date: null },
      ]);

      walk.push([
        "3c donor cancel",
        "cancel_recurring, its send and the subscription cancellation",
        `${stop.outcome} ${stop.status}, op ${String(stopSent.recorded.status)}, gift ${String(confirmed.status)}`,
      ]);

      const finance = await staff(db, A, "finance");
      const admin = await staff(db, A, "admin");

      const revision = await db.query(
        "SELECT updated_at::text FROM public.staged_gifts WHERE id = $1",
        [paid.staged_gift_id],
      );

      const approved = await asCaller(
        db,
        finance,
        "SELECT public.approve_and_post_staged_gift($1,$2,$3,$4,$5) AS r",
        [
          A.tenant,
          paid.staged_gift_id,
          readRow(revision.rows[0]).updated_at,
          randomUUID(),
          "Post the paid monthly invoice",
        ],
      );

      expect(approved.ok, approved.message).toBe(true);

      const postedGiftId = readText(
        readCommand(approved.rows[0]).posted_gift_id,
      );

      const second = await checkout(A, donor, worker, provider);
      await invoicePaid(A, second.gift, 0, 2500);

      const history = "SELECT * FROM public.missionary_posted_gift_history()";
      const gifts = await asCaller(db, msn, history);
      expect(gifts.ok, gifts.message).toBe(true);
      expect(gifts.rows).toMatchObject([
        {
          posted_gift_id: postedGiftId,
          effective_amount_cents: "2500",
          is_recurring: true,
        },
      ]);
      await expect(asCaller(db, finance, history)).resolves.toMatchObject({
        ok: false,
        code: "42501",
      });
      await expect(asCaller(db, donorCaller, history)).resolves.toMatchObject({
        ok: false,
        code: "42501",
      });

      const seen = await listStaffCommitments(session(finance), A.tenant, {});
      expect(seen.map((r) => r.group_id).sort()).toEqual(
        [first.gift.group, second.gift.group].sort(),
      );
      walk.push([
        "4a staff list",
        "staff_recurring_commitments",
        `${seen.length} gifts: ${seen
          .map((r) => r.status)
          .sort()
          .join(", ")}`,
      ]);

      const target = requiredFixture(
        seen.find((r) => r.group_id === second.gift.group),
      );

      const stopped = await cancelCommitmentAsStaff(
        session(finance),
        A.tenant,
        second.gift.group,
        {
          reason: "Donor phoned the office",
          revision: target.revision,
          key: randomUUID(),
        },
      );

      expect(stopped).toMatchObject({
        outcome: "stop_requested",
        status: "stop_pending",
      });
      walk.push([
        "4b staff cancel",
        "cancel_recurring_staff",
        `${stopped.outcome} ${stopped.status}`,
      ]);

      const wrong = await invoicePaid(A, second.gift, 1, 2700);
      expect(wrong).toMatchObject({ outcome: "reconciliation" });

      const line = readRowId(
        (
          await db.query(
            "SELECT id FROM public.recurring_lines WHERE group_id=$1",
            [second.gift.group],
          )
        ).rows[0],
      );

      const adopted = await adoptInvoiceCase(
        session(admin),
        A.tenant,
        readText(wrong.case_id),
        {
          lines: [{ line_id: line, amount_cents: 2700 }],
          reason: "Donor raised the gift by phone",
        },
      );

      expect(adopted).toMatchObject({ outcome: "adopted" });
      walk.push([
        "4c staff adopt",
        "apply_invoice (mismatch), then adopt_recurring_invoice_case",
        `case ${String(wrong.outcome)}, then ${adopted.outcome} as one gift`,
      ]);

      const support = await session(msn).rpc(
        "missionary_recurring_support",
        supportArgs(A.tenant, null),
      );

      expect(support.error).toBeNull();

      const rows = MissionarySupportLine.array().parse(support.data);

      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            amount_cents: 3000,
            status: "cancelled",
            next_date: null,
          }),
          expect.objectContaining({
            amount_cents: 2500,
            status: "stop_pending",
            next_date: null,
          }),
        ]),
      );
      walk.push([
        "5 missionary",
        "missionary_recurring_support",
        `${rows.length} lines: ${rows.map((r) => `${r.amount_cents} ${r.status}`).join("; ")}`,
      ]);

      const unpaid = await checkout(A, donor, worker, provider);

      const pending = (
        await listStaffCommitments(session(finance), A.tenant, {})
      ).find((row) => row.group_id === unpaid.gift.group);

      expect(pending).toBeDefined();
      await cancelCommitmentAsStaff(
        session(finance),
        A.tenant,
        unpaid.gift.group,
        {
          reason: "Stopped before the first payment",
          revision: requiredFixture(pending).revision,
          key: randomUUID(),
        },
      );
      await expect(unpaid.replay()).resolves.toMatchObject({
        outcome: "replayed",
        status: "stop_pending",
        first_invoice_paid: false,
      });

      console.log(`WALK\n${walk.map((w) => w.join(" | ")).join("\n")}`);
    }));
});
