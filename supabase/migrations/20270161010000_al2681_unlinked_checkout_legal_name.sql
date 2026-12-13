-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role retains USAGE and unchanged function privileges. issue=AL-2681
-- AL-2681: unlinked signed-in checkout legal name signal and auto-post guard.
--
-- 1. public.staged_gift_holds_reason_check: expand the allowed hold reasons to
--    accept 'donor_legal_name_missing' (added NOT VALID, then validated).
-- 2. tenant_guard.signed_in_gift(uuid, jsonb, text, jsonb): in p_step = 'config',
--    include boolean needs_legal_name, which is true when the signed-in login
--    has no linked donor row in public.account_links -> public.donors with a
--    non-blank donors.name in p_tenant_id, and false when already linked to a
--    named donor. Strictly scoped to the caller's own account_links row so it
--    never reveals unclaimed donors or another donor's name.
-- 3. tenant_guard.auto_post_staged_gift(uuid, uuid): before posting a
--    non-anonymous staged gift, if the donor's name is NULL or blank, record a
--    'donor_legal_name_missing' hold instead of permanently posting an
--    un-receiptable posted_gifts row. Anonymous gifts keep existing behavior.
--
-- Signatures, owners, SECURITY DEFINER, search_path and EXECUTE grants are
-- unchanged. Strictly expand-only; older serving builds ignore needs_legal_name
-- and treat outcome = 'held' as settled.
--
-- Check begins
-- SELECT pg_catalog.pg_get_constraintdef(c.oid) LIKE '%donor_legal_name_missing%' AS reason_check_expanded,
--        pg_catalog.pg_get_functiondef('tenant_guard.signed_in_gift(uuid,jsonb,text,jsonb)'::regprocedure) LIKE '%needs_legal_name%' AS config_exposes_needs_legal_name,
--        pg_catalog.pg_get_functiondef('tenant_guard.auto_post_staged_gift(uuid,uuid)'::regprocedure) LIKE '%''reason'', ''donor_legal_name_missing''%' AS auto_post_guards_missing_name
--   FROM pg_catalog.pg_constraint AS c
--  WHERE c.conrelid = 'public.staged_gift_holds'::regclass
--    AND c.conname = 'staged_gift_holds_reason_check';
-- Check ends
--
-- Down: roll the application back to a build that does not read needs_legal_name
-- and ensure no open or historical 'donor_legal_name_missing' rows remain in
-- public.staged_gift_holds, then run
-- rollback_20270161010000_al2681_unlinked_checkout_legal_name.sql as the
-- migrating postgres role.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.staged_gift_holds
  DROP CONSTRAINT staged_gift_holds_reason_check,
  ADD CONSTRAINT staged_gift_holds_reason_check
    CHECK (reason IN (
      'name_mismatch',
      'possible_duplicate',
      'restricted_worker',
      'large_gift',
      'threshold_currency_unknown',
      'auto_post_failed',
      'dispute_review',
      'provider_adoption_review',
      'donor_legal_name_missing'
    )) NOT VALID;

