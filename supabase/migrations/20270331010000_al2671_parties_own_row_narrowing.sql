-- EXPAND-EXCEPTION: no caller in the running release or in this one reads public.parties on a donor's or a missionary's session issue=AL-2671
--
-- AL-2671: public.parties is read directly by staff.
--
-- "parties staff or own read" keeps its tenant condition and its staff read,
-- and no longer has a branch for the signed-in person's own Party. Every
-- column of the table is staff-only in the field policies
-- (docs/security/field-policies/manifest.json), and donors and missionaries
-- read what they need of a Party through the definer readers.
--
-- The policy keeps its name. No row, grant, function or other policy changes:
-- account_links keeps its own-row read, and no policy of another table reads
-- public.parties.
--
-- Locks: ALTER POLICY takes ACCESS EXCLUSIVE on public.parties for a catalog
-- change; no row is read or written. lock_timeout = '5s' stops rather than
-- queue behind traffic.
--
-- Recovery. A second run does not fail: the one statement sets the same policy
-- text again, so after a run lost between its COMMIT and its ledger row a
-- fresh dispatch is safe. This file has committed when this read-only check is
-- true (false, never an error, before it has):
-- Check begins
--   SELECT EXISTS (
--     SELECT 1
--       FROM pg_catalog.pg_policies AS p
--      WHERE p.schemaname = 'public'
--        AND p.tablename = 'parties'
--        AND p.policyname = 'parties staff or own read'
--        AND p.qual LIKE '%authz.staff_read()%'
--        AND p.qual NOT LIKE '%account_links%'
--   ) AS committed;
-- Check ends
-- To repair the ledger instead, follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing", with this check and
-- this file's version, 20270331010000.
--
-- Down: rollback_20270331010000_al2671_parties_own_row_narrowing.sql restores
-- the policy as 20261127040000 wrote it.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY "parties staff or own read" ON public.parties
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));

COMMIT;
