import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { openingReviewRow } from "../../../../packages/api/src/admin/accounting/opening-rows";
import type { UnvalidatedFields } from "../../../../packages/api/src/shared/json-coerce";
import type { Books } from "../issue-1041/accounting-effects-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  activate,
  activateWith,
  activation,
  addFund,
  addMissionary,
  assign,
  closeFund,
  madeInThisTransaction,
  mappingOf,
  resolve,
  setFundOpen,
} from "../issue-1055/fund-mapping-harness";
import { neighbourOf } from "../issue-1086/bank-evidence-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  feeFund,
  inTx,
  launch,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { assigned } from "./missionary-gifts-harness";
import { OPENING } from "./native-books-answers";
import {
  approval,
  callBooks,
  confirmNativePolicy,
  whileBooksCanStart,
} from "./native-books-harness";
import {
  APPLIED,
  CHANGED,
  GIVEN,
  INCOMPLETE,
  disputed,
  disputesKit,
} from "./openings-disputes-harness";
import {
  BANK,
  carried,
  changeOfGift,
  findingsOf,
  open,
  packageAt,
  rowsIn,
  save,
  saved,
  simple,
} from "./openings-harness";

const committed: CommittedFixtures = { tenants: [], users: [] };

const WAYS = ["directly", "by the missionary's own Fund"] as const;

type Way = (typeof WAYS)[number];

type Named = "General" | "Relief" | "Field" | "Outreach" | "Operating";

type Worker = "Ada" | "Ben";

type Cents = Partial<Record<Named, number>>;

const NAMES = [
  "Ada of the hills",
  "Ben of the lakes",
  "Support for Ada",
  "Support for Ben",
];

type GiftName = {
  gift_id?: string;
  gift_reference?: string;
};

