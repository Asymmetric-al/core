-- AL-3632. A donor's gift list no longer carries mission_field, and a
-- missionary's own profile save no longer sets it.
--
-- public.donor_own_donations(integer, integer) returned mission_field in the
-- worker object of each gift. No donor or missionary screen reads it there.
-- The key is gone from both forms of that object, for a publishable worker
-- and for a withheld one. Every other key and its value is that of
-- 20270151010000.
--
-- public.update_own_profile(uuid, jsonb, jsonb) stored mission_field from the
-- missionary patch, while public.field_policies says a missionary may not
-- edit it (20261005050728). The key now gets the answer the function gives
-- any other field a missionary may not save directly: 42501, nothing written.
-- The rest is that of 20270138010000. Staff do not use this function for a
-- worker's record, so nothing changes for them.
--
-- Both keep their signature, result type, owner, marks and grants, which are
-- restated below. No row is rewritten and no table is locked. The running
-- release reads the gift list without the key, and no screen sends the field.
--
-- Read-only check:
-- Check begins
-- SELECT pg_catalog.pg_get_functiondef('public.donor_own_donations(integer,integer)'::regprocedure) NOT LIKE '%mission_field%'
--   AND pg_catalog.pg_get_functiondef('public.update_own_profile(uuid,jsonb,jsonb)'::regprocedure) NOT LIKE '%mission_field%'
--   AND pg_catalog.has_function_privilege('authenticated', 'public.donor_own_donations(integer,integer)', 'EXECUTE')
--   AND NOT pg_catalog.has_function_privilege('anon', 'public.donor_own_donations(integer,integer)', 'EXECUTE')
--   AND pg_catalog.has_function_privilege('authenticated', 'public.update_own_profile(uuid,jsonb,jsonb)', 'EXECUTE')
--   AND NOT pg_catalog.has_function_privilege('anon', 'public.update_own_profile(uuid,jsonb,jsonb)', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: run rollback_20270268170000_al3632_gift_list_unused_field.sql as the
-- migrating postgres role. It restores both functions. The application works
-- with either, so it can stay.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.donor_own_donations(
  p_limit INTEGER DEFAULT 20,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
  v_profile JSONB;
  v_rows JSONB;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL THEN
    RETURN '[]'::JSONB;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'id', pr.id,
           'email', pr.email,
           'first_name', pr.first_name,
           'last_name', pr.last_name,
           'full_name', pr.full_name,
           'display_name', pr.display_name,
           'avatar_url', pr.avatar_url
         )
    INTO v_profile
    FROM public.profiles AS pr
   WHERE pr.user_id = v_scope.user_id
      OR pr.id = v_scope.user_id
   ORDER BY (pr.user_id IS NOT DISTINCT FROM v_scope.user_id) DESC
   LIMIT 1;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(row_obj ORDER BY created_at DESC, id),
    '[]'::JSONB
  )
    INTO v_rows
    FROM (
      SELECT d.id,
             d.created_at,
             pg_catalog.jsonb_build_object(
               'id', d.id,
               'tenant_id', d.tenant_id,
               'donor_id', d.donor_id,
               'missionary_id', d.missionary_id,
               'fund_id', d.fund_id,
               'amount', d.amount,
               'refund_amount', d.refund_amount,
               'currency', d.currency,
               'status', d.status,
               'donation_type', d.donation_type,
               'payment_method', d.payment_method,
               'is_recurring', d.is_recurring,
               'recurring_interval', d.recurring_interval,
               'gift_date', d.gift_date,
               'processed_at', d.processed_at,
               'completed_at', d.completed_at,
               'failed_at', d.failed_at,
               'refunded_at', d.refunded_at,
               'is_anonymous', d.is_anonymous,
               'intake_format', d.intake_format,
               'created_at', d.created_at,
               'updated_at', d.updated_at,
               'donor', pg_catalog.jsonb_build_object(
                 'id', v_scope.donor_id,
                 'profile', v_profile
               ),
               'missionary', CASE
                 WHEN m.id IS NOT NULL AND public.worker_is_publishable(m) THEN pg_catalog.jsonb_build_object(
                   'id', m.id,
                   'tenant_id', m.tenant_id,
                   'worker_public_profile', public.worker_public_profile(m),
                   'funding_goal', m.funding_goal,
                   'current_funding', m.current_funding,
                   'created_at', m.created_at,
                   'updated_at', m.updated_at,
                   'worker_public_name', public.worker_public_name(m),
                   'profile', CASE
                     WHEN ml.user_id IS NOT NULL THEN pg_catalog.jsonb_build_object('id', ml.user_id)
                     ELSE NULL
                   END
                 )
                 WHEN m.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                   'id', m.id,
                   'tenant_id', NULL,
                   'worker_public_profile', NULL,
                   'funding_goal', NULL,
                   'current_funding', NULL,
                   'created_at', m.created_at,
                   'updated_at', m.updated_at,
                   'worker_public_name', public.worker_public_name(m),
                   'profile', NULL
                 )
                 ELSE NULL
               END
             ) AS row_obj
        FROM public.donations AS d
        LEFT JOIN public.missionaries AS m
          ON m.tenant_id = d.tenant_id
         AND m.id = d.missionary_id
        LEFT JOIN LATERAL (
          SELECT al.user_id
            FROM public.account_links AS al
           WHERE al.tenant_id = m.tenant_id
             AND al.party_id = m.party_id
           ORDER BY al.created_at, al.user_id
           LIMIT 1
        ) AS ml ON m.id IS NOT NULL
       WHERE d.tenant_id = v_scope.tenant_id
         AND d.donor_id = v_scope.donor_id
         AND NOT (
           d.intake_format = 'line_based'
           AND EXISTS (
             SELECT 1
               FROM public.staged_gift_holds AS h
              WHERE h.tenant_id = d.tenant_id
                AND h.donation_id = d.id
                AND h.resolved_at IS NULL
                AND h.reason IN ('name_mismatch', 'possible_duplicate')
           )
         )
       ORDER BY d.created_at DESC, d.id
       LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 20), 200))
       OFFSET GREATEST(0, COALESCE(p_offset, 0))
    ) AS sub;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.donor_own_donations(INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.donor_own_donations(INTEGER, INTEGER)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.update_own_profile(
  p_tenant_id UUID,
  p_profile_patch JSONB DEFAULT '{}'::JSONB,
  p_missionary_patch JSONB DEFAULT '{}'::JSONB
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
  v_profile_patch JSONB := COALESCE(p_profile_patch, '{}'::JSONB);
  v_missionary_patch JSONB := COALESCE(p_missionary_patch, '{}'::JSONB);
  v_avatar_url TEXT;
  v_worker_ids UUID[];
  v_worker_id UUID;
  v_missionary public.missionaries;
  v_profile public.profiles;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF v_user_id IS NULL OR p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'update_own_profile: authentication and tenant are required'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.jsonb_typeof(v_profile_patch) IS DISTINCT FROM 'object'
     OR pg_catalog.jsonb_typeof(v_missionary_patch) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Profile patches must be JSON objects'
      USING ERRCODE = '22023';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_req_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL OR v_req_tenant_id IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'update_own_profile: active assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'update_own_profile: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.id = v_assignment_id
      AND m.tenant_id = p_tenant_id
      AND m.user_id = v_user_id
      AND m.is_active
      AND m.revoked_at IS NULL
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'update_own_profile: active assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_object_keys(v_profile_patch) AS k
     WHERE k NOT IN ('first_name', 'last_name', 'full_name', 'display_name', 'phone', 'avatar_url')
  ) THEN
    RAISE EXCEPTION 'Unsupported profile field'
      USING ERRCODE = '22023';
  END IF;

  IF v_profile_patch ? 'display_name' AND v_role = 'missionary'::authz.membership_role THEN
    RAISE EXCEPTION 'Missionary public display name must be submitted for review'
      USING ERRCODE = '42501';
  END IF;

  IF v_profile_patch ? 'avatar_url' THEN
    IF v_role = 'donor'::authz.membership_role THEN
      RAISE EXCEPTION 'Donor avatars must use set_donor_avatar'
        USING ERRCODE = '42501';
    END IF;
    IF v_role = 'missionary'::authz.membership_role THEN
      RAISE EXCEPTION 'Missionary profile photos must be submitted for review'
        USING ERRCODE = '42501';
    END IF;
    IF pg_catalog.jsonb_typeof(v_profile_patch -> 'avatar_url') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Image URL must be an uploaded avatar in your own profile folder'
        USING ERRCODE = '22023';
    END IF;
    v_avatar_url := v_profile_patch ->> 'avatar_url';
    IF v_avatar_url IS NOT NULL THEN
      IF v_avatar_url ~ '[?#\\]'
         OR v_avatar_url ~* '%2e|%2f|%5c'
         OR v_avatar_url ~ '/\.{1,2}(/|$)'
         OR v_avatar_url !~ (
           '^https?://[^/?#@\\]+/storage/v1/object/public/profiles/avatars/'
           || p_tenant_id::TEXT || '/' || v_user_id::TEXT || '/[^/]+(/[^/]+)*$'
         ) THEN
        RAISE EXCEPTION 'Image URL must be an uploaded avatar in your own profile folder'
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  IF v_missionary_patch <> '{}'::JSONB THEN
    IF v_role IS DISTINCT FROM 'missionary'::authz.membership_role THEN
      RAISE EXCEPTION 'Missionary profile fields require missionary access'
        USING ERRCODE = '42501';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_object_keys(v_missionary_patch) AS k
       WHERE k NOT IN ('phone', 'location', 'social_links')
    ) THEN
      RAISE EXCEPTION 'Missionary public profile fields must be submitted for review'
        USING ERRCODE = '42501';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('ministry_assignment_key'),
      pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user_id::TEXT)
    );

    SELECT COALESCE(pg_catalog.array_agg(worker.id ORDER BY worker.id), '{}'::UUID[])
      INTO v_worker_ids
      FROM public.missionaries AS worker
      JOIN public.account_links AS link
        ON link.tenant_id = worker.tenant_id
       AND link.party_id = worker.party_id
     WHERE worker.tenant_id = p_tenant_id
       AND link.user_id = v_user_id;

    IF pg_catalog.cardinality(v_worker_ids) <> 1 THEN
      RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
        USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
    END IF;
    v_worker_id := v_worker_ids[1];

    UPDATE public.missionaries AS missionary
       SET phone = CASE WHEN v_missionary_patch ? 'phone' THEN v_missionary_patch->>'phone' ELSE missionary.phone END,
           location = CASE WHEN v_missionary_patch ? 'location' THEN v_missionary_patch->>'location' ELSE missionary.location END,
           social_links = CASE
             WHEN v_missionary_patch ? 'social_links' THEN
               CASE WHEN pg_catalog.jsonb_typeof(v_missionary_patch->'social_links') = 'null' THEN NULL ELSE v_missionary_patch->'social_links' END
             ELSE missionary.social_links
           END,
           updated_at = v_now
     WHERE missionary.tenant_id = p_tenant_id
       AND missionary.id = v_worker_id
       AND EXISTS (
         SELECT 1
           FROM public.account_links AS link
          WHERE link.tenant_id = missionary.tenant_id
            AND link.party_id = missionary.party_id
            AND link.user_id = v_user_id
       )
    RETURNING missionary.* INTO v_missionary;

    IF v_missionary.id IS NULL THEN
      RAISE EXCEPTION 'The worker record changed during the write; nothing was written.'
        USING ERRCODE = '40001', HINT = 'worker_record_changed';
    END IF;
  END IF;

  SELECT p.*
    INTO v_profile
    FROM public.profiles AS p
   WHERE p.user_id = v_user_id OR p.id = v_user_id
   ORDER BY (p.user_id IS NOT DISTINCT FROM v_user_id) DESC
   LIMIT 1
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_profile_patch <> '{}'::JSONB THEN
    UPDATE public.profiles AS p
       SET first_name = CASE WHEN v_profile_patch ? 'first_name' THEN v_profile_patch->>'first_name' ELSE p.first_name END,
           last_name = CASE WHEN v_profile_patch ? 'last_name' THEN v_profile_patch->>'last_name' ELSE p.last_name END,
           full_name = CASE WHEN v_profile_patch ? 'full_name' THEN v_profile_patch->>'full_name' ELSE p.full_name END,
           display_name = CASE WHEN v_profile_patch ? 'display_name' THEN v_profile_patch->>'display_name' ELSE p.display_name END,
           phone = CASE WHEN v_profile_patch ? 'phone' THEN v_profile_patch->>'phone' ELSE p.phone END,
           avatar_url = CASE WHEN v_profile_patch ? 'avatar_url' THEN v_profile_patch->>'avatar_url' ELSE p.avatar_url END,
           updated_at = v_now
     WHERE p.id = v_profile.id
    RETURNING p.* INTO v_profile;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'profile', pg_catalog.jsonb_build_object(
      'id', v_profile.id,
      'email', v_profile.email,
      'first_name', v_profile.first_name,
      'last_name', v_profile.last_name,
      'full_name', v_profile.full_name,
      'display_name', v_profile.display_name,
      'phone', v_profile.phone,
      'avatar_url', v_profile.avatar_url
    ),
    'missionary', CASE
      WHEN v_missionary.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
        'id', v_missionary.id,
        'phone', v_missionary.phone,
        'location', v_missionary.location,
        'tagline', v_missionary.tagline,
        'bio', v_missionary.bio,
        'cover_url', v_missionary.cover_url,
        'social_links', v_missionary.social_links
      )
      ELSE NULL
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_own_profile(UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_own_profile(UUID, JSONB, JSONB)
  TO authenticated;

COMMIT;
