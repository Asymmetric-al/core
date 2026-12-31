import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { JsonObject } from "@asym/database/types";
import {
  array,
  boolean,
  constantFrom,
  integer,
  record,
  sample,
} from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { bankRow } from "../issue-1086/bank-evidence-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { certainPairs } from "./bank-proposals-oracle";
import type { BankFact, BookFact } from "./bank-proposals-oracle";
import {
  begun,
  day,
  imported,
  moved,
  plainDesk,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { asGuard } from "./chart-of-accounts-harness";
import {
  LENGTH,
  dateOf,
  dayBefore,
  numberOf,
} from "./bank-reconciliation-proposals-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what is proposed for any two statements",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    describe("any two statements", () => {
      const EDGES = [
        -15, -14, -8, -7, -6, -3, -1, 0, 0, 1, 3, 6, 7, 8,
      ] as const;

      const at = constantFrom(...EDGES);

      const recipe = record({
        pivot: constantFrom("first", "middle", "last"),
        isMoneyIn: boolean(),
        rows: array(
          record({
            at,
            spelling: integer({ min: 0, max: 7 }),
            isPending: integer({ min: 0, max: 3 }).map((n) => n === 0),
            fate: constantFrom("stands", "stands", "reworded", "withdrawn"),
            at2: at,
          }),
          { minLength: 1, maxLength: 4 },
        ),
        lines: array(
          record({
            at,
            spelling: integer({ min: 0, max: 7 }),
            kind: constantFrom(
              "single",
              "single",
              "single",
              "item",
              "part",
              "whole",
              "moved",
              "reversed",
              "righted",
              "corrected",
              "short",
              "three",
            ),
            after: integer({ min: 0, max: 12 }),
            repeats: boolean(),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        matches: array(
          record({
            row: integer({ min: 0, max: 3 }),
            line: integer({ min: 0, max: 3 }),
            withSmall: boolean(),
            isUndone: boolean(),
          }),
          { maxLength: 2 },
        ),
      });

      const recipesOf = (seed: number, numRuns: number) =>
        sample(recipe, { seed, numRuns });

      type Recipe = ReturnType<typeof recipesOf>[number];

      type Row = BankFact & { id: string; replaces: Row | null };

      type Line = BookFact & {
        id: string;
        ordinal: number;
        isItem: boolean;
        corrects: string | null;
        correction: "reversal" | "adjustment" | null;
        depth: number;
      };

      type Days = {
        opening: number;
        middle: number;
        last: number;
        hasSecond: boolean;
      };

      const spellings = (index: number) => {
        const number = 10_000 + index * 2;

        return [
          null,
          null,
          `INV ${number}`,
          `inv ${number}`,
          `${number}`,
          `00${number}`,
          `${number} `,
          `${number + 1}`,
        ];
      };

      function sceneOf(
        { pivot, isMoneyIn, rows, lines, matches }: Recipe,
        index: number,
        days: Days,
        asked: { first: number; last: number },
      ) {
        const sign = isMoneyIn ? 1 : -1;
        const cents = sign * (index + 1) * 1000;
        const small = sign * 9;
        const known = spellings(index);

        const from = {
          first: asked.first,
          middle: asked.first + 12,
          last: asked.last,
        }[pivot];

        const bank: Row[] = [];
        const books: Line[] = [];
        const taken = new Set<string>();
        const groups = new Map<string, "first" | "second">();

        const once = (reference: string | null) => {
          if (reference === null || taken.has(reference)) {
            return null;
          }

          taken.add(reference);

          return reference;
        };

        const addRow = (facts: Partial<Row>) => {
          const row: Row = {
            name: `row ${index}.${bank.length}`,
            id: randomUUID(),
            day: from,
            cents,
            reference: null,
            isPending: false,
            stands: true,
            match: null,
            replaces: null,
            ...facts,
          };

          bank.push(row);

          return row;
        };

        const addLine = (facts: Partial<Line>) => {
          const id = randomUUID();

          const added: Line = {
            name: `line ${index}.${books.length}`,
            id,
            entry: facts.id ?? id,
            day: from,
            cents,
            reference: null,
            chain: facts.chain ?? facts.id ?? id,
            match: null,
            ordinal: 1,
            isItem: false,
            corrects: null,
            correction: null,
            depth: 0,
            ...facts,
          };

          books.push(added);

          return added;
        };

        for (const { at: away, spelling, isPending } of rows) {
          addRow({
            day: from + away,
            reference: once(known[spelling] ?? null),
            isPending,
          });
        }

        for (const { at: away, spelling, kind, after, repeats } of lines) {
          const isItem = kind === "item";

          const facts = {
            day: isItem
              ? Math.min(from + away, days.opening - 1)
              : Math.max(from + away, days.opening),
            reference: known[spelling] ?? (isItem ? "Item" : null),
            isItem,
          };

          const isWhole = kind === "whole" || kind === "short";

          const one = addLine(
            isWhole ? { ...facts, cents: cents - small } : facts,
          );

          const correct = (
            last: Line,
            correction: "reversal" | "adjustment",
            changed: number,
          ) =>
            addLine({
              day: facts.day + after,
              reference: repeats ? facts.reference : null,
              cents: changed,
              chain: one.chain,
              corrects: last.id,
              correction,
              depth: last.depth + 1,
            });

          const second = { part: small, whole: small, moved: -cents }[
            kind === "part" || kind === "whole" || kind === "moved"
              ? kind
              : "part"
          ];

          if (kind === "part" || kind === "whole" || kind === "moved") {
            addLine({ ...facts, id: one.id, ordinal: 2, cents: second });
          }

          if (kind === "three") {
            for (const [n, more] of [small, -cents - small].entries()) {
              addLine({ ...facts, id: one.id, ordinal: 2 + n, cents: more });
            }
          }

          if (kind === "reversed") {
            correct(one, "reversal", -cents);
          }

          if (kind === "righted") {
            correct(correct(one, "reversal", -cents), "adjustment", cents);
          }

          if (kind === "corrected" || kind === "short") {
            correct(one, "adjustment", small);
          }
        }

        for (const { row: r, line: l, withSmall, isUndone } of matches) {
          const row = bank[r];
          const mate = books[l];

          const until = row && row.day <= days.middle ? days.middle : days.last;

          const statement = until === days.middle ? "first" : "second";

          if (
            !row ||
            !mate ||
            isUndone ||
            row.isPending ||
            row.day < days.opening ||
            row.day > days.last ||
            (statement === "second" && !days.hasSecond) ||
            mate.day > until ||
            mate.cents !== cents ||
            row.match !== null ||
            mate.match !== null
          ) {
            continue;
          }

          const group = randomUUID();
          groups.set(group, statement);
          row.match = group;
          mate.match = group;

          if (withSmall) {
            addRow({ day: row.day, cents: small, match: group });
            addLine({
              day: Math.max(mate.day, days.opening),
              cents: small,
              match: group,
            });
          }
        }

        const before = [...bank];

        for (const [r, row] of before.entries()) {
          const { fate, at2, spelling } = rows[r] ?? {
            fate: r % 2 === 0 ? ("reworded" as const) : ("stands" as const),
            at2: 0,
            spelling: 0,
          };

          if (fate !== "stands") {
            row.stands = false;
          }

          if (fate === "reworded") {
            addRow({
              day: row.match === null ? from + at2 : row.day,
              cents: row.cents,
              reference:
                row.reference ?? once(known[(spelling + 3) % 8] ?? null),
              isPending: row.isPending && at2 > 0,
              replaces: row,
            });
          }
        }

        return { bank, books, groups };
      }

      type Scene = ReturnType<typeof sceneOf>;

      const plant = async (
        table: string,
        template: string,
        patches: JsonObject[],
      ) => {
        await db.query(
          `INSERT INTO private.${table}
         SELECT (jsonb_populate_record(t, one.patch)).*
           FROM private.${table} AS t,
                jsonb_array_elements($1::jsonb) WITH ORDINALITY AS one(patch, n)
          WHERE ${template}
          ORDER BY one.n`,
          [JSON.stringify(patches)],
        );
      };

      let planted = 1000;

      const sha = (text: string) =>
        createHash("sha256").update(text).digest("hex");

      const plantBank = async (rows: Row[]) => {
        await plant(
          "bank_evidence_observations",
          "t.description = 'template'",
          rows.map((row) => {
            planted += 1;

            return {
              observation_id: row.id,
              bank_date: dateOf(row.day),
              direction: row.cents > 0 ? "money_in" : "money_out",
              amount_minor: Math.abs(row.cents),
              booking_status: row.isPending ? "pending" : "posted",
              description: row.name,
              bank_reference: row.reference,
              row_number: planted,
              row_sha256: sha(row.id),
              supersedes_observation_id: row.replaces?.id ?? null,
            };
          }),
        );
      };

      const plantWithdrawals = async (rows: Row[]) => {
        await plant(
          "bank_evidence_observations",
          "t.observation_id = (one.patch ->> 'supersedes_observation_id')::uuid",
          rows.map((row) => ({
            observation_id: randomUUID(),
            standing: "withdrawn",
            supersedes_observation_id: row.id,
          })),
        );
      };

      const plantBooks = async (lines: Line[], first: string) => {
        const entries = lines.filter(
          ({ isItem, ordinal }) => !isItem && ordinal === 1,
        );

        const content = JSON.stringify({
          format: "native_entry.v1",
          lines: [{}, {}, {}],
        });

        for (const some of [0, 1, 2].map((wave) =>
          entries.filter(({ depth }) => depth === wave),
        )) {
          await plant(
            "accounting_entries",
            "t.reason = 'template'",
            some.map((one) => ({
              id: one.id,
              entry_date: dateOf(one.day),
              amount: Math.abs(one.cents),
              reason: one.name,
              reference: one.reference?.trim() ?? null,
              correction: one.correction,
              corrects_entry_id: one.corrects,
              content,
              content_sha256: sha(content),
              content_seal: null,
              command_id: randomUUID(),
            })),
          );
        }

        await plant(
          "accounting_entry_lines",
          `t.ordinal = 1 AND t.entry_id =
           (SELECT e.id FROM private.accounting_entries AS e WHERE e.reason = 'template')`,
          lines.flatMap((one) =>
            one.isItem
              ? []
              : [
                  {
                    entry_id: one.entry,
                    ordinal: one.ordinal,
                    debit_amount: one.cents > 0 ? one.cents : null,
                    credit_amount: one.cents < 0 ? -one.cents : null,
                  },
                ],
          ),
        );
        await db.query(
          `INSERT INTO private.bank_reconciliation_open_items
           (tenant_id, id, reconciliation_id, item_date, reference, amount)
         SELECT r.tenant_id, i.id, r.id, i.day, i.reference, i.cents
           FROM private.bank_reconciliations AS r,
                jsonb_to_recordset($2::jsonb)
                  AS i(id uuid, day date, reference text, cents bigint)
          WHERE r.id = $1`,
          [
            first,
            JSON.stringify(
              lines.flatMap((one) =>
                one.isItem
                  ? [
                      {
                        id: one.id,
                        day: dateOf(one.day),
                        reference: one.reference?.trim(),
                        cents: one.cents,
                      },
                    ]
                  : [],
              ),
            ),
          ],
        );
      };

      const plantMatches = async (
        id: string,
        statement: "first" | "second",
        scenes: Scene[],
      ) => {
        const members = scenes.flatMap(({ bank, books, groups }) => {
          const isHere = ({ match: group }: { match: string | null }) =>
            group !== null && groups.get(group) === statement;

          return [
            ...bank
              .filter(isHere)
              .map((row) => ({ group: row.match, row: row.id })),
            ...books.filter(isHere).map((one) =>
              one.isItem
                ? { group: one.match, item: one.id }
                : {
                    group: one.match,
                    entry: one.entry,
                    ordinal: one.ordinal,
                  },
            ),
          ];
        });

        await db.query(
          `INSERT INTO private.bank_reconciliation_members
           (tenant_id, reconciliation_id, group_id, place, observation_id, entry_id, ordinal,
            open_item_id)
         SELECT r.tenant_id, r.id, m."group", m.n, m."row", m.entry, m.ordinal, m.item
           FROM private.bank_reconciliations AS r,
                ROWS FROM (jsonb_to_recordset($2::jsonb)
                  AS ("group" uuid, "row" uuid, entry uuid, ordinal int, item uuid))
                  WITH ORDINALITY AS m("group", "row", entry, ordinal, item, n)
          WHERE r.id = $1`,
          [id, JSON.stringify(members)],
        );
      };

      const turn = async (id: string, state: "finished" | "working") => {
        await db.query(
          `UPDATE private.bank_reconciliations
            SET state = $2, revision = revision + 1 WHERE id = $1`,
          [id, state],
        );
      };

      const askedOf = async ({ org }: Desk, id: string) => {
        const { rows } = await asGuard(
          db,
          org.tenant,
          async () =>
            await db.query<{ pair: string }>(
              `SELECT o.description || ' = ' || COALESCE(e.reason, i.id::text) AS pair
               FROM private.bank_reconciliation_proposals($1, $2) AS p
               JOIN private.bank_evidence_observations AS o
                 ON o.tenant_id = $1 AND o.observation_id = p.observation_id
               LEFT JOIN private.accounting_entries AS e
                 ON e.tenant_id = $1 AND e.id = p.entry_id
               LEFT JOIN private.bank_reconciliation_open_items AS i
                 ON i.tenant_id = $1 AND i.id = p.open_item_id`,
              [org.tenant, id],
            ),
        );

        return rows.map(({ pair }) => pair);
      };

      const opening = numberOf(day(-4, 1));

      it.each(
        ([3702, 1086, 20_270_357] as const).flatMap((seed) =>
          (["in progress", "finished", "reopened"] as const).map(
            (first) => [seed, first] as const,
          ),
        ),
      )(
        "offers exactly what trying everything else leaves (seed %i, the first one %s)",
        async (seed, first) => {
          await inTx(db, async () => {
            const books = await plainDesk(db);
            const { org, bank, general } = books;

            await moved(db, books, general, dateOf(opening), 77, {
              reason: "template",
            });
            await imported(db, books, [
              bankRow(dateOf(opening - 90), 77, "template"),
            ]);

            const days = {
              opening,
              middle: dayBefore,
              last: dayBefore + LENGTH,
              hasSecond: first !== "in progress",
            };

            const statements = {
              first: { opening, first: opening, last: days.middle },
              second: { opening, first: days.middle + 1, last: days.last },
            };

            const asked = {
              "in progress": ["first"] as const,
              finished: ["second"] as const,
              reopened: ["first", "second"] as const,
            }[first];

            const scenes = recipesOf(seed, 160).map((one, index) =>
              sceneOf(
                one,
                index,
                days,
                statements[asked[index % asked.length] ?? "first"],
              ),
            );

            const allRows = scenes.flatMap((scene) => scene.bank);
            const allLines = scenes.flatMap((scene) => scene.books);

            const ids = {
              first: await begun(db, org, bank, {
                end_date: dateOf(days.middle),
                closing_balance: 0,
              }),
              second: "",
            };

            await role(db, null);
            await plantBank(allRows.filter(({ replaces }) => !replaces));
            await plantBooks(allLines, ids.first);
            await plantMatches(ids.first, "first", scenes);

            if (days.hasSecond) {
              await turn(ids.first, "finished");
              ids.second = await begun(db, org, bank, {
                end_date: dateOf(days.last),
                closing_balance: 0,
              });
              await role(db, null);
              await plantMatches(ids.second, "second", scenes);
            }

            await plantBank(allRows.filter(({ replaces }) => replaces));

            const replaced = new Set(allRows.map(({ replaces }) => replaces));

            await plantWithdrawals(
              allRows.filter((row) => !row.stands && !replaced.has(row)),
            );

            if (first === "reopened") {
              await turn(ids.first, "working");
            }

            const nameOf = new Map(allLines.map(({ id, name }) => [id, name]));
            let total = 0;

            for (const one of asked) {
              const pairs = (await askedOf(books, ids[one])).map((pair) => {
                const [row = "", other = ""] = pair.split(" = ");

                return `${row} = ${nameOf.get(other) ?? other}`;
              });

              total += pairs.length;

              const wrong = scenes.flatMap((scene) => {
                const names = new Set(scene.bank.map(({ name }) => name));

                const found = pairs
                  .filter((pair) => names.has(pair.split(" = ")[0] ?? ""))
                  .toSorted();

                const expected = certainPairs(
                  scene.bank,
                  scene.books,
                  statements[one],
                ).toSorted();

                return isDeepStrictEqual(found, expected)
                  ? []
                  : [{ statement: one, scene, found, expected }];
              });

              expect(wrong).toEqual([]);
            }

            expect(total).toBeGreaterThan(5);
          });
        },
        60_000,
      );
    });
  },
);
