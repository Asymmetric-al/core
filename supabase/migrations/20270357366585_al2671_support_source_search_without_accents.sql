-- AL-2671: the staff list of support sources (AL-1144) finds a name with or
-- without its accents, as the other staff searches do since 20270357366401.
--
-- tenant_guard.read_field_support_sources compared the lower-case name with the
-- lower-case term. It now compares them through authz.search_term and
-- authz.search_matches, in its three parts (missionaries, funds that name one,
-- other funds). Every sign is still taken literally, and the search still reads
-- the name the list shows, so a protected missionary is not found by the stored
-- name. Nothing else changes: the same rows, order, pages, answers, signature,
-- owner, grants, SECURITY DEFINER and settings. No stored row changes, and the
-- application needs no change.
--
-- Locks: a catalog lock on the one function.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing. The check below is
-- true only once this file has committed. Then follow docs/ops/release-job.md,
-- "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.strpos(p.prosrc, 'authz.search_matches') > 0 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.read_field_support_sources(uuid,uuid,text,uuid,text,text,uuid)');
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2671-support-source-search.md.
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Stop when the function is no longer the text this file was written from.
DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.read_field_support_sources(uuid,uuid,text,uuid,text,text,uuid)')) IS DISTINCT FROM '8841b812da2e302cdf5d66972efd3b81' THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.read_field_support_sources(uuid,uuid,text,uuid,text,text,uuid)';
  END IF;
