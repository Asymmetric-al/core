-- AL-2671 (foundation review FR-35, the database half): three staff readers name
-- a worker from the worker's own record, not from the worker's login.
--
-- public.member_care_directory_rows, public.admin_missionary_directory_rows and
-- public.crm_relationships_page named a worker by the profile of the login
-- linked to it. A worker with no login had no name in the worker directory and
-- read "Missionary" on the Relationships page, a login that had left the
-- organization read "Former member", and every worker without a login counted
-- there as a duplicate of the others.
--
-- They now follow the rule the other staff screens have
-- (packages/api/src/shared/staff-worker-name.ts):
--   standard or sensitive: the Party's display_name, "Name not set" when blank;
--   any other level: the Party's public_alias, "Name withheld" without one.
-- Member Care returns a blank name as it is stored, because its service adds
-- "Name not set" and marks the name as missing. On the Relationships page a
-- worker without a name takes its id in the duplicate key.
--
-- The Relationships page runs as its caller, and only staff read
-- public.parties. A worker who calls it can read their own assignment but not
-- the Party behind it. The member directory refuses that caller, as it did when
-- the page took its names from there. Staff never reach that branch.
--
-- Each body is the one in the catalog before this file (20270261020000,
-- 20270134010000 and 20270356510000), with only the worker's name changed. The
-- check below stops when one of them is another text. Signatures, returned
-- columns, rows, owners, grants, the care.access and admin.dashboard.access
-- gates and the rule for the giver of a pledge do not change.
--
-- Locks: metadata only, on the three replaced functions. No row is read or
-- written.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing, because the
-- functions are no longer the text it expects. The check is true only once this
-- file has committed. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.bool_and(pg_catalog.strpos(
--          pg_catalog.pg_get_functiondef(f.signature::regprocedure), 'Name withheld') > 0) AS committed
--   FROM (VALUES
--          ('public.member_care_directory_rows(uuid,uuid,integer)'),
--          ('public.admin_missionary_directory_rows(integer,integer)'),
--          ('public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamp with time zone)')
--        ) AS f (signature);
-- Check ends
-- Version: 20270357290000.
--
-- Grants: docs/security/function-execute-grants/al-2671-staff-worker-names.md.
-- Down: rollback_20270357290000_al2671_staff_worker_names.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected RECORD;
BEGIN
  FOR v_expected IN
    SELECT * FROM (VALUES
      ('public.member_care_directory_rows(uuid,uuid,integer)', '80decc5d72000f2cfd2a4cd22b5fff2a'),
      ('public.admin_missionary_directory_rows(integer,integer)', '1e0fa5460d1657c75757fe1424d0e002'),
      ('public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamp with time zone)', '98123145da3d0ca9e7be6269cb928aa5')
    ) AS f (signature, body)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.body THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_expected.signature;
    END IF;
  END LOOP;
END
$check$;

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
      NULL::TEXT,
      NULL::TEXT,
      CASE WHEN pa.security_level IN ('standard', 'sensitive') THEN pa.display_name END,
      CASE
        WHEN pa.security_level IN ('standard', 'sensitive') THEN pa.display_name
        ELSE COALESCE(private.worker_public_name_for(m.tenant_id, m.id), 'Name withheld')
      END,
      p.avatar_url,
      pg_catalog.count(*) OVER ()::BIGINT AS total_count
    FROM public.missionaries AS m
    LEFT JOIN public.parties AS pa
      ON pa.tenant_id = m.tenant_id
     AND pa.id = m.party_id
    LEFT JOIN LATERAL (
      SELECT pr.avatar_url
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
  'Member Care directory and detail reader (AL-2677 WP4b part 1; W4b-R4; AL-2678 WP5 rest part B; AL-2671 FR-38, FR-35). Requires active tenant scope matching p_tenant_id and care.access on the selected assignment; returns 0 rows and no count otherwise. A standard or sensitive worker is named by its Party''s display_name, never by its login. A worker at any other level has no full_name and is named by private.worker_public_name_for, as in public.admin_missionary_directory_rows. first_name and last_name are always NULL.';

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
    CASE WHEN pa.security_level IN ('standard', 'sensitive') THEN pa.display_name END AS full_name,
    CASE
      WHEN pa.security_level IN ('standard', 'sensitive') THEN COALESCE(NULLIF(pg_catalog.btrim(pa.display_name), ''), 'Name not set')
      ELSE COALESCE(private.worker_public_name_for(m.tenant_id, m.id), 'Name withheld')
    END AS display_name,
    (p.id IS NOT NULL) AS has_profile
  FROM public.missionaries AS m
  JOIN public.parties AS pa
    ON pa.tenant_id = m.tenant_id
   AND pa.id = m.party_id
  LEFT JOIN LATERAL (
    SELECT pr.id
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
           CASE
             WHEN pa.id IS NULL THEN (SELECT d.display_name FROM public.tenant_member_directory(p_tenant_id, ARRAY[]::UUID[]) AS d)
             WHEN pa.security_level IN ('standard', 'sensitive') THEN COALESCE(NULLIF(pg_catalog.btrim(pa.display_name), ''), 'Name not set')
             ELSE COALESCE(NULLIF(pg_catalog.btrim(pa.public_alias), ''), 'Name withheld')
           END AS display_name,
           NULLIF(pg_catalog.btrim(m.location), '') AS location,
           COALESCE(m.created_at, p_now) AS created_at,
           COALESCE(m.updated_at, m.created_at, p_now) AS updated_at
      FROM public.missionaries AS m
      LEFT JOIN public.parties AS pa
        ON pa.tenant_id = m.tenant_id
       AND pa.id = m.party_id
     WHERE m.tenant_id = p_tenant_id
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
           w.display_name, 'missionary', NULL,
           w.created_at, w.updated_at,
           pg_catalog.to_jsonb(w.created_at), pg_catalog.to_jsonb(w.updated_at),
           NULL, 'Missionary',
           NULL, NULL, NULL,
           'Asym CRM', 'crm_relationship',
           w.location, NULL,
           'person:' || CASE
             WHEN w.display_name IN ('Name not set', 'Name withheld') THEN w.id::TEXT
             ELSE pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(w.display_name)), '[^a-z0-9]+', '-', 'g'), '-')
           END
      FROM workers AS w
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
