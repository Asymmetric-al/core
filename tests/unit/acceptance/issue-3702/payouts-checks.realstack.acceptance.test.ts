import type { JsonObject } from "@asym/database/types";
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
  INTENTS,
  TERMS_OWNER,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import { listOf, release } from "../issue-1041/accounting-release-harness";
import {
  dayIn,
  graphOfRelease,
  rowsOf,
  withItsDigests,
  withoutTheRight,
} from "../issue-1091/refunds-harness";
import { chargeOn, releaseCosts } from "../issue-1099/fees-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  LINES as ENTRY_LINES,
} from "../issue-3702/accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { filesFrom, undoing } from "./books-files";
import { accountFor } from "./chart-of-accounts-harness";
import { commitOf, graphFrom } from "./missionary-gifts-harness";
import type { Graph } from "./missionary-gifts-harness";
import { ledgerDefinitions } from "./ledger-definitions";
import { replacePayoutValues } from "./payout-replacements";
import type { PayoutChange } from "./payout-replacements";
import { sqlOf } from "./posted-gifts-harness";
import { behindTheGuards } from "./restore-check-harness";
import {
  ARRIVED,
  LEFT,
  PAYOUTS_MIGRATION,
  askPayouts,
  atTheBank,
  bookedMovements,
  bookedSteps,
  booksOpenedWith,
  link,
  linkedChecking,
  onePayout,
  onItsWay,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releasePayouts,
  releasingPayouts,
  stepsIn,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";

const SOURCES = "private.accounting_payout_sources";

const LINKS = "private.payout_destination_links";

const EFFECT_REFUSED = "accounting_effect_incomplete";

const RELEASE_REFUSED = "accounting_release_incomplete";

const RELEASES = "private.accounting_releases";

const RELEASE_ITEMS = "private.accounting_release_gifts";

const EVIDENCE = "private.accounting_evidence_artifacts";

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: what the database proves of a payout",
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

    type Planned = { graph: Graph; sources: JsonObject[] };

    async function planned(books: PayoutBooks): Promise<Planned> {
      const { org } = books;
      let sources: JsonObject[] = [];
      const known = JSON.stringify(await rowsOf(db, SOURCES, org.tenant));

      const graph = await graphOfRelease(db, org, async () => {
        const id = await releasePayouts(db, org);
        const all = await rowsOf(db, SOURCES, org.tenant);
        sources = all.filter((row) => !known.includes(JSON.stringify(row)));

        return id;
      });

      return { graph, sources };
    }

    const committed = async ({ graph, sources }: Planned) =>
      await commitOf(db, graph, { [SOURCES]: sources });

    const replaced = (
      { graph, sources }: Planned,
      ...changes: PayoutChange[]
    ): Planned => {
      const text = replacePayoutValues(
        JSON.stringify({ graph, sources }),
        changes,
      );

      const read = readRow(JSON.parse(text));

      return {
        graph: withItsDigests(graphFrom(JSON.stringify(read.graph))),
        sources: listOf(read.sources).map((row) =>
          Object.fromEntries(
            sources
              .flatMap((one) => Object.keys(one))
              .map((name) => [name, String(row[name])]),
          ),
        ),
      };
    };

    async function leaving() {
      const books = await payoutBooks(db);
      const one = await onePayout(db, books);
      await bookedMovements(db, books.org);

      return { ...books, ...one, plan: await planned(books) };
    }

    async function arriving() {
      const books = await payoutBooks(db);
      const one = await onItsWay(db, books);
      const account = await linkedChecking(db, books.org);

      return { ...books, ...one, ...account, plan: await planned(books) };
    }

    describe("when it left", () => {
      it("takes the same rows again when nothing about them changed", async () => {
        const { plan } = await leaving();
        await expect(committed(replaced(plan))).resolves.toBe("committed");
      });

      it("refuses a released payout without its entry, and an entry without its release", async () => {
        const { plan } = await leaving();
        await db.query("SAVEPOINT planted");
        await expect(
          committed({
            ...plan,
            graph: { ...plan.graph, [ENTRIES]: [], [ENTRY_LINES]: [] },
          }),
        ).resolves.toBe("accounting_release_not_posted");
        await db.query("ROLLBACK TO SAVEPOINT planted");
        await expect(
          committed({
            ...plan,
            graph: {
              ...plan.graph,
              [RELEASES]: [],
              [RELEASE_ITEMS]: [],
              [EVIDENCE]: [],
            },
          }),
        ).resolves.toMatch(/without_release|not_released/u);
      });

      it("refuses the share of one Fund in the name of another", async () => {
        const { plan, water, meals } = await leaving();
        await expect(committed(replaced(plan, [water, meals]))).resolves.toBe(
          EFFECT_REFUSED,
        );
      });

      it("refuses a cent that moved from one Fund's share to another's", async () => {
        const { plan } = await leaving();
        await expect(
          committed(
            replaced(
              plan,
              { fromCents: 6000, toCents: 5999 },
              { fromCents: 3700, toCents: 3701 },
            ),
          ),
        ).resolves.toBe(EFFECT_REFUSED);
      });

      it("refuses another day than the provider's", async () => {
        const { plan } = await leaving();
        await expect(
          committed(replaced(plan, [LEFT, dayIn(-1, 13)])),
        ).resolves.toBe(EFFECT_REFUSED);
      });

      it("refuses a payout that doesn't say which entries it took", async () => {
        const { plan } = await leaving();
        await expect(committed({ ...plan, sources: [] })).resolves.toBe(
          EFFECT_REFUSED,
        );
      });

      it("refuses a payout that forgets the provider's fee", async () => {
        const { plan } = await leaving();
        await expect(
          committed({ ...plan, sources: plan.sources.slice(1) }),
        ).resolves.toBe(EFFECT_REFUSED);
      });

      it("refuses a release that adds its payouts up to other totals", async () => {
        const { plan } = await leaving();
        await expect(
          committed(
            replaced(plan, [
              String.raw`\"left\": 9700`,
              String.raw`\"left\": 9600`,
            ]),
          ),
        ).resolves.toBe(RELEASE_REFUSED);
      });
    });

    describe("when it arrived", () => {
      it("takes the same rows again when nothing about them changed", async () => {
        const { plan } = await arriving();
        await expect(committed(replaced(plan))).resolves.toBe("committed");
      });

      it("refuses another account of the books than the linked one", async () => {
        const { org, plan, ledger } = await arriving();
        const other = await accountFor(db, org, "expense");
        await expect(
          committed(replaced(plan, [ledger, other.id])),
        ).resolves.toBe(EFFECT_REFUSED);
      });

      it.each<[string, [string, string]]>([
        [
          "an arrival that takes the money straight from the processor",
          ["payout_in_transit", "processor_clearing"],
        ],
        [
          "a payout that came back while the provider says it is paid",
          ["payout_arrived", "payout_returned"],
        ],
        ["another day than the provider's", [ARRIVED, dayIn(-1, 17)]],
        [
          "a day of correction rules that nobody asked",
          [
            String.raw`\"treatment\": \"own_date\"`,
            String.raw`\"treatment\": \"first_open_month\"`,
          ],
        ],
      ])("refuses %s", async (_name, words) => {
        const { plan } = await arriving();
        await expect(committed(replaced(plan, words))).resolves.toBe(
          EFFECT_REFUSED,
        );
      });

      it("refuses an arrival under an older link of its destination", async () => {
        const { org, plan } = await arriving();
        await expect(
          link(db, org, null, { p_expected_revision: 1 }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(committed(plan)).resolves.toBe(EFFECT_REFUSED);
      });
    });

    describe("when it takes money that the opening balances hold", () => {
      const atTheProcessor = async () => {
        const books = await booksOpenedWith(db, {
          processor: { water: 6000, meals: 4000 },
        });

        await processorFor(db, books.org).pays(
          paidOn(dayIn(-3, 5), dayIn(-3, 7), 5000),
          [chargeOn(dayIn(-4, 28), 5000, 0)],
        );

        return { ...books, plan: await planned(books) };
      };

      const onTheWay = async () => {
        const books = await booksOpenedWith(db, {
          transit: { water: 6000, meals: 4000 },
        });

        await processorFor(db, books.org).pays(
          paidOn(dayIn(-4, 28), dayIn(-3, 2), 5000),
          [chargeOn(dayIn(-4, 20), 5000, 0)],
        );
        await linkedChecking(db, books.org);

        return { ...books, plan: await planned(books) };
      };

      describe.each([
        ["leaves", atTheProcessor],
        ["arrives", onTheWay],
      ])("as it %s", (_name, booked) => {
        it("takes the same rows again when nothing about them changed", async () => {
          const { plan } = await booked();
          await expect(committed(replaced(plan))).resolves.toBe("committed");
        });

        it("refuses a cent that moved from one Fund's part to another's", async () => {
          const { plan } = await booked();
          await expect(
            committed(
              replaced(
                plan,
                { fromCents: 3000, toCents: 2999 },
                { fromCents: 2000, toCents: 2001 },
              ),
            ),
          ).resolves.toBe(EFFECT_REFUSED);
        });

        it("refuses a payout that hides what it took, or names another amount", async () => {
          const { plan } = await booked();
          const [intent] = plan.graph[INTENTS] ?? [];

          for (const amount of [null, 4999]) {
            await db.query("SAVEPOINT planted");
            await expect(
              committed({
                ...plan,
                graph: {
                  ...plan.graph,
                  [INTENTS]: [{ ...intent, opening_amount: amount }],
                },
              }),
            ).resolves.toMatch(
              /accounting_effect_incomplete|accounting_posting_intents_fact_check/u,
            );
            await db.query("ROLLBACK TO SAVEPOINT planted");
          }
        });
      });

      it("refuses an arrival out of the opening for a payout that left after it", async () => {
        const { org, plan } = await onTheWay();
        await behindTheGuards(
          db,
          ["private.settlement_components"],
          `UPDATE private.settlement_components AS c
              SET provider_created_at = c.provider_created_at + interval '4 days'
             FROM private.processor_payouts AS p
            WHERE p.tenant_id = $1 AND p.settlement_account_id = c.settlement_account_id
              AND p.balance_transaction_id = c.component_id`,
          [org.tenant],
        );
        await expect(committed(plan)).resolves.toBe(EFFECT_REFUSED);
      });
    });

    it("leaves an entry alone when the destination is linked to another account later", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { ledger } = await atTheBank(db, books);
      await expect(
        link(db, org, null, { p_expected_revision: 1 }),
      ).resolves.toMatchObject({ outcome: "applied" });

      const { rows } = await db.query(
        `SELECT count(*)::int AS lines FROM ${ENTRY_LINES}
          WHERE tenant_id = $1 AND account_id = $2`,
        [org.tenant, ledger],
      );

      expect(rows).toStrictEqual([{ lines: 2 }]);
      await expect(payoutReview(db, org)).resolves.toMatchObject({
        payouts: [],
      });
    });

    it.each([
      [SOURCES, "component_id"],
      [LINKS, "reason"],
    ])(
      "never changes, empties or removes a row of %s",
      async (table, column) => {
        const books = await payoutBooks(db);
        await atTheBank(db, books);
        await role(db, null);

        for (const sql of [
          `UPDATE ${table} SET ${column} = 'x'`,
          `DELETE FROM ${table}`,
          `TRUNCATE ${table}`,
        ]) {
          await expect(attempt(db, sql)).resolves.toMatchObject({ ok: false });
        }
      },
    );

    it("adds nothing to a payout after the commit that booked it", async () => {
      const books = await payoutBooks(db);
      await atTheBank(db, books);
      await role(db, null);
      await db.query(
        "ALTER TABLE private.accounting_posting_intents DISABLE TRIGGER USER",
      );
      await db.query(
        "UPDATE private.accounting_posting_intents SET admitted_at = admitted_at - interval '1 minute'",
      );
      await expect(
        attempt(
          db,
          `INSERT INTO ${SOURCES} (tenant_id, payout_intent_id, posting_intent_id, component_id)
           SELECT p.tenant_id, p.id, a.id, 'txn_more'
             FROM private.accounting_posting_intents AS p
             JOIN private.accounting_posting_intents AS a
               ON a.tenant_id = p.tenant_id AND a.source_event = 'payout_arrived'
            WHERE p.source_event = 'payout_left' AND p.tenant_id = $1`,
          [books.org.tenant],
        ),
      ).resolves.toMatchObject({
        ok: false,
        message: "accounting_posting_intent_closed",
      });
    });

    it("keeps two organizations' payouts apart", async () => {
      const ours = await payoutBooks(db);
      const theirs = await payoutBooks(db);
      const { paid } = await onePayout(db, ours);
      const other = await onePayout(db, theirs);
      await bookedMovements(db, ours.org);
      await bookedMovements(db, theirs.org);

      const review = await payoutReview(db, ours.org);
      expect(new Set(stepsIn(review).map((step) => step[0]))).toStrictEqual(
        new Set([paid.id]),
      );

      const foreign = await payoutReview(db, theirs.org);
      expect(JSON.stringify(foreign)).toContain(other.paid.id);
      await expect(
        release(db, ours.org, releasingPayouts(ours.org, foreign)),
      ).resolves.not.toMatchObject({ outcome: "applied" });
      await expect(
        askPayouts(db, ours.org, {}, theirs.org.finance),
      ).resolves.toMatchObject({ error: { code: "42501" } });
      await expect(bookedSteps(db, ours.org)).resolves.toStrictEqual([]);
    });

    it("shows the review to who may see the books, and releases only for who may release", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      await onePayout(db, books);
      await bookedMovements(db, org);
      await withoutTheRight(db, "staff_finance", "accounting.release");

      const review = await payoutReview(db, org);
      expect(review.may_release).toBe(false);
      await expect(
        release(db, org, releasingPayouts(org, review)),
      ).resolves.toMatchObject({ error: "42501" });

      await withoutTheRight(db, "staff_finance", "accounting.view");
      await expect(askPayouts(db, org)).resolves.toMatchObject({
        error: { code: "42501" },
      });
    });

    it("sends a release back when a movement or the payout changed since the review", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { paid, processor } = await onePayout(db, books);
      await bookedMovements(db, org);
      const review = await payoutReview(db, org);
      await processor.says(paid, { status: "in_transit" });

      const answer = await release(db, org, releasingPayouts(org, review));
      expect(answer).not.toMatchObject({ outcome: "applied" });
      await releasePayouts(db, org);
      await expect(bookedSteps(db, org)).resolves.toHaveLength(1);
    });

    it("refuses a list of payouts that isn't one", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      await onePayout(db, books);
      await bookedMovements(db, org);
      const review = await payoutReview(db, org);

      for (const payouts of [
        { fact_ids: [], treatment: "own_date" },
        { fact_ids: "all", treatment: "own_date" },
        { fact_ids: ["not-an-id"], treatment: "own_date" },
        { treatment: "own_date" },
      ]) {
        await expect(
          release(
            db,
            org,
            releasingPayouts(org, review, { p_payouts: payouts }),
          ),
        ).resolves.toMatchObject({ error: "22023" });
      }

      await expect(
        release(
          db,
          org,
          releasingPayouts(org, review, {
            p_costs: { cost_ids: [], treatment: null },
          }),
        ),
      ).resolves.toMatchObject({ error: "22023" });
    });

    it("asks for the rules to be confirmed again when they are older than payouts", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      await onePayout(db, books);
      await bookedMovements(db, org);
      await role(db, null);
      await db.query(
        "ALTER TABLE private.accounting_policy_versions DISABLE TRIGGER USER",
      );
      await db.query(
        `UPDATE private.accounting_policy_versions AS v
            SET content = t.content,
                content_sha256 = encode(sha256(convert_to(t.content, 'UTF8')), 'hex')
           FROM (SELECT tenant_id, version, source_family,
                        jsonb_set(content::jsonb, '{rules_version}', '6')::text AS content
                   FROM private.accounting_policy_versions) AS t
          WHERE v.tenant_id = $1 AND t.tenant_id = v.tenant_id AND t.version = v.version
            AND t.source_family = v.source_family AND v.content::jsonb ->> 'rules_version' = '7'`,
        [org.tenant],
      );

      await expect(payoutReview(db, org)).resolves.toMatchObject({
        blocks: [{ cause: "policy", reason: "payout_rules_not_confirmed" }],
        review_sha256: null,
      });
    });

    describe("the migration", () => {
      const stack = filesFrom(PAYOUTS_MIGRATION);

      const up = [...stack.map(sqlOf), "RESET search_path;", TERMS_OWNER].join(
        "\n",
      );

      const down = [...undoing(stack).map(sqlOf), "RESET search_path;"].join(
        "\n",
      );

      it("goes back and forward while the books hold nothing", async () => {
        const now = await ledgerDefinitions(db);
        await db.query(down);
        const before = JSON.stringify(await ledgerDefinitions(db));
        expect(before).toContain("accounting_cost_candidate");
        expect(before).not.toMatch(
          /accounting_payout|payout_destination|p_payouts|payout_left|close_payouts/u,
        );
        await db.query(up);
        await expect(ledgerDefinitions(db)).resolves.toStrictEqual(now);
        const books = await payoutBooks(db);
        await atTheBank(db, books);
        await expect(bookedSteps(db, books.org)).resolves.toHaveLength(2);
      });

      it("refuses to go back once rules name payouts, or a destination is linked", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        await role(db, null);
        await expect(attempt(db, down)).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
        await behindTheGuards(
          db,
          ["private.accounting_policy_versions"],
          `UPDATE private.accounting_policy_versions
              SET content = older, content_sha256 = encode(sha256(convert_to(older, 'UTF8')), 'hex')
             FROM (SELECT tenant_id AS org, version AS nth, source_family AS family,
                          jsonb_set(content::jsonb, '{rules_version}', '6')::text AS older
                     FROM private.accounting_policy_versions) AS t
            WHERE tenant_id = '${org.tenant}' AND org = tenant_id AND nth = version
              AND family = source_family AND content::jsonb ->> 'rules_version' = '7'`,
        );
        await onePayout(db, books);
        await linkedChecking(db, org);
        await role(db, null);
        await expect(attempt(db, down)).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
      });

      it("refuses to go forward once the books hold an entry", async () => {
        const books = await payoutBooks(db);
        await atTheBank(db, books);
        await role(db, null);
        await expect(attempt(db, up)).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
      });
    });

    it("lets costs of the same month go on while a payout waits", async () => {
      const books = await payoutBooks(db);
      await onePayout(db, books);
      await expect(
        releaseCosts(db, books.org, { p_month_start: month(-1) }),
      ).resolves.toBeTypeOf("string");
    });
  },
);
