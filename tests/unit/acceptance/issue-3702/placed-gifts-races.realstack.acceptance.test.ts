import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import {
  release,
  releasing,
  reviewOf,
} from "../issue-1041/accounting-release-harness";
import { dayIn } from "../issue-1091/refunds-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { termsKit } from "./donor-terms-harness";
import {
  FOR_A_PURPOSE,
  answerWith,
  answered,
  answering,
  lineKey,
  linesOf,
  placed,
  placedBooks,
} from "./placed-gifts-harness";
import { countsOf, linesFor } from "./posted-gifts-harness";
import { sessionsOn } from "./two-sessions-harness";

const APPLIED = { outcome: "applied" };

const said = (outcome: string) => {
  const data: unknown = expect.objectContaining({ outcome });

  return { data, error: null };
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a gift line that staff placed, decided while something else happens",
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

    const { committed, withSessions, race } = sessionsOn(
      () => copy.url,
      () => db,
    );

    const splitGift = () =>
      committed(async () => {
        const { org, relief } = await placedBooks(db);

        const { gift } = await placed(
          db,
          org,
          dayIn(-1, 12),
          [{ amount: 1000 }],
          [
            { amount: 700, fund: relief },
            { amount: 300, fund: relief },
          ],
        );

        const [first, second] = (await linesOf(db, gift)).map(({ id }) =>
          lineKey(id),
        );

        return { org, relief, gift, first: `${first}`, second: `${second}` };
      });

    const decidedGift = async () => {
      const all = await splitGift();
      const { org, relief, first, second } = all;

      const args = await committed(async () => {
        await answered(db, org, relief, [first, second]);

        return releasing(org, await reviewOf(db, org));
      });

      return { ...all, args };
    };

    const again = (key: string) => ({ keys: [key], version: 1 });

    it("makes a release wait for an answer that is being written, and books nothing from before it", async () => {
      const { org, relief, gift, first, args } = await decidedGift();

      await withSessions(async (sessions) => {
        await expect(
          race(
            sessions,
            (s1) =>
              answerWith(
                s1,
                answering(org, relief, again(first), FOR_A_PURPOSE),
                org.finance,
              ),
            (s2) => release(s2, org, args),
          ),
        ).resolves.toStrictEqual([said("applied"), { outcome: "stale" }]);
      });

      await committed(async () => {
        await expect(countsOf(db, org.tenant)).resolves.toMatchObject({
          releases: 0,
          entries: 0,
        });
        await expect(
          release(db, org, releasing(org, await reviewOf(db, org))),
        ).resolves.toMatchObject(APPLIED);
        await expect(linesFor(db, gift)).resolves.toMatchObject([
          ["processor_clearing", relief, "debit", 1000, "not_applicable"],
          [
            "contribution_income",
            relief,
            "credit",
            700,
            "with_donor_restrictions",
          ],
          [
            "contribution_income",
            relief,
            "credit",
            300,
            "without_donor_restrictions",
          ],
        ]);
      });
    });

    it("makes an answer wait for a release that came first, which keeps the old one", async () => {
      const { org, relief, gift, first, second, args } = await decidedGift();

      await withSessions(async (sessions) => {
        await expect(
          race(
            sessions,
            (s1) => release(s1, org, args),
            (s2) =>
              answerWith(
                s2,
                answering(org, relief, again(first), FOR_A_PURPOSE),
                org.finance,
              ),
          ),
        ).resolves.toStrictEqual([
          expect.objectContaining(APPLIED),
          said("applied"),
        ]);
      });

      await committed(async () => {
        await expect(termsKit(db).termsUsedOf(gift)).resolves.toMatchObject([
          { key: first, version: 1 },
          { key: second, version: 1 },
        ]);
        await expect(termsKit(db).stored(org.tenant)).resolves.toHaveLength(3);
      });
    });

    it("lets one of two people through who answer the same lines at once, and never half of an answer", async () => {
      const { org, relief, first, second } = await splitGift();

      await withSessions(async (sessions) => {
        await expect(
          race(
            sessions,
            (s1) =>
              answerWith(s1, answering(org, relief, [second]), org.finance),
            (s2) =>
              answerWith(
                s2,
                answering(org, relief, [first, second], FOR_A_PURPOSE),
                org.admin,
              ),
          ),
        ).resolves.toStrictEqual([
          said("applied"),
          { data: { outcome: "stale", version: 1 }, error: null },
        ]);
      });

      await committed(async () => {
        await expect(termsKit(db).stored(org.tenant)).resolves.toMatchObject([
          { terms_key: second, decided_by: org.finance.user },
        ]);
      });
    });

    it("writes one answer when one command arrives twice at once", async () => {
      const { org, relief, first, second } = await splitGift();
      const args = answering(org, relief, [first, second]);

      await withSessions(async (sessions) => {
        await expect(
          race(
            sessions,
            (s1) => answerWith(s1, args, org.finance),
            (s2) => answerWith(s2, args, org.finance),
          ),
        ).resolves.toStrictEqual([said("applied"), said("exact_replay")]);
      });

      await committed(async () => {
        await expect(termsKit(db).audits(org.tenant)).resolves.toHaveLength(2);
      });
    });
  },
);
