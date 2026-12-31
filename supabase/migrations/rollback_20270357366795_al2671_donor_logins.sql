-- Down for 20270357366795_al2671_donor_logins.sql (AL-2671). Run it as the
-- migrating role, after the apps that create donor logins are rolled back.
--
-- It stops while a donor login exists, because the auth server does not know
-- such a donor's email address: without this table nobody could reach them and
-- they could not sign in. Addresses that were only reserved are dropped.
--
-- It restores five functions, takes back one expression in each of fourteen and
-- drops what the migration added. Owners and grants of the others are unchanged.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on auth.users, public.account_links,
-- authz.memberships and authz.platform_operators, for their triggers. Nothing
-- is scanned. Each wait is at most five seconds.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE auth.users IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.donor_logins IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
  IF EXISTS (SELECT 1 FROM private.donor_logins AS d WHERE d.user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Donor logins exist; this database cannot go back behind them.';
  END IF;
END $check$;

DROP TRIGGER keep_donor_login_address ON auth.users;
DROP TRIGGER keep_donor_login_home ON public.account_links;
DROP TRIGGER keep_donor_login_home ON authz.memberships;
DROP TRIGGER keep_donor_login_home ON authz.platform_operators;

DO $patch$
DECLARE
  p record;
  v_body text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('public.handle_new_user()',
     $q$    COALESCE((SELECT d.mailbox FROM private.donor_logins AS d
               WHERE d.login_address = new.email), new.email),
$q$,
     $q$    new.email,
$q$),
    ('public.tenant_member_directory(uuid)',
     $q$      COALESCE((SELECT d.mailbox FROM private.donor_logins AS d
                 WHERE d.user_id = m.user_id), u.email::text),$q$,
     $q$      u.email::text,$q$),
    ('private.finish_address_change_request(uuid,uuid,uuid,boolean,timestamptz)',
     $q$    RETURN 'refused';
  END IF;
  IF p_applied AND EXISTS (
       SELECT 1 FROM private.donor_logins AS d WHERE d.user_id = p_user_id) THEN
    BEGIN
      DELETE FROM private.donor_logins AS d
       WHERE d.tenant_id = v_change.tenant_id
         AND d.mailbox = v_change.new_email_normalized
         AND d.user_id IS NULL;
      UPDATE private.donor_logins AS d
         SET mailbox = v_change.new_email_normalized
       WHERE d.user_id = p_user_id
         AND d.tenant_id = v_change.tenant_id
         AND d.mailbox = v_change.current_email_normalized
         AND NOT private.login_address_taken(
               v_change.tenant_id, p_user_id, v_change.new_email_normalized);
      p_applied := FOUND;
    EXCEPTION WHEN unique_violation THEN
      p_applied := false;
    END;
  END IF;
  UPDATE private.login_address_changes AS c$q$,
     $q$    RETURN 'refused';
  END IF;
  UPDATE private.login_address_changes AS c$q$),
    ('private.record_address_change_side(uuid,text,uuid,bigint,timestamptz)',
     $q$  IF private.login_address_taken(
       v_change.tenant_id, v_change.user_id, v_change.new_email_normalized) THEN$q$,
     $q$  IF EXISTS (
       SELECT 1 FROM auth.users AS u
        WHERE u.email = v_change.new_email_normalized AND u.id <> v_change.user_id) THEN$q$),
    ('public.donor_account_addresses(text)',
     $q$m.user_id IN (SELECT private.login_by_email(p_email)
                       UNION ALL
                       SELECT d.user_id FROM private.donor_logins AS d
                        WHERE d.mailbox = public.normalize_email(p_email))
     AND m.user_id = private.login_by_email(m.tenant_id, p_email)$q$,
     $q$m.user_id = private.login_by_email(p_email)$q$),
    ('public.donor_account_addresses(text)',
     $q$private.login_mailbox(u.id), a.host$q$,
     $q$u.email::text, a.host$q$),
    ('public.organization_account_membership(uuid,text)',
     $q$private.login_by_email(p_tenant_id, p_email)$q$,
     $q$private.login_by_email(public.normalize_email(p_email))$q$),
    ('private.recurring_proof_target(uuid,uuid,uuid)',
     $q$private.login_by_email(p_tenant_id, v_norm) IS DISTINCT FROM p_user_id$q$,
     $q$private.login_by_email(v_norm) IS DISTINCT FROM p_user_id$q$),
    ('private.login_by_email(text)',
     $q$     AND NOT u.is_sso_user
     AND NOT EXISTS (SELECT 1 FROM private.donor_logins AS d WHERE d.user_id = u.id);$q$,
     $q$     AND u.is_sso_user IS NOT TRUE;$q$)
  ) AS v(target, old_text, new_text) LOOP
    v_body := pg_catalog.pg_get_functiondef(p.target::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, p.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_body, p.old_text, p.new_text);
  END LOOP;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  p record;
  v_body text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('tenant_guard.bind_sign_in(uuid,text,bytea,uuid)',
     $q$     AND NOT private.is_platform_operator(p_user_id)
     AND private.login_belongs(p_tenant_id, p_user_id);$q$,
     $q$     AND NOT private.is_platform_operator(p_user_id);$q$),
    ('tenant_guard.issue_account_claim_link(uuid,uuid,text,bytea,bytea,bytea)',
     $q$COALESCE(
          private.login_by_email(p_tenant_id, v_email), private.login_by_email(v_email)
        ) IS DISTINCT FROM p_user_id$q$,
     $q$private.login_by_email(v_email) IS DISTINCT FROM p_user_id$q$),
    ('tenant_guard.admit_recovery_recipient(uuid,bigint,text)',
     $q$v_user := private.login_by_email(p_tenant_id, p_email);$q$,
     $q$v_user := private.login_by_email(p_email);$q$),
    ('tenant_guard.issue_address_change(uuid,bigint,text,uuid,text,text,text,bytea,bytea,text,bytea,bytea,integer,boolean,bigint)',
     $q$private.login_on_surface(p_tenant_id, p_surface, v_current) IS DISTINCT FROM p_user_id$q$,
     $q$private.login_by_email(v_current) IS DISTINCT FROM p_user_id$q$),
    ('tenant_guard.issue_protected_link(uuid,bigint,text,text,uuid,text,text,bytea,bytea,integer)',
     $q$COALESCE(
          private.login_on_surface(p_tenant_id, p_surface, v_email),
          CASE WHEN p_kind = 'registration' THEN private.login_by_email(v_email) END
        ) IS DISTINCT FROM v_recipient$q$,
     $q$private.login_by_email(v_email) IS DISTINCT FROM v_recipient$q$),
    ('tenant_guard.admit_link_recipient(uuid,bigint,text,text,text)',
     $q$v_user := private.login_on_surface(p_tenant_id, p_surface, p_email);$q$,
     $q$v_user := private.login_by_email(p_email);$q$)
  ) AS v(target, old_text, new_text) LOOP
    v_body := pg_catalog.pg_get_functiondef(p.target::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, p.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_body, p.old_text, p.new_text);
  END LOOP;
