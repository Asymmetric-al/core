import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import {
  copyWithTermsOwner,
  effectsKit,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  mapFunds,
  release,
  releasing,
  reviewOf,
} from "../issue-1041/accounting-release-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import {
  dayIn,
  giftOn,
  releaseRefunds,
  stateOf,
} from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { act, month, opensIn, softClose } from "./accounting-periods-harness";
import { begun, lastDay, settle } from "./bank-reconciliation-harness";
import { disputeTold, owedByTheProvider } from "./dispute-books-harness";
import {
  AFTER,
  BEFORE,
  GIVEN_ON,
  OPENING_DAY,
  bookFaults,
  disputeHeld,
  disputeId,
  heardOf,
  holding,
} from "./disputes-at-the-opening-harness";
import type { Heard } from "./disputes-at-the-opening-harness";
import { askForTwo } from "./hard-close-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { opened, saved } from "./openings-harness";
import {
  AGAIN,
  GIVEN,
  checking,
  payoutBooks,
  processorFor,
  standing,
} from "./payouts-harness";
import {
  aboveTheGift,
  asCost,
  confirming,
  costAccount,
  goingTo,
  onlyMoney,
  previewedMoney,
  sendMoney,
  settledMoney,
  settlingMoney,
  takingMoneyBack,
  waitingMoney,
  withoutAGift,
} from "./settle-money-harness";
import { faultsIn } from "./restore-check-harness";
import { sessionsOn } from "./two-sessions-harness";

const APPLIED = { outcome: "applied" };

