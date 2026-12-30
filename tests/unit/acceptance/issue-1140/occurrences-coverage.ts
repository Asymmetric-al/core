import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect, it } from "vitest";

import { inTx } from "../issue-2681/wp8a-rest2a-harness";
import {
  COVERAGE,
  NONE,
  allowOldEntries,
  append,
  atCommit,
  both,
  countsOf,
  covered,
  firstLine,
  giftWithLines,
  onAccount,
  onControl,
  positions,
  postEntry,
  postSuccessor,
  received,
  supportOrg,
} from "./occurrences-harness";
import type { Gift, Occurrence } from "./occurrences-harness";

export function registerCoverageTests(db: Client) {
  it("counts a fact once for each line, whatever the occurrence is called", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [100, 200]);
      const [first = "", second = ""] = gift.lines;
      await expect(
        atCommit(db, () => append(db, org, received(org.x, gift, 100))),
      ).resolves.toBe("committed");

      for (const again of [
        received(org.x, gift, 100),
        { ...received(org.y, gift, 70), kind: "gift_correction" },
      ]) {
        await expect(atCommit(db, () => append(db, org, again))).resolves.toBe(
          "field_account_coverage_once_key",
        );
      }

      await allowOldEntries(db);
      const old = await postEntry(db, org, gift.id, null, -30);

      const refund = (line: string, minor: number): Occurrence => ({
        gift: gift.id,
        kind: "gift_reversal",
        entries: [onAccount(org.x, line, -minor), onControl(line, minor)],
        coverage: [covered(line, old, "entry")],
      });

      await expect(
        atCommit(db, () => append(db, org, refund(first, 10))),
      ).resolves.toBe("committed");
      await expect(
        atCommit(db, () => append(db, org, refund(second, 20))),
      ).resolves.toBe("field_account_line_uncounted");
      await expect(
        atCommit(db, () =>
          append(
            db,
            org,
            received(org.x, { id: gift.id, lines: [second] }, 200),
          ),
        ),
      ).resolves.toBe("committed");
      await expect(
        atCommit(db, () => append(db, org, refund(second, 20))),
      ).resolves.toBe("committed");
      await expect(
        atCommit(db, () => append(db, org, refund(second, 20))),
      ).resolves.toBe("field_account_coverage_once_key");
      await expect(countsOf(db, [org.tenant])).resolves.toEqual({
        occurrences: 4,
        entries: 8,
        coverage: 4,
      });
    });
  });

  it("checks each historic share at the time of the entry and leaves rejected facts available", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [100, 200]);
      const [first = "", second = ""] = gift.lines;
      await allowOldEntries(db);
      const before = await postEntry(db, org, gift.id, second, -100);
      const old = await postEntry(db, org, gift.id, null, -21);
      const after = await postEntry(db, org, gift.id, first, 50);

      const store = (occurrence: Occurrence) =>
        atCommit(db, () => append(db, org, occurrence));

      const pair = (x: number, y: number) =>
        both(
          { account: org.x, amount: x },
          { account: org.y, amount: y },
          gift,
        );

      const split = (x: number, y: number) =>
        store({
          ...pair(x, y),
          kind: "gift_correction",
          coverage: [
            covered(first, old, "entry"),
            covered(second, old, "entry"),
          ],
        });

      await expect(store(pair(100, 200))).resolves.toBe("committed");
      await expect(
        store({
          ...received(org.y, { id: gift.id, lines: [second] }, -100),
          kind: "gift_correction",
          coverage: [covered(second, before, "entry")],
        }),
      ).resolves.toBe("committed");
      await expect(split(-11, -10)).resolves.toBe(
        "field_account_coverage_amount",
      );
      await expect(countsOf(db, [org.tenant])).resolves.toEqual({
        occurrences: 2,
        entries: 6,
        coverage: 3,
      });
      await expect(split(-10, -11)).resolves.toBe("committed");

      const later = (amount: number) =>
        store({
          ...received(org.x, gift, amount),
          kind: "gift_correction",
          coverage: [covered(first, after, "entry")],
        });

      await expect(later(49)).resolves.toBe("field_account_coverage_amount");
      await expect(later(50)).resolves.toBe("committed");
      await expect(positions(db, org.tenant)).resolves.toEqual({
        [org.x]: "140",
        [org.y]: "89",
        control: "-229",
      });
    });
  });

  it("covers only facts of the gift itself, for the line they are about", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [100, 200]);
      const other = await giftWithLines(db, org, [100]);
      const [first = "", second = ""] = gift.lines;

      await allowOldEntries(db);
      const own = await postEntry(db, org, gift.id, second, -10);
      const foreign = await postEntry(db, org, other.id, null, -10);
      const correction = await postSuccessor(db, org, gift.id, second);
      const strange = await postSuccessor(db, org, other.id, null);

      for (const [coverage, said] of [
        [covered(first, own, "entry"), /field_account_source_unknown/u],
        [covered(first, foreign, "entry"), /field_account_source_unknown/u],
        [
          covered(first, randomUUID(), "entry"),
          /field_account_source_unknown/u,
        ],
        [covered(first, own, "successor"), /field_account_source_unknown/u],
        [
          covered(first, correction, "successor"),
          /field_account_source_unknown/u,
        ],
        [covered(first, strange, "successor"), /field_account_source_unknown/u],
        [covered(firstLine(other)), /field_account_coverage_line_fk/u],
        [covered(first, second), /field_account_coverage_line_check/u],
        [
          covered(first, first, "donation"),
          /field_account_coverage_source_kind_check/u,
        ],
      ] as const) {
        await expect(
          atCommit(db, () =>
            append(db, org, {
              ...received(org.x, gift, 100),
              coverage: [coverage],
            }),
          ),
          JSON.stringify(coverage),
        ).resolves.toMatch(said);
      }

      await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
      await expect(
        atCommit(db, () =>
          append(db, org, {
            ...received(org.x, gift, 100),
            coverage: [covered(first), covered(second, own, "entry")],
          }),
        ),
      ).resolves.toBe("field_account_coverage_amount");
      await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
      await db.query(
        `ALTER TABLE ${COVERAGE} DROP CONSTRAINT field_account_coverage_source_kind_check`,
      );
      await expect(
        atCommit(db, () =>
          append(db, org, {
            ...received(org.x, gift, 100),
            coverage: [covered(first), covered(first, first, "link")],
          }),
        ),
      ).resolves.toMatch(/field_account_source_unknown/u);
    });
  });

  it("rejects swapped controls even when the gift total balances", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [100, 200]);

      const store = (first: number, second: number) =>
        atCommit(db, () =>
          append(
            db,
            org,
            both(
              { account: org.x, amount: 100, control: first },
              { account: org.y, amount: 200, control: second },
              gift,
            ),
          ),
        );

      await expect(store(-200, -100)).resolves.toBe(
        "field_account_coverage_amount",
      );
      await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
      await expect(store(-100, -200)).resolves.toBe("committed");
    });
  });

  it("covers a line only together with its money, so a fund that feeds an account later still counts", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [10_000, 5000]);
      const [first = "", second = ""] = gift.lines;
      const later: Gift = { id: gift.id, lines: [second] };

      const stored = async (occurrence: Occurrence) =>
        await atCommit(db, () => append(db, org, occurrence));

      await expect(
        stored({
          ...received(org.x, gift, 10_000),
          coverage: [covered(first), covered(second)],
        }),
      ).resolves.toBe("field_account_coverage_amount");
      await expect(stored(received(org.x, gift, 9999))).resolves.toBe(
        "field_account_coverage_amount",
      );
      await expect(stored(received(org.x, gift, 10_000))).resolves.toBe(
        "committed",
      );
      await expect(stored(received(org.y, later, 5000))).resolves.toBe(
        "committed",
      );
      const refund = await postEntry(db, org, gift.id, second, -10);
      await expect(
        stored({
          ...both(
            { account: org.x, amount: 5 },
            { account: org.y, amount: -10 },
            gift,
          ),
          coverage: [covered(second, refund, "entry")],
        }),
      ).resolves.toBe("field_account_coverage_amount");
      await expect(positions(db, org.tenant)).resolves.toEqual({
        [org.x]: "10000",
        [org.y]: "5000",
        control: "-15000",
      });
    });
  });

  it("leaves the arrival of a move uncovered until the new fund feeds an account", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [10_000]);
      const line = firstLine(gift);
      await append(db, org, received(org.x, gift, 10_000));
      const to = await postEntry(db, org, gift.id, line, 10_000);
      const from = await postEntry(db, org, gift.id, line, -10_000);
      const successor = await postSuccessor(db, org, gift.id, line);

      const moved = async (
        account: string,
        amount: number,
        coverage: Occurrence["coverage"],
      ) =>
        await atCommit(db, () =>
          append(db, org, {
            ...received(account, gift, amount),
            kind: "gift_moved",
            coverage,
          }),
        );

      const arrival = [
        covered(line, to, "entry"),
        covered(line, successor, "successor"),
      ];

      await expect(
        moved(org.x, -10_000, [covered(line, from, "entry"), ...arrival]),
      ).resolves.toBe("field_account_coverage_amount");
      await expect(
        moved(org.x, -10_000, [covered(line, from, "entry")]),
      ).resolves.toBe("committed");
      await expect(moved(org.y, 10_000, arrival)).resolves.toBe("committed");
      await expect(positions(db, org.tenant)).resolves.toEqual({
        [org.x]: "0",
        [org.y]: "10000",
        control: "-10000",
      });
    });
  });

  it("counts the gift itself before anything that changes it", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [100]);
      const line = firstLine(gift);
      const refund = await postEntry(db, org, gift.id, line, -10);

      const refunded: Occurrence = {
        ...received(org.x, gift, -10),
        kind: "gift_reversal",
        coverage: [covered(line, refund, "entry")],
      };

      await expect(atCommit(db, () => append(db, org, refunded))).resolves.toBe(
        "field_account_line_uncounted",
      );
      await expect(
        atCommit(db, () => append(db, org, received(org.x, gift, 100))),
      ).resolves.toBe("committed");
      await expect(atCommit(db, () => append(db, org, refunded))).resolves.toBe(
        "committed",
      );
    });
  });
}
