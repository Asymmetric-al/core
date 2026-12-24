import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  nat,
} from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { neighbourOf } from "../issue-1086/bank-evidence-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { addFund } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { LAST_OPENING, NEXT_OPENING, OPENING } from "./native-books-answers";
import {
  DECISIONS,
  PREPARATIONS,
  abandon,
  booksOf,
  prepare,
  rowsOf,
  startedSide,
} from "./native-books-harness";
import {
  BANK,
  FILES,
  NET_ASSETS,
  RESTRICTED_NET_ASSETS,
  attestationOf,
  callOpenings,
  carried,
  changeOfGift,
  disputeOf,
  findingsOf,
  giftToFund,
  keep,
  kept,
  onlineGift,
  open,
  opened,
  openingOrg,
  packageAt,
  packageOf,
  rowsIn,
  save,
  saved,
  simple,
  uploaded,
} from "./openings-harness";

const refused = (reason: string) => ({ outcome: "refused", reason });

const DUE = "2300";

const HELD = "2400";

const DISPUTED = "1120";

const YEAR_BEFORE = "2025-06-30";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-3702: preparing an opening package", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const alone = (fund: string, extra: JsonObject) => [
    { ...carried(BANK, fund, 100), ...extra },
  ];

  const against = (account: string, extra: JsonObject) => (fund: string) => [
    carried(BANK, fund, 100_000),
    carried(account, fund, -100_000, extra),
  ];

  const kindly = { purpose: "Wells", perpetual: false };

  describe("what a line still lacks", () => {
    it.each<
      [string, (fund: string) => JsonObject[], JsonObject[] | JsonObject]
    >([
      [
        "no account",
        (fund) => [{ ...carried(BANK, fund, 0), account: null }],
        [
          { reason: "account_missing", line: 1 },
          { reason: "balance_missing", line: 1 },
        ],
      ],
      [
        "an account that is not in the chart",
        (fund) => alone(fund, { account: "9999" }),
        { reason: "account_unknown", line: 1 },
      ],
      ...[
        "4000",
        "4050",
        "4060",
        "4100",
        "4200",
        "4900",
        "5000",
        "6000",
        "6010",
      ].map((account): [string, (fund: string) => JsonObject[], JsonObject] => [
        `an account that starts every year at zero, ${account}`,
        (fund) => alone(fund, { account }),
        { reason: "account_starts_at_zero", line: 1 },
      ]),
      ...["2000", "2200"].map(
        (account): [string, (fund: string) => JsonObject[], JsonObject] => [
          `an account Core keeps for a later part, ${account}`,
          (fund) => alone(fund, { account }),
          { reason: "control_account", line: 1 },
        ],
      ),
      [
        "no Fund",
        (fund) => alone(fund, { fund_id: null }),
        { reason: "fund_missing", line: 1 },
      ],
      [
        "a Fund nobody has",
        (fund) => alone(fund, { fund_id: randomUUID() }),
        { reason: "fund_unknown", line: 1 },
      ],
      [
        "no balance",
        (fund) => alone(fund, { balance: null }),
        { reason: "balance_missing", line: 1 },
      ],
      [
        "no balance on either side",
        (fund) => alone(fund, { balance: 0, closing_balance: 0 }),
        { reason: "balance_missing", line: 1 },
      ],
      [
        "no closing balance of the old books",
        (fund) => alone(fund, { closing_balance: null }),
        { reason: "closing_missing", line: 1 },
      ],
      [
        "a difference from the old books without a reason",
        (fund) => alone(fund, { closing_balance: 70 }),
        { reason: "difference_without_reason", line: 1, amount: 30 },
      ],
      [
        "a restriction without a purpose",
        against(RESTRICTED_NET_ASSETS, { perpetual: false }),
        [
          { reason: "purpose_missing", line: 2 },
          { reason: "evidence_missing", line: 2 },
        ],
      ],
      [
        "a restriction that does not say whether it is perpetual",
        against(RESTRICTED_NET_ASSETS, { purpose: "Wells" }),
        [
          { reason: "duration_missing", line: 2 },
          { reason: "evidence_missing", line: 2 },
        ],
      ],
      [
        "a perpetual restriction with an end",
        against(RESTRICTED_NET_ASSETS, {
          purpose: "Wells",
          perpetual: true,
          ends_on: "2040-01-01",
        }),
        [
          { reason: "perpetual_with_end", line: 2 },
          { reason: "evidence_missing", line: 2 },
        ],
      ],
      [
        "a restriction that ended before the opening",
        against(RESTRICTED_NET_ASSETS, { ...kindly, ends_on: YEAR_BEFORE }),
        [
          { reason: "restriction_ended", line: 2 },
          { reason: "evidence_missing", line: 2 },
        ],
      ],
      [
        "a restriction without evidence",
        against(RESTRICTED_NET_ASSETS, kindly),
        { reason: "evidence_missing", line: 2 },
      ],
      [
        "evidence nobody kept",
        against(RESTRICTED_NET_ASSETS, { ...kindly, file_id: randomUUID() }),
        { reason: "evidence_unknown", line: 2 },
      ],
      [
        "accrued expenses without the unpaid bills",
        against("2100", {}),
        { reason: "bills_missing", line: 2 },
      ],
      ...[DUE, HELD].map(
        (account): [string, (fund: string) => JsonObject[], JsonObject] => [
          `a liability on the debit side, ${account}`,
          (fund) => alone(fund, { account, gift_reference: "Gift 7" }),
          { reason: "balance_on_wrong_side", line: 1 },
        ],
      ),
      ...[false, null].map(
        (perpetual): [string, (fund: string) => JsonObject[], JsonObject[]] => [
          `a restriction on the debit side, perpetual: ${perpetual}`,
          (fund) => [
            carried(RESTRICTED_NET_ASSETS, fund, 100, {
              purpose: "Wells",
              perpetual,
            }),
          ],
          [
            { reason: "balance_on_wrong_side", line: 1 },
            ...(perpetual === null
              ? [{ reason: "duration_missing", line: 1 }]
              : []),
            { reason: "evidence_missing", line: 1 },
          ],
        ],
      ),
      [
        "a perpetual restriction on the debit side",
        (fund) => [
          carried(RESTRICTED_NET_ASSETS, fund, 100, {
            purpose: "Endowment below its gifts",
            perpetual: true,
          }),
        ],
        { reason: "evidence_missing", line: 1 },
      ],
      [
        "an open dispute on the credit side",
        against(DISPUTED, { gift_reference: "Dispute 7" }),
        { reason: "balance_on_wrong_side", line: 2 },
      ],
      ...[DUE, HELD].map(
        (account): [string, (fund: string) => JsonObject[], JsonObject] => [
          `a balance that names no gift, ${account}`,
          against(account, {}),
          { reason: "gift_missing", line: 2 },
        ],
      ),
      [
        "an open dispute that names no gift",
        (fund) => [
          carried(DISPUTED, fund, 100),
          carried(NET_ASSETS, fund, -100),
        ],
        { reason: "gift_missing", line: 1 },
      ],
      [
        "a gift named in both ways",
        against(DUE, { gift_id: randomUUID(), gift_reference: "Gift 7" }),
        { reason: "gift_named_twice", line: 2 },
      ],
      [
        "a gift Core does not have",
        against(DUE, { gift_id: randomUUID() }),
        { reason: "gift_unknown", line: 2 },
      ],
      [
        "the same gift twice",
        (fund) => [
          carried(BANK, fund, 200),
          carried(DUE, fund, -100, { gift_reference: "Gift 7" }),
          carried(DUE, fund, -100, { gift_reference: "GIFT 7" }),
        ],
        [
          { reason: "gift_repeated", line: 2 },
          { reason: "gift_repeated", line: 3 },
        ],
      ],
    ])("names the line with %s", async (_name, lines, expected) => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const found = await findingsOf(db, org, lines(fund));
        const wanted = Array.isArray(expected) ? expected : [expected];
        expect(found.filter(({ line }) => line !== undefined)).toEqual(wanted);
      });
    });

    it("asks where a figure comes from when there are no old books", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);

        const lines = simple(fund).map(
          ({ closing_balance: _, ...line }) => line,
        );

        await expect(
          findingsOf(db, org, lines, { outside: "none" }),
        ).resolves.toEqual([
          { reason: "source_missing", line: 1 },
          { reason: "source_missing", line: 2 },
        ]);
        await expect(
          findingsOf(
            db,
            org,
            simple(fund).map((line) => ({ ...line, source: "Bank letter" })),
            { outside: "none" },
          ),
        ).resolves.toEqual([
          { reason: "closing_not_expected", line: 1 },
          { reason: "closing_not_expected", line: 2 },
        ]);
        await saved(
          db,
          org,
          lines.map((line) => ({ ...line, source: "Bank letter" })),
          { outside: "none", attested: true },
        );
        await opened(db, org);
      });
    });

    it("asks for the evidence the organization chose, and for the choice itself", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const schedule = await kept(db, org);
        const terms = await kept(db, org, "donor_terms");
        const bills = await kept(db, org, "unpaid_bills");

        const restricted = (file: string) =>
          against(RESTRICTED_NET_ASSETS, { ...kindly, file_id: file })(fund);

        await expect(findingsOf(db, org, restricted(terms))).resolves.toEqual([
          { reason: "evidence_of_other_kind", line: 2 },
        ]);
        await expect(
          findingsOf(db, org, against("2100", { file_id: terms })(fund)),
        ).resolves.toEqual([{ reason: "evidence_of_other_kind", line: 2 }]);
        await expect(
          findingsOf(db, org, against("2100", { file_id: bills })(fund)),
        ).resolves.toEqual([]);
        await expect(
          findingsOf(db, org, restricted(schedule)),
        ).resolves.toEqual([]);
      });
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db, {
          opening_restriction_evidence: "donor_terms",
        });

        const terms = await kept(db, org, "donor_terms");
        await expect(
          findingsOf(
            db,
            org,
            against(RESTRICTED_NET_ASSETS, { ...kindly, file_id: terms })(fund),
          ),
        ).resolves.toEqual([]);
      });
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db, {
          opening_restriction_evidence: "not_decided",
        });

        const terms = await kept(db, org, "donor_terms");
        await expect(
          findingsOf(
            db,
            org,
            against(RESTRICTED_NET_ASSETS, { ...kindly, file_id: terms })(fund),
          ),
        ).resolves.toEqual([{ reason: "evidence_rule_not_decided", line: 2 }]);
      });
    });

    it("takes a gift from Core only when it is dated before the opening and of that Fund", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const other = await addFund(db, org);

        const [before, after, elsewhere] = [
          await giftToFund(db, org, fund, YEAR_BEFORE, 100_000),
          await giftToFund(db, org, fund, OPENING, 100_000),
          await giftToFund(db, org, other, YEAR_BEFORE, 100_000),
        ];

        const naming = async (gift: string) =>
          await findingsOf(db, org, against(DUE, { gift_id: gift })(fund));

        await expect(naming(before)).resolves.toEqual([]);
        await expect(naming(after)).resolves.toEqual([
          { reason: "gift_after_opening", line: 2 },
        ]);
        await expect(naming(elsewhere)).resolves.toEqual([
          { reason: "gift_of_other_fund", line: 2 },
        ]);
      });
    });

    const LAST_DAY = `${LAST_OPENING.slice(0, 4)}-12-31T12:00:00Z`;

    it("refuses more than what is left of the gift in that Fund", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const gift = await giftToFund(db, org, fund, YEAR_BEFORE, 50_000);

        const naming = async (balance: number, account = DUE) =>
          await findingsOf(db, org, [
            carried(BANK, fund, -balance),
            carried(account, fund, balance, { gift_id: gift }),
          ]);

        await expect(naming(-900_000)).resolves.toEqual([
          { reason: "gift_amount_too_large", line: 2, amount: 850_000 },
        ]);
        await expect(naming(50_001, DISPUTED)).resolves.toEqual([
          { reason: "gift_amount_too_large", line: 2, amount: 1 },
        ]);
        await expect(naming(-50_000)).resolves.toEqual([]);

        await changeOfGift(
          db,
          gift,
          "refund_reversal",
          -20_000,
          `${OPENING}T12:00:00Z`,
        );
        await expect(naming(-50_000)).resolves.toEqual([]);

        await changeOfGift(db, gift, "refund_reversal", -20_000, LAST_DAY);
        await expect(naming(-30_000)).resolves.toEqual([]);
        await expect(naming(-30_001)).resolves.toEqual([
          { reason: "gift_amount_too_large", line: 2, amount: 1 },
        ]);
      });
    });

    it("counts what went back in one Fund against that Fund alone", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const wells = await addFund(db, org);

        const gift = await giftToFund(
          db,
          org,
          fund,
          YEAR_BEFORE,
          50_000,
          null,
          { fund: wells, amount: 30_000 },
        );

        await changeOfGift(db, gift, "refund_reversal", -20_000, LAST_DAY);

        const naming = async (of: string, balance: number) =>
          await findingsOf(db, org, [
            carried(BANK, of, balance),
            carried(DUE, of, -balance, { gift_id: gift }),
          ]);

        await expect(naming(fund, 30_001)).resolves.toEqual([
          { reason: "gift_amount_too_large", line: 2, amount: 1 },
        ]);
        await expect(naming(fund, 30_000)).resolves.toEqual([]);
        await expect(naming(wells, 30_000)).resolves.toEqual([]);
      });
    });

    it("refuses any balance on a gift that went back in full", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const gift = await giftToFund(db, org, fund, YEAR_BEFORE, 100_000);
        await changeOfGift(db, gift, "void", -100_000, LAST_DAY);
        await expect(
          findingsOf(db, org, against(DUE, { gift_id: gift })(fund)),
        ).resolves.toEqual([
          { reason: "gift_amount_too_large", line: 2, amount: 100_000 },
        ]);
      });
    });

    it("refuses a Fund that serves one worker and never says its name", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const worker = await workerFund(org);

        const preparation = await saved(db, org, [
          ...simple(fund),
          ...simple(worker),
        ]);

        const shown = await packageAt(db, org, preparation);
        expect(shown.findings).toEqual([
          { reason: "fund_of_one_worker", line: 3 },
          { reason: "fund_of_one_worker", line: 4 },
        ]);
        expect(shown.funds).toEqual([
          expect.objectContaining({ fund_id: fund, fund_name: "Clean water" }),
          expect.objectContaining({ fund_id: worker, fund_name: null }),
        ]);
        expect(JSON.stringify(shown)).not.toContain("Worker of the north");
      });
    });
  });

  const workerFund = async (org: Org) => {
    await role(db, null);
    const fund = randomUUID();
    await db.query("SET LOCAL session_replication_role = replica");
    await db.query(
      `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, currency, fund_kind,
         missionary_id, restriction_class, fund_code)
       VALUES ($1, $2, $3, 'Worker of the north', 'usd', 'missionary', gen_random_uuid(), 'unrestricted', 'workers-own')`,
      [fund, org.tenant, org.entity],
    );
    await db.query("SET LOCAL session_replication_role = origin");

    return fund;
  };

  describe("what the whole opening still lacks", () => {
    it("says that there are no lines", async () => {
      await inTx(db, async () => {
        const { org } = await openingOrg(db);
        await expect(findingsOf(db, org, [])).resolves.toEqual([
          { reason: "lines_missing" },
        ]);
      });
    });

    it("says by how much and in which Fund it is out of balance, although the whole adds up", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const other = await addFund(db, org);

        const found = await findingsOf(db, org, [
          carried(BANK, fund, 700),
          carried(NET_ASSETS, other, -700),
        ]);

        expect(found).toHaveLength(2);
        expect(found).toEqual(
          expect.arrayContaining([
            { reason: "fund_unbalanced", fund_id: fund, amount: 700 },
            { reason: "fund_unbalanced", fund_id: other, amount: -700 },
          ]),
        );
      });
    });

    it("says that a balance of the old books is missing", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        await expect(
          findingsOf(db, org, [
            carried(BANK, fund, 700),
            carried(NET_ASSETS, fund, -700, {
              closing_balance: -900,
              reason: "An error in the old books.",
            }),
          ]),
        ).resolves.toEqual([{ reason: "closing_unbalanced", amount: -200 }]);
      });
    });

    it("says that loans between Funds do not cancel", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        await expect(
          findingsOf(db, org, [
            carried("1300", fund, 700),
            carried(NET_ASSETS, fund, -700),
          ]),
        ).resolves.toEqual([{ reason: "fund_loans_unequal", amount: 700 }]);
      });
    });

    it("refuses old books that hold something on or after the opening date", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        await expect(
          findingsOf(db, org, simple(fund), { after: null }),
        ).resolves.toEqual([{ reason: "old_books_not_answered" }]);
        await expect(
          findingsOf(db, org, simple(fund), { after: "exist" }),
        ).resolves.toEqual([{ reason: "old_books_not_closed" }]);
        expect(
          (
            await save(db, org, simple(fund), {
              after: "exist",
              attested: true,
            })
          ).data,
        ).toEqual(refused("package_unfinished"));
        expect((await open(db, org)).data).toEqual(
          refused("package_unfinished"),
        );
      });
    });
  });

  describe("saving", () => {
    it("keeps every version, and lets a colleague go on where another stopped", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const second = await saved(db, org, [carried(BANK, fund, 100)]);
        const colleague = await staff(db, org, "finance");
        const third = await saved(db, org, simple(fund), { who: colleague });
        expect(third).toBe(second + 1);

        const shown = await packageAt(db, org, third);
        expect(shown).toMatchObject({ state: "open", version: 3 });
        expect(rowsIn(shown.versions).map(({ version }) => version)).toEqual([
          3, 2, 1,
        ]);
        await expect(packageAt(db, org, second)).resolves.toMatchObject({
          state: "replaced",
          lines: [expect.objectContaining({ account: BANK, balance: 100 })],
          findings: [],
        });
        expect(rowsIn((await booksOf(db, org)).preparations)).toHaveLength(1);
      });
    });

    it("refuses a change made on an older version", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const last = await saved(db, org, simple(fund));
        expect(
          (
            await save(db, org, [], {
              extra: { p_expected_preparation: last - 1 },
            })
          ).data,
        ).toEqual({ outcome: "stale" });
        await expect(packageAt(db, org, last)).resolves.toMatchObject({
          state: "open",
        });
      });
    });

    it("answers a repeated save once, and refuses other words under the same command", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const extra = { p_command_id: randomUUID(), p_expected_preparation: 1 };
        expect(
          (await save(db, org, simple(fund), { extra })).data,
        ).toMatchObject({ outcome: "applied" });
        expect(
          (await save(db, org, simple(fund), { extra })).data,
        ).toMatchObject({ outcome: "exact_replay", preparation: 2 });
        expect((await save(db, org, [], { extra })).data).toEqual({
          outcome: "semantic_conflict",
        });
        expect(
          (await save(db, org, simple(fund), { extra, attested: true })).data,
        ).toEqual({ outcome: "semantic_conflict" });
      });
    });

    it("takes the attestation only for a finished package, and only with its own words", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        expect((await save(db, org, [], { attested: true })).data).toEqual(
          refused("package_unfinished"),
        );
        expect(
          (
            await save(db, org, simple(fund), {
              attested: true,
              extra: {
                p_attestation_sha256: await attestationOf(db, org, "none"),
              },
            })
          ).data,
        ).toEqual({ outcome: "stale" });
        await saved(db, org, simple(fund));
        expect((await open(db, org)).data).toEqual(
          refused("attestation_missing"),
        );
      });
    });

    it("never replaces books prepared from nothing, nor the other way round", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        expect((await prepare(db, org)).data).toMatchObject({
          outcome: "applied",
        });
        expect((await save(db, org, [])).data).toEqual(
          refused("preparation_open"),
        );
        await abandon(db, org);
        await saved(db, org, []);
        expect((await prepare(db, org)).data).toEqual(
          refused("preparation_open"),
        );
      });
    });

    it("can be given up, and stays readable", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const last = await saved(db, org, simple(fund));
        expect(
          (await abandon(db, org, { p_preparation: last })).data,
        ).toMatchObject({ outcome: "applied" });
        await expect(packageAt(db, org, last)).resolves.toMatchObject({
          state: "abandoned",
        });
        const next = await saved(db, org, []);
        await expect(packageAt(db, org, next)).resolves.toMatchObject({
          version: 1,
        });
      });
    });

    it.each([
      ["a list that is not one", { old_books_after_opening: null, lines: {} }],
      ["another key", { ...packageOf([]), plug: true }],
      ["another key in a line", packageOf([{ plug: true }])],
      ["a line that is not one", { old_books_after_opening: null, lines: [7] }],
      ["part of a cent", packageOf([{ balance: 10.5 }])],
      ["an amount in words", packageOf([{ balance: "10" }])],
      ["a day that does not exist", packageOf([{ ends_on: "2027-02-30" }])],
      ["an identifier that is none", packageOf([{ fund_id: "general" }])],
      ["a line break", packageOf([{ reason: "one\ntwo" }])],
      ["an empty reason", packageOf([{ reason: "  " }])],
      ["a long source", packageOf([{ source: "x".repeat(201) }])],
      ["a long reference", packageOf([{ gift_reference: "x".repeat(101) }])],
      ["a long reason", packageOf([{ reason: "x".repeat(501) }])],
    ])("refuses %s", async (_name, content) => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        expect(
          (await save(db, org, [], { answers: { package: content } })).data,
        ).toEqual(refused("package_malformed"));
      });
    });

    it("takes 500 lines and refuses 501", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);

        const many = (count: number) =>
          Array.from({ length: count }, () => carried(BANK, fund, 1));

        expect((await save(db, org, many(501))).data).toEqual(
          refused("package_too_long"),
        );
        await saved(db, org, many(500));
      });
    });

    it("opens only on the first day of the present or the next fiscal year", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);

        const on = async (opening_date: string) =>
          (await save(db, org, simple(fund), { answers: { opening_date } }))
            .data;

        await expect(on(LAST_OPENING)).resolves.toEqual(
          refused("opening_date_not_offered"),
        );
        await expect(on("2026-07-01")).resolves.toMatchObject({
          outcome: "refused",
        });
        await expect(on(NEXT_OPENING)).resolves.toMatchObject({
          outcome: "applied",
        });
      });
    });

    it("stays possible with gifts in Core, when starting from nothing is refused", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const fund = await addFund(db, org);
        await giftToFund(db, org, fund, YEAR_BEFORE);
        expect((await prepare(db, org)).data).toEqual(
          refused("earlier_activity"),
        );
        await expect(findingsOf(db, org, simple(fund))).resolves.toEqual([]);
      });
    });
  });

  describe("gifts Core already has", () => {
    it("shows those before the opening by Fund and never puts them into a line", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        await giftToFund(db, org, fund, YEAR_BEFORE, 700);
        await giftToFund(db, org, fund, "2025-12-31", 300);
        const preparation = await saved(db, org, []);
        const shown = await packageAt(db, org, preparation);
        expect(shown.gifts_before).toEqual([
          { fund_id: fund, fund_name: "Clean water", gifts: 2, amount: 1000 },
        ]);
        expect(shown.lines).toEqual([]);
        expect(JSON.stringify(shown)).not.toContain("Fixture donor");
      });
    });

    it("takes off what went back before the opening", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const other = await addFund(db, org);
        const part = await giftToFund(db, org, fund, YEAR_BEFORE, 700);
        const whole = await giftToFund(db, org, other, YEAR_BEFORE, 300);
        const at = `${YEAR_BEFORE}T12:00:00Z`;
        await changeOfGift(db, part, "refund_reversal", -200, at);
        await changeOfGift(
          db,
          part,
          "refund_reversal",
          -50,
          `${OPENING}T12:00:00Z`,
        );
        await changeOfGift(db, whole, "refund_reversal", -300, at);
        const preparation = await saved(db, org, []);
        await expect(packageAt(db, org, preparation)).resolves.toMatchObject({
          gifts_before: [
            { fund_id: fund, fund_name: "Clean water", gifts: 1, amount: 500 },
          ],
        });
      });
    });

    it("lists the open disputes on earlier gifts that no line names", async () => {
      await inTx(db, async () => {
        const { org: started, side } = await startedSide(db);
        const { org, fund } = await openingOrg(db, {}, started);
        const early = `${YEAR_BEFORE}T12:00:00Z`;

        const given = async (date = YEAR_BEFORE) =>
          await onlineGift(db, side, org, fund, date);

        const [first, second, won, late, since] = [
          await given(),
          await given(),
          await given(),
          await given(),
          await given(OPENING),
        ];

        await disputeOf(db, side, first, "open", { from: early });
        await disputeOf(db, side, second, "open", { from: early });
        await disputeOf(db, side, won, "won", { from: early });
        await disputeOf(db, side, late, "open", {
          from: `${OPENING}T12:00:00Z`,
        });
        await disputeOf(db, side, since, "open", { from: early });

        const disputesWith = async (lines: JsonObject[]) =>
          rowsIn(
            (await packageAt(db, org, await saved(db, org, lines)))
              .open_disputes,
          );

        const listed = ({ gift, amount }: typeof first) => ({
          gift_id: gift,
          gift_date: YEAR_BEFORE,
          amount,
        });

        const naming = (gift_id: string, account = DISPUTED) =>
          carried(account, fund, 100, { gift_id });

        const all = await disputesWith([]);
        expect(all).toHaveLength(2);
        expect(all).toEqual(
          expect.arrayContaining([listed(first), listed(second)]),
        );
        await expect(disputesWith([naming(first.gift)])).resolves.toEqual([
          listed(second),
        ]);
        await expect(
          disputesWith([naming(first.gift), naming(second.donation)]),
        ).resolves.toEqual([]);
        await expect(
          disputesWith([naming(first.gift, HELD)]),
        ).resolves.toHaveLength(2);
      });
    });

    it("leaves out a gift of the opening date", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        await giftToFund(db, org, fund, OPENING);
        const preparation = await saved(db, org, []);
        await expect(packageAt(db, org, preparation)).resolves.toMatchObject({
          gifts_before: [],
        });
      });
    });
  });

  describe("random packages", () => {
    const POSITIONS = ["1000", "1050", "1400", "1500", "1590", "2600"];

    it("opens every balanced one, and refuses every single change that unbalances one Fund", async () => {
      await assertProperty(
        asyncProperty(
          array(
            array(
              integer({ min: -900_000_000, max: 900_000_000 }).filter(
                (cents) => cents !== 0,
              ),
              { minLength: 1, maxLength: 5 },
            ),
            { minLength: 1, maxLength: 3 },
          ),
          constantFrom(...POSITIONS),
          nat(),
          integer({ min: 1, max: 5000 }),
          async (funds, account, place, change) => {
            await inTx(db, async () => {
              const { org, fund } = await openingOrg(db);

              const ids = [
                fund,
                await addFund(db, org),
                await addFund(db, org),
              ];

              const lines = funds.flatMap((balances, index) => {
                const total = balances.reduce((sum, cents) => sum + cents, 0);
                const id = ids[index] ?? fund;

                return [
                  ...balances.map((cents) => carried(account, id, cents)),
                  ...(total === 0 ? [] : [carried(NET_ASSETS, id, -total)]),
                ];
              });

              const wrong = lines[place % lines.length];

              if (!wrong) {
                throw new Error("Expected a line to change");
              }

              const by = wrong.balance + change === 0 ? -change : change;

              const changed = lines.map((line) =>
                line === wrong
                  ? {
                      ...line,
                      balance: line.balance + by,
                      reason: "Changed on purpose.",
                    }
                  : line,
              );

              const found = await findingsOf(db, org, changed);
              expect(found).toEqual([
                {
                  reason: "fund_unbalanced",
                  fund_id: wrong.fund_id,
                  amount: by,
                },
              ]);
              expect(
                (await save(db, org, changed, { attested: true })).data,
              ).toEqual(refused("package_unfinished"));
              expect((await open(db, org)).data).toEqual(
                refused("package_unfinished"),
              );
              await saved(db, org, lines, { attested: true });
              await opened(db, org);
            });
          },
        ),
        { numRuns: 15 },
      );
    }, 120_000);
  });

  describe("evidence", () => {
    it("keeps a file once, for one organization and entity", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const file = await uploaded(db, org.finance);
        expect((await keep(db, org, file)).data).toMatchObject({
          outcome: "applied",
          file_id: file,
        });
        expect((await keep(db, org, file)).data).toMatchObject({
          outcome: "exact_replay",
        });
        expect(
          (await keep(db, org, file, { p_shows: "unpaid_bills" })).data,
        ).toEqual({ outcome: "semantic_conflict" });

        const neighbour = { ...org, ...(await neighbourOf(db, org)) };
        expect((await keep(db, neighbour, file)).data).not.toMatchObject({
          outcome: "applied",
        });

        const opening = async (who = org.finance) =>
          (
            await callOpenings(db, who, "open_opening_file", {
              p_file_id: file,
            })
          ).data;

        await expect(opening()).resolves.toMatchObject({ opened: true });
        await expect(opening(neighbour.finance)).resolves.toEqual({
          opened: false,
          refusal: "not_found",
        });
        const preparation = await saved(db, org, simple(fund));
        await expect(packageAt(db, org, preparation)).resolves.toMatchObject({
          files: [
            expect.objectContaining({
              file_id: file,
              shows: "accountant_schedule",
              label: "Schedule of restrictions",
            }),
          ],
        });

        const [audit] = await rowsOf(db, "public.audit_logs", [
          org.tenant,
        ]).then((rows) =>
          rows.filter(({ action }) => action === "native_books_evidence_kept"),
        );

        expect(JSON.stringify(audit)).not.toContain("Schedule of restrictions");
      });
    });

    it.each([
      ["no label", { p_label: " " }],
      ["a label with a line break", { p_label: "a\nb" }],
      ["a long label", { p_label: "x".repeat(101) }],
      ["an unknown kind", { p_shows: "anything" }],
    ])("refuses %s", async (_name, extra) => {
      await inTx(db, async () => {
        const { org } = await openingOrg(db);
        const file = await uploaded(db, org.finance);
        expect((await keep(db, org, file, extra)).error).toMatchObject({
          code: "22023",
        });
      });
    });

    it("takes no more files once the books are open", async () => {
      await inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const file = await uploaded(db, org.finance);
        await saved(db, org, simple(fund), { attested: true });
        await opened(db, org);
        expect((await keep(db, org, file)).data).toEqual(
          refused("native_books_started"),
        );
      });
    });

    it.each([
      `UPDATE ${FILES} SET label = 'x' WHERE tenant_id = $1`,
      `DELETE FROM ${FILES} WHERE tenant_id = $1`,
      `UPDATE ${PREPARATIONS} SET attested = TRUE WHERE tenant_id = $1`,
      `DELETE FROM ${PREPARATIONS} WHERE tenant_id = $1`,
      `DELETE FROM ${DECISIONS} WHERE tenant_id = $1`,
    ])("refuses the owner %s", async (sql) => {
      await inTx(db, async () => {
        const { org } = await openingOrg(db);
        await saved(db, org, []);
        await kept(db, org);
        await role(db, null);
        const answer = await attempt(db, sql, [org.tenant]);
        expect(answer.code).toBe("23514");
      });
    });
  });
});