END $patch$;

CREATE OR REPLACE FUNCTION tenant_guard.start_account_claim(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user UUID;
  v_request_tenant_id UUID;
  v_email TEXT;
  v_donor RECORD;
  v_outcome TEXT;
  v_claim UUID;
  v_superseded INTEGER := 0;
  v_membership_busy BOOLEAN := false;
BEGIN
  v_user := tenant_guard.caller_id();
  IF v_user IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'received');
  END IF;

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('status', 'received');
  END IF;
  PERFORM tenant_guard.enter(p_tenant_id);

  BEGIN
    PERFORM 1
       FROM authz.memberships AS m
      WHERE m.tenant_id = p_tenant_id
        AND m.user_id = v_user
      ORDER BY m.id
        FOR SHARE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    v_membership_busy := true;
  END;

  v_email := private.login_confirmed_email(v_user);
  IF v_membership_busy THEN
    v_outcome := 'claim_already_open';
  ELSIF v_email IS NULL THEN
    v_outcome := 'email_not_confirmed';
  ELSIF private.is_platform_operator(v_user) THEN
    v_outcome := 'platform_operator';
  ELSIF EXISTS (
    SELECT 1 FROM public.account_links AS al
     WHERE al.tenant_id = p_tenant_id AND al.user_id = v_user
  ) THEN
    v_outcome := 'caller_already_linked';
  ELSIF NOT pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtext('donor_party_writer'),
    pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user::TEXT)
  ) THEN
    v_outcome := 'claim_already_open';
  ELSE
    BEGIN
      PERFORM 1
         FROM public.account_claim_requests AS c
        WHERE c.tenant_id = p_tenant_id
          AND c.requested_by = v_user
          AND c.status = 'pending'
          AND c.token_redeemed_at IS NULL
        ORDER BY c.id
          FOR UPDATE NOWAIT;
      UPDATE public.account_claim_requests AS c
         SET status = 'expired',
             resolved_at = pg_catalog.now(),
             updated_at = pg_catalog.now()
       WHERE c.tenant_id = p_tenant_id
         AND c.requested_by = v_user
         AND c.status = 'pending'
         AND c.token_redeemed_at IS NULL;
      GET DIAGNOSTICS v_superseded = ROW_COUNT;
    EXCEPTION WHEN lock_not_available THEN
      v_outcome := 'claim_already_open';
    END;

    IF v_outcome IS NULL THEN
      SELECT * INTO v_donor FROM private.account_claim_donor(p_tenant_id, v_email, v_user);
      IF NOT FOUND THEN
        v_outcome := 'no_matching_donor';
      ELSIF v_donor.linked THEN
        v_outcome := 'donor_already_linked';
      ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
        v_outcome := 'email_unproven';
      ELSE
        BEGIN
          PERFORM 1
             FROM public.parties AS p
            WHERE p.tenant_id = p_tenant_id
              AND p.id = v_donor.party_id
              FOR UPDATE NOWAIT;
          SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_donor.donor_id, v_user);
          IF NOT FOUND OR v_donor.email_normalized IS DISTINCT FROM v_email THEN
            v_outcome := 'no_matching_donor';
          ELSIF v_donor.linked THEN
            v_outcome := 'donor_already_linked';
          ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
            v_outcome := 'email_unproven';
          ELSE
            INSERT INTO public.account_claim_requests (
              tenant_id, donor_id, email, requested_by, status, match_type, match_confidence
            )
            VALUES (p_tenant_id, v_donor.donor_id, v_email, v_user, 'pending', 'confirmed_email', 'exact')
            RETURNING id INTO v_claim;
            v_outcome := 'claim_opened';
          END IF;
        EXCEPTION WHEN unique_violation OR lock_not_available THEN
          v_claim := NULL;
          v_outcome := 'claim_already_open';
        END;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id, v_user, 'account_claim_started', 'account_claim', v_claim::TEXT,
    pg_catalog.jsonb_build_object('outcome', v_outcome, 'superseded', v_superseded)
  );

  RETURN pg_catalog.jsonb_build_object('status', 'received');
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.redeem_account_claim(p_tenant_id uuid, p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user UUID;
  v_request_tenant_id UUID;
  v_found RECORD;
  v_known BOOLEAN;
  v_target_party UUID;
  v_target_email TEXT;
  v_claim RECORD;
  v_donor RECORD;
  v_email TEXT;
  v_reason TEXT;
  v_link UUID;
  v_other_party UUID;
BEGIN
  IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The claim''s redemption runs only at READ COMMITTED.';
  END IF;

  v_user := tenant_guard.caller_id();
  IF v_user IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  IF p_token IS NULL OR (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  PERFORM tenant_guard.enter(p_tenant_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('donor_party_writer'),
    pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user::TEXT)
  );

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = p_tenant_id
      AND m.user_id = v_user
    ORDER BY m.id
      FOR UPDATE;

  SELECT c.id, c.donor_id
    INTO v_found
    FROM public.account_claim_requests AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.token_sha256 = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
  v_known := FOUND;

  IF v_known THEN
    SELECT d.party_id, d.email_normalized
      INTO v_target_party, v_target_email
      FROM private.account_claim_donor_by_id(p_tenant_id, v_found.donor_id, v_user) AS d;
    IF v_target_email IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('donor_email_writer'),
        pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_target_email)
      );
    END IF;
    PERFORM 1
       FROM public.parties AS p
      WHERE p.tenant_id = p_tenant_id
        AND p.id = v_target_party
        FOR UPDATE;
    SELECT c.id, c.donor_id, c.email_normalized, c.requested_by, c.status, c.token_expires_at,
           c.token_redeemed_at, c.donor_email_at_issue, c.donor_email_revision_at_issue
      INTO v_claim
      FROM public.account_claim_requests AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.id = v_found.id
     FOR UPDATE;
  END IF;

  IF NOT v_known THEN
    v_reason := 'unknown_token';
  ELSIF v_claim.token_redeemed_at IS NOT NULL THEN
    v_reason := 'already_redeemed';
  ELSIF v_claim.token_expires_at <= pg_catalog.clock_timestamp() THEN
    v_reason := 'expired';
  ELSIF v_claim.requested_by IS DISTINCT FROM v_user THEN
    v_reason := 'wrong_user';
  ELSIF v_claim.status <> 'pending' THEN
    v_reason := 'not_pending';
  ELSIF private.is_platform_operator(v_user) THEN
    v_reason := 'platform_operator';
  ELSE
    v_email := private.login_confirmed_email(v_user);
    IF v_email IS NULL THEN
      v_reason := 'login_not_confirmed';
    ELSIF v_email IS DISTINCT FROM v_claim.email_normalized THEN
      v_reason := 'login_email_changed';
    ELSE
      SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_claim.donor_id, v_user);
      IF NOT FOUND
         OR v_claim.donor_email_at_issue IS NULL
         OR v_claim.donor_email_revision_at_issue IS NULL
         OR v_donor.email_normalized IS DISTINCT FROM v_claim.donor_email_at_issue
         OR v_donor.email_revision IS DISTINCT FROM v_claim.donor_email_revision_at_issue THEN
        v_reason := 'contact_changed';
      ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
        v_reason := 'email_unproven';
      ELSIF v_donor.linked THEN
        v_reason := 'donor_already_linked';
      ELSIF private.account_claim_other_giver(p_tenant_id, v_donor.donor_id, v_donor.email_normalized, v_user) THEN
        v_reason := 'other_giver';
      ELSE
        v_other_party := private.login_party(p_tenant_id, v_user);
        IF v_other_party IS NOT NULL AND v_other_party IS DISTINCT FROM v_donor.party_id THEN
          PERFORM private.record_claim_merge_candidate(p_tenant_id, v_donor.donor_id, v_other_party);
        END IF;
        IF EXISTS (
          SELECT 1 FROM public.account_links AS al
           WHERE al.tenant_id = p_tenant_id AND al.user_id = v_user
        ) THEN
          v_reason := 'caller_already_linked';
        ELSIF v_other_party IS NOT NULL AND v_other_party IS DISTINCT FROM v_donor.party_id THEN
          v_reason := 'caller_has_other_party';
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_reason IS NULL THEN
    INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
    VALUES (p_tenant_id, v_user, v_donor.party_id, 'account_claim')
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_link;
    IF v_link IS NULL THEN
      v_reason := 'caller_already_linked';
    END IF;
  END IF;

  IF v_reason IS NOT NULL THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      p_tenant_id, v_user, 'account_claim_refused', 'account_claim', v_found.id::TEXT,
      pg_catalog.jsonb_build_object('reason', v_reason)
    );
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  UPDATE public.account_claim_requests AS c
     SET status = 'verified',
         token_redeemed_at = pg_catalog.now(),
         resolved_at = pg_catalog.now(),
         updated_at = pg_catalog.now()
   WHERE c.tenant_id = p_tenant_id
     AND c.id = v_claim.id;

  UPDATE authz.memberships AS m
     SET is_active = true,
         granted_by = v_user,
         updated_at = pg_catalog.now()
   WHERE m.user_id = v_user
     AND m.tenant_id = p_tenant_id
     AND m.role = 'donor'
     AND m.staff_role IS NULL;
  IF NOT FOUND THEN
    INSERT INTO authz.memberships (user_id, tenant_id, role, is_active, granted_by)
    VALUES (v_user, p_tenant_id, 'donor', true, v_user);
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id, v_user, 'account_claim_redeemed', 'account_claim', v_claim.id::TEXT,
    pg_catalog.jsonb_build_object('donor_id', v_claim.donor_id, 'party_id', v_donor.party_id)
  );

  RETURN pg_catalog.jsonb_build_object('status', 'linked');
