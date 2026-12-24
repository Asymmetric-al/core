import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { underFirstRules } from "../issue-1041/accounting-policy-harness";
import {
  callReleases,
  giftIn,
  included,
  keptBooks,
  listOf,
  release,
  releasing,
  reviewOf,
  settle,
} from "../issue-1041/accounting-release-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  feeFund,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  callEntries,
  idsOf,
  line,
  listEntries,
  postFromSource,
  posted,
  previewed,
  readEntry,
} from "./accounting-entries-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import { accountFor, accountsOf, addFund } from "./chart-of-accounts-harness";
import { confirmNativePolicy } from "./native-books-harness";
import {
  AGENT,
  CONDITIONAL,
  POSTING_MIGRATION,
  countsOf,
  given,
  linesFor,
  postedFor,
  released,
  OPENINGS_MIGRATION,
  sqlOf,
} from "./posted-gifts-harness";

const NONE = { releases: 0, intents: 0, entries: 0 };

const STALE = { outcome: "stale" };

const DECIDED = { gifts_held_as_agent: "accepted_terms_decide" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a release posts its gifts to the books",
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

    async function retire(org: Books, name: string) {
      await role(db, null);

      const { rowCount } = await db.query(
        `UPDATE private.accounting_accounts SET retired_at = now(), revision = revision + 1
          WHERE tenant_id = $1 AND account_role = $2`,
        [org.tenant, name],
      );

      expect(rowCount).toBe(1);
    }

    it("books 60.00 and 40.00 as revenue of two Funds, dated with the gift, by the person who released it", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const other = await addFund(db, org);
        await given(db, { 2: { restriction: "with_donor_restrictions" } });

        const gift = await giftIn(
          db,
          org,
          -1,
          [{ amount: 6000 }, { amount: 4000, fund: other }],
          7,
        );

        await released(db, org);
        await expect(postedFor(db, gift)).resolves.toMatchObject([
          {
            origin: "source_fact",
            kind: "release",
            date: `${month(-1).slice(0, 8)}07`,
            amount: 10_000,
            reason: "The gifts of the month are checked.",
            person: org.finance.user,
          },
        ]);
        await expect(linesFor(db, gift)).resolves.toStrictEqual([
          ["processor_clearing", org.fund, "debit", 6000, "not_applicable"],
          ["processor_clearing", other, "debit", 4000, "not_applicable"],
          [
            "contribution_income",
            org.fund,
            "credit",
            6000,
            "without_donor_restrictions",
          ],
          [
            "contribution_income",
            other,
            "credit",
            4000,
            "with_donor_restrictions",
          ],
        ]);
      }));

    it("books what the donor added for fees as income on its own line, without donor restrictions", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const fee = await feeFund(db, org);
        await given(db, { 1: { restriction: "with_donor_restrictions" } });

        const gift = await giftIn(db, org, -1, [
          { amount: 5000 },
          { amount: 180, fund: fee, fee: true },
        ]);

        await released(db, org);
        await expect(linesFor(db, gift)).resolves.toStrictEqual([
          ["processor_clearing", org.fund, "debit", 5000, "not_applicable"],
          ["processor_clearing", fee, "debit", 180, "not_applicable"],
          [
            "contribution_income",
            org.fund,
            "credit",
            5000,
            "with_donor_restrictions",
          ],
          [
            "contribution_income",
            fee,
            "credit",
            180,
            "without_donor_restrictions",
          ],
        ]);
      }));

    it.each([
      ["given with a condition", CONDITIONAL, "conditional_gift_liability"],
      ["held only as an agent", AGENT, "agent_gift_liability"],
      [
        "held as an agent and given with a condition",
        { ...CONDITIONAL, ...AGENT },
        "agent_gift_liability",
      ],
    ])(
      "books money %s as a liability and never as revenue",
      (_, terms, liability) =>
        inTx(db, async () => {
          const org = await keptBooks(db);
          await confirmNativePolicy(db, org, DECIDED);
          await given(db, { 2: terms });

          const gift = await giftIn(db, org, -1, [
            { amount: 5000 },
            { amount: 20_000 },
          ]);

          expect(listOf((await reviewOf(db, org)).recorded)).toMatchObject([
            { side: "debit", role: "processor_clearing", amount: 25_000 },
            {
              side: "credit",
              role: liability,
              amount: 20_000,
            },
            { side: "credit", role: "contribution_income", amount: 5000 },
          ]);
          await released(db, org);
          await expect(linesFor(db, gift)).resolves.toStrictEqual([
            ["processor_clearing", org.fund, "debit", 25_000, "not_applicable"],
            [
              "contribution_income",
              org.fund,
              "credit",
              5000,
              "without_donor_restrictions",
            ],
            [liability, org.fund, "credit", 20_000, "not_applicable"],
          ]);
        }),
    );

    it("lets money held as an agent wait until the organization decided who settles it, and releases the rest", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await given(db, { 2: AGENT });
        const plain = await giftIn(db, org, -1, [{ amount: 5000 }], 5);
        await giftIn(db, org, -1, [{ amount: 5000 }, { amount: 700 }], 6);
        const review = await reviewOf(db, org);
        expect(review).toMatchObject({
          blocks: [],
          gifts: [
            { state: "in", reason: null },
            { state: "waits", reason: "agent_choice_not_decided" },
          ],
        });
        await released(db, org);
        await expect(postedFor(db, plain)).resolves.toHaveLength(1);

        for (const choice of [
          "accepted_terms_decide",
          "finance_decides_each",
        ]) {
          await confirmNativePolicy(db, org, { gifts_held_as_agent: choice });
          expect(included(await reviewOf(db, org))).toHaveLength(1);
        }
      }));

    it("lets a conditional gift wait until the organization confirms the newest rules, and releases the rest", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await underFirstRules(
          db,
          async () => await confirmNativePolicy(db, org, DECIDED),
        );
        await giftIn(db, org, -1, [{ amount: 5000 }], 5);
        await given(db, { 2: CONDITIONAL, 3: AGENT });
        await giftIn(db, org, -1, [{ amount: 5000 }, { amount: 700 }], 6);
        await giftIn(
          db,
          org,
          -1,
          [{ amount: 5000 }, { amount: 700 }, { amount: 800 }],
          7,
        );
        await expect(reviewOf(db, org)).resolves.toMatchObject({
          blocks: [],
          gifts: [
            { state: "in", reason: null },
            { state: "waits", reason: "conditional_gift" },
            { state: "waits", reason: "conditional_gift" },
          ],
        });
        await released(db, org);
        await confirmNativePolicy(db, org, DECIDED);
        expect(included(await reviewOf(db, org))).toHaveLength(2);
      }));

    it("books nothing further when the same request comes twice", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);
        const args = releasing(org, await reviewOf(db, org));
        const first = await release(db, org, args);
        await expect(release(db, org, args)).resolves.toStrictEqual({
          ...first,
          outcome: "exact_replay",
        });
        await settle(db);
        await expect(countsOf(db, org.tenant)).resolves.toStrictEqual({
          releases: 1,
          intents: 1,
          entries: 1,
        });
      }));

    it("keeps a reason of several lines as one line, also when the request comes again", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const gift = await giftIn(db, org, -1);

        const args = releasing(org, await reviewOf(db, org), {
          p_reason: " Checked by Ada.\n\tAnd\r\nby Ben. ",
        });

        await expect(release(db, org, args)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(release(db, org, args)).resolves.toMatchObject({
          outcome: "exact_replay",
        });
        await settle(db);
        await expect(postedFor(db, gift)).resolves.toMatchObject([
          { reason: "Checked by Ada. And by Ben." },
        ]);
      }));

    it("books nothing when the decision on the terms changed after the review", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);
        const args = releasing(org, await reviewOf(db, org));
        await given(db, { 1: { ...CONDITIONAL, version: 2 } });
        await expect(release(db, org, args)).resolves.toStrictEqual(STALE);
        await expect(countsOf(db, org.tenant)).resolves.toStrictEqual(NONE);
      }));

    it("books nothing into a month that closed after the review", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -3);
        const args = releasing(org, await reviewOf(db, org));
        await softClose(db, org, month(-3));
        await hardClose(db, org, month(-3));
        await expect(release(db, org, args)).resolves.toMatchObject({
          outcome: "blocked",
        });
        await expect(countsOf(db, org.tenant)).resolves.toStrictEqual(NONE);
      }));

    it("books nothing to an account that was retired after the review", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await given(db, { 1: CONDITIONAL });
        await giftIn(db, org, -1);
        const args = releasing(org, await reviewOf(db, org));
        await retire(org, "conditional_gift_liability");
        await expect(release(db, org, args)).resolves.toMatchObject({
          outcome: "blocked",
          reason: "account_unknown",
        });
        await expect(countsOf(db, org.tenant)).resolves.toStrictEqual(NONE);
        expect(listOf((await reviewOf(db, org)).blocks)).toStrictEqual([
          {
            cause: "account",
            reason: "account_unknown",
            role: "conditional_gift_liability",
          },
        ]);
      }));

    it("releases nothing when the books refuse the entry of a gift", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);
        const args = releasing(org, await reviewOf(db, org));
        await role(db, null);
        await db.query(
          `CREATE OR REPLACE FUNCTION private.post_native_entry(
             p_tenant_id uuid, p_legal_entity_id uuid, p_origin text,
             p_person tenant_guard.command_context, p_entry jsonb, p_basis_sha256 text,
             p_command_id uuid, p_correlation_id uuid)
           RETURNS jsonb LANGUAGE sql SET search_path = '' AS
           $$ SELECT '{"outcome": "refused", "reason": "period_soft_closed"}'::jsonb $$`,
        );
        await expect(release(db, org, args)).resolves.toStrictEqual({
          outcome: "stale",
        });
        await expect(countsOf(db, org.tenant)).resolves.toStrictEqual(NONE);
      }));

    it("fixes the role of an account as soon as a release named it", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);

        const fixed = async () =>
          (await accountsOf(db, org))
            .filter((account) => account.role_is_fixed === true)
            .map((account) => account.account_role);

        await expect(fixed()).resolves.toStrictEqual([]);
        await released(db, org);
        await expect(fixed()).resolves.toStrictEqual([
          "processor_clearing",
          "contribution_income",
        ]);
      }));

    async function withoutReleasing(run: () => Promise<void>) {
      await role(db, null);
      await db.query(
        `ALTER FUNCTION authz.assignment_capabilities(uuid) RENAME TO fixture_capabilities`,
      );
      await db.query(
        `CREATE FUNCTION authz.assignment_capabilities(p_id uuid) RETURNS text[]
         LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
         $$ SELECT pg_catalog.array_remove(authz.fixture_capabilities(p_id), 'accounting.release') $$`,
      );
      await db.query(
        "GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard, authenticated",
      );
      await run();
    }

    it("shows a person who may only look the review and the entries, and posts nothing for them", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -2);
        await released(db, org, {}, month(-2));
        await giftIn(db, org, -1);
        const before = await countsOf(db, org.tenant);
        await withoutReleasing(async () => {
          const review = await reviewOf(db, org, month(-1));
          expect(review.may_release).toBe(false);
          await expect(idsOf(db, org)).resolves.toHaveLength(1);
          await expect(
            release(db, org, releasing(org, review)),
          ).resolves.toStrictEqual({ error: "42501" });
        });
        await expect(countsOf(db, org.tenant)).resolves.toStrictEqual(before);
      }));

    it("shows an entry and a release to nobody of another organization, and takes no gift from one", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const other = await keptBooks(db);
        const gift = await giftIn(db, org, -1);
        const review = await reviewOf(db, org);
        await expect(
          release(db, org, releasing(org, review), other.finance),
        ).resolves.toStrictEqual({ error: "42501" });
        await expect(
          release(db, other, releasing(other, review)),
        ).resolves.toStrictEqual({ outcome: "not_found" });
        await released(db, org);
        const [entry] = await postedFor(db, gift);
        await expect(idsOf(db, other)).resolves.toStrictEqual([]);
        await expect(
          readEntry(db, other, readText(entry?.id)),
        ).resolves.toMatchObject({ reason: "entry_unknown" });
        await expect(countsOf(db, other.tenant)).resolves.toStrictEqual(NONE);
      }));

    it("says where an entry comes from, and lists what was made by hand apart from the gifts", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const gift = await giftIn(db, org, -1);
        const id = await released(db, org);
        const bank = await accountFor(db, org, "bank");
        const other = await accountFor(db, org, "other_asset");
        const general = await addFund(db, org);

        const byHand = await posted(db, org, {
          entry_date: month(-1),
          entry_kind: "ordinary",
          reason: "Moved by hand.",
          reference: null,
          correction: null,
          corrects_entry_id: null,
          lines: [
            line(other, general, "debit", 100),
            line(bank, general, "credit", 100),
          ],
        });

        const [entry] = await postedFor(db, gift);
        const fromGift = readText(entry?.id);

        const { rows } = await db.query(
          "SELECT donation_id FROM public.posted_gifts WHERE id = $1",
          [gift],
        );

        const contribution = readText(readRow(rows[0]).donation_id);

        const source = {
          contribution_id: contribution,
          release_id: id,
          release_sequence: 1,
        };

        await expect(readEntry(db, org, fromGift)).resolves.toMatchObject({
          origin: "source_fact",
          source,
        });
        await expect(readEntry(db, org, byHand)).resolves.toMatchObject({
          origin: "by_hand",
          source: null,
        });
        await expect(
          listEntries(db, org, { p_origin: "source_fact" }),
        ).resolves.toMatchObject({ entries: [{ entry_id: fromGift, source }] });
        await expect(
          idsOf(db, org, { p_origin: "by_hand" }),
        ).resolves.toStrictEqual([byHand]);
        await expect(idsOf(db, org)).resolves.toHaveLength(2);
        await expect(
          callEntries(db, org.finance, "read_accounting_entries", {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_period_start: null,
            p_fund_id: null,
            p_chart_entry_id: null,
            p_after_entry_id: null,
            p_origin: "elsewhere",
          }),
        ).resolves.toMatchObject({ error: { code: "22023" } });

        const { data } = await callReleases(
          db,
          org.finance,
          "read_accounting_release",
          {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_release_id: id,
          },
        );

        expect(data).toMatchObject({
          gifts: [{ posted_gift_id: gift, entry_id: fromGift }],
        });
      }));

    it("books a gift once, also when another command posts it again", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const gift = await giftIn(db, org, -1);
        await released(db, org);
        const [entry] = await postedFor(db, gift);

        const [intent] = readRows(
          (
            await db.query(
              "SELECT id FROM private.accounting_posting_intents WHERE posted_gift_id = $1",
              [gift],
            )
          ).rows,
        );

        await expect(
          postFromSource(
            db,
            org,
            "source_fact",
            {
              entry_date: month(-1),
              entry_kind: "release",
              reason: "Once more.",
              reference: null,
              correction: null,
              corrects_entry_id: null,
              posting_intent_id: readText(intent?.id),
              lines: [],
            },
            org.finance,
          ),
        ).resolves.toStrictEqual({
          outcome: "already_posted",
          entry_id: readText(entry?.id),
        });
        await settle(db);
        await expect(postedFor(db, gift)).resolves.toHaveLength(1);
      }));

    it.each(["reversal", "adjustment"])(
      "takes no %s by hand of what a release booked",
      (correction) =>
        inTx(db, async () => {
          const org = await keptBooks(db);
          const gift = await giftIn(db, org, -1);
          await released(db, org);
          const [entry] = await postedFor(db, gift);
          const bank = await accountFor(db, org, "bank");
          const other = await accountFor(db, org, "other_asset");

          const lines = [
            line(other, org.fund, "debit", 100),
            line(bank, org.fund, "credit", 100),
          ];

          const asked = {
            entry_date: month(-1),
            entry_kind: "ordinary",
            reason: "Put right by hand.",
            reference: null,
            correction,
            corrects_entry_id: readText(entry?.id),
          };

          const answer = await previewed(
            db,
            org,
            correction === "adjustment" ? { ...asked, lines } : asked,
          );

          expect(listOf(answer.refusals)[0]).toMatchObject({
            reason: "entry_from_source",
          });
        }),
    );

    it(
      "posts 100 gifts within the time a statement of a signed-in person gets",
      () =>
        inTx(db, async () => {
          const org = await keptBooks(db);
          const other = await addFund(db, org);
          const fee = await feeFund(db, org);

          for (let index = 0; index < 100; index += 1) {
            await giftIn(
              db,
              org,
              -1,
              [
                { amount: 5000 + index },
                { amount: 900, fund: other },
                { amount: 180, fund: fee, fee: true },
              ],
              1 + (index % 28),
            );
          }

          await settle(db);
          const review = await reviewOf(db, org);
          expect(included(review)).toHaveLength(100);
          await db.query("SET LOCAL statement_timeout = '8s'");
          const started = performance.now();
          await expect(
            release(db, org, releasing(org, review)),
          ).resolves.toMatchObject({ outcome: "applied" });
          const called = performance.now();
          await settle(db);
          const settled = performance.now();
          process.stdout.write(
            `100 gifts: ${Math.round(called - started)} ms, commit checks ${Math.round(settled - called)} ms\n`,
          );
          await expect(countsOf(db, org.tenant)).resolves.toStrictEqual({
            releases: 1,
            intents: 100,
            entries: 100,
          });
        }),
      180_000,
    );

    describe("the migration", () => {
      const up = sqlOf(POSTING_MIGRATION);
      const down = sqlOf(`rollback_${POSTING_MIGRATION}`);
      const openingsAgain = sqlOf(OPENINGS_MIGRATION);
      const openingsUndone = sqlOf(`rollback_${OPENINGS_MIGRATION}`);

      const definitions = async () =>
        readRows(
          (
            await db.query(
              `SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS body,
                      p.proowner::regrole::text AS owner, obj_description(p.oid) AS said,
                      ARRAY(SELECT a::text FROM unnest(p.proacl) AS a ORDER BY a::text COLLATE "C") AS acl
                 FROM pg_proc AS p
                WHERE p.pronamespace::regnamespace::text IN ('private', 'tenant_guard', 'public')
                  AND p.proname ~ 'native_|accounting'
               UNION ALL
               SELECT c.conrelid::regclass || '.' || c.conname, pg_get_constraintdef(c.oid), NULL, NULL, NULL
                 FROM pg_constraint AS c
                WHERE c.conrelid::regclass::text ~ '^private.accounting_'
               UNION ALL
               SELECT t.tgrelid::regclass || '.' || t.tgname, pg_get_triggerdef(t.oid), t.tgenabled::text, NULL, NULL
                 FROM pg_trigger AS t
                WHERE NOT t.tgisinternal AND t.tgrelid::regclass::text ~ '^private.accounting_'
               UNION ALL
               SELECT a.attrelid::regclass || '.' || a.attname, format_type(a.atttypid, a.atttypmod), NULL,
                      col_description(a.attrelid, a.attnum), NULL
                 FROM pg_attribute AS a
                WHERE a.attnum > 0 AND NOT a.attisdropped
                  AND a.attrelid::regclass::text ~ '^private.accounting_'
                ORDER BY 1, 2`,
            )
          ).rows,
        );

      it("goes back and forward while no release exists", () =>
        inTx(db, async () => {
          const now = await definitions();
          await db.query(openingsUndone);
          await db.query(down);
          const before = JSON.stringify(await definitions());
          expect(before).toContain("native_entry.v2");
          expect(before).not.toMatch(
            /posting_intent_id.{0,40}accounting_entries|native_entry_source|accounting_gift_line_credit|p_origin text DEFAULT/u,
          );
          await db.query(up);
          await db.query(openingsAgain);
          await expect(definitions()).resolves.toEqual(now);
          const org = await keptBooks(db);
          const gift = await giftIn(db, org, -1);
          await released(db, org);
          await expect(postedFor(db, gift)).resolves.toHaveLength(1);
        }));

      it("refuses to go either way once a release exists", () =>
        inTx(db, async () => {
          await db.query("SAVEPOINT newest");
          const org = await keptBooks(db);
          await giftIn(db, org, -1);
          await released(db, org);
          await expect(attempt(db, down)).resolves.toMatchObject({
            ok: false,
            code: "23514",
          });
          await db.query("ROLLBACK TO SAVEPOINT newest");
          await db.query(openingsUndone);
          await db.query(down);
          const earlier = await keptBooks(db);
          await giftIn(db, earlier, -1);
          await expect(
            release(
              db,
              earlier,
              releasing(earlier, await reviewOf(db, earlier)),
            ),
          ).resolves.toMatchObject({ outcome: "applied" });
          await settle(db);
          await expect(attempt(db, up)).resolves.toMatchObject({
            ok: false,
            code: "23514",
          });
        }));
    });
  },
);
