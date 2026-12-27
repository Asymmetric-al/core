-- ISM-07 (AL-3339): a donor's privacy switch keeps the rest of
-- giving_preferences.
--
-- Expand-only. public.update_donor_portal_profile(uuid, jsonb, jsonb) is
-- replaced in place with the same signature, owner, security, search path and
-- EXECUTE grants (authenticated only). One thing changes: the donor patch's
-- giving_preferences is merged key by key into the stored object instead of
-- replacing it. The portal reads back only defaultAnonymousToRecipient and
-- defaultAnonymousToPublic (the field-policy manifest gives the donor no other
-- access to the column), so a donor may write only those two keys, each a
-- boolean. Anything else (another key, a non-boolean value, null, or a
-- non-object) is refused with 22023 / invalid_giving_preferences and nothing
-- is saved. A stored value that is not an object is read by no reader, and the
-- merge starts from an empty object in its place. Before this change, "Show my
-- name" replaced the whole column with the redacted pair and erased every
-- other key, such as the seed's causes and preferred_channel.
--
-- Install this function before deploying the portal. It accepts both the
-- running release's pair of visibility booleans and a single changed key.
--
-- Check begins
-- SELECT
--   pg_catalog.pg_get_functiondef('public.update_donor_portal_profile(uuid,jsonb,jsonb)'::regprocedure) LIKE '%invalid_giving_preferences%END || v_giving_patch%' AS merges_visibility_only,
--   pg_catalog.pg_get_functiondef('public.update_donor_portal_profile(uuid,jsonb,jsonb)'::regprocedure) LIKE '%invalid_avatar_asset%' AS atomic_profile_save,
--   pg_catalog.has_function_privilege('authenticated', 'public.update_donor_portal_profile(uuid,jsonb,jsonb)', 'EXECUTE') AS authenticated_executes,
--   NOT pg_catalog.has_function_privilege('anon', 'public.update_donor_portal_profile(uuid,jsonb,jsonb)', 'EXECUTE') AS anon_refused;
-- Check ends
--
-- Down: roll back the application only. Keep this function and its grants
-- installed and run the check above. An already-open settings page can
-- still submit one key through either API version. Restoring the old
-- whole-object write would erase the donor's public anonymity choice.
-- If the database needs a correction, ship a forward migration that keeps
-- the locked merge and the two-key allowlist.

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
  v_giving_patch JSONB;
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

  IF v_donor_fields ? 'giving_preferences' THEN
    v_giving_patch := v_donor_fields -> 'giving_preferences';
    IF pg_catalog.jsonb_typeof(v_giving_patch) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'update_donor_portal_profile: giving preferences accept only the two visibility choices'
        USING ERRCODE = '22023', HINT = 'invalid_giving_preferences';
    END IF;
    IF EXISTS (
         SELECT 1
           FROM pg_catalog.jsonb_each(v_giving_patch) AS e(key, value)
          WHERE e.key NOT IN ('defaultAnonymousToRecipient', 'defaultAnonymousToPublic')
             OR pg_catalog.jsonb_typeof(e.value) IS DISTINCT FROM 'boolean'
       ) THEN
      RAISE EXCEPTION 'update_donor_portal_profile: giving preferences accept only the two visibility choices'
        USING ERRCODE = '22023', HINT = 'invalid_giving_preferences';
    END IF;
  END IF;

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
               CASE
                 WHEN pg_catalog.jsonb_typeof(d.giving_preferences) = 'object' THEN d.giving_preferences
                 ELSE '{}'::JSONB
               END || v_giving_patch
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
