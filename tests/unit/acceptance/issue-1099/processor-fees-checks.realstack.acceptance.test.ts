import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import {
  copyWithTermsOwner,
  TERMS_OWNER,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  giftIn,
  release,
  settle,
} from "../issue-1041/accounting-release-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { movePreparation } from "../issue-1090/correction-policy-harness";
import {
  dayIn,
  graphOfRelease,
  refundBooks,
  withItsDigests,
} from "../issue-1091/refunds-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  LINES as ENTRY_LINES,
} from "../issue-3702/accounting-entries-harness";
import {
  hardClose,
  month,
  softClose,
} from "../issue-3702/accounting-periods-harness";
import { filesFrom, undoing } from "../issue-3702/books-files";
import { commitOf, graphFrom } from "../issue-3702/missionary-gifts-harness";
import type { Graph } from "../issue-3702/missionary-gifts-harness";
import { released } from "../issue-3702/posted-gifts-harness";
import { behindTheGuards } from "../issue-3702/restore-check-harness";
import {
  FEES_MIGRATION,
  bookedCosts,
  changed,
  chargeOn,
  confirmFeeRule,
  costReview,
  costsIn,
  feeBooks,
  feeRule,
  providerFeeOn,
  readAgain,
  readFees,
  releaseCosts,
  releasingCosts,
} from "./fees-harness";

const DAY = dayIn(-1, 10);

const FEE = 31_743;

const RELEASES = "private.accounting_releases";

const RELEASE_ITEMS = "private.accounting_release_gifts";

const EVIDENCE = "private.accounting_evidence_artifacts";

const COMPONENTS = "private.settlement_components";

const APPLIED = { outcome: "applied" };

const EFFECT_REFUSED = "accounting_effect_incomplete";

const RELEASE_REFUSED = "accounting_release_incomplete";

