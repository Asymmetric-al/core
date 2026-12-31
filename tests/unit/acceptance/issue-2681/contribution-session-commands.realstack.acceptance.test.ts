import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  existingDonor,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  pay,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import {
  approveStagedGiftArgs,
  relinkStagedGiftDonorArgs,
} from "../../../../packages/api/src/admin/contribution-operations/session-command-args";
import { CONTRIBUTION_RECEIPT_RESEND_EVENT } from "../../../../packages/api/src/workflows/events";
import { receiptResendPickupArgs } from "../../../../packages/api/src/workflows/receipt-resend-pickup";
import { readRow, readStagedGift, readText } from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type StaffArgs = ReturnType<
  typeof approveStagedGiftArgs | typeof relinkStagedGiftDonorArgs
>;

type WorkerArgs = ReturnType<typeof receiptResendPickupArgs> & {
  p_tenant_id?: string;
};

function named(schema: string, fn: string, args: StaffArgs | WorkerArgs) {
  const keys = Object.keys(args);

  return {
    sql: `SELECT ${schema}.${fn}(${keys
      .map((key, index) => `${key} => $${index + 1}`)
      .join(", ")}) AS r`,
    params: Object.values(args),
  };
}

describe.skipIf(!ADMIN_URL)(
  "the commands the gift action route and the receipt resend worker call accept the arguments the product builds (real stack, two organizations)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in realstack test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function asStaff(who: Staff, fn: string, args: StaffArgs) {
      const call = named("public", fn, args);

      return await asCaller(db, who, call.sql, call.params);
    }

    async function asWorker(schema: string, fn: string, args: WorkerArgs) {
      const call = named(schema, fn, args);

      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      const answer = await attempt(db, call.sql, call.params);
      await role(db, null);

      return answer;
    }

    async function unpostedGift(side: Side) {
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [side.entity],
      );

      const intake = await giftIntake(db, side, { lines: [{ amount: 7500 }] });
      await pay(db, intake);
      const gift = readStagedGift(await giftOf(db, intake.donationId));

      return { donationId: intake.donationId, giftId: gift.id };
    }

    async function revisionOf(giftId: string) {
      await role(db, null);

      return readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS rev FROM public.staged_gifts WHERE id = $1",
              [giftId],
            )
          ).rows[0],
        ).rev,
      );
    }

    async function approve(side: Side, who: Staff, giftId: string) {
      return await asStaff(
        who,
        "approve_and_post_staged_gift",
        approveStagedGiftArgs({
          tenantId: side.tenant,
          stagedGiftId: giftId,
          expectedUpdatedAt: await revisionOf(giftId),
          idempotencyKey: randomUUID(),
          reason: "",
        }),
      );
    }

    async function postedGift(side: Side, who: Staff) {
      const gift = await unpostedGift(side);
      outcomeOf(await approve(side, who, gift.giftId));

      return gift;
    }

    async function queueResend(
      side: Side,
      who: Staff,
      gift: { donationId: string; giftId: string },
    ) {
      const queued = outcomeOf(
        await asCaller(
          db,
          who,
          "SELECT public.request_receipt_resend($1, $2, $3, $4, $5, $6, $7) AS r",
          [
            side.tenant,
            gift.donationId,
            gift.giftId,
            null,
            `resend-worker-${randomUUID()}`,
            "contribution_hub",
            null,
          ],
        ),
      );

      expect(queued.outcome).toBe("queued");

      return readText(queued.dispatch_request_id);
    }

    async function ledgerRow(id: string) {
      await role(db, null);

      return readRow(
        (
          await db.query(
            "SELECT status, dispatch_attempts, event_ids FROM public.workflow_dispatch_requests WHERE id = $1",
            [id],
          )
        ).rows[0],
      );
    }

    it("approve_and_post_staged_gift posts a gift of the caller's organization with the route's arguments and refuses the other organization's gift", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const financeA = await staff(db, A, "finance");
        const financeB = await staff(db, B, "finance");
        const giftA = await unpostedGift(A);
        const giftB = await unpostedGift(B);

        const posted = outcomeOf(await approve(A, financeA, giftA.giftId));
        expect(posted.posted_gift_id).toEqual(expect.any(String));
        expect(posted.duplicate).toBe(false);

        const crossOrg = await approve(A, financeA, giftB.giftId);
        expect(crossOrg.ok).toBe(false);
        expect(crossOrg.code).toBe("P0002");

        const forged = await approve(B, financeA, giftB.giftId);
        expect(forged.ok).toBe(false);
        expect(forged.code).toBe("42501");

        expect(
          readStagedGift(await giftOf(db, giftB.donationId)).status,
        ).not.toBe("posted");
        outcomeOf(await approve(B, financeB, giftB.giftId));
      }));

    it("relink_staged_gift_donor takes the route's arguments for a donor of the caller's organization and answers P0002 for a donor of the other organization", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const financeA = await staff(db, A, "finance");
        const giftA = await unpostedGift(A);

        const donorA = await existingDonor(db, A, {
          name: "Relink Target",
          email: uniqueEmail("relink-a"),
        });

        const donorB = await existingDonor(db, B, {
          name: "Other Organization Donor",
          email: uniqueEmail("relink-b"),
        });

        const relink = async (donorId: string) =>
          await asStaff(
            financeA,
            "relink_staged_gift_donor",
            relinkStagedGiftDonorArgs({
              tenantId: A.tenant,
              stagedGiftId: giftA.giftId,
              donorId,
              expectedUpdatedAt: await revisionOf(giftA.giftId),
              reason: "Gift belongs to another donor",
              surface: "contribution_hub",
              confirmed: true,
            }),
          );

        const foreign = await relink(donorB);
        expect(foreign.ok).toBe(false);
        expect(foreign.code).toBe("P0002");

        const moved = outcomeOf(await relink(donorA));
        expect(moved.correction_id).toEqual(expect.any(String));
        expect(
          readStagedGift(await giftOf(db, giftA.donationId)).donor_id,
        ).toBe(donorA);
      }));

    it("record_workflow_dispatch_outcome takes the worker's pickup arguments as the worker's role: a freshly queued row is dispatched with one attempt, a second pickup changes nothing, and the other organization's row is refused", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const financeA = await staff(db, A, "finance");
        const financeB = await staff(db, B, "finance");

        const rowA = await queueResend(
          A,
          financeA,
          await postedGift(A, financeA),
        );

        const rowB = await queueResend(
          B,
          financeB,
          await postedGift(B, financeB),
        );

        await expect(ledgerRow(rowA)).resolves.toMatchObject({
          status: "pending",
          dispatch_attempts: 0,
        });

        const pickupA = receiptResendPickupArgs({
          dispatchRequestId: rowA,
          eventId: `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${rowA}`,
        });

        const first = await asWorker(
          "public",
          "record_workflow_dispatch_outcome",
          pickupA,
        );

        expect({ code: first.code, message: first.message }).toEqual({
          code: undefined,
          message: undefined,
        });
        expect(outcomeOf(first).outcome).toBe("recorded");
        await expect(ledgerRow(rowA)).resolves.toEqual({
          status: "dispatched",
          dispatch_attempts: 1,
          event_ids: [`${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${rowA}`],
        });

        const second = outcomeOf(
          await asWorker("public", "record_workflow_dispatch_outcome", pickupA),
        );

        expect(second.outcome).toBe("unchanged");
        expect((await ledgerRow(rowA)).dispatch_attempts).toBe(1);

        const crossOrg = await asWorker(
          "tenant_guard",
          "record_workflow_dispatch_outcome",
          {
            p_tenant_id: A.tenant,
            ...receiptResendPickupArgs({
              dispatchRequestId: rowB,
              eventId: `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${rowB}`,
            }),
          },
        );

        expect(crossOrg.ok).toBe(false);
        expect(crossOrg.code).toBe("42501");
        await expect(ledgerRow(rowB)).resolves.toMatchObject({
          status: "pending",
          dispatch_attempts: 0,
        });
      }));
  },
);
