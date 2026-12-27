import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readBoolean } from "../../../fixtures/pg-results";
import { seedTenant } from "../database-guards/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-p2r1a-harness";
import { staff } from "../issue-2681/wp8a-rest1-harness";
import { emptyRefusal, tableWrites } from "./database-rules-harness";
import type { Values } from "./database-rules-harness";

const REASON = { reason: "Database rule check", source_surface: "api" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "money, receipt, notification and Support Hub tables refuse the write each rule exists to stop, whichever migration last changed them (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const { outcome, insert, create, change } = tableWrites(db);

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    const donate = (tenant: string, donor: string, amount: number) =>
      create("donations", {
        tenant_id: tenant,
        donor_id: donor,
        amount,
        currency: "usd",
        status: "processing",
      });

    async function organization(label: string) {
      const { tenant, donor } = await seedTenant(db, label);
      const donation = await donate(tenant, donor, 4050);
      const record = { ...REASON, tenant_id: tenant, donation_id: donation };

      const correction = await create("contribution_corrections", {
        ...record,
        correction_type: "refund",
      });

      const adjustment = await create("contribution_adjustments", {
        ...record,
        adjustment_type: "refund",
      });

      const auditEvent = await create("contribution_operation_audit_events", {
        ...record,
        operation: "refund",
      });

      const template = await create("email_templates", {
        tenant_id: tenant,
        name: `Correction ${label}`,
      });

      const templateVersion = await create("email_template_versions", {
        tenant_id: tenant,
        template_id: template,
        version: 1,
        builder: "react_email",
        design_json: "{}",
      });

      return {
        tenant,
        donor,
        donation,
        correction,
        adjustment,
        auditEvent,
        template,
        templateVersion,
      };
    }

    type Organization = Awaited<ReturnType<typeof organization>>;

    const giftRecord = (side: Organization) => ({
      ...REASON,
      tenant_id: side.tenant,
      donation_id: side.donation,
    });

    const validRow = {
      contribution_refund_attempts: (side: Organization): Values => ({
        tenant_id: side.tenant,
        donation_id: side.donation,
        idempotency_key: randomUUID(),
        requested_amount: 1050,
      }),
      contribution_adjustments: (side: Organization): Values => ({
        ...giftRecord(side),
        adjustment_type: "refund",
      }),
      contribution_correction_requests: (side: Organization): Values => ({
        ...giftRecord(side),
        action_type: "refund",
      }),
      contribution_corrections: (side: Organization): Values => ({
        ...giftRecord(side),
        correction_type: "refund",
      }),
      contribution_operation_audit_events: (side: Organization): Values => ({
        ...giftRecord(side),
        operation: "refund",
      }),
      contribution_receipt_snapshots: (side: Organization): Values => ({
        tenant_id: side.tenant,
        donation_id: side.donation,
        kind: "email",
      }),
      contribution_notification_events: (side: Organization): Values => ({
        tenant_id: side.tenant,
        idempotency_key: randomUUID(),
        action_type: "refund",
        decision: "sent",
      }),
      email_template_system_bindings: (side: Organization): Values => ({
        tenant_id: side.tenant,
        template_id: side.template,
        family_key: "contribution_correction",
        variant_key: "refund",
      }),
      mission_control_queues: (side: Organization): Values => ({
        tenant_id: side.tenant,
        name: "Finance",
      }),
      gift_receipt_records: (side: Organization): Values => ({
        tenant_id: side.tenant,
        donation_id: side.donation,
        receipt_number: "R-1",
        status: "processing",
      }),
    };

    const finished = new Map<string, Values>([
      [
        "contribution_refund_attempts",
        {
          state: "finalized",
          provider_outcome: '{"status":"succeeded"}',
          finalized_at: "2026-01-01T00:00:00Z",
        },
      ],
      ["contribution_adjustments", { status: "reversed" }],
      ["contribution_correction_requests", { status: "approved" }],
    ]);

    it.each([
      [
        "contribution_refund_attempts",
        "idempotency_key",
        "contribution_refund_attempts_tenant_id_idempotency_key_key",
      ],
      [
        "contribution_refund_attempts",
        "provider_reference_id",
        "idx_contribution_refund_attempts_tenant_provider_reference",
      ],
      [
        "contribution_adjustments",
        "idempotency_key",
        "idx_contribution_adjustments_idempotency",
      ],
      [
        "contribution_correction_requests",
        "idempotency_key",
        "idx_contribution_correction_requests_idempotency",
      ],
      [
        "contribution_notification_events",
        "idempotency_key",
        "idx_contribution_notification_events_idempotency",
      ],
      [
        "email_template_system_bindings",
        "family_key",
        "email_template_system_binding_tenant_id_family_key_variant__key",
      ],
      [
        "email_template_system_bindings",
        "variant_key",
        "email_template_system_binding_tenant_id_family_key_variant__key",
      ],
      [
        "mission_control_queues",
        "key",
        "mission_control_queues_tenant_id_key_key",
      ],
    ] as const)(
      "%s refuses a second row under a used %s, even when the first is finished, and accepts that value from another organization",
      (table, key, constraint) =>
        inTx(db, async () => {
          const A = await organization("A");
          const B = await organization("B");
          await role(db, "service_role");

          const write = (side: Organization, value: string, more?: Values) =>
            insert(table, { ...validRow[table](side), ...more, [key]: value });

          await expect(write(A, "key-1", finished.get(table))).resolves.toBe(
            "accepted 1",
          );
          await expect(write(A, "key-1")).resolves.toBe(`23505 ${constraint}`);
          await expect(write(A, "key-2")).resolves.toBe("accepted 1");
          await expect(write(B, "key-1")).resolves.toBe("accepted 1");
        }),
    );

    it.each([
      ["contribution_adjustments", "status", ["applied", "reversed"]],
      ["contribution_receipt_snapshots", "kind", ["email", "pdf"]],
    ] as const)("%s.%s is one of %j", (table, column, listed) =>
      inTx(db, async () => {
        const side = await organization("A");
        await role(db, "service_role");

        const write = (value: string) =>
          insert(table, { ...validRow[table](side), [column]: value });

        for (const value of listed) {
          await expect(write(value), value).resolves.toBe("accepted 1");
        }

        await expect(write("another")).resolves.toBe(
          `23514 ${table}_${column}_check`,
        );
      }),
    );

    it.each([
      ["contribution_adjustments", "donation_id", emptyRefusal],
      ["contribution_adjustments", "effective_values", emptyRefusal],
      ["contribution_receipt_snapshots", "kind", emptyRefusal],
      ["contribution_notification_events", "idempotency_key", emptyRefusal],
      [
        "contribution_correction_requests",
        "donation_id",
        () => "23514 contribution_change_generation",
      ],
      ["contribution_refund_attempts", "requested_amount", emptyRefusal],
      ["contribution_refund_attempts", "state", emptyRefusal],
      ["gift_receipt_records", "donation_id", emptyRefusal],
      ["gift_receipt_records", "snapshot", emptyRefusal],
    ] as const)("%s refuses a row with no %s", (table, column, refusal) =>
      inTx(db, async () => {
        const side = await organization("A");
        await role(db, "service_role");

        await expect(
          insert(table, { ...validRow[table](side), [column]: null }),
        ).resolves.toBe(refusal(table, column));
      }),
    );

    it.each([
      ["contribution_adjustments", "effective_values", {}],
      ["contribution_refund_attempts", "state", "claimed"],
      ["gift_receipt_records", "snapshot", {}],
    ] as const)("a new row in %s has %s %j", (table, column, start) =>
      inTx(db, async () => {
        const id = await create(
          table,
          validRow[table](await organization("A")),
        );

        await expect(
          db.query(
            `SELECT ${column} AS start FROM public.${table} WHERE id = $1`,
            [id],
          ),
        ).resolves.toHaveProperty("rows", [{ start }]);
      }),
    );

    it("the service role can read, add and change rows in the tables the server writes as itself", async () => {
      await expect(
        db.query(
          `SELECT name, privilege
             FROM unnest($1::text[]) AS name, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) AS privilege
            WHERE NOT has_table_privilege('service_role', 'public.' || name, privilege)`,
          [
            [
              "contribution_adjustments",
              "contribution_approval_notification_preferences",
              "contribution_approval_notification_settings",
              "contribution_approval_notifications",
              "contribution_approval_policies",
              "contribution_correction_requests",
              "contribution_corrections",
              "contribution_notification_events",
              "contribution_notification_settings",
              "contribution_operation_audit_events",
              "contribution_receipt_delivery_policies",
              "contribution_receipt_snapshots",
              "contribution_refund_attempts",
              "email_template_system_bindings",
              "eve_run_summaries",
              "gift_receipt_records",
              "mission_control_attention_items",
              "mission_control_queues",
              "mission_control_task_comments",
              "mission_control_task_events",
              "mission_control_task_links",
              "mission_control_task_reminders",
              "mission_control_tasks",
            ],
          ],
        ),
      ).resolves.toHaveProperty("rows", []);
    });

    it("no API role may enter the private schema, where migrations keep their saved copies", async () => {
      await expect(
        db.query(
          `SELECT name FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS name
            WHERE has_schema_privilege(name, 'private', 'USAGE')`,
        ),
      ).resolves.toHaveProperty("rows", []);
    });

    const pointsNowhere = (table: string, column: string, parent: string) =>
      `SELECT 1 FROM public.${table} AS child WHERE id = $1 AND ${column} IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM public.${parent} AS parent WHERE parent.id = child.${column})`;

    it.each([
      [
        "contribution_adjustments",
        "23503 contribution_adjustments_donation_id_fkey",
      ],
      [
        "contribution_correction_requests",
        "23503 contribution_correction_requests_donation_id_fkey",
      ],
      [
        "contribution_refund_attempts",
        "23503 contribution refund attempt donation tenant mismatch",
      ],
    ] as const)(
      "%s refuses a missing donation, and never points at one that was deleted",
      (table, refusal) =>
        inTx(db, async () => {
          const side = await organization("A");
          const id = await create(table, validRow[table](side));

          await expect(
            insert(table, {
              ...validRow[table](side),
              donation_id: randomUUID(),
            }),
          ).resolves.toBe(refusal);

          await expect(
            outcome("DELETE FROM public.donations WHERE id = $1 RETURNING id", [
              side.donation,
            ]),
          ).resolves.toBe("accepted 1");

          await expect(
            outcome(pointsNowhere(table, "donation_id", "donations"), [id]),
          ).resolves.toBe("accepted 0");
        }),
    );

    it.each([
      [
        "contribution_adjustments",
        "correction_id",
        "correction",
        "23503 contribution_adjustments_correction_id_fkey",
      ],
      [
        "contribution_refund_attempts",
        "correction_id",
        "correction",
        "23503 contribution refund attempt correction tenant mismatch",
      ],
      [
        "contribution_correction_requests",
        "applied_adjustment_id",
        "adjustment",
        "23503 contribution_correction_requests_applied_adjustment_id_fkey",
      ],
      [
        "contribution_receipt_snapshots",
        "adjustment_id",
        "adjustment",
        "23503 contribution_receipt_snapshots_adjustment_id_fkey",
      ],
    ] as const)(
      "%s.%s refuses a missing %s, and the row outlives a deleted one without pointing at it",
      (table, column, parent, refusal) =>
        inTx(db, async () => {
          const side = await organization("A");

          const id = await create(table, {
            ...validRow[table](side),
            [column]: side[parent],
          });

          await expect(
            insert(table, {
              ...validRow[table](side),
              [column]: randomUUID(),
            }),
          ).resolves.toBe(refusal);

          await expect(
            outcome(
              `DELETE FROM public.contribution_${parent}s WHERE id = $1 RETURNING id`,
              [side[parent]],
            ),
          ).resolves.toBe("accepted 1");
          await expect(
            outcome(
              `SELECT 1 FROM public.${table} WHERE id = $1 AND ${column} IS NULL`,
              [id],
            ),
          ).resolves.toBe("accepted 1");
        }),
    );

    it("gift_receipt_records refuses a second receipt for one donation whatever its status, which the receipt writer reads as already issued", () =>
      inTx(db, async () => {
        const side = await organization("A");
        const another = await donate(side.tenant, side.donor, 2075);
        await role(db, "service_role");

        const issue = (receipt_number: string, more: Values) =>
          insert("gift_receipt_records", {
            ...validRow.gift_receipt_records(side),
            receipt_number,
            ...more,
          });

        await expect(issue("R-1", {})).resolves.toBe("accepted 1");
        await expect(issue("R-2", { status: "paid" })).resolves.toBe(
          "23505 uq_gift_receipt_records_donation",
        );
        await expect(
          issue("R-2", { status: "paid", donation_id: another }),
        ).resolves.toBe("accepted 1");
      }));

    it("contribution_refund_attempts refuses a refund of zero, less, or more than the gift", () =>
      inTx(db, async () => {
        const side = await organization("A");
        await role(db, "service_role");

        const table = "contribution_refund_attempts";

        const claim = (amount: number) =>
          insert(table, { ...validRow[table](side), requested_amount: amount });

        const refusal =
          "23514 contribution_refund_attempts_requested_amount_check";

        await expect(claim(0)).resolves.toBe(refusal);
        await expect(claim(-1)).resolves.toBe(refusal);
        await expect(claim(3_000_000_000)).resolves.toBe(
          "23514 Refund exceeds the unreserved balance.",
        );
        await expect(claim(1)).resolves.toBe("accepted 1");
      }));

    it.each([
      ["contribution_refund_attempts", "idempotency_key", "refund-2"],
      ["contribution_adjustments", "reason", "Changed"],
      ["gift_receipt_records", "receipt_number", "R-2"],
      ["contribution_corrections", "reason", "Changed"],
      ["contribution_operation_audit_events", "reason", "Changed"],
      ["contribution_correction_requests", "reason", "Changed"],
      ["contribution_receipt_snapshots", "kind", "pdf"],
    ] as const)(
      "%s lets the service role add, read and update a row and never delete one",
      (table, column, value) =>
        inTx(db, async () => {
          const side = await organization("A");
          await role(db, "service_role");

          const refusal = `42501 permission denied for table ${table}`;
          const id = await create(table, validRow[table](side));

          await expect(change(table, id, column, value)).resolves.toBe(
            "accepted 1",
          );
          await expect(
            outcome(`DELETE FROM public.${table} WHERE id = $1`, [id]),
          ).resolves.toBe(refusal);
          await expect(outcome(`TRUNCATE public.${table}`)).resolves.toBe(
            refusal,
          );
          await expect(
            outcome(
              `SELECT 1 FROM public.${table} WHERE id = $1 AND ${column} = $2`,
              [id, value],
            ),
          ).resolves.toBe("accepted 1");
        }),
    );

    describe("a row cannot point at another organization's record", () => {
      it.each([
        ["template_id", "template", "template"],
        ["template_version_id", "templateVersion", "template version"],
        ["operation_audit_event_id", "auditEvent", "audit event"],
        ["correction_id", "correction", "correction"],
        ["recipient_donor_id", "donor", "donor"],
      ] as const)(
        "contribution_notification_events.%s",
        (column, record, name) =>
          inTx(db, async () => {
            const A = await organization("A");
            const B = await organization("B");
            await role(db, "service_role");

            const table = "contribution_notification_events";
            const refusal = `23514 contribution notification ${name} tenant mismatch`;

            const id = await create(table, {
              ...validRow[table](A),
              [column]: A[record],
            });

            await expect(
              insert(table, { ...validRow[table](A), [column]: B[record] }),
            ).resolves.toBe(refusal);
            await expect(change(table, id, column, B[record])).resolves.toBe(
              refusal,
            );
            await expect(
              change(table, id, "tenant_id", B.tenant),
            ).resolves.toBe(refusal);
          }),
      );

      it("email_template_system_bindings.template_id", () =>
        inTx(db, async () => {
          const A = await organization("A");
          const B = await organization("B");
          await role(db, "service_role");

          const table = "email_template_system_bindings";
          const binding = validRow[table](A);
          const id = await create(table, binding);

          const refusal =
            "23514 contribution notification template tenant mismatch";

          await expect(
            insert(table, {
              ...binding,
              template_id: B.template,
              variant_key: "void",
            }),
          ).resolves.toBe(refusal);
          await expect(
            change(table, id, "template_id", B.template),
          ).resolves.toBe(refusal);
          await expect(change(table, id, "tenant_id", B.tenant)).resolves.toBe(
            refusal,
          );
        }));
    });

    it("support_contacts and support_tickets stamp updated_at on every update", () =>
      inTx(db, async () => {
        const { tenant } = await seedTenant(db, "A");
        const { user } = await staff(db, { tenant }, "development");
        await role(db, "service_role");

        const contact = await create("support_contacts", {
          tenant_id: tenant,
          name: "Contact",
          email: "contact@example.test",
          relationship: "donor",
          updated_at: "2020-01-01T00:00:00Z",
        });

        const ticket = await create("support_tickets", {
          tenant_id: tenant,
          public_id: "SUP-1",
          created_by: user,
          queue_id: "donor_care",
          subject: "Subject",
          summary: "Summary",
          updated_at: "2020-01-01T00:00:00Z",
        });

        for (const [table, id, column] of [
          ["support_contacts", contact, "name"],
          ["support_tickets", ticket, "subject"],
        ] as const) {
          await expect(change(table, id, column, "Changed")).resolves.toBe(
            "accepted 1",
          );

          const updated = await db.query<{ stamped: boolean }>(
            `SELECT updated_at = now() AS stamped FROM public.${table} WHERE id = $1`,
            [id],
          );

          expect(readBoolean(updated.rows[0]?.stamped), table).toBe(true);
        }
      }));
  },
);
