import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  StaffCommitment,
  VerifiedDonorCommitment,
} from "../../../../packages/api/src/donate/recurring-contract";
import { readInteger } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  endClean,
  inTx,
  outcomeOf,
  requiredFixture,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import {
  claim,
  dayFrom,
  donorPage,
  giftBilledDaysAgo,
  invoiceEvent,
  invoiceFor,
  makeDue,
  operation,
  parkUnknown,
  report,
  rowsOf,
  skippableGift,
} from "./al813-skip-harness";
import type { Gift, GiftOptions } from "./al813-skip-harness";
import {
  addFeeLine,
  addLine,
  change,
  changed,
  epochs,
  fundOf,
  lineOf,
  opId,
  pay,
  preview,
  send,
  terms,
} from "./al812-line-harness";
import { UNKNOWN } from "./monthly-requests-harness";

const TOO_SMALL = { message: "recurring_rest_too_small" };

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

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job must give this suite a database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-812: money around a changed line", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  const endLine = async (gift: Gift) => opId(await changed(db, gift, "end"));

  describe("closing the fund of an ended line", () => {
    const HELD = { ok: false, code: "23514" };

    async function close(gift: Gift) {
      await role(db, null);

      return await attempt(
        db,
        "UPDATE public.funds SET is_active=false WHERE id=$1",
        [gift.side.fund],
      );
    }

    async function confirmedEnd(gift: Gift) {
      const op = await endLine(gift);
      await expect(send(db, op, done(gift))).resolves.toMatchObject({
        reported: { status: "linked" },
      });
    }

    it("does not wait for the rest of the gift to stop", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await confirmedEnd(gift);
        await expect(close(gift)).resolves.toMatchObject({ ok: true });
      }));

    it("waits until the provider confirms the end", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await endLine(gift);
        await expect(close(gift)).resolves.toMatchObject(HELD);
        await send(db, op, UNKNOWN);
        await expect(close(gift)).resolves.toMatchObject(HELD);
        await send(db, op, done(gift));
        await expect(close(gift)).resolves.toMatchObject({ ok: true });
      }));

    it.each(["finalized", "payment_failed"] as const)(
      "waits for its own unpaid invoice (%s)",
      (type) =>
        inTx(db, async () => {
          const { gift, current } = await giftBilledDaysAgo(db, 0);
          const invoice = invoiceFor(gift, current);
          await invoiceEvent(db, gift, type, invoice);
          await confirmedEnd(gift);
          await expect(close(gift)).resolves.toMatchObject(HELD);
          await invoiceEvent(db, gift, "paid", invoice);
          await expect(close(gift)).resolves.toMatchObject({ ok: true });
        }),
    );

    it("does not wait for an unpaid invoice of the other line", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await confirmedEnd(gift);
        await invoiceEvent(
          db,
          gift,
          "payment_failed",
          invoiceFor(gift, gift.next, undefined, [lineOf(gift, 1)]),
        );
        await expect(close(gift)).resolves.toMatchObject({ ok: true });
      }));

    it("waits for an unpaid invoice that still charges the ended line", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await confirmedEnd(gift);
        await invoiceEvent(db, gift, "finalized", invoiceFor(gift, gift.next));
        await expect(close(gift)).resolves.toMatchObject(HELD);
      }));

    it("waits for money that staff still have to allocate", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await confirmedEnd(gift);
        await expect(pay(db, gift, gift.next)).resolves.toHaveProperty(
          "case_id",
        );
        await expect(close(gift)).resolves.toMatchObject(HELD);
      }));
  });

  describe("the rest after each last date", () => {
    async function threeLines(cents: [number, number, number]) {
      const gift = await skippableGift(db, { cents: [cents[0], cents[1]] });
      const fund = await fundOf(db, gift.side);
      await addLine(db, gift, cents[2], fund);

      return gift;
    }

    const laterEnd = (gift: Gift) =>
      changed(db, gift, "last_date", { date: gift.following });

    it.each(["last_date", "end"] as const)(
      "is enough after a later date of another line too (%s)",
      (action) =>
        inTx(db, async () => {
          const gift = await threeLines([25, 25, 25]);
          await laterEnd(gift);
          const line = lineOf(gift, 1).id;
          const date = action === "end" ? null : gift.next;

          for (const ask of [preview, change]) {
            await expect(
              ask(db, gift, action, { line, date, revision: 2 }),
            ).resolves.toMatchObject(TOO_SMALL);
          }

          await expect(terms(db, line)).resolves.toHaveLength(1);
        }),
    );

    it("may be exactly the smallest charge after the last of them", () =>
      inTx(db, async () => {
        const gift = await threeLines([25, 25, 50]);
        await laterEnd(gift);
        await expect(
          changed(db, gift, "last_date", {
            line: lineOf(gift, 1).id,
            date: gift.next,
            revision: 2,
          }),
        ).resolves.toMatchObject({ outcome: "recorded" });
      }));

    it("may be nothing when every line has ended", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { cents: [25, 50] });
        await laterEnd(gift);
        await expect(
          changed(db, gift, "last_date", {
            line: lineOf(gift, 1).id,
            date: gift.following,
            revision: 2,
          }),
        ).resolves.toMatchObject({ outcome: "recorded" });
      }));

    it("counts the processing fee of that rest", () =>
      inTx(db, async () => {
        const gift = await threeLines([25, 25, 25]);
        await addFeeLine(db, gift, 33);
        await laterEnd(gift);
        await expect(
          changed(db, gift, "last_date", {
            line: lineOf(gift, 1).id,
            date: gift.next,
            revision: 2,
          }),
        ).resolves.toMatchObject({ outcome: "recorded" });
      }));

    it("is enough after the other last date when one is cleared", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { cents: [25, 50] });
        await changed(db, gift, "last_date", { date: gift.next });
        await changed(db, gift, "last_date", {
          line: lineOf(gift, 1).id,
          date: gift.following,
          revision: 2,
        });

        for (const ask of [preview, change]) {
          await expect(
            ask(db, gift, "last_date", { date: null, revision: 3 }),
          ).resolves.toMatchObject(TOO_SMALL);
        }

        await expect(
          changed(db, gift, "last_date", {
            line: lineOf(gift, 1).id,
            date: null,
            revision: 3,
          }),
        ).resolves.toMatchObject({ outcome: "recorded" });
        await expect(
          changed(db, gift, "last_date", { date: null, revision: 4 }),
        ).resolves.toMatchObject({ outcome: "recorded" });
      }));

    it("counts the processing fee when a last date is cleared", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { cents: [25, 50] });
        await addFeeLine(db, gift, 33);
        await changed(db, gift, "last_date", { date: gift.next });
        await changed(db, gift, "last_date", {
          line: lineOf(gift, 1).id,
          date: gift.following,
          revision: 2,
        });
        await expect(
          changed(db, gift, "last_date", { date: null, revision: 3 }),
        ).resolves.toMatchObject({ outcome: "recorded" });
      }));
  });

  describe("a new amount with last dates still to come", () => {
    async function amount(
      gift: Gift,
      line: number,
      cents: number,
      { fee = 0, revision = 2 } = {},
    ) {
      return await asCaller(
        db,
        gift.donor,
        "SELECT public.change_recurring_amount($1,$2,$3,$4,$5,$6,$7) AS r",
        [
          gift.side.tenant,
          gift.group,
          lineOf(gift, line).id,
          cents,
          fee,
          revision,
          randomUUID(),
        ],
      );
    }

    async function cardFee(gift: Gift, cents: number) {
      const [row] = await rowsOf(
        db,
        `SELECT (round(($2::bigint+30)*10000::numeric/(10000-(private.checkout_card_fee($1)->>'rate_bps')::integer))::bigint-$2)::integer AS fee`,
        [gift.side.tenant, cents],
      );

      return readInteger(requiredFixture(row).fee);
    }

    it("leaves enough after another line ends", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { cents: [100, 100] });
        await changed(db, gift, "last_date", { date: gift.following });
        await expect(amount(gift, 1, 25)).resolves.toMatchObject({
          ok: false,
          code: "22023",
          ...TOO_SMALL,
        });
        await expect(terms(db, lineOf(gift, 1).id)).resolves.toHaveLength(1);
        await expect(
          rowsOf(
            db,
            "SELECT id FROM public.recurring_provider_ops WHERE cohort_id=$1 AND request_kind='update_item_amount'",
            [gift.cohort],
          ),
        ).resolves.toEqual([]);
        await expect(amount(gift, 1, 49)).resolves.toMatchObject(TOO_SMALL);
        expect(outcomeOf(await amount(gift, 1, 50))).toMatchObject({
          outcome: "queued",
        });
      }));

    it("leaves enough after every last date, not only the first", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { cents: [100, 100] });
        await addLine(db, gift, 100, await fundOf(db, gift.side));
        await changed(db, gift, "last_date", { date: gift.next });
        await changed(db, gift, "last_date", {
          line: lineOf(gift, 1).id,
          date: gift.following,
          revision: 2,
        });
        await expect(
          amount(gift, 2, 25, { revision: 3 }),
        ).resolves.toMatchObject(TOO_SMALL);
      }));

    it("may lower the line that ends first, or any line when all end together", () =>
      inTx(db, async () => {
        const first = await skippableGift(db, { cents: [100, 100] });
        await changed(db, first, "last_date", { date: first.following });
        expect(outcomeOf(await amount(first, 0, 25))).toMatchObject({
          outcome: "queued",
        });

        const both = await skippableGift(db, { cents: [100, 100] });
        await changed(db, both, "last_date", { date: both.following });
        await changed(db, both, "last_date", {
          line: lineOf(both, 1).id,
          date: both.following,
          revision: 2,
        });
        expect(
          outcomeOf(await amount(both, 1, 25, { revision: 3 })),
        ).toMatchObject({ outcome: "queued" });
      }));

    it("counts the new processing fee of that rest, not the one of now", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { cents: [100, 100] });
        await addFeeLine(db, gift, 1);
        await changed(db, gift, "last_date", { date: gift.following });
        const fee = await cardFee(gift, 125);
        expect(outcomeOf(await amount(gift, 1, 25, { fee }))).toMatchObject({
          outcome: "queued",
          new_total_cents: 125 + fee,
        });
      }));

    it("still needs the smallest charge with the processing fee", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { cents: [100, 100] });
        await addFeeLine(db, gift, 36);
        await changed(db, gift, "last_date", { date: gift.following });
        const fee = await cardFee(gift, 110);
        expect(10 + (await cardFee(gift, 10))).toBeLessThan(50);
        await expect(amount(gift, 1, 10, { fee })).resolves.toMatchObject(
          TOO_SMALL,
        );
      }));
  });

  describe("what the donor sees while a line ends", () => {
    async function lineEnd(gift: Gift) {
      const [row] = VerifiedDonorCommitment.array().parse(
        await donorPage(db, gift),
      );

      return requiredFixture(row).line_end;
    }

    it("is a request until the provider confirms it", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await expect(lineEnd(gift)).resolves.toBeNull();
        const op = await endLine(gift);
        await expect(lineEnd(gift)).resolves.toBe("requested");
        await makeDue(db, op);
        const claimed = await claim(db, op);
        await expect(lineEnd(gift)).resolves.toBe("requested");
        await report(db, op, readInteger(claimed.attempt), done(gift));
        await expect(lineEnd(gift)).resolves.toBeNull();
      }));

    it("is a request while it waits for the invoice of today", () =>
      inTx(db, async () => {
        const { gift } = await giftBilledDaysAgo(db, 0);
        const op = await endLine(gift);
        await makeDue(db, op);
        await expect(claim(db, op)).resolves.toMatchObject({
          outcome: "blocked",
        });
        await expect(lineEnd(gift)).resolves.toBe("requested");
      }));

    it("is postponed until Core asks again the next day", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await endLine(gift);
        await send(db, op, providerRefuses);
        await expect(lineEnd(gift)).resolves.toBe("postponed");
        await makeDue(db, op);
        await expect(lineEnd(gift)).resolves.toBe("requested");
      }));

    it("is nothing yet for a last date that is still to come", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await changed(db, gift, "last_date", { date: gift.next });
        await expect(lineEnd(gift)).resolves.toBeNull();
      }));
  });

  describe("the destinations of a payment in review", () => {
    async function staffCases(gift: Gift) {
      const answer = await asCaller(
        db,
        await staff(db, gift.side, "finance"),
        "SELECT public.staff_recurring_commitments($1) AS r",
        [gift.side.tenant],
      );

      const [row] = StaffCommitment.array().parse(
        requiredFixture(answer.rows[0]).r,
      );

      return requiredFixture(row);
    }

    async function heldPayment() {
      const { gift, current } = await giftBilledDaysAgo(db, 2);
      const [first, second] = [lineOf(gift, 0), lineOf(gift, 1)];

      await pay(db, gift, current, [{ ...first, cents: 4100 }, second]);

      return { gift, first, second };
    }

    it("stay those of its own revision after the line moved", () =>
      inTx(db, async () => {
        const { gift, first, second } = await heldPayment();

        const [old] = await rowsOf(
          db,
          "SELECT name FROM public.funds WHERE id=$1",
          [gift.side.fund],
        );

        const fund = await fundOf(db, gift.side, { name: "New Well" });
        await changed(db, gift, "destination", { fund });

        const row = await staffCases(gift);
        expect(row.lines[0]).toMatchObject({ label: "New Well" });
        expect(row.cases).toMatchObject([
          {
            kind: "amount_mismatch",
            lines: [
              {
                line_id: first.id,
                label: requiredFixture(old).name,
                amount_cents: 4000,
                is_fee_cover: false,
              },
              { line_id: second.id, amount_cents: 3500 },
            ],
          },
        ]);
      }));

    it("keep a line that ended after the payment, and leave out one that ended before", () =>
      inTx(db, async () => {
        const { gift, first, second } = await heldPayment();
        await send(db, await endLine(gift), done(gift));
        await pay(db, gift, gift.next, [{ ...second, cents: 3600 }]);

        const row = await staffCases(gift);

        const offered = new Map(
          row.cases.map((entry) => [
            entry.paid_cents,
            entry.lines?.map((line) => line.line_id),
          ]),
        );

        expect(offered.get(7600)).toEqual([first.id, second.id]);
        expect(offered.get(3600)).toEqual([second.id]);
      }));
  });

  describe("an invoice that arrives before the earlier date is confirmed", () => {
    const today = () => dayFrom(0);

    async function movedToToday(options: GiftOptions = {}) {
      const gift = await skippableGift(db, options);
      const fund = await fundOf(db, gift.side);
      const date = dayFrom(3);

      await rowsOf(
        db,
        `INSERT INTO public.recurring_line_terms
           (tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind,by_user_id,created_at)
         SELECT tenant_id,group_id,line_id,2,2,$2,is_fee_cover,amount_cents,$3,'donor',$4,now()-interval '5 days'
           FROM public.recurring_line_terms WHERE line_id=$1`,
        [lineOf(gift, 0).id, fund, gift.next, gift.donor.user],
      );
      await rowsOf(
        db,
        "UPDATE public.recurring_lines SET fund_id=$2 WHERE id=$1",
        [lineOf(gift, 0).id, fund],
      );
      const op = opId(await changed(db, gift, "next_date", { date }));
      await makeDue(db, op);
      const claimed = await claim(db, op);
      expect(claimed).toMatchObject({ outcome: "claimed" });
      await rowsOf(
        db,
        `UPDATE public.recurring_provider_ops
            SET req_params=jsonb_set(req_params,'{change,date}',to_jsonb($2::text)), created_at=now()-interval '4 days'
          WHERE id=$1`,
        [op, today()],
      );

      return { gift, fund, op, attemptNumber: readInteger(claimed.attempt) };
    }

    function renewal(gift: Gift, date = today()) {
      const start = Date.parse(`${date}T00:00:00Z`) / 1000;
      const invoice = invoiceFor(gift, date);

      return {
        ...invoice,
        created: start,
        lines: {
          ...invoice.lines,
          data: invoice.lines.data.map((line) => ({
            ...line,
            period: { start, end: start + 30 * 86_400 },
          })),
        },
      };
    }

    const funds = async (gift: Gift) =>
      await rowsOf(
        db,
        `SELECT fund_id FROM public.staged_gift_allocations
          WHERE tenant_id=$1 AND fund_id IS NOT NULL`,
        [gift.side.tenant],
      );

    const openTasks = async (gift: Gift) =>
      await rowsOf(
        db,
        `SELECT issue_type FROM public.mission_control_tasks
          WHERE tenant_id=$1 AND status IN ('open','in_progress')`,
        [gift.side.tenant],
      );

    const unconfirmed: [
      string,
      (op: string, attemptNumber: number) => Promise<void>,
    ][] = [
      ["still being sent", async () => await Promise.resolve()],
      [
        "unknown",
        async (op, attemptNumber) => {
          await report(db, op, attemptNumber, UNKNOWN);
        },
      ],
      [
        "parked as unknown",
        async (op) => {
          await parkUnknown(db, op);
        },
      ],
    ];

    it.each(unconfirmed)(
      "goes to the new destination while the move is %s",
      (_, leave) =>
        inTx(db, async () => {
          const { gift, fund, op, attemptNumber } = await movedToToday();
          await leave(op, attemptNumber);
          const invoice = renewal(gift);
          await invoiceEvent(db, gift, "created", invoice);

          await expect(
            invoiceEvent(db, gift, "paid", invoice),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(funds(gift)).resolves.toEqual([{ fund_id: fund }]);
          await expect(operation(db, op)).resolves.toMatchObject({
            status: "linked",
            unknown_out: false,
            last_error: null,
          });
          await expect(epochs(db, gift)).resolves.toMatchObject([
            { epoch_num: 1 },
            { epoch_num: 2, anchor: today(), effective: today() },
          ]);
          await expect(openTasks(gift)).resolves.toEqual([]);
        }),
    );

    it("confirms the move only once when the answer comes later", () =>
      inTx(db, async () => {
        const { gift, op, attemptNumber } = await movedToToday();
        await invoiceEvent(db, gift, "paid", renewal(gift));
        await expect(
          report(db, op, attemptNumber, done(gift)),
        ).resolves.toMatchObject({ outcome: "already_linked" });
        await expect(epochs(db, gift)).resolves.toHaveLength(2);
        await expect(terms(db, lineOf(gift, 0).id)).resolves.toHaveLength(3);
      }));

    it("goes to the new destination when the answer came after it was raised", () =>
      inTx(db, async () => {
        const { gift, fund, op, attemptNumber } = await movedToToday();
        await report(db, op, attemptNumber, done(gift));
        await invoiceEvent(db, gift, "paid", renewal(gift));
        await expect(funds(gift)).resolves.toEqual([{ fund_id: fund }]);
      }));

    it("does not take an invoice on the old date as the answer", () =>
      inTx(db, async () => {
        const { gift, op, attemptNumber } = await movedToToday();
        await report(db, op, attemptNumber, UNKNOWN);
        await invoiceEvent(db, gift, "paid", renewal(gift, gift.next));
        await expect(operation(db, op)).resolves.toMatchObject({
          unknown_out: true,
        });
        await expect(epochs(db, gift)).resolves.toHaveLength(1);
      }));
  });
});
