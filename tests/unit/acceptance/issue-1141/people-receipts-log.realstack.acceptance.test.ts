import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { adding } from "../issue-1133/people-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { giveEntity, takeEntity, twoEntityOrg } from "./command-scope-harness";

const LOGGED = "SELECT action, idempotency_key FROM public.crm_command_logs";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1141 the command log and the people of a support assignment",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("shows a change of them to staff who may see that support assignment now, and every other command as before", async () => {
      await inTx(db, async () => {
        const org = await twoEntityOrg(db);
        const foreign = await oneEntityTenant(db);
        const { service } = fieldAccountsFor(db, org.finance);
        const names = new Map<string, string>();

        const changes = (["here", "there"] as const).map((place) =>
          adding(org[place].x, org[place].worker, { giveAccess: false }),
        );

        for (const [index, change] of changes.entries()) {
          await expect(
            service.saveSupportPerson(change),
          ).resolves.toMatchObject({ outcome: "applied" });
          names.set(change.commandId, index === 0 ? "here" : "there");
        }

        const written = async (name: string, resource: string, id: string) => {
          const commandId = randomUUID();
          names.set(commandId, name);
          await role(db, null);
          await db.query(
            `INSERT INTO public.crm_command_logs
               (tenant_id, actor_user_id, action, resource_type, resource_id, status, idempotency_key)
             VALUES ($1, $2, 'test.written', $3, $4, 'succeeded', $5)`,
            [org.tenant, org.finance.user, resource, id, commandId],
          );
        };

        await written("note", "note", randomUUID());
        const administrator = await staff(db, org, "admin");
        await giveEntity(db, administrator, org.here.entity);
        const development = await staff(db, org, "development");
        await giveEntity(db, development, org.here.entity);

        const seenBy = async (who: Staff) => {
          const answer = await asCaller(db, who, LOGGED);

          if (!answer.ok) {
            throw new Error(answer.message);
          }

          return readRows(answer.rows)
            .map((row) => names.get(readText(row.idempotency_key)) ?? "other")
            .toSorted((one, other) => one.localeCompare(other));
        };

        await expect(seenBy(org.finance)).resolves.toEqual([
          "here",
          "note",
          "there",
        ]);
        await expect(
          seenBy(org.neighbour),
          "finance staff of the other legal entity",
        ).resolves.toEqual(["note", "there"]);
        await expect(
          seenBy(administrator),
          "an administrator with the first legal entity",
        ).resolves.toEqual(["here", "note"]);
        await expect(
          seenBy(development),
          "staff with the legal entity but without the right",
        ).resolves.toEqual(["note"]);
        await expect(seenBy(foreign.finance)).resolves.toEqual([]);

        await giveEntity(db, org.neighbour, org.here.entity);
        await expect(seenBy(org.neighbour)).resolves.toEqual([
          "here",
          "note",
          "there",
        ]);
        await takeEntity(db, org.neighbour, org.here.entity);
        await expect(seenBy(org.neighbour)).resolves.toEqual(["note", "there"]);

        await written("no id", "field_support_assignment", "not an id");
        await expect(
          seenBy(org.finance),
          "a receipt that names no support assignment stays hidden and breaks nothing",
        ).resolves.toEqual(["here", "note", "there"]);

        await role(db, "service_role");

        await expect(
          db.query(`${LOGGED} WHERE tenant_id = $1`, [org.tenant]),
          "a server job reads the whole log",
        ).resolves.toMatchObject({ rowCount: names.size });
        await expect(
          service.saveSupportPerson(changes[0] ?? {}),
          "the command finds its own receipt",
        ).resolves.toMatchObject({ outcome: "exact_replay" });
      });
    });
  },
);
