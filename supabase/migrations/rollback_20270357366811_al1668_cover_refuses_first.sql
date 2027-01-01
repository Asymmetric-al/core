-- Down for 20270357366811_al1668_cover_refuses_first.sql (AL-1668). Run it as the migrating role.
--
-- It puts back the exact text of private.support_cover from 20270357366795. Then a call for an
-- unnamed or a wrong organization is again refused or answered by chance; no command makes one.
--
-- It refuses (55000) while private.support_cover is not as 20270357366811 left it: a later migration
-- changed it, and has to be undone first, or 20270357366795 is undone already.
--
-- Order. Undo the files of AL-1806 first where they are applied, newest first, from 20270357366827
-- to 20270357366820. Then run this file, and undo 20270357366795 only after it.
--
-- Locks: none on a table. 20270357366811 can run again after this file.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure('private.support_cover(uuid, boolean)')
       AND pg_catalog.md5(p.prosrc) = 'dd5e99588272d2d89a5122a7db93bacc') THEN
    RAISE EXCEPTION 'al1668: private.support_cover is not as 20270357366811 left it' USING ERRCODE = '55000';
  END IF;
END $check$;

CREATE OR REPLACE FUNCTION private.support_cover(p_tenant_id uuid, p_with_staff boolean)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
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
        FROM staff AS s) END);
$$;

COMMIT;
