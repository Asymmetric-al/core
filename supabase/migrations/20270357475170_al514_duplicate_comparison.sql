-- AL-514. Read-only side-by-side comparison of open duplicate donor pairs.
-- One private function owns pair visibility for both readers and the
-- authenticated-only RESTRICTIVE policy on public.donor_merge_candidates.
-- Locks. public.donor_merge_candidates is a small child table; the new partial
-- index covers the open keyset order without rewriting existing rows.
-- Recovery. A second run stops at CREATE FUNCTION private.crm_person_state_for_party
-- (42723). This file committed if true:
--   SELECT pg_catalog.to_regprocedure('public.crm_duplicate_pair(uuid,uuid)') IS NOT NULL
--      AND EXISTS (
--        SELECT 1 FROM pg_catalog.pg_policy
--         WHERE polrelid = 'public.donor_merge_candidates'::regclass
--           AND polname = 'crm_duplicate_pairs_visible_only'
--      );
-- Down: rollback_20270357475170_al514_duplicate_comparison.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Both callers check the tenant before reading this state. Keep the search
-- command's entry guard while letting the staff readers stay read-only.
CREATE FUNCTION private.crm_person_state_for_party(p_tenant_id uuid, p_party_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN EXISTS (
             SELECT FROM public.donor_merge_redirects AS m
              WHERE m.tenant_id = p_tenant_id AND m.merged_donor_id = d.id
           ) THEN 'merged'
           WHEN p.import_archived_at IS NOT NULL OR d.status = 'archived' THEN 'archived'
           ELSE 'present'
         END
    FROM public.parties AS p
    LEFT JOIN public.donors AS d ON d.tenant_id = p.tenant_id AND d.party_id = p.id
   WHERE p.tenant_id = p_tenant_id
     AND p.id = p_party_id;
$$;
REVOKE ALL ON FUNCTION private.crm_person_state_for_party(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION private.crm_person_state(p_tenant_id uuid, p_party_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'crm_person_state: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  RETURN private.crm_person_state_for_party(p_tenant_id, p_party_id);
END;
$$;

-- A pair is visible only when it is open, the caller can read both original and
-- both surviving donors, none of them is protected, and the survivors are distinct
-- and still in use by the duplicate search.
CREATE FUNCTION private.crm_visible_duplicate_pair(
  p_tenant_id uuid,
  p_status text,
  p_existing_donor_id uuid,
  p_incoming_donor_id uuid
)
RETURNS TABLE (
  left_donor_id uuid,
  left_party_id uuid,
  right_donor_id uuid,
  right_party_id uuid
)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = ''
-- Reuse the per-pair lookups even when the list plans each filtered scan.
SET plan_cache_mode = auto
AS $$
DECLARE
  v_donor uuid;
  v_party uuid;
  v_next uuid;
  v_seen uuid[];
BEGIN
  IF p_tenant_id IS NULL
     OR p_status IS DISTINCT FROM 'open'
     OR p_existing_donor_id IS NULL
     OR p_incoming_donor_id IS NULL
     OR p_existing_donor_id = p_incoming_donor_id
     OR authz.current_tenant_id() IS DISTINCT FROM p_tenant_id
     OR authz.staff_read() IS NOT TRUE THEN
    RETURN;
  END IF;

  v_donor := p_existing_donor_id;
  v_seen := ARRAY[]::uuid[];
  LOOP
    SELECT d.party_id INTO v_party
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id AND d.id = v_donor;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF private.crm_giving_hidden(p_tenant_id, v_party) IS NOT FALSE THEN
      RETURN;
    END IF;
    SELECT m.surviving_donor_id INTO v_next
      FROM public.donor_merge_redirects AS m
     WHERE m.tenant_id = p_tenant_id AND m.merged_donor_id = v_donor;
    EXIT WHEN NOT FOUND;
    v_seen := pg_catalog.array_append(v_seen, v_donor);
    IF v_next = ANY(v_seen) THEN
      RETURN;
    END IF;
    v_donor := v_next;
  END LOOP;
  left_donor_id := v_donor;
  left_party_id := v_party;

  v_donor := p_incoming_donor_id;
  v_seen := ARRAY[]::uuid[];
  LOOP
    SELECT d.party_id INTO v_party
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id AND d.id = v_donor;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF private.crm_giving_hidden(p_tenant_id, v_party) IS NOT FALSE THEN
      RETURN;
    END IF;
    SELECT m.surviving_donor_id INTO v_next
      FROM public.donor_merge_redirects AS m
     WHERE m.tenant_id = p_tenant_id AND m.merged_donor_id = v_donor;
    EXIT WHEN NOT FOUND;
    v_seen := pg_catalog.array_append(v_seen, v_donor);
    IF v_next = ANY(v_seen) THEN
      RETURN;
    END IF;
    v_donor := v_next;
  END LOOP;
  right_donor_id := v_donor;
  right_party_id := v_party;

  IF left_donor_id = right_donor_id OR left_party_id = right_party_id THEN
    RETURN;
  END IF;

  IF 2 = (
    SELECT pg_catalog.count(*)
      FROM public.parties AS p
     WHERE p.tenant_id = p_tenant_id AND p.id IN (left_party_id, right_party_id)
       AND p.merged_into_party_id IS NULL AND p.lifecycle_status <> 'archived'
       AND private.crm_person_state_for_party(p_tenant_id, p.id) = 'present'
  ) THEN
    RETURN NEXT;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.crm_visible_duplicate_pair(uuid, text, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.crm_duplicate_pair_visible(p_pair_id uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid := authz.current_tenant_id();
  v_pair record;
BEGIN
  IF p_pair_id IS NULL OR v_tenant IS NULL OR authz.staff_read() IS NOT TRUE THEN
    RETURN FALSE;
  END IF;

  SELECT c.tenant_id, c.status, c.existing_donor_id, c.incoming_donor_id
    INTO v_pair
    FROM public.donor_merge_candidates AS c
   WHERE c.tenant_id = v_tenant AND c.id = p_pair_id;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM private.crm_visible_duplicate_pair(
        v_pair.tenant_id,
        v_pair.status,
        v_pair.existing_donor_id,
        v_pair.incoming_donor_id
      )
  );
END;
$$;
REVOKE ALL ON FUNCTION public.crm_duplicate_pair_visible(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_duplicate_pair_visible(uuid) TO authenticated;

CREATE POLICY crm_duplicate_pairs_visible_only
  ON public.donor_merge_candidates
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND status = 'open'
    AND incoming_donor_id IS NOT NULL
    AND public.crm_duplicate_pair_visible(id)
  );

CREATE INDEX crm_duplicate_pairs_open_order_idx
  ON public.donor_merge_candidates (tenant_id, confidence, created_at DESC, id DESC)
  WHERE status = 'open' AND incoming_donor_id IS NOT NULL;

CREATE FUNCTION public.crm_duplicate_pairs(
  p_tenant_id uuid,
  p_donor_id uuid DEFAULT NULL,
  p_confidence text[] DEFAULT NULL,
  p_kinds text[] DEFAULT NULL,
  p_after_rank smallint DEFAULT NULL,
  p_after_created_at timestamptz DEFAULT NULL,
  p_after_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  pair_id uuid,
  confidence text,
  confidence_rank smallint,
  signals jsonb,
  found_at timestamptz,
  left_donor_id uuid,
  left_party_id uuid,
  left_display_name text,
  left_party_kind text,
  left_org_type text,
  right_donor_id uuid,
  right_party_id uuid,
  right_display_name text,
  right_party_kind text,
  right_org_type text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET cursor_tuple_fraction = 0.001
SET jit = off
AS $$
DECLARE
  v_tiers text[] := ARRAY['high', 'possible', 'low'];
  v_tier_idx smallint;
  v_tier text;
  v_cand record;
  v_vis record;
  v_left record;
  v_right record;
  v_count integer := 0;
  v_target_party uuid;
  v_target_survivor uuid;
  v_next uuid;
  v_seen uuid[];
  v_family uuid[];
BEGIN
  IF p_tenant_id IS NULL
     OR authz.current_tenant_id() IS DISTINCT FROM p_tenant_id
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.crm.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'CRM staff access required' USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid duplicate page limit' USING ERRCODE = '22023';
  END IF;

  IF p_confidence IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_catalog.unnest(p_confidence) AS c(val)
     WHERE c.val IS NULL OR c.val NOT IN ('high', 'possible', 'low')
  ) THEN
    RAISE EXCEPTION 'Invalid duplicate confidence filter' USING ERRCODE = '22023';
  END IF;

  IF p_kinds IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_catalog.unnest(p_kinds) AS k(val)
     WHERE k.val IS NULL OR k.val NOT IN ('person', 'org', 'unknown')
  ) THEN
    RAISE EXCEPTION 'Invalid duplicate kind filter' USING ERRCODE = '22023';
  END IF;

  IF (p_after_rank IS NULL) <> (p_after_created_at IS NULL)
     OR (p_after_rank IS NULL) <> (p_after_id IS NULL)
     OR (p_after_rank IS NOT NULL AND p_after_rank NOT IN (1, 2, 3)) THEN
    RAISE EXCEPTION 'Invalid duplicate cursor' USING ERRCODE = '22023';
  END IF;

  IF (p_confidence IS NOT NULL AND pg_catalog.cardinality(p_confidence) = 0)
     OR (p_kinds IS NOT NULL AND pg_catalog.cardinality(p_kinds) = 0) THEN
    RETURN;
  END IF;

  IF p_donor_id IS NOT NULL THEN
    v_target_survivor := p_donor_id;
    v_seen := ARRAY[]::uuid[];
    LOOP
      SELECT d.party_id INTO v_target_party
        FROM public.donors AS d
       WHERE d.tenant_id = p_tenant_id AND d.id = v_target_survivor;
      IF NOT FOUND OR private.crm_giving_hidden(p_tenant_id, v_target_party) IS NOT FALSE THEN
        RETURN;
      END IF;
      SELECT m.surviving_donor_id INTO v_next
        FROM public.donor_merge_redirects AS m
       WHERE m.tenant_id = p_tenant_id AND m.merged_donor_id = v_target_survivor;
      EXIT WHEN NOT FOUND;
      v_seen := pg_catalog.array_append(v_seen, v_target_survivor);
      IF v_next = ANY(v_seen) THEN
        RETURN;
      END IF;
      v_target_survivor := v_next;
    END LOOP;

    WITH RECURSIVE tree(id) AS (
      SELECT v_target_survivor
      UNION
      SELECT m.merged_donor_id
        FROM tree AS t
        JOIN public.donor_merge_redirects AS m
          ON m.tenant_id = p_tenant_id AND m.surviving_donor_id = t.id
    )
    SELECT ARRAY(SELECT t.id FROM tree AS t) INTO v_family;
  END IF;

  -- Only the private rule can admit a row. Discard impossible rows cheaply
  -- before invoking it. One-hop convergence is sufficient to rule out a pair.
  -- Only prefilter kinds when neither side redirects. The surviving kinds
  -- can differ from the originals, so always check them after resolution.
  -- Keep the keyset scan ordered and stop after the lookahead row.
  FOR v_tier_idx IN 1..3 LOOP
    v_tier := v_tiers[v_tier_idx];
    CONTINUE WHEN p_confidence IS NOT NULL AND NOT (v_tier = ANY(p_confidence));
    CONTINUE WHEN p_after_rank IS NOT NULL AND v_tier_idx < p_after_rank;
    FOR v_cand IN
      SELECT c.*
        FROM (
          SELECT q.id, q.tenant_id, q.status, q.existing_donor_id,
                 q.incoming_donor_id, q.confidence, q.signals, q.created_at
            FROM public.donor_merge_candidates AS q
           WHERE q.tenant_id = p_tenant_id
             AND q.status = 'open' AND q.incoming_donor_id IS NOT NULL
             AND q.confidence = v_tier
             AND (v_family IS NULL OR q.existing_donor_id = ANY(v_family)
                                   OR q.incoming_donor_id = ANY(v_family))
             AND (p_after_rank IS DISTINCT FROM v_tier_idx
                  OR (q.created_at, q.id) < (p_after_created_at, p_after_id))
           ORDER BY q.created_at DESC, q.id DESC
           OFFSET 0
        ) AS c
        CROSS JOIN LATERAL (
          SELECT (SELECT m.surviving_donor_id
                    FROM public.donor_merge_redirects AS m
                   WHERE m.tenant_id = c.tenant_id AND m.merged_donor_id = c.existing_donor_id) AS left_next,
                 (SELECT m.surviving_donor_id
                    FROM public.donor_merge_redirects AS m
                   WHERE m.tenant_id = c.tenant_id AND m.merged_donor_id = c.incoming_donor_id) AS right_next
           OFFSET 0
        ) AS redirect
        CROSS JOIN LATERAL (
          SELECT 1
            FROM public.donors AS ld
            JOIN public.parties AS lp
              ON lp.tenant_id = ld.tenant_id AND lp.id = ld.party_id
            JOIN public.donors AS rd
              ON rd.tenant_id = ld.tenant_id AND rd.id = c.incoming_donor_id
            JOIN public.parties AS rp
              ON rp.tenant_id = rd.tenant_id AND rp.id = rd.party_id
           WHERE ld.tenant_id = c.tenant_id AND ld.id = c.existing_donor_id
             AND lp.security_level IN ('standard', 'sensitive')
             AND rp.security_level IN ('standard', 'sensitive')
             AND (p_kinds IS NULL OR redirect.left_next IS NOT NULL OR redirect.right_next IS NOT NULL
                  OR COALESCE(lp.party_kind, 'unknown') = ANY(p_kinds)
                  OR COALESCE(rp.party_kind, 'unknown') = ANY(p_kinds))
           OFFSET 0
        ) AS eligible
       WHERE COALESCE(redirect.left_next, c.existing_donor_id)
          <> COALESCE(redirect.right_next, c.incoming_donor_id)
       ORDER BY c.created_at DESC, c.id DESC
    LOOP
      SELECT v.left_donor_id, v.left_party_id, v.right_donor_id, v.right_party_id
        INTO v_vis
        FROM private.crm_visible_duplicate_pair(
          v_cand.tenant_id,
          v_cand.status,
          v_cand.existing_donor_id,
          v_cand.incoming_donor_id
        ) AS v;
      CONTINUE WHEN NOT FOUND;

      SELECT authz.staff_party_name(
               p.display_name,
               p.public_alias,
               p.security_level
             ) AS shown_name,
             p.party_kind,
             o.org_type
        INTO v_left
        FROM public.parties AS p
        LEFT JOIN public.org_profiles AS o ON o.tenant_id = p.tenant_id AND o.id = p.id
       WHERE p.tenant_id = p_tenant_id AND p.id = v_vis.left_party_id;

      SELECT authz.staff_party_name(
               p.display_name,
               p.public_alias,
               p.security_level
             ) AS shown_name,
             p.party_kind,
             o.org_type
        INTO v_right
        FROM public.parties AS p
        LEFT JOIN public.org_profiles AS o ON o.tenant_id = p.tenant_id AND o.id = p.id
       WHERE p.tenant_id = p_tenant_id AND p.id = v_vis.right_party_id;

      IF p_kinds IS NOT NULL
         AND NOT (COALESCE(v_left.party_kind, 'unknown') = ANY(p_kinds)
                  OR COALESCE(v_right.party_kind, 'unknown') = ANY(p_kinds)) THEN
        CONTINUE;
      END IF;

      pair_id := v_cand.id;
      confidence := v_cand.confidence;
      confidence_rank := v_tier_idx;
      signals := v_cand.signals;
      found_at := v_cand.created_at;
      left_donor_id := v_vis.left_donor_id;
      left_party_id := v_vis.left_party_id;
      left_display_name := v_left.shown_name;
      left_party_kind := v_left.party_kind;
      left_org_type := v_left.org_type;
      right_donor_id := v_vis.right_donor_id;
      right_party_id := v_vis.right_party_id;
      right_display_name := v_right.shown_name;
      right_party_kind := v_right.party_kind;
      right_org_type := v_right.org_type;
      RETURN NEXT;

      v_count := v_count + 1;
      IF v_count >= p_limit + 1 THEN
        RETURN;
      END IF;
    END LOOP;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_duplicate_pairs(uuid, uuid, text[], text[], smallint, timestamptz, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_duplicate_pairs(uuid, uuid, text[], text[], smallint, timestamptz, uuid, integer)
  TO authenticated;

CREATE FUNCTION public.crm_duplicate_pair(p_tenant_id uuid, p_pair_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = auto
SET jit = off
AS $$
DECLARE
  v_cand record;
  v_vis record;
  v_can_read_giving boolean;
  v_both_named boolean;
  v_left_d public.donors;
  v_left_p public.parties;
  v_right_d public.donors;
  v_right_p public.parties;
  v_side_donor public.donors;
  v_side_party public.parties;
  v_org_type text;
  v_household jsonb;
  v_rel_count integer;
  v_has_login boolean;
  v_origin text;
  v_rec jsonb;
  v_giving jsonb;
  v_sides jsonb[] := ARRAY[]::jsonb[];
  v_idx integer;
BEGIN
  IF p_tenant_id IS NULL
     OR authz.current_tenant_id() IS DISTINCT FROM p_tenant_id
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.crm.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'CRM staff access required' USING ERRCODE = '42501';
  END IF;

  IF p_pair_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT c.id, c.tenant_id, c.status, c.existing_donor_id, c.incoming_donor_id,
         c.confidence, c.signals, c.created_at
    INTO v_cand
    FROM public.donor_merge_candidates AS c
   WHERE c.tenant_id = p_tenant_id AND c.id = p_pair_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT v.left_donor_id, v.left_party_id, v.right_donor_id, v.right_party_id
    INTO v_vis
    FROM private.crm_visible_duplicate_pair(
      v_cand.tenant_id,
      v_cand.status,
      v_cand.existing_donor_id,
      v_cand.incoming_donor_id
    ) AS v;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT d.* INTO v_left_d FROM public.donors AS d WHERE d.tenant_id = p_tenant_id AND d.id = v_vis.left_donor_id;
  SELECT p.* INTO v_left_p FROM public.parties AS p WHERE p.tenant_id = p_tenant_id AND p.id = v_vis.left_party_id;
  SELECT d.* INTO v_right_d FROM public.donors AS d WHERE d.tenant_id = p_tenant_id AND d.id = v_vis.right_donor_id;
  SELECT p.* INTO v_right_p FROM public.parties AS p WHERE p.tenant_id = p_tenant_id AND p.id = v_vis.right_party_id;

  v_can_read_giving := authz.assignment_holds('contributions.view_detail') IS TRUE;
  v_both_named := v_left_p.security_level IN ('standard', 'sensitive')
              AND v_right_p.security_level IN ('standard', 'sensitive');

  FOR v_idx IN 1..2 LOOP
    IF v_idx = 1 THEN
      v_side_donor := v_left_d;
      v_side_party := v_left_p;
    ELSE
      v_side_donor := v_right_d;
      v_side_party := v_right_p;
    END IF;

    SELECT o.org_type INTO v_org_type
      FROM public.org_profiles AS o
     WHERE o.tenant_id = p_tenant_id AND o.id = v_side_party.id;

    v_household := NULL;
    IF v_both_named THEN
      SELECT pg_catalog.jsonb_build_object(
               'party_id', h.id,
               'name', authz.staff_party_name(h.display_name, h.public_alias, h.security_level)
             )
        INTO v_household
        FROM public.household_members AS hm
        JOIN public.parties AS h
          ON h.tenant_id = hm.tenant_id AND h.id = hm.household_id
       WHERE hm.tenant_id = p_tenant_id
         AND hm.member_party_id = v_side_party.id
         AND hm.started_at <= pg_catalog.now()
         AND (hm.ended_at IS NULL OR hm.ended_at > pg_catalog.now())
         AND private.crm_giving_hidden(p_tenant_id, h.id) IS FALSE
       LIMIT 1;
    END IF;

    SELECT pg_catalog.count(*)::integer INTO v_rel_count
      FROM public.crm_relationship_list(
        p_tenant_id => p_tenant_id,
        p_party_id => v_side_party.id,
        p_state => 'current',
        p_limit => 100
      );

    SELECT EXISTS (
      SELECT 1 FROM public.account_links AS al
       WHERE al.tenant_id = p_tenant_id AND al.party_id = v_side_party.id
    ) INTO v_has_login;

    -- Only creation receipts identify the source. A later change of kind,
    -- email or import binding says nothing about who made the record.
    v_origin := CASE
      WHEN v_side_donor.import_batch_id IS NOT NULL
        OR v_side_party.import_batch_id IS NOT NULL
        OR EXISTS (
          SELECT FROM public.crm_person_receipts AS r
           WHERE r.tenant_id = p_tenant_id AND r.party_id = v_side_party.id
             AND r.identity LIKE 'import/%'
        )
      THEN 'import'
      WHEN EXISTS (
        SELECT FROM public.crm_person_receipts AS r
         WHERE r.tenant_id = p_tenant_id AND r.party_id = v_side_party.id
           AND r.identity LIKE 'crm/%'
      )
      THEN 'staff'
      WHEN EXISTS (
        SELECT FROM public.crm_command_logs AS l
         WHERE l.tenant_id = p_tenant_id AND l.resource_id = v_side_donor.id::text
           AND l.action = 'missionary.partner.create' AND l.resource_type = 'donor'
           AND l.status = 'succeeded' AND l.result_summary ->> 'partyId' = v_side_party.id::text
      )
      THEN 'missionary'
      WHEN NOT v_can_read_giving THEN NULL
      WHEN EXISTS (
        SELECT FROM public.donations AS d
          JOIN public.audit_logs AS a ON a.tenant_id = d.tenant_id AND a.resource_id = d.id::text
         WHERE d.tenant_id = p_tenant_id AND d.donor_id = v_side_donor.id
           AND a.action = 'payment_applied' AND a.resource_type = 'donation'
           AND a.details ->> 'donor_id' = v_side_donor.id::text
           AND a.details ->> 'giver_resolved_by' IN ('new_party', 'account_link:new_donor')
      )
      THEN 'gift'
      ELSE NULL
    END;

    v_giving := NULL;
    IF v_can_read_giving THEN
      v_rec := public.staff_crm_person_record(v_side_donor.id, 100);
      IF v_rec IS NOT NULL THEN
        v_giving := pg_catalog.jsonb_build_object(
          'totals_by_currency', COALESCE((
            SELECT pg_catalog.jsonb_agg(
                     pg_catalog.jsonb_build_object(
                       'currency', entry.value ->> 'currency',
                       'lifetime_cents', (entry.value ->> 'lifetime_cents')::bigint
                     )
                     ORDER BY entry.value ->> 'currency' NULLS LAST
                   )
              FROM pg_catalog.jsonb_array_elements(COALESCE(v_rec -> 'by_currency', '[]'::jsonb)) AS entry(value)
          ), '[]'::jsonb),
          'last_gift_on', v_rec ->> 'last_gift_on'
        );
      END IF;
    END IF;

    v_sides := pg_catalog.array_append(
      v_sides,
      pg_catalog.jsonb_build_object(
        'donor_id', v_side_donor.id,
        'party_id', v_side_party.id,
        'display_name', authz.staff_party_name(
          v_side_party.display_name,
          v_side_party.public_alias,
          v_side_party.security_level
        ),
        'party_kind', v_side_party.party_kind,
        'kind_unknown', v_side_party.party_kind IS NULL,
        'org_type', v_org_type,
        'lifecycle_status', v_side_party.lifecycle_status,
        'email', NULLIF(pg_catalog.btrim(v_side_donor.email), ''),
        'phone', NULLIF(pg_catalog.btrim(v_side_donor.phone), ''),
        'mobile', NULLIF(pg_catalog.btrim(v_side_donor.mobile), ''),
        'work_phone', NULLIF(pg_catalog.btrim(v_side_donor.work_phone), ''),
        'address', CASE WHEN pg_catalog.jsonb_typeof(v_side_donor.address) = 'object' THEN v_side_donor.address END,
        'website', NULLIF(pg_catalog.btrim(v_side_donor.website), ''),
        'household', v_household,
        'current_relationships_count', LEAST(v_rel_count, 100),
        'current_relationships_more', v_rel_count > 100,
        'has_login', v_has_login,
        'origin', v_origin,
        'created_at', LEAST(v_side_party.created_at, v_side_donor.created_at),
        'updated_at', GREATEST(v_side_party.updated_at, v_side_donor.updated_at),
        'giving', v_giving
      )
    );
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'pair_id', v_cand.id,
    'confidence', v_cand.confidence,
    'confidence_rank', CASE v_cand.confidence WHEN 'high' THEN 1::smallint WHEN 'possible' THEN 2::smallint ELSE 3::smallint END,
    'signals', v_cand.signals,
    'found_at', v_cand.created_at,
    'can_read_giving', v_can_read_giving,
    'left', v_sides[1],
    'right', v_sides[2]
  );
END;
$$;
REVOKE ALL ON FUNCTION public.crm_duplicate_pair(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_duplicate_pair(uuid, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
