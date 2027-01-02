import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client, escapeLiteral } from "pg";
import type { Client as Database } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  addEntity,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import {
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import { missionary, peopleOrg } from "../issue-1133/people-harness";
import {
  readQueryRows,
  readRow,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  answersAfter,
  endedOn,
  held,
  kindOf,
  monthsAgo,
  period,
  plantSchedule,
  recordedResults,
  takingPart,
} from "./records-harness";
import type { RecordsOrg } from "./records-harness";

const CORE_KINDS = {
  field_account_start: "decisions",
  gift_retry: "working",
  integrity_case: "support",
  integrity_work: "working",
  opening_correction: "support",
  opening_manifest: "support",
  opening_shadow: "decisions",
  opening_shadow_work: "working",
  readiness_review: "decisions",
  records_decision: "decisions",
  records_hold: "decisions",
  support_access: "decisions",
  support_assignment: "support",
  support_cadence: "support",
  support_cycle: "support",
  support_notice_choice: "decisions",
  support_participant: "support",
  support_publication: "decisions",
  support_rule: "support",
  support_source: "support",
};

const NOT_USED = [
  "expense_claim",
  "expense_program",
  "reimbursement_package",
  "reimbursement_payment",
];

const FIRST = { effectiveFrom: "2000-01-01T00:00:00Z" };

type Kinds = readonly (string | null)[] | null;

type Scope = { tenant: string; entity: string };

const rulesSchema = z.strictObject({
  rulesSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  kinds: z.array(
    z.strictObject({
      purpose: z.string(),
      family: z.string(),
      relationship: z.string().nullable(),
      schedule: z.string().nullable(),
      version: z.int().nullable(),
      choiceVersion: z.int().nullable(),
      reviewedBy: z.string().nullable(),
      reviewedOn: z.iso.date().nullable(),
      reviewDueOn: z.iso.date().nullable(),
      cause: z.string().nullable(),
    }),
  ),
});

async function entered(db: Database, tenant: string) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', $1, TRUE)", [
    tenant,
  ]);
  await db.query("SET LOCAL ROLE tenant_guard");
}

async function rulesText(
  db: Database,
  { tenant, entity }: Scope,
  notUsed: Kinds,
) {
  await entered(db, tenant);

  const { rows } = await db.query(
    "SELECT private.field_account_records_rules($1, $2, $3) AS rules",
    [tenant, entity, notUsed],
  );

  await role(db, null);

  return readRow(rows[0]).rules;
}

const rulesOf = async (db: Database, scope: Scope, notUsed: Kinds = NOT_USED) =>
  rulesSchema.parse(await rulesText(db, scope, notUsed));

async function faultsOf(
  db: Database,
  { tenant, entity }: Scope,
  digest: string | null,
  notUsed: Kinds = NOT_USED,
) {
  await entered(db, tenant);

  const { rows } = await db.query(
    "SELECT private.field_account_records_faults($1, $2, $3, $4) AS faults",
    [tenant, entity, notUsed, digest],
  );

  await role(db, null);

  return readRow(rows[0]).faults;
}

async function everyKindReviewed(
  db: Database,
  { except = [] as readonly string[], lengths = [7, 8] } = {},
) {
  for (const purpose of Object.keys(CORE_KINDS)) {
    if (!except.includes(purpose)) {
      await plantSchedule(db, purpose, { ...FIRST, lengths });
    }
  }
}

async function choosing(
  db: Database,
  org: RecordsOrg,
  length: number,
  changes: JsonObject = {},
) {
  const saved = await fieldAccountsFor(
    db,
    org.finance,
  ).service.saveFieldRecordsPeriod(period(org, length, changes));

  if (saved.outcome !== "applied") {
    throw new Error(JSON.stringify(saved));
  }
}

async function nextVersion(
  db: Database,
  purpose: string,
  lengths = [7, 8],
  floor = 7,
) {
  const now = await monthsAgo(db, 0);
  await plantSchedule(db, purpose, {
    version: 2,
    floor,
    lengths,
    effectiveFrom: now,
    previousEffectiveFrom: FIRST.effectiveFrom,
    recordedAt: now,
  });
}

