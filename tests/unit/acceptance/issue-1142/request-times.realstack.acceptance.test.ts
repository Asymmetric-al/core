import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  callFieldAccounts,
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import {
  adding,
  ending,
  missionary,
  peopleOrg,
  plantAssociation,
  supportAssignment,
} from "../issue-1133/people-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import { REUSED } from "../issue-1141/command-scope-harness";
import { committed } from "../issue-1144/support-sources-harness";
import { migrationBody } from "../issue-2674/harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  launch,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, undoing } from "../issue-1133/field-files";

const YEAR = new Date().getUTCFullYear() + 2;

const SAME_TIME = [
  `${YEAR}-06-01T12:00:00Z`,
  `${YEAR}-06-01T12:00:00.0Z`,
  `${YEAR}-06-01T12:00:00.000Z`,
  `${YEAR}-06-01T12:00:00.000000Z`,
  `${YEAR}-06-01T12:00:00+00:00`,
  `${YEAR}-06-01T14:00:00+02:00`,
  `${YEAR}-06-01T03:30:00.000-08:30`,
];

const FILES = filesFrom("20270357366788_al1142_same_time_same_request.sql");

const run = async (db: Client, files: readonly string[]) => {
  await role(db, null);

  for (const name of files) {
    await db.query(migrationBody(`supabase/migrations/${name}`));
  }
};

const save = async (db: Client, who: Staff, command: JsonObject) =>
  await fieldAccountsFor(db, who).service.saveSupportPerson(command);

type PeopleOrg = Awaited<ReturnType<typeof peopleOrg>>;

type Asking = (db: Client, org: PeopleOrg) => Promise<(at?: string) => object>;

async function addAt<Time extends string | undefined>(
  db: Client,
  org: PeopleOrg,
  startsAt: Time,
) {
  const who = await missionary(db, org);
  const command = adding(org.x, who.worker, { startsAt });

  return { startsAt, command, applied: await save(db, org.finance, command) };
}

