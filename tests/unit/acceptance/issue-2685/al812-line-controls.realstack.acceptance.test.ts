import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { DonorCommitment } from "../../../../packages/api/src/donate/recurring-contract";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  inTx,
  outcomeOf,
  person,
  requiredFixture,
} from "../issue-2681/wp8a-rest1-harness";
import {
  claim,
  dates,
  dayFrom,
  donorPage,
  giftBilledDaysAgo,
  giftDay,
  invoiceEvent,
  invoiceFor,
  makeDue,
  member,
  monthAfter,
  operation,
  report,
  reviewTasks,
  rowsOf,
  skip,
  skippableGift,
} from "./al813-skip-harness";
import type { Gift } from "./al813-skip-harness";
import {
  addFeeLine,
  change,
  changed,
  epochs,
  fundOf,
  lastDatesPass,
  lineOf,
  opId,
  opsOf,
  pay,
  preview,
  send,
  terms,
} from "./al812-line-harness";
import type { LineAction } from "./al812-line-harness";

const CHANGED = { code: "40001", message: "Monthly gift changed" };
const UNKNOWN_GIFT = { code: "P0002" };

const refused = (message: string) => ({ message });

async function donorGift(db: Client, gift: Gift) {
  const [first] = DonorCommitment.array().parse(await donorPage(db, gift));

  if (!first || first.unverified) {
    throw new Error("The donor has no verified monthly gift.");
  }

  return first;
}

async function recorded(db: Client, gift: Gift) {
  return await rowsOf(
    db,
    `SELECT a.id, a.amount::int AS cents, a.fund_id, a.missionary_id
       FROM public.staged_gift_allocations AS a
      WHERE a.tenant_id=$1 ORDER BY a.line_number`,
    [gift.side.tenant],
  );
}

const succeeded = (gift: Gift, items: { id: string; item: string }[] = []) => ({
  result: "succeeded" as const,
  providerObjectId: gift.sub,
  status: "active",
  items: items.map(({ id, item }) => ({
    lineId: id,
    itemId: item,
    priceId: "price_New",
  })),
});

