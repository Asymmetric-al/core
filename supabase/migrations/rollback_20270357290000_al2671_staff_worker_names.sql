-- Down for 20270357290000_al2671_staff_worker_names.sql.
-- Restores public.member_care_directory_rows and its comment,
-- public.admin_missionary_directory_rows and public.crm_relationships_page as
-- they were before that file. Every application release works with either text,
-- so it can run before or after an application rollback.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.member_care_directory_rows(p_tenant_id uuid, p_personnel_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 250)
 RETURNS TABLE(id uuid, location text, timezone text, health_status text, last_check_in timestamp with time zone, manual_attention boolean, region text, mission_field text, health_signals jsonb, birth_date date, first_name text, last_name text, full_name text, display_name text, avatar_url text, total_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_current_tenant UUID;
  v_has_care BOOLEAN;
  v_limit INTEGER;
BEGIN
  IF p_tenant_id IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    v_current_tenant := authz.current_tenant_id();
    v_has_care := authz.assignment_holds('care.access');
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;

  IF v_current_tenant IS DISTINCT FROM p_tenant_id OR v_has_care IS NOT TRUE THEN
    RETURN;
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 250), 1), 250);

  RETURN QUERY
    SELECT
      m.id,
      m.location,
      m.timezone,
      m.health_status,
      m.last_check_in,
      m.manual_attention,
      m.region,
      m.mission_field,
      m.health_signals,
      m.birth_date,
      CASE WHEN pa.security_level IN ('restricted', 'high_risk') THEN NULL::TEXT ELSE p.first_name END,
      CASE WHEN pa.security_level IN ('restricted', 'high_risk') THEN NULL::TEXT ELSE p.last_name END,
      CASE WHEN pa.security_level IN ('restricted', 'high_risk') THEN NULL::TEXT ELSE p.full_name END,
      CASE
        WHEN pa.security_level IN ('restricted', 'high_risk') THEN private.worker_public_name_for(m.tenant_id, m.id)
        WHEN p.id IS NULL THEN pa.display_name
        ELSE p.display_name
      END,
      p.avatar_url,
      pg_catalog.count(*) OVER ()::BIGINT AS total_count
    FROM public.missionaries AS m
    LEFT JOIN public.parties AS pa
      ON pa.tenant_id = m.tenant_id
     AND pa.id = m.party_id
    LEFT JOIN LATERAL (
      SELECT
        pr.id,
        pr.first_name,
        pr.last_name,
        pr.full_name,
        pr.display_name,
        pr.avatar_url
      FROM public.account_links AS al
      JOIN public.profiles AS pr
        ON pr.user_id = al.user_id
      WHERE al.tenant_id = m.tenant_id
        AND al.party_id = m.party_id
      ORDER BY al.created_at ASC, al.id ASC
      LIMIT 1
    ) AS p ON TRUE
    WHERE m.tenant_id = p_tenant_id
      AND (p_personnel_id IS NULL OR m.id = p_personnel_id)
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT v_limit;
END;
$function$;

COMMENT ON FUNCTION public.member_care_directory_rows(uuid, uuid, integer) IS
  'Member Care directory and detail reader (AL-2677 WP4b part 1; W4b-R4; AL-2678 WP5 rest part B; AL-2671 FR-38). Requires active tenant scope matching p_tenant_id and care.access on the selected assignment; returns 0 rows and no count otherwise. A worker with no profile row is named by its Party''s display_name. A restricted or high-risk worker has no first_name, last_name or full_name and is named by private.worker_public_name_for, as in public.admin_missionary_directory_rows.';

