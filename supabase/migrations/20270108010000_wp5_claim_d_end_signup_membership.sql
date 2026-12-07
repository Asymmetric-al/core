-- New logins receive a profile. Claim redemption grants a donor membership.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant UUID := COALESCE(
    (new.raw_app_meta_data->>'tenant_id')::uuid,
    '00000000-0000-0000-0000-000000000001'::uuid
  );
BEGIN
  INSERT INTO public.profiles (id, user_id, email, first_name, last_name, full_name, avatar_url, role, tenant_id)
  VALUES (
    new.id,
    new.id,
    new.email,
    new.raw_user_meta_data->>'first_name',
    new.raw_user_meta_data->>'last_name',
    COALESCE(
      new.raw_user_meta_data->>'full_name',
      TRIM(CONCAT(new.raw_user_meta_data->>'first_name', ' ', new.raw_user_meta_data->>'last_name'))
    ),
    new.raw_user_meta_data->>'avatar_url',
    'donor',
    v_tenant
  );

  RETURN new;
END;
$function$;

CREATE FUNCTION public.caller_has_donor_history()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $history$
  SELECT EXISTS (
    SELECT 1 FROM authz.memberships AS m
    WHERE m.user_id = (SELECT auth.uid()) AND m.role = 'donor' AND m.revoked_at IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM public.account_links AS l WHERE l.user_id = (SELECT auth.uid())
  );
$history$;
ALTER FUNCTION public.caller_has_donor_history() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.caller_has_donor_history() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.caller_has_donor_history() TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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

