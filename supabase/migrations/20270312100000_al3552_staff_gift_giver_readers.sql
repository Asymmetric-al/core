-- EXPAND-EXCEPTION: Adds functions and replaces one in place, keeping its signature, answer shape, owner and grant. Every REVOKE covers a function this file creates, before its one grant, so the running release loses nothing. issue=AL-3552
-- AL-3552 / FR-101: the CRM's person page, its relationships page and the
-- one-gift history name a giver by one rule.
--
-- The rule is the one public.staff_contribution_list keeps: finance staff and
-- the organization's administrator see the giver of an anonymous gift; every
-- other staff member sees the gift and its money without the giver. Whether a
-- gift is anonymous is decided by private.contribution_is_anonymous alone. A
-- pledge names the giver of its gifts, so a pledge with an anonymous gift is
-- withheld in the same way.
--
-- New, in private, for no API role:
-- 1. pledges_with_anonymous_gift(p_tenant_id, p_donor_id): the pledges that
--    have an anonymous gift, of one donor or of the organization. It asks
--    private.contribution_is_anonymous about the gifts that can be anonymous:
--    those whose intake row, posted row or correction speaks of anonymity.
-- New, in public, SECURITY DEFINER, EXECUTE for authenticated only. Each reads
-- the organization of the request's assignment and answers staff only:
-- 2. staff_donor_gifts(p_donor_id): the intake rows of one donor's gifts,
--    without the ones whose giver is withheld from the caller.
--    staff_contribution_list cannot answer this: it leaves out a gift that is
--    still being started, and has no filter by donor.
-- 3. staff_pledge_givers(p_donor_id): which donor made which pledge. The donor
--    of a withheld pledge is NULL, and a donor's own list leaves it out. It
--    answers anyone but staff with no row, because crm_relationships_page
--    calls it for every caller.
-- 4. staff_donor_activities(p_donor_id, p_limit): a donor's newest activities.
--    The ones that record money are left out for a caller from whom one of the
--    donor's gifts is withheld.
-- 5. staff_gift_command_history(p_donation_id): which commands staff ran on one
--    gift, where and when, without the details of the audit row.
-- 6. staff_pledge_gift_history(p_pledge_id): how many gifts a pledge has and
--    the date of the last one, the same for all staff.
-- Replaced:
-- 7. crm_relationships_page takes the donor of a pledge from
--    staff_pledge_givers() and shows a withheld one as "Anonymous". Every
--    pledge, amount, count and total stays.
--
-- Locks: metadata only, on functions. No table is locked and no row is read or
-- written.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- CREATE, private.pledges_with_anonymous_gift (42723). The check is true only
-- once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.pledges_with_anonymous_gift(uuid,uuid)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.staff_pledge_gift_history(uuid)') IS NOT NULL
--    AND pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamp with time zone)'::regprocedure),
--          'public.staff_pledge_givers') > 0
--     AS committed;
-- Check ends
-- Version: 20270312100000.
--
-- Grants: docs/security/function-execute-grants/al-3552-staff-gift-givers.md.
-- Down: rollback_20270312100000_al3552_staff_gift_giver_readers.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.pledges_with_anonymous_gift(p_tenant_id uuid, p_donor_id uuid DEFAULT NULL::uuid)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH possible AS MATERIALIZED (
    SELECT d.id, d.pledge_id, d.is_anonymous
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.pledge_id IS NOT NULL
       AND (
         p_donor_id IS NULL
         OR d.pledge_id IN (
           SELECT p.id
             FROM public.donor_pledges AS p
            WHERE p.tenant_id = p_tenant_id
              AND p.donor_id = p_donor_id
         )
       )
       AND (
         d.is_anonymous
         OR EXISTS (
           SELECT 1
             FROM public.posted_gifts AS g
            WHERE g.tenant_id = d.tenant_id
              AND g.donation_id = d.id
              AND (
                g.is_anonymous
                OR EXISTS (
                  SELECT 1
                    FROM public.posted_gift_successors AS s
                   WHERE s.tenant_id = g.tenant_id
                     AND s.posted_gift_id = g.id
                     AND s.action = 'anonymity_correction'
                )
              )
         )
       )
  )
  SELECT DISTINCT c.pledge_id
    FROM possible AS c
   WHERE private.contribution_is_anonymous(p_tenant_id, c.id, c.is_anonymous);
$function$;

ALTER FUNCTION private.pledges_with_anonymous_gift(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.pledges_with_anonymous_gift(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.staff_donor_gifts(p_donor_id uuid)
 RETURNS TABLE(id uuid, missionary_id uuid, fund_id uuid, amount bigint, currency text, status text, intake_format text, is_recurring boolean, recurring_interval text, pledge_linked boolean, donation_type text, gift_date date, refund_amount bigint, refunded_at timestamp with time zone, stripe_payment_intent_id text, stripe_charge_id text, created_at timestamp with time zone, updated_at timestamp with time zone, is_posted boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid := authz.current_tenant_id();
  v_sees_every_giver boolean;
BEGIN
  IF v_tenant_id IS NULL OR authz.staff_read() IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  v_sees_every_giver := COALESCE(
    authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]),
    FALSE
  ) OR COALESCE(authz.assignment_is_tenant_admin(), FALSE);

  RETURN QUERY
  SELECT d.id, d.missionary_id, d.fund_id, d.amount, d.currency, d.status, d.intake_format,
         d.is_recurring, d.recurring_interval, d.pledge_id IS NOT NULL, d.donation_type,
         d.gift_date, d.refund_amount, d.refunded_at, d.stripe_payment_intent_id,
         d.stripe_charge_id, d.created_at, d.updated_at,
         EXISTS (
           SELECT 1
             FROM public.posted_gifts AS g
            WHERE g.tenant_id = d.tenant_id
              AND g.donation_id = d.id
         )
    FROM public.donations AS d
   WHERE d.tenant_id = v_tenant_id
     AND d.donor_id = p_donor_id
     AND (v_sees_every_giver OR NOT private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous));
