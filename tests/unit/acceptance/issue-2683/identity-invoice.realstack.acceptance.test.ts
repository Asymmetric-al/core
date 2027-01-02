import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { invoiceApplyArgs } from "../../../../packages/api/src/stripe/payment-event-types";
import { readInteger, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  claimEvent,
  endClean,
  inTx,
  role,
  storeEvent,
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";
import { invoiceFor } from "../issue-2685/al813-skip-harness";
import { commitment } from "../issue-2685/monthly-commitment-fixture";
import {
  answer,
  answered,
  asServer,
  authServerDeletes,
  claim,
  closeAccount,
  donor,
  donorLogin,
  donorLoginZone,
  erase,
  finish,
  issueCode,
  login,
  proveCode,
  session,
  setting,
  value,
} from "./identity-harness";

const CENTS = 2500;

const FIRST_GIFT = "2027-01-31";

const stripeId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "the first invoice of a monthly gift arrives after its giver's login or record is gone (AL-2683, ADR-0239)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(async () => await db.connect());

    afterAll(async () => await endClean(db));

    async function signedInCheckout(
      side: Side,
      actor: { id: string; email: string },
    ) {
      const gift = await commitment(db, side, {
        status: "pending",
        invoice: null,
        amount: CENTS,
      });

      const item = stripeId("si");
      await db.query(
        `INSERT INTO public.recurring_intake_contacts
           (tenant_id, group_id, email, first_name, last_name, actor_user_id, actor_email, email_confirmed)
         VALUES ($1, $2, $3, 'Robin', 'Example', $4, $3, true)`,
        [side.tenant, gift.group, actor.email, actor.id],
      );
      await db.query(
        `INSERT INTO public.recurring_item_bindings
           (tenant_id, leg_id, line_id, item_id, active_cents, is_current)
         VALUES ($1, $2, $3, $4, $5, true)`,
        [side.tenant, gift.leg, gift.line, item, CENTS],
      );

      return {
        ...gift,
        side,
        customer: stripeId("cus"),
        lines: [{ id: gift.line, item, cents: CENTS }],
      };
    }

    type Checkout = Awaited<ReturnType<typeof signedInCheckout>>;

    async function firstInvoicePaid(gift: Checkout) {
      const invoice = {
        ...invoiceFor(gift, FIRST_GIFT),
        billing_reason: "subscription_create",
        amount_paid: CENTS,
      };

      const stored = await storeEvent(db, gift.side, {
        type: "invoice.paid",
        created: invoice.created + 60,
        payload: (event) => ({ ...event, data: { object: invoice } }),
      });

      const claimed = await claimEvent(db, stored.id);

      const args = invoiceApplyArgs(stored.id, readInteger(claimed.attempt), {
        id: invoice.id,
        object: "invoice",
        payments: {
          object: "list",
          data: [
            {
              id: stripeId("inpay"),
              object: "invoice_payment",
              status: "paid",
              payment: {
                type: "payment_intent",
                payment_intent: stripeId("pi"),
              },
            },
          ],
        },
      });

      return answer.parse(
        answered(
          await asServer(
            db,
            "SELECT public.apply_invoice(p_event => $1::uuid, p_attempt => $2::integer, p_payments => $3::jsonb) AS r",
            [args.p_event, args.p_attempt, JSON.stringify(args.p_payments)],
          ),
        ),
      );
    }

    const groupOf = async (gift: Checkout) =>
      answer.parse(
        await value(
          db,
          "to_jsonb(g) FROM public.recurring_groups AS g WHERE g.tenant_id = $1 AND g.id = $2",
          [gift.side.tenant, gift.group],
        ),
      );

    async function activatesWithoutDonor(gift: Checkout) {
      const paid = await firstInvoicePaid(gift);

      expect(paid).toMatchObject({
        donation_id: expect.any(String) as unknown,
      });
      await expect(groupOf(gift)).resolves.toMatchObject({
        commitment_status: "active",
        donor_id: null,
        party_id: null,
        needs_proof: false,
      });
    }

    async function cancellationsIn(side: Side) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT group_id, cohort_id, provider_account_id, status,
                req_params ->> 'sub_id' AS subscription
           FROM public.recurring_provider_ops
          WHERE tenant_id = $1 AND request_kind = 'cancel_subscription'
          ORDER BY created_at, id`,
        [side.tenant],
      );

      return readRows(rows);
    }

    const oneCancellation = (gift: Checkout) => [
      {
        group_id: gift.group,
        cohort_id: gift.cohort,
        provider_account_id: gift.side.account,
        status: "queued",
        subscription: gift.sub,
      },
    ];

    const stopOwed = async (gift: Checkout) =>
      await value(
        db,
        `jsonb_build_object('done', o.done_at IS NOT NULL, 'error', o.last_error, 'cause', o.cause)
           FROM private.identity_obligations AS o
          WHERE o.tenant_id = $1 AND o.kind = 'stop_gift' AND o.gift_id = $2`,
        [gift.side.tenant, gift.group],
      );

    async function workerRuns() {
      await role(db, null);
      await db.query(
        "UPDATE private.identity_obligations SET next_at = now() WHERE kind = 'stop_gift'",
      );

      return answered(
        await asServer(db, "SELECT public.retry_identity_stops(10) AS r"),
      );
    }

    const ownership = async (side: Side) =>
      await value(
        db,
        `jsonb_build_object(
           'donors', (SELECT jsonb_agg(jsonb_build_array(d.id, d.party_id, d.profile_id) ORDER BY d.id)
                        FROM public.donors AS d WHERE d.tenant_id = $1),
           'parties', (SELECT jsonb_agg(p.id ORDER BY p.id) FROM public.parties AS p WHERE p.tenant_id = $1),
           'links', (SELECT jsonb_agg(jsonb_build_array(a.user_id, a.party_id) ORDER BY a.id)
                       FROM public.account_links AS a WHERE a.tenant_id = $1),
           'customers', (SELECT jsonb_agg(jsonb_build_array(c.donor_id, c.customer_id) ORDER BY c.customer_id)
                           FROM public.donor_provider_customers AS c WHERE c.tenant_id = $1),
           'gifts', (SELECT jsonb_agg(jsonb_build_array(g.id, g.donor_id, g.party_id) ORDER BY g.id)
                       FROM public.recurring_groups AS g WHERE g.tenant_id = $1),
           'donations', (SELECT jsonb_agg(jsonb_build_array(d.id, d.donor_id) ORDER BY d.id)
                           FROM public.donations AS d WHERE d.tenant_id = $1))`,
        [side.tenant],
      );

    async function stopsOnce(
      gift: Checkout,
      by: { kind: "donor" | "staff"; user: string },
    ) {
      const before = await ownership(gift.side);

      await expect(workerRuns()).resolves.toEqual({ stopped: 1, open: 0 });

      const stopped = {
        commitment_status: "stop_pending",
        cancel_kind: by.kind,
        cancel_user_id: by.user,
        donor_id: null,
        party_id: null,
      };

      await expect(groupOf(gift)).resolves.toMatchObject(stopped);
      await expect(stopOwed(gift)).resolves.toMatchObject({
        done: true,
        error: null,
      });
      await expect(cancellationsIn(gift.side)).resolves.toEqual(
        oneCancellation(gift),
      );

      await expect(workerRuns()).resolves.toEqual({ stopped: 0, open: 0 });
      await expect(workerRuns()).resolves.toEqual({ stopped: 0, open: 0 });
      await expect(groupOf(gift)).resolves.toMatchObject(stopped);
      await expect(cancellationsIn(gift.side)).resolves.toEqual(
        oneCancellation(gift),
      );
      await expect(ownership(gift.side)).resolves.toEqual(before);
    }

    async function leftAlone(gift: Checkout) {
      await expect(groupOf(gift)).resolves.toMatchObject({
        commitment_status: "active",
        cancel_kind: null,
        cancel_user_id: null,
        donor_id: null,
      });
      await expect(stopOwed(gift)).resolves.toBeNull();
    }

    async function loginIsDeleted(user: string) {
      const [work] = await claim(db, "soft_delete_login");

      if (!work) {
        throw new Error("the login's deletion was not owed");
      }

      expect(work.user_id).toBe(user);
      await authServerDeletes(db, user);
      await expect(finish(db, work)).resolves.toBe("done");
    }

    async function mailboxChanges(user: string) {
      await role(db, null);
      await db.query("UPDATE auth.users SET email = $2 WHERE id = $1", [
        user,
        uniqueEmail("moved"),
      ]);
    }

    it("stops the gift of a closed account whose login is deleted", () =>
      inTx(db, async () => {
        const { A, B } = await setting(db);
        const person = await login(db);
        const stranger = await login(db);
        await donor(db, A, { user: person.id, email: person.email });
        const gift = await signedInCheckout(A, person);
        const neighbour = await signedInCheckout(A, stranger);
        const elsewhere = await signedInCheckout(B, stranger);

        const own = await session(db, person.id);
        await issueCode(db, person.id, own, "12345678");
        await expect(proveCode(db, person.id, own, "12345678")).resolves.toBe(
          true,
        );
        expect(answered(await closeAccount(db, person.id, own))).toMatchObject({
          outcome: "closed",
          gifts_stopping: 0,
          gifts_to_stop: 1,
        });
        await loginIsDeleted(person.id);
        await expect(workerRuns()).resolves.toEqual({ stopped: 0, open: 1 });
        await expect(cancellationsIn(A)).resolves.toEqual([]);

        await mailboxChanges(stranger.id);

        for (const each of [gift, neighbour, elsewhere]) {
          await activatesWithoutDonor(each);
        }

        await stopsOnce(gift, { kind: "donor", user: person.id });
        await leftAlone(neighbour);
        await leftAlone(elsewhere);
        await expect(cancellationsIn(B)).resolves.toEqual([]);
      }));

    it("stops the gift of an erased person whose own donor login is deleted", () =>
      inTx(db, async () => {
        const { A, B, admin } = await setting(db);
        await donorLoginZone(db);
        const mailbox = uniqueEmail("giver");
        const here = await donorLogin(db, A, mailbox);
        const there = await donorLogin(db, B, mailbox);

        const record = await donor(db, A, { user: here.id, email: mailbox });
        await donor(db, B, { user: there.id, email: mailbox });
        const gift = await signedInCheckout(A, { id: here.id, email: mailbox });

        const elsewhere = await signedInCheckout(B, {
          id: there.id,
          email: mailbox,
        });

        expect(answered(await erase(db, admin, record.party))).toMatchObject({
          outcome: "erased",
          logins_ended: 1,
          gifts_to_stop: 1,
        });
        await loginIsDeleted(here.id);
        await expect(workerRuns()).resolves.toEqual({ stopped: 0, open: 1 });
        await activatesWithoutDonor(gift);
        await firstInvoicePaid(elsewhere);

        const untouched = await groupOf(elsewhere);

        expect(untouched).toMatchObject({
          commitment_status: "active",
          donor_id: expect.any(String) as unknown,
        });

        await stopsOnce(gift, { kind: "staff", user: admin.user });
        await expect(groupOf(elsewhere)).resolves.toEqual(untouched);
        await expect(stopOwed(elsewhere)).resolves.toBeNull();
        await expect(cancellationsIn(B)).resolves.toEqual([]);
      }));

    it("stops the gift of an erased person here alone, when their shared login changed its mailbox", () =>
      inTx(db, async () => {
        const { A, B, admin } = await setting(db);
        const person = await login(db);

        const record = await donor(db, A, {
          user: person.id,
          email: person.email,
        });

        const gift = await signedInCheckout(A, person);
        const elsewhere = await signedInCheckout(B, person);

        expect(answered(await erase(db, admin, record.party))).toMatchObject({
          outcome: "erased",
          logins_ended: 0,
          gifts_to_stop: 1,
        });
        await mailboxChanges(person.id);
        await expect(workerRuns()).resolves.toEqual({ stopped: 0, open: 1 });
        await activatesWithoutDonor(gift);
        await activatesWithoutDonor(elsewhere);

        await stopsOnce(gift, { kind: "staff", user: admin.user });
        await leftAlone(elsewhere);
        await expect(cancellationsIn(B)).resolves.toEqual([]);
      }));
  },
);
