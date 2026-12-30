import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  claimEvent,
  core,
  coreOutcome,
  digest,
  endClean,
  enterAs,
  existingDonor,
  giftIntake,
  pay,
  paymentIntent,
  pidOf,
  recordReference,
  replica,
  requiredFixture,
  role,
  said,
  secondEntityBinding,
  seedTwoTenants,
  staff,
  stopAutoPostingElsewhere,
  storeEvent,
  tryApply,
  twoSessions,
  work,
} from "./wp8a-rest2a-harness";
import type { Attempt, PaymentEvent, Side, Staff } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const PAID_AT = Date.UTC(2026, 0, 1, 3) / 1000;

const NEW_YORK = "America/New_York";

const NEW_YORK_DATE = "2025-12-31";

const KIRITIMATI = "Pacific/Kiritimati";

const KIRITIMATI_DATE = "2026-01-01";

const AMOUNT = 10_300;

const AUDIT_ACTION = "adopted_gift_payment_time_recorded";

const MIGRATION = "20270357366406_al2671_adopted_gift_late_success.sql";

const BINDER = "private.date_adopted_gift_from_success(uuid,uuid)";

const ENTITY_LOCK = "private.lock_undated_adopted_gift_entity(uuid,uuid)";

const REDUCER = "tenant_guard.money_apply_payment_event(uuid)";

const DECISION =
  "tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)";

const BIND_SQL =
  "SELECT private.date_adopted_gift_from_success($1::uuid, NULL::uuid)";

const seconds = () => Math.floor(Date.now() / 1000);

const listing = (pi: string, over: JsonObject = {}) => ({
  payments: [
    {
      id: pi,
      object: "payment_intent",
      status: "succeeded",
      amount: AMOUNT,
      amount_received: AMOUNT,
      currency: "usd",
      livemode: false,
      created: seconds() - 7200,
      paid_at: null,
      ...over,
    },
  ],
  complete: true,
  next_cursor: null,
  listed_at: Date.now() / 1000,
  created_gte: seconds() - 30 * 86_400,
  starting_after: null,
});

const migrationBody = (name: string) =>
  readFileSync(`supabase/migrations/${name}`, "utf-8")
    .replace(/^BEGIN;$/m, "")
    .replace(/^COMMIT;$/m, "");

type AdoptedGift = { pi: string; donation: string; staged: string };

type Later = PaymentEvent & { answer: JsonObject };

const NOT_ITS_SUCCESS: [string, (gift: AdoptedGift) => Later][] = [
  [
    "a success for another amount",
    () => ({
      amount: AMOUNT + 1,
      answer: { outcome: "contradiction", reason: "amount_mismatch" },
    }),
  ],
  [
    "a success that collected only part of the amount",
    () => ({
      received: AMOUNT - 1,
      answer: { outcome: "contradiction", reason: "amount_mismatch" },
    }),
  ],
  [
    "a success in another currency",
    () => ({
      currency: "eur",
      answer: { outcome: "contradiction", reason: "amount_mismatch" },
    }),
  ],
  [
    "a success of another payment",
    () => ({
      pi: paymentIntent(),
      answer: { outcome: "unmatched", reason: "no_operation" },
    }),
  ],
  [
    "a processing event",
    () => ({
      type: "payment_intent.processing",
      answer: { outcome: "stale", effect: "processing" },
    }),
  ],
  [
    "a failed charge",
    () => ({
      type: "payment_intent.payment_failed",
      answer: { outcome: "stale", effect: "payment_failed" },
    }),
  ],
  [
    "a cancellation",
    () => ({
      type: "payment_intent.canceled",
      answer: { outcome: "contradiction", reason: "cancel_after_success" },
    }),
  ],
];

const ONE_FACT_OFF: [string, string][] = [
  [
    "the gift's amount",
    "UPDATE public.staged_gifts SET amount = amount + 1 WHERE donation_id = $1",
  ],
  [
    "the gift's currency",
    "UPDATE public.staged_gifts SET currency = 'eur' WHERE donation_id = $1",
  ],
  [
    "the gift's payment",
    "UPDATE public.staged_gifts SET stripe_payment_intent_id = stripe_payment_intent_id || 'x' WHERE donation_id = $1",
  ],
  [
    "a gift that already names an event",
    "UPDATE public.staged_gifts SET stripe_event_id = 'evt_earlier' WHERE donation_id = $1",
  ],
  [
    "a gift that already has a payment time",
    "UPDATE public.staged_gifts SET paid_at = '2026-02-03T04:05:06Z' WHERE donation_id = $1",
  ],
  [
    "a gift that already has a date",
    "UPDATE public.staged_gifts SET gift_date = '2026-02-03', gift_date_time_zone = 'America/New_York' WHERE donation_id = $1",
  ],
  [
    "a posted gift",
    "UPDATE public.staged_gifts SET status = 'posted' WHERE donation_id = $1",
  ],
  [
    "a failed gift",
    "UPDATE public.staged_gifts SET status = 'failed' WHERE donation_id = $1",
  ],
  [
    "a gift that never had the adoption hold",
    "UPDATE public.staged_gift_holds SET reason = 'large_gift' WHERE donation_id = $1",
  ],
  [
    "a gift with no adoption decision",
    "DELETE FROM public.parked_provider_resolutions WHERE donation_id = $1",
  ],
  [
    "a decision that did not adopt",
    "UPDATE public.parked_provider_resolutions SET outcome = 'abandoned' WHERE donation_id = $1",
  ],
  [
    "a decision that already rests on an event",
    "UPDATE public.parked_provider_resolutions SET evidence_event_id = gen_random_uuid() WHERE donation_id = $1",
  ],
  [
    "a decision about another payment",
    "UPDATE public.parked_provider_resolutions SET payment_object_id = payment_object_id || 'x' WHERE donation_id = $1",
  ],
  [
    "a decision on another account",
    "UPDATE public.parked_provider_resolutions SET provider_account_ref = 'acct_other' WHERE donation_id = $1",
  ],
  [
    "a decision in the other mode",
    "UPDATE public.parked_provider_resolutions SET livemode = NOT livemode WHERE donation_id = $1",
  ],
];

const CANCELED: PaymentEvent = { type: "payment_intent.canceled" };

const CONTRADICTIONS: [string, PaymentEvent][] = [
  ["a cancellation", CANCELED],
  ["a success for another amount", { amount: AMOUNT + 1 }],
];

type Reversal = {
  kind: "refund" | "dispute";
  done: string;
  undone: string;
  closed: string;
};

const REVERSALS: Reversal[] = [
  {
    kind: "refund",
    done: "succeeded",
    undone: "failed",
    closed: "refunded",
  },
  { kind: "dispute", done: "lost", undone: "won", closed: "voided" },
];

const STEPS = [
  "contradicted",
  "case closed",
  "paid",
  "returned",
  "reinstated",
] as const;

type Step = (typeof STEPS)[number];

const comesAfter = (step: Step): Step | null => {
  if (step === "case closed") {
    return "contradicted";
  }

  return step === "reinstated" ? "returned" : null;
};

const ordersOf = (steps: readonly Step[]): Step[][] => {
  if (steps.length === 0) {
    return [[]];
  }

  return steps
    .filter((step) => {
      const earlier = comesAfter(step);

      return earlier === null || !steps.includes(earlier);
    })
    .flatMap((step) =>
      ordersOf(steps.filter((other) => other !== step)).map((rest) => [
        step,
        ...rest,
      ]),
    );
};

