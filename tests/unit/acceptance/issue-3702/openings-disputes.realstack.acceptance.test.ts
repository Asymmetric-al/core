import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { openingReviewRow } from "../../../../packages/api/src/admin/accounting/opening-rows";
import { readInteger, readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";
import { addFund } from "./chart-of-accounts-harness";
import { OPENING } from "./native-books-answers";
import {
  APPLIED,
  DISPUTED,
  EARLY,
  FIRST_MOMENT,
  GIFT_DATE,
  GIVEN,
  HELD,
  INCOMPLETE,
  LAST_MOMENT_BEFORE,
  LATER,
  OWED,
  disputed,
  disputesKit,
  ofGifts,
} from "./openings-disputes-harness";
import {
  BANK,
  NET_ASSETS,
  carried,
  changeOfGift,
  findingsOf,
  giftMovedTo,
  giftToFund,
  packageAt,
  rowsIn,
  save,
  saved,
  simple,
  workerFund,
} from "./openings-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: an opening carries every open dispute",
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
    } = disputesKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function disputedGift(
      cents: number,
      split: readonly [number, number] = [10_000, 0],
    ) {
      const org = await ready();
      const second = await addFund(db, org);
      const [first, rest] = split;

      const { stage, gift } = await giving.posted(
        org,
        GIVEN,
        [
          { amount: first, fund: org.fund },
          { amount: rest, fund: second },
        ].filter(({ amount }) => amount > 0),
      );

      const dispute = async (amount: number) =>
        await giving.dispute(org, stage, disputed(amount));

      if (cents > 0) {
        await dispute(cents);
      }

      return { org, second, stage, gift, dispute };
    }

    it("can't be stated as complete or approved without the line, and opens with it", async () => {
      await inTx(db, async () => {
        const { org, gift, stage } = await disputedGift(7500);
        const without = simple(org.fund);
        await expect(findingsOf(db, org, without)).resolves.toEqual([
          {
            reason: "dispute_not_carried",
            fund_id: org.fund,
            amount: 7500,
            reference: stage.donation,
          },
        ]);
        await expect(
          save(db, org, without, { attested: true }),
        ).resolves.toMatchObject({ data: INCOMPLETE });
        await role(db, null);

        await saved(
          db,
          org,
          [...without, ...holding(org.fund, 7500, { gift_id: gift })],
          { attested: true },
        );
        await expect(opening(org)).resolves.toMatchObject(APPLIED);
      });
    });

    it.each([
      ["too little", 7499, 1],
      ["too much", 7501, -1],
      ["nothing but a line of 0.00", 0, 7500],
      ["the credit side", -7500, 15_000],
    ])("refuses %s", async (_name, cents, amount) => {
      await inTx(db, async () => {
        const { org, gift, stage } = await disputedGift(7500);

        const line = {
          ...carried(DISPUTED, org.fund, cents, { gift_id: gift }),
          closing_balance: 7500,
          reason: "Settled.",
        };

        await expect(disputesOf(org, [line])).resolves.toEqual([
          missing(stage.donation, amount, org.fund),
        ]);
      });
    });

    it("counts only the account for disputed gifts, and every way to name the gift", async () => {
      await inTx(db, async () => {
        const { org, gift, stage } = await disputedGift(7500);

        const naming = async (name: JsonObject, account = DISPUTED) =>
          await disputesOf(org, [
            carried(account, org.fund, account === HELD ? -7500 : 7500, name),
          ]);

        for (const name of [
          { gift_id: gift },
          { gift_id: stage.donation },
          { gift_reference: gift.toUpperCase() },
          { gift_reference: `Dispute of ${stage.donation.toUpperCase()}` },
        ]) {
          await expect(naming(name)).resolves.toEqual([]);
        }

        await expect(naming({ gift_id: gift }, HELD)).resolves.toEqual([
          missing(stage.donation, 7500, org.fund),
        ]);
        await expect(
          naming({ gift_reference: "Another dispute" }),
        ).resolves.toHaveLength(1);
      });
    });

    it("refuses the right total in the wrong Fund, once for each Fund", async () => {
      await inTx(db, async () => {
        const { org, gift, second, stage } = await disputedGift(7500);

        const found = await disputesOf(org, [
          carried(DISPUTED, second, 7500, { gift_id: gift }),
        ]);

        expect(found).toHaveLength(2);
        expect(found).toEqual(
          expect.arrayContaining([
            missing(stage.donation, 7500, org.fund),
            missing(stage.donation, -7500, second),
          ]),
        );
      });
    });

    it("shares a dispute as the specification does: 60.00 and 3.00 left, 21.00 disputed", async () => {
      await inTx(db, async () => {
        const { org, gift, second, stage, dispute } = await disputedGift(
          0,
          [10_000, 300],
        );

        await changeOfGift(db, gift, "correction_delta", -4000, EARLY);
        await dispute(2100);

        const sharing = async (first: number, rest: number) =>
          await disputesOf(org, [
            carried(DISPUTED, org.fund, first, { gift_id: gift }),
            carried(DISPUTED, second, rest, { gift_id: gift }),
          ]);

        await expect(sharing(2000, 100)).resolves.toEqual([]);

        const wrong = await sharing(2039, 61);
        expect(wrong).toHaveLength(2);
        expect(wrong).toEqual(
          expect.arrayContaining([
            missing(stage.donation, -39, org.fund),
            missing(stage.donation, 39, second),
          ]),
        );
      });
    });

    it("shares an older hold over the cents left after an uneven refund", async () => {
      await inTx(db, async () => {
        const { org, gift, stage } = await disputedGift(0, [5000, 5000]);
        await giving.refund(org, stage, {
          status: "succeeded",
          cents: 1,
          at: "2025-09-01T12:00:00Z",
        });
        await role(db, null);

        const { rows } = await db.query(
          `SELECT l.line_number, (s.shares ->> l.id::text)::int AS held
             FROM public.posted_gift_lines AS l
             CROSS JOIN (SELECT private.accounting_opening_dispute_shares(
               $1,$2,$3,$4,9999,'{}'::jsonb) AS shares) AS s
            WHERE l.tenant_id=$1 AND l.posted_gift_id=$3 ORDER BY l.line_number`,
          [org.tenant, org.entity, gift, OPENING],
        );

        expect(rows).toEqual([
          { line_number: 1, held: 4999 },
          { line_number: 2, held: 5000 },
        ]);
      });
    });

    it.each([
      [[6000, 4000], 1000, 5000],
      [[3333, 6667], 101, 777],
      [[5000, 5000], 1, 4999],
    ] as const)(
      "asks for exactly what Giving takes from a gift of %j when the dispute is lost, after a refund of %i",
      async (split, refunded, cents) => {
        await inTx(db, async () => {
          const { org, gift, second, stage } = await disputedGift(0, split);
          await giving.refund(org, stage, {
            status: "succeeded",
            cents: refunded,
            at: "2025-09-01T12:00:00Z",
          });

          const { id } = await giving.dispute(org, stage, disputed(cents));
          const found = await disputesOf(org, []);
          expect(found).toHaveLength(2);
          await giving.dispute(org, stage, {
            ...disputed(cents, "lost"),
            id,
            at: LATER,
          });
          await role(db, null);

          const taken = await giving.rows(
            `SELECT l.fund_id, sum(-e.amount_delta_cents)::int AS cents
               FROM public.posted_gift_entries e
               JOIN public.posted_gift_lines l ON l.id = e.posted_gift_line_id
              WHERE e.posted_gift_id = $1 AND e.entry_kind = 'dispute_reversal'
              GROUP BY l.fund_id`,
            [gift],
          );

          expect(taken).toHaveLength(2);
          expect(found).toEqual(
            expect.arrayContaining(
              [org.fund, second].map((fund) =>
                missing(
                  stage.donation,
                  readInteger(
                    readRow(taken.find((row) => readRow(row).fund_id === fund))
                      .cents,
                  ),
                  fund,
                ),
              ),
            ),
          );
        });
      },
    );

    it("adds up two open disputes of one gift", async () => {
      await inTx(db, async () => {
        const { org, gift, stage, dispute } = await disputedGift(3000);
        await dispute(4500);
        await expect(
          giving.rows(
            "SELECT status FROM public.gift_disputes WHERE donation_id = $1",
            [stage.donation],
          ),
        ).resolves.toEqual([{ status: "open" }, { status: "open" }]);

        const naming = async (cents: number) =>
          await disputesOf(org, [
            carried(DISPUTED, org.fund, cents, { gift_id: gift }),
          ]);

        await expect(naming(3000)).resolves.toEqual([
          missing(stage.donation, 4500, org.fund),
        ]);
        await expect(naming(7500)).resolves.toEqual([]);
        await expect(
          listed(org, [carried(DISPUTED, org.fund, 7500, { gift_id: gift })]),
        ).resolves.toEqual([]);
        await expect(listed(org, [])).resolves.toMatchObject([
          { amount: 7500, beyond: 0, parts: [{ amount: 7500, carried: 0 }] },
        ]);
      });
    });

    it("asks for no more than the gift still has, shows the rest, and opens (the gift reduced by hand)", async () => {
      await inTx(db, async () => {
        const { org, gift, stage } = await disputedGift(7500);
        await changeOfGift(db, gift, "write_off", -5000, EARLY);

        const lines = [
          ...simple(org.fund),
          ...holding(org.fund, 5000, { gift_id: gift }),
          carried(OWED, org.fund, 2500, { gift_id: gift }),
          carried(NET_ASSETS, org.fund, -2500),
        ];

        await expect(disputesOf(org, simple(org.fund))).resolves.toEqual([
          missing(stage.donation, 5000, org.fund),
          above(stage.donation, 2500),
        ]);
        await expect(findingsOf(db, org, lines)).resolves.toEqual([]);
        await expect(listed(org, lines)).resolves.toEqual([
          {
            gift_id: gift,
            reference: stage.donation,
            gift_date: GIFT_DATE,
            amount: 7500,
            beyond: 2500,
            unrecorded: false,
            parts: [
              expect.objectContaining({
                fund_id: org.fund,
                without_program_fund: false,
                amount: 5000,
                carried: 5000,
              }),
            ],
          },
        ]);
        await saved(db, org, lines, { attested: true });
        await expect(opening(org)).resolves.toMatchObject(APPLIED);
      });
    });

    it("asks for no line of the gift when nothing was left of it, and still shows it (the gift written off by hand)", async () => {
      await inTx(db, async () => {
        const { org, gift, stage } = await disputedGift(7500);
        await changeOfGift(db, gift, "write_off", -10_000, EARLY);
        await expect(disputesOf(org, [])).resolves.toEqual([
          above(stage.donation, 7500),
        ]);
        await expect(listed(org, [])).resolves.toMatchObject([
          { gift_id: gift, amount: 7500, beyond: 7500, parts: [] },
        ]);
      });
    });

    it("follows an old change that names no line as Giving does (written by hand)", async () => {
      await inTx(db, async () => {
        const { org, gift, second, stage } = await disputedGift(
          3000,
          [6000, 4000],
        );

        await role(db, null);
        await allowOlderEntriesWithoutLine(db);
        await changeOfGift(db, gift, "correction_delta", -5000, EARLY, null);
        await changeOfGift(db, gift, "correction_delta", -5000, LATER, null);

        const found = await disputesOf(org, []);
        expect(found).toHaveLength(2);
        expect(found).toEqual(
          expect.arrayContaining([
            missing(stage.donation, 1800, org.fund),
            missing(stage.donation, 1200, second),
          ]),
        );

        const shown = await packageAt(db, org, await saved(db, org, []));
        expect(
          rowsIn(shown.gifts_before)
            .map(({ amount }) => Number(amount))
            .toSorted((one, other) => one - other),
        ).toEqual([2000, 3000]);
      });
    });

    it("follows a gift that was corrected to another Fund before the opening", async () => {
      await inTx(db, async () => {
        const { org, gift, second, stage } = await disputedGift(7500);
        await giftMovedTo(db, org.admin, gift, second);
        await expect(
          disputesOf(org, [carried(DISPUTED, second, 7500, { gift_id: gift })]),
        ).resolves.toEqual([]);
        await expect(disputesOf(org, [])).resolves.toEqual([
          missing(stage.donation, 7500, second),
        ]);
      });
    });

    it("can't open with the share of a missionary's own Fund while no Fund was chosen for them, and never says which one", async () => {
      await inTx(db, async () => {
        const { org, gift, second, stage } = await disputedGift(
          5000,
          [6000, 4000],
        );

        const ownFund = await workerFund(db, org);
        await giftMovedTo(db, org.admin, gift, ownFund);

        const lines = [
          ...simple(org.fund),
          ...holding(second, 2000, { gift_id: gift }),
        ];

        const shown = await packageAt(db, org, await saved(db, org, lines));
        expect(shown.findings).toEqual([
          {
            reason: "dispute_without_program_fund",
            amount: 3000,
            reference: stage.donation,
          },
        ]);
        expect(shown.open_disputes).toMatchObject([
          {
            parts: [
              { fund_id: second, amount: 2000, carried: 2000 },
              {
                fund_id: null,
                fund_name: null,
                without_program_fund: true,
                amount: 3000,
              },
            ],
          },
        ]);
        expect(
          JSON.stringify([shown.findings, shown.open_disputes]),
        ).not.toContain(ownFund);
        expect(JSON.stringify(shown)).not.toContain("Worker of the north");
        await expect(
          disputesOf(org, [
            carried(DISPUTED, ownFund, 3000, { gift_id: gift }),
            carried(DISPUTED, second, 2000, { gift_id: gift }),
          ]),
        ).resolves.toEqual([
          {
            reason: "dispute_without_program_fund",
            amount: 3000,
            reference: stage.donation,
          },
        ]);
      });
    });

    it("can't open with the share of a missionary for whom no Fund was chosen, says so without naming anyone, and still asks for the other Fund's share", async () => {
      await inTx(db, async () => {
        const org = await ready();

        const missionary = await worker(
          db,
          org,
          "standard",
          "Sam of the hills",
        );

        const { stage, gift } = await giving.posted(org, GIVEN, [
          { amount: 6000, fund: org.fund },
          { amount: 4000, missionary },
        ]);

        await giving.dispute(org, stage, disputed(5000));

        const stopped = {
          reason: "dispute_without_program_fund",
          amount: 2000,
          reference: stage.donation,
        };

        const naming = async (cents: number) =>
          await disputesOf(org, [
            carried(DISPUTED, org.fund, cents, { gift_id: gift }),
          ]);

        await expect(naming(3000)).resolves.toEqual([stopped]);

        for (const [cents, amount] of [
          [2999, 1],
          [5000, -2000],
        ] as const) {
          const found = await naming(cents);
          expect(found).toHaveLength(2);
          expect(found).toEqual(
            expect.arrayContaining([
              stopped,
              missing(stage.donation, amount, org.fund),
            ]),
          );
        }

        const lines = [
          ...simple(org.fund),
          ...holding(org.fund, 3000, { gift_id: gift }),
        ];

        await expect(
          save(db, org, lines, { attested: true }),
        ).resolves.toMatchObject({ data: INCOMPLETE });
        const shown = await packageAt(db, org, await saved(db, org, lines));
        expect(shown.findings).toEqual([stopped]);
        expect(shown.open_disputes).toMatchObject([
          {
            beyond: 0,
            parts: [
              {
                fund_id: org.fund,
                without_program_fund: false,
                amount: 3000,
                carried: 3000,
              },
              {
                fund_id: null,
                fund_name: null,
                without_program_fund: true,
                amount: 2000,
                carried: 0,
              },
            ],
          },
        ]);
        expect(JSON.stringify(shown)).not.toContain(missionary);
        expect(JSON.stringify(shown)).not.toContain("Sam of the hills");
      });
    });

    it("can't open with a dispute of a gift that went to missionaries alone, by Fund and directly, while no Fund was chosen", async () => {
      await inTx(db, async () => {
        const org = await ready();

        const missionary = await worker(db, org, "standard");

        const { stage, gift } = await giving.posted(org, GIVEN, [
          { amount: 6000, fund: org.fund },
          { amount: 4000, missionary },
        ]);

        await giftMovedTo(db, org.admin, gift, await workerFund(db, org));
        await giving.dispute(org, stage, disputed(5000));

        const stopped = {
          reason: "dispute_without_program_fund",
          amount: 5000,
          reference: stage.donation,
        };

        await expect(findingsOf(db, org, simple(org.fund))).resolves.toEqual([
          stopped,
        ]);
        await expect(
          disputesOf(org, [
            carried(DISPUTED, org.fund, 5000, { gift_id: gift }),
          ]),
        ).resolves.toEqual(
          expect.arrayContaining([
            stopped,
            missing(stage.donation, -5000, org.fund),
          ]),
        );
      });
    });

    it("lets the page read earlier gifts given directly to a missionary, as money without a Fund", async () => {
      await inTx(db, async () => {
        const org = await ready();

        const missionary = await worker(db, org, "standard");
        await giving.posted(org, GIVEN, [
          { amount: 6000, fund: org.fund },
          { amount: 4000, missionary },
        ]);

        const shown = openingReviewRow.parse(
          await packageAt(db, org, await saved(db, org, simple(org.fund))),
        );

        expect(
          shown.giftsBefore.map(({ fundId, gifts, amount }) => [
            fundId,
            gifts,
            amount,
          ]),
        ).toEqual([
          [org.fund, 1, 6000],
          [null, 1, 4000],
        ]);
      });
    });

    it("stops the approval when a dispute from before the opening is recorded after the package was stated as complete", async () => {
      await inTx(db, async () => {
        const { org, dispute } = await disputedGift(0);
        await saved(db, org, simple(org.fund), { attested: true });
        await db.query("SAVEPOINT complete");
        await expect(opening(org)).resolves.toMatchObject(APPLIED);
        await db.query("ROLLBACK TO SAVEPOINT complete");
        await dispute(100);
        await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
      });
    });

    it.each(["lost", "won", "warning_needs_response", "warning_closed"])(
      "asks nothing for a dispute that is %s",
      async (status) => {
        await inTx(db, async () => {
          const { org, stage } = await disputedGift(0);
          await giving.dispute(org, stage, disputed(7500, status));
          await saved(db, org, simple(org.fund), { attested: true });
          await expect(listed(org, [])).resolves.toEqual([]);
          await saved(db, org, simple(org.fund), { attested: true });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      },
    );

    it("goes by the day the dispute began, however new its last message is", async () => {
      await inTx(db, async () => {
        const { org, stage } = await disputedGift(0);
        await giving.dispute(org, stage, {
          ...disputed(1000, "under_review"),
          created: LAST_MOMENT_BEFORE,
          at: LATER,
        });
        const { stage: other } = await giving.posted(org, GIVEN);
        await giving.dispute(org, other, {
          ...disputed(2000),
          created: FIRST_MOMENT,
          at: LATER,
        });
        await expect(disputesOf(org, [])).resolves.toEqual([
          missing(stage.donation, 1000, org.fund),
        ]);
      });
    });

    describe("an inquiry that became a dispute", () => {
      const inquiry = {
        ...disputed(1000, "warning_needs_response"),
        created: EARLY,
      };

      const became = async (at: string, first = inquiry) => {
        const { org, stage } = await disputedGift(0);
        const { id } = await giving.dispute(org, stage, first);

        for (const told of [
          { ...disputed(1000), at },
          { ...disputed(1000, "under_review"), at: LATER },
        ]) {
          await giving.dispute(org, stage, { ...told, id, created: EARLY });
        }

        return { org, stage };
      };

      it("asks for no line when it held no money before the opening, and leaves the dispute to the new books", async () => {
        await inTx(db, async () => {
          const { org } = await became(FIRST_MOMENT);
          await expect(disputesOf(org, [])).resolves.toEqual([]);
          await saved(db, org, simple(org.fund), { attested: true });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it("does the same after the inquiry was closed", async () => {
        await inTx(db, async () => {
          const { org } = await became(FIRST_MOMENT, {
            ...inquiry,
            status: "warning_closed",
          });

          await expect(disputesOf(org, [])).resolves.toEqual([]);
          await saved(db, org, simple(org.fund), { attested: true });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it("finds its messages through their own index, not by reading every message of the account", async () => {
        await inTx(db, async () => {
          const { org } = await became(FIRST_MOMENT);
          const dayAfter = `${OPENING.slice(0, 8)}02`;
          await role(db, null);
          await db.query(
            `INSERT INTO public.stripe_connect_events
               (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at,
                payload_sha256, raw_payload, processing_status, processing_outcome)
             SELECT $1::uuid, 'evt_' || md5($1::text || kind || n), kind, false, $2, now(), repeat('a', 64),
                    jsonb_build_object('data', jsonb_build_object('object', jsonb_build_object('id', 'dp_other' || n))),
                    'processed', '{}'
               FROM generate_series(1, 3000) AS n, unnest(ARRAY['payment_intent.succeeded', 'charge.dispute.updated']) AS kind
              WHERE kind = 'payment_intent.succeeded' OR n <= 500`,
            [org.tenant, org.account],
          );
          await db.query("ANALYZE public.stripe_connect_events");
          await db.query("DISCARD PLANS");
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );

          const read = async () => {
            const { rows } = await db.query(
              `SELECT pg_stat_get_xact_numscans(indexrelid)::int AS scans,
                      pg_stat_get_xact_tuples_returned(indexrelid)::int AS entries
                 FROM pg_index
                WHERE indexrelid = 'public.stripe_connect_events_reversal_messages_idx'::regclass
                  AND indisvalid`,
            );

            const { scans, entries } = readRow(rows[0]);

            return [readInteger(scans), readInteger(entries)];
          };

          const [scans = 0, entries = 0] = await read();

          const { rows } = await db.query(
            "SELECT opened_on::text AS day FROM private.accounting_gift_disputes($1, $2, $3)",
            [org.tenant, org.entity, dayAfter],
          );

          expect(rows).toEqual([{ day: FIRST_MOMENT.slice(0, 10) }]);
          const [scansNow = 0, entriesNow = 0] = await read();
          expect(scansNow - scans).toBe(1);
          expect(entriesNow - entries).toBeLessThan(100);
        });
      });

      it("asks for the line when it became one before the opening, however new its last message is", async () => {
        await inTx(db, async () => {
          const { org, stage } = await became(LAST_MOMENT_BEFORE);
          await expect(disputesOf(org, [])).resolves.toEqual([
            missing(stage.donation, 1000, org.fund),
          ]);
        });
      });
    });

    it("lets old books that never had the dispute carry it, with a closing balance of 0 and a reason", async () => {
      await inTx(db, async () => {
        const { org, gift } = await disputedGift(7500);

        const added = (account: string, balance: number, extra = {}) => ({
          ...carried(account, org.fund, balance, extra),
          closing_balance: 0,
          reason: "The old books showed this money in the bank.",
        });

        await saved(
          db,
          org,
          [
            added(DISPUTED, 7500, { gift_id: gift }),
            {
              ...carried(BANK, org.fund, 2500),
              closing_balance: 10_000,
              reason: "The provider took it for a dispute.",
            },
            carried(NET_ASSETS, org.fund, -10_000),
          ],
          { attested: true },
        );
        await expect(opening(org)).resolves.toMatchObject(APPLIED);
      });
    });

    it("lets a line carry a dispute that Asym doesn't know", async () => {
      await inTx(db, async () => {
        const { org } = await disputedGift(0);
        const { gift: quiet } = await giving.posted(org, GIVEN);
        await saved(
          db,
          org,
          [
            carried(DISPUTED, org.fund, 1200, {
              gift_reference: "Another processor, case 12",
            }),
            carried(DISPUTED, org.fund, 300, { gift_id: quiet }),
            carried(NET_ASSETS, org.fund, -1500),
          ],
          { attested: true },
        );
        await expect(opening(org)).resolves.toMatchObject(APPLIED);
      });
    });

    it("leaves out a dispute in another currency, which these books can't hold (written by hand)", async () => {
      await inTx(db, async () => {
        const org = await ready();
        const stage = await giving.given(org, GIVEN);
        await giving.dispute(org, stage, disputed(7500));
        await expect(listed(org, [])).resolves.toHaveLength(1);
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          "UPDATE public.gift_disputes SET currency = 'eur' WHERE donation_id = $1",
          [stage.donation],
        );
        await db.query("SET LOCAL session_replication_role = origin");
        await expect(listed(org, [])).resolves.toEqual([]);
        await expect(disputesOf(org, [])).resolves.toEqual([]);
      });
    });

    it("counts each requested gift once and only before the opening day", async () => {
      await inTx(db, async () => {
        const org = await ready();
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);
        const gift = await giftToFund(db, org, org.fund, GIFT_DATE);
        const onTheDay = await giftToFund(db, org, org.fund, "2026-01-01");
        await giftToFund(db, org, org.fund, GIFT_DATE);

        const balances = async (ids: string[]) => {
          const { rows } = await db.query(
            `SELECT posted_gift_id, amount::int AS cents
               FROM private.accounting_gifts_left($1, $2, DATE '2026-01-01', $3)`,
            [org.tenant, org.entity, ids],
          );

          return rowsIn(rows);
        };

        await expect(balances([])).resolves.toEqual([]);
        await expect(balances([gift, gift, onTheDay])).resolves.toEqual([
          { posted_gift_id: gift, cents: 5000 },
        ]);
      });
    });

    it("reads no more rows for the gifts that have no dispute, beside 50 that have one", async () => {
      await inTx(db, async () => {
        const { org, gift } = await disputedGift(7500);
        const funds = [readRow({ id: org.fund }).id].map(String);

        while (funds.length < 10) {
          funds.push(await addFund(db, org));
        }

        const others: JsonObject[] = [];

        while (others.length < 49) {
          const other =
            others.length % 2 === 0
              ? await giving.given(org, GIVEN)
              : (await giving.posted(org, GIVEN)).stage;

          await giving.dispute(org, other, disputed(100));
          others.push(
            carried(DISPUTED, org.fund, 100, {
              gift_reference: other.donation,
            }),
          );
        }

        const lines = [
          carried(DISPUTED, org.fund, 7500, { gift_id: gift }),
          ...others,
          ...Array.from({ length: 450 }, (_, index) =>
            carried(HELD, funds[index % 10] ?? org.fund, -1, {
              gift_reference: `Case ${index}`,
            }),
          ),
        ];

        const preparation = await saved(db, org, lines);
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const read = async () => {
          const tables = `WITH asked AS (
               SELECT unnest(ARRAY['public.posted_gifts', 'public.posted_gift_lines',
                 'public.posted_gift_entries', 'public.posted_gift_successors',
                 'public.donations', 'public.gift_disputes', 'public.staged_gifts',
                 'public.staged_gift_allocations', 'private.gift_refunds']::regclass[]) AS id
             ), counted AS (
               SELECT id FROM asked
               UNION ALL
               SELECT i.indexrelid FROM asked JOIN pg_index i ON i.indrelid = asked.id
             )
             SELECT sum(pg_stat_get_xact_tuples_returned(id)
                      + pg_stat_get_xact_tuples_fetched(id))::int AS n FROM counted`;

          const before = await db.query(tables);
          await db.query("DISCARD PLANS");
          const started = performance.now();

          const { rows } = await db.query(
            `SELECT private.native_package_findings($1, $2, p.content::jsonb -> 'answers') AS found
               FROM private.accounting_native_preparations p
              WHERE p.tenant_id = $1 AND p.legal_entity_id = $2 AND p.preparation = $3`,
            [org.tenant, org.entity, preparation],
          );

          const took = performance.now() - started;
          expect(ofGifts(rowsIn(readRow(rows[0]).found))).toEqual([]);
          const after = await db.query(tables);

          return {
            took,
            rows:
              readInteger(readRow(after.rows[0]).n) -
              readInteger(readRow(before.rows[0]).n),
          };
        };

        const genericRead = async () => {
          await db.query("SET LOCAL plan_cache_mode = force_generic_plan");
          const result = await read();
          await db.query("SET LOCAL plan_cache_mode = DEFAULT");

          return result;
        };

        const few = await read();
        const genericFew = await genericRead();
        const model = await giftToFund(db, org, org.fund, GIFT_DATE);
        await db.query(
          `WITH gift AS (
             INSERT INTO public.posted_gifts
               (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
                amount, fee_cover_amount_cents, currency, gift_date, receipt_eligibility, posted_by_mode)
             SELECT gen_random_uuid(), g.tenant_id, 'manual:' || gen_random_uuid(), g.posting_kind,
                    g.donor_id, g.legal_entity_id, g.amount, 0, g.currency, g.gift_date,
                    g.receipt_eligibility, g.posted_by_mode
               FROM public.posted_gifts g, generate_series(1, 3000)
              WHERE g.id = $1
             RETURNING *
           )
           INSERT INTO public.posted_gift_lines
             (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount)
           SELECT tenant_id, id, legal_entity_id, currency, 1, $2, amount FROM gift`,
          [model, org.fund],
        );
        await db.query("ANALYZE public.posted_gifts, public.posted_gift_lines");
        const many = await read();
        const genericMany = await genericRead();
        process.stdout.write(
          `rows read ${few.rows} and ${many.rows}, ${Math.round(few.took)} and ${Math.round(many.took)} ms\n`,
        );
        process.stdout.write(
          `generic plan read ${genericFew.rows} and ${genericMany.rows} rows in ${Math.round(genericFew.took)} and ${Math.round(genericMany.took)} ms\n`,
        );
        expect(few.rows).toBeGreaterThan(0);
        expect(many.rows).toBeLessThanOrEqual(few.rows + 10);
        expect(many.took).toBeLessThan(2000);
        expect(genericFew.rows).toBeGreaterThan(0);
        expect(genericMany.rows).toBeLessThanOrEqual(genericFew.rows + 10);
        expect(genericMany.took).toBeLessThan(2000);
      });
    }, 60_000);
  },
);
