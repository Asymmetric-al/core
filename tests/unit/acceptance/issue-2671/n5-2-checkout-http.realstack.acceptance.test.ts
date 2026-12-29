import { z } from "zod";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { createGivingConfigHandler } from "../../../../packages/api/src/donate/guest/config-handler";
import { createGuestIntakeHandler } from "../../../../packages/api/src/donate/guest/intake-handler";
import type { GuestActor } from "../../../../packages/api/src/donate/guest/intake-handler";
import { createRecurringIntakeHandler } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import type { RecurringRpcArgs } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  actorOf,
  answer,
  attempt,
  giftRow,
  giver,
  inTx,
  paymentIntent,
  recordReference,
  revoke,
  role,
  step,
  world,
  writes,
} from "./n5-2-signed-in-checkout-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const checkoutBody = z.looseObject({
  intakeId: z.string().optional(),
  clientSecret: z.string().optional(),
});

const CORE = "give.asymmetric.al";

const MONTHLY = "monthly";

const WRAPPERS = {
  signed_in_recurring_gift_for_fund:
    "SELECT public.signed_in_recurring_gift_for_fund(p_fund_id => $1::uuid, p_req => $2::jsonb) AS r",
  signed_in_gift_for_fund:
    "SELECT public.signed_in_gift_for_fund(p_fund_id => $1::uuid, p_step => $2, p_request => $3::jsonb) AS r",
  signed_in_gift_for_worker:
    "SELECT public.signed_in_gift_for_worker(p_missionary_id => $1::uuid, p_step => $2, p_request => $3::jsonb) AS r",
};

type Wire = {
  calls: string[];
  after?: (step: string, nth: number) => Promise<void>;
};

type Line = { fundId?: string; missionaryId?: string; amountCents: number };

function checkoutSession(actor: GuestActor | null) {
  return { actor };
}

function onDatabase(db: Client, who: { actor: GuestActor | null }) {
  const wire: Wire = { calls: [] };
  const counts = { readPayment: 0, sendFirst: 0, clientSecret: 0 };
  const sent = new Map<string, string>();

  const rpc = async (fn: string, args: RecurringRpcArgs) => {
    const sql = Object.entries(WRAPPERS).find(
      ([command]) => command === fn,
    )?.[1];

    if (!sql) {
      return { data: null, error: { code: "XX000", message: `unwired ${fn}` } };
    }

    const isMonthly = fn === "signed_in_recurring_gift_for_fund";
    const name = isMonthly ? MONTHLY : readText(args.p_step);
    wire.calls.push(name);
    await role(db, null);
    await db.query(
      "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
    );
    await role(db, "service_role");

    const target = args.p_fund_id ?? args.p_missionary_id;

    const a = await attempt(
      db,
      sql,
      isMonthly
        ? [target, JSON.stringify(args.p_req)]
        : [target, name, JSON.stringify(args.p_request)],
    );

    await role(db, null);
    await wire.after?.(name, wire.calls.filter((c) => c === name).length);

    return a.ok
      ? { data: readRow(a.rows[0]).r, error: null }
      : { data: null, error: { code: a.code, message: a.message ?? "" } };
  };

  const intake = createGuestIntakeHandler({
    enabled: () => true,
    challengeSecret: () => "1x0000000000000000000000000000000AA",
    verifyChallenge: async () => ({ ok: true as const }),
    rpc: () => rpc,
    resolveActor: async () => who.actor,
    readPayment: async () => {
      counts.readPayment += 1;
      throw new Error("the provider is not reachable in this test");
    },
    sendFirst: async (operationId: string) => {
      counts.sendFirst += 1;

      let paymentIntentId = sent.get(operationId);

      if (paymentIntentId === undefined) {
        paymentIntentId = `pi_http${sent.size + 1}`;
        sent.set(operationId, paymentIntentId);
      }

      await role(db, null);
      await db.query(
        `UPDATE public.donations SET stripe_payment_intent_id = $2
          WHERE id = (SELECT o.donation_id FROM public.donation_saga_outbox AS o WHERE o.id = $1)`,
        [operationId, paymentIntentId],
      );

      return { paymentIntentId };
    },
    clientSecret: async ({ paymentIntentId }) => {
      counts.clientSecret += 1;

      return `${paymentIntentId}_secret_http`;
    },
  });

  const recurring = createRecurringIntakeHandler({
    enabled: () => true,
    challengeSecret: () => "1x0000000000000000000000000000000AA",
    verifyChallenge: async () => ({ ok: true as const }),
    rpc: () => rpc,
    resolveActor: async () => who.actor,
    dispatch: {
      sendOperation: async () => {
        counts.sendFirst += 1;

        return null;
      },
    },
    invoices: { retrieveInvoiceClientSecret: async () => null },
  });

  const config = createGivingConfigHandler({
    enabled: () => true,
    publishableKey: () => "pk_test_http0001",
    rpc: () => rpc,
    resolveActor: async () => who.actor,
  });

  const post = (path: string, payload: unknown) =>
    new Request(`https://${CORE}${path}`, {
      method: "POST",
      headers: {
        host: CORE,
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.4",
      },
      body: JSON.stringify(payload),
    });

  return {
    wire,
    counts,
    sent,
    give: async (body: ReturnType<typeof giftBody>) => {
      const res = await intake(post("/api/donate/guest", body));

      return { status: res.status, body: checkoutBody.parse(await res.json()) };
    },
    giveMonthly: async (body: ReturnType<typeof giftBody>) => {
      const res = await recurring(
        post("/api/donate/recurring", {
          ...body,
          cadence: MONTHLY,
          anchorDate: new Date().toISOString().slice(0, 10),
        }),
      );

      return { status: res.status, body: checkoutBody.parse(await res.json()) };
    },
    read: async (body: {
      targets: Omit<Line, "amountCents">[];
      surface: string;
      sourceSiteId?: string;
    }) => {
      const res = await config(post("/api/checkout/config", body));

      return { status: res.status, body: checkoutBody.parse(await res.json()) };
    },
  };
}

