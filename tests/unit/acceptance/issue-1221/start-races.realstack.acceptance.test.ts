import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import {
  runWorker,
  stateOf,
  withSessions,
} from "../issue-1144/cutover-gifts-harness";
import { committed } from "../issue-1144/support-sources-harness";
import { publish } from "../issue-1153/support-publication-harness";
import { commitAsCaller } from "../issue-1218/opening-harness";
import { posted, shadowOrg, scope } from "../issue-1219/opening-shadow-harness";
import type { ShadowOrg } from "../issue-1219/opening-shadow-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";

import { reviewed, sampleSchedules, startFacts } from "./start-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Command = Awaited<ReturnType<typeof reviewed>>["command"];

async function afterReview(
  db: Client,
  run: (
    org: ShadowOrg,
    command: Command,
    first: Client,
    second: Client,
  ) => Promise<void>,
) {
  const org = await committed(db, () => shadowOrg(db));

  let schedules: string | null = null;

  try {
    schedules = await committed(db, async () => {
      await sampleSchedules(db);

      const { rows } = await db.query(
        "SELECT pg_current_xact_id()::xid::text AS xid",
      );

      return readText(readRow(rows[0]).xid);
    });

    const { command } = await committed(db, () => reviewed(db, org));

    await withSessions(async (first, second) => {
      await first.query("BEGIN");
      await second.query("BEGIN");
      await run(org, command, first, second);
    });
  } finally {
    await removeTenantsAndLogins(db, {
      tenants: [org.tenant],
      users: [org.finance.user],
    });
    await committed(db, async () => {
      await role(db, null);
      await db.query(
        "ALTER TABLE private.field_records_schedules DISABLE TRIGGER field_records_schedules_no_mutate",
      );
      await db.query(
        "DELETE FROM private.field_records_schedules WHERE kept_because = 'Fixture, not a law.' AND xmin=$1::xid",
        [schedules],
      );
      await db.query(
        "ALTER TABLE private.field_records_schedules ENABLE ALWAYS TRIGGER field_records_schedules_no_mutate",
      );
    });
  }
}

describe.skipIf(!ADMIN_URL)(
  "AL-1221 the last posting before the start and the first one after it",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("waits for a concurrent publication save and rolls back the whole start when that save commits", () =>
      afterReview(db, async (org, command, finance, start) => {
        const before = await startFacts(db, org);
        await publish(finance, org.finance, org.entity, "hidden");
        const pid = await pidOf(start);

        const waiting = fieldAccountsFor(
          start,
          org.finance,
        ).service.startFieldAccounts(command);

        const waited = await blockedBy(db, pid);
        await commitAsCaller(finance);
        await expect(waiting).resolves.toEqual({
          outcome: "blocked",
          cause: "publication_changed",
        });
        expect(waited).toBe(true);
        await commitAsCaller(start);
        await expect(startFacts(db, org)).resolves.toEqual(before);
      }));

    it("holds the publication choice through commit and then lets Finance save a new one", () =>
      afterReview(db, async (org, command, start, finance) => {
        await expect(
          fieldAccountsFor(start, org.finance).service.startFieldAccounts(
            command,
          ),
        ).resolves.toMatchObject({ outcome: "applied" });
        const pid = await pidOf(finance);
        const saving = publish(finance, org.finance, org.entity, "hidden");
        const waited = await blockedBy(db, pid);
        await commitAsCaller(start);
        await expect(saving).resolves.toBe(1);
        await commitAsCaller(finance);
        expect(waited).toBe(true);
        await expect(startFacts(db, org)).resolves.toMatchObject({
          starts: 1,
          audits: 1,
          active: true,
        });
      }));

    it("waits for the earlier writer, sees its now-committed gift and refuses the stale comparison", () =>
      afterReview(db, async (org, command, giving, start) => {
        const { gift } = await posted(giving, org, [
          { amount: 1200, fund: org.water },
        ]);

        await giving.query("SET CONSTRAINTS ALL IMMEDIATE");
        const pid = await pidOf(start);

        const waiting = fieldAccountsFor(
          start,
          org.finance,
        ).service.startFieldAccounts(command);

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await giving.query("COMMIT");
        await expect(waiting).resolves.toEqual({
          outcome: "blocked",
          cause: "sources_changed",
        });
        await commitAsCaller(start);
        await expect(startFacts(db, org)).resolves.toMatchObject({
          starts: 0,
          audits: 0,
          active: false,
        });
        await expect(stateOf(db, gift)).resolves.toEqual({
          waiting: [],
          counted: [],
        });
      }));

    it("allows a later writer through, recovers a lost answer and settles the queued gift just once", () =>
      afterReview(db, async (org, command, start, giving) => {
        await fieldAccountsFor(start, org.finance).service.startFieldAccounts(
          command,
        );
        await giving.query("SET LOCAL lock_timeout='2s'");

        const { gift } = await posted(giving, org, [
          { amount: 1200, fund: org.water },
        ]);

        await giving.query("COMMIT");

        await expect(stateOf(db, gift)).resolves.toEqual({
          waiting: ["start_busy"],
          counted: [],
        });
        await commitAsCaller(start);

        const { service } = fieldAccountsFor(db, org.finance);

        const answer = await committed(db, () =>
          service.readFieldAccountStart({
            ...scope(org),
            commandId: command.commandId,
          }),
        );

        expect(answer.outcome).toBe("found");

        await runWorker(db, gift);
        await runWorker(db, gift);
        await expect(
          committed(db, () => service.startFieldAccounts(command)),
        ).resolves.toEqual({ ...answer, outcome: "exact_replay" });
        await expect(startFacts(db, org)).resolves.toMatchObject({
          starts: 1,
          audits: 1,
          occurrences: 1,
          closes: 0,
        });
        await expect(stateOf(db, gift)).resolves.toEqual({
          waiting: [],
          counted: [{ kind: "gift", cents: 1200 }],
        });
      }));

    it("rechecks the assignment after a concurrent revocation and conceals any receipt", () =>
      afterReview(db, async (org, command, admin, start) => {
        await admin.query(
          "UPDATE authz.memberships SET is_active=false WHERE id=$1",
          [org.finance.assignment],
        );
        const pid = await pidOf(start);

        const { service } = fieldAccountsFor(start, org.finance);
        const waiting = service.startFieldAccounts(command);

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await admin.query("COMMIT");
        await expect(waiting).resolves.toEqual({
          outcome: "not_permitted_or_not_found",
        });
        await commitAsCaller(start);
        await expect(startFacts(db, org)).resolves.toMatchObject({
          starts: 0,
          audits: 0,
        });
      }));

    it.each([true, false])(
      "serializes a second start (same request %s)",
      (same) =>
        afterReview(db, async (org, command, first, second) => {
          const receipt = await fieldAccountsFor(
            first,
            org.finance,
          ).service.startFieldAccounts(command);

          expect(receipt.outcome).toBe("applied");

          const pid = await pidOf(second);

          const waiting = fieldAccountsFor(
            second,
            org.finance,
          ).service.startFieldAccounts(
            same ? command : { ...command, commandId: randomUUID() },
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await commitAsCaller(first);
          await expect(waiting).resolves.toEqual(
            same
              ? { ...receipt, outcome: "exact_replay" }
              : { outcome: "already_started" },
          );
          await commitAsCaller(second);
          await expect(startFacts(db, org)).resolves.toMatchObject({
            starts: 1,
            audits: 1,
          });
        }),
    );
  },
);
