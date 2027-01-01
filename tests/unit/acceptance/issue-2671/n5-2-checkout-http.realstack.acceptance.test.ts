import { z } from "zod";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { createGivingConfigHandler } from "../../../../packages/api/src/donate/guest/config-handler";
import { createGuestIntakeHandler } from "../../../../packages/api/src/donate/guest/intake-handler";
import type { GuestActor } from "../../../../packages/api/src/donate/guest/intake-handler";
import { createRecurringIntakeHandler } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import type { RecurringRpcArgs } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  actorOf,
  answer,
  attempt,
  donorAssignment,
  existingDonor,
  giftRow,
  giver,
  inTx,
  paymentIntent,
  recordReference,
  revoke,
  role,
  step,
  website,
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

const MONTHLY = new Map([
  [
    "signed_in_recurring_gift_for_fund",
    "SELECT public.signed_in_recurring_gift_for_fund($1::uuid,$2::jsonb) AS r",
  ],
  [
    "signed_in_recurring_gift_for_worker",
    "SELECT public.signed_in_recurring_gift_for_worker($1::uuid,$2::jsonb) AS r",
  ],
]);

const WRAPPERS = {
  signed_in_gift_for_fund:
    "SELECT public.signed_in_gift_for_fund(p_fund_id => $1::uuid, p_step => $2, p_request => $3::jsonb) AS r",
  signed_in_gift_for_worker:
    "SELECT public.signed_in_gift_for_worker(p_missionary_id => $1::uuid, p_step => $2, p_request => $3::jsonb) AS r",
};

type Wire = {
  calls: string[];
  paymentAccounts: string[];
  headers: string[];
  after?: (step: string, nth: number) => Promise<void>;
  subscribe?: (group: string) => Promise<void>;
};

type Line = { fundId?: string; missionaryId?: string; amountCents: number };

function checkoutSession(actor: GuestActor | null) {
  return { actor };
}

