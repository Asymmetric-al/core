import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  endClean,
  inTx,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import { subscriptionEvent } from "../issue-2685/al813-pause-harness";
import { rowsOf, skippableGift } from "../issue-2685/al813-skip-harness";
import type { Gift } from "../issue-2685/al813-skip-harness";
import { donorStops, staffStops } from "../issue-2685/monthly-requests-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const RECORDED_AT = "2027-02-03T04:05:06.789Z";
const CLOSED = "organization_closed";
const STOPPED = "monthly_gift_stopped";

const answers = z.tuple([z.object({ answer: z.string() })]);

describe.skipIf(!ADMIN_URL)(
  "AL-2683: the outbox of the outside journal",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(() => endClean(db));

    const turnOn = () =>
      rowsOf(
        db,
        `INSERT INTO private.outside_journal_kinds (kind, journal_id, generation)
         SELECT unnest($1::text[]), gen_random_uuid(), 1`,
        [[CLOSED, STOPPED]],
      );

    const records = (gift: Gift) =>
      rowsOf(
        db,
        `SELECT kind, organization_id, subject_id, position
           FROM private.outside_journal_records
          WHERE organization_id = ANY($1::uuid[])
          ORDER BY "position", recorded_at`,
        [[gift.side.tenant, gift.other.tenant]],
      );

    const close = (tenant: string) =>
      attempt(
        db,
        "UPDATE public.tenants SET status = 'closed' WHERE id = $1 RETURNING status",
        [tenant],
      );

    const refused = { ok: false, message: "tenant_has_active_obligations" };

    async function apply(
      position: number,
      kind: string,
      tenant: string,
      subject: string,
      leaveOut = false,
    ) {
      const [{ answer }] = answers.parse(
        await rowsOf(
          db,
          "SELECT private.outside_journal_apply($1, $2, $3, $4, $5, $6) AS answer",
          [position, kind, tenant, subject, RECORDED_AT, leaveOut],
        ),
      );

      return answer;
    }

    const stopAgain = (gift: Gift, position = 1, leaveOut = false) =>
      apply(position, STOPPED, gift.side.tenant, gift.group, leaveOut);

    const closeAgain = (tenant: string, position = 2, leaveOut = false) =>
      apply(position, CLOSED, tenant, tenant, leaveOut);

    const groupOf = async (gift: Gift) => {
      const [row] = await rowsOf(
        db,
        `SELECT commitment_status, commitment_revision, cancel_kind, cancel_user_id,
                to_char(cancel_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS cancel_at
           FROM public.recurring_groups WHERE id = $1`,
        [gift.group],
      );

      return row;
    };

    const cancelsOf = (gift: Gift) =>
      rowsOf(
        db,
        `SELECT status, idem_key, park_reason, req_params->>'sub_id' AS sub_id
           FROM public.recurring_provider_ops
          WHERE group_id = $1 AND request_kind = 'cancel_subscription'`,
        [gift.group],
      );

    const statusOf = (tenant: string) =>
      rowsOf(db, "SELECT status FROM public.tenants WHERE id = $1", [tenant]);

    it("writes nothing until it is switched on", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await donorStops(db, gift);
        await close(gift.other.tenant);
        await expect(records(gift)).resolves.toEqual([]);
        await expect(
          rowsOf(db, "SELECT kind FROM private.outside_journal_kinds"),
        ).resolves.toEqual([]);
      }));

    it("records a donor's stop once and a closing once, with ids only", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await turnOn();
        await donorStops(db, gift);
        await donorStops(db, gift, 2);
        await expect(close(gift.other.tenant)).resolves.toMatchObject({
          ok: true,
        });
        await expect(records(gift)).resolves.toEqual([
          {
            kind: STOPPED,
            organization_id: gift.side.tenant,
            subject_id: gift.group,
            position: null,
          },
          {
            kind: CLOSED,
            organization_id: gift.other.tenant,
            subject_id: gift.other.tenant,
            position: null,
          },
        ]);
      }));

    it("keeps the moment of a donor's stop, not the moment of its record", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await turnOn();
        await donorStops(db, gift);
        await expect(
          rowsOf(
            db,
            `SELECT r.recorded_at = g.cancel_at AS same, g.cancel_at < clock_timestamp() AS earlier
               FROM private.outside_journal_records AS r
               JOIN public.recurring_groups AS g ON g.id = r.subject_id
              WHERE g.id = $1`,
            [gift.group],
          ),
        ).resolves.toEqual([{ same: true, earlier: true }]);
      }));

    it("leaves a stop by staff and a suspension to the runbook", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await turnOn();
        await staffStops(db, await staff(db, gift.side, "admin"), gift);
        await rowsOf(
          db,
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [gift.other.tenant],
        );
        await expect(records(gift)).resolves.toEqual([]);
      }));

    it("keeps no record of a decision that was rolled back", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await turnOn();
        await rowsOf(db, "SAVEPOINT decision");
        await donorStops(db, gift);
        await expect(records(gift)).resolves.toHaveLength(1);
        await rowsOf(db, "ROLLBACK TO SAVEPOINT decision");
        await expect(records(gift)).resolves.toEqual([]);
      }));

    it("is out of reach of every role an application uses", async () => {
      await expect(
        rowsOf(
          db,
          `SELECT r.rolname, c.relname
             FROM pg_catalog.pg_roles AS r, pg_catalog.pg_class AS c
            WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard')
              AND c.oid IN ('private.outside_journal_kinds'::regclass, 'private.outside_journal_records'::regclass, 'private.outside_journal_sources'::regclass, 'private.outside_journal_proofs'::regclass)
              AND has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')`,
        ),
      ).resolves.toEqual([]);
      await expect(
        rowsOf(
          db,
          `SELECT r.rolname, p.proname
             FROM pg_catalog.pg_roles AS r, pg_catalog.pg_proc AS p
            WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard')
              AND starts_with(p.proname, 'outside_journal_')
              AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`,
        ),
      ).resolves.toEqual([]);
      await expect(
        rowsOf(
          db,
          `SELECT relname, relrowsecurity, relforcerowsecurity
             FROM pg_catalog.pg_class
            WHERE starts_with(relname, 'outside_journal_') AND relkind = 'r'
            ORDER BY relname`,
        ),
      ).resolves.toEqual([
        {
          relname: "outside_journal_kinds",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
        {
          relname: "outside_journal_proofs",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
        {
          relname: "outside_journal_records",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
        {
          relname: "outside_journal_sources",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
      ]);
    });

    it("stops a monthly gift again, as the donor's own stop on the day it was made", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);

        const neighbour = await skippableGift(db, {
          sides: { A: gift.other, B: gift.side },
        });

        const untouched = await groupOf(neighbour);
        await expect(stopAgain(gift)).resolves.toBe("applied");
        await expect(groupOf(gift)).resolves.toEqual({
          commitment_status: "stop_pending",
          commitment_revision: 2,
          cancel_kind: "donor",
          cancel_user_id: null,
          cancel_at: RECORDED_AT,
        });
        await expect(cancelsOf(gift)).resolves.toEqual([
          {
            status: "queued",
            idem_key: `rec:${gift.group}:cancel`,
            park_reason: null,
            sub_id: gift.sub,
          },
        ]);
        await expect(groupOf(neighbour)).resolves.toEqual(untouched);
        await expect(cancelsOf(neighbour)).resolves.toEqual([]);
        await expect(stopAgain(gift)).resolves.toBe("held");
        await expect(cancelsOf(gift)).resolves.toHaveLength(1);
      }));

    it("holds a stop that the backup already had, and takes over its place in the journal", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await turnOn();
        await donorStops(db, gift);
        await expect(stopAgain(gift, 7)).resolves.toBe("held");
        await expect(records(gift)).resolves.toMatchObject([
          { kind: STOPPED, position: "7" },
        ]);
        await expect(cancelsOf(gift)).resolves.toHaveLength(1);
      }));

    it("leaves out a decision that was itself the damage, and records it when it is made for good", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const { tenant } = gift.side;
        await turnOn();
        await expect(stopAgain(gift, 1, true)).resolves.toBe("left_out");
        await expect(closeAgain(tenant, 2, true)).resolves.toBe("left_out");
        await expect(stopAgain(gift)).resolves.toBe("left_out");
        await expect(closeAgain(tenant)).resolves.toBe("left_out");
        await expect(statusOf(tenant)).resolves.toEqual([{ status: "active" }]);
        await expect(groupOf(gift)).resolves.toMatchObject({
          commitment_status: "active",
        });
        await expect(cancelsOf(gift)).resolves.toEqual([]);
        await expect(close(tenant)).resolves.toMatchObject(refused);
        await donorStops(db, gift);
        await expect(records(gift)).resolves.toMatchObject([
          { kind: STOPPED, position: "1" },
          { kind: CLOSED, position: "2" },
          { kind: STOPPED, position: null },
        ]);
      }));

    it("can't leave out a decision that the backup already holds", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await turnOn();
        await donorStops(db, gift);
        await expect(stopAgain(gift, 1, true)).resolves.toBe("held");
        await expect(records(gift)).resolves.toMatchObject([
          { kind: STOPPED, position: "1" },
        ]);
        await rowsOf(
          db,
          "UPDATE public.tenants SET status = 'closed' WHERE id = $1",
          [gift.other.tenant],
        );
        await expect(closeAgain(gift.other.tenant, 2, true)).resolves.toBe(
          "held",
        );
      }));

    it("applies a decision again when it holds the record but not the decision", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const { tenant } = gift.side;
        await turnOn();
        await rowsOf(
          db,
          `INSERT INTO private.outside_journal_records (kind, subject_id, organization_id, position)
           VALUES ($1, $2, $3, 1), ($4, $3, $3, 2)`,
          [STOPPED, gift.group, tenant, CLOSED],
        );
        await expect(stopAgain(gift)).resolves.toBe("applied");
        await expect(closeAgain(tenant)).resolves.toBe("applied");
        await expect(groupOf(gift)).resolves.toMatchObject({
          commitment_status: "stop_pending",
        });
        await expect(statusOf(tenant)).resolves.toEqual([{ status: "closed" }]);
        await expect(records(gift)).resolves.toMatchObject([
          { kind: STOPPED, position: "1" },
          { kind: CLOSED, position: "2" },
        ]);
      }));

    it.each(["stop_pending", "cancelled", "not_started"])(
      "holds a stop whose gift is already %s",
      (status) =>
        inTx(db, async () => {
          const gift = await skippableGift(db, { status });
          await expect(stopAgain(gift)).resolves.toBe("held");
          await expect(groupOf(gift)).resolves.toMatchObject({
            commitment_status: status,
            commitment_revision: 1,
          });
          await expect(cancelsOf(gift)).resolves.toEqual([]);
        }),
    );

    it("waits with a stop while the restored gift can't be stopped, and records nothing", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { status: "pending" });
        await expect(stopAgain(gift)).resolves.toBe("waiting");
        await rowsOf(
          db,
          "UPDATE public.recurring_groups SET commitment_status = 'active' WHERE id = $1",
          [gift.group],
        );
        await rowsOf(
          db,
          "UPDATE public.recurring_execution_legs SET sub_id = NULL WHERE cohort_id = $1",
          [gift.cohort],
        );
        await expect(stopAgain(gift)).resolves.toBe("waiting");
        await expect(groupOf(gift)).resolves.toMatchObject({
          commitment_status: "active",
          commitment_revision: 1,
        });
        await expect(records(gift)).resolves.toEqual([]);
        await rowsOf(
          db,
          "UPDATE public.recurring_execution_legs SET sub_id = $2 WHERE cohort_id = $1",
          [gift.cohort, gift.sub],
        );
        await expect(stopAgain(gift)).resolves.toBe("applied");
      }));

    it("records a stop on a disconnected account without a request to the provider, and lets the organization close later", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await rowsOf(
          db,
          "UPDATE public.payment_account_bindings SET status = 'disconnected' WHERE id = $1",
          [gift.side.binding],
        );
        await expect(stopAgain(gift)).resolves.toBe("unsent");
        await expect(cancelsOf(gift)).resolves.toMatchObject([
          { status: "parked", park_reason: "binding_disconnected" },
        ]);
        await expect(stopAgain(gift)).resolves.toBe("unsent");
        await expect(cancelsOf(gift)).resolves.toHaveLength(1);
        await subscriptionEvent(db, gift, null, {
          type: "customer.subscription.deleted",
          status: "canceled",
        });
        await expect(stopAgain(gift)).resolves.toBe("held");
        await expect(close(gift.side.tenant)).resolves.toMatchObject({
          ok: true,
        });
      }));

    it.each([
      ["dead_letter", null],
      ["refused", null],
      ["abandoned", null],
      ["parked", "outcome_unknown"],
    ])(
      "names a stop whose request to the provider ended as %s, until it is sent again",
      (status, reason) =>
        inTx(db, async () => {
          const gift = await skippableGift(db);
          await expect(stopAgain(gift)).resolves.toBe("applied");
          await expect(stopAgain(gift)).resolves.toBe("held");
          await rowsOf(
            db,
            "UPDATE public.recurring_provider_ops SET status = $2, park_reason = $3 WHERE group_id = $1",
            [gift.group, status, reason],
          );
          await expect(stopAgain(gift)).resolves.toBe("unsent");
          await rowsOf(db, "SELECT private.recurring_resend_cancel($1, $2)", [
            gift.side.tenant,
            gift.cohort,
          ]);
          await expect(cancelsOf(gift)).resolves.toMatchObject([
            { status: "queued" },
          ]);
          await expect(stopAgain(gift)).resolves.toBe("held");
        }),
    );

    it("names a gift and an organization that began after the backup", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const unknown = "26830000-0000-4000-8000-000000000001";
        await expect(
          apply(1, STOPPED, gift.side.tenant, unknown),
        ).resolves.toBe("missing");
        await expect(
          apply(2, STOPPED, gift.other.tenant, gift.group),
        ).resolves.toBe("missing");
        await expect(closeAgain(unknown, 3)).resolves.toBe("missing");
        await expect(closeAgain(unknown, 3)).resolves.toBe("missing");
        await expect(groupOf(gift)).resolves.toMatchObject({
          commitment_status: "active",
        });
      }));

    it("closes an organization again although its old rows look open, and only that one", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);

        await skippableGift(db, {
          sides: { A: gift.other, B: gift.side },
        });

        await expect(close(gift.side.tenant)).resolves.toMatchObject(refused);
        await expect(closeAgain(gift.side.tenant)).resolves.toBe("applied");
        await expect(statusOf(gift.side.tenant)).resolves.toEqual([
          { status: "closed" },
        ]);
        await expect(statusOf(gift.other.tenant)).resolves.toEqual([
          { status: "active" },
        ]);
        await expect(
          rowsOf(
            db,
            `SELECT user_id, action, details->>'previous_status' AS previous, details->>'new_status' AS next
               FROM public.audit_logs WHERE tenant_id = $1 AND resource_type = 'tenant'`,
            [gift.side.tenant],
          ),
        ).resolves.toEqual([
          {
            user_id: null,
            action: "tenant_status_changed",
            previous: "active",
            next: "closed",
          },
        ]);
        await expect(closeAgain(gift.side.tenant)).resolves.toBe("held");
        await expect(close(gift.other.tenant)).resolves.toMatchObject(refused);
      }));

    it("has nothing left to stop once the organization is closed", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db, { status: "pending" });
        await expect(stopAgain(gift, 1)).resolves.toBe("waiting");
        await expect(closeAgain(gift.side.tenant, 2)).resolves.toBe("applied");
        await expect(stopAgain(gift, 1)).resolves.toBe("held");
        await expect(cancelsOf(gift)).resolves.toEqual([]);
      }));

    it("refuses a kind it does not know", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        await expect(
          apply(1, "care_note_sealed", gift.side.tenant, gift.group),
        ).rejects.toThrow("outside_journal_kind");
      }));
  },
);