CREATE OR REPLACE FUNCTION tenant_guard.begin_checked_line_gift(p_tenant_id uuid, p_host text, p_entry_surface text, p_client_key text, p_lines jsonb, p_fee_cover bigint, p_payment_method text, p_is_anonymous boolean, p_source_code text, p_contact jsonb, p_actor jsonb, p_site_id uuid, p_repeat_check text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_now TIMESTAMPTZ;
  v_user UUID;
  v_key_digest TEXT;
  v_terms TEXT;
  v_want JSONB;
  v_check RECORD;
  v_decision_expires_at TIMESTAMPTZ;
  v_prior UUID;
  v_result JSONB;
  v_stale UUID;
  v_party UUID;
  v_donor UUID;
  v_donors INTEGER;
  v_address TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The checked intake runs only at READ COMMITTED.';
  END IF;

  IF (p_repeat_check IN ('clear', 'confirmed_repeat', 'confirmed_unchecked')) IS NOT TRUE THEN
    RAISE EXCEPTION 'repeat_check_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'The decision is clear, confirmed_repeat or confirmed_unchecked.';
  END IF;

  v_user := CASE WHEN (p_actor ->> 'user_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 THEN (p_actor ->> 'user_id')::UUID END;
  IF v_user IS NULL
     OR (p_client_key IS NOT NULL
         AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
         AND p_client_key !~ '[[:cntrl:]]') IS NOT TRUE THEN
    RAISE EXCEPTION 'actor_required'
      USING ERRCODE = '22023',
            DETAIL = 'A checked gift names the verified signed-in giver and a client key.';
  END IF;

  IF p_entry_surface IS DISTINCT FROM 'donor_account' THEN
    RAISE EXCEPTION 'actor_not_admitted'
      USING ERRCODE = '22023',
            DETAIL = 'A checked gift is a signed-in gift on Core.';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  IF private.lock_donor_assignment(p_tenant_id, v_user) IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex');
  v_terms := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'entry_surface', p_entry_surface, 'lines', p_lines, 'fee_cover', p_fee_cover
    )::TEXT, 'UTF8')), 'hex');

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('begin_line_gift:' || p_tenant_id::TEXT || ':' || v_key_digest, 0)
  );

  IF EXISTS (
       SELECT 1
         FROM public.donation_intake_requests AS r
        WHERE r.tenant_id = p_tenant_id
          AND r.key_digest = v_key_digest
     ) THEN
    RETURN tenant_guard.begin_line_gift(
      p_tenant_id, p_host, p_entry_surface, p_client_key, p_lines, p_fee_cover,
      p_payment_method, p_is_anonymous, p_source_code, p_contact, p_actor, p_site_id
    );
  END IF;

  IF p_repeat_check = 'clear' THEN
    IF EXISTS (
         SELECT 1
           FROM public.signed_in_repeat_checks AS s
          WHERE s.tenant_id = p_tenant_id
            AND s.key_digest = v_key_digest
       ) THEN
      RAISE EXCEPTION 'repeat_check_stale'
        USING ERRCODE = '22023',
              DETAIL = 'The last check of this key paused; check again.';
    END IF;

    PERFORM 1
       FROM public.payment_account_bindings AS b
      WHERE b.tenant_id = p_tenant_id
        AND b.livemode = false
        AND b.status IN ('pending', 'active', 'restricted')
        AND b.legal_entity_id = (
              SELECT COALESCE(f.legal_entity_id, m.legal_entity_id)
                FROM (SELECT CASE WHEN pg_catalog.jsonb_typeof(p_lines) = 'array'
                                  THEN p_lines -> 0 END AS line) AS l
                LEFT JOIN public.funds AS f
                  ON f.tenant_id = p_tenant_id
                 AND f.id = CASE WHEN (l.line ->> 'fund_id')
                                        ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                 THEN (l.line ->> 'fund_id')::UUID END
                LEFT JOIN public.missionaries AS m
                  ON m.tenant_id = p_tenant_id
                 AND m.id = CASE WHEN (l.line ->> 'missionary_id')
                                        ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                 THEN (l.line ->> 'missionary_id')::UUID END
            )
      ORDER BY b.id
        FOR SHARE OF b;

    IF pg_catalog.jsonb_typeof(p_lines) = 'array' THEN
      v_want := (
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(x.fund, x.worker, x.amount)
                                    ORDER BY x.fund NULLS FIRST, x.worker NULLS FIRST, x.amount)
          FROM (
            SELECT pg_catalog.lower(l.value ->> 'fund_id') AS fund,
                   pg_catalog.lower(l.value ->> 'missionary_id') AS worker,
                   CASE WHEN (l.value ->> 'amount') ~ '^[1-9][0-9]{0,11}$'
                        THEN (l.value ->> 'amount')::BIGINT END AS amount
              FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
          ) AS x
      );
    END IF;

    SELECT k.party_id
      INTO v_party
      FROM public.account_links AS k
     WHERE k.tenant_id = p_tenant_id
       AND k.user_id = v_user;
    IF v_party IS NOT NULL THEN
      SELECT pg_catalog.count(*)::INTEGER, (pg_catalog.array_agg(d.id))[1]
        INTO v_donors, v_donor
        FROM (
          SELECT o.id
            FROM public.donors AS o
           WHERE o.tenant_id = p_tenant_id
             AND o.party_id = v_party
           LIMIT 2
        ) AS d;
      IF v_donors > 1 THEN
        RAISE EXCEPTION 'repeat_check_stale'
          USING ERRCODE = '22023',
                DETAIL = 'The login''s Party holds more than one donor; check again.';
      END IF;
      IF v_donors <> 1 THEN
        v_donor := NULL;
      END IF;
    END IF;

    PERFORM 1
       FROM public.donation_saga_outbox AS o
       JOIN public.donations AS d
         ON d.tenant_id = o.tenant_id
        AND d.id = o.donation_id
       JOIN public.donation_intake_contacts AS c
         ON c.tenant_id = d.tenant_id
        AND c.donation_id = d.id
      WHERE o.tenant_id = p_tenant_id
        AND o.request_kind = 'create_payment'
        AND d.intake_format = 'line_based'
        AND d.created_at >= v_now - INTERVAL '24 hours'
        AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
      ORDER BY o.id
        FOR SHARE OF o;

    PERFORM 1
       FROM public.donations AS d
       JOIN public.donation_intake_contacts AS c
         ON c.tenant_id = d.tenant_id
        AND c.donation_id = d.id
      WHERE d.tenant_id = p_tenant_id
        AND d.intake_format = 'line_based'
        AND d.created_at >= v_now - INTERVAL '24 hours'
        AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
      ORDER BY d.id
        FOR SHARE OF d;

    SELECT d.id
      INTO v_stale
      FROM public.donations AS d
      JOIN public.donation_intake_contacts AS c
        ON c.tenant_id = d.tenant_id
       AND c.donation_id = d.id
     WHERE d.tenant_id = p_tenant_id
       AND d.intake_format = 'line_based'
       AND d.created_at >= v_now - INTERVAL '24 hours'
       AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
       AND (
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
                      pg_catalog.lower(i.fund_id::TEXT), pg_catalog.lower(i.missionary_id::TEXT), i.amount)
                    ORDER BY pg_catalog.lower(i.fund_id::TEXT) NULLS FIRST,
                             pg_catalog.lower(i.missionary_id::TEXT) NULLS FIRST, i.amount)
               FROM public.donation_intake_lines AS i
              WHERE i.tenant_id = d.tenant_id
                AND i.donation_id = d.id
                AND NOT i.is_fee_cover
           ) = v_want
       AND (
             ((d.status = 'completed'
               OR EXISTS (
                    SELECT 1 FROM public.payment_observations AS p
                     WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'succeeded')
               OR EXISTS (
                    SELECT 1 FROM public.payment_event_cases AS e
                     WHERE e.tenant_id = p_tenant_id AND e.donation_id = d.id
                       AND e.kind IN ('paid_after_abandon', 'paid_while_parked')))
              AND COALESCE(
                    LEAST(
                      (SELECT pg_catalog.min(p.provider_created_at)
                         FROM public.payment_observations AS p
                        WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'succeeded'),
                      (SELECT pg_catalog.min(COALESCE(v.event_created_at, e.created_at))
                         FROM public.payment_event_cases AS e
                         LEFT JOIN public.stripe_connect_events AS v
                           ON v.tenant_id = e.tenant_id AND v.id = e.event_id
                        WHERE e.tenant_id = p_tenant_id AND e.donation_id = d.id
                          AND e.kind IN ('paid_after_abandon', 'paid_while_parked'))),
                    d.created_at) >= v_now - INTERVAL '15 minutes')
          OR (d.status = 'processing'
              AND COALESCE(
                    (SELECT pg_catalog.max(p.provider_created_at)
                       FROM public.payment_observations AS p
                      WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'processing'),
                    d.created_at) >= v_now - INTERVAL '15 minutes')
          OR (d.stripe_payment_intent_id IS NULL
              AND d.created_at >= v_now - INTERVAL '15 minutes'
              AND EXISTS (
                    SELECT 1 FROM public.donation_saga_outbox AS o
                     WHERE o.tenant_id = p_tenant_id AND o.donation_id = d.id
                       AND o.request_kind = 'create_payment'
                       AND o.status IN ('sending', 'retry_wait', 'parked', 'dead_letter')))
           )
     ORDER BY d.id
     LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'repeat_check_stale'
        USING ERRCODE = '22023',
              DETAIL = 'A gift these terms repeat was recorded, or its send became unknown, after the check; check again.';
    END IF;
  ELSE
    SELECT s.actor_user_id, s.terms_digest, s.outcome, s.prior_donation_id, s.expires_at
      INTO v_check
      FROM public.signed_in_repeat_checks AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.key_digest = v_key_digest
       FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'repeat_check_missing'
        USING ERRCODE = '22023',
              DETAIL = 'No check of this key is waiting for a decision; check again.';
    END IF;
    IF (pg_catalog.clock_timestamp() < v_check.expires_at) IS NOT TRUE THEN
      RAISE EXCEPTION 'repeat_check_expired'
        USING ERRCODE = '22023',
              DETAIL = 'The check of this key has expired; check again.';
    END IF;
    IF v_check.actor_user_id <> v_user
       OR v_check.terms_digest <> v_terms
       OR (p_repeat_check = 'confirmed_repeat') <> (v_check.outcome = 'match_found') THEN
      RAISE EXCEPTION 'repeat_check_mismatch'
        USING ERRCODE = '22023',
              DETAIL = 'The decision does not answer this key''s check; check again.';
    END IF;
    v_decision_expires_at := v_check.expires_at;
    IF p_repeat_check = 'confirmed_repeat' THEN
      v_prior := v_check.prior_donation_id;
    END IF;
  END IF;

  v_address := private.login_confirmed_email(v_user);
  IF v_address IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('donor_email_writer'),
      pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_address)
    );
  END IF;

  IF v_decision_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'repeat_check_expired'
      USING ERRCODE = '22023',
            DETAIL = 'The check of this key has expired; check again.';
  END IF;

  IF private.own_giving_record(p_tenant_id, v_user, p_actor) IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization and a giving record of the login''s own there.';
  END IF;

  v_result := tenant_guard.begin_line_gift(
    p_tenant_id, p_host, p_entry_surface, p_client_key, p_lines, p_fee_cover,
    p_payment_method, p_is_anonymous, p_source_code, p_contact, p_actor, p_site_id
  );

  IF (v_result ->> 'outcome') = 'created' THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      p_tenant_id,
      v_user,
      'gift_repeat_checked',
      'donation',
      v_result ->> 'donation_id',
      pg_catalog.jsonb_build_object(
        'repeat_check', p_repeat_check,
        'prior_donation_id', v_prior
      )
    );

    DELETE FROM public.signed_in_repeat_checks AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.key_digest = v_key_digest;
  END IF;

  RETURN v_result;
