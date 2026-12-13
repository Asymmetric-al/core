import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const releaseGuide = readFileSync("docs/ops/release-job.md", "utf-8");
const tenantGuardDoc = readFileSync("docs/security/tenant-guard.md", "utf-8");

const batchKeysRollback = readFileSync(
  "supabase/migrations/rollback_20270152010000_batch_tenant_keys.sql",
  "utf-8",
);

const BATCH_TENANT_KEYS_FOREIGN_KEYS = [
  {
    name: "contribution_operation_batch_items_batch_id_fkey",
    child: "public.contribution_operation_batch_items",
    column: "batch_id",
    parent: "public.contribution_operation_batches",
  },
  {
    name: "contribution_operation_batch_items_donation_id_fkey",
    child: "public.contribution_operation_batch_items",
    column: "donation_id",
    parent: "public.donations",
  },
  {
    name: "contribution_operation_batch_items_staged_gift_id_fkey",
    child: "public.contribution_operation_batch_items",
    column: "staged_gift_id",
    parent: "public.staged_gifts",
  },
  {
    name: "contribution_operation_batch_item_operation_audit_event_id_fkey",
    child: "public.contribution_operation_batch_items",
    column: "operation_audit_event_id",
    parent: "public.contribution_operation_audit_events",
  },
  {
    name: "contribution_operation_batch_items_task_id_fkey",
    child: "public.contribution_operation_batch_items",
    column: "task_id",
    parent: "public.mission_control_tasks",
  },
  {
    name: "contribution_operation_batches_activity_audit_event_id_fkey",
    child: "public.contribution_operation_batches",
    column: "activity_audit_event_id",
    parent: "public.contribution_operation_audit_events",
  },
  {
    name: "contribution_operation_audit_events_donor_id_fkey",
    child: "public.contribution_operation_audit_events",
    column: "donor_id",
    parent: "public.donors",
  },
  {
    name: "contribution_notification_events_email_send_log_id_fkey",
    child: "public.contribution_notification_events",
    column: "email_send_log_id",
    parent: "public.email_send_logs",
  },
  {
    name: "follower_requests_donor_id_fkey",
    child: "public.follower_requests",
    column: "donor_id",
    parent: "public.donors",
  },
  {
    name: "support_bulk_move_operations_retry_of_fkey",
    child: "public.support_bulk_move_operations",
    column: "retry_of",
    parent: "public.support_bulk_move_operations",
  },
] as const;

const BATCH_TENANT_KEYS_UNIQUE_CONSTRAINTS = [
  "staged_gifts_tenant_id_id_key",
  "contribution_operation_batches_tenant_id_id_key",
  "contribution_operation_audit_events_tenant_id_id_key",
  "mission_control_tasks_tenant_id_id_key",
  "email_send_logs_tenant_id_id_key",
] as const;