CREATE OR REPLACE FUNCTION public.admin_missionary_directory_rows(p_limit integer DEFAULT NULL::integer, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, tenant_id uuid, location text, mission_field text, full_name text, display_name text, has_profile boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT
    m.id,
    m.tenant_id,
    m.location,
    m.mission_field,
    CASE
      WHEN pa.security_level IN ('restricted', 'high_risk') THEN NULL::TEXT
      ELSE p.full_name
    END AS full_name,
    CASE
      WHEN pa.security_level IN ('restricted', 'high_risk') THEN private.worker_public_name_for(m.tenant_id, m.id)
      ELSE p.display_name
    END AS display_name,
    (p.id IS NOT NULL) AS has_profile
  FROM public.missionaries AS m
  JOIN public.parties AS pa
    ON pa.tenant_id = m.tenant_id
   AND pa.id = m.party_id
  LEFT JOIN LATERAL (
    SELECT pr.id, pr.full_name, pr.display_name
      FROM public.account_links AS al
      JOIN public.profiles AS pr
        ON pr.user_id = al.user_id
     WHERE al.tenant_id = m.tenant_id
       AND al.party_id = m.party_id
     ORDER BY al.created_at ASC, al.id ASC
     LIMIT 1
  ) AS p ON TRUE
  WHERE m.tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_holds('admin.dashboard.access'))
  ORDER BY m.created_at DESC, m.id DESC
  LIMIT CASE
    WHEN p_limit IS NULL THEN 1000
    ELSE LEAST(GREATEST(p_limit, 1), 200)
  END
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
$function$;

