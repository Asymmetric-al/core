import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import {
  callFieldAccounts,
  fieldAccountsFor,
} from "../issue-1133/field-accounts-harness";
import {
  auditsOf,
  catalogOf,
  creationArguments,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  APPEND,
  COVERAGE,
  ENTRIES,
  MONEY_TABLES,
  OCCURRENCES,
  POLICIES,
  addCoverage,
  addEntry,
  allowOldEntries,
  append,
  atCommit,
  both,
  catchingSettler,
  countsOf,
  covered,
  giftWithLines,
  onAccount,
  onControl,
  openAccount,
  positions,
  postEntry,
  postSuccessor,
  received,
  supportOrg,
} from "./occurrences-harness";
import type { Gift, Occurrence, Scope } from "./occurrences-harness";

const MIGRATIONS = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations",
);

const MIGRATION = "20270357366666_al1140_field_account_occurrences.sql";

const NONE = { occurrences: 0, entries: 0, coverage: 0 };

const ONE = { occurrences: 1, entries: 2, coverage: 1 };

const MAX_MINOR = 9_223_372_036_854_775_807n;

const CLOSED = { code: "23514", message: "field_account_occurrence_closed" };

const insideOneTransaction = (file: string) =>
  readFileSync(path.join(MIGRATIONS, file), "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const firstLine = ({ lines }: Gift) => readText(lines[0]);

async function insertHeader(db: Client, org: Scope, gift: Gift) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO ${OCCURRENCES}
       (id, tenant_id, legal_entity_id, currency, kind, posted_gift_id,
        occurred_on, recorded_at, assessment_policy_id)
     SELECT $1, tenant_id, legal_entity_id, 'usd', 'gift', $2, CURRENT_DATE, now(), id
       FROM ${POLICIES} WHERE tenant_id = $3 AND legal_entity_id = $4 AND version = 1`,
    [id, gift.id, org.tenant, org.entity],
  );

  return id;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1140 and AL-1143: one balanced occurrence under a field account",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const policiesOf = async (tenant: string) => {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT legal_entity_id, version::int, method, command_id FROM ${POLICIES}
              WHERE tenant_id = $1 ORDER BY legal_entity_id, version`,
            [tenant],
          )
        ).rows,
      );
    };

    const factsOf = async (table: string, gift: string) =>
      readRows(
        (
          await db.query(
            `SELECT id, posted_gift_line_id FROM public.${table} WHERE posted_gift_id = $1 ORDER BY created_at, id`,
            [gift],
          )
        ).rows,
      ).map(({ id, posted_gift_line_id: line }) => ({
        id: readText(id),
        line: readText(line),
      }));

    it("keeps both sides of a gift as rows of their own, and the balance is their sum", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [10_000]);
        await expect(
          atCommit(db, () => append(db, org, received(org.x, gift, 10_000))),
        ).resolves.toBe("committed");
        await expect(positions(db, org.tenant)).resolves.toEqual({
          [org.x]: "10000",
          control: "-10000",
        });

        const { rows } = await db.query(
          `SELECT o.kind, o.occurred_on::text, o.recorded_at >= transaction_timestamp() AS now,
                  p.method, count(DISTINCT e.id)::int AS entries
             FROM ${OCCURRENCES} AS o
             JOIN ${ENTRIES} AS e ON e.occurrence_id = o.id
             JOIN ${POLICIES} AS p ON p.id = o.assessment_policy_id
            WHERE o.tenant_id = $1 GROUP BY o.id, p.method`,
          [org.tenant],
        );

        expect(rows).toEqual([
          {
            kind: "gift",
            occurred_on: "2026-03-04",
            now: true,
            method: "no_assessment",
            entries: 2,
          },
        ]);
      });
    });

    it("requires full account and control amounts for a real move before covering it and applying a refund", async () => {
      await inTx(db, async () => {
        const kit = postingKit(db);
        const { A, admin } = await kit.world();
        await grantAllEntities(db, admin);
        const org = { tenant: A.tenant, entity: A.entity, finance: admin };
        const x = await openAccount(db, org, "Ana and Bo, Tirana");
        const y = await openAccount(db, org, "Water", { first: false });
        const water = await addFund(db, A, "Water");

        const stage = await kit.stage(A, admin, {
          lines: [{ amount: 10_000 }],
        });

        const { posted_gift_id: gift } = await kit.approve(stage);
        await role(db, null);

        const { rows } = await db.query(
          "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1",
          [gift],
        );

        const line = readText(readRow(rows[0]).id);

        const change = async (occurrence: Omit<Occurrence, "gift">) =>
          await atCommit(db, () => append(db, org, { gift, ...occurrence }));

        await expect(
          change(received(x, { id: gift, lines: [line] }, 10_000)),
        ).resolves.toBe("committed");

        await kit.directCorrections(admin);
        await kit.correct(admin, gift, "fund_correction", {
          lineId: line,
          fundId: water,
        });
        await role(db, null);
        const moved = await factsOf("posted_gift_entries", gift);
        const successors = await factsOf("posted_gift_successors", gift);
        expect([moved.length, successors.length]).toEqual([2, 1]);

        const move = (amount: number, control = amount) =>
          change({
            kind: "gift_moved",
            entries: [
              onAccount(x, line, -amount),
              onAccount(y, line, amount),
              onControl(line, control),
              onControl(line, -control),
            ],
            coverage: [
              ...moved.map(({ id }) => covered(line, id, "entry")),
              ...successors.map(({ id }) => covered(line, id, "successor")),
            ],
          });

        await expect(move(1)).resolves.toBe("field_account_coverage_amount");
        await expect(move(1, 10_000)).resolves.toBe(
          "field_account_coverage_amount",
        );
        await expect(move(10_000, 1)).resolves.toBe(
          "field_account_coverage_amount",
        );
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(ONE);
        await expect(move(10_000)).resolves.toBe("committed");
        await expect(positions(db, org.tenant)).resolves.toEqual({
          [x]: "0",
          [y]: "10000",
          control: "-10000",
        });

        await kit.event(stage, "refund", "succeeded", 3000);
        await role(db, null);
        const known = new Set(moved.map(({ id }) => id));

        const refunds = (await factsOf("posted_gift_entries", gift)).filter(
          ({ id }) => !known.has(id),
        );

        expect(refunds).toHaveLength(1);
        await expect(
          change({
            kind: "gift_reversal",
            entries: [onAccount(y, line, -3000), onControl(line, 3000)],
            coverage: refunds.map(({ id }) => covered(line, id, "entry")),
          }),
        ).resolves.toBe("committed");
        await expect(positions(db, org.tenant)).resolves.toEqual({
          [x]: "0",
          [y]: "7000",
          control: "-7000",
        });
      });
    });

    it.each([
      ["jpy", 0],
      ["kwd", 3],
    ])(
      "counts %s, with %i decimals, in whole minor units",
      async (currency, exponent) => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          await db.query(
            "ALTER TABLE public.legal_entities DROP CONSTRAINT legal_entities_currency_check",
          );

          const { rows } = await db.query(
            `WITH changed AS (UPDATE public.legal_entities SET currency = $2 WHERE id = $1)
             SELECT exponent::int FROM public.currency_metadata WHERE code = $2`,
            [org.entity, currency],
          );

          expect(rows).toEqual([{ exponent }]);

          const account = await openAccount(db, org, "Osaka", { currency });
          const gift = await giftWithLines(db, org, [1], { currency });
          await expect(
            atCommit(db, () =>
              append(db, org, { ...received(account, gift, 1.5), currency }),
            ),
          ).resolves.toMatch(/^22P02 /u);
          await expect(
            atCommit(db, () =>
              append(db, org, { ...received(account, gift, 1), currency }),
            ),
          ).resolves.toBe("committed");
          await expect(positions(db, org.tenant)).resolves.toEqual({
            [account]: "1",
            control: "-1",
          });
          await expect(
            atCommit(db, () => append(db, org, received(account, gift, 1))),
          ).resolves.toBe("field_account_occurrences_gift_fk");
        });
      },
    );

    it("keeps checking the original amount when the gift has an old entry without a line", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100]);
        const line = firstLine(gift);
        await allowOldEntries(db);
        await postEntry(db, org, gift.id, null, -1);

        await expect(
          atCommit(db, () =>
            append(db, org, {
              gift: gift.id,
              entries: [
                onAccount(org.x, line, MAX_MINOR.toString()),
                onAccount(org.x, line, MAX_MINOR.toString()),
                onControl(line, (-MAX_MINOR).toString()),
                onControl(line, (-MAX_MINOR).toString()),
              ],
              coverage: [covered(line)],
            }),
          ),
        ).resolves.toBe("field_account_coverage_amount");
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
        await expect(
          atCommit(db, () => append(db, org, received(org.x, gift, 100))),
        ).resolves.toBe("committed");
      });
    });

    it("adds two posted gifts beyond 64 bits across months and refuses an oversized entry", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);

        const first = await giftWithLines(db, org, [MAX_MINOR], {
          date: "2026-02-04",
        });

        const second = await giftWithLines(db, org, [MAX_MINOR], {
          date: "2026-03-04",
        });

        const credit = (gift: Gift, amount: bigint) => {
          const line = firstLine(gift);

          return atCommit(db, () =>
            append(db, org, {
              gift: gift.id,
              entries: [
                onAccount(org.x, line, amount.toString()),
                onControl(line, (-amount).toString()),
              ],
              coverage: [covered(line)],
            }),
          );
        };

        await expect(credit(first, MAX_MINOR + 1n)).resolves.toMatch(
          /^22003 /u,
        );
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
        await expect(credit(first, MAX_MINOR)).resolves.toBe("committed");
        await expect(credit(second, MAX_MINOR)).resolves.toBe("committed");
        await expect(positions(db, org.tenant)).resolves.toEqual({
          [org.x]: "18446744073709551614",
          control: "-18446744073709551614",
        });
      });
    });

    it.each<[string, (x: string, line: string) => Partial<Occurrence>, string]>(
      [
        [
          "without its control side",
          (x, line) => ({ entries: [onAccount(x, line, 100)] }),
          "field_account_occurrence_unbalanced",
        ],
        [
          "whose account side alone adds up to zero",
          (x, line) => ({
            entries: [onAccount(x, line, 100), onAccount(x, line, -100)],
          }),
          "field_account_occurrence_unbalanced",
        ],
        [
          "with a control side alone",
          (_, line) => ({ entries: [onControl(line, 5), onControl(line, -5)] }),
          "field_account_occurrence_unbalanced",
        ],
        [
          "that is one minor unit out",
          (x, line) => ({
            entries: [onAccount(x, line, 100), onControl(line, -99)],
          }),
          "field_account_occurrence_unbalanced",
        ],
        [
          "without an entry",
          () => ({ entries: [] }),
          "field_account_occurrence_unbalanced",
        ],
        [
          "without coverage",
          () => ({ coverage: [] }),
          "field_account_occurrence_uncovered",
        ],
        [
          "of a kind that is not on the list",
          () => ({ kind: "other" }),
          "field_account_occurrences_kind_check",
        ],
        [
          "on no day",
          () => ({ on: "infinity" }),
          "field_account_occurrences_occurred_on_check",
        ],
        [
          "with an amount of zero",
          (x, line) => ({
            entries: [onAccount(x, line, 0), onControl(line, 0)],
          }),
          "field_account_entries_amount_check",
        ],
        [
          "whose account side names no account",
          (_, line) => ({
            entries: [
              { ...onControl(line, 100), side: "account" },
              onControl(line, -100),
            ],
          }),
          "field_account_entries_account_check",
        ],
        [
          "whose control side names an account",
          (x, line) => ({
            entries: [
              onAccount(x, line, 100),
              { ...onAccount(x, line, -100), side: "control" },
            ],
          }),
          "field_account_entries_account_check",
        ],
        [
          "with a third side",
          (x, line) => ({
            entries: [
              { ...onAccount(x, line, 100), side: "suspense" },
              onControl(line, -100),
            ],
          }),
          "field_account_entries_side_check",
        ],
      ],
    )(
      "refuses an occurrence %s and keeps nothing",
      async (_, changes, said) => {
        await inTx(db, async () => {
          const org = await supportOrg(db);
          const gift = await giftWithLines(db, org, [100]);
          await expect(
            atCommit(db, () =>
              append(db, org, {
                ...received(org.x, gift, 100),
                ...changes(org.x, firstLine(gift)),
              }),
            ),
          ).resolves.toBe(said);
          await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
        });
      },
    );

    it("counts a fact once for each line, whatever the occurrence is called", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100, 200]);
        const [first = "", second = ""] = gift.lines;
        await expect(
          atCommit(db, () => append(db, org, received(org.x, gift, 100))),
        ).resolves.toBe("committed");

        for (const again of [
          received(org.x, gift, 100),
          { ...received(org.y, gift, 70), kind: "gift_correction" },
        ]) {
          await expect(
            atCommit(db, () => append(db, org, again)),
          ).resolves.toBe("field_account_coverage_once_key");
        }

        await allowOldEntries(db);
        const old = await postEntry(db, org, gift.id, null, -30);

        const refund = (line: string, minor: number): Occurrence => ({
          gift: gift.id,
          kind: "gift_reversal",
          entries: [onAccount(org.x, line, -minor), onControl(line, minor)],
          coverage: [covered(line, old, "entry")],
        });

        await expect(
          atCommit(db, () => append(db, org, refund(first, 10))),
        ).resolves.toBe("committed");
        await expect(
          atCommit(db, () => append(db, org, refund(second, 20))),
        ).resolves.toBe("field_account_line_uncounted");
        await expect(
          atCommit(db, () =>
            append(
              db,
              org,
              received(org.x, { id: gift.id, lines: [second] }, 200),
            ),
          ),
        ).resolves.toBe("committed");
        await expect(
          atCommit(db, () => append(db, org, refund(second, 20))),
        ).resolves.toBe("committed");
        await expect(
          atCommit(db, () => append(db, org, refund(second, 20))),
        ).resolves.toBe("field_account_coverage_once_key");
        await expect(countsOf(db, [org.tenant])).resolves.toEqual({
          occurrences: 4,
          entries: 8,
          coverage: 4,
        });
      });
    });

    it("checks each historic share at the time of the entry and leaves rejected facts available", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100, 200]);
        const [first = "", second = ""] = gift.lines;
        await allowOldEntries(db);
        const before = await postEntry(db, org, gift.id, second, -100);
        const old = await postEntry(db, org, gift.id, null, -21);
        const after = await postEntry(db, org, gift.id, first, 50);

        const store = (occurrence: Occurrence) =>
          atCommit(db, () => append(db, org, occurrence));

        const pair = (x: number, y: number) =>
          both(
            { account: org.x, amount: x },
            { account: org.y, amount: y },
            gift,
          );

        const split = (x: number, y: number) =>
          store({
            ...pair(x, y),
            kind: "gift_correction",
            coverage: [
              covered(first, old, "entry"),
              covered(second, old, "entry"),
            ],
          });

        await expect(store(pair(100, 200))).resolves.toBe("committed");
        await expect(
          store({
            ...received(org.y, { id: gift.id, lines: [second] }, -100),
            kind: "gift_correction",
            coverage: [covered(second, before, "entry")],
          }),
        ).resolves.toBe("committed");
        await expect(split(-11, -10)).resolves.toBe(
          "field_account_coverage_amount",
        );
        await expect(countsOf(db, [org.tenant])).resolves.toEqual({
          occurrences: 2,
          entries: 6,
          coverage: 3,
        });
        await expect(split(-10, -11)).resolves.toBe("committed");

        const later = (amount: number) =>
          store({
            ...received(org.x, gift, amount),
            kind: "gift_correction",
            coverage: [covered(first, after, "entry")],
          });

        await expect(later(49)).resolves.toBe("field_account_coverage_amount");
        await expect(later(50)).resolves.toBe("committed");
        await expect(positions(db, org.tenant)).resolves.toEqual({
          [org.x]: "140",
          [org.y]: "89",
          control: "-229",
        });
      });
    });

    it("covers only facts of the gift itself, for the line they are about", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100, 200]);
        const other = await giftWithLines(db, org, [100]);
        const [first = "", second = ""] = gift.lines;

        await allowOldEntries(db);
        const own = await postEntry(db, org, gift.id, second, -10);
        const foreign = await postEntry(db, org, other.id, null, -10);
        const correction = await postSuccessor(db, org, gift.id, second);
        const strange = await postSuccessor(db, org, other.id, null);

        for (const [coverage, said] of [
          [covered(first, own, "entry"), /field_account_source_unknown/u],
          [covered(first, foreign, "entry"), /field_account_source_unknown/u],
          [
            covered(first, randomUUID(), "entry"),
            /field_account_source_unknown/u,
          ],
          [covered(first, own, "successor"), /field_account_source_unknown/u],
          [
            covered(first, correction, "successor"),
            /field_account_source_unknown/u,
          ],
          [
            covered(first, strange, "successor"),
            /field_account_source_unknown/u,
          ],
          [covered(firstLine(other)), /field_account_coverage_line_fk/u],
          [covered(first, second), /field_account_coverage_line_check/u],
          [
            covered(first, first, "donation"),
            /field_account_coverage_source_kind_check/u,
          ],
        ] as const) {
          await expect(
            atCommit(db, () =>
              append(db, org, {
                ...received(org.x, gift, 100),
                coverage: [coverage],
              }),
            ),
            JSON.stringify(coverage),
          ).resolves.toMatch(said);
        }

        await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
        await expect(
          atCommit(db, () =>
            append(db, org, {
              ...received(org.x, gift, 100),
              coverage: [covered(first), covered(second, own, "entry")],
            }),
          ),
        ).resolves.toBe("field_account_coverage_amount");
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
        await db.query(
          `ALTER TABLE ${COVERAGE} DROP CONSTRAINT field_account_coverage_source_kind_check`,
        );
        await expect(
          atCommit(db, () =>
            append(db, org, {
              ...received(org.x, gift, 100),
              coverage: [covered(first), covered(first, first, "link")],
            }),
          ),
        ).resolves.toMatch(/field_account_source_unknown/u);
      });
    });

    it("rejects swapped controls even when the gift total balances", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100, 200]);

        const store = (first: number, second: number) =>
          atCommit(db, () =>
            append(
              db,
              org,
              both(
                { account: org.x, amount: 100, control: first },
                { account: org.y, amount: 200, control: second },
                gift,
              ),
            ),
          );

        await expect(store(-200, -100)).resolves.toBe(
          "field_account_coverage_amount",
        );
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
        await expect(store(-100, -200)).resolves.toBe("committed");
      });
    });

    it("covers a line only together with its money, so a fund that feeds an account later still counts", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [10_000, 5000]);
        const [first = "", second = ""] = gift.lines;
        const later: Gift = { id: gift.id, lines: [second] };

        const stored = async (occurrence: Occurrence) =>
          await atCommit(db, () => append(db, org, occurrence));

        await expect(
          stored({
            ...received(org.x, gift, 10_000),
            coverage: [covered(first), covered(second)],
          }),
        ).resolves.toBe("field_account_coverage_amount");
        await expect(stored(received(org.x, gift, 9999))).resolves.toBe(
          "field_account_coverage_amount",
        );
        await expect(stored(received(org.x, gift, 10_000))).resolves.toBe(
          "committed",
        );
        await expect(stored(received(org.y, later, 5000))).resolves.toBe(
          "committed",
        );
        const refund = await postEntry(db, org, gift.id, second, -10);
        await expect(
          stored({
            ...both(
              { account: org.x, amount: 5 },
              { account: org.y, amount: -10 },
              gift,
            ),
            coverage: [covered(second, refund, "entry")],
          }),
        ).resolves.toBe("field_account_coverage_amount");
        await expect(positions(db, org.tenant)).resolves.toEqual({
          [org.x]: "10000",
          [org.y]: "5000",
          control: "-15000",
        });
      });
    });

    it("leaves the arrival of a move uncovered until the new fund feeds an account", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [10_000]);
        const line = firstLine(gift);
        await append(db, org, received(org.x, gift, 10_000));
        const to = await postEntry(db, org, gift.id, line, 10_000);
        const from = await postEntry(db, org, gift.id, line, -10_000);
        const successor = await postSuccessor(db, org, gift.id, line);

        const moved = async (
          account: string,
          amount: number,
          coverage: Occurrence["coverage"],
        ) =>
          await atCommit(db, () =>
            append(db, org, {
              ...received(account, gift, amount),
              kind: "gift_moved",
              coverage,
            }),
          );

        const arrival = [
          covered(line, to, "entry"),
          covered(line, successor, "successor"),
        ];

        await expect(
          moved(org.x, -10_000, [covered(line, from, "entry"), ...arrival]),
        ).resolves.toBe("field_account_coverage_amount");
        await expect(
          moved(org.x, -10_000, [covered(line, from, "entry")]),
        ).resolves.toBe("committed");
        await expect(moved(org.y, 10_000, arrival)).resolves.toBe("committed");
        await expect(positions(db, org.tenant)).resolves.toEqual({
          [org.x]: "0",
          [org.y]: "10000",
          control: "-10000",
        });
      });
    });

    it("counts the gift itself before anything that changes it", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100]);
        const line = firstLine(gift);
        const refund = await postEntry(db, org, gift.id, line, -10);

        const refunded: Occurrence = {
          ...received(org.x, gift, -10),
          kind: "gift_reversal",
          coverage: [covered(line, refund, "entry")],
        };

        await expect(
          atCommit(db, () => append(db, org, refunded)),
        ).resolves.toBe("field_account_line_uncounted");
        await expect(
          atCommit(db, () => append(db, org, received(org.x, gift, 100))),
        ).resolves.toBe("committed");
        await expect(
          atCommit(db, () => append(db, org, refunded)),
        ).resolves.toBe("committed");
      });
    });

    it("refuses a wrong occurrence in the call itself, so that a caller that catches it keeps the gift", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const settle = await catchingSettler(db);
        const gift = await giftWithLines(db, org, [100]);
        const line = firstLine(gift);
        const good = received(org.x, gift, 100);

        for (const [wrong, said] of [
          [
            { ...good, entries: [onAccount(org.x, line, 100)] },
            "field_account_occurrence_unbalanced",
          ],
          [
            {
              ...good,
              entries: [onAccount(org.x, line, 100), onControl(line, -99)],
            },
            "field_account_occurrence_unbalanced",
          ],
          [{ ...good, coverage: [] }, "field_account_occurrence_uncovered"],
        ] as const) {
          await expect(settle(org, wrong)).resolves.toBe(said);
        }

        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);

        const { rows } = await db.query(
          "SELECT id FROM public.posted_gifts WHERE id = $1",
          [gift.id],
        );

        expect(rows).toEqual([{ id: gift.id }]);
        await expect(settle(org, { ...good, coverage: [] })).resolves.toBe(
          "field_account_occurrence_uncovered",
        );
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(settle(org, good)).resolves.toBe("stored");
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(ONE);
      });
    });

    it.each([
      ["entry", addEntry],
      ["coverage", addCoverage],
    ] as const)(
      "refuses extra %s before and after an early balance check",
      async (_, add) => {
        await inTx(db, async () => {
          const org = await supportOrg(db);
          const gift = await giftWithLines(db, org, [100]);
          const id = await append(db, org, received(org.x, gift, 100));
          const written = { id, gift, account: org.x };

          await expect(add(db, org, written)).resolves.toMatchObject(CLOSED);
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          await expect(add(db, org, written)).resolves.toMatchObject(CLOSED);
          await expect(countsOf(db, [org.tenant])).resolves.toEqual(ONE);
        });
      },
    );

    it.each(["entry", "coverage"] as const)(
      "refuses extra %s after a balance check within one statement",
      async (extra) => {
        await inTx(db, async () => {
          const org = await supportOrg(db);
          const gift = await giftWithLines(db, org, [100, 100]);
          await role(db, null);
          await db.query(`
            CREATE FUNCTION pg_temp.check_balance_now(id uuid) RETURNS uuid
            LANGUAGE plpgsql VOLATILE AS $$
            BEGIN
              SET CONSTRAINTS ALL IMMEDIATE;
              RETURN id;
            END;
            $$`);

          const result = await atCommit(db, async () => {
            const id = await insertHeader(db, org, gift);

            const values = [
              org.tenant,
              org.entity,
              id,
              gift.id,
              firstLine(gift),
            ];

            await db.query(
              `INSERT INTO ${COVERAGE}
                 (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
                  posted_gift_line_id, source_kind, source_id)
               VALUES ($1, $2, 'usd', $3, $4, $5, 'line', $5)`,
              values,
            );

            const checked = `WITH pair AS (
              INSERT INTO ${ENTRIES}
                (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
                 posted_gift_line_id, side, field_account_id, amount_minor)
              VALUES ($1, $2, 'usd', $3, $4, $5, 'account', $6, 100),
                     ($1, $2, 'usd', $3, $4, $5, 'control', NULL, -100)
              RETURNING occurrence_id
            ), checked AS MATERIALIZED (
              SELECT pg_temp.check_balance_now(occurrence_id) AS id
                FROM pair GROUP BY occurrence_id
            )`;

            const late =
              extra === "entry"
                ? {
                    text: `${checked} INSERT INTO ${ENTRIES}
                      (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
                       posted_gift_line_id, side, field_account_id, amount_minor)
                      SELECT $1, $2, 'usd', id, $4, $5, 'account', $6, 5 FROM checked`,
                    values: [...values, org.x],
                  }
                : {
                    text: `${checked} INSERT INTO ${COVERAGE}
                      (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
                       posted_gift_line_id, source_kind, source_id)
                      SELECT $1, $2, 'usd', id, $4, $7, 'line', $7 FROM checked`,
                    values: [...values, org.x, readText(gift.lines[1])],
                  };

            await db.query(late);

            return id;
          });

          expect(result).toBe(
            extra === "entry"
              ? "field_account_occurrence_unbalanced"
              : "field_account_coverage_amount",
          );
          await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
        });
      },
    );

    it("refuses an incomplete direct insert at commit", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100]);
        await expect(
          atCommit(db, async () => {
            const id = await insertHeader(db, org, gift);
            await expect(countsOf(db, [org.tenant])).resolves.toEqual({
              ...NONE,
              occurrences: 1,
            });

            return id;
          }),
        ).resolves.toBe("field_account_occurrence_unbalanced");
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
      });
    });

    it.each([
      "gift",
      "gift_reversal",
      "gift_reinstated",
      "gift_correction",
      "gift_moved",
    ])("keeps an occurrence of the kind %s", async (kind) => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100]);
        await expect(
          atCommit(db, () =>
            append(db, org, { ...received(org.x, gift, 100), kind }),
          ),
        ).resolves.toBe("committed");
      });
    });

    it("reads the balance of an account from an index", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        await db.query("SET LOCAL enable_seqscan = off");

        const plan = await db.query(
          `EXPLAIN SELECT sum(amount_minor) FROM ${ENTRIES}
            WHERE tenant_id = $1 AND field_account_id = $2`,
          [org.tenant, org.x],
        );

        expect(JSON.stringify(plan.rows)).toContain(
          "field_account_entries_field_account_idx",
        );
      });
    });

    it("keeps an account, a line and a gift of another legal entity or organization out", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const stranger = await supportOrg(db);
        const second = await addEntity(db, org.tenant);
        await db.query(
          "DELETE FROM authz.assignment_legal_entity_grants WHERE assignment_id = $1",
          [org.finance.assignment],
        );
        await grantAllEntities(db, org.finance);
        const sister = { ...org, entity: second };
        const elsewhere = await openAccount(db, sister, "Elsewhere");
        const gift = await giftWithLines(db, org, [100]);
        const sisterGift = await giftWithLines(db, sister, [100]);
        const foreignGift = await giftWithLines(db, stranger, [100]);
        const line = firstLine(gift);
        const another = await giftWithLines(db, org, [100]);

        const { rows } = await db.query(
          `WITH confirmed AS (
             INSERT INTO private.field_account_default_currencies
               (tenant_id, legal_entity_id, version, currency, effective_from,
                confirmed_by, confirmed_by_assignment_id, command_id)
             SELECT tenant_id, legal_entity_id, 2, 'eur', now(),
                    confirmed_by, confirmed_by_assignment_id, gen_random_uuid()
               FROM private.field_account_default_currencies WHERE legal_entity_id = $1)
           INSERT INTO private.field_accounts
             (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
           SELECT tenant_id, legal_entity_id, support_assignment_id, 'eur', 2
             FROM private.field_accounts WHERE id = $2 RETURNING id`,
          [org.entity, org.x],
        );

        const euros = readText(readRow(rows[0]).id);

        const tried: [Scope, Occurrence, string][] = [
          [
            org,
            received(elsewhere, gift, 1),
            "field_account_entries_field_account_fk",
          ],
          [
            org,
            received(stranger.x, gift, 1),
            "field_account_entries_field_account_fk",
          ],
          [
            org,
            received(randomUUID(), gift, 1),
            "field_account_entries_field_account_fk",
          ],
          [
            org,
            received(euros, gift, 1),
            "field_account_entries_field_account_fk",
          ],
          [
            org,
            {
              ...received(org.x, gift, 1),
              entries: [
                onAccount(org.x, firstLine(another), 1),
                onControl(line, -1),
              ],
            },
            "field_account_entries_line_fk",
          ],
          [
            org,
            received(org.x, sisterGift, 1),
            "field_account_occurrences_gift_fk",
          ],
          [
            org,
            received(org.x, foreignGift, 1),
            "field_account_occurrences_gift_fk",
          ],
          [
            sister,
            received(elsewhere, gift, 1),
            "field_account_occurrences_gift_fk",
          ],
          [
            stranger,
            received(stranger.x, gift, 1),
            "field_account_occurrences_gift_fk",
          ],
          [
            org,
            {
              ...received(org.x, gift, 1),
              entries: [
                onAccount(org.x, firstLine(foreignGift), 1),
                onControl(line, -1),
              ],
            },
            "field_account_entries_line_fk",
          ],
        ];

        for (const [scope, occurrence, said] of tried) {
          await expect(
            atCommit(db, () => append(db, scope, occurrence)),
          ).resolves.toBe(said);
        }

        await expect(
          countsOf(db, [org.tenant, stranger.tenant]),
        ).resolves.toEqual(NONE);
      });
    });

    it("lets no role but the owner append, and none read or write the tables", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);

        for (const denied of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ]) {
          await role(db, denied);
          expect(
            (
              await attempt(
                db,
                "SELECT private.check_field_account_occurrence($1, $1)",
                [org.tenant],
              )
            ).code,
            denied,
          ).toBe("42501");

          for (const table of MONEY_TABLES) {
            for (const sql of [
              `SELECT * FROM ${table}`,
              `INSERT INTO ${table} DEFAULT VALUES`,
              `UPDATE ${table} SET tenant_id = tenant_id`,
              `DELETE FROM ${table}`,
              `TRUNCATE ${table}`,
            ]) {
              await role(db, denied);
              expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
                "42501",
              );
            }
          }

          await role(db, denied);
          expect(
            (
              await attempt(db, APPEND, [
                org.tenant,
                org.entity,
                "usd",
                "gift",
                randomUUID(),
                "2026-03-04",
                "[]",
                "[]",
              ])
            ).code,
            denied,
          ).toBe("42501");
          expect(
            (
              await attempt(
                db,
                "SELECT private.field_accounts_started_at($1, $2, 'usd')",
                [org.tenant, org.entity],
              )
            ).code,
            denied,
          ).toBe("42501");
        }

        for (const denied of ["anon", "authenticated", "service_role"]) {
          await role(db, denied);
          expect(
            (await attempt(db, `SELECT * FROM ${POLICIES}`)).code,
            denied,
          ).toBe("42501");
        }
      });
    });

    it("never changes or removes a row, and checks the balance in a replica session too", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100]);
        const later = await giftWithLines(db, org, [100]);
        await expect(
          atCommit(db, () => append(db, org, received(org.x, gift, 100))),
        ).resolves.toBe("committed");

        for (const mode of ["origin", "replica"]) {
          await db.query(`SET LOCAL session_replication_role = ${mode}`);

          for (const table of [...MONEY_TABLES, POLICIES]) {
            for (const sql of [
              `UPDATE ${table} SET tenant_id = tenant_id`,
              `DELETE FROM ${table}`,
              `TRUNCATE ${table} CASCADE`,
            ]) {
              await expect(
                attempt(db, sql),
                `${mode}: ${sql}`,
              ).resolves.toMatchObject({
                ok: false,
                message: "posted_fact_immutable",
              });
            }
          }

          await expect(
            atCommit(db, () =>
              append(db, org, {
                ...received(org.x, later, 100),
                entries: [onAccount(org.x, firstLine(later), 100)],
              }),
            ),
            mode,
          ).resolves.toBe("field_account_occurrence_unbalanced");
        }

        await expect(countsOf(db, [org.tenant])).resolves.toEqual(ONE);
      });
    });

    it("lets one of two writers of the same fact through, and closes an occurrence with its transaction", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        await db.query("BEGIN");
        const account = await openAccount(db, org, "Ana and Bo, Tirana");
        const gift = await giftWithLines(db, org, [100]);
        await db.query("COMMIT");
        const id = await append(s1, org, received(account, gift, 100));

        const appended = async () => {
          try {
            return await append(s2, org, received(account, gift, 100));
          } catch (error) {
            return readRow(error).constraint;
          }
        };

        const waiting = appended();

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await expect(launch(s1, "COMMIT")).resolves.toMatchObject({ ok: true });
        await expect(waiting).resolves.toBe("field_account_coverage_once_key");
        await s2.query("ROLLBACK");
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(ONE);

        await inTx(db, async () => {
          for (const mode of ["origin", "replica"]) {
            await db.query(`SET LOCAL session_replication_role = ${mode}`);

            for (const add of [addEntry, addCoverage]) {
              await expect(
                add(db, org, { id, gift, account }),
                mode,
              ).resolves.toMatchObject(CLOSED);
            }
          }
        });
      });
    });

    it("closes an occurrence to a transaction that began before it", async () => {
      await withTwoSessions(db, async ({ org, s1 }) => {
        await s1.query("SELECT pg_current_xact_id()");
        await db.query("BEGIN");
        const account = await openAccount(db, org, "Ana and Bo, Tirana");
        const gift = await giftWithLines(db, org, [100]);
        const id = await append(db, org, received(account, gift, 100));
        await db.query("COMMIT");

        for (const add of [addEntry, addCoverage]) {
          await expect(
            add(s1, org, { id, gift, account }),
          ).resolves.toMatchObject(CLOSED);
        }

        await s1.query("ROLLBACK");
      });
    });

    it("takes the facts in one order, so that two writers wait and never lock each other out", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        await db.query("BEGIN");
        const account = await openAccount(db, org, "Ana and Bo, Tirana");
        const posted = await giftWithLines(db, org, [100, 100]);
        await db.query("COMMIT");
        const [a = "", b = ""] = posted.lines.toSorted();

        const one = (line: string) =>
          received(account, { id: posted.id, lines: [line] }, 100);

        const half = { account, amount: 100 };
        await append(s1, org, one(a));

        const waiting = append(
          s2,
          org,
          both(half, half, { id: posted.id, lines: [b, a] }),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await inTx(db, async () => {
          await db.query("SET LOCAL lock_timeout = '2s'");
          await expect(append(db, org, one(b))).resolves.toEqual(
            expect.any(String),
          );
        });
        await s1.query("ROLLBACK");
        await waiting;
        await s2.query("ROLLBACK");
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
      });
    });

    it("gives a legal entity its zero assessment with the first confirmed currency, once", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await expect(policiesOf(org.tenant)).resolves.toEqual([]);
        const first = creationArguments(org);

        const create = async (args: typeof first) =>
          readRow(
            (
              await callFieldAccounts(
                db,
                org.finance,
                "create_field_support_assignment",
                args,
              )
            ).data,
          ).outcome;

        await expect(create(first)).resolves.toBe("applied");
        await expect(create(first)).resolves.toBe("exact_replay");
        await expect(
          create({
            ...creationArguments(org),
            p_label: "Water project",
            p_currency_version: 1,
            p_confirm_currency: false,
          }),
        ).resolves.toBe("applied");
        await expect(policiesOf(org.tenant)).resolves.toEqual([
          {
            legal_entity_id: org.entity,
            version: 1,
            method: "no_assessment",
            command_id: first.p_command_id,
          },
        ]);

        const { rows } = await db.query(
          `SELECT id, effective_from = (
                    SELECT c.effective_from FROM private.field_account_default_currencies AS c
                     WHERE c.legal_entity_id = p.legal_entity_id) AS together
             FROM ${POLICIES} AS p WHERE tenant_id = $1`,
          [org.tenant],
        );

        expect(rows).toHaveLength(1);
        expect(rows).toMatchObject([{ together: true }]);
        const audits = await auditsOf(db, org.tenant);
        expect(audits.map(({ action }) => action)).toEqual([
          "field_account_currency_confirmed",
          "field_support_assignment_created",
          "field_support_assignment_created",
        ]);
        expect(audits[0]?.details).toMatchObject({
          assessment_policy_id: readRow(rows[0]).id,
          assessment_method: "no_assessment",
        });
      });
    });

    it("stops when the assessment is missing or can't be calculated, and never takes it for zero", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const bare = { ...org, entity: await addEntity(db, org.tenant) };
        const without = await giftWithLines(db, bare, [100]);
        await expect(
          atCommit(db, () => append(db, bare, received(org.x, without, 100))),
        ).resolves.toBe("assessment_policy_missing");

        const gift = await giftWithLines(db, org, [100]);

        const secondVersion = async (method: string) =>
          await attempt(
            db,
            `INSERT INTO ${POLICIES} (tenant_id, legal_entity_id, version, method, effective_from, command_id)
             VALUES ($1, $2, 2, $3, now(), gen_random_uuid())`,
            [org.tenant, org.entity, method],
          );

        expect((await secondVersion("percentage")).code).toBe("23514");
        await db.query(
          `ALTER TABLE ${POLICIES} DROP CONSTRAINT field_account_assessment_policies_method_check`,
        );
        expect((await secondVersion("percentage")).ok).toBe(true);
        await expect(
          atCommit(db, () => append(db, org, received(org.x, gift, 100))),
        ).resolves.toBe("assessment_policy_unsupported");
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
      });
    });

    it("leaves the start instant and business time zone unset even after an append", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100]);
        await append(db, org, received(org.x, gift, 100));

        const { rows } = await db.query(
          `SELECT boundary, (boundary).started_at, (boundary).cutover_zone
             FROM (SELECT private.field_accounts_started_at($1, $2, 'usd') AS boundary) AS cutover`,
          [org.tenant, org.entity],
        );

        expect(rows).toEqual([
          { boundary: null, started_at: null, cutover_zone: null },
        ]);
        const { service } = fieldAccountsFor(db, org.finance);
        await expect(service.getDoorway({})).resolves.toMatchObject({
          outcome: "found",
          doorway: { status: "not_started" },
        });
        const listed = await service.listSupportAssignments({});
        expect(listed.outcome).toBe("found");
        expect(JSON.stringify(listed)).not.toMatch(
          /amount|balance|minor|occurrence/u,
        );
      });
    });

    it("is reached from no path of Giving, and stores no total", async () => {
      await role(db, null);

      const naming = async (pattern: string) =>
        (
          await db.query<{ name: string }>(
            `SELECT p.oid::regproc::text AS name FROM pg_proc AS p
              WHERE p.prosrc ~ $1 ORDER BY p.oid::regproc::text COLLATE "C"`,
            [pattern],
          )
        ).rows.map(({ name }) => name);

      await expect(
        naming("append_field_account_occurrence|field_accounts_started_at"),
      ).resolves.toEqual([]);
      await expect(
        naming("field_account_(occurrences|entries|coverage)"),
      ).resolves.toEqual([
        "private.accounting_earlier_activity",
        "private.append_field_account_occurrence",
        "private.check_field_account_occurrence",
        "private.field_account_occurrence_closed",
        "private.field_account_occurrence_complete",
      ]);
      await expect(naming("check_field_account_occurrence")).resolves.toEqual([
        "private.append_field_account_occurrence",
        "private.field_account_occurrence_complete",
      ]);
      await expect(naming("accounting_earlier_activity\\(")).resolves.toEqual([
        "private.native_books_refusal",
        "tenant_guard.read_accounting_books",
      ]);

      const { rows } = await db.query<{ name: string }>(
        `SELECT table_name || '.' || column_name AS name FROM information_schema.columns
          WHERE table_schema = 'private' AND table_name LIKE 'field\\_%'
            AND column_name ~ 'amount|balance|total|percent|rate' ORDER BY 1`,
      );

      expect(rows).toEqual([{ name: "field_account_entries.amount_minor" }]);
    });

    it("runs the rollback only while nothing was appended, and forward again gives the same catalog and every policy", async () => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100]);
        await db.query("SAVEPOINT filled");
        await append(db, org, received(org.x, gift, 100));
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT filled");
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");

        const catalog = await catalogOf(db);
        const policies = await policiesOf(org.tenant);
        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));

        const { rows } = await db.query(
          "SELECT to_regclass(name) AS found FROM unnest($1::text[]) AS name",
          [[...MONEY_TABLES, POLICIES]],
        );

        expect(rows.every(({ found }) => found === null)).toBe(true);
        const before = await oneEntityTenant(db);
        await openAccount(db, before, "Opened before the migration");
        await db.query(insideOneTransaction(MIGRATION));
        await expect(catalogOf(db)).resolves.toEqual(catalog);
        await expect(policiesOf(org.tenant)).resolves.toEqual(policies);
        await expect(policiesOf(before.tenant)).resolves.toMatchObject([
          {
            legal_entity_id: before.entity,
            version: 1,
            method: "no_assessment",
          },
        ]);
      });
    });
  },
);
