import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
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
  dates,
  dayFrom,
  giftCount,
  invoiceEvent,
  invoiceFor,
  makeDue,
  member,
  monthAfter,
  operation,
  prepareInvoiceEvent,
  report,
  rowsOf,
  skip,
  skipOp,
} from "./al813-skip-harness";
import type { Gift } from "./al813-skip-harness";
import {
  HELD,
  answerHold,
  behindAGift,
  daysPass,
  donorView,
  dueOps,
  giftDueIn,
  holdOps,
  lastOp,
  look,
  missionaryView,
  pause,
  pauseEvents,
  pauseOp,
  pausedGift,
  plan,
  prepareSubscriptionEvent,
  preview,
  reschedule,
  resume,
  resumeOp,
  revisionOf,
  shown,
  staffView,
  subscriptionEvent,
  tasksOf,
} from "./al813-pause-harness";

const CHANGED = { code: "40001", message: "Monthly gift changed" };
const BUSY = { code: "55000", message: "recurring_change_unsendable" };
const DAY = 86_400;

const REFUSED = { result: "refused", errorCode: "card_missing" } as const;
const DRAFT = { result: "not_performed", errorCode: "invoice_draft" } as const;
const LOST = { result: "unknown", errorCode: "stripe_unconfirmed" } as const;

const NOT_MADE = {
  result: "not_performed",
  errorCode: "stripe_unavailable",
} as const;

const months = (gift: Gift, from: string, count: number) => {
  const day = Number(gift.next.slice(8));
  const found = [from];

  while (found.length < count) {
    found.push(monthAfter(requiredFixture(found.at(-1)), day));
  }

  return found;
};

const skipHold = (date: string) => ({
  behavior: "void" as const,
  resumesAt: Date.parse(`${date}T12:00:00Z`) / 1000 + 14 * DAY,
});

const seen = (hold: { behavior: string; resumesAt: number | null }) => ({
  behavior: hold.behavior,
  resumes_at: hold.resumesAt,
});

async function voided(db: Client, gift: Gift, date: string) {
  return await invoiceEvent(db, gift, "voided", invoiceFor(gift, date));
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

async function cardSetup(db: Client, gift: Gift, revision: number) {
  const setup = readText(
    outcomeOf(
      await asCaller(
        db,
        gift.donor,
        "SELECT public.prepare_recurring_pm_setup($1,$2,$3) AS r",
        [gift.side.tenant, gift.group, revision],
      ),
    ).setup_id,
  );

  outcomeOf(
    await asCaller(
      db,
      gift.donor,
      "SELECT public.attach_recurring_setup($1,$2,$3) AS r",
      [gift.side.tenant, setup, "seti_Pause"],
    ),
  );

  return setup;
}

const setCard =
  (gift: Gift, setup: string, revision: number) => (client: Client) =>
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
          setup_intent_id: "seti_Pause",
        }),
        revision,
        randomUUID(),
      ],
    );

const nextLook = async (db: Client, op: string) => {
  const [row] = await rowsOf(
    db,
    `SELECT CASE WHEN next_at='infinity' THEN 'never'
                 WHEN next_at<=clock_timestamp() THEN 'now'
                 ELSE (next_at AT TIME ZONE 'UTC')::date::text END AS at
       FROM public.recurring_provider_ops WHERE id=$1`,
    [op],
  );

  return readRow(row).at;
};

const taskTexts = async (db: Client, gift: Gift) => {
  const rows = await rowsOf(
    db,
    `SELECT description FROM public.mission_control_tasks
      WHERE tenant_id=$1 AND issue_type='recurring_resume_blocked'`,
    [gift.side.tenant],
  );

  return rows.map((row) => readText(readRow(row).description));
};

async function expectQuarantinedRestartReview(db: Client, gift: Gift) {
  const tasks = await rowsOf(
    db,
    `SELECT t.status AS task, a.status AS item, t.title, t.description
       FROM public.mission_control_tasks t
       JOIN public.mission_control_attention_items a ON a.task_id=t.id AND a.tenant_id=t.tenant_id
      WHERE t.tenant_id=$1 AND t.issue_type='recurring_resume_blocked'`,
    [gift.side.tenant],
  );

  expect.soft(tasks).toMatchObject([
    {
      task: "open",
      item: "open",
      title: "Check whether this monthly gift restarted",
    },
  ]);

  const description = readText(readRow(tasks[0]).description);
  expect(description).toContain("quarantined");

  return description;
}

const requestTasks = async (db: Client, gift: Gift) =>
  await rowsOf(
    db,
    `SELECT t.status, t.description, a.status AS item
       FROM public.mission_control_tasks t
       JOIN public.mission_control_attention_items a ON a.task_id=t.id
      WHERE t.tenant_id=$1 AND t.issue_type='recurring_request_unconfirmed'
      ORDER BY t.created_at, t.id`,
    [gift.side.tenant],
  );

async function expectOpenTask(db: Client, gift: Gift, words: string) {
  const [task, ...others] = await requestTasks(db, gift);

  expect(others).toEqual([]);
  expect(task).toMatchObject({ status: "open", item: "open" });
  expect(readText(readRow(task).description)).toContain(words);
}