const STALE = { outcome: "stale" };

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: money that a person settles while something else happens",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const { commit, committed, withSessions, race } = sessionsOn(
      () => copy.url,
      () => db,
    );

    const asked = async (org: Books, money: JsonObject) =>
      settlingMoney(org, money, await previewedMoney(db, org, money));

    const unexplained = async (cents = -2500) =>
      await committed(async () => {
        const books = await payoutBooks(db);
        await processorFor(db, books.org).counts(withoutAGift(GIVEN, cents));

        return {
          ...books,
          money: await onlyMoney(db, books.org),
          cost: await costAccount(db, books.org),
        };
      });

    const settled = async (org: Books, account: string) =>
      await committed(async () => ({
        there: await standing(db, org, account),
        waits: await waitingMoney(db, org),
        faults: await faultsIn(db, org),
      }));

    const pendingCost = async () => {
      const { org, money, water, cost } = await unexplained();

      const command = await committed(() =>
        asked(org, asCost(money, cost, water)),
      );

      return { org, money, command };
    };

    it("rechecks a revoked finance assignment while posting waits", async () => {
      const { org, command } = await pendingCost();

      await withSessions(async (sessions) => {
        const result = await race(
          sessions,
          (s1) =>
            s1.query(
              "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
              [org.finance.assignment],
            ),
          (s2) => sendMoney(s2, org, command),
        );

        expect(result[1]).toStrictEqual({ error: "42501" });
      });
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
    });

    it("waits for the second-person rule before posting", async () => {
      const { org, command } = await pendingCost();

      await withSessions(async (sessions) => {
        const result = await race(
          sessions,
          async (s1) => {
            await s1.query(
              "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 2896))",
              [org.tenant],
            );
            await askForTwo(s1, org.tenant, "separation_of_duties");
          },
          (s2) => sendMoney(s2, org, command),
        );

        expect(result[1]).toMatchObject({
          outcome: "refused",
          reason: "second_person_needed",
        });
      });
      await expect(settled(org, "expense")).resolves.toMatchObject({
        there: {},
      });
    });

    it("keeps a repeated command with its sender even after a take-back", async () => {
      const { org, command, money } = await pendingCost();

      await committed(async () => {
        await expect(sendMoney(db, org, command)).resolves.toMatchObject(
          APPLIED,
        );
        await role(db, null);
        const other = await staff(db, org, "finance");
        await expect(sendMoney(db, org, command, other)).resolves.toMatchObject(
          { outcome: "semantic_conflict" },
        );
      });
      await committed(async () => {
        await settledMoney(db, org, takingMoneyBack(money));
        await expect(sendMoney(db, org, command)).resolves.toMatchObject({
          outcome: "exact_replay",
        });
      });
      await expect(settled(org, "expense")).resolves.toStrictEqual({
        there: {},
        waits: [["movement", -2500, null]],
        faults: [],
      });
    });

    it("books it once when two people settle it, and takes it back once", async () => {
      const { org, water, operating, money, cost } = await unexplained();

      const both = await committed(async () => [
        await asked(org, asCost(money, cost, water)),
        await asked(org, asCost(money, cost, operating)),
      ]);

      await withSessions(async (sessions) => {
        await expect(
          race(
            sessions,
            (s1) => sendMoney(s1, org, both[0] ?? {}),
            (s2) => sendMoney(s2, org, both[1] ?? {}),
          ),
        ).resolves.toMatchObject([APPLIED, STALE]);
      });
      await expect(settled(org, "expense")).resolves.toStrictEqual({
        there: { "Clean water": 2500 },
        waits: [],
        faults: [],
      });

      const undos = await committed(async () => [
        await asked(org, takingMoneyBack(money)),
        await asked(org, takingMoneyBack(money)),
      ]);

      await withSessions(async (sessions) => {
        await expect(
          race(
            sessions,
            (s1) => sendMoney(s1, org, undos[0] ?? {}),
            (s2) => sendMoney(s2, org, undos[1] ?? {}),
          ),
        ).resolves.toMatchObject([APPLIED, STALE]);
      });
      await expect(settled(org, "expense")).resolves.toStrictEqual({
        there: {},
        waits: [["movement", -2500, null]],
        faults: [],
      });
    });

    it.each(["settle first", "release first"])(
      "waits for a release of gifts, and that for it (%s)",
      async (order) => {
        const { org, water, operating, money, cost } = await unexplained();

        const { command, gifts } = await committed(async () => {
          await giftOn(db, org, GIVEN, [{ amount: 7000, fund: water }]);

          return {
            command: await asked(org, asCost(money, cost, operating)),
            gifts: releasing(org, await reviewOf(db, org)),
          };
        });

        const settles = (session: Client) => sendMoney(session, org, command);

        const releases = (session: Client) => release(session, org, gifts);

        await withSessions(async (sessions) => {
          await expect(
            order === "settle first"
              ? race(sessions, settles, releases)
              : race(sessions, releases, settles),
          ).resolves.toMatchObject([APPLIED, APPLIED]);
        });
        await expect(settled(org, "processor_clearing")).resolves.toStrictEqual(
          {
            there: { "Clean water": 7000, "R1a fund": -2500 },
            waits: [],
            faults: [],
          },
        );
      },
    );

    it("goes back to the person when its month closes at the same moment", async () => {
      const { org, operating, money, cost } = await unexplained();

      const command = await committed(async () => {
        await softClose(db, org, month(-3), month(-2));

        return await asked(org, asCost(money, cost, operating));
      });

      await withSessions(async (sessions) => {
        await expect(
          race(
            sessions,
            (s1) => act(s1, org, "soft_close", month(-1)),
            (s2) => sendMoney(s2, org, command),
          ),
        ).resolves.toMatchObject([APPLIED, STALE]);
      });
      await expect(settled(org, "expense")).resolves.toMatchObject({
        there: {},
        waits: [["movement", -2500, null]],
      });
    });

    it("lets its month close after it", async () => {
      const { org, operating, money, cost } = await unexplained();

      const command = await committed(async () => {
        await softClose(db, org, month(-3), month(-2));

        return await asked(org, asCost(money, cost, operating));
      });

      await withSessions(async (sessions) => {
        await expect(
          race(
            sessions,
            (s1) => sendMoney(s1, org, command),
            (s2) => act(s2, org, "soft_close", month(-1)),
          ),
        ).resolves.toMatchObject([APPLIED, APPLIED]);
      });
      await expect(settled(org, "expense")).resolves.toStrictEqual({
        there: { "R1a fund": 2500 },
        waits: [],
        faults: [],
      });
    });

    it("sees that the bank's balance of the day was finished while it waited", async () => {
      const { org, command, work } = await committed(async () => {
        const books = await payoutBooks(db);

        await processorFor(db, books.org).counts(
          withoutAGift(GIVEN, 4000, {
            type: "topup",
            reporting_category: "topup",
          }),
        );

        const { bank, ledger } = await checking(db, books.org);
        const money = await onlyMoney(db, books.org);

        return {
          ...books,
          command: await asked(
            books.org,
            goingTo(money, "bank", ledger, books.water),
          ),
          work: await begun(db, books.org, bank, {
            end_date: lastDay(-1),
            closing_balance: 0,
          }),
        };
      });

      await withSessions(async (sessions) => {
        await expect(
          race(
            sessions,
            (s1) => settle(s1, org, work, "finish"),
            (s2) => sendMoney(s2, org, command),
          ),
        ).resolves.toMatchObject([
          APPLIED,
          { outcome: "refused", reason: "bank_balance_reconciled" },
        ]);
      });
    });

    it.each(["before the person's entry", "after it"])(
      "gives it back when the dispute is won at the same moment, committed %s",
      async (when) => {
        const { org, command, gift, dispute } = await committed(async () => {
          const books = await payoutBooks(db);
          const scene = await aboveTheGift(db, books);

          const cost = asCost(
            await onlyMoney(db, books.org),
            await costAccount(db, books.org),
            books.operating,
          );

          return { ...books, ...scene, command: await asked(books.org, cost) };
        });

        await withSessions(async ({ s1, s2 }) => {
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await expect(sendMoney(s1, org, command)).resolves.toMatchObject(
            APPLIED,
          );
          await disputeTold(s2, org, gift, {
            status: "won",
            cents: 10_000,
            on: AGAIN,
            id: dispute,
          });

          const [first, second] = when === "after it" ? [s1, s2] : [s2, s1];

          await commit(first);
          await commit(second);
        });

        await committed(async () => {
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await releaseRefunds(db, org);
          await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
          await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        });
      },
    );

    it("waits for whoever writes entries before it asks for the books", async () => {
      const { org, operating, money, cost } = await unexplained();

      const command = await committed(
        async () => await asked(org, asCost(money, cost, operating)),
      );

      await withSessions(async ({ s1, s2, pid }) => {
        await s1.query("BEGIN");
        await s1.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('accounting_intent:' || $1, 0))",
          [org.tenant],
        );
        await s2.query("BEGIN");
        const waiting = sendMoney(s2, org, command);
        await expect(blockedBy(db, pid)).resolves.toBe(true);

        const { rows } = await s1.query(
          "SELECT pg_try_advisory_xact_lock(hashtextextended('accounting_books:' || $1, 0)) AS free",
          [org.tenant],
        );

        expect(rows).toStrictEqual([{ free: true }]);
        await commit(s1);
        await expect(waiting).resolves.toMatchObject(APPLIED);
        await commit(s2);
      });
    });

    it("keeps no row of Giving from anybody", async () => {
      const { org, command } = await committed(async () => {
        const books = await payoutBooks(db);
        const scene = await aboveTheGift(db, books);

        const cost = asCost(
          await onlyMoney(db, books.org),
          await costAccount(db, books.org),
          books.operating,
        );

        return { ...books, ...scene, command: await asked(books.org, cost) };
      });

      await withSessions(async ({ s1, s2 }) => {
        await s1.query("BEGIN");
        await expect(sendMoney(s1, org, command)).resolves.toMatchObject(
          APPLIED,
        );
        await s2.query("BEGIN");

        for (const table of [
          "public.donations",
          "public.gift_disputes",
          "public.posted_gifts",
          "public.posted_gift_lines",
          "public.posted_gift_entries",
          "private.gift_dispute_steps",
          "public.funds",
        ]) {
          await expect(
            attempt(
              s2,
              `SELECT count(*) FROM (
                 SELECT 1 FROM ${table} WHERE tenant_id = $1 FOR NO KEY UPDATE NOWAIT) AS r`,
              [org.tenant],
            ),
            table,
          ).resolves.toMatchObject({ ok: true });
        }

        await commit(s2);
        await commit(s1);
      });
    });

    describe("a dispute that the opening holds", () => {
      const heldAndLost = async () =>
        await committed(async () => {
          const scene = await disputeHeld(db);
          await disputeTold(db, scene.org, scene.gift, {
            status: "lost",
            cents: 10_000,
            on: AFTER,
            id: scene.id,
          });
          await giftOn(db, scene.org, dayIn(-3, 12));

          return {
            ...scene,
            gifts: releasing(
              scene.org,
              await reviewOf(db, scene.org, month(-3)),
            ),
          };
        });

      const ended = async (org: Books) =>
        await committed(async () => ({
          owed: await owedByTheProvider(db, org),
          left: await stateOf(db, org),
          faults: await bookFaults(db, org),
        }));

      const OVER = { owed: [], left: [], faults: [] };

      it("ends while gifts are released, one after the other", async () => {
        const { org, gifts } = await heldAndLost();
        await withSessions(async (sessions) => {
          const [, answer] = await race(
            sessions,
            (s1) => releaseRefunds(s1, org),
            (s2) => release(s2, org, gifts),
          );

          expect(answer).toMatchObject(APPLIED);
        });
        await expect(ended(org)).resolves.toStrictEqual(OVER);
      });

      it("ends before its month closes, when both happen at once", async () => {
        const { org } = await heldAndLost();
        await withSessions(async (sessions) => {
          const [, answer] = await race(
            sessions,
            (s1) => releaseRefunds(s1, org),
            (s2) => act(s2, org, "soft_close", month(-3)),
          );

          expect(answer).toMatchObject(APPLIED);
        });
        await expect(ended(org)).resolves.toStrictEqual(OVER);
      });

      it("is found when the provider tells its end while the opening is approved, and nobody waits for the other", async () => {
        const id = disputeId();

        const { org, gift } = await committed(async () => {
          const books = await effectsKit(db).books({
            confirmed: false,
            ready: true,
          });

          await grantAllEntities(db, books.admin);
          await saved(db, books, []);
          await confirmNativePolicy(db, books, {
            opening_restriction_evidence: "accountant_schedule",
          });
          const posted = await giftOn(db, books, GIVEN_ON);
          const told = [["needs_response", 10_000, BEFORE]] satisfies Heard[];
          await heardOf(db, books, posted.stage.pi, id, told);
          await saved(
            db,
            books,
            holding(books.fund, { gift_id: posted.gift }, { owed: 10_000 }),
            { answers: opensIn(OPENING_DAY), attested: true },
          );

          return { org: books, gift: posted };
        });

        await withSessions(async ({ s1, s2, pid }) => {
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await opened(s1, org);
          await disputeTold(s2, org, gift, {
            status: "lost",
            cents: 10_000,
            on: AFTER,
            id,
          });
          await commit(s2);
          await s2.query("BEGIN");
          const early = previewedMoney(s2, org, confirming(gift.gift));
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await commit(s1);
          await expect(early).resolves.toStrictEqual({ outcome: "not_found" });
          await commit(s2);
        });
        await committed(async () => {
          await mapFunds(db, org);
          await confirmCorrections(db, org, FIRST_OPEN);
          await releaseRefunds(db, org);
        });
        await expect(ended(org)).resolves.toStrictEqual(OVER);
      });
    });
  },
);
