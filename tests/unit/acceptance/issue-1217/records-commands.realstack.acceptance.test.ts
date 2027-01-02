import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { FieldAccountOperationsService } from "../../../../packages/api/src/field-accounts/service";
import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import {
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import { missionary, peopleOrg } from "../issue-1133/people-harness";
import { reviewerFor } from "../issue-1184/expense-program-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  denied,
  endedOn,
  held,
  holding,
  kindOf,
  period,
  plantSchedule,
  recording,
  releasingHold,
} from "./records-harness";
import type { RecordsOrg } from "./records-harness";

type Command = {
  run: (
    service: FieldAccountOperationsService,
    body: JsonObject,
  ) => Promise<{ outcome: string }>;
  body: (db: Client, org: RecordsOrg) => Promise<JsonObject>;
  changed: JsonObject;
};

const COMMANDS = {
  "choosing a period": {
    run: async (service, body) => await service.saveFieldRecordsPeriod(body),
    body: async (_db, org) => period(org, 7),
    changed: { reason: "Another reason" },
  },
  "placing a hold": {
    run: async (service, body) => await service.placeFieldRecordsHold(body),
    body: async (_db, org) => holding(org),
    changed: { reference: "Another matter" },
  },
  "releasing a hold": {
    run: async (service, body) => await service.releaseFieldRecordsHold(body),
    body: async (db, org) => releasingHold(org, await held(db, org)),
    changed: { reason: "replaced" },
  },
  "recording results": {
    run: async (service, body) => await service.recordFieldRecordResults(body),
    body: async (db, org) =>
      recording(
        org,
        (await kindOf(db, org.finance, "support_participant")).next.sha256,
      ),
    changed: { reviewedSha256: "0".repeat(64) },
  },
} satisfies Record<string, Command>;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1217 every records command", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it.each(Object.entries(COMMANDS))(
    "%s acts once, answers a retry with the same result and refuses everybody and everything else",
    async (_name, { run, body, changed }) =>
      await inTx(db, async () => {
        const org = await peopleOrg(db);
        const other = await oneEntityTenant(db);
        const { party } = await missionary(db, org);
        await endedOn(db, org, party, ["2016-01-01T00:00:00Z"]);
        await plantSchedule(db, "support_participant");
        const colleague = await reviewerFor(db, org);
        const outsider = await staff(db, org, "development");
        const command = await body(db, org);
        const { service } = fieldAccountsFor(db, org.finance);
        const tenants = [org.tenant, other.tenant];
        const before = await storedRows(db, tenants);

        for (const [who, attempted] of [
          [service, { ...command, legalEntityId: other.entity }],
          [service, { ...command, legalEntityId: randomUUID() }],
          [service, { ...command, tenantId: other.tenant }],
          [fieldAccountsFor(db, outsider).service, command],
          [fieldAccountsFor(db, other.finance).service, command],
          [
            fieldAccountsFor(db, org.finance, { tenantId: other.tenant })
              .service,
            command,
          ],
        ] as const) {
          await expect(run(who, attempted)).resolves.toEqual(denied);
        }

        await expect(
          run(service, { ...command, commandId: "not-an-id" }),
        ).resolves.toEqual({ outcome: "invalid" });
        await expect(storedRows(db, tenants)).resolves.toEqual(before);

        const applied = await run(service, command);
        expect(applied).toMatchObject({ outcome: "applied" });
        const after = await storedRows(db, tenants);
        expect(after["public.audit_logs"]).toBe(
          (before["public.audit_logs"] ?? 0) + 1,
        );

        await expect(run(service, command)).resolves.toEqual({
          ...applied,
          outcome: "exact_replay",
        });
        await expect(run(service, { ...command, ...changed })).resolves.toEqual(
          { outcome: "semantic_conflict" },
        );
        await expect(
          run(fieldAccountsFor(db, colleague).service, command),
        ).resolves.toEqual(denied);

        await role(db, null);
        await db.query(
          "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
          [org.finance.assignment],
        );
        await expect(run(service, command)).resolves.toEqual(denied);
        await expect(storedRows(db, tenants)).resolves.toEqual(after);
      }),
  );
});