const providerRefused = {
  result: "refused" as const,
  errorCode: "renewal_date_changed",
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job must give this suite a database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-812 and AL-813: donor line controls", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  describe("who may change a monthly gift", () => {
    const actions: LineAction[] = [
      "destination",
      "last_date",
      "end",
      "next_date",
    ];

    it.each(actions)("%s is only for the donor of the gift", (action) =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const fund = await fundOf(db, gift.side);
        const date = action === "next_date" ? gift.next : gift.following;

        const stranger = await person(db, gift.side, {
          link: true,
          donor: true,
        });

        const other = await member(
          db,
          gift.side.tenant,
          stranger.user,
          "donor",
        );

        const input = { fund, date };

        for (const ask of [change, preview]) {
          await expect(
            ask(db, gift, action, { ...input, who: other }),
          ).resolves.toMatchObject(UNKNOWN_GIFT);
          await expect(
            ask(db, gift, action, { ...input, who: gift.missionary }),
          ).resolves.toMatchObject({ code: "42501" });
          await expect(
            ask(db, gift, action, {
              ...input,
              who: { ...gift.donor, tenant: gift.other.tenant },
            }),
          ).resolves.toMatchObject({ code: "42501" });
        }

        await rowsOf(
          db,
          "UPDATE public.recurring_groups SET needs_proof=true WHERE id=$1",
          [gift.group],
        );

        for (const ask of [change, preview]) {
          await expect(ask(db, gift, action, input)).resolves.toMatchObject(
            UNKNOWN_GIFT,
          );
        }

        await expect(opsOf(db, gift)).resolves.toEqual([]);
        await expect(terms(db, lineOf(gift, 0).id)).resolves.toHaveLength(1);
      }),
    );

    it("refuses a gift that changed since the donor saw it", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const date = gift.following;

        await expect(
          change(db, gift, "last_date", { date, revision: 2 }),
        ).resolves.toMatchObject(CHANGED);
        await expect(
          change(db, gift, "last_date", { date, seen: gift.following }),
        ).resolves.toMatchObject(CHANGED);
        await changed(db, gift, "last_date", { date });
        await expect(
          change(db, gift, "end", { revision: 1 }),
        ).resolves.toMatchObject(CHANGED);
      }));

    it("gives one answer to a repeated request, and refuses a reused key", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const key = randomUUID();
        const date = gift.following;
        const first = await changed(db, gift, "last_date", { date, key });

        await expect(
          changed(db, gift, "last_date", { date, key }),
        ).resolves.toMatchObject({
          outcome: first.outcome,
          revision: first.revision,
        });
        await expect(change(db, gift, "end", { key })).resolves.toMatchObject({
          code: "40001",
        });
        await expect(terms(db, lineOf(gift, 0).id)).resolves.toHaveLength(2);

        const [audit] = await rowsOf(
          db,
          `SELECT count(*)::integer AS rows, min(user_id::text) AS who FROM public.audit_logs
            WHERE tenant_id=$1 AND resource_id=$2 AND action='recurring_last_date_changed'`,
          [gift.side.tenant, gift.group],
        );

        expect(audit).toEqual({ rows: 1, who: gift.donor.user });
      }));

    it("does not change a gift that is being stopped", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { status: "stop_pending" });

        await expect(change(db, gift, "end")).resolves.toMatchObject(CHANGED);
        await expect(preview(db, gift, "end")).resolves.toMatchObject({
          code: "55000",
        });
      }));
  });

  describe("a new destination", () => {
    it("sends nothing, and only later gifts go there", () =>
      inTx(db, async () => {
        const { gift, current } = await giftBilledDaysAgo(db, 5);
        const fund = await fundOf(db, gift.side);
        const line = lineOf(gift, 0);
        const sibling = lineOf(gift, 1);
        await pay(db, gift, current);
        const before = await recorded(db, gift);

        await expect(
          changed(db, gift, "destination", { fund }),
        ).resolves.toMatchObject({
          outcome: "recorded",
          op_id: null,
          revision: 2,
          effective_date: gift.next,
        });

        await expect(opsOf(db, gift)).resolves.toEqual([]);
        await expect(recorded(db, gift)).resolves.toEqual(before);
        await expect(terms(db, line.id)).resolves.toMatchObject([
          { fund_id: gift.side.fund, cents: 4000 },
          { fund_id: fund, cents: 4000, effective: gift.next, last: null },
        ]);
        await expect(terms(db, sibling.id)).resolves.toHaveLength(1);

        await expect(pay(db, gift, gift.next)).resolves.toMatchObject({
          outcome: "applied",
        });
        const known = new Set(before.map((row) => row.id));
        const later = await recorded(db, gift);

        expect(later.filter((row) => !known.has(row.id))).toMatchObject([
          { cents: 4000, fund_id: fund },
          { cents: 3500, fund_id: null },
        ]);
      }));

    it("keeps an earlier unpaid gift for the earlier fund", () =>
      inTx(db, async () => {
        const { gift, current } = await giftBilledDaysAgo(db, 2);
        const fund = await fundOf(db, gift.side);

        await changed(db, gift, "destination", { fund });

        await pay(db, gift, current);

        await expect(recorded(db, gift)).resolves.toMatchObject([
          { cents: 4000, fund_id: gift.side.fund },
          { cents: 3500, fund_id: null },
        ]);
      }));

    it("moves to a missionary of the organization", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);

        const worker = await person(db, gift.side, {
          link: true,
          worker: true,
          partyName: "Paul Example",
        });

        const missionary = requiredFixture(worker.worker);

        await changed(db, gift, "destination", { missionary });
        await expect(terms(db, lineOf(gift, 0).id)).resolves.toMatchObject([
          {},
          { fund_id: null, missionary_id: missionary },
        ]);
      }));

    it("refuses a closed, hidden, unknown or foreign destination", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const closed = await fundOf(db, gift.side, { active: false });
        const hidden = await fundOf(db, gift.side, { visibility: "hidden" });
        const foreign = await fundOf(db, gift.other);
        const unavailable = refused("recurring_target_unavailable");

        for (const fund of [closed, hidden, foreign, randomUUID(), null]) {
          for (const ask of [preview, change]) {
            await expect(
              ask(db, gift, "destination", { fund }),
            ).resolves.toMatchObject(unavailable);
          }
        }

        await expect(
          change(db, gift, "destination", { fund: gift.side.fund }),
        ).resolves.toMatchObject(refused("recurring_target_unchanged"));
        await expect(
          change(db, gift, "destination", {
            line: randomUUID(),
            fund: gift.side.fund,
          }),
        ).resolves.toMatchObject({ code: "P0002", message: "Unknown line" });
      }));

    it("lists only open destinations of the same organization", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const open = await fundOf(db, gift.side, { name: "Clean Water" });
        await fundOf(db, gift.side, { name: "Clean Closed", active: false });
        await fundOf(db, gift.side, {
          name: "Clean Hidden",
          visibility: "hidden",
        });
        await fundOf(db, gift.other, { name: "Clean Foreign" });

        const answer = await asCaller(
          db,
          gift.donor,
          "SELECT public.list_recurring_destinations($1,$2,$3) AS r",
          [gift.side.tenant, gift.group, "clean"],
        );

        expect(answer.rows[0]?.r).toEqual([
          { fund_id: open, missionary_id: null, label: "Clean Water" },
        ]);
      }));

    it("names a restricted missionary only by the public alias", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);

        const worker = await person(db, gift.side, {
          link: true,
          worker: true,
          partyName: "Paul Example",
        });

        const missionary = requiredFixture(worker.worker);

        await db.query("RESET ROLE");
        await db.query(
          `UPDATE public.parties AS p
              SET security_level='restricted', security_level_source='manual', public_alias='Field partner'
             FROM public.missionaries AS m
            WHERE m.tenant_id=$1 AND m.id=$2 AND p.tenant_id=m.tenant_id AND p.id=m.party_id`,
          [gift.side.tenant, missionary],
        );

        const found = async (search: string) => {
          const answer = await asCaller(
            db,
            gift.donor,
            "SELECT public.list_recurring_destinations($1,$2,$3) AS r",
            [gift.side.tenant, gift.group, search],
          );

          return answer.rows[0]?.r;
        };

        await expect(found("paul")).resolves.toEqual([]);
        await expect(found("field")).resolves.toEqual([
          { fund_id: null, missionary_id: missionary, label: "Field partner" },
        ]);
        await expect(
          preview(db, gift, "destination", { missionary }),
        ).resolves.toMatchObject({
          rows: [{ r: { target_label: "Field partner" } }],
        });
      }));

    it("holds the old fund open until its last payment is settled", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const old = await fundOf(db, gift.side, { name: "Old Fund" });
        await changed(db, gift, "destination", { fund: old });
        await changed(db, gift, "destination", {
          fund: gift.side.fund,
          revision: 2,
        });

        await expect(
          rowsOf(db, "UPDATE public.funds SET is_active=false WHERE id=$1", [
            old,
          ]),
        ).rejects.toMatchObject({ code: "23514" });
      }));
  });

  describe("the last date of a line", () => {
    it("is included, leaves the sibling alone, and can be cleared", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const date = gift.next;

        const answer = await changed(db, gift, "last_date", { date });
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          final_date: null,
          next_date: gift.next,
          lines: [{ last_date: date }, { last_date: null }],
        });
        await expect(opsOf(db, gift)).resolves.toMatchObject([
          { id: opId(answer), request_kind: "end_lines", waits: true },
        ]);

        await expect(pay(db, gift, gift.next)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(dates(db, gift)).resolves.toEqual([
          { date: gift.next, status: "paid", cents: 7500 },
        ]);

        await changed(db, gift, "last_date", { date: null, revision: 2 });
        await expect(opsOf(db, gift)).resolves.toMatchObject([
          { status: "abandoned", last_error: "last_date_cleared" },
        ]);
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          lines: [{ last_date: null }, { last_date: null }],
        });
      }));

    it("does not record a charge for a line after its last date", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await changed(db, gift, "last_date", { date: gift.next });

        const sibling = [lineOf(gift, 1)];
        await expect(
          pay(db, gift, gift.following, sibling),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(recorded(db, gift)).resolves.toMatchObject([
          { cents: 3500, fund_id: null },
        ]);
      }));

    it("holds a charge that still has the ended line", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await changed(db, gift, "last_date", { date: gift.next });
        const answer = await pay(db, gift, gift.following);

        expect(answer).toHaveProperty("case_id");
        await expect(recorded(db, gift)).resolves.toEqual([]);
      }));

    it("refuses a date before the next gift, and the same date again", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);

        const yesterday = new Date(Date.parse(gift.next) - 86_400_000)
          .toISOString()
          .slice(0, 10);

        await expect(
          change(db, gift, "last_date", { date: yesterday }),
        ).resolves.toMatchObject(refused("recurring_last_date_invalid"));
        await expect(
          change(db, gift, "last_date", { date: null }),
        ).resolves.toMatchObject(refused("recurring_last_date_unchanged"));
      }));

    it("ends the schedule when every line has one, and then stops the gift", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const date = gift.following;
        await changed(db, gift, "last_date", { date });

        const second = await changed(db, gift, "last_date", {
          date,
          line: lineOf(gift, 1).id,
          revision: 2,
        });

        await expect(epochs(db, gift)).resolves.toMatchObject([
          { final: null },
          { final: date, effective: gift.next },
        ]);
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          final_date: date,
          next_date: gift.next,
        });

        await lastDatesPass(db, gift);
        await makeDue(db, opId(second));
        await expect(claim(db, opId(second))).resolves.toMatchObject({
          outcome: "gift_completed",
        });
        const ops = await opsOf(db, gift);
        expect(ops).toMatchObject([
          { status: "abandoned", last_error: "gift_completed" },
          { request_kind: "cancel_subscription", status: "queued" },
        ]);

        const stop = readText(requiredFixture(ops[1]).id);
        await send(db, stop, { ...succeeded(gift), status: "canceled" });

        const [group] = await rowsOf(
          db,
          "SELECT commitment_status, ended_reason FROM public.recurring_groups WHERE id=$1",
          [gift.group],
        );

        expect(group).toEqual({
          commitment_status: "cancelled",
          ended_reason: "donor_cancelled",
        });
      }));
  });

  describe("ending one line", () => {
    it("removes that line at the provider and keeps the other", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const [ended, kept] = [lineOf(gift, 0), lineOf(gift, 1)];

        await expect(
          preview(db, gift, "end").then(outcomeOf),
        ).resolves.toMatchObject({
          next_date: gift.next,
          rest_cents: 3500,
          last_date: dayFrom(0),
          revision: 1,
        });
        const op = opId(await changed(db, gift, "end"));
        const { claimed, reported } = await send(db, op, succeeded(gift));

        expect(claimed).toMatchObject({
          outcome: "claimed",
          request_kind: "end_lines",
          request: {
            sub_id: gift.sub,
            currency: "usd",
            remove: [{ line_id: ended.id, item_id: ended.item }],
            items: [],
          },
        });
        expect(reported).toMatchObject({ status: "linked" });
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          status: "active",
          next_date: gift.next,
          lines: [{ line_id: kept.id, amount_cents: 3500 }],
        });
        await expect(terms(db, kept.id)).resolves.toHaveLength(1);
        await expect(pay(db, gift, gift.next, [kept])).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(dates(db, gift)).resolves.toEqual([
          { date: gift.next, status: "paid", cents: 3500 },
        ]);
      }));

    it("lowers the processing fee with the rest of the gift", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const fee = await addFeeLine(db, gift, 255);
        const op = opId(await changed(db, gift, "end"));
        const lower = Math.round(((3500 + 30) * 10_000) / 9710) - 3500;
        const { claimed } = await send(db, op, succeeded(gift, [fee]));

        expect(claimed).toMatchObject({
          request: {
            items: [
              { line_id: fee.id, item_id: fee.item, amount_cents: lower },
            ],
          },
        });
        await expect(
          pay(db, gift, gift.next, [lineOf(gift, 1), { ...fee, cents: lower }]),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(dates(db, gift)).resolves.toMatchObject([
          { status: "paid", cents: 3500 + lower },
        ]);
      }));

    it("refuses the last line that goes on, so the donor stops the gift", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await changed(db, gift, "end");

        for (const ask of [preview, change]) {
          await expect(
            ask(db, gift, "end", { line: lineOf(gift, 1).id, revision: 2 }),
          ).resolves.toMatchObject(refused("recurring_last_line"));
        }

        await expect(
          change(db, gift, "end", { revision: 2 }),
        ).resolves.toMatchObject(refused("recurring_line_ending"));
      }));

    it("does not leave a rest that is too small to charge", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { cents: [4000, 40] });

        await expect(change(db, gift, "end")).resolves.toMatchObject(
          refused("recurring_rest_too_small"),
        );
      }));

    it("waits for the invoice of today before it removes the line", () =>
      inTx(db, async () => {
        const { gift, current } = await giftBilledDaysAgo(db, 0);
        const op = opId(await changed(db, gift, "end"));
        await makeDue(db, op);

        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "blocked",
        });
        await pay(db, gift, current);
        await makeDue(db, op);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "claimed",
        });
      }));

    it("asks again the next day, with one task for staff", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = opId(await changed(db, gift, "end"));
        const no = { result: "refused" as const, errorCode: "item_changed" };

        await expect(send(db, op, no)).resolves.toMatchObject({
          reported: { outcome: "postponed" },
        });
        await send(db, op, no);
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "queued",
          last_error: "item_changed",
        });
        await expect(reviewTasks(db, gift)).resolves.toMatchObject([
          { issue_type: "recurring_line_not_ended" },
        ]);
        await send(db, op, succeeded(gift));
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "linked",
        });
      }));

    it("repeats an unknown request exactly as it was sent", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = opId(await changed(db, gift, "end"));

        const unknown = {
          result: "unknown" as const,
          errorCode: "stripe_unreachable",
        };

        const { claimed } = await send(db, op, unknown);

        await expect(
          change(db, gift, "last_date", { date: null, revision: 2 }),
        ).resolves.toMatchObject({ code: "55000" });
        await makeDue(db, op);
        await expect(claim(db, op)).resolves.toMatchObject({
          idem_key: claimed.idem_key,
          request: claimed.request,
        });
      }));

    it("does not hold back a stop of the whole gift", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);

        const end = opId(
          await changed(db, gift, "last_date", { date: gift.following }),
        );

        const stop = opId(
          outcomeOf(
            await asCaller(
              db,
              gift.donor,
              "SELECT public.cancel_recurring($1,$2,$3,$4) AS r",
              [gift.side.tenant, gift.group, 2, randomUUID()],
            ),
          ),
        );

        await expect(claim(db, stop)).resolves.toMatchObject({
          outcome: "claimed",
        });
        await expect(operation(db, end)).resolves.toMatchObject({
          status: "abandoned",
        });
      }));
  });

  describe("the next date", () => {
    const moved = (gift: Gift, days: number) =>
      new Date(Date.parse(gift.next) + days * 86_400_000)
        .toISOString()
        .slice(0, 10);

    it.each([-3, 4])("moves the gift by %i days once it is confirmed", (days) =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const date = moved(gift, days);
        const day = Number(date.slice(8));

        await expect(
          preview(db, gift, "next_date", { date }).then(outcomeOf),
        ).resolves.toMatchObject({
          next_date: gift.next,
          next_dates: [
            date,
            monthAfter(date, day),
            monthAfter(monthAfter(date, day), day),
          ],
        });
        const op = opId(await changed(db, gift, "next_date", { date }));
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          next_date: gift.next,
          date_change: { date, state: "requested" },
          can_change_date: false,
          can_change_lines: false,
        });
        const { claimed } = await send(db, op, succeeded(gift));

        expect(claimed.request).toEqual({
          sub_id: gift.sub,
          giving_tz: "UTC",
          from_date: gift.next,
          to_date: date,
          confirm_only: false,
        });
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          next_date: date,
          anchor_day: day,
          date_change: null,
          can_change_date: true,
        });
        await expect(pay(db, gift, date)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(dates(db, gift)).resolves.toEqual([
          { date, status: "paid", cents: 7500 },
        ]);
      }),
    );

    it("is reviewed and requested as the first change of a new connection", async () => {
      const fresh = new Client({ connectionString: ADMIN_URL });
      await fresh.connect();

      try {
        await inTx(fresh, async () => {
          const gift = await skippableGift(fresh);
          const date = moved(gift, 2);

          await expect(
            preview(fresh, gift, "next_date", { date }),
          ).resolves.toMatchObject({ rows: [{ r: { line: null } }] });
          await expect(
            changed(fresh, gift, "next_date", { date }),
          ).resolves.toMatchObject({ outcome: "queued" });
        });
      } finally {
        await endClean(fresh);
      }
    });

    it("records no gift for the empty invoice that Stripe adds", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const date = moved(gift, 4);
        const op = opId(await changed(db, gift, "next_date", { date }));
        await send(db, op, succeeded(gift));

        const empty = {
          ...invoiceFor(
            gift,
            dayFrom(0),
            undefined,
            gift.lines.map((line) => ({ ...line, cents: 0 })),
          ),
          billing_reason: "subscription_update",
        };

        const answer = await invoiceEvent(db, gift, "paid", empty);
        expect(answer).not.toHaveProperty("case_id");
        await expect(dates(db, gift)).resolves.toEqual([]);
        await expect(reviewTasks(db, gift)).resolves.toEqual([]);
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          status: "active",
          next_date: date,
        });
      }));

    it("starts a waiting change with an earlier gift", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const fund = await fundOf(db, gift.side);
        const date = moved(gift, -3);
        await changed(db, gift, "destination", { fund });

        const op = opId(
          await changed(db, gift, "next_date", { date, revision: 2 }),
        );

        await send(db, op, succeeded(gift));
        await pay(db, gift, date);

        await expect(recorded(db, gift)).resolves.toMatchObject([
          { cents: 4000, fund_id: fund },
          { cents: 3500, fund_id: null },
        ]);
      }));

    it("keeps the old date when the provider refuses", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const date = moved(gift, 2);
        const op = opId(await changed(db, gift, "next_date", { date }));
        await send(db, op, providerRefused);

        await expect(epochs(db, gift)).resolves.toHaveLength(1);
        await expect(donorGift(db, gift)).resolves.toMatchObject({
          next_date: gift.next,
          date_change: { date, state: "failed" },
          can_change_date: true,
        });
      }));

    it("says so when the outcome is unknown, and blocks another change", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const date = moved(gift, 2);
        const op = opId(await changed(db, gift, "next_date", { date }));
        await makeDue(db, op);
        await claim(db, op);
        await report(db, op, 1, {
          result: "unknown",
          errorCode: "stripe_unreachable",
        });

        await expect(donorGift(db, gift)).resolves.toMatchObject({
          next_date: gift.next,
          date_change: { date, state: "uncertain" },
        });
        await expect(
          change(db, gift, "end", { revision: 2 }),
        ).resolves.toMatchObject({ code: "55000" });
      }));

    it("accepts dates from two days ahead until the gift after next", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const invalid = refused("recurring_next_date_invalid");

        for (const date of [dayFrom(1), gift.next, gift.following, null]) {
          await expect(
            change(db, gift, "next_date", { date }),
          ).resolves.toMatchObject(invalid);
        }

        await expect(
          preview(db, gift, "next_date", { date: dayFrom(2) }).then(outcomeOf),
        ).resolves.toMatchObject({ action: "next_date" });
      }));

    it("keeps to the month end when the new day is the 31st", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { anchorDay: 1 });
        const [year, month] = gift.next.split("-").map(Number);

        const end = giftDay(
          requiredFixture(year),
          requiredFixture(month) - 1,
          31,
        );

        const answer = outcomeOf(
          await preview(db, gift, "next_date", { date: end }),
        );

        const day = Number(end.slice(8));

        expect(answer.next_dates).toEqual([
          end,
          monthAfter(end, day),
          monthAfter(monthAfter(end, day), day),
        ]);
      }));

    it("refuses while a skip is set, or past the last date of a line", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await changed(db, gift, "last_date", { date: gift.next });
        await expect(
          change(db, gift, "next_date", {
            date: moved(gift, 1),
            revision: 2,
          }),
        ).resolves.toMatchObject(refused("recurring_date_after_last"));
        outcomeOf(await skip(db, gift, { revision: 2 }));
        await expect(
          change(db, gift, "next_date", {
            date: moved(gift, -1),
            revision: 3,
          }),
        ).resolves.toMatchObject({ code: "55000" });
      }));
  });
});