END;
$function$;

ALTER FUNCTION public.staff_donor_gifts(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_donor_gifts(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_donor_gifts(uuid) TO authenticated;

CREATE FUNCTION public.staff_pledge_givers(p_donor_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(pledge_id uuid, donor_id uuid, giver_withheld boolean, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid := authz.current_tenant_id();
  v_withheld uuid[] := ARRAY[]::uuid[];
BEGIN
  IF v_tenant_id IS NULL OR authz.staff_read() IS NOT TRUE THEN
    RETURN;
  END IF;

  IF NOT (
    COALESCE(authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]), FALSE)
    OR COALESCE(authz.assignment_is_tenant_admin(), FALSE)
  ) THEN
    v_withheld := ARRAY(SELECT private.pledges_with_anonymous_gift(v_tenant_id, p_donor_id));
  END IF;

  RETURN QUERY
  SELECT p.id,
         CASE WHEN w.id IS NULL THEN p.donor_id END,
         w.id IS NOT NULL,
         p.updated_at
    FROM public.donor_pledges AS p
    LEFT JOIN pg_catalog.unnest(v_withheld) AS w(id) ON w.id = p.id
   WHERE p.tenant_id = v_tenant_id
     AND (p_donor_id IS NULL OR (p.donor_id = p_donor_id AND w.id IS NULL));
END;
$function$;

ALTER FUNCTION public.staff_pledge_givers(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_pledge_givers(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_pledge_givers(uuid) TO authenticated;

CREATE FUNCTION public.staff_donor_activities(p_donor_id uuid, p_limit integer DEFAULT 50)
 RETURNS TABLE(id uuid, type text, title text, description text, amount bigint, date timestamp with time zone, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid := authz.current_tenant_id();
  v_sees_every_giver boolean;
  v_hides_money boolean;
BEGIN
  IF v_tenant_id IS NULL OR authz.staff_read() IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 1000.'
      USING ERRCODE = '22023';
  END IF;

  v_sees_every_giver := COALESCE(
    authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]),
    FALSE
  ) OR COALESCE(authz.assignment_is_tenant_admin(), FALSE);

  v_hides_money := NOT v_sees_every_giver AND (
    EXISTS (
      SELECT 1
        FROM public.donations AS d
       WHERE d.tenant_id = v_tenant_id
         AND d.donor_id = p_donor_id
         AND private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous)
    )
    OR EXISTS (
      SELECT 1
        FROM public.posted_gifts AS g
        JOIN private.posted_gift_revision_state AS r
          ON r.tenant_id = g.tenant_id
         AND r.posted_gift_id = g.id
       WHERE g.tenant_id = v_tenant_id
         AND g.donor_id = p_donor_id
         AND r.is_anonymous
    )
  );

  RETURN QUERY
  SELECT a.id, a.type, a.title, a.description, a.amount, a.date, a.created_at
    FROM public.donor_activities AS a
   WHERE a.tenant_id = v_tenant_id
     AND a.donor_id = p_donor_id
     AND NOT (
       v_hides_money
       AND (
         COALESCE(a.amount, 0) <> 0
         OR a.gift_type IS NOT NULL
         OR a.type ~* '(gift|donation|pledge|payment|recurring)'
       )
     )
   ORDER BY a.date DESC, a.id
   LIMIT p_limit;
END;
$function$;

ALTER FUNCTION public.staff_donor_activities(uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_donor_activities(uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_donor_activities(uuid, integer) TO authenticated;

CREATE FUNCTION public.staff_gift_command_history(p_donation_id uuid)
 RETURNS TABLE(id uuid, action text, source_surface text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid := authz.current_tenant_id();
BEGIN
  IF v_tenant_id IS NULL OR authz.staff_read() IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT log.id, log.action, log.details ->> 'source_surface', log.created_at
    FROM public.audit_logs AS log
   WHERE log.tenant_id = v_tenant_id
     AND log.action IN ('staged_gift_posted', 'staged_gift_donor_relinked', 'receipt_resend_requested')
     AND log.resource_id IN (
       SELECT staged.id::text
         FROM public.staged_gifts AS staged
        WHERE staged.tenant_id = v_tenant_id
          AND staged.donation_id = p_donation_id
       UNION ALL
       SELECT posted.id::text
         FROM public.posted_gifts AS posted
        WHERE posted.tenant_id = v_tenant_id
          AND posted.donation_id = p_donation_id
     );
END;
$function$;

ALTER FUNCTION public.staff_gift_command_history(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_gift_command_history(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_gift_command_history(uuid) TO authenticated;

CREATE FUNCTION public.staff_pledge_gift_history(p_pledge_id uuid)
 RETURNS TABLE(gift_count bigint, last_gift_date date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid := authz.current_tenant_id();
BEGIN
  IF v_tenant_id IS NULL OR authz.staff_read() IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT pg_catalog.count(*), pg_catalog.max(d.gift_date)
    FROM public.donations AS d
   WHERE d.tenant_id = v_tenant_id
     AND d.pledge_id = p_pledge_id;
END;
$function$;

ALTER FUNCTION public.staff_pledge_gift_history(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_pledge_gift_history(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_pledge_gift_history(uuid) TO authenticated;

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

NOTIFY pgrst, 'reload schema';

COMMIT;
