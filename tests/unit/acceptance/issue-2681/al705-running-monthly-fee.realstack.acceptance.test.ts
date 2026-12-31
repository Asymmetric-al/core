import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRow } from "./postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  inTx,
} from "./wp8a-rest2a-harness";
import { feeChoiceKit } from "./al705-fee-choice-harness";
import type { FeeChoiceWorld } from "./al705-fee-choice-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "each organization decides whether donors pay the card processing fee (AL-705)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const { kit, world, save, monthlyAmounts, amountsOfDonation } =
      feeChoiceKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    it("keeps charging a running monthly gift the same after the rate or the choice changed", () =>
      inTx(db, async () => {
        const w = await world();

        const gift = await kit.signUp(w.A, [{ fund: w.fund, cents: 10_000 }], {
          coverFees: true,
          cardRateBps: 290,
        });

        await expect(amountsOfDonation(await kit.paid(gift))).resolves.toEqual([
          10_000, 330,
        ]);
        const signedUp = await monthlyAmounts(gift.group);

        for (const choice of ["optional_opt_in", "off"] as const) {
          await save(w.admin, choice, 220);
          await expect(
            amountsOfDonation(await kit.paid(gift)),
            choice,
          ).resolves.toEqual([10_000, 330]);
        }

        await expect(monthlyAmounts(gift.group)).resolves.toEqual(signedUp);
      }));

    const REFUSED = {
      ok: false,
      code: "55000",
      message: "recurring_fee_changed",
    };

    it("works out the fee of an amount the donor changes with the rate of now, and says that rate on the donor's page", () =>
      inTx(db, async () => {
        const w = await world();

        const gift = await kit.signUp(w.A, [{ fund: w.fund, cents: 10_000 }], {
          coverFees: true,
          cardRateBps: 290,
        });

        await kit.paid(gift);

        const page = async () => {
          const { rows } = await asCaller(
            db,
            gift.donor,
            "select public.donor_recurring_commitments($1,50) as r",
            [w.A.tenant],
          );

          return readRow(rows[0]).r;
        };

        await save(w.admin, "off", 220);
        await expect(page()).resolves.toMatchObject([
          { card_fee_offered: false },
        ]);
        await save(w.admin, "optional_opt_out", 220);

        const feeInForce: unknown = expect.arrayContaining([
          expect.objectContaining({
            label: "Processing fee",
            amount_cents: 330,
          }),
        ]);

        await expect(page()).resolves.toMatchObject([
          { card_fee_offered: true, card_rate_bps: 220, lines: feeInForce },
        ]);

        for (const fee of [628, 0]) {
          await expect(
            kit.askAmount(gift, 0, 20_000, fee),
            String(fee),
          ).resolves.toMatchObject(REFUSED);
        }

        const effective = await kit.changeAmount(gift, 0, 20_000, 481);
        await expect(
          amountsOfDonation(
            await kit.paid(gift, { start: effective + 86_400 }),
          ),
        ).resolves.toEqual([20_000, 481]);
      }));

    const withTheFee = async (
      w: FeeChoiceWorld,
      cents: number[],
      fee: number,
      rate = 290,
    ) => {
      const lines = await Promise.all(
        cents.map(async (amount, index) => ({
          fund:
            index === 0
              ? w.fund
              : await kit.orgFund(w.A, { name: `Purpose ${index + 1}` }),
          cents: amount,
        })),
      );

      const gift = await kit.signUp(w.A, lines, {
        coverFees: true,
        cardRateBps: rate,
      });

      await expect(amountsOfDonation(await kit.paid(gift))).resolves.toEqual([
        ...cents,
        fee,
      ]);

      return gift;
    };

    type Gift = Awaited<ReturnType<typeof withTheFee>>;

    const changeTo = async (gift: Gift, cents: number, fee: number) => {
      for (const other of [fee + 1, fee - 1, 0]) {
        await expect(
          kit.askAmount(gift, 0, cents, other),
          `${cents} with a fee of ${other}`,
        ).resolves.toMatchObject(REFUSED);
      }

      const effective = await kit.changeAmount(gift, 0, cents, fee);

      return await amountsOfDonation(
        await kit.paid(gift, { start: effective + 86_400 }),
      );
    };

    it.each([
      ["up, at a lower rate of now", 220, 20_000, 330],
      ["up, at a higher rate of now", 500, 20_000, 330],
      ["down", 220, 5000, 143],
      ["down, at a rate of now that would ask for more", 500, 9000, 330],
    ])(
      "never raises the fee of a running monthly gift while donors don't pay it: the amount goes %s",
      (_way, rate, cents, fee) =>
        inTx(db, async () => {
          const w = await world();
          const gift = await withTheFee(w, [10_000], 330);
          await save(w.admin, "off", rate);
          await expect(changeTo(gift, cents, fee)).resolves.toEqual([
            cents,
            fee,
          ]);
        }),
    );

    it("keeps the lowest fee when the amount of a running monthly gift goes down and then up again while donors don't pay it", () =>
      inTx(db, async () => {
        const w = await world();
        const gift = await withTheFee(w, [10_000], 330);
        await save(w.admin, "off", 290);
        await kit.changeAmount(gift, 0, 5000, 180);
        await expect(changeTo(gift, 20_000, 180)).resolves.toEqual([
          20_000, 180,
        ]);
      }));

    it("never raises the one fee of a running monthly gift with several purposes while donors don't pay it", () =>
      inTx(db, async () => {
        const w = await world();
        const gift = await withTheFee(w, [8000, 4345], 400);
        await save(w.admin, "off", 220);
        await expect(changeTo(gift, 14_600, 400)).resolves.toEqual([
          14_600, 4345, 400,
        ]);
      }));

    it("refuses a higher fee that was shown before the organization stopped asking for it, and changes nothing", () =>
      inTx(db, async () => {
        const w = await world();
        const gift = await withTheFee(w, [10_000], 330);
        await save(w.admin, "optional_opt_in", 220);
        const before = await monthlyAmounts(gift.group);
        await save(w.admin, "off", 220);
        await expect(
          kit.askAmount(gift, 0, 20_000, 481),
        ).resolves.toMatchObject(REFUSED);
        await expect(monthlyAmounts(gift.group)).resolves.toEqual(before);
        await expect(amountsOfDonation(await kit.paid(gift))).resolves.toEqual([
          10_000, 330,
        ]);
      }));

    it("keeps its own refusal for an amount that can't be right at the fee of now", () =>
      inTx(db, async () => {
        const w = await world();
        const mistake = { ok: false, code: "22023" };
        const covered = await withTheFee(w, [10_000], 330);

        await expect(
          kit.askAmount(covered, 0, 10_000, 330),
        ).resolves.toMatchObject({ ...mistake, message: "Amount unchanged" });

        await expect(
          kit.askAmount(covered, 0, 99_999_000, 2_986_613),
        ).resolves.toMatchObject({
          ...mistake,
          message: "Invalid monthly amount or line",
        });

        const plain = await kit.signUp(w.A, [{ fund: w.fund, cents: 10_000 }], {
          coverFees: false,
        });

        await kit.paid(plain);
        await expect(
          kit.askAmount(plain, 0, 20_000, 628),
        ).resolves.toMatchObject({
          ...mistake,
          message: "Invalid monthly amount or line",
        });
      }));

    it.each(["optional_opt_in", "optional_opt_out"] as const)(
      "raises the fee with the amount again at the rate of now once the answer is %s",
      (choice) =>
        inTx(db, async () => {
          const w = await world();
          const gift = await withTheFee(w, [10_000], 330);
          await save(w.admin, "off", 220);
          await save(w.admin, choice, 220);
          await expect(changeTo(gift, 20_000, 481)).resolves.toEqual([
            20_000, 481,
          ]);
        }),
    );
  },
);
