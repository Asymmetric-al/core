-- AL-2683 (WP10, ADR-0228, decisions 5 and 6). What a support grant may read.
--
-- A closed list, one policy for each table, for reading alone. A table without one is
-- closed to a grant, a table made later included. The list is what it takes to see why
-- an organization's giving or receipts don't work, without a person's record:
--   funds of the organization itself, never a worker's fund, whose name can name them;
--   giving source codes and legal entities;
--   posted gifts, whose donor no signed-in person can read from the table;
--   receipt deliveries, without their recipients;
--   the approval and the receipt delivery settings.
-- field_policies admits a grant through its own policy, unchanged.
--
-- Donors, Parties, workers, notes, member care, support conversations, stored files,
-- imports, payment accounts and the logs stay closed.
--
-- A signed-in person reads their own account link under any context. Under a grant they
-- don't: a grant never joins what the same person holds in that organization.
--
-- New policies only. Each calls its helpers once for a statement. No request of the
-- running release resolves a grant, so its reads are unchanged.
--
-- Locks: ACCESS EXCLUSIVE on the eight tables, for the catalog change alone. Each wait is
-- at most five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- CREATE and changes nothing. The check is true only once this file has committed.
-- Then follow docs/ops/release-job.md, "If the migration committed but its ledger row
-- is missing".
-- Check begins
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = 'posted_gifts' AND policyname = 'operator support read') AS committed;
-- Check ends
-- Version: 20270357366950.
--
-- Grants: docs/security/function-execute-grants/al-2683-operator-support-access.md.
-- Down: rollback_20270357366950_al2683_support_reads.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE POLICY "operator support read" ON public.contribution_approval_policies
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.support_read()));

CREATE POLICY "operator support read" ON public.contribution_receipt_delivery_policies
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.support_read()));

CREATE POLICY "operator support read" ON public.giving_source_codes
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.support_read()));

CREATE POLICY "operator support read" ON public.legal_entities
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.support_read()));

CREATE POLICY "operator support read" ON public.posted_gifts
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.support_read()));

CREATE POLICY "operator support read" ON public.funds
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.support_read())
         AND system_purpose IS NULL AND missionary_id IS NULL);

CREATE POLICY "operator support read" ON public.email_send_logs
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.support_read())
         AND purpose IN ('receipt', 'updated_receipt'));

CREATE POLICY "no own link under operator support" ON public.account_links
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND NOT (SELECT authz.support_grant_selected()));

COMMIT;
