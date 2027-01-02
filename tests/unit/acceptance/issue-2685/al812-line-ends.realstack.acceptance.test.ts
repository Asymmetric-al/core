import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  inTx,
  outcomeOf,
  requiredFixture,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Staff } from "../issue-2681/wp8a-rest1-harness";
import { blockedBy, pidOf } from "../issue-2681/wp8a-rest2a-harness";
import {
  claim,
  makeDue,
  operation,
  parkUnknown,
  report,
  reviewTasks,
  rowsOf,
  skippableGift,
} from "./al813-skip-harness";
import type { Gift } from "./al813-skip-harness";
import {
  addLine,
  changed,
  epochs,
  fundOf,
  lastDatesPass,
  lineOf,
  opId,
  opsOf,
  send,
  terms,
} from "./al812-line-harness";
import {
  UNKNOWN,
  changeAmount,
  changeCard,
  donorStops,
  readAttention,
} from "./monthly-requests-harness";

const NOT_ENDED = "recurring_line_not_ended";

const done = (gift: Gift) => ({
  result: "succeeded" as const,
  providerObjectId: gift.sub,
  status: "active",
  items: [],
});

const providerRefuses = {
  result: "refused" as const,
  errorCode: "item_changed",
};

const daysLater = (date: string, days: number) =>
  new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job must give this suite a database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-812: the end of a line is not lost", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  const setTenant = (gift: Gift, status: string) =>
    rowsOf(db, "UPDATE public.tenants SET status=$2 WHERE id=$1", [
      gift.side.tenant,
      status,
    ]);

  const restrict = (gift: Gift) =>
    rowsOf(
      db,
      "UPDATE public.payment_account_bindings SET status='restricted' WHERE id=$1",
      [gift.side.binding],
    );

  const limits: [string, (gift: Gift) => ReturnType<typeof rowsOf>][] = [
    ["the organization is suspended", (gift) => setTenant(gift, "suspended")],
    ["the payment account is restricted", restrict],
  ];

  const addTermsForTheOldDate = (gift: Gift) =>
    rowsOf(
      db,
      `INSERT INTO public.recurring_line_terms
         (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,by_kind)
       SELECT tenant_id,group_id,line_id,2,2,fund_id,missionary_id,is_fee_cover,amount_cents,$2,'donor'
         FROM public.recurring_line_terms WHERE line_id=$1`,
      [lineOf(gift, 0).id, gift.next],
    );

  const allowRollbackOfTheMigration = (op: string) =>
    rowsOf(db, "DELETE FROM public.recurring_provider_ops WHERE id=$1", [op]);

  async function endOne(gift: Gift, revision = 1) {
    const op = opId(await changed(db, gift, "end", { revision }));
    await makeDue(db, op);

    return op;
  }

  async function endEveryLine(gift: Gift) {
    const date = gift.following;
    await changed(db, gift, "last_date", { date });

    const op = opId(
      await changed(db, gift, "last_date", {
        date,
        line: lineOf(gift, 1).id,
        revision: 2,
      }),
    );

    await lastDatesPass(db, gift);
    await makeDue(db, op);

    return op;
  }

  async function stopSent(gift: Gift, op: string) {
    const first = await claim(db, op);
    const stop = requiredFixture((await opsOf(db, gift)).at(-1));

    const sent = await send(db, readText(stop.id), {
      ...done(gift),
      status: "canceled",
    });

    const [group] = await rowsOf(
      db,
      "SELECT commitment_status AS status FROM public.recurring_groups WHERE id=$1",
      [gift.group],
    );

    return { first, stop, sent, group };
  }

  const stopOf = (gift: Gift) => ({
    first: { outcome: "gift_completed" },
    stop: { request_kind: "cancel_subscription", status: "queued" },
    sent: {
      claimed: {
        outcome: "claimed",
        request_kind: "cancel_subscription",
        request: { sub_id: gift.sub },
      },
      reported: { status: "linked" },
    },
    group: { status: "cancelled" },
  });

  async function postponed(gift: Gift, op: string) {
    const claimed = await claim(db, op);
    const tasks = await reviewTasks(db, gift);

    return {
      claimed,
      op: await operation(db, op),
      tasks: tasks.filter((task) => task.issue_type === NOT_ENDED).length,
    };
  }

  const postponedFor = (reason: string) => ({
    claimed: { outcome: "postponed" },
    op: { status: "queued", last_error: reason },
    tasks: 1,
  });

  describe.each(limits)("while %s", (_, limit) => {
    it("stops a gift whose lines all passed their last date", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await endEveryLine(gift);
        await limit(gift);
        await expect(stopSent(gift, op)).resolves.toMatchObject(stopOf(gift));
      }));

    it("takes one ended line off the subscription", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await endOne(gift);
        await limit(gift);

        await expect(send(db, op, done(gift))).resolves.toMatchObject({
          claimed: { outcome: "claimed", request_kind: "end_lines" },
          reported: { status: "linked" },
        });
        await expect(reviewTasks(db, gift)).resolves.toEqual([]);
      }));

    it("tells staff when a change that cannot be sent holds the line", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await changeCard(db, gift);
        const op = await endOne(gift, 2);
        await limit(gift);
        await expect(postponed(gift, op)).resolves.toMatchObject(
          postponedFor("earlier_request_waiting"),
        );
      }));
  });

  it("tells staff when the payment account is not ready", () =>
    inTx(db, async () => {
      const gift = await skippableGift(db);
      const op = await endOne(gift);
      await rowsOf(
        db,
        "UPDATE public.payment_account_bindings SET status='pending' WHERE id=$1",
        [gift.side.binding],
      );
      await expect(postponed(gift, op)).resolves.toMatchObject(
        postponedFor("account_inactive"),
      );
    }));

  describe("after an earlier request that was never confirmed", () => {
    const park = async (gift: Gift, unknown: boolean, revision = 2) => {
      const card = await changeCard(db, gift, revision);
      await parkUnknown(db, card);
      await rowsOf(
        db,
        "UPDATE public.recurring_provider_ops SET unknown_out=$2 WHERE id=$1",
        [card, unknown],
      );

      return card;
    };

    it.each([true, false])(
      "stops a gift whose lines all ended (outcome unknown: %s)",
      (unknown) =>
        inTx(db, async () => {
          const gift = await skippableGift(db);
          const op = await endEveryLine(gift);
          const card = await park(gift, unknown, 3);
          await expect(stopSent(gift, op)).resolves.toMatchObject(stopOf(gift));
          await expect(operation(db, card)).resolves.toMatchObject({
            status: "parked",
          });
        }),
    );

    it.each([true, false])(
      "tells staff once about one ended line (outcome unknown: %s)",
      (unknown) =>
        inTx(db, async () => {
          const gift = await skippableGift(db);
          const op = await endOne(gift);
          const card = await park(gift, unknown);
          await expect(postponed(gift, op)).resolves.toMatchObject(
            postponedFor("earlier_request_unconfirmed"),
          );
          await makeDue(db, op);
          await expect(postponed(gift, op)).resolves.toMatchObject(
            postponedFor("earlier_request_unconfirmed"),
          );

          await rowsOf(
            db,
            "UPDATE public.recurring_provider_ops SET status='linked', unknown_out=false WHERE id=$1",
            [card],
          );
          await expect(send(db, op, done(gift))).resolves.toMatchObject({
            reported: { status: "linked" },
          });
        }),
    );

    it("waits without a task while that request is still being asked", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const card = await changeCard(db, gift);
        await send(db, card, UNKNOWN);
        await expect(operation(db, card)).resolves.toMatchObject({
          status: "retry_wait",
          unknown_out: true,
        });
        const op = await endOne(gift, 2);

        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "blocked",
        });
        await expect(reviewTasks(db, gift)).resolves.toEqual([]);

        await parkUnknown(db, card);
        await makeDue(db, op);
        await expect(postponed(gift, op)).resolves.toMatchObject(
          postponedFor("earlier_request_unconfirmed"),
        );
      }));

    it("waits for a line whose last date has not come, without a task", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);

        const op = opId(
          await changed(db, gift, "last_date", { date: gift.following }),
        );

        await park(gift, true);
        await makeDue(db, op);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "not_due",
        });
        await expect(reviewTasks(db, gift)).resolves.not.toContainEqual(
          expect.objectContaining({ issue_type: NOT_ENDED }),
        );
      }));

    it("stops a completed gift although the end of one line is unconfirmed", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await changed(db, gift, "last_date", {
          date: gift.following,
          line: lineOf(gift, 1).id,
        });
        const op = await endOne(gift, 2);
        await send(db, op, UNKNOWN);
        await lastDatesPass(db, gift);
        await makeDue(db, op);
        await expect(stopSent(gift, op)).resolves.toMatchObject(stopOf(gift));
      }));
  });

  describe("the follow-up for staff", () => {
    async function refusedEnd() {
      const gift = await skippableGift(db);
      const op = await endOne(gift);
      await send(db, op, providerRefuses);

      return { gift, op, who: await staff(db, gift.side, "finance") };
    }

    const states = async (gift: Gift) =>
      await rowsOf(
        db,
        `SELECT t.status AS task, t.completed_at IS NOT NULL AS completed, a.status AS item
           FROM public.mission_control_tasks AS t
           JOIN public.mission_control_attention_items AS a ON a.tenant_id=t.tenant_id AND a.task_id=t.id
          WHERE t.tenant_id=$1 AND t.issue_type=$2`,
        [gift.side.tenant, NOT_ENDED],
      );

    const closed = [{ task: "completed", completed: true, item: "resolved" }];

    it("is in Needs Attention with a label, and names no person", () =>
      inTx(db, async () => {
        const { gift, who } = await refusedEnd();

        await expect(readAttention(db, who)).resolves.toMatchObject([
          {
            issueType: NOT_ENDED,
            issueLabel: "Monthly gift part not ended",
            summary: `A donor ended part of a monthly gift, but it could not be taken off at the payment provider, so the donor may still be charged for it. Core asks again each day. Check the subscription with the payment provider, and any other follow-up about this gift. Commitment ${gift.group}.`,
            destination: "monthly_gifts",
            answers: ["dismissed"],
          },
        ]);
      }));

    it("is only for staff who can correct a gift", () =>
      inTx(db, async () => {
        const { gift } = await refusedEnd();

        const crmRows = async (reader: Staff) => {
          const answer = await asCaller(
            db,
            reader,
            "SELECT issue_type FROM public.crm_task_rows($1,NULL)",
            [reader.tenant],
          );

          expect(answer.ok, answer.message).toBe(true);

          return answer.rows;
        };

        const development = await staff(db, gift.side, "development");
        await expect(readAttention(db, development)).resolves.toEqual([]);
        await expect(crmRows(development)).resolves.toEqual([]);
        await expect(
          crmRows(await staff(db, gift.side, "admin")),
        ).resolves.toEqual([{ issue_type: NOT_ENDED }]);
      }));

    it("can be dismissed by staff", () =>
      inTx(db, async () => {
        const { gift, who } = await refusedEnd();
        const item = requiredFixture((await readAttention(db, who))[0]);

        expect(
          outcomeOf(
            await asCaller(
              db,
              who,
              "SELECT public.close_monthly_follow_up($1,$2,$3,$4,$5) AS r",
              [
                who.tenant,
                item.id,
                item.lastSeenAt,
                "dismissed",
                "Asked Stripe",
              ],
            ),
          ),
        ).toMatchObject({ outcome: "dismissed" });
        await expect(states(gift)).resolves.toEqual([
          { task: "dismissed", completed: false, item: "dismissed" },
        ]);
      }));

    it("closes when the line is taken off", () =>
      inTx(db, async () => {
        const { gift, op, who } = await refusedEnd();
        await expect(states(gift)).resolves.toEqual([
          { task: "open", completed: false, item: "open" },
        ]);
        await send(db, op, done(gift));
        await expect(states(gift)).resolves.toEqual(closed);
        await expect(readAttention(db, who)).resolves.toEqual([]);
      }));

    it("closes when the last date is cleared", () =>
      inTx(db, async () => {
        const { gift } = await refusedEnd();
        await changed(db, gift, "last_date", { date: null, revision: 2 });
        await expect(states(gift)).resolves.toEqual(closed);
      }));

    it("closes when the last date moves to a later gift", () =>
      inTx(db, async () => {
        const { gift, op, who } = await refusedEnd();
        await changed(db, gift, "last_date", {
          date: gift.following,
          revision: 2,
        });

        await expect(states(gift)).resolves.toEqual(closed);
        await expect(readAttention(db, who)).resolves.toEqual([]);
        await expect(opsOf(db, gift)).resolves.toMatchObject([
          { id: op, status: "queued", last_error: null, waits: true },
        ]);
      }));

    it("stays while another line is overdue", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const fund = await fundOf(db, gift.side);
        const third = await addLine(db, gift, 2000, fund);
        await changed(db, gift, "end", { line: third.id });
        const op = await endOne(gift, 2);
        await send(db, op, providerRefuses);
        await changed(db, gift, "last_date", {
          date: gift.following,
          revision: 3,
        });

        await expect(states(gift)).resolves.toEqual([
          { task: "open", completed: false, item: "open" },
        ]);
      }));

    it("stays while the outcome is unknown", () =>
      inTx(db, async () => {
        const { gift, op } = await refusedEnd();
        await rowsOf(
          db,
          "UPDATE public.recurring_provider_ops SET unknown_out=true WHERE id=$1",
          [op],
        );
        await rowsOf(
          db,
          `INSERT INTO public.recurring_line_terms
             (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,last_date,by_kind)
           SELECT tenant_id,group_id,line_id,9,9,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,$2,'donor'
             FROM public.recurring_line_terms WHERE line_id=$1 AND version_num=1`,
          [lineOf(gift, 0).id, gift.following],
        );
        await rowsOf(db, "SELECT private.schedule_recurring_line_end($1,$2)", [
          gift.side.tenant,
          gift.cohort,
        ]);

        await expect(states(gift)).resolves.toEqual([
          { task: "open", completed: false, item: "open" },
        ]);
      }));

    it("closes when the donor stops the whole gift", () =>
      inTx(db, async () => {
        const { gift } = await refusedEnd();
        await donorStops(db, gift, 2);
        await expect(states(gift)).resolves.toEqual(closed);
      }));
  });

  describe("the next date", () => {
    it("is recorded when it took effect and was read only later", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const date = daysLater(gift.next, -3);
        const op = opId(await changed(db, gift, "next_date", { date }));
        await send(db, op, UNKNOWN);
        await rowsOf(
          db,
          `UPDATE public.recurring_provider_ops
              SET req_params=jsonb_set(req_params,'{change,date}',to_jsonb((now() at time zone 'UTC')::date::text))
            WHERE id=$1`,
          [op],
        );

        const { claimed, reported } = await send(db, op, done(gift));
        expect(claimed).toMatchObject({ request: { confirm_only: true } });
        expect(reported).toMatchObject({ status: "linked" });
        await expect(epochs(db, gift)).resolves.toHaveLength(2);
      }));

    it("takes the gift before the cohort, as every command does", async () => {
      const other = new Client({ connectionString: ADMIN_URL });
      await other.connect();
      await db.query("BEGIN");

      const gift = await skippableGift(db);
      const date = daysLater(gift.next, -3);
      const op = opId(await changed(db, gift, "next_date", { date }));
      await addTermsForTheOldDate(gift);
      await makeDue(db, op);
      await expect(claim(db, op)).resolves.toMatchObject({
        outcome: "claimed",
      });
      await db.query("COMMIT");

      try {
        const reporter = await pidOf(other);
        await db.query("BEGIN");
        await db.query(
          "SELECT id FROM public.recurring_groups WHERE id=$1 FOR UPDATE",
          [gift.group],
        );
        await other.query("BEGIN");

        const pending = Promise.allSettled([
          report(other, op, 1, done(gift)).then(async (reported) => ({
            reported,
            versions: await terms(other, lineOf(gift, 0).id),
          })),
        ]);

        await expect(blockedBy(db, reporter)).resolves.toBe(true);

        const donorCommand = await db
          .query(
            "SELECT id FROM public.recurring_cohorts WHERE id=$1 FOR UPDATE",
            [gift.cohort],
          )
          .then((locked) => locked.rowCount)
          .catch(String);

        await db.query("ROLLBACK");
        const [answered] = await pending;
        expect(donorCommand).toBe(1);
        expect(answered).toMatchObject({
          status: "fulfilled",
          value: { reported: { status: "linked" } },
        });
        expect(answered).toHaveProperty("value.versions.length", 3);
      } finally {
        await db.query("ROLLBACK");
        await other.query("ROLLBACK");
        await other.end();
        await allowRollbackOfTheMigration(op);
      }
    });
  });

  it("holds back an amount change as before", () =>
    inTx(db, async () => {
      const gift = await skippableGift(db);
      const card = await changeCard(db, gift);
      const amount = await changeAmount(db, gift, 0, 2);
      await parkUnknown(db, card);
      await expect(claim(db, amount)).resolves.toMatchObject({
        outcome: "blocked",
      });
      await expect(operation(db, amount)).resolves.toMatchObject({
        status: "queued",
      });
      expect(readRow(await operation(db, card)).status).toBe("parked");
    }));
});
