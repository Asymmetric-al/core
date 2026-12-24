-- AL-2671 (foundation review FR-52 and FR-135): reads the staff record of one
-- person, with their giving, in one statement.
--
-- public.staff_crm_person_record (new, SECURITY DEFINER, owner postgres, empty
-- search_path, EXECUTE for authenticated only) answers with one JSON document:
-- the person, the newest p_limit gifts with what each row shows, money by
-- currency, fund and worker, the date of the last gift, and how many regular
-- commitments the person has. SQL NULL means the caller's organization has no
-- such person. The organization and what the caller may see come from the
-- request's assignment, never from an argument.
--
-- It must stay STABLE. PostgreSQL runs every query inside a STABLE function on
-- the snapshot of the statement that called it, so the list and every figure
-- belong to one moment of the ledger. A VOLATILE function would take a new
-- snapshot for each query inside it.
--
-- What it reads:
--   - every posted gift of the person, whatever its origin. A gift nobody has
--     corrected or refunded comes from its own lines, any other one from
--     private.posted_gift_current_lines, which gives the same figures for the
--     first kind and costs more to read. The fund for covered fees is left out;
--   - every gift that is not posted. A settled legacy gift also counts as money
--     given, through private.staff_report_legacy_lines;
--   - a gift the caller may not connect to this person is left out before the
--     list is cut to p_limit, so no figure, date, id or flag reflects it;
--   - pledges through public.staff_pledge_givers, and monthly commitments under
--     the rule of tenant_guard.staff_recurring_commitments: the counts are of
--     the commitments that list shows this caller under this person;
--   - disputes for finance and tenant administrators only, as the policy of
--     public.gift_disputes has it, and the kept Twenty id only with
--     contributions.use_provider_actions. No payment reference is returned.
--
-- join_collapse_limit = 12 also holds in the functions it calls.
-- public.line_based_gift_lines joins more relations than the default of 8 lets
-- the planner reorder, and would read every gift line of the organization to
-- answer for the listed gifts. jit is off because compiling took longer than it
-- saved on a person with thousands of gifts.
--
-- Money is per currency and never added across two of them. A currency that is
-- not in public.currency_metadata is answered as null.
--
-- Expand only: one new function. No table, index, policy, existing function or
-- existing grant changes.
--
-- Locks: creating a function locks no table. lock_timeout = '5s' stops rather
-- than queue behind traffic.
--
-- Recovery.
--   Where a second run fails: CREATE FUNCTION public.staff_crm_person_record
--   (42723, function already exists with same argument types).
--   Read-only check, true only once this file has committed:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.staff_crm_person_record(uuid,integer)') IS NOT NULL
--     AS committed;
-- Check ends
--   Version: 20270357337000.
--
-- Down: rollback_20270357337000_al2671_staff_crm_person_record.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.staff_crm_person_record(p_donor_id uuid, p_limit integer DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET join_collapse_limit = 12
SET jit = off
AS $function$
DECLARE
  v_tenant uuid;
  v_person public.donors;
  v_finance boolean;
  v_sees_givers boolean;
  v_sees_commitments boolean;
  v_sees_unnamed_commitments boolean;
  v_giving jsonb;
  v_donations uuid[];
  v_rows jsonb;
  v_commitments jsonb;
  v_funds jsonb;
  v_workers jsonb;
BEGIN
  SELECT s.out_tenant_id INTO v_tenant FROM private.require_caller_staff_scope() AS s;

  IF authz.assignment_holds('admin.crm.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Forbidden: requires admin.crm.manage'
      USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 100.'
      USING ERRCODE = '22023';
  END IF;

  SELECT d.*
    INTO v_person
    FROM public.donors AS d
   WHERE d.tenant_id = v_tenant
     AND d.id = p_donor_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_finance := authz.assignment_is('staff', ARRAY['finance']::authz.staff_role[]) IS TRUE;
  v_sees_givers := private.staff_sees_anonymous_giver();

  WITH heads AS MATERIALIZED (
    SELECT g.id, g.donation_id, g.gift_date AS day, g.posted_at AS seq, g.currency, g.is_anonymous,
           g.recorded_outside_asym,
           g.amount - COALESCE(g.fee_cover_amount_cents, 0) AS posted_cents,
           EXISTS (
             SELECT 1
               FROM public.posted_gift_entries AS e
              WHERE e.tenant_id = v_tenant
                AND e.posted_gift_id = g.id
             OFFSET 0
           ) OR EXISTS (
             SELECT 1
               FROM public.posted_gift_successors AS s
              WHERE s.tenant_id = v_tenant
                AND s.posted_gift_id = g.id
             OFFSET 0
           ) AS touched
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = v_tenant
       AND g.donor_id = p_donor_id
  ),
  posted_lines AS MATERIALIZED (
    SELECT h.id, l.line_number, l.fund_id,
           COALESCE(l.missionary_id, f.missionary_id) AS missionary_id, l.amount AS cents
      FROM heads AS h
      CROSS JOIN LATERAL (
        SELECT line.line_number, line.fund_id, line.missionary_id, line.amount
          FROM public.posted_gift_lines AS line
         WHERE line.tenant_id = v_tenant
           AND line.posted_gift_id = h.id
           AND NOT line.is_fee_cover
        OFFSET 0
      ) AS l
      LEFT JOIN public.funds AS f
        ON f.tenant_id = v_tenant
       AND f.id = l.fund_id
     WHERE NOT h.touched
       AND (v_sees_givers OR h.is_anonymous IS FALSE)
    UNION ALL
    SELECT h.id, v.line_number, v.fund_id, v.missionary_id, GREATEST(0, v.effective_amount_cents)
      FROM heads AS h
      CROSS JOIN LATERAL (
        SELECT cur.line_number, cur.fund_id, cur.missionary_id, cur.effective_amount_cents, cur.is_anonymous
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = v_tenant
           AND cur.posted_gift_id = h.id
        OFFSET 0
      ) AS v
     WHERE h.touched
       AND (v_sees_givers OR v.is_anonymous IS FALSE)
  ),
  posted AS MATERIALIZED (
    SELECT h.*, s.cents
      FROM heads AS h
      JOIN (
        SELECT l.id, pg_catalog.sum(l.cents)::bigint AS cents
          FROM posted_lines AS l
         GROUP BY l.id
      ) AS s ON s.id = h.id
  ),
  -- Until a gift is posted, its own flag is what private.contribution_is_anonymous answers.
  intake AS MATERIALIZED (
    SELECT d.id, d.gift_date AS day, d.created_at AS seq, d.intake_format
      FROM public.donations AS d
     WHERE d.tenant_id = v_tenant
       AND d.donor_id = p_donor_id
       AND (v_sees_givers OR d.is_anonymous IS NOT TRUE)
       AND NOT EXISTS (
         SELECT 1
           FROM public.posted_gifts AS linked
          WHERE linked.tenant_id = v_tenant
            AND linked.donation_id = d.id
         OFFSET 0
       )
  ),
  legacy_lines AS MATERIALIZED (
    SELECT g.donation_id AS id, g.currency, g.fund_id, g.missionary_id, g.cents
      FROM private.staff_report_legacy_lines(
             v_tenant,
             ARRAY(SELECT i.id FROM intake AS i WHERE i.intake_format <> 'line_based')
           ) AS g
     WHERE g.cents > 0
  ),
  candidates AS MATERIALIZED (
    SELECT TRUE AS posted, p.id, p.day, p.seq FROM posted AS p
    UNION ALL
    SELECT FALSE, i.id, i.day, i.seq FROM intake AS i
  ),
  picked AS MATERIALIZED (
    SELECT c.posted, c.id,
           pg_catalog.row_number() OVER (ORDER BY c.day DESC, c.seq DESC NULLS LAST, c.id DESC) AS place
      FROM candidates AS c
     ORDER BY c.day DESC, c.seq DESC NULLS LAST, c.id DESC
     LIMIT p_limit
  ),
  money AS MATERIALIZED (
    SELECT TRUE AS posted, l.id, p.day, p.currency, l.fund_id, l.missionary_id, l.cents,
           l.fund_id IS NOT NULL OR l.missionary_id IS NULL AS for_fund,
           l.missionary_id IS NOT NULL AS for_worker
      FROM posted_lines AS l
      JOIN posted AS p ON p.id = l.id
     WHERE l.cents > 0
    UNION ALL
    SELECT FALSE, l.id, i.day, m.code, l.fund_id, l.missionary_id, l.cents, TRUE, TRUE
      FROM legacy_lines AS l
      JOIN intake AS i ON i.id = l.id
      LEFT JOIN public.currency_metadata AS m
        ON m.code = pg_catalog.lower(pg_catalog.btrim(l.currency))
  ),
  listed AS MATERIALIZED (
    SELECT k.place, k.id, p.donation_id AS posted_donation_id,
           CASE WHEN k.posted THEN p.donation_id ELSE k.id END AS donation_id,
           p.day, p.seq, p.currency, p.posted_cents, p.cents, p.recorded_outside_asym
      FROM picked AS k
      LEFT JOIN posted AS p ON k.posted AND p.id = k.id
  )
  SELECT ARRAY(SELECT l.donation_id FROM listed AS l WHERE l.donation_id IS NOT NULL ORDER BY l.place),
         pg_catalog.jsonb_build_object(
           'gifts_truncated', (SELECT pg_catalog.count(*) > p_limit FROM candidates),
           'last_gift_on', (SELECT pg_catalog.max(m.day) FROM money AS m),
           'gifts', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      CASE WHEN l.donation_id IS NOT NULL THEN
                        pg_catalog.jsonb_build_object(
                          'donation_id', l.donation_id,
                          'is_posted', l.posted_donation_id IS NOT NULL
                        )
                      ELSE
                        pg_catalog.jsonb_build_object(
                          'donation_id', NULL,
                          'id', l.id,
                          'gift_date', l.day,
                          'posted_at', l.seq,
                          'currency', l.currency,
                          'posted_cents', l.posted_cents,
                          'current_cents', l.cents,
                          'recorded_outside_asym', l.recorded_outside_asym,
                          'lines', (
                            SELECT pg_catalog.jsonb_agg(
                                     pg_catalog.jsonb_build_object(
                                       'fund_id', x.fund_id,
                                       'missionary_id', x.missionary_id,
                                       'cents', x.cents
                                     )
                                     ORDER BY x.fund_id NULLS LAST, x.missionary_id NULLS LAST, x.line_number
                                   )
                              FROM posted_lines AS x
                             WHERE x.id = l.id
                          )
                        )
                      END
                      ORDER BY l.place
                    )
               FROM listed AS l
           ), '[]'::jsonb),
           'by_currency', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'currency', t.currency,
                        'lifetime_cents', t.lifetime_cents,
                        'unlisted_cents', t.unlisted_cents
                      )
                      ORDER BY t.currency
                    )
               FROM (
                 SELECT m.currency, pg_catalog.sum(m.cents)::bigint AS lifetime_cents,
                        COALESCE(pg_catalog.sum(m.cents) FILTER (WHERE k.id IS NULL), 0)::bigint
                          AS unlisted_cents
                   FROM money AS m
                   LEFT JOIN picked AS k ON k.posted = m.posted AND k.id = m.id
                  GROUP BY m.currency
               ) AS t
           ), '[]'::jsonb),
           'by_fund', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'fund_id', t.fund_id, 'currency', t.currency, 'cents', t.cents
                      )
                      ORDER BY t.last_day DESC, t.fund_id, t.currency
                    )
               FROM (
                 SELECT m.fund_id, m.currency, pg_catalog.sum(m.cents)::bigint AS cents,
                        pg_catalog.max(m.day) AS last_day
                   FROM money AS m
                  WHERE m.for_fund
                  GROUP BY m.fund_id, m.currency
               ) AS t
           ), '[]'::jsonb),
           'by_worker', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'missionary_id', t.missionary_id, 'currency', t.currency, 'cents', t.cents
                      )
                      ORDER BY t.last_day DESC, t.missionary_id, t.currency
                    )
               FROM (
                 SELECT m.missionary_id, m.currency, pg_catalog.sum(m.cents)::bigint AS cents,
                        pg_catalog.max(m.day) AS last_day
                   FROM money AS m
                  WHERE m.for_worker
                  GROUP BY m.missionary_id, m.currency
               ) AS t
           ), '[]'::jsonb)
         )
    INTO v_donations, v_giving;

  WITH donation AS MATERIALIZED (
    SELECT g.* FROM public.staff_donor_intake_gifts(p_donation_ids => v_donations) AS g
  ),
  staged AS MATERIALIZED (
    SELECT s.id, s.donation_id, s.fund_id, s.missionary_id, s.status, s.receipt_status,
           s.crm_post_status, s.twenty_record_id, s.gift_date, s.paid_at
      FROM public.staged_gifts AS s
     WHERE s.tenant_id = v_tenant
       AND s.donation_id = ANY (v_donations)
  )
  SELECT pg_catalog.jsonb_build_object(
           'donations', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', d.id,
                        'donor_id', d.donor_id,
                        'missionary_id', d.missionary_id,
                        'fund_id', d.fund_id,
                        'amount', d.amount,
                        'currency', d.currency,
                        'status', d.status,
                        'intake_format', d.intake_format,
                        'is_recurring', d.is_recurring,
                        'recurring_interval', d.recurring_interval,
                        'pledge_id', d.pledge_id,
                        'gift_date', d.gift_date,
                        'refund_amount', d.refund_amount,
                        'refunded_at', d.refunded_at,
                        'created_at', d.created_at,
                        'updated_at', d.updated_at,
                        'has_provider_charge', d.has_provider_charge
                      )
                      ORDER BY d.id
                    )
               FROM donation AS d
           ), '[]'::jsonb),
           'staged_gifts', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', s.id,
                        'donation_id', s.donation_id,
                        'fund_id', s.fund_id,
                        'missionary_id', s.missionary_id,
                        'status', s.status,
                        'receipt_status', s.receipt_status,
                        'crm_post_status', s.crm_post_status,
                        'twenty_record_id',
                          CASE WHEN authz.assignment_holds('contributions.use_provider_actions') IS TRUE
                               THEN s.twenty_record_id END,
                        'gift_date', s.gift_date,
                        'paid_at', s.paid_at
                      )
                      ORDER BY s.id
                    )
               FROM staged AS s
           ), '[]'::jsonb),
           'allocations', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', a.id,
                        'staged_gift_id', a.staged_gift_id,
                        'amount', a.amount,
                        'fund_id', a.fund_id,
                        'missionary_id', a.missionary_id,
                        'memo', a.memo,
                        'is_fee_cover', a.is_fee_cover
                      )
                      ORDER BY a.created_at, a.line_number, a.id
                    )
               FROM public.staged_gift_allocations AS a
              WHERE a.tenant_id = v_tenant
                AND a.staged_gift_id IN (SELECT s.id FROM staged AS s)
           ), '[]'::jsonb),
           'corrections', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object('donation_id', c.donation_id, 'status', c.status)
                      ORDER BY c.created_at, c.id
                    )
               FROM public.contribution_corrections AS c
              WHERE c.tenant_id = v_tenant
                AND c.donation_id = ANY (v_donations)
           ), '[]'::jsonb),
           'correction_requests', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object('donation_id', r.donation_id, 'status', r.status)
                      ORDER BY r.created_at, r.id
                    )
               FROM public.contribution_correction_requests AS r
              WHERE r.tenant_id = v_tenant
                AND r.donation_id = ANY (v_donations)
                AND r.posted_gift_id IS NULL
                AND r.status = 'pending'
           ), '[]'::jsonb),
           'adjustments', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', a.id,
                        'donation_id', a.donation_id,
                        'status', a.status,
                        'effective_values', a.effective_values,
                        'created_at', a.created_at
                      )
                      ORDER BY a.created_at, a.id
                    )
               FROM public.contribution_adjustments AS a
              WHERE a.tenant_id = v_tenant
                AND a.donation_id = ANY (v_donations)
           ), '[]'::jsonb),
           'posted_rows', COALESCE((
             SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) ORDER BY r.donation_id)
               FROM public.staff_posted_contribution_rows(v_tenant, v_donations) AS r
           ), '[]'::jsonb),
           'disputes', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'donation_id', x.donation_id,
                        'status', x.status,
                        'amount_cents', x.amount_cents,
                        'reserved_cents', x.reserved_cents,
                        'currency', x.currency
                      )
                      ORDER BY x.donation_id, x.id
                    )
               FROM public.gift_disputes AS x
              WHERE (v_finance OR authz.assignment_is_tenant_admin())
                AND x.tenant_id = v_tenant
                AND x.donation_id = ANY (v_donations)
                AND x.status IN ('open', 'lost')
           ), '[]'::jsonb)
         )
    INTO v_rows;

  -- The rule of tenant_guard.staff_recurring_commitments for showing a
  -- commitment under its giver. The two change together.
  v_sees_unnamed_commitments := v_finance
    OR authz.assignment_holds('contributions.manage_settings') IS TRUE;
  v_sees_commitments := authz.assignment_holds('contributions.view_detail') IS TRUE
    AND private.donor_is_restricted_by_id(v_tenant, p_donor_id) IS FALSE
    AND (v_sees_unnamed_commitments
         OR private.donor_chose_anonymity_by_id(v_tenant, p_donor_id) IS FALSE);

  SELECT pg_catalog.jsonb_build_object(
           'active', pg_catalog.count(*) FILTER (WHERE c.active),
           'at_risk', pg_catalog.count(*) FILTER (WHERE c.at_risk),
           'lapsed', pg_catalog.count(*) FILTER (WHERE c.lapsed)
         )
    INTO v_commitments
    FROM (
      SELECT p.status = 'active' AS active,
             p.status = 'active'
               AND pg_catalog.timezone('UTC', p.next_payment_date::timestamp) < pg_catalog.now() AS at_risk,
             p.status IN ('lapsed', 'cancelled') AS lapsed
        FROM public.staff_pledge_givers(p_donor_id) AS s
        JOIN public.donor_pledges AS p
          ON p.tenant_id = v_tenant
         AND p.id = s.pledge_id
      UNION ALL
      SELECT g.commitment_status IN ('active', 'past_due', 'stop_pending'),
             g.commitment_status = 'past_due',
             g.commitment_status = 'cancelled'
        FROM public.recurring_groups AS g
       WHERE v_sees_commitments
         AND g.tenant_id = v_tenant
         AND g.donor_id = p_donor_id
         AND NOT g.needs_proof
         AND (v_sees_unnamed_commitments OR NOT g.is_anonymous)
    ) AS c;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', f.id,
             'name', f.name,
             'missionary_id', f.missionary_id,
             'goal_amount', f.goal_amount,
             'start_date', f.start_date,
             'end_date', f.end_date,
             'system_purpose', f.system_purpose,
             'fund_kind', f.fund_kind,
             'restriction_class', f.restriction_class
           )
           ORDER BY f.id
         ), '[]'::jsonb)
    INTO v_funds
    FROM public.funds AS f
   WHERE f.tenant_id = v_tenant
     AND f.system_purpose IS NULL
     AND f.id = ANY (ARRAY(
       SELECT CASE WHEN pg_catalog.pg_input_is_valid(named.id, 'uuid') THEN named.id::uuid END
         FROM (
           SELECT found.value #>> '{}'
             FROM pg_catalog.jsonb_path_query(v_giving || v_rows, 'strict $.**.fund_id') AS found(value)
           UNION
           SELECT found.value #>> '{}'
             FROM pg_catalog.jsonb_path_query(v_giving || v_rows, 'strict $.**.fundId') AS found(value)
         ) AS named(id)
     ));

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', m.id,
             'name', CASE
               WHEN p.security_level IN ('standard', 'sensitive')
                 THEN COALESCE(NULLIF(pg_catalog.btrim(p.display_name), ''), 'Name not set')
               ELSE COALESCE(NULLIF(pg_catalog.btrim(p.public_alias), ''), 'Name withheld')
             END
           )
           ORDER BY m.id
         ), '[]'::jsonb)
    INTO v_workers
    FROM public.missionaries AS m
    LEFT JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
   WHERE m.tenant_id = v_tenant
     AND m.id = ANY (ARRAY(
       SELECT CASE WHEN pg_catalog.pg_input_is_valid(named.id, 'uuid') THEN named.id::uuid END
         FROM (
           SELECT v_person.ministry_assignment_id::text
           UNION
           SELECT fund.value ->> 'missionary_id'
             FROM pg_catalog.jsonb_array_elements(v_funds) AS fund(value)
           UNION
           SELECT found.value #>> '{}'
             FROM pg_catalog.jsonb_path_query(v_giving || v_rows, 'strict $.**.missionary_id') AS found(value)
           UNION
           SELECT found.value #>> '{}'
             FROM pg_catalog.jsonb_path_query(v_giving || v_rows, 'strict $.**.missionaryId') AS found(value)
         ) AS named(id)
     ));

  RETURN v_giving || v_rows || pg_catalog.jsonb_build_object(
    'donor', pg_catalog.jsonb_build_object(
      'id', v_person.id,
      'profile_id', (
        SELECT CASE WHEN pg_catalog.count(*) = 1
                    THEN (pg_catalog.array_agg(a.user_id))[1] END
          FROM public.account_links AS a
         WHERE a.tenant_id = v_tenant
           AND a.party_id = v_person.party_id
      ),
      'ministry_assignment_id', v_person.ministry_assignment_id,
      'name', v_person.name,
      'email', v_person.email,
      'phone', v_person.phone,
      'avatar_url', v_person.avatar_url,
      'location', v_person.location,
      'organization', v_person.organization,
      'title', v_person.title,
      'type', v_person.type,
      'status', v_person.status,
      'tags', v_person.tags,
      'notes', v_person.notes,
      'created_at', v_person.created_at,
      'updated_at', v_person.updated_at
    ),
    'commitments', v_commitments,
    'funds', v_funds,
    'workers', v_workers,
    'approval_policy', (
      SELECT pg_catalog.jsonb_build_object(
               'ownership_mode', c.ownership_mode,
               'suppressed_gates', c.suppressed_gates,
               'stronger_approval_categories', c.stronger_approval_categories
             )
        FROM public.contribution_approval_policies AS c
       WHERE c.tenant_id = v_tenant
    )
  );
END;
$function$;

ALTER FUNCTION public.staff_crm_person_record(uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_crm_person_record(uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_crm_person_record(uuid, integer) TO authenticated;

COMMENT ON FUNCTION public.staff_crm_person_record(uuid, integer) IS
  'One person''s staff record from one snapshot: who they are, their newest gifts, money by currency, fund and worker, the last gift, and their regular commitments as this caller may see them. NULL when the caller''s organization has no such person.';

NOTIFY pgrst, 'reload schema';
COMMIT;