END;
$function$;

-- Retain the installed function and its marks, including held-payment changes.
DO $gift_lock$
DECLARE
  v_routine CONSTANT regprocedure := 'tenant_guard.signed_in_gift(uuid,jsonb,text,jsonb)';
  v_from CONSTANT text := $from$  IF p_step = 'begin' THEN
    v_address := private.login_confirmed_email(v_user);$from$;
  v_to CONSTANT text := $to$  IF p_step = 'begin' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'begin_line_gift:' || p_tenant_id::TEXT || ':' ||
        pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex'), 0)
    );
    v_address := private.login_confirmed_email(v_user);$to$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_routine AND p.proowner = 'tenant_guard'::regrole AND p.prosecdef;
  IF pg_catalog.array_length(pg_catalog.string_to_array(v_definition, v_from), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Expected exactly one signed-in begin lock site in %', v_routine;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_from, v_to);
END;
$gift_lock$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

-- Down (restore each previous definition in one transaction)
-- BEGIN;
--
-- SET LOCAL lock_timeout = '5s';
-- DROP FUNCTION public.caller_has_donor_history();
--
-- CREATE OR REPLACE FUNCTION public.handle_new_user()
--  RETURNS trigger
--  LANGUAGE plpgsql
--  VOLATILE PARALLEL UNSAFE
--  SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_tenant UUID := COALESCE(
--     (new.raw_app_meta_data->>'tenant_id')::uuid,
--     '00000000-0000-0000-0000-000000000001'::uuid
--   );
-- BEGIN
--   -- The release already running reads the person's tenant from
--   -- profiles.tenant_id (plan 7.4), so the membership's tenant goes there too
--   -- until the migration that drops the column (WP5). Nothing reads it as
--   -- authority since WP2a.
--   INSERT INTO public.profiles (id, user_id, email, first_name, last_name, full_name, avatar_url, role, tenant_id)
--   VALUES (
--     new.id,
--     new.id,
--     new.email,
--     new.raw_user_meta_data->>'first_name',
--     new.raw_user_meta_data->>'last_name',
--     COALESCE(
--       new.raw_user_meta_data->>'full_name',
--       TRIM(CONCAT(new.raw_user_meta_data->>'first_name', ' ', new.raw_user_meta_data->>'last_name'))
--     ),
--     new.raw_user_meta_data->>'avatar_url',
--     'donor',
--     v_tenant
--   );
--
--   INSERT INTO authz.memberships (user_id, tenant_id, role)
--   VALUES (new.id, v_tenant, 'donor')
--   ON CONFLICT DO NOTHING;
--
--   RETURN new;
-- END;
-- $function$;
--
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;
--
-- CREATE OR REPLACE FUNCTION tenant_guard.start_account_claim(p_tenant_id uuid)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  VOLATILE PARALLEL UNSAFE
--  SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_user UUID;
--   v_request_tenant_id UUID;
--   v_email TEXT;
--   v_donor RECORD;
--   v_outcome TEXT;
--   v_claim UUID;
--   v_superseded INTEGER := 0;
-- BEGIN
--   v_user := tenant_guard.caller_id();
--   IF v_user IS NULL THEN
--     RETURN pg_catalog.jsonb_build_object('status', 'received');
--   END IF;
--
--   BEGIN
--     v_request_tenant_id := authz.request_tenant_id();
--   EXCEPTION WHEN invalid_text_representation THEN
--     v_request_tenant_id := NULL;
--   END;
--   IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM p_tenant_id THEN
--     RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
--       USING ERRCODE = '42501';
--   END IF;
--
--   IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
--     RETURN pg_catalog.jsonb_build_object('status', 'received');
--   END IF;
--   PERFORM tenant_guard.enter(p_tenant_id);
--
--   PERFORM 1
--      FROM authz.memberships AS m
--     WHERE m.tenant_id = p_tenant_id
--       AND m.user_id = v_user
--     ORDER BY m.id
--       FOR UPDATE;
--
--   v_email := private.login_confirmed_email(v_user);
--   IF v_email IS NULL THEN
--     v_outcome := 'email_not_confirmed';
--   ELSIF private.is_platform_operator(v_user) THEN
--     v_outcome := 'platform_operator';
--   ELSIF EXISTS (
--     SELECT 1 FROM public.account_links AS al
--      WHERE al.tenant_id = p_tenant_id AND al.user_id = v_user
--   ) THEN
--     v_outcome := 'caller_already_linked';
--   ELSIF NOT pg_catalog.pg_try_advisory_xact_lock(
--     pg_catalog.hashtext('donor_party_writer'),
--     pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user::TEXT)
--   ) THEN
--     v_outcome := 'claim_already_open';
--   ELSE
--     BEGIN
--       PERFORM 1
--          FROM public.account_claim_requests AS c
--         WHERE c.tenant_id = p_tenant_id
--           AND c.requested_by = v_user
--           AND c.status = 'pending'
--           AND c.token_redeemed_at IS NULL
--         ORDER BY c.id
--           FOR UPDATE NOWAIT;
--       UPDATE public.account_claim_requests AS c
--          SET status = 'expired',
--              resolved_at = pg_catalog.now(),
--              updated_at = pg_catalog.now()
--        WHERE c.tenant_id = p_tenant_id
--          AND c.requested_by = v_user
--          AND c.status = 'pending'
--          AND c.token_redeemed_at IS NULL;
--       GET DIAGNOSTICS v_superseded = ROW_COUNT;
--     EXCEPTION WHEN lock_not_available THEN
--       v_outcome := 'claim_already_open';
--     END;
--
--     IF v_outcome IS NULL THEN
--       SELECT * INTO v_donor FROM private.account_claim_donor(p_tenant_id, v_email, v_user);
--       IF NOT FOUND THEN
--         v_outcome := 'no_matching_donor';
--       ELSIF v_donor.linked THEN
--         v_outcome := 'donor_already_linked';
--       ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
--         v_outcome := 'email_unproven';
--       ELSE
--         BEGIN
--           PERFORM 1
--              FROM public.parties AS p
--             WHERE p.tenant_id = p_tenant_id
--               AND p.id = v_donor.party_id
--               FOR UPDATE NOWAIT;
--           SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_donor.donor_id, v_user);
--           IF NOT FOUND OR v_donor.email_normalized IS DISTINCT FROM v_email THEN
--             v_outcome := 'no_matching_donor';
--           ELSIF v_donor.linked THEN
--             v_outcome := 'donor_already_linked';
--           ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
--             v_outcome := 'email_unproven';
--           ELSE
--             INSERT INTO public.account_claim_requests (
--               tenant_id, donor_id, email, requested_by, status, match_type, match_confidence
--             )
--             VALUES (p_tenant_id, v_donor.donor_id, v_email, v_user, 'pending', 'confirmed_email', 'exact')
--             RETURNING id INTO v_claim;
--             v_outcome := 'claim_opened';
--           END IF;
--         EXCEPTION WHEN unique_violation OR lock_not_available THEN
--           v_claim := NULL;
--           v_outcome := 'claim_already_open';
--         END;
--       END IF;
--     END IF;
--   END IF;
--
--   INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
--   VALUES (
--     p_tenant_id, v_user, 'account_claim_started', 'account_claim', v_claim::TEXT,
--     pg_catalog.jsonb_build_object('outcome', v_outcome, 'superseded', v_superseded)
--   );
--
--   RETURN pg_catalog.jsonb_build_object('status', 'received');
-- END;
-- $function$;
--
-- CREATE OR REPLACE FUNCTION tenant_guard.redeem_account_claim(p_tenant_id uuid, p_token text)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  VOLATILE PARALLEL UNSAFE
--  SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_user UUID;
--   v_request_tenant_id UUID;
--   v_found RECORD;
--   v_known BOOLEAN;
--   v_target_party UUID;
--   v_target_email TEXT;
--   v_claim RECORD;
--   v_donor RECORD;
--   v_email TEXT;
--   v_reason TEXT;
--   v_link UUID;
--   v_other_party UUID;
-- BEGIN
--   IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
--     RAISE EXCEPTION 'read_committed_required'
--       USING ERRCODE = '25001',
--             DETAIL = 'The claim''s redemption runs only at READ COMMITTED.';
--   END IF;
--
--   v_user := tenant_guard.caller_id();
--   IF v_user IS NULL THEN
--     RETURN pg_catalog.jsonb_build_object('status', 'refused');
--   END IF;
--
--   BEGIN
--     v_request_tenant_id := authz.request_tenant_id();
--   EXCEPTION WHEN invalid_text_representation THEN
--     v_request_tenant_id := NULL;
--   END;
--   IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM p_tenant_id THEN
--     RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
--       USING ERRCODE = '42501';
--   END IF;
--
--   IF p_token IS NULL OR (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
--     RETURN pg_catalog.jsonb_build_object('status', 'refused');
--   END IF;
--   PERFORM tenant_guard.enter(p_tenant_id);
--
--   PERFORM pg_catalog.pg_advisory_xact_lock(
--     pg_catalog.hashtext('donor_party_writer'),
--     pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user::TEXT)
--   );
--
--   PERFORM 1
--      FROM authz.memberships AS m
--     WHERE m.tenant_id = p_tenant_id
--       AND m.user_id = v_user
--     ORDER BY m.id
--       FOR UPDATE;
--
--   SELECT c.id, c.donor_id
--     INTO v_found
--     FROM public.account_claim_requests AS c
--    WHERE c.tenant_id = p_tenant_id
--      AND c.token_sha256 = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
--   v_known := FOUND;
--
--   IF v_known THEN
--     SELECT d.party_id, d.email_normalized
--       INTO v_target_party, v_target_email
--       FROM private.account_claim_donor_by_id(p_tenant_id, v_found.donor_id, v_user) AS d;
--     IF v_target_email IS NOT NULL THEN
--       PERFORM pg_catalog.pg_advisory_xact_lock(
--         pg_catalog.hashtext('donor_email_writer'),
--         pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_target_email)
--       );
--     END IF;
--     PERFORM 1
--        FROM public.parties AS p
--       WHERE p.tenant_id = p_tenant_id
--         AND p.id = v_target_party
--         FOR UPDATE;
--     SELECT c.id, c.donor_id, c.email_normalized, c.requested_by, c.status, c.token_expires_at,
--            c.token_redeemed_at, c.donor_email_at_issue, c.donor_email_revision_at_issue
--       INTO v_claim
--       FROM public.account_claim_requests AS c
--      WHERE c.tenant_id = p_tenant_id
--        AND c.id = v_found.id
--      FOR UPDATE;
--   END IF;
--
--   IF NOT v_known THEN
--     v_reason := 'unknown_token';
--   ELSIF v_claim.token_redeemed_at IS NOT NULL THEN
--     v_reason := 'already_redeemed';
--   ELSIF v_claim.token_expires_at <= pg_catalog.now() THEN
--     v_reason := 'expired';
--   ELSIF v_claim.requested_by IS DISTINCT FROM v_user THEN
--     v_reason := 'wrong_user';
--   ELSIF v_claim.status <> 'pending' THEN
--     v_reason := 'not_pending';
--   ELSIF private.is_platform_operator(v_user) THEN
--     v_reason := 'platform_operator';
--   ELSE
--     v_email := private.login_confirmed_email(v_user);
--     IF v_email IS NULL THEN
--       v_reason := 'login_not_confirmed';
--     ELSIF v_email IS DISTINCT FROM v_claim.email_normalized THEN
--       v_reason := 'login_email_changed';
--     ELSE
--       SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_claim.donor_id, v_user);
--       IF NOT FOUND
--          OR v_claim.donor_email_at_issue IS NULL
--          OR v_claim.donor_email_revision_at_issue IS NULL
--          OR v_donor.email_normalized IS DISTINCT FROM v_claim.donor_email_at_issue
--          OR v_donor.email_revision IS DISTINCT FROM v_claim.donor_email_revision_at_issue THEN
--         v_reason := 'contact_changed';
--       ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
--         v_reason := 'email_unproven';
--       ELSIF v_donor.linked THEN
--         v_reason := 'donor_already_linked';
--       ELSIF private.account_claim_other_giver(p_tenant_id, v_donor.donor_id, v_donor.email_normalized, v_user) THEN
--         v_reason := 'other_giver';
--       ELSE
--         v_other_party := private.login_party(p_tenant_id, v_user);
--         IF v_other_party IS NOT NULL AND v_other_party IS DISTINCT FROM v_donor.party_id THEN
--           PERFORM private.record_claim_merge_candidate(p_tenant_id, v_donor.donor_id, v_other_party);
--         END IF;
--         IF EXISTS (
--           SELECT 1 FROM public.account_links AS al
--            WHERE al.tenant_id = p_tenant_id AND al.user_id = v_user
--         ) THEN
--           v_reason := 'caller_already_linked';
--         ELSIF v_other_party IS NOT NULL AND v_other_party IS DISTINCT FROM v_donor.party_id THEN
--           v_reason := 'caller_has_other_party';
--         END IF;
--       END IF;
--     END IF;
--   END IF;
--
--   IF v_reason IS NULL THEN
--     INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
--     VALUES (p_tenant_id, v_user, v_donor.party_id, 'account_claim')
--     ON CONFLICT DO NOTHING
--     RETURNING id INTO v_link;
--     IF v_link IS NULL THEN
--       v_reason := 'caller_already_linked';
--     END IF;
--   END IF;
--
--   IF v_reason IS NOT NULL THEN
--     INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
--     VALUES (
--       p_tenant_id, v_user, 'account_claim_refused', 'account_claim', v_found.id::TEXT,
--       pg_catalog.jsonb_build_object('reason', v_reason)
--     );
--     RETURN pg_catalog.jsonb_build_object('status', 'refused');
--   END IF;
--
--   UPDATE public.account_claim_requests AS c
--      SET status = 'verified',
--          token_redeemed_at = pg_catalog.now(),
--          resolved_at = pg_catalog.now(),
--          updated_at = pg_catalog.now()
--    WHERE c.tenant_id = p_tenant_id
--      AND c.id = v_claim.id;
--
--   UPDATE authz.memberships AS m
--      SET is_active = true,
--          granted_by = v_user,
--          updated_at = pg_catalog.now()
--    WHERE m.user_id = v_user
--      AND m.tenant_id = p_tenant_id
--      AND m.role = 'donor'
--      AND m.staff_role IS NULL;
--   IF NOT FOUND THEN
--     INSERT INTO authz.memberships (user_id, tenant_id, role, is_active, granted_by)
--     VALUES (v_user, p_tenant_id, 'donor', true, v_user);
--   END IF;
--
--   INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
--   VALUES (
--     p_tenant_id, v_user, 'account_claim_redeemed', 'account_claim', v_claim.id::TEXT,
--     pg_catalog.jsonb_build_object('donor_id', v_claim.donor_id, 'party_id', v_donor.party_id)
--   );
--
--   RETURN pg_catalog.jsonb_build_object('status', 'linked');
-- END;
-- $function$;
--
-- CREATE OR REPLACE FUNCTION tenant_guard.begin_checked_line_gift(p_tenant_id uuid, p_host text, p_entry_surface text, p_client_key text, p_lines jsonb, p_fee_cover bigint, p_payment_method text, p_is_anonymous boolean, p_source_code text, p_contact jsonb, p_actor jsonb, p_site_id uuid, p_repeat_check text)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  VOLATILE PARALLEL UNSAFE
--  SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_now TIMESTAMPTZ;
--   v_user UUID;
--   v_key_digest TEXT;
--   v_terms TEXT;
--   v_want JSONB;
--   v_check RECORD;
--   v_prior UUID;
--   v_result JSONB;
--   v_stale UUID;
--   v_party UUID;
--   v_donor UUID;
--   v_donors INTEGER;
--   v_address TEXT;
-- BEGIN
--   PERFORM tenant_guard.enter(p_tenant_id);
--
--   IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
--     RAISE EXCEPTION 'read_committed_required'
--       USING ERRCODE = '25001',
--             DETAIL = 'The checked intake runs only at READ COMMITTED.';
--   END IF;
--
--   IF (p_repeat_check IN ('clear', 'confirmed_repeat', 'confirmed_unchecked')) IS NOT TRUE THEN
--     RAISE EXCEPTION 'repeat_check_invalid'
--       USING ERRCODE = '22023',
--             DETAIL = 'The decision is clear, confirmed_repeat or confirmed_unchecked.';
--   END IF;
--
--   v_user := CASE WHEN (p_actor ->> 'user_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
--                  THEN (p_actor ->> 'user_id')::UUID END;
--   IF v_user IS NULL
--      OR (p_client_key IS NOT NULL
--          AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
--          AND p_client_key !~ '[[:cntrl:]]') IS NOT TRUE THEN
--     RAISE EXCEPTION 'actor_required'
--       USING ERRCODE = '22023',
--             DETAIL = 'A checked gift names the verified signed-in giver and a client key.';
--   END IF;
--
--   IF p_entry_surface IS DISTINCT FROM 'donor_account' THEN
--     RAISE EXCEPTION 'actor_not_admitted'
--       USING ERRCODE = '22023',
--             DETAIL = 'A checked gift is a signed-in gift on Core.';
--   END IF;
--
--   IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
--     RAISE EXCEPTION 'organization_inactive'
--       USING ERRCODE = '55000',
--             DETAIL = 'The organization is not active.';
--   END IF;
--
--   IF private.lock_donor_assignment(p_tenant_id, v_user) IS NOT TRUE THEN
--     RAISE EXCEPTION 'donor_assignment_required'
--       USING ERRCODE = '42501',
--             DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
--   END IF;
--
--   v_now := pg_catalog.clock_timestamp();
--   v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex');
--   v_terms := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
--     pg_catalog.jsonb_build_object(
--       'entry_surface', p_entry_surface, 'lines', p_lines, 'fee_cover', p_fee_cover
--     )::TEXT, 'UTF8')), 'hex');
--
--   PERFORM pg_catalog.pg_advisory_xact_lock(
--     pg_catalog.hashtextextended('begin_line_gift:' || p_tenant_id::TEXT || ':' || v_key_digest, 0)
--   );
--
--   IF EXISTS (
--        SELECT 1
--          FROM public.donation_intake_requests AS r
--         WHERE r.tenant_id = p_tenant_id
--           AND r.key_digest = v_key_digest
--      ) THEN
--     RETURN tenant_guard.begin_line_gift(
--       p_tenant_id, p_host, p_entry_surface, p_client_key, p_lines, p_fee_cover,
--       p_payment_method, p_is_anonymous, p_source_code, p_contact, p_actor, p_site_id
--     );
--   END IF;
--
--   IF p_repeat_check = 'clear' THEN
--     IF EXISTS (
--          SELECT 1
--            FROM public.signed_in_repeat_checks AS s
--           WHERE s.tenant_id = p_tenant_id
--             AND s.key_digest = v_key_digest
--        ) THEN
--       RAISE EXCEPTION 'repeat_check_stale'
--         USING ERRCODE = '22023',
--               DETAIL = 'The last check of this key paused; check again.';
--     END IF;
--
--     PERFORM 1
--        FROM public.payment_account_bindings AS b
--       WHERE b.tenant_id = p_tenant_id
--         AND b.livemode = false
--         AND b.status IN ('pending', 'active', 'restricted')
--         AND b.legal_entity_id = (
--               SELECT COALESCE(f.legal_entity_id, m.legal_entity_id)
--                 FROM (SELECT CASE WHEN pg_catalog.jsonb_typeof(p_lines) = 'array'
--                                   THEN p_lines -> 0 END AS line) AS l
--                 LEFT JOIN public.funds AS f
--                   ON f.tenant_id = p_tenant_id
--                  AND f.id = CASE WHEN (l.line ->> 'fund_id')
--                                         ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
--                                  THEN (l.line ->> 'fund_id')::UUID END
--                 LEFT JOIN public.missionaries AS m
--                   ON m.tenant_id = p_tenant_id
--                  AND m.id = CASE WHEN (l.line ->> 'missionary_id')
--                                         ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
--                                  THEN (l.line ->> 'missionary_id')::UUID END
--             )
--       ORDER BY b.id
--         FOR SHARE OF b;
--
--     IF pg_catalog.jsonb_typeof(p_lines) = 'array' THEN
--       v_want := (
--         SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(x.fund, x.worker, x.amount)
--                                     ORDER BY x.fund NULLS FIRST, x.worker NULLS FIRST, x.amount)
--           FROM (
--             SELECT pg_catalog.lower(l.value ->> 'fund_id') AS fund,
--                    pg_catalog.lower(l.value ->> 'missionary_id') AS worker,
--                    CASE WHEN (l.value ->> 'amount') ~ '^[1-9][0-9]{0,11}$'
--                         THEN (l.value ->> 'amount')::BIGINT END AS amount
--               FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
--           ) AS x
--       );
--     END IF;
--
--     SELECT k.party_id
--       INTO v_party
--       FROM public.account_links AS k
--      WHERE k.tenant_id = p_tenant_id
--        AND k.user_id = v_user;
--     IF v_party IS NOT NULL THEN
--       SELECT pg_catalog.count(*)::INTEGER, (pg_catalog.array_agg(d.id))[1]
--         INTO v_donors, v_donor
--         FROM (
--           SELECT o.id
--             FROM public.donors AS o
--            WHERE o.tenant_id = p_tenant_id
--              AND o.party_id = v_party
--            LIMIT 2
--         ) AS d;
--       IF v_donors > 1 THEN
--         RAISE EXCEPTION 'repeat_check_stale'
--           USING ERRCODE = '22023',
--                 DETAIL = 'The login''s Party holds more than one donor; check again.';
--       END IF;
--       IF v_donors <> 1 THEN
--         v_donor := NULL;
--       END IF;
--     END IF;
--
--     PERFORM 1
--        FROM public.donation_saga_outbox AS o
--        JOIN public.donations AS d
--          ON d.tenant_id = o.tenant_id
--         AND d.id = o.donation_id
--        JOIN public.donation_intake_contacts AS c
--          ON c.tenant_id = d.tenant_id
--         AND c.donation_id = d.id
--       WHERE o.tenant_id = p_tenant_id
--         AND o.request_kind = 'create_payment'
--         AND d.intake_format = 'line_based'
--         AND d.created_at >= v_now - INTERVAL '24 hours'
--         AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
--       ORDER BY o.id
--         FOR SHARE OF o;
--
--     PERFORM 1
--        FROM public.donations AS d
--        JOIN public.donation_intake_contacts AS c
--          ON c.tenant_id = d.tenant_id
--         AND c.donation_id = d.id
--       WHERE d.tenant_id = p_tenant_id
--         AND d.intake_format = 'line_based'
--         AND d.created_at >= v_now - INTERVAL '24 hours'
--         AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
--       ORDER BY d.id
--         FOR SHARE OF d;
--
--     SELECT d.id
--       INTO v_stale
--       FROM public.donations AS d
--       JOIN public.donation_intake_contacts AS c
--         ON c.tenant_id = d.tenant_id
--        AND c.donation_id = d.id
--      WHERE d.tenant_id = p_tenant_id
--        AND d.intake_format = 'line_based'
--        AND d.created_at >= v_now - INTERVAL '24 hours'
--        AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
--        AND (
--              SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
--                       pg_catalog.lower(i.fund_id::TEXT), pg_catalog.lower(i.missionary_id::TEXT), i.amount)
--                     ORDER BY pg_catalog.lower(i.fund_id::TEXT) NULLS FIRST,
--                              pg_catalog.lower(i.missionary_id::TEXT) NULLS FIRST, i.amount)
--                FROM public.donation_intake_lines AS i
--               WHERE i.tenant_id = d.tenant_id
--                 AND i.donation_id = d.id
--                 AND NOT i.is_fee_cover
--            ) = v_want
--        AND (
--              ((d.status = 'completed'
--                OR EXISTS (
--                     SELECT 1 FROM public.payment_observations AS p
--                      WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'succeeded')
--                OR EXISTS (
--                     SELECT 1 FROM public.payment_event_cases AS e
--                      WHERE e.tenant_id = p_tenant_id AND e.donation_id = d.id
--                        AND e.kind IN ('paid_after_abandon', 'paid_while_parked')))
--               AND COALESCE(
--                     LEAST(
--                       (SELECT pg_catalog.min(p.provider_created_at)
--                          FROM public.payment_observations AS p
--                         WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'succeeded'),
--                       (SELECT pg_catalog.min(COALESCE(v.event_created_at, e.created_at))
--                          FROM public.payment_event_cases AS e
--                          LEFT JOIN public.stripe_connect_events AS v
--                            ON v.tenant_id = e.tenant_id AND v.id = e.event_id
--                         WHERE e.tenant_id = p_tenant_id AND e.donation_id = d.id
--                           AND e.kind IN ('paid_after_abandon', 'paid_while_parked'))),
--                     d.created_at) >= v_now - INTERVAL '15 minutes')
--           OR (d.status = 'processing'
--               AND COALESCE(
--                     (SELECT pg_catalog.max(p.provider_created_at)
--                        FROM public.payment_observations AS p
--                       WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'processing'),
--                     d.created_at) >= v_now - INTERVAL '15 minutes')
--           OR (d.stripe_payment_intent_id IS NULL
--               AND d.created_at >= v_now - INTERVAL '15 minutes'
--               AND EXISTS (
--                     SELECT 1 FROM public.donation_saga_outbox AS o
--                      WHERE o.tenant_id = p_tenant_id AND o.donation_id = d.id
--                        AND o.request_kind = 'create_payment'
--                        AND o.status IN ('sending', 'retry_wait', 'parked', 'dead_letter')))
--            )
--      ORDER BY d.id
--      LIMIT 1;
--
--     IF FOUND THEN
--       RAISE EXCEPTION 'repeat_check_stale'
--         USING ERRCODE = '22023',
--               DETAIL = 'A gift these terms repeat was recorded, or its send became unknown, after the check; check again.';
--     END IF;
--   ELSE
--     SELECT s.actor_user_id, s.terms_digest, s.outcome, s.prior_donation_id, s.expires_at
--       INTO v_check
--       FROM public.signed_in_repeat_checks AS s
--      WHERE s.tenant_id = p_tenant_id
--        AND s.key_digest = v_key_digest
--        FOR UPDATE;
--
--     IF NOT FOUND THEN
--       RAISE EXCEPTION 'repeat_check_missing'
--         USING ERRCODE = '22023',
--               DETAIL = 'No check of this key is waiting for a decision; check again.';
--     END IF;
--     IF (pg_catalog.clock_timestamp() < v_check.expires_at) IS NOT TRUE THEN
--       RAISE EXCEPTION 'repeat_check_expired'
--         USING ERRCODE = '22023',
--               DETAIL = 'The check of this key has expired; check again.';
--     END IF;
--     IF v_check.actor_user_id <> v_user
--        OR v_check.terms_digest <> v_terms
--        OR (p_repeat_check = 'confirmed_repeat') <> (v_check.outcome = 'match_found') THEN
--       RAISE EXCEPTION 'repeat_check_mismatch'
--         USING ERRCODE = '22023',
--               DETAIL = 'The decision does not answer this key''s check; check again.';
--     END IF;
--     IF p_repeat_check = 'confirmed_repeat' THEN
--       v_prior := v_check.prior_donation_id;
--     END IF;
--   END IF;
--
--   v_address := private.login_confirmed_email(v_user);
--   IF v_address IS NOT NULL THEN
--     PERFORM pg_catalog.pg_advisory_xact_lock(
--       pg_catalog.hashtext('donor_email_writer'),
--       pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_address)
--     );
--   END IF;
--
--   IF private.own_giving_record(p_tenant_id, v_user, p_actor) IS NOT TRUE THEN
--     RAISE EXCEPTION 'donor_assignment_required'
--       USING ERRCODE = '42501',
--             DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization and a giving record of the login''s own there.';
--   END IF;
--
--   v_result := tenant_guard.begin_line_gift(
--     p_tenant_id, p_host, p_entry_surface, p_client_key, p_lines, p_fee_cover,
--     p_payment_method, p_is_anonymous, p_source_code, p_contact, p_actor, p_site_id
--   );
--
--   IF (v_result ->> 'outcome') = 'created' THEN
--     INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
--     VALUES (
--       p_tenant_id,
--       v_user,
--       'gift_repeat_checked',
--       'donation',
--       v_result ->> 'donation_id',
--       pg_catalog.jsonb_build_object(
--         'repeat_check', p_repeat_check,
--         'prior_donation_id', v_prior
--       )
--     );
--
--     DELETE FROM public.signed_in_repeat_checks AS s
--      WHERE s.tenant_id = p_tenant_id
--        AND s.key_digest = v_key_digest;
--   END IF;
--
--   RETURN v_result;
-- END;
-- $function$;
--
-- DO $gift_lock$
-- DECLARE
--   v_routine CONSTANT regprocedure := 'tenant_guard.signed_in_gift(uuid,jsonb,text,jsonb)';
--   v_from CONSTANT text := $from$  IF p_step = 'begin' THEN
--     PERFORM pg_catalog.pg_advisory_xact_lock(
--       pg_catalog.hashtextextended(
--         'begin_line_gift:' || p_tenant_id::TEXT || ':' ||
--         pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex'), 0)
--     );
--     v_address := private.login_confirmed_email(v_user);$from$;
--   v_to CONSTANT text := $to$  IF p_step = 'begin' THEN
--     v_address := private.login_confirmed_email(v_user);$to$;
--   v_definition text;
-- BEGIN
--   SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
--     FROM pg_catalog.pg_proc AS p
--    WHERE p.oid = v_routine AND p.proowner = 'tenant_guard'::regrole AND p.prosecdef;
--   IF pg_catalog.array_length(pg_catalog.string_to_array(v_definition, v_from), 1) IS DISTINCT FROM 2 THEN
--     RAISE EXCEPTION 'Expected exactly one signed-in begin lock site in %', v_routine;
--   END IF;
--   EXECUTE pg_catalog.replace(v_definition, v_from, v_to);
-- END;
-- $gift_lock$;
--
-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--
-- COMMIT;
