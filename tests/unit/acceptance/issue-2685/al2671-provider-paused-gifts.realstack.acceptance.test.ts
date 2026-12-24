import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  inTx,
  outcomeOf,
  requiredFixture,
} from "../issue-2681/wp8a-rest1-harness";
import {
  answerSkip,
  dayFrom,
  invoiceEvent,
  invoiceFor,
  monthAfter,
  operation,
  rowsOf,
  skipOp,
} from "./al813-skip-harness";
import type { Gift } from "./al813-skip-harness";
import {
  HELD,
  answerHold,
  behindAGift,
  donorView,
  giftDueIn,
  lastOp,
  missionaryView,
  pauseOp,
  resumeOp,
  revisionOf,
  shown,
  staffView,
  subscriptionEvent,
} from "./al813-pause-harness";

const LOST = { result: "unknown", errorCode: "stripe_unconfirmed" } as const;

const NOBODY = { giver_count: 0, monthly: [] };

const seconds = (date: string) => Date.parse(`${date}T12:00:00Z`) / 1000;

async function homeTotals(db: Client, gift: Gift) {
  return outcomeOf(
    await asCaller(
      db,
      gift.missionary,
      "SELECT public.missionary_monthly_support(NULL::uuid[]) AS r",
      [],
    ),
  );
}

async function giftWithHistory(db: Client) {
  const gift = await giftDueIn(db, 10);
  await rowsOf(
    db,
    `UPDATE public.donors
        SET giving_preferences='{"defaultAnonymousToRecipient": false}',
            ministry_assignment_id=(SELECT missionary_id FROM public.recurring_lines WHERE id=$2)
      WHERE id=$1`,
    [gift.donorId, requiredFixture(gift.lines[1]).id],
  );
  await invoiceEvent(db, gift, "paid", invoiceFor(gift, dayFrom(-20)));

  return gift;
}

function firstGiftFrom(gift: Gift, from: string) {
  let date = gift.next;

  while (date < from) {
    date = monthAfter(date, Number(gift.next.slice(8)));
  }

  return date;
}

async function skipHeldAtProvider(db: Client, gift: Gift) {
  const until = seconds(gift.next) + 14 * 86_400;
  await answerSkip(
    db,
    gift,
    await skipOp(db, gift),
    shown(gift, { behavior: "void", resumesAt: until }),
  );
  await subscriptionEvent(
    db,
    gift,
    { behavior: "void", resumes_at: until },
    { at: later() },
  );
}

async function earlierPausedSubscription(db: Client, gift: Gift) {
  await rowsOf(
    db,
    `INSERT INTO public.recurring_execution_legs
       (tenant_id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,sub_id,p_status,is_current)
     SELECT tenant_id,cohort_id,leg_index+1,binding_epoch,provider_account_id,livemode,sub_id||'Earlier','paused',false
       FROM public.recurring_execution_legs WHERE cohort_id=$1 AND is_current`,
    [gift.cohort],
  );
}

async function views(db: Client, gift: Gift) {
  return {
    list: await staffView(db, gift),
    opened: await behindAGift(db, gift),
    donor: await donorView(db, gift),
    partner: await missionaryView(db, gift),
    home: await homeTotals(db, gift),
  };
}

const collecting = (gift: Gift) => ({
  list: { status: "active", next_date: gift.next, pause: null },
  opened: { status: "active", next_date: gift.next },
  donor: { status: "active", next_date: gift.next, pause: null },
  partner: {
    status: "active",
    next_date: gift.next,
    pause: null,
    uncollected: false,
  },
  home: {
    current: { giver_count: 1 },
    paused: NOBODY,
    uncollected: NOBODY,
    named_donor_ids: [gift.donorId],
  },
});

const PAUSED_THERE = { state: "changed", provider_paused: true };

const pausedThere = {
  list: { next_date: null, pause: PAUSED_THERE },
  opened: { status: "paused", next_date: null },
  donor: {
    next_date: null,
    pause: PAUSED_THERE,
    can_skip: false,
    can_pause: false,
    can_resume: false,
    can_request_stop: true,
  },
  partner: { next_date: null, pause: null, uncollected: true },
  home: {
    current: NOBODY,
    paused: NOBODY,
    uncollected: { giver_count: 1 },
    named_donor_ids: [],
  },
};

const later = () => Math.floor(Date.now() / 1000) + 400;

const VOID = { behavior: "void", resumes_at: null };

type PausedAtProvider = {
  name: string;
  pauseCollection: () => JsonObject | null;
  status?: string;
};

