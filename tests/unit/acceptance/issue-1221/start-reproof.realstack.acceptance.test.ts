import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { openAccount } from "../issue-1140/occurrences-harness";
import { source } from "../issue-1144/support-sources-harness";
import { publish } from "../issue-1153/support-publication-harness";
import {
  migration,
  plantSchedule,
  takingPart,
} from "../issue-1217/records-harness";
import {
  scope,
  link,
  otherPolicy,
  FIRST_DAY,
  shadowOrg,
  posted,
  withdrawn,
} from "../issue-1219/opening-shadow-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";

import {
  START,
  review,
  reviewed,
  sampleSchedules,
  startFacts,
} from "./start-harness";

const READINESS = "20270357366929_al1220_field_account_readiness.sql";
const CORRECTIONS = "20270357366931_al1222_opening_corrections.sql";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1221 rechecking what Finance reviewed", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it.each([null, "hidden"])(
    "allows a start without publishing (choice %s) and recovers it after a later choice",
    (profile) =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await sampleSchedules(db);

        if (profile) {
          await publish(db, org.finance, org.entity, profile);
        }

        const { command } = await reviewed(db, org);
        const { service } = fieldAccountsFor(db, org.finance);
        const receipt = await service.startFieldAccounts(command);
        expect(receipt.outcome).toBe("applied");
        await publish(db, org.finance, org.entity, "activity_only");
        await expect(
          service.readFieldAccountStart({
            ...scope(org),
            commandId: command.commandId,
          }),
        ).resolves.toEqual({ ...receipt, outcome: "found" });
        await expect(service.startFieldAccounts(command)).resolves.toEqual({
          ...receipt,
          outcome: "exact_replay",
        });
        await expect(startFacts(db, org)).resolves.toMatchObject({
          starts: 1,
          audits: 1,
        });
      }),
  );

  it.each(["activity_only", "balance_and_activity", "hidden"])(
    "requires a fresh review even after selecting %s again",
    (profile) =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        await sampleSchedules(db);
        await plantSchedule(db, "support_publication");
        await publish(db, org.finance, org.entity, profile);
        const { command, opening, shadowId } = await reviewed(db, org);
        const { service } = fieldAccountsFor(db, org.finance);
        const before = await startFacts(db, org);
        await publish(db, org.finance, org.entity, profile);
        await expect(service.startFieldAccounts(command)).resolves.toEqual({
          outcome: "blocked",
          cause: "publication_changed",
        });
        await expect(startFacts(db, org)).resolves.toEqual(before);
        await expect(service.readReadiness(scope(org))).resolves.toMatchObject({
          publication: { profile, version: 2 },
          changes: ["publication_changed"],
        });
        const current = await review(db, org, opening.manifestId, shadowId, 1);
        await expect(
          service.startFieldAccounts(current),
        ).resolves.toMatchObject({
          outcome: "applied",
        });
      }),
  );

  it("keeps the records check for a visible view and releases it when Finance turns the view off and reviews again", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await sampleSchedules(db);
      await publish(db, org.finance, org.entity, "activity_only");
      const { command, opening, shadowId } = await reviewed(db, org);
      const { service } = fieldAccountsFor(db, org.finance);
      await expect(service.startFieldAccounts(command)).resolves.toEqual({
        outcome: "blocked",
        cause: "no_reviewed_schedule",
      });
      await publish(db, org.finance, org.entity, "hidden");
      await expect(service.startFieldAccounts(command)).resolves.toEqual({
        outcome: "blocked",
        cause: "publication_changed",
      });
      const current = await review(db, org, opening.manifestId, shadowId, 1);
      await expect(service.startFieldAccounts(current)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("requires current records schedules, a complete cohort, unchanged links and policy and the same entity grant", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const { command, opening, shadowId } = await reviewed(db, org);
      const { service } = fieldAccountsFor(db, org.finance);

      await expect(service.startFieldAccounts(command)).resolves.toEqual({
        outcome: "blocked",
        cause: "no_reviewed_schedule",
      });
      await sampleSchedules(db);
      await expect(service.startFieldAccounts(command)).resolves.toEqual({
        outcome: "blocked",
        cause: "records_rules_changed",
      });
      const current = await review(db, org, opening.manifestId, shadowId, 1);

      await role(db, null);
      await db.query("SAVEPOINT sealed");
      await link(db, org, org.x, source("fund", org.loose));
      await expect(service.startFieldAccounts(current)).resolves.toEqual({
        outcome: "blocked",
        cause: "links_changed",
      });
      await db.query("ROLLBACK TO sealed");
      await openAccount(db, org, "Additional account", { first: false });
      await expect(service.startFieldAccounts(current)).resolves.toMatchObject({
        outcome: "blocked",
      });
      await db.query("ROLLBACK TO sealed");
      await otherPolicy(db, org);
      await expect(service.startFieldAccounts(current)).resolves.toMatchObject({
        outcome: "blocked",
      });
      await db.query("ROLLBACK TO sealed");
      await db.query(
        "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id=$1",
        [org.finance.assignment],
      );
      await expect(service.startFieldAccounts(current)).resolves.toEqual({
        outcome: "not_permitted_or_not_found",
      });
      await expect(startFacts(db, org)).resolves.toMatchObject({
        starts: 0,
        audits: 0,
        active: false,
      });
      await db.query("ROLLBACK TO sealed");
      await expect(service.startFieldAccounts(current)).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(
        service.readSupportCycles(scope(org)),
      ).resolves.toMatchObject({
        outcome: "found",
        answer: {
          cycle: {
            review: {
              accounts: 2,
              startsOn: FIRST_DAY,
              audit: {
                openingManifestId: opening.manifestId,
                openingBasis: "no_prior_position",
              },
            },
          },
        },
      });
    }));

  it("blocks a new reader even when the opening, assignment and gifts still match", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await sampleSchedules(db);
      const { command } = await reviewed(db, org);

      await role(db, null);

      const { rows } = await db.query(
        "SELECT support_assignment_id AS id FROM private.field_accounts WHERE tenant_id=$1 AND id=$2",
        [org.tenant, org.x],
      );

      await takingPart(db, org, readText(readRow(rows[0]).id));

      await expect(
        fieldAccountsFor(db, org.finance).service.startFieldAccounts(command),
      ).resolves.toEqual({ outcome: "blocked", cause: "readers_changed" });
      await expect(startFacts(db, org)).resolves.toMatchObject({
        active: false,
        starts: 0,
        audits: 0,
      });
    }));

  it("refuses a different schema generation, a withdrawn opening and a replaced review even on the same day", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await sampleSchedules(db);
      const { command, opening, shadowId } = await reviewed(db, org);
      const { service } = fieldAccountsFor(db, org.finance);

      await role(db, null);
      await db.query("SAVEPOINT reviewed");
      await db.query(
        "ALTER TABLE private.field_account_starts ADD COLUMN changed text",
      );
      await expect(service.startFieldAccounts(command)).resolves.toEqual({
        outcome: "blocked",
        cause: "generation_changed",
      });
      await db.query("ROLLBACK TO reviewed");
      await withdrawn(db, org);
      await expect(service.startFieldAccounts(command)).resolves.toMatchObject({
        outcome: "blocked",
      });
      await db.query("ROLLBACK TO reviewed");

      const next = await review(db, org, opening.manifestId, shadowId, 1);

      await expect(service.startFieldAccounts(command)).resolves.toEqual({
        outcome: "blocked",
        cause: "review_not_current",
      });
      await expect(startFacts(db, org)).resolves.toMatchObject({
        active: false,
        starts: 0,
        audits: 0,
      });
      await expect(service.startFieldAccounts(next)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("rolls back the sweep and cleanup with the transaction and refuses any edit or rollback after a start", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await sampleSchedules(db);
      await posted(db, org, [{ amount: 2100, fund: org.water }]);
      const { command } = await reviewed(db, org);
      const { service } = fieldAccountsFor(db, org.finance);
      const before = await startFacts(db, org);
      await db.query("SAVEPOINT reviewed");
      const recorded = await service.startFieldAccounts(command);

      expect(recorded.outcome).toBe("applied");
      await db.query("ROLLBACK TO reviewed");
      await expect(startFacts(db, org)).resolves.toEqual(before);
      await expect(service.startFieldAccounts(command)).resolves.toMatchObject({
        outcome: "applied",
      });

      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(
        attempt(db, migration("rollback_", START)),
      ).resolves.toMatchObject({ ok: false, code: "23514" });

      for (const action of [
        "DELETE FROM private.field_account_starts",
        "UPDATE private.field_account_starts SET captured_cursor=0",
        "TRUNCATE private.field_account_starts",
      ]) {
        await expect(attempt(db, action)).resolves.toMatchObject({ ok: false });
      }

      await db.query(
        "UPDATE authz.memberships SET is_active=false WHERE id=$1",
        [org.finance.assignment],
      );
      const denied = { outcome: "not_permitted_or_not_found" };

      await expect(service.startFieldAccounts(command)).resolves.toEqual(
        denied,
      );
      await expect(
        service.readFieldAccountStart({
          ...scope(org),
          commandId: command.commandId,
        }),
      ).resolves.toEqual(denied);
      await expect(startFacts(db, org)).resolves.toMatchObject({
        starts: 1,
        audits: 1,
        queued: 1,
      });
    }));

  it("restores the old private start and opening interfaces on an unused inverse, then reapplies cleanly", () =>
    inTx(db, async () => {
      const before = await catalogOf(db);
      await db.query(migration("rollback_", CORRECTIONS));
      await db.query(migration("rollback_", START));

      const { rows } = await db.query(
        "SELECT to_regclass('private.field_account_starts') AS table_name,(SELECT started_at FROM private.field_accounts_started_at(gen_random_uuid(),gen_random_uuid(),'usd')) AS start",
      );

      expect(rows).toEqual([{ table_name: null, start: null }]);
      await db.query(migration("rollback_", READINESS));
      const security = await db.query("SHOW row_security");
      expect(security.rows).toEqual([{ row_security: "on" }]);
      await db.query(migration("", READINESS));
      await db.query(migration("", START));
      await db.query(migration("", CORRECTIONS));
      await expect(catalogOf(db)).resolves.toEqual(before);
    }));
});
