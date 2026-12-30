import type { Client } from "pg";
import { expect, it } from "vitest";

import {
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { inTx, role } from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  NONE,
  OCCURRENCES,
  ONE,
  POLICIES,
  allowOldEntries,
  append,
  atCommit,
  countsOf,
  covered,
  firstLine,
  giftWithLines,
  onAccount,
  onControl,
  openAccount,
  positions,
  postEntry,
  received,
  supportOrg,
} from "./occurrences-harness";
import type { Gift, Occurrence } from "./occurrences-harness";

const MAX_MINOR = 9_223_372_036_854_775_807n;

export function registerBalanceTests(db: Client) {
  const factsOf = async (table: string, gift: string) =>
    readRows(
      (
        await db.query(
          `SELECT id, posted_gift_line_id FROM public.${table} WHERE posted_gift_id = $1 ORDER BY created_at, id`,
          [gift],
        )
      ).rows,
    ).map(({ id, posted_gift_line_id: line }) => ({
      id: readText(id),
      line: readText(line),
    }));

  it("keeps both sides of a gift as rows of their own, and the balance is their sum", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [10_000]);
      await expect(
        atCommit(db, () => append(db, org, received(org.x, gift, 10_000))),
      ).resolves.toBe("committed");
      await expect(positions(db, org.tenant)).resolves.toEqual({
        [org.x]: "10000",
        control: "-10000",
      });

      const { rows } = await db.query(
        `SELECT o.kind, o.occurred_on::text, o.recorded_at >= transaction_timestamp() AS now,
                  p.method, count(DISTINCT e.id)::int AS entries
             FROM ${OCCURRENCES} AS o
             JOIN ${ENTRIES} AS e ON e.occurrence_id = o.id
             JOIN ${POLICIES} AS p ON p.id = o.assessment_policy_id
            WHERE o.tenant_id = $1 GROUP BY o.id, p.method`,
        [org.tenant],
      );

      expect(rows).toEqual([
        {
          kind: "gift",
          occurred_on: "2026-03-04",
          now: true,
          method: "no_assessment",
          entries: 2,
        },
      ]);
    });
  });

  it("requires full account and control amounts for a real move before covering it and applying a refund", async () => {
    await inTx(db, async () => {
      const kit = postingKit(db);
      const { A, admin } = await kit.world();
      await grantAllEntities(db, admin);
      const org = { tenant: A.tenant, entity: A.entity, finance: admin };
      const x = await openAccount(db, org, "Ana and Bo, Tirana");
      const y = await openAccount(db, org, "Water", { first: false });
      const water = await addFund(db, A, "Water");

      const stage = await kit.stage(A, admin, {
        lines: [{ amount: 10_000 }],
      });

      const { posted_gift_id: gift } = await kit.approve(stage);
      await role(db, null);

      const { rows } = await db.query(
        "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1",
        [gift],
      );

      const line = readText(readRow(rows[0]).id);

      const change = async (occurrence: Omit<Occurrence, "gift">) =>
        await atCommit(db, () => append(db, org, { gift, ...occurrence }));

      await expect(
        change(received(x, { id: gift, lines: [line] }, 10_000)),
      ).resolves.toBe("committed");

      await kit.directCorrections(admin);
      await kit.correct(admin, gift, "fund_correction", {
        lineId: line,
        fundId: water,
      });
      await role(db, null);
      const moved = await factsOf("posted_gift_entries", gift);
      const successors = await factsOf("posted_gift_successors", gift);
      expect([moved.length, successors.length]).toEqual([2, 1]);

      const move = (amount: number, control = amount) =>
        change({
          kind: "gift_moved",
          entries: [
            onAccount(x, line, -amount),
            onAccount(y, line, amount),
            onControl(line, control),
            onControl(line, -control),
          ],
          coverage: [
            ...moved.map(({ id }) => covered(line, id, "entry")),
            ...successors.map(({ id }) => covered(line, id, "successor")),
          ],
        });

      await expect(move(1)).resolves.toBe("field_account_coverage_amount");
      await expect(move(1, 10_000)).resolves.toBe(
        "field_account_coverage_amount",
      );
      await expect(move(10_000, 1)).resolves.toBe(
        "field_account_coverage_amount",
      );
      await expect(countsOf(db, [org.tenant])).resolves.toEqual(ONE);
      await expect(move(10_000)).resolves.toBe("committed");
      await expect(positions(db, org.tenant)).resolves.toEqual({
        [x]: "0",
        [y]: "10000",
        control: "-10000",
      });

      await kit.event(stage, "refund", "succeeded", 3000);
      await role(db, null);
      const known = new Set(moved.map(({ id }) => id));

      const refunds = (await factsOf("posted_gift_entries", gift)).filter(
        ({ id }) => !known.has(id),
      );

      expect(refunds).toHaveLength(1);
      await expect(
        change({
          kind: "gift_reversal",
          entries: [onAccount(y, line, -3000), onControl(line, 3000)],
          coverage: refunds.map(({ id }) => covered(line, id, "entry")),
        }),
      ).resolves.toBe("committed");
      await expect(positions(db, org.tenant)).resolves.toEqual({
        [x]: "0",
        [y]: "7000",
        control: "-7000",
      });
    });
  });

  it.each([
    ["jpy", 0],
    ["kwd", 3],
  ])(
    "counts %s, with %i decimals, in whole minor units",
    async (currency, exponent) => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await db.query(
          "ALTER TABLE public.legal_entities DROP CONSTRAINT legal_entities_currency_check",
        );

        const { rows } = await db.query(
          `WITH changed AS (UPDATE public.legal_entities SET currency = $2 WHERE id = $1)
             SELECT exponent::int FROM public.currency_metadata WHERE code = $2`,
          [org.entity, currency],
        );

        expect(rows).toEqual([{ exponent }]);

        const account = await openAccount(db, org, "Osaka", { currency });
        const gift = await giftWithLines(db, org, [1], { currency });
        await expect(
          atCommit(db, () =>
            append(db, org, { ...received(account, gift, 1.5), currency }),
          ),
        ).resolves.toMatch(/^22P02 /u);
        await expect(
          atCommit(db, () =>
            append(db, org, { ...received(account, gift, 1), currency }),
          ),
        ).resolves.toBe("committed");
        await expect(positions(db, org.tenant)).resolves.toEqual({
          [account]: "1",
          control: "-1",
        });
        await expect(
          atCommit(db, () => append(db, org, received(account, gift, 1))),
        ).resolves.toBe("field_account_occurrences_gift_fk");
      });
    },
  );

  it("keeps checking the original amount when the gift has an old entry without a line", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [100]);
      const line = firstLine(gift);
      await allowOldEntries(db);
      await postEntry(db, org, gift.id, null, -1);

      await expect(
        atCommit(db, () =>
          append(db, org, {
            gift: gift.id,
            entries: [
              onAccount(org.x, line, MAX_MINOR.toString()),
              onAccount(org.x, line, MAX_MINOR.toString()),
              onControl(line, (-MAX_MINOR).toString()),
              onControl(line, (-MAX_MINOR).toString()),
            ],
            coverage: [covered(line)],
          }),
        ),
      ).resolves.toBe("field_account_coverage_amount");
      await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
      await expect(
        atCommit(db, () => append(db, org, received(org.x, gift, 100))),
      ).resolves.toBe("committed");
    });
  });

  it("adds two posted gifts beyond 64 bits across months and refuses an oversized entry", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);

      const first = await giftWithLines(db, org, [MAX_MINOR], {
        date: "2026-02-04",
      });

      const second = await giftWithLines(db, org, [MAX_MINOR], {
        date: "2026-03-04",
      });

      const credit = (gift: Gift, amount: bigint) => {
        const line = firstLine(gift);

        return atCommit(db, () =>
          append(db, org, {
            gift: gift.id,
            entries: [
              onAccount(org.x, line, amount.toString()),
              onControl(line, (-amount).toString()),
            ],
            coverage: [covered(line)],
          }),
        );
      };

      await expect(credit(first, MAX_MINOR + 1n)).resolves.toMatch(/^22003 /u);
      await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
      await expect(credit(first, MAX_MINOR)).resolves.toBe("committed");
      await expect(credit(second, MAX_MINOR)).resolves.toBe("committed");
      await expect(positions(db, org.tenant)).resolves.toEqual({
        [org.x]: "18446744073709551614",
        control: "-18446744073709551614",
      });
    });
  });

  it.each<[string, (x: string, line: string) => Partial<Occurrence>, string]>([
    [
      "without its control side",
      (x, line) => ({ entries: [onAccount(x, line, 100)] }),
      "field_account_occurrence_unbalanced",
    ],
    [
      "whose account side alone adds up to zero",
      (x, line) => ({
        entries: [onAccount(x, line, 100), onAccount(x, line, -100)],
      }),
      "field_account_occurrence_unbalanced",
    ],
    [
      "with a control side alone",
      (_, line) => ({ entries: [onControl(line, 5), onControl(line, -5)] }),
      "field_account_occurrence_unbalanced",
    ],
    [
      "that is one minor unit out",
      (x, line) => ({
        entries: [onAccount(x, line, 100), onControl(line, -99)],
      }),
      "field_account_occurrence_unbalanced",
    ],
    [
      "without an entry",
      () => ({ entries: [] }),
      "field_account_occurrence_unbalanced",
    ],
    [
      "without coverage",
      () => ({ coverage: [] }),
      "field_account_occurrence_uncovered",
    ],
    [
      "of a kind that is not on the list",
      () => ({ kind: "other" }),
      "field_account_occurrences_kind_check",
    ],
    [
      "on no day",
      () => ({ on: "infinity" }),
      "field_account_occurrences_occurred_on_check",
    ],
    [
      "with an amount of zero",
      (x, line) => ({
        entries: [onAccount(x, line, 0), onControl(line, 0)],
      }),
      "field_account_entries_amount_check",
    ],
    [
      "whose account side names no account",
      (_, line) => ({
        entries: [
          { ...onControl(line, 100), side: "account" },
          onControl(line, -100),
        ],
      }),
      "field_account_entries_account_check",
    ],
    [
      "whose control side names an account",
      (x, line) => ({
        entries: [
          onAccount(x, line, 100),
          { ...onAccount(x, line, -100), side: "control" },
        ],
      }),
      "field_account_entries_account_check",
    ],
    [
      "with a third side",
      (x, line) => ({
        entries: [
          { ...onAccount(x, line, 100), side: "suspense" },
          onControl(line, -100),
        ],
      }),
      "field_account_entries_side_check",
    ],
  ])("refuses an occurrence %s and keeps nothing", async (_, changes, said) => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [100]);
      await expect(
        atCommit(db, () =>
          append(db, org, {
            ...received(org.x, gift, 100),
            ...changes(org.x, firstLine(gift)),
          }),
        ),
      ).resolves.toBe(said);
      await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
    });
  });
}
