import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ZONE } from "../issue-1184/expense-claim-harness";
import { dayIn, setZone } from "../issue-1184/expense-program-harness";
import {
  approvedExpense,
  correcting,
  handedOver,
  longOpenOrg,
  paying,
  recorded,
} from "../issue-1212/claim-payment-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  addReadyEntity,
  look,
  oneWorld,
  openEuroAccount,
  review,
} from "./opening-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1218 reimbursements at the opening", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const inWorld = oneWorld(db, async () => await longOpenOrg(db));

  it("stops for a reimbursement that was paid before the first day, until it's corrected", () =>
    inWorld(async (org) => {
      const before = await dayIn(db, ZONE, -1);

      const { amountId } = await approvedExpense(db, org, {
        incurredOn: before,
      });

      await handedOver(db, org, [amountId]);

      const recordId = await recorded(
        db,
        org.finance,
        paying(org, { [amountId]: 13_742 }, { happenedOn: before }),
      );

      await expect(look(db, org, { throughDate: org.today })).resolves.toEqual({
        outcome: "blocked",
        causes: [{ code: "reimbursement_paid", facts: 1, earliestOn: before }],
      });
      await expect(
        look(db, org, { throughDate: before }),
      ).resolves.toMatchObject({ outcome: "reviewed", leftOut: [] });

      await recorded(db, org.finance, correcting(recordId));

      await expect(
        look(db, org, { throughDate: org.today }),
      ).resolves.toMatchObject({
        outcome: "reviewed",
        leftOut: [
          {
            reason: "corrected_record",
            fundId: null,
            facts: 1,
            amountMinor: "13742",
          },
        ],
      });

      await openEuroAccount(db, org.x);
      await expect(
        look(db, org, { throughDate: org.today, currency: "eur" }),
      ).resolves.toMatchObject({ outcome: "reviewed", leftOut: [] });
    }));

  it("carries forward what was owed before the first day and isn't paid", () =>
    inWorld(async (org) => {
      const first = await approvedExpense(db, org);
      const alike = await approvedExpense(db, org);
      await approvedExpense(db, org, { amountMinor: 2205 });
      await openEuroAccount(db, org.x);
      const second = await addReadyEntity(db, org);
      await setZone(db, second, ZONE);

      await role(db, null);
      await db.query(
        "ALTER TABLE private.reimbursement_obligations DISABLE TRIGGER reimbursement_obligations_no_mutate",
      );

      const owedBefore = async (
        { amountId }: { amountId: string },
        changes: JsonObject = {},
      ) => {
        await role(db, null);
        await db.query(
          `UPDATE private.reimbursement_obligations
              SET recorded_at = ($2::date::timestamp AT TIME ZONE $3)
                                - CASE WHEN id = $1 THEN interval '1 microsecond' ELSE interval '0' END
            WHERE tenant_id = $4`,
          [amountId, org.today, ZONE, org.tenant],
        );

        return await review(db, org, { throughDate: org.today, ...changes });
      };

      const one = { reimbursements: 1, amountMinor: "13742" };
      const none = { reimbursements: 0, amountMinor: "0" };
      const reviewed = await owedBefore(first);
      const other = await owedBefore(alike);

      expect(reviewed).toMatchObject({ leftOut: [], carriedForward: one });
      expect(other).toMatchObject({ leftOut: [], carriedForward: one });
      expect(other.reviewedSha256).not.toBe(reviewed.reviewedSha256);
      await expect(owedBefore(first)).resolves.toEqual(reviewed);

      for (const changes of [{ currency: "eur" }, { legalEntityId: second }]) {
        await expect(owedBefore(first, changes)).resolves.toMatchObject({
          carriedForward: none,
        });
      }
    }));
});
