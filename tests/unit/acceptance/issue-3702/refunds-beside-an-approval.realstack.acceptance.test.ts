import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  copyOfDatabase,
  effectsKit,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { listOf, mapFunds } from "../issue-1041/accounting-release-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import {
  dayIn,
  giftOn,
  noonOf,
  refundReview,
} from "../issue-1091/refunds-harness";
import { readRow } from "../issue-2681/postgres-result";
import { claimEvent } from "../issue-2681/wp8a-p2r2a-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  pidOf,
  secondEntityBinding,
} from "../issue-2681/wp8a-rest2a-harness";
import { month, opensIn } from "./accounting-periods-harness";
import {
  approval,
  callBooks,
  confirmNativePolicy,
  setTaxTimeZone,
  whileBooksCanStart,
} from "./native-books-harness";
import {
  BANK,
  FILES,
  NET_ASSETS,
  carried,
  givingKit,
  open,
  opened,
  saved,
} from "./openings-harness";
import { sessionsOn } from "./two-sessions-harness";

const OPENING_DAY = month(-3);

const GIVEN_ON = dayIn(-4, 10);

const BEFORE = dayIn(-4, 20);

const REFUSED = { outcome: "refused", reason: "gift_changes_unfinished" };

const HELD = { held: 1, asked: [] };