async function daysFromToday(db: Database, days: number) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT ((clock_timestamp() AT TIME ZONE 'UTC')::date + $1::integer)::text AS day",
    [days],
  );

  return readText(readRow(rows[0]).day);
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1217 what the records rules say to the readiness review and the start",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("names every kind of record without a reviewed schedule, also one that Core holds no record of yet", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const { kinds, rulesSha256 } = await rulesOf(db, org);

        expect(kinds).toEqual(
          Object.entries(CORE_KINDS).map(([purpose, family]) => ({
            purpose,
            family,
            relationship: null,
            schedule: null,
            version: null,
            choiceVersion: null,
            reviewedBy: null,
            reviewedOn: null,
            reviewDueOn: null,
            cause: "no_reviewed_schedule",
          })),
        );
        await expect(faultsOf(db, org, rulesSha256)).resolves.toEqual([
          "no_reviewed_schedule",
        ]);
        await expect(
          kindOf(db, org.finance, "support_source"),
        ).resolves.toMatchObject({
          total: 0,
          causes: {},
          ruleCauses: ["no_reviewed_schedule"],
        });
      }));

    it("stops objecting only when every kind that it is asked about has a reviewed schedule, and writes nothing", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        await everyKindReviewed(db, { except: ["support_cycle"] });
        const almost = await rulesOf(db, org);

        await expect(faultsOf(db, org, almost.rulesSha256)).resolves.toEqual([
          "no_reviewed_schedule",
        ]);

        await plantSchedule(db, "support_cycle");
        const before = await storedRows(db, [org.tenant]);
        const { kinds, rulesSha256 } = await rulesOf(db, org);

        expect(kinds.map(({ purpose, cause }) => [purpose, cause])).toEqual(
          Object.keys(CORE_KINDS).map((purpose) => [purpose, null]),
        );
        expect(kinds).toContainEqual({
          purpose: "support_cycle",
          family: "support",
          relationship: null,
          schedule: "support_cycle.US",
          version: 1,
          choiceVersion: null,
          reviewedBy: "Fixture reviewer",
          reviewedOn: "2000-01-01",
          reviewDueOn: "2999-01-01",
          cause: null,
        });
        await expect(faultsOf(db, org, rulesSha256)).resolves.toEqual([]);
        await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);

        const everything = await rulesOf(db, org, []);

        await expect(
          faultsOf(db, org, everything.rulesSha256, []),
        ).resolves.toEqual(["no_reviewed_schedule"]);
      }));

    it("is not held back by a part that the plan does not use, and checks a kind that is added later without being asked", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const withoutPublication = [...NOT_USED, "support_publication"];
        await everyKindReviewed(db, { except: ["support_publication"] });

        const { kinds, rulesSha256 } = await rulesOf(
          db,
          org,
          withoutPublication,
        );

        expect(kinds.map(({ purpose }) => purpose)).toEqual(
          Object.keys(CORE_KINDS).filter(
            (purpose) => purpose !== "support_publication",
          ),
        );
        await expect(
          faultsOf(db, org, rulesSha256, withoutPublication),
        ).resolves.toEqual([]);

        await db.query(
          `INSERT INTO private.field_records_purposes
             (purpose, family, starts_from, read_capability, tables, refers_to)
           VALUES ('later_kind', 'support', 'replaced', 'field_accounts.view',
                   ARRAY['private.later'], '{}')`,
        );

        await expect(
          faultsOf(db, org, rulesSha256, withoutPublication),
        ).resolves.toEqual(["no_reviewed_schedule", "records_rules_changed"]);
      }));

    it("keeps its answer while records, holds, results and rules for somebody else are added", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const { party } = await missionary(db, org);
        await everyKindReviewed(db);
        const { rulesSha256 } = await rulesOf(db, org);

        for (const [what, add] of [
          ["a person who takes part", () => takingPart(db, org, org.x)],
          ["a hold", () => held(db, org)],
          [
            "recorded results",
            async () => {
              await endedOn(db, org, party, ["2016-01-01T00:00:00Z"]);
              await recordedResults(db, org);
            },
          ],
          [
            "a later version that does not count yet",
            () =>
              plantSchedule(db, "support_cycle", {
                version: 2,
                effectiveFrom: "2999-01-01T00:00:00Z",
                previousEffectiveFrom: FIRST.effectiveFrom,
              }),
          ],
          [
            "a schedule for another country",
            () => plantSchedule(db, "support_cycle", { jurisdiction: "CA" }),
          ],
          [
            "a schedule for a kind that the plan does not use",
            () => plantSchedule(db, "expense_claim"),
          ],
        ] as const) {
          await add();
          await expect(
            faultsOf(db, org, rulesSha256),
            `after ${what}`,
          ).resolves.toEqual([]);
        }
      }));

    it("objects once a rule is not the one that was reviewed, and to every digest but today's", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);

        const sister = {
          tenant: org.tenant,
          entity: await addEntity(db, org.tenant),
        };

        await everyKindReviewed(db);
        const { rulesSha256 } = await rulesOf(db, org);

        for (const [what, change] of [
          ["a later version", () => nextVersion(db, "support_cycle")],
          ["a period that was chosen", () => choosing(db, org, 8)],
          [
            "a schedule for one work relationship",
            () =>
              plantSchedule(db, "support_cycle", { relationship: "employee" }),
          ],
          [
            "a table more under a kind",
            () =>
              db.query(
                "UPDATE private.field_records_purposes SET tables = tables || '{private.later}' WHERE purpose = 'support_cycle'",
              ),
          ],
        ] as const) {
          await db.query("SAVEPOINT reviewed");
          await change();

          await expect(
            faultsOf(db, org, rulesSha256),
            `after ${what}`,
          ).resolves.toEqual(["records_rules_changed"]);

          const today = await rulesOf(db, org);

          await expect(
            faultsOf(db, org, today.rulesSha256),
            `after ${what}`,
          ).resolves.toEqual([]);
          await role(db, null);
          await db.query("ROLLBACK TO SAVEPOINT reviewed");
        }

        for (const digest of [
          null,
          "",
          "0".repeat(64),
          rulesSha256.toUpperCase(),
          (await rulesOf(db, sister)).rulesSha256,
          (await rulesOf(db, org, [])).rulesSha256,
        ]) {
          await expect(faultsOf(db, org, digest), `${digest}`).resolves.toEqual(
            ["records_rules_changed"],
          );
        }
      }));

    it("objects while the schedule no longer offers the period that the organization chose", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        await everyKindReviewed(db);
        await choosing(db, org, 8);
        await nextVersion(db, "support_participant", [9, 10], 9);
        const { kinds, rulesSha256 } = await rulesOf(db, org);

        expect(
          kinds.find(({ purpose }) => purpose === "support_participant"),
        ).toMatchObject({
          version: 2,
          choiceVersion: 1,
          cause: "choice_not_supported",
        });
        await expect(faultsOf(db, org, rulesSha256)).resolves.toEqual([
          "choice_not_supported",
        ]);
        await expect(
          kindOf(db, org.finance, "support_participant"),
        ).resolves.toMatchObject({ ruleCauses: ["choice_not_supported"] });

        await choosing(db, org, 10, { expectedVersion: 1, scheduleVersion: 2 });

        await expect(faultsOf(db, org, rulesSha256)).resolves.toEqual([
          "records_rules_changed",
        ]);
        await expect(
          faultsOf(db, org, (await rulesOf(db, org)).rulesSha256),
        ).resolves.toEqual([]);
      }));

    it("objects from the day a schedule has to be reviewed again, while records keep that schedule", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const { party } = await missionary(db, org);
        await everyKindReviewed(db, { except: ["support_participant"] });

        const [key = ""] = await endedOn(db, org, party, [
          await monthsAgo(db, 1),
        ]);

        for (const [days, faults] of [
          [2, []],
          [0, ["schedule_review_due"]],
          [-1, ["schedule_review_due"]],
        ] as const) {
          await db.query("SAVEPOINT unscheduled");
          await plantSchedule(db, "support_participant", {
            reviewDueOn: await daysFromToday(db, days),
          });
          const { rulesSha256 } = await rulesOf(db, org);

          await expect(
            faultsOf(db, org, rulesSha256),
            `due in ${days} days`,
          ).resolves.toEqual(faults);
          await expect(
            kindOf(db, org.finance, "support_participant"),
          ).resolves.toMatchObject({ ruleCauses: faults, causes: {} });
          await expect(
            answersAfter(db, org, "support_participant"),
          ).resolves.toMatchObject({ [key]: { state: "kept", cause: null } });
          await db.query("ROLLBACK TO SAVEPOINT unscheduled");
        }
      }));

    it("gives a record whose period starts now the schedule and the choice that it named", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);

        for (const [what, change] of [
          ["no schedule", async () => {}],
          [
            "a schedule",
            () => plantSchedule(db, "support_participant", { lengths: [7, 8] }),
          ],
          ["a choice", () => choosing(db, org, 8)],
          [
            "a schedule that dropped the choice",
            () => nextVersion(db, "support_participant", [9, 10], 9),
          ],
          [
            "another choice",
            () =>
              choosing(db, org, 10, { expectedVersion: 1, scheduleVersion: 2 }),
          ],
        ] as const) {
          await change();
          const { party } = await missionary(db, org);
          const [key] = await endedOn(db, org, party, [await monthsAgo(db, 0)]);
          const { kinds } = await rulesOf(db, org);

          const rule = kinds.find(
            ({ purpose }) => purpose === "support_participant",
          );

          const { rows } = await db.query(
            `SELECT a.schedule, a.schedule_version::integer AS version,
                    a.choice_version::integer AS "choiceVersion", a.cause
               FROM private.field_record_answers($1, $2, 'support_participant', clock_timestamp()) AS a
              WHERE a.record_key = $3`,
            [org.tenant, org.entity, key],
          );

          expect(rows, what).toEqual([
            {
              schedule: rule?.schedule,
              version: rule?.version,
              choiceVersion: rule?.choiceVersion,
              cause: rule?.cause,
            },
          ]);
        }
      }));

    it("does not take the schedule of one work relationship for a schedule for everybody", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);

        for (const purpose of ["expense_program", "reimbursement_payment"]) {
          await plantSchedule(db, purpose);
        }

        await plantSchedule(db, "expense_claim", { relationship: "employee" });

        const allButExpenses = [
          ...Object.keys(CORE_KINDS),
          "reimbursement_package",
        ];

        const { kinds, rulesSha256 } = await rulesOf(db, org, allButExpenses);

        expect(
          kinds.map(({ purpose, relationship, schedule, cause }) => ({
            purpose,
            relationship,
            schedule,
            cause,
          })),
        ).toEqual([
          {
            purpose: "expense_claim",
            relationship: null,
            schedule: null,
            cause: "no_reviewed_schedule",
          },
          {
            purpose: "expense_claim",
            relationship: "employee",
            schedule: "expense_claim.US.employee",
            cause: null,
          },
          {
            purpose: "expense_program",
            relationship: null,
            schedule: "expense_program.US",
            cause: null,
          },
          {
            purpose: "reimbursement_payment",
            relationship: null,
            schedule: "reimbursement_payment.US",
            cause: null,
          },
        ]);
        await expect(
          faultsOf(db, org, rulesSha256, allButExpenses),
        ).resolves.toEqual(["no_reviewed_schedule"]);
      }));

    it("refuses a Legal Entity or a kind that it does not know, a question about nothing and another organization", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        const other = await oneEntityTenant(db);
        await everyKindReviewed(db);
        const { rulesSha256 } = await rulesOf(db, org);
        const theirs = await rulesOf(db, other);

        for (const [entity, notUsed] of [
          [other.entity, NOT_USED],
          [randomUUID(), NOT_USED],
          [org.entity, null],
          [org.entity, [null]],
          [org.entity, ["support_cycle", null]],
          [org.entity, ["support_cycle", "support_cycle"]],
          [org.entity, ["suport_cycle"]],
          [org.entity, [...NOT_USED, ...Object.keys(CORE_KINDS)]],
        ] as const) {
          const scope = { tenant: org.tenant, entity };

          await expect(
            rulesText(db, scope, notUsed),
            String(notUsed),
          ).resolves.toBeNull();
          await expect(
            faultsOf(db, scope, rulesSha256, notUsed),
            String(notUsed),
          ).resolves.toEqual(["records_scope_unknown"]);
        }

        for (const sql of [
          `SELECT private.field_account_records_rules('${other.tenant}', '${other.entity}', '{}')`,
          `SELECT private.field_account_records_faults('${other.tenant}', '${other.entity}', '{${NOT_USED.join(",")}}', '${theirs.rulesSha256}')`,
        ]) {
          await entered(db, org.tenant);
          await expect(attempt(db, sql), sql).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }
      }));

    it("sees a period that was chosen while the start waited for its locks", () =>
      inTx(db, async () => {
        const org = await peopleOrg(db);
        await everyKindReviewed(db);
        const { rulesSha256 } = await rulesOf(db, org);
        await db.query("SELECT set_config('app.current_tenant_id', $1, TRUE)", [
          org.tenant,
        ]);

        const [scope, digest, who] = [
          [org.tenant, org.entity].map(escapeLiteral).join(", "),
          escapeLiteral(rulesSha256),
          [org.finance.user, org.finance.assignment, randomUUID()]
            .map(escapeLiteral)
            .join(", "),
        ];

        const [answer] = readQueryRows(
          await db.query(
            `INSERT INTO private.field_records_choices
               (tenant_id, legal_entity_id, schedule, version, schedule_version, keep_length, reason,
                effective_at, recorded_by, recorded_by_assignment_id, command_id)
             VALUES (${scope}, 'support_participant.US', 1, 1, 8, 'Meanwhile', clock_timestamp(), ${who});
             SELECT private.field_account_records_faults(${scope}, '{${NOT_USED.join(",")}}', ${digest}) AS faults`,
          ),
        );

        expect(answer?.faults).toEqual(["records_rules_changed"]);
      }));
  },
);