function onDatabase(
  db: Client,
  who: { actor: GuestActor | null },
  account?: { host: string; tenant: string },
) {
  const wire: Wire = { calls: [], paymentAccounts: [], headers: [] };
  const counts = { readPayment: 0, sendFirst: 0, clientSecret: 0 };
  const sent = new Map<string, string>();

  const rpc = async (
    fn: string,
    args: RecurringRpcArgs,
    _signal?: AbortSignal,
  ) => {
    const monthly = MONTHLY.get(fn);

    const sql =
      monthly ??
      Object.entries(WRAPPERS).find(([command]) => command === fn)?.[1];

    if (!sql) {
      return { data: null, error: { code: "XX000", message: `unwired ${fn}` } };
    }

    const name = monthly ? "monthly" : readText(args.p_step);
    wire.calls.push(name);
    await role(db, null);
    await db.query(
      "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
    );
    await role(db, "service_role");

    const a = await attempt(
      db,
      sql,
      monthly
        ? [args.p_fund_id ?? args.p_missionary_id, JSON.stringify(args.p_req)]
        : [
            args.p_fund_id ?? args.p_missionary_id,
            name,
            JSON.stringify(args.p_request),
          ],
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
    readPayment: async ({ account: connected }) => {
      wire.paymentAccounts.push(connected);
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
    clientSecret: async ({ paymentIntentId, account: connected }) => {
      wire.paymentAccounts.push(connected);
      counts.clientSecret += 1;

      return `${paymentIntentId}_secret_http`;
    },
  });

  const config = createGivingConfigHandler({
    enabled: () => true,
    publishableKey: () => "pk_test_http0001",
    rpc: () => rpc,
    resolveActor: async () => who.actor,
  });

  const recurring = createRecurringIntakeHandler({
    enabled: () => true,
    challengeSecret: () => "1x0000000000000000000000000000000AA",
    verifyChallenge: async () => ({ ok: true as const }),
    rpc: () => rpc,
    resolveActor: async () => who.actor,
    dispatch: {
      sendOperation: async (id) => {
        counts.sendFirst += 1;

        const linked = await db.query(
          "SELECT group_id FROM public.recurring_provider_ops WHERE id = $1",
          [id],
        );

        await wire.subscribe?.(readText(readRow(linked.rows[0]).group_id));

        return null;
      },
    },
    invoices: {
      retrieveInvoiceClientSecret: async ({
        invoiceId,
        account: connected,
      }) => {
        wire.paymentAccounts.push(connected);
        counts.clientSecret += 1;

        return `${invoiceId}_secret_http`;
      },
    },
  });

  const resultOf = async (res: Response) => {
    wire.headers.push(JSON.stringify([...res.headers]));

    return { status: res.status, body: checkoutBody.parse(await res.json()) };
  };

  const host = account?.host ?? CORE;

  const post = (path: string, payload: unknown) =>
    new Request(`https://${host}${path}`, {
      method: "POST",
      headers: {
        host,
        ...(account && { "x-asym-account-tenant": account.tenant }),
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.4",
      },
      body: JSON.stringify(payload),
    });

  return {
    wire,
    counts,
    sent,
    monthly: async (body: ReturnType<typeof giftBody>) => {
      const res = await recurring(
        post("/api/donate/guest", {
          ...body,
          cadence: "monthly",
          anchorDate: new Date().toISOString().slice(0, 10),
        }),
      );

      return await resultOf(res);
    },
    give: async (body: ReturnType<typeof giftBody>) => {
      const res = await intake(post("/api/donate/guest", body));

      return await resultOf(res);
    },
    read: async (body: {
      targets: Omit<Line, "amountCents">[];
      surface: string;
      sourceSiteId?: string;
    }) => {
      const res = await config(post("/api/checkout/config", body));

      return await resultOf(res);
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

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    afterAll(() => db.end());

    const accountOf = async (tenant: string) => {
      vi.stubEnv("DONOR_ACCOUNT_ZONE", CORE);

      const label = await db.query(
        "SELECT public.donor_account_label($1) AS label",
        [tenant],
      );

      return {
        host: `${readText(readRow(label.rows[0]).label)}.${CORE}`,
        tenant,
      };
    };

    it("books a gift and a confirmed repeat only at the address's organization, even with another Site", () =>
      inTx(db, async () => {
        const { A, B, siteB } = await world(db);
        const both = await giver(db, [A, B]);

        const http = onDatabase(
          db,
          checkoutSession(actorOf(both)),
          await accountOf(A.tenant),
        );

        const before = await writes(db, [B.tenant]);

        const first = giftBody([{ fundId: A.fund, amountCents: 2500 }], {
          sourceSiteId: siteB.siteId,
        });

        const initial = await http.give(first);
        expect(initial).toMatchObject({
          status: 200,
          body: { connectedAccountId: A.account },
        });
        const again = { ...first, key: randomUUID() };
        await expect(http.give(again)).resolves.toEqual({
          status: 200,
          body: { repeatCheck: { state: "unavailable", amountCents: 2500 } },
        });
        const decision = { ...again, repeatDecision: "confirmed_unchecked" };
        const repeat = await http.give(decision);
        expect(repeat).toMatchObject({
          status: 200,
          body: { connectedAccountId: A.account },
        });
        expect(repeat.body.intakeId).not.toBe(initial.body.intakeId);

        for (const result of [initial, repeat]) {
          await expect(
            giftRow(db, readText(result.body.intakeId)),
          ).resolves.toMatchObject({
            tenant_id: A.tenant,
            actor_user_id: both.user,
            site_id: null,
          });
        }

        expect(new Set(http.wire.paymentAccounts)).toEqual(
          new Set([A.account]),
        );
        await expect(writes(db, [B.tenant])).resolves.toEqual(before);
      }));

    it.each(["fund", "worker"])(
      "starts a monthly gift for a donor of two at the address's %s and only there",
      (target) =>
        inTx(db, async () => {
          const { A, B, siteA, workerA } = await world(db);
          const kit = monthlyKit(db);
          const both = await kit.newGiver(A);
          await donorAssignment(db, B.tenant, both.user);
          const other = await existingDonor(db, B, { name: "Ada Giver" });
          await db.query(
            "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) SELECT tenant_id, $2, party_id, 'account_claim' FROM public.donors WHERE id = $1",
            [other, both.user],
          );
          const who = checkoutSession(actorOf({ ...both, confirmed: true }));
          const http = onDatabase(db, who, await accountOf(A.tenant));
          http.wire.subscribe = async (group) => {
            await kit.linkSubscription(A, group, both);
          };

          const line =
            target === "fund" ? { fundId: A.fund } : { missionaryId: workerA };

          const body = giftBody([{ ...line, amountCents: 2500 }], {
            sourceSiteId: siteA.siteId,
          });

          const result = await http.monthly(body);
          expect(result).toMatchObject({
            status: 200,
            body: { connectedAccountId: A.account },
          });
          expect(http.wire.paymentAccounts).toEqual([A.account]);

          const rows = await kit.rows(
            `SELECT g.tenant_id, g.id, g.site_id, l.fund_id, l.missionary_id, c.actor_user_id FROM public.recurring_groups g
             JOIN public.recurring_lines l ON l.group_id=g.id AND l.tenant_id=g.tenant_id
             JOIN public.recurring_intake_contacts c ON c.group_id=g.id AND c.tenant_id=g.tenant_id
            WHERE g.tenant_id IN ($1, $2)`,
            [A.tenant, B.tenant],
          );

          expect(rows).toEqual([
            {
              tenant_id: A.tenant,
              id: result.body.intakeId,
              site_id: siteA.siteId,
              fund_id: target === "fund" ? A.fund : null,
              missionary_id: target === "worker" ? workerA : null,
              actor_user_id: both.user,
            },
          ]);
        }),
    );

    it("keeps one-time giving open for an account awaiting a link to its giving record", () =>
      inTx(db, async () => {
        const { A } = await world(db);
        const member = await giver(db, [A]);

        const http = onDatabase(
          db,
          checkoutSession(actorOf(member)),
          await accountOf(A.tenant),
        );

        const body = giftBody([{ fundId: A.fund, amountCents: 2500 }]);

        expect((await http.give(body)).status).toBe(200);
        await expect(
          http.monthly({ ...body, key: randomUUID() }),
        ).resolves.toEqual({
          status: 403,
          body: { error: "monthly_account_required" },
        });
        expect(http.wire.calls).not.toContain("guest_way");
      }));

    it("offers the website the donor came from when the organization has two", () =>
      inTx(db, async () => {
        const { A } = await world(db);
        const other = await website(db, A, false);
        const person = await giver(db, []);

        const http = onDatabase(
          db,
          checkoutSession(actorOf(person)),
          await accountOf(A.tenant),
        );

        const body = giftBody([{ fundId: A.fund, amountCents: 2500 }], {
          sourceSiteId: other.siteId,
        });

        const refused = {
          status: 403,
          body: { error: "no_donor_account", guestGivingHost: other.host },
        };

        await expect(http.give(body)).resolves.toEqual(refused);
        await expect(http.monthly(body)).resolves.toEqual(refused);
      }));

    it("answers foreign and unknown designations alike for every donor and offers the local website only for a missing local account", () =>
      inTx(db, async () => {
        const { A, B, siteA, siteB } = await world(db);
        const account = await accountOf(A.tenant);
        const who = checkoutSession(null);
        const http = onDatabase(db, who, account);
        const both = await giver(db, [A, B]);
        const nobody = await giver(db, []);
        const elsewhere = await giver(db, [B]);
        const before = await writes(db, [A.tenant, B.tenant]);

        const answers = async (fundId: string) => {
          const body = giftBody([{ fundId, amountCents: 2500 }], {
            sourceSiteId: siteB.siteId,
          });

          const repeat = { ...body, repeatDecision: "confirmed_unchecked" };

          return {
            config: await http.read({
              surface: "donor_account",
              targets: [{ fundId }],
              sourceSiteId: siteB.siteId,
            }),
            once: await http.give(body),
            repeat: await http.give(repeat),
            monthly: await http.monthly(body),
          };
        };

        who.actor = actorOf(both);
        const unknown = await answers(randomUUID());
        expect(unknown).toEqual({
          config: { status: 503, body: { error: "giving_unavailable" } },
          once: { status: 400, body: { error: "target_not_found" } },
          repeat: { status: 400, body: { error: "target_not_found" } },
          monthly: { status: 403, body: { error: "monthly_account_required" } },
        });
        const unknownHeaders = http.wire.headers.splice(0);
        const unknownSteps = http.wire.calls.splice(0);

        for (const person of [both, nobody, elsewhere]) {
          who.actor = actorOf(person);
          http.wire.headers.length = 0;
          http.wire.calls.length = 0;
          await expect(answers(B.fund)).resolves.toEqual(unknown);
          expect(http.wire.headers).toEqual(unknownHeaders);
          expect(http.wire.calls).toEqual(unknownSteps);
        }

        for (const person of [nobody, elsewhere]) {
          who.actor = actorOf(person);

          const refused = {
            status: 403,
            body: { error: "no_donor_account", guestGivingHost: siteA.host },
          };

          await expect(answers(A.fund)).resolves.toEqual({
            config: refused,
            once: refused,
            repeat: refused,
            monthly: refused,
          });
        }

        await expect(writes(db, [A.tenant, B.tenant])).resolves.toEqual(before);
        expect(http.counts).toEqual({
          readPayment: 0,
          sendFirst: 0,
          clientSecret: 0,
        });
      }));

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
        await expect(http.monthly(gift())).resolves.toEqual(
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

        await expect(http.monthly(gift())).resolves.toEqual(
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
        await expect(http.monthly(gift())).resolves.toEqual(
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
