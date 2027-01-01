-- AL-1217 (P21-84; D26, ADR-0115). The records of an opening (AL-1218), of its comparison with
-- Giving (AL-1219) and of who gets updates (AL-1139) under the schedules of 20270357366921.
--
-- 1. opening_manifest: a package that finance prepared, or discarded, with its positions. Its
--    period starts when the next version of its Legal Entity and currency replaces it.
-- 2. opening_shadow: a comparison with its result, the same way. opening_shadow_work: what it
--    was worked out from. A new comparison removes that of the one before.
-- 3. support_notice_choice: who gets updates about a support assignment. It counts until the
--    next choice for that login, or until the access ends.
--
-- An opening and its comparisons are about the support assignments that the opening lists. A
-- comparison also names the fund of each amount it leaves out, so it is about the worker of that
-- fund too. An amount without a fund, or a fund without a worker, names nobody. An opening names
-- no fund of a worker (20270357366925).
--
-- Once a Legal Entity and currency have started (AL-1221), all their openings and comparisons
-- stay: nothing says which of them that start used. After it there is no new comparison, so the
-- start has to remove the working data of the last one.
--
-- This file maps records only. It adds no schedule, table or right and changes none of theirs.
--
-- Recovery. A second run stops at the INSERT (23505) and changes nothing.
-- SELECT EXISTS (SELECT 1 FROM private.field_records_purposes WHERE purpose = 'opening_manifest');
-- Down: rollback_20270357366927_al1217_opening_records.sql, before a schedule or a decision names
-- one of these kinds only.
-- Grants: docs/security/function-execute-grants/al-1217-field-records.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

INSERT INTO private.field_records_purposes
  (purpose, family, starts_from, read_capability, tables, refers_to)
VALUES
  ('opening_manifest', 'support', 'replaced', 'field_accounts.prepare_opening',
   ARRAY['private.field_account_opening_manifests', 'private.field_account_opening_manifest_positions'],
   ARRAY['activity_log', 'gifts', 'processor_records']),
  ('opening_shadow', 'decisions', 'replaced', 'field_accounts.prepare_opening',
   ARRAY['private.field_account_opening_shadows', 'private.field_account_opening_shadow_results'],
   ARRAY['activity_log', 'gifts']),
  ('opening_shadow_work', 'working', 'finished', 'field_accounts.prepare_opening',
   ARRAY['private.field_account_opening_shadow_gifts', 'private.field_account_opening_shadow_lines'],
   ARRAY['gifts']),
  ('support_notice_choice', 'decisions', 'choice_ended', 'field_accounts.view_assignments',
   ARRAY['private.field_support_update_choices'], ARRAY['activity_log']);

CREATE FUNCTION private.field_records_of_opening_manifest(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET enable_nestloop = off
AS $$
  SELECT m.currency || ':' || m.version, m.recorded_at,
         pg_catalog.lead(m.recorded_at) OVER (PARTITION BY m.currency ORDER BY m.version),
         EXISTS (SELECT 1 FROM private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, m.currency) AS s
                  WHERE s.started_at IS NOT NULL),
         NULL::TEXT,
         ARRAY(SELECT a.support_assignment_id
                 FROM private.field_account_opening_manifest_positions AS p
                 JOIN private.field_accounts AS a ON a.tenant_id = p.tenant_id AND a.id = p.field_account_id
                WHERE p.tenant_id = m.tenant_id AND p.manifest_id = m.id),
         '{}'::UUID[], m.version, m.currency, m.state
    FROM private.field_account_opening_manifests AS m
   WHERE m.tenant_id = p_tenant_id AND m.legal_entity_id = p_legal_entity_id;
$$;

