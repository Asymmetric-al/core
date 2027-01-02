import { linkDonorLogin } from "../issue-1184/expense-claim-harness";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import {
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import {
  linkLogin,
  missionary,
  peopleOrg,
  supportAssignment,
} from "../issue-1133/people-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import { named } from "../issue-1184/expense-program-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  answersAfter,
  auditsOf,
  denied,
  entityOf,
  held,
  holding,
  kindOf,
  monthsAgo,
  period,
  plantSchedule,
  releasingHold,
  startsOf,
  takingPart,
  withdrawnOn,
} from "./records-harness";

const PLACED_AT: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1217 holds on records", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("cover exactly the records they name, past the period and past the limit, until they are released", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const { service } = fieldAccountsFor(db, org.finance);

      const [pastLimit = "", over = "", kept = ""] = await withdrawnOn(
        db,
        org,
        org.y,
        [
          await monthsAgo(db, 40),
          await monthsAgo(db, 25),
          await monthsAgo(db, 1),
        ],
      );

      await plantSchedule(db, "support_access", {
        floor: 1,
        ceiling: 3,
        lengths: [2],
      });

      const answers = async () => {
        const all = await answersAfter(db, org, "support_access");

        return [pastLimit, over, kept].map((key) => {
          const { state, cause, held: isHeld } = all[key] ?? {};

          return [isHeld, state, cause];
        });
      };

      const free = [
        [false, "needs_review", "past_limit"],
        [false, "period_over", null],
        [false, "kept", null],
      ];

      const covered = [
        [true, "needs_review", "held_past_limit"],
        [true, "period_over", null],
        [true, "kept", null],
      ];

      await expect(answers()).resolves.toEqual(free);

      for (const [scope, expected] of [
        [{ supportAssignmentId: org.x }, free],
        [{ family: "expenses" }, free],
        [{ family: "expenses", supportAssignmentId: org.y }, free],
        [{ supportAssignmentId: org.y }, covered],
        [{ family: "decisions" }, covered],
        [{ family: "decisions", supportAssignmentId: org.y }, covered],
        [{}, covered],
      ] as const) {
        const holdId = await held(db, org, scope);
        await expect(answers(), JSON.stringify(scope)).resolves.toEqual(
          expected,
        );
        await expect(
          service.releaseFieldRecordsHold(releasingHold(org, holdId)),
        ).resolves.toEqual({ outcome: "applied" });
        await expect(answers()).resolves.toEqual(free);
      }

      const first = await held(db, org);
      await held(db, org, { family: "decisions" });
      await service.releaseFieldRecordsHold(releasingHold(org, first));
      await expect(answers()).resolves.toEqual(covered);
      await expect(
        kindOf(db, org.finance, "records_hold"),
      ).resolves.toMatchObject({ family: "decisions", total: 9 });
      await expect(
        startsOf(db, org, "records_hold").then((starts) =>
          Object.values(starts).filter((startedAt) => startedAt === null),
        ),
      ).resolves.toHaveLength(1);
    }));

  it("show their basis, owner and review date, and no name of a protected assignment", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      await named(db, org.finance.user, "Fay Finance");
      await takingPart(db, org, org.y, "high_risk");
      const open = await held(db, org, { supportAssignmentId: org.x });

      const restricted = await held(db, org, {
        supportAssignmentId: org.y,
        family: "support",
        basis: "audit",
        reference: "File 7",
      });

      const seen = {
        family: null,
        placedAt: PLACED_AT,
        placedBy: "Fay Finance",
        reviewOn: "2999-01-01",
        reviewDue: false,
      };

      const { holds } = await entityOf(db, org.finance);

      expect(holds).toEqual([
        {
          ...seen,
          id: open,
          supportAssignmentId: org.x,
          label: "Assignment X",
          basis: "litigation",
          reference: "Matter 26-104",
        },
        {
          ...seen,
          id: restricted,
          family: "support",
          supportAssignmentId: org.y,
          label: null,
          basis: "audit",
          reference: "File 7",
        },
      ]);

      const audits = await auditsOf(db, org.tenant);

      expect(audits).toMatchObject([
        {
          user_id: org.finance.user,
          action: "field_records_hold_placed",
          resource_type: "legal_entity",
          resource_id: org.entity,
          details: { hold_id: open, basis: "litigation" },
        },
        { details: { hold_id: restricted, family: "support" } },
      ]);
      expect(JSON.stringify(audits)).not.toMatch(/Matter 26-104|File 7/u);
    }));

  it("name a colleague who is also a protected worker by public alias alone, on a hold and on a chosen period", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const { party } = await missionary(db, org);
      await named(db, org.finance.user, "Fay Finance");
      await linkLogin(db, org.tenant, org.finance.user, party);
      await plantSchedule(db, "support_participant", {
        floor: 2,
        lengths: [2, 5],
      });
      await held(db, org);
      await expect(
        fieldAccountsFor(db, org.finance).service.saveFieldRecordsPeriod(
          period(org, 5),
        ),
      ).resolves.toMatchObject({ outcome: "applied" });

      for (const [level, alias, shown] of [
        ["standard", null, "Fay Finance"],
        ["sensitive", "Worker 7", "Fay Finance"],
        ["restricted", "Worker 7", "Worker 7"],
        ["high_risk", "Worker 7", "Worker 7"],
      ] as const) {
        await role(db, null);
        await db.query(
          "UPDATE public.parties SET security_level = $2, public_alias = $3 WHERE id = $1",
          [party, level, alias],
        );

        const { holds, kinds } = await entityOf(db, org.finance);
        expect(holds, level).toMatchObject([{ placedBy: shown }]);
        expect(
          kinds.find(({ purpose }) => purpose === "support_participant"),
          level,
        ).toMatchObject({ choices: [{ chosenBy: shown }] });
        expect(
          JSON.stringify({ holds, kinds }).includes("Fay Finance"),
          level,
        ).toBe(shown === "Fay Finance");
      }

      await role(db, null);
      await db.query(
        "UPDATE public.parties SET security_level = 'standard' WHERE id = $1",
        [party],
      );
      const other = await missionary(db, org, "restricted");
      await linkDonorLogin(db, org.tenant, org.finance.user, other.party);
      const protectedView = await entityOf(db, org.finance);
      expect(protectedView.holds).toMatchObject([
        { placedBy: "Field partner" },
      ]);
      expect(JSON.stringify(protectedView)).not.toContain("Fay Finance");
    }));

  it("stay after their review date has passed, and say that a review is due", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      await role(db, null);
      await db.query(
        `INSERT INTO private.field_records_holds
           (tenant_id, legal_entity_id, id, basis, reference, review_on, placed_at, placed_by,
            placed_by_assignment_id, command_id)
         VALUES ($1, $2, gen_random_uuid(), 'regulator', 'Inquiry', (now() AT TIME ZONE 'UTC')::date, now(), $3, $4, gen_random_uuid())`,
        [org.tenant, org.entity, org.finance.user, org.finance.assignment],
      );

      await expect(entityOf(db, org.finance)).resolves.toMatchObject({
        holds: [{ reviewDue: true }],
      });
      await expect(
        kindOf(db, org.finance, "support_assignment"),
      ).resolves.toMatchObject({ total: 2, held: 2 });
    }));

  it("are refused for work in progress, a past review date or an assignment of somebody else, and leave no trace", () =>
    inTx(db, async () => {
      const org = await peopleOrg(db);
      const other = await oneEntityTenant(db);
      const theirs = await supportAssignment(db, other, "Not yours");
      const { service } = fieldAccountsFor(db, org.finance);
      const holdId = await held(db, org);
      const before = await storedRows(db, [org.tenant, other.tenant]);
      await role(db, null);

      const { rows } = await db.query<{ yesterday: string }>(
        "SELECT ((now() AT TIME ZONE 'UTC')::date - 1)::text AS yesterday",
      );

      for (const [body, outcome] of [
        [holding(org, { family: "working" }), "invalid"],
        [holding(org, { family: "files" }), "invalid"],
        [holding(org, { basis: "curiosity" }), "invalid"],
        [holding(org, { reference: "" }), "invalid"],
        [holding(org, { reference: "x".repeat(121) }), "invalid"],
        [holding(org, { reviewOn: rows[0]?.yesterday }), "invalid"],
        [holding(org, { reviewOn: "infinity" }), "invalid"],
        [
          holding(org, { supportAssignmentId: theirs }),
          "not_permitted_or_not_found",
        ],
        [
          holding(org, { legalEntityId: other.entity }),
          "not_permitted_or_not_found",
        ],
      ] as const) {
        await expect(
          service.placeFieldRecordsHold(body),
          JSON.stringify(body),
        ).resolves.toEqual({ outcome });
      }

      await expect(
        service.releaseFieldRecordsHold(releasingHold(org, randomUUID())),
      ).resolves.toEqual(denied);
      await expect(
        service.releaseFieldRecordsHold(
          releasingHold(org, holdId, { reason: "bored" }),
        ),
      ).resolves.toEqual({ outcome: "invalid" });
      await expect(
        fieldAccountsFor(db, other.finance).service.releaseFieldRecordsHold(
          releasingHold(other, holdId),
        ),
      ).resolves.toEqual(denied);
      await expect(storedRows(db, [org.tenant, other.tenant])).resolves.toEqual(
        before,
      );
    }));

  it.each([true, false])(
    "are released once when two sessions do it together (same command %s)",
    async (same) => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        const holdId = await held(s1, org);
        await s1.query("COMMIT");
        await s1.query("BEGIN");

        const release = releasingHold(org, holdId);

        await expect(
          fieldAccountsFor(s1, org.finance).service.releaseFieldRecordsHold(
            release,
          ),
        ).resolves.toEqual({ outcome: "applied" });

        const waiting = fieldAccountsFor(
          s2,
          org.finance,
        ).service.releaseFieldRecordsHold(
          same ? release : releasingHold(org, holdId),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        await expect(waiting).resolves.toEqual({
          outcome: same ? "exact_replay" : "already_released",
        });
      });
    },
  );
});
