import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { CONTRIBUTION_ACTION_TYPES } from "../../../../packages/api/src/admin/contribution-operations/types";
import { readRows } from "../../../fixtures/pg-results";
import { seedTenant } from "../database-guards/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-p2r1a-harness";
import { staff } from "../issue-2681/wp8a-rest1-harness";
import {
  asService,
  emptyRefusal,
  tableWrites,
} from "../issue-2674/database-rules-harness";
import type { Values } from "../issue-2674/database-rules-harness";

const REASON = { reason: "Contribution rule check", source_surface: "api" };

const SETTINGS = "contribution_approval_notification_settings";
const PREFERENCES = "contribution_approval_notification_preferences";
const NOTIFICATIONS = "contribution_approval_notifications";
const CORRECTIONS = "contribution_corrections";
const AUDIT_EVENTS = "contribution_operation_audit_events";
const REQUESTS = "contribution_correction_requests";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "contribution corrections, their audit events and approval notices name only records of their own organization and gift, whichever migration last changed them (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { outcome, insert, create } = tableWrites(db);

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function gift(tenant: string, donor: string) {
      const donation = await create("donations", {
        tenant_id: tenant,
        donor_id: donor,
        amount: 4050,
        currency: "usd",
        status: "processing",
      });

      const record = { ...REASON, tenant_id: tenant, donation_id: donation };

      const stagedGift = await create("staged_gifts", {
        tenant_id: tenant,
        donation_id: donation,
        amount: 4050,
      });

      return {
        donation,
        stagedGift,
        correction: await create(CORRECTIONS, {
          ...record,
          staged_gift_id: stagedGift,
          correction_type: "refund",
        }),
        auditEvent: await create(AUDIT_EVENTS, {
          ...record,
          staged_gift_id: stagedGift,
          operation: "refund",
        }),
        stagedOnly: await create(AUDIT_EVENTS, {
          ...REASON,
          tenant_id: tenant,
          staged_gift_id: stagedGift,
          operation: "refund",
        }),
        adjustment: await create("contribution_adjustments", {
          ...record,
          adjustment_type: "refund",
        }),
        request: await create(REQUESTS, { ...record, action_type: "refund" }),
      };
    }

    async function organization(label: string) {
      const { tenant, donor } = await seedTenant(db, label);

      return {
        ...(await gift(tenant, donor)),
        tenant,
        second: await gift(tenant, donor),
        person: (await staff(db, { tenant }, "finance")).user,
        task: await create("mission_control_tasks", {
          tenant_id: tenant,
          title: "Approve",
          source_module: "contributions",
          issue_type: "approval",
        }),
      };
    }

    type Organization = Awaited<ReturnType<typeof organization>>;

    const validRow = {
      [CORRECTIONS]: (side: Organization): Values => ({
        ...REASON,
        tenant_id: side.tenant,
        donation_id: side.donation,
        staged_gift_id: side.stagedGift,
        audit_event_id: side.auditEvent,
        correction_type: "refund",
      }),
      [AUDIT_EVENTS]: (side: Organization): Values => ({
        ...REASON,
        tenant_id: side.tenant,
        donation_id: side.donation,
        staged_gift_id: side.stagedGift,
        correction_id: side.correction,
        operation: "refund",
      }),
      [REQUESTS]: (side: Organization): Values => ({
        ...REASON,
        tenant_id: side.tenant,
        donation_id: side.donation,
        action_type: "refund",
        requested_by_profile_id: side.person,
        decided_by_profile_id: side.person,
        applied_adjustment_id: side.adjustment,
        approval_task_id: side.task,
        follow_up_task_id: side.task,
      }),
      [SETTINGS]: (side: Organization): Values => ({
        tenant_id: side.tenant,
        updated_by: side.person,
      }),
      [PREFERENCES]: (side: Organization): Values => ({
        tenant_id: side.tenant,
        profile_id: side.person,
      }),
      [NOTIFICATIONS]: (side: Organization): Values => ({
        tenant_id: side.tenant,
        correction_request_id: side.request,
        recipient_profile_id: side.person,
        channel: "email",
        kind: "reminder",
        dedupe_key: "key-1",
      }),
    };

    const refusal = (what: string) =>
      `23514 contribution operation ${what} mismatch`;

    const rewrite = (table: string, tenant: string, more: Values) =>
      outcome(
        `UPDATE public.${table} SET ${Object.keys(more)
          .map((column, index) => `${column} = $${index + 2}`)
          .join(", ")} WHERE tenant_id = $1 AND ctid = (
            SELECT max(ctid) FROM public.${table} WHERE tenant_id = $1) RETURNING tenant_id`,
        [tenant, ...Object.values(more)],
      );

    it.each([
      [CORRECTIONS, "donation_id", "donation", "donation tenant"],
      [CORRECTIONS, "staged_gift_id", "stagedGift", "staged gift tenant"],
      [CORRECTIONS, "audit_event_id", "auditEvent", "audit event tenant"],
      [AUDIT_EVENTS, "donation_id", "donation", "donation tenant"],
      [AUDIT_EVENTS, "staged_gift_id", "stagedGift", "staged gift tenant"],
      [AUDIT_EVENTS, "correction_id", "correction", "correction tenant"],
      [REQUESTS, "donation_id", "donation", "donation tenant"],
      [
        REQUESTS,
        "requested_by_profile_id",
        "person",
        "requester profile tenant",
      ],
      [REQUESTS, "decided_by_profile_id", "person", "decider profile tenant"],
      [
        REQUESTS,
        "applied_adjustment_id",
        "adjustment",
        "applied adjustment tenant",
      ],
      [REQUESTS, "approval_task_id", "task", "approval task tenant"],
      [REQUESTS, "follow_up_task_id", "task", "follow-up task tenant"],
      [SETTINGS, "updated_by", "person", "updater profile tenant"],
      [PREFERENCES, "profile_id", "person", "profile tenant"],
      [
        NOTIFICATIONS,
        "recipient_profile_id",
        "person",
        "recipient profile tenant",
      ],
      [
        NOTIFICATIONS,
        "correction_request_id",
        "request",
        "correction request tenant",
      ],
    ] as const)(
      "%s.%s refuses another organization's %s, on a new row and on a change, and the row cannot move there",
      (table, column, reference, what) =>
        inTx(db, async () => {
          const A = await organization("A");
          const B = await organization("B");
          const valid = validRow[table](A);

          await expect(
            insert(table, { ...valid, [column]: B[reference] }),
          ).resolves.toBe(refusal(what));
          await expect(insert(table, valid)).resolves.toBe("accepted 1");
          await expect(
            rewrite(table, A.tenant, { [column]: B[reference] }),
          ).resolves.toBe(refusal(what));
          await expect(
            rewrite(table, A.tenant, { [column]: A[reference] }),
          ).resolves.toBe("accepted 1");
          await expect(
            rewrite(table, A.tenant, { tenant_id: B.tenant }),
          ).resolves.toMatch(
            /^23514 contribution operation .* tenant mismatch$/,
          );
        }),
    );

    it.each([
      [
        CORRECTIONS,
        "staged_gift_id",
        "stagedGift",
        "staged gift donation",
        { audit_event_id: null },
      ],
      [CORRECTIONS, "audit_event_id", "auditEvent", "audit event donation", {}],
      [
        CORRECTIONS,
        "audit_event_id",
        "stagedOnly",
        "audit event staged gift",
        {},
      ],
      [
        AUDIT_EVENTS,
        "staged_gift_id",
        "stagedGift",
        "staged gift donation",
        { correction_id: null },
      ],
      [AUDIT_EVENTS, "correction_id", "correction", "correction donation", {}],
      [
        AUDIT_EVENTS,
        "correction_id",
        "correction",
        "correction staged gift",
        { donation_id: null },
      ],
      [
        REQUESTS,
        "applied_adjustment_id",
        "adjustment",
        "applied adjustment donation",
        {},
      ],
    ] as const)(
      "%s.%s refuses the %s of another gift of the same organization: %s mismatch",
      (table, column, reference, what, more) =>
        inTx(db, async () => {
          const A = await organization("A");
          const valid = { ...validRow[table](A), ...more };

          await expect(
            insert(table, { ...valid, [column]: A.second[reference] }),
          ).resolves.toBe(refusal(what));
          await expect(insert(table, valid)).resolves.toBe("accepted 1");
          await expect(
            rewrite(table, A.tenant, { [column]: A.second[reference] }),
          ).resolves.toBe(refusal(what));
        }),
    );

    it("a correction can be of every type the server names, and of no unknown type", () =>
      inTx(db, async () => {
        const valid = validRow[CORRECTIONS](await organization("A"));

        for (const correction_type of CONTRIBUTION_ACTION_TYPES) {
          await expect(
            insert(CORRECTIONS, { ...valid, correction_type }),
            correction_type,
          ).resolves.toBe("accepted 1");
        }

        await expect(
          insert(CORRECTIONS, { ...valid, correction_type: "another" }),
        ).resolves.toBe("23514 contribution_corrections_correction_type_check");
      }));

    it("the records refuse a row without what they are about", () =>
      inTx(db, async () => {
        const A = await organization("A");

        for (const [table, columns] of [
          [CORRECTIONS, ["donation_id", "correction_type", "reason"]],
          [AUDIT_EVENTS, ["operation", "source_surface"]],
          [PREFERENCES, ["profile_id"]],
          [
            NOTIFICATIONS,
            ["correction_request_id", "channel", "kind", "dedupe_key"],
          ],
        ] as const) {
          for (const column of columns) {
            await expect(
              insert(table, { ...validRow[table](A), [column]: null }),
              `${table}.${column}`,
            ).resolves.toBe(emptyRefusal(table, column));
          }
        }
      }));

    it("an organization has one approval notice setting and a person one preference in it, both starting with notices in the app and none by email", () =>
      inTx(db, async () => {
        const A = await organization("A");
        const B = await organization("B");
        const start = { in_app_enabled: true, email_enabled: false };

        for (const [table, constraint, started] of [
          [
            SETTINGS,
            "contribution_approval_notification_settings_pkey",
            { ...start, create_approval_task: true },
          ],
          [
            PREFERENCES,
            "contribution_approval_notification_pre_tenant_id_profile_id_key",
            start,
          ],
        ] as const) {
          await expect(insert(table, validRow[table](A))).resolves.toBe(
            "accepted 1",
          );
          await expect(insert(table, validRow[table](A))).resolves.toBe(
            `23505 ${constraint}`,
          );
          await expect(insert(table, validRow[table](B))).resolves.toBe(
            "accepted 1",
          );
          await expect(
            db.query(
              `SELECT ${Object.keys(started).join(", ")} FROM public.${table} WHERE tenant_id = $1`,
              [A.tenant],
            ),
          ).resolves.toHaveProperty("rows", [started]);
        }

        await expect(
          insert(PREFERENCES, {
            tenant_id: A.tenant,
            profile_id: (await staff(db, A, "admin")).user,
          }),
        ).resolves.toBe("accepted 1");
      }));

    it("a deleted task leaves its correction request in place without it, and a deleted request takes its notices along", () =>
      inTx(db, async () => {
        const A = await organization("A");
        const request = await create(REQUESTS, validRow[REQUESTS](A));

        await insert(NOTIFICATIONS, {
          ...validRow[NOTIFICATIONS](A),
          correction_request_id: request,
        });

        for (const column of ["approval_task_id", "follow_up_task_id"]) {
          await expect(
            insert(REQUESTS, {
              ...validRow[REQUESTS](A),
              [column]: randomUUID(),
            }),
          ).resolves.toBe(`23503 ${REQUESTS}_${column}_fkey`);
        }

        await expect(
          insert(NOTIFICATIONS, {
            ...validRow[NOTIFICATIONS](A),
            correction_request_id: randomUUID(),
            dedupe_key: "key-2",
          }),
        ).resolves.toBe(`23503 ${NOTIFICATIONS}_correction_request_id_fkey`);

        await db.query(
          "DELETE FROM public.mission_control_tasks WHERE id = $1",
          [A.task],
        );
        await expect(
          db.query(
            `SELECT approval_task_id, follow_up_task_id FROM public.${REQUESTS} WHERE id = $1`,
            [request],
          ),
        ).resolves.toHaveProperty("rows", [
          { approval_task_id: null, follow_up_task_id: null },
        ]);
        await db.query(`DELETE FROM public.${REQUESTS} WHERE id = $1`, [
          request,
        ]);
        await expect(
          db.query(
            `SELECT 1 FROM public.${NOTIFICATIONS} WHERE tenant_id = $1`,
            [A.tenant],
          ),
        ).resolves.toHaveProperty("rows", []);
      }));

    it.each([
      ["last_reminder_at", "escalated_at"],
      ["escalated_at", "last_reminder_at"],
    ] as const)(
      "a late approval step stamps %s and records each notice once, only while the organization's request is pending",
      (field, other) =>
        inTx(db, async () => {
          const A = await organization("A");
          const B = await organization("B");
          const at = "2026-01-02T03:04:05.000Z";

          const step = async (
            tenant: string,
            keys: string[],
            more: { field?: string; at?: null; notices?: string } = {},
          ) => {
            const answer = await asService(
              db,
              `SELECT notifications_created AS created, stamped
                 FROM public.ensure_contribution_approval_sla_notifications($1, $2, $3, $4, $5::jsonb)`,
              [
                tenant,
                A.request,
                more.field ?? field,
                more.at === null ? null : at,
                more.notices ??
                  JSON.stringify(
                    keys.map((dedupe_key) => ({
                      recipient_profile_id: A.person,
                      channel: "in_app",
                      kind: "escalation",
                      dedupe_key,
                    })),
                  ),
              ],
            );

            return answer.ok ? answer.rows : answer.message;
          };

          const saved = async () => {
            const { rows } = await db.query(
              `SELECT r.last_reminder_at, r.escalated_at,
                        (SELECT count(*)::int FROM public.${NOTIFICATIONS} WHERE tenant_id = $2) AS notices,
                        (SELECT count(*)::int FROM public.${NOTIFICATIONS}
                          WHERE tenant_id = $2 AND recipient_profile_id = $3
                            AND channel = 'in_app' AND kind = 'escalation') AS as_asked
                   FROM public.${REQUESTS} AS r WHERE r.id = $1`,
              [A.request, A.tenant, A.person],
            );

            return readRows(rows);
          };

          await expect(
            insert(NOTIFICATIONS, validRow[NOTIFICATIONS](B)),
          ).resolves.toBe("accepted 1");
          await expect(step(B.tenant, ["key-1"])).resolves.toEqual([
            { created: 0, stamped: false },
          ]);
          await expect(
            step(A.tenant, [], { field: "updated_at" }),
          ).resolves.toBe("invalid contribution approval SLA field");
          await expect(step(A.tenant, [], { at: null })).resolves.toBe(
            "contribution approval SLA timestamp is required",
          );
          await expect(step(A.tenant, [], { notices: "{}" })).resolves.toBe(
            "contribution approval SLA notifications must be an array",
          );
          await expect(saved()).resolves.toEqual([
            {
              last_reminder_at: null,
              escalated_at: null,
              notices: 0,
              as_asked: 0,
            },
          ]);
          await expect(
            step(A.tenant, ["key-1", "key-1", "key-2"]),
          ).resolves.toEqual([{ created: 2, stamped: true }]);
          await expect(step(A.tenant, ["key-1", "key-3"])).resolves.toEqual([
            { created: 1, stamped: true },
          ]);

          const stamped = {
            [field]: new Date(at),
            [other]: null,
            notices: 3,
            as_asked: 3,
          };

          await expect(saved()).resolves.toEqual([stamped]);
          await db.query(
            `UPDATE public.${REQUESTS} SET status = 'approved' WHERE id = $1`,
            [A.request],
          );
          await expect(step(A.tenant, ["key-4"])).resolves.toEqual([
            { created: 0, stamped: false },
          ]);
          await expect(saved()).resolves.toEqual([stamped]);
          await expect(
            insert(NOTIFICATIONS, validRow[NOTIFICATIONS](A)),
          ).resolves.toBe(
            "23505 contribution_approval_notifications_tenant_id_dedupe_key_key",
          );
        }),
    );
  },
);