const ASKED = { held: 0, asked: ["refund"] };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: an approval of the opening while Giving records a refund from before it",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    const { commit, committed, withSessions } = sessionsOn(
      () => copy.url,
      () => db,
    );

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const readyToOpen = () =>
      committed(async () => {
        const org = await effectsKit(db).books({
          confirmed: false,
          ready: true,
        });

        await grantAllEntities(db, org.admin);
        await saved(db, org, []);
        await confirmNativePolicy(db, org, {
          opening_restriction_evidence: "accountant_schedule",
        });
        await mapFunds(db, org);
        const { stage } = await giftOn(db, org, GIVEN_ON);
        await saved(
          db,
          org,
          [
            carried(BANK, org.fund, 20_000),
            carried(NET_ASSETS, org.fund, -20_000),
          ],
          { answers: opensIn(OPENING_DAY), attested: true },
        );

        return { org, stage };
      });

    const refundClaimed = (org: Books, stage: { pi: string }) =>
      committed(async () => {
        const giving = givingKit(db);

        const { event } = await giving.refund(org, stage, {
          status: "succeeded",
          cents: 4000,
          at: noonOf(BEFORE),
          created: noonOf(BEFORE),
          worked: false,
        });

        const { attempt } = await claimEvent(db, event);
        await giving.machine("select public.defer_payment_event($1,$2) r", [
          event,
          attempt,
        ]);

        const job = await giving.machine(
          "select public.claim_deferred_refund($1) r",
          [event],
        );

        return async (session: Client) => {
          await session.query("BEGIN");

          const { outcome } = await givingKit(session).machine(
            "select public.reduce_deferred_refund($1,$2) r",
            [event, job.attempt],
          );

          return outcome;
        };
      });

    const waiting = async () => {
      const { org, stage } = await readyToOpen();

      return { org, stage, record: await refundClaimed(org, stage) };
    };

    const approving = async (session: Client, org: Books) => {
      await session.query("BEGIN");
      const { data } = await open(session, org);
      await commit(session);

      return readRow(data);
    };

    const refundsOf = (org: Books) =>
      inTx(db, async () => {
        await confirmCorrections(db, org, FIRST_OPEN);
        const review = await refundReview(db, org);

        return {
          held: review.in_the_opening,
          asked: listOf(review.refunds).map(({ event }) => event),
        };
      });

    it("is refused until the refund is recorded, and the opening then holds it", async () => {
      const { org, record } = await waiting();

      await withSessions(async ({ s1, s2 }) => {
        await expect(record(s2)).resolves.toBe("applied");
        await expect(approving(s1, org)).resolves.toStrictEqual(REFUSED);
        await commit(s2);
        await expect(approving(s1, org)).resolves.toMatchObject({
          outcome: "applied",
        });
      });

      await expect(refundsOf(org)).resolves.toStrictEqual(HELD);
    });

    it("is refused while the refund waits for somebody else who has its gift", async () => {
      const { org, stage, record } = await waiting();

      await withSessions(async ({ s1, s2, pid }) => {
        await db.query("BEGIN");
        await db.query(
          "SELECT 1 FROM public.staged_gifts WHERE id = $1 FOR UPDATE",
          [stage.stageId],
        );
        const recording = record(s2);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await expect(approving(s1, org)).resolves.toStrictEqual(REFUSED);
        await commit(db);
        await expect(recording).resolves.toBe("applied");
        await commit(s2);
        await expect(approving(s1, org)).resolves.toMatchObject({
          outcome: "applied",
        });
      });

      await expect(refundsOf(org)).resolves.toStrictEqual(HELD);
    });

    it("goes ahead once the refund was undone, and asks about it when Giving tries again", async () => {
      const { org, record } = await waiting();

      await withSessions(async ({ s1, s2 }) => {
        await record(s2);
        await expect(approving(s1, org)).resolves.toStrictEqual(REFUSED);
        await s2.query("ROLLBACK");
        await expect(approving(s1, org)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(record(s2)).resolves.toBe("applied");
        await commit(s2);
      });

      await expect(refundsOf(org)).resolves.toStrictEqual(ASKED);
    });

    it("doesn't hold up a refund that Giving takes up meanwhile, and asks about it", async () => {
      const { org, record } = await waiting();

      await withSessions(async ({ s1, s2 }) => {
        await s2.query("SET lock_timeout = '2s'");
        await s1.query("BEGIN");
        await opened(s1, org);
        await expect(record(s2)).resolves.toBe("applied");
        await commit(s2);
        await commit(s1);
      });

      await expect(refundsOf(org)).resolves.toStrictEqual(ASKED);
    });

    it("asks about a refund that Giving records after the checks have begun", async () => {
      const { org, record } = await waiting();

      await withSessions(async ({ s1, s2 }) => {
        const approver = await pidOf(s1);
        const asked = await committed(() => approval(db, org));
        await db.query("BEGIN");
        await db.query(`LOCK TABLE ${FILES} IN ACCESS EXCLUSIVE MODE`);
        await s1.query("BEGIN");

        const answer = whileBooksCanStart(s1, () =>
          callBooks(s1, org.finance, "approve_native_books", asked),
        );

        await expect(blockedBy(db, approver)).resolves.toBe(true);
        await expect(record(s2)).resolves.toBe("applied");
        await commit(s2);
        await commit(db);
        await expect(answer).resolves.toMatchObject({
          data: { outcome: "applied" },
        });
        await commit(s1);
      });

      await expect(refundsOf(org)).resolves.toStrictEqual(ASKED);
    });

    it("doesn't wait for a refund of another organization", async () => {
      const { org } = await readyToOpen();
      const { record } = await waiting();

      await withSessions(async ({ s1, s2 }) => {
        await record(s2);
        await expect(approving(s1, org)).resolves.toMatchObject({
          outcome: "applied",
        });
        await commit(s2);
      });
    });

    it("doesn't wait for a refund of another legal entity", async () => {
      const { org } = await readyToOpen();

      const { second, stage } = await committed(async () => {
        const entity = await addEntity(db, org.tenant);
        await setTaxTimeZone(db, entity, "UTC");

        const other: Books = {
          ...org,
          entity,
          ...(await secondEntityBinding(db, { ...org, otherEntity: entity })),
        };

        return { second: other, ...(await giftOn(db, other, GIVEN_ON)) };
      });

      const record = await refundClaimed(second, stage);

      await withSessions(async ({ s1, s2 }) => {
        await expect(record(s2)).resolves.toBe("applied");
        await expect(approving(s1, org)).resolves.toMatchObject({
          outcome: "applied",
        });
        await commit(s2);
      });
    });
  },
);
