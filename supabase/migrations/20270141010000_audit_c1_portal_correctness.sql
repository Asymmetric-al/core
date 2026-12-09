-- Audit C1: portal projection, correctness and GraphQL containment (AL-2677).
-- Expand-only migration. It replaces three functions in place, keeping their
-- signatures, owners and grants, and adds three readers:
--   * public.worker_is_publishable(public.missionaries): a service-key
--     computed column the GraphQL route filters on (audit 2 H-1).
--   * tenant_guard.update_missionary_partner: writes only the partner fields
--     the field-policy manifest lets a missionary edit, ignoring the rest.
--   * public.missionary_own_partners: NULL for the donor columns the
--     field-policy manifest denies on the missionary surface (audit 2 H-2),
--     and has_active_pledge from live pledges to the worker (audit 3 M6).
--   * public.update_donor_portal_profile: saves profile, donor and photo in
--     one command and fails instead of saving part (audit 3 H3 + M5), and
--     builds full_name from the name parts under the profile lock (audit C1 G4).
--   * public.missionary_own_legacy_adjustments(uuid[]): applied corrections
--     on the worker's own legacy gifts, staff memo stripped (audit 3 H5).
--   * public.donor_own_giving_years(): every year the donor gave in
--     (audit 3 M7).
--
-- Check begins
-- SELECT
--   to_regprocedure('public.worker_is_publishable(public.missionaries)') IS NOT NULL AS worker_is_publishable,
--   to_regprocedure('public.missionary_own_legacy_adjustments(uuid[])') IS NOT NULL AS own_legacy_adjustments,
--   to_regprocedure('public.donor_own_giving_years()') IS NOT NULL AS own_giving_years,
--   pg_catalog.pg_get_functiondef('tenant_guard.update_missionary_partner(uuid,uuid,jsonb)'::regprocedure) !~ 'donor\.(type|status|frequency|title|notes|address|tags)\M' AS partner_manifest_fields_only,
--   pg_catalog.pg_get_functiondef('public.update_donor_portal_profile(uuid,jsonb,jsonb)'::regprocedure) LIKE '%invalid_avatar_asset%' AS atomic_profile_save,
--   pg_catalog.pg_get_functiondef('public.update_donor_portal_profile(uuid,jsonb,jsonb)'::regprocedure) LIKE '%regexp_split_to_array%' AS profile_name_from_parts,
--   (SELECT p.proowner::regrole::text FROM pg_catalog.pg_proc AS p
--     WHERE p.oid = 'tenant_guard.update_missionary_partner(uuid,uuid,jsonb)'::regprocedure) = 'tenant_guard' AS partner_command_owner;
-- Check ends
--
-- Down (only after the build that reads worker_is_publishable,
-- missionary_own_legacy_adjustments and donor_own_giving_years is rolled
-- back) restores the 20270138010000 definitions of the three replaced
-- functions and drops the three readers.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- DROP FUNCTION IF EXISTS public.donor_own_giving_years();
-- DROP FUNCTION IF EXISTS public.missionary_own_legacy_adjustments(uuid[]);
-- DROP FUNCTION IF EXISTS public.worker_is_publishable(public.missionaries);
--
-- CREATE OR REPLACE FUNCTION public.update_donor_portal_profile(
--   p_tenant_id UUID,
--   p_profile_patch JSONB DEFAULT '{}'::JSONB,
--   p_donor_patch JSONB DEFAULT '{}'::JSONB
-- )
-- RETURNS JSONB
-- LANGUAGE plpgsql
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_user_id UUID := auth.uid();
--   v_assignment_id UUID;
--   v_req_tenant_id UUID;
--   v_role authz.membership_role;
--   v_tenant_status TEXT;
--   v_donor_ids UUID[];
--   v_donor_id UUID;
--   v_profile_id UUID;
--   v_profile_patch JSONB := COALESCE(p_profile_patch, '{}'::JSONB);
--   v_donor_patch JSONB := COALESCE(p_donor_patch, '{}'::JSONB);
--   v_now TIMESTAMPTZ := pg_catalog.now();
-- BEGIN
--   IF v_user_id IS NULL OR p_tenant_id IS NULL THEN
--     RAISE EXCEPTION 'update_donor_portal_profile: authentication and tenant are required'
--       USING ERRCODE = '42501';
--   END IF;
--
--   SELECT r.membership_id, r.tenant_id, r.role
--     INTO v_assignment_id, v_req_tenant_id, v_role
--     FROM authz.request_assignment() AS r;
--
--   IF v_assignment_id IS NULL
--      OR v_req_tenant_id IS DISTINCT FROM p_tenant_id
--      OR v_role IS DISTINCT FROM 'donor'::authz.membership_role THEN
--     RAISE EXCEPTION 'update_donor_portal_profile: active donor assignment required'
--       USING ERRCODE = '42501';
--   END IF;
--
--   SELECT t.status
--     INTO v_tenant_status
--     FROM public.tenants AS t
--    WHERE t.id = p_tenant_id
--      FOR SHARE;
--   IF v_tenant_status IS DISTINCT FROM 'active' THEN
--     RAISE EXCEPTION 'update_donor_portal_profile: tenant is not active'
--       USING ERRCODE = '42501';
--   END IF;
--
--   PERFORM 1
--      FROM authz.memberships AS m
--     WHERE m.id = v_assignment_id
--       AND m.tenant_id = p_tenant_id
--       AND m.user_id = v_user_id
--       AND m.role = 'donor'::authz.membership_role
--       AND m.is_active
--       AND m.revoked_at IS NULL
--       FOR SHARE;
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'update_donor_portal_profile: active donor assignment required'
--       USING ERRCODE = '42501';
--   END IF;
--
--   SELECT COALESCE(pg_catalog.array_agg(d.id ORDER BY d.id), '{}'::UUID[])
--     INTO v_donor_ids
--     FROM public.account_links AS l
--     JOIN public.donors AS d
--       ON d.tenant_id = l.tenant_id
--      AND d.party_id = l.party_id
--    WHERE l.tenant_id = p_tenant_id
--      AND l.user_id = v_user_id;
--
--   IF pg_catalog.cardinality(v_donor_ids) > 1 THEN
--     RAISE EXCEPTION 'Multiple donor records for this account'
--       USING ERRCODE = '21000', HINT = 'multiple_donor_records';
--   END IF;
--   IF pg_catalog.cardinality(v_donor_ids) <> 1 THEN
--     RAISE EXCEPTION 'Donor profile not found'
--       USING ERRCODE = 'P0002';
--   END IF;
--   v_donor_id := v_donor_ids[1];
--
--   SELECT p.id
--     INTO v_profile_id
--     FROM public.profiles AS p
--    WHERE p.user_id = v_user_id OR p.id = v_user_id
--    ORDER BY (p.user_id IS NOT DISTINCT FROM v_user_id) DESC
--    LIMIT 1
--      FOR UPDATE;
--
--   PERFORM 1
--      FROM public.donors AS d
--     WHERE d.tenant_id = p_tenant_id
--       AND d.id = v_donor_id
--       FOR UPDATE;
--
--   IF v_profile_id IS NOT NULL AND v_profile_patch <> '{}'::JSONB THEN
--     UPDATE public.profiles AS p
--        SET first_name = CASE WHEN v_profile_patch ? 'first_name' THEN v_profile_patch->>'first_name' ELSE p.first_name END,
--            last_name = CASE WHEN v_profile_patch ? 'last_name' THEN v_profile_patch->>'last_name' ELSE p.last_name END,
--            full_name = CASE WHEN v_profile_patch ? 'full_name' THEN v_profile_patch->>'full_name' ELSE p.full_name END,
--            display_name = CASE WHEN v_profile_patch ? 'display_name' THEN v_profile_patch->>'display_name' ELSE p.display_name END,
--            phone = CASE WHEN v_profile_patch ? 'phone' THEN v_profile_patch->>'phone' ELSE p.phone END,
--            updated_at = v_now
--      WHERE p.id = v_profile_id;
--   END IF;
--
--   IF v_donor_patch <> '{}'::JSONB THEN
--     UPDATE public.donors AS d
--        SET name = CASE WHEN v_donor_patch ? 'name' THEN v_donor_patch->>'name' ELSE d.name END,
--            phone = CASE WHEN v_donor_patch ? 'phone' THEN v_donor_patch->>'phone' ELSE d.phone END,
--            mobile = CASE WHEN v_donor_patch ? 'mobile' THEN v_donor_patch->>'mobile' ELSE d.mobile END,
--            preferred_contact = CASE WHEN v_donor_patch ? 'preferred_contact' THEN v_donor_patch->>'preferred_contact' ELSE d.preferred_contact END,
--            location = CASE WHEN v_donor_patch ? 'location' THEN v_donor_patch->>'location' ELSE d.location END,
--            address = CASE
--              WHEN v_donor_patch ? 'address' THEN
--                CASE WHEN pg_catalog.jsonb_typeof(v_donor_patch->'address') = 'null' THEN NULL ELSE v_donor_patch->'address' END
--              ELSE d.address
--            END,
--            giving_preferences = CASE
--              WHEN v_donor_patch ? 'giving_preferences' THEN
--                CASE WHEN pg_catalog.jsonb_typeof(v_donor_patch->'giving_preferences') = 'null' THEN NULL ELSE v_donor_patch->'giving_preferences' END
--              ELSE d.giving_preferences
--            END,
--            receipt_email_frequency = CASE WHEN v_donor_patch ? 'receipt_email_frequency' THEN v_donor_patch->>'receipt_email_frequency' ELSE d.receipt_email_frequency END,
--            default_update_frequency = CASE WHEN v_donor_patch ? 'default_update_frequency' THEN v_donor_patch->>'default_update_frequency' ELSE d.default_update_frequency END,
--            preferred_language = CASE WHEN v_donor_patch ? 'preferred_language' THEN v_donor_patch->>'preferred_language' ELSE d.preferred_language END,
--            do_not_contact = CASE WHEN v_donor_patch ? 'do_not_contact' THEN (v_donor_patch->>'do_not_contact')::BOOLEAN ELSE d.do_not_contact END,
--            do_not_email = CASE WHEN v_donor_patch ? 'do_not_email' THEN (v_donor_patch->>'do_not_email')::BOOLEAN ELSE d.do_not_email END,
--            updated_at = v_now
--      WHERE d.tenant_id = p_tenant_id
--        AND d.id = v_donor_id;
--   END IF;
--
--   RETURN pg_catalog.jsonb_build_object(
--     'tenant_id', p_tenant_id,
--     'donor_id', v_donor_id,
--     'profile_id', v_profile_id
--   );
-- END;
-- $$;
--
-- CREATE OR REPLACE FUNCTION public.missionary_own_partners(
--   p_donor_ids UUID[] DEFAULT NULL,
--   p_limit INTEGER DEFAULT NULL,
--   p_offset INTEGER DEFAULT 0
-- )
-- RETURNS TABLE(
--   id UUID,
--   tenant_id UUID,
--   name TEXT,
--   email TEXT,
--   phone TEXT,
--   mobile TEXT,
--   work_phone TEXT,
--   preferred_contact TEXT,
--   avatar_url TEXT,
--   location TEXT,
--   type TEXT,
--   status TEXT,
--   giving_preferences JSONB,
--   total_given BIGINT,
--   first_gift_date DATE,
--   last_gift_date TIMESTAMPTZ,
--   last_gift_amount BIGINT,
--   gift_count INTEGER,
--   frequency TEXT,
--   joined_date DATE,
--   tags TEXT[],
--   score NUMERIC,
--   address JSONB,
--   website TEXT,
--   organization TEXT,
--   title TEXT,
--   birthday DATE,
--   anniversary DATE,
--   spouse TEXT,
--   notes TEXT,
--   has_active_pledge BOOLEAN,
--   created_at TIMESTAMPTZ,
--   updated_at TIMESTAMPTZ,
--   donor_is_restricted_party BOOLEAN
-- )
-- LANGUAGE plpgsql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_scope RECORD;
-- BEGIN
--   SELECT s.out_tenant_id AS tenant_id,
--          s.out_user_id AS user_id,
--          s.out_assignment_id AS assignment_id,
--          s.out_worker_id AS worker_id
--     INTO v_scope
--     FROM private.require_caller_missionary_worker() AS s;
--
--   IF p_donor_ids IS NULL THEN
--     RETURN QUERY
--     SELECT d.id,
--            d.tenant_id,
--            CASE WHEN flags.visible THEN d.name ELSE NULL END,
--            CASE WHEN flags.visible THEN d.email ELSE NULL END,
--            CASE WHEN flags.visible THEN d.phone ELSE NULL END,
--            CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
--            CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
--            CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
--            CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
--            CASE WHEN flags.visible THEN d.location ELSE NULL END,
--            d.type,
--            d.status,
--            pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref),
--            d.total_given,
--            d.first_gift_date,
--            d.last_gift_date,
--            d.last_gift_amount,
--            d.gift_count,
--            d.frequency,
--            d.joined_date,
--            CASE WHEN flags.visible THEN d.tags ELSE NULL END,
--            d.score,
--            CASE WHEN flags.visible THEN d.address ELSE NULL END,
--            CASE WHEN flags.visible THEN d.website ELSE NULL END,
--            CASE WHEN flags.visible THEN d.organization ELSE NULL END,
--            CASE WHEN flags.visible THEN d.title ELSE NULL END,
--            CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
--            CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
--            CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
--            CASE WHEN flags.visible THEN d.notes ELSE NULL END,
--            d.has_active_pledge,
--            d.created_at,
--            d.updated_at,
--            flags.is_restricted
--       FROM public.donors AS d
--       CROSS JOIN LATERAL (
--         SELECT public.donor_is_restricted_party(d) AS is_restricted,
--                NOT COALESCE(
--                  pg_catalog.jsonb_typeof(d.giving_preferences) = 'object'
--                  AND pg_catalog.jsonb_typeof(d.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
--                  AND (d.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
--                  FALSE
--                ) AS anon_pref
--       ) AS raw_flags
--       CROSS JOIN LATERAL (
--         SELECT raw_flags.is_restricted,
--                raw_flags.anon_pref,
--                (raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
--       ) AS flags
--      WHERE d.tenant_id = v_scope.tenant_id
--        AND d.ministry_assignment_id = v_scope.worker_id
--      ORDER BY d.created_at DESC NULLS LAST, d.id ASC
--      LIMIT CASE
--        WHEN p_limit IS NULL THEN NULL
--        ELSE GREATEST(0, LEAST(p_limit, 250))
--      END
--      OFFSET GREATEST(0, COALESCE(p_offset, 0));
--     RETURN;
--   END IF;
--
--   RETURN QUERY
--   SELECT d.id,
--          d.tenant_id,
--          CASE WHEN flags.visible THEN d.name ELSE NULL END,
--          CASE WHEN flags.visible THEN d.email ELSE NULL END,
--          CASE WHEN flags.visible THEN d.phone ELSE NULL END,
--          CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
--          CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
--          CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
--          CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
--          CASE WHEN flags.visible THEN d.location ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.type ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.status ELSE NULL END,
--          pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref),
--          CASE WHEN flags.own_ministry THEN d.total_given ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.first_gift_date ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.last_gift_date ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.last_gift_amount ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.gift_count ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.frequency ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.joined_date ELSE NULL END,
--          CASE WHEN flags.visible THEN d.tags ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.score ELSE NULL END,
--          CASE WHEN flags.visible THEN d.address ELSE NULL END,
--          CASE WHEN flags.visible THEN d.website ELSE NULL END,
--          CASE WHEN flags.visible THEN d.organization ELSE NULL END,
--          CASE WHEN flags.visible THEN d.title ELSE NULL END,
--          CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
--          CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
--          CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
--          CASE WHEN flags.visible THEN d.notes ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.has_active_pledge ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.created_at ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.updated_at ELSE NULL END,
--          flags.is_restricted
--     FROM public.donors AS d
--     CROSS JOIN LATERAL (
--       SELECT (d.ministry_assignment_id = v_scope.worker_id) AS own_ministry,
--              public.donor_is_restricted_party(d) AS is_restricted,
--              NOT COALESCE(
--                pg_catalog.jsonb_typeof(d.giving_preferences) = 'object'
--                AND pg_catalog.jsonb_typeof(d.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
--                AND (d.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
--                FALSE
--              ) AS anon_pref
--     ) AS raw_flags
--     CROSS JOIN LATERAL (
--       SELECT raw_flags.own_ministry,
--              raw_flags.is_restricted,
--              raw_flags.anon_pref,
--              (raw_flags.own_ministry AND raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
--     ) AS flags
--    WHERE d.tenant_id = v_scope.tenant_id
--      AND d.id = ANY (p_donor_ids)
--      AND (
--        d.ministry_assignment_id = v_scope.worker_id
--        OR EXISTS (
--          SELECT 1
--            FROM public.donations AS g
--           WHERE g.tenant_id = v_scope.tenant_id
--             AND g.missionary_id = v_scope.worker_id
--             AND g.donor_id = d.id
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.donor_pledges AS pl
--           WHERE pl.tenant_id = v_scope.tenant_id
--             AND pl.missionary_id = v_scope.worker_id
--             AND pl.donor_id = d.id
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.posted_gift_effective_lines_for_tenant(
--              v_scope.tenant_id, NULL, NULL, v_scope.worker_id, NULL, NULL
--            ) AS pg_line
--           WHERE pg_line.donor_id = d.id
--        )
--      )
--    ORDER BY d.created_at DESC NULLS LAST, d.id ASC;
-- END;
-- $$;
--
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;
-- CREATE OR REPLACE FUNCTION tenant_guard.update_missionary_partner(
--   p_tenant_id UUID,
--   p_donor_id UUID,
--   p_patch JSONB
-- )
-- RETURNS UUID
-- LANGUAGE plpgsql
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_ctx tenant_guard.command_context;
--   v_worker UUID;
--   v_patch JSONB;
--   v_donor UUID;
-- BEGIN
--   v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
--   PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
--   v_worker := tenant_guard.own_ministry(v_ctx);
--   v_patch := COALESCE(p_patch, '{}'::JSONB);
--
--   UPDATE public.donors AS donor
--      SET name = CASE WHEN v_patch ? 'name' THEN v_patch->>'name' ELSE donor.name END,
--          phone = CASE WHEN v_patch ? 'phone' THEN v_patch->>'phone' ELSE donor.phone END,
--          mobile = CASE WHEN v_patch ? 'mobile' THEN v_patch->>'mobile' ELSE donor.mobile END,
--          work_phone = CASE WHEN v_patch ? 'work_phone' THEN v_patch->>'work_phone' ELSE donor.work_phone END,
--          preferred_contact = CASE WHEN v_patch ? 'preferred_contact' THEN v_patch->>'preferred_contact' ELSE donor.preferred_contact END,
--          type = CASE WHEN v_patch ? 'type' THEN v_patch->>'type' ELSE donor.type END,
--          status = CASE WHEN v_patch ? 'status' THEN v_patch->>'status' ELSE donor.status END,
--          frequency = CASE WHEN v_patch ? 'frequency' THEN v_patch->>'frequency' ELSE donor.frequency END,
--          location = CASE WHEN v_patch ? 'location' THEN v_patch->>'location' ELSE donor.location END,
--          website = CASE WHEN v_patch ? 'website' THEN v_patch->>'website' ELSE donor.website END,
--          organization = CASE WHEN v_patch ? 'organization' THEN v_patch->>'organization' ELSE donor.organization END,
--          title = CASE WHEN v_patch ? 'title' THEN v_patch->>'title' ELSE donor.title END,
--          spouse = CASE WHEN v_patch ? 'spouse' THEN v_patch->>'spouse' ELSE donor.spouse END,
--          birthday = CASE
--            WHEN v_patch ? 'birthday' THEN NULLIF(v_patch->>'birthday', '')::DATE
--            ELSE donor.birthday
--          END,
--          anniversary = CASE
--            WHEN v_patch ? 'anniversary' THEN NULLIF(v_patch->>'anniversary', '')::DATE
--            ELSE donor.anniversary
--          END,
--          notes = CASE WHEN v_patch ? 'notes' THEN v_patch->>'notes' ELSE donor.notes END,
--          address = CASE
--            WHEN v_patch ? 'address' THEN
--              CASE WHEN pg_catalog.jsonb_typeof(v_patch->'address') = 'null' THEN NULL ELSE v_patch->'address' END
--            ELSE donor.address
--          END,
--          tags = CASE
--            WHEN v_patch ? 'tags' THEN
--              CASE
--                WHEN pg_catalog.jsonb_typeof(v_patch->'tags') = 'null' THEN NULL
--                ELSE ARRAY(SELECT pg_catalog.jsonb_array_elements_text(v_patch->'tags'))
--              END
--            ELSE donor.tags
--          END,
--          updated_at = pg_catalog.now()
--    WHERE donor.id = p_donor_id
--      AND donor.tenant_id = p_tenant_id
--      AND donor.ministry_assignment_id = v_worker
--      AND private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id) IS FALSE
--      AND private.donor_is_restricted_by_id(p_tenant_id, donor.id) IS FALSE
--   RETURNING donor.id INTO v_donor;
--
--   RETURN v_donor;
-- END;
-- $$;
-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--
-- COMMIT;
-- SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;

SET LOCAL lock_timeout = '5s';

-- =============================================================================
-- 1. Worker publication predicate for the GraphQL route (audit 2 H-1). One
--    reviewed rule, applied in SQL, so no surface outside Mission Control
--    reads public.parties itself.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.worker_is_publishable(p_worker public.missionaries)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT COALESCE((
    SELECT party.do_not_publish IS FALSE
           AND party.security_level::TEXT IN ('standard', 'sensitive')
      FROM public.parties AS party
     WHERE party.tenant_id = p_worker.tenant_id
       AND party.id = p_worker.party_id
  ), FALSE);
$fn$;

COMMENT ON FUNCTION public.worker_is_publishable(public.missionaries) IS
  'Whether a worker may appear on a public projection, a server-only computed column for the service key (AL-2677 audit 2 H-1): TRUE only when the worker''s party is not do_not_publish and its security level is standard or sensitive. It fails closed: a worker without a party row is FALSE.';
ALTER FUNCTION public.worker_is_publishable(public.missionaries) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.worker_is_publishable(public.missionaries)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.worker_is_publishable(public.missionaries)
  TO service_role;

-- =============================================================================
-- 2. A missionary writes only the partner fields the field-policy manifest
--    lets a missionary edit (D-16). type, status, frequency, title, notes,
--    address and tags are ignored, not refused, so the build that is live
--    while this migration is applied still saves.
-- =============================================================================

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.update_missionary_partner(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_patch JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker UUID;
  v_patch JSONB;
  v_donor UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);
  v_patch := COALESCE(p_patch, '{}'::JSONB);

  UPDATE public.donors AS donor
     SET name = CASE WHEN v_patch ? 'name' THEN v_patch->>'name' ELSE donor.name END,
         phone = CASE WHEN v_patch ? 'phone' THEN v_patch->>'phone' ELSE donor.phone END,
         mobile = CASE WHEN v_patch ? 'mobile' THEN v_patch->>'mobile' ELSE donor.mobile END,
         work_phone = CASE WHEN v_patch ? 'work_phone' THEN v_patch->>'work_phone' ELSE donor.work_phone END,
         preferred_contact = CASE WHEN v_patch ? 'preferred_contact' THEN v_patch->>'preferred_contact' ELSE donor.preferred_contact END,
         location = CASE WHEN v_patch ? 'location' THEN v_patch->>'location' ELSE donor.location END,
         website = CASE WHEN v_patch ? 'website' THEN v_patch->>'website' ELSE donor.website END,
         organization = CASE WHEN v_patch ? 'organization' THEN v_patch->>'organization' ELSE donor.organization END,
         spouse = CASE WHEN v_patch ? 'spouse' THEN v_patch->>'spouse' ELSE donor.spouse END,
         birthday = CASE
           WHEN v_patch ? 'birthday' THEN NULLIF(v_patch->>'birthday', '')::DATE
           ELSE donor.birthday
         END,
         anniversary = CASE
           WHEN v_patch ? 'anniversary' THEN NULLIF(v_patch->>'anniversary', '')::DATE
           ELSE donor.anniversary
         END,
         updated_at = pg_catalog.now()
   WHERE donor.id = p_donor_id
     AND donor.tenant_id = p_tenant_id
     AND donor.ministry_assignment_id = v_worker
     AND private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id) IS FALSE
     AND private.donor_is_restricted_by_id(p_tenant_id, donor.id) IS FALSE
  RETURNING donor.id INTO v_donor;

  RETURN v_donor;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- =============================================================================
-- 3. Missionary partner reader: manifest projection and live pledges
--    (audit 2 H-2, audit 3 M6). Columns the field-policy manifest denies on
--    the missionary surface (type, status, joined_date, tags, score, address,
--    title, notes, updated_at) are always NULL; created_at is still returned,
--    as "Partner since" and the list order use it (whether the manifest shows
--    it is the owner's question). has_active_pledge is the live fact of an
--    active pledge to this worker, not the stored donors flag, and stays NULL
--    on another worker's partner, as the aggregates do.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.missionary_own_partners(
  p_donor_ids UUID[] DEFAULT NULL,
  p_limit INTEGER DEFAULT NULL,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE(
  id UUID,
  tenant_id UUID,
  name TEXT,
  email TEXT,
  phone TEXT,
  mobile TEXT,
  work_phone TEXT,
  preferred_contact TEXT,
  avatar_url TEXT,
  location TEXT,
  type TEXT,
  status TEXT,
  giving_preferences JSONB,
  total_given BIGINT,
  first_gift_date DATE,
  last_gift_date TIMESTAMPTZ,
  last_gift_amount BIGINT,
  gift_count INTEGER,
  frequency TEXT,
  joined_date DATE,
  tags TEXT[],
  score NUMERIC,
  address JSONB,
  website TEXT,
  organization TEXT,
  title TEXT,
  birthday DATE,
  anniversary DATE,
  spouse TEXT,
  notes TEXT,
  has_active_pledge BOOLEAN,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_is_restricted_party BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  IF p_donor_ids IS NULL THEN
    RETURN QUERY
    SELECT d.id,
           d.tenant_id,
           CASE WHEN flags.visible THEN d.name ELSE NULL END,
           CASE WHEN flags.visible THEN d.email ELSE NULL END,
           CASE WHEN flags.visible THEN d.phone ELSE NULL END,
           CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
           CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
           CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
           CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
           CASE WHEN flags.visible THEN d.location ELSE NULL END,
           NULL::TEXT,
           NULL::TEXT,
           pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref),
           d.total_given,
           d.first_gift_date,
           d.last_gift_date,
           d.last_gift_amount,
           d.gift_count,
           d.frequency,
           NULL::DATE,
           NULL::TEXT[],
           NULL::NUMERIC,
           NULL::JSONB,
           CASE WHEN flags.visible THEN d.website ELSE NULL END,
           CASE WHEN flags.visible THEN d.organization ELSE NULL END,
           NULL::TEXT,
           CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
           CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
           CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
           NULL::TEXT,
           EXISTS (
             SELECT 1
               FROM public.donor_pledges AS pl
              WHERE pl.tenant_id = v_scope.tenant_id
                AND pl.missionary_id = v_scope.worker_id
                AND pl.donor_id = d.id
                AND pg_catalog.lower(pl.status) = 'active'
           ),
           d.created_at,
           NULL::TIMESTAMPTZ,
           flags.is_restricted
      FROM public.donors AS d
      CROSS JOIN LATERAL (
        SELECT public.donor_is_restricted_party(d) AS is_restricted,
               NOT COALESCE(
                 pg_catalog.jsonb_typeof(d.giving_preferences) = 'object'
                 AND pg_catalog.jsonb_typeof(d.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
                 AND (d.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
                 FALSE
               ) AS anon_pref
      ) AS raw_flags
      CROSS JOIN LATERAL (
        SELECT raw_flags.is_restricted,
               raw_flags.anon_pref,
               (raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
      ) AS flags
     WHERE d.tenant_id = v_scope.tenant_id
       AND d.ministry_assignment_id = v_scope.worker_id
     ORDER BY d.created_at DESC NULLS LAST, d.id ASC
     LIMIT CASE
       WHEN p_limit IS NULL THEN NULL
       ELSE GREATEST(0, LEAST(p_limit, 250))
     END
     OFFSET GREATEST(0, COALESCE(p_offset, 0));
    RETURN;
  END IF;

  RETURN QUERY
  SELECT d.id,
         d.tenant_id,
         CASE WHEN flags.visible THEN d.name ELSE NULL END,
         CASE WHEN flags.visible THEN d.email ELSE NULL END,
         CASE WHEN flags.visible THEN d.phone ELSE NULL END,
         CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
         CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
         CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
         CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
         CASE WHEN flags.visible THEN d.location ELSE NULL END,
         NULL::TEXT,
         NULL::TEXT,
         pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref),
         CASE WHEN flags.own_ministry THEN d.total_given ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.first_gift_date ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.last_gift_date ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.last_gift_amount ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.gift_count ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.frequency ELSE NULL END,
         NULL::DATE,
         NULL::TEXT[],
         NULL::NUMERIC,
         NULL::JSONB,
         CASE WHEN flags.visible THEN d.website ELSE NULL END,
         CASE WHEN flags.visible THEN d.organization ELSE NULL END,
         NULL::TEXT,
         CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
         CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
         CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
         NULL::TEXT,
         CASE WHEN flags.own_ministry THEN EXISTS (
           SELECT 1
             FROM public.donor_pledges AS pl
            WHERE pl.tenant_id = v_scope.tenant_id
              AND pl.missionary_id = v_scope.worker_id
              AND pl.donor_id = d.id
              AND pg_catalog.lower(pl.status) = 'active'
         ) ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.created_at ELSE NULL END,
         NULL::TIMESTAMPTZ,
         flags.is_restricted
    FROM public.donors AS d
    CROSS JOIN LATERAL (
      SELECT (d.ministry_assignment_id = v_scope.worker_id) AS own_ministry,
             public.donor_is_restricted_party(d) AS is_restricted,
             NOT COALESCE(
               pg_catalog.jsonb_typeof(d.giving_preferences) = 'object'
               AND pg_catalog.jsonb_typeof(d.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
               AND (d.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
               FALSE
             ) AS anon_pref
    ) AS raw_flags
    CROSS JOIN LATERAL (
      SELECT raw_flags.own_ministry,
             raw_flags.is_restricted,
             raw_flags.anon_pref,
             (raw_flags.own_ministry AND raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
    ) AS flags
   WHERE d.tenant_id = v_scope.tenant_id
     AND d.id = ANY (p_donor_ids)
     AND (
       d.ministry_assignment_id = v_scope.worker_id
       OR EXISTS (
         SELECT 1
           FROM public.donations AS g
          WHERE g.tenant_id = v_scope.tenant_id
            AND g.missionary_id = v_scope.worker_id
            AND g.donor_id = d.id
       )
       OR EXISTS (
         SELECT 1
           FROM public.donor_pledges AS pl
          WHERE pl.tenant_id = v_scope.tenant_id
            AND pl.missionary_id = v_scope.worker_id
            AND pl.donor_id = d.id
       )
       OR EXISTS (
         SELECT 1
           FROM public.posted_gift_effective_lines_for_tenant(
             v_scope.tenant_id, NULL, NULL, v_scope.worker_id, NULL, NULL
           ) AS pg_line
          WHERE pg_line.donor_id = d.id
       )
     )
   ORDER BY d.created_at DESC NULLS LAST, d.id ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
  TO authenticated;

-- =============================================================================
-- 4. Donor settings save is one atomic command (audit 3 H3 + M5): profile,
--    donor and photo change commit together or not at all; a profile change
--    for a caller without a profile row, or a write that touches no row,
--    fails with P0002 instead of saving the rest. It locks the donor row
--    before the profile row, as set_donor_avatar does. A save that changes
--    a name part takes the part it leaves out from the locked profile row
--    (from its full name, first word then the rest, when both parts are
--    blank) and builds full_name from the two parts, never from a label
--    (audit C1 G3 + G4).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.update_donor_portal_profile(
  p_tenant_id UUID,
  p_profile_patch JSONB DEFAULT '{}'::JSONB,
  p_donor_patch JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_assignment_id UUID;
  v_req_tenant_id UUID;
  v_role authz.membership_role;
  v_tenant_status TEXT;
  v_donor_ids UUID[];
  v_donor_id UUID;
  v_profile_id UUID;
  v_first_name TEXT;
  v_last_name TEXT;
  v_full_name TEXT;
  v_name_words TEXT[];
  v_profile_patch JSONB := COALESCE(p_profile_patch, '{}'::JSONB);
  v_donor_patch JSONB := COALESCE(p_donor_patch, '{}'::JSONB);
  v_donor_fields JSONB;
  v_avatar_requested BOOLEAN := FALSE;
  v_avatar_asset_id UUID;
  v_avatar_result JSONB;
  v_rows INTEGER;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF v_user_id IS NULL OR p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'update_donor_portal_profile: authentication and tenant are required'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.jsonb_typeof(v_profile_patch) <> 'object'
     OR pg_catalog.jsonb_typeof(v_donor_patch) <> 'object' THEN
    RAISE EXCEPTION 'update_donor_portal_profile: patches must be objects'
      USING ERRCODE = '22023', HINT = 'invalid_patch';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_req_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL
     OR v_req_tenant_id IS DISTINCT FROM p_tenant_id
     OR v_role IS DISTINCT FROM 'donor'::authz.membership_role THEN
    RAISE EXCEPTION 'update_donor_portal_profile: active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'update_donor_portal_profile: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.id = v_assignment_id
      AND m.tenant_id = p_tenant_id
      AND m.user_id = v_user_id
      AND m.role = 'donor'::authz.membership_role
      AND m.is_active
      AND m.revoked_at IS NULL
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'update_donor_portal_profile: active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(d.id ORDER BY d.id), '{}'::UUID[])
    INTO v_donor_ids
    FROM public.account_links AS l
    JOIN public.donors AS d
      ON d.tenant_id = l.tenant_id
     AND d.party_id = l.party_id
   WHERE l.tenant_id = p_tenant_id
     AND l.user_id = v_user_id;

  IF pg_catalog.cardinality(v_donor_ids) > 1 THEN
    RAISE EXCEPTION 'Multiple donor records for this account'
      USING ERRCODE = '21000', HINT = 'multiple_donor_records';
  END IF;
  IF pg_catalog.cardinality(v_donor_ids) <> 1 THEN
    RAISE EXCEPTION 'Donor profile not found'
      USING ERRCODE = 'P0002';
  END IF;
  v_donor_id := v_donor_ids[1];

  PERFORM 1
     FROM public.donors AS d
    WHERE d.tenant_id = p_tenant_id
      AND d.id = v_donor_id
      FOR UPDATE;

  SELECT p.id, p.first_name, p.last_name, p.full_name
    INTO v_profile_id, v_first_name, v_last_name, v_full_name
    FROM public.profiles AS p
   WHERE p.user_id = v_user_id OR p.id = v_user_id
   ORDER BY (p.user_id IS NOT DISTINCT FROM v_user_id) DESC
   LIMIT 1
     FOR UPDATE;

  v_donor_fields := v_donor_patch - 'avatar_asset_id';

  IF v_donor_patch ? 'avatar_asset_id' THEN
    v_avatar_requested := TRUE;
    IF pg_catalog.jsonb_typeof(v_donor_patch -> 'avatar_asset_id') = 'null' THEN
      v_avatar_asset_id := NULL;
    ELSIF pg_catalog.jsonb_typeof(v_donor_patch -> 'avatar_asset_id') = 'string'
          AND (v_donor_patch ->> 'avatar_asset_id')
              ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_avatar_asset_id := (v_donor_patch ->> 'avatar_asset_id')::UUID;
      PERFORM 1
         FROM public.donor_avatar_uploads AS da
        WHERE da.tenant_id = p_tenant_id
          AND da.asset_id = v_avatar_asset_id
          AND da.donor_id = v_donor_id
          AND da.user_id = v_user_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'update_donor_portal_profile: the photo is not a finished upload of yours'
          USING ERRCODE = '22023', HINT = 'invalid_avatar_asset';
      END IF;
    ELSE
      RAISE EXCEPTION 'update_donor_portal_profile: the photo reference is not valid'
        USING ERRCODE = '22023', HINT = 'invalid_avatar_asset';
    END IF;
  END IF;

  IF v_profile_patch <> '{}'::JSONB THEN
    IF v_profile_id IS NULL THEN
      RAISE EXCEPTION 'Profile not found for this account'
        USING ERRCODE = 'P0002', HINT = 'profile_not_found';
    END IF;

    IF v_profile_patch ? 'first_name' OR v_profile_patch ? 'last_name' THEN
      IF COALESCE(v_first_name, '') !~ '\S'
         AND COALESCE(v_last_name, '') !~ '\S'
         AND COALESCE(v_full_name, '') ~ '\S' THEN
        v_name_words := pg_catalog.regexp_split_to_array(
          pg_catalog.regexp_replace(v_full_name, '^\s+|\s+$', '', 'g'),
          '\s+'
        );
        v_first_name := v_name_words[1];
        v_last_name := NULLIF(pg_catalog.array_to_string(v_name_words[2:], ' '), '');
      END IF;
      IF v_profile_patch ? 'first_name' THEN
        v_first_name := v_profile_patch ->> 'first_name';
      END IF;
      IF v_profile_patch ? 'last_name' THEN
        v_last_name := v_profile_patch ->> 'last_name';
      END IF;
      v_profile_patch := v_profile_patch || pg_catalog.jsonb_build_object(
        'first_name', v_first_name,
        'last_name', v_last_name,
        'full_name', NULLIF(
          pg_catalog.concat_ws(
            ' ',
            NULLIF(pg_catalog.regexp_replace(v_first_name, '^\s+|\s+$', '', 'g'), ''),
            NULLIF(pg_catalog.regexp_replace(v_last_name, '^\s+|\s+$', '', 'g'), '')
          ),
          ''
        )
      );
    END IF;

    UPDATE public.profiles AS p
       SET first_name = CASE WHEN v_profile_patch ? 'first_name' THEN v_profile_patch->>'first_name' ELSE p.first_name END,
           last_name = CASE WHEN v_profile_patch ? 'last_name' THEN v_profile_patch->>'last_name' ELSE p.last_name END,
           full_name = CASE WHEN v_profile_patch ? 'full_name' THEN v_profile_patch->>'full_name' ELSE p.full_name END,
           display_name = CASE WHEN v_profile_patch ? 'display_name' THEN v_profile_patch->>'display_name' ELSE p.display_name END,
           phone = CASE WHEN v_profile_patch ? 'phone' THEN v_profile_patch->>'phone' ELSE p.phone END,
           updated_at = v_now
     WHERE p.id = v_profile_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'Profile not found for this account'
        USING ERRCODE = 'P0002', HINT = 'profile_not_found';
    END IF;
  END IF;

  IF v_donor_fields <> '{}'::JSONB THEN
    UPDATE public.donors AS d
       SET name = CASE WHEN v_donor_fields ? 'name' THEN v_donor_fields->>'name' ELSE d.name END,
           phone = CASE WHEN v_donor_fields ? 'phone' THEN v_donor_fields->>'phone' ELSE d.phone END,
           mobile = CASE WHEN v_donor_fields ? 'mobile' THEN v_donor_fields->>'mobile' ELSE d.mobile END,
           preferred_contact = CASE WHEN v_donor_fields ? 'preferred_contact' THEN v_donor_fields->>'preferred_contact' ELSE d.preferred_contact END,
           location = CASE WHEN v_donor_fields ? 'location' THEN v_donor_fields->>'location' ELSE d.location END,
           address = CASE
             WHEN v_donor_fields ? 'address' THEN
               CASE WHEN pg_catalog.jsonb_typeof(v_donor_fields->'address') = 'null' THEN NULL ELSE v_donor_fields->'address' END
             ELSE d.address
           END,
           giving_preferences = CASE
             WHEN v_donor_fields ? 'giving_preferences' THEN
               CASE WHEN pg_catalog.jsonb_typeof(v_donor_fields->'giving_preferences') = 'null' THEN NULL ELSE v_donor_fields->'giving_preferences' END
             ELSE d.giving_preferences
           END,
           receipt_email_frequency = CASE WHEN v_donor_fields ? 'receipt_email_frequency' THEN v_donor_fields->>'receipt_email_frequency' ELSE d.receipt_email_frequency END,
           default_update_frequency = CASE WHEN v_donor_fields ? 'default_update_frequency' THEN v_donor_fields->>'default_update_frequency' ELSE d.default_update_frequency END,
           preferred_language = CASE WHEN v_donor_fields ? 'preferred_language' THEN v_donor_fields->>'preferred_language' ELSE d.preferred_language END,
           do_not_contact = CASE WHEN v_donor_fields ? 'do_not_contact' THEN (v_donor_fields->>'do_not_contact')::BOOLEAN ELSE d.do_not_contact END,
           do_not_email = CASE WHEN v_donor_fields ? 'do_not_email' THEN (v_donor_fields->>'do_not_email')::BOOLEAN ELSE d.do_not_email END,
           updated_at = v_now
     WHERE d.tenant_id = p_tenant_id
       AND d.id = v_donor_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'Donor profile not found'
        USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF v_avatar_requested THEN
    BEGIN
      v_avatar_result := public.set_donor_avatar(p_tenant_id, v_avatar_asset_id);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE EXCEPTION 'update_donor_portal_profile: the photo is not a finished upload of yours'
        USING ERRCODE = '22023', HINT = 'invalid_avatar_asset';
    END;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', p_tenant_id,
    'donor_id', v_donor_id,
    'profile_id', v_profile_id
  ) || CASE
    WHEN v_avatar_requested THEN pg_catalog.jsonb_build_object(
      'avatar_url', v_avatar_result -> 'avatar_url'
    )
    ELSE '{}'::JSONB
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.update_donor_portal_profile(UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_donor_portal_profile(UUID, JSONB, JSONB)
  TO authenticated;

-- =============================================================================
-- 5. Applied corrections on the worker's own legacy gifts (audit 3 H5), so
--    Home and Analytics count the same effective money as staff Reports.
--    Only the effective money facts leave: amount, currency, fund, worker,
--    payment status and designation lines without their staff memo. A worker
--    id that is not the caller's own leaves as null, its amount kept. A
--    designationLines value that is not an array does not leave at all
--    (audit C1 G5). Reason, actor and source surface never do.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.missionary_own_legacy_adjustments(
  p_donation_ids UUID[]
)
RETURNS TABLE(
  id UUID,
  donation_id UUID,
  status TEXT,
  effective_values JSONB,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  IF p_donation_ids IS NULL OR pg_catalog.cardinality(p_donation_ids) = 0 THEN
    RETURN;
  END IF;
  IF pg_catalog.cardinality(p_donation_ids) > 1000 THEN
    RAISE EXCEPTION 'missionary_own_legacy_adjustments: at most 1000 gifts per call'
      USING ERRCODE = '22023', HINT = 'too_many_donation_ids';
  END IF;

  RETURN QUERY
  SELECT adj.id,
         adj.donation_id,
         adj.status,
         (
           SELECT COALESCE(
                    pg_catalog.jsonb_object_agg(
                      kv.key,
                      CASE
                        WHEN kv.key = 'missionaryId'
                             AND kv.value IS DISTINCT FROM pg_catalog.to_jsonb(v_scope.worker_id::TEXT) THEN 'null'::JSONB
                        WHEN kv.key = 'designationLines'
                             AND pg_catalog.jsonb_typeof(kv.value) = 'array' THEN (
                          SELECT COALESCE(
                                   pg_catalog.jsonb_agg(
                                     (
                                       SELECT COALESCE(
                                                pg_catalog.jsonb_object_agg(
                                                  line_kv.key,
                                                  CASE
                                                    WHEN line_kv.key = 'missionaryId'
                                                         AND line_kv.value IS DISTINCT FROM pg_catalog.to_jsonb(v_scope.worker_id::TEXT) THEN 'null'::JSONB
                                                    ELSE line_kv.value
                                                  END
                                                ),
                                                '{}'::JSONB
                                              )
                                         FROM pg_catalog.jsonb_each(
                                                CASE
                                                  WHEN pg_catalog.jsonb_typeof(line.value) = 'object' THEN line.value
                                                  ELSE '{}'::JSONB
                                                END
                                              ) AS line_kv
                                        WHERE line_kv.key IN ('id', 'amountCents', 'fundId', 'missionaryId')
                                     )
                                     ORDER BY line.ordinality
                                   ),
                                   '[]'::JSONB
                                 )
                            FROM pg_catalog.jsonb_array_elements(kv.value)
                                 WITH ORDINALITY AS line(value, ordinality)
                        )
                        ELSE kv.value
                      END
                    ),
                    '{}'::JSONB
                  )
             FROM pg_catalog.jsonb_each(
                    CASE
                      WHEN pg_catalog.jsonb_typeof(adj.effective_values) = 'object' THEN adj.effective_values
                      ELSE '{}'::JSONB
                    END
                  ) AS kv
            WHERE kv.key IN ('amountCents', 'currency', 'fundId', 'missionaryId', 'paymentStatus', 'designationLines')
              AND (kv.key <> 'designationLines' OR pg_catalog.jsonb_typeof(kv.value) = 'array')
         ),
         adj.created_at
    FROM public.contribution_adjustments AS adj
    JOIN public.donations AS gift
      ON gift.tenant_id = adj.tenant_id
     AND gift.id = adj.donation_id
   WHERE adj.tenant_id = v_scope.tenant_id
     AND adj.status = 'applied'
     AND adj.donation_id = ANY (p_donation_ids)
     AND gift.missionary_id = v_scope.worker_id
     AND gift.intake_format = 'legacy_header'
   ORDER BY adj.created_at ASC, adj.id ASC;
END;
$$;

ALTER FUNCTION public.missionary_own_legacy_adjustments(UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_legacy_adjustments(UUID[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_legacy_adjustments(UUID[])
  TO authenticated;

-- =============================================================================
-- 6. Every year the signed-in donor gave in (audit 3 M7), by the same rule
--    as donor_annual_activity, so statement years do not depend on the
--    recent-gift window.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.donor_own_giving_years()
RETURNS TABLE(giving_year INTEGER)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT DISTINCT years.y
    FROM (
      SELECT pg_catalog.date_part('year', legacy.gift_date::DATE)::INTEGER AS y
        FROM public.donations AS legacy
       WHERE legacy.tenant_id = v_scope.tenant_id
         AND legacy.donor_id = v_scope.donor_id
         AND legacy.intake_format = 'legacy_header'
         AND pg_catalog.lower(legacy.status) IN ('completed', 'succeeded', 'success', 'refunded')
         AND legacy.gift_date IS NOT NULL
         AND NOT EXISTS (
           SELECT 1
             FROM public.posted_gifts AS linked
            WHERE linked.tenant_id = legacy.tenant_id
              AND linked.donation_id = legacy.id
         )
      UNION
      SELECT pg_catalog.date_part('year', posted.gift_date)::INTEGER
        FROM public.posted_gifts AS posted
       WHERE posted.tenant_id = v_scope.tenant_id
         AND posted.donor_id = v_scope.donor_id
         AND posted.gift_date IS NOT NULL
         AND NOT EXISTS (
           SELECT 1
             FROM public.posted_gift_successors AS successor
            WHERE successor.tenant_id = posted.tenant_id
              AND successor.posted_gift_id = posted.id
              AND successor.action = 'imported_void'
         )
    ) AS years
   WHERE years.y BETWEEN 2000 AND pg_catalog.date_part('year', CURRENT_DATE)::INTEGER + 1
   ORDER BY years.y DESC;
END;
$$;

ALTER FUNCTION public.donor_own_giving_years() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.donor_own_giving_years()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.donor_own_giving_years()
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
