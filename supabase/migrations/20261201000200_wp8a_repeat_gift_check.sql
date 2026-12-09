-- AL-2681, issue 2857 item 61: the signed-in repeat-gift check.
--
-- A signed-in giver who presses Give for a gift that repeats one of their own
-- recent gifts (same organization, same donor lines, fee cover aside) is asked
-- first. Guests are never looked up.
--
-- 1. public.signed_in_repeat_checks: one purgeable row per tenant and client
--    key while a signed-in giver is asked (outcome match_found, with the prior
--    gift the guard verified, or check_unavailable). It binds the login, the
--    gift's terms (entry surface, lines and fee cover, as a digest) and an
--    expiry at most ten minutes after the check, inside the intake limiter's
--    window. Forced row security, the guard's isolation policy, no API grant.
--    The key is the intake key's digest; nothing is added to public.donations
--    or to the sealed public.donation_intake_requests.
-- 2. tenant_guard.check_signed_in_repeat_gift(tenant, surface, key,
--    lines, fee cover, login, provider readings) and its worker wrapper
--    public.check_signed_in_repeat_gift(host, ...), which takes the
--    organization from the verified host as public.begin_line_gift does. Under
--    the intake key's lock it answers existing when the key already began a
--    gift. It refuses terms that could not be given (as the intake does)
--    before anything else. Otherwise it reads the login's own gifts (5) of
--    the last 24 hours with the same lines, never a cancelled one; more than
--    one donor on the login's Party is uncertain. A gift paid or processing within 15 minutes is a match; a
--    send whose outcome is unknown, an unread or unclear provider reading, a
--    scan past its cap or a time it cannot place is uncertain; a decline, a
--    cancellation, an unpaid abandonment or a request never sent is not. When
--    a PaymentIntent must be read at the provider it answers needs_provider
--    with at most three reads and writes nothing; the caller reads them and
--    asks again with the readings. A match or an uncertain answer stores the
--    pause row; clear removes any.
-- 3. tenant_guard.begin_checked_line_gift(tenant, the intake's eleven
--    arguments, decision) and its worker wrapper public.begin_checked_line_gift
--    (host, ..., decision). Under the same lock: a key that already began a
--    gift replays it; clear refuses repeat_check_stale when a recorded match,
--    a late-payment case or a first send whose outcome is unknown now exists
--    for the login's own gifts. Its locks keep the order every writer keeps
--    (docs/security/tenant-guard.md): the new gift's payment-account binding
--    FOR SHARE first, then the requests of the login's own gifts, then those
--    gifts, FOR SHARE; begin_line_gift then re-reads the binding it holds; confirmed_repeat and
--    confirmed_unchecked need the unexpired pause row of this key, login and
--    terms with the matching outcome (repeat_check_missing, _expired,
--    _mismatch otherwise, 22023, nothing written). It then begins the gift
--    through tenant_guard.begin_line_gift, unchanged, and on a created gift
--    writes one audit row gift_repeat_checked (the decision and, for a
--    confirmed repeat only, the verified prior gift) and removes the pause row.
-- 4. public.purge_intake_attempts() replaced: as 20261129040000 wrote it, and
--    it also removes expired pause rows; it answers the rows it removed.
--
-- 5. private.is_own_line_gift(one donor, login, gift's donor, gift's actor):
--    the one definition of "the person's own gift" both commands use: it
--    belongs to the login's one linked donor, or its sealed contact row names
--    this login as its actor, whether or not the login is linked today.
--
-- Locks: CREATE TABLE takes SHARE ROW EXCLUSIVE on public.tenants, then
-- public.donations, for its two foreign keys, in that order, held to COMMIT;
-- CREATE OR REPLACE takes public.purge_intake_attempts's object lock; the
-- schema grant on tenant_guard rewrites its catalog row. lock_timeout = '5s'
-- stops a run rather than let it queue behind live traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at its first statement, CREATE TABLE public.signed_in_repeat_checks
-- (42P07, relation already exists), rolling back and changing nothing. This
-- file has committed when this read-only check is true (false, never an
-- error, before it has):
--   SELECT to_regprocedure('public.begin_checked_line_gift(text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid,text)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261201000200.
--
-- Down, an operator's last resort, only after the build that calls these
-- functions is rolled back (the audit rows gift_repeat_checked stay):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   LOCK TABLE public.signed_in_repeat_checks IN ACCESS EXCLUSIVE MODE;
--   DO $$ BEGIN
--     IF EXISTS (SELECT 1 FROM public.signed_in_repeat_checks WHERE expires_at > now()) THEN
--       RAISE EXCEPTION 'repeat_checks_waiting'
--         USING DETAIL = 'A signed-in giver is being asked; wait ten minutes and run again.';
--     END IF;
--   END $$;
--   DROP FUNCTION public.begin_checked_line_gift(text, text, text, jsonb, bigint, text,
--     boolean, text, jsonb, jsonb, uuid, text);
--   DROP FUNCTION public.check_signed_in_repeat_gift(text, text, text, jsonb, bigint, uuid, jsonb);
--   SET LOCAL ROLE tenant_guard; DROP FUNCTION tenant_guard.begin_checked_line_gift(uuid, text, text, text, jsonb, bigint,
--     text, boolean, text, jsonb, jsonb, uuid, text);
--   DROP FUNCTION tenant_guard.check_signed_in_repeat_gift(uuid, text, text, jsonb, bigint, uuid, jsonb); RESET ROLE;
--   DROP FUNCTION private.is_own_line_gift(uuid, uuid, uuid, uuid);
--   re-run, verbatim, 20261129040000's CREATE OR REPLACE of public.purge_intake_attempts;
--   DROP TABLE public.signed_in_repeat_checks;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.signed_in_repeat_checks (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  key_digest TEXT NOT NULL
    CONSTRAINT signed_in_repeat_checks_key_digest_check CHECK (key_digest ~ '^[0-9a-f]{64}$'),
  actor_user_id UUID NOT NULL,
  terms_digest TEXT NOT NULL
    CONSTRAINT signed_in_repeat_checks_terms_digest_check CHECK (terms_digest ~ '^[0-9a-f]{64}$'),
  outcome TEXT NOT NULL
    CONSTRAINT signed_in_repeat_checks_outcome_check
      CHECK (outcome IN ('match_found', 'check_unavailable')),
  prior_donation_id UUID
    CONSTRAINT signed_in_repeat_checks_prior_fk
      REFERENCES public.donations (id) ON DELETE RESTRICT,
  checked_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT signed_in_repeat_checks_pkey PRIMARY KEY (tenant_id, key_digest),
  CONSTRAINT signed_in_repeat_checks_prior_check
    CHECK ((outcome = 'match_found') = (prior_donation_id IS NOT NULL)),
  CONSTRAINT signed_in_repeat_checks_expiry_check
    CHECK (expires_at > checked_at AND expires_at <= checked_at + INTERVAL '10 minutes')
);

CREATE INDEX signed_in_repeat_checks_expires_at_idx
  ON public.signed_in_repeat_checks (expires_at);

ALTER TABLE public.signed_in_repeat_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signed_in_repeat_checks FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.signed_in_repeat_checks FROM PUBLIC, anon, authenticated, service_role;

CREATE POLICY tenant_guard_isolation ON public.signed_in_repeat_checks
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.signed_in_repeat_checks TO tenant_guard;

CREATE OR REPLACE FUNCTION public.purge_intake_attempts()
RETURNS INTEGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cutoff TIMESTAMPTZ;
  v_removed INTEGER;
  v_checks INTEGER;
BEGIN
  v_cutoff := pg_catalog.clock_timestamp() - INTERVAL '10 minutes';
  DELETE FROM private.intake_rate_attempts AS a
   WHERE (a.bucket_digest, a.tenant_id, a.key_digest) IN (
           SELECT o.bucket_digest, o.tenant_id, o.key_digest
             FROM private.intake_rate_attempts AS o
            WHERE o.created_at < v_cutoff
              FOR UPDATE SKIP LOCKED
         );
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  DELETE FROM public.signed_in_repeat_checks AS c
   WHERE (c.tenant_id, c.key_digest) IN (
           SELECT o.tenant_id, o.key_digest
             FROM public.signed_in_repeat_checks AS o
            WHERE o.expires_at < v_cutoff + INTERVAL '10 minutes'
              FOR UPDATE SKIP LOCKED
         );
  GET DIAGNOSTICS v_checks = ROW_COUNT;
  RETURN v_removed + v_checks;
END;
$$;

CREATE FUNCTION private.is_own_line_gift(
  p_one_donor UUID,
  p_login UUID,
  p_gift_donor UUID,
  p_gift_actor UUID
)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE((p_one_donor IS NOT NULL AND p_gift_donor = p_one_donor) OR p_gift_actor = p_login, false)
$$;

REVOKE ALL ON FUNCTION private.is_own_line_gift(UUID, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.is_own_line_gift(UUID, UUID, UUID, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.check_signed_in_repeat_gift(
  p_tenant_id UUID,
  p_entry_surface TEXT,
  p_client_key TEXT,
  p_lines JSONB,
  p_fee_cover BIGINT,
  p_user_id UUID,
  p_provider JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_window TIMESTAMPTZ;
  v_key_digest TEXT;
  v_terms TEXT;
  v_want JSONB;
  v_party UUID;
  v_donor UUID;
  v_donors INTEGER;
  v_gift RECORD;
  v_line RECORD;
  v_target TEXT;
  v_line_entity UUID;
  v_reserved BOOLEAN;
  v_active BOOLEAN;
  v_entity UUID;
  v_sum BIGINT;
  v_currency TEXT;
  v_seen INTEGER;
  v_paid_at TIMESTAMPTZ;
  v_processing_at TIMESTAMPTZ;
  v_request_status TEXT;
  v_reading JSONB;
  v_reads JSONB;
  v_uncertain TEXT;
  v_match_state TEXT;
  v_match_at TIMESTAMPTZ;
  v_match_id UUID;
  v_match_amount BIGINT;
  v_match_currency TEXT;
  v_expires TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The repeat check runs only at READ COMMITTED.';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  IF (p_user_id IS NOT NULL
      AND p_entry_surface IN ('website', 'donor_account')
      AND p_client_key IS NOT NULL
      AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
      AND p_client_key !~ '[[:cntrl:]]'
      AND pg_catalog.jsonb_typeof(p_lines) = 'array'
      AND pg_catalog.jsonb_array_length(p_lines) BETWEEN 1 AND 99
      AND p_fee_cover IS NOT NULL
      AND p_fee_cover >= 0
      AND p_fee_cover <= 1000000000000
      AND (p_provider IS NULL OR pg_catalog.jsonb_typeof(p_provider) = 'object')) IS NOT TRUE THEN
    RAISE EXCEPTION 'repeat_check_input_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A repeat check names a signed-in login, a client key, 1 to 99 lines and a fee cover of 0 to 1,000,000,000,000 cents.';
  END IF;

  IF EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
        WHERE (pg_catalog.jsonb_typeof(l.value) = 'object'
               AND pg_catalog.jsonb_typeof(l.value -> 'amount') = 'number'
               AND (l.value ->> 'amount') ~ '^[1-9][0-9]{0,11}$'
               AND ((l.value ? 'fund_id') <> (l.value ? 'missionary_id'))
               AND COALESCE(l.value ->> 'fund_id', l.value ->> 'missionary_id')
                     ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE
     ) THEN
    RAISE EXCEPTION 'lines_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'Each line names one fund or worker and a whole number of cents above zero.';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_window := v_now - INTERVAL '15 minutes';
  v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex');
  v_terms := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'entry_surface', p_entry_surface, 'lines', p_lines, 'fee_cover', p_fee_cover
    )::TEXT, 'UTF8')), 'hex');
  v_want := (
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(x.fund, x.worker, x.amount)
                                ORDER BY x.fund NULLS FIRST, x.worker NULLS FIRST, x.amount)
      FROM (
        SELECT pg_catalog.lower(l.value ->> 'fund_id') AS fund,
               pg_catalog.lower(l.value ->> 'missionary_id') AS worker,
               (l.value ->> 'amount')::BIGINT AS amount
          FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
      ) AS x
  );

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('begin_line_gift:' || p_tenant_id::TEXT || ':' || v_key_digest, 0)
  );

  IF EXISTS (
       SELECT 1
         FROM public.donation_intake_requests AS r
        WHERE r.tenant_id = p_tenant_id
          AND r.key_digest = v_key_digest
     ) THEN
    RETURN pg_catalog.jsonb_build_object('state', 'existing');
  END IF;

  v_sum := 0;
  FOR v_line IN
    SELECT l.value, l.ordinality
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ordinality)
  LOOP
    v_target := COALESCE(v_line.value ->> 'fund_id', v_line.value ->> 'missionary_id');
    v_line_entity := NULL;
    v_reserved := false;
    v_active := true;
    IF v_line.value ? 'fund_id' THEN
      SELECT f.legal_entity_id, f.is_reserved_fee_cover, f.is_active
        INTO v_line_entity, v_reserved, v_active
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.id = v_target::UUID;
    ELSE
      SELECT m.legal_entity_id
        INTO v_line_entity
        FROM public.missionaries AS m
       WHERE m.tenant_id = p_tenant_id
         AND m.id = v_target::UUID;
    END IF;
    IF v_line_entity IS NULL OR v_active IS NOT TRUE THEN
      RAISE EXCEPTION 'target_not_found'
        USING ERRCODE = '22023',
              DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
    END IF;
    IF v_reserved THEN
      RAISE EXCEPTION 'reserved_fund_line'
        USING ERRCODE = '22023',
              DETAIL = pg_catalog.format('Line %s names the reserved fee-cover fund.', v_line.ordinality);
    END IF;
    IF v_entity IS NULL THEN
      v_entity := v_line_entity;
    ELSIF v_entity <> v_line_entity THEN
      RAISE EXCEPTION 'lines_span_entities'
        USING ERRCODE = '22023',
              DETAIL = 'A gift''s lines name targets of one legal entity.';
    END IF;
    v_sum := v_sum + (v_line.value ->> 'amount')::BIGINT;
  END LOOP;

  IF p_fee_cover * 100 > v_sum * 5 + 10000 THEN
    RAISE EXCEPTION 'fee_cover_out_of_range'
      USING ERRCODE = '22023',
            DETAIL = 'A fee cover is at most five percent of the donor''s lines plus 100 cents.';
  END IF;

  SELECT e.currency
    INTO v_currency
    FROM public.legal_entities AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.id = v_entity;

  IF v_currency = 'usd' AND (v_sum + p_fee_cover NOT BETWEEN 50 AND 99999999) THEN
    RAISE EXCEPTION 'amount_out_of_range'
      USING ERRCODE = '22023',
            DETAIL = 'A gift in US dollars is between 50 and 99,999,999 cents, fee cover included.';
  END IF;

  SELECT k.party_id
    INTO v_party
    FROM public.account_links AS k
   WHERE k.tenant_id = p_tenant_id
     AND k.user_id = p_user_id;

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
      v_uncertain := 'multiple_donors';
      v_donor := NULL;
    ELSIF v_donors = 0 THEN
      v_donor := NULL;
    END IF;
  END IF;

  v_seen := 0;
  v_reads := '[]'::JSONB;

  IF v_uncertain IS NULL THEN
    FOR v_gift IN
      SELECT d.id, d.status, d.amount, d.currency, d.created_at, d.livemode,
             d.stripe_payment_intent_id, d.provider_account_ref
        FROM public.donations AS d
        JOIN public.donation_intake_contacts AS c
          ON c.tenant_id = d.tenant_id
         AND c.donation_id = d.id
       WHERE d.tenant_id = p_tenant_id
         AND d.intake_format = 'line_based'
         AND d.created_at >= v_now - INTERVAL '24 hours'
         AND private.is_own_line_gift(v_donor, p_user_id, d.donor_id, c.actor_user_id)
         AND NOT EXISTS (
               SELECT 1
                 FROM public.payment_observations AS x
                WHERE x.tenant_id = d.tenant_id
                  AND x.donation_id = d.id
                  AND x.effect_kind = 'canceled'
             )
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
       ORDER BY d.created_at DESC, d.id
       LIMIT 21
    LOOP
      v_seen := v_seen + 1;
      IF v_seen > 20 THEN
        v_uncertain := COALESCE(v_uncertain, 'scan_past_cap');
        EXIT;
      END IF;

      SELECT LEAST(
               (SELECT pg_catalog.min(p.provider_created_at)
                  FROM public.payment_observations AS p
                 WHERE p.tenant_id = p_tenant_id
                   AND p.donation_id = v_gift.id
                   AND p.effect_kind = 'succeeded'),
               (SELECT pg_catalog.min(COALESCE(v.event_created_at, e.created_at))
                  FROM public.payment_event_cases AS e
                  LEFT JOIN public.stripe_connect_events AS v
                    ON v.tenant_id = e.tenant_id
                   AND v.id = e.event_id
                 WHERE e.tenant_id = p_tenant_id
                   AND e.donation_id = v_gift.id
                   AND e.kind IN ('paid_after_abandon', 'paid_while_parked'))
             )
        INTO v_paid_at;

      IF v_gift.status = 'completed' OR v_paid_at IS NOT NULL THEN
        v_paid_at := COALESCE(v_paid_at, v_gift.created_at);
        IF v_paid_at >= v_window AND (v_match_state IS DISTINCT FROM 'paid' OR v_paid_at > v_match_at) THEN
          v_match_state := 'paid';
          v_match_at := v_paid_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        END IF;
        CONTINUE;
      END IF;

      IF v_gift.status = 'processing' THEN
        SELECT pg_catalog.max(p.provider_created_at)
          INTO v_processing_at
          FROM public.payment_observations AS p
         WHERE p.tenant_id = p_tenant_id
           AND p.donation_id = v_gift.id
           AND p.effect_kind = 'processing';
        v_processing_at := COALESCE(v_processing_at, v_gift.created_at);
        IF v_processing_at >= v_window AND v_match_state IS NULL THEN
          v_match_state := 'processing';
          v_match_at := v_processing_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        END IF;
        CONTINUE;
      END IF;

      IF v_gift.stripe_payment_intent_id IS NULL THEN
        SELECT o.status
          INTO v_request_status
          FROM public.donation_saga_outbox AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.donation_id = v_gift.id
           AND o.request_kind = 'create_payment';
        IF v_request_status IN ('sending', 'retry_wait', 'parked', 'dead_letter')
           AND v_gift.created_at >= v_window THEN
          v_uncertain := COALESCE(v_uncertain, 'send_unknown');
        END IF;
        CONTINUE;
      END IF;

      IF v_gift.status NOT IN ('pending', 'failed', 'abandoned') THEN
        CONTINUE;
      END IF;

      v_reading := CASE WHEN p_provider IS NOT NULL THEN p_provider -> v_gift.stripe_payment_intent_id END;
      IF v_reading IS NULL THEN
        v_reads := v_reads || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'payment_intent', v_gift.stripe_payment_intent_id,
          'account', v_gift.provider_account_ref
        ));
        CONTINUE;
      END IF;

      IF pg_catalog.jsonb_typeof(v_reading) <> 'object'
         OR (v_reading ->> 'fault') = 'true'
         OR (v_reading ->> 'id') IS DISTINCT FROM v_gift.stripe_payment_intent_id
         OR (v_reading -> 'livemode') IS DISTINCT FROM 'false'::JSONB
         OR (v_reading ->> 'amount') IS DISTINCT FROM v_gift.amount::TEXT
         OR (v_reading ->> 'currency') IS DISTINCT FROM v_gift.currency THEN
        v_uncertain := COALESCE(v_uncertain, 'provider_unclear');
        CONTINUE;
      END IF;

      IF (v_reading ->> 'status') IN ('succeeded', 'processing') THEN
        IF v_gift.created_at < v_window THEN
          v_uncertain := COALESCE(v_uncertain, 'time_unknown');
        ELSIF (v_reading ->> 'status') = 'succeeded'
              AND (v_match_state IS DISTINCT FROM 'paid' OR v_gift.created_at > v_match_at) THEN
          v_match_state := 'paid';
          v_match_at := v_gift.created_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        ELSIF (v_reading ->> 'status') = 'processing' AND v_match_state IS NULL THEN
          v_match_state := 'processing';
          v_match_at := v_gift.created_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        END IF;
      ELSIF ((v_reading ->> 'status') IN ('requires_payment_method', 'canceled')) IS NOT TRUE THEN
        v_uncertain := COALESCE(v_uncertain, 'provider_unresolved');
      END IF;
    END LOOP;
  END IF;

  IF v_match_state IS NULL AND v_uncertain IS NULL AND pg_catalog.jsonb_array_length(v_reads) > 0 THEN
    IF pg_catalog.jsonb_array_length(v_reads) > 3 THEN
      v_uncertain := 'scan_past_cap';
    ELSE
      RETURN pg_catalog.jsonb_build_object('state', 'needs_provider', 'reads', v_reads);
    END IF;
  END IF;

  IF v_match_state IS NULL AND v_uncertain IS NULL THEN
    DELETE FROM public.signed_in_repeat_checks AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.key_digest = v_key_digest;
    RETURN pg_catalog.jsonb_build_object('state', 'clear');
  END IF;

  v_expires := v_now + INTERVAL '10 minutes';
  INSERT INTO public.signed_in_repeat_checks AS s (
    tenant_id, key_digest, actor_user_id, terms_digest, outcome, prior_donation_id, checked_at, expires_at
  )
  VALUES (
    p_tenant_id, v_key_digest, p_user_id, v_terms,
    CASE WHEN v_match_state IS NOT NULL THEN 'match_found' ELSE 'check_unavailable' END,
    v_match_id, v_now, v_expires
  )
  ON CONFLICT (tenant_id, key_digest) DO UPDATE
    SET actor_user_id = EXCLUDED.actor_user_id,
        terms_digest = EXCLUDED.terms_digest,
        outcome = EXCLUDED.outcome,
        prior_donation_id = EXCLUDED.prior_donation_id,
        checked_at = EXCLUDED.checked_at,
        expires_at = EXCLUDED.expires_at;

  IF v_match_state IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'state', 'paused',
      'outcome', 'match_found',
      'prior_state', v_match_state,
      'prior_amount', v_match_amount,
      'prior_currency', v_match_currency,
      'minutes_ago', GREATEST(0, pg_catalog.floor(pg_catalog.date_part('epoch', v_now - v_match_at) / 60))::INTEGER,
      'expires_at', v_expires
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'state', 'paused',
    'outcome', 'check_unavailable',
    'reason', v_uncertain,
    'expires_at', v_expires
  );
