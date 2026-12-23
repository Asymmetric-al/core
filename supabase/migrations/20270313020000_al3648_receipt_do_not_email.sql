-- LOCK-REVIEWED: issue=AL-3648 The last statement updates public.donors once, only for donors marked do-not-email whose Party has a linked login and a usable address. Finding them blocks nobody. It locks those rows alone and the file commits right after it, so only another write to one of those donors waits. Everything before it replaces or creates functions.
-- AL-3648. A receipt is not emailed to a donor marked do-not-email, and a
-- donor's "News and appeals" choice is an opt-out from news, not do-not-email.
--
-- The email consent gate decides who gets mail, in
-- packages/api/src/email/consent.ts. Four things change here to agree with it.
--
-- 1. public.staff_receipt_delivery_states(uuid[], boolean) says that a stopped
--    receipt can be sent again only when do-not-email is off too. It looked at
--    do-not-contact and the hard suppressions only.
--
-- 2. public.update_donor_portal_profile(uuid, jsonb, jsonb) takes the donor's
--    choice as news_opt_out, a boolean in the donor patch.
--    true  writes one public.email_suppressions row for the donor's address:
--          unsubscribe, no list, source 'user'. A second time, or two at once,
--          leaves one row. do_not_email stays as it is. A donor without a usable
--          address is refused with 22023 / no_email_address.
--    false removes the unsubscribe with no list at that address and sets
--          do_not_email to false, as turning the switch on always did. It
--          leaves every bounce, complaint, manual block and opt-out from one
--          list, and do_not_contact.
--    Any other value is refused with 22023 / invalid_news_choice.
--    The release before this one sends the same choice as do_not_email. That key
--    is read as the news choice, so a donor can no longer set do_not_email here.
--
-- 3. public.donor_own_news_opt_out() is new. It tells the signed-in donor
--    whether that opt-out exists, as yes or no.
--
-- 4. The choices the switch stored before are converted, once, at the end of this
--    file. Until now the switch stored "off" as do_not_email, while its page said
--    that receipts always arrive, and no other command in Core sets that flag.
--    So each donor with do_not_email whose Party has an account link in that
--    organization, and who has a usable address, gets the opt-out from news
--    (unsubscribe, no list, source 'user') and do_not_email becomes false.
--    Their receipts keep coming, as they do today, and news stays off. Nobody
--    gets a mail they do not get now. Every other flagged donor stays as they
--    are: without a login they cannot have used the switch, and without an
--    address there is nothing to key.
--
-- private.donor_mail_key(uuid, uuid) is new and gives points 2, 3 and 4 the one
-- address: the donor's own if a receipt can be sent to it, else the profile
-- address of the one login linked to the Party, as the receipt sender chooses
-- (packages/api/src/giving/receipts.ts). If neither can be sent to, it takes
-- the first of the two that can be keyed. The key is
-- public.mail_suppression_key(text), as in the gate. Nobody but the owner may
-- run the helper.
--
-- No role gains a right on public.email_suppressions. The staff reader is
-- patched from its definition in the database, and the migration stops if the
-- text it replaces is not there exactly once. The profile command is written out
-- in full: it is the body of 20270255030000 with the news choice added.
-- Signatures, owner, marks and grants do not change. The migration sends nothing.
--
-- The release before this one keeps working. Its settings page does not read
-- the opt-out, so it shows the switch as on after a donor turned it off. The
-- opt-out is recorded all the same.
--
-- Read-only check:
-- Check begins
-- SELECT pg_catalog.pg_get_functiondef('public.staff_receipt_delivery_states(uuid[], boolean)'::regprocedure)
--     LIKE '%d.do_not_email IS NOT TRUE%'
--   AND pg_catalog.pg_get_functiondef('public.update_donor_portal_profile(uuid, jsonb, jsonb)'::regprocedure)
--     LIKE '%invalid_news_choice%'
--   AND pg_catalog.to_regprocedure('public.donor_own_news_opt_out()') IS NOT NULL
--   AND pg_catalog.to_regprocedure('private.donor_mail_key(uuid, uuid)') IS NOT NULL;
-- Check ends
-- Expected: true.
--
-- Down: rollback_20270313020000_al3648_receipt_do_not_email.sql, after the
-- application is rolled back.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
  v_target CONSTANT REGPROCEDURE := 'public.staff_receipt_delivery_states(uuid[], boolean)';
  v_before CONSTANT TEXT := 'AND d.do_not_contact IS NOT TRUE';
  v_after CONSTANT TEXT := 'AND d.do_not_contact IS NOT TRUE AND d.do_not_email IS NOT TRUE';
  v_definition TEXT := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_before)) <> 2 THEN
    RAISE EXCEPTION 'Expected exactly one "%" in %', v_before, v_target;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_before, v_after);
END
$patch$;

