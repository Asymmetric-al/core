import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readBoolean, readRowId } from "../../../fixtures/pg-results";
import { seedTenant } from "../database-guards/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-p2r1a-harness";
import { staff } from "../issue-2681/wp8a-rest1-harness";

type Values = Record<string, string | number | null>;

const KILL_SWITCHES = [
  "all_automation",
  "active_runs",
  "github_actions",
  "production_writes",
  "sandbox_networking",
  "dynamic_workflows",
  "model_policy_changes",
  "force_approval",
] as const;

const REASON = { reason: "Database rule check", source_surface: "api" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "money, audit, Eve and Support Hub tables refuse the write each rule exists to stop, whichever migration last changed them (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    const outcome = async (sql: string, params: unknown[] = []) => {
      const result = await attempt(db, sql, params);

      return result.ok
        ? `accepted ${result.rows.length}`
        : `${result.code} ${result.constraint ?? result.message}`;
    };

    const insertSql = (table: string, values: Values) => {
      const columns = Object.keys(values);

      return `INSERT INTO public.${table} (${columns.join(", ")})
              VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")}) RETURNING *`;
    };

    const insert = (table: string, values: Values) =>
      outcome(insertSql(table, values), Object.values(values));

    const create = async (table: string, values: Values) =>
      readRowId(
        (await db.query(insertSql(table, values), Object.values(values)))
          .rows[0],
      );

    const change = (table: string, id: string, column: string, value: string) =>
      outcome(
        `UPDATE public.${table} SET ${column} = $2 WHERE id = $1 RETURNING id`,
        [id, value],
      );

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

      const correction = await create("contribution_corrections", {
        ...REASON,
        tenant_id: tenant,
        donation_id: donation,
        correction_type: "refund",
      });

      const auditEvent = await create("contribution_operation_audit_events", {
        ...REASON,
        tenant_id: tenant,
        donation_id: donation,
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
        auditEvent,
        template,
        templateVersion,
      };
    }

    type Organization = Awaited<ReturnType<typeof organization>>;

    const refundOf = (side: Organization, amount: number) => ({
      tenant_id: side.tenant,
      donation_id: side.donation,
      idempotency_key: "refund-1",
      requested_amount: amount,
    });

    const notificationOf = (side: Organization) => ({
      tenant_id: side.tenant,
      idempotency_key: `notice-${randomUUID()}`,
      action_type: "refund",
      decision: "sent",
    });

    const correctionOf = (side: Organization) => ({
      ...REASON,
      tenant_id: side.tenant,
      donation_id: side.donation,
    });

    it.each<{
      table: string;
      key: string;
      constraint: string;
      values: (side: Organization) => Values;
    }>([
      {
        table: "contribution_refund_attempts",
        key: "idempotency_key",
        constraint:
          "contribution_refund_attempts_tenant_id_idempotency_key_key",
        values: (side) => refundOf(side, 1050),
      },
      {
        table: "contribution_adjustments",
        key: "idempotency_key",
        constraint: "idx_contribution_adjustments_idempotency",
        values: (side) => ({
          ...correctionOf(side),
          adjustment_type: "refund",
        }),
      },
      {
        table: "contribution_correction_requests",
        key: "idempotency_key",
        constraint: "idx_contribution_correction_requests_idempotency",
        values: (side) => ({ ...correctionOf(side), action_type: "refund" }),
      },
      {
        table: "contribution_notification_events",
        key: "idempotency_key",
        constraint: "idx_contribution_notification_events_idempotency",
        values: notificationOf,
      },
      {
        table: "mission_control_queues",
        key: "key",
        constraint: "mission_control_queues_tenant_id_key_key",
        values: (side) => ({ tenant_id: side.tenant, name: "Finance" }),
      },
    ])(
      "$table refuses a second row under a used $key, and accepts that $key from another organization",
      ({ table, key, constraint, values }) =>
        inTx(db, async () => {
          const A = await organization("A");
          const B = await organization("B");
          await role(db, "service_role");

          const write = (side: Organization, value: string) =>
            insert(table, { ...values(side), [key]: value });

          await expect(write(A, "key-1")).resolves.toBe("accepted 1");
          await expect(write(A, "key-1")).resolves.toBe(`23505 ${constraint}`);
          await expect(write(A, "key-2")).resolves.toBe("accepted 1");
          await expect(write(B, "key-1")).resolves.toBe("accepted 1");
        }),
    );

    it("gift_receipt_records refuses a second receipt for one donation, which the receipt writer reads as already issued", () =>
      inTx(db, async () => {
        const side = await organization("A");
        const another = await donate(side.tenant, side.donor, 2075);
        await role(db, "service_role");

        const issue = (donation: string, number: string) =>
          insert("gift_receipt_records", {
            tenant_id: side.tenant,
            donation_id: donation,
            receipt_number: number,
            status: "paid",
          });

        await expect(issue(side.donation, "R-1")).resolves.toBe("accepted 1");
        await expect(issue(side.donation, "R-2")).resolves.toBe(
          "23505 uq_gift_receipt_records_donation",
        );
        await expect(issue(another, "R-2")).resolves.toBe("accepted 1");
      }));

    it("contribution_refund_attempts refuses a refund of zero or less", () =>
      inTx(db, async () => {
        const side = await organization("A");
        await role(db, "service_role");

        const claim = (amount: number) =>
          insert("contribution_refund_attempts", refundOf(side, amount));

        const refusal =
          "23514 contribution_refund_attempts_requested_amount_check";

        await expect(claim(0)).resolves.toBe(refusal);
        await expect(claim(-1)).resolves.toBe(refusal);
        await expect(claim(1)).resolves.toBe("accepted 1");
      }));

    it("contribution_refund_attempts lets the service role update an attempt and never delete one", () =>
      inTx(db, async () => {
        const side = await organization("A");
        await role(db, "service_role");

        const table = "contribution_refund_attempts";
        const refusal = `42501 permission denied for table ${table}`;
        const id = await create(table, refundOf(side, 1050));

        await expect(
          change(table, id, "idempotency_key", "refund-2"),
        ).resolves.toBe("accepted 1");
        await expect(
          outcome(`DELETE FROM public.${table} WHERE id = $1`, [id]),
        ).resolves.toBe(refusal);
        await expect(outcome(`TRUNCATE public.${table}`)).resolves.toBe(
          refusal,
        );
      }));

    it("eve_audit_events lets the service role add an event, and never change or delete one", () =>
      inTx(db, async () => {
        const { tenant } = await seedTenant(db, "A");
        await role(db, "service_role");

        const table = "eve_audit_events";
        const refusal = `42501 permission denied for table ${table}`;

        const id = await create(table, {
          tenant_id: tenant,
          actor_id: "eve-service",
          identity_mode: "service",
          initiator_type: "system",
          initiator_id: "nightly",
          policy_id: "database-rules",
          policy_status: "ready",
          action: "audit.check",
          result: "blocked",
          evidence_summary: "Evidence",
          change_summary: "Change",
          decision_summary: "Decision",
        });

        await expect(change(table, id, "result", "succeeded")).resolves.toBe(
          refusal,
        );
        await expect(
          outcome(`DELETE FROM public.${table} WHERE id = $1`, [id]),
        ).resolves.toBe(refusal);
        await expect(outcome(`TRUNCATE public.${table}`)).resolves.toBe(
          refusal,
        );

        const column = await db.query<{ updatable: boolean }>(
          "SELECT has_any_column_privilege('service_role', $1, 'UPDATE') AS updatable",
          [`public.${table}`],
        );

        expect(
          readBoolean(column.rows[0]?.updatable),
          "an UPDATE grant on any single column",
        ).toBe(false);
      }));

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
              ...notificationOf(A),
              [column]: A[record],
            });

            await expect(
              insert(table, {
                ...notificationOf(A),
                [column]: B[record],
              }),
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

          const refusal =
            "23514 contribution notification template tenant mismatch";

          const binding = {
            tenant_id: A.tenant,
            template_id: A.template,
            family_key: "contribution_correction",
            variant_key: "refund",
          };

          const id = await create(table, binding);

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

    it("eve_governance_state holds exactly the eight kill switches, each true or false", () =>
      inTx(db, async () => {
        await role(db, "service_role");

        const set = (expression: string, name: string) =>
          outcome(
            `UPDATE public.eve_governance_state
                SET kill_switch_state = kill_switch_state ${expression}
              WHERE id = 'global' RETURNING id`,
            [name],
          );

        const refusal = "23514 eve_governance_state_kill_switch_shape_check";
        const turnOn = "|| jsonb_build_object($1::text, true)";

        for (const name of KILL_SWITCHES) {
          await expect(
            set("- $1::text", name),
            `${name} removed`,
          ).resolves.toBe(refusal);
          await expect(
            set("|| jsonb_build_object($1::text, 'on'::text)", name),
            `${name} set to text`,
          ).resolves.toBe(refusal);
          await expect(set(turnOn, name), `${name} turned on`).resolves.toBe(
            "accepted 1",
          );
        }

        await expect(set(turnOn, "another_switch")).resolves.toBe(refusal);
      }));

    it("eve_session_ownership ties an admin session to the admin who started it and a service session to no person", () =>
      inTx(db, async () => {
        const { tenant } = await seedTenant(db, "A");
        const { user } = await staff(db, { tenant }, "admin");

        const profile = readRowId(
          (
            await db.query(
              "SELECT id FROM public.profiles WHERE user_id = $1",
              [user],
            )
          ).rows[0],
        );

        await role(db, "service_role");

        const admin = {
          tenant_id: tenant,
          identity_mode: "admin",
          owner_actor_id: user,
          owner_profile_id: profile,
          initiator_type: "authenticated_admin",
          initiator_id: user,
        };

        const service = {
          tenant_id: tenant,
          identity_mode: "service",
          owner_actor_id: "eve-service",
          owner_profile_id: null,
          initiator_type: "schedule",
          initiator_id: "nightly",
        };

        const own = (values: Values) =>
          insert("eve_session_ownership", {
            session_id: randomUUID(),
            ...values,
          });

        await expect(own(admin)).resolves.toBe("accepted 1");

        for (const initiator_type of ["admin", "schedule", "system"]) {
          await expect(own({ ...service, initiator_type })).resolves.toBe(
            "accepted 1",
          );
        }

        for (const values of [
          { ...admin, owner_profile_id: null },
          { ...admin, initiator_id: "someone-else" },
          { ...admin, initiator_type: "admin" },
          { ...service, owner_profile_id: profile },
          { ...service, initiator_type: "authenticated_admin" },
          { ...service, initiator_type: "anonymous" },
          { ...service, identity_mode: "github_bot" },
        ]) {
          await expect(own(values), JSON.stringify(values)).resolves.toBe(
            "23514 eve_session_ownership_check",
          );
        }

        for (const column of ["session_id", "owner_actor_id", "initiator_id"]) {
          for (const value of ["  ", "x".repeat(201)]) {
            await expect(own({ ...service, [column]: value })).resolves.toBe(
              `23514 eve_session_ownership_${column}_check`,
            );
          }
        }
      }));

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