describe.skipIf(!ADMIN_URL)(
  "a gift finance adopted without a payment time (AL-2671 FR-121)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    async function inTx<T>(fn: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        return await fn();
      } finally {
        await db.query("ROLLBACK");
      }
    }

    async function comparePayments(side: Side, page: unknown) {
      await role(db, null);

      const account = await db.query(
        "SELECT id FROM public.payment_provider_accounts WHERE tenant_id = $1 AND provider_account_id = $2",
        [side.tenant, side.account],
      );

      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");

      const compared = await db.query(
        "SELECT public.compare_provider_payments($1, $2::jsonb) AS r",
        [readRowId(account.rows[0]), JSON.stringify(page)],
      );

      await role(db, null);

      return readCommand(compared.rows[0]);
    }

    async function sourceIntake(side: Side, pi = paymentIntent()) {
      const intake = await giftIntake(db, side, {
        lines: [{ amount: AMOUNT, fund: side.fund }],
      });

      await recordReference(db, intake.donationId, pi);

      return { pi, donation: intake.donationId };
    }

    async function openListedPayment(
      side: Side,
      paidAt: number | null = null,
      existingPi?: string,
    ) {
      const pi = existingPi ?? (await sourceIntake(side)).pi;
      await comparePayments(side, listing(pi, { paid_at: paidAt }));
      await role(db, null);

      const opened = await db.query(
        "SELECT id FROM public.payment_event_cases WHERE tenant_id = $1 AND payment_object_id = $2 AND kind = 'effect_missing_in_core'",
        [side.tenant, pi],
      );

      return { pi, item: readRowId(opened.rows[0]) };
    }

    const decideToAdopt = (
      client: Client,
      side: Side,
      who: Staff,
      item: string,
    ) =>
      asCaller(
        client,
        who,
        "SELECT public.resolve_parked_provider_work('event_case', $1, 0, 'adopt', 'Provider listing shows the collection', true, NULL, $2::jsonb) AS r",
        [item, JSON.stringify([{ fund_id: side.fund, amount: AMOUNT }])],
      );

    async function adopt(
      side: Side,
      admin: Staff,
      paidAt: number | null = null,
      existingPi?: string,
    ): Promise<AdoptedGift> {
      const { pi, item } = await openListedPayment(side, paidAt, existingPi);
      const adopted = await decideToAdopt(db, side, admin, item);

      expect(adopted.ok, adopted.message).toBe(true);
      const donation = readText(readCommand(adopted.rows[0]).donationId);
      await role(db, null);

      const staged = await db.query(
        "SELECT id FROM public.staged_gifts WHERE donation_id = $1",
        [donation],
      );

      return { pi, donation, staged: readRowId(staged.rows[0]) };
    }

    const storeSuccess = (
      client: Client,
      side: Side,
      pi: string,
      over: PaymentEvent = {},
    ) =>
      storeEvent(client, side, {
        pi,
        amount: AMOUNT,
        created: PAID_AT,
        payload: (event) => {
          const object = readRow(readRow(event.data).object);

          return {
            ...event,
            data: { object: { ...object, payment_method_types: ["card"] } },
          };
        },
        ...over,
      });

    async function datingOf(donation: string) {
      await role(db, null);

      const rows = await db.query(
        `SELECT s.stripe_event_id AS event,
                extract(epoch FROM s.paid_at)::integer AS paid_at,
                s.gift_date::text AS gift_date,
                s.gift_date_time_zone AS zone,
                s.gift_date IS NULL OR s.gift_date = d.gift_date AS intake_agrees
           FROM public.staged_gifts AS s
           JOIN public.donations AS d ON d.tenant_id = s.tenant_id AND d.id = s.donation_id
          WHERE s.donation_id = $1`,
        [donation],
      );

      return requiredFixture(readRows(rows.rows)[0]);
    }

    const UNDATED = {
      event: null,
      paid_at: null,
      gift_date: null,
      zone: null,
      intake_agrees: true,
    };

    const datedBy = (
      event: string,
      zone: string | null = NEW_YORK,
      giftDate: string | null = NEW_YORK_DATE,
    ) => ({
      event,
      paid_at: PAID_AT,
      gift_date: giftDate,
      zone,
      intake_agrees: true,
    });

    async function auditOf(tenant: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            "SELECT user_id, resource_type, resource_id, details || jsonb_build_object('paid_at', extract(epoch FROM (details ->> 'paid_at')::timestamptz)::integer) AS details FROM public.audit_logs WHERE tenant_id = $1 AND action = $2 ORDER BY created_at, id",
            [tenant, AUDIT_ACTION],
          )
        ).rows,
      );
    }

    async function withoutDating(tenant: string) {
      await role(db, null);

      const rows = async (sql: string) =>
        readRows((await db.query(sql, [tenant])).rows);

      return digest({
        staged: await rows(
          "SELECT to_jsonb(s) - ARRAY['stripe_event_id', 'paid_at', 'gift_date', 'gift_date_time_zone'] AS row FROM public.staged_gifts AS s WHERE tenant_id = $1 ORDER BY id",
        ),
        intakes: await rows(
          "SELECT to_jsonb(d) - 'gift_date' AS row FROM public.donations AS d WHERE tenant_id = $1 ORDER BY id",
        ),
        lines: await rows(
          "SELECT to_jsonb(l) AS row FROM public.donation_intake_lines AS l WHERE tenant_id = $1 ORDER BY donation_id, line_number",
        ),
        allocations: await rows(
          "SELECT to_jsonb(a) AS row FROM public.staged_gift_allocations AS a WHERE tenant_id = $1 ORDER BY staged_gift_id, line_number",
        ),
        holds: await rows(
          "SELECT to_jsonb(h) AS row FROM public.staged_gift_holds AS h WHERE tenant_id = $1 ORDER BY id",
        ),
        cases: await rows(
          "SELECT to_jsonb(c) AS row FROM public.payment_event_cases AS c WHERE tenant_id = $1 ORDER BY id",
        ),
        decisions: await rows(
          "SELECT to_jsonb(r) AS row FROM public.parked_provider_resolutions AS r WHERE tenant_id = $1 ORDER BY item_id",
        ),
        requests: await rows(
          "SELECT to_jsonb(o) AS row FROM public.donation_saga_outbox AS o WHERE tenant_id = $1 ORDER BY id",
        ),
        posted: await rows(
          "SELECT to_jsonb(p) AS row FROM public.posted_gifts AS p WHERE tenant_id = $1 ORDER BY id",
        ),
        entries: await rows(
          "SELECT to_jsonb(e) AS row FROM public.posted_gift_entries AS e WHERE tenant_id = $1 ORDER BY id",
        ),
        receipts: await rows(
          "SELECT to_jsonb(f) AS row FROM public.gift_receipt_facts AS f WHERE tenant_id = $1 ORDER BY id",
        ),
        tasks: await rows(
          "SELECT to_jsonb(t) AS row FROM public.mission_control_tasks AS t WHERE tenant_id = $1 ORDER BY id",
        ),
      });
    }

    const datingRows = async (tenant: string) => {
      await role(db, null);

      return digest(
        (
          await db.query(
            "SELECT id, stripe_event_id, paid_at, gift_date, gift_date_time_zone FROM public.staged_gifts WHERE tenant_id = $1 ORDER BY id",
            [tenant],
          )
        ).rows,
      );
    };

    const setZone = (
      client: Client,
      who: Staff,
      entity: string,
      zone: string,
    ) =>
      asCaller(
        client,
        who,
        "SELECT public.set_legal_entity_tax_time_zone($1, $2, $3, $4) AS r",
        [who.tenant, entity, zone, "Issuer tax time zone for receipts"],
      );

    async function clearZone(client: Client, entity: string) {
      await role(client, null);
      await client.query(
        "UPDATE public.legal_entities SET tax_time_zone = NULL WHERE id = $1",
        [entity],
      );
    }

    async function asService(sql: string, params: unknown[] = []) {
      await enterAs(db, "service_role", "");
      const answer = await attempt(db, sql, params);
      await role(db, null);

      return answer;
    }

    async function bind(tenant: string | null, donation: string) {
      if (tenant) {
        await enterAs(db, "tenant_guard", tenant);
      } else {
        await db.query(
          "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
        );
        await role(db, "tenant_guard");
      }

      const bound = await attempt(db, BIND_SQL, [donation]);
      await role(db, null);
      expect(bound.ok, bound.message).toBe(true);
    }

    async function definitionOf(signature: string) {
      const found = await db.query(
        "SELECT pg_catalog.pg_get_functiondef($1::regprocedure) AS body",
        [signature],
      );

      return readText(readRow(found.rows[0]).body);
    }

    async function revisionOf(staged: string) {
      await role(db, null);

      const found = await db.query(
        "SELECT updated_at::text AS rev FROM public.staged_gifts WHERE id = $1",
        [staged],
      );

      return readText(readRow(found.rows[0]).rev);
    }

    async function clearForPosting(
      side: Side,
      admin: Staff,
      gift: AdoptedGift,
    ) {
      const donor = await existingDonor(db, side, {
        name: "Ada Adopted",
        email: `${randomUUID()}@example.test`,
      });

      const linked = await asCaller(
        db,
        admin,
        "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r",
        [
          side.tenant,
          gift.staged,
          donor,
          await revisionOf(gift.staged),
          "The giver called about this gift",
          "contribution_hub",
        ],
      );

      expect(linked.ok, linked.message).toBe(true);
      await role(db, null);

      const holds = await db.query(
        "SELECT id FROM public.staged_gift_holds WHERE staged_gift_id = $1 AND resolved_at IS NULL ORDER BY reason",
        [gift.staged],
      );

      expect(holds.rows).not.toEqual([]);

      for (const hold of holds.rows) {
        const cleared = await asCaller(
          db,
          admin,
          "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
          [side.tenant, readRowId(hold), "Reviewed the adoption"],
        );

        expect(cleared.ok, cleared.message).toBe(true);
      }
    }

    const approve = async (admin: Staff, gift: AdoptedGift) =>
      await asCaller(
        db,
        admin,
        "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
        [
          admin.tenant,
          gift.staged,
          await revisionOf(gift.staged),
          randomUUID(),
          "Post the adopted gift",
        ],
      );

    async function postedOf(donation: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT p.gift_date::text AS gift_date, p.gift_date_time_zone AS zone,
                    f.evidence_ref, f.gift_method,
                    extract(epoch FROM f.settlement_at)::integer AS settled_at
               FROM public.posted_gifts AS p
               LEFT JOIN public.contribution_dating_facts AS f ON f.posted_gift_id = p.id
              WHERE p.donation_id = $1`,
            [donation],
          )
        ).rows,
      );
    }

    async function contradict(
      side: Side,
      gift: Pick<AdoptedGift, "pi" | "donation">,
      over: PaymentEvent = CANCELED,
    ) {
      const event = await storeSuccess(db, side, gift.pi, over);

      await expect(work(db, event.id)).resolves.toMatchObject({
        outcome: "contradiction",
        donation_id: gift.donation,
      });

      const opened = await db.query(
        "SELECT id FROM public.payment_event_cases WHERE tenant_id = $1 AND event_id = $2 AND kind = 'payment_contradiction' AND resolved_at IS NULL",
        [side.tenant, event.id],
      );

      return readRowId(opened.rows[0]);
    }

    const decide = (client: Client, who: Staff, item: string) =>
      asCaller(
        client,
        who,
        "SELECT public.resolve_parked_provider_work('event_case', $1, 0, 'abandon', 'Checked with the provider', true, NULL, NULL) AS r",
        [item],
      );

    async function closeCase(who: Staff, item: string) {
      const decided = await decide(db, who, item);
      expect(decided.ok, decided.message).toBe(true);
      await role(db, null);

      return readCommand(decided.rows[0]);
    }

    async function pays(side: Side, gift: AdoptedGift) {
      const success = await storeSuccess(db, side, gift.pi);

      await expect(work(db, success.id)).resolves.toMatchObject({
        outcome: "applied",
        effect: "succeeded",
        donation_id: gift.donation,
      });

      return success;
    }

    async function serviceCommand(sql: string, params: unknown[]) {
      const answer = await asService(sql, params);
      expect(answer.ok, answer.message).toBe(true);

      return readCommand(answer.rows[0]);
    }

    const reversalId = (kind: Reversal["kind"]) =>
      `${kind === "refund" ? "re" : "dp"}_${randomUUID().replaceAll("-", "")}`;

    const reduceSql = (kind: Reversal["kind"]) =>
      `SELECT public.reduce_deferred_${kind}($1::uuid, $2) AS r`;

    async function claimReversal(
      side: Side,
      gift: AdoptedGift,
      kind: Reversal["kind"],
      status: string,
      id: string,
    ): Promise<[string, number]> {
      const refundType =
        status === "failed" ? "refund.failed" : "refund.updated";

      const stored = await storeEvent(db, side, {
        type: kind === "dispute" ? "charge.dispute.updated" : refundType,
        payload: (event) => ({
          ...event,
          data: {
            object: {
              object: kind,
              id,
              amount: AMOUNT,
              status,
              currency: "usd",
              livemode: false,
              payment_intent: gift.pi,
            },
          },
        }),
      });

      const claimed = await claimEvent(db, stored.id);
      await expect(
        serviceCommand("SELECT public.defer_payment_event($1, $2) AS r", [
          stored.id,
          claimed.attempt,
        ]),
      ).resolves.toMatchObject({ outcome: "deferred" });

      const claim = await serviceCommand(
        `SELECT public.claim_deferred_${kind}($1) AS r`,
        [stored.id],
      );

      expect(claim.claimed).toBe(true);

      return [stored.id, readInteger(claim.attempt)];
    }

    async function reverse(
      side: Side,
      gift: AdoptedGift,
      kind: Reversal["kind"],
      status: string,
      id: string,
    ) {
      const claim = await claimReversal(side, gift, kind, status, id);

      await expect(
        serviceCommand(reduceSql(kind), claim),
      ).resolves.toMatchObject({ outcome: "applied" });
    }

    async function statusOf(gift: AdoptedGift) {
      await role(db, null);

      const found = await db.query(
        "SELECT status FROM public.staged_gifts WHERE id = $1",
        [gift.staged],
      );

      return readText(readRow(found.rows[0]).status);
    }

    async function openLiveMode(side: Side) {
      await role(db, null);
      const intent = randomUUID();
      await db.query(
        `INSERT INTO public.payment_onboarding_intents
           (id, tenant_id, legal_entity_id, livemode, version, status, reason, created_by, assignment_id,
            provider_account_id, confirmed_at, confirmed_by_event)
         VALUES ($1, $2, $3, true, 1, 'confirmed', 'Live mode', gen_random_uuid(), gen_random_uuid(),
                 $4, now(), 'evt_live_mode')`,
        [intent, side.tenant, side.entity, side.account],
      );
      await db.query(
        `INSERT INTO public.payment_provider_accounts
           (tenant_id, legal_entity_id, provider_account_id, livemode, onboarding_intent_id, confirmed_at)
         VALUES ($1, $2, $3, true, $4, now())`,
        [side.tenant, side.entity, side.account, intent],
      );
    }

    it("takes its date from its own signed success, on the day the issuer's zone gives that payment, and changes nothing else", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const adminB = await staff(db, B, "admin");
        const gift = await adopt(A, admin);
        const other = await adopt(A, admin);
        await adopt(B, adminB);

        await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);

        const before = await withoutDating(A.tenant);
        const otherOrganization = await withoutDating(B.tenant);
        const otherDates = await datingRows(B.tenant);
        const success = await storeSuccess(db, A, gift.pi);

        await expect(work(db, success.id)).resolves.toMatchObject({
          outcome: "applied",
          effect: "succeeded",
          donation_id: gift.donation,
          staged_gift_id: null,
        });

        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId),
        );
        await expect(datingOf(other.donation)).resolves.toEqual(UNDATED);
        await expect(withoutDating(A.tenant)).resolves.toBe(before);
        await expect(withoutDating(B.tenant)).resolves.toBe(otherOrganization);
        await expect(datingRows(B.tenant)).resolves.toBe(otherDates);
      }));

    it("lends the success to no other gift, even one of the same amount that names the same payment", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);
        const other = await adopt(A, admin);
        await replica(
          db,
          "UPDATE public.staged_gifts SET stripe_payment_intent_id = $2 WHERE id = $1",
          [other.staged, gift.pi],
        );

        const success = await pays(A, gift);
        await bind(A.tenant, other.donation);

        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId),
        );
        await expect(datingOf(other.donation)).resolves.toEqual(UNDATED);
        await expect(auditOf(A.tenant)).resolves.toHaveLength(1);
      }));

    it("leaves one audit row that names the gift, the decision, the event and the date, and no amount, name or payload", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);
        const success = await storeSuccess(db, A, gift.pi);
        await work(db, success.id);

        const decided = await db.query(
          "SELECT item_id AS id FROM public.parked_provider_resolutions WHERE tenant_id = $1 AND donation_id = $2",
          [A.tenant, gift.donation],
        );

        const recorded = await auditOf(A.tenant);

        expect(recorded).toEqual([
          {
            user_id: null,
            resource_type: "staged_gift",
            resource_id: gift.staged,
            details: {
              donation_id: gift.donation,
              case_id: readRowId(decided.rows[0]),
              event_id: success.id,
              stripe_event_id: success.stripeEventId,
              paid_at: PAID_AT,
              gift_date: NEW_YORK_DATE,
              gift_date_time_zone: NEW_YORK,
            },
          },
        ]);
        await expect(auditOf(B.tenant)).resolves.toEqual([]);
      }));

    it("without a tax time zone it keeps the payment time and waits, is dated once the zone is set, and a later zone moves nothing", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        await clearZone(db, A.entity);
        const gift = await adopt(A, admin);
        const success = await storeSuccess(db, A, gift.pi);
        await work(db, success.id);

        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId, null, null),
        );

        const zoned = await setZone(db, admin, A.entity, KIRITIMATI);
        expect(zoned.ok, zoned.message).toBe(true);

        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId, KIRITIMATI, KIRITIMATI_DATE),
        );

        const moved = await setZone(db, admin, A.entity, NEW_YORK);
        expect(moved.ok, moved.message).toBe(true);

        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId, KIRITIMATI, KIRITIMATI_DATE),
        );
      }));

    it("a gift whose adoption hold finance already cleared could not post without a payment time, and after its success finance posts it on that date with the event as evidence", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);
        await clearForPosting(A, admin, gift);

        await expect(approve(admin, gift)).resolves.toMatchObject({
          ok: false,
          message: "staged_gift_payment_time_unknown",
        });

        const success = await storeSuccess(db, A, gift.pi);
        await work(db, success.id);

        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId),
        );
        await expect(postedOf(gift.donation)).resolves.toEqual([]);

        const posted = await approve(admin, gift);
        expect(posted.ok, posted.message).toBe(true);

        await expect(postedOf(gift.donation)).resolves.toEqual([
          {
            gift_date: NEW_YORK_DATE,
            zone: NEW_YORK,
            evidence_ref: success.stripeEventId,
            gift_method: "card",
            settled_at: PAID_AT,
          },
        ]);
      }));

    it("a success does not post the gift: automatic posting neither lists it nor takes it, with its hold open or cleared", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        await stopAutoPostingElsewhere(db, A.tenant);

        const enabled = await asCaller(
          db,
          admin,
          "SELECT public.set_auto_posting_enabled($1, true, 'Automatic posting for this organization') AS r",
          [A.tenant],
        );

        expect(enabled.ok, enabled.message).toBe(true);

        const held = await adopt(A, admin);
        const cleared = await adopt(A, admin);
        await clearForPosting(A, admin, cleared);

        for (const gift of [held, cleared]) {
          await work(db, (await storeSuccess(db, A, gift.pi)).id);
        }

        const due = await asService(
          "SELECT d.id FROM public.money_due_work(NULL) AS d WHERE d.kind = 'auto_post'",
        );

        expect(due.ok, due.message).toBe(true);

        const listed = due.rows.map((row) => readRowId(row));

        for (const gift of [held, cleared]) {
          expect(listed).not.toContain(gift.staged);

          const run = await asService(
            "SELECT public.auto_post_staged_gift($1::uuid) AS r",
            [gift.staged],
          );

          expect(run.ok, run.message).toBe(true);
          expect(readCommand(run.rows[0]).outcome).not.toBe("posted");
          await expect(postedOf(gift.donation)).resolves.toEqual([]);
          await expect(datingOf(gift.donation)).resolves.toMatchObject({
            gift_date: NEW_YORK_DATE,
          });
        }
      }));

    it("takes the first success once: applying the event again and a second success of the same payment change nothing and add no audit row", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);
        const success = await storeSuccess(db, A, gift.pi);
        await work(db, success.id);
        const dated = await datingRows(A.tenant);
        const rest = await withoutDating(A.tenant);

        expect(coreOutcome(await core(db, A.tenant, success.id))).toMatchObject(
          { outcome: "no_change", effect: "succeeded" },
        );

        const second = await storeSuccess(db, A, gift.pi, {
          created: PAID_AT + 40 * 86_400,
        });

        await expect(work(db, second.id)).resolves.toMatchObject({
          outcome: "no_change",
          effect: "succeeded",
        });
        await bind(A.tenant, gift.donation);

        await expect(datingRows(A.tenant)).resolves.toBe(dated);
        await expect(withoutDating(A.tenant)).resolves.toBe(rest);
        await expect(auditOf(A.tenant)).resolves.toHaveLength(1);
      }));

    it("gifts that already have a payment time keep it: one adopted with the listing's time, and one that came in through its own success", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const listedAt = PAID_AT - 90 * 86_400;
        const listed = await adopt(A, admin, listedAt);

        const ordinary = await giftIntake(db, A, {
          lines: [{ amount: AMOUNT, fund: A.fund }],
        });

        const paid = await pay(db, ordinary, undefined, PAID_AT);
        const before = await datingRows(A.tenant);

        await expect(datingOf(listed.donation)).resolves.toMatchObject({
          event: null,
          paid_at: listedAt,
        });
        await expect(datingOf(ordinary.donationId)).resolves.toMatchObject({
          event: paid.event.stripeEventId,
          paid_at: PAID_AT,
        });

        await expect(
          work(db, (await storeSuccess(db, A, listed.pi)).id),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          work(
            db,
            (await storeSuccess(db, A, paid.pi, { created: PAID_AT + 86_400 }))
              .id,
          ),
        ).resolves.toMatchObject({ outcome: "no_change" });

        await expect(datingRows(A.tenant)).resolves.toBe(before);
        await expect(auditOf(A.tenant)).resolves.toEqual([]);
      }));

    it.each(NOT_ITS_SUCCESS)("stays undated after %s", (_name, later) =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);
        const { answer, ...event } = later(gift);
        const stored = await storeSuccess(db, A, gift.pi, event);

        expect(coreOutcome(await core(db, A.tenant, stored.id))).toMatchObject(
          answer,
        );
        await bind(A.tenant, gift.donation);

        await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);
        await expect(auditOf(A.tenant)).resolves.toEqual([]);
      }),
    );

    it("stays undated after a success that names an invoice, which the invoice path owns", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);

        const stored = await storeSuccess(db, A, gift.pi, {
          payload: (event) => {
            const object = readRow(readRow(event.data).object);

            return {
              ...event,
              data: {
                object: {
                  ...object,
                  payment_details: {
                    order_reference: `in_${randomUUID().replaceAll("-", "")}`,
                  },
                },
              },
            };
          },
        });

        await expect(work(db, stored.id)).resolves.toMatchObject({
          outcome: "handled_by_invoice",
        });
        await bind(A.tenant, gift.donation);

        await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);
        await expect(auditOf(A.tenant)).resolves.toEqual([]);
      }));

    it("stays undated after the same payment succeeds on another account, in the other mode or in another organization", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);
        const second = await secondEntityBinding(db, A);
        await openLiveMode(A);

        const elsewhere = [
          [A.tenant, { ...A, account: second.account }, {}],
          [A.tenant, A, { livemode: true }],
          [B.tenant, B, {}],
        ] as const;

        for (const [tenant, side, over] of elsewhere) {
          const stored = await storeSuccess(db, side, gift.pi, over);

          expect(coreOutcome(await core(db, tenant, stored.id))).toMatchObject({
            outcome: "unmatched",
            reason: "no_operation",
          });
          await bind(tenant, gift.donation);
          await bind(A.tenant, gift.donation);
        }

        await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);
        await expect(auditOf(A.tenant)).resolves.toEqual([]);
        await expect(auditOf(B.tenant)).resolves.toEqual([]);
      }));

    it.each(ONE_FACT_OFF)(
      "takes nothing from its accepted success when one fact is off: %s",
      (_name, sql) =>
        inTx(async () => {
          const { A } = await seedTwoTenants(db);
          const admin = await staff(db, A, "admin");
          const gift = await adopt(A, admin);
          await db.query(
            "ALTER TABLE public.parked_provider_resolutions DISABLE TRIGGER parked_decisions_sealed",
          );
          await replica(db, sql, [gift.donation]);
          const before = await datingRows(A.tenant);
          const success = await storeSuccess(db, A, gift.pi);

          expect(
            coreOutcome(await core(db, A.tenant, success.id)),
          ).toMatchObject({ outcome: "applied", donation_id: gift.donation });

          await expect(datingRows(A.tenant)).resolves.toBe(before);
          await expect(auditOf(A.tenant)).resolves.toEqual([]);
        }),
    );

    it.each(CONTRADICTIONS)(
      "waits while an open case says that %s contradicts the payment, and takes its date once finance closes that case, whether the success came before or after",
      (_name, first) =>
        inTx(async () => {
          const { A } = await seedTwoTenants(db);
          const admin = await staff(db, A, "admin");
          const paidLast = await adopt(A, admin);
          const closedLast = await adopt(A, admin);
          const open = await adopt(A, admin);

          await closeCase(admin, await contradict(A, paidLast, first));
          const waiting = await contradict(A, closedLast, first);
          await contradict(A, open, first);

          const early = await pays(A, paidLast);
          const late = await pays(A, closedLast);
          await pays(A, open);

          await expect(datingOf(paidLast.donation)).resolves.toEqual(
            datedBy(early.stripeEventId),
          );
          await expect(datingOf(closedLast.donation)).resolves.toEqual(UNDATED);
          await expect(datingOf(open.donation)).resolves.toEqual(UNDATED);

          await expect(closeCase(admin, waiting)).resolves.toEqual({
            outcome: "abandoned",
            donationId: closedLast.donation,
            replayed: false,
          });

          await expect(datingOf(closedLast.donation)).resolves.toEqual(
            datedBy(late.stripeEventId),
          );
          await expect(datingOf(open.donation)).resolves.toEqual(UNDATED);

          const dates = await datingRows(A.tenant);
          const rest = await withoutDating(A.tenant);

          await expect(closeCase(admin, waiting)).resolves.toMatchObject({
            replayed: true,
          });
          await expect(datingRows(A.tenant)).resolves.toBe(dates);
          await expect(withoutDating(A.tenant)).resolves.toBe(rest);

          const recorded = (await auditOf(A.tenant)).map((row) => [
            row.user_id,
            row.resource_id,
          ]);

          expect(recorded).toHaveLength(2);
          expect(recorded).toEqual(
            expect.arrayContaining([
              [null, paidLast.staged],
              [admin.user, closedLast.staged],
            ]),
          );
        }),
    );

    it("the decision that closes the case changes no hold, status, line, donor or posting, and finance then posts the gift on that date", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);

        const giftRows = async (donation: string) => {
          await role(db, null);

          const rows = await db.query(
            `SELECT to_jsonb(s) - ARRAY['stripe_event_id', 'paid_at', 'gift_date', 'gift_date_time_zone'] AS gift,
                    (SELECT jsonb_agg(to_jsonb(h) ORDER BY h.id) FROM public.staged_gift_holds AS h WHERE h.staged_gift_id = s.id) AS holds,
                    (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.line_number) FROM public.staged_gift_allocations AS a WHERE a.staged_gift_id = s.id) AS lines,
                    (SELECT to_jsonb(d) - 'gift_date' FROM public.donations AS d WHERE d.id = s.donation_id) AS intake
               FROM public.staged_gifts AS s
              WHERE s.donation_id = $1`,
            [donation],
          );

          return requiredFixture(readRows(rows.rows)[0]);
        };

        const item = await contradict(A, gift);
        const success = await pays(A, gift);
        const before = await giftRows(gift.donation);
        await closeCase(admin, item);

        await expect(giftRows(gift.donation)).resolves.toEqual(before);
        await expect(postedOf(gift.donation)).resolves.toEqual([]);

        await clearForPosting(A, admin, gift);
        const posted = await approve(admin, gift);
        expect(posted.ok, posted.message).toBe(true);

        await expect(postedOf(gift.donation)).resolves.toEqual([
          {
            gift_date: NEW_YORK_DATE,
            zone: NEW_YORK,
            evidence_ref: success.stripeEventId,
            gift_method: "card",
            settled_at: PAID_AT,
          },
        ]);
      }));

    it("with two contradictions it waits for both: the first case that closes dates nothing, the last one does", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);
        const items: string[] = [];

        for (const [, first] of CONTRADICTIONS) {
          items.push(await contradict(A, gift, first));
        }

        const success = await pays(A, gift);
        const [one, two] = items;

        await closeCase(admin, requiredFixture(one));
        await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);
        await expect(auditOf(A.tenant)).resolves.toEqual([]);

        await closeCase(admin, requiredFixture(two));
        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId),
        );
        await expect(auditOf(A.tenant)).resolves.toHaveLength(1);
      }));

    it("waits for the last contradiction on the original intake and ignores the same payment id on another account", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const source = await sourceIntake(A);

        const wrongAmount = {
          type: "payment_intent.processing",
          amount: AMOUNT + 1,
        };

        const first = await contradict(A, source, wrongAmount);

        const last = await contradict(A, source, {
          ...wrongAmount,
          type: "payment_intent.payment_failed",
        });

        const gift = await adopt(A, admin, null, source.pi);
        expect(gift.donation).not.toBe(source.donation);

        const other = {
          ...A,
          ...(await secondEntityBinding(db, A)),
          entity: A.otherEntity,
        };

        const unrelated = await sourceIntake(other, gift.pi);
        await contradict(other, unrelated, wrongAmount);
        const success = await pays(A, gift);

        await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);
        await closeCase(admin, first);
        await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);
        await expect(closeCase(admin, last)).resolves.toMatchObject({
          outcome: "abandoned",
          donationId: source.donation,
        });
        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId),
        );
        await expect(auditOf(A.tenant)).resolves.toEqual([
          expect.objectContaining({
            resource_id: gift.staged,
            user_id: admin.user,
          }),
        ]);
      }));

    it("closing a contradiction without an accepted success of the gift dates nothing", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");

        for (const [, first] of CONTRADICTIONS) {
          const gift = await adopt(A, admin);
          await closeCase(admin, await contradict(A, gift, first));
          await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);
        }

        await expect(auditOf(A.tenant)).resolves.toEqual([]);
      }));

    it("a refused decision dates nothing and leaves the case open: without the right to provider actions, from another organization, or on a changed case", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);
        const item = await contradict(A, gift);
        await pays(A, gift);
        const rest = await withoutDating(A.tenant);

        for (const [who, code] of [
          [await staff(db, A, "member_care"), "42501"],
          [await staff(db, B, "admin"), "P0002"],
        ] as const) {
          await expect(decide(db, who, item)).resolves.toMatchObject({
            ok: false,
            code,
          });
        }

        await expect(
          asCaller(
            db,
            admin,
            "SELECT public.resolve_parked_provider_work('event_case', $1, 1, 'abandon', 'Checked with the provider', true, NULL, NULL) AS r",
            [item],
          ),
        ).resolves.toMatchObject({ ok: false, code: "55000" });

        await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);
        await expect(withoutDating(A.tenant)).resolves.toBe(rest);
        await expect(auditOf(A.tenant)).resolves.toEqual([]);
      }));

    it("closing a case of another kind about the same payment dates nothing", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);
        const success = await pays(A, gift);
        await replica(
          db,
          "UPDATE public.staged_gifts SET stripe_event_id = NULL, paid_at = NULL, gift_date = NULL, gift_date_time_zone = NULL WHERE id = $1",
          [gift.staged],
        );

        const listed = await replica(
          db,
          `INSERT INTO public.payment_event_cases
             (tenant_id, kind, provenance, payment_object_id, donation_id, legal_entity_id,
              provider_account_ref, livemode, provider_object)
           VALUES ($1, 'effect_missing_at_provider', 'reconciliation', $2, $3, $4, $5, false, '{}')
           RETURNING id`,
          [A.tenant, gift.pi, gift.donation, A.entity, A.account],
        );

        await closeCase(admin, readRowId(listed[0]));
        await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);

        await closeCase(admin, await contradict(A, gift));
        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId),
        );
      }));

    it.each(REVERSALS)(
      "a gift closed by a $kind takes its success without reopening, and once the $kind is $undone it has that date and answers approval like a gift that was paid first",
      ({ kind, done, undone, closed }) =>
        inTx(async () => {
          const { A } = await seedTwoTenants(db);
          const admin = await staff(db, A, "admin");
          const paidFirst = await adopt(A, admin);
          const closedFirst = await adopt(A, admin);
          const [one, two] = [reversalId(kind), reversalId(kind)];

          await pays(A, paidFirst);
          await reverse(A, paidFirst, kind, done, one);
          await reverse(A, closedFirst, kind, done, two);
          await expect(statusOf(closedFirst)).resolves.toBe(closed);

          const rest = await withoutDating(A.tenant);
          const success = await pays(A, closedFirst);

          await expect(datingOf(closedFirst.donation)).resolves.toEqual(
            datedBy(success.stripeEventId),
          );
          await expect(statusOf(closedFirst)).resolves.toBe(closed);
          await expect(withoutDating(A.tenant)).resolves.toBe(rest);
          await expect(postedOf(closedFirst.donation)).resolves.toEqual([]);

          const answers: [boolean, string | null][] = [];

          for (const [gift, id] of [
            [paidFirst, one],
            [closedFirst, two],
          ] as const) {
            await reverse(A, gift, kind, undone, id);
            await expect(statusOf(gift)).resolves.toBe("needs_review");
            await expect(datingOf(gift.donation)).resolves.toMatchObject({
              gift_date: NEW_YORK_DATE,
            });
            await clearForPosting(A, admin, gift);
            const { ok, message } = await approve(admin, gift);
            answers.push([ok, message ?? null]);
          }

          expect(answers[1]).toEqual(answers[0]);
          expect(answers[0]?.[1]).not.toBe("staged_gift_payment_time_unknown");
          await expect(auditOf(A.tenant)).resolves.toHaveLength(2);
        }),
    );

    it.each(
      REVERSALS.flatMap((reversal) =>
        CONTRADICTIONS.map(([name, first]) => ({ ...reversal, name, first })),
      ),
    )(
      "ends with the same date, status and one audit row in every order of its success, $name with its case, and a $kind that is $undone",
      ({ kind, done, undone, first }) =>
        inTx(async () => {
          const { A } = await seedTwoTenants(db);
          const admin = await staff(db, A, "admin");
          const orders = ordersOf(STEPS);
          const ends: JsonObject = {};
          const expected: JsonObject = {};
          const gifts: string[] = [];

          expect(orders).toHaveLength(30);

          for (const order of orders) {
            const gift = await adopt(A, admin);
            const reversal = reversalId(kind);
            let item = "";
            let event = "";

            const run = {
              contradicted: async () => {
                item = await contradict(A, gift, first);
              },
              "case closed": () => closeCase(admin, item),
              paid: async () => {
                event = (await pays(A, gift)).stripeEventId;
              },
              returned: () => reverse(A, gift, kind, done, reversal),
              reinstated: () => reverse(A, gift, kind, undone, reversal),
            };

            for (const step of order) {
              await run[step]();
            }

            const name = order.join(", ");
            gifts.push(gift.staged);
            ends[name] = {
              ...(await datingOf(gift.donation)),
              status: await statusOf(gift),
            };
            expected[name] = { ...datedBy(event), status: "needs_review" };
          }

          expect(ends).toEqual(expected);
          const recorded = await auditOf(A.tenant);
          expect(recorded).toHaveLength(gifts.length);
          expect(new Set(recorded.map((row) => row.resource_id))).toEqual(
            new Set(gifts),
          );
        }),
    );

    it.each(["staged_gift_id", "donation_id"])(
      "takes nothing when the ledger already holds a gift with its %s, whatever its status says",
      (column) =>
        inTx(async () => {
          const { A } = await seedTwoTenants(db);
          const admin = await staff(db, A, "admin");
          await db.query(
            "ALTER TABLE public.posted_gifts DISABLE TRIGGER posted_gifts_no_mutate",
          );

          const posted = await adopt(A, admin);
          const gift = await adopt(A, admin);
          await pays(A, posted);
          await clearForPosting(A, admin, posted);
          const approved = await approve(admin, posted);
          expect(approved.ok, approved.message).toBe(true);
          await role(db, null);
          await replica(
            db,
            `UPDATE public.posted_gifts SET ${column} = $2 WHERE donation_id = $1`,
            [
              posted.donation,
              column === "donation_id" ? gift.donation : gift.staged,
            ],
          );
          await pays(A, gift);

          await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);
          await expect(auditOf(A.tenant)).resolves.toHaveLength(1);
        }),
    );

    it("only the guard's commands reach the bind: no request role may call it, and it answers for the entered organization and a sealed success alone", () =>
      inTx(async () => {
        const { A, B } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const gift = await adopt(A, admin);
        const success = await storeSuccess(db, A, gift.pi);

        const rights = await db.query(
          `SELECT f.name, r.rolname AS role
             FROM pg_catalog.unnest($1::text[]) AS f(name)
            CROSS JOIN pg_catalog.pg_roles AS r
            WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'cms_runtime', 'tenant_guard')
              AND pg_catalog.has_function_privilege(r.rolname, f.name, 'EXECUTE')
            ORDER BY f.name COLLATE "C"`,
          [[BINDER, ENTITY_LOCK]],
        );

        expect(rights.rows).toEqual([
          { name: BINDER, role: "tenant_guard" },
          { name: ENTITY_LOCK, role: "tenant_guard" },
        ]);

        for (const name of ["anon", "authenticated", "service_role"]) {
          await role(db, name);
          await expect(
            attempt(db, BIND_SQL, [gift.donation]),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }

        await bind(A.tenant, gift.donation);
        await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);

        await work(db, success.id);
        await replica(
          db,
          "UPDATE public.staged_gifts SET stripe_event_id = NULL, paid_at = NULL, gift_date = NULL, gift_date_time_zone = NULL WHERE id = $1",
          [gift.staged],
        );

        await bind(B.tenant, gift.donation);
        await bind(null, gift.donation);
        await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);

        await bind(A.tenant, gift.donation);
        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId),
        );
      }));

    it("a rollback keeps dated gifts and restores the reducer and the staff decision, and a new apply changes no gift by itself", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const paid = await adopt(A, admin);
        const settled = await adopt(A, admin);
        const missed = await adopt(A, admin);
        const next = await adopt(A, admin);
        const item = await contradict(A, settled);
        const first = await pays(A, paid);
        const second = await pays(A, settled);
        await closeCase(admin, item);
        const dates = await datingRows(A.tenant);

        const patched = [
          await definitionOf(REDUCER),
          await definitionOf(DECISION),
        ];

        await db.query(migrationBody(`rollback_${MIGRATION}`));
        await db.query("SET LOCAL search_path TO DEFAULT");

        const gone = await db.query(
          "SELECT to_regprocedure($1) AS binder, to_regprocedure($2) AS lock",
          [BINDER, ENTITY_LOCK],
        );

        expect(gone.rows).toEqual([{ binder: null, lock: null }]);

        for (const signature of [REDUCER, DECISION]) {
          await expect(definitionOf(signature)).resolves.not.toMatch(
            /adopted_gift/,
          );
        }

        const late = await pays(A, missed);
        await expect(datingRows(A.tenant)).resolves.toBe(dates);

        await db.query(migrationBody(MIGRATION));
        await db.query("SET LOCAL search_path TO DEFAULT");
        expect([
          await definitionOf(REDUCER),
          await definitionOf(DECISION),
        ]).toEqual(patched);
        await expect(datingRows(A.tenant)).resolves.toBe(dates);

        expect(coreOutcome(await core(db, A.tenant, late.id))).toMatchObject({
          outcome: "no_change",
        });
        const after = await pays(A, next);

        await expect(datingOf(paid.donation)).resolves.toEqual(
          datedBy(first.stripeEventId),
        );
        await expect(datingOf(settled.donation)).resolves.toEqual(
          datedBy(second.stripeEventId),
        );
        await expect(datingOf(missed.donation)).resolves.toEqual(UNDATED);
        await expect(datingOf(next.donation)).resolves.toEqual(
          datedBy(after.stripeEventId),
        );
      }));

    it("a success accepted before this migration dates its gift only through a new staff decision that closes a contradiction about that payment", () =>
      inTx(async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");
        const stillOpen = await adopt(A, admin);
        const alreadyClosed = await adopt(A, admin);
        const reopened = await adopt(A, admin);
        const reversal = reversalId("dispute");

        await db.query(migrationBody(`rollback_${MIGRATION}`));
        await db.query("SET LOCAL search_path TO DEFAULT");

        const openItem = await contradict(A, stillOpen);
        const closedItem = await contradict(A, alreadyClosed);
        await reverse(A, reopened, "dispute", "lost", reversal);
        const waiting = await pays(A, stillOpen);
        const passedOver = await pays(A, alreadyClosed);
        await pays(A, reopened);
        await closeCase(admin, closedItem);

        const earlier = await datingRows(A.tenant);
        await db.query(migrationBody(MIGRATION));
        await db.query("SET LOCAL search_path TO DEFAULT");

        await expect(closeCase(admin, closedItem)).resolves.toMatchObject({
          replayed: true,
        });
        await reverse(A, reopened, "dispute", "won", reversal);
        const zoned = await setZone(db, admin, A.entity, KIRITIMATI);
        expect(zoned.ok, zoned.message).toBe(true);
        await expect(datingRows(A.tenant)).resolves.toBe(earlier);
        await expect(auditOf(A.tenant)).resolves.toEqual([]);

        await closeCase(admin, openItem);
        await expect(datingOf(stillOpen.donation)).resolves.toEqual(
          datedBy(waiting.stripeEventId, KIRITIMATI, KIRITIMATI_DATE),
        );
        await expect(datingOf(alreadyClosed.donation)).resolves.toEqual(
          UNDATED,
        );

        await closeCase(admin, await contradict(A, alreadyClosed));
        await expect(datingOf(alreadyClosed.donation)).resolves.toEqual(
          datedBy(passedOver.stripeEventId, KIRITIMATI, KIRITIMATI_DATE),
        );
        await expect(datingOf(reopened.donation)).resolves.toEqual(UNDATED);
        await expect(auditOf(A.tenant)).resolves.toHaveLength(2);
      }));

    async function committed<T>(fn: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        const made = await fn();
        await db.query("COMMIT");

        return made;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    const committedStaff = (side: Side) =>
      committed(() => staff(db, side, "admin"));

    const claimedSuccess = async (side: Side, gift: AdoptedGift) => {
      const success = await storeSuccess(db, side, gift.pi);
      const claimed = await claimEvent(db, success.id);

      return { success, attemptNo: readInteger(claimed.attempt) };
    };

    const committedLateSuccess = (side: Side, admin: Staff) =>
      committed(async () => {
        await clearZone(db, side.entity);
        const gift = await adopt(side, admin);

        return { gift, ...(await claimedSuccess(side, gift)) };
      });

    const committedContradiction = (side: Side, admin: Staff) =>
      committed(async () => {
        await clearZone(db, side.entity);
        const gift = await adopt(side, admin);
        const item = await contradict(side, gift);

        return { gift, item, success: await pays(side, gift) };
      });

    async function waits<T>(client: Client, pid: number, running: Promise<T>) {
      void running.catch(() => undefined);
      await expect(blockedBy(db, pid)).resolves.toBe(true);

      return async () => {
        const answer = await running;
        await client.query("COMMIT");

        return answer;
      };
    }

    const wentThrough = (answer: Attempt) =>
      expect(said(answer)).toBe("committed");

    it("a success that reaches the gift while its issuer's zone is being set never deadlocks: the zone waits for the success, then dates the gift", () =>
      twoSessions(db, requiredFixture(ADMIN_URL), async (s1, s2, { A }) => {
        const admin = await committedStaff(A);

        const { gift, success, attemptNo } = await committedLateSuccess(
          A,
          admin,
        );

        const reducerPid = await pidOf(s1);
        const zonePid = await pidOf(s2);

        await db.query("BEGIN");
        await db.query(
          "SELECT 1 FROM public.staged_gifts WHERE id = $1 FOR UPDATE",
          [gift.staged],
        );

        await s1.query("BEGIN");
        const applying = tryApply(s1, success.id, attemptNo);
        void applying.catch(() => undefined);
        await expect(blockedBy(db, reducerPid)).resolves.toBe(true);

        await s2.query("BEGIN");
        const zoning = setZone(s2, admin, A.entity, NEW_YORK);
        void zoning.catch(() => undefined);
        await expect(blockedBy(db, zonePid)).resolves.toBe(true);

        await db.query("ROLLBACK");

        const applied = await applying;
        expect(applied.ok, `${applied.code} ${applied.message}`).toBe(true);
        await s1.query("COMMIT");

        const zoned = await zoning;
        expect(zoned.ok, `${zoned.code} ${zoned.message}`).toBe(true);
        await s2.query("COMMIT");

        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId),
        );
      }));

    it("a success that arrives while a zone change is open waits for it, then dates the gift in the new zone", () =>
      twoSessions(db, requiredFixture(ADMIN_URL), async (s1, s2, { A }) => {
        const admin = await committedStaff(A);

        const { gift, success, attemptNo } = await committedLateSuccess(
          A,
          admin,
        );

        const reducerPid = await pidOf(s1);

        await s2.query("BEGIN");
        const zoned = await setZone(s2, admin, A.entity, KIRITIMATI);
        expect(zoned.ok, zoned.message).toBe(true);

        await s1.query("BEGIN");
        const applying = tryApply(s1, success.id, attemptNo);
        void applying.catch(() => undefined);
        await expect(blockedBy(db, reducerPid)).resolves.toBe(true);
        await s2.query("COMMIT");

        const applied = await applying;
        expect(applied.ok, `${applied.code} ${applied.message}`).toBe(true);
        await s1.query("COMMIT");

        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId, KIRITIMATI, KIRITIMATI_DATE),
        );
      }));

    it("a decision that closes the case while the issuer's zone is being set never deadlocks: the zone waits for the decision, then dates the gift", () =>
      twoSessions(db, requiredFixture(ADMIN_URL), async (s1, s2, { A }) => {
        const admin = await committedStaff(A);
        const { gift, item, success } = await committedContradiction(A, admin);
        const decisionPid = await pidOf(s1);
        const zonePid = await pidOf(s2);

        await db.query("BEGIN");
        await db.query(
          "SELECT 1 FROM public.staged_gifts WHERE id = $1 FOR UPDATE",
          [gift.staged],
        );

        await s1.query("BEGIN");
        const decided = await waits(s1, decisionPid, decide(s1, admin, item));
        await s2.query("BEGIN");

        const zoned = await waits(
          s2,
          zonePid,
          setZone(s2, admin, A.entity, NEW_YORK),
        );

        await db.query("ROLLBACK");
        wentThrough(await decided());
        wentThrough(await zoned());

        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId),
        );
        await expect(auditOf(A.tenant)).resolves.toHaveLength(1);
      }));

    it("a decision that closes the case while a zone change is open waits for it, then dates the gift in the new zone", () =>
      twoSessions(db, requiredFixture(ADMIN_URL), async (s1, s2, { A }) => {
        const admin = await committedStaff(A);
        const { gift, item, success } = await committedContradiction(A, admin);
        const decisionPid = await pidOf(s1);

        await s2.query("BEGIN");
        wentThrough(await setZone(s2, admin, A.entity, KIRITIMATI));

        await s1.query("BEGIN");
        const decided = await waits(s1, decisionPid, decide(s1, admin, item));
        await s2.query("COMMIT");
        wentThrough(await decided());

        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId, KIRITIMATI, KIRITIMATI_DATE),
        );
      }));

    it.each(["the decision", "the success"])(
      "the success and the decision that closes the case at the same moment date the gift once: %s goes first",
      (goesFirst) =>
        twoSessions(db, requiredFixture(ADMIN_URL), async (s1, s2, { A }) => {
          const admin = await committedStaff(A);

          const { gift, item, success, attemptNo } = await committed(
            async () => {
              const adopted = await adopt(A, admin);
              const opened = await contradict(A, adopted);

              return {
                gift: adopted,
                item: opened,
                ...(await claimedSuccess(A, adopted)),
              };
            },
          );

          const deciding = (client: Client) => decide(client, admin, item);

          const applying = (client: Client) =>
            tryApply(client, success.id, attemptNo);

          const [first, second] =
            goesFirst === "the decision"
              ? [deciding, applying]
              : [applying, deciding];

          const waitingPid = await pidOf(s2);
          await s1.query("BEGIN");
          wentThrough(await first(s1));
          await s2.query("BEGIN");
          const finished = await waits(s2, waitingPid, second(s2));
          await s1.query("COMMIT");
          wentThrough(await finished());

          await expect(datingOf(gift.donation)).resolves.toEqual(
            datedBy(success.stripeEventId),
          );
          await expect(auditOf(A.tenant)).resolves.toHaveLength(1);
        }),
    );

    it("two decisions that close two cases at the same moment date the gift once: the second waits for the first and finds no open case", () =>
      twoSessions(db, requiredFixture(ADMIN_URL), async (s1, s2, { A }) => {
        const admin = await committedStaff(A);

        const { gift, items, success } = await committed(async () => {
          const adopted = await adopt(A, admin);
          const opened: string[] = [];

          for (const [, first] of CONTRADICTIONS) {
            opened.push(await contradict(A, adopted, first));
          }

          return {
            gift: adopted,
            items: opened,
            success: await pays(A, adopted),
          };
        });

        const [one, two] = items;
        const secondPid = await pidOf(s2);
        await s1.query("BEGIN");
        wentThrough(await decide(s1, admin, requiredFixture(one)));
        await s2.query("BEGIN");

        const decided = await waits(
          s2,
          secondPid,
          decide(s2, admin, requiredFixture(two)),
        );

        await s1.query("COMMIT");
        wentThrough(await decided());

        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId),
        );
        await expect(auditOf(A.tenant)).resolves.toHaveLength(1);
      }));

    it("a decision that closes the case while a lost dispute closes the gift never deadlocks, and the closed gift has its date", () =>
      twoSessions(db, requiredFixture(ADMIN_URL), async (s1, s2, { A }) => {
        const admin = await committedStaff(A);
        const { gift, item, success } = await committedContradiction(A, admin);

        const lost = await committed(async () => {
          await role(db, null);
          await db.query(
            "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE id = $1",
            [A.entity, NEW_YORK],
          );

          return await claimReversal(
            A,
            gift,
            "dispute",
            "lost",
            reversalId("dispute"),
          );
        });

        const decisionPid = await pidOf(s1);
        const disputePid = await pidOf(s2);

        await db.query("BEGIN");
        await db.query(
          "SELECT 1 FROM public.donations WHERE id = $1 FOR NO KEY UPDATE",
          [gift.donation],
        );

        await s2.query("BEGIN");
        await enterAs(s2, "service_role", "");

        const reduced = await waits(
          s2,
          disputePid,
          attempt(s2, reduceSql("dispute"), lost),
        );

        await s1.query("BEGIN");
        const decided = await waits(s1, decisionPid, decide(s1, admin, item));

        await db.query("ROLLBACK");
        wentThrough(await reduced());
        wentThrough(await decided());

        await expect(statusOf(gift)).resolves.toBe("voided");
        await expect(datingOf(gift.donation)).resolves.toEqual(
          datedBy(success.stripeEventId),
        );
      }));

    it.each(["REPEATABLE READ", "SERIALIZABLE"] as const)(
      "the staff decision refuses %s with 25001 and changes nothing, then succeeds at READ COMMITTED",
      (level) =>
        twoSessions(db, requiredFixture(ADMIN_URL), async (s1, _s2, { A }) => {
          const admin = await committedStaff(A);

          const { gift, item, success } = await committed(async () => {
            const adopted = await adopt(A, admin);
            const opened = await contradict(A, adopted);

            return {
              gift: adopted,
              item: opened,
              success: await pays(A, adopted),
            };
          });

          const beforeRest = await withoutDating(A.tenant);
          const beforeDates = await datingRows(A.tenant);

          await s1.query(`BEGIN ISOLATION LEVEL ${level}`);
          const refused = await decide(s1, admin, item);
          await s1.query("ROLLBACK");

          expect(refused).toMatchObject({
            ok: false,
            code: "25001",
            message: "read_committed_required",
          });
          await expect(withoutDating(A.tenant)).resolves.toBe(beforeRest);
          await expect(datingRows(A.tenant)).resolves.toBe(beforeDates);
          await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);
          await expect(auditOf(A.tenant)).resolves.toEqual([]);

          await s1.query("BEGIN ISOLATION LEVEL READ COMMITTED");
          const allowed = await decide(s1, admin, item);
          await s1.query("COMMIT");

          wentThrough(allowed);
          await expect(datingOf(gift.donation)).resolves.toEqual(
            datedBy(success.stripeEventId),
          );
          await expect(auditOf(A.tenant)).resolves.toHaveLength(1);
        }),
    );

    it.each(["REPEATABLE READ", "SERIALIZABLE"] as const)(
      "the adoption of a listed payment refuses %s with 25001 too, then succeeds at READ COMMITTED",
      (level) =>
        twoSessions(db, requiredFixture(ADMIN_URL), async (s1, _s2, { A }) => {
          const admin = await committedStaff(A);
          const { item } = await committed(() => openListedPayment(A));

          await s1.query(`BEGIN ISOLATION LEVEL ${level}`);
          const refused = await decideToAdopt(s1, A, admin, item);
          await s1.query("ROLLBACK");

          expect(refused).toMatchObject({
            ok: false,
            code: "25001",
            message: "read_committed_required",
          });

          await s1.query("BEGIN ISOLATION LEVEL READ COMMITTED");
          const allowed = await decideToAdopt(s1, A, admin, item);
          await s1.query("COMMIT");

          wentThrough(allowed);
        }),
    );

    it.each(["REPEATABLE READ", "SERIALIZABLE"] as const)(
      "two sessions dismissing two cases at once under %s are both refused with 25001 and leave both cases open and the gift undated",
      (level) =>
        twoSessions(db, requiredFixture(ADMIN_URL), async (s1, s2, { A }) => {
          const admin = await committedStaff(A);

          const { gift, items, success } = await committed(async () => {
            const adopted = await adopt(A, admin);
            const opened: string[] = [];

            for (const [, first] of CONTRADICTIONS) {
              opened.push(await contradict(A, adopted, first));
            }

            return {
              gift: adopted,
              items: opened,
              success: await pays(A, adopted),
            };
          });

          const [one, two] = items;
          const beforeRest = await withoutDating(A.tenant);
          const beforeDates = await datingRows(A.tenant);

          await s1.query(`BEGIN ISOLATION LEVEL ${level}`);
          await s1.query("SET LOCAL lock_timeout = '3s'");
          await s2.query(`BEGIN ISOLATION LEVEL ${level}`);
          await s2.query("SET LOCAL lock_timeout = '3s'");

          const [first, second] = await Promise.all([
            decide(s1, admin, requiredFixture(one)),
            decide(s2, admin, requiredFixture(two)),
          ]);

          await s1.query("ROLLBACK");
          await s2.query("ROLLBACK");

          expect(first).toMatchObject({
            ok: false,
            code: "25001",
            message: "read_committed_required",
          });
          expect(second).toMatchObject({
            ok: false,
            code: "25001",
            message: "read_committed_required",
          });
          await expect(withoutDating(A.tenant)).resolves.toBe(beforeRest);
          await expect(datingRows(A.tenant)).resolves.toBe(beforeDates);
          await expect(datingOf(gift.donation)).resolves.toEqual(UNDATED);
          await expect(auditOf(A.tenant)).resolves.toEqual([]);

          const secondPid = await pidOf(s2);
          await s1.query("BEGIN ISOLATION LEVEL READ COMMITTED");
          wentThrough(await decide(s1, admin, requiredFixture(one)));
          await s2.query("BEGIN ISOLATION LEVEL READ COMMITTED");

          const waited = await waits(
            s2,
            secondPid,
            decide(s2, admin, requiredFixture(two)),
          );

          await s1.query("COMMIT");
          wentThrough(await waited());

          await expect(datingOf(gift.donation)).resolves.toEqual(
            datedBy(success.stripeEventId),
          );
          await expect(auditOf(A.tenant)).resolves.toHaveLength(1);
        }),
    );
  },
);
