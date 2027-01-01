import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  GET,
  POST,
} from "../../../../packages/api/src/admin/accounting/policy";
import {
  POLICY_ACCOUNT_ROLES,
  POLICY_ANSWERS,
  POLICY_EVENTS,
  POLICY_NOT_COVERED,
  POLICY_SOURCE,
  postingSetupAnswerSchema,
} from "../../../../packages/api/src/admin/accounting/answer";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { feeChoices } from "../issue-1099/fees-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  addEntity,
  callerOf,
  oneEntityTenant,
  grantAllEntities,
} from "./accounting-doorway-harness";
import {
  admissions,
  allDarkBut,
  declare,
  rowCounts,
  seedTodaysRecords,
} from "./accounting-source-readiness-harness";
import type { CommittedFixtures } from "./accounting-source-readiness-harness";
import {
  COMBINATIONS,
  GIFTS,
  NOTHING,
  POLICIES,
  SEPARATE,
  START,
  WITHIN,
  callAccounting,
  confirm,
  confirmWithProof,
  confirmation,
  policyAdmission,
  policyEffects,
  policyParams,
  policyServiceFor,
  policySql,
  read,
  reviewed,
  startedOrg,
  versionsOf,
  withTwoPolicySessions,
} from "./accounting-policy-harness";

const committed: CommittedFixtures = { tenants: [], users: [] };

const OTHER = COMBINATIONS[3];

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const later = (source: string, entry: JsonObject) => ({
  recorded_as: source,
  source_date: "source_effective_date",
  accounting_date: "not_covered_yet",
  ...entry,
});

const RETURNS = {
  refund_returned: later("refund_reinstatement", { undoes: "refund" }),
  dispute_won_after_loss: later("dispute_reinstatement", {
    undoes: "dispute_lost",
  }),
};

const rulesFor = ({
  refunds,
  lost_disputes,
}: {
  refunds: string;
  lost_disputes: string;
}) => {
  const refund = refunds === SEPARATE ? "refund" : "contribution_income";

  const dispute =
    lost_disputes === SEPARATE ? "dispute" : "contribution_income";

  const processor = "processor_clearing";

  const gift = (credit: string) => ({
    recorded_as: "posted_gift",
    source_date: "gift_date_as_giving_decides",
    accounting_date: "source_date",
    debit: processor,
    credit,
  });

  return {
    rules_version: 2,
    source_family: "posted_contributions",
    contract_version: 1,
    choices: { refunds, lost_disputes },
    account_roles: {
      processor_clearing: "asset",
      contribution_income: "revenue",
      conditional_gift_liability: "liability",
      agent_gift_liability: "liability",
      refund: "reduction_of_contributions",
      dispute: "reduction_of_contributions",
    },
    events: {
      gift_posted: gift("contribution_income"),
      conditional_gift: gift("conditional_gift_liability"),
      gift_held_as_agent: gift("agent_gift_liability"),
      refund: later("refund_reversal", { debit: refund, credit: processor }),
      dispute_lost: later("dispute_reversal", {
        debit: dispute,
        credit: "not_covered_yet",
      }),
      ...RETURNS,
    },
    fee_cover: "contribution_income_on_its_own_line_without_donor_restrictions",
    reductions: {
      order: ["liability", "revenue", "promise_receivable"],
      covered: ["revenue"],
    },
    currency: "legal_entity_currency_only",
    kept_apart: [
      ["contribution", "exchange"],
      ["conditional", "unconditional"],
      ["donor_restriction", "internal_designation"],
      ["natural_expense", "functional_expense"],
    ],
    donor_restriction_comes_from: "terms_the_donor_accepted",
    gift_with_undecided_terms: "waits",
    excluded: ["gift_recorded_outside_asym"],
    not_covered_yet: [
      "open_dispute",
      "gift_correction",
      "gift_void",
      "gift_write_off",
      "gift_toward_missionary",
      "gift_in_kind",
      "gift_outside_online_processor",
      "gift_in_other_currency",
      "gift_dated_before_the_books",
      "gift_dated_in_a_closed_period",
      "exchange_payment",
      "processor_fee",
      "dispute_fee",
      "payout",
    ],
    acceptance:
      "Our organization and its accountant decide how our books are kept. We confirm these rules for our gifts. Asym applies the rules and does not certify them.",
  };
};