const COMMANDS: [string, Asking][] = [
  [
    "adds a person from a time on",
    async (db, org) => {
      const who = await missionary(db, org);
      const command = adding(org.x, who.worker);

      return (startsAt) => ({ ...command, startsAt });
    },
  ],
  [
    "ends an association at a time",
    async (db, org) => {
      const who = await missionary(db, org);

      const association = await plantAssociation(
        db,
        org,
        org.x,
        who.party,
        "2026-01-01T00:00:00Z",
      );

      const command = ending(org.x, association);

      return (endsAt) => ({ ...command, endsAt });
    },
  ],
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1142 one time is one request, however it is written",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it.each(COMMANDS)(
      "a command that %s is one request in every spelling of that time, whichever came first",
      async (_label, asking) => {
        await inTx(db, async () => {
          const org = await peopleOrg(db);
          const at = await asking(db, org);
          await role(db, null);
          await db.query("SAVEPOINT unsent");

          for (const first of SAME_TIME) {
            const applied = await save(db, org.finance, { ...at(first) });
            expect(applied, first).toMatchObject({ outcome: "applied" });
            const stored = await storedRows(db, [org.tenant]);

            for (const again of SAME_TIME) {
              await expect(
                save(db, org.finance, { ...at(again) }),
                `${first}, then ${again}`,
              ).resolves.toEqual({ ...applied, outcome: "exact_replay" });
            }

            await expect(storedRows(db, [org.tenant])).resolves.toEqual(stored);
            await db.query("ROLLBACK TO SAVEPOINT unsent");
          }
        });
      },
    );

    it.each(COMMANDS)(
      "a command that %s keeps a difference of one microsecond, and any other change of the time",
      async (_label, asking) => {
        await inTx(db, async () => {
          const org = await peopleOrg(db);
          const at = await asking(db, org);

          const applied = await save(db, org.finance, {
            ...at(`${YEAR}-06-01T12:00:00.123456Z`),
          });

          expect(applied).toMatchObject({ outcome: "applied" });
          const stored = await storedRows(db, [org.tenant]);

          for (const same of [
            `${YEAR}-06-01T12:00:00.123456+00:00`,
            `${YEAR}-06-01T14:00:00.1234560+02:00`,
          ]) {
            await expect(
              save(db, org.finance, { ...at(same) }),
              same,
            ).resolves.toEqual({ ...applied, outcome: "exact_replay" });
          }

          for (const other of [
            `${YEAR}-06-01T12:00:00.123457Z`,
            `${YEAR}-06-01T12:00:00.123455Z`,
            `${YEAR}-06-01T12:00:00.123Z`,
            `${YEAR}-06-01T12:00:00Z`,
            `${YEAR}-06-01T12:00:00.123456+02:00`,
            `${YEAR + 1}-06-01T12:00:00.123456Z`,
            undefined,
          ]) {
            await expect(
              save(db, org.finance, { ...at(other) }),
              other ?? "no time",
            ).resolves.toEqual(REUSED);
          }

          await expect(storedRows(db, [org.tenant])).resolves.toEqual(stored);
          await role(db, null);

          const { rows } = await db.query(
            `SELECT count(*)::int AS found FROM (
               SELECT starts_at AS at FROM private.field_support_participants WHERE tenant_id = $1
               UNION ALL
               SELECT ends_at FROM private.field_support_participant_ends WHERE tenant_id = $1
             ) AS kept WHERE kept.at = $2`,
            [org.tenant, `${YEAR}-06-01T12:00:00.123456Z`],
          );

          expect(rows, "the record keeps the time as asked").toEqual([
            { found: 1 },
          ]);
        });
      },
    );

    it("takes a request without a time for the one that says there is none", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const who = await missionary(db, org);
        const command = adding(org.x, who.worker);
        const applied = await save(db, org.finance, command);
        expect(applied).toMatchObject({ outcome: "applied" });

        const ask = async (times: JsonObject) =>
          await callFieldAccounts(
            db,
            org.finance,
            "save_field_support_person",
            {
              p_tenant_id: org.tenant,
              p_request: {
                action: "add",
                support_assignment_id: org.x,
                worker_id: who.worker,
                associate: true,
                give_access: true,
                ...times,
              },
              p_command_id: command.commandId,
              p_correlation_id: randomUUID(),
            },
          );

        await expect(ask({})).resolves.toMatchObject({
          data: { outcome: "exact_replay" },
        });
        await expect(ask({ starts_at: null })).resolves.toMatchObject({
          data: { outcome: "exact_replay" },
        });
        await expect(
          ask({ starts_at: `${YEAR}-06-01T12:00:00Z` }),
        ).resolves.toMatchObject({ data: REUSED });
      });
    });

    it("knows a receipt from before the change by its own text, and one in UTC by every spelling", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        await run(db, undoing(FILES));

        const sent: Awaited<ReturnType<typeof addAt<string>>>[] = [];

        for (const startsAt of SAME_TIME) {
          sent.push(await addAt(db, org, startsAt));
        }

        expect(sent.map(({ applied }) => applied.outcome)).toEqual(
          SAME_TIME.map(() => "applied"),
        );
        await run(db, FILES);
        const stored = await storedRows(db, [org.tenant]);

        for (const { startsAt, command, applied } of sent) {
          const inUtc = /(?:Z|\+00:00)$/u.test(startsAt);

          for (const again of SAME_TIME) {
            await expect(
              save(db, org.finance, { ...command, startsAt: again }),
              `${startsAt} before, then ${again}`,
            ).resolves.toEqual(
              inUtc || again === startsAt
                ? { ...applied, outcome: "exact_replay" }
                : REUSED,
            );
          }
        }

        await expect(storedRows(db, [org.tenant])).resolves.toEqual(stored);
      });
    });

    it("keeps the receipt of a page's request as it was, so the older command knows it after a rollback", async () => {
      await inTx(db, async () => {
        const org = await peopleOrg(db);

        const noon = new Date(Date.UTC(YEAR, 5, 1, 12)).toISOString();
        const timed = await addAt(db, org, noon);
        const untimed = await addAt(db, org, undefined);
        await run(db, undoing(FILES));

        for (const { command, applied } of [timed, untimed]) {
          expect(applied).toMatchObject({ outcome: "applied" });
          await expect(save(db, org.finance, command)).resolves.toEqual({
            ...applied,
            outcome: "exact_replay",
          });
        }
      });
    });

    it("saves one association when both spellings arrive at once", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const { support, who } = await committed(db, async () => ({
          support: await supportAssignment(db, org, "Harbour team"),
          who: await missionary(db, org),
        }));

        users.push(who.user);
        const command = adding(support, who.worker);

        const applied = await save(s1, org.finance, {
          ...command,
          startsAt: `${YEAR}-06-01T12:00:00Z`,
        });

        expect(applied).toMatchObject({ outcome: "applied" });

        const waiting = save(s2, org.finance, {
          ...command,
          startsAt: `${YEAR}-06-01T14:00:00.000+02:00`,
        });

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        const once = await storedRows(db, [org.tenant]);
        await expect(waiting).resolves.toEqual({
          ...applied,
          outcome: "exact_replay",
        });
        await launch(s2, "COMMIT");
        await expect(storedRows(db, [org.tenant])).resolves.toEqual(once);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });
  },
);