CREATE FUNCTION private.donor_mail_key(p_tenant_id UUID, p_donor_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT keyed.key
    FROM public.donors AS d
    CROSS JOIN LATERAL (VALUES
      (1, d.email),
      (2, (
        SELECT pg_catalog.max(p.email)
          FROM public.account_links AS a
          LEFT JOIN public.profiles AS p ON p.id = a.user_id
         WHERE (a.tenant_id, a.party_id) = (d.tenant_id, d.party_id)
        HAVING pg_catalog.count(*) = 1
      ))
    ) AS address(priority, value)
    CROSS JOIN LATERAL (
      SELECT public.mail_suppression_key(address.value) AS key
    ) AS keyed
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donor_id
     AND keyed.key IS NOT NULL
   ORDER BY (
       address.value = private.mail_bare_address(address.value)
       AND address.value = pg_catalog.normalize(address.value, 'NFKC')
     ) DESC,
     address.priority
   LIMIT 1
$$;

ALTER FUNCTION private.donor_mail_key(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_mail_key(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.donor_mail_key(UUID, UUID) IS
  'The suppression key of the address a donor is mailed at: their own, else the profile address of the one linked login. AL-3648.';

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
  v_news_choice JSONB;
  v_news_opt_out BOOLEAN;
  v_news_key TEXT;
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

  v_news_choice := COALESCE(v_donor_fields -> 'news_opt_out', v_donor_fields -> 'do_not_email');
  IF v_news_choice IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(v_news_choice) IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'update_donor_portal_profile: the news choice is on or off'
        USING ERRCODE = '22023', HINT = 'invalid_news_choice';
    END IF;
    v_news_opt_out := v_news_choice::BOOLEAN;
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
           do_not_email = CASE WHEN v_news_opt_out IS FALSE THEN FALSE ELSE d.do_not_email END,
           updated_at = v_now
     WHERE d.tenant_id = p_tenant_id
       AND d.id = v_donor_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'Donor profile not found'
        USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF v_news_opt_out IS NOT NULL THEN
    v_news_key := private.donor_mail_key(p_tenant_id, v_donor_id);
    IF v_news_opt_out AND v_news_key IS NULL THEN
      RAISE EXCEPTION 'update_donor_portal_profile: no email address for this donor'
        USING ERRCODE = '22023', HINT = 'no_email_address';
    END IF;
    IF v_news_opt_out THEN
      INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source)
      VALUES (p_tenant_id, v_news_key, 'unsubscribe', 'user')
      ON CONFLICT (tenant_id, email, suppression_type, group_id) DO NOTHING;
    ELSE
      DELETE FROM public.email_suppressions AS s
       WHERE s.tenant_id = p_tenant_id
         AND s.email = v_news_key
         AND s.suppression_type = 'unsubscribe'
         AND s.group_id IS NULL;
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

CREATE FUNCTION public.donor_own_news_opt_out()
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_assignment_id UUID;
  v_tenant_id UUID;
  v_role authz.membership_role;
BEGIN
  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_user_id IS NULL
     OR v_assignment_id IS NULL
     OR v_tenant_id IS NULL
     OR v_role IS DISTINCT FROM 'donor'::authz.membership_role THEN
    RAISE EXCEPTION 'donor_own_news_opt_out: active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.tenants AS t
     WHERE t.id = v_tenant_id
       AND t.status = 'active'
  ) THEN
    RAISE EXCEPTION 'donor_own_news_opt_out: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.account_links AS l
      JOIN public.donors AS d
        ON d.tenant_id = l.tenant_id
       AND d.party_id = l.party_id
      JOIN public.email_suppressions AS s
        ON s.tenant_id = d.tenant_id
       AND s.email = private.donor_mail_key(d.tenant_id, d.id)
     WHERE l.tenant_id = v_tenant_id
       AND l.user_id = v_user_id
       AND s.suppression_type = 'unsubscribe'
       AND s.group_id IS NULL
  );
END;
$$;

ALTER FUNCTION public.donor_own_news_opt_out() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.donor_own_news_opt_out()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_own_news_opt_out() TO authenticated;
COMMENT ON FUNCTION public.donor_own_news_opt_out() IS
  'Whether the signed-in donor opted out of news and appeals: an unsubscribe with no list at the address they are mailed at. It answers yes or no, never a row or an address. AL-3648.';

WITH stored AS MATERIALIZED (
  SELECT d.tenant_id, d.id, private.donor_mail_key(d.tenant_id, d.id) AS key
    FROM public.donors AS d
   WHERE d.do_not_email
     AND EXISTS (
       SELECT 1
         FROM public.account_links AS l
        WHERE l.tenant_id = d.tenant_id
          AND l.party_id = d.party_id
     )
   ORDER BY d.id
     FOR UPDATE OF d
), opted_out AS (
  INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source)
  SELECT DISTINCT s.tenant_id, s.key, 'unsubscribe', 'user'
    FROM stored AS s
   WHERE s.key IS NOT NULL
  ON CONFLICT (tenant_id, email, suppression_type, group_id) DO NOTHING
)
UPDATE public.donors AS d
   SET do_not_email = FALSE
  FROM stored AS s
 WHERE d.tenant_id = s.tenant_id
   AND d.id = s.id
   AND s.key IS NOT NULL;

COMMIT;
