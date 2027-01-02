import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import { dayIn } from "../issue-1091/refunds-harness";
import {
  changed,
  chargeOn,
  disputeOn,
  readAgain,
  readFees,
  releaseCosts,
} from "../issue-1099/fees-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  SPONSORED,
  booksWithARestrictedGeneral,
  charged,
  costNamed,
  rentPaid,
} from "./fee-fund-harness";
import { fillSlots, findingOf } from "./hard-close-harness";
import { rowsIn } from "./openings-harness";
import {
  dueIn,
  heldIn,
  readEvidence,
  refusalsOf,
  releaseOf,
  releasedFrom,
} from "./restrictions-harness";

const THIRD = month(-3);

const DAY = dayIn(-3, 12);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what the payment processor charges is no release that is due",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const DUE = "due_releases";

    it("doesn't ask for a release because of a card fee in a Fund that holds a restricted gift, and still asks for other costs", () =>
      inTx(db, async () => {
        const { org, sponsored } = await booksWithARestrictedGeneral(db);
        await charged(db, org, DAY, 10_000, 257);
        await expect(dueIn(db, org)).resolves.toStrictEqual([]);
        await expect(findingOf(db, org, THIRD, DUE)).resolves.toMatchObject({
          state: "clear",
        });

        const rent = await rentPaid(db, org, org.fund, 1200, DAY);
        await expect(dueIn(db, org)).resolves.toStrictEqual([
          { key: sponsored.key, entry: rent, cents: 1200, since: DAY },
        ]);
        await expect(findingOf(db, org, THIRD, DUE)).resolves.toMatchObject({
          state: "open",
          found: 1,
          amount: 1200,
        });
      }));

    it("lets a person name a card fee by hand for the gift that a sponsor gave for it", () =>
      inTx(db, async () => {
        const { org, sponsored } = await booksWithARestrictedGeneral(db);
        await charged(db, org, DAY, 10_000, 257);
        const before = await heldIn(db, org, sponsored);
        await releasedFrom(db, org, sponsored, [
          await costNamed(db, org, org.fund, 257),
        ]);
        await expect(heldIn(db, org, sponsored)).resolves.toMatchObject({
          held: Number(before.held) - 257,
        });
      }));

    const back = (charge: ComponentFacts, fee: number, on = DAY) =>
      chargeOn(on, -charge.amount, -fee, {
        type: "refund",
        reporting_category: "refund",
        source_id: "re_given_back",
        source_kind: "refund",
        payment_intent: charge.payment_intent,
      });

    const disputeOver = (dispute: ComponentFacts, fee: number) =>
      chargeOn(DAY, -dispute.amount, -fee, {
        type: "adjustment",
        reporting_category: "dispute_reversal",
        source_id: dispute.source_id,
        source_kind: "dispute",
      });

    const CHARGE = chargeOn(DAY, 10_000, 257);

    const DISPUTE = disputeOn(DAY, 10_000, 1500);

    const RETURNS = [
      ["was changed to nothing", CHARGE, () => changed(CHARGE, 0), 0],
      ["was lowered", CHARGE, () => changed(CHARGE, 200), 200],
      ["came back with a refund", CHARGE, () => back(CHARGE, 257), 0],
      ["came back in part", CHARGE, () => back(CHARGE, 100), 157],
      [
        "came back when a dispute was won",
        DISPUTE,
        () => disputeOver(DISPUTE, 1500),
        0,
      ],
    ] as const;

    const scene = async (paid: ComponentFacts) => {
      const { org, sponsored } = await booksWithARestrictedGeneral(db);
      const others = [chargeOn(DAY, 5000, 175), disputeOn(DAY, 5000, 1600)];
      await readFees(db, org, [paid, ...others]);
      await releaseCosts(db, org);
      const proof = await costNamed(db, org, org.fund, paid.fee);

      const spend = async (cents = paid.fee) =>
        await releasedFrom(db, org, sponsored, [{ ...proof, cents }], {
          entry_date: dayIn(-3, 15),
        });

      const comes = async (...components: ComponentFacts[]) => {
        await readAgain(db, org, ...components);
        await releaseCosts(db, org);
      };

      return { org, sponsored, proof, spend, comes };
    };

    const TOO_MUCH = "released_too_much";

    it.each(RETURNS)(
      "lets a release take what stands of a fee that %s, and no more",
      (_, paid, returned, left) =>
        inTx(db, async () => {
          const { org, sponsored, proof, spend, comes } = await scene(paid);
          await comes(returned());
          await expect(
            refusalsOf(
              db,
              org,
              releaseOf(sponsored, [{ ...proof, cents: left + 1 }], {
                entry_date: dayIn(-3, 15),
              }),
            ),
          ).resolves.toStrictEqual([
            { reason: "evidence_used_up", line: 1, amount: left },
          ]);

          const offered = rowsIn(
            (await readEvidence(db, org, org.fund)).lines,
          ).flatMap(({ entry_id, remaining }) =>
            entry_id === proof.entry ? [remaining] : [],
          );

          expect(offered).toStrictEqual(left === 0 ? [] : [left]);

          if (left > 0) {
            await spend(left);
          }

          await expect(
            findingOf(db, org, THIRD, TOO_MUCH),
          ).resolves.toMatchObject({ state: "clear" });
          await expect(heldIn(db, org, sponsored)).resolves.toMatchObject({
            held: SPONSORED - left,
          });
        }),
    );

    it.each(RETURNS)(
      "finds a release too large that took a fee before it %s",
      (_, paid, returned, left) =>
        inTx(db, async () => {
          const { org, proof, spend, comes } = await scene(paid);
          await spend();
          await expect(
            findingOf(db, org, THIRD, TOO_MUCH),
          ).resolves.toMatchObject({ state: "clear" });
          await comes(returned());
          await expect(
            findingOf(db, org, THIRD, TOO_MUCH),
          ).resolves.toMatchObject({
            state: "open",
            found: 1,
            amount: paid.fee - left,
            items: [
              {
                kind: "entry",
                id: proof.entry,
                fund_id: org.fund,
                amount: paid.fee - left,
              },
            ],
          });
        }),
    );

    it("finds it in the month in which the fee came back, and not before", () =>
      inTx(db, async () => {
        const { org, spend, comes } = await scene(CHARGE);
        await spend();
        await comes(back(CHARGE, 257, dayIn(-2, 5)));
        await expect(
          findingOf(db, org, THIRD, TOO_MUCH),
        ).resolves.toMatchObject({ state: "clear" });
        await expect(
          findingOf(db, org, month(-2), TOO_MUCH),
        ).resolves.toMatchObject({ state: "open", found: 1, amount: 257 });
      }));

    it("lets a release take all of a fee that became higher", () =>
      inTx(db, async () => {
        const { org, sponsored, proof, comes } = await scene(CHARGE);
        await comes(changed(CHARGE, 357));
        await releasedFrom(
          db,
          org,
          sponsored,
          [proof, await costNamed(db, org, org.fund, 100)],
          { entry_date: dayIn(-3, 15) },
        );
        await expect(
          findingOf(db, org, THIRD, TOO_MUCH),
        ).resolves.toMatchObject({ state: "clear" });
      }));
  },
);
