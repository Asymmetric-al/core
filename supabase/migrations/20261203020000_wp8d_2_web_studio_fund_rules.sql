-- Migration: 20261203020000_wp8d_2_web_studio_fund_rules.sql
-- Issue: AL-2681 (WP8d PR 2 — Web Studio binds and publishes only open, shown
--   organization funds, and shows an organization fund's public note)
-- Replaces two WP7 3 functions (20261202011100_wp7_3_publish_commands.sql)
-- in place, keeping each signature, return type, owner, security mode and
-- EXECUTE grant:
--   public.web_studio_fund_subject: for an organization fund, returns its
--     public_note as public_description, never its description, and returns
--     no row for a closed or hidden organization fund, so Web Studio cannot
--     bind one. Missionary and other funds read as before; the fee-cover
--     fund (system_purpose) stays excluded.
--   private.check_publish_worker_safety: takes FOR KEY SHARE on each
--     organization fund a page names, in id order (the mode every money road
--     takes, conflicting with the FOR UPDATE that closing a fund or changing
--     its visibility takes), then refuses a closed or hidden one with 42501,
--     HINT fund_closed_or_hidden, DETAIL fund_id=<id>. The fee-cover
--     refusal (fund_unavailable) is unchanged.
-- Locks: CREATE OR REPLACE FUNCTION on the two functions only; no table lock.
-- Recovery check (ledger version 20261203020000; returns one boolean, false
--   before commit and true after; a second run replaces the same text again):
--   SELECT (
--     pg_catalog.pg_get_functiondef('public.web_studio_fund_subject(uuid,uuid)'::regprocedure) LIKE '%f.public_note%'
--     AND pg_catalog.pg_get_functiondef('private.check_publish_worker_safety(uuid,uuid[],uuid[],text)'::regprocedure) LIKE '%fund_closed_or_hidden%'
--   );
-- Rollback: forward only, with no rollback file. To undo the rules alone, a
--   later migration restores both functions' 20261202011100 text; nothing
--   else depends on them, so WP8d PR 1 stays as it is.

BEGIN;

CREATE OR REPLACE FUNCTION private.check_publish_worker_safety(
  p_tenant_id UUID,
  p_worker_ids UUID[],
  p_fund_ids UUID[],
  p_reach TEXT
)
RETURNS UUID[]
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_clean_funds UUID[];
  v_closed_or_hidden_fund UUID;
  v_direct_workers UUID[];
  v_found_funds BIGINT;
  v_fund_workers UUID[];
  v_all_workers UUID[];
  v_found_workers BIGINT;
  v_missing_fund UUID;
  v_missing_worker UUID;
  v_no_party_worker UUID;
  v_ref_detail TEXT;
  v_party RECORD;
BEGIN
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT f_id ORDER BY f_id), '{}'::UUID[])
    INTO v_clean_funds
    FROM pg_catalog.unnest(COALESCE(p_fund_ids, '{}'::UUID[])) AS u(f_id)
   WHERE f_id IS NOT NULL;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w_id ORDER BY w_id), '{}'::UUID[])
    INTO v_direct_workers
    FROM pg_catalog.unnest(COALESCE(p_worker_ids, '{}'::UUID[])) AS u(w_id)
   WHERE w_id IS NOT NULL;

  IF pg_catalog.cardinality(v_clean_funds) > 0 THEN
    SELECT pg_catalog.count(*),
           COALESCE(pg_catalog.array_agg(DISTINCT f.missionary_id) FILTER (WHERE f.missionary_id IS NOT NULL), '{}'::UUID[])
      INTO v_found_funds, v_fund_workers
      FROM (
        SELECT f0.id, f0.missionary_id
          FROM public.funds AS f0
         WHERE f0.tenant_id = p_tenant_id
           AND f0.id = ANY (v_clean_funds)
           AND f0.system_purpose IS NULL
         ORDER BY f0.id
      ) AS f;
    IF v_found_funds <> pg_catalog.cardinality(v_clean_funds) THEN
      SELECT u.f_id
        INTO v_missing_fund
        FROM pg_catalog.unnest(v_clean_funds) AS u(f_id)
       WHERE NOT EXISTS (
         SELECT 1
           FROM public.funds AS f0
          WHERE f0.tenant_id = p_tenant_id
            AND f0.id = u.f_id
            AND f0.system_purpose IS NULL
       )
       ORDER BY u.f_id
       LIMIT 1;
      RAISE EXCEPTION 'Referenced fund is not available in this organization'
        USING ERRCODE = '42501',
              HINT = 'fund_unavailable',
              DETAIL = 'fund_id=' || v_missing_fund::TEXT;
    END IF;
    PERFORM 1
       FROM public.funds AS f0
      WHERE f0.tenant_id = p_tenant_id
        AND f0.id = ANY (v_clean_funds)
        AND f0.fund_kind = 'organization'
      ORDER BY f0.id
        FOR KEY SHARE;
    SELECT f0.id
      INTO v_closed_or_hidden_fund
      FROM public.funds AS f0
     WHERE f0.tenant_id = p_tenant_id
       AND f0.id = ANY (v_clean_funds)
       AND f0.fund_kind = 'organization'
       AND (f0.is_active IS NOT TRUE OR f0.public_visibility = 'hidden')
     ORDER BY f0.id
     LIMIT 1;
    IF v_closed_or_hidden_fund IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot publish a page that gives to a closed or hidden organization fund'
        USING ERRCODE = '42501',
              HINT = 'fund_closed_or_hidden',
              DETAIL = 'fund_id=' || v_closed_or_hidden_fund::TEXT;
    END IF;
  ELSE
    v_fund_workers := '{}'::UUID[];
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w_id ORDER BY w_id), '{}'::UUID[])
    INTO v_all_workers
    FROM pg_catalog.unnest(v_direct_workers || v_fund_workers) AS u(w_id)
   WHERE w_id IS NOT NULL;

  IF pg_catalog.cardinality(v_all_workers) = 0 THEN
    RETURN '{}'::UUID[];
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_found_workers
    FROM public.missionaries AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = ANY (v_all_workers);
  IF v_found_workers <> pg_catalog.cardinality(v_all_workers) THEN
    SELECT u.w_id
      INTO v_missing_worker
      FROM pg_catalog.unnest(v_all_workers) AS u(w_id)
     WHERE NOT EXISTS (
       SELECT 1
         FROM public.missionaries AS m0
        WHERE m0.tenant_id = p_tenant_id
          AND m0.id = u.w_id
     )
     ORDER BY u.w_id
     LIMIT 1;
    RAISE EXCEPTION 'Referenced missionary is not available in this organization'
      USING ERRCODE = '42501',
            HINT = 'worker_unavailable',
            DETAIL = 'worker_id=' || v_missing_worker::TEXT;
  END IF;

  FOR v_party IN
    SELECT p.id, p.security_level, p.security_level_source, p.do_not_publish
      FROM public.parties AS p
     WHERE p.tenant_id = p_tenant_id
       AND p.id IN (
         SELECT m.party_id
           FROM public.missionaries AS m
          WHERE m.tenant_id = p_tenant_id
            AND m.id = ANY (v_all_workers)
            AND m.party_id IS NOT NULL
       )
     ORDER BY p.id
       FOR SHARE
  LOOP
    IF v_party.do_not_publish IS TRUE
       OR v_party.security_level_source = 'unreviewed_default'
       OR (p_reach = 'listed' AND v_party.security_level IN ('restricted', 'high_risk')) THEN
      SELECT COALESCE(
        (
          SELECT 'worker_id=' || m.id::TEXT
            FROM public.missionaries AS m
           WHERE m.tenant_id = p_tenant_id
             AND m.party_id = v_party.id
             AND m.id = ANY (v_direct_workers)
           ORDER BY m.id
           LIMIT 1
        ),
        (
          SELECT 'fund_id=' || f.id::TEXT
            FROM public.funds AS f
            JOIN public.missionaries AS m
              ON m.tenant_id = f.tenant_id
             AND m.id = f.missionary_id
           WHERE f.tenant_id = p_tenant_id
             AND f.id = ANY (v_clean_funds)
             AND m.party_id = v_party.id
           ORDER BY f.id
           LIMIT 1
        ),
        (
          SELECT 'worker_id=' || m.id::TEXT
            FROM public.missionaries AS m
           WHERE m.tenant_id = p_tenant_id
             AND m.party_id = v_party.id
             AND m.id = ANY (v_all_workers)
           ORDER BY m.id
           LIMIT 1
        )
      ) INTO v_ref_detail;
    END IF;
    IF v_party.do_not_publish IS TRUE THEN
      RAISE EXCEPTION 'Cannot publish a worker marked do not publish'
        USING ERRCODE = '42501', HINT = 'worker_do_not_publish', DETAIL = v_ref_detail;
    END IF;
    IF v_party.security_level_source = 'unreviewed_default' THEN
      RAISE EXCEPTION 'Confirm or change the worker security level before publishing'
        USING ERRCODE = '42501', HINT = 'worker_unreviewed_security_level', DETAIL = v_ref_detail;
    END IF;
    IF p_reach = 'listed' AND v_party.security_level IN ('restricted', 'high_risk') THEN
      RAISE EXCEPTION 'Restricted and high-risk workers cannot be published as listed'
        USING ERRCODE = '42501', HINT = 'worker_listed_restricted', DETAIL = v_ref_detail;
    END IF;
  END LOOP;

  SELECT m.id
    INTO v_no_party_worker
    FROM public.missionaries AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = ANY (v_all_workers)
     AND m.party_id IS NULL
   ORDER BY m.id
   LIMIT 1;
  IF v_no_party_worker IS NOT NULL THEN
    RAISE EXCEPTION 'Referenced missionary has no safety record'
      USING ERRCODE = '42501',
            HINT = 'worker_no_party',
            DETAIL = 'worker_id=' || v_no_party_worker::TEXT;
  END IF;

  RETURN v_all_workers;
