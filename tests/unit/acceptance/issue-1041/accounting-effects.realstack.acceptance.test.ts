import { createHash, randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { array, bigInt, record, sample, uuid } from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addFund } from "../issue-1055/fund-mapping-harness";
import { dayIn } from "../issue-1091/refunds-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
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
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import { placed } from "../issue-3702/placed-gifts-harness";
import {
  ADMIT,
  INTENTS,
  LINES,
  TABLES,
  UNITS,
  admit,
  admitArguments,
  contentFacts,
  contentOf,
  copyWithSourceOwners,
  countOf,
  effectsKit,
  enter,
} from "./accounting-effects-harness";
import type { Books } from "./accounting-effects-harness";
import {
  COMBINATIONS,
  confirm,
  underFirstRules,
} from "./accounting-policy-harness";
import { declare } from "./accounting-source-readiness-harness";

const NOTHING = { intents: 0, lines: 0, units: 0 };

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf-8").digest("hex");

const parsed = (text: string) => readRow(JSON.parse(text));

const listOf = (text: string, name: "lines" | "units") => {
  const list = parsed(text)[name];

  return readRows(Array.isArray(list) ? list : []);
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1053: a posted gift waits while Core lacks a fact the books need",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = effectsKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("lets every real gift wait today, because checkout keeps no terms the donor accepted", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org);
        await expect(admit(db, { ...org, gift })).resolves.toStrictEqual({
          outcome: "waits",
          reason: "gift_with_undecided_terms",
          policy_status: "event_unknown",
        });
        await expect(kit.storedFor(org.tenant)).resolves.toStrictEqual(NOTHING);
      }));

    it("knows no start of the books, period or posting owner today", () =>
      inTx(db, async () => {
        const org = await kit.books();
        await expect(
          kit.rows(
            "select * from private.accounting_books_position($1,$2,'posted_contributions','2026-03-04')",
            [org.tenant, org.entity],
          ),
        ).resolves.toStrictEqual([]);
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1053: a posted gift becomes one balanced effect",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithSourceOwners>>;
    let db: Client;
    let kit: ReturnType<typeof effectsKit>;

    beforeAll(async () => {
      copy = await copyWithSourceOwners();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      kit = effectsKit(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const split = async (org: Books) => [
      { amount: 6000 },
      { amount: 3900 },
      { amount: 100, fund: await feeFund(db, org), fee: true },
    ];

    it("records one intent, one balanced effect and one coverage manifest", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org, await split(org));
        await kit.setting("terms", {
          "2": { restriction: "with_donor_restrictions" },
        });

        const answer = await admit(db, { ...org, gift });
        const intent = await kit.intentOf(gift);
        const [first, second, fee] = await kit.postedLines(gift);

        expect(answer).toStrictEqual({
          outcome: "applied",
          posting_intent_id: intent.id,
          posted_gift_id: gift,
          source_revision: 0,
          policy_version: 1,
          intent_sha256: intent.intent_sha256,
          effect_sha256: intent.effect_sha256,
          coverage_sha256: intent.coverage_sha256,
        });
        await expect(kit.linesOf(gift)).resolves.toStrictEqual([
          {
            ordinal: 1,
            line_key: `debit:${gift}`,
            account_role: "processor_clearing",
            debit: "10000",
            credit: null,
            purpose: null,
            fund_id: null,
            donor_restriction: null,
          },
          {
            ordinal: 2,
            line_key: `credit:${first?.id}`,
            account_role: "contribution_income",
            debit: null,
            credit: "6000",
            purpose: "gift",
            fund_id: first?.fund,
            donor_restriction: "without_donor_restrictions",
          },
          {
            ordinal: 3,
            line_key: `credit:${second?.id}`,
            account_role: "contribution_income",
            debit: null,
            credit: "3900",
            purpose: "gift",
            fund_id: second?.fund,
            donor_restriction: "with_donor_restrictions",
          },
          {
            ordinal: 4,
            line_key: `credit:${fee?.id}`,
            account_role: "contribution_income",
            debit: null,
            credit: "100",
            purpose: "fee_cover",
            fund_id: fee?.fund,
            donor_restriction: "without_donor_restrictions",
          },
        ]);
        await expect(kit.unitsOf(gift)).resolves.toStrictEqual(
          [first, second, fee].map((line, index) => ({
            line: line?.id,
            amount: line?.amount,
            disposition: "included",
            reason: null,
            ordinal: index + 2,
          })),
        );
      }));

    it("pins source, dates, period, owner, policy and digests in the intent", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org);
        await admit(db, { ...org, gift });
        const row = await kit.intentOf(gift);
        const intent = parsed(readText(row.intent_content));

        const [source] = await kit.rows(
          `select g.gift_date::text as day, v.content_sha256 as rules, s.evidence_sha256 as proof,
                  d.id as dated, encode(d.source_digest,'hex') as dated_by
             from public.posted_gifts g join private.accounting_policy_versions v on v.tenant_id=g.tenant_id
             join private.accounting_source_readiness_changes s on s.tenant_id=g.tenant_id
             join public.contribution_dating_facts d on d.posted_gift_id=g.id
            where g.id=$1`,
          [gift],
        );

        expect(intent).toMatchObject({
          tenant_id: org.tenant,
          legal_entity_id: org.entity,
          currency: "usd",
          amount_scale: 2,
          amount: 5000,
          economic_purpose: "contribution",
          source: {
            family: "posted_contributions",
            contract_version: 1,
            occurrence_type: "posted_contribution",
            event: "gift_posted",
            posted_gift_id: gift,
            revision: 0,
          },
          dates: {
            source_basis: "gift_date_as_giving_decides",
            delivery_basis: "settlement",
            economic_event_date: source?.day,
            accounting_basis: "source_date",
            accounting_date: source?.day,
            accounting_period: "FY26-P03",
          },
          policy: { version: 1, sha256: source?.rules, rules_version: 2 },
          posting_owner: { owner: "asym", from: "2020-01-01", until: null },
          corrects: null,
        });
        expect(intent.eligibility).toStrictEqual({
          source: {
            status: "ready",
            readiness_revision: 1,
            evidence_sha256: source?.proof,
          },
          dating_fact: {
            id: source?.dated,
            revision: 1,
            sha256: source?.dated_by,
          },
          receipt_facts_version: 1,
          lines: [
            {
              posted_gift_line_id: await kit.lineId(gift, 1),
              deductibility_policy: "fully_deductible",
              deductibility_source: "legal_entity",
              terms_key: "no_words_saved",
              terms_version: 1,
            },
          ],
        });

        for (const part of ["intent", "effect", "coverage"]) {
          expect(row[`${part}_sha256`]).toBe(
            sha256(readText(row[`${part}_content`])),
          );
        }

        expect(parsed(readText(row.effect_content)).intent_sha256).toBe(
          row.intent_sha256,
        );
        expect(parsed(readText(row.coverage_content)).effect_sha256).toBe(
          row.effect_sha256,
        );
      }));

    const seen = async (org: Books, gift: string) => {
      const answer = await admit(db, { ...org, gift });
      await expect(kit.storedFor(org.tenant)).resolves.toStrictEqual(NOTHING);

      return answer;
    };

    const waits = (reason: string, policy_status = "event_not_covered") => ({
      outcome: "waits",
      reason,
      policy_status,
    });

    it.each([
      ["conditional_gift", { condition: "conditional" }],
      ["gift_held_as_agent", { held_as: "agent" }],
    ])(
      "lets a %s wait, whole, under the first version of the rules",
      (reason, terms) =>
        inTx(db, async () => {
          const org = await kit.books({ confirmed: false });
          await underFirstRules(db, async () => await confirm(db, org));
          const gift = await kit.gift(org, await split(org));
          await kit.setting("terms", { "2": terms });
          await expect(seen(org, gift)).resolves.toStrictEqual(waits(reason));
        }),
    );

    it("still admits an ordinary gift under the first version of the rules", () =>
      inTx(db, async () => {
        const org = await kit.books({ confirmed: false });
        await underFirstRules(db, async () => await confirm(db, org));
        const gift = await kit.gift(org);
        await expect(admit(db, { ...org, gift })).resolves.toMatchObject({
          outcome: "applied",
        });
      }));

    it.each([
      ["conditional_gift_liability", { condition: "conditional" }],
      ["agent_gift_liability", { held_as: "agent" }],
      ["agent_gift_liability", { held_as: "agent", condition: "conditional" }],
    ])(
      "admits a gift as %s for books kept elsewhere too (%j)",
      (liability, terms) =>
        inTx(db, async () => {
          const org = await kit.books();
          const gift = await kit.gift(org, await split(org));
          await kit.setting("terms", { "2": terms });
          await expect(admit(db, { ...org, gift })).resolves.toMatchObject({
            outcome: "applied",
          });

          const credited = (await kit.linesOf(gift)).filter(
            ({ credit }) => credit !== null,
          );

          expect(
            credited.map((one) => [one.account_role, one.donor_restriction]),
          ).toStrictEqual([
            ["contribution_income", "without_donor_restrictions"],
            [liability, "not_applicable"],
            ["contribution_income", "without_donor_restrictions"],
          ]);
        }),
    );

    it.each([
      ["gift_dated_before_the_books", { state: "before_books" }],
      ["gift_dated_in_a_closed_period", { state: "closed" }],
    ])("lets a %s wait", (reason, books) =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org);
        await kit.setting("books", books);
        await expect(seen(org, gift)).resolves.toStrictEqual(waits(reason));
      }),
    );

    it.each([
      ["books_or_owner_not_recorded", { state: "missing" }],
      ["books_or_owner_not_recorded", { state: "unheard_of" }],
      ["books_or_owner_not_recorded", { from: "2999-01-01" }],
      ["books_or_owner_not_recorded", { until: "2020-01-02" }],
      ["posted_by_another_owner", { owner: "outside_process" }],
    ])("writes nothing for %s (%j)", (reason, books) =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org);
        await kit.setting("books", books);
        await expect(seen(org, gift)).resolves.toStrictEqual(
          waits(reason, "event_unknown"),
        );
      }),
    );

    it("lets a gift toward a missionary wait whole, by worker, by fund and by the fund at giving", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const missionary = await worker(db, org, "standard");

        const byWorker = await kit.gift(org, [
          { amount: 4000 },
          { amount: 1000, missionary },
        ]);

        await expect(seen(org, byWorker)).resolves.toStrictEqual(
          waits("gift_toward_missionary"),
        );

        const [fund] = await kit.rows(
          `insert into public.funds (tenant_id,legal_entity_id,name,missionary_id,public_visibility)
           values ($1,$2,'Worker fund',$3,'direct_link_only') returning id`,
          [org.tenant, org.entity, missionary],
        );

        const byFund = await kit.gift(org, [
          { amount: 5000, fund: readRowId(fund) },
        ]);

        await kit.rows("set local session_replication_role=replica");
        await kit.rows(
          "update public.funds set missionary_id=null, fund_kind='organization' where id=$1",
          [readRowId(fund)],
        );
        await kit.rows("set local session_replication_role=origin");
        await expect(seen(org, byFund)).resolves.toStrictEqual(
          waits("gift_toward_missionary"),
        );
      }));

    const replaced = async (sql: string, args: unknown[]) => {
      await kit.rows("set constraints all immediate");
      await kit.rows("set constraints all deferred");
      await kit.rows("set local session_replication_role=replica");
      await kit.rows(sql, args);
      await kit.rows("set local session_replication_role=origin");
    };

    const changed = async (
      table: "posted_gifts" | "posted_gift_lines" | "contribution_dating_facts",
      sql: string,
      args: unknown[],
    ) => {
      await kit.rows("set constraints all immediate");
      await kit.rows(
        `alter table public.${table} disable trigger ${table}_no_mutate`,
      );
      await replaced(sql, args);
    };

    it("excludes a gift recorded outside Asym and lets one outside the processor wait", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const imported = await kit.importedGift(org, [5000]);
        await expect(seen(org, imported.id)).resolves.toStrictEqual({
          outcome: "excluded",
          reason: "gift_recorded_outside_asym",
          policy_status: "event_excluded",
        });
        const manual = await kit.importedGift(org, [5000]);
        await changed(
          "posted_gifts",
          "update public.posted_gifts set posting_kind='manual', recorded_outside_asym=false, receipt_eligibility='eligible', receipt_ineligibility_reason=null where id=$1",
          [manual.id],
        );
        await expect(seen(org, manual.id)).resolves.toStrictEqual(
          waits("gift_outside_online_processor"),
        );
      }));

    it("lets a gift in another currency wait", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org);
        await changed(
          "posted_gifts",
          "update public.posted_gifts set currency='eur' where id=$1",
          [gift],
        );
        await expect(seen(org, gift)).resolves.toStrictEqual(
          waits("gift_in_other_currency"),
        );
      }));

    it.each([
      ["no purpose at all", "null"],
      [
        "a split that review changed",
        `jsonb_set(purpose_snapshot,'{allocation,state}','"changed_in_review"')`,
      ],
      [
        "a purpose that staff chose",
        `jsonb_set(purpose_snapshot,'{allocation,state}','"chosen_by_staff"')`,
      ],
    ])("lets a gift line with %s wait for its terms", (_, value) =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org);
        await changed(
          "posted_gift_lines",
          `update public.posted_gift_lines set purpose_snapshot=${value} where posted_gift_id=$1`,
          [gift],
        );
        await expect(seen(org, gift)).resolves.toStrictEqual(
          waits("gift_with_undecided_terms", "event_unknown"),
        );
      }),
    );

    it("lets a gift without a recorded date basis, or with a corrected date, wait", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org);
        await changed(
          "contribution_dating_facts",
          "delete from public.contribution_dating_facts where posted_gift_id=$1",
          [gift],
        );
        await expect(seen(org, gift)).resolves.toStrictEqual(
          waits("gift_date_basis_not_recorded", "event_unknown"),
        );
        const dated = await kit.gift(org);
        await changed(
          "contribution_dating_facts",
          `update public.contribution_dating_facts
              set revision=2, supersedes_dating_fact_id=gen_random_uuid(), corrected_by_user_id=gen_random_uuid(),
                  corrected_by_assignment_id=gen_random_uuid(), correction_reason='Fixture'
            where posted_gift_id=$1`,
          [dated],
        );
        await expect(seen(org, dated)).resolves.toStrictEqual(
          waits("gift_correction"),
        );
      }));

    it.each([
      [
        "contribution_not_confirmed",
        "deductibility_policy='in_kind', in_kind_description='A used van'",
        "event_unknown",
      ],
      [
        "exchange_payment",
        "deductibility_policy='has_goods_services', goods_services_fmv=1000, quid_pro_quo='A dinner'",
        "event_not_covered",
      ],
    ])(
      "lets a gift wait as %s, by the answer the receipt froze",
      (reason, answer, status) =>
        inTx(db, async () => {
          const org = await kit.books();
          await kit.rows(`update public.funds set ${answer} where id=$1`, [
            org.fund,
          ]);
          const gift = await kit.gift(org);
          await expect(seen(org, gift)).resolves.toStrictEqual(
            waits(reason, status),
          );
        }),
    );

    it.each(["in_kind", "securities"])(
      "lets a gift that came as %s wait as a gift in kind, whatever the tax answer is",
      (method) =>
        inTx(db, async () => {
          const org = await kit.books();
          const gift = await kit.gift(org);
          await changed(
            "contribution_dating_facts",
            `update public.contribution_dating_facts set gift_method='${method}', delivery_basis='received', settlement_at=null where posted_gift_id=$1`,
            [gift],
          );
          await expect(seen(org, gift)).resolves.toStrictEqual(
            waits("gift_in_kind"),
          );
        }),
    );

    it("admits money paid online to a Fund for gifts in kind once staff answer the tax question of its line", () =>
      inTx(db, async () => {
        const org = await kit.books();
        await kit.answerFund(org, inKind);
        const gift = await kit.gift(org);
        await expect(seen(org, gift)).resolves.toStrictEqual(
          waits("contribution_not_confirmed", "event_unknown"),
        );
        await kit.answerLine(org, gift, 1, nothingBack);
        await expect(admit(db, { ...org, gift })).resolves.toMatchObject({
          outcome: "applied",
        });
      }));

    it.each(["fund", "line"])(
      "admits a gift that isn't tax-deductible, by the answer for its %s",
      (source) =>
        inTx(db, async () => {
          const org = await kit.books();
          const answer = { deductibility_policy: "non_deductible" };

          if (source === "fund") {
            await kit.answerFund(org, answer);
          }

          const gift = await kit.gift(org);

          if (source === "line") {
            await kit.answerLine(org, gift, 1, answer);
          }

          await expect(admit(db, { ...org, gift })).resolves.toMatchObject({
            outcome: "applied",
          });
          await expect(evidenceOf(gift)).resolves.toMatchObject({
            lines: [
              {
                deductibility_policy: "non_deductible",
                deductibility_source: source,
              },
            ],
          });
        }),
    );

    it("lets a gift wait when nobody confirmed that the donor received nothing for it", () =>
      inTx(db, async () => {
        const org = await kit.books({ answered: false });
        const gift = await kit.gift(org);
        await expect(seen(org, gift)).resolves.toStrictEqual(
          waits("contribution_not_confirmed", "event_unknown"),
        );
      }));

    const goods = {
      deductibility_policy: "has_goods_services",
      goods_services_fmv: 1000,
      quid_pro_quo: "A dinner",
    };

    const inKind = {
      deductibility_policy: "in_kind",
      in_kind_description: "A used van",
    };

    const nothingBack = { deductibility_policy: "fully_deductible" };

    const admissionKind = async (org: Books, gift: string) => {
      await enter(db, org.tenant);

      const { rows } = await db.query(
        "SELECT k.kind FROM private.accounting_gift_kind($1,$2) AS k",
        [org.tenant, gift],
      );

      await role(db, null);

      return readRow(rows.at(0)).kind;
    };

    const evidenceOf = async (gift: string) => {
      const row = await kit.intentOf(gift);

      return readRow(parsed(readText(row.intent_content)).eligibility);
    };

    it.each<[string, JsonObject, string]>([
      ["exchange_payment", goods, "event_not_covered"],
      ["contribution_not_confirmed", inKind, "event_unknown"],
    ])(
      "lets a gift wait as %s when staff answer for the line after posting",
      (reason, answer, status) =>
        inTx(db, async () => {
          const org = await kit.books();
          const gift = await kit.gift(org, await split(org));
          await kit.answerLine(org, gift, 2, answer);
          await expect(seen(org, gift)).resolves.toStrictEqual(
            waits(reason, status),
          );
        }),
    );

    it.each<[string, JsonObject, string]>([
      ["exchange_payment", goods, "event_not_covered"],
      ["contribution_not_confirmed", inKind, "event_unknown"],
      [
        "contribution_not_confirmed",
        { deductibility_policy: "non_deductible" },
        "event_unknown",
      ],
    ])(
      "lets a gift wait as %s when the fund's answer changes after posting",
      (reason, answer, status) =>
        inTx(db, async () => {
          const org = await kit.books();
          const gift = await kit.gift(org);
          await kit.answerFund(org, answer);
          await expect(seen(org, gift)).resolves.toStrictEqual(
            waits(reason, status),
          );
        }),
    );

    it("admits a gift whose receipt froze a wrong dinner once staff answer that nothing was given back", () =>
      inTx(db, async () => {
        const org = await kit.books();
        await kit.answerFund(org, goods);
        const gift = await kit.gift(org);
        await kit.answerFund(org, null);
        await expect(seen(org, gift)).resolves.toStrictEqual(
          waits("exchange_payment"),
        );
        await kit.answerLine(org, gift, 1, nothingBack);
        await expect(admit(db, { ...org, gift })).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(evidenceOf(gift)).resolves.toMatchObject({
          receipt_facts_version: 1,
          lines: [
            {
              deductibility_policy: "fully_deductible",
              deductibility_source: "line",
            },
          ],
        });
      }));

    it("lets a gift wait again when the fund's answer, given before posting, is taken back", () =>
      inTx(db, async () => {
        const org = await kit.books({ answered: false });
        await kit.answerFund(org, nothingBack);
        const gift = await kit.gift(org);
        await expect(admissionKind(org, gift)).resolves.toBe("gift_posted");
        await kit.answerFund(org, null);
        await expect(seen(org, gift)).resolves.toStrictEqual(
          waits("contribution_not_confirmed", "event_unknown"),
        );
      }));

    it("lets a gift wait again when the answer for its line is taken back and the fund has none left", () =>
      inTx(db, async () => {
        const org = await kit.books({ answered: false });
        await kit.answerFund(org, nothingBack);
        const gift = await kit.gift(org);
        await kit.answerLine(org, gift, 1, nothingBack);
        await kit.answerFund(org, null);
        await expect(admissionKind(org, gift)).resolves.toBe("gift_posted");
        await kit.answerLine(org, gift, 1, null);
        await expect(seen(org, gift)).resolves.toStrictEqual(
          waits("contribution_not_confirmed", "event_unknown"),
        );
      }));

    it("lets a gift wait when the receipt froze another confirmed answer than the one in force now", () =>
      inTx(db, async () => {
        const org = await kit.books();
        await kit.answerFund(org, { deductibility_policy: "non_deductible" });
        const gift = await kit.gift(org);
        await kit.answerFund(org, nothingBack);
        await expect(seen(org, gift)).resolves.toStrictEqual(
          waits("contribution_not_confirmed", "event_unknown"),
        );
      }));

    it.each([
      ["the legal entity's default", "legal_entity", true],
      ["the organization's default", "tenant", true],
      ["the line", "line", true],
      ["the legal entity's default, without a receipt", "legal_entity", false],
      ["the line, without a receipt", "line", false],
    ])(
      "admits an unanswered gift after an answer for %s",
      (_, source, receipted) =>
        inTx(db, async () => {
          const org = await kit.books({ answered: false });

          if (!receipted) {
            await kit.rows(
              "update public.legal_entities set tax_id=null where id=$1",
              [org.entity],
            );
          }

          const gift = await kit.gift(org);
          await expect(
            countOf(
              db,
              "select count(*)::int n from public.gift_receipt_facts where posted_gift_id=$1",
              [gift],
            ),
          ).resolves.toBe(receipted ? 1 : 0);
          await expect(seen(org, gift)).resolves.toStrictEqual(
            waits("contribution_not_confirmed", "event_unknown"),
          );
          await (source === "line"
            ? kit.answerLine(org, gift, 1, nothingBack)
            : kit.answerDefault(
                org,
                source === "tenant" ? null : org.entity,
                "fully_deductible",
              ));
          await expect(admit(db, { ...org, gift })).resolves.toMatchObject({
            outcome: "applied",
          });
          await expect(evidenceOf(gift)).resolves.toMatchObject({
            receipt_facts_version: receipted ? 1 : null,
            lines: [
              {
                deductibility_policy: "fully_deductible",
                deductibility_source: source,
              },
            ],
          });
        }),
    );

    it.each([
      ["a gift in kind", inKind, goods],
      ["a dinner", goods, inKind],
    ])(
      "lets a gift wait as a payment for something when its receipt froze %s and the Fund says the other now",
      (_frozen, first, later) =>
        inTx(db, async () => {
          const org = await kit.books();
          await kit.answerFund(org, first);
          const gift = await kit.gift(org);
          await kit.answerFund(org, later);
          await expect(seen(org, gift)).resolves.toStrictEqual(
            waits("exchange_payment"),
          );
        }),
    );

    it("lets a gift that staff split wait when one part comes with a dinner, whatever staff answer about the donor's own line", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const banquet = await addFund(db, org, "Banquet");
        await kit.answerFund({ ...org, fund: banquet }, goods);

        const { gift } = await placed(
          db,
          org,
          dayIn(-1, 12),
          [{ amount: 10_000 }],
          [{ amount: 6000 }, { amount: 4000, fund: banquet }],
        );

        for (const answer of [
          nothingBack,
          { deductibility_policy: "non_deductible" },
        ]) {
          await kit.answerLine(org, gift, 1, answer);
          await expect(seen(org, gift)).resolves.toStrictEqual(
            waits("exchange_payment"),
          );
        }
      }));

    it("lets a gift wait when an answer belongs to a line the gift no longer has, or to a line whose amount changed", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const lost = await kit.gift(org, [{ amount: 3000 }, { amount: 2000 }]);
        await kit.answerLine(org, lost, 2, nothingBack);
        await replaced(
          `delete from public.staged_gift_allocations a using public.posted_gifts g
            where g.id=$1 and a.staged_gift_id=g.staged_gift_id and a.line_number=2`,
          [lost],
        );
        await expect(
          kit.rows(
            `select a.line_number from public.posted_gifts g
              cross join private.gift_line_answers(g.tenant_id,g.staged_gift_id,g.donation_id) a
              where g.id=$1 and a.line_number is null`,
            [lost],
          ),
        ).resolves.toHaveLength(1);
        await expect(seen(org, lost)).resolves.toStrictEqual(
          waits("contribution_not_confirmed", "event_unknown"),
        );

        const moved = await kit.gift(org);
        await kit.answerLine(org, moved, 1, nothingBack);
        await replaced(
          `update public.staged_gift_allocations a set amount=a.amount-1 from public.posted_gifts g
            where g.id=$1 and a.staged_gift_id=g.staged_gift_id`,
          [moved],
        );
        await expect(seen(org, moved)).resolves.toStrictEqual(
          waits("contribution_not_confirmed", "event_unknown"),
        );
      }));

    it("lets a test payment wait in production and where the environment is not known, and a live one pass", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const tried = await kit.gift(org);
        const live = await kit.gift(org);

        const sort = async (gift: string, livemode: boolean) => {
          await replaced(
            `update public.payment_account_bindings b set livemode=$2 from public.posted_gifts g
              where g.id=$1 and b.id=g.payment_account_binding_id`,
            [gift, livemode],
          );
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );

          const [row] = await kit.rows(
            "select kind from private.accounting_gift_kind($1,$2)",
            [org.tenant, gift],
          );

          return row?.kind;
        };

        for (const [marker, kind] of [
          ["update platform.environment set kind='shared'", "gift_posted"],
          ["update platform.environment set kind='production'", "test_payment"],
          [
            `alter table platform.environment disable trigger environment_marker_forward_only;
             delete from platform.environment;`,
            "test_payment",
          ],
        ] as const) {
          await role(db, null);
          await db.query(marker);
          await expect(sort(tried, false), marker).resolves.toBe(kind);
          await expect(sort(live, true), marker).resolves.toBe("gift_posted");
        }
      }));

    it("answers a test payment in production with the reason and stores nothing", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org);
        await kit.rows("update platform.environment set kind='production'");
        await declare(db, org, "posted_contributions", { expectedRevision: 1 });
        await expect(seen(org, gift)).resolves.toStrictEqual(
          waits("test_payment", "event_unknown"),
        );
      }));

    it("lets a corrected, voided or partly written-off gift wait, and still admits a refunded or disputed one at its full amount", () =>
      inTx(db, async () => {
        const org = await kit.books();
        await kit.directCorrections(org.admin);
        const gift = await kit.gift(org);
        await kit.correct(org.admin, gift, "amount_correction", {
          amountCents: 4000,
        });
        const revision = await kit.revision(org.tenant, gift);
        await expect(
          admit(db, { ...org, gift, revision }),
        ).resolves.toStrictEqual(waits("gift_correction"));

        for (const [kind, reason] of [
          ["void", "gift_void"],
          ["write_off", "gift_write_off"],
        ]) {
          const other = await kit.gift(org);
          await kit.rows(
            `insert into public.posted_gift_entries
               (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
             values ($1,$2,$3,$4,'usd',$5,-100,$6)`,
            [
              org.tenant,
              other,
              await kit.lineId(other, 1),
              org.entity,
              kind,
              randomUUID(),
            ],
          );
          await expect(
            admit(db, {
              ...org,
              gift: other,
              revision: await kit.revision(org.tenant, other),
            }),
          ).resolves.toStrictEqual(waits(readText(reason)));
        }

        await expect(kit.storedFor(org.tenant)).resolves.toStrictEqual(NOTHING);

        for (const kind of ["refund_reversal", "dispute_reversal"]) {
          const reduced = await kit.gift(org);
          await kit.rows(
            `insert into public.posted_gift_entries
               (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
             values ($1,$2,$3,$4,'usd',$5,-5000,'fixture/1')`,
            [
              org.tenant,
              reduced,
              await kit.lineId(reduced, 1),
              org.entity,
              kind,
            ],
          );
          await expect(
            admit(db, {
              ...org,
              gift: reduced,
              revision: await kit.revision(org.tenant, reduced),
            }),
          ).resolves.toMatchObject({ outcome: "applied" });
          expect((await kit.intentOf(reduced)).total).toBe("5000");
        }
      }));

    it("asks for readiness and for the rules, and neither implies the other", () =>
      inTx(db, async () => {
        const dark = await kit.books({ ready: false });
        await expect(seen(dark, await kit.gift(dark))).resolves.toStrictEqual({
          outcome: "source_not_ready",
          reason: "not_recorded",
        });
        const unruled = await kit.books({ confirmed: false });
        await expect(
          seen(unruled, await kit.gift(unruled)),
        ).resolves.toStrictEqual({
          outcome: "policy_not_ready",
          reason: "not_confirmed",
        });
      }));

    it("asks for the accounting setup of the entity first", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const org = { ...A, admin, finance: admin };
        const gift = await kit.gift(org);
        await expect(seen(org, gift)).resolves.toStrictEqual({
          outcome: "setup_not_started",
        });
      }));

    it("answers a stale revision, a foreign entity and an unknown gift with no effect", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const other = await kit.books();
        const gift = await kit.gift(org);
        await expect(
          admit(db, { ...org, gift, revision: 3 }),
        ).resolves.toStrictEqual({
          outcome: "stale",
          revision: 0,
        });

        for (const work of [
          { ...org, gift: randomUUID() },
          { ...org, entity: other.entity, gift },
          { ...other, gift },
          { ...org, entity: randomUUID(), gift },
        ]) {
          await expect(admit(db, work)).resolves.toStrictEqual({
            outcome: "not_found",
          });
        }

        await expect(kit.storedFor(org.tenant)).resolves.toStrictEqual(NOTHING);
        await expect(kit.storedFor(other.tenant)).resolves.toStrictEqual(
          NOTHING,
        );
      }));

    it("answers the same request twice with one intent, and refuses its id for other content", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org);
        const another = await kit.gift(org);
        const command = randomUUID();
        const applied = await admit(db, { ...org, gift, command });
        await expect(
          admit(db, { ...org, gift, command }),
        ).resolves.toStrictEqual({
          ...applied,
          outcome: "exact_replay",
        });
        await kit.setting("books", { state: "closed" });
        await expect(
          admit(db, { ...org, gift, command }),
        ).resolves.toStrictEqual({
          ...applied,
          outcome: "exact_replay",
        });

        for (const work of [
          { ...org, gift: another, command },
          { ...org, gift, command, revision: 1 },
        ]) {
          await expect(admit(db, work)).resolves.toStrictEqual({
            outcome: "semantic_conflict",
          });
        }

        await expect(admit(db, { ...org, gift })).resolves.toStrictEqual({
          ...applied,
          outcome: "already_admitted",
          revision: 0,
        });
        await expect(kit.storedFor(org.tenant)).resolves.toStrictEqual({
          intents: 1,
          lines: 2,
          units: 1,
        });
      }));

    it("answers for the gift as it is now, and names the revision it was admitted at", () =>
      inTx(db, async () => {
        const org = await kit.books();
        await kit.directCorrections(org.admin);
        const gift = await kit.gift(org);
        const applied = await admit(db, { ...org, gift });
        await kit.correct(org.admin, gift, "amount_correction", {
          amountCents: 4000,
        });
        const revision = await kit.revision(org.tenant, gift);
        expect(revision).toBeGreaterThan(0);
        await expect(admit(db, { ...org, gift })).resolves.toStrictEqual({
          outcome: "stale",
          revision,
        });
        await expect(
          admit(db, { ...org, gift, revision }),
        ).resolves.toStrictEqual({
          ...applied,
          outcome: "already_admitted",
          source_revision: 0,
          revision,
        });
      }));

    it("keeps the rules a gift was admitted under when the rules are replaced", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org);
        const applied = await admit(db, { ...org, gift });
        await confirm(db, org, COMBINATIONS[1]);
        const later = await kit.gift(org);
        await expect(admit(db, { ...org, gift: later })).resolves.toMatchObject(
          {
            outcome: "applied",
            policy_version: 2,
          },
        );
        await expect(admit(db, { ...org, gift })).resolves.toStrictEqual({
          ...applied,
          outcome: "already_admitted",
          policy_version: 1,
          revision: 0,
        });
      }));

    it("gives the same bytes again, also after fund, donor and settings changed", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org, await split(org));
        const parts = ["intent", "effect", "coverage"];
        await db.query("SAVEPOINT before");
        await admit(db, { ...org, gift });
        const first = await kit.intentOf(gift);
        await db.query("ROLLBACK TO SAVEPOINT before");
        await kit.rows(
          "update public.funds set name='Renamed', restriction_class='purpose_restricted' where id=$1",
          [org.fund],
        );
        await kit.rows(
          "update public.parties set display_name='Renamed Person' where tenant_id=$1",
          [org.tenant],
        );
        await kit.rows(
          "update public.donors set name='Renamed Person' where tenant_id=$1",
          [org.tenant],
        );
        await admit(db, { ...org, gift });
        const second = await kit.intentOf(gift);
        expect(second.id).not.toBe(first.id);

        for (const part of parts) {
          expect(second[`${part}_content`]).toBe(first[`${part}_content`]);
          expect(second[`${part}_sha256`]).toBe(first[`${part}_sha256`]);
        }
      }));

    it("keeps names, addresses and free text out of what it stores and answers", () =>
      inTx(db, async () => {
        const org = await kit.books();
        await kit.rows(
          "update public.funds set name='Zebra Fund Name', public_note='Zebra note' where id=$1",
          [org.fund],
        );
        const gift = await kit.gift(org);
        const answer = await admit(db, { ...org, gift });

        const [{ kept } = { kept: null }] = await kit.rows(
          `select concat((select jsonb_agg(to_jsonb(i)) from ${INTENTS} i where tenant_id=$1),
                         (select jsonb_agg(to_jsonb(l)) from ${LINES} l where tenant_id=$1),
                         (select jsonb_agg(to_jsonb(u)) from ${UNITS} u where tenant_id=$1)) as kept`,
          [org.tenant],
        );

        const [{ people } = { people: null }] = await kit.rows(
          `select string_agg(name || '|' || coalesce(email,''), '|') as people from public.donors where tenant_id=$1`,
          [org.tenant],
        );

        const text = `${readText(kept)}${JSON.stringify(answer)}`;

        for (const secret of [
          "Zebra",
          "Ada",
          "@",
          "pi_",
          "acct_",
          ...readText(people).split("|").filter(Boolean),
        ]) {
          expect(text).not.toContain(secret);
        }
      }));

    it("lets nobody change, remove or read what was recorded, the owner included for changes", () =>
      inTx(db, async () => {
        const org = await kit.books();
        await admit(db, { ...org, gift: await kit.gift(org) });

        for (const table of TABLES) {
          for (const sql of [
            `UPDATE ${table} SET tenant_id = tenant_id`,
            `DELETE FROM ${table}`,
            `TRUNCATE ${table} CASCADE`,
          ]) {
            await expect(attempt(db, sql, [])).resolves.toMatchObject({
              ok: false,
              code: "23514",
              message: "posted_fact_immutable",
            });
          }

          for (const who of ["anon", "authenticated", "service_role"]) {
            await role(db, who);
            await expect(
              attempt(db, `SELECT * FROM ${table}`, []),
            ).resolves.toMatchObject({ ok: false, code: "42501" });
            await role(db, null);
          }
        }
      }));

    it("lets only the guard run the command, and only inside the entered organization", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org);

        for (const who of ["anon", "authenticated", "service_role"]) {
          await role(db, who);
          await expect(
            attempt(db, ADMIT, admitArguments({ ...org, gift })),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await role(db, null);
        }

        await enter(db, randomUUID());
        await expect(
          attempt(db, ADMIT, admitArguments({ ...org, gift })),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
      }));

    it("refuses a repeatable-read caller", async () => {
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");

      try {
        const tenant = randomUUID();
        await enter(db, tenant);
        await expect(
          attempt(
            db,
            ADMIT,
            admitArguments({ tenant, entity: tenant, gift: tenant }),
          ),
        ).resolves.toMatchObject({
          ok: false,
          message: "read_committed_required",
        });
      } finally {
        await db.query("ROLLBACK");
      }
    });

    const line = (index: number, extra: JsonObject = {}) => ({
      posted_gift_line_id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      line_number: index,
      amount: 100,
      is_fee_cover: false,
      fund_id: "00000000-0000-4000-8000-000000000009",
      donor_restriction: "without_donor_restrictions",
      deductibility_policy: "fully_deductible",
      deductibility_source: "legal_entity",
      terms_key: "no_words_saved",
      terms_version: 1,
      support_condition: "unconditional",
      held_as: "own",
      ...extra,
    });

    const feeLine = {
      is_fee_cover: true,
      donor_restriction: "not_applicable",
      deductibility_policy: "not_applicable",
      deductibility_source: "fee_cover",
      terms_key: null,
      terms_version: null,
      support_condition: null,
      held_as: null,
    };

    const splits = sample(
      array(
        record({
          id: uuid(),
          amount: bigInt({ min: 1n, max: 90_000_000_000n }),
        }),
        { minLength: 1, maxLength: 40 },
      ),
      { seed: 1053, numRuns: 200 },
    );

    it("balances every split, covers each amount once and ignores the order it is given", async () => {
      for (const [run, parts] of splits.entries()) {
        const total = parts.reduce((sum, { amount }) => sum + amount, 0n);

        const lines = parts.map(({ id, amount }, index) =>
          line(index + 1, {
            posted_gift_line_id: id,
            amount: Number(amount),
            ...(run % 2 === 0 && index === parts.length - 1 && index > 0
              ? feeLine
              : { donor_restriction: "with_donor_restrictions" }),
          }),
        );

        const facts = contentFacts(Number(total));
        const content = await contentOf(db, facts, lines);
        await expect(
          contentOf(db, facts, lines.toReversed()),
        ).resolves.toStrictEqual(content);

        const booked = listOf(content.effect, "lines");
        const units = listOf(content.coverage, "units");

        const sum = (side: string) =>
          booked
            .filter((entry) => entry.side === side)
            .reduce((all, { amount }) => all + BigInt(readInteger(amount)), 0n);

        expect(sum("debit")).toBe(total);
        expect(sum("credit")).toBe(total);
        expect(booked.map(({ ordinal }) => ordinal)).toStrictEqual(
          Array.from({ length: parts.length + 1 }, (_, index) => index + 1),
        );
        expect(
          units.map((unit) => [unit.posted_gift_line_id, unit.amount]),
        ).toStrictEqual(parts.map(({ id, amount }) => [id, Number(amount)]));
      }
    }, 120_000);

    it("names a missionary in an effect for Asym's own books only, on the line of the gift", async () => {
      const missionary = "00000000-0000-4000-8000-000000000011";
      const lines = [line(1, { missionary_id: missionary })];

      const own = await contentOf(
        db,
        contentFacts(100, { destination: "core_ledger" }),
        lines,
      );

      expect(
        listOf(own.effect, "lines").map(({ side, missionary_id }) => [
          side,
          missionary_id,
        ]),
      ).toStrictEqual([
        ["debit", null],
        ["credit", missionary],
      ]);
      await expect(
        contentOf(db, contentFacts(100), lines),
      ).rejects.toMatchObject({ code: "22023" });
      await expect(
        contentOf(db, contentFacts(180, { destination: "core_ledger" }), [
          line(1, { ...feeLine, amount: 180, missionary_id: missionary }),
        ]),
      ).rejects.toMatchObject({ code: "22023" });
    });

    it("says the same about a gift for books kept elsewhere and for Asym's own, but for the Fund of each debit", async () => {
      const other = "00000000-0000-4000-8000-000000000010";

      const lines = [
        line(1, { amount: 6000, donor_restriction: "with_donor_restrictions" }),
        line(2, {
          amount: 4000,
          fund_id: other,
          support_condition: "conditional",
        }),
        line(3, { amount: 2500, fund_id: other, held_as: "agent" }),
        line(4, { ...feeLine, amount: 180 }),
      ];

      const booked = async (extra: JsonObject) =>
        listOf(
          (await contentOf(db, contentFacts(12_680, extra), lines)).effect,
          "lines",
        );

      const elsewhere = await booked({});
      const own = await booked({ destination: "core_ledger" });

      const credits = (all: typeof own) =>
        all
          .filter(({ side }) => side === "credit")
          .map(({ ordinal: _, ...rest }) => rest);

      expect(credits(own)).toStrictEqual(
        credits(elsewhere).map((one) => ({ ...one, missionary_id: null })),
      );
      expect(
        credits(own).map((one) => [
          one.account_role,
          one.amount,
          one.fund_id,
          one.purpose,
          one.donor_restriction,
          one.support_condition,
        ]),
      ).toStrictEqual([
        [
          "contribution_income",
          6000,
          line(1).fund_id,
          "gift",
          "with_donor_restrictions",
          "unconditional",
        ],
        [
          "conditional_gift_liability",
          4000,
          other,
          "gift",
          "not_applicable",
          "conditional",
        ],
        [
          "agent_gift_liability",
          2500,
          other,
          "gift",
          "not_applicable",
          "not_applicable",
        ],
        [
          "contribution_income",
          180,
          line(1).fund_id,
          "fee_cover",
          "without_donor_restrictions",
          "not_applicable",
        ],
      ]);
      expect(
        own
          .filter(({ side }) => side === "debit")
          .map(({ fund_id, amount }) => [fund_id, amount]),
      ).toStrictEqual([
        [line(1).fund_id, 6180],
        [other, 6500],
      ]);
      expect(
        elsewhere
          .filter(({ side }) => side === "debit")
          .map(({ fund_id, amount }) => [fund_id, amount]),
      ).toStrictEqual([[null, 12_680]]);
    });

    it.each<[string, JsonObject, JsonObject[]]>([
      [
        "a condition outside the list",
        contentFacts(100),
        [line(1, { support_condition: "perhaps" })],
      ],
      [
        "money held in a way outside the list",
        contentFacts(100),
        [line(1, { held_as: "loan" })],
      ],
      [
        "a condition on the fee line",
        contentFacts(100),
        [line(1, { ...feeLine, support_condition: "conditional" })],
      ],
      [
        "a gift the confirmed rules have no account for",
        contentFacts(100, {
          credit_roles: { gift_posted: "contribution_income" },
        }),
        [line(1, { support_condition: "conditional" })],
      ],
      [
        "a condition that the rules would book as income",
        contentFacts(100, {
          credit_roles: { conditional_gift: "contribution_income" },
        }),
        [line(1, { support_condition: "conditional" })],
      ],
      ["lines that fall short", contentFacts(300), [line(1), line(2)]],
      ["lines that go over", contentFacts(100), [line(1), line(2)]],
      ["no line", contentFacts(100), []],
      ["the same line twice", contentFacts(200), [line(1), line(1)]],
      ["a zero line", contentFacts(100), [line(1), line(2, { amount: 0 })]],
      [
        "a negative line",
        contentFacts(100),
        [line(1, { amount: 200 }), line(2, { amount: -100 })],
      ],
      [
        "a part of a cent",
        contentFacts(100),
        [line(1, { amount: 99.5 }), line(2, { amount: 0.5 })],
      ],
      [
        "a restriction outside the list",
        contentFacts(100),
        [line(1, { donor_restriction: "other" })],
      ],
      [
        "a restriction without its decision",
        contentFacts(100),
        [line(1, { terms_version: null })],
      ],
      [
        "a decision without its terms",
        contentFacts(100),
        [line(1, { terms_key: null })],
      ],
      [
        "the donor's words in place of their digest",
        contentFacts(100),
        [line(1, { terms_key: "Clean water" })],
      ],
      [
        "a decision about another line",
        contentFacts(100),
        [line(1, { terms_key: `line:${randomUUID()}` })],
      ],
      [
        "a version nobody wrote",
        contentFacts(100),
        [line(1, { terms_version: 0 })],
      ],
      [
        "a decision on the fee line",
        contentFacts(100),
        [
          line(1, {
            ...feeLine,
            terms_key: "no_words_saved",
            terms_version: 1,
          }),
        ],
      ],
      [
        "a restriction on the fee line",
        contentFacts(100),
        [
          line(1, {
            ...feeLine,
            donor_restriction: "without_donor_restrictions",
          }),
        ],
      ],
      [
        "a line that is no confirmed contribution",
        contentFacts(100),
        [line(1, { deductibility_policy: "has_goods_services" })],
      ],
      [
        "an answer nobody gave",
        contentFacts(100),
        [line(1, { deductibility_source: "built_in" })],
      ],
      [
        "no proof that the source is ready",
        contentFacts(100, { readiness_sha256: null }),
        [line(1)],
      ],
      [
        "a missing restriction",
        contentFacts(100),
        [line(1, { donor_restriction: null })],
      ],
      [
        "an account role outside the list",
        contentFacts(100, { credit_role: "suspense" }),
        [line(1)],
      ],
      ["an unknown fact", contentFacts(100, { donor_name: "Ada" }), [line(1)]],
      [
        "a missing owner",
        contentFacts(100, { posting_owner: null }),
        [line(1)],
      ],
    ])("refuses to build an effect from %s", (_, facts, lines) =>
      inTx(db, async () => {
        await expect(contentOf(db, facts, lines)).rejects.toMatchObject({
          code: "22023",
          message: "accounting_gift_content_invalid",
        });
      }),
    );

    it("builds an effect from the same facts and line as they are, and from a decision about that line", () =>
      inTx(db, async () => {
        const whole = line(1);
        const key = `line:${whole.posted_gift_line_id}`;

        for (const given of [whole, { ...whole, terms_key: key }]) {
          const { effect } = await contentOf(db, contentFacts(100), [given]);
          expect(effect).toContain(`credit:${whole.posted_gift_line_id}`);
        }
      }));

    const planted: [string, string][] = [
      [
        "a coverage unit left out",
        `DELETE FROM ${UNITS} WHERE covered_by_ordinal = 3`,
      ],
      [
        "a coverage amount changed",
        `UPDATE ${UNITS} SET amount = amount + 1 WHERE covered_by_ordinal = 3`,
      ],
      [
        "two units on one line",
        `UPDATE ${UNITS} SET covered_by_ordinal = 2 WHERE covered_by_ordinal = 3`,
      ],
      [
        "an unnamed exclusion",
        `UPDATE ${UNITS} SET disposition='excluded', covered_by_ordinal=NULL WHERE covered_by_ordinal = 3`,
      ],
      [
        "an exclusion that a line still books",
        `UPDATE ${UNITS} SET disposition='excluded', covered_by_ordinal=NULL, exclusion_reason='gift_recorded_outside_asym' WHERE covered_by_ordinal = 3`,
      ],
      [
        "a plug line",
        `INSERT INTO ${LINES} (tenant_id, posting_intent_id, ordinal, line_key, currency, account_role, debit_amount)
           SELECT tenant_id, id, 9, 'debit:plug', currency, 'processor_clearing', 1 FROM ${INTENTS}`,
      ],
      [
        "a two-sided line",
        `UPDATE ${LINES} SET credit_amount = 5 WHERE ordinal = 1`,
      ],
      [
        "a negative line",
        `UPDATE ${LINES} SET debit_amount = -5 WHERE ordinal = 1`,
      ],
      [
        "an unbalanced effect",
        `UPDATE ${LINES} SET debit_amount = debit_amount + 1 WHERE ordinal = 1`,
      ],
      [
        "a gap in the ordinals",
        `UPDATE ${LINES} SET ordinal = 7 WHERE ordinal = 1`,
      ],
      [
        "another currency",
        `UPDATE ${LINES} SET currency = 'eur' WHERE ordinal = 1`,
      ],
      [
        "a suspense role",
        `UPDATE ${LINES} SET account_role = 'suspense' WHERE ordinal = 1`,
      ],
      [
        "another restriction than its text",
        `UPDATE ${LINES} SET donor_restriction = 'with_donor_restrictions' WHERE ordinal = 2`,
      ],
      [
        "another digest",
        `UPDATE ${INTENTS} SET effect_sha256 = repeat('a', 64)`,
      ],
    ];

    it.each(planted)("refuses to keep %s", (_, sql) =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org, await split(org));

        for (const table of TABLES) {
          await kit.rows(
            `ALTER TABLE ${table} DISABLE TRIGGER ${table.replace("private.", "")}_no_mutate`,
          );
        }

        await enter(db, org.tenant);
        await db.query(ADMIT, admitArguments({ ...org, gift }));
        await role(db, null);

        const wrong = await attempt(
          db,
          `DO $plant$ BEGIN ${sql}; SET CONSTRAINTS ALL IMMEDIATE; END $plant$`,
          [],
        );

        expect(wrong.ok).toBe(false);
        expect(["23503", "23505", "23514"]).toContain(
          wrong.ok ? "" : wrong.code,
        );
        await expect(
          attempt(db, "SET CONSTRAINTS ALL IMMEDIATE", []),
        ).resolves.toMatchObject({ ok: true });
      }),
    );

    const FAULTY = `
      ALTER FUNCTION private.accounting_gift_content(JSONB, JSONB) RENAME TO accounting_gift_content_true;
      CREATE FUNCTION private.accounting_gift_content(
        p_facts JSONB, p_lines JSONB, OUT intent TEXT, OUT effect TEXT, OUT coverage TEXT)
      LANGUAGE plpgsql SET search_path = '' AS $$
      DECLARE
        v_lines JSONB; v_units JSONB;
      BEGIN
        SELECT c.intent, c.effect, c.coverage, c.effect::JSONB -> 'lines', c.coverage::JSONB -> 'units'
          INTO intent, effect, coverage, v_lines, v_units
          FROM private.accounting_gift_content_true(p_facts, p_lines) AS c;
        /*fault*/
        effect := pg_catalog.jsonb_set(effect::JSONB, '{lines}', v_lines)::TEXT;
        coverage := pg_catalog.jsonb_set(
          pg_catalog.jsonb_set(coverage::JSONB, '{units}', v_units), '{effect_sha256}',
          pg_catalog.to_jsonb(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(effect, 'UTF8')), 'hex')))::TEXT;
      END;
      $$;
      GRANT EXECUTE ON FUNCTION private.accounting_gift_content(JSONB, JSONB) TO tenant_guard;
      GRANT EXECUTE ON FUNCTION private.accounting_gift_content_true(JSONB, JSONB) TO tenant_guard;`;

    const SHORT_SOURCE = `
      ALTER FUNCTION private.accounting_gift_kind(UUID, UUID) RENAME TO accounting_gift_kind_true;
      CREATE FUNCTION private.accounting_gift_kind(
        p_tenant_id UUID, p_posted_gift_id UUID, OUT kind TEXT, OUT revision INTEGER, OUT facts JSONB, OUT lines JSONB)
      LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
        SELECT k.kind, k.revision, k.facts || '{"amount": 9900}', k.lines - 2
          FROM private.accounting_gift_kind_true(p_tenant_id, p_posted_gift_id) AS k
      $$;
      GRANT EXECUTE ON FUNCTION private.accounting_gift_kind(UUID, UUID) TO tenant_guard;`;

    it.each<[string, string]>([
      ["keeps the gift whole", ""],
      [
        "books one cent more on the debit",
        "v_lines := pg_catalog.jsonb_set(v_lines, '{0,amount}', '10001');",
      ],
      [
        "falls short of the gift",
        "v_lines := pg_catalog.jsonb_set(v_lines - 3, '{0,amount}', '9900'); v_units := v_units - 2;",
      ],
      [
        "covers a gift line by the debit",
        "v_lines := pg_catalog.jsonb_set(v_lines - 3, '{0,amount}', '9900'); v_units := pg_catalog.jsonb_set(v_units, '{2,covered_by_ordinal}', '1');",
      ],
      ["leaves a gift line without a unit", "v_units := v_units - 2;"],
      ["takes only a part of the gift from its source", SHORT_SOURCE],
    ])("proves at commit a builder that %s", (_, fault) =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org, await split(org));
        await role(db, null);
        await db.query(
          fault === SHORT_SOURCE ? fault : FAULTY.replace("/*fault*/", fault),
        );
        await enter(db, org.tenant);
        await db.query(ADMIT, admitArguments({ ...org, gift }));
        await role(db, null);
        const done = await attempt(db, "SET CONSTRAINTS ALL IMMEDIATE", []);
        expect(done).toMatchObject(
          fault === ""
            ? { ok: true }
            : {
                ok: false,
                code: "23514",
                message: "accounting_effect_incomplete",
              },
        );
      }),
    );

    it.each([
      { whose: "its own line", index: 0, ok: true },
      { whose: "another line of the gift", index: 1, ok: false },
    ])(
      "proves at commit that a line names a decision about $whose",
      ({ index, ok }) =>
        inTx(db, async () => {
          const org = await kit.books();
          const gift = await kit.gift(org, await split(org));
          await role(db, null);

          const digest =
            "pg_catalog.to_jsonb(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex'))";

          await db.query(
            FAULTY.replace(
              "/*fault*/",
              () => `
              intent := pg_catalog.jsonb_set(intent::JSONB, '{eligibility,lines,0,terms_key}',
                pg_catalog.to_jsonb('line:' || (intent::JSONB #>> '{eligibility,lines,${index},posted_gift_line_id}')))::TEXT;
              effect := pg_catalog.jsonb_set(effect::JSONB, '{intent_sha256}', ${digest})::TEXT;
              coverage := pg_catalog.jsonb_set(coverage::JSONB, '{intent_sha256}', ${digest})::TEXT;`,
            ),
          );
          await enter(db, org.tenant);
          await db.query(ADMIT, admitArguments({ ...org, gift }));
          await role(db, null);
          await expect(
            attempt(db, "SET CONSTRAINTS ALL IMMEDIATE", []),
          ).resolves.toMatchObject(
            ok ? { ok } : { ok, message: "accounting_effect_incomplete" },
          );
        }),
    );

    it("refuses a coverage row whose amount differs from its gift line, although the manifest is silent about it", () =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org, await split(org));
        await role(db, null);
        await db.query(
          FAULTY.replace(
            "/*fault*/",
            `v_units := pg_catalog.jsonb_set(v_units, '{2}', (v_units -> 2) ||
               '{"amount": null, "disposition": null, "covered_by_ordinal": null}');`,
          ),
        );
        await db.query(`
          CREATE FUNCTION private.planted_unit() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
          BEGIN
            IF NEW.amount IS NULL THEN
              NEW.amount := 1; NEW.disposition := 'included'; NEW.covered_by_ordinal := 4;
            END IF;
            RETURN NEW;
          END;
          $$;
          GRANT EXECUTE ON FUNCTION private.planted_unit() TO tenant_guard;
          CREATE TRIGGER planted_unit BEFORE INSERT ON ${UNITS}
            FOR EACH ROW EXECUTE FUNCTION private.planted_unit();`);
        await enter(db, org.tenant);
        await db.query(ADMIT, admitArguments({ ...org, gift }));
        await role(db, null);
        await expect(
          attempt(db, "SET CONSTRAINTS ALL IMMEDIATE", []),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: "accounting_effect_incomplete",
        });
      }));

    it.each([
      ["another total", "'{amount}', '9999'"],
      ["another currency", "'{currency}', '\"eur\"'"],
    ])("refuses a manifest that states %s than the gift", (_, stated) =>
      inTx(db, async () => {
        const org = await kit.books();
        const gift = await kit.gift(org, await split(org));
        await role(db, null);
        await db.query(
          FAULTY.replace(
            "/*fault*/",
            `coverage := pg_catalog.jsonb_set(coverage::JSONB, ${stated})::TEXT;`,
          ),
        );
        await enter(db, org.tenant);
        await db.query(ADMIT, admitArguments({ ...org, gift }));
        await role(db, null);
        await expect(
          attempt(db, "SET CONSTRAINTS ALL IMMEDIATE", []),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: "accounting_effect_incomplete",
        });
      }),
    );

    it("accepts no further line after the effect was proved in the same transaction", () =>
      inTx(db, async () => {
        const org = await kit.books();
        await admit(db, { ...org, gift: await kit.gift(org) });
        await expect(
          attempt(
            db,
            `INSERT INTO ${LINES} (tenant_id, posting_intent_id, ordinal, line_key, currency, account_role, debit_amount)
               SELECT tenant_id, id, 3, 'debit:late', currency, 'processor_clearing', 1 FROM ${INTENTS} WHERE tenant_id='${org.tenant}'`,
            [],
          ),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_posting_intent_closed",
        });
      }));

    const removable = async (
      run: (org: Books, gift: string) => Promise<void>,
    ) => {
      await db.query("BEGIN");
      const org = await kit.books();
      const gift = await kit.gift(org);
      await role(db, null);
      await db.query("COMMIT");
      await run(org, gift);
    };

    it("accepts no line or unit for an intent of an earlier transaction", () =>
      removable(async (org, gift) => {
        await db.query("BEGIN");
        await admit(db, { ...org, gift });
        await db.query("COMMIT");
        await inTx(db, async () => {
          await expect(
            attempt(
              db,
              `INSERT INTO ${LINES} (tenant_id, posting_intent_id, ordinal, line_key, currency, account_role, debit_amount)
                 SELECT tenant_id, id, 9, 'debit:late', currency, 'processor_clearing', 1 FROM ${INTENTS} WHERE posted_gift_id=$1`,
              [gift],
            ),
          ).resolves.toMatchObject({
            ok: false,
            message: "accounting_posting_intent_closed",
          });
        });
      }));

    const twoCallers = async (
      run: (s1: Client, s2: Client) => Promise<void>,
    ) => {
      const s1 = new Client({ connectionString: copy.url });
      const s2 = new Client({ connectionString: copy.url });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        await run(s1, s2);
      } finally {
        await Promise.all([s1.end(), s2.end()]);
      }
    };

    it.each([
      ["two requests", "already_admitted", randomUUID()],
      ["one request sent twice", "exact_replay", null],
    ])("gives %s at the same time one intent", (_, outcome, other) =>
      removable(async (org, gift) => {
        const command = randomUUID();

        const second = admitArguments({
          ...org,
          gift,
          command: other ?? command,
        });

        await twoCallers(async (s1, s2) => {
          await enter(s1, org.tenant);
          await enter(s2, org.tenant);
          const pid = await pidOf(s2);
          await s1.query(ADMIT, admitArguments({ ...org, gift, command }));
          const waiting = launch(s2, ADMIT, second);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await s1.query("COMMIT");
          const answer = await waiting;
          expect(answer.ok && readRow(answer.rows[0]?.r).outcome).toBe(outcome);
          await s2.query("COMMIT");
        });
        await expect(kit.storedFor(org.tenant)).resolves.toMatchObject({
          intents: 1,
        });
      }),
    );

    it.each([
      [
        "source record",
        (org: Books) =>
          `accounting_source:${org.tenant}:${org.entity}:posted_contributions`,
      ],
      ["policy", (org: Books) => `accounting_policy:${org.tenant}`],
    ])(
      "does not admit a gift that was corrected while the step waited for the %s",
      (_, lockedBy) =>
        removable(async (org, gift) => {
          await twoCallers(async (s1, s2) => {
            await s1.query(
              "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
              [lockedBy(org)],
            );
            await enter(s2, org.tenant);
            const pid = await pidOf(s2);
            const waiting = launch(s2, ADMIT, admitArguments({ ...org, gift }));
            await expect(blockedBy(db, pid)).resolves.toBe(true);

            await db.query("BEGIN");
            await kit.directCorrections(org.admin);
            await kit.correct(org.admin, gift, "amount_correction", {
              amountCents: 4000,
            });
            await role(db, null);
            await db.query("COMMIT");
            await s1.query("COMMIT");

            const answer = await waiting;
            expect(answer.ok && readRow(answer.rows[0]?.r)).toStrictEqual({
              outcome: "stale",
              revision: await kit.revision(org.tenant, gift),
            });
            await s2.query("COMMIT");
          });
          await expect(kit.storedFor(org.tenant)).resolves.toStrictEqual(
            NOTHING,
          );
        }),
    );

    it("does not make a refund or another gift wait while an admission is open", () =>
      removable(async (org, gift) => {
        await twoCallers(async (s1, s2) => {
          await enter(s1, org.tenant);
          await s1.query(ADMIT, admitArguments({ ...org, gift }));
          await s2.query("SET LOCAL lock_timeout = '2s'");
          await s2.query(
            `INSERT INTO public.posted_gift_entries
               (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
             SELECT tenant_id,posted_gift_id,id,legal_entity_id,currency,'refund_reversal',-100,'re_open/1'
               FROM public.posted_gift_lines WHERE posted_gift_id=$1`,
            [gift],
          );
          await effectsKit(s2).gift(org);
          await s2.query("COMMIT");
          await s1.query("COMMIT");
        });
        await expect(kit.storedFor(org.tenant)).resolves.toMatchObject({
          intents: 1,
        });
      }));

    it("hangs nothing on a gift table and is named only by the functions of the books", async () => {
      await expect(
        countOf(
          db,
          `SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
            WHERE NOT t.tgisinternal AND p.prosrc ~ 'accounting_'
              AND t.tgrelid::regclass::text !~ 'accounting_'
              AND NOT (t.tgrelid = 'private.bank_ledger_links'::regclass
                       AND p.oid = 'private.guard_bank_ledger_link()'::regprocedure)`,
        ),
      ).resolves.toBe(0);

      const { rows } = await db.query(
        `SELECT n.nspname || '.' || p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE p.prosrc ~ 'accounting_(posting_intent|effect_line|coverage_unit|gift_|books_position|source_evidence)|admit_posted_gift_to_accounting'
          ORDER BY 1`,
      );

      expect(rows.map((row) => readText(readRow(row).name))).toStrictEqual([
        "private.accounting_cost_complete",
        "private.accounting_cost_first",
        "private.accounting_cost_release_complete",
        "private.accounting_costs_open",
        "private.accounting_costs_to_release",
        "private.accounting_dispute_clearing",
        "private.accounting_dispute_complete",
        "private.accounting_dispute_moves",
        "private.accounting_dispute_parts",
        "private.accounting_dispute_standing",
        "private.accounting_dispute_steps_not_booked",
        "private.accounting_dispute_taken",
        "private.accounting_dispute_totals",
        "private.accounting_effect_lines_shown",
        "private.accounting_effect_parts",
        "private.accounting_entry_returns",
        "private.accounting_excess_came_back",
        "private.accounting_gift_admission",
        "private.accounting_gift_changes_not_booked",
        "private.accounting_gift_changes_since",
        "private.accounting_gift_changes_unfinished",
        "private.accounting_gift_content",
        "private.accounting_gift_disputes",
        "private.accounting_gift_kind",
        "private.accounting_gift_parts",
        "private.accounting_gift_standing",
        "private.accounting_gifts_not_released",
        "private.accounting_goods_and_days_hold",
        "private.accounting_history_gifts",
        "private.accounting_mapping_coverage",
        "private.accounting_mapping_waiting",
        "private.accounting_money_after",
        "private.accounting_money_booked",
        "private.accounting_money_by_hand",
        "private.accounting_money_coming_back",
        "private.accounting_money_complete",
        "private.accounting_money_facts_stored",
        "private.accounting_money_kept",
        "private.accounting_money_not_before",
        "private.accounting_money_pairs_stored",
        "private.accounting_money_parts",
        "private.accounting_money_passed_on",
        "private.accounting_money_release_complete",
        "private.accounting_money_returns",
        "private.accounting_money_share_of_core",
        "private.accounting_money_turned_rows",
        "private.accounting_moved_lines",
        "private.accounting_movements_booked_stored",
        "private.accounting_movements_undone",
        "private.accounting_named_problems",
        "private.accounting_named_restriction_known",
        "private.accounting_open_disputes",
        "private.accounting_opening_covers_payouts",
        "private.accounting_opening_dispute_parts",
        "private.accounting_opening_payment_funds",
        "private.accounting_opening_rest",
        "private.accounting_opening_standing",
        "private.accounting_payout_balance",
        "private.accounting_payout_balance_closed",
        "private.accounting_payout_balance_holds",
        "private.accounting_payout_by_hand",
        "private.accounting_payout_candidate",
        "private.accounting_payout_complete",
        "private.accounting_payout_counted_closed",
        "private.accounting_payout_detail",
        "private.accounting_payout_first_step",
        "private.accounting_payout_from_the_opening",
        "private.accounting_payout_goes_by_balance",
        "private.accounting_payout_in_books",
        "private.accounting_payout_members",
        "private.accounting_payout_release_complete",
        "private.accounting_payout_review",
        "private.accounting_payout_rounds_hold",
        "private.accounting_payout_shares",
        "private.accounting_payout_source_closed",
        "private.accounting_payout_turned",
        "private.accounting_payout_undo_problem",
        "private.accounting_payout_undoing",
        "private.accounting_payout_undone",
        "private.accounting_payout_window",
        "private.accounting_payouts_open",
        "private.accounting_placed_gifts",
        "private.accounting_posted_gifts_changed",
        "private.accounting_posted_terms",
        "private.accounting_posting_intent_closed",
        "private.accounting_posting_intent_complete",
        "private.accounting_processor_money",
        "private.accounting_refund_candidate",
        "private.accounting_refund_complete",
        "private.accounting_refund_facts_stored",
        "private.accounting_refund_parts_found",
        "private.accounting_refund_release_complete",
        "private.accounting_refund_turns",
        "private.accounting_release_candidate",
        "private.accounting_release_complete",
        "private.accounting_release_evidence",
        "private.accounting_release_exceeds",
        "private.accounting_release_lines",
        "private.accounting_store_cost",
        "private.accounting_store_money",
        "private.accounting_store_money_release",
        "private.accounting_store_payout",
        "private.accounting_store_refund",
        "private.accounting_store_release",
        "private.accounting_subject_holds",
        "private.accounting_terms_sets",
        "private.accounting_year_entries",
        "private.close_ended_disputes",
        "private.close_gift_changes",
        "private.close_gifts",
        "private.close_payouts",
        "private.close_provider_messages",
        "private.native_book_faults",
        "private.native_book_guards",
        "private.native_books_waiting_for",
        "private.native_charge_entries",
        "private.native_cost_intent_holds",
        "private.native_dispute_intent_holds",
        "private.native_entry_faults",
        "private.native_entry_source",
        "private.native_line_restrictions",
        "private.native_money_intent_holds",
        "private.native_package_disputes",
        "private.native_package_findings",
        "private.native_payout_intent_holds",
        "private.native_refund_intent_holds",
        "tenant_guard.admit_posted_gift_to_accounting",
        "tenant_guard.create_accounting_release",
        "tenant_guard.read_accounting_release",
        "tenant_guard.read_accounting_release_review",
        "tenant_guard.read_money_to_settle",
        "tenant_guard.read_named_entry_choices",
        "tenant_guard.settle_payout",
        "tenant_guard.settle_processor_money",
      ]);
    });
  },
);