CREATE OR REPLACE FUNCTION public.crm_relationships_page(p_tenant_id uuid, p_search text, p_domains text[], p_sort text, p_descending boolean, p_offset integer, p_limit integer, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH donor_rows AS (
    SELECT d.id,
           COALESCE(NULLIF(pg_catalog.btrim(d.name), ''), NULLIF(pg_catalog.btrim(d.organization), ''), 'Donor') AS display_name,
           pg_catalog.lower(pg_catalog.btrim(COALESCE(d.type, ''))) AS type_key,
           NULLIF(pg_catalog.btrim(d.status), '') AS status,
           NULLIF(pg_catalog.btrim(d.location), '') AS location,
           NULLIF(pg_catalog.btrim(d.spouse), '') AS spouse,
           COALESCE(d.created_at, p_now) AS created_at,
           COALESCE(d.updated_at, d.created_at, p_now) AS updated_at
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
  ),
  donor_kinds AS (
    SELECT r.*,
           CASE
             WHEN r.type_key = '' THEN 'unknown'
             WHEN r.type_key = 'foundation' THEN 'organization'
             WHEN r.type_key = 'church' OR r.display_name ~* '(church|ministry)' THEN 'church'
             WHEN r.type_key IN ('organization', 'company', 'agency', 'org') THEN 'organization'
             ELSE 'person'
           END AS kind
      FROM donor_rows AS r
  ),
  workers AS (
    SELECT m.id,
           (SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(al.user_id))[1] END
            FROM public.account_links AS al
           WHERE al.tenant_id = m.tenant_id
             AND al.party_id = m.party_id) AS profile_id,
           NULLIF(pg_catalog.btrim(m.location), '') AS location,
           COALESCE(m.created_at, p_now) AS created_at,
           COALESCE(m.updated_at, m.created_at, p_now) AS updated_at
      FROM public.missionaries AS m
     WHERE m.tenant_id = p_tenant_id
  ),
  worker_profiles AS (
    SELECT p.profile_id, (pg_catalog.row_number() OVER (ORDER BY p.profile_id) - 1) / 150 AS chunk
      FROM (SELECT DISTINCT w.profile_id FROM workers AS w WHERE w.profile_id IS NOT NULL) AS p
  ),
  names AS (
    SELECT n.profile_id, n.display_name, n.email
      FROM (SELECT wp.chunk, pg_catalog.array_agg(wp.profile_id) AS ids FROM worker_profiles AS wp GROUP BY wp.chunk) AS c,
           LATERAL public.tenant_member_directory(p_tenant_id, c.ids) AS n
  ),
  pledge_rows AS (
    SELECT p.id, g.donor_id, COALESCE(g.giver_withheld, TRUE) AS giver_withheld, COALESCE(p.amount, 0) AS amount,
           NULLIF(pg_catalog.btrim(p.frequency), '') AS frequency,
           COALESCE(NULLIF(pg_catalog.btrim(p.currency), ''), 'usd') AS currency,
           NULLIF(pg_catalog.btrim(p.status), '') AS status,
           COALESCE(p.created_at, p_now) AS created_at,
           p.start_date
      FROM public.donor_pledges AS p
      LEFT JOIN public.staff_pledge_givers() AS g ON g.pledge_id = p.id
     WHERE p.tenant_id = p_tenant_id
  ),
  relationship_rows AS (
    SELECT d.kind AS record_kind, d.id::TEXT AS record_id, d.id AS donor_id,
           CASE d.kind WHEN 'church' THEN 'churches' WHEN 'organization' THEN 'organizations' WHEN 'unknown' THEN 'unknown' ELSE 'people' END AS domain,
           d.display_name, d.kind AS relationship_kind, d.status,
           d.created_at AS created_sort, d.updated_at AS updated_sort,
           pg_catalog.to_jsonb(d.created_at) AS created_value, pg_catalog.to_jsonb(d.updated_at) AS updated_value,
           d.spouse AS primary_contact_name,
           CASE WHEN d.kind = 'person' THEN d.spouse END AS secondary_label,
           NULL::NUMERIC AS amount, NULL::TEXT AS currency, NULL::TEXT AS frequency,
           'Asym CRM' AS source_system, 'crm_relationship' AS authority_scope,
           d.location, NULL::INTEGER AS member_count,
           d.kind || ':' || pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(d.display_name)), '[^a-z0-9]+', '-', 'g'), '-') AS dedupe_key
      FROM donor_kinds AS d
    UNION ALL
    SELECT 'household', d.id::TEXT, d.id, 'households',
           d.display_name || ' Household', 'household', d.status,
           d.created_at, d.updated_at,
           pg_catalog.to_jsonb(d.created_at), pg_catalog.to_jsonb(d.updated_at),
           d.spouse, d.spouse,
           NULL, NULL, NULL,
           'Asym CRM', 'crm_relationship',
           d.location, 2,
           'household:' || pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(d.display_name || ' Household')), '[^a-z0-9]+', '-', 'g'), '-')
      FROM donor_kinds AS d
     WHERE d.spouse IS NOT NULL
    UNION ALL
    SELECT 'missionary', w.id::TEXT, NULL::UUID, 'people',
           l.display_name, 'missionary', NULL,
           w.created_at, w.updated_at,
           pg_catalog.to_jsonb(w.created_at), pg_catalog.to_jsonb(w.updated_at),
           NULL, 'Missionary',
           NULL, NULL, NULL,
           'Asym CRM', 'crm_relationship',
           w.location, NULL,
           'person:' || pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(l.display_name)), '[^a-z0-9]+', '-', 'g'), '-')
      FROM workers AS w
      LEFT JOIN names AS n ON n.profile_id = w.profile_id
      CROSS JOIN LATERAL (
        SELECT CASE
                 WHEN w.profile_id IS NULL THEN 'Missionary'
                 WHEN n.profile_id IS NULL THEN 'Former member'
                 ELSE COALESCE(NULLIF(pg_catalog.btrim(n.display_name), ''), NULLIF(pg_catalog.btrim(n.email), ''), 'Member')
               END AS display_name
      ) AS l
    UNION ALL
    SELECT 'commitment', p.id::TEXT, d.id, 'pledges',
           CASE WHEN p.giver_withheld THEN 'Anonymous pledge' ELSE COALESCE(d.display_name || ' pledge', 'Pledge') END, COALESCE(p.frequency, 'pledge'), p.status,
           p.created_at, COALESCE(p.start_date::TIMESTAMPTZ, p.created_at),
           pg_catalog.to_jsonb(p.created_at), COALESCE(pg_catalog.to_jsonb(p.start_date), pg_catalog.to_jsonb(p.created_at)),
           CASE WHEN p.giver_withheld THEN 'Anonymous' ELSE d.display_name END, p.frequency,
           p.amount::NUMERIC, p.currency, p.frequency,
           'Asym finance summary', 'finance_summary',
           NULL, NULL,
           'commitment:' || p.id::TEXT
      FROM pledge_rows AS p
      LEFT JOIN donor_kinds AS d ON d.id = p.donor_id
  ),
  term AS (
    SELECT pg_catalog.lower(NULLIF(pg_catalog.btrim(p_search), '')) AS value
  ),
  visible AS (
    SELECT r.*
      FROM relationship_rows AS r, term AS t
     WHERE (COALESCE(pg_catalog.cardinality(p_domains), 0) = 0 OR r.domain = ANY (p_domains))
       AND (
         t.value IS NULL
         OR pg_catalog.strpos(
              pg_catalog.lower(pg_catalog.concat_ws(' ',
                NULLIF(r.display_name, ''), NULLIF(r.primary_contact_name, ''), r.record_kind,
                NULLIF(r.relationship_kind, ''), NULLIF(r.status, ''), r.source_system, NULLIF(r.secondary_label, ''))),
              t.value) > 0
       )
  ),
  ordered AS (
    SELECT v.*,
           pg_catalog.row_number() OVER (
             ORDER BY
               CASE WHEN p_sort = 'displayName' AND NOT p_descending THEN v.display_name END ASC,
               CASE WHEN p_sort = 'displayName' AND p_descending THEN v.display_name END DESC,
               CASE WHEN p_sort = 'domain' AND NOT p_descending THEN v.domain END ASC,
               CASE WHEN p_sort = 'domain' AND p_descending THEN v.domain END DESC,
               CASE WHEN p_sort = 'status' AND NOT p_descending THEN COALESCE(v.status, '') END ASC,
               CASE WHEN p_sort = 'status' AND p_descending THEN COALESCE(v.status, '') END DESC,
               CASE WHEN p_sort = 'commitmentAmountCents' AND NOT p_descending THEN COALESCE(v.amount, 0) END ASC,
               CASE WHEN p_sort = 'commitmentAmountCents' AND p_descending THEN COALESCE(v.amount, 0) END DESC,
               CASE WHEN p_sort = 'createdAt' AND NOT p_descending THEN v.created_sort END ASC,
               CASE WHEN p_sort = 'createdAt' AND p_descending THEN v.created_sort END DESC,
               CASE WHEN COALESCE(p_sort, '') NOT IN ('displayName', 'domain', 'status', 'commitmentAmountCents', 'createdAt') AND NOT p_descending THEN v.updated_sort END ASC,
               CASE WHEN COALESCE(p_sort, '') NOT IN ('displayName', 'domain', 'status', 'commitmentAmountCents', 'createdAt') AND p_descending THEN v.updated_sort END DESC,
               (v.record_kind || ':' || v.record_id) COLLATE "C"
           ) AS position
      FROM visible AS v
  ),
  frequencies (key, per_year) AS (
    VALUES
      ('annual', 1::NUMERIC), ('annually', 1::NUMERIC), ('biweekly', 26::NUMERIC),
      ('month', 12::NUMERIC), ('monthly', 12::NUMERIC), ('quarter', 4::NUMERIC), ('quarterly', 4::NUMERIC),
      ('semi_annual', 2::NUMERIC), ('semi_annually', 2::NUMERIC), ('semiannual', 2::NUMERIC),
      ('semiannually', 2::NUMERIC), ('semimonthly', 24::NUMERIC), ('week', 52::NUMERIC),
      ('weekly', 52::NUMERIC), ('year', 1::NUMERIC), ('yearly', 1::NUMERIC)
  ),
  active_pledges AS (
    SELECT pg_catalog.upper(r.currency) AS currency, r.amount, f.per_year
      FROM relationship_rows AS r
      LEFT JOIN frequencies AS f
        ON f.key = pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.lower(COALESCE(r.frequency, '')), '^[[:space:]_-]+|[[:space:]_-]+$', '', 'g'), '[[:space:]_-]+', '_', 'g')
     WHERE r.domain = 'pledges'
       AND pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.lower(COALESCE(r.status, '')), '^[[:space:]_-]+|[[:space:]_-]+$', '', 'g'), '[[:space:]_-]+', '_', 'g') = 'active'
  ),
  report AS (
    SELECT pg_catalog.jsonb_build_object(
      'domainCounts', pg_catalog.jsonb_build_object(
        'unknown', pg_catalog.count(*) FILTER (WHERE r.domain = 'unknown'),
        'people', pg_catalog.count(*) FILTER (WHERE r.domain = 'people'),
        'households', pg_catalog.count(*) FILTER (WHERE r.domain = 'households'),
        'organizations', pg_catalog.count(*) FILTER (WHERE r.domain = 'organizations'),
        'churches', pg_catalog.count(*) FILTER (WHERE r.domain = 'churches'),
        'pledges', pg_catalog.count(*) FILTER (WHERE r.domain = 'pledges'),
        'activity', 0
      ),
      'duplicateCompanyCandidates', (
        SELECT COALESCE(pg_catalog.sum(g.n - 1), 0)
          FROM (SELECT pg_catalog.count(*) AS n FROM relationship_rows AS x WHERE x.record_kind IN ('organization', 'church') GROUP BY x.dedupe_key) AS g
      ),
      'duplicatePersonCandidates', (
        SELECT COALESCE(pg_catalog.sum(g.n - 1), 0)
          FROM (SELECT pg_catalog.count(*) AS n FROM relationship_rows AS x WHERE x.record_kind IN ('person', 'missionary') GROUP BY x.dedupe_key) AS g
      ),
      'excludedCareActivityCount', 0,
      'householdCount', pg_catalog.count(*) FILTER (WHERE r.domain = 'households'),
      'activeCommitments', pg_catalog.jsonb_build_object(
        'monthlyByCurrency', COALESCE((
          SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'currency', m.currency, 'monthlyCents', m.cents, 'pledgeCount', m.n)
                   ORDER BY m.currency)
            FROM (
              SELECT a.currency, pg_catalog.round(pg_catalog.sum(a.amount * a.per_year) / 12)::BIGINT AS cents, pg_catalog.count(*) AS n
                FROM active_pledges AS a
               WHERE a.per_year IS NOT NULL
               GROUP BY a.currency
            ) AS m
        ), '[]'::jsonb),
        'pledgeCount', (SELECT pg_catalog.count(*) FROM active_pledges),
        'unknownFrequencyCount', (SELECT pg_catalog.count(*) FROM active_pledges AS a WHERE a.per_year IS NULL)
      ),
      'recentActivityCount', 0,
      'totalRows', pg_catalog.count(*)
    ) AS value
      FROM relationship_rows AS r
  )
  SELECT pg_catalog.jsonb_build_object(
    'totalCount', (SELECT pg_catalog.count(*) FROM visible),
    'rows', COALESCE(
      (SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                  'authorityLabel', CASE o.authority_scope WHEN 'finance_summary' THEN 'Asym finance summary' ELSE 'Asym CRM' END,
                  'authorityScope', o.authority_scope,
                  'commitmentAmountCents', o.amount,
                  'commitmentCurrency', o.currency,
                  'commitmentFrequency', o.frequency,
                  'createdAt', o.created_value,
                  'dedupeKey', o.dedupe_key,
                  'displayName', o.display_name,
                  'donorId', o.donor_id,
                  'domain', CASE o.domain WHEN 'unknown' THEN 'people' ELSE o.domain END,
                  'typeKnown', o.domain <> 'unknown',
                  'id', o.record_kind || ':' || o.record_id,
                  'lastActivityAt', o.updated_value,
                  'location', o.location,
                  'memberCount', o.member_count,
                  'primaryContactName', o.primary_contact_name,
                  'recordId', o.record_id,
                  'recordKind', CASE o.record_kind WHEN 'unknown' THEN 'person' ELSE o.record_kind END,
                  'relationshipKind', o.relationship_kind,
                  'secondaryLabel', o.secondary_label,
                  'sourceSystem', o.source_system,
                  'status', o.status,
                  'tenantId', p_tenant_id,
                  'updatedAt', o.updated_value
                )
                ORDER BY o.position)
         FROM ordered AS o
        WHERE o.position > GREATEST(COALESCE(p_offset, 0), 0)::BIGINT
          AND o.position <= GREATEST(COALESCE(p_offset, 0), 0)::BIGINT + LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)),
      '[]'::jsonb
    ),
    'report', (SELECT r.value FROM report AS r)
  );
$function$;

COMMIT;
