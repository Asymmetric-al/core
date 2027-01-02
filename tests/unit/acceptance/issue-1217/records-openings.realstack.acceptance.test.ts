import { linkDonorLogin } from "../issue-1184/expense-claim-harness";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { adding, missionary } from "../issue-1133/people-harness";
import {
  savePerson,
  supportRoles,
  withdrawAccess,
} from "../issue-1139/support-roles-harness";
import {
  ALL_ON,
  choosing,
  saveUpdates,
} from "../issue-1139/support-updates-harness";
import { openAccount } from "../issue-1140/occurrences-harness";
import { source } from "../issue-1144/support-sources-harness";
import { posted as postedToday } from "../issue-1218/opening-harness";
import {
  FIRST_DAY,
  ZONE,
  begun,
  continued,
  link,
  movedWithoutMoney,
  posted,
  shadowOrg,
  stopLink,
  withdrawn,
  workedThrough,
} from "../issue-1219/opening-shadow-harness";
import type { OwnScope, Scope } from "../issue-1219/opening-shadow-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  answersAfter,
  held,
  kindOf,
  listOf,
  plantSchedule,
  startsOf,
  statesAfter,
  takingPart,
  timeOf,
  utcMoment,
} from "./records-harness";

const OPENINGS = "opening_manifest";
const COMPARISONS = "opening_shadow";
const WORK = "opening_shadow_work";
const CHOICES = "support_notice_choice";

const WEEK = { unit: "day", floor: 7, lengths: [7] };
const LATER_DAY = "2026-03-08";

async function alsoInEuros(db: Client, { tenant }: Scope, account: string) {
  await role(db, null);
  await db.query(
    `WITH euro AS (
       INSERT INTO private.field_account_default_currencies
         (tenant_id, legal_entity_id, version, currency, effective_from, confirmed_by,
          confirmed_by_assignment_id, command_id)
       SELECT tenant_id, legal_entity_id, 2, 'eur', now(), confirmed_by,
              confirmed_by_assignment_id, gen_random_uuid()
         FROM private.field_account_default_currencies WHERE tenant_id = $1
       RETURNING tenant_id, legal_entity_id)
     INSERT INTO private.field_accounts
       (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
     SELECT e.tenant_id, e.legal_entity_id, a.support_assignment_id, 'eur', 2
       FROM euro AS e JOIN private.field_accounts AS a ON a.id = $2`,
    [tenant, account],
  );
}

async function opened(
  db: Client,
  org: Pick<OwnScope, "entity" | "finance">,
  { currency = "usd", day = FIRST_DAY, version = 0 } = {},
) {
  const { service } = fieldAccountsFor(db, org.finance);
  const scope = { legalEntityId: org.entity, currency, throughDate: day };
  const review = await service.reviewOpening(scope);

  if (review.outcome !== "reviewed") {
    throw new Error(JSON.stringify(review));
  }

  const saved = await service.prepareOpening({
    ...scope,
    expectedVersion: version,
    reviewedSha256: review.reviewedSha256,
    stated: true,
    commandId: randomUUID(),
  });

  if (saved.outcome !== "applied") {
    throw new Error(JSON.stringify(saved));
  }

  return saved;
}

