-- AL-609. Staff can read display roles for one party. No roles are stored.
-- Locks. One new function, no table locks or data changes.
-- Recovery. A second run stops at CREATE FUNCTION (42723). Check for commit with
--   SELECT to_regprocedure('public.crm_derived_roles(uuid,uuid)') IS NOT NULL;
-- Down: rollback_20270357473200_al609_derived_roles.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION public.crm_derived_roles(p_tenant_id uuid, p_party_id uuid)
RETURNS TABLE (tenant_id uuid, party_id uuid, role_key text, since timestamptz, until timestamptz, provenance text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET jit = off AS $$
DECLARE
  v_survivor uuid;
  v_partner boolean;
  v_donors uuid[];
  v_legacy uuid[];
  v_unnamed boolean;
BEGIN
  IF p_tenant_id IS NULL OR authz.current_tenant_id() IS DISTINCT FROM p_tenant_id
     OR authz.staff_read() IS NOT TRUE OR authz.assignment_holds('admin.crm.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'CRM staff access required' USING ERRCODE = '42501';
  END IF;

  SELECT p.merged_into_party_id, p.party_kind = 'org' AND 'partner' = ANY(p.tags)
    INTO v_survivor, v_partner
    FROM public.parties p WHERE p.tenant_id = p_tenant_id AND p.id = p_party_id;
  IF NOT FOUND THEN RETURN; END IF;

  RETURN QUERY
    SELECT p_tenant_id, p_party_id, 'partner'::text, NULL::timestamptz, NULL::timestamptz, 'tag'::text WHERE v_partner
    UNION ALL
    SELECT p_tenant_id, p_party_id, 'missionary', min(m.created_at), NULL, 'record'
      FROM public.missionaries m WHERE m.tenant_id = p_tenant_id AND m.party_id = p_party_id
    HAVING count(*) > 0
    UNION ALL
    SELECT p_tenant_id, p_party_id, 'staff', min(m.created_at), NULL, 'membership'
      FROM public.account_links a
      JOIN authz.memberships m ON m.tenant_id = a.tenant_id AND m.user_id = a.user_id
     WHERE a.tenant_id = p_tenant_id AND a.party_id = p_party_id AND m.role = 'staff' AND m.is_active
    HAVING count(*) > 0
    UNION ALL
    SELECT p_tenant_id, p_party_id, CASE t.key WHEN 'applicant_reference' THEN 'reference' ELSE t.key END,
           min(r.started_at), CASE WHEN bool_and(r.ended_at IS NOT NULL) THEN max(r.ended_at) END, 'edge'
      FROM public.crm_relationships r
      JOIN public.crm_relationship_types t ON t.tenant_id = r.tenant_id AND t.id = r.relationship_type_id
     WHERE r.tenant_id = p_tenant_id AND r.from_party_id = p_party_id
       AND t.key IN ('board_member','volunteer','applicant_reference')
     GROUP BY t.key;

  IF authz.assignment_holds('contributions.view_detail') IS NOT TRUE THEN RETURN; END IF;

  -- Follow a merge for visibility only. A hidden, cyclic or broken chain has no visible end.
  IF v_survivor IS NOT NULL AND NOT EXISTS (
    WITH RECURSIVE visible(id) AS (
      SELECT v_survivor
      UNION
      SELECT p.merged_into_party_id FROM visible v
        JOIN public.parties p ON p.tenant_id = p_tenant_id AND p.id = v.id
       WHERE p.security_level IN ('standard','sensitive')
    )
    SELECT FROM visible WHERE id IS NULL
  ) THEN RETURN; END IF;

  v_donors := ARRAY(SELECT d.id FROM public.donors d
    WHERE d.tenant_id = p_tenant_id AND d.party_id = p_party_id
      AND private.donor_is_restricted_by_id(p_tenant_id,d.id) IS FALSE);
  IF cardinality(v_donors) = 0 THEN RETURN; END IF;

  -- Both ledgers use the same effective lines as support, without a recipient or recency filter.
  v_unnamed := private.staff_sees_anonymous_giver();
  v_legacy := ARRAY(
    SELECT d.id FROM public.donations d
     WHERE d.tenant_id = p_tenant_id AND d.donor_id = ANY(v_donors) AND d.intake_format = 'legacy_header'
       AND NOT EXISTS (SELECT FROM public.posted_gifts g WHERE g.tenant_id = p_tenant_id AND g.donation_id = d.id)
  );
  RETURN QUERY
    SELECT p_tenant_id, p_party_id, 'donor'::text, min(f.gift_date)::timestamp AT TIME ZONE 'UTC',
           NULL::timestamptz, 'ledger'::text
      FROM (
        SELECT l.gift_date FROM unnest(v_donors) d(id)
          CROSS JOIN LATERAL public.posted_gift_effective_lines_for_staff(d.id, NULL, NULL, NULL, NULL) l
         WHERE l.tenant_id = p_tenant_id AND l.donor_id = d.id AND l.effective_amount_cents > 0
        UNION ALL
        SELECT d.gift_date FROM private.staff_report_legacy_lines(p_tenant_id,v_legacy) l
          JOIN public.donations d ON d.tenant_id = p_tenant_id AND d.id = l.donation_id
         WHERE l.cents > 0 AND (v_unnamed OR NOT private.contribution_is_anonymous(p_tenant_id,l.donation_id,l.is_anonymous))
      ) f
    HAVING count(*) > 0;
END;
$$;

ALTER FUNCTION public.crm_derived_roles(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_derived_roles(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_derived_roles(uuid,uuid) TO authenticated;
COMMIT;
