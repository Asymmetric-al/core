import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { openingReviewRow } from "../../../../packages/api/src/admin/accounting/opening-rows";
import type { UnvalidatedFields } from "../../../../packages/api/src/shared/json-coerce";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { readInteger, readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  feeFund,
  inTx,
  outcomeOf,
  role,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import { addFund } from "./chart-of-accounts-harness";
import {
  APPLIED,
  DISPUTED,
  EARLY,
  FIRST_MOMENT,
  GIFT_DATE,
  GIVEN,
  INCOMPLETE,
  LATER,
  disputed,
  disputesKit,
} from "./openings-disputes-harness";
import {
  carried,
  findingsOf,
  packageAt,
  save,
  saved,
  simple,
  workerFund,
} from "./openings-harness";

const BEFORE_THE_DISPUTE = "2025-09-01T12:00:00Z";

const TWO = "gifts_on_one_line";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: which gift a disputed amount belongs to, and which Funds",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      giving,
      ready,
      holding,
      missing,
      above,
      disputesOf,
      listed,
      opening,
      withoutGift,
      abandoned,
    } = disputesKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    type Stage = Awaited<ReturnType<typeof giving.given>>;

    async function given(org: Books, isPosted: boolean) {
      if (isPosted) {
        const { stage, gift } = await giving.posted(org, GIVEN);

        return { stage, id: gift, address: { gift_id: gift } };
      }

      const stage = await giving.given(org, GIVEN);

      return {
        stage,
        id: stage.donation,
        address: { gift_reference: stage.donation },
      };
    }

    async function byHand(sql: string, args: unknown[]) {
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(sql, args);
      await db.query("SET LOCAL session_replication_role = origin");
    }

    async function openFund(org: Books) {
      const fund = await addFund(db, org);
      await giving.rows(
        "UPDATE public.funds SET is_active = true, public_visibility = 'listed' WHERE id = $1",
        [fund],
      );

      return fund;
    }

    const keyOf = (finding: UnvalidatedFields) =>
      JSON.stringify(
        Object.entries(finding).toSorted(([a], [b]) => a.localeCompare(b)),
      );

    const sorted = (findings: UnvalidatedFields[]) =>
      findings.toSorted((a, b) => keyOf(a).localeCompare(keyOf(b)));

    async function threeFunds(org: Books) {
      const second = await addFund(db, org);
      const cover = await feeFund(db, org);
      const funds = [org.fund, second, cover] as const;

      const lines = [
        { amount: 3333, fund: org.fund },
        { amount: 6567, fund: second },
        { amount: 100, fund: cover, fee: true as const },
      ];

      return { funds, lines };
    }

    const sharedOver = (
      reference: string,
      funds: readonly string[],
      cents: readonly number[],
    ) => cents.map((amount, index) => missing(reference, amount, funds[index]));

    async function lostShares(gift: string, dispute: string) {
      await role(db, null);

      return (
        await giving.rows(
          `SELECT l.fund_id, sum(-e.amount_delta_cents)::int AS cents
             FROM public.posted_gift_entries e
             JOIN public.posted_gift_lines l ON l.id = e.posted_gift_line_id
            WHERE e.posted_gift_id = $1 AND e.entry_kind = 'dispute_reversal'
              AND e.source_key LIKE $2 || '/%'
            GROUP BY l.fund_id`,
          [gift, dispute],
        )
      ).map((row) => {
        const { fund_id: fund, cents } = readRow(row);

        return { fund: String(fund), cents: readInteger(cents) };
      });
    }

    describe("a line counts for one gift", () => {
      it.each([
        ["two posted gifts", true, true],
        ["two gifts that aren't posted", false, false],
        ["one of each", true, false],
      ] as const)(
        "counts a line that names %s for neither, and says so on the line",
        async (_name, first, second) => {
          await inTx(db, async () => {
            const org = await ready();
            const one = await given(org, first);
            const other = await given(org, second);
            await giving.dispute(org, one.stage, disputed(5000));
            await giving.dispute(org, other.stage, disputed(5000));

            const naming = (words: string) => [
              ...simple(org.fund),
              ...holding(org.fund, 5000, { gift_reference: words }),
            ];

            const nothing = [
              { reason: TWO, line: 3 },
              missing(one.stage.donation, 5000, org.fund),
              missing(other.stage.donation, 5000, org.fund),
            ];

            for (const words of [
              `${one.stage.donation} ${other.stage.donation}`,
              `Disputes ${other.id.toUpperCase()} and ${one.id}`,
            ]) {
              expect(sorted(await findingsOf(db, org, naming(words)))).toEqual(
                sorted(nothing),
              );
              await expect(
                save(db, org, naming(words), { attested: true }),
              ).resolves.toMatchObject({ data: INCOMPLETE });
              await role(db, null);
            }

            await expect(
              findingsOf(db, org, [
                ...simple(org.fund),
                ...holding(org.fund, 5000, one.address),
                ...holding(org.fund, 5000, other.address),
              ]),
            ).resolves.toEqual([]);
          });
        },
      );

      it("counts for neither when the address names one gift and the words another", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const one = await given(org, true);
          const other = await given(org, false);
          await giving.dispute(org, one.stage, disputed(5000));
          await giving.dispute(org, other.stage, disputed(5000));

          expect(
            sorted(
              await findingsOf(db, org, [
                ...simple(org.fund),
                ...holding(org.fund, 5000, {
                  gift_id: one.id,
                  gift_reference: other.id,
                }),
              ]),
            ),
          ).toEqual(
            sorted([
              { reason: "gift_named_twice", line: 3 },
              { reason: TWO, line: 3 },
              missing(one.stage.donation, 5000, org.fund),
              missing(other.stage.donation, 5000, org.fund),
            ]),
          );
        });
      });

      it("stops the approval when the second gift on a line gets a dispute later", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const one = await given(org, true);
          const other = await given(org, false);
          await giving.dispute(org, one.stage, disputed(5000));
          await saved(
            db,
            org,
            [
              ...simple(org.fund),
              ...holding(org.fund, 5000, {
                gift_reference: `${one.stage.donation}, not ${other.id}`,
              }),
            ],
            { attested: true },
          );
          await db.query("SAVEPOINT complete");
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
          await db.query("ROLLBACK TO SAVEPOINT complete");
          await giving.dispute(org, other.stage, disputed(5000));
          await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
        });
      });

      it.each([true, false])(
        "lets a line name one gift twice (posted: %s)",
        async (isPosted) => {
          await inTx(db, async () => {
            const org = await ready();
            const { stage, id } = await given(org, isPosted);
            await giving.dispute(org, stage, disputed(5000));
            await saved(
              db,
              org,
              [
                ...simple(org.fund),
                ...holding(org.fund, 5000, {
                  gift_reference: `${id}, again ${stage.donation}`,
                }),
              ],
              { attested: true },
            );
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it("adds up two lines of one gift in the same Fund, when their words differ", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const { stage, address } = await given(org, true);
          await giving.dispute(org, stage, disputed(5000));

          const two = (first: JsonObject, second: JsonObject, rest = 2000) => [
            ...simple(org.fund),
            ...holding(org.fund, 3000, first),
            ...holding(org.fund, rest, second),
          ];

          const words = (which: string) => ({
            gift_reference: `${which} part of ${stage.donation}`,
          });

          await expect(
            findingsOf(db, org, two(words("First"), words("Second"))),
          ).resolves.toEqual([]);
          await expect(
            findingsOf(db, org, two(words("First"), words("Second"), 2001)),
          ).resolves.toEqual([missing(stage.donation, -1, org.fund)]);
          await expect(
            findingsOf(db, org, two(address, address)),
          ).resolves.toEqual([
            { reason: "gift_repeated", line: 3 },
            { reason: "gift_repeated", line: 5 },
          ]);
        });
      });
    });

    describe("a dispute that Giving hasn't recorded", () => {
      const unrecorded = (stage: Stage) => ({
        reason: "dispute_not_recorded",
        reference: stage.donation,
      });

      const waiting = { ...disputed(1000), worked: false };

      const foreign = { ...disputed(1000), currency: "eur" };

      it.each([
        ["nobody has worked off, of a posted gift", true, waiting, null],
        ["nobody has worked off, of another gift", false, waiting, null],
        [
          "Giving couldn't record, of a posted gift",
          true,
          foreign,
          "needs_review",
        ],
        [
          "Giving couldn't record, of another gift",
          false,
          foreign,
          "needs_review",
        ],
      ] as const)(
        "stops the opening for a message that %s, once and without an amount",
        async (_name, isPosted, told, expected) => {
          await inTx(db, async () => {
            const org = await ready();
            const { stage, id } = await given(org, isPosted);
            await saved(db, org, simple(org.fund), { attested: true });
            const { outcome } = await giving.dispute(org, stage, told);
            expect(outcome).toBe(expected);
            await giving.dispute(org, stage, told);
            await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
            await expect(
              findingsOf(db, org, simple(org.fund)),
            ).resolves.toEqual([unrecorded(stage)]);
            await expect(
              save(db, org, simple(org.fund), { attested: true }),
            ).resolves.toMatchObject({ data: INCOMPLETE });
            await role(db, null);
            await expect(listed(org, simple(org.fund))).resolves.toEqual([
              {
                gift_id: isPosted ? id : null,
                reference: stage.donation,
                gift_date: GIFT_DATE,
                amount: null,
                beyond: 0,
                unrecorded: true,
                parts: [],
              },
            ]);
          });
        },
      );

      it.each([
        ["nobody has worked off", false, null],
        ["Giving still waits with", true, "waiting_for_evidence"],
      ] as const)(
        "stops the opening for messages that %s, about payments Core has no gift for",
        async (_name, worked, expected) => {
          await inTx(db, async () => {
            const org = await ready();
            await saved(db, org, simple(org.fund), { attested: true });

            for (const cents of [1000, 2000]) {
              const { outcome } = await withoutGift(org, {
                ...disputed(cents),
                worked,
              });

              expect(outcome).toBe(expected);
            }

            await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
            await expect(
              findingsOf(db, org, simple(org.fund)),
            ).resolves.toEqual([{ reason: "dispute_not_recorded" }]);
            await expect(
              save(db, org, simple(org.fund), { attested: true }),
            ).resolves.toMatchObject({ data: INCOMPLETE });
            await role(db, null);

            const shown = openingReviewRow.parse(
              await packageAt(db, org, await saved(db, org, simple(org.fund))),
            );

            expect(shown.openDisputes).toEqual([
              {
                giftId: null,
                reference: null,
                giftDate: null,
                amount: null,
                beyond: 0,
                unrecorded: true,
                parts: [],
              },
            ]);
          });
        },
      );

      it("stands beside a disputed gift that Core knows", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const { stage, address } = await given(org, true);
          await giving.dispute(org, stage, disputed(5000));
          await withoutGift(org, waiting);
          await expect(
            findingsOf(db, org, [
              ...simple(org.fund),
              ...holding(org.fund, 5000, address),
            ]),
          ).resolves.toEqual([{ reason: "dispute_not_recorded" }]);
        });
      });

      it("isn't said for a payment without a gift in another currency, and nothing waits for one that began since the opening once Giving gave up", async () => {
        await inTx(db, async () => {
          const org = await ready();
          await withoutGift(org, { ...waiting, currency: "eur" });
          await expect(findingsOf(db, org, simple(org.fund))).resolves.toEqual(
            [],
          );
          await abandoned(org, {
            ...waiting,
            worked: true,
            at: FIRST_MOMENT,
          });
          await expect(findingsOf(db, org, simple(org.fund))).resolves.toEqual(
            [],
          );
          await saved(db, org, simple(org.fund), { attested: true });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it("stands beside the amount of a dispute that is recorded", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const { stage, address } = await given(org, true);
          await giving.dispute(org, stage, disputed(5000));
          await giving.dispute(org, stage, waiting);

          const lines = [
            ...simple(org.fund),
            ...holding(org.fund, 5000, address),
          ];

          expect(sorted(await disputesOf(org, simple(org.fund)))).toEqual(
            sorted([
              unrecorded(stage),
              missing(stage.donation, 5000, org.fund),
            ]),
          );
          await expect(disputesOf(org, lines)).resolves.toEqual([
            unrecorded(stage),
          ]);
          await expect(listed(org, lines)).resolves.toMatchObject([
            {
              amount: 5000,
              unrecorded: true,
              parts: [{ amount: 5000, carried: 5000 }],
            },
          ]);
        });
      });

      it("isn't said for a refund, or for a message since the opening, which stops the approval itself", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const { stage } = await given(org, true);
          await giving.refund(org, stage, {
            status: "succeeded",
            cents: 1000,
            at: EARLY,
            worked: false,
          });
          await expect(disputesOf(org, [])).resolves.toEqual([]);
          await giving.dispute(org, stage, { ...waiting, at: FIRST_MOMENT });
          await expect(disputesOf(org, [])).resolves.toEqual([]);
        });
      });

      it.each([
        ["in another currency", "currency = 'eur'"],
        [
          "dated on the opening date",
          `gift_date = '${FIRST_MOMENT.slice(0, 10)}'`,
        ],
      ])(
        "isn't said for a gift %s, which no opening carries (written by hand)",
        async (_name, change) => {
          await inTx(db, async () => {
            const org = await ready();
            const { stage } = await given(org, false);
            await giving.dispute(org, stage, waiting);
            await expect(disputesOf(org, [])).resolves.toEqual([
              unrecorded(stage),
            ]);
            await byHand(
              `UPDATE public.donations SET ${change} WHERE id = $1`,
              [stage.donation],
            );
            await expect(disputesOf(org, [])).resolves.toEqual([]);
            await expect(listed(org, [])).resolves.toEqual([]);
          });
        },
      );
    });

    describe("a gift that isn't posted", () => {
      async function raiseRefund(stage: Stage, cents: number) {
        await byHand(
          `WITH raised AS (
             UPDATE private.gift_refunds SET amount = $2 WHERE donation_id = $1
             RETURNING tenant_id, first_event_id, amount
           )
           UPDATE public.stripe_connect_events AS e
              SET raw_payload = jsonb_set(e.raw_payload, '{data,object,amount}', to_jsonb(r.amount))
             FROM raised AS r
            WHERE e.tenant_id = r.tenant_id AND e.id = r.first_event_id`,
          [stage.donation, cents],
        );
      }

      it.each([
        ["on its own", 0, 5000, [1666, 3284, 50]],
        ["after a refund", 1501, 750, [250, 493, 7]],
      ] as const)(
        "asks of each Fund what Giving takes when the dispute is lost, %s and with the donor's fee cover",
        async (_name, refunded, cents, shares) => {
          await inTx(db, async () => {
            const org = await ready();
            const { funds, lines } = await threeFunds(org);
            const stage = await giving.given(org, GIVEN, lines);

            if (refunded > 0) {
              await giving.refund(org, stage, {
                status: "succeeded",
                cents: refunded,
                at: BEFORE_THE_DISPUTE,
              });
            }

            const { id } = await giving.dispute(org, stage, disputed(cents));
            const asked = sharedOver(stage.donation, funds, shares);
            expect(sorted(await disputesOf(org, []))).toEqual(sorted(asked));

            const held = funds.flatMap((fund, index) =>
              holding(fund, shares[index] ?? 0, {
                gift_reference: `A dispute, ${stage.donation}`,
              }),
            );

            await saved(db, org, [...simple(org.fund), ...held], {
              attested: true,
            });
            await db.query("SAVEPOINT complete");
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
            await db.query("ROLLBACK TO SAVEPOINT complete");

            await giving.dispute(org, stage, {
              ...disputed(cents, "lost"),
              id,
              at: LATER,
            });
            await giving.clearHolds(org.admin, stage.stageId);
            const { posted_gift_id: gift } = await giving.approve(stage);
            expect(
              sorted(
                (await lostShares(gift, id)).map((share) =>
                  missing(stage.donation, share.cents, share.fund),
                ),
              ),
            ).toEqual(sorted(asked));
          });
        },
      );

      it("refuses the right total in the wrong Fund", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const second = await addFund(db, org);
          const { stage, address } = await given(org, false);
          await giving.dispute(org, stage, disputed(7500));
          expect(
            sorted(await findingsOf(db, org, holding(second, 7500, address))),
          ).toEqual(
            sorted([
              missing(stage.donation, 7500, org.fund),
              missing(stage.donation, -7500, second),
            ]),
          );
        });
      });

      it("counts a line without a Fund for none", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const { stage, address } = await given(org, false);
          await giving.dispute(org, stage, disputed(7500));

          const lines = holding(org.fund, 7500, address).map((line, index) =>
            index === 0 ? { ...line, fund_id: null } : line,
          );

          await expect(disputesOf(org, lines)).resolves.toEqual([
            missing(stage.donation, 7500, org.fund),
          ]);
        });
      });

      it("takes off what an earlier dispute took, before it shares the open one", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const { funds, lines } = await threeFunds(org);
          const stage = await giving.given(org, GIVEN, lines);
          await giving.dispute(org, stage, disputed(1111, "lost"));
          await giving.dispute(org, stage, disputed(566));
          expect(sorted(await disputesOf(org, []))).toEqual(
            sorted(sharedOver(stage.donation, funds, [189, 371, 6])),
          );
        });
      });

      it("asks for what the opening day knew: a refund or a lost dispute since then changes nothing (the refund raised by hand)", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const { stage } = await given(org, false);
          await giving.refund(org, stage, {
            status: "succeeded",
            cents: 2000,
            at: LATER,
          });
          await giving.dispute(org, stage, disputed(7500));
          await raiseRefund(stage, 4000);
          await expect(disputesOf(org, [])).resolves.toEqual([
            missing(stage.donation, 7500, org.fund),
          ]);

          const { lines } = await threeFunds(org);
          const other = await giving.given(org, GIVEN, lines);
          await giving.dispute(org, other, disputed(566));

          const alone = (await disputesOf(org, [])).filter(
            ({ reference }) => reference === other.donation,
          );

          expect(alone).toHaveLength(3);
          await giving.dispute(org, other, {
            ...disputed(1111, "lost"),
            at: LATER,
          });

          const since = (await disputesOf(org, [])).filter(
            ({ reference }) => reference === other.donation,
          );

          expect(sorted(since)).toEqual(sorted(alone));
        });
      });

      it("can't open with the share of a missionary, by Fund or directly, while no Fund was chosen, and still asks for the other Fund's share", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const missionary = await worker(db, org, "standard", "Sam Hills");
          const second = await addFund(db, org);

          const stage = await giving.given(org, GIVEN, [
            { amount: 5000, fund: org.fund },
            { amount: 3000, missionary },
            { amount: 2000, fund: second },
          ]);

          const ownFund = await workerFund(db, org);
          await byHand(
            "UPDATE public.staged_gift_allocations SET fund_id = $2 WHERE staged_gift_id = $1 AND fund_id = $3",
            [stage.stageId, ownFund, second],
          );
          await giving.dispute(org, stage, disputed(1000));

          const stopped = {
            reason: "dispute_without_program_fund",
            amount: 500,
            reference: stage.donation,
          };

          expect(sorted(await disputesOf(org, []))).toEqual(
            sorted([stopped, missing(stage.donation, 500, org.fund)]),
          );

          const lines = [
            ...simple(org.fund),
            ...holding(org.fund, 500, { gift_reference: stage.donation }),
          ];

          const shown = await packageAt(db, org, await saved(db, org, lines));
          expect(shown.findings).toEqual([stopped]);
          expect(JSON.stringify(shown)).not.toMatch(
            new RegExp(`${missionary}|${ownFund}|Sam Hills`, "u"),
          );
        });
      });

      it("asks for no more than the gift still has, and shows the rest (the refund raised by hand)", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const { stage, address } = await given(org, false);
          await giving.refund(org, stage, {
            status: "succeeded",
            cents: 2000,
            at: BEFORE_THE_DISPUTE,
          });
          await giving.dispute(org, stage, disputed(7500));

          await raiseRefund(stage, 6000);
          await expect(disputesOf(org, [])).resolves.toEqual([
            missing(stage.donation, 4000, org.fund),
            above(stage.donation, 3500),
          ]);
          await expect(
            listed(org, holding(org.fund, 4000, address)),
          ).resolves.toMatchObject([
            {
              amount: 7500,
              beyond: 3500,
              parts: [{ amount: 4000, carried: 4000 }],
            },
          ]);

          for (const cents of [10_000, 12_000]) {
            await raiseRefund(stage, cents);
            await expect(disputesOf(org, [])).resolves.toEqual([
              above(stage.donation, 7500),
            ]);
            await expect(listed(org, [])).resolves.toMatchObject([
              { amount: 7500, beyond: 7500, parts: [] },
            ]);
          }
        });
      });

      it("follows staff who change the split, and stops the approval of a package that was complete", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const second = await openFund(org);
          const { stage, address } = await given(org, false);
          await giving.dispute(org, stage, disputed(7500));

          const lines = [
            ...simple(org.fund),
            ...holding(org.fund, 7500, address),
          ];

          await saved(db, org, lines, { attested: true });
          await db.query("SAVEPOINT complete");
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
          await db.query("ROLLBACK TO SAVEPOINT complete");

          outcomeOf(
            await asCaller(
              db,
              org.admin,
              "select public.review_staged_gift_allocations($1,$2,$3::jsonb,$4::timestamptz,$5) as r",
              [
                org.tenant,
                stage.stageId,
                JSON.stringify([
                  { fund_id: org.fund, amount: 6000 },
                  { fund_id: second, amount: 4000 },
                ]),
                await giving.revisionOfStage(stage),
                "The donor's letter names another fund",
              ],
            ),
          );
          await role(db, null);
          await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
          expect(sorted(await disputesOf(org, lines))).toEqual(
            sorted([
              missing(stage.donation, -3000, org.fund),
              missing(stage.donation, 3000, second),
            ]),
          );
        });
      });

      it.each([
        [
          "no rows",
          "DELETE FROM public.staged_gift_allocations WHERE staged_gift_id = $1",
        ],
        [
          "a row without a Fund or a worker",
          `UPDATE public.staged_gift_allocations
              SET intake_format = 'legacy_header', legal_entity_id = NULL, line_number = NULL,
                  is_fee_cover = NULL, fund_id = NULL
            WHERE staged_gift_id = $1`,
        ],
        [
          "rows that don't add up to the gift",
          "UPDATE public.staged_gift_allocations SET amount = amount - 1 WHERE staged_gift_id = $1",
        ],
      ])(
        "takes the total, in any Funds, only when Asym has no complete split: %s (by hand)",
        async (_name, sql) => {
          await inTx(db, async () => {
            const org = await ready();
            const second = await addFund(db, org);
            const { stage, address } = await given(org, false);
            await giving.dispute(org, stage, disputed(7500));

            const split = (rest: number) => [
              ...holding(org.fund, 5000, address),
              ...holding(second, rest, {
                gift_reference: `Dispute ${stage.donation}`,
              }),
            ];

            await expect(
              findingsOf(db, org, split(2500)),
            ).resolves.toHaveLength(2);
            await byHand(sql, [stage.stageId]);
            await expect(disputesOf(org, [])).resolves.toEqual([
              missing(stage.donation, 7500),
            ]);
            await expect(findingsOf(db, org, split(2499))).resolves.toEqual([
              missing(stage.donation, 1),
            ]);
            await expect(findingsOf(db, org, split(2500))).resolves.toEqual([]);
            await expect(listed(org, [])).resolves.toMatchObject([
              {
                parts: [
                  { fund_id: null, without_program_fund: false, amount: 7500 },
                ],
              },
            ]);
          });
        },
      );
    });

    describe("a posted gift", () => {
      it("shares the donor's fee cover as well, as Giving does", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const { funds, lines } = await threeFunds(org);
          const { stage, gift } = await giving.posted(org, GIVEN, lines);
          await giving.refund(org, stage, {
            status: "succeeded",
            cents: 1501,
            at: BEFORE_THE_DISPUTE,
          });
          const { id } = await giving.dispute(org, stage, disputed(750));
          const asked = sharedOver(stage.donation, funds, [250, 492, 8]);
          expect(sorted(await disputesOf(org, []))).toEqual(sorted(asked));
          await giving.dispute(org, stage, {
            ...disputed(750, "lost"),
            id,
            at: LATER,
          });
          expect(
            sorted(
              (await lostShares(gift, id)).map(({ cents, fund }) =>
                missing(stage.donation, cents, fund),
              ),
            ),
          ).toEqual(sorted(asked));
        });
      });

      it("follows the correction staff make, whose pair of entries adds up to nothing, on either side of the opening", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const second = await openFund(org);
          const { stage, gift } = await giving.posted(org, GIVEN);
          await giving.directCorrections(org.admin);
          await giving.correct(org.admin, gift, "fund_correction", {
            fundId: second,
          });
          await role(db, null);
          await expect(
            giving.rows(
              "SELECT amount_delta_cents::int AS cents FROM public.posted_gift_entries WHERE posted_gift_id = $1 ORDER BY 1",
              [gift],
            ),
          ).resolves.toEqual([{ cents: -10_000 }, { cents: 10_000 }]);
          await giving.dispute(org, stage, disputed(7500));

          const asked = [missing(stage.donation, 7500, second)];
          await expect(disputesOf(org, [])).resolves.toEqual(asked);
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          await db.query(
            "ALTER TABLE public.posted_gift_entries DISABLE TRIGGER posted_gift_entries_no_mutate",
          );
          await db.query("SET CONSTRAINTS ALL DEFERRED");
          await byHand(
            "UPDATE public.posted_gift_entries SET effective_at = $2 WHERE posted_gift_id = $1",
            [gift, BEFORE_THE_DISPUTE],
          );
          await expect(disputesOf(org, [])).resolves.toEqual(asked);
          await saved(
            db,
            org,
            [...simple(org.fund), ...holding(second, 7500, { gift_id: gift })],
            { attested: true },
          );
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it("keeps to the account for disputed gifts when a line names two gifts", async () => {
        await inTx(db, async () => {
          const org = await ready();
          const one = await given(org, true);
          const other = await given(org, true);
          await giving.dispute(org, one.stage, disputed(5000));
          await giving.dispute(org, other.stage, disputed(5000));

          const found = await findingsOf(db, org, [
            carried("2400", org.fund, -5000, {
              gift_reference: `${one.id} ${other.id}`,
            }),
            carried(DISPUTED, org.fund, 5000, one.address),
          ]);

          expect(found).toEqual([
            missing(other.stage.donation, 5000, org.fund),
          ]);
        });
      });
    });
  },
);