END;
$function$;
DROP FUNCTION tenant_guard.reserve_donor_login(uuid, text, uuid, text);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.login_confirmed_email(p_user_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.normalize_email(u.email)
    FROM auth.users AS u
   WHERE u.id = p_user_id
     AND u.email_confirmed_at IS NOT NULL
     AND (pg_catalog.to_jsonb(u) ->> 'deleted_at') IS NULL;
$$;

CREATE OR REPLACE FUNCTION private.login_current_email(p_user_id uuid)
RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT u.email::text
    FROM auth.users AS u
   WHERE u.id = p_user_id
     AND pg_catalog.strpos(u.email, '@') > 0
$$;

CREATE OR REPLACE FUNCTION public.login_ids_at_address(p_email text)
RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.array_agg(u.id ORDER BY u.id), ARRAY[]::UUID[])
    FROM auth.users AS u
   WHERE public.normalize_email(u.email) = public.normalize_email(p_email);
$$;

DROP FUNCTION
  public.reserve_donor_login(text, uuid, text), private.reserve_donor_login(uuid, text),
  public.login_address_at(uuid, text),
  public.own_login_mailbox(), private.login_address_taken(uuid, uuid, text),
  private.login_belongs(uuid, uuid), private.login_on_surface(uuid, text, text),
  private.login_by_email(uuid, text), private.login_has_donor_account(uuid, uuid),
  private.login_mailbox(uuid), private.keep_donor_login_address(), private.keep_donor_login_home();
DROP TABLE private.donor_logins;

NOTIFY pgrst, 'reload schema';
COMMIT;