describe("AL-2671 batch tenant key and donor key release guide", () => {
  it("includes a read-only 10-FK cross-tenant preflight query alongside the donor key preflight", () => {
    const preflightSection =
      releaseGuide.split(/^## .*preflight\r?$/m)[1]?.split(/\r?\n## /)[0] ?? "";

    expect(preflightSection).toContain("20270152010000");
    expect(preflightSection).toContain("20270152020000");
    expect(preflightSection).toContain("20270155010000");
    expect(preflightSection).toContain("duplicate_donor_groups");

    const sqlBlocks = [
      ...preflightSection.matchAll(/```sql\r?\n([\s\S]*?)```/g),
    ].map((match) => match[1] ?? "");

    const batchKeysBlock = sqlBlocks.find((block) =>
      block.includes("follower_requests_donor_id_fkey"),
    );

    expect(batchKeysBlock).toBeDefined();

    const normalizedSql = (batchKeysBlock ?? "").replaceAll(/\s+/g, " ");

    for (const fk of BATCH_TENANT_KEYS_FOREIGN_KEYS) {
      expect(normalizedSql, fk.name).toContain(`'${fk.name}'`);
      expect(normalizedSql, `${fk.name} child`).toContain(fk.child);
      expect(normalizedSql, `${fk.name} column`).toContain(`c.${fk.column}`);
      expect(normalizedSql, `${fk.name} parent`).toContain(fk.parent);
    }

    expect(normalizedSql).toMatch(/IS DISTINCT FROM c\.tenant_id/);
    expect(normalizedSql).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP)\b/i);
  });

  it("documents commit-before-ledger-write committed-checks for 20270152010000 and 20270156010000 and direct-dispatch idempotency for concurrent and validation files", () => {
    const recoverySection =
      releaseGuide
        .split(
          "#### If the migration committed but its ledger row is missing",
        )[1]
        ?.split(/\r?\n### /)[0] ?? "";

    expect(recoverySection).toContain("20270152010000");
    expect(recoverySection).toContain("20270156010000");
    expect(recoverySection).toContain("55000");
    expect(recoverySection).toContain("already associated with a constraint");
    expect(recoverySection).toContain("migration repair --status applied");

    for (const uniqueName of BATCH_TENANT_KEYS_UNIQUE_CONSTRAINTS) {
      expect(recoverySection, uniqueName).toContain(uniqueName);
    }

    for (const fk of BATCH_TENANT_KEYS_FOREIGN_KEYS) {
      expect(recoverySection, fk.name).toContain(fk.name);
    }

    expect(recoverySection).toContain("donors_tenant_id_party_id_key");

    expect(recoverySection).toContain("20270152000100");
    expect(recoverySection).toContain("20270152000500");
    expect(recoverySection).toContain("20270152020000");
    expect(recoverySection).toContain("20270155010000");
    expect(recoverySection).toContain("20270157010000");
    expect(recoverySection).toMatch(/idempotent/i);
    expect(recoverySection).toMatch(/indisvalid\s*=\s*false/i);
  });

  it("describes pinned supabase@2.121.0 simple-query execution, separate ledger insert, and hosted preview-database rehearsal requirement", () => {
    const migrateSection =
      releaseGuide
        .split("**When `db push` stops part way.**")[1]
        ?.split("**`supabase db push` does not print")[0] ?? "";

    expect(migrateSection).toContain("2.121.0");
    expect(migrateSection).toContain("@effect/sql-pg");
    expect(migrateSection).toContain("exec_simple_query");
    expect(migrateSection).toMatch(/separate.*extended-protocol/i);
    expect(migrateSection).toContain("preview-database");
  });

  it("documents the 7-version ledger revert requirement in rollback_20270152010000_batch_tenant_keys.sql header", () => {
    const header = batchKeysRollback.split(/^BEGIN;/m)[0] ?? "";

    expect(header).toContain("20270152000100");
    expect(header).toContain("20270152000500");
    expect(header).toContain("20270152010000");
    expect(header).toContain("20270152020000");
    expect(header).toMatch(/seven|7/i);
    expect(header).toMatch(/underlying indexes/i);
    expect(header).toMatch(/supabase db push/i);
    expect(header).toMatch(/revert/i);
  });

  it("documents the 7-file batch-tenant-key split and convalidated rule in docs/security/tenant-guard.md", () => {
    const donorFollowupLine =
      tenantGuardDoc
        .split(/\r?\n/)
        .find((line) =>
          line.includes("contribution_operation_audit_events_donor_id_fkey"),
        ) ?? "";

    expect(donorFollowupLine).toContain("20270152000100");
    expect(donorFollowupLine).toContain("20270152000500");
    expect(donorFollowupLine).toContain("20270152010000");
    expect(donorFollowupLine).toContain("20270152020000");

    const sameTenantLine =
      tenantGuardDoc
        .split(/\r?\n/)
        .find((line) => line.startsWith("**Same-tenant keys (AL-2671).**")) ??
      "";

    expect(sameTenantLine).toContain("20270152000100");
    expect(sameTenantLine).toContain("20270152000500");
    expect(sameTenantLine).toContain("20270152010000");
    expect(sameTenantLine).toContain("20270152020000");
    expect(sameTenantLine).toContain("SAME_TENANT_KEY_UNVALIDATED");
    expect(sameTenantLine).toContain("convalidated");
  });
});
