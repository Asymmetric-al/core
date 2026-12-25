import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { openingReviewRow } from "../../../../packages/api/src/admin/accounting/opening-rows";
import type { Books } from "../issue-1041/accounting-effects-harness";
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
import { setTaxTimeZone } from "./native-books-harness";
import {
  BANK,
  NET_ASSETS,
  carried,
  changeOfGift,
  findingsOf,
  giftMovedTo,
  giftToFund,
  givingKit,
  open,
  openingOrg,
  packageAt,
  rowsIn,
  save,
  saved,
  simple,
  workerFund,
} from "./openings-harness";

const GIVEN = "2025-06-30T12:00:00Z";

const GIFT_DATE = "2025-06-30";

const EARLY = "2025-10-01T12:00:00Z";

const LAST_MOMENT_BEFORE = `${OPENING}T04:59:59Z`;

const FIRST_MOMENT = `${OPENING}T05:00:00Z`;

const LATER = `${OPENING.slice(0, 4)}-01-20T12:00:00Z`;

const DISPUTED = "1120";

const HELD = "2400";

const APPLIED = { outcome: "applied" };

const INCOMPLETE = { outcome: "refused", reason: "package_unfinished" };

const disputed = (cents: number, status = "needs_response") => ({
  status,
  cents,
  at: EARLY,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: an opening carries every open dispute",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const giving = givingKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function ready() {
      const org = await giving.books({ confirmed: false });
      await openingOrg(db, {}, org);
      await setTaxTimeZone(db, org.entity, "America/New_York");

      return org;
    }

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

    const holding = (fund: string, cents: number, name: JsonObject) => [
      carried(DISPUTED, fund, cents, name),
      carried(NET_ASSETS, fund, -cents),
    ];

    const missing = (
      reference: string,
      amount: number,
      fund?: string,
    ): JsonObject => {
      const asked = { reason: "dispute_not_carried", reference, amount };

      return fund === undefined ? asked : { ...asked, fund_id: fund };
    };

    const only = (findings: JsonObject[]) =>
      findings.filter(({ reference }) => reference !== undefined);

    const disputesOf = async (org: Books, lines: JsonObject[]) =>
      only(await findingsOf(db, org, lines));

    const listed = async (org: Books, lines: JsonObject[]) =>
      rowsIn(
        (await packageAt(db, org, await saved(db, org, lines))).open_disputes,
      );

    const opening = async (org: Books) => {
      const { data } = await open(db, org);
      await role(db, null);

      return data;
    };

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
        ];

        await expect(disputesOf(org, simple(org.fund))).resolves.toEqual([
          missing(stage.donation, 5000, org.fund),
        ]);
        await expect(findingsOf(db, org, lines)).resolves.toEqual([]);
        await expect(listed(org, lines)).resolves.toEqual([
          {
            gift_id: gift,
            reference: stage.donation,
            gift_date: GIFT_DATE,
            amount: 7500,
            beyond: 2500,
            parts: [
              expect.objectContaining({
                fund_id: org.fund,
                of_one_worker: false,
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

    it("asks for nothing when nothing was left of the gift, and still shows it (the gift written off by hand)", async () => {
      await inTx(db, async () => {
        const { org, gift } = await disputedGift(7500);
        await changeOfGift(db, gift, "write_off", -10_000, EARLY);
        await expect(disputesOf(org, [])).resolves.toEqual([]);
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

    it("takes the total of a gift that isn't posted, in whatever Funds the lines say", async () => {
      await inTx(db, async () => {
        const org = await ready();
        const second = await addFund(db, org);
        const stage = await giving.given(org, GIVEN);
        await giving.dispute(org, stage, disputed(7500));

        await expect(findingsOf(db, org, simple(org.fund))).resolves.toEqual([
          {
            reason: "dispute_not_carried",
            amount: 7500,
            reference: stage.donation,
          },
        ]);
        await expect(listed(org, [])).resolves.toEqual([
          {
            gift_id: null,
            reference: stage.donation,
            gift_date: GIFT_DATE,
            amount: 7500,
            beyond: 0,
            parts: [
              {
                fund_id: null,
                fund_name: null,
                of_one_worker: false,
                amount: 7500,
                carried: 0,
              },
            ],
          },
        ]);

        const name = { gift_reference: `A dispute, ${stage.donation}` };

        const split = (first: number, rest: number) => [
          ...holding(org.fund, first, name),
          ...holding(second, rest, name),
        ];

        await expect(disputesOf(org, split(5000, 2499))).resolves.toEqual([
          missing(stage.donation, 1),
        ]);
        await expect(findingsOf(db, org, split(5000, 2500))).resolves.toEqual(
          [],
        );
      });
    });

    it("can't open with the share of a Fund that serves one worker, and never says which Fund", async () => {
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
            reason: "fund_of_one_worker",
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
                of_one_worker: true,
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
            reason: "fund_of_one_worker",
            amount: 3000,
            reference: stage.donation,
          },
        ]);
      });
    });

    it("can't open with the share of a gift given directly to a missionary, says so without naming anyone, and still asks for the other Fund's share", async () => {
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
          reason: "fund_of_one_worker",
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
                of_one_worker: false,
                amount: 3000,
                carried: 3000,
              },
              {
                fund_id: null,
                fund_name: null,
                of_one_worker: true,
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

    it("can't open with a dispute of a gift that went to missionaries alone, by Fund and directly", async () => {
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
          reason: "fund_of_one_worker",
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

    it("reads no more rows for the gifts that have no dispute", async () => {
      await inTx(db, async () => {
        const { org, gift } = await disputedGift(7500);
        const funds = [readRow({ id: org.fund }).id].map(String);

        while (funds.length < 10) {
          funds.push(await addFund(db, org));
        }

        const lines = [
          carried(DISPUTED, org.fund, 7500, { gift_id: gift }),
          ...Array.from({ length: 499 }, (_, index) =>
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
                 'public.donations', 'public.gift_disputes']::regclass[]) AS id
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
          expect(only(rowsIn(readRow(rows[0]).found))).toEqual([]);
          const after = await db.query(tables);

          return {
            took,
            rows:
              readInteger(readRow(after.rows[0]).n) -
              readInteger(readRow(before.rows[0]).n),
          };
        };

        const few = await read();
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
        process.stdout.write(
          `rows read ${few.rows} and ${many.rows}, ${Math.round(few.took)} and ${Math.round(many.took)} ms\n`,
        );
        expect(few.rows).toBeGreaterThan(0);
        expect(many.rows).toBeLessThanOrEqual(few.rows + 10);
        expect(many.took).toBeLessThan(2000);
      });
    }, 60_000);
  },
);