const refused = (reason: string) => ({ outcome: "refused", reason });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1052: confirmed accounting policy on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let signedIn: Staff | null = null;

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a staff member first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => await callAccounting(db, who, name, args),
      );
    });

    const signIn = (
      who: Staff,
      kind: "finance" | "development" = "finance",
    ) => {
      signedIn = who;
      caller.select(callerOf(who, kind));
    };

    const ROUTE = "https://admin.example.test/api/admin/accounting/policy";

    const get = async (query = "") =>
      await GET(
        new NextRequest(`${ROUTE}${query}`, { headers: caller.headers() }),
      );

    const post = async (body: JsonObject) =>
      await POST(
        new NextRequest(ROUTE, {
          method: "POST",
          headers: {
            ...caller.headers(),
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
        assert.deepEqual((await foreignKeyOrphans(db)).orphans, []);
      } finally {
        await db.end();
      }
    });

    it.each(COMBINATIONS)(
      "stores exactly the rules shown for refunds $refunds and lost disputes $lost_disputes",
      async (choices) => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          const shown = await reviewed(db, org, choices);
          expect(shown.content).toEqual(rulesFor(choices));
          expect(shown.version).toBe(0);

          const { data } = await confirm(db, org, choices);
          expect(data).toMatchObject({
            outcome: "applied",
            tenant_id: org.tenant,
            legal_entity_id: org.entity,
            version: 1,
            content_sha256: shown.digest,
          });

          const [stored, ...more] = await versionsOf(db, org.tenant);
          const row = readRow(stored);
          expect(more).toEqual([]);
          expect(row).toMatchObject({
            legal_entity_id: org.entity,
            source_family: GIFTS,
            version: 1,
            replaces_version: 0,
            contract_version: 1,
            rules_version: 2,
            content_sha256: shown.digest,
            reason: null,
            confirmed_by: org.finance.user,
            confirmed_by_assignment_id: org.finance.assignment,
            effective_from: row.confirmed_at,
          });
          expect(JSON.parse(readText(row.content))).toEqual(rulesFor(choices));
          expect(sha256(readText(row.content))).toBe(shown.digest);
        });
      },
    );

    it("gives the same choices the same digest in every organization, and each combination its own", async () => {
      await inTx(db, async () => {
        const [one, two] = [await startedOrg(db), await startedOrg(db)];
        const digests = new Set<string>();

        for (const { refunds, lost_disputes } of COMBINATIONS) {
          const first = await reviewed(db, one, { refunds, lost_disputes });
          const again = await reviewed(db, two, { lost_disputes, refunds });
          expect(again.digest).toBe(first.digest);
          digests.add(first.digest);
        }

        expect(digests.size).toBe(4);
      });
    });

    it("lets a return name what it undoes and no account, whatever the organization chose", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);

        for (const choices of COMBINATIONS) {
          const { content } = await reviewed(db, org, choices);

          const { refund_returned, dispute_won_after_loss } = readRow(
            content.events,
          );

          expect({ refund_returned, dispute_won_after_loss }).toEqual(RETURNS);
        }
      });
    });

    it("still reads the version in force after the closed list gains a choice", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await confirm(db, org, OTHER);
        const [stored] = await versionsOf(db, org.tenant);
        await role(db, null);
        await db.query(
          `CREATE OR REPLACE FUNCTION private.accounting_policy_choices()
           RETURNS TABLE (source_family TEXT, choice TEXT, answers TEXT[], starting_answer TEXT)
           LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
             VALUES
               ('posted_contributions', 'refunds', ARRAY['${WITHIN}', '${SEPARATE}'], '${WITHIN}'),
               ('posted_contributions', 'lost_disputes', ARRAY['${WITHIN}'], '${WITHIN}'),
               ('posted_contributions', 'third', ARRAY['one', 'two'], 'two')
           $$`,
        );

        expect((await read(db, org)).data).toMatchObject({
          outcome: "found",
          version: 1,
          proposed: {
            content: {
              choices: {
                refunds: SEPARATE,
                lost_disputes: WITHIN,
                third: "two",
              },
            },
          },
          versions: [
            {
              version: 1,
              content: rulesFor(OTHER),
              content_sha256: readRow(stored).content_sha256,
            },
          ],
        });
        await expect(versionsOf(db, org.tenant)).resolves.toEqual([stored]);
      });
    });

    it("shows nothing to confirm when the database proposes rules this release has no words for", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await role(db, null);

        const { source } = readRow(
          (
            await db.query(
              "SELECT pg_get_functiondef('private.accounting_policy_content(text, integer, jsonb)'::regprocedure) AS source",
            )
          ).rows[0],
        );

        const newer = readText(source).replace(
          "'rules_version', CASE",
          "'rules_version', 90 + CASE",
        );

        expect(newer).not.toBe(source);
        await db.query(newer);
        await expect(
          policyServiceFor(db, org.finance).getPostingSetup({}),
        ).resolves.toMatchObject({ outcome: "unavailable" });
        signIn(org.finance);
        expect((await get()).status).toBe(503);
      });
    });

    it("proposes the starting answers first, then the answers in force", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        expect((await read(db, org)).data).toMatchObject({
          outcome: "found",
          version: 0,
          proposed: { content: { choices: START } },
          versions: [],
        });
        await confirm(db, org, OTHER);
        expect((await read(db, org)).data).toMatchObject({
          version: 1,
          proposed: { content: { choices: OTHER } },
          versions: [{ version: 1, reason: null }],
        });
        await expect(policyEffects(db, [org.tenant])).resolves.toEqual({
          policies: 1,
          audits: 1,
        });
      });
    });

    it("keeps the starting answers of the closed list equal to the first proposal", async () => {
      await inTx(db, async () => {
        await role(db, null);

        const rows = readRows(
          (
            await db.query(
              `SELECT source_family, choice, answers, starting_answer FROM private.accounting_policy_choices()
                WHERE source_family = 'posted_contributions' ORDER BY choice COLLATE "C"`,
            )
          ).rows,
        );

        expect(rows).toEqual(
          ["lost_disputes", "refunds"].map((choice) => ({
            source_family: GIFTS,
            choice,
            answers: [WITHIN, SEPARATE],
            starting_answer: WITHIN,
          })),
        );
      });
    });

    it.each<[string, JsonObject, string]>([
      [
        "an unknown family",
        { p_source_family: "bank_rows" },
        "source_family_unknown",
      ],
      ["no family", { p_source_family: null }, "source_family_unknown"],
      [
        "a family without rules",
        { p_source_family: "deposit_groups" },
        "source_family_not_covered",
      ],
      [
        "expenses",
        { p_source_family: "expense_handoffs" },
        "source_family_not_covered",
      ],
      [
        "donor credit",
        { p_source_family: "credit_adjustments" },
        "source_family_not_covered",
      ],
      ["a newer contract", { p_contract_version: 2 }, "contract_unsupported"],
      ["no contract", { p_contract_version: null }, "contract_unsupported"],
      ["choices in a list", { p_choices: [WITHIN] }, "choices_malformed"],
      ["choices as text", { p_choices: WITHIN }, "choices_malformed"],
      [
        "an event name",
        { p_choices: { ...START, gift_posted: WITHIN } },
        "choice_unknown",
      ],
      [
        "a date basis",
        { p_choices: { ...START, accounting_date: "today" } },
        "choice_unknown",
      ],
      [
        "an account role",
        { p_choices: { ...START, account_roles: { refund: "expense" } } },
        "choice_unknown",
      ],
      [
        "a reduction order",
        { p_choices: { ...START, reductions: ["revenue", "liability"] } },
        "choice_unknown",
      ],
      [
        "a contract inside the choices",
        { p_choices: { ...START, contract_version: 1 } },
        "choice_unknown",
      ],
      [
        "one choice left out",
        { p_choices: { refunds: WITHIN } },
        "choice_missing",
      ],
      ["no choice at all", { p_choices: {} }, "choice_missing"],
      [
        "an unknown answer",
        { p_choices: { ...START, refunds: "expense" } },
        "choice_answer_unknown",
      ],
      [
        "an empty answer",
        { p_choices: { ...START, refunds: null } },
        "choice_answer_unknown",
      ],
      [
        "an answer in a list",
        { p_choices: { ...START, refunds: [WITHIN] } },
        "choice_answer_unknown",
      ],
    ])(
      "refuses %s with its own reason and writes nothing",
      async (_what, extra, reason) => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          expect((await confirm(db, org, START, extra)).data).toEqual(
            refused(reason),
          );

          expect(
            (await read(db, org, { p_choices: START, ...extra })).data,
          ).toEqual(refused(reason));

          await expect(policyEffects(db, [org.tenant])).resolves.toEqual(
            NOTHING,
          );
        });
      },
    );

    it("refuses a confirmation with no choices, although a read without them proposes some", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        expect(
          (await confirm(db, org, START, { p_choices: null })).data,
        ).toEqual(refused("choices_malformed"));
        await expect(policyEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("leaves the first version byte for byte as it was when a second is confirmed", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await confirm(db, org, START);
        const [first] = await versionsOf(db, org.tenant);
        const { data } = await confirm(db, org, OTHER);
        expect(data).toMatchObject({ outcome: "applied", version: 2 });

        const [kept, second] = await versionsOf(db, org.tenant);
        expect(kept).toEqual(first);
        expect(second).toMatchObject({
          version: 2,
          replaces_version: 1,
          reason: "Our accountant asked for this.",
        });
        expect((await read(db, org)).data).toMatchObject({
          version: 2,
          versions: [
            { version: 2, content: rulesFor(OTHER) },
            {
              version: 1,
              content: rulesFor(START),
              content_sha256: readRow(first).content_sha256,
            },
          ],
        });
        await role(db, null);

        const { ordered } = readRow(
          (
            await db.query(
              `SELECT bool_and(b.effective_from > a.effective_from) AS ordered
                 FROM ${POLICIES} a JOIN ${POLICIES} b USING (tenant_id, legal_entity_id, source_family)
                WHERE a.tenant_id = $1 AND b.version = a.version + 1`,
              [org.tenant],
            )
          ).rows[0],
        );

        expect(ordered).toBe(true);
      });
    });

    it("records the same answers again as a new version when somebody confirms them again", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await confirm(db, org);
        expect((await confirm(db, org)).data).toMatchObject({
          outcome: "applied",
          version: 2,
        });
        const [one, two] = await versionsOf(db, org.tenant);
        expect(readRow(two).content_sha256).toBe(readRow(one).content_sha256);
      });
    });

    it("asks for a reason when it replaces a version, and for none the first time", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        expect(
          (await confirm(db, org, START, { p_reason: "Because" })).data,
        ).toEqual(refused("reason_not_expected"));
        expect(
          (await confirm(db, org, START, { p_reason: " \t\n " })).data,
        ).toMatchObject({ outcome: "applied" });
        const after = await policyEffects(db, [org.tenant]);

        for (const reason of [null, "", " \t\r\n ", "\f", "\v", " \f\v\n"]) {
          expect(
            (await confirm(db, org, OTHER, { p_reason: reason })).data,
          ).toEqual(refused("reason_missing"));
        }

        expect(
          (await confirm(db, org, OTHER, { p_reason: "é".repeat(501) })).data,
        ).toEqual(refused("reason_too_long"));
        await expect(policyEffects(db, [org.tenant])).resolves.toEqual(after);
        const longest = "é".repeat(500);
        expect(
          (await confirm(db, org, OTHER, { p_reason: `  ${longest}\n` })).data,
        ).toMatchObject({ outcome: "applied" });
        expect((await versionsOf(db, org.tenant))[1]).toMatchObject({
          reason: longest,
        });
      });
    });

    it.each<[string, JsonObject, JsonObject]>([
      [
        "the acceptance is missing",
        { p_accepted: false },
        refused("acceptance_missing"),
      ],
      [
        "the acceptance is empty",
        { p_accepted: null },
        refused("acceptance_missing"),
      ],
      [
        "the version is old",
        { p_expected_version: 7 },
        { outcome: "stale", version: 0 },
      ],
      [
        "the digest is of other rules",
        { p_content_sha256: "0".repeat(64) },
        { outcome: "stale", version: 0 },
      ],
      [
        "the entity is unknown",
        { p_legal_entity_id: randomUUID() },
        { outcome: "not_found" },
      ],
    ])("writes nothing when %s", async (_why, extra, answer) => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        expect((await confirm(db, org, START, extra)).data).toEqual(answer);
        await expect(policyEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("refuses the digest of one combination for another", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const { digest } = await reviewed(db, org, OTHER);
        expect(
          (await confirm(db, org, START, { p_content_sha256: digest })).data,
        ).toEqual({ outcome: "stale", version: 0 });
        await expect(policyEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it.each([
      "p_expected_version",
      "p_content_sha256",
      "p_command_id",
      "p_correlation_id",
    ])("refuses a request without %s", async (name) => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        expect(
          (await confirm(db, org, START, { [name]: null })).error,
        ).toMatchObject({ code: "22023" });
        await expect(policyEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("waits for setup, for a Legal Entity and for an organization with one Legal Entity", async () => {
      await inTx(db, async () => {
        const args = {
          p_choices: START,
          p_source_family: GIFTS,
          p_contract_version: 1,
          p_expected_version: 0,
          p_content_sha256: "0".repeat(64),
          p_accepted: true,
          p_reason: null,
          p_command_id: randomUUID(),
          p_correlation_id: randomUUID(),
        };

        const org = await oneEntityTenant(db);
        const answer = { outcome: "setup_not_started" };

        const full = {
          ...args,
          p_tenant_id: org.tenant,
          p_legal_entity_id: null,
        };

        expect((await read(db, org)).data).toEqual(answer);
        expect(
          (
            await callAccounting(
              db,
              org.finance,
              "confirm_accounting_policy",
              full,
            )
          ).data,
        ).toEqual(answer);

        await addEntity(db, org.tenant);
        const several = { outcome: "multi_entity_not_ready" };
        expect((await read(db, org, { p_legal_entity_id: null })).data).toEqual(
          several,
        );
        expect(
          (
            await callAccounting(
              db,
              org.finance,
              "confirm_accounting_policy",
              full,
            )
          ).data,
        ).toEqual(several);

        await role(db, null);
        const tenant = randomUUID();
        await db.query(
          "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'Empty', $1::uuid::text)",
          [tenant],
        );
        const who = await staff(db, { tenant }, "finance");
        const none = { outcome: "legal_entity_missing" };
        expect(
          (
            await callAccounting(db, who, "confirm_accounting_policy", {
              ...full,
              p_tenant_id: tenant,
            })
          ).data,
        ).toEqual(none);
        await expect(policyEffects(db, [org.tenant, tenant])).resolves.toEqual(
          NOTHING,
        );
      });
    });

    it("still confirms for the entity that started setup after a second is added, and never for the second", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const second = await addEntity(db, org.tenant);
        expect(
          (await confirm(db, org, START, { p_legal_entity_id: second })).data,
        ).toEqual({ outcome: "not_found" });
        await grantAllEntities(db, org.finance);
        expect(
          (await confirm(db, org, START, { p_legal_entity_id: second })).data,
        ).toEqual({ outcome: "multi_entity_not_ready" });
        await expect(policyEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
        expect(
          (await confirm(db, org, START, { p_legal_entity_id: null })).data,
        ).toMatchObject({
          outcome: "applied",
          legal_entity_id: org.entity,
        });
      });
    });

    it("refuses everyone without the right, from another organization or without a fresh proof, with no effect", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const { B } = await seedTwoTenants(db);
        const outsider = await staff(db, B, "finance");
        const denied = { code: "42501" };

        for (const kind of ["development", "member_care"] as const) {
          const who = await staff(db, org, kind);
          expect(
            (await confirm(db, org, START, {}, who)).error,
            kind,
          ).toMatchObject(denied);
          expect((await read(db, org, {}, who)).error, kind).toMatchObject(
            denied,
          );
        }

        expect(
          (await confirm(db, org, START, {}, outsider)).error,
        ).toMatchObject(denied);
        expect(
          (await confirm(db, org, START, { p_tenant_id: B.tenant }, outsider))
            .data,
        ).toEqual({ outcome: "not_found" });

        const args = await confirmation(db, org);

        for (const proof of ["missing", "old"] as const) {
          await expect(
            confirmWithProof(db, org.finance, proof, args),
            proof,
          ).resolves.toMatchObject({
            code: "42501",
            hint: "FRESH_PROOF_REQUIRED",
          });
        }

        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [org.finance.assignment],
        );
        expect(
          (
            await callAccounting(
              db,
              org.finance,
              "confirm_accounting_policy",
              args,
            )
          ).error,
        ).toMatchObject(denied);
        await expect(
          policyEffects(db, [org.tenant, B.tenant]),
        ).resolves.toEqual(NOTHING);
      });
    });

    it("lets a tenant administrator confirm", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const admin = await staff(db, org, "admin");
        expect((await confirm(db, org, START, {}, admin)).data).toMatchObject({
          outcome: "applied",
        });
      });
    });

    it("answers the same request twice with one version, and refuses its id for anything else", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const args = await confirmation(db, org);

        const send = async (extra: JsonObject = {}, who = org.finance) =>
          (
            await callAccounting(db, who, "confirm_accounting_policy", {
              ...args,
              ...extra,
            })
          ).data;

        const first = readRow(await send());
        await confirm(db, org, OTHER);
        const after = await policyEffects(db, [org.tenant]);

        await expect(send({ p_correlation_id: randomUUID() })).resolves.toEqual(
          {
            ...first,
            outcome: "exact_replay",
          },
        );

        for (const extra of [
          { p_choices: OTHER },
          { p_expected_version: 1 },
          { p_content_sha256: "0".repeat(64) },
          { p_reason: "Another" },
          { p_accepted: false },
          { p_contract_version: 2 },
          { p_source_family: "deposit_groups" },
        ]) {
          await expect(send(extra), JSON.stringify(extra)).resolves.toEqual({
            outcome: "semantic_conflict",
          });
        }

        await expect(
          send({}, await staff(db, org, "finance")),
        ).resolves.toEqual({
          outcome: "semantic_conflict",
        });
        await expect(policyEffects(db, [org.tenant])).resolves.toEqual(after);
      });
    });

    it("records who confirmed which rules, with no gift, amount or donor", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const args = await confirmation(db, org);
        await callAccounting(
          db,
          org.finance,
          "confirm_accounting_policy",
          args,
        );
        await role(db, null);

        const audits = readRows(
          (
            await db.query(
              "SELECT user_id, resource_type, resource_id, details FROM public.audit_logs WHERE tenant_id = $1 AND action = 'accounting_policy_confirmed'",
              [org.tenant],
            )
          ).rows,
        );

        expect(audits).toEqual([
          {
            user_id: org.finance.user,
            resource_type: "legal_entity",
            resource_id: org.entity,
            details: {
              assignment_id: org.finance.assignment,
              source_family: GIFTS,
              version: 1,
              content_sha256: args.p_content_sha256,
              command_id: args.p_command_id,
              correlation_id: args.p_correlation_id,
            },
          },
        ]);
      });
    });

    it("changes no gift, readiness or other record", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await seedTodaysRecords(db, org);
        await declare(db, org, "posted_contributions");
        const args = await confirmation(db, org);
        const before = await rowCounts(db);
        await callAccounting(
          db,
          org.finance,
          "confirm_accounting_policy",
          args,
        );
        const after = await rowCounts(db);

        const changed = Object.keys(after).filter(
          (name) => after[name] !== before[name],
        );

        expect(
          changed.filter((name) => !name.includes("staff_session")).toSorted(),
        ).toEqual([POLICIES, "public.audit_logs"]);
        await expect(admissions(db, org)).resolves.toEqual(
          allDarkBut({ posted_contributions: "ready" }),
        );
      });
    });

    it("lets nobody change or remove a version, the owner included", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        await confirm(db, org);
        const before = await versionsOf(db, org.tenant);

        for (const sql of [
          `UPDATE ${POLICIES} SET content = '{}'`,
          `UPDATE ${POLICIES} SET reason = reason`,
          `DELETE FROM ${POLICIES}`,
          `TRUNCATE ${POLICIES} CASCADE`,
        ]) {
          await role(db, null);
          expect((await attempt(db, sql)).code, sql).toBe("23514");
          await role(db, "tenant_guard");
          expect((await attempt(db, sql)).code, sql).toBe("42501");
        }

        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        expect((await attempt(db, `DELETE FROM ${POLICIES}`)).code).toBe(
          "23514",
        );
        await db.query("SET LOCAL session_replication_role = origin");
        await expect(versionsOf(db, org.tenant)).resolves.toEqual(before);

        const { rows } = await db.query(
          `SELECT tgenabled, pg_get_triggerdef(oid) AS definition FROM pg_trigger
            WHERE tgrelid = '${POLICIES}'::regclass
              AND tgname = 'accounting_policy_versions_no_truncate'`,
        );

        expect(rows).toEqual([
          {
            tgenabled: "A",
            definition: `CREATE TRIGGER accounting_policy_versions_no_truncate BEFORE TRUNCATE ON ${POLICIES} FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation()`,
          },
        ]);
      });
    });

    it("closes the table and the helpers to every request role, the service role included", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const args = await confirmation(db, org);

        const closed = [
          `SELECT * FROM ${POLICIES}`,
          `DELETE FROM ${POLICIES}`,
          "SELECT * FROM private.accounting_policy_choices()",
          `SELECT * FROM private.accounting_policy_content('${GIFTS}', 1, '{}')`,
          `SELECT * FROM private.accounting_policy_in_force('${org.tenant}', '${org.entity}', '${GIFTS}')`,
          `SELECT * FROM private.accounting_policy_admission('${org.tenant}', '${org.entity}', '${GIFTS}', 1, 'refund')`,
        ];

        for (const sql of closed) {
          for (const name of ["anon", "service_role"]) {
            await role(db, name);
            expect((await attempt(db, sql)).code, `${name}: ${sql}`).toBe(
              "42501",
            );
          }

          expect((await asCaller(db, org.finance, sql)).code, sql).toBe(
            "42501",
          );
        }

        for (const name of ["anon", "service_role"]) {
          for (const call of [
            "read_accounting_policy",
            "confirm_accounting_policy",
          ] as const) {
            await role(db, name);
            expect(
              (await attempt(db, policySql(call), policyParams(call, args)))
                .code,
              `${name}: ${call}`,
            ).toBe("42501");
          }
        }

        await expect(policyEffects(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("refuses a stored row whose digest, lineage, reason or organization is wrong, even from the owner", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const { B } = await seedTwoTenants(db);
        await role(db, null);

        const insert = async (over: JsonObject = {}) => {
          const row = {
            tenant: org.tenant,
            entity: org.entity,
            family: GIFTS,
            version: 1,
            replaces: 0,
            content: "{}",
            digest: sha256("{}"),
            reason: null,
            ...over,
          };

          const answer = await attempt(
            db,
            `INSERT INTO ${POLICIES} (tenant_id, legal_entity_id, source_family, version, replaces_version,
               contract_version, rules_version, content, content_sha256, reason, effective_from, confirmed_at,
               confirmed_by, confirmed_by_assignment_id, command_id)
             VALUES ($1,$2,$3,$4,$5,1,1,$6,$7,$8,now(),now(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid())`,
            Object.values(row),
          );

          return answer.ok ? "stored" : answer.constraint;
        };

        await expect(insert({ digest: "0".repeat(64) })).resolves.toBe(
          "accounting_policy_versions_digest_check",
        );
        await expect(insert({ version: 2, reason: "x" })).resolves.toBe(
          "accounting_policy_versions_lineage_check",
        );
        await expect(insert({ reason: "x" })).resolves.toBe(
          "accounting_policy_versions_reason_check",
        );
        await expect(insert({ version: 2, replaces: 1 })).resolves.toBe(
          "accounting_policy_versions_reason_check",
        );
        await expect(insert({ family: "deposit_groups" })).resolves.toBe(
          "accounting_policy_versions_family_check",
        );
        await expect(insert({ tenant: B.tenant })).resolves.toBe(
          "accounting_policy_versions_root_fk",
        );
        await expect(insert()).resolves.toBe("stored");
      });
    });

    it("answers the caller that admits gifts with the version in force now, and says why otherwise", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const other = await startedOrg(db);
        const none = { version: null, digest: null, content: null };
        await expect(policyAdmission(db, org)).resolves.toEqual({
          status: "not_confirmed",
          ...none,
        });
        await confirm(db, org, START);
        await confirm(db, org, OTHER);
        const { digest } = await reviewed(db, org, OTHER);

        await expect(policyAdmission(db, org)).resolves.toEqual({
          status: "confirmed",
          version: 2,
          digest,
          content: rulesFor(OTHER),
        });

        for (const [given, status] of [
          [{ event: "refund" }, "event_date_not_covered"],
          [{ event: "refund_returned" }, "event_date_not_covered"],
          [{ event: "dispute_lost" }, "event_date_not_covered"],
          [{ event: "dispute_won_after_loss" }, "event_date_not_covered"],
          [{ event: "gift_dated_before_the_books" }, "event_not_covered"],
          [{ event: "gift_dated_in_a_closed_period" }, "event_not_covered"],
          [{ event: "open_dispute" }, "event_not_covered"],
          [{ event: "gift_correction" }, "event_not_covered"],
          [{ event: "gift_toward_missionary" }, "event_not_covered"],
          [{ event: "gift_outside_online_processor" }, "event_not_covered"],
          [{ event: "gift_recorded_outside_asym" }, "event_excluded"],
          [{ event: "posted_gift" }, "event_unknown"],
          [{ event: null }, "event_unknown"],
          [{ family: "deposit_groups" }, "source_family_not_covered"],
          [{ family: "bank_rows" }, "source_family_unknown"],
          [{ family: null }, "source_family_unknown"],
          [{ contract: 2 }, "contract_unsupported"],
          [{ contract: null }, "contract_unsupported"],
        ] as const) {
          await expect(
            policyAdmission(db, org, given),
            JSON.stringify(given),
          ).resolves.toEqual({ status, ...none });
        }

        await expect(policyAdmission(db, other)).resolves.toEqual({
          status: "not_confirmed",
          ...none,
        });
      });
    });

    it("keeps the page's lists equal to the list the database confirms from", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const content = readRow((await reviewed(db, org)).content);
        expect(POLICY_SOURCE).toBe(content.source_family);
        await role(db, null);

        const native = await db.query(
          "SELECT c.content::jsonb AS content FROM private.accounting_policy_content($1, 1, $2::jsonb) AS c",
          [
            POLICY_SOURCE,
            JSON.stringify(
              feeChoices({
                fund_id: randomUUID(),
                expense_function: "management",
                activity_region: "united_states",
              }),
            ),
          ],
        );

        const everything = readRow(readRow(native.rows[0]).content);
        expect(Object.keys(readRow(everything.events)).toSorted()).toEqual(
          POLICY_EVENTS.toSorted(),
        );
        expect(
          Object.keys(readRow(everything.account_roles)).toSorted(),
        ).toEqual(POLICY_ACCOUNT_ROLES.toSorted());
        const events = new Set<string>(POLICY_EVENTS);
        expect(content.not_covered_yet).toEqual(
          POLICY_NOT_COVERED.filter((event) => !events.has(event)),
        );
        await role(db, null);

        const { rows } = await db.query(
          "SELECT DISTINCT answers FROM private.accounting_policy_choices() WHERE source_family = $1",
          [POLICY_SOURCE],
        );

        expect(rows).toEqual([{ answers: [...POLICY_ANSWERS] }]);
      });
    });

    it("reads and confirms through the route and the service alike", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const service = policyServiceFor(db, org.finance);
        signIn(org.finance);
        const choices = { refunds: SEPARATE, lostDisputes: WITHIN } as const;

        const response = await get(
          `?legalEntityId=${org.entity}&refunds=${SEPARATE}&lostDisputes=${WITHIN}`,
        );

        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toContain("no-store");
        const answer = postingSetupAnswerSchema.parse(await response.json());

        if (answer.state !== "found") {
          throw new Error("Expected the rules");
        }

        await expect(service.getPostingSetup({ ...choices })).resolves.toEqual({
          outcome: "found",
          setup: answer.setup,
        });
        expect(answer.setup).toMatchObject({
          version: 0,
          versions: [],
          proposed: { choices },
        });
        expect(answer.setup.proposed.events[1]).toEqual({
          event: "conditional_gift",
          entry: {
            debit: "processor_clearing",
            credit: "conditional_gift_liability",
          },
        });
        expect(answer.setup.proposed.events[3]).toEqual({
          event: "refund",
          entry: { debit: "refund", credit: "processor_clearing" },
        });
        expect(answer.setup.proposed.events[4]).toEqual({
          event: "refund_returned",
          entry: { undoes: "refund" },
        });

        const command = {
          choices,
          expectedVersion: 0,
          contentSha256: answer.setup.proposed.contentSha256,
          accepted: true,
          reason: null,
          commandId: randomUUID(),
        };

        const missing = await post({ ...command, accepted: false });
        expect(missing.status).toBe(422);
        await expect(missing.json()).resolves.toMatchObject({
          code: "acceptance_missing",
        });
        await expect(
          service.confirmPolicy({ ...command, accepted: false }),
        ).resolves.toEqual({
          outcome: "invalid",
          reason: "acceptance_missing",
        });
        const applied = await post(command);
        expect(applied.status).toBe(200);
        await expect(applied.json()).resolves.toMatchObject({
          outcome: "applied",
          version: 1,
          legalEntityId: org.entity,
        });
        await expect(service.confirmPolicy(command)).resolves.toMatchObject({
          outcome: "exact_replay",
          version: 1,
        });
        const stale = await post({ ...command, commandId: randomUUID() });
        expect(stale.status).toBe(409);
        await expect(stale.json()).resolves.toMatchObject({
          code: "stale",
          currentVersion: 1,
        });
        const used = await post({ ...command, reason: "Other" });
        expect(used.status).toBe(409);
        await expect(used.json()).resolves.toMatchObject({
          code: "semantic_conflict",
        });
        const found = await service.getPostingSetup({});
        expect(found).toMatchObject({
          setup: {
            version: 1,
            versions: [{ version: 1, choices, reason: null }],
          },
        });
        await expect(policyEffects(db, [org.tenant])).resolves.toEqual({
          policies: 1,
          audits: 1,
        });
      });
    });

    it("answers a malformed request, a foreign entity and an unknown field without writing", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        const other = await startedOrg(db);
        const service = policyServiceFor(db, org.finance);
        const { digest } = await reviewed(db, org);

        const command = {
          choices: { refunds: WITHIN, lostDisputes: WITHIN },
          expectedVersion: 0,
          contentSha256: digest,
          accepted: true,
          reason: null,
          commandId: randomUUID(),
        };

        for (const bad of [
          { choices: { refunds: "expense", lostDisputes: WITHIN } },
          { choices: { ...command.choices, giftPosted: WITHIN } },
          { expectedVersion: -1 },
          { contentSha256: "short" },
          { accepted: "yes" },
          { commandId: "1" },
        ]) {
          await expect(
            service.confirmPolicy({ ...command, ...bad }),
            JSON.stringify(bad),
          ).resolves.toEqual({ outcome: "invalid" });
        }

        for (const extra of [
          { legalEntityId: other.entity },
          { legalEntityId: randomUUID() },
          { tenantId: other.tenant },
          { destination: "quickbooks" },
        ]) {
          await expect(
            service.confirmPolicy({ ...command, ...extra }),
            JSON.stringify(extra),
          ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });
        }

        signIn(org.finance);
        expect((await get(`?refunds=${WITHIN}`)).status).toBe(400);
        expect((await get(`?legalEntityId=${other.entity}`)).status).toBe(404);
        expect((await get("?sourceFamily=deposit_groups")).status).toBe(404);
        await expect(
          policyEffects(db, [org.tenant, other.tenant]),
        ).resolves.toEqual(NOTHING);
      });
    });

    it("says at the route that setup has not started", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        signIn(org.finance);
        await expect((await get()).json()).resolves.toEqual({
          state: "blocked",
          reason: "setup_not_started",
        });

        const command = {
          choices: { refunds: WITHIN, lostDisputes: WITHIN },
          expectedVersion: 0,
          contentSha256: "0".repeat(64),
          accepted: true,
          reason: null,
          commandId: randomUUID(),
        };

        await expect(
          policyServiceFor(db, org.finance).confirmPolicy(command),
        ).resolves.toEqual({ outcome: "blocked", reason: "setup_not_started" });
        const answer = await post(command);
        expect(answer.status).toBe(409);
        await expect(answer.json()).resolves.toMatchObject({
          code: "setup_not_started",
          error: "Start accounting setup before you confirm these rules.",
        });
      });
    });

    it("stops staff without the right at the route, before any database call", async () => {
      await inTx(db, async () => {
        const org = await startedOrg(db);
        signIn(await staff(db, org, "development"), "development");
        const sessions = scopedClient.mock.calls.length;
        expect((await get()).status).toBe(403);
        expect((await post({})).status).toBe(403);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });

    it("lets one of two people who confirm at once through", async () => {
      await withTwoPolicySessions(
        db,
        committed,
        async ({ org, s1, s2, pid }) => {
          const one = await confirmation(s1, org, START);
          const two = await confirmation(s2, org, OTHER);
          expect(
            (
              await callAccounting(
                s1,
                org.finance,
                "confirm_accounting_policy",
                one,
              )
            ).data,
          ).toMatchObject({ outcome: "applied" });

          const waiting = callAccounting(
            s2,
            org.finance,
            "confirm_accounting_policy",
            two,
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual({
            outcome: "stale",
            version: 1,
          });
          await s2.query("COMMIT");
          await expect(policyEffects(db, [org.tenant])).resolves.toEqual({
            policies: 1,
            audits: 1,
          });
        },
      );
    });

    it("keeps the version a caller admitted until that caller finishes", async () => {
      await withTwoPolicySessions(
        db,
        committed,
        async ({ org, s1, s2, pid }) => {
          await confirm(s1, org, START);
          await s1.query("COMMIT");
          await s1.query("BEGIN");
          await expect(policyAdmission(s1, org)).resolves.toMatchObject({
            status: "confirmed",
            version: 1,
          });
          const waiting = confirm(s2, org, OTHER);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await expect(policyAdmission(s1, org)).resolves.toMatchObject({
            version: 1,
          });
          await launch(s1, "COMMIT");
          expect((await waiting).data).toMatchObject({
            outcome: "applied",
            version: 2,
          });
          await s2.query("COMMIT");
        },
      );
    });

    it("makes a caller wait for a confirmation in progress and then use it", async () => {
      await withTwoPolicySessions(
        db,
        committed,
        async ({ org, s1, s2, pid }) => {
          await confirm(s1, org, START);
          const waiting = policyAdmission(s2, org);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject({
            status: "confirmed",
            version: 1,
          });
          await s2.query("COMMIT");
        },
      );
    });

    it.each([
      [
        "the assignment is revoked",
        "UPDATE authz.memberships SET is_active = false WHERE tenant_id = $1",
      ],
      [
        "the person moves to a role without the right",
        "UPDATE authz.memberships SET staff_role = 'development' WHERE tenant_id = $1",
      ],
      [
        "the organization is suspended",
        "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
      ],
    ])(
      "refuses a confirmation that was waiting while %s, with no effect",
      async (_change, sql) => {
        await withTwoPolicySessions(
          db,
          committed,
          async ({ org, s1, s2, pid }) => {
            const args = await confirmation(s2, org);
            await s1.query(sql, [org.tenant]);

            const waiting = callAccounting(
              s2,
              org.finance,
              "confirm_accounting_policy",
              args,
            );

            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s1, "COMMIT");
            expect((await waiting).error).toMatchObject({ code: "42501" });
            await s2.query("COMMIT");
            await expect(policyEffects(db, [org.tenant])).resolves.toEqual(
              NOTHING,
            );
          },
        );
      },
    );

    it.each(["REPEATABLE READ", "SERIALIZABLE"])(
      "refuses to run in %s, where it could miss a version",
      async (level) => {
        const session = new Client({ connectionString: ADMIN_URL });
        await session.connect();

        try {
          await session.query(`BEGIN ISOLATION LEVEL ${level}`);
          const org = await oneEntityTenant(session);

          const answer = await callAccounting(
            session,
            org.finance,
            "confirm_accounting_policy",
            {
              p_tenant_id: org.tenant,
              p_legal_entity_id: org.entity,
              p_source_family: GIFTS,
              p_contract_version: 1,
              p_choices: START,
              p_expected_version: 0,
              p_content_sha256: "0".repeat(64),
              p_accepted: true,
              p_reason: null,
              p_command_id: randomUUID(),
              p_correlation_id: randomUUID(),
            },
          );

          expect(answer.error).toMatchObject({ code: "25001" });
          await session.query("ROLLBACK");
          await session.query(`BEGIN ISOLATION LEVEL ${level}`);
          await session.query("SET LOCAL ROLE tenant_guard");
          await expect(
            session.query(
              "SELECT private.accounting_policy_admission(gen_random_uuid(), gen_random_uuid(), 'posted_contributions', 1, 'refund')",
            ),
          ).rejects.toMatchObject({ code: "25001" });
          await session.query("ROLLBACK");
        } finally {
          await session.end();
        }
      },
    );
  },
);
