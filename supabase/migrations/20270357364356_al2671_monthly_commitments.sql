-- LOCK-REVIEWED: issue=AL-2671 Functions only. The bodies read the recurring tables and public.donations when they are called; this file reads and locks no table.
-- AL-2671 (foundation review, final check A-8 and A-3).
--
--   * public.staff_monthly_gifts(), new: the organization's monthly gifts that
--     began, for the CRM relationships page. The giver is given by the rule of
--     tenant_guard.staff_recurring_commitments and
--     public.staff_crm_person_record. The three change together.
--   * public.crm_relationships_page, changed in place: lists those gifts beside
--     the old pledges and counts them in "Monthly commitments". Active means
--     what it means on the donor record: active, past_due and stop_pending, so
--     a paused gift counts and a cancelled one does not. The report gets the
--     key monthlyGiftCount.
--   * public.staff_crm_person_record, changed in place: an older gift to a
--     worker is no longer added to the money without a fund.
--
-- The two changed functions keep their signature, owner, grants, security,
-- volatility and search path. They are changed from the definition in force,
-- and the file stops if that is not the one expected. The running release does
-- not call the new function and ignores the new key.
--
-- Locks: catalog only. No row is read or written.
--
-- Recovery. This file runs in one transaction. A second run stops at CREATE
-- FUNCTION (42723) and changes nothing. It has committed when this read-only
-- check is true:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.staff_monthly_gifts()') IS NOT NULL AS committed;
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2671-monthly-commitments.md.
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.staff_monthly_gifts()
RETURNS TABLE (
  group_id uuid,
  donor_id uuid,
  needs_proof boolean,
  commitment_status text,
  monthly_cents bigint,
  currency text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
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
     WHERE private.donor_is_restricted_by_id(v_tenant_id, asked.donor_id) IS FALSE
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

ALTER FUNCTION public.staff_monthly_gifts() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_monthly_gifts()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_monthly_gifts() TO authenticated;

COMMENT ON FUNCTION public.staff_monthly_gifts() IS
  'AL-2671: the organization''s monthly gifts that began, with the giver only where tenant_guard.staff_recurring_commitments shows this caller the giver.';

DO $patch$
DECLARE
  target CONSTANT regprocedure :=
    'public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)'::regprocedure;
  edits CONSTANT text[] := ARRAY[
    $old$           p.start_date
      FROM public.donor_pledges AS p
      LEFT JOIN public.staff_pledge_givers() AS g ON g.pledge_id = p.id
     WHERE p.tenant_id = p_tenant_id
$old$,
    $new$           p.start_date,
           'pledge' AS noun, 'Anonymous' AS unnamed
      FROM public.donor_pledges AS p
      LEFT JOIN public.staff_pledge_givers() AS g ON g.pledge_id = p.id
     WHERE p.tenant_id = p_tenant_id
    UNION ALL
    SELECT m.group_id, m.donor_id, m.donor_id IS NULL, m.monthly_cents,
           'monthly', m.currency, m.commitment_status, m.created_at, NULL::DATE,
           'monthly gift', CASE WHEN m.needs_proof THEN 'Unverified donor' ELSE 'Anonymous' END
      FROM public.staff_monthly_gifts() AS m
     WHERE p_tenant_id = authz.current_tenant_id()
$new$,
    $old$CASE WHEN p.giver_withheld THEN 'Anonymous pledge' ELSE COALESCE(d.display_name || ' pledge', 'Pledge') END, COALESCE(p.frequency, 'pledge')$old$,
    $new$CASE WHEN p.giver_withheld THEN p.unnamed || ' ' || p.noun ELSE COALESCE(d.display_name || ' ' || p.noun, pg_catalog.upper(pg_catalog.left(p.noun, 1)) || pg_catalog.substr(p.noun, 2)) END, COALESCE(p.frequency, 'pledge')$new$,
    $old$CASE WHEN p.giver_withheld THEN 'Anonymous' ELSE d.display_name END, p.frequency$old$,
    $new$CASE WHEN p.giver_withheld THEN p.unnamed ELSE d.display_name END, p.frequency$new$,
    $old$    SELECT pg_catalog.upper(r.currency) AS currency, r.amount, f.per_year
      FROM relationship_rows AS r
$old$,
    $new$    SELECT pg_catalog.upper(r.currency) AS currency, COALESCE(r.amount, 0) AS amount, f.per_year,
           r.noun = 'monthly gift' AS monthly_gift
      FROM pledge_rows AS r
$new$,
    $old$     WHERE r.domain = 'pledges'
       AND $old$,
    $new$     WHERE (r.noun = 'monthly gift' AND r.status IN ('past_due', 'stop_pending'))
        OR $new$,
    $old$        'pledgeCount', (SELECT pg_catalog.count(*) FROM active_pledges),
$old$,
    $new$        'pledgeCount', (SELECT pg_catalog.count(*) FROM active_pledges),
        'monthlyGiftCount', (SELECT pg_catalog.count(*) FROM active_pledges AS a WHERE a.monthly_gift),
$new$
  ];
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  FOR i IN 1..pg_catalog.array_length(edits, 1) BY 2 LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, edits[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    definition := pg_catalog.replace(definition, edits[i], edits[i + 1]);
  END LOOP;
  EXECUTE definition;
END
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.staff_crm_person_record(uuid,integer)'::regprocedure;
  before CONSTANT text := $old$l.fund_id, l.missionary_id, l.cents, TRUE, TRUE
$old$;
  after CONSTANT text := $new$l.fund_id, l.missionary_id, l.cents,
           l.fund_id IS NOT NULL OR l.missionary_id IS NULL, l.missionary_id IS NOT NULL
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

NOTIFY pgrst, 'reload schema';

COMMIT;
