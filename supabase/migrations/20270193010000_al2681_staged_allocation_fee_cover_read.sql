-- AL-2681 / AL-2671. Let a staff session read whether a designation line of a
-- gift that is not yet posted is the gift's fee-cover line:
-- GRANT SELECT (is_fee_cover) ON public.staged_gift_allocations TO authenticated.
--
-- The staff contribution list and the CRM person detail build a held gift's
-- lines from staged_gift_allocations on the caller's session. The read policy
-- on public.funds hides a fund with a system purpose from that session, so
-- the line pointing at the organization's fee-cover fund lost its fund row
-- and read "General Fund" with an unknown-fund issue. With this flag the line
-- reads "Fee cover" without reading the hidden fund.
--
-- Expand only: one column grant to the audience that already reads the
-- table's other columns. No policy change: rows stay limited by "crm staff
-- read" (the caller's own organization and authz.staff_read()), so a donor or
-- worker session reads no row. No row changes. The policy on public.funds is
-- unchanged.
--
-- Locks: read on a replay of every migration, the GRANT takes no lock on
-- public.staged_gift_allocations; pg_locks shows only AccessShareLock on
-- system catalogs and one object lock while it rewrites the column's
-- pg_attribute row. Reads and writes of the table are not blocked.
--
-- Read-only check: SELECT has_column_privilege('authenticated',
--   'public.staged_gift_allocations'::regclass, 'is_fee_cover', 'SELECT');
-- Expected: true.
--
-- Down begins
-- BEGIN;
-- REVOKE SELECT (is_fee_cover) ON public.staged_gift_allocations FROM authenticated;
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT SELECT (is_fee_cover) ON public.staged_gift_allocations TO authenticated;

COMMIT;
