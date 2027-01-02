import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { openingReviewRow } from "../../../../packages/api/src/admin/accounting/opening-rows";
import {
  mappingOf,
  resolve,
  setFundOpen,
} from "../issue-1055/fund-mapping-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { OPENING } from "./native-books-answers";
import {
  APPLIED,
  CHANGED,
  INCOMPLETE,
  OWED,
  disputed,
} from "./openings-disputes-harness";
import {
  BANK,
  NET_ASSETS,
  carried,
  changeOfGift,
  findingsOf,
  packageAt,
  rowsIn,
  save,
  saved,
  simple,
} from "./openings-harness";
import { WAYS, programFundKit } from "./openings-program-fund-harness";
import type { Example, Named } from "./openings-program-fund-harness";

const EXAMPLES: Example[] = [
  {
    name: "1: the whole gift is for one missionary",
    lines: [["Ada", 10_000]],
    mapped: { Ada: "Field" },
    disputed: 10_000,
    right: { Field: 10_000 },
    wrong: {},
    found: { Field: 10_000 },
  },
  {
    name: "2: the odd cent goes to the first line, a Fund",
    lines: [
      ["General", 5000],
      ["Ada", 5000],
    ],
    mapped: { Ada: "Field" },
    disputed: 2501,
    right: { General: 1251, Field: 1250 },
    wrong: { General: 1250, Field: 1250 },
    found: { General: 1 },
  },
  {
    name: "2: the odd cent goes to the first line, a missionary",
    lines: [
      ["Ada", 5000],
      ["General", 5000],
    ],
    mapped: { Ada: "Field" },
    disputed: 2501,
    right: { Field: 1251, General: 1250 },
    wrong: { Field: 1250, General: 1250 },
    found: { Field: 1 },
  },
  {
    name: "3: two missionaries share a Fund, and the split comes before the sum",
    lines: [
      ["Relief", 5000],
      ["Ada", 3000],
      ["Ben", 2000],
    ],
    mapped: { Ada: "Field", Ben: "Field" },
    disputed: 3333,
    right: { Relief: 1666, Field: 1667 },
    wrong: { Relief: 1667, Field: 1666 },
    found: { Relief: -1, Field: 1 },
  },
  {
    name: "4: the missionary's gifts go to the Fund that the gift names too",
    lines: [
      ["Relief", 6000],
      ["Ada", 4000],
    ],
    mapped: { Ada: "Relief" },
    disputed: 8000,
    right: { Relief: 8000 },
    wrong: { Relief: 4800 },
    found: { Relief: 3200 },
  },
  {
    name: "5: a gift that isn't posted, with fee cover and a refund",
    lines: [
      ["Relief", 6000],
      ["Ada", 4000],
      ["Operating", 300],
    ],
    mapped: { Ada: "Field" },
    disputed: 8300,
    refunded: 2000,
    waits: true,
    right: { Relief: 4835, Field: 3223, Operating: 242 },
    wrong: { Relief: 4835, Operating: 242 },
    found: { Field: 3223 },
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the share of a missionary in an open dispute stands in the program Fund",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      giving,
      missing,
      disputesOf,
      holding,
      above,
      listed,
      opening,
      world,
      inFunds,
      asked,
      balancesOf,
      inOrder,
      givenBy,
      receivables,
      audited,
      correctedOn,
      removeWorkers,
    } = programFundKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    describe.each(WAYS)("given %s", (way) => {
      it.each(EXAMPLES)("example $name", async (example) => {
        await inTx(db, async () => {
          const at = await world(way);
          await at.map(example.mapped);
          const { stage, name } = await givenBy(at, example);
          await giving.dispute(at.org, stage, disputed(example.disputed));

          const short = balancesOf(at, example.wrong, name);
          expect(inOrder(await findingsOf(db, at.org, short))).toEqual(
            inOrder(asked(at, stage.donation, example.found)),
          );
          await expect(
            save(db, at.org, short, { attested: true }),
          ).resolves.toMatchObject({ data: INCOMPLETE });
          await role(db, null);

          const raw = await packageAt(
            db,
            at.org,
            await saved(db, at.org, short),
          );

          at.givesNobodyAway(raw, [raw.findings, raw.open_disputes]);
          const shown = openingReviewRow.parse(raw);

          expect(
            new Map(
              shown.openDisputes.flatMap(({ parts }) =>
                parts.map(({ fundId, amount }) => [fundId, amount]),
              ),
            ),
          ).toEqual(new Map(inFunds(at, example.right)));

          const complete = balancesOf(at, example.right, name);
          await expect(findingsOf(db, at.org, complete)).resolves.toEqual([]);
          await expect(listed(at.org, complete)).resolves.toEqual([]);
          await saved(db, at.org, complete, { attested: true });
          const answer = await opening(at.org);
          expect(answer).toMatchObject(APPLIED);
          at.givesNobodyAway(answer);
          at.givesNobodyAway(await audited(at.org));
          await expect(receivables(at.org)).resolves.toEqual(
            new Map(inFunds(at, example.right)),
          );
        });
      });

      it("example 6: a mapping that changes after the package was complete stops the approval", async () => {
        await inTx(db, async () => {
          const at = await world(way);
          await at.map({ Ada: "Field" });

          const { stage, name } = await givenBy(at, {
            lines: [
              ["Relief", 6000],
              ["Ada", 4000],
            ],
          });

          await giving.dispute(at.org, stage, disputed(5000));
          const lines = balancesOf(at, { Relief: 3000, Field: 2000 }, name);
          const complete = await saved(db, at.org, lines, { attested: true });
          await at.map({ Ada: "Outreach" });
          await expect(opening(at.org)).resolves.toMatchObject(INCOMPLETE);

          const { findings } = await packageAt(db, at.org, complete);
          expect(inOrder(rowsIn(findings))).toEqual(
            inOrder([
              { reason: "gift_of_other_fund", line: 5 },
              ...asked(at, stage.donation, { Field: -2000, Outreach: 2000 }),
            ]),
          );

          await saved(
            db,
            at.org,
            balancesOf(at, { Relief: 3000, Outreach: 2000 }, name),
            { attested: true },
          );
          await expect(opening(at.org)).resolves.toMatchObject(APPLIED);
          const posted = new Map(inFunds(at, { Relief: 3000, Outreach: 2000 }));
          await expect(receivables(at.org)).resolves.toEqual(posted);
          await at.map({ Ada: "Field" });
          await expect(receivables(at.org)).resolves.toEqual(posted);
        });
      });

      it.each(["no Fund was chosen", "the chosen Fund is closed"] as const)(
        "example 7: nothing is right while %s, and then it is",
        async (why) => {
          await inTx(db, async () => {
            const at = await world(way);

            if (why === "the chosen Fund is closed") {
              await at.map({ Ada: "Field" });
              await setFundOpen(db, at.funds.Field, false);
            }

            const { stage, name } = await givenBy(at, {
              lines: [
                ["Relief", 6000],
                ["Ada", 4000],
              ],
            });

            await giving.dispute(at.org, stage, disputed(5000));

            const stopped = {
              reason: "dispute_without_program_fund",
              amount: 2000,
              reference: stage.donation,
            };

            const without = balancesOf(at, { Relief: 3000 }, name);
            await expect(findingsOf(db, at.org, without)).resolves.toEqual([
              stopped,
            ]);
            await expect(
              save(db, at.org, without, { attested: true }),
            ).resolves.toMatchObject({ data: INCOMPLETE });
            await role(db, null);

            const raw = await packageAt(
              db,
              at.org,
              await saved(db, at.org, without),
            );

            at.givesNobodyAway(raw, [raw.findings, raw.open_disputes]);
            const shown = openingReviewRow.parse(raw);
            expect(shown.findings).toMatchObject([
              { reason: "dispute_without_program_fund", amount: 2000 },
            ]);
            expect(shown.openDisputes.map(({ parts }) => parts)).toEqual([
              [
                {
                  fundId: at.funds.Relief,
                  fundName: "Relief",
                  withoutProgramFund: false,
                  amount: 3000,
                  carried: 3000,
                },
                {
                  fundId: null,
                  fundName: null,
                  withoutProgramFund: true,
                  amount: 2000,
                  carried: 0,
                },
              ],
            ]);

            const field = balancesOf(at, { Relief: 3000, Field: 2000 }, name);
            const found = await findingsOf(db, at.org, field);
            expect(inOrder(found)).toEqual(
              inOrder([
                stopped,
                { reason: "gift_of_other_fund", line: 5 },
                missing(stage.donation, -2000, at.funds.Field),
              ]),
            );
            at.givesNobodyAway(found, found);

            await setFundOpen(db, at.funds.Field, true);
            await at.map({
              Ada: why === "no Fund was chosen" ? "Field" : "Outreach",
            });

            await saved(
              db,
              at.org,
              why === "no Fund was chosen"
                ? field
                : balancesOf(at, { Relief: 3000, Outreach: 2000 }, name),
              { attested: true },
            );
            await expect(opening(at.org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it.each([
        [2100, 0, { Relief: 2000, Field: 100 }],
        [10_300, 4000, { Relief: 6000, Field: 300 }],
      ] as const)(
        "shares 63.00 that is left of a gift of 103.00 when %i is disputed",
        async (cents, beyond, right) => {
          await inTx(db, async () => {
            const at = await world(way);
            await at.map({ Ada: "Field" });

            const { stage, name } = await givenBy(at, {
              lines: [
                ["Relief", 10_000],
                ["Ada", 300],
              ],
            });

            await giving.dispute(at.org, stage, disputed(cents));
            await changeOfGift(
              db,
              readText(name.gift_id),
              "correction_delta",
              -4000,
              "2025-09-01T12:00:00Z",
            );
            const excess = beyond > 0;
            expect(inOrder(await disputesOf(at.org, []))).toEqual(
              inOrder([
                ...asked(at, stage.donation, right),
                ...(excess ? [above(stage.donation, beyond)] : []),
              ]),
            );

            const lines = [
              ...balancesOf(at, right, name),
              ...(excess
                ? [
                    carried(OWED, at.funds.Relief, beyond, name),
                    carried(NET_ASSETS, at.funds.Relief, -beyond),
                  ]
                : []),
            ];

            await expect(findingsOf(db, at.org, lines)).resolves.toEqual([]);
            expect(
              (await listed(at.org, lines)).map((row) => row.beyond),
            ).toEqual(excess ? [beyond] : []);
            await saved(db, at.org, lines, { attested: true });
            await expect(opening(at.org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it("adds up two open disputes of one gift before it shares them", async () => {
        await inTx(db, async () => {
          const at = await world(way);
          await at.map({ Ada: "Field" });

          const { stage, name } = await givenBy(at, {
            lines: [
              ["General", 5000],
              ["Ada", 5000],
            ],
          });

          await giving.dispute(at.org, stage, disputed(1001));
          await giving.dispute(at.org, stage, disputed(1500));

          const right = { General: 1251, Field: 1250 };
          expect(inOrder(await disputesOf(at.org, []))).toEqual(
            inOrder(asked(at, stage.donation, right)),
          );
          await expect(
            findingsOf(db, at.org, balancesOf(at, right, name)),
          ).resolves.toEqual([]);
        });
      });

      it.each(["before", "after"] as const)(
        "follows a line that staff corrected to another missionary %s the opening",
        async (when) => {
          await inTx(db, async () => {
            const at = await world(way);
            await at.map({ Ada: "Field", Ben: "Outreach" });

            const { stage, name } = await givenBy(at, {
              lines: [["Ada", 10_000]],
            });

            const gift = readText(name.gift_id);
            await giving.directCorrections(at.org.admin);
            await role(db, null);
            await db.query(
              "UPDATE public.funds SET public_visibility = 'listed' WHERE id = $1",
              [at.own.Ben],
            );
            await giving.correct(at.org.admin, gift, "fund_correction", {
              fundId: at.own.Ben,
            });

            if (when === "before") {
              await correctedOn(gift, "2025-09-01T12:00:00Z");
            }

            await giving.dispute(at.org, stage, disputed(7500));
            await expect(disputesOf(at.org, [])).resolves.toEqual(
              asked(at, stage.donation, { Outreach: 7500 }),
            );
            await saved(db, at.org, balancesOf(at, { Outreach: 7500 }, name), {
              attested: true,
            });
            await expect(opening(at.org)).resolves.toMatchObject(
              when === "before" ? APPLIED : CHANGED,
            );
          });
        },
      );

      it("names the program Fund, too, for a gift that is held under a condition", async () => {
        await inTx(db, async () => {
          const at = await world(way);
          await at.map({ Ada: "Field" });
          const { name } = await givenBy(at, { lines: [["Ada", 4000]] });

          const held = async (fund: Named, cents: number) =>
            await findingsOf(db, at.org, [
              carried(BANK, at.funds[fund], cents),
              carried("2300", at.funds[fund], -cents, name),
            ]);

          await expect(held("Field", 4000)).resolves.toEqual([]);
          await expect(held("Relief", 4000)).resolves.toEqual([
            { reason: "gift_of_other_fund", line: 2 },
          ]);
          await expect(held("Field", 4001)).resolves.toEqual([
            { reason: "gift_amount_too_large", line: 2, amount: 1 },
          ]);
        });
      });

      it.each(["no Fund was chosen", "the chosen Fund is closed"] as const)(
        "takes a gift that is held under a condition or for someone else in no Fund while %s",
        async (why) => {
          await inTx(db, async () => {
            const at = await world(way);

            if (why === "the chosen Fund is closed") {
              await at.map({ Ada: "Field" });
              await setFundOpen(db, at.funds.Field, false);
            }

            const { name } = await givenBy(at, { lines: [["Ada", 4000]] });

            for (const account of ["2300", "2400"]) {
              for (const fund of [at.funds.Field, at.funds.Relief]) {
                await expect(
                  findingsOf(db, at.org, [
                    carried(BANK, fund, 4000),
                    carried(account, fund, -4000, name),
                  ]),
                ).resolves.toEqual([{ reason: "gift_of_other_fund", line: 2 }]);
              }
            }
          });
        },
      );

      it("still shows earlier gifts by the Fund that Giving has, never under the program Fund", async () => {
        await inTx(db, async () => {
          const at = await world(way);
          await at.map({ Ada: "Field" });
          await givenBy(at, {
            lines: [
              ["Relief", 6000],
              ["Ada", 4000],
            ],
          });

          const shown = openingReviewRow.parse(
            await packageAt(
              db,
              at.org,
              await saved(db, at.org, simple(at.org.fund)),
            ),
          );

          const inGiving = way === "directly" ? null : at.own.Ada;
          expect(
            new Map(
              shown.giftsBefore.map((row) => [
                row.fundId,
                [row.fundName, row.gifts, row.amount],
              ]),
            ),
          ).toEqual(
            new Map([
              [at.funds.Relief, ["Relief", 1, 6000]],
              [inGiving, [null, 1, 4000]],
            ]),
          );
        });
      });

      it("takes no line on the missionary's own Fund, whether a Fund was chosen or not", async () => {
        await inTx(db, async () => {
          const at = await world(way);

          const { stage, name } = await givenBy(at, {
            lines: [["Ada", 4000]],
          });

          await giving.dispute(at.org, stage, disputed(4000));

          const lines = [
            ...simple(at.org.fund),
            ...holding(at.own.Ada, 4000, name),
          ];

          const refusal = { reason: "fund_of_one_worker" };

          const onTheLines = [
            { ...refusal, line: 3 },
            { reason: "gift_of_other_fund", line: 3 },
            { ...refusal, line: 4 },
          ];

          expect(inOrder(await findingsOf(db, at.org, lines))).toEqual(
            inOrder([
              ...onTheLines,
              {
                reason: "dispute_without_program_fund",
                amount: 4000,
                reference: stage.donation,
              },
            ]),
          );
          await at.map({ Ada: "Field" });
          expect(inOrder(await findingsOf(db, at.org, lines))).toEqual(
            inOrder([
              ...onTheLines,
              ...asked(at, stage.donation, { Field: 4000 }),
            ]),
          );
          await expect(listed(at.org, lines)).resolves.toMatchObject([
            { parts: [{ fund_id: at.funds.Field, carried: 0 }] },
          ]);
        });
      });

      it.each<readonly [string, Pick<Example, "waits">]>([
        ["posted", {}],
        ["not posted yet", { waits: true }],
      ])(
        "shows a removed missionary on the mapping page for a gift that is %s, and the Fund then lets the books open",
        async (_state, { waits }) => {
          await inTx(db, async () => {
            const at = await world(way);
            await at.map({});

            const { stage, name } = await givenBy(at, {
              lines: [["Ada", 4000]],
              waits,
            });

            await giving.dispute(at.org, stage, disputed(4000));
            await removeWorkers(Object.values(at.people));
            const { books, missionaries } = await mappingOf(db, at.org);
            expect(books).toBe("being_prepared");
            expect(missionaries).toEqual([
              {
                id: at.people.Ada,
                name: "Ada of the hills",
                fund_id: null,
                needs: "not_assigned",
                waiting: [],
              },
            ]);
            await at.map({ Ada: "Field" });
            await saved(db, at.org, balancesOf(at, { Field: 4000 }, name), {
              attested: true,
            });
            await expect(opening(at.org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it("names the Fund that a release would book the gift in", async () => {
        await inTx(db, async () => {
          const at = await world(way);
          await at.map({ Ada: "Field" });

          const { name } = await givenBy(at, {
            lines: [
              ["Relief", 1000],
              ["Ada", 2000],
              ["Ben", 3000],
              ["Operating", 100],
            ],
          });

          const both = async () => {
            const lines = await giving.rows(
              "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1 ORDER BY line_number",
              [name.gift_id],
            );

            const ids = lines.map((line) => readText(readRow(line).id));
            const { version } = await mappingOf(db, at.org);

            const released = await resolve(
              db,
              at.org,
              readInteger(version),
              ids,
            );

            await role(db, null);
            await db.query(
              "SELECT set_config('app.current_tenant_id', $1, true)",
              [at.org.tenant],
            );

            const { rows } = await db.query(
              "SELECT books_fund_id AS fund FROM private.accounting_gifts_left($1, $2, $3, ARRAY[$4]::uuid[]) ORDER BY line_number",
              [at.org.tenant, at.org.entity, OPENING, name.gift_id],
            );

            return {
              released: ids.map(
                (id) => released.find(({ line }) => line === id)?.fund,
              ),
              opened: rowsIn(rows).map(({ fund }) => fund),
            };
          };

          const { Relief, Field, Operating } = at.funds;
          const expected = [Relief, Field, null, Operating];
          await expect(both()).resolves.toEqual({
            released: expected,
            opened: expected,
          });
          await setFundOpen(db, Field, false);
          const closed = [Relief, null, null, Operating];
          await expect(both()).resolves.toEqual({
            released: closed,
            opened: closed,
          });
        });
      });
    });
  },
);
