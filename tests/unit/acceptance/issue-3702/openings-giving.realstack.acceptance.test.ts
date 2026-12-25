import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { readRowId } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  existingDonor,
  inTx,
  paymentIntent,
  role,
  secondEntityBinding,
} from "../issue-2681/wp8a-rest2a-harness";
import { addFund } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { OPENING } from "./native-books-answers";
import { setTaxTimeZone, startedSide } from "./native-books-harness";
import {
  BANK,
  NET_ASSETS,
  carried,
  findingsOf,
  givingKit,
  open,
  openingOrg,
  packageAt,
  rowsIn,
  saved,
  simple,
} from "./openings-harness";

const LAST_MOMENT_BEFORE = `${OPENING}T04:59:59Z`;

const FIRST_MOMENT = `${OPENING}T05:00:00Z`;

const LATER = `${OPENING.slice(0, 4)}-01-20T12:00:00Z`;

const GIVEN = "2025-06-30T12:00:00Z";

const DISPUTED = "1120";

const DUE = "2300";

const HELD = "2400";

const APPLIED = { outcome: "applied" };

const CHANGED = { outcome: "refused", reason: "gift_changes_since_opening" };

const UNFINISHED = {
  outcome: "refused",
  reason: "gift_changes_unfinished",
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: an opening and what Giving itself records of refunds and disputes",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const giving = givingKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function ready() {
      const org = await giving.books({ confirmed: false });
      const { fund } = await openingOrg(db, {}, org);
      await setTaxTimeZone(db, org.entity, "America/New_York");

      const preparation = await saved(db, org, simple(fund), {
        attested: true,
      });

      return { org, preparation };
    }

    type Ready = Awaited<ReturnType<typeof ready>>;

    const withGift = async () => {
      const books = await ready();

      return { ...books, ...(await giving.posted(books.org, GIVEN)) };
    };

    const giftsBefore = async ({ org, preparation }: Ready) =>
      rowsIn((await packageAt(db, org, preparation)).gifts_before).map(
        ({ amount }) => amount,
      );

    const opening = async (org: Org) => {
      const { data } = await open(db, org);
      await role(db, null);

      return data;
    };

    describe("the day something happened, not the day Asym wrote it down", () => {
      it.each([
        ["the last moment before the opening", LAST_MOMENT_BEFORE, APPLIED],
        ["the first moment of the opening", FIRST_MOMENT, CHANGED],
      ])("takes a refund at %s at its own day", async (_name, at, answer) => {
        await inTx(db, async () => {
          const books = await withGift();
          const { org, stage } = books;
          await expect(
            giving.refund(org, stage, { status: "succeeded", cents: 3000, at }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(giftsBefore(books)).resolves.toEqual([
            answer === APPLIED ? 7000 : 10_000,
          ]);
          await expect(opening(org)).resolves.toMatchObject(answer);
        });
      });

      it("goes by the day the provider made the refund when the message about it is younger", async () => {
        await inTx(db, async () => {
          const books = await withGift();
          await giving.refund(books.org, books.stage, {
            status: "succeeded",
            cents: 3000,
            created: LAST_MOMENT_BEFORE,
            at: LATER,
          });
          await expect(giftsBefore(books)).resolves.toEqual([7000]);
          await expect(opening(books.org)).resolves.toMatchObject(APPLIED);
        });
      });

      it("counts a refund that failed since the opening as a change of that day", async () => {
        await inTx(db, async () => {
          const books = await withGift();
          const { org, stage } = books;

          const { id } = await giving.refund(org, stage, {
            status: "succeeded",
            cents: 3000,
            at: LAST_MOMENT_BEFORE,
          });

          await db.query("SAVEPOINT refunded");
          await giving.refund(org, stage, {
            id,
            status: "failed",
            cents: 3000,
            at: LAST_MOMENT_BEFORE,
          });
          await expect(giftsBefore(books)).resolves.toEqual([10_000]);
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
          await db.query("ROLLBACK TO SAVEPOINT refunded");
          await giving.refund(org, stage, {
            id,
            status: "failed",
            cents: 3000,
            at: FIRST_MOMENT,
          });
          await expect(giftsBefore(books)).resolves.toEqual([7000]);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      });

      it("takes a refund of a gift posted later at its own day", async () => {
        await inTx(db, async () => {
          const books = await ready();
          const stage = await giving.given(books.org, GIVEN);
          await giving.refund(books.org, stage, {
            status: "succeeded",
            cents: 4000,
            at: LAST_MOMENT_BEFORE,
          });
          await giving.approve(stage);
          await expect(giftsBefore(books)).resolves.toEqual([6000]);
          await expect(opening(books.org)).resolves.toMatchObject(APPLIED);
        });
      });

      it.each([
        ["before the opening", LAST_MOMENT_BEFORE, [9000], APPLIED],
        ["since the opening", FIRST_MOMENT, [10_000], CHANGED],
      ])(
        "takes a dispute lost %s at the day it was lost",
        async (_name, at, left, answer) => {
          await inTx(db, async () => {
            const books = await withGift();
            const { org, stage } = books;

            const { id } = await giving.dispute(org, stage, {
              status: "needs_response",
              cents: 1000,
              at: "2025-10-01T12:00:00Z",
            });

            await giving.dispute(org, stage, {
              id,
              status: "lost",
              cents: 1000,
              created: "2025-10-01T12:00:00Z",
              at,
            });
            await expect(giftsBefore(books)).resolves.toEqual(left);
            await expect(opening(org)).resolves.toMatchObject(answer);
          });
        },
      );

      it("keeps the day of a loss when the dispute is won after all", async () => {
        await inTx(db, async () => {
          const books = await withGift();
          const { org, stage } = books;

          const { id } = await giving.dispute(org, stage, {
            status: "lost",
            cents: 1000,
            at: LAST_MOMENT_BEFORE,
          });

          await giving.dispute(org, stage, {
            id,
            status: "won",
            cents: 1000,
            created: LAST_MOMENT_BEFORE,
            at: FIRST_MOMENT,
          });
          await expect(giftsBefore(books)).resolves.toEqual([9000]);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      });

      it.each(["needs_response", "lost", "won"])(
        "refuses while a dispute that is %s came up since the opening, and not for one from before",
        async (status) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift();
            await db.query("SAVEPOINT undisputed");
            await giving.dispute(org, stage, {
              status,
              cents: 1000,
              at: FIRST_MOMENT,
            });
            await expect(opening(org)).resolves.toMatchObject(CHANGED);
            await db.query("ROLLBACK TO SAVEPOINT undisputed");
            await giving.dispute(org, stage, {
              status,
              cents: 1000,
              at: LAST_MOMENT_BEFORE,
            });
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it("opens while an earlier dispute is still open, however new its last message is", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift();
          await giving.dispute(org, stage, {
            status: "under_review",
            cents: 1000,
            created: LAST_MOMENT_BEFORE,
            at: LATER,
          });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it.each(["warning_needs_response", "warning_closed"])(
        "doesn't count a dispute that is only %s",
        async (status) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift();
            await giving.dispute(org, stage, {
              status,
              cents: 1000,
              at: FIRST_MOMENT,
            });
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it("takes what staff corrected at the day they did it", async () => {
        await inTx(db, async () => {
          const books = await withGift();
          await giving.directCorrections(books.org.admin);
          await giving.correct(
            books.org.admin,
            books.gift,
            "amount_correction",
            {
              amountCents: 8000,
            },
          );
          await expect(giftsBefore(books)).resolves.toEqual([10_000]);
          await expect(opening(books.org)).resolves.toMatchObject(CHANGED);
        });
      });
    });

    describe("a refund or a dispute that isn't on a gift", () => {
      it.each([
        ["pending", FIRST_MOMENT, UNFINISHED],
        ["pending", LAST_MOMENT_BEFORE, APPLIED],
        ["succeeded", FIRST_MOMENT, CHANGED],
        ["succeeded", LAST_MOMENT_BEFORE, APPLIED],
        ["failed", FIRST_MOMENT, APPLIED],
      ])(
        "a refund that is %s at %s, of a gift that isn't posted yet",
        async (status, at, answer) => {
          await inTx(db, async () => {
            const { org } = await ready();
            const stage = await giving.given(org, GIVEN);
            await giving.refund(org, stage, { status, cents: 3000, at });
            await expect(opening(org)).resolves.toMatchObject(answer);
          });
        },
      );

      async function giftOfOldForm(org: Books) {
        const pi = paymentIntent();
        const donor = await existingDonor(db, org, { name: "Ada Giver" });
        await role(db, null);

        const { rows } = await db.query(
          `INSERT INTO public.donations
             (tenant_id, donor_id, amount, currency, status, intake_format, gift_date,
              stripe_payment_intent_id)
           VALUES ($1, $2, 5000, 'usd', 'completed', 'legacy_header', '2025-06-30', $3)
           RETURNING id`,
          [org.tenant, donor, pi],
        );

        return { pi, donation: readRowId(rows[0]) };
      }

      it("waits for a message about a gift in the old form, which Giving can't work off", async () => {
        await inTx(db, async () => {
          const { org } = await ready();
          const old = await giftOfOldForm(org);

          const { outcome } = await giving.refund(org, old, {
            status: "succeeded",
            cents: 5000,
            at: FIRST_MOMENT,
          });

          expect(outcome).not.toBe("applied");
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
        });
      });

      it.each([
        ["since the opening", FIRST_MOMENT, CHANGED],
        ["before it", LAST_MOMENT_BEFORE, APPLIED],
      ])(
        "written by hand, as Giving can't make it today: a confirmed refund %s of a gift in the old form, marked as posted without an entry",
        async (_name, at, answer) => {
          await inTx(db, async () => {
            const { org } = await ready();
            const old = await giftOfOldForm(org);

            const told = await giving.refund(org, old, {
              status: "succeeded",
              cents: 5000,
              at,
            });

            await giving.rows(
              `INSERT INTO private.gift_refunds
                 (tenant_id, donation_id, account, livemode, refund_id, amount, currency, state, posted,
                  first_event_id, last_event_id)
               VALUES ($1, $2, $3, false, $4, 5000, 'usd', 'confirmed', true, $5, $5)`,
              [org.tenant, old.donation, org.account, told.id, told.event],
            );
            await expect(opening(org)).resolves.toMatchObject(answer);
          });
        },
      );

      it("sees that the money of a refund from before the opening came back since then", async () => {
        await inTx(db, async () => {
          const { org } = await ready();
          const stage = await giving.given(org, GIVEN);

          const { id } = await giving.refund(org, stage, {
            status: "succeeded",
            cents: 3000,
            at: LAST_MOMENT_BEFORE,
          });

          await db.query("SAVEPOINT refunded");
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
          await db.query("ROLLBACK TO SAVEPOINT refunded");
          await giving.refund(org, stage, {
            status: "failed",
            cents: 3000,
            at: LATER,
            id,
          });
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      });
    });

    describe("what Asym knows of and hasn't finished", () => {
      it("waits for a refund that staff started", async () => {
        await inTx(db, async () => {
          const { org, gift } = await withGift();
          await db.query("SAVEPOINT unrefunded");
          await expect(
            giving.refundByStaff(org, gift, 3000),
          ).resolves.toMatchObject({ status: "queued" });
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
          await db.query("ROLLBACK TO SAVEPOINT unrefunded");
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      const started = async (org: Books, donation: string) => {
        await role(db, null);
        await role(db, "service_role");
        const key = randomUUID();

        const claimed = await attempt(
          db,
          "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,3000,$3) a",
          [org.tenant, donation, key],
        );

        await role(db, null);
        expect(claimed.ok, claimed.message).toBe(true);

        return {
          finish: async (outcome: JsonObject) => {
            await role(db, "service_role");

            const finished = await attempt(
              db,
              `select to_jsonb(f) r from public.contribution_refund_attempts a
                cross join lateral public.finalize_contribution_refund_attempt_locked(
                  a.tenant_id, a.idempotency_key, a.updated_at, $2::jsonb, $3) f
                where a.idempotency_key = $1`,
              [key, JSON.stringify(outcome), `re_${key.replaceAll("-", "")}`],
            );

            await role(db, null);
            expect(finished.ok, finished.message).toBe(true);
          },
        };
      };

      it("waits for a refund that staff started on a gift that isn't posted yet", async () => {
        await inTx(db, async () => {
          const { org } = await ready();
          const { donation } = await giving.given(org, GIVEN);
          const { finish } = await started(org, donation);
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
          await db.query("SAVEPOINT claimed");
          await finish({ status: "succeeded" });
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
          await db.query("ROLLBACK TO SAVEPOINT claimed");
          await finish({ status: "failed" });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it.each(["refund", "dispute"] as const)(
        "waits for a message about a %s that nobody has worked off, and not for one from before the opening",
        async (kind) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift();
            const status = kind === "refund" ? "succeeded" : "needs_response";

            const told = { status, cents: 1000, worked: false };

            await giving[kind](org, stage, { ...told, at: LAST_MOMENT_BEFORE });
            await db.query("SAVEPOINT before");
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
            await db.query("ROLLBACK TO SAVEPOINT before");
            await giving[kind](org, stage, { ...told, at: FIRST_MOMENT });
            await expect(opening(org)).resolves.toEqual(UNFINISHED);
          });
        },
      );

      it.each(["refund", "dispute"] as const)(
        "waits for a %s that Giving couldn't record, also when Giving closes its review",
        async (kind) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift();

            const { event, outcome } = await giving[kind](org, stage, {
              status: kind === "refund" ? "succeeded" : "needs_response",
              cents: 10_001,
              at: FIRST_MOMENT,
            });

            expect(outcome).toBe("needs_review");
            await expect(opening(org)).resolves.toEqual(UNFINISHED);
            await giving.rows(
              `UPDATE public.mission_control_tasks AS t SET status = 'completed', completed_at = now()
                 FROM public.stripe_connect_events AS e
                WHERE e.id = $1 AND t.id = (e.processing_outcome ->> 'task_id')::uuid`,
              [event],
            );
            await expect(opening(org)).resolves.toEqual(UNFINISHED);
          });
        },
      );

      it("doesn't wait for an old attempt that Asym gave up on", async () => {
        await inTx(db, async () => {
          const { org } = await ready();
          const stage = await giving.given(org, GIVEN);
          await started(org, stage.donation);
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
          await role(db, "service_role");

          const noted = await attempt(
            db,
            `select to_jsonb(public.note_contribution_refund_recovery(
               a.tenant_id, a.id, a.updated_at, 'Nobody knows how it ended.', true)) r
               from public.contribution_refund_attempts a where a.donation_id = $1`,
            [stage.donation],
          );

          await role(db, null);
          expect(noted.ok, noted.message).toBe(true);
          await db.query("SAVEPOINT given_up");
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
          await db.query("ROLLBACK TO SAVEPOINT given_up");
          await giving.refund(org, stage, {
            status: "succeeded",
            cents: 3000,
            at: FIRST_MOMENT,
            worked: false,
          });
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
        });
      });

      it("finishes a message about the whole charge only once the refunds Asym recorded by then make up its total", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift();
          const succeeded = { status: "succeeded", at: FIRST_MOMENT };
          await giving.refund(org, stage, { ...succeeded, cents: 3000 });
          await expect(opening(org)).resolves.toMatchObject(CHANGED);

          const charged = async (cents: number, at: string) => {
            await expect(
              giving.chargeRefunded(org, stage, cents, at),
            ).resolves.toBe("waiting_for_evidence");
          };

          await db.query("SAVEPOINT uncharged");
          await charged(3000, FIRST_MOMENT);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
          await giving.refund(org, stage, {
            status: "succeeded",
            cents: 2000,
            at: LATER,
          });
          await charged(5000, LATER);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
          await db.query("ROLLBACK TO SAVEPOINT uncharged");
          await charged(5000, FIRST_MOMENT);
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
          await giving.refund(org, stage, {
            status: "succeeded",
            cents: 2000,
            at: LATER,
          });
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
          await db.query("ROLLBACK TO SAVEPOINT uncharged");
          await giving.refund(org, stage, { ...succeeded, cents: 2000 });
          await charged(5000, FIRST_MOMENT);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      });

      it("doesn't wait for an earlier message once Asym has recorded that refund", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift();

          const { id } = await giving.refund(org, stage, {
            status: "succeeded",
            cents: 3000,
            created: LAST_MOMENT_BEFORE,
            at: FIRST_MOMENT,
            worked: false,
          });

          await expect(opening(org)).resolves.toEqual(UNFINISHED);
          await giving.refund(org, stage, {
            id,
            status: "succeeded",
            cents: 3000,
            created: LAST_MOMENT_BEFORE,
            at: LATER,
          });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it("counts a message about an unknown payment for the legal entity whose payment account it came through", async () => {
        await inTx(db, async () => {
          const { org, side } = await startedSide(db);
          const { fund } = await openingOrg(db, {}, org);
          await saved(db, org, simple(fund), { attested: true });
          const second = await secondEntityBinding(db, side);

          const told = {
            status: "succeeded",
            cents: 1000,
            at: LATER,
            worked: false,
          };

          const unknown = { pi: paymentIntent() };
          await db.query("SAVEPOINT quiet");
          await giving.refund(
            { ...side, account: second.account },
            unknown,
            told,
          );
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
          await db.query("ROLLBACK TO SAVEPOINT quiet");
          await giving.refund(side, unknown, told);
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
        });
      });
    });

    describe("open disputes from before the opening", () => {
      const early = "2025-10-01T12:00:00Z";

      const disputed = { status: "needs_response", cents: 7500, at: early };

      const disputesWith = async (org: Org, lines: JsonObject[]) =>
        rowsIn(
          (await packageAt(db, org, await saved(db, org, lines))).open_disputes,
        );

      it("lists them until a line with an amount names the gift, and says what is missing", async () => {
        await inTx(db, async () => {
          const { org, stage, gift } = await withGift();
          await giving.dispute(org, stage, disputed);
          const { stage: won } = await giving.posted(org, GIVEN);
          await giving.dispute(org, won, { ...disputed, status: "won" });
          const { stage: late } = await giving.posted(org, GIVEN);
          await giving.dispute(org, late, { ...disputed, at: LATER });

          const listed = (carriedCents: number) => [
            {
              gift_id: gift,
              reference: stage.donation,
              gift_date: "2025-06-30",
              amount: 7500,
              carried: carriedCents,
            },
          ];

          const naming = (
            balance: number,
            extra?: JsonObject,
            account = DISPUTED,
          ) => ({
            ...carried(account, org.fund, balance, extra ?? { gift_id: gift }),
            closing_balance: 7500,
            reason: "Settled.",
          });

          await expect(disputesWith(org, [])).resolves.toEqual(listed(0));
          await expect(disputesWith(org, [naming(0)])).resolves.toEqual(
            listed(0),
          );
          await expect(disputesWith(org, [naming(1)])).resolves.toEqual(
            listed(1),
          );
          await expect(disputesWith(org, [naming(7500)])).resolves.toEqual([]);
          await expect(
            disputesWith(org, [naming(7500, { gift_id: stage.donation })]),
          ).resolves.toEqual([]);
          await expect(
            disputesWith(org, [
              naming(7500, { gift_reference: stage.donation.toUpperCase() }),
            ]),
          ).resolves.toEqual([]);
          await expect(
            disputesWith(org, [naming(-7500, { gift_id: gift }, HELD)]),
          ).resolves.toEqual(listed(0));
        });
      });

      it("names a dispute on a gift that isn't posted without offering its ID as a gift", async () => {
        await inTx(db, async () => {
          const { org } = await ready();
          const stage = await giving.given(org, GIVEN);
          await giving.dispute(org, stage, disputed);

          await expect(disputesWith(org, [])).resolves.toEqual([
            {
              gift_id: null,
              reference: stage.donation,
              gift_date: "2025-06-30",
              amount: 7500,
              carried: 0,
            },
          ]);

          const lines = [
            carried(DISPUTED, org.fund, 7500, {
              gift_reference: `Dispute of the Smith gift, ${stage.donation}`,
            }),
            carried(NET_ASSETS, org.fund, -7500),
          ];

          await expect(findingsOf(db, org, lines)).resolves.toEqual([]);
          await expect(disputesWith(org, lines)).resolves.toEqual([]);
        });
      });
    });

    describe("what is left of a gift", () => {
      it("limits what is owed on one gift in one Fund, over both kinds of money owed", async () => {
        await inTx(db, async () => {
          const { org } = await ready();
          const wells = await addFund(db, org);

          const { gift, stage } = await giving.posted(org, GIVEN, [
            { amount: 6000, fund: org.fund },
            { amount: 4000, fund: wells },
          ]);

          await giving.refund(org, stage, {
            status: "succeeded",
            cents: 1000,
            at: LAST_MOMENT_BEFORE,
          });

          const owing = async (
            conditional: number,
            agent: number,
            extra: JsonObject[] = [],
          ) =>
            await findingsOf(db, org, [
              carried(BANK, org.fund, conditional + agent),
              carried(DUE, org.fund, -conditional, { gift_id: gift }),
              carried(HELD, org.fund, -agent, { gift_id: stage.donation }),
              ...extra,
            ]);

          await expect(owing(5401, 1)).resolves.toEqual([
            { reason: "gift_amount_too_large", line: 2, amount: 1 },
            { reason: "gift_owed_too_much", line: 3, amount: 2 },
          ]);
          await expect(owing(3000, 2401)).resolves.toEqual([
            { reason: "gift_owed_too_much", line: 2, amount: 1 },
            { reason: "gift_owed_too_much", line: 3, amount: 1 },
          ]);
          await expect(owing(3000, 2400)).resolves.toEqual([]);
          await expect(
            owing(3000, 2401, [
              carried(DISPUTED, org.fund, 5400, { gift_id: gift }),
              carried(NET_ASSETS, org.fund, -5400),
            ]),
          ).resolves.toMatchObject([{ line: 2 }, { line: 3 }]);
          await expect(
            owing(5400, 100, [
              carried(BANK, wells, 3600),
              carried(HELD, wells, -3600, { gift_id: gift }),
            ]),
          ).resolves.toMatchObject([{ line: 2 }, { line: 3 }]);
          await expect(
            owing(3000, 2400, [
              carried(BANK, wells, 3600),
              carried(HELD, wells, -3600, { gift_id: gift }),
              carried(DISPUTED, org.fund, 5400, { gift_id: gift }),
              carried(NET_ASSETS, org.fund, -5400),
            ]),
          ).resolves.toEqual([]);
        });
      });

      it.each([
        ["refund", "succeeded", false],
        ["refund", "pending", true],
        ["dispute", "needs_response", false],
      ] as const)(
        "says that a %s that is %s isn't finished on a gift that a line names, whatever its day",
        async (kind, status, worked) => {
          await inTx(db, async () => {
            const { org, stage, gift } = await withGift();
            const { gift: other } = await giving.posted(org, GIVEN);

            const naming = async (gift_id: string) =>
              await findingsOf(db, org, [
                carried(BANK, org.fund, 100),
                carried(DUE, org.fund, -100, { gift_id }),
              ]);

            await expect(naming(gift)).resolves.toEqual([]);
            await giving[kind](org, stage, {
              status,
              cents: 10_000,
              at: LAST_MOMENT_BEFORE,
              worked,
            });
            await expect(naming(gift)).resolves.toEqual([
              { reason: "gift_change_unfinished", line: 2 },
            ]);
            await expect(naming(stage.donation)).resolves.toEqual([
              { reason: "gift_change_unfinished", line: 2 },
            ]);
            await expect(naming(other)).resolves.toEqual([]);
          });
        },
      );

      it("takes nothing off for a refund since the opening, and owes nothing on a gift that went back in full", async () => {
        await inTx(db, async () => {
          const { org, stage, gift } = await withGift();

          const owed = async (cents: number) =>
            await findingsOf(db, org, [
              carried(BANK, org.fund, cents),
              carried(DUE, org.fund, -cents, { gift_id: gift }),
            ]);

          await giving.refund(org, stage, {
            status: "succeeded",
            cents: 2000,
            at: FIRST_MOMENT,
          });
          await expect(owed(10_000)).resolves.toEqual([]);
          await giving.refund(org, stage, {
            status: "succeeded",
            cents: 8000,
            at: LAST_MOMENT_BEFORE,
          });
          await expect(owed(2001)).resolves.toEqual([
            { reason: "gift_amount_too_large", line: 2, amount: 1 },
          ]);

          const { stage: whole, gift: returned } = await giving.posted(
            org,
            GIVEN,
          );

          await giving.refund(org, whole, {
            status: "succeeded",
            cents: 10_000,
            at: LAST_MOMENT_BEFORE,
          });
          await expect(
            findingsOf(db, org, [
              carried(BANK, org.fund, 1),
              carried(HELD, org.fund, -1, { gift_id: returned }),
            ]),
          ).resolves.toEqual([
            { reason: "gift_amount_too_large", line: 2, amount: 1 },
          ]);
        });
      });
    });
  },
);
