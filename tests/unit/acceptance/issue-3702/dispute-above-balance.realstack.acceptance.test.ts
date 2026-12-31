import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { PAPER_DISPUTES, PAPER_GIFT } from "./dispute-paper";
import { disputeKit } from "./dispute-steps-harness";
import { reference } from "./settle-message-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "a dispute, and how much of it falls on what is left of the gift",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = disputeKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const paperGift = async (refunded: {
      designated: number;
      feeCover: number;
    }) => {
      const f = await kit.gift({
        post: true,
        lines: [PAPER_GIFT.designated],
        feeCover: PAPER_GIFT.feeCover,
      });

      await kit.refundLines(f, [refunded.designated, refunded.feeCover]);

      return f;
    };

    const kept = (lines: number[]) => lines.filter((cents) => cents > 0);

    describe.each(Object.entries(PAPER_DISPUTES))("%s", (_, paper) => {
      const { disputed, open, left } = paper;

      const step = (number: number, kind: string) => ({
        step: number,
        kind,
        amount: disputed,
        gift: open.gift,
        lines: open.lines,
      });

      const reversal = {
        kind: "dispute_reversal",
        cents: open.lines.map((cents) => -cents),
      };

      const reinstatement = {
        kind: "dispute_reinstatement",
        cents: open.lines,
      };

      const booked = <T>(entries: T[]) => (open.gift > 0 ? entries : []);

      it("is recorded while it is open, reserves only the gift's part and changes no line", () =>
        inTx(db, async () => {
          const f = await paperGift(paper.refunded);
          const id = reference("dp");

          await expect(
            kit.tell(f, id, "needs_response", disputed),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(kit.disputeRow(f, id)).resolves.toEqual({
            status: "open",
            amount: open.gift + open.excess,
            gift: open.gift,
            reserved: open.gift,
            loss_posted: false,
          });
          await expect(kit.steps(f, id)).resolves.toEqual([step(1, "opened")]);
          await expect(kit.entries(f, id)).resolves.toEqual([]);
          await expect(kit.left(f)).resolves.toEqual(left.before);
        }));

      it("leaves everything as it was when it is won", () =>
        inTx(db, async () => {
          const f = await paperGift(paper.refunded);
          const id = reference("dp");
          const receipts = await kit.receipts(f);

          await kit.tell(f, id, "needs_response", disputed);
          await kit.tell(f, id, "won", disputed);

          await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
            status: "won",
            gift: open.gift,
            reserved: 0,
            loss_posted: false,
          });
          await expect(kit.steps(f, id)).resolves.toEqual([
            step(1, "opened"),
            step(2, "won"),
          ]);
          await expect(kit.entries(f, id)).resolves.toEqual([]);
          await expect(kit.left(f)).resolves.toEqual(left.before);
          await expect(kit.receipts(f)).resolves.toEqual(receipts);
        }));

      it("takes only the gift's part when it is lost, and puts back exactly that when it is won later", () =>
        inTx(db, async () => {
          const f = await paperGift(paper.refunded);
          const id = reference("dp");
          const receipts = await kit.receipts(f);

          await kit.tell(f, id, "needs_response", disputed);
          await kit.tell(f, id, "lost", disputed);

          await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
            status: "lost",
            amount: disputed,
            gift: open.gift,
            reserved: 0,
            loss_posted: true,
          });
          await expect(kit.entries(f, id)).resolves.toEqual(booked([reversal]));
          await expect(kit.left(f)).resolves.toEqual(left.afterLoss);
          await expect(kit.receipts(f)).resolves.toHaveLength(
            receipts.length + booked([1]).length,
          );

          await kit.tell(f, id, "won", disputed);

          await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
            status: "won",
            gift: open.gift,
            loss_posted: false,
          });
          await expect(kit.entries(f, id)).resolves.toEqual(
            booked([reinstatement, reversal]),
          );
          await expect(kit.left(f)).resolves.toEqual(left.before);
          await expect(kit.steps(f, id)).resolves.toEqual([
            step(1, "opened"),
            step(2, "lost"),
            step(3, "won_after_loss"),
          ]);
          expect(kept(await kit.left(f))).toEqual(kept(left.before));
        }));

      it("takes the same when the first message already says that it is lost", () =>
        inTx(db, async () => {
          const f = await paperGift(paper.refunded);
          const id = reference("dp");

          await kit.tell(f, id, "lost", disputed);

          await expect(kit.disputeRow(f, id)).resolves.toMatchObject({
            status: "lost",
            gift: open.gift,
            loss_posted: true,
          });
          await expect(kit.steps(f, id)).resolves.toEqual([step(1, "lost")]);
          await expect(kit.entries(f, id)).resolves.toEqual(booked([reversal]));
          await expect(kit.left(f)).resolves.toEqual(left.afterLoss);
        }));
    });

    describe("two disputes of 60.00 on a gift of 100.00", () => {
      const both = async () => {
        const f = await kit.gift({ post: true });
        const first = reference("dp");
        const second = reference("dp");

        await kit.tell(f, first, "needs_response", 6000);
        await kit.tell(f, second, "needs_response", 6000);

        await expect(kit.disputeRow(f, first)).resolves.toMatchObject({
          gift: 6000,
          reserved: 6000,
        });
        await expect(kit.disputeRow(f, second)).resolves.toMatchObject({
          gift: 4000,
          reserved: 4000,
        });

        return { f, first, second };
      };

      it("take what is left in turn, and never more than the gift", () =>
        inTx(db, async () => {
          const { f, first, second } = await both();

          await kit.tell(f, first, "lost", 6000);
          await kit.tell(f, second, "lost", 6000);

          await expect(kit.disputeRow(f, first)).resolves.toMatchObject({
            gift: 6000,
          });
          await expect(kit.disputeRow(f, second)).resolves.toMatchObject({
            gift: 4000,
          });
          await expect(kit.left(f)).resolves.toEqual([0]);
        }));

      it("count the second one again after the first was won", () =>
        inTx(db, async () => {
          const { f, first, second } = await both();

          await kit.tell(f, first, "won", 6000);
          await expect(kit.available(f)).resolves.toBe(4000);
          await kit.tell(f, second, "lost", 6000);

          await expect(kit.disputeRow(f, second)).resolves.toMatchObject({
            amount: 6000,
            gift: 6000,
          });
          await expect(kit.steps(f, second)).resolves.toMatchObject([
            { kind: "opened", gift: 4000, lines: [4000] },
            { kind: "lost", gift: 6000, lines: [6000] },
          ]);
          await expect(kit.left(f)).resolves.toEqual([4000]);
        }));
    });

    it("changes nothing when messages arrive twice or in the wrong order", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const id = reference("dp");
        const told = 1_760_000_000;

        await kit.tell(f, id, "needs_response", 12_000, told);
        await kit.tell(f, id, "under_review", 12_000, told + 10);
        await kit.tell(f, id, "lost", 12_000, told + 100);
        await kit.tell(f, id, "lost", 12_000, told + 100);
        await kit.tell(f, id, "needs_response", 12_000, told + 50);
        await kit.tell(f, id, "won", 12_000, told + 200);
        await kit.tell(f, id, "lost", 12_000, told + 150);
        await kit.tell(f, id, "won", 12_000, told + 200);

        await expect(kit.steps(f, id)).resolves.toMatchObject([
          { kind: "opened", gift: 10_000 },
          { kind: "lost", gift: 10_000 },
          { kind: "won_after_loss", gift: 10_000 },
        ]);
        await expect(kit.left(f)).resolves.toEqual([10_000]);
      }));
  },
);
