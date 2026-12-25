import { createHash, randomUUID } from "node:crypto";

import { toJsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  feeFund,
  inTx,
  role,
  staff,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  activate,
  addFund,
  addMissionary,
  assign,
} from "../issue-1055/fund-mapping-harness";
import {
  hardClose,
  month,
  softClose,
} from "../issue-3702/accounting-periods-harness";
import {
  accountFor,
  change,
  changing,
} from "../issue-3702/chart-of-accounts-harness";
import { confirmNativePolicy } from "../issue-3702/native-books-harness";
import { addEntity, grantAllEntities } from "./accounting-doorway-harness";
import {
  contentFacts,
  contentOf,
  copyWithTermsOwner,
  effectsKit,
} from "./accounting-effects-harness";
import type { Books } from "./accounting-effects-harness";
import {
  NOTHING,
  callReleases,
  giftIn,
  included,
  keptBooks,
  listOf,
  release,
  releasing,
  reviewOf,
  settle,
  storedReleases,
} from "./accounting-release-harness";
import { declare } from "./accounting-source-readiness-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1063: a person releases the gifts they reviewed",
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

    const left = async (org: Books, periodStart: string | null = null) =>
      listOf((await reviewOf(db, org, periodStart)).gifts).map(
        ({ state, reason }) => [state, reason],
      );

    const refund = async (
      gift: string,
      kind = "refund_reversal",
      cents = -100,
    ) => {
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_entries
           (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
         SELECT tenant_id, posted_gift_id, id, legal_entity_id, currency, $2, $3, $2 || id
           FROM public.posted_gift_lines WHERE posted_gift_id = $1`,
        [gift, kind, cents],
      );
    };

    const readRelease = async (org: Books, id: unknown) =>
      readRow(
        (
          await callReleases(db, org.finance, "read_accounting_release", {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_release_id: readText(id),
          })
        ).data,
      );

    it("shows the gifts of a month with both sides, and releases exactly those", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const first = await giftIn(db, org, -2, [{ amount: 5000 }], 4);
        const second = await giftIn(db, org, -2, [{ amount: 2500 }], 9);
        const review = await reviewOf(db, org);
        expect(review).toMatchObject({
          outcome: "found",
          period_start: month(-2),
          blocks: [],
        });
        expect(included(review)).toStrictEqual([first, second]);
        expect(listOf(review.recorded)).toMatchObject([
          { side: "debit", role: "processor_clearing", amount: 7500 },
          { side: "credit", role: "contribution_income", amount: 7500 },
        ]);
        await expect(
          release(db, org, releasing(org, review)),
        ).resolves.toMatchObject({ outcome: "applied", sequence: 1 });
        await settle(db);
        await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual({
          releases: 1,
          gifts: 2,
          evidence: 1,
          intents: 2,
          entries: 2,
          audits: 1,
        });
      }));

    it("puts a Fund on every line and balances within each Fund", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const field = await addFund(db, org, "Water wells");
        const fee = await feeFund(db, org);

        const gift = await giftIn(db, org, -1, [
          { amount: 4000 },
          { amount: 900, fund: field },
          { amount: 1000 },
          { amount: 100, fund: fee, fee: true },
        ]);

        const review = await reviewOf(db, org);

        const sides = listOf(review.recorded).map((line) => [
          line.side,
          line.fund_id,
          line.purpose,
          line.amount,
          line.gifts,
        ]);

        expect(sides).toHaveLength(6);
        expect(sides).toStrictEqual(
          expect.arrayContaining([
            ["debit", org.fund, null, 5000, [gift]],
            ["debit", field, null, 900, [gift]],
            ["debit", fee, null, 100, [gift]],
            ["credit", org.fund, "gift", 5000, [gift]],
            ["credit", field, "gift", 900, [gift]],
            ["credit", fee, "fee_cover", 100, [gift]],
          ]),
        );
        expect(
          listOf(review.recorded).find(({ fund_id: fund }) => fund === field),
        ).toMatchObject({
          fund_name: "Water wells",
          account: { number: "1100", name: "Money at the payment processor" },
        });
        await expect(
          release(db, org, releasing(org, review)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await settle(db);
        const stored = await effectsKit(db).linesOf(gift);
        expect(
          stored.map((line) => [
            line.ordinal,
            line.fund_id,
            line.debit,
            line.credit,
          ]),
        ).toStrictEqual([
          [1, org.fund, "5000", null],
          [2, field, "900", null],
          [3, fee, "100", null],
          [4, org.fund, null, "4000"],
          [5, field, null, "900"],
          [6, org.fund, null, "1000"],
          [7, fee, null, "100"],
        ]);
      }));

    it("still writes an effect without a destination in the shape it had before", async () => {
      const lines = [
        {
          posted_gift_line_id: "00000000-0000-4000-8000-000000000011",
          line_number: 1,
          amount: 5000,
          is_fee_cover: false,
          fund_id: "00000000-0000-4000-8000-000000000021",
          donor_restriction: "without_donor_restrictions",
          deductibility_policy: "fully_deductible",
          deductibility_source: "fund",
          terms_key: "no_words_saved",
          terms_version: 1,
          support_condition: "unconditional",
          held_as: "own",
        },
      ];

      const { intent, effect, coverage } = await contentOf(
        db,
        contentFacts(5000),
        lines,
      );

      expect(readRow(JSON.parse(intent)).intent_version).toBe(2);
      expect(effect).toBe(
        `{"lines": [{"side": "debit", "amount": 5000, "fund_id": null, "ordinal": 1, "purpose": null, "activity": null, "line_key": "debit:00000000-0000-4000-8000-000000000003", "account_role": "processor_clearing", "donor_restriction": null, "support_condition": null}, {"side": "credit", "amount": 5000, "fund_id": "00000000-0000-4000-8000-000000000021", "ordinal": 2, "purpose": "gift", "activity": "contribution", "line_key": "credit:00000000-0000-4000-8000-000000000011", "account_role": "contribution_income", "donor_restriction": "without_donor_restrictions", "support_condition": "unconditional"}], "currency": "usd", "amount_scale": 2, "intent_sha256": "${createHash("sha256").update(intent, "utf-8").digest("hex")}", "builder_version": 1}`,
      );
      expect(readRow(JSON.parse(coverage)).builder_version).toBe(1);
      await expect(
        contentOf(
          db,
          contentFacts(5000, { destination: "somewhere_else" }),
          lines,
        ),
      ).rejects.toMatchObject({ code: "22023" });
    });

    it("stores nothing when a person looks", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);
        await reviewOf(db, org);
        await reviewOf(db, org, month(-1));
        await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
          NOTHING,
        );
      }));

    it("leaves gifts out with their reason and counts every gift of the month once", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const kit = effectsKit(db);
        const missionary = await worker(db, org, "standard");
        await giftIn(db, org, -1, [{ amount: 5000 }], 3);
        await giftIn(db, org, -1, [{ amount: 1000, missionary }], 4);
        const corrected = await giftIn(db, org, -1, [{ amount: 2000 }], 5);
        await kit.directCorrections(org.admin);
        await kit.correct(org.admin, corrected, "amount_correction", {
          amountCents: 1500,
        });
        const review = await reviewOf(db, org);
        expect(
          listOf(review.gifts).map(({ state, reason }) => [state, reason]),
        ).toStrictEqual([
          ["in", null],
          ["waits", "gift_toward_missionary"],
          ["waits", "gift_correction"],
        ]);
        expect(review.totals).toStrictEqual([
          {
            currency: "usd",
            posted: { gifts: 3, amount: 8000 },
            released: { gifts: 0, amount: 0 },
            included: { gifts: 1, amount: 5000 },
            left_out: { gifts: 2, amount: 3000 },
            elsewhere: { gifts: 0, amount: 0 },
          },
        ]);
        await release(db, org, releasing(org, review));
        expect((await reviewOf(db, org, month(-1))).totals).toMatchObject([
          {
            posted: { gifts: 3, amount: 8000 },
            released: { gifts: 1, amount: 5000 },
            included: { gifts: 0, amount: 0 },
            left_out: { gifts: 2, amount: 3000 },
          },
        ]);
      }));

    it("says how many gifts are dated before the books, and never offers them", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -4);
        await expect(reviewOf(db, org)).resolves.toMatchObject({
          outcome: "nothing_posted",
        });
        await giftIn(db, org, -1);
        const review = await reviewOf(db, org);
        expect(review.before_opening).toBe(1);
        expect(included(review)).toHaveLength(1);
      }));

    it("offers the oldest open month that still holds gifts, and any month asked for", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -3);
        await giftIn(db, org, -1);
        await expect(reviewOf(db, org)).resolves.toMatchObject({
          period_start: month(-3),
          months: [
            { period_start: month(-3), state: "open", posted: 1, released: 0 },
            { period_start: month(-1), state: "open", posted: 1, released: 0 },
          ],
        });
        await softClose(db, org, month(-3));
        await expect(reviewOf(db, org)).resolves.toMatchObject({
          period_start: month(-1),
        });
        await expect(reviewOf(db, org, month(-3))).resolves.toMatchObject({
          period_start: month(-3),
          period_state: "soft_closed",
        });
        await expect(reviewOf(db, org, month(-2))).resolves.toMatchObject({
          outcome: "month_not_found",
        });
      }));

    it("shows a long month in parts and releases one part at a time", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);

        const gifts = [
          await giftIn(db, org, -1, [{ amount: 100 }], 2),
          await giftIn(db, org, -1, [{ amount: 200 }], 3),
          await giftIn(db, org, -1, [{ amount: 300 }], 4),
        ];

        await role(db, null);
        await db.query(
          "CREATE OR REPLACE FUNCTION private.accounting_release_limit() RETURNS INTEGER LANGUAGE sql IMMUTABLE SET search_path = '' AS 'SELECT 2'",
        );
        const first = await reviewOf(db, org);
        expect(included(first)).toStrictEqual(gifts.slice(0, 2));
        expect(first).toMatchObject({
          limit: 2,
          next_after: gifts[1],
          totals: [{ elsewhere: { gifts: 1, amount: 300 } }],
        });
        const second = await reviewOf(db, org, month(-1), gifts[1]);
        expect(included(second)).toStrictEqual(gifts.slice(2));
        expect(second.next_after).toBeNull();
        await expect(
          release(db, org, {
            ...releasing(org, first),
            p_posted_gift_ids: gifts,
          }),
        ).resolves.toStrictEqual({
          outcome: "invalid",
          reason: "too_many_gifts",
        });
        await expect(
          release(db, org, releasing(org, first)),
        ).resolves.toMatchObject({ outcome: "applied" });
      }));

    it.each([
      [
        "the sources are not declared ready",
        { ready: false },
        async () => {},
        { cause: "source", reason: "not_recorded" },
      ],
      [
        "nobody activated the mapping",
        { mapped: false },
        async () => {},
        { cause: "mapping", reason: "mapping_missing" },
      ],
      [
        "the month is closed for good",
        {},
        async (org: Books) => {
          await softClose(db, org, month(-3), month(-2), month(-1));
          await hardClose(db, org, month(-3), month(-2), month(-1));
        },
        { cause: "period", reason: "period_hard_closed" },
      ],
    ])("holds everything back while %s", (_, setup, prepare, block) =>
      inTx(db, async () => {
        const org = await keptBooks(db, setup);
        const gift = await giftIn(db, org, -1);
        await prepare(org);
        const review = await reviewOf(db, org, month(-1));
        expect(review.blocks).toStrictEqual([block]);
        expect(review.review_sha256).toBeNull();
        await expect(
          release(
            db,
            org,
            releasing(
              org,
              { ...review, review_sha256: "a".repeat(64) },
              { p_posted_gift_ids: [gift] },
            ),
          ),
        ).resolves.toStrictEqual({ outcome: "blocked", reason: block.reason });
        await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
          NOTHING,
        );
      }),
    );

    it("holds everything back while no US dollar operations are confirmed", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);
        await confirmNativePolicy(db, org, {
          operations_in_usd: "not_decided",
        });
        const review = await reviewOf(db, org);
        expect(review.blocks).toStrictEqual([
          { cause: "policy_choice", reason: "policy_choice_not_decided" },
        ]);
      }));

    it("lets the person release into a month that is closed for entries only", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -3);
        await softClose(db, org, month(-3));
        const review = await reviewOf(db, org, month(-3));
        expect(review.blocks).toStrictEqual([]);
        await expect(
          release(db, org, releasing(org, review)),
        ).resolves.toMatchObject({ outcome: "applied" });
      }));

    it.each<[string, (org: Books, gift: string) => Promise<void>]>([
      ["a refund of a gift", async (_, gift) => await refund(gift)],
      [
        "a correction of a gift",
        async (org, gift) => {
          const kit = effectsKit(db);
          await kit.directCorrections(org.admin);
          await kit.correct(org.admin, gift, "amount_correction", {
            amountCents: 4000,
          });
        },
      ],
      [
        "a new version of the policy",
        async (org) => {
          await confirmNativePolicy(db, org, {
            loans_between_funds: "none_allowed",
          });
        },
      ],
      [
        "a new version of the mapping",
        async (org) => {
          const ada = await addMissionary(db, org, "Ada");
          await expect(
            activate(db, org, [assign(ada, org.fund)]),
          ).resolves.toMatchObject({ data: { outcome: "applied" } });
        },
      ],
      [
        "a period that closed",
        async (org) => await softClose(db, org, month(-3)),
      ],
      [
        "an account with another name",
        async (org) => {
          const account = await accountFor(db, org, "contribution_income");
          await expect(
            change(db, org, changing(org, account, { p_name: "Gifts" })),
          ).resolves.toMatchObject({ outcome: "applied" });
        },
      ],
      [
        "new evidence of the source",
        async (org) => {
          await declare(db, org, "posted_contributions", {
            expectedRevision: 1,
            evidence: "c".repeat(64),
          });
        },
      ],
    ])("asks for a new review after %s, and then releases", (_, act) =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const gift = await giftIn(db, org, -3, [{ amount: 5000 }], 3);
        await giftIn(db, org, -3, [{ amount: 700 }], 4);
        const review = await reviewOf(db, org, month(-3));
        await act(org, gift);
        await expect(
          release(db, org, releasing(org, review)),
        ).resolves.toStrictEqual({ outcome: "stale" });
        await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
          NOTHING,
        );
        const again = await reviewOf(db, org, month(-3));
        await expect(
          release(db, org, releasing(org, again)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await settle(db);
      }),
    );

    it("never adds a gift that arrived after the review", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const reviewed = await giftIn(db, org, -1, [{ amount: 5000 }], 5);
        const review = await reviewOf(db, org);
        const late = await giftIn(db, org, -1, [{ amount: 900 }], 4);
        const applied = await release(db, org, releasing(org, review));
        expect(applied).toMatchObject({ outcome: "applied" });
        const next = await reviewOf(db, org);
        expect(included(next)).toStrictEqual([late]);

        const { data } = await callReleases(
          db,
          org.finance,
          "read_accounting_release",
          {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_release_id: readText(applied.release_id),
          },
        );

        expect(
          listOf(readRow(data).gifts).map((gift) => gift.posted_gift_id),
        ).toStrictEqual([reviewed]);
      }));

    it("answers the same command once more, and refuses the command for anything else", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const gift = await giftIn(db, org, -1);
        const other = await giftIn(db, org, -2);
        const args = releasing(org, await reviewOf(db, org, month(-1)));
        const first = await release(db, org, args);
        await expect(release(db, org, args)).resolves.toStrictEqual({
          ...first,
          outcome: "exact_replay",
        });

        for (const [changed, who] of [
          [{ p_reason: "Something else." }, org.finance],
          [{ p_review_sha256: "b".repeat(64) }, org.finance],
          [{ p_posted_gift_ids: [gift, other] }, org.finance],
          [{}, org.admin],
        ] as const) {
          await expect(
            release(db, org, { ...args, ...toJsonObject(changed) }, who),
          ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
        }

        await expect(
          release(db, org, { ...args, p_command_id: randomUUID() }),
        ).resolves.toStrictEqual({ outcome: "stale" });
        await expect(storedReleases(db, org.tenant)).resolves.toMatchObject({
          releases: 1,
          intents: 1,
          audits: 1,
        });
      }));

    it("refuses a command that is not complete", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const gift = await giftIn(db, org, -1);
        const other = await giftIn(db, org, -2);
        const args = releasing(org, await reviewOf(db, org, month(-1)));
        const outcomes: unknown[] = [];

        for (const changed of [
          { p_reason: null },
          { p_reason: " \n " },
          { p_reason: "x".repeat(501) },
          { p_posted_gift_ids: [gift, other] },
          { p_posted_gift_ids: Array.from({ length: 101 }, randomUUID) },
          { p_posted_gift_ids: [randomUUID()] },
          { p_posted_gift_ids: [] },
          { p_posted_gift_ids: [gift, gift] },
          { p_review_sha256: "ABC" },
          { p_command_id: null },
          { p_correlation_id: null },
        ]) {
          const answer = await release(db, org, { ...args, ...changed });
          outcomes.push(
            "error" in answer
              ? answer.error
              : [answer.outcome, answer.reason].join(" ").trim(),
          );
        }

        expect(outcomes).toStrictEqual([
          "invalid reason_missing",
          "invalid reason_missing",
          "invalid reason_too_long",
          "invalid several_months",
          "invalid too_many_gifts",
          "not_found",
          "22023",
          "22023",
          "22023",
          "22023",
          "22023",
        ]);
        await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
          NOTHING,
        );
      }));

    it("needs accounting.release, for one's own organization and entity", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);
        const review = await reviewOf(db, org);
        expect(review.may_release).toBe(true);
        const args = releasing(org, review);
        const care = await staff(db, org, "member_care");
        await grantAllEntities(db, care);
        await expect(release(db, org, args, care)).resolves.toStrictEqual({
          error: "42501",
        });
        const elsewhere = await keptBooks(db);
        await expect(
          release(db, org, args, elsewhere.finance),
        ).resolves.toStrictEqual({ error: "42501" });
        await expect(
          release(
            db,
            elsewhere,
            releasing(elsewhere, review),
            elsewhere.finance,
          ),
        ).resolves.toStrictEqual({ outcome: "not_found" });
        const second = await addEntity(db, org.tenant);
        await expect(
          release(db, org, { ...args, p_legal_entity_id: second }),
        ).resolves.toStrictEqual({ outcome: "not_found" });
        await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
          NOTHING,
        );
      }));

    it("answers that Core does not keep the books while they have not started", () =>
      inTx(db, async () => {
        const org = await effectsKit(db).books();
        await grantAllEntities(db, org.finance);
        await expect(reviewOf(db, org)).resolves.toStrictEqual({
          outcome: "books_not_started",
        });
        const gift = await effectsKit(db).gift(org);
        await expect(
          release(
            db,
            org,
            releasing(
              org,
              { review_sha256: "a".repeat(64) },
              { p_posted_gift_ids: [gift] },
            ),
          ),
        ).resolves.toMatchObject({ outcome: "blocked" });
      }));

    it("keeps a donor's name out of the review, the release, its evidence and the audit", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const kit = effectsKit(db);
        const giver = await kit.giver(org);

        const stage = await kit.stage(org, org.admin, {
          lines: [{ amount: 5000 }],
          giver,
          anonymous: true,
        });

        await kit.clearHolds(org.admin, stage.stageId);
        await kit.approve(stage);
        const review = await reviewOf(db, org);
        const applied = await release(db, org, releasing(org, review));
        expect(applied).toMatchObject({ outcome: "applied" });
        await settle(db);
        await role(db, null);

        const { rows } = await db.query(
          `SELECT to_jsonb(r)::text AS t FROM private.accounting_releases AS r WHERE tenant_id = $1
           UNION ALL SELECT to_jsonb(e)::text FROM private.accounting_evidence_artifacts AS e WHERE tenant_id = $1
           UNION ALL SELECT to_jsonb(b)::text FROM private.accounting_entries AS b WHERE tenant_id = $1
           UNION ALL SELECT to_jsonb(l)::text FROM private.accounting_entry_lines AS l WHERE tenant_id = $1
           UNION ALL SELECT to_jsonb(a)::text FROM public.audit_logs AS a
                      WHERE tenant_id = $1 AND action ~ '^accounting_(release|entry)'`,
          [org.tenant],
        );

        const said = [
          JSON.stringify(review),
          ...readRows(rows).map(({ t }) => readText(t)),
        ].join("\n");

        expect(rows).toHaveLength(7);
        expect(said).not.toContain(giver.last);
        expect(said).not.toContain(giver.email);
        expect(said).not.toContain(giver.id);
      }));

    it("lists releases newest first and shows one with its lines and digests", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -2, [{ amount: 5000 }]);
        await giftIn(db, org, -1, [{ amount: 700 }]);
        const ids: string[] = [];

        for (const start of [month(-2), month(-1)]) {
          const review = await reviewOf(db, org, start);
          ids.push(
            readText(
              (await release(db, org, releasing(org, review))).release_id,
            ),
          );
        }

        const list = async (before: number | null) =>
          readRow(
            (
              await callReleases(db, org.finance, "read_accounting_releases", {
                p_tenant_id: org.tenant,
                p_legal_entity_id: org.entity,
                p_before_sequence: before,
              })
            ).data,
          );

        const all = await list(null);
        expect(listOf(all.releases).map(({ id }) => id)).toStrictEqual(
          ids.toReversed(),
        );
        expect(all.next_before).toBeNull();
        expect(listOf((await list(2)).releases)).toMatchObject([
          { sequence: 1, gift_count: 1, amount: 5000, period_start: month(-2) },
        ]);

        const { data } = await callReleases(
          db,
          org.finance,
          "read_accounting_release",
          {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_release_id: ids[1] ?? null,
          },
        );

        expect(data).toMatchObject({
          outcome: "found",
          sequence: 2,
          gifts: [{ amount: 700 }],
          recorded: [
            { side: "debit", amount: 700, account: { number: "1100" } },
            { side: "credit", amount: 700, account: { number: "4000" } },
          ],
        });
        const recorded = listOf(readRow(data).recorded);
        expect(recorded[0]?.gifts).toStrictEqual(
          listOf(readRow(data).gifts).map((gift) => gift.posted_gift_id),
        );
        await expect(
          callReleases(db, org.finance, "read_accounting_release", {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_release_id: randomUUID(),
          }),
        ).resolves.toMatchObject({ data: { outcome: "not_found" } });
      }));

    it("counts a release as earlier activity", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);

        const kinds = async () => {
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );

          const { rows } = await db.query(
            "SELECT private.accounting_earlier_activity($1, $2, $3) AS kinds",
            [org.tenant, org.entity, month(-3)],
          );

          return readRow(rows[0]).kinds;
        };

        await expect(kinds()).resolves.toStrictEqual(["books"]);
        await release(db, org, releasing(org, await reviewOf(db, org)));
        await expect(kinds()).resolves.toStrictEqual(["releases", "books"]);
      }));

    it("says how much of a gift went back, and still releases the gift as it was posted", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const refunded = await giftIn(db, org, -1, [{ amount: 5000 }], 3);
        const disputed = await giftIn(db, org, -1, [{ amount: 700 }], 4);
        const won = await giftIn(db, org, -1, [{ amount: 900 }], 5);

        const returned = async () => {
          const review = await reviewOf(db, org);

          return listOf(review.gifts).map((gift) => gift.returned);
        };

        await expect(returned()).resolves.toStrictEqual([0, 0, 0]);
        await refund(refunded, "refund_reversal", -1500);
        await refund(disputed, "dispute_reversal", -700);
        await refund(won, "dispute_reversal", -900);
        await refund(won, "dispute_reinstatement", 900);
        await expect(returned()).resolves.toStrictEqual([1500, 700, 0]);

        const review = await reviewOf(db, org);
        expect(included(review)).toStrictEqual([refunded, disputed, won]);
        const made = await release(db, org, releasing(org, review));
        expect(made).toMatchObject({ outcome: "applied" });
        await settle(db);
        await refund(won, "refund_reversal", -900);
        const read = await readRelease(org, made.release_id);
        expect(read.amount).toBe(6600);
        expect(listOf(read.gifts)).toMatchObject([
          { amount: 5000, returned: 1500 },
          { amount: 700, returned: 700 },
          { amount: 900, returned: 0 },
        ]);
      }));

    it("holds the money that went back in the text the person confirms", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const gift = await giftIn(db, org, -1);
        await refund(gift);
        await release(db, org, releasing(org, await reviewOf(db, org)));
        await role(db, null);

        const { rows } = await db.query(
          "SELECT review_content::jsonb -> 'returned' AS returned FROM private.accounting_releases WHERE tenant_id = $1",
          [org.tenant],
        );

        expect(rows).toStrictEqual([
          { returned: [{ posted_gift_id: gift, amount: 100 }] },
        ]);
      }));

    it("keeps a gift waiting as a correction when its date was decided again", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);
        await role(db, null);
        await db.query(
          `INSERT INTO public.contribution_dating_facts
           SELECT (jsonb_populate_record(f, jsonb_build_object(
                    'id', gen_random_uuid(), 'idempotency_key', gen_random_uuid(),
                    'supersedes_dating_fact_id', f.id, 'revision', 2,
                    'gift_date', $2::text, 'tax_year', extract(year FROM $2::date),
                    'corrected_by_user_id', $3::text, 'corrected_by_assignment_id', $4::text,
                    'correction_reason', 'The date was wrong.'))).*
             FROM public.contribution_dating_facts AS f WHERE f.tenant_id = $1`,
          [org.tenant, month(-2), org.admin.user, org.admin.assignment],
        );
        await expect(left(org, month(-1))).resolves.toStrictEqual([
          ["waits", "gift_correction"],
        ]);
      }));

    it("lets a gift for another month wait when its accounting date moved", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);
        await expect(left(org)).resolves.toStrictEqual([["in", null]]);
        await role(db, null);
        await db.query(
          "ALTER TABLE public.contribution_dating_facts DISABLE TRIGGER USER",
        );
        await db.query(
          "UPDATE public.contribution_dating_facts SET gift_date = $2, tax_year = extract(year FROM $2::date) WHERE tenant_id = $1",
          [org.tenant, month(-2)],
        );
        await expect(left(org)).resolves.toStrictEqual([
          ["waits", "gift_in_another_period"],
        ]);
      }));
  },
);
