import { createHash, randomUUID } from "node:crypto";

import { toJsonObject } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addFund } from "../issue-1055/fund-mapping-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  INTENTS,
  LINES,
  UNITS,
  copyWithTermsOwner,
} from "./accounting-effects-harness";
import type { Books } from "./accounting-effects-harness";
import {
  EVIDENCE,
  NOTHING,
  RELEASES,
  RELEASE_GIFTS,
  TABLES,
  giftIn,
  keptBooks,
  release,
  releasing,
  reviewOf,
  storedReleases,
} from "./accounting-release-harness";
import {
  ENTRIES,
  LINES as ENTRY_LINES,
} from "../issue-3702/accounting-entries-harness";

const GRAPH = [
  INTENTS,
  LINES,
  UNITS,
  RELEASES,
  RELEASE_GIFTS,
  EVIDENCE,
  ENTRIES,
  ENTRY_LINES,
] as const;

type Table = (typeof GRAPH)[number];

type Graph = Record<Table, JsonObject[]>;

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf-8").digest("hex");

const first = (rows: JsonObject[]) => {
  const [row] = rows;

  if (!row) {
    throw new Error("Expected a row");
  }

  return row;
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1063: the database refuses a release that is not whole, for every writer",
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

    const rows = async (sql: string, args: unknown[] = []) => {
      await role(db, null);

      return readRows((await db.query(sql, args)).rows);
    };

    const rowsOf = async (table: Table, tenant: string) =>
      (
        await rows(
          `SELECT to_jsonb(t) AS r FROM ${table} AS t WHERE tenant_id = $1`,
          [tenant],
        )
      ).map(({ r }) => toJsonObject(readRow(r)));

    async function wholeRelease(): Promise<{ org: Books; graph: Graph }> {
      const org = await keptBooks(db);
      const other = await addFund(db, org, "Water wells");
      await giftIn(
        db,
        org,
        -1,
        [{ amount: 5000 }, { amount: 900, fund: other }],
        5,
      );
      await giftIn(db, org, -1, [{ amount: 700 }], 6);
      await rows("SET CONSTRAINTS ALL IMMEDIATE");
      await rows("SET CONSTRAINTS ALL DEFERRED");
      await rows("SAVEPOINT before_release");

      const answer = await release(
        db,
        org,
        releasing(org, await reviewOf(db, org)),
      );

      if (!("outcome" in answer) || answer.outcome !== "applied") {
        throw new Error(`Expected a release: ${JSON.stringify(answer)}`);
      }

      const graph: Graph = {
        [INTENTS]: await rowsOf(INTENTS, org.tenant),
        [LINES]: await rowsOf(LINES, org.tenant),
        [UNITS]: await rowsOf(UNITS, org.tenant),
        [RELEASES]: await rowsOf(RELEASES, org.tenant),
        [RELEASE_GIFTS]: await rowsOf(RELEASE_GIFTS, org.tenant),
        [EVIDENCE]: await rowsOf(EVIDENCE, org.tenant),
        [ENTRIES]: await rowsOf(ENTRIES, org.tenant),
        [ENTRY_LINES]: await rowsOf(ENTRY_LINES, org.tenant),
      };

      await rows("ROLLBACK TO SAVEPOINT before_release");

      return { org, graph };
    }

    const plant = async (table: Table, planted: JsonObject[]) =>
      await attempt(
        db,
        `INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`,
        [JSON.stringify(planted)],
      );

    async function commitOf(graph: Graph, { evidence = "worked out" } = {}) {
      await role(db, null);
      await rows("SET CONSTRAINTS ALL DEFERRED");

      for (const table of GRAPH) {
        if (table === EVIDENCE && evidence === "worked out") {
          const { id, tenant_id: tenant } = first(graph[RELEASES]);
          await rows(
            `INSERT INTO ${EVIDENCE} (tenant_id, release_id, content, content_sha256)
             SELECT $1, $2, e.content, encode(sha256(convert_to(e.content, 'UTF8')), 'hex')
               FROM private.accounting_release_evidence($1, $2) AS e(content)`,
            [tenant, id],
          );
        } else {
          const planted = await plant(table, graph[table]);

          if (!planted.ok) {
            return planted.message;
          }
        }
      }

      const done = await attempt(db, "SET CONSTRAINTS ALL IMMEDIATE");
      await rows("SET CONSTRAINTS ALL DEFERRED");

      return done.ok ? "committed" : done.message;
    }

    const withText = (
      row: JsonObject,
      column: "review" | "mapping_coverage",
      edit: (content: JsonObject) => JsonObject,
    ): JsonObject => {
      const content = JSON.stringify(
        edit(
          toJsonObject(readRow(JSON.parse(readText(row[`${column}_content`])))),
        ),
      );

      return {
        ...row,
        [`${column}_content`]: content,
        [`${column}_sha256`]: sha256(content),
      };
    };

    const objectAt = (content: JsonObject, name: string) =>
      toJsonObject(readRow(content[name]));

    const listAt = (content: JsonObject, name: string) => {
      const value = content[name];

      return readRows(Array.isArray(value) ? value : []).map((row) =>
        toJsonObject(row),
      );
    };

    const onRelease = (
      graph: Graph,
      edit: (row: JsonObject) => JsonObject,
    ): Graph => ({ ...graph, [RELEASES]: [edit(first(graph[RELEASES]))] });

    const INCOMPLETE = "accounting_release_incomplete";

    const CLOSED = "accounting_release_closed";

    it("takes the same rows again when nothing about them changed", () =>
      inTx(db, async () => {
        const { graph } = await wholeRelease();
        await expect(commitOf(graph)).resolves.toBe("committed");
      }));

    it.each<[string, string, (graph: Graph, org: Books) => Graph]>([
      [
        "a release without gifts",
        INCOMPLETE,
        (graph) => ({
          ...graph,
          [INTENTS]: [],
          [LINES]: [],
          [UNITS]: [],
          [RELEASE_GIFTS]: [],
          [ENTRIES]: [],
          [ENTRY_LINES]: [],
        }),
      ],
      [
        "an admitted gift without its release",
        "accounting_intent_without_release",
        (graph) => ({
          ...graph,
          [RELEASES]: [],
          [RELEASE_GIFTS]: [],
          [EVIDENCE]: [],
        }),
      ],
      [
        "a count of gifts that differs",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) => ({
            ...withText(row, "review", (content) => ({
              ...content,
              totals: { ...objectAt(content, "totals"), gifts: 3 },
            })),
            gift_count: 3,
          })),
      ],
      [
        "an amount that differs from its gifts",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) => ({
            ...withText(row, "review", (content) => ({
              ...content,
              totals: { ...objectAt(content, "totals"), amount: 6601 },
            })),
            amount: 6601,
          })),
      ],
      [
        "totals that differ from what was reviewed",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "review", (content) => ({
              ...content,
              totals: { gifts: 2, amount: 1 },
            })),
          ),
      ],
      [
        "gifts that differ from what was reviewed",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "review", (content) => ({
              ...content,
              gifts: listAt(content, "gifts").toReversed(),
            })),
          ),
      ],
      [
        "a month its gifts are not in",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) => ({
            ...withText(row, "review", (content) => ({
              ...content,
              period: { ...objectAt(content, "period"), start: "2020-01-01" },
            })),
            period_start: "2020-01-01",
          })),
      ],
      [
        "Funds that differ from the mapping",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "mapping_coverage", (content) => ({
              ...content,
              units: listAt(content, "units").map((unit) => ({
                ...unit,
                fund_id: randomUUID(),
              })),
            })),
          ),
      ],
      [
        "a mapping that leaves a line out",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "mapping_coverage", (content) => ({
              ...content,
              units: [...listAt(content, "units"), {}],
            })),
          ),
      ],
      [
        "a mapping that does not cover everything",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "mapping_coverage", (content) => ({
              ...content,
              outcome: "needs_mapping",
            })),
          ),
      ],
      [
        "a mapping coverage of other gifts",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "mapping_coverage", (content) => ({
              ...content,
              sources: listAt(content, "sources").slice(1),
            })),
          ),
      ],
      [
        "a mapping other than the one reviewed",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "mapping_coverage", (content) => ({
              ...content,
              mapping: { ...objectAt(content, "mapping"), sha256: "0" },
            })),
          ),
      ],
      [
        "lines that differ from the stored effects",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "review", (content) => ({
              ...content,
              lines: listAt(content, "lines").map((line, place) =>
                place === 0 ? { ...line, amount: 1 } : line,
              ),
            })),
          ),
      ],
      [
        "a decision on the terms other than the one its gifts were admitted under",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "review", (content) => ({
              ...content,
              terms: listAt(content, "terms").map((line) => ({
                ...line,
                terms_version: 2,
              })),
            })),
          ),
      ],
      [
        "gifts whose decisions the review never showed",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "review", ({ terms: _terms, ...content }) => content),
          ),
      ],
      [
        "an account its books don't have",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "review", (content) => ({
              ...content,
              accounts: listAt(content, "accounts").map((account) => ({
                ...account,
                account_id: randomUUID(),
              })),
            })),
          ),
      ],
      [
        "accounts for the wrong side",
        INCOMPLETE,
        (graph) =>
          onRelease(graph, (row) =>
            withText(row, "review", (content) => {
              const [debit, credit] = listAt(content, "accounts");

              return {
                ...content,
                accounts: [
                  { ...debit, role: credit?.role ?? null },
                  { ...credit, role: debit?.role ?? null },
                ],
              };
            }),
          ),
      ],
      [
        "a gift in a place above the number of gifts",
        CLOSED,
        (graph) => ({
          ...graph,
          [RELEASE_GIFTS]: graph[RELEASE_GIFTS].map((row) => ({
            ...row,
            ordinal: Number(row.ordinal) + 1,
          })),
        }),
      ],
      [
        "a gift added after its release was made",
        CLOSED,
        (graph) =>
          onRelease(graph, (row) => ({
            ...row,
            released_at: "2026-01-01T00:00:00Z",
          })),
      ],
    ])("refuses %s", (_, message, tamper) =>
      inTx(db, async () => {
        const { org, graph } = await wholeRelease();
        await expect(
          commitOf(tamper(graph, org), {
            evidence:
              message === "accounting_intent_without_release"
                ? "given"
                : "worked out",
          }),
        ).resolves.toBe(message);
      }),
    );

    const withDecisions = (
      graph: Graph,
      edit: (line: JsonObject) => JsonObject,
    ): Graph => {
      const textOf = (row: JsonObject, column: string) =>
        toJsonObject(readRow(JSON.parse(readText(row[`${column}_content`]))));

      const intents = graph[INTENTS].map((row): JsonObject => {
        const content = textOf(row, "intent");
        const eligibility = objectAt(content, "eligibility");

        const intent = JSON.stringify({
          ...content,
          eligibility: {
            ...eligibility,
            lines: listAt(eligibility, "lines").map((line) => edit(line)),
          },
        });

        const effect = JSON.stringify({
          ...textOf(row, "effect"),
          intent_sha256: sha256(intent),
        });

        const coverage = JSON.stringify({
          ...textOf(row, "coverage"),
          intent_sha256: sha256(intent),
          effect_sha256: sha256(effect),
        });

        return {
          ...row,
          intent_content: intent,
          intent_sha256: sha256(intent),
          effect_content: effect,
          effect_sha256: sha256(effect),
          coverage_content: coverage,
          coverage_sha256: sha256(coverage),
        };
      });

      const digestsOf = (match: (row: JsonObject) => boolean) => {
        const row = intents.find((intent) => match(intent));

        if (!row) {
          throw new Error("Expected the gift's intent");
        }

        return row;
      };

      return onRelease({ ...graph, [INTENTS]: intents }, (row) =>
        withText(
          withText(row, "review", (content) => ({
            ...content,
            gifts: listAt(content, "gifts").map((gift) => {
              const intent = digestsOf(
                ({ posted_gift_id: posted }) => posted === gift.posted_gift_id,
              );

              return {
                ...gift,
                intent_sha256: intent.intent_sha256 ?? null,
                effect_sha256: intent.effect_sha256 ?? null,
              };
            }),
            terms: listAt(content, "terms").map((line) => edit(line)),
          })),
          "mapping_coverage",
          (content) => ({
            ...content,
            sources: listAt(content, "sources").map((source) => {
              const intent = digestsOf(
                ({ id }) => id === source.posting_intent_id,
              );

              return {
                ...source,
                effect_sha256: intent.effect_sha256 ?? null,
                coverage_sha256: intent.coverage_sha256 ?? null,
              };
            }),
          }),
        ),
      );
    };

    it.each<[string, string, (line: JsonObject) => JsonObject]>([
      ["the decisions as they were", "committed", (line) => line],
      [
        "a decision that is not in force",
        INCOMPLETE,
        (line) => ({ ...line, terms_version: 2 }),
      ],
      [
        "the decision of other terms",
        INCOMPLETE,
        (line) => ({ ...line, terms_key: "d".repeat(64) }),
      ],
      [
        "no decision",
        "accounting_effect_incomplete",
        (line) => ({ ...line, terms_version: null }),
      ],
      [
        "words in place of their digest",
        "accounting_effect_incomplete",
        (line) => ({ ...line, terms_key: "Clean water" }),
      ],
    ])("judges a release whose texts all name %s", (_, message, edit) =>
      inTx(db, async () => {
        const { graph } = await wholeRelease();
        await expect(commitOf(withDecisions(graph, edit))).resolves.toBe(
          message,
        );
      }),
    );

    it("takes no other gift once the release was judged", () =>
      inTx(db, async () => {
        const { graph } = await wholeRelease();
        await expect(commitOf(graph)).resolves.toBe("committed");
        await expect(
          plant(
            RELEASE_GIFTS,
            graph[RELEASE_GIFTS].slice(0, 1).map((row) => ({
              ...row,
              ordinal: 3,
              posting_intent_id: randomUUID(),
            })),
          ),
        ).resolves.toMatchObject({ ok: false, message: CLOSED });
      }));

    it.each<[string, (graph: Graph) => Graph]>([
      [
        "another entity",
        (graph) => {
          const entity = randomUUID();

          return onRelease(graph, (row) => ({
            ...withText(row, "review", (content) => ({
              ...content,
              legal_entity_id: entity,
            })),
            legal_entity_id: entity,
          }));
        },
      ],
      [
        "another currency",
        (graph) =>
          onRelease(graph, (row) => ({
            ...withText(row, "review", (content) => ({
              ...content,
              currency: "eur",
            })),
            currency: "eur",
          })),
      ],
      [
        "a gift other than the one admitted",
        (graph) => ({
          ...graph,
          [RELEASE_GIFTS]: graph[RELEASE_GIFTS].map((row) => ({
            ...row,
            posted_gift_id: randomUUID(),
          })),
        }),
      ],
    ])("refuses %s when foreign keys are off", (_, tamper) =>
      inTx(db, async () => {
        const { graph } = await wholeRelease();
        await rows("SET LOCAL session_replication_role = replica");
        await expect(commitOf(tamper(graph))).resolves.toBe(INCOMPLETE);
      }),
    );

    const entryFor = (graph: Graph, amount: number) => {
      const entry = graph[ENTRIES].find((row) => Number(row.amount) === amount);

      if (!entry) {
        throw new Error(`Expected the entry of ${amount}`);
      }

      return entry;
    };

    async function rebooked(
      graph: Graph,
      edit: (
        entry: JsonObject,
        lines: JsonObject[],
      ) => { entry?: JsonObject; lines?: JsonObject[] },
    ): Promise<Graph> {
      const kept = entryFor(graph, 5900);

      const mine = graph[ENTRY_LINES]
        .filter((line) => line.entry_id === kept.id)
        .toSorted((one, other) => Number(one.ordinal) - Number(other.ordinal));

      const { entry = kept, lines = mine } = edit(kept, mine);

      const [text] = await rows(
        `SELECT private.native_entry_content(jsonb_populate_record(NULL::${ENTRIES}, $1::jsonb), $2::jsonb) AS content`,
        [JSON.stringify(entry), JSON.stringify(lines)],
      );

      const content = readText(text?.content);

      return {
        ...graph,
        [ENTRIES]: graph[ENTRIES].map((row) =>
          row === kept
            ? { ...entry, content, content_sha256: sha256(content) }
            : row,
        ),
        [ENTRY_LINES]: [
          ...graph[ENTRY_LINES].filter((line) => line.entry_id !== kept.id),
          ...lines,
        ],
      };
    }

    const NOT_POSTED = "accounting_release_not_posted";

    const swapped = (line: JsonObject): JsonObject => ({
      ...line,
      debit_amount: line.credit_amount ?? null,
      credit_amount: line.debit_amount ?? null,
    });

    const REBOOKED: [
      string,
      (
        entry: JsonObject,
        lines: JsonObject[],
        org: Books,
      ) => { entry?: JsonObject; lines?: JsonObject[] },
    ][] = [
      [
        "another date",
        (entry) => ({
          entry: {
            ...entry,
            entry_date: `${readText(entry.entry_date).slice(0, 8)}09`,
          },
        }),
      ],
      [
        "another reason",
        (entry) => ({ entry: { ...entry, reason: "Something else." } }),
      ],
      [
        "a reference of its own",
        (entry) => ({ entry: { ...entry, reference: "INV-204" } }),
      ],
      [
        "another person",
        (entry, _, org) => ({
          entry: {
            ...entry,
            posted_by: org.admin.user,
            posted_by_assignment_id: org.admin.assignment,
          },
        }),
      ],
      [
        "another amount",
        (entry, lines) => ({
          entry: { ...entry, amount: 5800 },
          lines: lines.map((line) => ({
            ...line,
            debit_amount:
              line.debit_amount === 5000 ? 4900 : (line.debit_amount ?? null),
            credit_amount:
              line.credit_amount === 5000 ? 4900 : (line.credit_amount ?? null),
          })),
        }),
      ],
      [
        "debits and credits the other way round",
        (_, lines) => ({ lines: lines.map((line) => swapped(line)) }),
      ],
      [
        "its two Funds the other way round",
        (_, lines) => {
          const funds = [...new Set(lines.map(({ fund_id: fund }) => fund))];

          return {
            lines: lines.map((line) => ({
              ...line,
              fund_id: funds.find((fund) => fund !== line.fund_id) ?? null,
            })),
          };
        },
      ],
      [
        "income in another class",
        (_, lines) => ({
          lines: lines.map((line) => ({
            ...line,
            donor_restriction:
              line.credit_amount === 900
                ? "with_donor_restrictions"
                : (line.donor_restriction ?? null),
            restriction_key:
              line.credit_amount === 900
                ? "no_words_saved"
                : (line.restriction_key ?? null),
          })),
        }),
      ],
      [
        "a line cut in two",
        (_, lines) => ({
          lines: [
            ...lines.map((line) =>
              line.credit_amount === 5000
                ? { ...line, credit_amount: 4000 }
                : line,
            ),
            ...lines
              .filter((line) => line.credit_amount === 5000)
              .map((line) => ({ ...line, ordinal: 5, credit_amount: 1000 })),
          ],
        }),
      ],
    ];

    describe.each(["origin", "replica"])(
      "with session_replication_role %s",
      (mode) => {
        it.each(REBOOKED)("refuses an entry with %s", (_, edit) =>
          inTx(db, async () => {
            const { org, graph } = await wholeRelease();

            const planted = await rebooked(graph, (entry, lines) =>
              edit(entry, lines, org),
            );

            await rows(`SET LOCAL session_replication_role = ${mode}`);
            await expect(commitOf(planted)).resolves.toBe(NOT_POSTED);
          }),
        );

        it("takes the entries as the release wrote them", () =>
          inTx(db, async () => {
            const { graph } = await wholeRelease();
            const planted = await rebooked(graph, () => ({}));
            await rows(`SET LOCAL session_replication_role = ${mode}`);
            await expect(commitOf(planted)).resolves.toBe("committed");
          }));

        it("refuses a release that skips the entry of a gift", () =>
          inTx(db, async () => {
            const { graph } = await wholeRelease();
            const skipped = entryFor(graph, 700);
            await rows(`SET LOCAL session_replication_role = ${mode}`);
            await expect(
              commitOf({
                ...graph,
                [ENTRIES]: graph[ENTRIES].filter((row) => row !== skipped),
                [ENTRY_LINES]: graph[ENTRY_LINES].filter(
                  (line) => line.entry_id !== skipped.id,
                ),
              }),
            ).resolves.toBe(NOT_POSTED);
          }));

        it.each<[string, (entry: JsonObject) => JsonObject, RegExp]>([
          [
            "a second entry for a gift",
            (entry) => entry,
            /accounting_entries_intent_key/u,
          ],
          [
            "an entry from a source that names no gift",
            (entry) => ({ ...entry, posting_intent_id: null }),
            /^accounting_entry_without_release$/u,
          ],
          [
            "an entry by hand that names a gift",
            (entry) => ({ ...entry, origin: "by_hand" }),
            /accounting_entries_intent_check/u,
          ],
        ])("refuses %s", (_, edit, message) =>
          inTx(db, async () => {
            const { graph } = await wholeRelease();
            const kept = entryFor(graph, 700);
            const id = randomUUID();

            const entry = {
              ...edit(kept),
              id,
              command_id: randomUUID(),
            };

            const lines = graph[ENTRY_LINES]
              .filter((line) => line.entry_id === kept.id)
              .map((line) => ({ ...line, entry_id: id }));

            const [text] = await rows(
              `SELECT private.native_entry_content(jsonb_populate_record(NULL::${ENTRIES}, $1::jsonb), $2::jsonb) AS content`,
              [JSON.stringify(entry), JSON.stringify(lines)],
            );

            const content = readText(text?.content);
            await rows(`SET LOCAL session_replication_role = ${mode}`);
            await expect(
              commitOf({
                ...graph,
                [ENTRIES]: [
                  ...graph[ENTRIES],
                  { ...entry, content, content_sha256: sha256(content) },
                ],
                [ENTRY_LINES]: [...graph[ENTRY_LINES], ...lines],
              }),
            ).resolves.toMatch(message);
          }),
        );
      },
    );

    it("refuses an entry of a gift that was admitted and never released", () =>
      inTx(db, async () => {
        const { graph } = await wholeRelease();
        await rows(
          `ALTER TABLE ${INTENTS} DISABLE TRIGGER accounting_posting_intents_released`,
        );
        await expect(
          commitOf(
            {
              ...graph,
              [RELEASES]: [],
              [RELEASE_GIFTS]: [],
              [EVIDENCE]: [],
            },
            { evidence: "given" },
          ),
        ).resolves.toBe("accounting_entry_without_release");
      }));

    it("refuses a gap in the order that hides a missing gift", () =>
      inTx(db, async () => {
        const { graph } = await wholeRelease();

        const edited = onRelease(graph, (row) => ({
          ...withText(row, "review", (content) => ({
            ...content,
            totals: { ...objectAt(content, "totals"), gifts: 3 },
          })),
          gift_count: 3,
        }));

        await expect(
          commitOf({
            ...edited,
            [RELEASE_GIFTS]: graph[RELEASE_GIFTS].map((row) => ({
              ...row,
              ordinal: Number(row.ordinal) === 2 ? 3 : (row.ordinal ?? null),
            })),
          }),
        ).resolves.toBe(INCOMPLETE);
      }));

    it.each(["policy", "mapping"] as const)(
      "refuses a %s version other than the one its gifts were admitted under, replication included",
      (kind) =>
        inTx(db, async () => {
          const { graph } = await wholeRelease();
          await rows("SET LOCAL session_replication_role = replica");
          await expect(
            commitOf(
              onRelease(graph, (row) => ({
                ...withText(row, "review", (content) => ({
                  ...content,
                  [kind]: { ...objectAt(content, kind), version: 2 },
                })),
                [`${kind}_version`]: 2,
              })),
            ),
          ).resolves.toBe(INCOMPLETE);
        }),
    );

    it("refuses a gift that was admitted before its release", () =>
      inTx(db, async () => {
        const { graph } = await wholeRelease();

        for (const table of [LINES, UNITS]) {
          await rows(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
        }

        await expect(
          commitOf({
            ...graph,
            [INTENTS]: graph[INTENTS].map((row) => ({
              ...row,
              admitted_at: "2026-01-01T00:00:00Z",
            })),
          }),
        ).resolves.toBe(INCOMPLETE);
      }));

    it("refuses a release whose evidence is missing or says something else", () =>
      inTx(db, async () => {
        const { graph } = await wholeRelease();
        await rows("SAVEPOINT whole");
        await expect(
          commitOf({ ...graph, [EVIDENCE]: [] }, { evidence: "given" }),
        ).resolves.toBe(INCOMPLETE);
        await rows("ROLLBACK TO SAVEPOINT whole");
        const content = "{}";
        await expect(
          commitOf(
            {
              ...graph,
              [EVIDENCE]: [
                {
                  ...first(graph[EVIDENCE]),
                  content,
                  content_sha256: sha256(content),
                },
              ],
            },
            { evidence: "given" },
          ),
        ).resolves.toBe(INCOMPLETE);
      }));

    const withEffect = (
      graph: Graph,
      edit: (lines: JsonObject[], effect: JsonObject) => JsonObject,
    ): Graph => {
      const both = graph[INTENTS].find(({ amount }) => Number(amount) === 5900);

      if (!both) {
        throw new Error("Expected the gift to two Funds");
      }

      const content = toJsonObject(
        readRow(JSON.parse(readText(both.effect_content))),
      );

      const effect = edit(listAt(content, "lines"), content);
      const effectText = JSON.stringify(effect);

      const coverageText = JSON.stringify({
        ...readRow(JSON.parse(readText(both.coverage_content))),
        effect_sha256: sha256(effectText),
      });

      const mine = listAt(effect, "lines").map((line): JsonObject => ({
        tenant_id: both.tenant_id ?? null,
        posting_intent_id: both.id ?? null,
        currency: "usd",
        ordinal: line.ordinal ?? null,
        line_key: line.line_key ?? null,
        account_role: line.account_role ?? null,
        activity: line.activity ?? null,
        purpose: line.purpose ?? null,
        fund_id: line.fund_id ?? null,
        donor_restriction: line.donor_restriction ?? null,
        support_condition: line.support_condition ?? null,
        debit_amount: line.side === "debit" ? (line.amount ?? null) : null,
        credit_amount: line.side === "credit" ? (line.amount ?? null) : null,
      }));

      return {
        ...graph,
        [INTENTS]: [
          {
            ...both,
            effect_content: effectText,
            effect_sha256: sha256(effectText),
            coverage_content: coverageText,
            coverage_sha256: sha256(coverageText),
          },
        ],
        [LINES]: mine,
        [UNITS]: graph[UNITS].filter(
          ({ posting_intent_id: intent }) => intent === both.id,
        ),
        [RELEASES]: [],
        [RELEASE_GIFTS]: [],
        [EVIDENCE]: [],
        [ENTRIES]: [],
        [ENTRY_LINES]: [],
      };
    };

    const effectCheck = async (graph: Graph) => {
      await rows(
        `ALTER TABLE ${INTENTS} DISABLE TRIGGER accounting_posting_intents_released`,
      );

      return await commitOf(graph, { evidence: "given" });
    };

    it.each<
      [string, string, (lines: JsonObject[], effect: JsonObject) => JsonObject]
    >([
      ["the lines as they were", "committed", (_, effect) => effect],
      [
        "debits that match in total and not within each Fund",
        "accounting_effect_incomplete",
        (lines, effect) => ({
          ...effect,
          lines: lines.map((line, index) =>
            index < 2 ? { ...line, amount: index === 0 ? 4900 : 1000 } : line,
          ),
        }),
      ],
      [
        "a debit without a Fund",
        "accounting_effect_incomplete",
        (lines, effect) => ({
          ...effect,
          lines: lines.map((line, index) =>
            index === 0 ? { ...line, fund_id: null } : line,
          ),
        }),
      ],
      [
        "a Fund on the debit of an effect that names no destination",
        "accounting_effect_incomplete",
        (_, { destination: _destination, ...effect }) => ({
          ...effect,
          builder_version: 1,
        }),
      ],
      [
        "a destination nobody knows",
        "accounting_effect_incomplete",
        (_, effect) => ({ ...effect, destination: "elsewhere" }),
      ],
      [
        "a destination in the old version",
        "accounting_effect_incomplete",
        (_, effect) => ({ ...effect, builder_version: 1 }),
      ],
    ])("judges an effect with %s", (_, message, edit) =>
      inTx(db, async () => {
        const { graph } = await wholeRelease();
        await expect(effectCheck(withEffect(graph, edit))).resolves.toBe(
          message,
        );
      }),
    );

    it("refuses a release that holds an effect in the shape of other books", () =>
      inTx(db, async () => {
        const { graph } = await wholeRelease();
        const one = graph[INTENTS].find(({ amount }) => Number(amount) === 700);

        if (!one) {
          throw new Error("Expected the gift to one Fund");
        }

        const { destination: _destination, ...effect } = toJsonObject(
          readRow(JSON.parse(readText(one.effect_content))),
        );

        const lines = listAt(effect, "lines").map(
          ({ missionary_id: _missionary, ...line }) =>
            line.side === "debit" ? { ...line, fund_id: null } : line,
        );

        const effectText = JSON.stringify({
          ...effect,
          builder_version: 1,
          lines,
        });

        const coverageText = JSON.stringify({
          ...readRow(JSON.parse(readText(one.coverage_content))),
          effect_sha256: sha256(effectText),
        });

        const digests = {
          effect_sha256: sha256(effectText),
          coverage_sha256: sha256(coverageText),
        };

        const edited = onRelease(graph, (row) =>
          withText(
            withText(row, "review", (content) => ({
              ...content,
              gifts: listAt(content, "gifts").map((gift) =>
                gift.posted_gift_id === one.posted_gift_id
                  ? { ...gift, effect_sha256: digests.effect_sha256 }
                  : gift,
              ),
            })),
            "mapping_coverage",
            (content) => ({
              ...content,
              sources: listAt(content, "sources").map((source) =>
                source.posting_intent_id === one.id
                  ? { ...source, ...digests }
                  : source,
              ),
            }),
          ),
        );

        await expect(
          commitOf({
            ...edited,
            [INTENTS]: graph[INTENTS].map((intent) =>
              intent === one
                ? {
                    ...one,
                    ...digests,
                    effect_content: effectText,
                    coverage_content: coverageText,
                  }
                : intent,
            ),
            [LINES]: graph[LINES].map((line) =>
              line.posting_intent_id === one.id && line.debit_amount !== null
                ? { ...line, fund_id: null }
                : line,
            ),
          }),
        ).resolves.toBe(INCOMPLETE);
      }));

    it.each([...GRAPH, "public.audit_logs"])(
      "leaves nothing behind when writing %s fails",
      (table) =>
        inTx(db, async () => {
          const org = await keptBooks(db);
          await giftIn(db, org, -1);
          const command = releasing(org, await reviewOf(db, org));
          await role(db, null);
          await db.query(
            `CREATE FUNCTION private.fixture_fault() RETURNS TRIGGER LANGUAGE plpgsql AS $$
             BEGIN RAISE EXCEPTION 'fixture_fault' USING ERRCODE = 'XX000'; END $$`,
          );
          await db.query(
            "GRANT EXECUTE ON FUNCTION private.fixture_fault() TO tenant_guard",
          );
          await db.query(
            `CREATE TRIGGER fixture_fault AFTER INSERT ON ${table}
             FOR EACH ROW EXECUTE FUNCTION private.fixture_fault()`,
          );
          await expect(release(db, org, command)).resolves.toEqual({
            error: "XX000",
          });
          await expect(storedReleases(db, org.tenant)).resolves.toEqual(
            NOTHING,
          );
          await role(db, null);
          await db.query(`DROP TRIGGER fixture_fault ON ${table}`);
          await expect(release(db, org, command)).resolves.toMatchObject({
            outcome: "applied",
          });
        }),
    );

    it("keeps one gift in one release", () =>
      inTx(db, async () => {
        const { graph } = await wholeRelease();
        const gift = first(graph[RELEASE_GIFTS]);
        await expect(
          commitOf({
            ...graph,
            [RELEASE_GIFTS]: [1, 2].map((ordinal) => ({ ...gift, ordinal })),
          }),
        ).resolves.toMatch(/accounting_release_gifts_intent_key/u);
      }));

    it.each(TABLES)(
      "lets nobody change, remove or empty %s, replication included",
      (table) =>
        inTx(db, async () => {
          const { org, graph } = await wholeRelease();
          await expect(commitOf(graph)).resolves.toBe("committed");

          for (const mode of ["origin", "replica"]) {
            await rows(`SET LOCAL session_replication_role = ${mode}`);

            for (const sql of [
              `UPDATE ${table} SET tenant_id = tenant_id WHERE tenant_id = '${org.tenant}'`,
              `DELETE FROM ${table} WHERE tenant_id = '${org.tenant}'`,
              `TRUNCATE ${table} CASCADE`,
            ]) {
              await expect(attempt(db, sql)).resolves.toMatchObject({
                ok: false,
                message: "posted_fact_immutable",
              });
            }
          }
        }),
    );

    it.each(TABLES)(
      "keeps %s from every request and from other tenants",
      (table) =>
        inTx(db, async () => {
          const { org, graph } = await wholeRelease();
          await expect(commitOf(graph)).resolves.toBe("committed");

          for (const caller of ["anon", "authenticated", "service_role"]) {
            await role(db, caller);
            await expect(
              attempt(db, `SELECT 1 FROM ${table}`),
            ).resolves.toMatchObject({ ok: false, code: "42501" });
            await expect(
              attempt(db, `INSERT INTO ${table} (tenant_id) VALUES ($1)`, [
                org.tenant,
              ]),
            ).resolves.toMatchObject({ ok: false, code: "42501" });
          }

          const seen = async (tenant: string) => {
            await role(db, null);
            await db.query(
              "SELECT set_config('app.current_tenant_id', $1, true)",
              [tenant],
            );
            await role(db, "tenant_guard");
            const { rows: found } = await db.query(`SELECT 1 FROM ${table}`);

            return found.length;
          };

          await expect(seen(org.tenant)).resolves.toBeGreaterThan(0);
          await expect(seen(randomUUID())).resolves.toBe(0);
          await role(db, null);
        }),
    );
  },
);