interface Example {
  name: string;
  lines: readonly (readonly [Named | Worker, number])[];
  mapped: Partial<Record<Worker, Named>>;
  disputed: number;
  refunded?: number;
  waits?: true;
  right: Cents;
  wrong: Cents;
  found: Cents;
}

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

    const { giving, ready, holding, missing, disputesOf, listed, opening } =
      disputesKit(db);

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
      } finally {
        await db.end();
      }
    });

    async function world(way: Way) {
      const org = await ready();

      const funds: Record<Named, string> = {
        General: org.fund,
        Relief: await addFund(db, org, "Relief"),
        Field: await addFund(db, org, "Field"),
        Outreach: await addFund(db, org, "Outreach"),
        Operating: await feeFund(db, org),
      };

      const people: Record<Worker, string> = {
        Ada: await addMissionary(db, org, "Ada of the hills"),
        Ben: await addMissionary(db, org, "Ben of the lakes"),
      };

      const own: Record<Worker, string> = {
        Ada: await addFund(db, org, "Support for Ada", people.Ada),
        Ben: await addFund(db, org, "Support for Ben", people.Ben),
      };

      const lineTo = (to: Named | Worker, amount: number) => {
        if (to === "Ada" || to === "Ben") {
          return way === "directly"
            ? { amount, missionary: people[to] }
            : { amount, fund: own[to] };
        }

        return to === "Operating"
          ? { amount, fund: funds[to], fee: true as const }
          : { amount, fund: funds[to] };
      };

      const map = async (mapped: Partial<Record<Worker, Named | null>>) =>
        await assigned(
          db,
          org,
          Object.fromEntries(
            Object.entries(mapped).map(([who, fund]) => [
              people[who === "Ada" ? "Ada" : "Ben"],
              fund === null ? null : funds[fund],
            ]),
          ),
        );

      const secrets = [...Object.values(people), ...NAMES];

      const givesNobodyAway = (told: unknown, ofDisputes?: unknown) => {
        const text = JSON.stringify(told);
        const strict = JSON.stringify(ofDisputes ?? null);
        expect(secrets.filter((secret) => text.includes(secret))).toEqual([]);
        expect(
          Object.values(own).filter((fund) => strict.includes(fund)),
        ).toEqual([]);
      };

      return { org, funds, people, own, lineTo, map, givesNobodyAway };
    }

    type World = Awaited<ReturnType<typeof world>>;

    const inFunds = ({ funds }: World, cents: Cents) =>
      Object.entries(funds).flatMap(([name, fund]) => {
        const amount = new Map(Object.entries(cents)).get(name);

        return amount === undefined ? [] : [[fund, amount] as const];
      });

    const asked = (at: World, reference: string, cents: Cents) =>
      inFunds(at, cents).map(([fund, amount]) =>
        missing(reference, amount, fund),
      );

    const balancesOf = (at: World, cents: Cents, name: JsonObject) => [
      ...simple(at.org.fund),
      ...inFunds(at, cents).flatMap(([fund, amount]) =>
        holding(fund, amount, name),
      ),
    ];

    const inOrder = (findings: UnvalidatedFields[]) =>
      findings
        .map((finding) =>
          JSON.stringify(
            Object.entries(finding).toSorted(([a], [b]) => a.localeCompare(b)),
          ),
        )
        .toSorted((a, b) => a.localeCompare(b));

    async function givenBy(
      at: World,
      { lines, refunded, waits }: Pick<Example, "lines" | "refunded" | "waits">,
    ) {
      const planned = lines.map(([to, amount]) => at.lineTo(to, amount));

      const { stage, name } = waits
        ? await giving.given(at.org, GIVEN, planned).then((staged) => ({
            stage: staged,
            name: { gift_reference: staged.donation },
          }))
        : await giving.posted(at.org, GIVEN, planned).then((made) => ({
            stage: made.stage,
            name: { gift_id: made.gift },
          }));

      if (refunded !== undefined) {
        await giving.refund(at.org, stage, {
          status: "succeeded",
          cents: refunded,
          at: "2025-12-10T12:00:00Z",
        });
      }

      const gift: GiftName = name;

      return { stage, name: gift };
    }

    const receivables = async (org: Books) => {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT l.fund_id AS fund, l.debit_amount::int AS cents
           FROM private.accounting_entry_lines l
           JOIN private.accounting_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
          WHERE l.tenant_id = $1 AND e.origin = 'opening'
            AND l.account_role = 'processor_dispute_receivable'`,
        [org.tenant],
      );

      return new Map(rows.map(({ fund, cents }) => [fund, cents]));
    };

    const audited = async (org: Books) => {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT to_jsonb(a) AS row FROM public.audit_logs a WHERE tenant_id = $1 AND action LIKE '%native%'",
        [org.tenant],
      );

      expect(rows.length).toBeGreaterThan(0);

      return rowsIn(rows);
    };

    async function byHand(sql: string, args: unknown[]) {
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(sql, args);
      await db.query("SET LOCAL session_replication_role = origin");
    }

    async function correctedOn(gift: string, at: string) {
      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query(
        "ALTER TABLE public.posted_gift_entries DISABLE TRIGGER posted_gift_entries_no_mutate",
      );
      await db.query("SET CONSTRAINTS ALL DEFERRED");
      await byHand(
        "UPDATE public.posted_gift_entries SET effective_at = $2 WHERE posted_gift_id = $1",
        [gift, at],
      );
    }

    async function removeWorkers(ids: string[]) {
      await role(db, null);
      await db.query(
        `UPDATE public.parties AS p SET import_archived_at = now()
           FROM public.missionaries AS m
          WHERE m.party_id = p.id AND m.id = ANY ($1)`,
        [ids],
      );
    }

    const namesIn = async (org: Pick<Books, "tenant" | "entity" | "finance">) =>
      rowsIn((await mappingOf(db, org)).missionaries).map(({ id }) => id);

    async function secondLineTo(at: World, gift: string, fundId: string) {
      await giving.directCorrections(at.org.admin);
      await role(db, null);
      await db.query(
        "UPDATE public.funds SET public_visibility = 'listed' WHERE id = $1",
        [fundId],
      );

      const [, second] = await giving.rows(
        "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1 ORDER BY line_number",
        [gift],
      );

      await giving.correct(at.org.admin, gift, "fund_correction", {
        fundId,
        lineId: readText(readRow(second).id),
      });
    }

    const closing = async (client: Client, at: World) => {
      await expect(
        closeFund(client, at.org.admin, at.funds.Field),
      ).resolves.toMatchObject({ ok: true });
    };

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
            expect(inOrder(await disputesOf(at.org, []))).toEqual(
              inOrder(asked(at, stage.donation, right)),
            );

            const lines = balancesOf(at, right, name);
            await expect(findingsOf(db, at.org, lines)).resolves.toEqual([]);
            expect(
              (await listed(at.org, lines)).map((row) => row.beyond),
            ).toEqual(beyond > 0 ? [beyond] : []);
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

    it("lists a removed missionary for a gift that isn't posted, and only until the books start", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({});

        await removeWorkers(Object.values(at.people));
        await expect(namesIn(at.org)).resolves.toEqual([]);
        await givenBy(at, { lines: [["Ben", 4000]], waits: true });
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ben]);
        await givenBy(at, { lines: [["Ada", 4000]] });
        await expect(namesIn(at.org)).resolves.toEqual([
          at.people.Ada,
          at.people.Ben,
        ]);
        await saved(db, at.org, simple(at.org.fund), { attested: true });
        await expect(opening(at.org)).resolves.toMatchObject(APPLIED);
        await expect(namesIn(at.org)).resolves.toEqual([]);
      });
    });

    it("shows a removed missionary to whose own Fund a posted gift was corrected, and the Fund then lets the books open", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({});

        const { stage, gift } = await giving.posted(at.org, GIVEN, [
          { amount: 6000, fund: at.funds.General },
          { amount: 4000, fund: at.funds.Relief },
        ]);

        await secondLineTo(at, gift, at.own.Ada);
        await correctedOn(gift, "2025-09-01T12:00:00Z");
        await giving.dispute(at.org, stage, disputed(5000));
        await removeWorkers(Object.values(at.people));
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ada]);
        await at.map({ Ada: "Field" });
        await saved(
          db,
          at.org,
          balancesOf(at, { General: 3000, Field: 2000 }, { gift_id: gift }),
          { attested: true },
        );
        await expect(opening(at.org)).resolves.toMatchObject(APPLIED);
      });
    });

    it("no longer lists a removed missionary once the posted gift was corrected to another Fund", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({});

        const { gift } = await giving.posted(at.org, GIVEN, [
          { amount: 6000, fund: at.funds.General },
          { amount: 4000, fund: at.own.Ada },
        ]);

        await removeWorkers(Object.values(at.people));
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ada]);
        await secondLineTo(at, gift, at.funds.Relief);
        await correctedOn(gift, "2025-09-01T12:00:00Z");
        await expect(namesIn(at.org)).resolves.toEqual([]);
      });
    });

    it("lists a removed missionary while something is left of a posted gift, whatever took the rest", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({});
        await removeWorkers(Object.values(at.people));

        const { name } = await givenBy(at, {
          lines: [
            ["Ada", 4000],
            ["Relief", 6000],
          ],
        });

        const { stage } = await givenBy(at, { lines: [["Ben", 4000]] });
        await expect(namesIn(at.org)).resolves.toEqual([
          at.people.Ada,
          at.people.Ben,
        ]);

        const takes = async (kind: string, cents: number) => {
          await changeOfGift(
            db,
            readText(name.gift_id),
            kind,
            -cents,
            "2025-09-01T12:00:00Z",
          );
        };

        await takes("write_off", 1000);
        await giving.refund(at.org, stage, {
          status: "succeeded",
          cents: 4000,
          at: "2025-12-10T12:00:00Z",
        });
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ada]);
        await takes("correction_delta", 3000);
        await expect(namesIn(at.org)).resolves.toEqual([]);
      });
    });

    it("lists a removed missionary for an unposted gift until nothing of it is left", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({});
        await removeWorkers(Object.values(at.people));

        const { stage } = await givenBy(at, {
          lines: [["Ada", 4000]],
          waits: true,
        });

        await byHand(
          "UPDATE public.staged_gifts SET status = 'failed' WHERE donation_id = $1",
          [stage.donation],
        );
        await expect(namesIn(at.org)).resolves.toEqual([at.people.Ada]);
        await byHand(
          "UPDATE public.staged_gifts SET status = 'needs_review' WHERE donation_id = $1",
          [stage.donation],
        );
        await giving.dispute(at.org, stage, disputed(4000, "lost"));

        const [gift] = await giving.rows(
          "SELECT status FROM public.staged_gifts WHERE donation_id = $1",
          [stage.donation],
        );

        expect(gift).toEqual({ status: "voided" });
        await expect(namesIn(at.org)).resolves.toEqual([]);
      });
    });

    it("keeps the mapping and the gifts of another legal entity of the same organization apart", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        const near = { ...at.org, ...(await neighbourOf(db, at.org)) };
        await byHand(
          `INSERT INTO public.accounting_roots
             (tenant_id, legal_entity_id, start_command_id, started_by, started_by_assignment_id)
           SELECT tenant_id, $2, gen_random_uuid(), started_by, started_by_assignment_id
             FROM public.accounting_roots WHERE tenant_id = $1 AND legal_entity_id = $3`,
          [near.tenant, near.entity, at.org.entity],
        );
        await saved(db, near, []);
        await confirmNativePolicy(db, near);

        const people = {
          Cy: await addMissionary(db, near, "Cy of the plains"),
          Dan: await addMissionary(db, near, "Dan of the coast"),
        };

        const own = {
          Cy: await addFund(db, at.org, "Support for Cy", people.Cy),
          Dan: await addFund(db, at.org, "Support for Dan", people.Dan),
        };

        await assigned(db, near, {
          [people.Cy]: await addFund(db, near, "Their work"),
        });

        const { stage } = await giving.posted(at.org, GIVEN, [
          { amount: 4000, fund: own.Cy },
        ]);

        await giving.given(at.org, GIVEN, [{ amount: 3000, fund: own.Dan }]);
        await giving.dispute(at.org, stage, disputed(4000));
        await expect(disputesOf(at.org, [])).resolves.toEqual([
          {
            reason: "dispute_without_program_fund",
            amount: 4000,
            reference: stage.donation,
          },
        ]);

        await assigned(db, near, { [people.Cy]: null });
        await removeWorkers(Object.values(people));
        await expect(namesIn(near)).resolves.toEqual([]);

        const holds = async (entity: string) => {
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [near.tenant],
          );

          const { rows } = await db.query(
            "SELECT unnest(private.accounting_missionaries_with_gifts($1, $2, $3)) AS id",
            [near.tenant, entity, Object.values(people)],
          );

          return new Set(rowsIn(rows).map(({ id }) => id));
        };

        await expect(holds(at.org.entity)).resolves.toEqual(
          new Set(Object.values(people)),
        );
        await expect(holds(near.entity)).resolves.toEqual(new Set());
      });
    });

    it("never moves a missionary with a gift to another legal entity", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await givenBy(at, { lines: [["Ada", 4000]] });
        const near = await neighbourOf(db, at.org);
        await role(db, null);
        await expect(
          db.query(
            "UPDATE public.missionaries SET legal_entity_id = $2 WHERE id = $1",
            [at.people.Ada, near.entity],
          ),
        ).rejects.toMatchObject({ code: "23503" });
      });
    });

    it("refuses to open for a missionary of another legal entity and names the share, until a correction from before the opening moved it to a Fund", async () => {
      await inTx(db, async () => {
        const at = await world("by the missionary's own Fund");
        const near = { ...at.org, ...(await neighbourOf(db, at.org)) };
        const their = await addMissionary(db, near, "Cy of the plains");
        const fund = await addFund(db, at.org, "Support for Cy", their);

        const { stage, gift } = await giving.posted(at.org, GIVEN, [
          { amount: 6000, fund: at.funds.Relief },
          { amount: 4000, fund },
        ]);

        await giving.dispute(at.org, stage, disputed(5000));

        const lines = balancesOf(at, { Relief: 3000 }, { gift_id: gift });
        const found = await findingsOf(db, at.org, lines);
        expect(found).toEqual([
          {
            reason: "dispute_without_program_fund",
            amount: 2000,
            reference: stage.donation,
          },
        ]);
        await expect(
          save(db, at.org, lines, { attested: true }),
        ).resolves.toMatchObject({ data: INCOMPLETE });
        expect(JSON.stringify(await mappingOf(db, at.org))).not.toContain(
          their,
        );
        await expect(
          activate(db, at.org, [assign(their, at.funds.Field)]),
        ).resolves.toMatchObject({
          data: { outcome: "refused", reason: "missionary_unknown" },
        });

        await secondLineTo(at, gift, at.org.fund);

        const right = balancesOf(
          at,
          { Relief: 3000, General: 2000 },
          { gift_id: gift },
        );

        await expect(findingsOf(db, at.org, right)).resolves.toEqual([]);
        await saved(db, at.org, right, { attested: true });
        await expect(opening(at.org)).resolves.toMatchObject(CHANGED);
        await correctedOn(gift, "2025-09-01T12:00:00Z");
        await expect(opening(at.org)).resolves.toMatchObject(APPLIED);
      });
    });

    it("never takes a Fund from another entity's or organization's mapping", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        const { stage } = await givenBy(at, { lines: [["Ada", 4000]] });
        await giving.dispute(at.org, stage, disputed(4000));
        const elsewhere = await world("directly");
        await elsewhere.map({ Ada: "Field" });

        const stopped = {
          reason: "dispute_without_program_fund",
          amount: 4000,
          reference: stage.donation,
        };

        await expect(disputesOf(at.org, [])).resolves.toEqual([stopped]);
        await expect(
          activate(db, at.org, [assign(at.people.Ada, elsewhere.funds.Field)]),
        ).resolves.toMatchObject({
          data: { outcome: "refused", reason: "fund_not_allowed" },
        });
        await expect(
          activate(db, at.org, [assign(elsewhere.people.Ada, at.funds.Field)]),
        ).resolves.toMatchObject({
          data: { outcome: "refused", reason: "missionary_unknown" },
        });
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          elsewhere.org.tenant,
        ]);
        await expect(
          attempt(
            db,
            "SELECT private.accounting_missionaries_with_gifts($1, $2, ARRAY[$3]::uuid[])",
            [at.org.tenant, at.org.entity, at.people.Ada],
          ),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
      });
    });

    it("refuses the approval of a person who lost the right after the package was complete", async () => {
      await inTx(db, async () => {
        const at = await world("directly");
        await at.map({ Ada: "Field" });
        const { stage, name } = await givenBy(at, { lines: [["Ada", 4000]] });
        await giving.dispute(at.org, stage, disputed(4000));
        await saved(db, at.org, balancesOf(at, { Field: 4000 }, name), {
          attested: true,
        });
        const seen = await approval(db, at.org);
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [at.org.finance.assignment],
        );

        const { data, error } = await whileBooksCanStart(db, () =>
          callBooks(db, at.org.finance, "approve_native_books", seen),
        );

        expect(data).toBeNull();
        expect(error).toMatchObject({ code: "42501" });
        at.givesNobodyAway(error);
      });
    });

    describe("two people at once", () => {
      async function besideEachOther(
        run: (sessions: {
          at: World;
          s1: Client;
          s2: Client;
          pid: number;
          posted: () => Promise<Map<unknown, unknown>>;
        }) => Promise<void>,
      ) {
        const s1 = new Client({ connectionString: ADMIN_URL });
        const s2 = new Client({ connectionString: ADMIN_URL });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          await db.query("BEGIN");
          const at = await world("directly");
          await at.map({ Ada: "Field" });

          const { stage, name } = await givenBy(at, {
            lines: [["Ada", 4000]],
          });

          await giving.dispute(at.org, stage, disputed(4000));
          await saved(db, at.org, balancesOf(at, { Field: 4000 }, name), {
            attested: true,
          });
          await role(db, null);
          const made = await madeInThisTransaction(db);
          await db.query("COMMIT");
          committed.tenants.push(...made.tenants);
          committed.users.push(...made.users);
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await run({
            at,
            s1,
            s2,
            pid: await pidOf(s2),
            posted: async () => await receivables(at.org),
          });
        } finally {
          await Promise.all([s1.end(), s2.end()]);
        }
      }

      const toOutreach = async (client: Client, at: World) => {
        const args = await activation(client, at.org, [
          assign(at.people.Ada, at.funds.Outreach),
        ]);

        return () => activateWith(client, at.org.finance, args);
      };

      it("refuses an approval that waited for a change of the mapping", async () => {
        await besideEachOther(async ({ at, s1, s2, pid, posted }) => {
          const seen = await approval(s2, at.org);
          const change = await toOutreach(s1, at);
          expect((await change()).data).toMatchObject(APPLIED);
          await whileBooksCanStart(s2, async () => {
            const waiting = callBooks(
              s2,
              at.org.finance,
              "approve_native_books",
              seen,
            );

            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s1, "COMMIT");
            expect((await waiting).data).toEqual(INCOMPLETE);
          });
          await s2.query("COMMIT");
          await expect(posted()).resolves.toEqual(new Map());
        });
      });

      it("lets a change of the mapping wait for the approval, whose line stays where it is", async () => {
        await besideEachOther(async ({ at, s1, s2, pid, posted }) => {
          const change = await toOutreach(s2, at);
          expect((await open(s1, at.org)).data).toMatchObject(APPLIED);
          const waiting = change();
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toMatchObject(APPLIED);
          await s2.query("COMMIT");
          await expect(posted()).resolves.toEqual(
            new Map([[at.funds.Field, 4000]]),
          );
        });
      });

      it("counts a Fund that Giving is closing at that moment as open", async () => {
        await besideEachOther(async ({ at, s1, s2, pid, posted }) => {
          await closing(s1, at);
          const waiting = open(s2, at.org);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toMatchObject(APPLIED);
          await s2.query("COMMIT");
          await expect(posted()).resolves.toEqual(
            new Map([[at.funds.Field, 4000]]),
          );
          await db.query("BEGIN");
          await expect(mappingOf(db, at.org)).resolves.toMatchObject({
            missionaries: [{ needs: "fund_closed" }, { needs: "not_assigned" }],
          });
          await db.query("ROLLBACK");
        });
      });

      it("lets Giving close the Fund right after the approval, and leaves the line", async () => {
        await besideEachOther(async ({ at, s1, s2, pid, posted }) => {
          expect((await open(s1, at.org)).data).toMatchObject(APPLIED);
          const waiting = closing(s2, at);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await waiting;
          await s2.query("COMMIT");
          await expect(posted()).resolves.toEqual(
            new Map([[at.funds.Field, 4000]]),
          );
        });
      });

      it("refuses the approval once the Fund is closed", async () => {
        await besideEachOther(async ({ at, s1, s2, posted }) => {
          const seen = await approval(s1, at.org);
          await closing(s2, at);
          await s2.query("COMMIT");
          expect(
            (
              await whileBooksCanStart(s1, () =>
                callBooks(s1, at.org.finance, "approve_native_books", seen),
              )
            ).data,
          ).toEqual(INCOMPLETE);
          await s1.query("COMMIT");
          await expect(posted()).resolves.toEqual(new Map());
        });
      });
    });
  },
);
