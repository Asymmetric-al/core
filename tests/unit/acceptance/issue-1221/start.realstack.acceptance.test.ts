import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import {
  colleague,
  environment,
  FIRST_DAY,
  FIRST_INSTANT,
  ZONE,
  posted,
  scope,
  shadowOrg,
  prepared,
  resultFor,
} from "../issue-1219/opening-shadow-harness";
import {
  attempt,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";

import { migration } from "../issue-1217/records-harness";
import { MIGRATIONS } from "../issue-1218/opening-harness";
import { reviewed, sampleSchedules, startFacts } from "./start-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const denied = { outcome: "not_permitted_or_not_found" };

describe.skipIf(!ADMIN_URL)("AL-1221 starting Field Accounts", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("checks an operation without starting the accounts or disclosing an unknown operation", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const before = await storedRows(db, [org.tenant]);
      const { service, calls } = fieldAccountsFor(db, org.finance);
      const request = { ...scope(org), commandId: randomUUID() };
      await expect(service.readFieldAccountStart(request)).resolves.toEqual(
        denied,
      );
      expect(calls).toEqual(["read_field_account_start"]);
      await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
    }));

  it.each(MIGRATIONS)("protects started accounts from rollback of %s", (file) =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await sampleSchedules(db);
      const { command } = await reviewed(db, org);
      await expect(
        fieldAccountsFor(db, org.finance).service.startFieldAccounts(command),
      ).resolves.toMatchObject({ outcome: "applied" });
      await role(db, null);
      await expect(
        attempt(db, migration("rollback_", file)),
      ).resolves.toMatchObject({ ok: false, code: "23514" });
    }),
  );

  it("never starts from preparation, a comparison or a caller's assertion alone", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      const result = await resultFor(db, org, opening);

      expect(result.outcome).toBe("matches");

      const { service, calls } = fieldAccountsFor(db, org.finance);
      const before = await storedRows(db, [org.tenant]);

      const command = {
        ...scope(org),
        commandId: randomUUID(),
        readinessId: opening.manifestId,
        readinessSha256: result.resultSha256,
      };

      await expect(service.startFieldAccounts(command)).resolves.toEqual(
        denied,
      );

      for (const extra of [
        { approved: true },
        { proofClass: "synthetic" },
        { amount: 0 },
        { environment: "disposable" },
      ]) {
        await expect(
          service.startFieldAccounts({ ...command, ...extra }),
        ).resolves.toEqual({ outcome: "invalid" });
      }

      expect(calls).toEqual(["start_field_accounts"]);
      await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
    }));

  it("starts the whole cohort once at midnight and recovers the same receipt without replaying the sweep", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await sampleSchedules(db);
      await posted(db, org, [{ amount: 2000, fund: org.water }], {
        on: FIRST_DAY,
        at: FIRST_INSTANT,
      });
      await posted(db, org, [{ amount: 900, fund: org.loose }], {
        on: "2026-02-28",
        at: "2026-03-01T05:59:59.999999Z",
      });

      const { opening, command } = await reviewed(db, org);
      const { service } = fieldAccountsFor(db, org.finance);
      const lookup = { ...scope(org), commandId: command.commandId };

      await expect(startFacts(db, org)).resolves.toMatchObject({
        active: false,
        starts: 0,
        audits: 0,
        occurrences: 0,
        queued: 0,
        positions: null,
        manifest: null,
        cursor: null,
        working: 1,
        lines: 1,
      });

      const applied = await service.startFieldAccounts(command);
      await expect(
        service.getDoorway({ legalEntityId: org.entity }),
      ).resolves.toMatchObject({
        outcome: "found",
        doorway: {
          status: "practice_started",
          practice: [{ currency: "usd", throughDate: FIRST_DAY }],
        },
      });

      expect(applied).toMatchObject({
        outcome: "applied",
        receipt: {
          ...lookup,
          throughDate: FIRST_DAY,
          timeZone: ZONE,
          readinessId: command.readinessId,
          proofClass: "synthetic",
        },
      });

      if (applied.outcome !== "applied") {
        throw new Error("The start was not recorded");
      }

      expect(Date.parse(applied.receipt.startedAt)).toBe(
        Date.parse(FIRST_INSTANT),
      );
      await expect(startFacts(db, org)).resolves.toEqual({
        active: true,
        starts: 1,
        audits: 1,
        occurrences: 0,
        queued: 1,
        closes: 0,
        comparisons: 1,
        working: 0,
        lines: 0,
        manifest: opening.manifestId,
        cursor: 0,
        positions: { [org.x]: 0, [org.y]: 0 },
        faults: [],
      });

      const before = await storedRows(db, [org.tenant]);

      await expect(service.readFieldAccountStart(lookup)).resolves.toEqual({
        outcome: "found",
        receipt: applied.receipt,
      });
      await expect(service.startFieldAccounts(command)).resolves.toEqual({
        ...applied,
        outcome: "exact_replay",
      });
      await expect(
        service.startFieldAccounts({
          ...command,
          readinessSha256: "a".repeat(64),
        }),
      ).resolves.toEqual({ outcome: "semantic_conflict" });
      await expect(
        service.startFieldAccounts({ ...command, commandId: randomUUID() }),
      ).resolves.toEqual({ outcome: "already_started" });
      await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
    }));

  it("keeps a review private to its assignment and its sample database, including after a restore", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const other = await colleague(db, org);

      await sampleSchedules(db);

      const { command } = await reviewed(db, org);
      const { service } = fieldAccountsFor(db, org.finance);

      await expect(
        fieldAccountsFor(db, other).service.startFieldAccounts(command),
      ).resolves.toEqual(denied);

      for (const kind of ["production", "shared"]) {
        await db.query("SAVEPOINT environment");
        await environment(db, kind);
        await expect(service.startFieldAccounts(command)).resolves.toEqual(
          denied,
        );
        await expect(startFacts(db, org)).resolves.toMatchObject({
          starts: 0,
          audits: 0,
        });
        await db.query("ROLLBACK TO environment");
      }

      const applied = await service.startFieldAccounts(command);
      await expect(
        service.getDoorway({ legalEntityId: org.entity }),
      ).resolves.toMatchObject({
        outcome: "found",
        doorway: {
          status: "practice_started",
          practice: [{ currency: "usd", throughDate: FIRST_DAY }],
        },
      });
      expect(applied.outcome).toBe("applied");

      await role(db, null);
      await db.query("SET LOCAL TIME ZONE 'Asia/Bangkok'");
      await expect(service.startFieldAccounts(command)).resolves.toEqual({
        ...applied,
        outcome: "exact_replay",
      });

      await environment(db, "production");
      await expect(startFacts(db, org)).resolves.toMatchObject({
        starts: 1,
        active: false,
        positions: null,
        cursor: null,
        manifest: null,
      });
      await expect(service.startFieldAccounts(command)).resolves.toEqual(
        denied,
      );
      await expect(
        service.readFieldAccountStart({
          ...scope(org),
          commandId: command.commandId,
        }),
      ).resolves.toEqual(denied);
    }));
});
