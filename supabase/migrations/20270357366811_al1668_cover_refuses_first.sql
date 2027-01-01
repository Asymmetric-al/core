-- AL-1668. Refuse an unnamed organization before reading who covers the inboxes.
-- private.support_cover was one query, and only private.support_staff in it refuses an organization
-- other than the one entered. When the plan read the empty public.support_agents first, it never
-- called private.support_staff and answered with empty lists. So the same call was refused or
-- answered by what the statistics said. Nothing leaked: every table it reads has row security.
--
-- It now refuses first, with the check and the error of private.support_staff. The check compares
-- with the organization entered, because a wrong one went the same two ways as NULL. Every command
-- that calls it enters that organization before, so their answers stay as they were. The query, the
-- signature, the owner, the rights, the volatility and the search path stay too.
--
-- Locks: none on a table.
--
-- Recovery. This file runs in one transaction. A second run succeeds and changes nothing. The check
-- is true only once this file has committed. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
-- SELECT EXISTS (SELECT FROM pg_catalog.pg_proc AS p
--   JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
--  WHERE p.oid = pg_catalog.to_regprocedure('private.support_cover(uuid, boolean)')
--    AND l.lanname = 'plpgsql') AS committed;
-- Check ends
-- Version: 20270357366811.
--
-- Grants: docs/security/function-execute-grants/al-1668-cover-refuses-first.md.
-- Down: rollback_20270357366811_al1668_cover_refuses_first.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION private.support_cover(p_tenant_id uuid, p_with_staff boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;
  RETURN (
  WITH staff AS MATERIALIZED (
    SELECT s.user_id, s.name, s.email, s.is_agent FROM private.support_staff(p_tenant_id, NULL) AS s)
  SELECT pg_catalog.jsonb_build_object(
    'inboxes', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', i.id, 'name', i.name, 'people', (
                 SELECT COALESCE(pg_catalog.jsonb_agg(
                          pg_catalog.jsonb_build_object('id', s.user_id, 'name', s.name)
                          ORDER BY pg_catalog.lower(s.name), s.user_id), '[]'::jsonb)
                   FROM private.support_inbox_cover AS c
                   JOIN staff AS s ON s.user_id = c.user_id AND s.is_agent
                  WHERE c.tenant_id = i.tenant_id AND c.inbox_id = i.id))
             ORDER BY i.is_default DESC, pg_catalog.lower(i.name), i.id), '[]'::jsonb)
        FROM public.support_inboxes AS i
       WHERE i.tenant_id = p_tenant_id),
    'agents', (
      SELECT COALESCE(pg_catalog.jsonb_agg(a.id ORDER BY a.id), '[]'::jsonb)
        FROM public.support_agents AS a
        JOIN staff AS s ON s.user_id = a.user_id
       WHERE a.tenant_id = p_tenant_id AND a.is_active),
    'staff', CASE WHEN p_with_staff THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('id', s.user_id, 'name', s.name, 'email', s.email, 'isAgent', s.is_agent)
               ORDER BY pg_catalog.lower(s.name), s.user_id), '[]'::jsonb)
        FROM staff AS s) END));
END;
$$;

COMMIT;
