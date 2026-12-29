import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  DonorCommitment,
  MissionarySupportLine,
  StaffCommitment,
} from "../../../../packages/api/src/donate/recurring-contract";
import {
  staffCancelArgs,
  staffCommitmentsArgs,
} from "../../../../packages/api/src/admin/recurring/service";
import {
  SKIP_HOLD_DAYS,
  SKIP_RESUME_DAYS,
} from "../../../../packages/api/src/donate/recurring-operations/skip-window";
import { supportArgs } from "../../../../packages/api/src/missionary-portal/recurring-support";
import { readInteger, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  inTx,
  outcomeOf,
  person,
  requiredFixture,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import { blockedBy, pidOf } from "../issue-2681/wp8a-rest2a-harness";
import {
  answerSkip,
  claim,
  dateSkip,
  dates,
  dayFrom,
  donorPage,
  endLease,
  giftBilledDaysAgo,
  giftCount,
  giftDay,
  invoiceEvent,
  invoiceFor,
  lastAttempt,
  makeDue,
  member,
  movePast,
  operation,
  parkUnknown,
  prepareInvoiceEvent,
  report,
  reviewTasks,
  rowsOf,
  skip,
  skipOp,
  skippableGift,
} from "./al813-skip-harness";
import type { Gift } from "./al813-skip-harness";

const CHANGED = { code: "40001", message: "Monthly gift changed" };
const TOO_LATE = { code: "55000", message: "recurring_skip_too_late" };
const OPEN = { code: "55000", message: "recurring_skip_open" };

async function donorGift(db: Client, gift: Gift) {
  const [first] = DonorCommitment.array().parse(await donorPage(db, gift));

  if (!first || first.unverified) {
    throw new Error("The donor has no verified monthly gift.");
  }

  return first;
}

function expectOrdinaryGift(answer: Awaited<ReturnType<typeof invoiceEvent>>) {
  expect(answer).toMatchObject({ outcome: "applied" });
  expect(answer).not.toHaveProperty("case_id");
}

async function staffGift(db: Client, gift: Gift) {
  const who = await staff(db, gift.side, "finance");
  const args = staffCommitmentsArgs(who.tenant, {});

  const answer = await asCaller(
    db,
    who,
    "SELECT public.staff_recurring_commitments($1,$2,$3,$4) AS r",
    [args.p_tenant, args.p_donor, args.p_status, args.p_limit],
  );

  const [first] = StaffCommitment.array().parse(answer.rows[0]?.r);

  return requiredFixture(first);
}

async function supportLine(db: Client, gift: Gift) {
  const args = supportArgs(gift.side.tenant, null);

  const answer = await asCaller(
    db,
    gift.missionary,
    "SELECT public.missionary_recurring_support($1,$2,$3) AS r",
    [args.p_tenant, args.p_donor_ids, args.p_limit],
  );

  const [first] = MissionarySupportLine.array().parse(answer.rows[0]?.r);

  return requiredFixture(first);
}

const changeAmount = (gift: Gift, revision: number) => (client: Client) =>
  asCaller(
    client,
    gift.donor,
    "SELECT public.change_recurring_amount($1,$2,$3,$4,$5,$6,$7) AS r",
    [
      gift.side.tenant,
      gift.group,
      requiredFixture(gift.lines[0]).id,
      5000,
      0,
      revision,
      randomUUID(),
    ],
  );

const cancel = (gift: Gift, revision: number) => (client: Client) =>
  asCaller(
    client,
    gift.donor,
    "SELECT public.cancel_recurring($1,$2,$3,$4) AS r",
    [gift.side.tenant, gift.group, revision, randomUUID()],
  );

const prepareCard = (gift: Gift, revision: number) => (client: Client) =>
  asCaller(
    client,
    gift.donor,
    "SELECT public.prepare_recurring_pm_setup($1,$2,$3) AS r",
    [gift.side.tenant, gift.group, revision],
  );

const setCard =
  (gift: Gift, setup: string, revision = 1) =>
  (client: Client) =>
    asCaller(
      client,
      gift.donor,
      "SELECT public.set_recurring_pm($1,$2,$3,$4,$5,$6,$7) AS r",
      [
        gift.side.tenant,
        gift.group,
        setup,
        "pm_Replacement",
        JSON.stringify({
          brand: "visa",
          last4: "4242",
          exp_month: 5,
          exp_year: 2031,
          setup_intent_id: "seti_Skip",
        }),
        revision,
        randomUUID(),
      ],
    );

async function attachCard(db: Client, gift: Gift, revision: number) {
  const setup = readText(
    outcomeOf(await prepareCard(gift, revision)(db)).setup_id,
  );

  outcomeOf(
    await asCaller(
      db,
      gift.donor,
      "SELECT public.attach_recurring_setup($1,$2,$3) AS r",
      [gift.side.tenant, setup, "seti_Skip"],
    ),
  );

  return setup;
}

const succeeded = (gift: Gift) =>
  ({
    result: "succeeded",
    providerObjectId: gift.sub,
    status: "active",
  }) as const;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-813 a donor skips the next monthly gift",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(() => endClean(db));

    it("shows the next gift, every destination and the gift after it before the donor confirms", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);

        await expect(donorGift(db, gift)).resolves.toMatchObject({
          next_date: gift.next,
          following_date: gift.following,
          amount_cents: 7500,
          can_skip: true,
          skip: null,
          skipped_dates: [],
          lines: [{ amount_cents: 4000 }, { amount_cents: 3500 }],
        });
      }));

    it("keeps the last day of a short month for a gift on the 31st", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { anchorDay: 31 });
        const [year = 0, month = 0] = gift.next.split("-").map(Number);

        expect(gift.next).toBe(giftDay(year, month - 1, 31));
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          following_date: giftDay(year, month, 31),
        });
      }));

    it("names the exact date, the person and one planned gift, and leaves the money alone", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const answer = outcomeOf(await skip(db, gift));

        expect(answer).toMatchObject({
          outcome: "queued",
          group_id: gift.group,
          revision: 2,
          effective_date: gift.next,
        });
        await expect(dates(db, gift)).resolves.toEqual([
          { date: gift.next, status: "scheduled", cents: 7500 },
        ]);

        const [op] = await rowsOf(
          db,
          `SELECT o.request_kind, o.req_params#>>'{change,date}' AS date, o.req_params->>'user_id' AS user_id,
                r.scheduled_date::text AS named, o.idem_key
           FROM public.recurring_provider_ops o
           JOIN public.recurring_occurrences r ON r.id=(o.req_params->>'occurrence_id')::uuid
          WHERE o.id=$1`,
          [answer.op_id],
        );

        expect(op).toEqual({
          request_kind: "skip_occurrence",
          date: gift.next,
          user_id: gift.donor.user,
          named: gift.next,
          idem_key: `rec:${gift.group}:rev:2:skip`,
        });
        await expect(giftCount(db, gift)).resolves.toBe(0);
      }));

    it("refuses a date other than the next gift, a stale revision and a missing date", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);

        await expect(
          skip(db, gift, { date: gift.following }),
        ).resolves.toMatchObject(CHANGED);
        await expect(
          skip(db, gift, { date: dayFrom(1) }),
        ).resolves.toMatchObject(CHANGED);
        await expect(skip(db, gift, { revision: 0 })).resolves.toMatchObject(
          CHANGED,
        );
        await expect(skip(db, gift, { date: null })).resolves.toMatchObject({
          code: "22023",
        });
        await expect(dates(db, gift)).resolves.toEqual([]);
      }));

    it("answers the same key the same way and refuses it for another request", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const key = randomUUID();
        const first = outcomeOf(await skip(db, gift, { key }));

        expect(outcomeOf(await skip(db, gift, { key }))).toEqual(first);
        await answerSkip(db, gift, readText(first.op_id));
        expect(outcomeOf(await skip(db, gift, { key }))).toMatchObject({
          op_id: first.op_id,
          effective_date: gift.next,
          revision: 2,
        });
        await expect(
          skip(db, gift, { key, date: gift.following }),
        ).resolves.toMatchObject({ code: "40001" });
        await expect(dates(db, gift)).resolves.toHaveLength(1);
      }));

    it("keeps one skip open at a time", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);

        await expect(skip(db, gift, { revision: 2 })).resolves.toMatchObject(
          OPEN,
        );
        await answerSkip(db, gift, op);
        await expect(skip(db, gift, { revision: 2 })).resolves.toMatchObject(
          OPEN,
        );
        await expect(
          skip(db, gift, { revision: 2, date: gift.following }),
        ).resolves.toMatchObject(CHANGED);
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          can_skip: false,
        });
      }));

    it("belongs to the signed-in linked donor only", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const { tenant } = gift.side;

        const stranger = await person(db, gift.side, {
          link: true,
          donor: true,
        });

        const strangerLogin = await member(db, tenant, stranger.user, "donor");

        await expect(
          skip(db, gift, { who: strangerLogin }),
        ).resolves.toMatchObject({ code: "P0002" });
        await expect(
          skip(db, gift, { who: gift.missionary }),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(
          skip(db, gift, {
            who: { ...gift.donor, tenant: gift.other.tenant },
          }),
        ).resolves.toMatchObject({ code: "42501" });
        await expect(
          skip(db, gift, { who: await staff(db, gift.side, "finance") }),
        ).resolves.toMatchObject({ code: "42501" });
        await rowsOf(
          db,
          "UPDATE public.recurring_groups SET needs_proof=true WHERE id=$1",
          [gift.group],
        );
        await expect(skip(db, gift)).resolves.toMatchObject({ code: "P0002" });
        await expect(dates(db, gift)).resolves.toEqual([]);
      }));

    it.each([
      [
        "a disconnected account",
        "UPDATE public.payment_account_bindings SET status='disconnected' WHERE tenant_id=$1",
        "55000",
      ],
      [
        "lost control",
        "UPDATE public.recurring_cohorts SET ctrl_state='control_lost' WHERE tenant_id=$1",
        "55000",
      ],
      [
        "a stop in progress",
        "UPDATE public.recurring_groups SET commitment_status='stop_pending' WHERE tenant_id=$1",
        "40001",
      ],
      [
        "a stopped gift",
        "UPDATE public.recurring_groups SET commitment_status='cancelled' WHERE tenant_id=$1",
        "40001",
      ],
    ])("refuses a skip for %s", (_name, change, code) =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await rowsOf(db, change, [gift.side.tenant]);

        await expect(skip(db, gift)).resolves.toMatchObject({ code });
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          can_skip: false,
        });
        await expect(dates(db, gift)).resolves.toEqual([]);
      }),
    );

    it("lets a past-due donor skip the next gift without touching the unpaid one", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { status: "past_due" });
        const missed = invoiceFor(gift, dayFrom(-20));
        await invoiceEvent(db, gift, "payment_failed", missed);
        const op = await skipOp(db, gift);
        await answerSkip(db, gift, op);

        await expect(dates(db, gift)).resolves.toEqual([
          { date: dayFrom(-20), status: "failed", cents: 7500 },
          { date: gift.next, status: "skipped", cents: 7500 },
        ]);
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          status: "past_due",
          skip: { date: gift.next, state: "confirmed" },
        });
      }));

    it("reads the gift date in the gift's own time zone", () =>
      inTx(db, async () => {
        const zone = "Pacific/Kiritimati";
        const today = dayFrom(0, zone);
        const anchorDay = Number(today.slice(8));
        const ahead = await skippableGift(db, { timeZone: zone, anchorDay });

        await expect(skip(db, ahead, { date: today })).resolves.toMatchObject(
          TOO_LATE,
        );

        const behind = await skippableGift(db, {
          timeZone: "Etc/GMT+12",
          anchorDay,
        });

        expect(behind.next).toBe(today);
        expect(outcomeOf(await skip(db, behind))).toMatchObject({
          effective_date: today,
        });
      }));

    it("is too late once an invoice for that date exists, and the gift is taken as usual", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const invoice = invoiceFor(gift, gift.next);
        await invoiceEvent(db, gift, "created", invoice);

        await expect(skip(db, gift)).resolves.toMatchObject(TOO_LATE);
        expectOrdinaryGift(await invoiceEvent(db, gift, "paid", invoice));
        await expect(dates(db, gift)).resolves.toEqual([
          { date: gift.next, status: "paid", cents: 7500 },
        ]);
      }));

    it("moves from asked, to set at Stripe, to skipped only after the void", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);

        await expect(donorGift(db, gift)).resolves.toMatchObject({
          next_date: gift.next,
          skip: { date: gift.next, state: "requested" },
          skipped_dates: [],
          can_skip: false,
        });
        await expect(staffGift(db, gift)).resolves.toMatchObject({
          next_date: gift.next,
          skip: { date: gift.next, state: "requested" },
        });
        await expect(supportLine(db, gift)).resolves.toMatchObject({
          next_date: gift.next,
          skipped_next: null,
        });

        await answerSkip(db, gift, op);
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          next_date: gift.following,
          skip: { date: gift.next, state: "confirmed" },
          skipped_dates: [],
        });
        await expect(staffGift(db, gift)).resolves.toMatchObject({
          next_date: gift.following,
          skip: { date: gift.next, state: "confirmed" },
        });
        await expect(supportLine(db, gift)).resolves.toMatchObject({
          next_date: gift.following,
          skipped_next: gift.next,
          skipped_dates: [],
        });

        const invoice = invoiceFor(gift, gift.next);
        await invoiceEvent(db, gift, "created", invoice);
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          skip: { date: gift.next, state: "confirmed" },
          skipped_dates: [],
        });
        await invoiceEvent(db, gift, "voided", invoice);

        await expect(dates(db, gift)).resolves.toEqual([
          { date: gift.next, status: "skipped", cents: 7500 },
        ]);
        await expect(giftCount(db, gift)).resolves.toBe(0);
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          status: "active",
          skip: null,
          skipped_dates: [gift.next],
        });
        await expect(staffGift(db, gift)).resolves.toMatchObject({
          status: "active",
          has_failed_invoice: false,
          cases: [],
          skipped_dates: [gift.next],
        });
        await expect(supportLine(db, gift)).resolves.toMatchObject({
          status: "active",
          skipped_dates: [gift.next],
        });

        const [evidence] = await rowsOf(
          db,
          `SELECT i.invoice_status, i.donation_id, i.due_cents::integer AS due, o.scheduled_date::text AS date
           FROM public.recurring_invoices i JOIN public.recurring_occurrences o ON o.id=i.occurrence_id
          WHERE i.invoice_id=$1`,
          [invoice.id],
        );

        expect(evidence).toEqual({
          invoice_status: "void",
          donation_id: null,
          due: 7500,
          date: gift.next,
        });
      }));

    it("takes the gift after the skipped one as always", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await answerSkip(db, gift, await skipOp(db, gift));
        const skipped = invoiceFor(gift, gift.next);
        await invoiceEvent(db, gift, "created", skipped);
        await invoiceEvent(db, gift, "voided", skipped);

        expectOrdinaryGift(
          await invoiceEvent(
            db,
            gift,
            "paid",
            invoiceFor(gift, gift.following),
          ),
        );
        await expect(dates(db, gift)).resolves.toEqual([
          { date: gift.next, status: "skipped", cents: 7500 },
          { date: gift.following, status: "paid", cents: 7500 },
        ]);
        await expect(giftCount(db, gift)).resolves.toBe(1);
      }));

    it("records a payment for a skipped date as a gift and opens one case with a task", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await answerSkip(db, gift, await skipOp(db, gift));

        const invoice = invoiceFor(gift, gift.next);
        const paid = await invoiceEvent(db, gift, "paid", invoice);

        expect(paid).toMatchObject({ outcome: "applied" });
        expect(readText(paid.donation_id)).toMatch(/^[0-9a-f-]{36}$/);
        await expect(dates(db, gift)).resolves.toEqual([
          { date: gift.next, status: "paid", cents: 7500 },
        ]);
        await expect(
          rowsOf(
            db,
            "SELECT id, kind, paid_cents::integer AS paid FROM public.recurring_invoice_cases WHERE tenant_id=$1",
            [gift.side.tenant],
          ),
        ).resolves.toEqual([
          { id: paid.case_id, kind: "skipped_date_paid", paid: 7500 },
        ]);
        await expect(
          rowsOf(
            db,
            "SELECT issue_type, title, status FROM public.mission_control_tasks WHERE tenant_id=$1",
            [gift.side.tenant],
          ),
        ).resolves.toMatchObject([
          {
            issue_type: "recurring_skip_paid",
            title: "Review a payment for a date the donor asked to skip",
          },
        ]);
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          skip: null,
          skipped_dates: [],
        });
      }));

    it("says an unknown answer is unknown, reads it back, and accepts the void as proof", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        await answerSkip(db, gift, op, {
          result: "unknown",
          errorCode: "stripe_timeout",
        });

        await expect(donorGift(db, gift)).resolves.toMatchObject({
          next_date: gift.next,
          skip: { date: gift.next, state: "uncertain" },
          skipped_dates: [],
        });
        await expect(supportLine(db, gift)).resolves.toMatchObject({
          skipped_next: null,
        });
        await expect(dates(db, gift)).resolves.toMatchObject([
          { status: "scheduled" },
        ]);

        const invoice = invoiceFor(gift, gift.next);
        await invoiceEvent(db, gift, "created", invoice);
        await invoiceEvent(db, gift, "voided", invoice);
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "linked",
          unknown_out: false,
        });
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          skip: null,
          skipped_dates: [gift.next],
        });
      }));

    it("settles an unknown answer as not skipped when the date is paid", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        await answerSkip(db, gift, op, {
          result: "unknown",
          errorCode: "stripe_timeout",
        });

        const paid = await invoiceEvent(
          db,
          gift,
          "paid",
          invoiceFor(gift, gift.next),
        );

        expect(readText(paid.case_id)).toMatch(/^[0-9a-f-]{36}$/);
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "refused",
          unknown_out: false,
          last_error: "skip_date_paid",
        });
        await expect(dates(db, gift)).resolves.toMatchObject([
          { status: "paid" },
        ]);
      }));

    it("settles an unknown answer as not skipped when the date's payment fails, and accepts a card change again", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        await answerSkip(db, gift, op, {
          result: "unknown",
          errorCode: "stripe_timeout",
        });
        await parkUnknown(db, op);

        await invoiceEvent(
          db,
          gift,
          "payment_failed",
          invoiceFor(gift, gift.next),
        );
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "refused",
          unknown_out: false,
          last_error: "skip_date_failed",
        });
        await expect(dates(db, gift)).resolves.toMatchObject([
          { status: "failed" },
        ]);

        const { revision } = await donorGift(db, gift);
        const setup = await attachCard(db, gift, revision);
        const card = outcomeOf(await setCard(gift, setup, revision)(db));

        await expect(claim(db, readText(card.op_id))).resolves.toMatchObject({
          outcome: "claimed",
          request_kind: "set_payment_method",
        });
      }));

    it.each([
      ["set", undefined],
      ["unknown", { result: "unknown", errorCode: "stripe_timeout" }],
    ] as const)(
      "names a skip that is %s in the reconciliation case of its date, without a second case",
      (_name, answer) =>
        inTx(db, async () => {
          const gift = await skippableGift(db);
          await answerSkip(db, gift, await skipOp(db, gift), answer);

          const more = gift.lines.map((line) => ({
            ...line,
            cents: line.cents + 500,
          }));

          await expect(
            invoiceEvent(
              db,
              gift,
              "paid",
              invoiceFor(gift, gift.next, undefined, more),
            ),
          ).resolves.toMatchObject({ outcome: "reconciliation" });

          const tasks = await reviewTasks(db, gift);
          expect(tasks).toHaveLength(1);
          expect(tasks).toMatchObject([
            { issue_type: "recurring_reconciliation" },
          ]);
          expect(readText(tasks[0]?.description)).toContain(
            "The donor had asked to skip this date.",
          );
          await expect(giftCount(db, gift)).resolves.toBe(0);
        }),
    );

    it("does not name a skip in the reconciliation case of another date", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await answerSkip(db, gift, await skipOp(db, gift));

        const more = gift.lines.map((line) => ({
          ...line,
          cents: line.cents + 500,
        }));

        await invoiceEvent(
          db,
          gift,
          "paid",
          invoiceFor(gift, gift.following, undefined, more),
        );

        const tasks = await reviewTasks(db, gift);
        expect(tasks).toHaveLength(1);
        expect(readText(tasks[0]?.description)).not.toContain("skip");
      }));

    it("keeps the gift planned after a refusal, and lets the donor ask again", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await answerSkip(db, gift, await skipOp(db, gift), {
          result: "refused",
          errorCode: "renewal_date_changed",
        });

        await expect(donorGift(db, gift)).resolves.toMatchObject({
          next_date: gift.next,
          skip: { date: gift.next, state: "failed" },
          can_skip: true,
        });
        await expect(dates(db, gift)).resolves.toMatchObject([
          { date: gift.next, status: "scheduled" },
        ]);

        await answerSkip(db, gift, await skipOp(db, gift, { revision: 2 }));
        await expect(dates(db, gift)).resolves.toMatchObject([
          { date: gift.next, status: "skipped" },
        ]);
      }));

    it("collects a refused skip's date as an ordinary gift without a case", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await answerSkip(db, gift, await skipOp(db, gift), {
          result: "refused",
          errorCode: "renewal_date_changed",
        });

        expectOrdinaryGift(
          await invoiceEvent(db, gift, "paid", invoiceFor(gift, gift.next)),
        );
        await expect(dates(db, gift)).resolves.toEqual([
          { date: gift.next, status: "paid", cents: 7500 },
        ]);
      }));

    it.each([
      ["on the gift date before the renewal", 0, false],
      ["while this month's invoice is a draft", 0, true],
      ["a day later while Core has no invoice", 1, false],
    ])(
      "holds a skip asked %s, then sends it and takes this month's gift",
      (_name, days, drafted) =>
        inTx(db, async () => {
          const { gift, current } = await giftBilledDaysAgo(db, days);
          const invoice = invoiceFor(gift, current);

          if (drafted) {
            await invoiceEvent(db, gift, "created", invoice);
          }

          const op = await skipOp(db, gift);
          await expect(claim(db, op)).resolves.toMatchObject({
            outcome: "blocked",
          });
          await expect(claim(db, op)).resolves.toMatchObject({
            outcome: "not_due",
          });
          await expect(operation(db, op)).resolves.toMatchObject({
            status: "queued",
            attempts: 0,
          });
          await expect(donorGift(db, gift)).resolves.toMatchObject({
            skip: { date: gift.next, state: "requested" },
          });

          await invoiceEvent(db, gift, "created", invoice);
          await makeDue(db, op);
          await expect(claim(db, op)).resolves.toMatchObject({
            outcome: "blocked",
          });

          await invoiceEvent(db, gift, "finalized", invoice);
          await makeDue(db, op);
          await expect(answerSkip(db, gift, op)).resolves.toMatchObject({
            status: "linked",
          });
          expectOrdinaryGift(await invoiceEvent(db, gift, "paid", invoice));
          await expect(dates(db, gift)).resolves.toMatchObject([
            { date: current, status: "paid" },
            { date: gift.next, status: "skipped" },
          ]);
          await expect(giftCount(db, gift)).resolves.toBe(1);
        }),
    );

    it("ends the hold four days after the gift date, so a lost webhook cannot keep the skip", () =>
      inTx(db, async () => {
        const last = await giftBilledDaysAgo(db, SKIP_HOLD_DAYS - 1);
        await expect(
          claim(db, await skipOp(db, last.gift)),
        ).resolves.toMatchObject({ outcome: "blocked" });

        const over = await giftBilledDaysAgo(db, SKIP_HOLD_DAYS);
        await expect(
          claim(db, await skipOp(db, over.gift)),
        ).resolves.toMatchObject({ outcome: "claimed" });
      }));

    it("holds a skip whose earlier attempt changed nothing, and reads back one that may be set", () =>
      inTx(db, async () => {
        const { gift } = await giftBilledDaysAgo(db, 0);
        const op = await skipOp(db, gift);
        await rowsOf(
          db,
          "UPDATE public.recurring_provider_ops SET status='retry_wait',attempts=1,sent_at=now(),send_deadline=now()+interval '23 hours' WHERE id=$1",
          [op],
        );
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "blocked",
        });

        await rowsOf(
          db,
          "UPDATE public.recurring_provider_ops SET unknown_out=true WHERE id=$1",
          [op],
        );
        await makeDue(db, op);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "claimed",
        });
      }));

    it("tells a donor nothing about skipping for a gift that awaits proof", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await answerSkip(db, gift, await skipOp(db, gift));
        await rowsOf(
          db,
          "UPDATE public.recurring_groups SET needs_proof=true WHERE id=$1",
          [gift.group],
        );

        const [row] = z
          .array(z.record(z.string(), z.unknown()))
          .parse(await donorPage(db, gift));

        expect(Object.keys(requiredFixture(row)).toSorted()).toEqual([
          "can_request_stop",
          "ctrl_state",
          "group_id",
          "revision",
          "status",
          "stop_failed",
          "unverified",
        ]);
        expect(DonorCommitment.parse(row)).toMatchObject({ unverified: true });
      }));

    it("never sends a waiting skip once its date has come", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        await movePast(db, gift, op);

        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "refused",
        });
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "refused",
          attempts: 0,
          last_error: "skip_date_passed",
        });
        await expect(dates(db, gift)).resolves.toMatchObject([
          { status: "scheduled" },
        ]);
      }));

    it("only reads back a skip that may have been sent before its date came", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        await expect(
          answerSkip(db, gift, op, {
            result: "unknown",
            errorCode: "stripe_timeout",
          }),
        ).resolves.toMatchObject({ status: "retry_wait" });
        await movePast(db, gift, op);
        await makeDue(db, op);

        const claimed = await claim(db, op);
        expect(claimed).toMatchObject({
          outcome: "claimed",
          request: { gift_date: dayFrom(0), confirm_only: true },
        });
        await report(db, op, readInteger(claimed.attempt), {
          result: "refused",
          errorCode: "skip_not_set",
        });
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "refused",
          unknown_out: false,
        });
      }));

    it("sends the sender the date and zone it must check", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);

        await expect(claim(db, await skipOp(db, gift))).resolves.toMatchObject({
          outcome: "claimed",
          request_kind: "skip_occurrence",
          request: {
            sub_id: gift.sub,
            gift_date: gift.next,
            giving_tz: "UTC",
            confirm_only: false,
          },
        });
      }));

    it("drops an unsent skip when the donor stops the gift", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        const stop = readText(outcomeOf(await cancel(gift, 2)(db)).op_id);

        await expect(claim(db, stop)).resolves.toMatchObject({
          outcome: "claimed",
        });
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "abandoned",
        });
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          status: "stop_pending",
          next_date: null,
          skip: null,
        });
      }));

    it("drops a skip that changed nothing at Stripe when the donor stops the gift", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        await expect(
          answerSkip(db, gift, op, {
            result: "not_performed",
            errorCode: "invoice_draft",
          }),
        ).resolves.toMatchObject({ status: "retry_wait" });
        const stop = readText(outcomeOf(await cancel(gift, 2)(db)).op_id);

        await expect(claim(db, stop)).resolves.toMatchObject({
          outcome: "claimed",
        });
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "abandoned",
        });
      }));

    it("keeps a skip that may be set at Stripe when the donor stops the gift", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        await answerSkip(db, gift, op, {
          result: "unknown",
          errorCode: "stripe_timeout",
        });
        const stop = readText(outcomeOf(await cancel(gift, 2)(db)).op_id);

        await expect(claim(db, stop)).resolves.toMatchObject({
          outcome: "claimed",
        });
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "retry_wait",
          unknown_out: true,
        });
      }));

    it.each([0, SKIP_RESUME_DAYS + 1])(
      "never hides a skip that is still unknown, %i days after its date",
      (days) =>
        inTx(db, async () => {
          const gift = await skippableGift(db);
          const op = await skipOp(db, gift);
          await answerSkip(db, gift, op, {
            result: "unknown",
            errorCode: "stripe_timeout",
          });
          await parkUnknown(db, op);
          await dateSkip(db, gift, op, days);

          const uncertain = { date: dayFrom(-days), state: "uncertain" };
          await expect(donorGift(db, gift)).resolves.toMatchObject({
            skip: uncertain,
            can_skip: false,
          });
          await expect(staffGift(db, gift)).resolves.toMatchObject({
            skip: uncertain,
          });
        }),
    );

    it.each([
      ["was paid", "paid", 0],
      ["failed", "payment_failed", 0],
      ["passed without an answer", null, SKIP_RESUME_DAYS + 1],
    ] as const)(
      "stops naming a skip that lost control of the gift unsent once its date %s",
      (_name, event, days) =>
        inTx(db, async () => {
          const gift = await skippableGift(db);
          const op = await skipOp(db, gift);
          await rowsOf(
            db,
            "UPDATE public.recurring_cohorts SET ctrl_state='control_lost' WHERE tenant_id=$1",
            [gift.side.tenant],
          );
          await expect(claim(db, op)).resolves.toMatchObject({
            outcome: "parked",
          });
          await expect(operation(db, op)).resolves.toMatchObject({
            status: "parked",
            unknown_out: false,
          });
          await expect(donorGift(db, gift)).resolves.toMatchObject({
            skip: { date: gift.next, state: "uncertain" },
          });

          await dateSkip(db, gift, op, days);

          if (event) {
            await invoiceEvent(db, gift, event, invoiceFor(gift, dayFrom(0)));
          }

          await expect(donorGift(db, gift)).resolves.toMatchObject({
            skip: null,
          });
          await expect(staffGift(db, gift)).resolves.toMatchObject({
            skip: null,
          });
        }),
    );

    it("ends a confirmed skip when the payment of its date was tried and failed, and lets the donor skip again", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        await answerSkip(db, gift, op);
        await dateSkip(db, gift, op, 0);

        await invoiceEvent(
          db,
          gift,
          "payment_failed",
          invoiceFor(gift, dayFrom(0)),
        );
        await expect(dates(db, gift)).resolves.toMatchObject([
          { date: dayFrom(0), status: "failed" },
        ]);

        const row = await donorGift(db, gift);
        expect(row).toMatchObject({
          next_date: gift.next,
          skip: null,
          can_skip: true,
        });
        await expect(staffGift(db, gift)).resolves.toMatchObject({
          skip: null,
          has_failed_invoice: true,
        });
        await expect(supportLine(db, gift)).resolves.toMatchObject({
          skipped_next: null,
          skipped_dates: [],
        });
        await expect(
          skip(db, gift, { revision: row.revision }),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("keeps a voided date skipped when an earlier failed payment is reported late", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await answerSkip(db, gift, await skipOp(db, gift));
        const invoice = invoiceFor(gift, gift.next);
        await invoiceEvent(db, gift, "voided", invoice);
        await invoiceEvent(db, gift, "payment_failed", invoice);

        await expect(dates(db, gift)).resolves.toMatchObject([
          { date: gift.next, status: "skipped" },
        ]);
      }));

    it("shows no open skip on the gift date after an unknown one was settled by a failed payment", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        await answerSkip(db, gift, op, {
          result: "unknown",
          errorCode: "stripe_timeout",
        });
        await dateSkip(db, gift, op, 0);
        await invoiceEvent(
          db,
          gift,
          "payment_failed",
          invoiceFor(gift, dayFrom(0)),
        );

        await expect(operation(db, op)).resolves.toMatchObject({
          status: "refused",
        });
        await expect(staffGift(db, gift)).resolves.toMatchObject({
          skip: null,
        });
      }));

    it("settles an unknown answer when nothing was due on its date", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        await answerSkip(db, gift, op, {
          result: "unknown",
          errorCode: "stripe_timeout",
        });
        await parkUnknown(db, op);
        await invoiceEvent(db, gift, "paid", {
          ...invoiceFor(gift, gift.next),
          amount_due: 0,
        });

        await expect(operation(db, op)).resolves.toMatchObject({
          status: "refused",
          unknown_out: false,
          last_error: "skip_date_zero_due",
        });
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          skip: null,
        });
      }));

    it("offers no skip while the organization is suspended", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);

        const live = async () =>
          DonorCommitment.array().parse(
            (
              await asCaller(
                db,
                gift.donor,
                "SELECT public.donor_live_recurring_commitments($1,50) AS r",
                [gift.side.tenant],
              )
            ).rows[0]?.r,
          );

        await expect(live()).resolves.toMatchObject([{ can_skip: true }]);
        await rowsOf(
          db,
          "UPDATE public.tenants SET status='suspended' WHERE id=$1",
          [gift.side.tenant],
        );
        await expect(live()).resolves.toMatchObject([
          { can_skip: false, can_edit: false },
        ]);
      }));

    it("lets staff stop a gift whose next date is skipped", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await answerSkip(db, gift, await skipOp(db, gift));
        const who = await staff(db, gift.side, "finance");

        const args = staffCancelArgs(gift.side.tenant, gift.group, {
          reason: "Donor called",
          revision: 2,
          key: randomUUID(),
        });

        const stop = outcomeOf(
          await asCaller(
            db,
            who,
            "SELECT public.cancel_recurring_staff($1,$2,$3,$4,$5) AS r",
            [
              args.p_tenant,
              args.p_group,
              args.p_reason,
              args.p_rev,
              args.p_key,
            ],
          ),
        );

        const claimed = await claim(db, readText(stop.op_id));
        await report(db, readText(stop.op_id), readInteger(claimed.attempt), {
          result: "succeeded",
          providerObjectId: gift.sub,
          status: "canceled",
        });
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          status: "cancelled",
          next_date: null,
          skip: null,
          can_skip: false,
        });
      }));

    it("keeps a new amount for the gift after the skipped one", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await answerSkip(db, gift, await skipOp(db, gift));

        const amount = outcomeOf(await changeAmount(gift, 2)(db));

        const change = await claim(db, readText(amount.op_id));

        const { request } = z
          .object({
            request: z.object({
              items: z.array(
                z.object({ line_id: z.string(), item_id: z.string() }),
              ),
            }),
          })
          .parse(change);

        await report(db, readText(amount.op_id), readInteger(change.attempt), {
          ...succeeded(gift),
          items: request.items.map((entry) => ({
            lineId: entry.line_id,
            itemId: entry.item_id,
            priceId: "price_Changed",
          })),
        });

        const lines = gift.lines.map((line, index) =>
          index === 0 ? { ...line, cents: 5000 } : line,
        );

        const skipped = invoiceFor(gift, gift.next, undefined, lines);
        await invoiceEvent(db, gift, "created", skipped);
        await invoiceEvent(db, gift, "voided", skipped);
        expectOrdinaryGift(
          await invoiceEvent(
            db,
            gift,
            "paid",
            invoiceFor(gift, gift.following, undefined, lines),
          ),
        );
        await expect(dates(db, gift)).resolves.toMatchObject([
          { date: gift.next, status: "skipped" },
          { date: gift.following, status: "paid", cents: 8500 },
        ]);
      }));

    it("keeps a skipped gift confirmed for as long as Stripe holds the pause", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await skipOp(db, gift);
        await answerSkip(db, gift, op);

        const facts = async (daysAgo: number) => {
          await rowsOf(
            db,
            `UPDATE public.recurring_provider_ops
              SET req_params=jsonb_set(req_params,'{change,date}',to_jsonb(((now() at time zone 'UTC')::date-$2::integer)::text))
            WHERE id=$1`,
            [op, daysAgo],
          );

          return (await donorGift(db, gift)).skip;
        };

        await expect(facts(SKIP_RESUME_DAYS)).resolves.toMatchObject({
          state: "confirmed",
        });
        await expect(facts(SKIP_RESUME_DAYS + 1)).resolves.toBeNull();
      }));

    it("keeps the helpers and the command away from every role that should not call them", async () => {
      const { rows } = await db.query(
        `SELECT r.role,
              has_function_privilege(r.role,'public.skip_recurring_gift(uuid,uuid,date,integer,text)','EXECUTE') AS command,
              has_function_privilege(r.role,'private.recurring_skip_facts(uuid,uuid,date)','EXECUTE') AS facts,
              has_function_privilege(r.role,'private.recurring_terms_on(uuid,uuid,uuid,date,timestamptz)','EXECUTE') AS terms
         FROM (VALUES ('anon'),('authenticated'),('service_role')) AS r(role)`,
      );

      expect(rows).toEqual([
        { role: "anon", command: false, facts: false, terms: false },
        { role: "authenticated", command: true, facts: false, terms: false },
        { role: "service_role", command: false, facts: false, terms: false },
      ]);
    });

    describe("with two connections", () => {
      const other = new Client({ connectionString: ADMIN_URL });

      beforeAll(async () => {
        await other.connect();
      });

      afterAll(() => other.end());

      async function committed<T>(work: () => Promise<T>) {
        await db.query("BEGIN");

        try {
          const result = await work();
          await db.query("COMMIT");

          return result;
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }
      }

      async function race<First, Second>(
        first: (client: Client) => Promise<First>,
        second: (client: Client) => Promise<Second>,
      ) {
        const waiter = await pidOf(other);
        await db.query("BEGIN");
        await other.query("BEGIN");

        try {
          const won = await first(db);
          await role(db, null);
          const pending = second(other);
          const waited = await blockedBy(db, waiter);
          await db.query("COMMIT");
          const followed = await pending;
          await other.query("COMMIT");

          return { won, waited, followed };
        } finally {
          await db.query("ROLLBACK");
          await other.query("ROLLBACK");
        }
      }

      it("gives two tabs one skip", async () => {
        const gift = await committed(() => skippableGift(db));

        const result = await race(
          (client) => skip(client, gift),
          (client) => skip(client, gift),
        );

        expect(result.waited).toBe(true);
        expect(result.won.ok).toBe(true);
        expect(result.followed).toMatchObject(CHANGED);
        await inTx(db, async () => {
          await expect(dates(db, gift)).resolves.toHaveLength(1);
        });
      });

      it("gives a double click one skip and one answer", async () => {
        const gift = await committed(() => skippableGift(db));
        const key = randomUUID();

        const result = await race(
          (client) => skip(client, gift, { key }),
          (client) => skip(client, gift, { key }),
        );

        expect(result.waited).toBe(true);
        expect(outcomeOf(result.followed)).toEqual(outcomeOf(result.won));
      });

      it.each([
        ["an amount change", changeAmount],
        ["a stop", cancel],
      ])("lets the first of a skip and %s win", async (_name, change) => {
        const [before, after] = await committed(async () => [
          await skippableGift(db),
          await skippableGift(db),
        ]);

        const changedFirst = await race(change(before, 1), (client) =>
          skip(client, before),
        );

        expect(changedFirst.waited).toBe(true);
        expect(changedFirst.won.ok).toBe(true);
        expect(changedFirst.followed).toMatchObject(CHANGED);

        const skippedFirst = await race(
          (client) => skip(client, after),
          change(after, 1),
        );

        expect(skippedFirst.waited).toBe(true);
        expect(skippedFirst.won.ok).toBe(true);
        expect(skippedFirst.followed).toMatchObject(CHANGED);
      });

      it("lets the first of a skip and a card change win", async () => {
        const [before, after] = await committed(async () => [
          await skippableGift(db),
          await skippableGift(db),
        ]);

        const cardBefore = await committed(() => attachCard(db, before, 1));

        const changedFirst = await race(setCard(before, cardBefore), (client) =>
          skip(client, before),
        );

        expect(changedFirst.waited).toBe(true);
        expect(changedFirst.won).toMatchObject({ ok: true });
        expect(changedFirst.followed).toMatchObject(CHANGED);

        const cardAfter = await committed(() => attachCard(db, after, 1));

        const skippedFirst = await race(
          (client) => skip(client, after),
          setCard(after, cardAfter),
        );

        expect(skippedFirst.waited).toBe(true);
        expect(skippedFirst.won.ok).toBe(true);
        expect(skippedFirst.followed.ok).toBe(false);
      });

      it("lets the renewal's invoice beat a skip asked at the same moment", async () => {
        const gift = await committed(() => skippableGift(db));

        const created = await committed(() =>
          prepareInvoiceEvent(db, gift, "created", invoiceFor(gift, gift.next)),
        );

        const result = await race(created, (client) => skip(client, gift));

        expect(result.waited).toBe(true);
        expect(result.followed).toMatchObject(TOO_LATE);
      });

      it("attaches the renewal's invoice to a skip that came first", async () => {
        const gift = await committed(() => skippableGift(db));
        const invoice = invoiceFor(gift, gift.next);

        const created = await committed(() =>
          prepareInvoiceEvent(db, gift, "created", invoice),
        );

        const result = await race((client) => skip(client, gift), created);

        expect(result.waited).toBe(true);
        expect(result.won.ok).toBe(true);
        await inTx(db, async () => {
          await expect(dates(db, gift)).resolves.toEqual([
            { date: gift.next, status: "invoiced", cents: 7500 },
          ]);
        });
      });

      it.each(["voided", "paid"] as const)(
        "keeps one result when a late worker answers while the invoice is %s",
        async (type) => {
          const gift = await committed(() => skippableGift(db));

          const { op, attempt } = await committed(async () => {
            const id = await skipOp(db, gift);

            return {
              op: id,
              attempt: readInteger((await claim(db, id)).attempt),
            };
          });

          const settle = await committed(() =>
            prepareInvoiceEvent(db, gift, type, invoiceFor(gift, gift.next)),
          );

          const result = await race(settle, (client) =>
            report(client, op, attempt, succeeded(gift)),
          );

          expect(result.waited).toBe(true);
          expect(result.followed).toMatchObject({ status: "linked" });
          await inTx(db, async () => {
            await expect(dates(db, gift)).resolves.toMatchObject([
              { status: type === "voided" ? "skipped" : "paid" },
            ]);
            await expect(giftCount(db, gift)).resolves.toBe(
              type === "voided" ? 0 : 1,
            );
          });
        },
      );

      const answers = {
        unknown: { result: "unknown", errorCode: "stripe_timeout" },
        not_performed: {
          result: "not_performed",
          errorCode: "subscription_unread",
        },
        refused: { result: "refused", errorCode: "skip_not_set" },
        succeeded: null,
        "lease end": null,
      } as const;

      const settled = {
        voided: { status: "linked", date: "skipped", error: null },
        paid: { status: "refused", date: "paid", error: "skip_date_paid" },
        payment_failed: {
          status: "refused",
          date: "failed",
          error: "skip_date_failed",
        },
      } as const;

      const orders = ([true, false] as const).flatMap((earlierUnknown) =>
        (["voided", "paid", "payment_failed"] as const).flatMap((event) =>
          (
            [
              "unknown",
              "not_performed",
              "refused",
              "succeeded",
              "lease end",
            ] as const
          ).map((ending) => ({ earlierUnknown, event, ending })),
        ),
      );

      it.each(orders)(
        "leaves no skip unknown when $event comes during the last attempt and it ends with $ending (earlier unknown: $earlierUnknown)",
        async ({ earlierUnknown, event, ending }) => {
          const gift = await committed(() => skippableGift(db));

          const { op, attempt } = await committed(async () => {
            const id = await skipOp(db, gift);
            await lastAttempt(db, id, earlierUnknown);
            const claimed = await claim(db, id);

            if (ending === "lease end") {
              await endLease(db, id);
            }

            return { op: id, attempt: readInteger(claimed.attempt) };
          });

          const settle = await committed(() =>
            prepareInvoiceEvent(db, gift, event, invoiceFor(gift, gift.next)),
          );

          const result = await race(settle, (client) =>
            ending === "lease end"
              ? claim(client, op)
              : report(client, op, attempt, answers[ending] ?? succeeded(gift)),
          );

          const expected = settled[event];
          const status = ending === "succeeded" ? "linked" : expected.status;
          expect(result.waited).toBe(true);
          expect(result.followed).toMatchObject({ status });
          await inTx(db, async () => {
            await expect(operation(db, op)).resolves.toMatchObject({
              status,
              unknown_out: false,
              last_error: ending === "succeeded" ? null : expected.error,
            });
            await expect(dates(db, gift)).resolves.toMatchObject([
              { status: expected.date },
            ]);
            await expect(
              report(db, op, attempt, answers.unknown),
            ).resolves.toMatchObject({ outcome: "lease_lost" });

            const row = await donorGift(db, gift);
            expect(row.skip).toBeNull();
            await expect(
              changeAmount(gift, row.revision)(db),
            ).resolves.toMatchObject({ ok: true });
          });
        },
      );
    });
  },
);
