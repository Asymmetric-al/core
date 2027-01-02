import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { committed } from "../issue-1144/support-sources-harness";
import {
  balances,
  change,
  give,
  seamsOf,
  startedOrg,
} from "../issue-1148/support-cycle-harness";
import type {
  Account,
  CycleOrg,
  Given,
} from "../issue-1148/support-cycle-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  caseIds,
  casesOf,
  check,
  occurrencesOf,
  repairDue,
  unseen,
  without,
} from "./integrity-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

interface Sessions {
  readonly org: CycleOrg;
  readonly ana: Account;
  readonly counted: Given;
  readonly missed: Given;
  readonly s1: Client;
  readonly s2: Client;
}

describe.skipIf(!ADMIN_URL)(
  "AL-1150 checks and repairs while other people are at work",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const from = "2026-01-01";

    const together = async (run: (sessions: Sessions) => Promise<void>) => {
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);
      const seams = await seamsOf(db);

      const made = await committed(db, async () => {
        const { org, ana } = await startedOrg(db, from);
        const counted = await give(db, org, ana.fund, 1000, "2026-01-05");

        const missed = await unseen(db, () =>
          give(db, org, ana.fund, 700, "2026-01-07"),
        );

        return { org, ana, counted, missed };
      });

      const gone = {
        tenants: [made.org.tenant],
        users: [made.org.finance.user],
      };

      try {
        await run({ ...made, s1, s2 });
      } finally {
        await Promise.all([s1.end(), s2.end()]);

        for (const body of seams) {
          await db.query(body);
        }

        await removeTenantsAndLogins(db, gone);
      }

      await expect(leftovers(db, gone)).resolves.toEqual({});
    };

    const opened = async (org: CycleOrg) => {
      await expect(committed(db, () => check(db, org))).resolves.toMatchObject({
        opened: ["gift_not_counted"],
      });

      return readText((await caseIds(db, org.tenant))[0]);
    };

    const repair = (session: Client, org: CycleOrg, command: Json) =>
      fieldAccountsFor(session, org.finance).service.repairIntegrityCase(
        command,
      );

    const asked = (caseId: string, expectedVersion = 1) => ({
      caseId,
      expectedVersion,
      commandId: randomUUID(),
    });

    const eventsOf = async (org: CycleOrg) =>
      (await casesOf(db, org.tenant)).map(({ events }) => events);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("lets gifts and refunds in while a check is open, and answers a second check at once", () =>
      together(async ({ org, ana, counted, missed, s1, s2 }) => {
        await s1.query("BEGIN");
        await expect(check(s1, org)).resolves.toMatchObject({
          opened: ["gift_not_counted"],
        });
        await s2.query("SET lock_timeout = '2s'");
        await expect(committed(s2, () => check(s2, org))).resolves.toEqual({
          outcome: "busy",
        });
        await committed(s2, async () => {
          await give(s2, org, ana.fund, 300, "2026-01-09");
          await change(s2, org, counted, -400, "2026-01-10");
          await change(s2, org, missed, -200, "2026-01-10");
        });
        await expect(balances(db, org.tenant)).resolves.toMatchObject({
          [ana.account]: "1400",
        });
        await s1.query("COMMIT");
        await expect(
          committed(s2, () => check(s2, org)),
        ).resolves.toMatchObject({ opened: [], cleared: 1 });
        await expect(eventsOf(org)).resolves.toEqual([
          ["opened gift_missing", "cleared gift_missing"],
        ]);
      }));

    it.each([
      [
        "the same command",
        true,
        "COMMIT",
        { outcome: "exact_replay", version: 2 },
      ],
      ["another command", false, "COMMIT", { outcome: "stale" }],
      [
        "the first one undone",
        false,
        "ROLLBACK",
        { outcome: "applied", version: 2 },
      ],
    ] as const)(
      "counts a gift once for two people who repair at once, with %s",
      (_, same, end, answer) =>
        together(async ({ org, ana, missed, s1, s2 }) => {
          const command = asked(await opened(org));

          await s1.query("BEGIN");
          await expect(repair(s1, org, command)).resolves.toEqual({
            outcome: "applied",
            version: 2,
          });

          const pid = await pidOf(s2);

          const second = committed(s2, () =>
            repair(
              s2,
              org,
              same ? command : { ...command, commandId: randomUUID() },
            ),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await s1.query(end);
          await expect(second).resolves.toEqual(answer);
          await expect(balances(db, org.tenant)).resolves.toMatchObject({
            [ana.account]: "1700",
          });
          await expect(occurrencesOf(db, missed.gift)).resolves.toHaveLength(1);
          await expect(eventsOf(org)).resolves.toEqual([
            ["opened gift_missing", "repaired gift_missing"],
          ]);
        }),
    );

    it("uses a command for one case only, also when it is sent for two at once", () =>
      together(async ({ org, ana, missed, s1, s2 }) => {
        const other = await committed(db, () =>
          unseen(db, () => give(db, org, ana.fund, 300, "2026-01-08")),
        );

        await expect(
          committed(db, () => check(db, org)),
        ).resolves.toMatchObject({
          opened: ["gift_not_counted", "gift_not_counted"],
        });

        const ids = await caseIds(db, org.tenant);
        const cases = await casesOf(db, org.tenant);

        const caseOf = ({ gift }: Given) =>
          readText(ids[cases.findIndex(({ subject }) => subject === gift)]);

        const command = asked(caseOf(missed));
        const reused = { ...command, caseId: caseOf(other) };

        await s1.query("BEGIN");
        await expect(repair(s1, org, command)).resolves.toEqual({
          outcome: "applied",
          version: 2,
        });

        const pid = await pidOf(s2);
        const second = committed(s2, () => repair(s2, org, reused));

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        await expect(second).resolves.toMatchObject({ outcome: "unavailable" });
        await expect(occurrencesOf(db, other.gift)).resolves.toEqual([]);
        await expect(
          committed(s2, () => repair(s2, org, reused)),
        ).resolves.toEqual({ outcome: "semantic_conflict" });
        await expect(balances(db, org.tenant)).resolves.toMatchObject({
          [ana.account]: "1700",
        });
      }));

    it.each([
      ["the worker first", true],
      ["the person first", false],
    ] as const)(
      "counts a gift once for a person and the worker, %s",
      (_, workerFirst) =>
        together(async ({ org, ana, missed, s1, s2 }) => {
          const id = await opened(org);
          const byWorker = (session: Client) => repairDue(session, org, id);

          const byPerson = (session: Client) => repair(session, org, asked(id));

          const [first, second] = workerFirst
            ? [byWorker, byPerson]
            : [byPerson, byWorker];

          await s1.query("BEGIN");
          await expect(first(s1)).resolves.toEqual({
            outcome: "applied",
            version: 2,
          });

          const pid = await pidOf(s2);
          const waiting = committed(s2, () => second(s2));

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await s1.query("COMMIT");
          await expect(waiting).resolves.toEqual(
            workerFirst
              ? { outcome: "stale" }
              : { outcome: "blocked", reason: "repaired" },
          );
          await expect(balances(db, org.tenant)).resolves.toMatchObject({
            [ana.account]: "1700",
          });
          await expect(occurrencesOf(db, missed.gift)).resolves.toHaveLength(1);
        }),
    );

    it("does nothing for somebody whose authority is being taken away", () =>
      together(async ({ org, missed, s1, s2 }) => {
        const command = asked(await opened(org));
        await s1.query("BEGIN");
        await s1.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [org.finance.assignment],
        );

        const pid = await pidOf(s2);
        const late = committed(s2, () => repair(s2, org, command));

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        await expect(late).resolves.toEqual(NOT_FOUND);
        await expect(occurrencesOf(db, missed.gift)).resolves.toEqual([]);
        await expect(eventsOf(org)).resolves.toEqual([["opened gift_missing"]]);
      }));

    it("never clears a case with proof that is older than its repair", () =>
      together(async ({ org, ana, missed, s1, s2 }) => {
        const id = await opened(org);
        await committed(db, () => change(db, org, missed, -200, "2026-01-08"));

        await s2.query("BEGIN");
        await s2.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('field_account_integrity_case:' || $1::text, 0))",
          [id],
        );

        const pid = await pidOf(s1);
        const older = committed(s1, () => check(s1, org));

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await committed(db, () =>
          without(
            db,
            "public.posted_gift_entries",
            "posted_gift_entries_field_account",
            () => change(db, org, missed, -100, "2026-01-09"),
          ),
        );
        await expect(repair(s2, org, asked(id))).resolves.toEqual({
          outcome: "applied",
          version: 2,
        });
        await s2.query("COMMIT");

        await expect(older).resolves.toMatchObject({ cleared: 0 });
        await expect(eventsOf(org)).resolves.toEqual([
          ["opened gift_missing", "repaired gift_missing"],
        ]);
        await expect(
          committed(db, () => check(db, org)),
        ).resolves.toMatchObject({ cleared: 1 });
        await expect(balances(db, org.tenant)).resolves.toMatchObject({
          [ana.account]: "1400",
        });
      }));
  },
);
