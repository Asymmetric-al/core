import { randomBytes, randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { postgrestOverPg, staffOverPg } from "./postgrest-over-pg";
import { GET } from "../../../../packages/api/src/admin/workflows/summaries";
import { workflowSummariesAnswerSchema } from "../../../../packages/api/src/admin/workflows/summaries-answers";
import { readRowId } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  legacySagaGift,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const INVITATION = {
  area: "identity",
  workflow: "membership/invitation.requested",
  subject: "membership_invitation",
};

const RECEIPT_RESEND = {
  area: "contributions",
  workflow: "contributions/receipt-resend.requested",
  subject: "staged_gift",
};

const GIFT_RECOVERY = {
  area: "donations",
  workflow: "donations/saga.recovery.requested",
  subject: "donation_saga_outbox",
};

const CONNECTION_CHECK = {
  area: "workflows",
  workflow: "workflows/smoke.requested",
  subject: "workflow_smoke",
};

describe.skipIf(!ADMIN_URL)(
  "Workflow runs says what became of each run, and claims no progress it can't see (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function run(
      side: Side,
      kind: typeof INVITATION,
      status: string,
      subjectId: string = randomUUID(),
    ) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.workflow_dispatch_requests
               (tenant_id, product_area, workflow_name, subject_type, subject_id,
                idempotency_key, status, dispatch_attempts, dispatched_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7::text, 1,
                     CASE WHEN $7::text = 'dispatched' THEN now() END)
             RETURNING id`,
            [
              side.tenant,
              kind.area,
              kind.workflow,
              kind.subject,
              subjectId,
              `workflow-runs/${randomUUID()}`,
              status,
            ],
          )
        ).rows[0],
      );
    }

    async function acceptedInvitation(side: Side) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.membership_invitations
               (tenant_id, email, role, staff_role, purpose, delivery_mode, selector,
                verifier_digest, reason, expires_at, status, accepted_at)
             VALUES ($1, 'invited@example.test', 'staff', 'finance', 'member_invite', 'email', $2,
                     $3, 'Joins the finance team', now() + interval '1 day', 'accepted', now())
             RETURNING id`,
            [
              side.tenant,
              randomBytes(24).toString("base64url"),
              randomBytes(32),
            ],
          )
        ).rows[0],
      );
    }

    async function gift(side: Side, status: string) {
      const { outbox_id: id } = await legacySagaGift(db, side.tenant);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        "UPDATE public.donation_saga_outbox SET status = $2 WHERE id = $1",
        [id, status],
      );
      await db.query("SET LOCAL session_replication_role = origin");

      return id;
    }

    async function runsAs(side: Side, kind: Parameters<typeof staff>[2]) {
      const caller = await staff(db, side, kind);
      const refusals: string[] = [];
      staffOverPg(
        {
          ...caller,
          staffRole: kind === "admin" ? "finance" : kind,
          isTenantAdmin: kind === "admin",
        },
        postgrestOverPg({ db, caller, maxRows: 1000, refusals }),
        "caller-token",
      );

      const response = await GET(
        new NextRequest("https://admin.test/api/admin/workflows/summaries", {
          headers: {
            authorization: "Bearer caller-token",
            "x-asym-role-class": "staff",
          },
        }),
      );

      expect({ status: response.status, refusals }).toEqual({
        status: 200,
        refusals: [],
      });

      const { summaries } = workflowSummariesAnswerSchema.parse(
        await response.json(),
      );

      return Object.fromEntries(
        summaries.map((row) => [row.dispatchRequestId, row.state]),
      );
    }

    it("says an invitation, a receipt resend and a connection check were handed off once dispatched, even when the invitation was accepted: never that they are running", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const accepted = await run(
          A,
          INVITATION,
          "dispatched",
          await acceptedInvitation(A),
        );

        const sent = await run(A, INVITATION, "dispatched");
        const resend = await run(A, RECEIPT_RESEND, "dispatched");
        const check = await run(A, CONNECTION_CHECK, "dispatched");

        for (const kind of ["finance", "member_care", "admin"] as const) {
          await expect(runsAs(A, kind)).resolves.toEqual({
            [accepted]: "handed_off",
            [sent]: "handed_off",
            [resend]: "handed_off",
            [check]: "handed_off",
          });
        }
      }));

    it("keeps every invitation and resend that is still queued, starting, retrying or stopped in that state", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const expected: Record<string, string> = {};

        for (const kind of [INVITATION, RECEIPT_RESEND]) {
          for (const [status, state] of [
            ["pending", "dispatching"],
            ["processing", "processing"],
            ["failed", "retrying"],
            ["dead_letter", "dead_letter"],
          ] as const) {
            expected[await run(A, kind, status)] = state;
          }
        }

        await expect(runsAs(A, "finance")).resolves.toEqual(expected);
      }));

    it("reads a dispatched gift recovery's own outcome: running, retrying, completed or stopped", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const expected: Record<string, string> = {};

        for (const [status, state] of [
          ["pending", "processing"],
          ["processing", "processing"],
          ["failed", "retrying"],
          ["completed", "completed"],
          ["dead_letter", "dead_letter"],
        ] as const) {
          expected[
            await run(A, GIFT_RECOVERY, "dispatched", await gift(A, status))
          ] = state;
        }

        await expect(runsAs(A, "finance")).resolves.toEqual(expected);
      }));

    it("shows an organization only its own runs, and reads no outcome from another organization's record", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const theirGift = await gift(B, "completed");
        const mine = await run(A, INVITATION, "dispatched");
        const crossed = await run(A, GIFT_RECOVERY, "dispatched", theirGift);
        const theirs = await run(B, GIFT_RECOVERY, "dispatched", theirGift);
        const theirInvitation = await run(B, INVITATION, "dead_letter");

        await expect(runsAs(A, "finance")).resolves.toEqual({
          [mine]: "handed_off",
          [crossed]: "handed_off",
        });
        await expect(runsAs(B, "finance")).resolves.toEqual({
          [theirs]: "completed",
          [theirInvitation]: "dead_letter",
        });
      }));
  },
);