END;
$$;

CREATE FUNCTION tenant_guard.begin_checked_line_gift(
  p_tenant_id UUID,
  p_host TEXT,
  p_entry_surface TEXT,
  p_client_key TEXT,
  p_lines JSONB,
  p_fee_cover BIGINT,
  p_payment_method TEXT,
  p_is_anonymous BOOLEAN,
  p_source_code TEXT,
  p_contact JSONB,
  p_actor JSONB,
  p_site_id UUID,
  p_repeat_check TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_user UUID;
  v_key_digest TEXT;
  v_terms TEXT;
  v_want JSONB;
  v_check RECORD;
  v_prior UUID;
  v_result JSONB;
  v_stale UUID;
  v_party UUID;
  v_donor UUID;
  v_donors INTEGER;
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
    IF p_repeat_check = 'confirmed_repeat' THEN
      v_prior := v_check.prior_donation_id;
    END IF;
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
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.check_signed_in_repeat_gift(UUID, TEXT, TEXT, JSONB, BIGINT, UUID, JSONB),
  tenant_guard.begin_checked_line_gift(UUID, TEXT, TEXT, TEXT, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, JSONB, JSONB, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.check_signed_in_repeat_gift(UUID, TEXT, TEXT, JSONB, BIGINT, UUID, JSONB),
  tenant_guard.begin_checked_line_gift(UUID, TEXT, TEXT, TEXT, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, JSONB, JSONB, UUID, TEXT)
  TO service_role;

RESET ROLE;

CREATE FUNCTION public.check_signed_in_repeat_gift(
  p_host TEXT,
  p_entry_surface TEXT,
  p_client_key TEXT,
  p_lines JSONB,
  p_fee_cover BIGINT,
  p_user_id UUID,
  p_provider JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT h.tenant_id INTO v_tenant FROM public.resolve_verified_host(p_host) AS h WHERE h.state = 'active';

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'host_not_admitted'
      USING ERRCODE = '42501',
            DETAIL = 'The host is not an active claimed name.';
  END IF;

  RETURN tenant_guard.check_signed_in_repeat_gift(
    v_tenant, p_entry_surface, p_client_key, p_lines, p_fee_cover, p_user_id, p_provider
  );
END;
$$;

CREATE FUNCTION public.begin_checked_line_gift(
  p_host TEXT,
  p_entry_surface TEXT,
  p_client_key TEXT,
  p_lines JSONB,
  p_fee_cover BIGINT,
  p_payment_method TEXT,
  p_is_anonymous BOOLEAN,
  p_source_code TEXT,
  p_contact JSONB,
  p_actor JSONB,
  p_site_id UUID,
  p_repeat_check TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT h.tenant_id INTO v_tenant FROM public.resolve_verified_host(p_host) AS h WHERE h.state = 'active';

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'host_not_admitted'
      USING ERRCODE = '42501',
            DETAIL = 'The host is not an active claimed name.';
  END IF;

  RETURN tenant_guard.begin_checked_line_gift(
    v_tenant, p_host, p_entry_surface, p_client_key, p_lines, p_fee_cover,
    p_payment_method, p_is_anonymous, p_source_code, p_contact, p_actor, p_site_id, p_repeat_check
  );
END;
$$;

ALTER FUNCTION public.check_signed_in_repeat_gift(TEXT, TEXT, TEXT, JSONB, BIGINT, UUID, JSONB)
  OWNER TO postgres;
ALTER FUNCTION public.begin_checked_line_gift(TEXT, TEXT, TEXT, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, JSONB, JSONB, UUID, TEXT)
  OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.check_signed_in_repeat_gift(TEXT, TEXT, TEXT, JSONB, BIGINT, UUID, JSONB),
  public.begin_checked_line_gift(TEXT, TEXT, TEXT, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, JSONB, JSONB, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.check_signed_in_repeat_gift(TEXT, TEXT, TEXT, JSONB, BIGINT, UUID, JSONB),
  public.begin_checked_line_gift(TEXT, TEXT, TEXT, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, JSONB, JSONB, UUID, TEXT)
  TO service_role;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