const pausedAtProvider: PausedAtProvider[] = [
  {
    name: "the subscription is paused",
    pauseCollection: () => null,
    status: "paused",
  },
  {
    name: "collection is paused with no end",
    pauseCollection: () => VOID,
  },
  {
    name: "collection is paused until a later date",
    pauseCollection: () => ({
      behavior: "keep_as_draft",
      resumes_at: seconds(dayFrom(45)),
    }),
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "monthly gifts the payment provider does not collect (real stack)",
  { timeout: 180_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await endClean(db);
    });

    describe.each(pausedAtProvider)(
      "while $name at the provider",
      ({ pauseCollection, status }) => {
        it("no reader shows a next date, and each says that it is paused", () =>
          inTx(db, async () => {
            const gift = await giftWithHistory(db);
            await expect(views(db, gift)).resolves.toMatchObject(
              collecting(gift),
            );

            await subscriptionEvent(db, gift, pauseCollection(), { status });

            await expect(views(db, gift)).resolves.toMatchObject(pausedThere);
          }));

        it("every reader shows the next date again once the provider collects", () =>
          inTx(db, async () => {
            const gift = await giftWithHistory(db);
            await subscriptionEvent(db, gift, pauseCollection(), { status });
            await subscriptionEvent(db, gift, null, { at: later() });

            await expect(views(db, gift)).resolves.toMatchObject(
              collecting(gift),
            );
          }));

        it("a gift with a failed payment keeps its status and has no next date", () =>
          inTx(db, async () => {
            const gift = await giftWithHistory(db);
            await subscriptionEvent(db, gift, null, { status: "past_due" });
            await subscriptionEvent(db, gift, pauseCollection(), {
              status: status ?? "past_due",
              at: later(),
            });

            const dateless = { status: "past_due", next_date: null };
            await expect(views(db, gift)).resolves.toMatchObject({
              list: { ...dateless, pause: PAUSED_THERE },
              opened: dateless,
              donor: { ...dateless, pause: PAUSED_THERE },
              partner: { ...dateless, uncollected: true },
              home: { current: NOBODY, uncollected: { giver_count: 1 } },
            });
          }));

        it("the donor can still stop it", () =>
          inTx(db, async () => {
            const gift = await giftWithHistory(db);
            await subscriptionEvent(db, gift, pauseCollection(), { status });

            const stopped = await asCaller(
              db,
              gift.donor,
              "SELECT public.cancel_recurring($1,$2,$3,$4) AS r",
              [
                gift.side.tenant,
                gift.group,
                await revisionOf(db, gift),
                randomUUID(),
              ],
            );

            expect(outcomeOf(stopped)).toMatchObject({ outcome: "queued" });
          }));

        it("a partner who may not be named is not described, and has no next date", () =>
          inTx(db, async () => {
            const gift = await giftWithHistory(db);
            await rowsOf(
              db,
              "UPDATE public.recurring_groups SET is_anonymous=true WHERE id=$1",
              [gift.group],
            );
            await subscriptionEvent(db, gift, pauseCollection(), { status });

            const line = await missionaryView(db, gift);
            expect(line).toMatchObject({
              donor_id: null,
              next_date: null,
              pause: null,
            });
            expect(line).not.toHaveProperty("uncollected");
            await expect(homeTotals(db, gift)).resolves.toMatchObject({
              current: NOBODY,
              uncollected: { giver_count: 1, monthly: null },
            });
          }));
      },
    );

    it("a gift paused here is not active again until its resume is confirmed", () =>
      inTx(db, async () => {
        const gift = await giftWithHistory(db);
        await answerHold(db, gift, await pauseOp(db, gift), HELD);
        const op = await resumeOp(db, gift);

        await expect(views(db, gift)).resolves.toMatchObject({
          list: { pause: { state: "resume_requested" } },
          opened: { status: "paused", next_date: gift.next },
          donor: { pause: { state: "resume_requested" } },
          partner: { next_date: null, pause: null, uncollected: false },
          home: { current: { giver_count: 1 }, uncollected: NOBODY },
        });

        await answerHold(db, gift, op, null);
        await expect(views(db, gift)).resolves.toMatchObject(collecting(gift));
      }));

    it("shows no date and no certainty while a resume is not confirmed", () =>
      inTx(db, async () => {
        const gift = await giftWithHistory(db);
        await answerHold(db, gift, await pauseOp(db, gift), HELD);
        const op = await resumeOp(db, gift);
        await answerHold(db, gift, op, LOST);
        await expect(operation(db, op)).resolves.toMatchObject({
          unknown_out: true,
        });

        await expect(views(db, gift)).resolves.toMatchObject({
          list: { next_date: null, pause: { state: "resume_uncertain" } },
          opened: { status: "unconfirmed", next_date: null },
          donor: { next_date: null, pause: { state: "resume_uncertain" } },
          partner: { next_date: null, pause: null, uncollected: false },
          home: { current: { giver_count: 1 }, uncollected: NOBODY },
        });
      }));

    it("shows no date and no certainty while a pause is not confirmed, and tells the partner nothing of the request", () =>
      inTx(db, async () => {
        const gift = await giftWithHistory(db);
        const op = await pauseOp(db, gift);
        await answerHold(db, gift, op, LOST);

        const { list, opened, donor, partner, home } = await views(db, gift);

        const uncertain = {
          next_date: null,
          pause: { state: "uncertain", first_date: gift.next },
        };

        expect(list).toMatchObject(uncertain);
        expect(donor).toMatchObject({ ...uncertain, following_date: null });
        expect(opened).toMatchObject({
          status: "unconfirmed",
          next_date: null,
        });
        expect(partner).toEqual({
          donor_id: gift.donorId,
          amount_cents: 3500,
          currency: "usd",
          status: "active",
          next_date: null,
          skipped_next: null,
          pause: null,
          skipped_dates: [],
          invoice_status: "paid",
          uncollected: false,
        });
        expect(home).toMatchObject({
          current: { giver_count: 1 },
          paused: NOBODY,
          uncollected: NOBODY,
        });
      }));

    it.each([
      { name: "was lifted", ended: false, earlier: false },
      { name: "has ended", ended: true, earlier: false },
      {
        name: "was lifted, with an earlier subscription still paused,",
        ended: false,
        earlier: true,
      },
    ])(
      "does not call a gift paused after its pause $name at the provider",
      ({ ended, earlier }) =>
        inTx(db, async () => {
          const gift = await giftWithHistory(db);
          await answerHold(db, gift, await pauseOp(db, gift), HELD);
          const over = Math.floor(Date.now() / 1000) - 3600;
          await subscriptionEvent(
            db,
            gift,
            ended ? { behavior: "void", resumes_at: over } : null,
            { at: later() },
          );
          const check = await lastOp(db, gift, "check_collection");
          await answerHold(
            db,
            gift,
            check,
            shown(gift, ended ? { behavior: "void", resumesAt: over } : null),
          );

          if (earlier) {
            await earlierPausedSubscription(db, gift);
          }

          const changed = { state: "changed", provider_paused: false };
          await expect(views(db, gift)).resolves.toMatchObject({
            list: { next_date: null, pause: changed },
            opened: { status: "unconfirmed", next_date: null },
            donor: { next_date: null, pause: changed },
            partner: { next_date: null, pause: null, uncollected: false },
            home: { current: { giver_count: 1 }, uncollected: NOBODY },
          });
        }),
    );

    it.each([{ earlier: false }, { earlier: true }])(
      "does not call a gift paused while the donor's skip holds one date (an earlier subscription is paused: $earlier)",
      ({ earlier }) =>
        inTx(db, async () => {
          const gift = await giftWithHistory(db);
          await skipHeldAtProvider(db, gift);

          if (earlier) {
            await earlierPausedSubscription(db, gift);
          }

          await expect(views(db, gift)).resolves.toMatchObject({
            list: { next_date: gift.following, pause: null },
            opened: { status: "active", next_date: gift.following },
            donor: { next_date: gift.following, pause: null },
            partner: {
              next_date: gift.following,
              pause: null,
              uncollected: false,
            },
            home: { current: { giver_count: 1 }, uncollected: NOBODY },
          });
        }),
    );

    describe.each([
      { name: "has no end", days: null },
      { name: "ends in 45 days", days: 45 },
      { name: "ends in 75 days", days: 75 },
    ])("while the donor's own pause $name", ({ days }) => {
      async function pausedByDonor() {
        const gift = await giftWithHistory(db);
        const resumesOn = days === null ? null : dayFrom(days);
        await answerHold(
          db,
          gift,
          await pauseOp(db, gift, { resumesOn }),
          HELD,
        );

        return { gift, resumesOn };
      }

      it("shows it as theirs while the provider holds the collection", () =>
        inTx(db, async () => {
          const { gift, resumesOn } = await pausedByDonor();
          await subscriptionEvent(db, gift, VOID, { at: later() });

          const after =
            resumesOn === null ? null : firstGiftFrom(gift, resumesOn);

          const theirs = {
            next_date: after,
            pause: { state: "paused", resumes_on: resumesOn },
          };

          await expect(views(db, gift)).resolves.toMatchObject({
            list: theirs,
            opened: { status: "paused", next_date: after },
            donor: theirs,
            partner: {
              next_date: after,
              pause: { resumes_on: resumesOn, indefinite: resumesOn === null },
              uncollected: false,
            },
            home: {
              current: NOBODY,
              paused: { giver_count: 1 },
              uncollected: NOBODY,
            },
          });
        }));

      it.each([
        { name: "with its collection held", pauseCollection: VOID },
        { name: "with nothing held", pauseCollection: null },
      ])(
        "no reader shows a next date once the subscription itself is paused, $name",
        ({ pauseCollection }) =>
          inTx(db, async () => {
            const { gift } = await pausedByDonor();
            const before = await views(db, gift);

            await subscriptionEvent(db, gift, pauseCollection, {
              status: "paused",
              at: later(),
            });
            await expect(views(db, gift)).resolves.toMatchObject(pausedThere);

            await subscriptionEvent(db, gift, VOID, { at: later() + 60 });
            await expect(views(db, gift)).resolves.toEqual(before);
          }),
      );
    });
  },
);
