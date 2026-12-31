-- AL-625. Align CRM commitment giver naming and giving-detail access with the relationship graph.
-- Locks. Replace existing functions in place without changing signatures, owners or grants.
-- Recovery. CREATE OR REPLACE runs again unchanged. Check that all three readers are installed:
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef('public.staff_pledge_givers(uuid)'::regprocedure), 'private.crm_giving_hidden') > 0
--    AND pg_catalog.strpos(pg_catalog.pg_get_functiondef('public.staff_pledge_givers(uuid)'::regprocedure), 'private.donor_chose_anonymity_by_id') > 0
--    AND pg_catalog.strpos(pg_catalog.pg_get_functiondef('public.staff_monthly_gifts()'::regprocedure), 'private.crm_giving_hidden') > 0
--    AND pg_catalog.strpos(pg_catalog.pg_get_functiondef('public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)'::regprocedure), 'authz.staff_named_merges') > 0;
-- Down: rollback_20270357366776_al625_commitment_names.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION public.staff_pledge_givers(p_donor_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(pledge_id uuid, donor_id uuid, giver_withheld boolean, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid := authz.current_tenant_id();
  v_sees_anonymous boolean;
  v_withheld uuid[] := ARRAY[]::uuid[];
BEGIN
  IF v_tenant_id IS NULL OR authz.staff_read() IS NOT TRUE THEN
    RETURN;
  END IF;

  IF p_donor_id IS NULL AND authz.assignment_holds('contributions.view_detail') IS NOT TRUE THEN
    RETURN;
  END IF;

  v_sees_anonymous := private.staff_sees_anonymous_giver();
  IF NOT v_sees_anonymous THEN
    v_withheld := ARRAY(
      WITH anonymous AS MATERIALIZED (
        SELECT a.pledge_id, a.donation_id
          FROM private.anonymous_gifts_of_pledges(v_tenant_id, p_donor_id) AS a
      )
      SELECT p.id
        FROM public.donor_pledges AS p
       WHERE p.tenant_id = v_tenant_id
         AND p.id IN (SELECT a.pledge_id FROM anonymous AS a)
         AND NOT EXISTS (
           SELECT 1
             FROM public.donations AS d
            WHERE d.tenant_id = v_tenant_id
              AND d.pledge_id = p.id
              AND d.donor_id = p.donor_id
              AND NOT EXISTS (SELECT 1 FROM anonymous AS a WHERE a.donation_id = d.id)
         )
    );
  END IF;

  IF p_donor_id IS NULL THEN
    RETURN QUERY
    WITH pledged AS MATERIALIZED (
      SELECT DISTINCT p.donor_id FROM public.donor_pledges AS p WHERE p.tenant_id = v_tenant_id
    ),
    asked AS MATERIALIZED (
      SELECT d.id, d.party_id
        FROM public.donors AS d
        JOIN public.parties AS pa ON pa.tenant_id = d.tenant_id AND pa.id = d.party_id
       WHERE d.tenant_id = v_tenant_id
         AND (pa.merged_into_party_id IS NOT NULL
              OR (pa.security_level IN ('standard', 'sensitive')) IS NOT TRUE
              OR pa.id IN (SELECT al.party_id FROM public.account_links AS al WHERE al.tenant_id = v_tenant_id))
         AND d.id IN (SELECT p.donor_id FROM pledged AS p)
    ),
    preferences AS MATERIALIZED (
      SELECT d.id
        FROM public.donors AS d
       WHERE NOT v_sees_anonymous
         AND d.tenant_id = v_tenant_id
         AND d.giving_preferences ?| ARRAY['defaultAnonymousToPublic', 'defaultAnonymousToRecipient']
         AND d.id IN (SELECT p.donor_id FROM pledged AS p)
    ),
    hidden AS MATERIALIZED (
      SELECT a.id FROM asked AS a WHERE private.crm_giving_hidden(v_tenant_id, a.party_id) IS NOT FALSE
      UNION
      SELECT p.id FROM preferences AS p WHERE private.donor_chose_anonymity_by_id(v_tenant_id, p.id)
    )
    SELECT p.id,
           CASE WHEN w.id IS NULL AND h.id IS NULL THEN own.id END,
           w.id IS NOT NULL OR h.id IS NOT NULL,
           p.updated_at
      FROM public.donor_pledges AS p
      LEFT JOIN public.donors AS own ON own.tenant_id = v_tenant_id AND own.id = p.donor_id
      LEFT JOIN pg_catalog.unnest(v_withheld) AS w(id) ON w.id = p.id
      LEFT JOIN hidden AS h ON h.id = p.donor_id
     WHERE p.tenant_id = v_tenant_id;
  ELSE
    RETURN QUERY
    SELECT p.id, p.donor_id, FALSE, p.updated_at
      FROM public.donor_pledges AS p
     WHERE p.tenant_id = v_tenant_id
       AND p.donor_id = p_donor_id
       AND p.id <> ALL (v_withheld);
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.staff_monthly_gifts()
 RETURNS TABLE(group_id uuid, donor_id uuid, needs_proof boolean, commitment_status text, monthly_cents bigint, currency text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid := authz.current_tenant_id();
  v_sees_unnamed boolean;
BEGIN
  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('contributions.view_detail') IS NOT TRUE THEN
    RETURN;
  END IF;

  v_sees_unnamed := authz.assignment_is('staff', ARRAY['finance']::authz.staff_role[]) IS TRUE
    OR authz.assignment_holds('contributions.manage_settings') IS TRUE;

  RETURN QUERY
  WITH begun AS MATERIALIZED (
    SELECT g.id, g.donor_id, g.needs_proof, g.is_anonymous, g.commitment_status, g.currency, g.created_at
      FROM public.recurring_groups AS g
     WHERE g.tenant_id = v_tenant_id
       AND g.commitment_status IN ('active', 'past_due', 'stop_pending', 'cancelled')
  ),
  named AS MATERIALIZED (
    SELECT asked.donor_id
      FROM (
        SELECT DISTINCT b.donor_id
          FROM begun AS b
         WHERE b.donor_id IS NOT NULL
           AND NOT b.needs_proof
      ) AS asked
     WHERE private.crm_giving_hidden(v_tenant_id, (
             SELECT d.party_id FROM public.donors AS d WHERE d.tenant_id = v_tenant_id AND d.id = asked.donor_id)) IS FALSE
       AND (v_sees_unnamed
            OR private.donor_chose_anonymity_by_id(v_tenant_id, asked.donor_id) IS FALSE)
  )
  SELECT b.id,
         n.donor_id,
         b.needs_proof,
         b.commitment_status,
         money.cents,
         b.currency,
         b.created_at
    FROM begun AS b
    LEFT JOIN named AS n
      ON n.donor_id = b.donor_id
     AND NOT b.needs_proof
     AND (v_sees_unnamed OR NOT b.is_anonymous)
    LEFT JOIN LATERAL (
      SELECT c.id
        FROM public.recurring_cohorts AS c
       WHERE c.tenant_id = v_tenant_id
         AND c.group_id = b.id
       ORDER BY c.created_at DESC, c.id DESC
       LIMIT 1
    ) AS cohort ON TRUE
    LEFT JOIN LATERAL (
      SELECT leg.id
        FROM public.recurring_execution_legs AS leg
       WHERE leg.tenant_id = v_tenant_id
         AND leg.cohort_id = cohort.id
         AND leg.is_current
       ORDER BY leg.leg_index
       LIMIT 1
    ) AS running ON TRUE
    LEFT JOIN LATERAL (
      SELECT pg_catalog.sum(COALESCE(item.active_cents, term.amount_cents))::bigint AS cents
        FROM public.recurring_lines AS line
       CROSS JOIN LATERAL (
         SELECT signed.amount_cents
           FROM public.recurring_line_terms AS signed
          WHERE signed.tenant_id = v_tenant_id
            AND signed.group_id = b.id
            AND signed.line_id = line.id
            AND signed.by_kind = 'intake'
          ORDER BY signed.version_num DESC
          LIMIT 1
       ) AS term
        LEFT JOIN public.recurring_item_bindings AS item
          ON item.tenant_id = v_tenant_id
         AND item.leg_id = running.id
         AND item.line_id = line.id
         AND item.is_current
       WHERE line.tenant_id = v_tenant_id
         AND line.group_id = b.id
         AND line.status = 'active'
    ) AS money ON TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.crm_relationships_page(p_tenant_id uuid, p_search text, p_domains text[], p_sort text, p_descending boolean, p_offset integer, p_limit integer, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH party_vis AS (
    SELECT p.id,
           CASE WHEN p.merged_into_party_id IS NULL THEN p.security_level IN ('standard', 'sensitive') IS TRUE
                ELSE p.id IN (SELECT n.id FROM authz.staff_named_merges(p_tenant_id) AS n)
           END AS named,
           p.public_alias
      FROM public.parties AS p
     WHERE p.tenant_id = p_tenant_id
  ),
  donor_rows AS (
    SELECT d.id,
           CASE WHEN pa.named IS TRUE THEN COALESCE(NULLIF(pg_catalog.btrim(d.name), ''), NULLIF(pg_catalog.btrim(d.organization), ''), 'Donor')
                ELSE authz.staff_party_name(NULL, pa.public_alias, 'restricted') END AS display_name,
           COALESCE(pa.named, FALSE) AS named,
           pg_catalog.lower(pg_catalog.btrim(COALESCE(d.type, ''))) AS type_key,
           NULLIF(pg_catalog.btrim(d.status), '') AS status,
           CASE WHEN pa.named IS TRUE THEN NULLIF(pg_catalog.btrim(d.location), '') END AS location,
           CASE WHEN pa.named IS TRUE THEN NULLIF(pg_catalog.btrim(d.spouse), '') END AS spouse,
           COALESCE(d.created_at, p_now) AS created_at,
           COALESCE(d.updated_at, d.created_at, p_now) AS updated_at
      FROM public.donors AS d
      LEFT JOIN party_vis AS pa ON pa.id = d.party_id
     WHERE d.tenant_id = p_tenant_id
  ),
  donor_kinds AS (
    SELECT r.*,
           CASE
             WHEN NOT r.named THEN 'person'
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
           p.start_date,
           'pledge' AS noun, 'Anonymous' AS unnamed
      FROM public.donor_pledges AS p
      JOIN public.staff_pledge_givers() AS g ON g.pledge_id = p.id
     WHERE p.tenant_id = p_tenant_id
    UNION ALL
    SELECT m.group_id, m.donor_id, m.donor_id IS NULL, m.monthly_cents,
           'monthly', m.currency, m.commitment_status, m.created_at, NULL::DATE,
           'monthly gift', CASE WHEN m.needs_proof THEN 'Unverified donor' ELSE 'Anonymous' END
      FROM public.staff_monthly_gifts() AS m
     WHERE p_tenant_id = authz.current_tenant_id()
  ),
  relationship_rows AS (
    SELECT d.kind AS record_kind, d.id::TEXT AS record_id, CASE WHEN d.named THEN d.id END AS donor_id,
           CASE d.kind WHEN 'church' THEN 'churches' WHEN 'organization' THEN 'organizations' WHEN 'unknown' THEN 'unknown' ELSE 'people' END AS domain,
           d.display_name, d.kind AS relationship_kind, d.status,
           d.created_at AS created_sort, d.updated_at AS updated_sort,
           pg_catalog.to_jsonb(d.created_at) AS created_value, pg_catalog.to_jsonb(d.updated_at) AS updated_value,
           d.spouse AS primary_contact_name,
           CASE WHEN d.kind = 'person' THEN d.spouse END AS secondary_label,
           NULL::NUMERIC AS amount, NULL::TEXT AS currency, NULL::TEXT AS frequency,
           'Asym CRM' AS source_system, 'crm_relationship' AS authority_scope,
           d.location, NULL::INTEGER AS member_count,
           d.kind || ':' || CASE
             WHEN NOT d.named AND d.display_name = 'Name withheld' THEN d.id::TEXT
             ELSE pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(d.display_name)), '[^a-z0-9]+', '-', 'g'), '-')
           END AS dedupe_key
      FROM donor_kinds AS d
    UNION ALL
    SELECT 'household', d.id::TEXT, CASE WHEN d.named THEN d.id END, 'households',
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
    SELECT 'commitment', p.id::TEXT, CASE WHEN NOT p.giver_withheld AND d.named IS TRUE THEN d.id END, 'pledges',
           CASE WHEN NOT p.giver_withheld AND d.named IS TRUE THEN d.display_name || ' ' || p.noun ELSE p.unnamed || ' ' || p.noun END,
           COALESCE(p.frequency, 'pledge'), p.status,
           p.created_at, COALESCE(p.start_date::TIMESTAMPTZ, p.created_at),
           pg_catalog.to_jsonb(p.created_at), COALESCE(pg_catalog.to_jsonb(p.start_date), pg_catalog.to_jsonb(p.created_at)),
           CASE WHEN NOT p.giver_withheld AND d.named IS TRUE THEN d.display_name ELSE p.unnamed END, p.frequency,
           p.amount::NUMERIC, p.currency, p.frequency,
           'Asym finance summary', 'finance_summary',
           NULL, NULL,
           'commitment:' || p.id::TEXT
      FROM pledge_rows AS p
      LEFT JOIN donor_kinds AS d ON d.id = p.donor_id
  ),
  term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(NULLIF(pg_catalog.btrim(p_search), '')) AS s
  ),
  visible AS (
    SELECT r.*
      FROM relationship_rows AS r, term AS t
     WHERE (COALESCE(pg_catalog.cardinality(p_domains), 0) = 0 OR r.domain = ANY (p_domains))
       AND (
         t.plain IS NULL
         OR (SELECT authz.search_matches(shown.words, t.plain, t.pattern)
               FROM (SELECT pg_catalog.concat_ws(' ',
                       NULLIF(r.display_name, ''), NULLIF(r.primary_contact_name, ''), r.record_kind,
                       NULLIF(r.relationship_kind, ''), NULLIF(r.status, ''), r.source_system, NULLIF(r.secondary_label, '')) AS words
                     OFFSET 0) AS shown)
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
    SELECT pg_catalog.upper(r.currency) AS currency, COALESCE(r.amount, 0) AS amount, f.per_year,
           r.noun = 'monthly gift' AS monthly_gift
      FROM pledge_rows AS r
      LEFT JOIN frequencies AS f
        ON f.key = pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.lower(COALESCE(r.frequency, '')), '^[[:space:]_-]+|[[:space:]_-]+$', '', 'g'), '[[:space:]_-]+', '_', 'g')
     WHERE (r.noun = 'monthly gift' AND r.status IN ('past_due', 'stop_pending'))
        OR pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.lower(COALESCE(r.status, '')), '^[[:space:]_-]+|[[:space:]_-]+$', '', 'g'), '[[:space:]_-]+', '_', 'g') = 'active'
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
        'monthlyGiftCount', (SELECT pg_catalog.count(*) FROM active_pledges AS a WHERE a.monthly_gift),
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
