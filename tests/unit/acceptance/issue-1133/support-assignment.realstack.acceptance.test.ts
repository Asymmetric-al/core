import {
  filesFrom as booksFilesFrom,
  NAMES_MIGRATIONS,
} from "../issue-3702/books-files";
import { filesFrom, newestFirst } from "./field-files";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { migration } from "../issue-2675/harness";
import {
  GET,
  POST,
} from "../../../../packages/api/src/field-accounts/support-assignments";
import {
  supportAssignmentCreatedSchema,
  supportAssignmentsAnswerSchema,
} from "../../../../packages/api/src/field-accounts/answer";
import { scopedClient } from "../../packages/api/admin/staff-clients";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { caller as signedUp } from "../issue-2681/eve-human-commands-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRowId } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  fieldAccountsFor,
  storedRows,
} from "./field-accounts-harness";
import type { FieldAccountCaller } from "./field-accounts-harness";
import {
  NAME,
  TABLES,
  auditsOf,
  catalogOf,
  creation,
  creationArguments,
  effectsOf,
  withTwoSessions,
} from "./support-assignment-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const NOTHING = { assignments: 0, accounts: 0, currencies: 0, audits: 0 };

const ONE = { assignments: 1, accounts: 1, currencies: 1, audits: 2 };

const LABEL_TAKEN = { outcome: "semantic_conflict", reason: "label_taken" };

const COMMAND_REUSED = {
  outcome: "semantic_conflict",
  reason: "command_reused",
};

const ANY_ID: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/u);

const ANY_TIME: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u);

const MIGRATIONS = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations",
);

const MIGRATION = "20270357270000_al1136_support_assignments.sql";

const NEXT_MIGRATION = "20270357296000_al2145_resource_library.sql";

const LATER_MIGRATIONS = [
  ...newestFirst(
    booksFilesFrom("20270357366772_al3702_dispute_above_balance.sql"),
    [
      "20270357352690_al3702_donor_terms.sql",
      "20270357366140_al3702_missionary_gifts.sql",
      "20270357366770_al3702_dispute_program_fund.sql",
      "20270357366771_al3702_books_locks_and_speed.sql",
      "20270357366784_al695_missionary_words.sql",
    ],
    filesFrom("20270357366785_al1144_live_balance.sql"),
  ),
  "20270357366768_al1184_expense_program.sql",
  path.basename(migration("_al2983_finance_approvals")),
  "20270357366687_al1140_field_account_occurrences.sql",
  path.basename(migration("_al1137_people_and_access")),
  "20270357366585_al2671_support_source_search_without_accents.sql",
  "20270357365582_al1144_support_sources.sql",
  "20270357352670_al1063_accounting_release.sql",
  "20270357348000_al3702_accounting_periods.sql",
  NEXT_MIGRATION,
];

const WITHOUT_NAMES = LATER_MIGRATIONS.toReversed().filter(
  (file) => !NAMES_MIGRATIONS.some((name) => name === file),
);

const RIGHTS = [
  "field_accounts.manage_assignments",
  "field_accounts.view_assignments",
];

