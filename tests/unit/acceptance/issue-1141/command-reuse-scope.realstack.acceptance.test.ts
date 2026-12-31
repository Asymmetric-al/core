import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import { adding } from "../issue-1133/people-harness";
import {
  creation,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import {
  setting,
  source,
  committed,
} from "../issue-1144/support-sources-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  launch,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  DENIED,
  REUSED,
  giveEntity,
  takeEntity,
  twoEntities,
  twoEntityOrg,
} from "./command-scope-harness";
import type { Place } from "./command-scope-harness";

type Service = ReturnType<typeof fieldAccountsFor>["service"];

type Command = (
  service: Service,
  at: Place,
  commandId: string,
) => Promise<{ readonly outcome: string }>;

const addPerson: Command = (service, at, commandId) =>
  service.saveSupportPerson(
    adding(at.support, at.worker, { giveAccess: false, commandId }),
  );

const COMMANDS: [string, Command][] = [
  [
    "creates a support assignment",
    (service, at, commandId) =>
      service.createSupportAssignment(
        creation(at.entity, {
          label: "Harbour team",
          confirmCurrency: false,
          currencyVersion: 1,
          commandId,
        }),
      ),
  ],
  ["adds a person", addPerson],
  [
    "sets support sources",
    (service, at, commandId) =>
      service.setSupportSources(
        setting(at.entity, at.support, [source("fund", at.fund)], {
          commandId,
        }),
      ),
  ],
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1141 a used command ID tells only what the caller may still see",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it.each(COMMANDS)(
      "a command that %s follows the caller's present legal entities, writes nothing when refused, and still answers its own retry",
      async (_label, run) => {
        await inTx(db, async () => {
          const org = await twoEntityOrg(db);
          const own = fieldAccountsFor(db, org.finance).service;
          const theirs = fieldAccountsFor(db, org.neighbour).service;
          const commandId = randomUUID();
          const applied = await run(own, org.here, commandId);
          expect(applied).toMatchObject({ outcome: "applied" });
          const stored = await storedRows(db, [org.tenant]);

          await expect(
            run(theirs, org.there, commandId),
            "the ID was used in a legal entity this person cannot reach",
          ).resolves.toEqual(DENIED);

          await giveEntity(db, org.neighbour, org.here.entity);
          await expect(
            run(theirs, org.there, commandId),
            "the person can now reach the legal entity of the first use",
          ).resolves.toEqual(REUSED);
          await expect(
            run(theirs, org.here, commandId),
            "a colleague's command stays the colleague's",
          ).resolves.toEqual(REUSED);

          await takeEntity(db, org.neighbour, org.here.entity);
          await expect(
            run(theirs, org.there, commandId),
            "the person lost that legal entity again",
          ).resolves.toEqual(DENIED);

          await expect(
            run(own, org.here, commandId),
            "the person who sent it repeats it after a lost answer",
          ).resolves.toEqual({ ...applied, outcome: "exact_replay" });

          await expect(storedRows(db, [org.tenant])).resolves.toEqual({
            ...stored,
            "authz.assignment_legal_entity_grants":
              (stored["authz.assignment_legal_entity_grants"] ?? 0) + 1,
          });

          await expect(
            run(theirs, org.there, randomUUID()),
            "only the ID stood in the way",
          ).resolves.toMatchObject({ outcome: "applied" });
        });
      },
    );

    it.each(COMMANDS)(
      "a command that %s hides the other legal entity from a person who waited for its first use to be saved",
      async (_label, run) => {
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await committed(
            db,
            async () => await twoEntities(db, quiet),
          );

          users.push(org.neighbour.user, org.here.login, org.there.login);
          const before = await storedRows(db, [org.tenant]);
          const commandId = randomUUID();

          await expect(
            run(fieldAccountsFor(s1, org.finance).service, org.here, commandId),
          ).resolves.toMatchObject({ outcome: "applied" });

          const waiting = run(
            fieldAccountsFor(s2, org.neighbour).service,
            org.there,
            commandId,
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          const once = await storedRows(db, [org.tenant]);
          expect(once).not.toEqual(before);
          await expect(waiting).resolves.toEqual(DENIED);
          await launch(s2, "COMMIT");
          await expect(storedRows(db, [org.tenant])).resolves.toEqual(once);
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );

    it.each(COMMANDS)(
      "a command that %s takes every ID the database can store, and knows it again",
      async (_label, run) => {
        await inTx(db, async () => {
          const org = await twoEntityOrg(db);
          const { service } = fieldAccountsFor(db, org.finance);
          const commandId = "00000000-0000-0000-0000-000000000001";
          const applied = await run(service, org.here, commandId);
          expect(applied).toMatchObject({ outcome: "applied" });
          await expect(run(service, org.here, commandId)).resolves.toEqual({
            ...applied,
            outcome: "exact_replay",
          });
        });
      },
    );

    it("gives a person command no detail about an ID that another part of Core used", async () => {
      await inTx(db, async () => {
        const org = await twoEntityOrg(db);
        const commandId = randomUUID();
        await role(db, null);
        await db.query(
          `INSERT INTO public.crm_command_logs
             (tenant_id, actor_user_id, action, resource_type, resource_id, status, idempotency_key)
           VALUES ($1, $2, 'crm.note.create', 'note', $3, 'succeeded', $4)`,
          [org.tenant, org.finance.user, org.here.support, commandId],
        );
        const stored = await storedRows(db, [org.tenant]);

        await expect(
          addPerson(
            fieldAccountsFor(db, org.finance).service,
            org.here,
            commandId,
          ),
        ).resolves.toEqual(DENIED);
        await expect(storedRows(db, [org.tenant])).resolves.toEqual(stored);
      });
    });
  },
);