ALTER TABLE public.staged_gift_holds
  VALIDATE CONSTRAINT staged_gift_holds_reason_check;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.signed_in_gift(
  p_tenant_id uuid,
  p_anchor jsonb,
  p_step text,
  p_request jsonb
)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uuid TEXT;
  v_fund UUID;
  v_worker UUID;
  v_site UUID;
  v_way TEXT;
  v_user UUID;
  v_confirmed BOOLEAN;
  v_key TEXT;
  v_live BOOLEAN;
  v_held BOOLEAN;
  v_first JSONB;
  v_fee BIGINT;
  v_anonymous BOOLEAN;
  v_config RECORD;
  v_address TEXT;
  v_needs_legal_name BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_uuid := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'A signed-in gift runs only at READ COMMITTED.';
  END IF;

  IF (p_step IN ('guest_way', 'config', 'limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE THEN
    RAISE EXCEPTION 'step_unknown'
      USING ERRCODE = '22023',
            DETAIL = 'The step is guest_way, config, limit, check, begin or checked_begin.';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  v_user := CASE WHEN (p_request #>> '{actor,user_id}') ~* v_uuid THEN (p_request #>> '{actor,user_id}')::UUID END;
  v_confirmed := CASE WHEN pg_catalog.jsonb_typeof(p_request #> '{actor,email_confirmed}') = 'boolean'
                      THEN (p_request #>> '{actor,email_confirmed}')::BOOLEAN END;
  v_key := CASE WHEN v_user IS NOT NULL
                     AND pg_catalog.char_length(p_request ->> 'key') BETWEEN 1 AND 200
                     AND (p_request ->> 'key') !~ '[[:cntrl:]]'
                THEN 'login:' || v_user::TEXT || ':'
                     || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_request ->> 'key', 'UTF8')), 'hex')
           END;

  v_fund := CASE WHEN (p_anchor ->> 'fund_id') ~* v_uuid THEN (p_anchor ->> 'fund_id')::UUID END;
  v_worker := CASE WHEN (p_anchor ->> 'missionary_id') ~* v_uuid THEN (p_anchor ->> 'missionary_id')::UUID END;
  v_live := NULL;
  IF v_fund IS NOT NULL AND v_worker IS NULL THEN
    SELECT (f.is_active IS TRUE AND f.public_visibility <> 'hidden')
      INTO v_live
      FROM public.funds AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.id = v_fund
       AND NOT f.is_reserved_fee_cover;
  ELSIF v_worker IS NOT NULL AND v_fund IS NULL THEN
    SELECT true
      INTO v_live
      FROM public.missionaries AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.id = v_worker;
  END IF;
  v_held := false;
  IF v_key IS NOT NULL AND (p_step = 'config' OR v_live IS NOT TRUE) THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.donation_intake_requests AS r
        JOIN public.donation_intake_contacts AS c USING (tenant_id, donation_id)
        JOIN public.donation_intake_lines AS l USING (tenant_id, donation_id)
       WHERE r.tenant_id = p_tenant_id
         AND r.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex')
         AND c.actor_user_id = v_user AND l.line_number = 1
         AND ((v_fund IS NOT NULL AND l.fund_id = v_fund)
              OR (v_worker IS NOT NULL AND l.missionary_id = v_worker))
    ) INTO v_held;
  END IF;
  IF v_live IS NOT TRUE
     AND (v_live IS NULL OR NOT v_held OR p_step NOT IN ('config','limit','check','begin','checked_begin')) THEN
    RAISE EXCEPTION 'target_not_found'
      USING ERRCODE = '22023',
            DETAIL = 'The designation is not an active fund or worker of an organization.';
  END IF;

  v_site := CASE WHEN (p_request ->> 'source_site') ~* v_uuid THEN (p_request ->> 'source_site')::UUID END;

  IF p_step = 'guest_way' THEN
    SELECT s.primary_domain
      INTO v_way
      FROM public.sites AS s
      JOIN public.site_domains AS d
        ON d.tenant_id = s.tenant_id
       AND d.site_id = s.id
       AND d.host = s.primary_domain
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
     WHERE s.tenant_id = p_tenant_id
       AND s.status = 'active'
     ORDER BY (s.id IS NOT DISTINCT FROM v_site) DESC, s.is_default DESC, s.id
     LIMIT 1;
    RETURN pg_catalog.jsonb_build_object('way_back_host', v_way);
  END IF;

  IF (v_user IS NOT NULL AND v_confirmed IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'actor_required'
      USING ERRCODE = '22023',
            DETAIL = 'A signed-in gift names the verified signed-in giver.';
  END IF;

  IF private.lock_donor_assignment(p_tenant_id, v_user) IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization and a giving record of the login''s own there.';
  END IF;

  IF p_step = 'begin' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'begin_line_gift:' || p_tenant_id::TEXT || ':' ||
        pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex'), 0)
    );
    v_address := private.login_confirmed_email(v_user);
    IF v_address IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('donor_email_writer'),
        pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_address)
      );
    END IF;
  END IF;

  IF private.own_giving_record(p_tenant_id, v_user, p_request -> 'actor') IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization and a giving record of the login''s own there.';
  END IF;

  IF p_step <> 'limit' THEN
    v_first := CASE WHEN p_step = 'config' THEN p_request #> '{targets,0}' ELSE p_request #> '{lines,0}' END;
    IF (pg_catalog.jsonb_typeof(v_first) = 'object'
        AND pg_catalog.lower(v_first ->> 'fund_id') IS NOT DISTINCT FROM v_fund::TEXT
        AND pg_catalog.lower(v_first ->> 'missionary_id') IS NOT DISTINCT FROM v_worker::TEXT) IS NOT TRUE THEN
      RAISE EXCEPTION 'anchor_not_first_line'
        USING ERRCODE = '22023',
              DETAIL = 'The designation that chose the organization is the gift''s first line.';
    END IF;
  END IF;

  IF p_step = 'config' THEN
    SELECT c.connected_account_id, c.way_back_host, c.recipient_name
      INTO v_config
      FROM private.giving_config_for(
             p_tenant_id, p_request -> 'targets', v_site, CASE WHEN v_live IS NOT TRUE THEN v_fund END,
             p_request ->> 'return_host'
           ) AS c;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    v_needs_legal_name := NOT EXISTS (
      SELECT 1
        FROM public.account_links AS al
        JOIN public.donors AS d
          ON d.tenant_id = al.tenant_id
         AND d.party_id = al.party_id
       WHERE al.tenant_id = p_tenant_id
         AND al.user_id = v_user
         AND d.name IS NOT NULL
         AND pg_catalog.btrim(
               d.name,
               E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
             ) <> ''
    );
    RETURN pg_catalog.jsonb_build_object(
      'connected_account_id', v_config.connected_account_id,
      'way_back_host', v_config.way_back_host,
      'recipient_name', v_config.recipient_name,
      'needs_legal_name', v_needs_legal_name
    ) || CASE WHEN v_held THEN pg_catalog.jsonb_build_object('verified_held_key', p_request ->> 'key') ELSE '{}'::jsonb END;
  END IF;

  IF p_step = 'limit' THEN
    RETURN private.take_intake_attempt_for(
      p_tenant_id, 'account:' || p_tenant_id::TEXT, p_request ->> 'address', v_key, v_user
    );
  END IF;

  v_fee := CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'fee_cover') = 'number'
                     AND (p_request ->> 'fee_cover') ~ '^[0-9]{1,13}$'
                THEN (p_request ->> 'fee_cover')::BIGINT END;

  IF p_step = 'check' THEN
    RETURN tenant_guard.check_signed_in_repeat_gift(
      p_tenant_id, 'donor_account', v_key, p_request -> 'lines', v_fee, v_user,
      CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'provider') = 'object' THEN p_request -> 'provider' END
    );
  END IF;

  v_anonymous := CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'is_anonymous') = 'boolean'
                      THEN (p_request ->> 'is_anonymous')::BOOLEAN END;

  IF p_step = 'begin' THEN
    RETURN tenant_guard.begin_line_gift(
      p_tenant_id, p_request ->> 'host', 'donor_account', v_key, p_request -> 'lines', v_fee,
      p_request ->> 'payment_method', v_anonymous, p_request ->> 'source_code', p_request -> 'contact',
      p_request -> 'actor', v_site
    );
  END IF;

  RETURN tenant_guard.begin_checked_line_gift(
    p_tenant_id, p_request ->> 'host', 'donor_account', v_key, p_request -> 'lines', v_fee,
    p_request ->> 'payment_method', v_anonymous, p_request ->> 'source_code', p_request -> 'contact',
    p_request -> 'actor', v_site, p_request ->> 'repeat_check'
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.auto_post_staged_gift(
  p_tenant_id uuid,
  p_staged_gift_id uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_status TEXT;
  v_policy RECORD;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_donor_name TEXT;
  v_workers UUID[];
  v_restricted UUID[];
  v_large TEXT;
  v_holds JSONB;
  v_recorded JSONB;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
  v_seen INTEGER;
  v_failed_sqlstate TEXT;
  v_failed_runs INTEGER;
  v_count_only BOOLEAN;
  v_lock_timeout TEXT;
  v_deadline TIMESTAMPTZ;
  v_answer JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Automatic posting runs only at READ COMMITTED.';
  END IF;

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501';
  END IF;

  v_seen := private.auto_post_failed_runs(p_tenant_id, p_staged_gift_id);

  BEGIN
    v_tenant_status := private.share_lock_tenant(p_tenant_id);

    IF (v_tenant_status = 'active') IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'organization_inactive',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT cp.auto_posting_enabled,
           cp.auto_posting_version,
           cp.large_gift_threshold_cents
      INTO v_policy
      FROM public.contribution_approval_policies AS cp
     WHERE cp.tenant_id = p_tenant_id
       FOR SHARE;

    IF NOT FOUND OR v_policy.auto_posting_enabled IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'auto_posting_off',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT d.id,
           d.status,
           d.legal_entity_id,
           d.payment_account_binding_id,
           d.provider_account_ref,
           d.livemode,
           d.stripe_payment_intent_id,
           d.is_anonymous,
           d.gift_date,
           d.created_at,
           d.refund_amount,
           d.site_id,
           d.entry_surface,
           d.source_code_id
      INTO v_donation
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.id = v_donation_id
       FOR NO KEY UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found'
        USING ERRCODE = '42501';
    END IF;

    SELECT g.id,
           g.donor_id,
           g.legal_entity_id,
           g.amount,
           g.currency,
           g.status
      INTO v_gift
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id
       FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found'
        USING ERRCODE = '42501';
    END IF;

    IF v_gift.status = 'posted'
       OR EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = p_tenant_id
            AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
       ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'already_posted',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_gift.status IN ('refunded', 'voided', 'failed')
       OR v_donation.status = 'refunded'
       OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT private.preposted_refund_matches(p_tenant_id,v_donation_id)) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_refunded_or_closed',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_donation.status IS DISTINCT FROM 'completed' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'payment_not_final',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_gift.donor_id IS NULL THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_donor_required',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.staged_gift_holds AS h
       WHERE h.tenant_id = p_tenant_id
         AND h.staged_gift_id = p_staged_gift_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', '[]'::JSONB,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    v_answer := private.auto_post_refund_or_deferred(p_tenant_id, p_staged_gift_id, v_donation_id);
    IF v_answer IS NOT NULL THEN
      RETURN v_answer;
    END IF;

    SELECT pg_catalog.sum(a.amount),
           COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
      INTO v_line_total, v_fee_total
      FROM public.staged_gift_allocations AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id;

    IF v_line_total IS NULL OR v_line_total <> v_gift.amount THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_allocations_unbalanced',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
      INTO v_workers
      FROM (
        SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.staged_gift_id = p_staged_gift_id
      ) AS w
     WHERE w.missionary_id IS NOT NULL;

    PERFORM 1
       FROM public.parties AS p
      WHERE p.tenant_id = p_tenant_id
        AND p.id IN (
          SELECT m.party_id
            FROM public.missionaries AS m
           WHERE m.tenant_id = p_tenant_id
             AND m.id = ANY (v_workers)
        )
      ORDER BY p.id
        FOR SHARE OF p;

    SELECT COALESCE(pg_catalog.array_agg(w.missionary_id ORDER BY w.missionary_id), ARRAY[]::UUID[])
      INTO v_restricted
      FROM pg_catalog.unnest(v_workers) AS w(missionary_id)
      LEFT JOIN public.missionaries AS m
        ON m.tenant_id = p_tenant_id
       AND m.id = w.missionary_id
      LEFT JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id
       AND p.id = m.party_id
     WHERE (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;

    v_holds := '[]'::JSONB;
    IF pg_catalog.cardinality(v_restricted) > 0 THEN
      v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', 'restricted_worker',
        'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
    END IF;

    v_large := private.money_large_gift_hold(v_gift.amount, v_gift.currency, v_policy.large_gift_threshold_cents);
    IF v_large IS NOT NULL THEN
      v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', v_large,
        'details', pg_catalog.jsonb_build_object(
          'amount', v_gift.amount,
          'currency', v_gift.currency,
          'threshold_cents', v_policy.large_gift_threshold_cents)));
    END IF;

    SELECT dn.name, dn.address
      INTO v_donor
      FROM public.donors AS dn
     WHERE dn.tenant_id = p_tenant_id
       AND dn.id = v_gift.donor_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'donor_not_found',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    v_donor_name := NULLIF(
      pg_catalog.btrim(
        COALESCE(v_donor.name, ''),
        E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
      ),
      ''
    );

    IF COALESCE(v_donation.is_anonymous, false) IS NOT TRUE AND v_donor_name IS NULL THEN
      v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', 'donor_legal_name_missing',
        'details', pg_catalog.jsonb_build_object('donor_id', v_gift.donor_id)));
    END IF;

    v_now := pg_catalog.clock_timestamp();

    IF pg_catalog.jsonb_array_length(v_holds) > 0 THEN
      INSERT INTO public.staged_gift_holds (
        tenant_id,
        staged_gift_id,
        donation_id,
        legal_entity_id,
        reason,
        details
      )
      SELECT p_tenant_id,
             p_staged_gift_id,
             v_donation.id,
             v_gift.legal_entity_id,
             h.value ->> 'reason',
             h.value -> 'details'
        FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

      UPDATE public.staged_gifts AS g
         SET review_reason = 'held',
             updated_at = v_now
       WHERE g.tenant_id = p_tenant_id
         AND g.id = p_staged_gift_id;

      SELECT pg_catalog.jsonb_agg(h.value -> 'reason')
        INTO v_recorded
        FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

      INSERT INTO public.audit_logs (
        tenant_id,
        user_id,
        action,
        resource_type,
        resource_id,
        details
      )
      VALUES (
        p_tenant_id,
        NULL,
        'staged_gift_held',
        'staged_gift',
        p_staged_gift_id::TEXT,
        pg_catalog.jsonb_build_object(
          'held_by_mode', 'auto',
          'auto_posting_policy_version', v_policy.auto_posting_version,
          'reasons', v_recorded
        )
      );

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', v_recorded,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT le.legal_name, le.country_code, le.tax_id
      INTO v_entity
      FROM public.legal_entities AS le
     WHERE le.tenant_id = p_tenant_id
       AND le.id = v_gift.legal_entity_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'legal_entity_not_found',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_entity.country_code IS DISTINCT FROM 'US' THEN
      v_eligibility := 'issuer_not_supported';
      v_ineligibility := 'issuer_not_supported';
    ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
      v_eligibility := 'issuer_tax_id_missing';
      v_ineligibility := 'issuer_tax_id_missing';
    ELSIF v_donor_name IS NULL THEN
      v_eligibility := 'donor_legal_name_missing';
      v_ineligibility := 'donor_legal_name_missing';
    ELSE
      v_eligibility := 'eligible';
      v_ineligibility := NULL;
    END IF;

    v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);

    INSERT INTO public.posted_gifts (
      tenant_id,
      donation_id,
      staged_gift_id,
      source_occurrence_key,
      posting_kind,
      donor_id,
      legal_entity_id,
      payment_account_binding_id,
      is_anonymous,
      amount,
      fee_cover_amount_cents,
      currency,
      gift_date,
      site_id,
      entry_surface,
      source_code_id,
      recorded_outside_asym,
      import_batch_id,
      receipt_eligibility,
      receipt_ineligibility_reason,
      posted_by_mode,
      posted_by_user_id,
      posted_by_assignment_id,
      auto_posting_policy_version,
      posted_at
    )
    VALUES (
      p_tenant_id,
      v_donation.id,
      p_staged_gift_id,
      'donation:' || v_donation.id::TEXT,
      'online_intake',
      v_gift.donor_id,
      v_gift.legal_entity_id,
      v_donation.payment_account_binding_id,
      COALESCE(v_donation.is_anonymous, false),
      v_gift.amount,
      v_fee_total,
      v_gift.currency,
      v_gift_date,
      v_donation.site_id,
      v_donation.entry_surface,
      v_donation.source_code_id,
      false,
      NULL,
      v_eligibility,
      v_ineligibility,
      'auto',
      NULL,
      NULL,
      v_policy.auto_posting_version,
      v_now
    )
    RETURNING id INTO v_posted_gift_id;

    INSERT INTO public.posted_gift_lines (
      tenant_id,
      posted_gift_id,
      legal_entity_id,
      currency,
      line_number,
      fund_id,
      missionary_id,
      is_fee_cover,
      amount
    )
    SELECT p_tenant_id,
           v_posted_gift_id,
           v_gift.legal_entity_id,
           v_gift.currency,
           a.line_number,
           a.fund_id,
           a.missionary_id,
           a.is_fee_cover,
           a.amount
      FROM public.staged_gift_allocations AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id
     ORDER BY a.line_number;

    v_receipt_fact_id := NULL;
    v_receipt_number := NULL;

    IF v_eligibility = 'eligible' THEN
      v_lines_snapshot := private.receipt_fact_lines(p_tenant_id, p_staged_gift_id);

      INSERT INTO public.legal_entity_receipt_sequences (
        tenant_id,
        legal_entity_id,
        next_number,
        updated_at
      )
      VALUES (
        p_tenant_id,
        v_gift.legal_entity_id,
        2,
        v_now
      )
      ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
        SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
            updated_at = v_now
      RETURNING next_number - 1 INTO v_receipt_number;

      INSERT INTO public.gift_receipt_facts (
        tenant_id,
        posted_gift_id,
        legal_entity_id,
        donor_id,
        receipt_number,
        facts_version,
        fact_reason,
        donor_legal_name,
        donor_address,
        issuer_legal_name,
        issuer_country_code,
        issuer_tax_id,
        currency,
        gift_date,
        total_amount_cents,
        tax_deductible_amount_cents,
        lines_snapshot,
        issued_at
      )
      VALUES (
        p_tenant_id,
        v_posted_gift_id,
        v_gift.legal_entity_id,
        v_gift.donor_id,
        v_receipt_number,
        1,
        'initial',
        v_donor_name,
        v_donor.address,
        v_entity.legal_name,
        v_entity.country_code,
        v_entity.tax_id,
        v_gift.currency,
        v_gift_date,
        v_gift.amount,
        v_gift.amount,
        v_lines_snapshot,
        v_now
      )
      RETURNING id INTO v_receipt_fact_id;
    END IF;

    UPDATE public.staged_gifts AS g
       SET status = 'posted',
           posted_at = v_now,
           updated_at = v_now
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      p_tenant_id,
      NULL,
      'staged_gift_posted',
      'posted_gift',
      v_posted_gift_id::TEXT,
      pg_catalog.jsonb_build_object(
        'posted_by_mode', 'auto',
        'auto_posting_policy_version', v_policy.auto_posting_version,
        'staged_gift_id', p_staged_gift_id,
        'receipt_eligibility', v_eligibility,
        'receipt_fact_id', v_receipt_fact_id,
        'receipt_number', v_receipt_number
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'posted',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id,
      'posted_gift_id', v_posted_gift_id,
      'auto_posting_policy_version', v_policy.auto_posting_version,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
    );
  EXCEPTION
    WHEN query_canceled OR OTHERS THEN
      GET STACKED DIAGNOSTICS v_failed_sqlstate = RETURNED_SQLSTATE;
  END;

  v_lock_timeout := pg_catalog.current_setting('lock_timeout');
  v_deadline := pg_catalog.clock_timestamp() + LEAST(
    INTERVAL '3 seconds', NULLIF(v_lock_timeout::INTERVAL, INTERVAL '0')
  );

  <<recover>>
  BEGIN
    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    v_tenant_status := private.share_lock_tenant(p_tenant_id);

    IF (v_tenant_status = 'active') IS NOT TRUE THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'organization_inactive',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    SELECT cp.auto_posting_enabled,
           cp.auto_posting_version,
           cp.large_gift_threshold_cents
      INTO v_policy
      FROM public.contribution_approval_policies AS cp
     WHERE cp.tenant_id = p_tenant_id
       FOR SHARE;

    IF NOT FOUND OR v_policy.auto_posting_enabled IS NOT TRUE THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'auto_posting_off',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    v_count_only := v_failed_sqlstate IN ('40001', '40P01', '55P03', '57014') AND v_seen < 2;
    IF NOT v_count_only THEN
      PERFORM private.limit_auto_post_lock_wait(v_deadline);
      PERFORM 1
         FROM public.donations AS d
        WHERE d.tenant_id = p_tenant_id
          AND d.id = v_donation_id
          FOR NO KEY UPDATE;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    SELECT g.id,
           g.legal_entity_id,
           g.status
      INTO v_gift
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id
       FOR UPDATE;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    IF v_gift.status = 'posted'
       OR EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = p_tenant_id
            AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation_id)
       ) THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'already_posted',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    SELECT d.status, d.refund_amount INTO v_donation FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id AND d.id = v_donation_id;
    IF v_gift.status IN ('refunded', 'voided', 'failed') OR v_donation.status = 'refunded'
       OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT private.preposted_refund_matches(p_tenant_id,v_donation_id)) THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'refused', 'refusal', 'staged_gift_refunded_or_closed',
        'tenant_id', p_tenant_id, 'staged_gift_id', p_staged_gift_id);
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    IF EXISTS (
      SELECT 1
        FROM public.staged_gift_holds AS h
       WHERE h.tenant_id = p_tenant_id
         AND h.staged_gift_id = p_staged_gift_id
    ) THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', '[]'::JSONB,
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', private.auto_post_failed_runs(p_tenant_id, p_staged_gift_id),
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    v_answer := private.auto_post_refund_or_deferred(p_tenant_id, p_staged_gift_id, v_donation_id);
    IF v_answer IS NOT NULL THEN
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    v_failed_runs := private.count_auto_post_failure(
      p_tenant_id, p_staged_gift_id, v_seen, v_failed_sqlstate);

    IF v_count_only THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'failed',
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    INSERT INTO public.staged_gift_holds (
      tenant_id,
      staged_gift_id,
      donation_id,
      legal_entity_id,
      reason,
      details
    )
    VALUES (
      p_tenant_id,
      p_staged_gift_id,
      v_donation_id,
      v_gift.legal_entity_id,
      'auto_post_failed',
      pg_catalog.jsonb_build_object(
        'sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs
      )
    );

    v_now := pg_catalog.clock_timestamp();

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    UPDATE public.staged_gifts AS g
       SET review_reason = 'held',
           updated_at = v_now
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      p_tenant_id,
      NULL,
      'staged_gift_held',
      'staged_gift',
      p_staged_gift_id::TEXT,
      pg_catalog.jsonb_build_object(
        'held_by_mode', 'auto',
        'auto_posting_policy_version', v_policy.auto_posting_version,
        'reasons', pg_catalog.jsonb_build_array('auto_post_failed'),
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs
      )
    );

    v_answer := pg_catalog.jsonb_build_object(
      'outcome', 'held',
      'recorded', pg_catalog.jsonb_build_array('auto_post_failed'),
      'failed_sqlstate', v_failed_sqlstate,
      'failed_runs', v_failed_runs,
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END recover;

  PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, true);
  RETURN v_answer;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
