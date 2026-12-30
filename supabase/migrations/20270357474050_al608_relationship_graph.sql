-- AL-608. Read current relationships without persisting giving or directory links.
-- Locks. New functions only, no table rewrites.
-- Recovery. A second run stops at CREATE FUNCTION (42723). Check for commit with
--   SELECT to_regprocedure('private.crm_support_edges(uuid,uuid,integer,text,text,text)') IS NOT NULL;
-- Down: rollback_20270357474050_al608_relationship_graph.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Only follow a record toward its survivor. A predecessor never supplies facts or restrictions.
CREATE FUNCTION private.crm_giving_hidden(p_tenant_id uuid, p_party_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_id uuid := p_party_id;
  v_next uuid;
  v_seen uuid[] := '{}';
BEGIN
  LOOP
    SELECT p.merged_into_party_id INTO v_next
      FROM public.parties p WHERE p.tenant_id = p_tenant_id AND p.id = v_id;
    IF NOT FOUND OR public.donor_is_restricted_party(jsonb_populate_record(
      NULL::public.donors, jsonb_build_object('tenant_id',p_tenant_id,'party_id',v_id)
    )) IS NOT FALSE THEN RETURN TRUE; END IF;
    IF v_next IS NULL THEN RETURN FALSE; END IF;
    v_seen := array_append(v_seen, v_id);
    IF v_next = ANY(v_seen) THEN RETURN TRUE; END IF;
    v_id := v_next;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION private.crm_giving_hidden(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.crm_support_edges(
  p_tenant_id uuid, p_party_id uuid, p_support_take integer DEFAULT NULL,
  p_after_key text DEFAULT NULL, p_plain text DEFAULT NULL, p_pattern text DEFAULT NULL
) RETURNS TABLE (giver_party_id uuid, worker_party_id uuid)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' SET plan_cache_mode = force_generic_plan SET jit = off AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_self uuid;
  v_worker uuid;
  v_funds uuid[];
  v_legacy uuid[];
  v_unnamed boolean;
  v_monthly_unnamed boolean;
  v_named boolean;
  v_giver record;
  v_shown integer := 0;
BEGIN
  IF p_party_id IS NULL OR authz.assignment_holds('contributions.view_detail') IS NOT TRUE THEN RETURN; END IF;
  SELECT d.id INTO v_self FROM public.donors d WHERE d.tenant_id = p_tenant_id AND d.party_id = p_party_id;
  SELECT m.id INTO v_worker FROM public.missionaries m WHERE m.tenant_id = p_tenant_id AND m.party_id = p_party_id;
  IF v_self IS NULL AND v_worker IS NULL THEN RETURN; END IF;

  v_funds := ARRAY(SELECT f.id FROM public.funds f WHERE f.tenant_id = p_tenant_id AND f.missionary_id = v_worker);
  v_unnamed := private.staff_sees_anonymous_giver();
  v_monthly_unnamed := authz.assignment_is('staff', ARRAY['finance']::authz.staff_role[]) IS TRUE
                       OR authz.assignment_holds('contributions.manage_settings') IS TRUE;

  -- The two sorts tie on support. Walk possible givers in edge-key order.
  -- Include both original and corrected targets. Only the ledger decides the final one.
  FOR v_giver IN
    WITH possible AS (
      SELECT v_self AS id WHERE v_self IS NOT NULL
      UNION
      SELECT g.donor_id FROM (
          SELECT l.posted_gift_id FROM public.posted_gift_lines l
           WHERE l.tenant_id = p_tenant_id AND NOT l.is_fee_cover
             AND (l.missionary_id = v_worker OR l.fund_id = ANY(v_funds))
          UNION ALL
          SELECT s.posted_gift_id FROM public.posted_gift_successors s
           WHERE s.tenant_id = p_tenant_id AND s.action = 'fund_correction' AND s.fund_id = ANY(v_funds)
        ) targets CROSS JOIN LATERAL (SELECT x.donor_id FROM public.posted_gifts x WHERE x.tenant_id = p_tenant_id AND x.id = targets.posted_gift_id
          AND x.gift_date BETWEEN v_today - 364 AND v_today OFFSET 0) g
       WHERE v_worker IS NOT NULL
      UNION
      SELECT d.donor_id FROM public.donations d
       WHERE v_worker IS NOT NULL AND d.tenant_id = p_tenant_id AND d.intake_format = 'legacy_header'
         AND d.gift_date BETWEEN v_today - 364 AND v_today
         AND (d.missionary_id = v_worker OR d.fund_id = ANY(v_funds) OR d.id IN (
           SELECT a.donation_id FROM public.contribution_adjustments a
            WHERE a.tenant_id = p_tenant_id AND a.status = 'applied'
              AND EXISTS (SELECT FROM pg_catalog.jsonb_path_query(a.effective_values, '$.** ? (@.type() == "object")') part
                           WHERE lower(part ->> 'missionaryId') = v_worker::text OR lower(part ->> 'fundId') = ANY(v_funds::text[]))
         ))
      UNION
      SELECT g.donor_id FROM public.recurring_lines l
        JOIN public.recurring_groups g ON g.tenant_id = l.tenant_id AND g.id = l.group_id
       WHERE v_worker IS NOT NULL AND l.tenant_id = p_tenant_id AND l.status = 'active' AND NOT l.is_fee_cover
         AND (l.missionary_id = v_worker OR l.fund_id = ANY(v_funds))
    )
    SELECT d.id, a.id AS party_id
      FROM possible x
      JOIN public.donors d ON d.tenant_id = p_tenant_id AND d.id = x.id
      JOIN public.parties a ON a.tenant_id = p_tenant_id AND a.id = d.party_id
      CROSS JOIN LATERAL (SELECT CASE WHEN a.merged_into_party_id IS NULL THEN a.security_level
              WHEN a.id IN (SELECT n.id FROM authz.staff_named_merges(p_tenant_id) n) THEN a.security_level
              ELSE 'restricted' END AS level) scope
     WHERE d.id = v_self OR (
       (p_after_key IS NULL OR ('supports:' || a.id || ':' || p_party_id) COLLATE "C" > p_after_key)
       AND (p_plain IS NULL OR authz.search_matches(authz.staff_party_name(a.display_name,a.public_alias,scope.level),p_plain,p_pattern))
     )
     ORDER BY a.id
  LOOP
    CONTINUE WHEN private.crm_giving_hidden(p_tenant_id,v_giver.party_id);
    v_named := private.donor_chose_anonymity_by_id(p_tenant_id,v_giver.id) IS FALSE;
    -- Filter anonymous gifts before trying to interpret any corrections.
    v_legacy := ARRAY(
      SELECT d.id FROM public.donations d
       WHERE d.tenant_id = p_tenant_id AND d.donor_id = v_giver.id AND d.intake_format = 'legacy_header'
         AND (v_unnamed OR (v_named AND d.is_anonymous IS NOT TRUE))
         AND d.gift_date BETWEEN v_today - 364 AND v_today
         AND NOT EXISTS (SELECT FROM public.posted_gifts g WHERE g.tenant_id = p_tenant_id AND g.donation_id = d.id)
    );

    giver_party_id := v_giver.party_id;
    FOR worker_party_id IN
      WITH monthly AS MATERIALIZED (
        SELECT g.id FROM public.recurring_groups g
         WHERE g.tenant_id = p_tenant_id AND g.donor_id = v_giver.id AND g.commitment_status = 'active' AND NOT g.needs_proof
           AND (v_monthly_unnamed OR (v_named AND NOT g.is_anonymous))
           AND (g.donor_id = v_self OR EXISTS (
             SELECT FROM public.recurring_lines l WHERE l.tenant_id = g.tenant_id AND l.group_id = g.id
               AND l.status = 'active' AND NOT l.is_fee_cover AND (l.missionary_id = v_worker OR l.fund_id = ANY(v_funds))
           ))
      ), healthy AS (
        SELECT g.id FROM monthly g
        CROSS JOIN LATERAL (
          SELECT c.* FROM public.recurring_cohorts c WHERE c.tenant_id = p_tenant_id AND c.group_id = g.id
           ORDER BY c.created_at DESC, c.id DESC LIMIT 1
        ) c
        JOIN public.payment_account_bindings b ON b.tenant_id = c.tenant_id AND b.id = c.binding_id
        CROSS JOIN LATERAL (
          SELECT private.recurring_next_date(e.giving_tz,e.anchor_day,e.final_date) AS due
            FROM public.recurring_schedule_epochs e
           WHERE e.tenant_id = c.tenant_id AND e.cohort_id = c.id ORDER BY e.epoch_num DESC LIMIT 1
        ) schedule
        WHERE c.ctrl_state = 'managed' AND NOT c.livemode AND b.status <> 'disconnected' AND schedule.due IS NOT NULL
          AND (SELECT bool_and(x.sub_id IS NOT NULL) FROM public.recurring_execution_legs x
                WHERE x.tenant_id = c.tenant_id AND x.cohort_id = c.id AND x.is_current)
          AND coalesce(private.recurring_schedule_facts(c.tenant_id,c.id,schedule.due) #>> '{pause,state}', '')
              IN ('', 'failed', 'requested')
      ), posted AS MATERIALIZED (
        -- Match staff_giving_report_snapshot. Untouched lines are positive by
        -- constraint. An entry or successor requires the full revision fold.
        SELECT pg.id, pg.is_anonymous,
          EXISTS (SELECT FROM public.posted_gift_entries e
                   WHERE e.tenant_id = p_tenant_id AND e.posted_gift_id = pg.id)
          OR EXISTS (SELECT FROM public.posted_gift_successors s
                      WHERE s.tenant_id = p_tenant_id AND s.posted_gift_id = pg.id) AS touched
          FROM public.posted_gifts pg
         WHERE pg.tenant_id = p_tenant_id AND pg.donor_id = v_giver.id
           AND pg.gift_date BETWEEN v_today - 364 AND v_today AND (v_unnamed OR v_named)
      ), facts AS (
        SELECT l.missionary_id, l.fund_id FROM private.staff_report_legacy_lines(p_tenant_id, v_legacy) l
         WHERE l.cents > 0 AND (v_unnamed OR (v_named AND NOT private.contribution_is_anonymous(p_tenant_id,l.donation_id,l.is_anonymous)))
        UNION ALL
        SELECT l.missionary_id, l.fund_id FROM posted pg
          JOIN public.posted_gift_lines l ON l.tenant_id = p_tenant_id AND l.posted_gift_id = pg.id
         WHERE NOT pg.touched AND NOT l.is_fee_cover AND (v_unnamed OR pg.is_anonymous IS FALSE)
        UNION ALL
        SELECT l.missionary_id, l.fund_id FROM posted pg
          CROSS JOIN LATERAL (
            SELECT cur.missionary_id, cur.fund_id FROM private.posted_gift_current_lines cur
             WHERE cur.tenant_id = p_tenant_id AND cur.posted_gift_id = pg.id
               AND cur.effective_amount_cents > 0 AND (v_unnamed OR cur.is_anonymous IS FALSE)
             -- Keep the revision fold local to this gift.
             LIMIT ALL
          ) l
         WHERE pg.touched
        UNION ALL
        SELECT l.missionary_id, l.fund_id FROM healthy h
          JOIN public.recurring_lines l ON l.tenant_id = p_tenant_id AND l.group_id = h.id
         WHERE l.status = 'active' AND NOT l.is_fee_cover
      )
      SELECT DISTINCT m.party_id FROM (
        SELECT coalesce(g.missionary_id,f.missionary_id) AS worker_id FROM facts g
          LEFT JOIN public.funds f ON f.tenant_id = p_tenant_id AND f.id = g.fund_id
         WHERE v_giver.id = v_self OR coalesce(g.missionary_id,f.missionary_id) = v_worker
         LIMIT CASE WHEN v_giver.id = v_self THEN NULL ELSE 1 END
      ) targets
        JOIN public.missionaries m ON m.tenant_id = p_tenant_id AND m.id = targets.worker_id
        JOIN public.parties b ON b.tenant_id = m.tenant_id AND b.id = m.party_id
       WHERE v_giver.id IS DISTINCT FROM v_self OR (
         (p_after_key IS NULL OR ('supports:' || p_party_id || ':' || b.id) COLLATE "C" > p_after_key)
         AND (p_plain IS NULL OR authz.search_matches(authz.staff_party_name(b.display_name,b.public_alias,
          CASE WHEN b.merged_into_party_id IS NULL THEN b.security_level
              WHEN b.id IN (SELECT n.id FROM authz.staff_named_merges(p_tenant_id) n) THEN b.security_level
              ELSE 'restricted' END),p_plain,p_pattern))
       )
       ORDER BY m.party_id
    LOOP
      RETURN NEXT;
      v_shown := v_shown + 1;
      IF v_shown >= p_support_take THEN RETURN; END IF;
    END LOOP;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION private.crm_support_edges(uuid,uuid,integer,text,text,text) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.crm_relationship_edges(p_tenant_id uuid, p_party_id uuid, p_support_take integer DEFAULT NULL,
  p_after_key text DEFAULT NULL, p_plain text DEFAULT NULL, p_pattern text DEFAULT NULL)
RETURNS TABLE (tenant_id uuid, edge_key text, from_party_id uuid, to_party_id uuid, type_key text, type_label text,
               relationship_role text, started_at timestamptz, ended_at timestamptz, provenance text, policy_id text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET plan_cache_mode = auto SET jit = off AS $$
  SELECT r.tenant_id, 'stored:' || r.id, r.from_party_id, r.to_party_id, t.key, t.forward_label,
         r.relationship_role, r.started_at, r.ended_at, 'stored', NULL::text
    FROM public.crm_relationships r
    JOIN public.crm_relationship_types t ON t.tenant_id = r.tenant_id AND t.id = r.relationship_type_id
   WHERE r.tenant_id = p_tenant_id AND (p_party_id IS NULL OR p_party_id IN (r.from_party_id,r.to_party_id))
  UNION ALL
  SELECT p_tenant_id, 'supports:' || s.giver_party_id || ':' || s.worker_party_id, s.giver_party_id, s.worker_party_id,
         (private.crm_derived_relationship_kinds())[1], 'Supports', NULL, NULL, NULL, 'derived_supports', 'supports_policy_v1'
    FROM private.crm_support_edges(p_tenant_id,p_party_id,p_support_take,p_after_key,p_plain,p_pattern) s
   WHERE p_party_id IS NOT NULL AND p_support_take IS DISTINCT FROM 0
  UNION ALL
  SELECT h.tenant_id, 'household:' || h.id, h.member_party_id, h.household_id,
         (private.crm_derived_relationship_kinds())[2], 'Belongs to', h.role, h.started_at, NULL, 'derived_household', NULL
    FROM public.household_members h WHERE h.tenant_id = p_tenant_id
     AND h.started_at <= now() AND (h.ended_at IS NULL OR h.ended_at > now())
     AND (p_party_id IS NULL OR p_party_id IN (h.member_party_id,h.household_id))
  UNION ALL
  SELECT c.tenant_id, 'org_contact:' || c.id, c.contact_party_id, c.org_party_id,
         (private.crm_derived_relationship_kinds())[3], 'Contact for', NULL, c.started_at, NULL, 'derived_org_contact', NULL
    FROM public.org_contacts c WHERE c.tenant_id = p_tenant_id
     AND c.started_at <= now() AND (c.ended_at IS NULL OR c.ended_at > now())
     AND (p_party_id IS NULL OR p_party_id IN (c.contact_party_id,c.org_party_id));
$$;
REVOKE ALL ON FUNCTION private.crm_relationship_edges(uuid,uuid,integer,text,text,text) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.crm_relationship_list(
  p_tenant_id uuid, p_party_id uuid DEFAULT NULL, p_term text DEFAULT NULL, p_type_keys text[] DEFAULT NULL,
  p_state text DEFAULT 'current', p_sort text DEFAULT 'startedAt', p_descending boolean DEFAULT false,
  p_after_value text DEFAULT NULL, p_after_key text DEFAULT NULL, p_limit integer DEFAULT 50
) RETURNS TABLE (
  tenant_id uuid, edge_key text, from_party_id uuid, to_party_id uuid, type_key text, type_label text,
  relationship_role text, started_at timestamptz, ended_at timestamptz, provenance text, policy_id text,
  inverse_label text, is_primary boolean, from_name text, from_kind text, from_org_type text,
  to_name text, to_kind text, to_org_type text
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET plan_cache_mode = auto SET jit = off AS $$
DECLARE
  v_plain text;
  v_pattern text;
  v_after timestamptz;
  v_take integer := 0;
  v_support_key text;
  v_support_plain text;
BEGIN
  IF p_tenant_id IS NULL OR authz.current_tenant_id() IS DISTINCT FROM p_tenant_id
     OR authz.staff_read() IS NOT TRUE OR authz.assignment_holds('admin.crm.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'CRM staff access required' USING ERRCODE = '42501';
  END IF;
  IF p_state IS NULL OR p_state NOT IN ('current','ended','all') OR p_sort IS NULL OR p_sort NOT IN ('startedAt','type')
     OR p_descending IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
     OR char_length(p_term) > 100 OR p_after_key = '' OR (p_after_key IS NULL AND p_after_value IS NOT NULL)
     OR (p_after_key IS NOT NULL AND p_sort = 'type' AND p_after_value IS NULL)
     OR (p_type_keys IS NOT NULL AND EXISTS (SELECT FROM unnest(p_type_keys) k WHERE k IS NULL OR k !~ '^[a-z][a-z0-9_]{0,62}$')) THEN
    RAISE EXCEPTION 'Invalid graph options' USING ERRCODE = '22023';
  END IF;
  IF p_party_id IS NOT NULL AND NOT EXISTS
    (SELECT FROM public.parties p WHERE p.tenant_id = p_tenant_id AND p.id = p_party_id) THEN RETURN; END IF;

  IF p_sort = 'startedAt' AND p_after_value IS NOT NULL THEN
    BEGIN
      v_after := p_after_value::timestamptz;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_time_zone_displacement_value THEN
      RAISE EXCEPTION 'Invalid graph cursor' USING ERRCODE = '22023';
    END;
  END IF;
  IF nullif(btrim(p_term),'') IS NOT NULL THEN
    SELECT s.plain, s.pattern INTO v_plain, v_pattern FROM authz.search_term(btrim(p_term)) s;
  END IF;

  -- All support rows have a null start and the same label. A cursor on
  -- another sort value either skips this entire set or starts it at the beginning.
  IF p_party_id IS NOT NULL AND p_state <> 'ended'
     AND (p_type_keys IS NULL OR 'supports' = ANY(p_type_keys))
     AND (p_after_key IS NULL OR p_sort <> 'type' OR p_after_value = 'Supports'
       OR CASE WHEN p_descending THEN p_after_value COLLATE "C" > 'Supports' ELSE p_after_value COLLATE "C" < 'Supports' END) THEN
    v_take := p_limit + 1;
    IF (p_sort = 'startedAt' AND v_after IS NULL) OR (p_sort = 'type' AND p_after_value = 'Supports') THEN
      v_support_key := p_after_key;
    END IF;
    IF v_plain IS NOT NULL AND NOT EXISTS (
      SELECT FROM public.parties p WHERE p.tenant_id = p_tenant_id AND p.id = p_party_id
       AND authz.search_matches(authz.staff_party_name(p.display_name,p.public_alias,
          CASE WHEN p.merged_into_party_id IS NULL THEN p.security_level
              WHEN p.id IN (SELECT n.id FROM authz.staff_named_merges(p_tenant_id) n) THEN p.security_level
              ELSE 'restricted' END),v_plain,v_pattern)
    ) THEN v_support_plain := v_plain; END IF;
  END IF;

  RETURN QUERY
  WITH visible AS (
    SELECT e.*,
      CASE e.provenance WHEN 'stored' THEN t.inverse_label WHEN 'derived_household' THEN 'Has member'
           WHEN 'derived_org_contact' THEN 'Has contact' ELSE 'Supported by' END AS inverse_label,
      coalesce(r.is_primary,false) AS is_primary,
      authz.staff_party_name(a.display_name,a.public_alias,scope.from_level) AS from_name,
      a.party_kind AS from_kind, ao.org_type AS from_org_type,
      authz.staff_party_name(b.display_name,b.public_alias,scope.to_level) AS to_name,
      b.party_kind AS to_kind, bo.org_type AS to_org_type
    FROM private.crm_relationship_edges(p_tenant_id,p_party_id,v_take,v_support_key,v_support_plain,v_pattern) e
    JOIN public.parties a ON a.tenant_id = e.tenant_id AND a.id = e.from_party_id
    JOIN public.parties b ON b.tenant_id = e.tenant_id AND b.id = e.to_party_id
    CROSS JOIN LATERAL (
      SELECT CASE WHEN a.merged_into_party_id IS NULL THEN a.security_level
              WHEN a.id IN (SELECT n.id FROM authz.staff_named_merges(p_tenant_id) n) THEN a.security_level
              ELSE 'restricted' END AS from_level,
             CASE WHEN b.merged_into_party_id IS NULL THEN b.security_level
              WHEN b.id IN (SELECT n.id FROM authz.staff_named_merges(p_tenant_id) n) THEN b.security_level
              ELSE 'restricted' END AS to_level
    ) scope
    LEFT JOIN public.org_profiles ao ON ao.tenant_id = a.tenant_id AND ao.id = a.id
    LEFT JOIN public.org_profiles bo ON bo.tenant_id = b.tenant_id AND bo.id = b.id
    LEFT JOIN public.crm_relationships r ON r.tenant_id = e.tenant_id
      AND r.id = CASE WHEN e.provenance = 'stored' THEN substr(e.edge_key,8)::uuid END
    LEFT JOIN public.crm_relationship_types t ON t.tenant_id = r.tenant_id AND t.id = r.relationship_type_id
    WHERE e.tenant_id = p_tenant_id AND (p_type_keys IS NULL OR e.type_key = ANY(p_type_keys))
      -- A relative's name can identify a protected person even beside an alias.
      AND (e.type_key NOT IN ('family','household_member') OR
           (scope.from_level IN ('standard','sensitive') AND scope.to_level IN ('standard','sensitive')))
      AND (p_state = 'all' OR (p_state = 'current' AND (e.started_at IS NULL OR e.started_at <= now())
        AND (e.ended_at IS NULL OR e.ended_at > now())) OR (p_state = 'ended' AND e.ended_at <= now()))
  )
  SELECT v.* FROM visible v
   WHERE (v_plain IS NULL OR authz.search_matches(v.from_name,v_plain,v_pattern)
          OR authz.search_matches(v.to_name,v_plain,v_pattern))
     AND (p_after_key IS NULL OR CASE WHEN p_sort = 'type' THEN
          (v.type_label COLLATE "C" = p_after_value AND v.edge_key COLLATE "C" > p_after_key)
          OR CASE WHEN p_descending THEN v.type_label COLLATE "C" < p_after_value ELSE v.type_label COLLATE "C" > p_after_value END
        ELSE
          (v.started_at IS NOT DISTINCT FROM v_after AND v.edge_key COLLATE "C" > p_after_key)
          OR (v_after IS NOT NULL AND (v.started_at IS NULL OR
            CASE WHEN p_descending THEN v.started_at < v_after ELSE v.started_at > v_after END))
        END)
   ORDER BY CASE WHEN p_sort = 'type' AND p_descending THEN v.type_label END COLLATE "C" DESC,
            CASE WHEN p_sort = 'type' AND NOT p_descending THEN v.type_label END COLLATE "C",
            CASE WHEN p_sort = 'startedAt' AND p_descending THEN v.started_at END DESC NULLS LAST,
            CASE WHEN p_sort = 'startedAt' AND NOT p_descending THEN v.started_at END ASC NULLS LAST,
            v.edge_key COLLATE "C"
   LIMIT p_limit + 1;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_relationship_list(uuid,uuid,text,text[],text,text,boolean,text,text,integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_relationship_list(uuid,uuid,text,text[],text,text,boolean,text,text,integer) TO authenticated;
COMMIT;
