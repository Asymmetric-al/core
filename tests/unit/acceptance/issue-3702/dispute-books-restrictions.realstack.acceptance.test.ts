import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import {
  dayIn,
  giftOn,
  refundReview,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { posted, spending } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import { RESTRICTED } from "./donor-terms-harness";
import {
  NO_WORDS_TO_A_FUND,
  NO_WORDS_TO_MISSIONARIES,
  decided,
  missionBooks,
} from "./missionary-gifts-harness";
import { released } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";
import { heldIn, releasedFrom } from "./restrictions-harness";

const ENDS_WITH_ITS_PURPOSE = {
  p_donor_restriction: RESTRICTED.donor_restriction,
  p_support_condition: RESTRICTED.support_condition,
  p_held_as: RESTRICTED.held_as,
  p_ends_by: "purpose",
};

const OPENED = dayIn(-1, 12);

const ENDED = dayIn(-1, 20);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what a dispute does to the restriction and the Funds of its gift",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    it("names the shortfall of the restriction that a loss empties while another in the same Fund holds enough, and a win ends it", () =>
      inTx(db, async () => {
        const { org, program, ada } = await missionBooks(db);
        await confirmCorrections(db, org, FIRST_OPEN);
        await giftOn(db, org, dayIn(-1, 5), [
          { amount: 5000, missionary: ada },
        ]);

        const gift = await giftOn(db, org, dayIn(-1, 6), [
          { amount: 7000, fund: program },
        ]);

        for (const words of [NO_WORDS_TO_MISSIONARIES, NO_WORDS_TO_A_FUND]) {
          await decided(db, org, program, words, ENDS_WITH_ITS_PURPOSE);
        }

        await released(db, org, {}, month(-1));

        const cost = await posted(db, org, {
          entry_date: month(0),
          entry_kind: "ordinary",
          reason: "A well.",
          reference: null,
          correction: null,
          corrects_entry_id: null,
          lines: spending(
            {
              bank: await accountFor(db, org, "bank"),
              expense: await accountFor(db, org, "expense"),
            },
            program,
            7000,
          ),
        });

        const toFund = { fund: program, key: NO_WORDS_TO_A_FUND };
        await releasedFrom(db, org, toFund, [{ entry: cost, cents: 7000 }]);

        const id = await disputeTold(db, org, gift, {
          status: "needs_response",
          cents: 4000,
          on: OPENED,
        });

        await expect(refundReview(db, org)).resolves.toMatchObject({
          shortfalls: [],
        });
        await releaseRefunds(db, org);
        await expect(heldIn(db, org, toFund)).resolves.toMatchObject({
          held: 0,
        });

        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 4000,
          on: ENDED,
          id,
        });
        await expect(refundReview(db, org)).resolves.toMatchObject({
          shortfalls: [{ fund_id: program, amount: 4000 }],
        });
        await releaseRefunds(db, org);
        await expect(heldIn(db, org, toFund)).resolves.toMatchObject({
          held: -4000,
        });
        await expect(
          heldIn(db, org, { fund: program, key: NO_WORDS_TO_MISSIONARIES }),
        ).resolves.toMatchObject({ held: 5000 });

        await disputeTold(db, org, gift, {
          status: "won",
          cents: 4000,
          on: dayIn(-1, 24),
          id,
        });
        await expect(refundReview(db, org)).resolves.toMatchObject({
          shortfalls: [],
        });
        await releaseRefunds(db, org);
        await expect(heldIn(db, org, toFund)).resolves.toMatchObject({
          held: 0,
        });
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));
  },
);
