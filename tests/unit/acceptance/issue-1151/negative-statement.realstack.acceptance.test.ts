import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import { countsOf, positions } from "../issue-1140/occurrences-harness";
import { firstLine, stateOf } from "../issue-1144/cutover-gifts-harness";
import {
  cyclesFor,
  faultyParts,
  flush,
  itemRows,
  monthStart,
  startEntity,
  supportAccount,
} from "../issue-1148/support-cycle-harness";
import { review } from "../issue-1218/opening-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1151 mandatory gift corrections", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = monthStart(4);
  const given = monthStart(4, 10);
  const reversed = monthStart(3, 5);
  const returned = monthStart(2, 8);

  const on = (day: string) =>
    postingKit(db, () => Date.parse(`${day}T12:00:00Z`) / 1000);

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  async function postedGift() {
    const kit = on(given);
    const { A, admin, adminB } = await kit.world();
    const finance = await staff(db, A, "finance");
    await grantAllEntities(db, finance);
    const org = { ...A, finance };
    const field = await supportAccount(db, org, "Field work");
    const water = await supportAccount(db, org, "Water", { first: false });
    const cycles = cyclesFor(db, org);
    const opening = await review(db, org, { throughDate: from });

    const manifest = await cycles.service.prepareOpening({
      ...cycles.scope,
      throughDate: from,
      expectedVersion: opening.version,
      reviewedSha256: opening.reviewedSha256,
      commandId: randomUUID(),
      stated: true,
    });

    if (manifest.outcome !== "applied" || !manifest.manifestSha256) {
      throw new Error(`No zero opening: ${manifest.outcome}`);
    }

    await startEntity(db, org, {
      from,
      manifest: manifest.manifestId,
      sha256: manifest.manifestSha256,
      positions: { [field.account]: 0, [water.account]: 0 },
    });

    const stage = await kit.stage(A, admin, {
      lines: [{ fund: field.fund, amount: 10_000 }],
    });

    const { posted_gift_id: gift } = await kit.approve(stage);
    await flush(db);

    const notice = async (
      day: string,
      kind: "refund" | "dispute",
      status: string,
      cents: number,
      id?: string,
    ) => {
      const result = await on(day).event(stage, kind, status, cents, id);
      await flush(db);

      return result.id;
    };

    return {
      org,
      admin,
      adminB,
      field,
      water,
      cycles,
      notice,
      gift,
      donation: stage.donation,
    };
  }

  it("closes the new Fund's account below zero for a backdated refund while its live balance stays positive", () =>
    inTx(db, async () => {
      const { org, admin, adminB, field, water, cycles, notice, gift } =
        await postedGift();

      const statements = async (number: string) => {
        const result = await cycles.service.readSupportCycleStatements({
          ...cycles.scope,
          number,
        });

        if (result.outcome !== "found") {
          throw new Error(`Missing statement for cycle ${number}`);
        }

        return result.answer;
      };

      await cycles.closeNext();
      const kit = postingKit(db);
      await kit.directCorrections(admin);
      await kit.correct(admin, gift, "fund_correction", {
        lineId: await firstLine(db, gift),
        fundId: water.fund,
      });
      const stale = await cycles.review();

      await expect(positions(db, org.tenant)).resolves.toEqual({
        [field.account]: "0",
        [water.account]: "10000",
        control: "-10000",
      });

      const refund = (id?: string) =>
        notice(reversed, "refund", "succeeded", 3000, id);

      const id = await refund();
      await expect(positions(db, org.tenant)).resolves.toEqual({
        [field.account]: "0",
        [water.account]: "7000",
        control: "-7000",
      });
      await expect(cycles.close(stale)).resolves.toEqual({ outcome: "stale" });
      const current = await cycles.review();
      const command = randomUUID();
      await expect(cycles.close(current, command)).resolves.toMatchObject({
        outcome: "applied",
        number: 2,
      });

      await expect(statements("1")).resolves.toMatchObject({
        statements: [
          { fieldAccountId: field.account, closing: "10000" },
          { fieldAccountId: water.account, closing: "0" },
        ],
      });
      const locked = await statements("2");
      expect(locked).toMatchObject({
        close: {
          laterItems: 1,
          review: {
            items: 1,
            accountSide: {
              opening: "10000",
              increase: "0",
              decrease: "-3000",
              closing: "7000",
            },
            controlSide: {
              opening: "-10000",
              increase: "3000",
              decrease: "0",
              closing: "-7000",
            },
          },
        },
        statements: [
          {
            fieldAccountId: field.account,
            opening: "10000",
            closing: "10000",
            balanceNow: "0",
          },
          {
            fieldAccountId: water.account,
            opening: "0",
            increase: "0",
            decrease: "-3000",
            closing: "-3000",
            balanceNow: "7000",
            pendingNow: 0,
          },
        ],
      });
      await expect(
        cyclesFor(db, org, adminB).service.readSupportCycleStatements({
          ...cycles.scope,
          number: "2",
        }),
      ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

      await refund(id);
      await expect(cycles.close(current, command)).resolves.toMatchObject({
        outcome: "exact_replay",
        number: 2,
      });
      await expect(statements("2")).resolves.toEqual(locked);

      await notice(returned, "refund", "failed", 3000, id);
      await cycles.closeNext();
      await expect(statements("2")).resolves.toMatchObject({
        close: locked.close,
        statements: [
          { fieldAccountId: field.account, closing: "10000" },
          {
            fieldAccountId: water.account,
            closing: "-3000",
            balanceNow: "10000",
          },
        ],
      });
      await expect(statements("3")).resolves.toMatchObject({
        statements: [
          {
            fieldAccountId: field.account,
            closing: "10000",
            balanceNow: "0",
          },
          {
            fieldAccountId: water.account,
            opening: "-3000",
            increase: "3000",
            decrease: "0",
            closing: "0",
            balanceNow: "10000",
          },
        ],
      });
      await expect(itemRows(db, org.tenant)).resolves.toMatchObject([
        { number: 1, kind: "gift", day: given },
        { number: 2, kind: "gift_reversal", day: reversed },
        { number: 3, kind: "gift_reinstated", day: returned },
      ]);
      await expect(countsOf(db, [org.tenant])).resolves.toEqual({
        occurrences: 4,
        entries: 10,
        coverage: 6,
      });
      await expect(faultyParts(db, org)).resolves.toEqual([]);
    }));

  it("keeps holds off the account and reverses only the gift's share of a larger dispute", () =>
    inTx(db, async () => {
      const { org, notice, gift, field, donation } = await postedGift();
      const received = { kind: "gift", cents: 10_000 };
      const refunded = { kind: "gift_reversal", cents: -4000 };

      const refund = await notice(reversed, "refund", "pending", 4000);
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [received],
      });

      const pending = await db.query(
        `SELECT state, amount::int FROM private.gift_refunds
          WHERE tenant_id = $1 AND donation_id = $2 AND refund_id = $3`,
        [org.tenant, donation, refund],
      );

      expect(pending.rows).toEqual([{ state: "pending", amount: 4000 }]);
      await notice(monthStart(3, 6), "refund", "succeeded", 4000, refund);

      const dispute = await notice(
        monthStart(3, 7),
        "dispute",
        "needs_response",
        10_000,
      );

      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [received, refunded],
      });

      const held = await db.query(
        `SELECT status, amount_cents::int, reserved_cents::int FROM public.gift_disputes
          WHERE tenant_id = $1 AND donation_id = $2 AND dispute_id = $3`,
        [org.tenant, donation, dispute],
      );

      expect(held.rows).toEqual([
        { status: "open", amount_cents: 10_000, reserved_cents: 6000 },
      ]);

      const loss = () =>
        notice(monthStart(3, 8), "dispute", "lost", 10_000, dispute);

      await loss();
      await expect(positions(db, org.tenant)).resolves.toEqual({
        [field.account]: "0",
        control: "0",
      });
      await notice(returned, "refund", "failed", 4000, refund);
      await expect(positions(db, org.tenant)).resolves.toEqual({
        [field.account]: "0",
        control: "0",
      });
      await notice(monthStart(2, 9), "dispute", "won", 10_000, dispute);
      await loss();
      await expect(stateOf(db, gift)).resolves.toEqual({
        waiting: [],
        counted: [
          received,
          refunded,
          { kind: "gift_reversal", cents: -6000 },
          { kind: "gift_reinstated", cents: 4000 },
          { kind: "gift_reversal", cents: -4000 },
          { kind: "gift_reinstated", cents: 10_000 },
        ],
      });
      await expect(positions(db, org.tenant)).resolves.toEqual({
        [field.account]: "10000",
        control: "-10000",
      });
    }));
});