const lastAttempt = async (db: Client, op: string) =>
  await rowsOf(
    db,
    "UPDATE public.recurring_provider_ops SET attempts=7 WHERE id=$1",
    [op],
  );

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-813 a donor pauses a monthly gift", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  const disconnect = async (gift: Gift) =>
    await rowsOf(
      db,
      "UPDATE public.payment_account_bindings SET status='disconnected' WHERE id=$1",
      [gift.side.binding],
    );

  const quarantine = async (gift: Gift) =>
    await rowsOf(
      db,
      "UPDATE public.recurring_cohorts SET ctrl_state='quarantined' WHERE tenant_id=$1 AND group_id=$2",
      [gift.side.tenant, gift.group],
    );

  describe("the dates", () => {
    it("names every gift that will not be taken and the first three after it", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const all = months(gift, gift.next, 5);

        await expect(
          plan(db, gift, "pause", requiredFixture(all[2])),
        ).resolves.toMatchObject({
          starts_on: dayFrom(0),
          revision: 1,
          paused_count: 2,
          paused_dates: all.slice(0, 2),
          next_dates: all.slice(2, 5),
          today_goes_through: false,
        });
      }));

    it("has no end and no next gift until the donor resumes it", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);

        await expect(plan(db, gift, "pause")).resolves.toMatchObject({
          resumes_on: null,
          first_paused: gift.next,
          paused_count: null,
          next_dates: [],
        });
      }));

    it("lets today's gift go through and starts tomorrow", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 0);
        const proposed = await plan(db, gift, "pause");

        expect(proposed).toMatchObject({
          starts_on: dayFrom(1),
          today_goes_through: true,
          first_paused: gift.next,
        });

        const op = await pauseOp(db, gift);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "blocked",
        });
        await invoiceEvent(db, gift, "finalized", invoiceFor(gift, dayFrom(0)));
        await makeDue(db, op);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "claimed",
          request: { hold: false, paused_dates: [] },
        });
      }));

    it("waits the day after a gift date until that gift's invoice is final", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 29);
        await reschedule(db, gift, { anchorDay: Number(dayFrom(-1).slice(8)) });
        const op = await pauseOp(db, gift);
        const invoice = invoiceFor(gift, dayFrom(-1));

        await invoiceEvent(db, gift, "created", invoice);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "blocked",
        });
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "queued",
          attempts: 0,
        });
        await invoiceEvent(db, gift, "finalized", invoice);
        await makeDue(db, op);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "claimed",
        });
      }));

    it("takes the gift on the day it resumes", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const [first, second] = months(gift, gift.next, 2);

        const proposed = await plan(db, gift, "pause", second);

        expect(proposed.paused_dates).toEqual([first]);
        expect(proposed.next_dates).toContain(second);
      }));

    it("sends nothing for a pause without a gift date, and still records it", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);

        const answer = outcomeOf(
          await pause(db, gift, { resumesOn: gift.next }),
        );

        expect(answer).toMatchObject({
          outcome: "recorded",
          op_id: null,
          revision: 2,
        });
        await expect(holdOps(db, gift)).resolves.toEqual([]);
        await expect(pauseEvents(db, gift)).resolves.toMatchObject([
          { kind: "opened", resumes_on: gift.next, op_id: null },
        ]);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused", resumes_on: gift.next },
          next_date: gift.next,
        });
      }));

    it("refuses a date that is not after the start, and a day the donor did not see", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);

        await expect(
          preview(db, gift, "pause", dayFrom(0)),
        ).resolves.toMatchObject({
          code: "22023",
          message: "recurring_pause_date_invalid",
        });
        await expect(
          pause(db, gift, { startsOn: dayFrom(1) }),
        ).resolves.toMatchObject(CHANGED);
        await expect(pause(db, gift, { revision: 0 })).resolves.toMatchObject(
          CHANGED,
        );
        await expect(
          resume(db, gift, { endsOn: dayFrom(0) }),
        ).resolves.toMatchObject({ message: "recurring_not_paused" });
        await expect(pauseEvents(db, gift)).resolves.toEqual([]);
      }));

    it("keeps a skipped gift skipped when the pause is asked for on its date", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 2);
        const hold = skipHold(gift.next);
        await answerSkip(db, gift, await skipOp(db, gift), shown(gift, hold));
        await daysPass(db, gift, 2);

        await expect(plan(db, gift, "pause")).resolves.toMatchObject({
          starts_on: dayFrom(1),
          today_goes_through: false,
          today_stays_paused: false,
        });
      }));

    it("keeps today paused when the donor resumed yesterday and pauses again before Stripe was told", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db, { dueIn: 2 });
        await daysPass(db, gift, 1);
        const back = await resumeOp(db, gift);
        await daysPass(db, gift, 1);
        const today = dayFrom(0);
        await reschedule(db, gift, { anchorDay: Number(today.slice(8)) });

        await expect(plan(db, gift, "pause")).resolves.toMatchObject({
          starts_on: today,
          today_goes_through: false,
          today_stays_paused: true,
          first_paused: today,
        });
        outcomeOf(await pause(db, gift));
        await expect(operation(db, back)).resolves.toMatchObject({
          status: "abandoned",
        });
        await voided(db, gift, today);
        await expect(dates(db, gift)).resolves.toMatchObject([
          { date: today, status: "suppressed" },
        ]);
        await expect(tasksOf(db, gift)).resolves.toEqual([]);
      }));

    it("still lets today's gift go through when the pause at the provider was set for later dates", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 0);
        const op = await pauseOp(db, gift);
        await invoiceEvent(db, gift, "finalized", invoiceFor(gift, dayFrom(0)));
        await makeDue(db, op);
        await answerHold(db, gift, op, HELD);
        await resumeOp(db, gift);

        await expect(plan(db, gift, "pause")).resolves.toMatchObject({
          starts_on: dayFrom(1),
          today_goes_through: true,
        });
      }));

    it("says that no gift follows when the pause reaches the final date", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const all = months(gift, gift.next, 3);
        await reschedule(db, gift, { finalDate: all[1] });

        await expect(
          plan(db, gift, "pause", requiredFixture(all[2])),
        ).resolves.toMatchObject({
          paused_dates: all.slice(0, 2),
          next_dates: [],
          final_date: all[1],
        });
      }));
  });

  describe("setting it", () => {
    it("is asked first and paused only once the provider confirms", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const [, second, third] = months(gift, gift.next, 3);
        const op = await pauseOp(db, gift, { resumesOn: third });

        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "requested", resumes_on: third },
          next_date: gift.next,
          can_skip: false,
        });
        await expect(missionaryView(db, gift)).resolves.toMatchObject({
          pause: null,
        });

        await answerHold(db, gift, op, HELD);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          status: "active",
          pause: { state: "paused", resumes_on: third },
          next_date: third,
          can_skip: false,
          can_pause: true,
          can_resume: true,
        });
        await expect(staffView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused", resumes_on: third },
          next_date: third,
        });
        await expect(missionaryView(db, gift)).resolves.toMatchObject({
          pause: { resumes_on: third },
          next_date: third,
        });
        expect(second).not.toBe(third);
      }));

    it("shows no next gift while it has no end", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);

        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused", resumes_on: null },
          next_date: null,
        });
        await expect(missionaryView(db, gift)).resolves.toMatchObject({
          pause: { resumes_on: null },
        });
      }));

    it("does not count waiting for a draft as an attempt, nor against the time to send", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const op = await pauseOp(db, gift);

        for (let turn = 1; turn <= 10; turn += 1) {
          await makeDue(db, op);
          const claimed = await claim(db, op);
          expect(claimed).toMatchObject({ outcome: "claimed", attempt: turn });
          await expect(report(db, op, turn, DRAFT)).resolves.toMatchObject({
            outcome: "retry_wait",
          });
        }

        const [row] = await rowsOf(
          db,
          "SELECT attempts, sent_at, send_deadline, unknown_out FROM public.recurring_provider_ops WHERE id=$1",
          [op],
        );

        expect(row).toEqual({
          attempts: 0,
          sent_at: null,
          send_deadline: null,
          unknown_out: false,
        });
      }));

    it("ends refused, and says that the gift may be charged, once no paused date is left", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 2);
        const op = await pauseOp(db, gift, { resumesOn: dayFrom(4) });
        await daysPass(db, gift, 3);
        await makeDue(db, op);

        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "refused",
        });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: {
            state: "failed",
            first_date: dayFrom(-1),
            reason: "pause_date_passed",
          },
          can_pause: true,
        });
        expect((await pauseEvents(db, gift)).at(-1)).toMatchObject({
          kind: "ended",
          by_kind: "system",
        });
        await expect(
          invoiceEvent(db, gift, "paid", invoiceFor(gift, dayFrom(-1))),
        ).resolves.not.toHaveProperty("case_id");
      }));

    it("is still set for the later dates when it missed the first one", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 2);
        const [, second, , fourth] = months(gift, gift.next, 4);
        const op = await pauseOp(db, gift, { resumesOn: fourth });
        await daysPass(db, gift, 3);
        await makeDue(db, op);

        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "requested", first_date: dayFrom(-1) },
        });
        const claimed = await claim(db, op);
        expect(claimed).toMatchObject({
          outcome: "claimed",
          request: { confirm_only: false },
        });
        await report(db, op, 1, shown(gift, HELD));
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused" },
        });
        expect(second).not.toBe(fourth);
        await expect(pauseEvents(db, gift)).resolves.not.toContainEqual(
          expect.objectContaining({ kind: "ended" }),
        );
        await invoiceEvent(db, gift, "paid", invoiceFor(gift, dayFrom(-1)));
        await expect(tasksOf(db, gift)).resolves.toEqual([
          "recurring_pause_paid",
        ]);
      }));

    it("may still be set on the first paused date itself after a lost answer", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 1);
        const op = await pauseOp(db, gift);
        await answerHold(db, gift, op, LOST);
        await daysPass(db, gift, 1);
        await rowsOf(
          db,
          "UPDATE public.recurring_provider_ops SET send_deadline=now()+interval '5 hours' WHERE id=$1",
          [op],
        );
        await makeDue(db, op);

        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "claimed",
          request: { confirm_only: false, paused_dates: [dayFrom(0)] },
        });
      }));

    it("answers the same key the same way and refuses it for another request", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const key = randomUUID();
        const input = { key, revision: 1 };
        const first = outcomeOf(await pause(db, gift, input));

        expect(outcomeOf(await pause(db, gift, input))).toEqual(first);
        await answerHold(db, gift, readText(first.op_id), HELD);
        expect(outcomeOf(await pause(db, gift, input))).toMatchObject({
          op_id: first.op_id,
          revision: 2,
        });
        await expect(
          pause(db, gift, { ...input, resumesOn: dayFrom(5) }),
        ).resolves.toMatchObject({ code: "40001" });
        await expect(skip(db, gift, { key })).resolves.toMatchObject({
          code: "40001",
        });
        await expect(pauseEvents(db, gift)).resolves.toHaveLength(1);
      }));

    it("belongs to the signed-in linked donor only", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const other = await person(db, gift.side, { link: true, donor: true });

        const stranger = await member(
          db,
          gift.side.tenant,
          other.user,
          "donor",
        );

        const startsOn = dayFrom(0);

        for (const [who, code] of [
          [stranger, "P0002"],
          [gift.missionary, "42501"],
          [{ ...gift.donor, tenant: gift.other.tenant }, "42501"],
          [await staff(db, gift.side, "finance"), "42501"],
        ] as const) {
          await expect(
            pause(db, gift, { who, startsOn }),
          ).resolves.toMatchObject({ code });
          await expect(
            resume(db, gift, { who, endsOn: startsOn }),
          ).resolves.toMatchObject({ code });
          await expect(
            preview(db, gift, "pause", null, who),
          ).resolves.toMatchObject({ code });
        }
      }));

    it("works for a past-due gift and leaves its debt alone", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        await rowsOf(
          db,
          "UPDATE public.recurring_groups SET commitment_status='past_due' WHERE id=$1",
          [gift.group],
        );
        const op = await pauseOp(db, gift);
        await answerHold(db, gift, op, HELD);

        await expect(donorView(db, gift)).resolves.toMatchObject({
          status: "past_due",
          pause: { state: "paused" },
        });
      }));
  });

  describe("changing it", () => {
    it("replaces the record and asks the provider for nothing while it stays paused", () =>
      inTx(db, async () => {
        const { gift, op } = await pausedGift(db);
        const third = requiredFixture(months(gift, gift.next, 3)[2]);

        expect(
          outcomeOf(await pause(db, gift, { resumesOn: third })),
        ).toMatchObject({ outcome: "recorded" });
        await expect(pauseEvents(db, gift)).resolves.toMatchObject([
          { kind: "opened", resumes_on: null },
          { kind: "superseded" },
          { kind: "opened", starts_on: dayFrom(0), resumes_on: third },
        ]);
        await expect(nextLook(db, op)).resolves.toBe("now");
        await expect(
          pause(db, gift, { resumesOn: third }),
        ).resolves.toMatchObject({ message: "recurring_pause_unchanged" });
      }));

    it("replaces a request that was not sent yet", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const first = await pauseOp(db, gift);
        await claim(db, first);
        await report(db, first, 1, DRAFT);

        const second = await pauseOp(db, gift, {
          resumesOn: monthAfter(gift.next, 28),
        });

        await expect(operation(db, first)).resolves.toMatchObject({
          status: "abandoned",
        });
        await answerHold(db, gift, second, HELD);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused" },
        });
      }));

    it("ends at the provider when the new date leaves no gift paused", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        const op = await pauseOp(db, gift, { resumesOn: gift.next });

        await expect(operation(db, op)).resolves.toMatchObject({
          request_kind: "resume_collection",
        });
        const claimed = await claim(db, op);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused", resumes_on: gift.next },
        });
        await report(db, op, readInteger(claimed.attempt), shown(gift, null));
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused", resumes_on: gift.next },
          next_date: gift.next,
        });

        const again = await pauseOp(db, gift);
        await expect(operation(db, again)).resolves.toMatchObject({
          request_kind: "pause_collection",
        });
      }));
  });

  describe("resuming by hand", () => {
    it("the day before the next gift: the gift is taken and nothing before it", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db, { dueIn: 1 });

        await expect(plan(db, gift, "resume")).resolves.toMatchObject({
          ends_on: dayFrom(0),
          today_stays_paused: false,
          next_dates: months(gift, gift.next, 3),
        });

        const op = await resumeOp(db, gift);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "resume_requested" },
          can_resume: false,
        });
        await answerHold(db, gift, op, null);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: null,
          next_date: gift.next,
          can_skip: true,
        });
        await expect(giftCount(db, gift)).resolves.toBe(0);
      }));

    it("on a paused gift date: today's gift stays paused and the provider waits for its invoice", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db, { dueIn: 2 });
        const today = await daysPass(db, gift, 2);
        expect(today).toBe(dayFrom(0));

        await expect(plan(db, gift, "resume")).resolves.toMatchObject({
          ends_on: dayFrom(1),
          today_stays_paused: true,
        });

        const op = await resumeOp(db, gift);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "blocked",
        });
        await invoiceEvent(db, gift, "created", invoiceFor(gift, today));
        await makeDue(db, op);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "blocked",
        });

        await voided(db, gift, today);
        await expect(dates(db, gift)).resolves.toMatchObject([
          { date: today, status: "suppressed" },
        ]);
        await makeDue(db, op);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "claimed",
          request: { paused_dates: [today] },
        });
      }));

    it("before the pause reached the provider: nothing is sent at all", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const op = await pauseOp(db, gift);

        expect(outcomeOf(await resume(db, gift))).toMatchObject({
          outcome: "recorded",
        });
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "abandoned",
        });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: null,
          can_pause: true,
        });
      }));

    it("on a paused gift date before the pause reached the provider: refused, and the pause is still sent", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 1);
        const op = await pauseOp(db, gift);
        await daysPass(db, gift, 1);

        await expect(preview(db, gift, "resume")).resolves.toMatchObject(BUSY);
        await expect(
          resume(db, gift, { endsOn: dayFrom(1) }),
        ).resolves.toMatchObject(BUSY);
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "queued",
        });
      }));

    it("still works on the last paused date after the pause ended at the provider", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 2);
        const [, second] = months(gift, gift.next, 2);
        const op = await pauseOp(db, gift, { resumesOn: second });
        await answerHold(db, gift, op, HELD);
        const today = await daysPass(db, gift, 2);
        await voided(db, gift, today);
        await look(db, op);
        await answerHold(
          db,
          gift,
          await lastOp(db, gift, "resume_collection"),
          null,
        );

        await expect(plan(db, gift, "resume")).resolves.toMatchObject({
          ends_on: dayFrom(1),
          today_stays_paused: true,
        });
        expect(outcomeOf(await resume(db, gift))).toMatchObject({
          outcome: "recorded",
        });
      }));

    it("keeps the facts true when the provider refuses, and tries again by itself", () =>
      inTx(db, async () => {
        const { gift, op } = await pausedGift(db);
        const asked = await resumeOp(db, gift);
        await answerHold(db, gift, asked, {
          result: "refused",
          errorCode: "collection_changed",
          pauseCollection: HELD,
        });

        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "resume_blocked", reason: "collection_changed" },
          next_date: null,
          can_resume: true,
        });
        await expect(tasksOf(db, gift)).resolves.toEqual([
          "recurring_resume_blocked",
        ]);
        await expect(nextLook(db, op)).resolves.toBe(dayFrom(1));
      }));
  });

  describe("ending by itself", () => {
    async function endedPause(dueIn = 2) {
      const gift = await giftDueIn(db, dueIn);
      const second = requiredFixture(months(gift, gift.next, 2)[1]);
      const op = await pauseOp(db, gift, { resumesOn: second });
      await answerHold(db, gift, op, HELD);

      return { gift, op };
    }

    async function blockedPause() {
      const gift = await giftDueIn(db, 2);
      const op = await pauseOp(db, gift, { resumesOn: dayFrom(5) });
      await answerHold(db, gift, op, HELD);
      await daysPass(db, gift, 7);
      await look(db, op);
      await answerHold(
        db,
        gift,
        await lastOp(db, gift, "resume_collection"),
        REFUSED,
      );

      return { gift, op };
    }

    it("looks again on the last paused date and not before", () =>
      inTx(db, async () => {
        const { gift, op } = await endedPause(10);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "pause_held",
        });
        await expect(nextLook(db, op)).resolves.toBe(gift.next);
        await expect(holdOps(db, gift)).resolves.toHaveLength(1);
      }));

    it("never looks at a pause without an end", () =>
      inTx(db, async () => {
        const { op } = await pausedGift(db);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "pause_settled",
        });
        await expect(nextLook(db, op)).resolves.toBe("never");
      }));

    it("waits while the last paused invoice is a draft, then ends before the resume date, still shown as paused", () =>
      inTx(db, async () => {
        const { gift, op } = await endedPause();
        const today = await daysPass(db, gift, 2);
        await invoiceEvent(db, gift, "created", invoiceFor(gift, today));
        await look(db, op);
        await expect(holdOps(db, gift)).resolves.toHaveLength(1);

        await voided(db, gift, today);
        await expect(nextLook(db, op)).resolves.toBe("now");
        await expect(dueOps(db)).resolves.toContainEqual({
          id: op,
          kind: "pause_collection",
        });
        await claim(db, op);

        const back = await lastOp(db, gift, "resume_collection");
        await expect(claim(db, back)).resolves.toMatchObject({
          outcome: "claimed",
          request: { automatic: true, hold: false },
        });
        await report(db, back, 1, shown(gift, null));

        const view = await donorView(db, gift);
        expect(view).toMatchObject({ pause: { state: "paused" } });
        expect(view.next_date).toBe(view.pause?.resumes_on);
        await expect(nextLook(db, op)).resolves.toBe(dayFrom(1));
        await look(db, op);
        await expect(nextLook(db, op)).resolves.toBe("never");
        await expect(tasksOf(db, gift)).resolves.toEqual([]);
      }));

    it("ends although the payment of the last paused date was tried and failed", () =>
      inTx(db, async () => {
        const { gift, op } = await endedPause();
        const today = await daysPass(db, gift, 2);
        await invoiceEvent(db, gift, "payment_failed", invoiceFor(gift, today));
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused" },
        });
        await look(db, op);

        await expect(
          claim(db, await lastOp(db, gift, "resume_collection")),
        ).resolves.toMatchObject({
          outcome: "claimed",
          request: { automatic: true, hold: false },
        });
      }));

    it("does not collect a gift that was voided while Core was away, and still ends the pause", () =>
      inTx(db, async () => {
        async function inPause(target: Gift) {
          const id = await pauseOp(db, target, { resumesOn: dayFrom(5) });
          await answerHold(db, target, id, HELD);

          return { op: id };
        }

        const gift = await giftDueIn(db, 3);
        const { op } = await inPause(gift);
        await daysPass(db, gift, 10);
        await reschedule(db, gift, { anchorDay: Number(dayFrom(-1).slice(8)) });
        await voided(db, gift, dayFrom(-1));

        await expect(dates(db, gift)).resolves.toMatchObject([
          { date: dayFrom(-1), status: "suppressed" },
        ]);
        await expect(tasksOf(db, gift)).resolves.toEqual([
          "recurring_pause_overran",
        ]);
        await look(db, op);
        await expect(
          operation(db, await lastOp(db, gift, "resume_collection")),
        ).resolves.toMatchObject({ status: "queued" });
        await expect(giftCount(db, gift)).resolves.toBe(0);
      }));

    it("stays paused without a usable card, tells staff once, and looks again when the card changes", () =>
      inTx(db, async () => {
        const { gift, op } = await endedPause();
        await daysPass(db, gift, 7);
        await look(db, op);
        const back = await lastOp(db, gift, "resume_collection");
        await answerHold(db, gift, back, REFUSED);

        await expect(operation(db, back)).resolves.toMatchObject({
          status: "refused",
        });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "resume_blocked", reason: "card_missing" },
        });
        await expect(nextLook(db, op)).resolves.toBe(dayFrom(1));

        await look(db, op);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "resume_blocked", reason: "card_missing" },
        });
        await answerHold(db, gift, back, REFUSED);
        await expect(holdOps(db, gift)).resolves.toHaveLength(2);
        await expect(tasksOf(db, gift)).resolves.toEqual([
          "recurring_resume_blocked",
        ]);

        const revision = await revisionOf(db, gift);
        const setup = await cardSetup(db, gift, revision);

        const card = readText(
          outcomeOf(await setCard(gift, setup, revision)(db)).op_id,
        );

        const claimed = await claim(db, card);
        await report(db, card, readInteger(claimed.attempt), {
          result: "succeeded",
          providerObjectId: gift.sub,
        });
        await expect(nextLook(db, op)).resolves.toBe("now");
        await look(db, op);
        await answerHold(db, gift, back, null);
        await expect(tasksOf(db, gift)).resolves.toHaveLength(1);
        await expect(operation(db, back)).resolves.toMatchObject({
          status: "linked",
        });
      }));

    it("shows a pause that is over as blocked for its card, never as one without an end", () =>
      inTx(db, async () => {
        const { gift, op } = await blockedPause();

        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: {
            state: "resume_blocked",
            starts_on: null,
            resumes_on: null,
            reason: "card_missing",
          },
          can_pause: true,
          can_resume: true,
        });
        await expect(missionaryView(db, gift)).resolves.toMatchObject({
          pause: { resumes_on: null, indefinite: false },
        });

        outcomeOf(await pause(db, gift));
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "linked",
        });
        await expect(missionaryView(db, gift)).resolves.toMatchObject({
          pause: { resumes_on: null, indefinite: true },
        });
      }));

    it.each([null, dayFrom(40)])(
      "keeps today paused when a blocked gift is paused again on its date until %s",
      (resumesOn) =>
        inTx(db, async () => {
          const { gift } = await blockedPause();
          const today = dayFrom(0);
          await reschedule(db, gift, { anchorDay: Number(today.slice(8)) });

          await expect(
            plan(db, gift, "pause", resumesOn),
          ).resolves.toMatchObject({
            starts_on: today,
            today_goes_through: false,
            today_stays_paused: true,
          });
          outcomeOf(await pause(db, gift, { resumesOn }));
          await voided(db, gift, today);
          await expect(dates(db, gift)).resolves.toMatchObject([
            { date: today, status: "suppressed" },
          ]);
          await expect(tasksOf(db, gift)).resolves.toEqual([
            "recurring_resume_blocked",
          ]);
        }),
    );

    it("says that today's gift goes through only until its invoice is voided", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 2);
        const resumesOn = requiredFixture(months(gift, gift.next, 2)[1]);
        const op = await pauseOp(db, gift, { resumesOn });
        await answerHold(db, gift, op, HELD);
        const due = await daysPass(db, gift, 2);
        await voided(db, gift, due);
        await look(db, op);
        await answerHold(
          db,
          gift,
          await lastOp(db, gift, "resume_collection"),
          REFUSED,
        );
        const today = dayFrom(0);

        const anchorDay = Number(today.slice(8));

        const length =
          (Date.parse(monthAfter(due, anchorDay)) - Date.parse(due)) /
          86_400_000;

        const moved = { ...gift, next: due, following: today };

        await daysPass(db, moved, length);
        await reschedule(db, moved, { anchorDay });

        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "resume_blocked", resumes_on: null },
          can_resume: true,
        });
        await expect(plan(db, gift, "resume")).resolves.toMatchObject({
          ends_on: today,
          today_goes_through: true,
        });
        await voided(db, gift, today);
        await expect(plan(db, gift, "resume")).resolves.toMatchObject({
          ends_on: today,
          today_goes_through: false,
        });
      }));

    it.each(["by itself", "by hand"])(
      "tells staff once when the account disconnects after the return was queued %s",
      (way) =>
        inTx(db, async () => {
          const { gift, op } = await endedPause();
          await daysPass(db, gift, 7);

          await (way === "by itself" ? look(db, op) : resumeOp(db, gift));

          const back = await lastOp(db, gift, "resume_collection");
          await disconnect(gift);
          await rowsOf(
            db,
            `UPDATE public.recurring_provider_ops
                SET status='parked', park_reason='binding_disconnected', parked_at=now(), updated_at=now()
              WHERE id=$1`,
            [back],
          );
          await expect(tasksOf(db, gift)).resolves.toEqual([]);

          await look(db, op);
          await look(db, op);
          await expect(tasksOf(db, gift)).resolves.toEqual([
            "recurring_resume_blocked",
          ]);
          await expect(nextLook(db, op)).resolves.toBe(dayFrom(1));
          await expect(operation(db, back)).resolves.toMatchObject({
            status: way === "by itself" ? "refused" : "parked",
          });

          const [text] = await taskTexts(db, gift);
          expect(text).toContain("not connected");
          expect(text).not.toMatch(/Connect it again|looks again/);
        }),
    );

    it("keeps asking and tells staff once when the return and its check got no answer", () =>
      inTx(db, async () => {
        const { gift, op } = await endedPause();
        await daysPass(db, gift, 7);
        await look(db, op);
        const back = await lastOp(db, gift, "resume_collection");
        await lastAttempt(db, back);
        await answerHold(db, gift, back, LOST);
        const check = await lastOp(db, gift, "check_collection");
        await lastAttempt(db, check);
        await makeDue(db, check);
        await answerHold(db, gift, check, LOST);
        await expect(operation(db, check)).resolves.toMatchObject({
          status: "refused",
        });
        await expect(nextLook(db, op)).resolves.toBe(dayFrom(1));

        await look(db, op);
        const again = await lastOp(db, gift, "check_collection");
        expect(again).not.toBe(check);
        await expect(tasksOf(db, gift)).resolves.toEqual([
          "recurring_resume_blocked",
        ]);
        await expect(taskTexts(db, gift)).resolves.toEqual([
          expect.stringContaining("no answer"),
        ]);

        await rowsOf(
          db,
          "UPDATE public.recurring_provider_ops SET updated_at=now()-interval '5 minutes' WHERE id=$1",
          [back],
        );
        await makeDue(db, again);
        await answerHold(db, gift, again, HELD);
        await expect(operation(db, back)).resolves.toMatchObject({
          status: "refused",
        });
        await look(db, op);
        await expect(operation(db, back)).resolves.toMatchObject({
          status: "queued",
          last_error: "collection_not_set",
        });

        await expect(tasksOf(db, gift)).resolves.toHaveLength(1);

        const blocked = {
          state: "resume_blocked",
          reason: "collection_not_set",
        };

        expect
          .soft(await staffView(db, gift))
          .toMatchObject({ pause: blocked });
        await daysPass(db, gift, 40);
        await quarantine(gift);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: blocked,
          next_date: null,
        });
      }));

    it("tells staff nothing when the donor stops the gift while its return waits", () =>
      inTx(db, async () => {
        const { gift, op } = await endedPause();
        await daysPass(db, gift, 7);
        await look(db, op);
        const back = await lastOp(db, gift, "resume_collection");
        outcomeOf(await cancel(gift, await revisionOf(db, gift))(db));

        await expect(claim(db, back)).resolves.toMatchObject({
          outcome: "refused",
        });
        await expect(tasksOf(db, gift)).resolves.toEqual([]);
        await look(db, op);
        await expect(nextLook(db, op)).resolves.toBe("never");
      }));

    it.each([
      ["with an end", true],
      ["without an end", false],
    ])(
      "tells staff who open an earlier gift that the commitment is paused, %s",
      (_name, ends) =>
        inTx(db, async () => {
          const gift = await giftDueIn(db, 10);
          const [, second] = months(gift, gift.next, 2);
          await invoiceEvent(db, gift, "paid", invoiceFor(gift, dayFrom(-20)));
          const collecting = { status: "active", next_date: gift.next };
          await expect(behindAGift(db, gift)).resolves.toMatchObject(
            collecting,
          );

          const op = await pauseOp(db, gift, {
            resumesOn: ends ? second : null,
          });

          await expect(behindAGift(db, gift)).resolves.toMatchObject(
            collecting,
          );
          await answerHold(db, gift, op, HELD);
          await expect(behindAGift(db, gift)).resolves.toMatchObject({
            status: "paused",
            next_date: ends ? second : null,
          });

          await answerHold(db, gift, await resumeOp(db, gift), null);
          await expect(behindAGift(db, gift)).resolves.toMatchObject(
            collecting,
          );
        }),
    );

    it("does not ask the provider while the account is disconnected", () =>
      inTx(db, async () => {
        const { gift, op } = await endedPause();
        await daysPass(db, gift, 7);
        await disconnect(gift);
        await look(db, op);

        await expect(holdOps(db, gift)).resolves.toHaveLength(1);
        await expect(tasksOf(db, gift)).resolves.toEqual([
          "recurring_resume_blocked",
        ]);
        await expect(nextLook(db, op)).resolves.toBe(dayFrom(1));

        await daysPass(db, gift, 40);

        const blocked = {
          pause: { state: "resume_blocked", reason: "account_disconnected" },
          next_date: null,
        };

        await expect(donorView(db, gift)).resolves.toMatchObject(blocked);
        await expect(staffView(db, gift)).resolves.toMatchObject(blocked);
        await expect(missionaryView(db, gift)).resolves.toMatchObject({
          pause: { resumes_on: null, indefinite: false },
          next_date: null,
        });
      }));

    it.each([
      ["connected binding", false],
      ["disconnected binding", true],
    ] as const)(
      "reports a quarantined cohort whose pause ended as quarantined rather than disconnected (%s)",
      async (_label, alsoDisconnect) =>
        await inTx(db, async () => {
          const { gift, op } = await endedPause();
          await daysPass(db, gift, 7);
          await quarantine(gift);

          if (alsoDisconnect) {
            await disconnect(gift);
          }

          await look(db, op);

          await expect(holdOps(db, gift)).resolves.toHaveLength(1);
          await expect(tasksOf(db, gift)).resolves.toEqual([
            "recurring_resume_blocked",
          ]);
          const texts = await taskTexts(db, gift);
          expect(texts).toHaveLength(1);
          expect(texts[0]).toContain("quarantined");
          expect(texts[0]).not.toContain("not connected");
          await expect(nextLook(db, op)).resolves.toBe(dayFrom(1));

          await daysPass(db, gift, 40);

          const blocked = {
            pause: { state: "resume_blocked", reason: "cohort_quarantined" },
            next_date: null,
          };

          await expect(donorView(db, gift)).resolves.toMatchObject(blocked);
          await expect(staffView(db, gift)).resolves.toMatchObject(blocked);
        }),
    );

    it("preserves exact owners and EXECUTE grants across rollback and forward reapply of quarantined pause handling", () =>
      inTx(db, async () => {
        const readMigration = (relative: string) =>
          readFileSync(
            path.resolve(import.meta.dirname, "../../../..", relative),
            "utf-8",
          )
            .replaceAll(/^\s*BEGIN\s*;\s*$/gmu, "")
            .replaceAll(/^\s*COMMIT\s*;\s*$/gmu, "")
            .replaceAll(
              /^\s*NOTIFY\s+pgrst\s*,\s*'reload schema'\s*;\s*$/gmu,
              "",
            );

        const forward =
          "supabase/migrations/20270357366573_al3338_quarantined_recurring_pause.sql";

        const rollback =
          "supabase/migrations/rollback_20270357366573_al3338_quarantined_recurring_pause.sql";

        const metadataRow = z.object({
          fn: z.string(),
          owner: z.string(),
          definer: z.boolean(),
          auth_exec: z.boolean(),
          anon_exec: z.boolean(),
          service_exec: z.boolean(),
          guard_exec: z.boolean(),
        });

        const inspectMetadata = async () => {
          await role(db, null);

          const result = await db.query(
            `SELECT p.oid::regprocedure::text AS fn,
                    pg_get_userbyid(p.proowner) AS owner,
                    p.prosecdef AS definer,
                    has_function_privilege('authenticated', p.oid, 'execute') AS auth_exec,
                    has_function_privilege('anon', p.oid, 'execute') AS anon_exec,
                    has_function_privilege('service_role', p.oid, 'execute') AS service_exec,
                    has_function_privilege('tenant_guard', p.oid, 'execute') AS guard_exec
               FROM pg_catalog.pg_proc AS p
              WHERE p.oid = ANY(ARRAY[
                'private.look_at_recurring_pause(uuid,uuid)'::regprocedure,
                'private.recurring_resume_task(uuid,uuid,uuid,text)'::regprocedure,
                'private.recurring_schedule_facts(uuid,uuid,date)'::regprocedure,
                'tenant_guard.claim_recurring_op(uuid,uuid,integer)'::regprocedure,
                'tenant_guard.record_recurring_op_result(uuid,uuid,integer,jsonb)'::regprocedure
              ])
              ORDER BY p.oid::regprocedure::text COLLATE "C"`,
          );

          return z.array(metadataRow).parse(result.rows);
        };

        const expectedMetadata = [
          {
            fn: "private.look_at_recurring_pause(uuid,uuid)",
            owner: "postgres",
            definer: false,
            auth_exec: false,
            anon_exec: false,
            service_exec: false,
            guard_exec: true,
          },
          {
            fn: "private.recurring_resume_task(uuid,uuid,uuid,text)",
            owner: "postgres",
            definer: false,
            auth_exec: false,
            anon_exec: false,
            service_exec: false,
            guard_exec: true,
          },
          {
            fn: "private.recurring_schedule_facts(uuid,uuid,date)",
            owner: "postgres",
            definer: false,
            auth_exec: false,
            anon_exec: false,
            service_exec: false,
            guard_exec: true,
          },
          {
            fn: "tenant_guard.claim_recurring_op(uuid,uuid,integer)",
            owner: "tenant_guard",
            definer: true,
            auth_exec: false,
            anon_exec: false,
            service_exec: true,
            guard_exec: true,
          },
          {
            fn: "tenant_guard.record_recurring_op_result(uuid,uuid,integer,jsonb)",
            owner: "tenant_guard",
            definer: true,
            auth_exec: false,
            anon_exec: false,
            service_exec: true,
            guard_exec: true,
          },
        ];

        await expect(inspectMetadata()).resolves.toEqual(expectedMetadata);

        await db.query(readMigration(rollback));
        await expect(inspectMetadata()).resolves.toEqual(expectedMetadata);

        const rolledBack = await endedPause();
        await daysPass(db, rolledBack.gift, 7);
        await look(db, rolledBack.op);
        const legacy = await lastOp(db, rolledBack.gift, "resume_collection");
        await quarantine(rolledBack.gift);
        await claim(db, legacy);

        const originalRefusal = {
          status: "refused",
          last_error: "account_disconnected",
        };

        await expect(operation(db, legacy)).resolves.toMatchObject(
          originalRefusal,
        );
        const rolledTexts = await taskTexts(db, rolledBack.gift);
        expect(rolledTexts).toHaveLength(1);
        expect(rolledTexts[0]).toContain("not connected");

        await db.query(readMigration(forward));
        await expect(inspectMetadata()).resolves.toEqual(expectedMetadata);

        const blocked = {
          pause: { state: "resume_blocked", reason: "cohort_quarantined" },
        };

        await expect(donorView(db, rolledBack.gift)).resolves.toMatchObject(
          blocked,
        );
        await expect(staffView(db, rolledBack.gift)).resolves.toMatchObject(
          blocked,
        );
        await look(db, rolledBack.op);
        await expect(taskTexts(db, rolledBack.gift)).resolves.toEqual([
          expect.stringContaining("quarantined"),
        ]);
        await expect(operation(db, legacy)).resolves.toMatchObject(
          originalRefusal,
        );

        const restored = await endedPause();
        await daysPass(db, restored.gift, 7);
        await quarantine(restored.gift);
        await look(db, restored.op);
        const restoredTexts = await taskTexts(db, restored.gift);
        expect(restoredTexts).toHaveLength(1);
        expect(restoredTexts[0]).toContain("quarantined");
        expect(restoredTexts[0]).not.toContain("not connected");
      }));

    it("shows a new quarantine after an automatic resume was refused for a disconnected account", () =>
      inTx(db, async () => {
        const { gift, op } = await endedPause();
        await daysPass(db, gift, 7);
        await look(db, op);
        const back = await lastOp(db, gift, "resume_collection");
        await disconnect(gift);

        await look(db, op);
        await expect(operation(db, back)).resolves.toMatchObject({
          status: "refused",
          last_error: "account_disconnected",
        });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "resume_blocked", reason: "account_disconnected" },
        });

        await quarantine(gift);
        await look(db, op);

        await expect(operation(db, back)).resolves.toMatchObject({
          status: "refused",
          last_error: "account_disconnected",
        });

        const blocked = {
          pause: { state: "resume_blocked", reason: "cohort_quarantined" },
        };

        await expect(donorView(db, gift)).resolves.toMatchObject(blocked);
        await expect(staffView(db, gift)).resolves.toMatchObject(blocked);
        await expect(taskTexts(db, gift)).resolves.toEqual([
          expect.stringContaining("quarantined"),
        ]);
      }));

    it.each([
      ["quarantine", quarantine],
      ["disconnection", disconnect],
    ] as const)(
      "preserves a card refusal on the next check after %s",
      (_, block) =>
        inTx(db, async () => {
          const { gift, op } = await blockedPause();
          const restart = await lastOp(db, gift, "resume_collection");
          const original = await taskTexts(db, gift);
          expect(original).toEqual([
            expect.stringContaining("no card is saved"),
          ]);

          await block(gift);
          await look(db, op);

          const blocked = {
            pause: { state: "resume_blocked", reason: "card_missing" },
          };

          await expect(donorView(db, gift)).resolves.toMatchObject(blocked);
          await expect(staffView(db, gift)).resolves.toMatchObject(blocked);
          await expect(lastOp(db, gift, "resume_collection")).resolves.toBe(
            restart,
          );
          await expect(operation(db, restart)).resolves.toMatchObject({
            status: "refused",
            last_error: "card_missing",
          });
          await expect(taskTexts(db, gift)).resolves.toEqual(original);
        }),
    );

    it("keeps a newer donor refusal ahead of an older automatic refusal after quarantine", () =>
      inTx(db, async () => {
        const { gift, op } = await blockedPause();
        const manual = await resumeOp(db, gift);
        await answerHold(db, gift, manual, {
          result: "refused",
          errorCode: "subscription_inactive",
        });
        const original = await taskTexts(db, gift);
        expect(original).toEqual([
          expect.stringContaining("the provider did not accept"),
        ]);

        await quarantine(gift);
        await look(db, op);
        await expect(staffView(db, gift)).resolves.toMatchObject({
          pause: { state: "resume_blocked", reason: "subscription_inactive" },
        });
        await expect(taskTexts(db, gift)).resolves.toEqual(original);
        await expect(operation(db, manual)).resolves.toMatchObject({
          status: "refused",
          last_error: "subscription_inactive",
        });
      }));

    async function requeuedAfterDonorRefusal() {
      const { gift, op } = await blockedPause();
      const automatic = await lastOp(db, gift, "resume_collection");
      const manual = await resumeOp(db, gift);
      await answerHold(db, gift, manual, {
        result: "refused",
        errorCode: "subscription_inactive",
      });

      await look(db, op);
      await expect(operation(db, automatic)).resolves.toMatchObject({
        status: "queued",
        last_error: "card_missing",
      });

      const blocked = {
        pause: { state: "resume_blocked", reason: "subscription_inactive" },
      };

      await expect(donorView(db, gift)).resolves.toMatchObject(blocked);
      await expect(staffView(db, gift)).resolves.toMatchObject(blocked);

      return { gift, op, automatic, manual };
    }

    it.each([
      ["succeeds", null, { pause: null }],
      [
        "gets no answer",
        LOST,
        { pause: { state: "resume_uncertain" }, next_date: null },
      ],
    ] as const)(
      "supersedes the donor refusal when the earlier automatic resume %s",
      (_, answer, schedule) =>
        inTx(db, async () => {
          const { gift, automatic, manual } = await requeuedAfterDonorRefusal();
          await answerHold(db, gift, automatic, answer);
          await expect(operation(db, manual)).resolves.toMatchObject({
            status: "refused",
            last_error: "subscription_inactive",
          });
          const donor = await donorView(db, gift);
          const staffSchedule = await staffView(db, gift);
          expect.soft(donor).toMatchObject(schedule);
          expect.soft(staffSchedule).toMatchObject(schedule);

          expect(donor.next_date !== null).toBe(answer === null);
          expect(staffSchedule.next_date).toBe(donor.next_date);
        }),
    );

    it("shows quarantine for a donor restart that exhausts its reads without sending", () =>
      inTx(db, async () => {
        const { gift, op } = await blockedPause();
        const manual = await resumeOp(db, gift);
        await lastAttempt(db, manual);
        await expect(
          answerHold(db, gift, manual, {
            result: "not_performed",
            errorCode: "subscription_unread",
          }),
        ).resolves.toMatchObject({ outcome: "dead_letter" });
        await quarantine(gift);
        await look(db, op);

        const blocked = {
          pause: { state: "resume_blocked", reason: "cohort_quarantined" },
          next_date: null,
        };

        expect.soft(await staffView(db, gift)).toMatchObject(blocked);
        expect.soft(await donorView(db, gift)).toMatchObject(blocked);
        await expect(taskTexts(db, gift)).resolves.toEqual([
          expect.stringContaining("quarantined"),
        ]);
      }));

    it("shows quarantine after an unsent restart deadline passes", () =>
      inTx(db, async () => {
        const { gift, op } = await blockedPause();
        const restart = await lastOp(db, gift, "resume_collection");
        await look(db, op);
        await expect(
          answerHold(db, gift, restart, {
            result: "not_performed",
            errorCode: "subscription_unread",
          }),
        ).resolves.toMatchObject({ outcome: "retry_wait" });
        await rowsOf(
          db,
          "UPDATE public.recurring_provider_ops SET send_deadline=clock_timestamp()+interval '1 second' WHERE id=$1",
          [restart],
        );
        await makeDue(db, restart);
        await expect(claim(db, restart)).resolves.toMatchObject({
          outcome: "refused",
        });
        await expect(operation(db, restart)).resolves.toMatchObject({
          last_error: "provider_unreachable",
        });
        await quarantine(gift);
        await look(db, op);

        const blocked = {
          pause: { state: "resume_blocked", reason: "cohort_quarantined" },
          next_date: null,
        };

        expect.soft(await staffView(db, gift)).toMatchObject(blocked);
        expect.soft(await donorView(db, gift)).toMatchObject(blocked);
        await expect(taskTexts(db, gift)).resolves.toEqual([
          expect.stringContaining("quarantined"),
        ]);
      }));

    it("keeps a Stripe card refusal on requeue even if quarantine follows", () =>
      inTx(db, async () => {
        const { gift, op, automatic } = await requeuedAfterDonorRefusal();
        await answerHold(db, gift, automatic, {
          result: "refused",
          errorCode: "stripe_card_error",
        });
        await look(db, op);
        await expect(operation(db, automatic)).resolves.toMatchObject({
          status: "queued",
          last_error: "stripe_card_error",
        });

        const blocked = {
          pause: { state: "resume_blocked", reason: "stripe_card_error" },
          next_date: null,
        };

        expect.soft(await donorView(db, gift)).toMatchObject(blocked);
        await quarantine(gift);
        expect.soft(await donorView(db, gift)).toMatchObject(blocked);
        expect.soft(await staffView(db, gift)).toMatchObject(blocked);
      }));

    it("dates an exhausted automatic read before a later refusal, even on its next claim", () =>
      inTx(db, async () => {
        const { gift, op } = await blockedPause();
        const restart = await lastOp(db, gift, "resume_collection");
        await look(db, op);
        await lastAttempt(db, restart);
        await expect(
          answerHold(db, gift, restart, {
            result: "not_performed",
            errorCode: "subscription_unread",
          }),
        ).resolves.toMatchObject({ outcome: "refused" });
        await answerHold(db, gift, await resumeOp(db, gift), {
          result: "refused",
          errorCode: "subscription_inactive",
        });
        await look(db, op);

        const blocked = {
          pause: { state: "resume_blocked", reason: "subscription_inactive" },
          next_date: null,
        };

        expect.soft(await staffView(db, gift)).toMatchObject(blocked);
        expect.soft(await donorView(db, gift)).toMatchObject(blocked);
        await claim(db, restart);
        expect.soft(await staffView(db, gift)).toMatchObject(blocked);
        await quarantine(gift);
        expect.soft(await donorView(db, gift)).toMatchObject(blocked);
      }));

    it("keeps the latest automatic card refusal through the next managed retry", () =>
      inTx(db, async () => {
        const { gift, op, automatic } = await requeuedAfterDonorRefusal();
        await answerHold(db, gift, automatic, {
          result: "refused",
          errorCode: "card_expired",
        });

        const blocked = {
          pause: { state: "resume_blocked", reason: "card_expired" },
        };

        await expect(donorView(db, gift)).resolves.toMatchObject(blocked);
        await look(db, op);
        await expect(operation(db, automatic)).resolves.toMatchObject({
          status: "queued",
          last_error: "card_expired",
        });
        expect.soft(await donorView(db, gift)).toMatchObject(blocked);
        expect.soft(await staffView(db, gift)).toMatchObject(blocked);
        const claimed = await claim(db, automatic);
        expect.soft(await donorView(db, gift)).toMatchObject(blocked);
        expect.soft(await staffView(db, gift)).toMatchObject(blocked);
        const attempt = readInteger(claimed.attempt);
        const success = shown(gift, null);
        await report(db, automatic, attempt, success);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: null,
        });

        const replay = {
          outcome: "already_linked",
          op_id: automatic,
          status: "linked",
        };

        await expect(claim(db, automatic)).resolves.toEqual(replay);
        await expect(report(db, automatic, attempt, success)).resolves.toEqual(
          replay,
        );
      }));

    it.each([
      ["invoice_draft", "before", "retry_wait"],
      ["subscription_unread", "after", "retry_wait"],
      ["lease_budget_spent", "after", "retry_wait"],
      ["stripe_authentication", "before", "refused"],
      ["subscription_unread", "before", "refused"],
      ["lease_budget_spent", "before", "refused"],
    ] as const)(
      "shows quarantine when a retry reports %s and control was lost %s the result",
      (errorCode, timing, outcome) =>
        inTx(db, async () => {
          const { gift, op, automatic } = await requeuedAfterDonorRefusal();
          await answerHold(db, gift, automatic, {
            result: "refused",
            errorCode: "card_expired",
          });
          await look(db, op);
          const claimed = await claim(db, automatic);

          if (timing === "before") {
            await quarantine(gift);
          }

          await expect(
            report(db, automatic, readInteger(claimed.attempt), {
              result: "not_performed",
              errorCode,
            }),
          ).resolves.toMatchObject({ outcome });

          if (timing === "after") {
            await quarantine(gift);
          }

          const blocked = {
            pause: { state: "resume_blocked", reason: "cohort_quarantined" },
            next_date: null,
          };

          expect.soft(await donorView(db, gift)).toMatchObject(blocked);
          expect.soft(await staffView(db, gift)).toMatchObject(blocked);

          if (outcome === "retry_wait") {
            await look(db, op);
          }

          const tasks = await taskTexts(db, gift);
          expect(tasks).toEqual([expect.stringContaining("quarantined")]);
          await look(db, op);
          await expect(taskTexts(db, gift)).resolves.toEqual(tasks);
        }),
    );

    it("hides the future date if quarantine follows an unread subscription", () =>
      inTx(db, async () => {
        const { gift, op } = await blockedPause();
        const automatic = await lastOp(db, gift, "resume_collection");
        await look(db, op);
        await expect(
          answerHold(db, gift, automatic, {
            result: "not_performed",
            errorCode: "subscription_unread",
          }),
        ).resolves.toMatchObject({ outcome: "retry_wait" });
        await quarantine(gift);

        const blocked = {
          pause: { state: "resume_blocked", reason: "cohort_quarantined" },
          next_date: null,
        };

        expect.soft(await donorView(db, gift)).toMatchObject(blocked);
        expect.soft(await staffView(db, gift)).toMatchObject(blocked);
      }));

    it.each(["invoice_draft", "invoice_awaited"])(
      "shows the quarantine block when the automatic restart waits for %s",
      (errorCode) =>
        inTx(db, async () => {
          const { gift, op } = await blockedPause();
          const automatic = await lastOp(db, gift, "resume_collection");
          await look(db, op);
          await answerHold(db, gift, automatic, LOST);
          await makeDue(db, automatic);
          const claimed = await claim(db, automatic);
          await quarantine(gift);
          await expect(donorView(db, gift)).resolves.toMatchObject({
            pause: { state: "resume_uncertain" },
          });
          await expect(
            report(db, automatic, readInteger(claimed.attempt), {
              result: "not_performed",
              errorCode,
            }),
          ).resolves.toMatchObject({ outcome: "retry_wait" });

          const blocked = {
            pause: { state: "resume_blocked", reason: "cohort_quarantined" },
            next_date: null,
          };

          expect.soft(await donorView(db, gift)).toMatchObject(blocked);
          expect.soft(await staffView(db, gift)).toMatchObject(blocked);
        }),
    );

    it("keeps a requeued automatic refusal ahead of the earlier donor refusal on the next check", () =>
      inTx(db, async () => {
        const { gift, op, automatic, manual } =
          await requeuedAfterDonorRefusal();

        await quarantine(gift);
        await expect(claim(db, automatic)).resolves.toMatchObject({
          outcome: "refused",
        });

        const blocked = {
          pause: { state: "resume_blocked", reason: "cohort_quarantined" },
        };

        const task = await taskTexts(db, gift);
        expect(task).toEqual([expect.stringContaining("quarantined")]);
        expect.soft(await donorView(db, gift)).toMatchObject(blocked);
        expect.soft(await staffView(db, gift)).toMatchObject(blocked);

        await look(db, op);
        await expect(taskTexts(db, gift)).resolves.toEqual(task);
        await expect(donorView(db, gift)).resolves.toMatchObject(blocked);
        await expect(staffView(db, gift)).resolves.toMatchObject(blocked);
        await expect(holdOps(db, gift)).resolves.toMatchObject([
          { id: op, status: "linked" },
          { id: automatic, status: "refused", error: "cohort_quarantined" },
          { id: manual, status: "refused", error: "subscription_inactive" },
        ]);
      }));

    it("keeps a parked donor resume uncertain after an automatic card refusal", () =>
      inTx(db, async () => {
        const { gift, op } = await blockedPause();
        const automatic = await lastOp(db, gift, "resume_collection");
        const manual = await resumeOp(db, gift);
        await quarantine(gift);
        await expect(claim(db, manual)).resolves.toMatchObject({
          outcome: "parked",
        });

        await look(db, op);
        const review = await expectQuarantinedRestartReview(db, gift);
        expect(review).not.toContain("is still paused");
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "resume_uncertain" },
        });
        await expect(holdOps(db, gift)).resolves.toMatchObject([
          { id: op, status: "linked" },
          { id: automatic, status: "refused", error: "card_missing" },
          { id: manual, status: "parked" },
        ]);
      }));

    it.each(["automatic", "donor"])(
      "keeps a parked %s resume uncertain without asking again under quarantine",
      (source) =>
        inTx(db, async () => {
          const { gift, op } = await (source === "automatic"
            ? blockedPause()
            : pausedGift(db));

          await (source === "automatic" ? look(db, op) : resumeOp(db, gift));

          const back = await lastOp(db, gift, "resume_collection");
          await answerHold(db, gift, back, LOST);
          await quarantine(gift);
          await expect(look(db, back)).resolves.toMatchObject({
            outcome: "parked",
          });
          const parked = await holdOps(db, gift);
          await look(db, op);
          await look(db, op);
          await expect(holdOps(db, gift)).resolves.toEqual(parked);
          await expect(operation(db, back)).resolves.toMatchObject({
            status: "parked",
            unknown_out: true,
          });

          const uncertain = {
            pause: { state: "resume_uncertain" },
            next_date: null,
          };

          await expect(donorView(db, gift)).resolves.toMatchObject(uncertain);
          await expect(staffView(db, gift)).resolves.toMatchObject(uncertain);
          const review = await expectQuarantinedRestartReview(db, gift);
          expect(review).toContain("may still be paused");
          expect(review).toContain("no answer");
          expect(review).not.toContain("asks again");
        }),
    );

    it("refuses a queued automatic resume on a quarantined cohort as cohort_quarantined", () =>
      inTx(db, async () => {
        const { gift, op } = await endedPause();
        await daysPass(db, gift, 7);
        await look(db, op);
        const back = await lastOp(db, gift, "resume_collection");
        await quarantine(gift);

        await expect(claim(db, back)).resolves.toMatchObject({
          outcome: "refused",
          status: "refused",
        });
        await expect(operation(db, back)).resolves.toMatchObject({
          status: "refused",
          last_error: "cohort_quarantined",
        });

        const texts = await taskTexts(db, gift);
        expect(texts).toHaveLength(1);
        expect(texts[0]).toContain("quarantined");
        expect(texts[0]).not.toContain("not connected");

        const blocked = {
          pause: { state: "resume_blocked", reason: "cohort_quarantined" },
        };

        await expect(donorView(db, gift)).resolves.toMatchObject(blocked);
        await expect(staffView(db, gift)).resolves.toMatchObject(blocked);
      }));

    it("refuses a parked automatic resume on a quarantined cohort as cohort_quarantined", () =>
      inTx(db, async () => {
        const { gift, op } = await endedPause();
        await daysPass(db, gift, 7);
        await look(db, op);
        const back = await lastOp(db, gift, "resume_collection");
        await quarantine(gift);
        await rowsOf(
          db,
          `UPDATE public.recurring_provider_ops
              SET status='parked', park_reason='binding_disconnected', parked_at=clock_timestamp(), unknown_out=false
            WHERE id=$1`,
          [back],
        );

        await look(db, op);

        await expect(operation(db, back)).resolves.toMatchObject({
          status: "refused",
          last_error: "cohort_quarantined",
        });

        const texts = await taskTexts(db, gift);
        expect(texts).toHaveLength(1);
        expect(texts[0]).toContain("quarantined");
        expect(texts[0]).not.toContain("not connected");

        const blocked = {
          pause: { state: "resume_blocked", reason: "cohort_quarantined" },
        };

        await expect(donorView(db, gift)).resolves.toMatchObject(blocked);
        await expect(staffView(db, gift)).resolves.toMatchObject(blocked);
      }));

    it.each(["stopped", "past its final date"])(
      "leaves a gift that is %s alone",
      (state) =>
        inTx(db, async () => {
          const { gift, op } = await endedPause();
          await daysPass(db, gift, 7);

          if (state === "stopped") {
            outcomeOf(await cancel(gift, await revisionOf(db, gift))(db));
          } else {
            await reschedule(db, gift, { finalDate: dayFrom(-1) });
          }

          await expect(donorView(db, gift)).resolves.toMatchObject({
            pause: null,
            next_date: null,
            can_skip: false,
            can_resume: false,
          });
          await look(db, op);
          await expect(nextLook(db, op)).resolves.toBe("never");
          await expect(
            holdOps(db, gift).then((ops) =>
              ops.filter((row) => readRow(row).kind === "resume_collection"),
            ),
          ).resolves.toEqual([]);
          await expect(tasksOf(db, gift)).resolves.toEqual([]);
        }),
    );
  });

  describe("an answer that never came", () => {
    it.each([
      ["the pause is set", seen(HELD), "linked", "paused"],
      ["nothing is set", null, "refused", "failed"],
    ])("is settled by an event that shows %s", (_name, value, status, state) =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const op = await pauseOp(db, gift);
        await lastAttempt(db, op);
        await answerHold(db, gift, op, LOST);

        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "uncertain" },
          can_pause: false,
          can_resume: false,
        });
        await expect(
          pause(db, gift, { resumesOn: dayFrom(20) }),
        ).resolves.toMatchObject(BUSY);
        await expectOpenTask(
          db,
          gift,
          "has not confirmed that a monthly gift is paused",
        );

        await subscriptionEvent(db, gift, value, {
          at: Math.floor(Date.now() / 1000) + 120,
        });
        await expect(requestTasks(db, gift)).resolves.toMatchObject([
          { status: "completed", item: "resolved" },
        ]);
        await expect(operation(db, op)).resolves.toMatchObject({
          status,
          unknown_out: false,
        });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state },
        });
      }),
    );

    it("tells staff that a pause was not made, until the donor asks again", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const op = await pauseOp(db, gift);
        await lastAttempt(db, op);
        await answerHold(db, gift, op, NOT_MADE);

        await expect(operation(db, op)).resolves.toMatchObject({
          status: "dead_letter",
          unknown_out: false,
        });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "failed" },
          can_pause: true,
        });
        await expectOpenTask(db, gift, "the pause was not made");

        await pauseOp(db, gift);
        await expect(requestTasks(db, gift)).resolves.toMatchObject([
          { status: "completed", item: "resolved" },
        ]);
      }));

    it("closes the task for a pause that was not made once every date it named is settled", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const [first, second, third] = months(gift, gift.next, 3);
        const op = await pauseOp(db, gift, { resumesOn: third });
        await lastAttempt(db, op);
        await answerHold(db, gift, op, NOT_MADE);

        await invoiceEvent(
          db,
          gift,
          "paid",
          invoiceFor(gift, requiredFixture(first)),
        );
        await expect(requestTasks(db, gift)).resolves.toMatchObject([
          { status: "open", item: "open" },
        ]);
        await invoiceEvent(
          db,
          gift,
          "paid",
          invoiceFor(gift, requiredFixture(second)),
        );
        await expect(requestTasks(db, gift)).resolves.toMatchObject([
          { status: "completed", item: "resolved" },
        ]);
      }));

    it.each([
      ["had no end", NOT_MADE],
      ["was never confirmed", LOST],
    ])(
      "keeps the task for a pause that %s after its first date is settled",
      (_name, outcome) =>
        inTx(db, async () => {
          const gift = await giftDueIn(db, 10);

          const op = await pauseOp(db, gift, {
            resumesOn:
              outcome === LOST ? months(gift, gift.next, 2).at(1) : null,
          });

          await lastAttempt(db, op);
          await answerHold(db, gift, op, outcome);
          await invoiceEvent(db, gift, "paid", invoiceFor(gift, gift.next));

          await expect(requestTasks(db, gift)).resolves.toMatchObject([
            { status: "open", item: "open" },
          ]);
        }),
    );

    it("is tried again when an event shows nothing after a pause got no answer", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 1);
        const op = await pauseOp(db, gift);
        await answerHold(db, gift, op, LOST);
        await subscriptionEvent(db, gift, null, {
          at: Math.floor(Date.now() / 1000) + 300,
        });

        await expect(operation(db, op)).resolves.toMatchObject({
          status: "retry_wait",
        });
        await look(db, op);
        await report(db, op, 2, shown(gift, HELD));
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused" },
        });
      }));

    it("is tried again when an event shows the old pause after a resume got no answer", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        const op = await resumeOp(db, gift);
        await answerHold(db, gift, op, LOST);
        await subscriptionEvent(db, gift, seen(HELD), {
          at: Math.floor(Date.now() / 1000) + 300,
        });

        await expect(operation(db, op)).resolves.toMatchObject({
          status: "retry_wait",
        });
        await expect(tasksOf(db, gift)).resolves.toEqual([]);
      }));

    it("is settled by an event that shows it was set while it waits to try again", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const op = await pauseOp(db, gift);
        await answerHold(db, gift, op, LOST);
        await subscriptionEvent(db, gift, seen(HELD));

        await expect(operation(db, op)).resolves.toMatchObject({
          status: "linked",
        });
      }));

    it("is not parked while the provider's answer is already here", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const op = await pauseOp(db, gift);
        await rowsOf(
          db,
          "UPDATE public.recurring_provider_ops SET attempts=7 WHERE id=$1",
          [op],
        );
        const claimed = await claim(db, op);
        await subscriptionEvent(db, gift, seen(HELD));

        await expect(
          report(db, op, readInteger(claimed.attempt), LOST),
        ).resolves.toMatchObject({ outcome: "linked" });
      }));

    it("is not parked either when the worker died after the event came", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const op = await pauseOp(db, gift);
        await rowsOf(
          db,
          "UPDATE public.recurring_provider_ops SET attempts=7 WHERE id=$1",
          [op],
        );
        await claim(db, op);
        await subscriptionEvent(db, gift, seen(HELD));
        await rowsOf(
          db,
          "UPDATE public.recurring_provider_ops SET lease_at=now()-interval '1 second', next_at=now()-interval '1 second' WHERE id=$1",
          [op],
        );

        await expect(claim(db, op)).resolves.toMatchObject({
          status: "linked",
        });
      }));

    it("is read from the subscription when nothing came, and never hidden", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const op = await pauseOp(db, gift);
        await rowsOf(
          db,
          "UPDATE public.recurring_provider_ops SET attempts=7 WHERE id=$1",
          [op],
        );
        await answerHold(db, gift, op, LOST);

        await expect(operation(db, op)).resolves.toMatchObject({
          status: "parked",
        });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "uncertain" },
        });

        const check = await lastOp(db, gift, "check_collection");
        await rowsOf(
          db,
          "UPDATE public.recurring_provider_ops SET updated_at=now()-interval '5 minutes' WHERE id=$1",
          [op],
        );
        await makeDue(db, check);
        await answerHold(db, gift, check, HELD);
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "linked",
        });
      }));

    it.each([
      ["payment_failed", { state: "failed", reason: "pause_date_passed" }],
      ["paid", { state: "failed", reason: "pause_date_passed" }],
      ["voided", null],
    ] as const)(
      "does not call a pause that was never sent uncertain once its first date is %s",
      async (type, shownPause) =>
        await inTx(db, async () => {
          const gift = await giftDueIn(db, 1);
          const op = await pauseOp(db, gift);
          await disconnect(gift);
          await claim(db, op);
          await expect(operation(db, op)).resolves.toMatchObject({
            status: "parked",
            unknown_out: false,
          });
          await expect(donorView(db, gift)).resolves.toMatchObject({
            pause: { state: "uncertain" },
          });
          await expect(requestTasks(db, gift)).resolves.toEqual([]);

          const today = await daysPass(db, gift, 1);
          await invoiceEvent(db, gift, type, invoiceFor(gift, today));

          await expect(donorView(db, gift)).resolves.toMatchObject({
            pause: shownPause,
          });
        }),
    );

    it.each([
      ["voided", { state: "resume_blocked", reason: "account_disconnected" }],
      ["paid", null],
    ] as const)(
      "does not call a resume that was never sent uncertain once the next date is %s",
      async (type, shownPause) =>
        await inTx(db, async () => {
          const { gift } = await pausedGift(db, { dueIn: 2 });
          const op = await resumeOp(db, gift);
          await disconnect(gift);
          await claim(db, op);
          await expect(donorView(db, gift)).resolves.toMatchObject({
            pause: { state: "resume_uncertain" },
          });

          const today = await daysPass(db, gift, 2);
          await invoiceEvent(db, gift, type, invoiceFor(gift, today));

          await expect(donorView(db, gift)).resolves.toMatchObject({
            pause: shownPause,
          });
        }),
    );

    it("reports a parked donor resume whose next date was voided as cohort_quarantined when the cohort is quarantined", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db, { dueIn: 2 });
        const op = await resumeOp(db, gift);
        await quarantine(gift);
        await claim(db, op);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "resume_uncertain" },
        });

        const today = await daysPass(db, gift, 2);
        await invoiceEvent(db, gift, "voided", invoiceFor(gift, today));

        const blocked = {
          pause: { state: "resume_blocked", reason: "cohort_quarantined" },
        };

        await expect(donorView(db, gift)).resolves.toMatchObject(blocked);
        await expect(staffView(db, gift)).resolves.toMatchObject(blocked);
      }));

    it("does not tell staff a quarantined gift is still paused after a paid renewal", () =>
      inTx(db, async () => {
        const { gift, op } = await pausedGift(db, { dueIn: 2 });
        const back = await resumeOp(db, gift);
        await quarantine(gift);
        await expect(claim(db, back)).resolves.toMatchObject({
          outcome: "parked",
        });
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "pause_held",
        });
        await expect(taskTexts(db, gift)).resolves.toEqual([
          expect.stringContaining("quarantined"),
        ]);

        const today = await daysPass(db, gift, 2);
        await expect(
          invoiceEvent(db, gift, "paid", invoiceFor(gift, today)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(giftCount(db, gift)).resolves.toBe(1);

        const cleared = { pause: null, ctrl_state: "quarantined" };
        await expect(donorView(db, gift)).resolves.toMatchObject(cleared);
        await expect(staffView(db, gift)).resolves.toMatchObject(cleared);
        const review = await expectQuarantinedRestartReview(db, gift);
        expect.soft(review).not.toContain("is still paused");
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "pause_held",
        });
        await expect(operation(db, back)).resolves.toMatchObject({
          status: "parked",
          unknown_out: false,
          attempts: 0,
        });
        const refreshed = await expectQuarantinedRestartReview(db, gift);
        expect(refreshed).toBe(review);
      }));

    it("is never settled by an invoice", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db, { dueIn: 3 });
        const op = await resumeOp(db, gift);
        await answerHold(db, gift, op, LOST);
        await voided(db, gift, gift.next);

        await expect(operation(db, op)).resolves.toMatchObject({
          unknown_out: true,
        });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "resume_uncertain" },
        });
      }));
  });

  describe("invoices", () => {
    it("keeps the paused date of an earlier pause after the donor resumed", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db, { dueIn: 1 });
        const yesterday = await daysPass(db, gift, 2);
        const op = await resumeOp(db, gift);
        await voided(db, gift, yesterday);
        await makeDue(db, op);
        await answerHold(db, gift, op, null);

        await expect(dates(db, gift)).resolves.toMatchObject([
          { date: yesterday, status: "suppressed" },
        ]);
        await expect(tasksOf(db, gift)).resolves.toEqual([]);
      }));

    it("reports a gift the pause still took when the void arrives after the resume is confirmed", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 3);
        const op = await pauseOp(db, gift, { resumesOn: dayFrom(5) });
        await answerHold(db, gift, op, HELD);
        await daysPass(db, gift, 10);
        await reschedule(db, gift, { anchorDay: Number(dayFrom(-2).slice(8)) });
        await look(db, op);
        await answerHold(
          db,
          gift,
          await lastOp(db, gift, "resume_collection"),
          null,
        );
        await voided(db, gift, dayFrom(-2));

        await expect(dates(db, gift)).resolves.toMatchObject([
          { date: dayFrom(-2), status: "suppressed" },
        ]);
        await expect(tasksOf(db, gift)).resolves.toEqual([
          "recurring_pause_overran",
        ]);
      }));

    it("does not blame the pause for an invoice voided after the resume", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db, { dueIn: 10 });
        await answerHold(db, gift, await resumeOp(db, gift), null);
        const due = await daysPass(db, gift, 11);
        await voided(db, gift, due);

        await expect(dates(db, gift)).resolves.toMatchObject([
          { date: due, status: "cancelled" },
        ]);
        await expect(tasksOf(db, gift)).resolves.toEqual([]);
      }));

    it("shows the donor and staff which gifts were not taken while paused", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db, { dueIn: 1 });
        const due = await daysPass(db, gift, 2);
        await voided(db, gift, due);

        const listed = { paused_dates: [due], skipped_dates: [] };
        await expect(donorView(db, gift)).resolves.toMatchObject(listed);
        await expect(staffView(db, gift)).resolves.toMatchObject(listed);
      }));

    it("records money that came for a paused date and asks staff to follow up", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db, { dueIn: 1 });

        const answer = await invoiceEvent(
          db,
          gift,
          "paid",
          invoiceFor(gift, gift.next),
        );

        expect(answer).toMatchObject({ outcome: "applied" });
        await expect(giftCount(db, gift)).resolves.toBe(1);

        const [row] = await rowsOf(
          db,
          "SELECT kind FROM public.recurring_invoice_cases WHERE id=$1",
          [answer.case_id],
        );

        expect(row).toEqual({ kind: "paused_date_paid" });
        await expect(tasksOf(db, gift)).resolves.toEqual([
          "recurring_pause_paid",
        ]);
      }));

    it("still calls an invoice voided outside every pause cancelled", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        await voided(db, gift, gift.next);
        await expect(dates(db, gift)).resolves.toMatchObject([
          { status: "cancelled" },
        ]);
      }));
  });

  describe("with a skip", () => {
    it("replaces a skip that still waits, and does not call it failed", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const skipped = await skipOp(db, gift);
        await answerSkip(db, gift, skipped, DRAFT);
        const op = await pauseOp(db, gift);

        await expect(operation(db, skipped)).resolves.toMatchObject({
          status: "abandoned",
          last_error: "replaced_by_pause",
        });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          skip: null,
          pause: { state: "requested" },
        });
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "claimed",
        });
      }));

    it("keeps a waiting skip that the pause does not cover", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const skipped = await skipOp(db, gift);
        outcomeOf(await pause(db, gift, { resumesOn: dayFrom(5) }));

        await expect(operation(db, skipped)).resolves.toMatchObject({
          status: "queued",
        });
      }));

    it("refuses a skip while the gift is paused", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        await expect(skip(db, gift, { revision: 2 })).resolves.toMatchObject({
          message: "recurring_gift_paused",
        });
      }));

    it("refuses a pause while a skip is being sent", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        await claim(db, await skipOp(db, gift));
        await expect(pause(db, gift)).resolves.toMatchObject(BUSY);
      }));

    it("does not call a skip that was never sent uncertain once its date answered", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 1);
        const skipped = await skipOp(db, gift);
        await disconnect(gift);
        await claim(db, skipped);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          skip: { state: "uncertain" },
        });

        const today = await daysPass(db, gift, 1);
        await invoiceEvent(db, gift, "payment_failed", invoiceFor(gift, today));
        await expect(donorView(db, gift)).resolves.toMatchObject({
          skip: null,
        });
      }));

    it("takes a pause again once the invoice settled a skip that was unknown", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 1);
        const skipped = await skipOp(db, gift);
        await claim(db, skipped);
        await report(db, skipped, 1, LOST);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          skip: { state: "uncertain" },
          can_pause: false,
        });

        const today = await daysPass(db, gift, 1);
        await invoiceEvent(db, gift, "payment_failed", invoiceFor(gift, today));
        await expect(operation(db, skipped)).resolves.toMatchObject({
          status: "refused",
        });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          skip: null,
          can_pause: true,
        });
        await expect(pauseOp(db, gift)).resolves.toEqual(expect.any(String));
      }));

    it("puts a confirmed skip back when the donor resumes early", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const hold = skipHold(gift.next);
        await answerSkip(db, gift, await skipOp(db, gift), shown(gift, hold));
        const op = await pauseOp(db, gift);
        const paused = await claim(db, op);
        expect(paused).toMatchObject({ request: { skip_date: gift.next } });
        await report(db, op, 1, shown(gift, HELD));

        await expect(plan(db, gift, "resume")).resolves.toMatchObject({
          next_dates: months(gift, gift.following, 3),
        });
        const back = await resumeOp(db, gift);
        const resumed = await claim(db, back);
        expect(resumed).toMatchObject({ request: { skip_date: gift.next } });
        await report(db, back, 1, shown(gift, hold));

        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: null,
          skip: { state: "confirmed", date: gift.next },
          next_date: gift.following,
        });
        await voided(db, gift, gift.next);
        await expect(dates(db, gift)).resolves.toMatchObject([
          { status: "skipped" },
        ]);
      }));
  });

  describe("with other changes", () => {
    it("stops during a pause and drops what waits", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        const waiting = await resumeOp(db, gift);
        await claim(db, waiting);
        await report(db, waiting, 1, DRAFT);

        const stop = readText(
          outcomeOf(await cancel(gift, await revisionOf(db, gift))(db)).op_id,
        );

        await expect(claim(db, stop)).resolves.toMatchObject({
          outcome: "claimed",
        });
        await expect(operation(db, waiting)).resolves.toMatchObject({
          status: "abandoned",
        });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          status: "stop_pending",
          pause: null,
          can_pause: false,
          can_resume: false,
        });
      }));

    const endAtStripe = async (gift: Gift) => {
      await subscriptionEvent(db, gift, seen(HELD), {
        type: "customer.subscription.deleted",
        status: "canceled",
      });

      const [row] = await rowsOf(
        db,
        "SELECT commitment_status AS status FROM public.recurring_groups WHERE id=$1",
        [gift.group],
      );

      expect(row).toEqual({ status: "cancelled" });
    };

    it("does not send a resume the donor asked for before stopping the gift", () =>
      inTx(db, async () => {
        const { gift, op } = await pausedGift(db);
        const back = await resumeOp(db, gift);

        const stop = readText(
          outcomeOf(await cancel(gift, await revisionOf(db, gift))(db)).op_id,
        );

        await expect(claim(db, back)).resolves.toMatchObject({
          outcome: "refused",
        });
        await expect(operation(db, back)).resolves.toMatchObject({
          status: "refused",
          last_error: "gift_ended",
          attempts: 0,
        });
        await expect(claim(db, stop)).resolves.toMatchObject({
          outcome: "claimed",
          request_kind: "cancel_subscription",
        });
        await look(db, op);
        await expect(nextLook(db, op)).resolves.toBe("never");
        await expect(tasksOf(db, gift)).resolves.toEqual([]);
      }));

    it("does not send a resume the donor asked for once Stripe ended the gift", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        const back = await resumeOp(db, gift);
        await endAtStripe(gift);

        await expect(claim(db, back)).resolves.toMatchObject({
          outcome: "refused",
        });
        await expect(operation(db, back)).resolves.toMatchObject({
          last_error: "gift_ended",
        });
        await expect(tasksOf(db, gift)).resolves.toEqual([]);
      }));

    it("tells staff nothing when the gift ends while its resume is being sent", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        const back = await resumeOp(db, gift);
        const claimed = await claim(db, back);
        await endAtStripe(gift);

        await expect(
          report(db, back, readInteger(claimed.attempt), {
            result: "refused",
            errorCode: "subscription_inactive",
          }),
        ).resolves.toMatchObject({ outcome: "refused" });
        await expect(tasksOf(db, gift)).resolves.toEqual([]);
      }));

    it.each(["the pause", "the stop"])(
      "keeps a waiting pause as protection after a stop when %s is worked first",
      (first) =>
        inTx(db, async () => {
          const gift = await giftDueIn(db, 10);
          const op = await pauseOp(db, gift);

          const stop = readText(
            outcomeOf(await cancel(gift, await revisionOf(db, gift))(db)).op_id,
          );

          const pauseFirst = first === "the pause";

          await expect(
            claim(db, pauseFirst ? op : stop),
          ).resolves.toMatchObject({ outcome: "claimed" });
          await expect(operation(db, op)).resolves.toMatchObject({
            status: pauseFirst ? "sending" : "abandoned",
          });
          await expect(tasksOf(db, gift)).resolves.toEqual([]);
        }),
    );

    it.each(["active", "past_due"])(
      "still sends a resume the donor asked for on a gift that is %s",
      (status) =>
        inTx(db, async () => {
          const { gift } = await pausedGift(db);
          await rowsOf(
            db,
            "UPDATE public.recurring_groups SET commitment_status=$2 WHERE id=$1",
            [gift.group, status],
          );

          await expect(
            claim(db, await resumeOp(db, gift)),
          ).resolves.toMatchObject({
            outcome: "claimed",
            request: { automatic: false },
          });
        }),
    );

    it("keeps the pause when the amount changes", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        outcomeOf(await changeAmount(gift, await revisionOf(db, gift))(db));

        await expect(donorView(db, gift)).resolves.toMatchObject({
          amount_change: "pending",
          pause: { state: "paused" },
        });
      }));

    it("holds an older change with an unknown answer while the stop is being sent", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);

        const amount = readText(
          outcomeOf(await changeAmount(gift, await revisionOf(db, gift))(db))
            .op_id,
        );

        await claim(db, amount);
        await report(db, amount, 1, LOST);

        const stop = readText(
          outcomeOf(await cancel(gift, await revisionOf(db, gift))(db)).op_id,
        );

        await expect(claim(db, stop)).resolves.toMatchObject({
          outcome: "claimed",
        });
        await makeDue(db, amount);

        await expect(claim(db, amount)).resolves.toMatchObject({
          outcome: "blocked",
        });
      }));

    it("offers no pause and no resume while the organization is suspended", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);

        const live = async () =>
          (
            await asCaller(
              db,
              gift.donor,
              "SELECT public.donor_live_recurring_commitments($1,50)->0 AS r",
              [gift.side.tenant],
            )
          ).rows[0];

        await expect(live()).resolves.toMatchObject({
          r: { can_pause: true, can_resume: true },
        });
        await rowsOf(
          db,
          "UPDATE public.tenants SET status='suspended' WHERE id=$1",
          [gift.side.tenant],
        );
        await expect(live()).resolves.toMatchObject({
          r: {
            can_pause: false,
            can_resume: false,
            pause: { state: "paused" },
          },
        });
      }));
  });

  describe("a change made in Stripe", () => {
    it("reads the subscription once, opens one task and shows nothing untrue", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        await subscriptionEvent(db, gift, {
          behavior: "keep_as_draft",
          resumes_at: null,
        });
        const check = await lastOp(db, gift, "check_collection");
        await expect(tasksOf(db, gift)).resolves.toEqual([]);

        await answerHold(db, gift, check, {
          ...shown(gift, { behavior: "keep_as_draft", resumesAt: null }),
        });
        await expect(tasksOf(db, gift)).resolves.toEqual([
          "recurring_collection_changed",
        ]);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "changed" },
          next_date: null,
          can_pause: false,
          can_resume: false,
          can_skip: false,
          can_request_stop: true,
        });
        await expect(pause(db, gift)).resolves.toMatchObject(BUSY);
        await expect(missionaryView(db, gift)).resolves.toMatchObject({
          pause: null,
        });

        await subscriptionEvent(
          db,
          gift,
          { behavior: "keep_as_draft", resumes_at: null },
          { at: Math.floor(Date.now() / 1000) + 400 },
        );
        await answerHold(
          db,
          gift,
          await lastOp(db, gift, "check_collection"),
          shown(gift, { behavior: "keep_as_draft", resumesAt: null }),
        );
        await expect(tasksOf(db, gift)).resolves.toHaveLength(1);
      }));

    it("opens nothing when the reading shows what Core expects", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        await subscriptionEvent(db, gift, null);
        await answerHold(
          db,
          gift,
          await lastOp(db, gift, "check_collection"),
          HELD,
        );
        await expect(tasksOf(db, gift)).resolves.toEqual([]);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused" },
        });
      }));

    it("accepts Core's pause, a skip with its date, and a skip that ran out", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        await subscriptionEvent(db, gift, seen(HELD));

        const other = await giftDueIn(db, 10);
        await answerSkip(db, other, await skipOp(db, other));
        await subscriptionEvent(db, other, seen(skipHold(other.next)));
        await daysPass(db, other, 25);
        await subscriptionEvent(db, other, null, {
          at: Math.floor(Date.now() / 1000) + 60,
        });

        for (const each of [gift, other]) {
          const kinds = (await holdOps(db, each)).map(
            (row) => readRow(row).kind,
          );

          expect(kinds).not.toContain("check_collection");
        }
      }));

    it("ignores an older event and reads again after a conflict in the same second", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        const at = Math.floor(Date.now() / 1000) + 30;
        await subscriptionEvent(db, gift, seen(HELD), { at });
        await subscriptionEvent(db, gift, null, { at: at - 600 });
        await expect(holdOps(db, gift)).resolves.toHaveLength(1);

        await subscriptionEvent(db, gift, null, { at });
        await expect(holdOps(db, gift)).resolves.toHaveLength(2);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused" },
        });
      }));

    it("keeps a check from holding back the donor's change, and the other way round", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        await subscriptionEvent(db, gift, null);
        const check = await lastOp(db, gift, "check_collection");

        const amount = readText(
          outcomeOf(await changeAmount(gift, await revisionOf(db, gift))(db))
            .op_id,
        );

        await expect(claim(db, amount)).resolves.toMatchObject({
          outcome: "claimed",
        });
        await expect(claim(db, check)).resolves.toMatchObject({
          outcome: "blocked",
        });
      }));
  });

  describe("a change without an answer", () => {
    it("says that a shortened pause is being confirmed until the provider answers", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);
        const resumesOn = dayFrom(5);
        const op = await pauseOp(db, gift, { resumesOn });

        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused", confirming: true, resumes_on: resumesOn },
          next_date: gift.next,
        });
        await expect(staffView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused", confirming: true },
        });

        await answerHold(db, gift, op, null);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused", confirming: false, resumes_on: resumesOn },
          next_date: gift.next,
        });
      }));

    it("keeps showing the pause while Core ends it early by itself", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 2);

        const op = await pauseOp(db, gift, { resumesOn: dayFrom(9) });
        await answerHold(db, gift, op, HELD);
        await daysPass(db, gift, 3);
        await voided(db, gift, dayFrom(-1));
        await look(db, op);

        await expect(
          operation(db, await lastOp(db, gift, "resume_collection")),
        ).resolves.toMatchObject({ status: "queued" });
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused", confirming: false },
        });
      }));

    it("calls a skip uncertain while the pause set over it has no answer", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        await answerSkip(db, gift, await skipOp(db, gift));
        await expect(missionaryView(db, gift)).resolves.toMatchObject({
          skipped_next: gift.next,
        });

        const op = await pauseOp(db, gift);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "requested" },
          skip: { state: "confirmed" },
        });

        await answerHold(db, gift, op, LOST);
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "uncertain" },
          skip: { date: gift.next, state: "uncertain" },
          next_date: null,
        });
        await expect(staffView(db, gift)).resolves.toMatchObject({
          skip: { state: "uncertain" },
        });
        await expect(missionaryView(db, gift)).resolves.toMatchObject({
          skipped_next: null,
          next_date: null,
        });

        await subscriptionEvent(db, gift, seen(HELD));
        await expect(donorView(db, gift)).resolves.toMatchObject({
          pause: { state: "paused" },
          skip: null,
        });
      }));
  });

  describe("the records", () => {
    it("cannot be changed, removed or read outside the guard", () =>
      inTx(db, async () => {
        const { gift } = await pausedGift(db);

        for (const sql of [
          "UPDATE public.recurring_pause_events SET resumes_on=NULL WHERE cohort_id=$1",
          "DELETE FROM public.recurring_pause_events WHERE cohort_id=$1",
        ]) {
          await db.query("SAVEPOINT sealed");
          await expect(db.query(sql, [gift.cohort])).rejects.toMatchObject({
            code: "23514",
          });
          await db.query("ROLLBACK TO SAVEPOINT sealed");
        }

        const { rows } = await db.query(
          `SELECT r.role,
                  has_table_privilege(r.role,'public.recurring_pause_events','SELECT') AS reads,
                  has_table_privilege(r.role,'public.recurring_pause_events','UPDATE') AS updates,
                  has_function_privilege(r.role,'public.pause_recurring_gift(uuid,uuid,date,date,integer,text)','EXECUTE') AS pause,
                  has_function_privilege(r.role,'public.resume_recurring_gift(uuid,uuid,date,integer,text)','EXECUTE') AS resume
             FROM (VALUES ('anon'),('authenticated'),('service_role'),('tenant_guard')) AS r(role)`,
        );

        expect(rows).toEqual([
          {
            role: "anon",
            reads: false,
            updates: false,
            pause: false,
            resume: false,
          },
          {
            role: "authenticated",
            reads: false,
            updates: false,
            pause: true,
            resume: true,
          },
          {
            role: "service_role",
            reads: false,
            updates: false,
            pause: false,
            resume: false,
          },
          {
            role: "tenant_guard",
            reads: true,
            updates: false,
            pause: false,
            resume: false,
          },
        ]);
      }));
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

    const asPause =
      (gift: Gift, input: { revision: number; key?: string }) =>
      (client: Client) =>
        pause(client, gift, { startsOn: dayFrom(0), ...input });

    const asResume = (gift: Gift, revision: number) => (client: Client) =>
      resume(client, gift, { endsOn: dayFrom(0), revision });

    it("gives two tabs one pause and a double click one answer", async () => {
      const [tabs, double] = await committed(async () => [
        await giftDueIn(db, 10),
        await giftDueIn(db, 10),
      ]);

      const first = await race(
        asPause(tabs, { revision: 1 }),
        asPause(tabs, { revision: 1 }),
      );

      expect(first.waited).toBe(true);
      expect(first.won.ok).toBe(true);
      expect(first.followed).toMatchObject(CHANGED);

      const input = { revision: 1, key: randomUUID() };
      const second = await race(asPause(double, input), asPause(double, input));
      expect(outcomeOf(second.followed)).toEqual(outcomeOf(second.won));
    });

    async function unknownChangeAndStop() {
      return await committed(async () => {
        const gift = await giftDueIn(db, 10);

        const change = readText(
          outcomeOf(await changeAmount(gift, 1)(db)).op_id,
        );

        await claim(db, change);
        await report(db, change, 1, LOST);
        const stop = readText(outcomeOf(await cancel(gift, 2)(db)).op_id);
        await makeDue(db, change);

        return { change, stop };
      });
    }

    it("answers that an older unconfirmed change waits when the stop is claimed at the same time", async () => {
      const { change, stop } = await unknownChangeAndStop();

      const { won, waited, followed } = await race(
        (client) => claim(client, stop),
        (client) => claim(client, change),
      );

      expect(waited).toBe(true);
      expect(won).toMatchObject({ outcome: "claimed" });
      expect(followed).toMatchObject({ outcome: "blocked", op_id: change });
      await expect(
        rowsOf(
          db,
          `SELECT id, status, unknown_out AS unknown, next_at > now() + interval '4 minutes' AS later
             FROM public.recurring_provider_ops WHERE id=ANY($1::uuid[]) ORDER BY cohort_seq`,
          [[change, stop]],
        ),
      ).resolves.toEqual([
        { id: change, status: "retry_wait", unknown: true, later: true },
        { id: stop, status: "sending", unknown: false, later: false },
      ]);
    });

    it("answers that the stop waits when the older unconfirmed change is claimed at the same time", async () => {
      const { change, stop } = await unknownChangeAndStop();

      const { won, waited, followed } = await race(
        (client) => claim(client, change),
        (client) => claim(client, stop),
      );

      expect(waited).toBe(true);
      expect(won).toMatchObject({ outcome: "claimed" });
      expect(followed).toMatchObject({ outcome: "blocked", op_id: stop });
      await expect(operation(db, stop)).resolves.toMatchObject({
        status: "queued",
        attempts: 0,
      });
    });

    it("lets the first of a pause and a skip win", async () => {
      const [before, after] = await committed(async () => [
        await giftDueIn(db, 10),
        await giftDueIn(db, 10),
      ]);

      const paused = await race(asPause(before, { revision: 1 }), (client) =>
        skip(client, before),
      );

      expect(paused).toMatchObject({ waited: true, won: { ok: true } });
      expect(paused.followed).toMatchObject(CHANGED);

      const skipped = await race(
        (client) => skip(client, after),
        asPause(after, { revision: 1 }),
      );

      expect(skipped).toMatchObject({ waited: true, won: { ok: true } });
      expect(skipped.followed).toMatchObject(CHANGED);
    });

    it.each([
      ["an amount change", changeAmount],
      ["a stop", cancel],
    ])("lets the first of a resume and %s win", async (_name, change) => {
      const [before, after] = await committed(async () => [
        (await pausedGift(db)).gift,
        (await pausedGift(db)).gift,
      ]);

      const changed = await race(change(before, 2), asResume(before, 2));
      expect(changed).toMatchObject({ waited: true, won: { ok: true } });
      expect(changed.followed).toMatchObject(CHANGED);

      const resumed = await race(asResume(after, 2), change(after, 2));
      expect(resumed).toMatchObject({ waited: true, won: { ok: true } });
      expect(resumed.followed).toMatchObject(CHANGED);
    });

    it.each([
      ["an amount change", changeAmount],
      ["a stop", cancel],
    ])("lets the first of a pause and %s win", async (_name, change) => {
      const [before, after] = await committed(async () => [
        await giftDueIn(db, 10),
        await giftDueIn(db, 10),
      ]);

      const changed = await race(
        change(before, 1),
        asPause(before, { revision: 1 }),
      );

      expect(changed).toMatchObject({ waited: true, won: { ok: true } });
      expect(changed.followed).toMatchObject(CHANGED);

      const paused = await race(
        asPause(after, { revision: 1 }),
        change(after, 1),
      );

      expect(paused).toMatchObject({ waited: true, won: { ok: true } });
      expect(paused.followed).toMatchObject(CHANGED);
    });

    it("lets the first of a pause and a card change win", async () => {
      const gift = await committed(() => giftDueIn(db, 10));
      const setup = await committed(() => cardSetup(db, gift, 1));

      const result = await race(
        setCard(gift, setup, 1),
        asPause(gift, { revision: 1 }),
      );

      expect(result).toMatchObject({ waited: true, won: { ok: true } });
      expect(result.followed).toMatchObject(CHANGED);
    });

    it("counts the renewal's void once while the look runs", async () => {
      const { gift, op } = await committed(async () => {
        const made = await giftDueIn(db, 2);

        const id = await pauseOp(db, made, {
          resumesOn: requiredFixture(months(made, made.next, 2)[1]),
        });

        await answerHold(db, made, id, HELD);
        await daysPass(db, made, 2);
        await makeDue(db, id);

        return { gift: made, op: id };
      });

      const settle = await committed(() =>
        prepareInvoiceEvent(db, gift, "voided", invoiceFor(gift, dayFrom(0))),
      );

      const result = await race(settle, (client) => claim(client, op));

      expect(result.waited).toBe(true);
      await inTx(db, async () => {
        const ops = (await holdOps(db, gift)).filter(
          (row) => readRow(row).kind === "resume_collection",
        );

        expect(ops).toHaveLength(1);
      });
    });

    it("keeps one result when a late worker answers while the event settles it", async () => {
      const { gift, op, attempt } = await committed(async () => {
        const made = await giftDueIn(db, 10);
        const id = await pauseOp(db, made);
        const claimed = await claim(db, id);

        return {
          gift: made,
          op: id,
          attempt: readInteger(claimed.attempt),
        };
      });

      const event = await committed(() =>
        prepareSubscriptionEvent(db, gift, seen(HELD)),
      );

      const result = await race(event, (client) =>
        report(client, op, attempt, LOST),
      );

      expect(result.waited).toBe(true);
      await inTx(db, async () => {
        const state = readRow(await operation(db, op));
        expect(["linked", "retry_wait"]).toContain(state.status);
        await expect(tasksOf(db, gift)).resolves.toEqual([]);
      });
    });

    it("lets a stop and the look run into each other without a deadlock", async () => {
      const { gift, op } = await committed(async () => {
        const made = await giftDueIn(db, 2);
        const id = await pauseOp(db, made, { resumesOn: dayFrom(5) });
        await answerHold(db, made, id, HELD);
        await daysPass(db, made, 7);
        await makeDue(db, id);

        return { gift: made, op: id };
      });

      const result = await race((client) => claim(client, op), cancel(gift, 2));

      expect(result.waited).toBe(true);
      expect(result.followed.ok).toBe(true);
    });
  });
});
