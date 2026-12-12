-- AL-2671: drop the nine enum types the retired Twenty-era CRM tables left.
--
-- 20260818010000 and 20261121030001 dropped the Twenty-era sync, outbound,
-- reconciliation, projection and merge-candidate tables. The enum types that
-- 20260508000413 and 20260508001923 created for those tables stayed behind,
-- and nothing uses them: no column, function argument or result, domain,
-- default, check, policy, view or function body, and no file outside
-- supabase/migrations. This drops the nine:
--   crm_duplicate_confidence, crm_merge_candidate_status,
--   crm_outbound_job_type, crm_projection_sync_status,
--   crm_projection_target_surface, crm_reconciliation_status,
--   crm_sync_direction, crm_sync_domain, crm_sync_record_status.
--
-- Kept: crm_link_entity_type and crm_link_status, which crm_record_links
-- uses (ADR-0001 keeps that table).
--
-- DROP TYPE ... RESTRICT: a column, signature, domain, default, check, policy
-- or view that uses one of the nine fails this migration (2BP01) instead of
-- going with it. The catalog records no dependency on a name written inside a
-- function body, so the block below refuses first, also with 2BP01, if any
-- function body names one of them. No running release reads or writes these
-- types, so the drop is safe while the previous release runs. The guard
-- deparses function bodies and can take ACCESS SHARE locks on referenced
-- tables before dropping the types. These allow ordinary writes but can
-- conflict with concurrent ACCESS EXCLUSIVE maintenance.
--
-- Down (recreates the nine with their labels in order, owned by the
-- migrating postgres role, as the replay's catalog showed them: no grant and
-- no comment), run as that role:
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- CREATE TYPE public.crm_duplicate_confidence AS ENUM ('low', 'medium', 'high');
-- CREATE TYPE public.crm_merge_candidate_status AS ENUM ('pending', 'approved', 'rejected', 'merged', 'superseded');
-- CREATE TYPE public.crm_outbound_job_type AS ENUM ('create', 'update', 'delete', 'upsert', 'reconcile');
-- CREATE TYPE public.crm_projection_sync_status AS ENUM ('pending', 'synced', 'stale', 'failed', 'disabled');
-- CREATE TYPE public.crm_projection_target_surface AS ENUM ('mission_control', 'donor', 'missionary', 'public', 'cms', 'event', 'reporting');
-- CREATE TYPE public.crm_reconciliation_status AS ENUM ('queued', 'running', 'succeeded', 'failed');
-- CREATE TYPE public.crm_sync_direction AS ENUM ('inbound', 'outbound', 'replay', 'reconciliation');
-- CREATE TYPE public.crm_sync_domain AS ENUM ('people', 'companies', 'churches', 'households', 'tasks', 'notes', 'ministry_activities', 'relationship_commitments', 'gifts');
-- CREATE TYPE public.crm_sync_record_status AS ENUM ('received', 'queued', 'processing', 'processed', 'succeeded', 'ignored', 'failed', 'dead_letter', 'paused');
--
-- COMMIT;
-- Down ends

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_names TEXT;
BEGIN
  SELECT pg_catalog.string_agg(
           'function ' || pn.nspname || '.' || p.proname
           || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
           ', ' ORDER BY pn.nspname, p.proname)
    INTO v_names
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS pn ON pn.oid = p.pronamespace
   WHERE pn.nspname NOT IN ('pg_catalog', 'information_schema')
     AND (p.prosrc || ' ' || COALESCE(pg_catalog.pg_get_function_sqlbody(p.oid), ''))
         ~* '\mcrm_(duplicate_confidence|merge_candidate_status|outbound_job_type|projection_sync_status|projection_target_surface|reconciliation_status|sync_direction|sync_domain|sync_record_status)\M';

  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'a retired CRM enum type is still named by %', v_names
      USING ERRCODE = '2BP01';
  END IF;
END;
$$;

DROP TYPE
  public.crm_duplicate_confidence,
  public.crm_merge_candidate_status,
  public.crm_outbound_job_type,
  public.crm_projection_sync_status,
  public.crm_projection_target_surface,
  public.crm_reconciliation_status,
  public.crm_sync_direction,
  public.crm_sync_domain,
  public.crm_sync_record_status
  RESTRICT;

COMMIT;