END
$check$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_field_support_sources(p_tenant_id uuid, p_legal_entity_id uuid, p_list text, p_support_assignment_id uuid, p_search text, p_after_kind text, p_after_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_plain TEXT;
  v_pattern TEXT;
  v_only UUID[];
  v_after_at TIMESTAMPTZ;
  v_after_missionary UUID;
  v_after_name TEXT;
  v_place INTEGER;
  v_sources JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.view_assignments');
  v_place := 1;

  IF (p_list IN ('assignment', 'uncounted', 'all')) IS NOT TRUE
     OR (p_list = 'assignment') <> (p_support_assignment_id IS NOT NULL)
     OR (p_after_kind IS NULL) <> (p_after_id IS NULL)
     OR p_after_kind NOT IN ('missionary', 'fund')
     OR pg_catalog.char_length(p_search) > 200 THEN
    RAISE EXCEPTION 'field_support_sources_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT s.plain, s.pattern
    INTO v_plain, v_pattern
    FROM authz.search_term(NULLIF(pg_catalog.btrim(p_search), '')) AS s;

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF p_list = 'assignment' THEN
    IF NOT EXISTS (
      SELECT 1
        FROM private.field_support_assignments AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.legal_entity_id = p_legal_entity_id
         AND a.id = p_support_assignment_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    v_only := ARRAY(
      SELECT DISTINCT COALESCE(s.fund_id, s.missionary_id)
        FROM private.field_support_sources AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.support_assignment_id = p_support_assignment_id
    );
  END IF;

  IF p_after_kind = 'missionary' THEN
    SELECT p.created_at
      INTO v_after_at
      FROM public.missionaries AS m
      JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id AND p.id = m.party_id
     WHERE m.tenant_id = v_ctx.tenant_id
       AND m.legal_entity_id = p_legal_entity_id
       AND m.id = p_after_id;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  ELSIF p_after_kind = 'fund' THEN
    SELECT f.missionary_id, pg_catalog."left"(pg_catalog.lower(f.name), 200)
      INTO v_after_missionary, v_after_name
      FROM public.funds AS f
     WHERE f.tenant_id = v_ctx.tenant_id
       AND f.legal_entity_id = p_legal_entity_id
       AND f.id = p_after_id
       AND NOT f.is_reserved_fee_cover;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
    v_place := CASE WHEN v_after_missionary IS NULL THEN 3 ELSE 2 END;
  END IF;

  -- Missionaries, newest person record first; then the funds that name one; then every other
  -- fund by name. A protected missionary's name decides no place in the list.
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'kind', page.kind,
               'id', page.id,
               'name', page.name,
               'is_open', page.is_open,
               'missionary_name', CASE WHEN page.place = 2 THEN COALESCE(page.missionary_name, page.name) END,
               'version', COALESCE(page.version, 0),
               'counts_for', (
                 SELECT pg_catalog.jsonb_build_object('support_assignment_id', a.id, 'label', a.label)
                   FROM private.field_support_assignments AS a
                  WHERE a.tenant_id = v_ctx.tenant_id
                    AND a.legal_entity_id = p_legal_entity_id
                    AND a.id = page.support_assignment_id
               ),
               'funds', CASE WHEN page.place = 1 THEN (
                 SELECT COALESCE(pg_catalog.jsonb_agg(
                          pg_catalog.jsonb_build_object(
                            'id', f.id,
                            'name', CASE WHEN page.is_protected THEN page.name ELSE f.name END,
                            'is_open', f.is_active IS TRUE,
                            'version', COALESCE(l.version, 0),
                            'counts_for', (
                              SELECT pg_catalog.jsonb_build_object(
                                       'support_assignment_id', a.id, 'label', a.label)
                                FROM private.field_support_assignments AS a
                               WHERE a.tenant_id = v_ctx.tenant_id
                                 AND a.legal_entity_id = p_legal_entity_id
                                 AND a.id = l.support_assignment_id
                            )
                          )
                          ORDER BY f.id), '[]'::JSONB)
                   FROM public.funds AS f
                   LEFT JOIN LATERAL (
                     SELECT s.version, s.support_assignment_id
                       FROM private.field_support_sources AS s
                      WHERE s.tenant_id = f.tenant_id
                        AND s.fund_id = f.id
                      ORDER BY s.version DESC
                      LIMIT 1
                   ) AS l ON TRUE
                  WHERE f.tenant_id = v_ctx.tenant_id
                    AND f.legal_entity_id = p_legal_entity_id
                    AND f.missionary_id = page.id
               ) ELSE '[]'::JSONB END
             )
             ORDER BY page.place, page.position
           ),
           '[]'::JSONB
         )
    INTO v_sources
    FROM (
      SELECT target.*
        FROM (
          (SELECT 1 AS place,
                  pg_catalog.row_number() OVER (ORDER BY p.created_at DESC, m.id DESC) AS position,
                  'missionary' AS kind, m.id, n.name, NULL::TEXT AS missionary_name,
                  p.import_archived_at IS NULL AS is_open,
                  (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE AS is_protected,
                  l.version, l.support_assignment_id
             FROM public.missionaries AS m
              JOIN public.parties AS p
                ON p.tenant_id = m.tenant_id AND p.id = m.party_id
             CROSS JOIN LATERAL (
               SELECT CASE WHEN p.security_level IN ('standard', 'sensitive')
                       THEN COALESCE(NULLIF(pg_catalog.btrim(p.display_name), ''), 'Name not set')
                       ELSE COALESCE(
                         private.worker_public_name_in_tenant(v_ctx.tenant_id, m.id), 'Name withheld')
                  END AS name
             ) AS n
              LEFT JOIN LATERAL (
                SELECT s.version, s.support_assignment_id
                  FROM private.field_support_sources AS s
                 WHERE s.tenant_id = m.tenant_id
                   AND s.missionary_id = m.id
                 ORDER BY s.version DESC
                 LIMIT 1
              ) AS l ON TRUE
             WHERE m.tenant_id = v_ctx.tenant_id
               AND m.legal_entity_id = p_legal_entity_id
               AND v_place = 1
               AND (p_after_id IS NULL
                    OR (p.created_at, m.id) < (v_after_at, p_after_id))
               AND (p.import_archived_at IS NULL OR l.support_assignment_id IS NOT NULL)
               AND (v_only IS NULL OR m.id = ANY (v_only))
               AND CASE p_list
                     WHEN 'assignment' THEN l.support_assignment_id = p_support_assignment_id
                     WHEN 'uncounted' THEN l.support_assignment_id IS NULL
                     ELSE TRUE
                   END
               AND (v_plain IS NULL OR authz.search_matches(n.name, v_plain, v_pattern))
             ORDER BY p.created_at DESC, m.id DESC
             LIMIT 51)
          UNION ALL
          (SELECT 2 AS place,
                  pg_catalog.row_number() OVER (ORDER BY f.missionary_id, f.id) AS position,
                  'fund' AS kind, f.id, n.name,
                  CASE WHEN p.security_level IN ('standard', 'sensitive')
                    THEN COALESCE(NULLIF(pg_catalog.btrim(p.display_name), ''), 'Name not set')
                  END AS missionary_name,
                  f.is_active IS TRUE AS is_open,
                  (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE AS is_protected,
                  l.version, l.support_assignment_id
             FROM public.funds AS f
              JOIN public.missionaries AS m
                ON m.tenant_id = f.tenant_id AND m.id = f.missionary_id
              JOIN public.parties AS p
                ON p.tenant_id = m.tenant_id AND p.id = m.party_id
             CROSS JOIN LATERAL (
               SELECT CASE WHEN p.security_level IN ('standard', 'sensitive')
                       THEN COALESCE(NULLIF(pg_catalog.btrim(f.name), ''), 'Name not set')
                       ELSE COALESCE(
                         private.worker_public_name_in_tenant(v_ctx.tenant_id, m.id), 'Name withheld')
                  END AS name
             ) AS n
              LEFT JOIN LATERAL (
                SELECT s.version, s.support_assignment_id
                  FROM private.field_support_sources AS s
                 WHERE s.tenant_id = f.tenant_id
                   AND s.fund_id = f.id
                 ORDER BY s.version DESC
                 LIMIT 1
              ) AS l ON TRUE
             WHERE f.tenant_id = v_ctx.tenant_id
               AND f.legal_entity_id = p_legal_entity_id
               AND v_place <= 2
               AND (v_after_missionary IS NULL
                    OR (f.missionary_id, f.id) > (v_after_missionary, p_after_id))
               AND f.missionary_id IS NOT NULL
               AND (v_only IS NULL OR f.id = ANY (v_only))
               AND CASE p_list
                     WHEN 'assignment' THEN l.support_assignment_id = p_support_assignment_id
                     WHEN 'uncounted' THEN l.support_assignment_id IS NULL
                     ELSE TRUE
                   END
               AND (v_plain IS NULL OR authz.search_matches(n.name, v_plain, v_pattern))
             ORDER BY f.missionary_id, f.id
             LIMIT 51)
          UNION ALL
          (SELECT 3 AS place,
                  pg_catalog.row_number() OVER (ORDER BY pg_catalog."left"(pg_catalog.lower(f.name), 200), f.id) AS position,
                  'fund' AS kind, f.id, n.name, NULL::TEXT AS missionary_name,
                  f.is_active IS TRUE AS is_open,
                  false AS is_protected,
                  l.version, l.support_assignment_id
             FROM public.funds AS f
             CROSS JOIN LATERAL (
               SELECT f.name AS name
             ) AS n
              LEFT JOIN LATERAL (
                SELECT s.version, s.support_assignment_id
                  FROM private.field_support_sources AS s
                 WHERE s.tenant_id = f.tenant_id
                   AND s.fund_id = f.id
                 ORDER BY s.version DESC
                 LIMIT 1
              ) AS l ON TRUE
             WHERE f.tenant_id = v_ctx.tenant_id
               AND f.legal_entity_id = p_legal_entity_id
               AND (v_after_name IS NULL OR v_place < 3
                    OR (pg_catalog."left"(pg_catalog.lower(f.name), 200), f.id) > (v_after_name, p_after_id))
               AND f.missionary_id IS NULL
               AND NOT f.is_reserved_fee_cover
               AND (v_only IS NULL OR f.id = ANY (v_only))
               AND CASE p_list
                     WHEN 'assignment' THEN l.support_assignment_id = p_support_assignment_id
                     WHEN 'uncounted' THEN l.support_assignment_id IS NULL
                     ELSE TRUE
                   END
               AND (v_plain IS NULL OR authz.search_matches(n.name, v_plain, v_pattern))
             ORDER BY pg_catalog."left"(pg_catalog.lower(f.name), 200), f.id
             LIMIT 51)
        ) AS target
       ORDER BY target.place, target.position
       LIMIT 51
    ) AS page;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'sources', CASE
      WHEN pg_catalog.jsonb_array_length(v_sources) > 50 THEN v_sources - 50
      ELSE v_sources
    END,
    'has_more', pg_catalog.jsonb_array_length(v_sources) > 50,
    'observed_at', pg_catalog.statement_timestamp()
  );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