const giftBody = (lines: Line[], over: { sourceSiteId?: string } = {}) => ({
  key: randomUUID(),
  mode: "signed_in",
  surface: "donor_account",
  lines,
  coverFees: false,
  paymentMethod: "card",
  isAnonymous: false,
  sourceCode: null,
  contact: {
    email: "typed@example.test",
    firstName: "Signed",
    lastName: "Giver",
  },
  challengeToken: "token-http",
  sourceSiteId: null,
  ...over,
});

const without = (counts: Record<string, number>, key: string) =>
  Object.fromEntries(Object.entries(counts).filter(([k]) => k !== key));

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N5 part 2, PR 2, fix round: the signed-in checkout through HTTP against the database (real stack; the intake and config handlers call the wrappers as service_role; every test rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("H2: a second giver who posts the first giver's key and terms gets a gift and a payment of their own; the first giver's retry gets the first gift and payment again, and nothing is sent again", () =>
      inTx(db, async () => {
        const w = await world(db);
        const g = await giver(db, [w.A]);
        const other = await giver(db, [w.A]);
        const who = checkoutSession(actorOf(g));
        const http = onDatabase(db, who);
        const body = giftBody([{ fundId: w.A.fund, amountCents: 2500 }]);
        const first = await http.give(body);
        expect(first.status).toBe(200);
        who.actor = actorOf(other);
        const second = await http.give(body);
        expect(second).toMatchObject({ status: 200 });
        expect(second.body.intakeId).not.toBe(first.body.intakeId);
        await expect(
          giftRow(db, z.string().parse(second.body.intakeId)),
        ).resolves.toMatchObject({
          tenant_id: w.A.tenant,
          actor_user_id: other.user,
        });
        expect(second.body.clientSecret).not.toBe(first.body.clientSecret);
        who.actor = actorOf(g);
        const retry = await http.give(body);
        expect(retry).toMatchObject({
          status: 200,
          body: {
            intakeId: first.body.intakeId,
            clientSecret: first.body.clientSecret,
          },
        });
        expect(http.counts.sendFirst).toBe(2);
        expect(http.sent.size).toBe(2);
      }));

    it("H2: a second giver who retries with the first giver's key, terms and decision neither clears nor replaces the first giver's waiting check, and the first giver then confirms it", () =>
      inTx(db, async () => {
        const w = await world(db);
        const g = await giver(db, [w.A]);
        const other = await giver(db, [w.A]);

        const earlier = answer(
          await step(db, { fund: w.A.fund }, "begin", {
            giver: g,
            lines: [{ fund: w.A.fund, amount: 2500 }],
          }),
        );

        await recordReference(
          db,
          readText(earlier.donation_id),
          paymentIntent(),
        );
        const who = checkoutSession(actorOf(g));
        const http = onDatabase(db, who);
        const body = giftBody([{ fundId: w.A.fund, amountCents: 2500 }]);
        await expect(http.give(body)).resolves.toEqual({
          status: 200,
          body: { repeatCheck: { state: "unavailable", amountCents: 2500 } },
        });
        expect(http.counts.readPayment).toBe(1);

        const pauses = async () => {
          await role(db, null);

          return readRows(
            (
              await db.query(
                "SELECT key_digest, actor_user_id, terms_digest, outcome, expires_at FROM public.signed_in_repeat_checks WHERE tenant_id = $1",
                [w.A.tenant],
              )
            ).rows,
          );
        };

        const held = await pauses();
        expect(held).toHaveLength(1);
        const decided = { ...body, repeatDecision: "confirmed_unchecked" };
        who.actor = actorOf(other);
        const theirs = await http.give(decided);
        expect(theirs.status).toBe(200);
        await expect(
          giftRow(db, z.string().parse(theirs.body.intakeId)),
        ).resolves.toMatchObject({
          actor_user_id: other.user,
        });
        await expect(pauses()).resolves.toEqual(held);
        who.actor = actorOf(g);
        const mine = await http.give(decided);
        expect(mine.status).toBe(200);
        expect(mine.body.intakeId).not.toBe(theirs.body.intakeId);
        await expect(
          giftRow(db, z.string().parse(mine.body.intakeId)),
        ).resolves.toMatchObject({
          actor_user_id: g.user,
        });
      }));

    it("N10: the two-organization cases: a donor of A and of B gives to A with B's Site and to B through a worker; staff of B who is a donor of A gives to A; a donor of B only gets 403 with A's website and nothing begins; lines of A and B together are 400 with no gift", () =>
      inTx(db, async () => {
        const w = await world(db);
        const both = await giver(db, [w.A, w.B]);
        const who = checkoutSession(actorOf(both));
        const http = onDatabase(db, who);

        const toA = await http.give(
          giftBody([{ fundId: w.A.fund, amountCents: 2500 }], {
            sourceSiteId: w.siteB.siteId,
          }),
        );

        expect(toA).toMatchObject({
          status: 200,
          body: { connectedAccountId: w.A.account },
        });
        await expect(
          giftRow(db, z.string().parse(toA.body.intakeId)),
        ).resolves.toMatchObject({
          tenant_id: w.A.tenant,
          site_id: null,
        });

        const toB = await http.give(
          giftBody([{ missionaryId: w.workerB, amountCents: 4000 }], {
            sourceSiteId: w.siteA.siteId,
          }),
        );

        expect(toB).toMatchObject({
          status: 200,
          body: { connectedAccountId: w.B.account },
        });
        await expect(
          giftRow(db, z.string().parse(toB.body.intakeId)),
        ).resolves.toMatchObject({
          tenant_id: w.B.tenant,
          site_id: null,
        });
        await expect(
          http.read({
            targets: [{ fundId: w.A.fund }],
            surface: "donor_account",
            sourceSiteId: w.siteB.siteId,
          }),
        ).resolves.toMatchObject({
          status: 200,
          body: { connectedAccountId: w.A.account, wayBackHost: null },
        });

        who.actor = actorOf(await giver(db, [w.A], [w.B]));

        const staffToA = await http.give(
          giftBody([{ fundId: w.A.fund, amountCents: 2500 }]),
        );

        expect(staffToA.status).toBe(200);
        await expect(
          giftRow(db, z.string().parse(staffToA.body.intakeId)),
        ).resolves.toMatchObject({
          tenant_id: w.A.tenant,
        });

        who.actor = actorOf(await giver(db, [w.B]));
        const sent = { ...http.counts };
        const before = await writes(db, [w.A.tenant, w.B.tenant]);

        const refused = {
          status: 403,
          body: { error: "no_donor_account", guestGivingHost: w.siteA.host },
        };

        await expect(
          http.give(giftBody([{ fundId: w.A.fund, amountCents: 2500 }])),
        ).resolves.toEqual(refused);
        await expect(
          http.read({
            targets: [{ fundId: w.A.fund }],
            surface: "donor_account",
          }),
        ).resolves.toEqual(refused);
        await expect(writes(db, [w.A.tenant, w.B.tenant])).resolves.toEqual(
          before,
        );
        expect(http.counts).toEqual(sent);

        who.actor = actorOf(both);
        const mixedBefore = await writes(db, [w.A.tenant, w.B.tenant]);
        await expect(
          http.give(
            giftBody([
              { fundId: w.A.fund, amountCents: 2500 },
              { fundId: w.B.fund, amountCents: 2500 },
            ]),
          ),
        ).resolves.toEqual({
          status: 400,
          body: { error: "target_not_found" },
        });
        expect(
          without(await writes(db, [w.A.tenant, w.B.tenant]), "attempts"),
        ).toEqual(without(mixedBefore, "attempts"));
        expect(http.counts).toEqual(sent);
      }));

    it("FR-50: a monthly gift names the organization's website for a guest gift: when the donor account ended while the form was open, when it ends between the two steps, and when the login has no linked account; only the last one can still give once signed in", () =>
      inTx(db, async () => {
        const w = await world(db);
        const who = checkoutSession(null);
        const http = onDatabase(db, who);

        const gift = () =>
          giftBody([{ fundId: w.A.fund, amountCents: 2500 }], {
            sourceSiteId: w.siteA.siteId,
          });

        const refused = (error: string) => ({
          status: 403,
          body: { error, guestGivingHost: w.siteA.host },
        });

        const ended = await giver(db, [w.A]);
        await revoke(db, ended.assignments[w.A.tenant]);
        who.actor = actorOf(ended);
        await expect(http.giveMonthly(gift())).resolves.toEqual(
          refused("no_donor_account"),
        );
        expect(http.wire.calls).toEqual(["limit", "guest_way"]);

        const ending = await giver(db, [w.A]);
        who.actor = actorOf(ending);
        http.wire.after = async (name) => {
          if (name === "limit") {
            await revoke(db, ending.assignments[w.A.tenant]);
          }
        };

        await expect(http.giveMonthly(gift())).resolves.toEqual(
          refused("monthly_account_required"),
        );
        http.wire.after = undefined;
        await expect(http.give(gift())).resolves.toEqual(
          refused("no_donor_account"),
        );

        const unlinked = await giver(db, [w.A]);
        await role(db, null);
        await db.query("DELETE FROM public.account_links WHERE user_id = $1", [
          unlinked.user,
        ]);
        who.actor = actorOf(unlinked);
        await expect(http.giveMonthly(gift())).resolves.toEqual(
          refused("monthly_account_required"),
        );
        expect(http.counts.sendFirst).toBe(0);
        await expect(http.give(gift())).resolves.toMatchObject({ status: 200 });
      }));

    it("N10: config answers the same for an absent fund, a hidden fund, an inactive fund and an absent worker, to a donor of A and to a donor of B only", () =>
      inTx(db, async () => {
        const w = await world(db);
        await role(db, null);

        const fund = async (column: string, value: string | boolean) =>
          readRowId(
            (
              await db.query(
                `INSERT INTO public.funds (tenant_id, legal_entity_id, name, ${column})
               VALUES ($1, $2, 'Unlisted', $3) RETURNING id`,
                [w.A.tenant, w.A.entity, value],
              )
            ).rows[0],
          );

        const hidden = await fund("public_visibility", "hidden");
        const inactive = await fund("is_active", false);
        const who = checkoutSession(null);
        const http = onDatabase(db, who);

        for (const g of [await giver(db, [w.A]), await giver(db, [w.B])]) {
          who.actor = actorOf(g);
          const answers = [];

          for (const target of [
            { fundId: randomUUID() },
            { fundId: hidden },
            { fundId: inactive },
            { missionaryId: randomUUID() },
          ]) {
            answers.push(
              await http.read({ targets: [target], surface: "donor_account" }),
            );
          }

          expect(answers).toEqual(
            answers.map(() => ({
              status: 503,
              body: { error: "giving_unavailable" },
            })),
          );
        }
      }));

    it("N10: a refusal after the provider was read is counted: the repeat check reads the earlier payment once, the assignment is revoked before the second check, which is refused 403; no payment is created or read again", () =>
      inTx(db, async () => {
        const w = await world(db);
        const g = await giver(db, [w.A]);

        const earlier = answer(
          await step(db, { fund: w.A.fund }, "begin", {
            giver: g,
            lines: [{ fund: w.A.fund, amount: 2500 }],
          }),
        );

        await recordReference(
          db,
          readText(earlier.donation_id),
          paymentIntent(),
        );
        const who = checkoutSession(actorOf(g));
        const http = onDatabase(db, who);
        http.wire.after = async (name, nth) => {
          if (name === "check" && nth === 1) {
            await revoke(db, g.assignments[w.A.tenant]);
          }
        };

        const before = await writes(db, [w.A.tenant]);
        await expect(
          http.give(giftBody([{ fundId: w.A.fund, amountCents: 2500 }])),
        ).resolves.toEqual({
          status: 403,
          body: { error: "no_donor_account", guestGivingHost: w.siteA.host },
        });
        expect(http.wire.calls).toEqual([
          "limit",
          "check",
          "check",
          "guest_way",
        ]);
        expect(http.counts).toEqual({
          readPayment: 1,
          sendFirst: 0,
          clientSecret: 0,
        });
        const after = await writes(db, [w.A.tenant]);
        expect(without(after, "attempts")).toEqual(without(before, "attempts"));
        expect(after.attempts).toBe(before.attempts + 2);
      }));
  },
);