CREATE FUNCTION private.field_records_of_opening_shadow(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET enable_nestloop = off
AS $$
  SELECT s.currency || ':' || s.version, s.started_at,
         pg_catalog.lead(s.started_at) OVER (PARTITION BY s.currency ORDER BY s.version),
         EXISTS (SELECT 1 FROM private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, s.currency) AS b
                  WHERE b.started_at IS NOT NULL),
         NULL::TEXT,
         ARRAY(SELECT a.support_assignment_id
                 FROM private.field_account_opening_manifest_positions AS p
                 JOIN private.field_accounts AS a ON a.tenant_id = p.tenant_id AND a.id = p.field_account_id
                WHERE p.tenant_id = s.tenant_id AND p.manifest_id = s.manifest_id),
         ARRAY(SELECT DISTINCT w.party_id
                 FROM pg_catalog.jsonb_to_recordset(r.content::JSONB -> 'leftOut') AS d ("fundId" UUID)
                 JOIN public.funds AS f ON f.tenant_id = s.tenant_id AND f.id = d."fundId"
                 LEFT JOIN public.missionaries AS w ON w.tenant_id = f.tenant_id AND w.id = f.missionary_id
                WHERE f.missionary_id IS NOT NULL),
         s.version, s.currency, COALESCE(r.outcome, 'not_finished')
    FROM private.field_account_opening_shadows AS s
    LEFT JOIN private.field_account_opening_shadow_results AS r
      ON r.tenant_id = s.tenant_id AND r.shadow_id = s.id
   WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id;
$$;

CREATE FUNCTION private.field_records_of_opening_shadow_work(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT s.currency || ':' || s.version, s.started_at, NULL::TIMESTAMPTZ, TRUE, NULL::TEXT,
         '{}'::UUID[], '{}'::UUID[], s.version, s.currency, NULL::TEXT
    FROM private.field_account_opening_shadows AS s
   WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id
     AND EXISTS (
       SELECT 1 FROM private.field_account_opening_shadow_gifts AS g
        WHERE g.tenant_id = s.tenant_id AND g.shadow_id = s.id);
$$;

-- Access that is given again writes over its own end, so a choice that had ended counts again.
CREATE FUNCTION private.field_records_of_support_notice_choice(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET enable_nestloop = off SET plan_cache_mode = force_generic_plan
AS $$
  WITH members AS MATERIALIZED (
    SELECT DISTINCT membership_id FROM private.field_support_update_choices
     WHERE tenant_id = p_tenant_id AND legal_entity_id = p_legal_entity_id
  ), logins AS MATERIALIZED (
    SELECT m.id, pg_catalog.unnest(private.person_logins(m.user_id)) AS user_id
      FROM members AS s
      JOIN authz.memberships AS m ON m.tenant_id = p_tenant_id AND m.id = s.membership_id
  ), people AS (
    SELECT l.id, pg_catalog.array_agg(k.party_id) AS parties
      FROM logins AS l
      JOIN public.account_links AS k ON k.tenant_id = p_tenant_id AND k.user_id = l.user_id
     GROUP BY l.id
  )
  SELECT c.command_id::TEXT, c.effective_at,
         COALESCE(
           pg_catalog.lead(c.effective_at) OVER (
             PARTITION BY c.membership_id, c.support_assignment_id ORDER BY c.version),
           g.withdrawn_at),
         FALSE, NULL::TEXT, ARRAY[c.support_assignment_id], COALESCE(p.parties, ARRAY[NULL::UUID]),
         c.version, NULL::TEXT, NULL::TEXT
    FROM private.field_support_update_choices AS c
    LEFT JOIN authz.assignment_support_grants AS g
      ON g.tenant_id = c.tenant_id AND g.membership_id = c.membership_id
     AND g.support_assignment_id = c.support_assignment_id
    LEFT JOIN people AS p ON p.id = c.membership_id
   WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id;
$$;

ALTER FUNCTION private.field_records_of_opening_manifest(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.field_records_of_opening_shadow(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.field_records_of_opening_shadow_work(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.field_records_of_support_notice_choice(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION
  private.field_records_of_opening_manifest(UUID, UUID),
  private.field_records_of_opening_shadow(UUID, UUID),
  private.field_records_of_opening_shadow_work(UUID, UUID),
  private.field_records_of_support_notice_choice(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMIT;