const sqlOf = (file: string) =>
  readFileSync(
    new URL(`../../../../supabase/migrations/${file}`, import.meta.url),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#1099: what the database proves of a cost of the payment processor",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    beforeEach(async () => {
      await db.query("BEGIN");
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const costGraph = (org: Books) =>
      graphOfRelease(db, org, () => releaseCosts(db, org));

    async function oneCost() {
      const org = await feeBooks(db);
      const charge = chargeOn(DAY, 1_000_000, FEE);
      const twin = chargeOn(dayIn(-2, 10), 1_000_000, FEE);
      const other = await addFund(db, org, "Other work");
      await readFees(db, org, [charge, twin]);
      await role(db, null);

      const graph = await graphOfRelease(db, org, () =>
        releaseCosts(db, org, { p_month_start: month(-1) }),
      );

      return { org, charge, twin, other, graph };
    }

    type Planned = Awaited<ReturnType<typeof oneCost>>;

    const replaced = (graph: Graph, from: string, to: string) => {
      const text = JSON.stringify(graph);
      expect(text).toContain(from);

      return withItsDigests(graphFrom(text.replaceAll(from, to)));
    };

    const inSavepoint = async <Answer>(run: () => Promise<Answer>) => {
      await db.query("SAVEPOINT planted");
      const answer = await run();
      await db.query("ROLLBACK TO SAVEPOINT planted");

      return answer;
    };

    describe("at commit", () => {
      it("takes the same rows again when nothing about them changed", async () => {
        const { graph } = await oneCost();
        await expect(commitOf(db, withItsDigests(graph))).resolves.toBe(
          "committed",
        );
      });

      it("refuses a released cost without its entry, and an entry without its release", async () => {
        const { graph } = await oneCost();
        await expect(
          inSavepoint(() =>
            commitOf(db, { ...graph, [ENTRIES]: [], [ENTRY_LINES]: [] }),
          ),
        ).resolves.toBe("accounting_release_not_posted");
        await expect(
          commitOf(db, {
            ...graph,
            [RELEASES]: [],
            [RELEASE_ITEMS]: [],
            [EVIDENCE]: [],
          }),
        ).resolves.toMatch(/without_release|not_released/u);
      });

      it.each<[string, (planned: Planned) => [string, string]]>([
        [
          "another amount than the processor charged",
          () => [String(FEE), String(FEE + 1)],
        ],
        ["another day than the processor's", () => [DAY, dayIn(-1, 11)]],
        [
          "another Fund than the rules name",
          ({ org, other }) => [readText(org.fund), other],
        ],
        [
          "another function than the rules name",
          () => ["management", "fundraising"],
        ],
        [
          "another region than the rules name",
          () => ["united_states", "europe"],
        ],
        [
          "an expense of a dispute where the processor charged for a payment",
          () => ["processor_fee", "dispute_fee"],
        ],
        [
          "another record of the processor with the same fee",
          ({ charge, twin }) => [charge.id, twin.id],
        ],
        [
          "a cost that the processor gave back where it charged one",
          () => ['"processor_cost"', '"processor_cost_returned"'],
        ],
        [
          "a day of correction rules that nobody asked",
          () => [
            String.raw`\"treatment\": \"own_date\"`,
            String.raw`\"treatment\": \"first_open_month\"`,
          ],
        ],
      ])("refuses %s, whoever writes it", async (_name, words) => {
        const planned = await oneCost();
        const [from, to] = words(planned);
        await expect(
          commitOf(db, replaced(planned.graph, from, to)),
        ).resolves.toBe(EFFECT_REFUSED);
      });

      it("refuses an old record of the processor once a newer one is in the books", async () => {
        const { org, charge, graph } = await oneCost();
        await readAgain(db, org, changed(charge, 35_000));
        await releaseCosts(db, org, { p_month_start: month(-1) });

        const later = JSON.stringify(graph).replaceAll(
          '"sequence":1,',
          '"sequence":2,',
        );

        await expect(commitOf(db, graphFrom(later))).resolves.toBe(
          EFFECT_REFUSED,
        );
      });

      it("refuses a cost from the day before the opening, which the opening holds", async () => {
        const org = await feeBooks(db);
        await role(db, null);

        const { rows } = await db.query(
          `SELECT max(opening_date)::text AS day
             FROM private.accounting_native_preparations WHERE tenant_id = $1`,
          [org.tenant],
        );

        const opening = readText(readRow(rows[0]).day);
        const charge = chargeOn(opening, 1_000_000, FEE);
        await readFees(db, org, [charge]);
        const graph = await costGraph(org);
        await expect(inSavepoint(() => commitOf(db, graph))).resolves.toBe(
          "committed",
        );
        await behindTheGuards(
          db,
          [COMPONENTS],
          `UPDATE ${COMPONENTS}
              SET provider_created_at = provider_created_at - interval '1 day'
            WHERE component_id = $1`,
          [charge.id],
        );
        await expect(commitOf(db, graph)).resolves.toBe(EFFECT_REFUSED);
      });

      it("refuses a release that adds its costs up to other totals", async () => {
        const { graph } = await oneCost();
        await expect(
          commitOf(
            db,
            replaced(
              graph,
              String.raw`\"charged\": ${FEE}, \"returned\": 0`,
              String.raw`\"charged\": 0, \"returned\": ${FEE}`,
            ),
          ),
        ).resolves.toBe(RELEASE_REFUSED);
      });

      it("refuses a release of gifts whose gift is left out of its list", async () => {
        const org = await refundBooks(db);
        await giftIn(db, org, -1);
        const graph = await graphOfRelease(db, org, () => released(db, org));
        await expect(inSavepoint(() => commitOf(db, graph))).resolves.toBe(
          "committed",
        );
        await expect(
          commitOf(db, {
            ...graph,
            [RELEASE_ITEMS]: graph[RELEASE_ITEMS].map((item) => ({
              ...item,
              posted_gift_id: null,
            })),
          }),
        ).resolves.toBe(RELEASE_REFUSED);
      });
    });

    describe("in a closed month", () => {
      it("asks a person when the first open month is in a later fiscal year, and books the answer", async () => {
        const org = await feeBooks(db);
        await movePreparation(db, org, month(-3), month(-1));
        await softClose(db, org, month(-3), month(-2));
        await hardClose(db, org, month(-3), month(-2));
        const late = chargeOn(dayIn(-2, 10), 10_000, 320);
        await readFees(db, org, [late]);
        const asked = await costReview(db, org);
        expect(asked).toMatchObject({
          decision: { state: "choose", reason: "later_fiscal_year" },
          period_start: null,
          review_sha256: null,
        });
        expect(costsIn(asked)).toStrictEqual([
          [late.id, "processor_cost", "choose", "later_fiscal_year", 320, null],
        ]);
        await releaseCosts(db, org, {
          p_month_start: month(-2),
          p_treatment: "first_open_month",
        });
        await expect(bookedCosts(db, org)).resolves.toMatchObject([
          { component: late.id, date: month(-1) },
        ]);
      });
    });

    describe("the migration", () => {
      const definitions = async () =>
        readRows(
          (
            await db.query(
              `SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS body,
                      p.proowner::regrole::text AS owner, obj_description(p.oid) AS said,
                      ARRAY(SELECT a::text FROM unnest(p.proacl) AS a ORDER BY a::text COLLATE "C") AS acl
                 FROM pg_proc AS p
                WHERE p.pronamespace::regnamespace::text IN ('private', 'tenant_guard', 'public')
                  AND p.proname ~ 'native_|accounting|settlement'
               UNION ALL
               SELECT c.conrelid::regclass || '.' || c.conname, pg_get_constraintdef(c.oid), NULL, NULL, NULL
                 FROM pg_constraint AS c
                WHERE c.conrelid::regclass::text ~ '^private.accounting_'
               UNION ALL
               SELECT a.attrelid::regclass || '.' || a.attname,
                      format_type(a.atttypid, a.atttypmod) || a.attnotnull, NULL,
                      col_description(a.attrelid, a.attnum), NULL
                 FROM pg_attribute AS a
                WHERE a.attnum > 0 AND NOT a.attisdropped
                  AND a.attrelid::regclass::text ~ '^private.accounting_'
                ORDER BY 1, 2`,
            )
          ).rows,
        );

      const later = filesFrom(FEES_MIGRATION);
      const up = [...later.map(sqlOf), TERMS_OWNER].join("\n");
      const down = undoing(later).map(sqlOf).join("\n");

      it("goes back and forward while the books hold nothing", async () => {
        const now = await definitions();
        await db.query(down);
        const before = JSON.stringify(await definitions());
        expect(before).toContain("accounting_refund_candidate");
        expect(before).not.toMatch(
          /accounting_cost|processor_cost_returned|p_costs/u,
        );
        await db.query(up);
        await expect(definitions()).resolves.toStrictEqual(now);
        const org = await feeBooks(db);
        await readFees(db, org, [chargeOn(DAY, 10_000, 320)]);
        await releaseCosts(db, org);
        await expect(bookedCosts(db, org)).resolves.toHaveLength(1);
      });

      it("keeps rules confirmed after the fee choice was retired", async () => {
        await feeBooks(db);
        await settle(db);
        await expect(attempt(db, down)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message:
            "rules were confirmed without processor_fee_fund; repair forward instead",
        });
      });

      it("refuses to go back once rules name a Fund for the costs", async () => {
        await db.query(
          [...undoing(later.slice(1)).map(sqlOf), TERMS_OWNER].join("\n"),
        );
        await refundBooks(db);
        await settle(db);
        await expect(
          attempt(db, sqlOf(`rollback_${FEES_MIGRATION}`)),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message:
            "the books hold gifts, entries or rules for costs; repair forward instead",
        });
      });
    });

    it("puts costs of one second in one order, whichever the processor told first", async () => {
      const org = await feeBooks(db);

      const [one, two] = ["a", "b"].map((letter) => ({
        ...providerFeeOn(DAY, 100),
        id: `txn_${letter}${randomUUID().replaceAll("-", "")}`,
      }));

      if (!one || !two) {
        throw new Error("Expected two fees");
      }

      await readFees(db, org, [two, one]);
      expect(
        costsIn(await costReview(db, org)).map(([id]) => id),
      ).toStrictEqual([one.id, two.id]);
    });

    describe("two at the same moment", () => {
      async function withSessions(
        run: (sessions: {
          org: Books;
          charge: ReturnType<typeof chargeOn>;
          s1: Client;
          s2: Client;
          pid2: number;
        }) => Promise<void>,
      ) {
        const s1 = new Client({ connectionString: copy.url });
        const s2 = new Client({ connectionString: copy.url });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          const org = await feeBooks(db);
          const charge = chargeOn(DAY, 10_000, 320);
          await readFees(db, org, [charge]);
          await db.query("COMMIT");
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await run({ org, charge, s1, s2, pid2: await pidOf(s2) });
        } finally {
          await Promise.all([s1.end(), s2.end()]);
          await db.query("BEGIN");
        }
      }

      const commit = async (session: Client) => {
        await role(session, null);
        await session.query("COMMIT");
        await session.query("BEGIN");
      };

      it("books a cost once when two people release it at once", () =>
        withSessions(async ({ org, s1, s2, pid2 }) => {
          const review = await costReview(s1, org);
          await commit(s1);
          await expect(
            release(s1, org, releasingCosts(org, review)),
          ).resolves.toMatchObject(APPLIED);
          const second = release(s2, org, releasingCosts(org, review));
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          await expect(second).resolves.not.toMatchObject(APPLIED);
          await commit(s2);
          await expect(bookedCosts(db, org)).resolves.toHaveLength(1);
        }));

      it("lets a release wait for new rules, and then sends it back to its reviewer", () =>
        withSessions(async ({ org, s1, s2, pid2 }) => {
          const review = await costReview(s2, org);
          await commit(s2);
          const other = await addFund(s1, org, "Processing");
          await expect(
            confirmFeeRule(s1, org, feeRule(org, { fund_id: other })),
          ).resolves.toMatchObject(APPLIED);
          const early = release(s2, org, releasingCosts(org, review));
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          await expect(early).resolves.not.toMatchObject(APPLIED);
          await commit(s2);
          await expect(bookedCosts(db, org)).resolves.toStrictEqual([]);
          await releaseCosts(s2, org);
          await commit(s2);
          await expect(bookedCosts(db, org)).resolves.toMatchObject([
            {
              lines: [
                expect.arrayContaining(["processor_fee", other, 320]),
                expect.arrayContaining(["processor_clearing", other, -320]),
              ],
            },
          ]);
        }));

      it("books what was reviewed while the processor's record is changing, and the difference after it", () =>
        withSessions(async ({ org, charge, s1, s2 }) => {
          await readAgain(s1, org, changed(charge, 350));
          await releaseCosts(s2, org);
          await commit(s2);
          await commit(s1);
          await releaseCosts(s2, org);
          await commit(s2);

          const lines = (cents: number): unknown[] => [
            expect.arrayContaining(["processor_fee", cents]),
            expect.arrayContaining(["processor_clearing", -cents]),
          ];

          await expect(bookedCosts(db, org)).resolves.toMatchObject([
            { component: charge.id, lines: lines(320) },
            { component: charge.id, lines: lines(30) },
          ]);
        }));
    });
  },
);