END;
$$;
ALTER FUNCTION private.check_publish_worker_safety(UUID, UUID[], UUID[], TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_publish_worker_safety(UUID, UUID[], UUID[], TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.check_publish_worker_safety(UUID, UUID[], UUID[], TEXT) TO tenant_guard;

CREATE OR REPLACE FUNCTION public.web_studio_fund_subject(
  p_tenant_id UUID,
  p_fund_id UUID
)
RETURNS TABLE (
  id UUID,
  public_name TEXT,
  public_description TEXT,
  is_active BOOLEAN,
  missionary_id UUID,
  worker_security_level TEXT,
  worker_security_level_source TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.id,
         CASE
           WHEN f.missionary_id IS NOT NULL
                AND p.security_level IN ('restricted', 'high_risk')
             THEN COALESCE(private.worker_published_name(f.tenant_id, f.missionary_id), 'Project')
           ELSE f.name
         END AS public_name,
         CASE
           WHEN f.fund_kind = 'organization'
             THEN f.public_note
           WHEN f.missionary_id IS NOT NULL
                AND p.security_level IN ('restricted', 'high_risk')
             THEN NULL
           ELSE f.description
         END AS public_description,
         f.is_active,
         f.missionary_id,
         p.security_level AS worker_security_level,
         p.security_level_source AS worker_security_level_source
    FROM public.funds AS f
    LEFT JOIN public.missionaries AS m
      ON m.tenant_id = f.tenant_id
     AND m.id = f.missionary_id
    LEFT JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
   WHERE f.tenant_id = p_tenant_id
     AND f.id = p_fund_id
     AND f.system_purpose IS NULL
     AND (f.fund_kind <> 'organization'
          OR (f.is_active IS TRUE AND f.public_visibility <> 'hidden'))
     AND (f.missionary_id IS NULL OR (p.id IS NOT NULL AND p.do_not_publish IS FALSE))
     AND p_tenant_id = authz.current_tenant_id()
     AND authz.assignment_holds('web_studio.edit');
$$;
ALTER FUNCTION public.web_studio_fund_subject(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web_studio_fund_subject(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_fund_subject(UUID, UUID) TO authenticated;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
