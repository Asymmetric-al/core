import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { giftIn, keptBooks } from "../issue-1041/accounting-release-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  posted,
  readEntry,
  reversing,
  spending,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import {
  RESTRICTED,
  decide,
  readTerms,
  termsKit,
  termsOf,
} from "./donor-terms-harness";
import {
  NO_WORDS_TO_A_FUND,
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
  missionBooks,
} from "./missionary-gifts-harness";
import { rowsIn } from "./openings-harness";
import { postedFor, released } from "./posted-gifts-harness";
import {
  RESTRICTION_CALLS,
  callRestrictions,
  contentOf,
  dueIn,
  heldIn,
  linesOf,
  mayOnlyLook,
  readEvidence,
  readRestrictions,
  refusalsOf,
  releaseOf,
  releasedFrom,
  review,
} from "./restrictions-harness";

const WITH = {
  p_donor_restriction: RESTRICTED.donor_restriction,
  p_support_condition: RESTRICTED.support_condition,
  p_held_as: RESTRICTED.held_as,
};

const DENIED = { code: "42501" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the restrictions that gifts bring, from the donor's words to their release",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const spend = async (org: Books, fund: string, cents: number) =>
      await posted(db, org, {
        entry_date: month(0),
        entry_kind: "ordinary",
        reason: "A well.",
        reference: null,
        correction: null,
        corrects_entry_id: null,
        lines: spending(
          {
            bank: await accountFor(db, org, "bank"),
            expense: await accountFor(db, org, "expense"),
          },
          fund,
          cents,
        ),
      });

    const entryFor = async (gift: string) =>
      String((await postedFor(db, gift))[0]?.id);

    it("carries the frozen terms of the gift onto the entry, and releases them for an expense", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const fund = { fund: org.fund, key: NO_WORDS_TO_A_FUND };

        const gift = await giftIn(db, org, -1, [
          { amount: 5050, fund: org.fund },
        ]);

        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, {
          ...WITH,
          p_ends_by: "purpose",
        });
        await released(db, org);
        const entry = await entryFor(gift);
        await expect(linesOf(db, entry)).resolves.toMatchObject([
          { account_role: "processor_clearing", restriction_key: null },
          {
            account_role: "contribution_income",
            restriction_key: NO_WORDS_TO_A_FUND,
            evidence_on: null,
          },
        ]);
        const content = await contentOf(db, entry);
        expect(content.format).toBe("native_entry.v5");
        await expect(heldIn(db, org, fund)).resolves.toMatchObject({
          held: 5050,
          ends_by: "purpose",
          version: 1,
          first_on: String((await postedFor(db, gift))[0]?.date),
        });

        const cost = await spend(org, org.fund, 2050);
        await expect(dueIn(db, org, org.fund)).resolves.toStrictEqual([
          { key: fund.key, entry: cost, cents: 2050, since: month(0) },
        ]);
        await releasedFrom(db, org, fund, [{ entry: cost, cents: 2050 }]);
        await expect(heldIn(db, org, fund)).resolves.toMatchObject({
          held: 3000,
        });
      }));

    it("keeps gifts toward missionaries apart, and names no missionary and no donor", () =>
      inTx(db, async () => {
        const { org, program, ada } = await missionBooks(db);
        await giftIn(db, org, -1, [
          { amount: 5050, missionary: ada },
          { amount: 1050, fund: program },
        ]);
        await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, {
          ...WITH,
          p_ends_by: "purpose",
        });
        await decided(db, org, program, NO_WORDS_TO_A_FUND, {
          ...WITH,
          p_ends_by: "never",
        });
        await released(db, org);
        const cost = await spend(org, program, 9000);
        const answer = await readRestrictions(db, org);
        expect(
          rowsIn(answer.restrictions).map((one) => [
            one.restriction_key,
            one.held,
            one.due_amount,
          ]),
        ).toStrictEqual([
          [NO_WORDS_TO_MISSIONARIES, 5050, 5050],
          [NO_WORDS_TO_A_FUND, 1050, 0],
        ]);
        const { data } = await readTerms(db, org);
        const evidence = await readEvidence(db, org, program);

        for (const text of [
          JSON.stringify(answer),
          JSON.stringify(evidence),
          JSON.stringify(data),
        ]) {
          expect(text).not.toContain(ada);
          expect(text).not.toContain("Ada");
          expect(text).not.toContain("donor_id");
        }

        expect(rowsIn(evidence.lines)).toMatchObject([{ entry_id: cost }]);
      }));

    it("shows a Fund that became a missionary's without its name, and no reason written about it", () =>
      inTx(db, async () => {
        const { org, ada } = await missionBooks(db);
        const own = await addFund(db, org, "Ada Field support");
        await giftIn(db, org, -1, [{ amount: 5050, fund: own }]);
        await decided(db, org, own, NO_WORDS_TO_A_FUND, {
          ...WITH,
          p_ends_by: "purpose",
        });
        await released(db, org);
        await expect(
          heldIn(db, org, { fund: own, key: NO_WORDS_TO_A_FUND }),
        ).resolves.toMatchObject({ fund_name: "Ada Field support" });
        const cost = await spend(org, own, 2525);
        const reason = "Ada paid this herself.";
        await review(db, org, {
          p_finding: "other_source",
          p_evidence_entry_id: cost,
          p_evidence_ordinal: 1,
          p_reason: reason,
        });

        const whyShown = async () =>
          rowsIn((await readRestrictions(db, org)).set_aside).map((one) => [
            one.entry_id,
            one.reason,
          ]);

        await expect(whyShown()).resolves.toStrictEqual([[cost, reason]]);
        await termsKit(db).giveToWorker(own, ada);
        await expect(whyShown()).resolves.toStrictEqual([[cost, null]]);
        await expect(
          heldIn(db, org, { fund: own, key: NO_WORDS_TO_A_FUND }),
        ).resolves.toMatchObject({ fund_name: null, held: 5050 });
        const entry = await readEntry(db, org, cost);
        expect(rowsIn(entry.lines)).toMatchObject([
          { fund_id: own, fund_name: null },
          { fund_id: own, fund_name: null },
        ]);
        expect(rowsIn(entry.funds)).toMatchObject([
          { fund_id: own, fund_name: null },
        ]);
        expect(JSON.stringify(entry)).not.toContain("Ada");
      }));

    it("counts nothing to release from a missionary's Fund, and says that its release can't be reversed", () =>
      inTx(db, async () => {
        const { org, ada } = await missionBooks(db);
        const own = await addFund(db, org, "Ada Field support");
        await giftIn(db, org, -1, [{ amount: 5050, fund: own }]);
        await decided(db, org, own, NO_WORDS_TO_A_FUND, {
          ...WITH,
          p_ends_by: "purpose",
        });
        await released(db, org);
        const of = { fund: own, key: NO_WORDS_TO_A_FUND };
        const paid = await spend(org, own, 2000);
        await releasedFrom(db, org, of, [{ entry: paid, cents: 2000 }]);
        await posted(db, org, reversing(paid, { entry_date: month(0) }));
        const cost = await spend(org, own, 1000);

        await expect(readRestrictions(db, org)).resolves.toMatchObject({
          due_count: 1,
          due_amount: 1000,
          beyond_evidence: [{ entry_id: paid, in_missionary_fund: false }],
        });
        await termsKit(db).giveToWorker(own, ada);
        await expect(readRestrictions(db, org)).resolves.toMatchObject({
          due_count: 0,
          due_amount: 0,
          restrictions: [{ due_amount: 1000, due: [{ entry_id: cost }] }],
          beyond_evidence: [
            { entry_id: paid, fund_name: null, in_missionary_fund: true },
          ],
        });
      }));

    it("records how a restriction ends with the decision, and only what makes sense", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const terms = { fund: org.fund, key: NO_WORDS_TO_A_FUND };
        await giftIn(db, org, -1, [{ amount: 5050, fund: org.fund }]);

        for (const extra of [
          { p_ends_by: "purpose" },
          { ...WITH, p_ends_by: "soon" },
          { ...WITH, p_ends_by: "date" },
          { ...WITH, p_ends_by: "purpose", p_ends_on: "2030-12-31" },
          { ...WITH, p_ends_on: "2030-12-31" },
          { ...WITH, p_ends_by: "date", p_ends_on: "1899-12-31" },
        ]) {
          expect(
            (await decide(db, org, terms, extra)).error,
            JSON.stringify(extra),
          ).toMatchObject({
            code: "22023",
            message: "accounting_donor_terms_invalid",
          });
        }

        const command = randomUUID();

        const first: JsonObject = {
          ...WITH,
          p_ends_by: "purpose_and_date",
          p_ends_on: "2030-12-31",
          p_command_id: command,
        };

        await expect(decide(db, org, terms, first)).resolves.toMatchObject({
          data: { outcome: "applied", version: 1 },
        });
        await expect(decide(db, org, terms, first)).resolves.toMatchObject({
          data: { outcome: "exact_replay" },
        });

        for (const extra of [
          { p_ends_on: "2030-12-30" },
          { p_ends_by: "purpose", p_ends_on: null },
        ]) {
          await expect(
            decide(db, org, terms, { ...first, ...extra }),
          ).resolves.toMatchObject({ data: { outcome: "semantic_conflict" } });
        }

        await expect(
          decide(db, org, terms, {
            ...first,
            p_expected_version: 1,
            p_command_id: randomUUID(),
          }),
        ).resolves.toMatchObject({ data: { reason: "nothing_changed" } });
        await expect(
          decide(db, org, terms, {
            ...WITH,
            p_ends_by: "never",
            p_expected_version: 1,
          }),
        ).resolves.toMatchObject({ data: { outcome: "applied", version: 2 } });

        const [set] = (await termsOf(db, org)).sets;
        expect(
          set?.decisions.map((one) => [one.version, one.ends_by, one.ends_on]),
        ).toStrictEqual([
          [2, "never", null],
          [1, "purpose_and_date", "2030-12-31"],
        ]);
      }));

    async function releasableBooks() {
      const org = await keptBooks(db);
      await giftIn(db, org, -1, [{ amount: 5050, fund: org.fund }]);
      await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, {
        ...WITH,
        p_ends_by: "purpose",
      });
      await released(db, org);
      const cost = await spend(org, org.fund, 2050);
      const scope = { p_tenant_id: org.tenant, p_legal_entity_id: org.entity };

      const release = releaseOf({ fund: org.fund, key: NO_WORDS_TO_A_FUND }, [
        { entry: cost, cents: 1050 },
      ]);

      const commands: Record<(typeof RESTRICTION_CALLS)[number], JsonObject> = {
        read_accounting_restrictions: {
          ...scope,
          p_fund_id: null,
          p_skip: 0,
          p_set_aside_skip: 0,
        },
        read_restriction_evidence: {
          ...scope,
          p_fund_id: org.fund,
          p_after_entry_id: null,
          p_after_ordinal: null,
        },
        preview_restriction_release: { ...scope, p_release: release },
        post_restriction_release: {
          ...scope,
          p_release: release,
          p_preview_sha256: "0".repeat(64),
          p_command_id: randomUUID(),
          p_correlation_id: randomUUID(),
        },
        review_restriction_evidence: {
          ...scope,
          p_finding: "other_source",
          p_fund_id: null,
          p_restriction_key: null,
          p_evidence_entry_id: cost,
          p_evidence_ordinal: 1,
          p_reason: "Paid from the government grant.",
          p_command_id: randomUUID(),
          p_correlation_id: randomUUID(),
        },
      };

      return { org, cost, scope, commands };
    }

    it("lets a person who may only view the books read, and neither check, release nor set aside", () =>
      inTx(db, async () => {
        const { org, commands } = await releasableBooks();
        await mayOnlyLook(db);

        const refused = [];

        for (const call of RESTRICTION_CALLS) {
          const answer = await callRestrictions(
            db,
            org.finance,
            call,
            commands[call],
          );

          if (answer.error?.code === DENIED.code) {
            refused.push(call);
          }
        }

        expect(refused).toStrictEqual([
          "preview_restriction_release",
          "post_restriction_release",
          "review_restriction_evidence",
        ]);
        await role(db, null);
      }));

    it("refuses everyone without the right, and everything of another organization or legal entity", () =>
      inTx(db, async () => {
        const { org, cost, scope, commands } = await releasableBooks();
        const others = await keptBooks(db);

        for (const call of RESTRICTION_CALLS) {
          expect(
            (await callRestrictions(db, others.finance, call, commands[call]))
              .error,
            call,
          ).toMatchObject(DENIED);
        }

        for (const kind of ["development", "member_care"] as const) {
          const who = await staff(db, org, kind);
          await grantAllEntities(db, who);

          for (const call of RESTRICTION_CALLS) {
            expect(
              (await callRestrictions(db, who, call, commands[call])).error,
              `${kind} ${call}`,
            ).toMatchObject(DENIED);
          }
        }

        const own = { ...scope, p_tenant_id: others.tenant };

        for (const [call, extra, expected] of [
          [
            "read_accounting_restrictions",
            { p_legal_entity_id: org.entity },
            { outcome: "not_found" },
          ],
          [
            "read_restriction_evidence",
            { p_legal_entity_id: others.entity },
            { outcome: "refused", reason: "fund_unknown" },
          ],
          [
            "read_accounting_restrictions",
            { p_legal_entity_id: others.entity, p_fund_id: org.fund },
            {
              outcome: "found",
              restrictions: [],
              set_aside: [],
              beyond_evidence: [],
            },
          ],
        ] as const) {
          const { data } = await callRestrictions(db, others.finance, call, {
            ...commands[call],
            ...own,
            ...extra,
          });

          expect(readRow(data)).toMatchObject(expected);
        }

        await giftIn(db, others, -1, [{ amount: 5050, fund: others.fund }]);
        await decided(db, others, others.fund, NO_WORDS_TO_A_FUND, {
          ...WITH,
          p_ends_by: "purpose",
        });
        await released(db, others);
        await expect(
          refusalsOf(
            db,
            others,
            releaseOf({ fund: others.fund, key: NO_WORDS_TO_A_FUND }, [
              { entry: cost, cents: 1050 },
            ]),
          ),
        ).resolves.toStrictEqual([{ reason: "evidence_unknown", line: 1 }]);
        await role(db, null);
      }));

    it("releases nothing until Finance decides how the restriction ends, also once its gifts are in the books", () =>
      inTx(db, async () => {
        const org = await keptBooks(db);
        const terms = { fund: org.fund, key: NO_WORDS_TO_A_FUND };
        await giftIn(db, org, -1, [{ amount: 5050, fund: org.fund }]);
        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, WITH);
        await released(db, org);
        const cost = await spend(org, org.fund, 5050);
        await expect(
          refusalsOf(db, org, releaseOf(terms, [{ entry: cost, cents: 5050 }])),
        ).resolves.toStrictEqual([{ reason: "end_not_decided" }]);
        await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, {
          ...WITH,
          p_ends_by: "purpose",
          p_expected_version: 1,
        });
        await expect(
          refusalsOf(db, org, releaseOf(terms, [{ entry: cost, cents: 5050 }])),
        ).resolves.toStrictEqual([]);
      }));

    it("still lets Finance decide it after every missionary moved to another Fund", () =>
      inTx(db, async () => {
        const { org, program, ada, ben } = await missionBooks(db);
        await giftIn(db, org, -1, [{ amount: 5050, missionary: ada }]);
        await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, WITH);
        await released(db, org);
        const next = await addFund(db, org, "Field work in Africa");
        await assigned(db, org, { [ada]: next, [ben]: next });
        await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, {
          ...WITH,
          p_ends_by: "purpose",
          p_expected_version: 1,
        });
        await expect(
          heldIn(db, org, { fund: program, key: NO_WORDS_TO_MISSIONARIES }),
        ).resolves.toMatchObject({ held: 5050, ends_by: "purpose" });
      }));
  },
);