async function timesOf(
  db: Client,
  { tenant }: Scope,
  table: string,
  time: string,
) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT currency || ':' || version AS key, ${utcMoment(time)} AS at
       FROM private.${table} WHERE tenant_id = $1`,
    [tenant],
  );

  return Object.fromEntries(
    readRows(rows).map(({ key, at }) => [readText(key), readText(at)]),
  );
}

async function assignmentOf(db: Client, account: string) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT support_assignment_id AS id FROM private.field_accounts WHERE id = $1",
    [account],
  );

  return readText(readRow(rows[0]).id);
}

async function startOnly(
  db: Client,
  { tenant, entity }: Scope,
  currency: string,
) {
  await role(db, null);
  await db.query(
    `CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
       p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
       OUT started_at timestamptz, OUT cutover_zone text)
     RETURNS record LANGUAGE sql STABLE SET search_path = '' AS $$
       SELECT '2026-03-01T06:00:00Z'::timestamptz, '${ZONE}'::text
        WHERE (p_tenant_id, p_legal_entity_id, p_currency) = ('${tenant}', '${entity}', '${currency}') $$`,
  );
}

async function levelOf(
  db: Client,
  worker: string,
  level: string,
  levelSource: string,
) {
  await role(db, null);
  await db.query(
    `UPDATE public.parties SET security_level = $2, security_level_source = $3
      WHERE id = (SELECT party_id FROM public.missionaries WHERE id = $1)`,
    [worker, level, levelSource],
  );
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1217 the records of an opening, of its comparison and of who gets updates",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const withheldFrom = async (org: OwnScope, purpose: string) => {
      const { records } = await listOf(db, org.finance, org.entity, purpose);

      return Object.fromEntries(
        records.map(({ key, withheld }) => [key, withheld]),
      );
    };

    it("starts the period of an opening when the next one of its currency replaces or discards it", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await alsoInEuros(db, org, org.y);
        await opened(db, org);
        await opened(db, org, { currency: "eur" });
        await opened(db, org, { version: 1, day: LATER_DAY });
        await withdrawn(db, org, 2);

        const at = await timesOf(
          db,
          org,
          "field_account_opening_manifests",
          "recorded_at",
        );

        await expect(startsOf(db, org, OPENINGS)).resolves.toEqual({
          "eur:1": null,
          "usd:1": at["usd:2"],
          "usd:2": at["usd:3"],
          "usd:3": null,
        });

        const { records } = await listOf(db, org.finance, org.entity, OPENINGS);

        expect(
          records.map(
            ({
              key,
              recordedAt,
              rule,
              number,
              currency,
              labels,
              supportAssignments,
            }) => ({
              key,
              recordedAt,
              rule,
              number,
              currency,
              labels,
              supportAssignments,
            }),
          ),
        ).toEqual([
          {
            key: "usd:3",
            recordedAt: at["usd:3"],
            rule: "withdrawn",
            number: 3,
            currency: "usd",
            labels: [],
            supportAssignments: 0,
          },
          {
            key: "usd:2",
            recordedAt: at["usd:2"],
            rule: "prepared",
            number: 2,
            currency: "usd",
            labels: ["Ana and Bo, Tirana", "Water project"],
            supportAssignments: 2,
          },
          {
            key: "eur:1",
            recordedAt: at["eur:1"],
            rule: "prepared",
            number: 1,
            currency: "eur",
            labels: ["Water project"],
            supportAssignments: 1,
          },
          {
            key: "usd:1",
            recordedAt: at["usd:1"],
            rule: "prepared",
            number: 1,
            currency: "usd",
            labels: ["Ana and Bo, Tirana", "Water project"],
            supportAssignments: 2,
          },
        ]);

        await expect(kindOf(db, org.finance, OPENINGS)).resolves.toMatchObject({
          family: "support",
          startsFrom: "replaced",
          refersTo: ["activity_log", "gifts", "processor_records"],
          total: 4,
          states: { needs_review: 4 },
          causes: { no_reviewed_schedule: 4 },
        });
      }));

    it("starts the period of a comparison when the next one replaces it, and counts working data only while it is there", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const opening = await opened(db, org);

        const gift = await posted(db, org, [
          { amount: 5000, missionary: org.worker },
        ]);

        const working = async () => {
          const {
            family,
            total,
            held: heldOnes,
            coverage,
          } = await kindOf(db, org.finance, WORK);

          return { family, total, held: heldOnes, coverage };
        };

        const none = { family: "working", total: 0, held: 0, coverage: {} };
        const one = { ...none, total: 1, coverage: { not_applicable: 1 } };

        const first = await begun(db, org, opening);
        await expect(working()).resolves.toEqual(none);
        await continued(db, org, org.finance, first);
        await expect(working()).resolves.toEqual(one);

        const second = await begun(db, org, opening, { expectedVersion: 1 });
        await expect(working()).resolves.toEqual(none);
        await workedThrough(db, org, second);
        await expect(working()).resolves.toEqual(one);

        await movedWithoutMoney(db, org, gift, org.water);
        const third = await begun(db, org, opening, { expectedVersion: 2 });
        await workedThrough(db, org, third);
        await expect(working()).resolves.toEqual(one);

        const at = await timesOf(
          db,
          org,
          "field_account_opening_shadows",
          "started_at",
        );

        const { records } = await listOf(
          db,
          org.finance,
          org.entity,
          COMPARISONS,
        );

        expect(
          records.map(
            ({
              key,
              recordedAt,
              startedAt,
              rule,
              number,
              currency,
              labels,
              supportAssignments,
            }) => ({
              key,
              recordedAt,
              startedAt,
              rule,
              number,
              currency,
              labels,
              supportAssignments,
            }),
          ),
        ).toEqual(
          [
            {
              key: "usd:3",
              recordedAt: at["usd:3"],
              startedAt: null,
              rule: "differs",
              number: 3,
            },
            {
              key: "usd:2",
              recordedAt: at["usd:2"],
              startedAt: at["usd:3"],
              rule: "matches",
              number: 2,
            },
            {
              key: "usd:1",
              recordedAt: at["usd:1"],
              startedAt: at["usd:2"],
              rule: "not_finished",
              number: 1,
            },
          ].map((known) => ({
            ...known,
            currency: "usd",
            labels: ["Ana and Bo, Tirana", "Water project"],
            supportAssignments: 2,
          })),
        );

        await expect(
          kindOf(db, org.finance, COMPARISONS),
        ).resolves.toMatchObject({
          family: "decisions",
          startsFrom: "replaced",
          refersTo: ["activity_log", "gifts"],
          total: 3,
          states: { needs_review: 3 },
          causes: { no_reviewed_schedule: 3 },
        });
      }));

    it("lets the period of a replaced opening or comparison end only until its Legal Entity and currency start", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await alsoInEuros(db, org, org.y);

        const second = {
          ...org,
          entity: await addEntity(db, org.tenant),
        };

        await grantAllEntities(db, org.finance);
        await openAccount(db, second, "Second entity");
        await db.query(
          "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE tenant_id = $1",
          [org.tenant, ZONE],
        );

        for (const { where, currency } of [
          { where: org, currency: "usd" },
          { where: org, currency: "eur" },
          { where: second, currency: "usd" },
        ]) {
          await begun(db, where, await opened(db, where, { currency }), {
            currency,
          });
          await begun(
            db,
            where,
            await opened(db, where, { currency, version: 1, day: LATER_DAY }),
            { currency, expectedVersion: 1 },
          );
        }

        for (const purpose of [OPENINGS, COMPARISONS]) {
          await plantSchedule(db, purpose, WEEK);
          await expect(
            statesAfter(db, org, purpose, "8 days"),
            purpose,
          ).resolves.toEqual({
            "eur:1": "period_over",
            "eur:2": "not_started",
            "usd:1": "period_over",
            "usd:2": "not_started",
          });
        }

        await startOnly(db, org, "usd");

        for (const purpose of [OPENINGS, COMPARISONS]) {
          await expect(
            statesAfter(db, org, purpose, "8 days"),
            purpose,
          ).resolves.toEqual({
            "eur:1": "period_over",
            "eur:2": "not_started",
            "usd:1": "kept",
            "usd:2": "not_started",
          });
          await expect(
            statesAfter(db, second, purpose, "8 days"),
            purpose,
          ).resolves.toEqual({
            "usd:1": "period_over",
            "usd:2": "not_started",
          });
        }
      }));

    it("holds an opening and a comparison with a hold on one support assignment they list, and never the working data", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await posted(db, org, [{ amount: 5000, missionary: org.worker }]);
        await begun(db, org, await opened(db, org));

        const added = await openAccount(db, org, "Added later", {
          first: false,
        });

        const latest = await begun(
          db,
          org,
          await opened(db, org, { version: 1 }),
          { expectedVersion: 1 },
        );

        await continued(db, org, org.finance, latest);
        await held(db, org, {
          supportAssignmentId: await assignmentOf(db, added),
        });

        const heldOnes = async (purpose: string) =>
          Object.fromEntries(
            Object.entries(await answersAfter(db, org, purpose)).map(
              ([key, answer]) => [key, answer.held],
            ),
          );

        const newestOnly = { "usd:1": false, "usd:2": true };

        await expect(heldOnes(OPENINGS)).resolves.toEqual(newestOnly);
        await expect(heldOnes(COMPARISONS)).resolves.toEqual(newestOnly);
        await expect(heldOnes(WORK)).resolves.toEqual({ "usd:2": false });
      }));

    it("names up to three support assignments of a record, and from the fourth on says only how many", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await openAccount(db, org, "Third", { first: false });
        await opened(db, org);
        await openAccount(db, org, "Fourth", { first: false });
        await opened(db, org, { version: 1 });

        const { records } = await listOf(db, org.finance, org.entity, OPENINGS);

        expect(
          records.map(({ key, labels, supportAssignments }) => ({
            key,
            labels,
            supportAssignments,
          })),
        ).toEqual([
          { key: "usd:2", labels: [], supportAssignments: 4 },
          {
            key: "usd:1",
            labels: ["Ana and Bo, Tirana", "Third", "Water project"],
            supportAssignments: 3,
          },
        ]);
      }));

    it("leaves an opening and its comparison out of an ordinary copy when they list the Field Account of a protected person, and gives no names", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await begun(db, org, await opened(db, org));
        await takingPart(db, org, await assignmentOf(db, org.x), "high_risk");

        for (const purpose of [OPENINGS, COMPARISONS]) {
          const { records } = await listOf(
            db,
            org.finance,
            org.entity,
            purpose,
          );

          expect(records, purpose).toMatchObject([
            {
              coverage: "restricted_separate_package_required",
              withheld: "protected_person",
              labels: [],
              supportAssignments: 2,
            },
          ]);
        }
      }));

    it("leaves a comparison out of an ordinary copy when an amount it leaves out belongs to the fund of a protected or unreviewed worker, and not the opening, whose text names no such fund", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const hidden = { level: "high_risk", alias: "Kofi" };
        const earlier = await addMissionary(db, org, "Ada Hidden", hidden);
        const earlierFund = await addFund(db, org, "Ada", earlier);
        const since = await addMissionary(db, org, "Ben Hidden", hidden);
        const sinceFund = await addFund(db, org, "Ben", since);

        await postedToday(db, org, [{ amount: 300, fund: org.loose }]);
        await posted(db, org, [{ amount: 400, fund: org.loose }]);
        await workedThrough(
          db,
          org,
          await begun(db, org, await opened(db, org)),
        );

        await link(db, org, org.y, source("fund", earlierFund));
        await stopLink(db, org, source("fund", earlierFund, 1));
        await postedToday(db, org, [{ amount: 700, fund: earlierFund }]);
        const opening = await opened(db, org, { version: 1 });
        await workedThrough(
          db,
          org,
          await begun(db, org, opening, { expectedVersion: 1 }),
        );

        await posted(db, org, [{ amount: 900, fund: sinceFund }]);
        await workedThrough(
          db,
          org,
          await begun(db, org, opening, { expectedVersion: 2 }),
        );
        await role(db, null);

        const { rows } = await db.query(
          `SELECT version::int AS version, strpos(content, $2) > 0 AS loose, strpos(content, $3) > 0 AS workers
             FROM private.field_account_opening_manifests WHERE tenant_id = $1 ORDER BY version`,
          [org.tenant, org.loose, earlierFund],
        );

        expect(readRows(rows)).toEqual([
          { version: 1, loose: true, workers: false },
          { version: 2, loose: true, workers: false },
        ]);

        for (const { level, levelSource, reason } of [
          {
            level: "high_risk",
            levelSource: "manual",
            reason: "protected_person",
          },
          {
            level: "standard",
            levelSource: "unreviewed_default",
            reason: "protection_level_not_reviewed",
          },
          { level: "standard", levelSource: "manual", reason: null },
        ]) {
          await levelOf(db, earlier, level, levelSource);
          await levelOf(db, since, level, levelSource);
          await expect(withheldFrom(org, OPENINGS)).resolves.toEqual({
            "usd:1": null,
            "usd:2": null,
          });
          await expect(withheldFrom(org, COMPARISONS)).resolves.toEqual({
            "usd:1": null,
            "usd:2": null,
            "usd:3": reason,
          });
        }
      }));

    it("finds the openings, comparisons and working data of the Legal Entity that is asked for, and of no other", () =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const other = await shadowOrg(db);
        const empty = await addEntity(db, org.tenant);

        for (const each of [org, other]) {
          await posted(db, each, [{ amount: 5000, missionary: each.worker }]);
          const opening = await opened(db, each);
          await continued(
            db,
            each,
            each.finance,
            await begun(db, each, opening),
          );
        }

        await workedThrough(
          db,
          other,
          await begun(db, other, await opened(db, other, { version: 1 }), {
            expectedVersion: 1,
          }),
        );

        const keysOf = async (scope: OwnScope, purpose: string) =>
          Object.keys(await answersAfter(db, scope, purpose)).toSorted();

        for (const { purpose, theirs } of [
          { purpose: OPENINGS, theirs: ["usd:1", "usd:2"] },
          { purpose: COMPARISONS, theirs: ["usd:1", "usd:2"] },
          { purpose: WORK, theirs: ["usd:2"] },
        ]) {
          await expect(keysOf(org, purpose), purpose).resolves.toEqual([
            "usd:1",
          ]);
          await expect(keysOf(other, purpose), purpose).resolves.toEqual(
            theirs,
          );

          for (const entity of [empty, other.entity]) {
            await expect(
              keysOf({ ...org, entity }, purpose),
              purpose,
            ).resolves.toEqual([]);
          }
        }
      }));

    it("starts the period of a choice of who gets updates with the next one for the same login and support assignment, or when the access ends", () =>
      inTx(db, async () => {
        const org = await supportRoles(db);
        const { finance, reader, spouse, teammate, x, y } = org;

        for (const access of [
          adding(y, reader.worker, { associate: false }),
          adding(x, spouse.worker, { associate: false }),
        ]) {
          await savePerson(db, finance, access);
        }

        const chosen = async (
          supportAssignmentId: string,
          { assignment }: { assignment: string },
          version = 0,
        ) => {
          const body = choosing(supportAssignmentId, assignment, {
            expectedVersion: version,
            updates: ALL_ON,
          });

          await saveUpdates(db, finance, body);

          return body.commandId;
        };

        const first = await chosen(x, reader);
        const elsewhere = await chosen(y, reader);
        const spouses = await chosen(x, spouse);
        const teammates = await chosen(y, teammate);
        const next = await chosen(x, reader, 1);

        const effectiveAt = async (commandId: string) =>
          await timeOf(
            db,
            "private.field_support_update_choices",
            "command_id",
            commandId,
            "effective_at",
          );

        const others = {
          [elsewhere]: null,
          [spouses]: null,
          [teammates]: null,
          [first]: await effectiveAt(next),
        };

        await expect(startsOf(db, org, CHOICES)).resolves.toEqual({
          ...others,
          [next]: null,
        });

        await withdrawAccess(db, finance, x, reader);
        await role(db, null);

        const { rows } = await db.query(
          `SELECT ${utcMoment("withdrawn_at")} AS at FROM authz.assignment_support_grants
            WHERE membership_id = $1 AND support_assignment_id = $2`,
          [reader.assignment, x],
        );

        await expect(startsOf(db, org, CHOICES)).resolves.toEqual({
          ...others,
          [next]: readText(readRow(rows[0]).at),
        });

        await plantSchedule(db, CHOICES, WEEK);
        await expect(statesAfter(db, org, CHOICES, "8 days")).resolves.toEqual({
          [elsewhere]: "not_started",
          [spouses]: "not_started",
          [teammates]: "not_started",
          [first]: "period_over",
          [next]: "period_over",
        });

        await savePerson(
          db,
          finance,
          adding(x, reader.worker, { associate: false }),
        );
        await expect(startsOf(db, org, CHOICES)).resolves.toEqual({
          ...others,
          [next]: null,
        });
      }));

    it("shows whose support assignment a choice of who gets updates is about, and no name when the login belongs to a protected person", () =>
      inTx(db, async () => {
        const org = await supportRoles(db);
        const { finance, reader, x, y } = org;
        const guest = await missionary(db, org);

        await savePerson(
          db,
          finance,
          adding(y, guest.worker, { associate: false }),
        );
        await saveUpdates(db, finance, choosing(x, reader.assignment));
        await saveUpdates(db, finance, choosing(y, guest.assignment));
        await role(db, null);
        await db.query(
          `UPDATE public.parties SET public_alias = 'Kofi', security_level = 'high_risk'
            WHERE id = $1`,
          [guest.party],
        );

        const { records } = await listOf(db, finance, org.entity, CHOICES);

        expect(records).toMatchObject([
          {
            number: 1,
            currency: null,
            rule: null,
            labels: [],
            supportAssignments: 1,
            withheld: "protected_person",
          },
          {
            number: 1,
            currency: null,
            rule: null,
            labels: ["Assignment X"],
            supportAssignments: 1,
            withheld: null,
          },
        ]);

        await expect(kindOf(db, finance, CHOICES)).resolves.toMatchObject({
          family: "decisions",
          startsFrom: "choice_ended",
          refersTo: ["activity_log"],
          total: 2,
          states: { needs_review: 2 },
          causes: { no_reviewed_schedule: 2 },
        });

        const second = await addEntity(db, org.tenant);

        await expect(
          answersAfter(db, { ...org, entity: second }, CHOICES),
        ).resolves.toEqual({});
        await role(db, null);
        const protectedWorker = await missionary(db, org, "restricted");
        await linkDonorLogin(
          db,
          org.tenant,
          reader.user,
          protectedWorker.party,
        );

        for (const purpose of ["support_access", CHOICES] as const) {
          const page = await listOf(db, finance, org.entity, purpose);
          expect(
            page.records.filter((row) => row.withheld === "protected_person"),
          ).toHaveLength(2);
        }
      }));
  },
);