const insideOneTransaction = (file: string) =>
  readFileSync(path.join(MIGRATIONS, file), "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1136: a support assignment and its field account on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let signedIn: FieldAccountCaller | null = null;

    const requests = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a person first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => await callFieldAccounts(db, who, name, args),
      );
    });

    const signIn = (
      who: FieldAccountCaller,
      kind: "finance" | "admin" | "development" = "finance",
    ) => {
      signedIn = who;
      requests.select(fieldAccountCallerOf(who, kind));
    };

    const URL =
      "https://admin.example.test/api/admin/field-accounts/support-assignments";

    const read = async (query = "") =>
      await GET(
        new NextRequest(`${URL}${query}`, { headers: requests.headers() }),
      );

    const send = async (body: JsonObject) =>
      await POST(
        new NextRequest(URL, {
          method: "POST",
          headers: {
            ...requests.headers(),
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("creates the assignment, its one account and the confirmed currency together, for finance staff and administrators", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const administrator = await staff(db, org, "admin");
        await db.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [administrator.assignment],
        );

        const people = [
          { who: org.finance, label: NAME, confirm: true, version: 0 },
          {
            who: administrator,
            label: "Water project",
            confirm: false,
            version: 1,
          },
        ];

        for (const { who, label, confirm, version } of people) {
          const { service, calls } = fieldAccountsFor(db, who);

          await expect(
            service.createSupportAssignment(
              creation(org.entity, {
                label,
                confirmCurrency: confirm,
                currencyVersion: version,
              }),
            ),
          ).resolves.toEqual({
            outcome: "applied",
            legalEntityId: org.entity,
            supportAssignmentId: ANY_ID,
            fieldAccountId: ANY_ID,
            currency: "usd",
            currencyVersion: 1,
            createdAt: ANY_TIME,
          });
          expect(calls).toEqual(["create_field_support_assignment"]);
        }

        await expect(
          fieldAccountsFor(db, administrator).service.listSupportAssignments(
            {},
          ),
        ).resolves.toMatchObject({
          outcome: "found",
          page: { supportAssignments: [{ label: "Water project" }, {}] },
        });
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual({
          assignments: 2,
          accounts: 2,
          currencies: 1,
          audits: 3,
        });
      });
    });

    it("lists what exists, newest first, with the entity, the currency and the time, and leaves the start status as it was", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = fieldAccountsFor(db, org.finance);

        const legalEntity = { id: org.entity, name: "Quiet Org Inc." };

        await expect(service.listSupportAssignments({})).resolves.toEqual({
          outcome: "found",
          page: {
            legalEntities: [
              { ...legalEntity, currency: "usd", confirmedCurrency: null },
            ],
            supportAssignments: [],
            hasMore: false,
            observedAt: ANY_TIME,
          },
        });
        await service.createSupportAssignment(creation(org.entity));
        await service.createSupportAssignment(
          creation(org.entity, {
            label: "Water project",
            confirmCurrency: false,
            currencyVersion: 1,
          }),
        );
        const listed = await service.listSupportAssignments({});

        const entry = (label: string) => ({
          supportAssignmentId: ANY_ID,
          label,
          legalEntity,
          fieldAccounts: [{ fieldAccountId: ANY_ID, currency: "usd" }],
          createdAt: ANY_TIME,
        });

        expect(listed).toEqual({
          outcome: "found",
          page: {
            legalEntities: [
              {
                ...legalEntity,
                currency: "usd",
                confirmedCurrency: {
                  version: 1,
                  currency: "usd",
                  confirmedAt: ANY_TIME,
                },
              },
            ],
            supportAssignments: [entry("Water project"), entry(NAME)],
            hasMore: false,
            observedAt: ANY_TIME,
          },
        });
        await expect(service.getDoorway({})).resolves.toMatchObject({
          outcome: "found",
          doorway: { status: "not_started" },
        });
      });
    });

    it("shows a long list in pages and leaves none out", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = fieldAccountsFor(db, org.finance);
        await service.createSupportAssignment(creation(org.entity));
        await role(db, null);
        await db.query(
          `INSERT INTO private.field_support_assignments
             (tenant_id, legal_entity_id, label, created_at, created_by, created_by_assignment_id, command_id)
           SELECT $1, $2, 'Project ' || n, now() + interval '1 minute', $3, $4, gen_random_uuid()
             FROM generate_series(1, 60) AS n`,
          [org.tenant, org.entity, org.finance.user, org.finance.assignment],
        );
        const seen: string[] = [];
        let before: string | undefined;

        for (const size of [50, 11]) {
          const result = await service.listSupportAssignments(
            before ? { before } : {},
          );

          if (result.outcome !== "found") {
            throw new Error(result.outcome);
          }

          const { supportAssignments, hasMore } = result.page;
          expect(supportAssignments).toHaveLength(size);
          expect(hasMore).toBe(size === 50);
          seen.push(
            ...supportAssignments.map((entry) => entry.supportAssignmentId),
          );
          before = seen.at(-1);
        }

        expect(new Set(seen).size).toBe(61);
      });
    });

    it("answers the same command again with what it did, and refuses the command for anything else", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const second = await addEntity(db, org.tenant);
        await db.query(
          "DELETE FROM authz.assignment_legal_entity_grants WHERE assignment_id = $1",
          [org.finance.assignment],
        );
        await grantAllEntities(db, org.finance);
        const { service } = fieldAccountsFor(db, org.finance);
        const command = creation(org.entity);
        const first = await service.createSupportAssignment(command);
        expect(first).toMatchObject({ outcome: "applied" });

        for (const again of [command, { ...command, label: `  ${NAME} ` }]) {
          await expect(service.createSupportAssignment(again)).resolves.toEqual(
            { ...first, outcome: "exact_replay" },
          );
        }

        for (const changed of [
          { label: "Somebody else" },
          { label: NAME.toUpperCase() },
          { currency: "eur" },
          { currencyVersion: 1, confirmCurrency: false },
          { confirmCurrency: false },
          { legalEntityId: second },
        ]) {
          await expect(
            service.createSupportAssignment({ ...command, ...changed }),
            JSON.stringify(changed),
          ).resolves.toEqual(COMMAND_REUSED);
        }

        const other = await staff(db, org, "admin");
        await grantAllEntities(db, other);
        await expect(
          fieldAccountsFor(db, other).service.createSupportAssignment(command),
        ).resolves.toEqual(COMMAND_REUSED);
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(ONE);
      });
    });

    it("keeps a name to one assignment in a legal entity, whatever its case and outer spaces, and lets another entity use it", async () => {
      await inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        await grantAllEntities(db, finance);
        const { service } = fieldAccountsFor(db, finance);
        await expect(
          service.createSupportAssignment(
            creation(A.entity, { label: "José Núñez" }),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });

        for (const label of [
          "José Núñez",
          "  josé NÚÑEZ\t",
          "José Núñez".normalize("NFD"),
          "\u00A0José Núñez\u200B",
        ]) {
          await expect(
            service.createSupportAssignment(
              creation(A.entity, {
                label,
                confirmCurrency: false,
                currencyVersion: 1,
              }),
            ),
            label,
          ).resolves.toEqual(LABEL_TAKEN);
        }

        await expect(
          service.createSupportAssignment(
            creation(A.otherEntity, { label: "José Núñez" }),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });

    it("creates nothing while no currency is confirmed, and never fills one in", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = fieldAccountsFor(db, org.finance);
        await expect(
          service.createSupportAssignment(
            creation(org.entity, { confirmCurrency: false }),
          ),
        ).resolves.toEqual({
          outcome: "blocked",
          reason: "currency_not_confirmed",
        });
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("takes no currency but the legal entity's own, confirmed or not", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = fieldAccountsFor(db, org.finance);

        const refused = {
          outcome: "blocked",
          reason: "currency_not_supported",
        };

        for (const currency of ["eur", "zzz"]) {
          await expect(
            service.createSupportAssignment(creation(org.entity, { currency })),
          ).resolves.toEqual(refused);
        }

        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(NOTHING);
        await service.createSupportAssignment(creation(org.entity));
        await expect(
          service.createSupportAssignment(
            creation(org.entity, {
              label: "Other",
              currency: "eur",
              confirmCurrency: false,
              currencyVersion: 1,
            }),
          ),
        ).resolves.toEqual(refused);
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(ONE);
      });
    });

    it("answers stale when the currency changed hands since the form was opened", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const { service } = fieldAccountsFor(db, org.finance);
        await service.createSupportAssignment(creation(org.entity));

        for (const changes of [
          { currencyVersion: 0 },
          { currencyVersion: 0, confirmCurrency: false },
          { currencyVersion: 2, confirmCurrency: false },
        ]) {
          await expect(
            service.createSupportAssignment(
              creation(org.entity, { label: "Other", ...changes }),
            ),
          ).resolves.toEqual({ outcome: "stale", currentCurrencyVersion: 1 });
        }

        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(ONE);
      });
    });

    it("answers every foreign, unknown, withheld or malformed identity alike, with no effect", async () => {
      await inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const org = await oneEntityTenant(db);
        const withheld = await addEntity(db, org.tenant);
        const { service } = fieldAccountsFor(db, org.finance);
        const tenants = [org.tenant, A.tenant, B.tenant];
        const foreign = await staff(db, A, "finance");
        await grantAllEntities(db, foreign);

        const made = await fieldAccountsFor(
          db,
          foreign,
        ).service.createSupportAssignment(creation(A.entity));

        if (made.outcome !== "applied") {
          throw new Error(made.outcome);
        }

        await service.listSupportAssignments({});
        const before = await storedRows(db, tenants);

        for (const scope of [
          { legalEntityId: A.entity },
          { legalEntityId: withheld },
          { legalEntityId: randomUUID() },
          { legalEntityId: org.tenant },
          { legalEntityId: "' OR 1=1 --" },
          { legalEntityId: null },
          { tenantId: A.tenant },
          { supportAssignmentId: made.supportAssignmentId },
          { fieldAccountId: made.fieldAccountId },
          { environment: "production" },
          { purpose: "any" },
          { participantId: org.finance.user },
          { sourceFamily: "posted_contributions" },
        ]) {
          await expect(
            service.createSupportAssignment({
              ...creation(org.entity),
              ...scope,
            }),
            JSON.stringify(scope),
          ).resolves.toEqual(NOT_FOUND);
        }

        for (const scope of [
          { before: made.supportAssignmentId },
          { before: randomUUID() },
          { before: "1" },
          { legalEntityId: A.entity },
          null,
        ]) {
          await expect(
            service.listSupportAssignments(scope),
            JSON.stringify(scope),
          ).resolves.toEqual(NOT_FOUND);
        }

        const crossed = fieldAccountsFor(db, org.finance, {
          tenantId: A.tenant,
        }).service;

        await expect(crossed.listSupportAssignments({})).resolves.toEqual(
          NOT_FOUND,
        );
        await expect(
          crossed.createSupportAssignment(creation(A.entity)),
        ).resolves.toEqual(NOT_FOUND);
        await expect(storedRows(db, tenants)).resolves.toEqual(before);
      });
    });

    it("shows a person only the entities their assignment holds", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const withheld = await addEntity(db, org.tenant);
        const administrator = await staff(db, org, "admin");
        await grantAllEntities(db, administrator);
        const all = fieldAccountsFor(db, administrator).service;
        await all.createSupportAssignment(creation(org.entity));
        const hidden = await all.createSupportAssignment(creation(withheld));

        if (hidden.outcome !== "applied") {
          throw new Error(hidden.outcome);
        }

        const { service } = fieldAccountsFor(db, org.finance);
        const listed = await service.listSupportAssignments({});
        expect(listed).toMatchObject({
          outcome: "found",
          page: {
            legalEntities: [{ id: org.entity }],
            supportAssignments: [{ legalEntity: { id: org.entity } }],
          },
        });
        expect(JSON.stringify(listed)).not.toContain(withheld);
        await expect(
          service.listSupportAssignments({
            before: hidden.supportAssignmentId,
          }),
        ).resolves.toEqual(NOT_FOUND);

        await db.query(
          "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
          [org.finance.assignment],
        );
        await expect(service.listSupportAssignments({})).resolves.toEqual(
          NOT_FOUND,
        );
        await expect(
          service.createSupportAssignment(
            creation(org.entity, { label: "Late" }),
          ),
        ).resolves.toEqual(NOT_FOUND);
      });
    });

    it.each([
      ["an empty name", { label: " \t " }],
      ["a name of 121 characters", { label: "n".repeat(121) }],
      ["a name over two lines", { label: "Ana\nBo" }],
      ["no name", { label: null }],
      ["a number for a name", { label: 7 }],
      ["a currency that is no code", { currency: "USD" }],
      ["no currency", { currency: null }],
      ["a negative version", { currencyVersion: -1 }],
      ["no word on the currency", { confirmCurrency: null }],
      ["a confirmation of a confirmed currency", { currencyVersion: 1 }],
      ["no command", { commandId: "1" }],
    ])(
      "refuses %s as invalid, before any database call",
      async (_, changes) => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const { service, calls } = fieldAccountsFor(db, org.finance);
          await expect(
            service.createSupportAssignment(creation(org.entity, changes)),
          ).resolves.toMatchObject({ outcome: "invalid" });
          expect(calls).toEqual([]);
        });
      },
    );

    it("holds the same limits in the database", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        for (const label of [
          " ",
          "\u200B",
          "n".repeat(121),
          "Ana\nBo",
          "Ana\u202EBo",
          "Ana\u2028Bo",
        ]) {
          await expect(
            callFieldAccounts(
              db,
              org.finance,
              "create_field_support_assignment",
              creationArguments(org, { p_label: label }),
            ),
          ).resolves.toMatchObject({ data: { outcome: "invalid" } });
        }

        for (const changes of [
          { p_label: null },
          { p_currency: null },
          { p_currency_version: -1 },
          { p_currency_version: 1 },
          { p_confirm_currency: null },
          { p_command_id: null },
          { p_correlation_id: null },
        ]) {
          await expect(
            callFieldAccounts(
              db,
              org.finance,
              "create_field_support_assignment",
              creationArguments(org, changes),
            ),
            JSON.stringify(changes),
          ).resolves.toMatchObject({ error: { code: "22023" } });
        }

        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it("refuses staff without the right, missionaries and donors", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        for (const who of [
          await staff(db, org, "development"),
          await staff(db, org, "member_care"),
          await signedUp(db, org.tenant, "missionary"),
          await signedUp(db, org.tenant, "donor"),
        ]) {
          const { service } = fieldAccountsFor(db, who);
          await expect(service.listSupportAssignments({})).resolves.toEqual(
            NOT_FOUND,
          );
          await expect(
            service.createSupportAssignment(creation(org.entity)),
          ).resolves.toEqual(NOT_FOUND);
        }

        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(NOTHING);
      });
    });

    it.each([
      [
        "whose assignment ended",
        "UPDATE authz.memberships SET is_active = false WHERE id = $1",
        "assignment",
      ],
      [
        "who moved to a sub-role without the right",
        "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
        "assignment",
      ],
      [
        "in a suspended organization",
        "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
        "tenant",
      ],
    ] as const)(
      "refuses a person %s between opening the form and saving",
      async (_who, sql, key) => {
        await inTx(db, async () => {
          const org = await oneEntityTenant(db);
          const { service } = fieldAccountsFor(db, org.finance);
          await expect(
            service.listSupportAssignments({}),
          ).resolves.toMatchObject({ outcome: "found" });
          await role(db, null);
          await db.query(sql, [org.finance[key]]);
          await expect(
            service.createSupportAssignment(creation(org.entity)),
          ).resolves.toEqual(NOT_FOUND);
          await expect(effectsOf(db, [org.tenant])).resolves.toEqual(NOTHING);
        });
      },
    );

    it("writes one audit row for each effect, and the name in none of them", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const correlationId = randomUUID();

        const { service } = fieldAccountsFor(db, org.finance, {
          correlationId,
        });

        const command = creation(org.entity);
        const made = await service.createSupportAssignment(command);

        if (made.outcome !== "applied") {
          throw new Error(made.outcome);
        }

        await service.createSupportAssignment(command);

        const shared = {
          assignment_id: org.finance.assignment,
          legal_entity_id: org.entity,
          currency: "usd",
          currency_version: 1,
          command_id: command.commandId,
          correlation_id: correlationId,
        };

        const audits = await auditsOf(db, org.tenant);

        const policies = await db.query(
          "SELECT id FROM private.field_account_assessment_policies WHERE tenant_id = $1",
          [org.tenant],
        );

        expect(audits).toEqual([
          {
            user_id: org.finance.user,
            action: "field_account_currency_confirmed",
            resource_type: "legal_entity",
            resource_id: org.entity,
            details: {
              ...shared,
              assessment_policy_id: readRowId(policies.rows[0]),
              assessment_method: "no_assessment",
            },
          },
          {
            user_id: org.finance.user,
            action: "field_support_assignment_created",
            resource_type: "field_support_assignment",
            resource_id: made.supportAssignmentId,
            details: { ...shared, field_account_id: made.fieldAccountId },
          },
        ]);
        expect(JSON.stringify(audits)).not.toContain(NAME);
      });
    });

    it("lets no request role near the tables or, but for signed-in staff, the commands", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        for (const denied of ["anon", "authenticated", "service_role"]) {
          for (const table of TABLES) {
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
        }

        for (const denied of ["anon", "service_role"]) {
          for (const schema of ["public", "tenant_guard"]) {
            for (const sql of [
              `SELECT ${schema}.read_field_support_assignments('${org.tenant}', NULL)`,
              `SELECT ${schema}.create_field_support_assignment('${org.tenant}', '${org.entity}', 'x', 'usd', 0, true, gen_random_uuid(), gen_random_uuid())`,
            ]) {
              await role(db, denied);
              expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
                "42501",
              );
            }
          }
        }
      });
    });

    it("never changes or removes a row, for the owner of the tables either", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        await fieldAccountsFor(db, org.finance).service.createSupportAssignment(
          creation(org.entity),
        );

        for (const mode of ["origin", "replica"]) {
          for (const table of TABLES) {
            for (const sql of [
              `UPDATE ${table} SET tenant_id = tenant_id`,
              `DELETE FROM ${table}`,
              `TRUNCATE ${table} CASCADE`,
            ]) {
              await role(db, null);
              await db.query(`SET LOCAL session_replication_role = ${mode}`);
              await expect(
                attempt(db, sql),
                `${mode}: ${sql}`,
              ).resolves.toMatchObject({
                ok: false,
                message: "posted_fact_immutable",
              });
            }
          }
        }
      });
    });

    it("cannot store an account outside its assignment's entity, a second one in the same currency, or one in an unconfirmed currency", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const second = await addEntity(db, org.tenant);

        const made = await fieldAccountsFor(
          db,
          org.finance,
        ).service.createSupportAssignment(creation(org.entity));

        if (made.outcome !== "applied") {
          throw new Error(made.outcome);
        }

        await role(db, null);

        for (const [entity, currency, constraint] of [
          [second, "usd", "field_accounts_support_assignment_same_scope_fk"],
          [org.entity, "usd", "field_accounts_one_per_currency_key"],
          [org.entity, "eur", "field_accounts_confirmed_currency_fk"],
        ]) {
          await db.query("SAVEPOINT direct");
          await expect(
            db.query(
              `INSERT INTO private.field_accounts
                 (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
               VALUES ($1, $2, $3, $4, 1)`,
              [org.tenant, entity, made.supportAssignmentId, currency],
            ),
          ).rejects.toMatchObject({ constraint });
          await db.query("ROLLBACK TO SAVEPOINT direct");
        }
      });
    });

    it("holds no person and no amount", async () => {
      await role(db, null);

      const { rows } = await db.query<{ name: string }>(
        `SELECT table_name || '.' || column_name AS name FROM information_schema.columns
          WHERE table_schema || '.' || table_name = ANY($1) ORDER BY 1`,
        [TABLES],
      );

      expect(rows.length).toBeGreaterThan(0);
      expect(
        rows.filter(({ name }) =>
          /amount|balance|total|party|person|worker|missionary|household|participant|fund|\.assignment_id/u.test(
            name,
          ),
        ),
      ).toEqual([]);
    });

    it("lets one of two people who create the same assignment at once through", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const first = await callFieldAccounts(
          s1,
          org.finance,
          "create_field_support_assignment",
          creationArguments(org),
        );

        expect(first.data).toMatchObject({ outcome: "applied" });

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "create_field_support_assignment",
          creationArguments(org),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({
          outcome: "semantic_conflict",
          reason: "label_taken",
        });
        await s2.query("COMMIT");
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(ONE);
      });
    });

    it("answers a command sent twice at once with one effect", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const args = creationArguments(org);

        const first = await callFieldAccounts(
          s1,
          org.finance,
          "create_field_support_assignment",
          args,
        );

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "create_field_support_assignment",
          args,
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({
          ...readRow(first.data),
          outcome: "exact_replay",
        });
        await s2.query("COMMIT");
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(ONE);
      });
    });

    it("answers a conflict, not a failure, when one command goes to two entities at once", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const second = await addEntity(db, org.tenant);
        await grantAllEntities(db, org.finance);
        const args = creationArguments(org);
        await callFieldAccounts(
          s1,
          org.finance,
          "create_field_support_assignment",
          args,
        );

        const waiting = callFieldAccounts(
          s2,
          org.finance,
          "create_field_support_assignment",
          { ...args, p_legal_entity_id: second },
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect((await waiting).data).toEqual({
          outcome: "semantic_conflict",
          reason: "command_reused",
        });
        await s2.query("COMMIT");
        await expect(effectsOf(db, [org.tenant])).resolves.toEqual(ONE);
      });
    });

    it("answers a legal entity outside the person's scope without waiting for its lock", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org, s1, s2 }) => {
        const second = await addEntity(db, org.tenant);
        const elsewhere = await staff(db, org, "finance");
        users.push(elsewhere.user);
        await grantAllEntities(db, elsewhere);

        const ask = (session: Client, who: FieldAccountCaller) =>
          callFieldAccounts(session, who, "create_field_support_assignment", {
            ...creationArguments(org),
            p_legal_entity_id: second,
          });

        await expect(ask(s1, elsewhere)).resolves.toMatchObject({
          data: { outcome: "applied" },
        });
        await s2.query("SET LOCAL lock_timeout = '2s'");
        await expect(ask(s2, org.finance)).resolves.toMatchObject({
          data: { outcome: "not_found" },
          error: null,
        });
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it.each([
      [
        "the assignment is revoked",
        "UPDATE authz.memberships SET is_active = false WHERE tenant_id = $1",
      ],
      [
        "the organization is suspended",
        "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
      ],
    ])(
      "refuses a creation that was waiting while %s, with no effect",
      async (_change, sql) => {
        await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
          await s1.query(sql, [org.tenant]);

          const waiting = callFieldAccounts(
            s2,
            org.finance,
            "create_field_support_assignment",
            creationArguments(org),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          const refused = await waiting;
          await s2.query("COMMIT");
          expect(refused.error?.code).toBe("42501");
          await expect(effectsOf(db, [org.tenant])).resolves.toEqual(NOTHING);
        });
      },
    );

    it.each(["REPEATABLE READ", "SERIALIZABLE"])(
      "refuses to create in %s, where it could miss what another session did",
      async (level) => {
        await db.query(`BEGIN ISOLATION LEVEL ${level}`);

        try {
          const org = await oneEntityTenant(db);
          await expect(
            callFieldAccounts(
              db,
              org.finance,
              "create_field_support_assignment",
              creationArguments(org),
            ),
          ).resolves.toMatchObject({ error: { code: "25001" } });
        } finally {
          await db.query("ROLLBACK");
        }
      },
    );

    it("gives the route and the service the same answers, never stored by a cache", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        signIn(org.finance);
        const command = creation(org.entity);
        const created = await send(command);
        expect(created.status).toBe(200);
        expect(created.headers.get("cache-control")).toBe("private, no-store");
        const body: unknown = await created.json();
        expect(supportAssignmentCreatedSchema.parse(body)).toEqual(body);
        expect(body).toMatchObject({
          outcome: "applied",
          legalEntityId: org.entity,
        });

        const replayed: unknown = await (await send(command)).json();
        expect(replayed).toEqual({ ...readRow(body), outcome: "exact_replay" });

        const response = await read();
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        const list: unknown = await response.json();
        expect(supportAssignmentsAnswerSchema.parse(list)).toEqual(list);
        expect(list).toMatchObject({ supportAssignments: [{ label: NAME }] });
      });
    });

    it("tells the person in plain words why nothing was created, without repeating the name", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        signIn(org.finance);

        const refusal = async (changes: JsonObject) => {
          const response = await send(creation(org.entity, changes));
          const body = readRow(await response.json());
          expect(JSON.stringify(body)).not.toContain(NAME);

          return {
            status: response.status,
            code: body.code,
            error: body.error,
          };
        };

        const notConfirmed: unknown = expect.stringContaining(
          "No currency is confirmed",
        );

        const otherCurrency: unknown = expect.stringContaining(
          "records its gifts in",
        );

        const aboutTheName: unknown = expect.stringContaining("name");

        await expect(refusal({ confirmCurrency: false })).resolves.toEqual({
          status: 409,
          code: "currency_not_confirmed",
          error: notConfirmed,
        });
        await expect(refusal({ currency: "eur" })).resolves.toEqual({
          status: 409,
          code: "currency_not_supported",
          error: otherCurrency,
        });
        await expect(refusal({ label: "" })).resolves.toEqual({
          status: 400,
          code: "invalid",
          error: aboutTheName,
        });
        expect((await send(creation(org.entity))).status).toBe(200);
        await expect(refusal({})).resolves.toEqual({
          status: 409,
          code: "label_taken",
          error:
            "This legal entity already has a support assignment with this name. Choose another name.",
        });
        await expect(refusal({ label: "Other" })).resolves.toMatchObject({
          status: 409,
          code: "stale",
        });
      });
    });

    it("gives the route one answer for every foreign, unknown or malformed identity", async () => {
      await inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        await grantAllEntities(db, finance);
        signIn(finance);
        const said = new Set<string>();

        const note = async (response: Response) => {
          expect(response.status).toBe(404);
          const body = readRow(await response.json());
          said.add(JSON.stringify({ ...body, requestId: "requestId" in body }));
        };

        for (const query of [
          `before=${randomUUID()}`,
          "before=%27%20OR%201%3D1",
          `before=${randomUUID()}&before=${randomUUID()}`,
          `tenantId=${B.tenant}`,
        ]) {
          await note(await read(`?${query}`));
        }

        for (const extra of [
          { legalEntityId: B.entity },
          { legalEntityId: randomUUID() },
          { tenantId: B.tenant },
        ]) {
          await note(await send({ ...creation(A.entity), ...extra }));
        }

        expect([...said]).toHaveLength(1);
        await expect(
          effectsOf(db, [A.tenant, B.tenant]),
        ).resolves.toMatchObject({ assignments: 0, accounts: 0 });
      });
    });

    it("stops everyone without the right at the route, before any database call", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const sessions = scopedClient.mock.calls.length;
        signIn(await staff(db, org, "development"), "development");
        expect((await read()).status).toBe(403);
        expect((await send(creation(org.entity))).status).toBe(403);
        requests.select(null);
        expect((await read()).status).toBe(401);
        expect((await send(creation(org.entity))).status).toBe(401);
        expect(scopedClient).toHaveBeenCalledTimes(sessions);
      });
    });

    it("runs the rollback on an empty database only, and forward again gives the same catalog", async () => {
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);

        const rightsOf = async () => {
          await role(db, null);

          const { rows } = await db.query<{ rights: string[] }>(
            "SELECT authz.assignment_capabilities($1) AS rights",
            [org.finance.assignment],
          );

          return rows[0]?.rights ?? [];
        };

        await role(db, null);

        for (const later of LATER_MIGRATIONS) {
          await db.query(insideOneTransaction(`rollback_${later}`));
        }

        await db.query("SAVEPOINT filled");
        await fieldAccountsFor(db, org.finance).service.createSupportAssignment(
          creation(org.entity),
        );
        await role(db, null);
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT filled");

        const rights = await rightsOf();
        const catalog = await catalogOf(db);
        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));
        await expect(rightsOf()).resolves.toEqual(
          rights.filter((right) => !RIGHTS.includes(right)),
        );
        expect(rights).toEqual(expect.arrayContaining(RIGHTS));

        const { rows } = await db.query<{ found: string }>(
          `SELECT p.oid::regprocedure::text AS found FROM pg_proc AS p
            WHERE p.proname IN ('read_field_support_assignments', 'create_field_support_assignment')
           UNION ALL
           SELECT to_regclass(name)::text FROM unnest($1::text[]) AS name WHERE to_regclass(name) IS NOT NULL`,
          [TABLES],
        );

        expect(rows).toEqual([]);
        await db.query(insideOneTransaction(MIGRATION));
        await expect(catalogOf(db)).resolves.toEqual(catalog);

        for (const later of WITHOUT_NAMES) {
          await db.query(insideOneTransaction(later));
        }
      });
    });
  },
);
