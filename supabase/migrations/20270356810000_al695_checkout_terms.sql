-- EXPAND-EXCEPTION: Replaces six functions in place with the same signature, owner and grants. For a caller that sends no shown_terms they answer as before; the config step only gains one key, which the running release ignores. checkout_giving_config() stays for the running release. The REVOKEs on the new functions only clear the default PUBLIC grant, and CREATE on the schema tenant_guard is lent and taken back in this file. issue=AL-695
-- AL-695, Phase 13 PRD section D rule 6: checkout shows the donor what a gift
-- to a fund is for, and exactly those words are saved on the gift. It extends
-- purpose_snapshot of 20270313060000 (gift lines) and 20270356610000 (monthly
-- sign-up). There is no new table and no new column.
--
-- 1. private.checkout_fund_terms() is the only place that builds the words.
--    They repeat the fund record and add nothing: the fund's name, from
--    private.posted_line_name, and its public note on the next line.
--    The restriction class is not among them: checkout never gives
--    restriction metadata (identity-and-access, add-organization-level-funds).
--    organization_fund_class still saves it with the gift.
--    A fund without a public note has no words, because checkout then shows
--    only where the gift goes. A worker, a worker's fund, a system fund and a
--    fund without a name have none either. The digest covers the text and the
--    reference, which names the fund, so the digest of another fund never fits.
-- 2. public.checkout_shown_terms() answers these words for a guest, for a
--    request that checkout_giving_config() admits. Only the server may call
--    it, and checkout works without its answer. The config step of
--    tenant_guard.signed_in_gift() answers them for a signed-in donor, but
--    not for a closed or hidden fund, which a donor with a gift in progress
--    may still open.
-- 3. The browser sends back digests only, in p_contact.shown_terms: an object
--    from fund ID to digest. That needs no new signature beside the running
--    release, as anchor_date of a monthly sign-up did before. Text from a
--    caller is never read.
--    Both intake commands build the words again before they write anything.
--    If a digest does not fit, they raise terms_changed (22023) with the words
--    of now as DETAIL. Nothing is saved and nothing is queued for Stripe.
-- 4. A line hands its digest to its table in purpose_snapshot.shown_digest.
--    The trigger replaces that value, builds the words once more and saves
--    text, reference and digest beside the evidence, with the state captured,
--    only when the digest fits. Otherwise the line stays not_captured.
-- 5. A posted line takes the words from the donor's own line. When staff
--    changed the split it stays not_captured, because the donor saw no words
--    for the new split. The intake lines keep theirs. A monthly payment names
--    the words of the sign-up in monthly_signup_terms.donor_terms; its own
--    donor_terms stays not_captured, because nobody saw a page that day.
--
-- Still not_captured: a page from before this release, a gift to a worker (its
-- words need the organization's own policy, #1052), a fund without words, and
-- a payment that staff entered.
--
-- A repeated request. The digest is no part of the comparison that decides
-- whether a key was used for another gift. A page that was reloaded after a
-- rename sends the same key with the new digest, and must get its gift back
-- and not a refusal. The lookup by key comes before the check of the words, so
-- a repeat keeps the first gift and its saved words.
--
-- No rename can come between the check and the lines: both commands hold the
-- funds, and every command that changes a fund's name or note takes the row
-- FOR UPDATE first.
--
-- Nothing here raises but terms_changed. A shown_terms of another shape counts
-- as absent. A fund that closed in between still answers target_not_found,
-- which comes first.
--
-- A fund that has become a worker's since: the words leave the posted line and
-- the monthly terms (text NULL), as its name does, and the digest stays.
--
-- Older rows are not rewritten. Nobody but postgres reads the values.
-- tenant_guard gets INSERT on donation_intake_lines.purpose_snapshot; on
-- recurring_line_terms it had INSERT on the table already.
--
-- Locks: SHARE ROW EXCLUSIVE on posted_gift_lines for the new trigger, held
-- until COMMIT. No row is read or written. lock_timeout is 5s.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at its first CREATE FUNCTION (42723). This file has committed when this
-- read-only check is true:
-- SELECT to_regprocedure('private.checkout_fund_terms(uuid,uuid)') IS NOT NULL.
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20270356810000.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.checkout_fund_terms(p_tenant_id UUID, p_fund_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'name', words.name,
           'text', words.text,
           'reference', words.reference,
           'digest', private.line_purpose_digest(
             pg_catalog.jsonb_build_object('text', words.text, 'reference', words.reference)
           )
         )
    FROM (
      SELECT fund.name,
             pg_catalog.concat_ws(E'\n', fund.name, fund.note) AS text,
             pg_catalog.jsonb_build_object(
               'kind', 'checkout_fund_terms',
               'version', 1,
               'fund_id', fund.id
             ) AS reference
        FROM (
          SELECT f.id,
                 NULLIF(pg_catalog.btrim(private.posted_line_name(p_tenant_id, f.id, NULL)), '') AS name,
                 NULLIF(pg_catalog.btrim(f.public_note), '') AS note
            FROM public.funds AS f
           WHERE f.tenant_id = p_tenant_id
             AND f.id = p_fund_id
             AND f.missionary_id IS NULL
             AND f.fund_kind IN ('organization', 'project', 'campaign', 'other')
        ) AS fund
       WHERE fund.name IS NOT NULL
         AND fund.note IS NOT NULL
    ) AS words;
$$;

-- The words of each fund that a list of targets or gift lines names, once, in
-- the order of the list.
CREATE FUNCTION private.checkout_terms_for(p_tenant_id UUID, p_targets JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('fund_id', asked.fund_id) || words.terms
             ORDER BY asked.place
           ),
           '[]'::JSONB
         )
    FROM (
      SELECT pg_catalog.lower(t.value ->> 'fund_id') AS fund_id, pg_catalog.min(t.place) AS place
        FROM pg_catalog.jsonb_array_elements(
               CASE WHEN pg_catalog.jsonb_typeof(p_targets) = 'array' THEN p_targets ELSE '[]'::JSONB END
             ) WITH ORDINALITY AS t(value, place)
       WHERE NOT (t.value ? 'missionary_id')
         AND (t.value ->> 'fund_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       GROUP BY 1
    ) AS asked
   CROSS JOIN LATERAL (
     SELECT private.checkout_fund_terms(p_tenant_id, asked.fund_id::UUID) AS terms
   ) AS words
   WHERE words.terms IS NOT NULL;
$$;

-- Whether the donor saw other words for one of the lines than the fund has now.
CREATE FUNCTION private.shown_terms_changed(p_tenant_id UUID, p_lines JSONB, p_shown JSONB)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
     CROSS JOIN LATERAL (
       SELECT p_shown ->> pg_catalog.lower(l.value ->> 'fund_id') AS digest
     ) AS shown
     WHERE shown.digest IS NOT NULL
       AND shown.digest IS DISTINCT FROM
           private.checkout_fund_terms(p_tenant_id, (l.value ->> 'fund_id')::UUID) ->> 'digest'
  );
$$;

-- A saved value with the words the donor saw, if the fund still has them.
CREATE FUNCTION private.with_shown_terms(
  p_value JSONB,
  p_tenant_id UUID,
  p_fund_id UUID,
  p_shown_digest TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_terms JSONB;
BEGIN
  IF p_shown_digest IS NULL
     OR p_value #>> '{donor_terms,state}' IS DISTINCT FROM 'not_captured' THEN
    RETURN p_value;
  END IF;

  v_terms := private.checkout_fund_terms(p_tenant_id, p_fund_id);

  IF (v_terms ->> 'digest' = p_shown_digest) IS NOT TRUE THEN
    RETURN p_value;
  END IF;

  RETURN pg_catalog.jsonb_set(
    p_value,
    '{donor_terms}',
    (p_value -> 'donor_terms') || (v_terms - 'name') || '{"state": "captured"}'::JSONB
  );
END;
$$;

-- What a gift repeats of the donor's saved words. p_present is
-- private.line_purpose_target() of the same fund or worker.
CREATE FUNCTION private.donor_terms_at_posting(p_donor_terms JSONB, p_present JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT (p_donor_terms - 'evidence')
           || CASE
                WHEN p_donor_terms ->> 'state' = 'captured'
                 AND (p_present -> 'identity' ->> 'kind' = 'ministry_assignment'
                      OR p_present -> 'identity' ->> 'fund_kind' = 'missionary')
                  THEN '{"text": null}'::JSONB
                ELSE '{}'::JSONB
              END;
$$;

CREATE FUNCTION private.shown_terms_of_posted_line()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_given JSONB := NEW.purpose_snapshot #> '{donor_terms,evidence,reference}';
  v_terms JSONB;
BEGIN
  SELECT private.donor_terms_at_posting(
           l.purpose_snapshot -> 'donor_terms',
           private.line_purpose_target(NEW.tenant_id, NEW.fund_id, NEW.missionary_id)
         )
    INTO v_terms
    FROM public.donation_intake_lines AS l
   WHERE l.tenant_id = NEW.tenant_id
     AND l.donation_id = (v_given ->> 'donation_id')::UUID
     AND l.line_number = (v_given ->> 'line_number')::INTEGER
     AND l.purpose_snapshot #>> '{donor_terms,state}' = 'captured';

  IF v_terms IS NOT NULL THEN
    NEW.purpose_snapshot := pg_catalog.jsonb_set(
      NEW.purpose_snapshot,
      '{donor_terms}',
      (NEW.purpose_snapshot -> 'donor_terms') || v_terms
    );
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION public.checkout_shown_terms(
  p_host TEXT,
  p_targets JSONB,
  p_source_site UUID
)
RETURNS JSONB
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.checkout_terms_for(d.tenant_id, p_targets)
    FROM public.site_domains AS d
    JOIN public.tenants AS t
      ON t.id = d.tenant_id
     AND t.status = 'active'
    JOIN public.sites AS s
      ON s.tenant_id = d.tenant_id
     AND s.id = d.site_id
     AND s.status = 'active'
   CROSS JOIN LATERAL private.giving_config_for(d.tenant_id, p_targets, p_source_site, NULL::UUID, d.host) AS c
   WHERE d.host = CASE
           WHEN pg_catalog.octet_length(p_host) <= 300
           THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
         END
     AND d.state = 'active'
     AND 'website' = ANY (d.surfaces);
$$;

ALTER FUNCTION private.checkout_fund_terms(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.checkout_terms_for(UUID, JSONB) OWNER TO postgres;
ALTER FUNCTION private.shown_terms_changed(UUID, JSONB, JSONB) OWNER TO postgres;
ALTER FUNCTION private.with_shown_terms(JSONB, UUID, UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION private.donor_terms_at_posting(JSONB, JSONB) OWNER TO postgres;
ALTER FUNCTION private.shown_terms_of_posted_line() OWNER TO postgres;
ALTER FUNCTION public.checkout_shown_terms(TEXT, JSONB, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.checkout_fund_terms(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.checkout_terms_for(UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.shown_terms_changed(UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.with_shown_terms(JSONB, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.donor_terms_at_posting(JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.shown_terms_of_posted_line()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.checkout_shown_terms(TEXT, JSONB, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.checkout_fund_terms(UUID, UUID) TO postgres;
GRANT EXECUTE ON FUNCTION private.checkout_terms_for(UUID, JSONB) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.shown_terms_changed(UUID, JSONB, JSONB) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.with_shown_terms(JSONB, UUID, UUID, TEXT) TO postgres;
GRANT EXECUTE ON FUNCTION private.donor_terms_at_posting(JSONB, JSONB) TO postgres;
GRANT EXECUTE ON FUNCTION private.shown_terms_of_posted_line() TO postgres;
GRANT EXECUTE ON FUNCTION public.checkout_shown_terms(TEXT, JSONB, UUID)
  TO service_role;

GRANT INSERT (purpose_snapshot) ON TABLE public.donation_intake_lines TO tenant_guard;


CREATE OR REPLACE FUNCTION private.purpose_donation_intake_line()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_currency TEXT;
  v_is_monthly BOOLEAN;
  v_target JSONB;
  v_shown TEXT := NEW.purpose_snapshot ->> 'shown_digest';
BEGIN
  SELECT d.currency, d.is_recurring
    INTO v_currency, v_is_monthly
    FROM public.donations AS d
   WHERE d.tenant_id = NEW.tenant_id
     AND d.id = NEW.donation_id;

  -- The worker's name is left out: this row is sealed, and the worker may be
  -- restricted later.
  v_target := pg_catalog.jsonb_set(
    private.line_purpose_target(NEW.tenant_id, NEW.fund_id, NEW.missionary_id),
    '{identity,missionary_display_name}',
    'null'::JSONB
  ) || '{"identity_as_of": "giving"}'::JSONB;

  NEW.purpose_snapshot := private.with_shown_terms(private.line_purpose_value(
    v_target,
    NEW.amount,
    v_currency,
    NEW.is_fee_cover,
    v_is_monthly,
    'designation',
    pg_catalog.jsonb_build_object('donation_id', NEW.donation_id, 'line_number', NEW.line_number),
    private.line_purpose_digest((v_target -> 'identity') - 'missionary_display_name')
  ), NEW.tenant_id, NEW.fund_id, v_shown);

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.purpose_recurring_line_term()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_previous RECORD;
  v_is_signup BOOLEAN;
  v_currency TEXT;
  v_target JSONB;
  v_shown TEXT := NEW.purpose_snapshot ->> 'shown_digest';
BEGIN
  SELECT t.fund_id, t.missionary_id, t.purpose_snapshot
    INTO v_previous
    FROM public.recurring_line_terms AS t
   WHERE t.tenant_id = NEW.tenant_id
     AND t.line_id = NEW.line_id
     AND t.version_num < NEW.version_num
   ORDER BY t.version_num DESC
   LIMIT 1;
  v_is_signup := NOT FOUND;

  SELECT g.currency
    INTO v_currency
    FROM public.recurring_groups AS g
   WHERE g.tenant_id = NEW.tenant_id
     AND g.id = NEW.group_id;

  -- A copy of an empty value stays empty: what the line was for at sign-up is
  -- not known, and today's text would be a guess.
  IF NOT v_is_signup
     AND v_previous.fund_id IS NOT DISTINCT FROM NEW.fund_id
     AND v_previous.missionary_id IS NOT DISTINCT FROM NEW.missionary_id THEN
    -- The worker may have been restricted since, so the name is asked again. The
    -- digest does not cover it.
    NEW.purpose_snapshot := pg_catalog.jsonb_set(
      v_previous.purpose_snapshot,
      '{identity,missionary_display_name}',
      private.line_purpose_target(NEW.tenant_id, NEW.fund_id, NEW.missionary_id)
        #> '{identity,missionary_display_name}'
    ) || pg_catalog.jsonb_build_object(
      'coverage', pg_catalog.jsonb_build_object('amount', NEW.amount_cents, 'currency', v_currency)
    );

    RETURN NEW;
  END IF;

  v_target := private.line_purpose_target(NEW.tenant_id, NEW.fund_id, NEW.missionary_id)
    || pg_catalog.jsonb_build_object(
         'identity_as_of', CASE WHEN v_is_signup THEN 'signup' ELSE 'terms_change' END
       );

  -- This row is the sign-up terms, so it has no reference to them.
  NEW.purpose_snapshot := private.with_shown_terms(private.line_purpose_value(
    v_target,
    NEW.amount_cents,
    v_currency,
    NEW.is_fee_cover,
    TRUE,
    'designation',
    pg_catalog.jsonb_build_object(
      'recurring_group_id', NEW.group_id,
      'recurring_line_id', NEW.line_id,
      'term_rev', NEW.term_rev
    ),
    private.line_purpose_digest((v_target -> 'identity') - 'missionary_display_name')
  ) - 'monthly_signup_terms', NEW.tenant_id, NEW.fund_id, v_shown);

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.monthly_signup_terms(p_tenant_id uuid, p_donation_id uuid, p_line_number integer, p_fund_id uuid, p_missionary_id uuid, p_is_fee_cover boolean, p_amount bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_payment RECORD;
  v_match RECORD;
  v_held JSONB;
  v_present JSONB;
BEGIN
  SELECT d.is_recurring,
         i.id AS invoice_id,
         i.group_id,
         o.term_rev,
         d.is_recurring IS NOT TRUE OR EXISTS (
           SELECT 1
             FROM public.recurring_invoice_cases AS c
            WHERE c.tenant_id = i.tenant_id
              AND c.inv_row_id = i.id
              AND c.kind IN ('amount_mismatch', 'unexpected_period')
         ) AS by_staff
    INTO v_payment
    FROM public.donations AS d
    LEFT JOIN public.recurring_invoices AS i
      ON i.tenant_id = d.tenant_id
     AND i.provider_account_id = d.provider_account_ref
     AND i.livemode = d.livemode
     AND i.pi_id = d.stripe_payment_intent_id
    LEFT JOIN public.recurring_occurrences AS o
      ON o.tenant_id = i.tenant_id
     AND o.id = i.occurrence_id
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donation_id;

  IF v_payment.is_recurring IS NOT TRUE AND v_payment.invoice_id IS NULL THEN
    RETURN NULL;
  END IF;

  WITH version AS (
    SELECT DISTINCT ON (t.line_id)
           t.id, t.term_rev, t.version_num, t.fund_id, t.missionary_id, t.is_fee_cover,
           t.amount_cents, t.purpose_snapshot, l.line_num
      FROM public.recurring_line_terms AS t
      JOIN public.recurring_lines AS l
        ON l.tenant_id = t.tenant_id
       AND l.id = t.line_id
     WHERE t.tenant_id = p_tenant_id
       AND t.group_id = v_payment.group_id
       AND t.term_rev <= v_payment.term_rev
     ORDER BY t.line_id, t.term_rev DESC
  ), placed AS (
    SELECT v.*, pg_catalog.row_number() OVER (ORDER BY v.line_num) AS place
      FROM version AS v
  ), same_target AS (
    SELECT p.*,
           pg_catalog.count(*) OVER () AS fits,
           (p.place = p_line_number AND p.amount_cents = p_amount) IS TRUE AS in_place
      FROM placed AS p
     WHERE p.fund_id IS NOT DISTINCT FROM p_fund_id
       AND p.missionary_id IS NOT DISTINCT FROM p_missionary_id
       AND p.is_fee_cover = p_is_fee_cover
  )
  SELECT s.id, s.term_rev, s.version_num, s.purpose_snapshot, s.fits, s.in_place
    INTO v_match
    FROM same_target AS s
   ORDER BY s.in_place DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN '{"state": "terms_version_not_found"}'::JSONB;
  END IF;

  IF v_match.fits > 1 AND (v_payment.by_staff OR NOT v_match.in_place) THEN
    RETURN '{"state": "line_not_identified"}'::JSONB;
  END IF;

  IF v_match.purpose_snapshot IS NULL THEN
    RETURN '{"state": "signup_older_than_record"}'::JSONB;
  END IF;

  v_present := private.line_purpose_target(p_tenant_id, p_fund_id, p_missionary_id);
  v_held := private.line_purpose_at_posting(v_match.purpose_snapshot, v_present);

  RETURN v_held || pg_catalog.jsonb_build_object(
    'state', CASE WHEN v_payment.by_staff THEN 'allocated_by_staff' ELSE 'found' END,
    'term_id', v_match.id,
    'term_rev', v_match.term_rev,
    'version_number', v_match.version_num,
    -- Without a saved identity the held one is of today, and so is its date.
    'identity_as_of', CASE
      WHEN pg_catalog.jsonb_typeof(v_match.purpose_snapshot -> 'identity') = 'object'
        THEN COALESCE(v_match.purpose_snapshot -> 'identity_as_of', v_held -> 'identity_as_of')
      ELSE v_held -> 'identity_as_of'
    END,
    'coverage', v_match.purpose_snapshot -> 'coverage',
    'digest', private.line_purpose_digest((v_held -> 'identity') - 'missionary_display_name'),
    'donor_terms', private.donor_terms_at_posting(v_match.purpose_snapshot -> 'donor_terms', v_present)
  );
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.begin_line_gift(p_tenant_id uuid, p_host text, p_entry_surface text, p_client_key text, p_lines jsonb, p_fee_cover bigint, p_payment_method text, p_is_anonymous boolean, p_source_code text, p_contact jsonb, p_actor jsonb, p_site_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_status TEXT;
  v_host TEXT;
  v_state TEXT;
  v_site UUID;
  v_surfaces TEXT[];
  v_site_status TEXT;
  v_key_digest TEXT;
  v_code TEXT;
  v_email TEXT;
  v_first TEXT;
  v_last TEXT;
  v_address JSONB;
  v_actor_user UUID;
  v_actor_email TEXT;
  v_actor_confirmed BOOLEAN;
  v_request JSONB;
  v_request_digest TEXT;
  v_existing RECORD;
  v_line RECORD;
  v_target TEXT;
  v_line_entity UUID;
  v_reserved BOOLEAN;
  v_active BOOLEAN;
  v_visibility TEXT;
  v_entity UUID;
  v_sum BIGINT;
  v_binding RECORD;
  v_fee_fund UUID;
  v_currency TEXT;
  v_source UUID;
  v_unlisted TEXT;
  v_id UUID;
  v_number INTEGER;
  v_operation UUID;
  v_operation_status TEXT;
  v_operation_unknown BOOLEAN;
  v_replay RECORD;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The intake command runs only at READ COMMITTED.';
  END IF;

  v_status := private.share_lock_tenant(p_tenant_id);
  v_host := CASE
              WHEN pg_catalog.octet_length(p_host) <= 300
              THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
            END;
  v_actor_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_actor ->> 'email')), '');
  v_actor_confirmed := CASE WHEN pg_catalog.jsonb_typeof(p_actor -> 'email_confirmed') = 'boolean'
                            THEN (p_actor ->> 'email_confirmed')::BOOLEAN END;
  v_actor_user := CASE WHEN (p_actor ->> 'user_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       THEN (p_actor ->> 'user_id')::UUID END;

  IF p_entry_surface = 'website' THEN
    SELECT l.state, l.surfaces
      INTO v_state, v_surfaces
      FROM private.share_lock_site_domain(p_tenant_id, v_host) AS l;
    IF FOUND THEN
      SELECT d.site_id
        INTO v_site
        FROM public.site_domains AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.host = v_host;
    END IF;
    IF (v_state = 'active'
        AND 'website' = ANY (v_surfaces)
        AND v_site IS NOT NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'A guest gives only on an active claimed name of a Site.';
    END IF;
    SELECT s.status
      INTO v_site_status
      FROM public.sites AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.id = v_site
       FOR SHARE;
    IF (v_site_status = 'active') IS NOT TRUE THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'A guest gives only on an active Site.';
    END IF;
    IF p_actor IS NOT NULL THEN
      RAISE EXCEPTION 'actor_not_admitted'
        USING ERRCODE = '22023',
              DETAIL = 'A gift on a Site''s name is a guest''s; a signed-in gift is given on Core by its designation.';
    END IF;
    IF p_site_id IS NOT NULL THEN
      RAISE EXCEPTION 'source_site_not_admitted'
        USING ERRCODE = '22023',
              DETAIL = 'A Site''s checkout takes its Site from its name; only a hand-off to the home domain names one.';
    END IF;
  ELSIF p_entry_surface = 'donor_account' THEN
    IF (v_actor_user IS NOT NULL AND v_actor_confirmed IS NOT NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'actor_required'
        USING ERRCODE = '22023',
              DETAIL = 'A signed-in gift names the verified signed-in giver.';
    END IF;
    IF private.lock_donor_assignment(p_tenant_id, v_actor_user) IS NOT TRUE THEN
      RAISE EXCEPTION 'donor_assignment_required'
        USING ERRCODE = '42501',
              DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
    END IF;
    v_site := NULL;
    IF p_site_id IS NOT NULL THEN
      SELECT s.id
        INTO v_site
        FROM public.sites AS s
       WHERE s.tenant_id = p_tenant_id
         AND s.id = p_site_id
         AND s.status = 'active'
         FOR SHARE;
    END IF;
  ELSE
    RAISE EXCEPTION 'host_not_admitted'
      USING ERRCODE = '42501',
            DETAIL = 'The entry surface is website or donor_account.';
  END IF;

  IF (v_status = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  IF (p_client_key IS NOT NULL
      AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
      AND p_client_key !~ '[[:cntrl:]]') IS NOT TRUE THEN
    RAISE EXCEPTION 'client_key_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A client key is 1 to 200 characters with no control character.';
  END IF;

  v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    CASE WHEN p_entry_surface = 'website'
         THEN 'guest:' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex')
         ELSE p_client_key
    END, 'UTF8')), 'hex');
  v_code := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_source_code)), '');
  v_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_contact ->> 'email')), '');
  v_first := NULLIF(pg_catalog.btrim(p_contact ->> 'first_name'), '');
  v_last := NULLIF(pg_catalog.btrim(p_contact ->> 'last_name'), '');
  v_address := CASE WHEN pg_catalog.jsonb_typeof(p_contact -> 'address') = 'object'
                    THEN p_contact -> 'address' END;
  v_request := pg_catalog.jsonb_build_object(
    'host', v_host,
    'entry_surface', p_entry_surface,
    'lines', p_lines,
    'fee_cover', p_fee_cover,
    'payment_method', p_payment_method,
    'is_anonymous', p_is_anonymous,
    'source_code', v_code,
    'contact', pg_catalog.jsonb_build_object(
      'email', v_email, 'first_name', v_first, 'last_name', v_last, 'address', v_address
    ),
    'actor', pg_catalog.jsonb_build_object(
      'user_id', v_actor_user, 'email', v_actor_email, 'email_confirmed', v_actor_confirmed
    ),
    'source_site', p_site_id
  );
  v_request_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_request::TEXT, 'UTF8')), 'hex');

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('begin_line_gift:' || p_tenant_id::TEXT || ':' || v_key_digest, 0)
  );

  SELECT r.request_digest, r.donation_id
    INTO v_existing
    FROM public.donation_intake_requests AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.key_digest = v_key_digest;

  IF NOT FOUND THEN
    IF (p_payment_method = 'card') IS NOT TRUE THEN
      RAISE EXCEPTION 'payment_method_refused'
        USING ERRCODE = '22023',
              DETAIL = 'A gift is paid by card.';
    END IF;

    IF p_is_anonymous IS NULL THEN
      RAISE EXCEPTION 'anonymity_required'
        USING ERRCODE = '22023',
              DETAIL = 'The giver chooses whether the gift is anonymous.';
    END IF;

    IF (pg_catalog.jsonb_typeof(p_contact) = 'object'
        AND v_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
        AND pg_catalog.char_length(v_email) <= 254
        AND pg_catalog.char_length(COALESCE(v_first, '')) <= 200
        AND pg_catalog.char_length(COALESCE(v_last, '')) <= 200) IS NOT TRUE THEN
      RAISE EXCEPTION 'contact_required'
        USING ERRCODE = '22023',
              DETAIL = 'A gift names an address to write to.';
    END IF;

    IF (pg_catalog.jsonb_typeof(p_lines) = 'array'
        AND pg_catalog.jsonb_array_length(p_lines) BETWEEN 1 AND 99
        AND p_fee_cover IS NOT NULL
        AND p_fee_cover >= 0
        AND p_fee_cover <= 1000000000000) IS NOT TRUE THEN
      RAISE EXCEPTION 'lines_invalid'
        USING ERRCODE = '22023',
              DETAIL = 'A gift has 1 to 99 donor lines and a fee cover of zero or more cents.';
    END IF;

    PERFORM 1
       FROM public.funds AS f
      WHERE f.tenant_id = p_tenant_id
        AND f.id IN (
          SELECT (l.value ->> 'fund_id')::UUID
            FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
           WHERE pg_catalog.jsonb_typeof(l.value) = 'object'
             AND l.value ? 'fund_id'
             AND NOT (l.value ? 'missionary_id')
             AND (l.value ->> 'fund_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        )
      ORDER BY f.id
        FOR KEY SHARE;

    v_sum := 0;
    v_entity := NULL;
    FOR v_line IN
      SELECT l.value, l.ordinality
        FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ordinality)
    LOOP
      IF (pg_catalog.jsonb_typeof(v_line.value) = 'object'
          AND pg_catalog.jsonb_typeof(v_line.value -> 'amount') = 'number'
          AND (v_line.value ->> 'amount') ~ '^[1-9][0-9]{0,11}$'
          AND ((v_line.value ? 'fund_id') <> (v_line.value ? 'missionary_id'))
          AND (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(v_line.value)) = 2
          AND COALESCE(v_line.value ->> 'fund_id', v_line.value ->> 'missionary_id')
                ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'lines_invalid'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names one fund or worker and a whole number of cents above zero.', v_line.ordinality);
      END IF;

      v_target := COALESCE(v_line.value ->> 'fund_id', v_line.value ->> 'missionary_id');
      v_line_entity := NULL;
      v_reserved := false;
      v_active := true;
      v_visibility := NULL;
      IF v_line.value ? 'fund_id' THEN
        SELECT f.legal_entity_id, f.is_reserved_fee_cover, f.is_active, f.public_visibility
          INTO v_line_entity, v_reserved, v_active, v_visibility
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

      IF v_line_entity IS NULL THEN
        RAISE EXCEPTION 'target_not_found'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
      END IF;
      IF v_reserved THEN
        RAISE EXCEPTION 'reserved_fund_line'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names the reserved fee-cover fund.', v_line.ordinality);
      END IF;
      IF v_active IS NOT TRUE OR (v_line.value ? 'fund_id' AND v_visibility = 'hidden') THEN
        RAISE EXCEPTION 'target_not_found'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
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

    SELECT b.id, b.provider_account_ref, b.livemode, b.status
      INTO v_binding
      FROM public.payment_account_bindings AS b
     WHERE b.tenant_id = p_tenant_id
       AND b.legal_entity_id = v_entity
       AND b.livemode = false
       AND b.status IN ('pending', 'active', 'restricted')
       FOR SHARE;

    IF NOT FOUND OR (v_binding.status = 'active') IS NOT TRUE THEN
      RAISE EXCEPTION 'binding_unavailable'
        USING ERRCODE = '55000',
              DETAIL = 'The legal entity has no active test-mode payment account binding.';
    END IF;

    IF p_fee_cover > 0 THEN
      SELECT f.id
        INTO v_fee_fund
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.legal_entity_id = v_entity
         AND f.is_reserved_fee_cover;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'fee_fund_missing'
          USING ERRCODE = '55000',
                DETAIL = 'The legal entity has no reserved fee-cover fund.';
      END IF;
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

    IF private.shown_terms_changed(p_tenant_id, p_lines, p_contact -> 'shown_terms') THEN
      RAISE EXCEPTION 'terms_changed'
        USING ERRCODE = '22023',
              DETAIL = private.checkout_terms_for(p_tenant_id, p_lines)::TEXT;
    END IF;

    IF v_code ~ '^[a-z0-9][a-z0-9_-]{0,63}$' THEN
      SELECT c.id
        INTO v_source
        FROM public.giving_source_codes AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.code = v_code
         AND c.is_active;
      IF NOT FOUND THEN
        v_unlisted := v_code;
      END IF;
    END IF;

    v_id := pg_catalog.gen_random_uuid();

    INSERT INTO public.donation_intake_requests (tenant_id, key_digest, request_digest, donation_id)
    VALUES (p_tenant_id, v_key_digest, v_request_digest, v_id)
    ON CONFLICT (tenant_id, key_digest) DO NOTHING;

    IF FOUND THEN
      INSERT INTO public.donations (
        id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode,
        amount, currency, payment_method, is_anonymous, site_id, entry_surface, source_code_id,
        unlisted_source_code
      )
      VALUES (
        v_id, p_tenant_id, v_entity, v_binding.id, v_binding.provider_account_ref, false,
        v_sum + p_fee_cover, v_currency, p_payment_method, p_is_anonymous, v_site, p_entry_surface,
        v_source, v_unlisted
      );

      v_number := 0;
      FOR v_line IN
        SELECT l.value
          FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ordinality)
         ORDER BY l.ordinality
      LOOP
        v_number := v_number + 1;
        INSERT INTO public.donation_intake_lines (
          tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount,
          purpose_snapshot
        )
        VALUES (
          p_tenant_id, v_id, v_entity, v_number,
          (v_line.value ->> 'fund_id')::UUID, (v_line.value ->> 'missionary_id')::UUID,
          false, (v_line.value ->> 'amount')::BIGINT,
          pg_catalog.jsonb_build_object(
            'shown_digest', p_contact -> 'shown_terms' ->> pg_catalog.lower(v_line.value ->> 'fund_id')
          )
        );
      END LOOP;

      IF p_fee_cover > 0 THEN
        INSERT INTO public.donation_intake_lines (
          tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount
        )
        VALUES (p_tenant_id, v_id, v_entity, v_number + 1, v_fee_fund, NULL, true, p_fee_cover);
      END IF;

      INSERT INTO public.donation_intake_contacts (
        tenant_id, donation_id, legal_entity_id, email, first_name, last_name, address,
        actor_user_id, actor_email, actor_email_confirmed
      )
      VALUES (
        p_tenant_id, v_id, v_entity, v_email, v_first, v_last, v_address,
        v_actor_user, v_actor_email, v_actor_confirmed
      );

      v_operation := tenant_guard.money_enqueue_payment_request(v_id);

      INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
      VALUES (
        p_tenant_id,
        v_actor_user,
        'gift_intake_begun',
        'donation',
        v_id::TEXT,
        pg_catalog.jsonb_build_object(
          'entry_surface', p_entry_surface,
          'site_id', v_site,
          'lines', pg_catalog.jsonb_array_length(p_lines),
          'fee_cover', p_fee_cover,
          'request_digest', v_request_digest,
          'operation_id', v_operation
        )
      );

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'created',
        'donation_id', v_id,
        'operation_id', v_operation,
        'tenant_id', tenant_guard.current_tenant_id(),
        'amount', v_sum + p_fee_cover,
        'currency', v_currency,
        'provider_account', v_binding.provider_account_ref,
        'payment_intent', NULL,
        'gift_state', 'open'
      );
    END IF;

    SELECT r.request_digest, r.donation_id
      INTO v_existing
      FROM public.donation_intake_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.key_digest = v_key_digest;
  END IF;

  IF (v_existing.request_digest = v_request_digest) IS NOT TRUE THEN
    RAISE EXCEPTION 'idempotency_key_reused'
      USING ERRCODE = '23505',
            DETAIL = 'This key began another gift; a new gift needs a new key.';
  END IF;

  SELECT d.id, d.amount, d.currency, d.provider_account_ref, d.stripe_payment_intent_id, d.status
    INTO v_replay
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = v_existing.donation_id;

  SELECT o.id, o.status, o.outcome_unknown
    INTO v_operation, v_operation_status, v_operation_unknown
    FROM public.donation_saga_outbox AS o
   WHERE o.tenant_id = p_tenant_id
     AND o.donation_id = v_existing.donation_id
     AND o.request_kind = 'create_payment';

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'replayed',
    'donation_id', v_replay.id,
    'operation_id', v_operation,
    'tenant_id', tenant_guard.current_tenant_id(),
    'amount', v_replay.amount,
    'currency', v_replay.currency,
    'provider_account', v_replay.provider_account_ref,
    'payment_intent', v_replay.stripe_payment_intent_id,
    'gift_state', CASE
                    WHEN v_replay.status = 'completed'
                      OR EXISTS (
                           SELECT 1
                             FROM public.payment_observations AS p
                            WHERE p.tenant_id = p_tenant_id
                              AND p.donation_id = v_replay.id
                              AND p.effect_kind = 'succeeded'
                         )
                      OR EXISTS (
                           SELECT 1
                             FROM public.payment_event_cases AS c
                            WHERE c.tenant_id = p_tenant_id
                              AND c.donation_id = v_replay.id
                              AND c.kind IN ('paid_after_abandon', 'paid_while_parked')
                         )
                    THEN 'paid'
                    WHEN EXISTS (
                           SELECT 1
                             FROM public.payment_observations AS p
                            WHERE p.tenant_id = p_tenant_id
                              AND p.donation_id = v_replay.id
                              AND p.effect_kind = 'canceled'
                         )
                      OR EXISTS (
                           SELECT 1
                             FROM public.donation_saga_outbox AS c
                            WHERE c.tenant_id = p_tenant_id
                              AND c.donation_id = v_replay.id
                              AND c.request_kind = 'cancel_payment'
                              AND c.status = 'linked'
                         )
                      OR (v_replay.stripe_payment_intent_id IS NULL
                          AND v_operation_status IN ('refused', 'abandoned'))
                      OR (v_replay.stripe_payment_intent_id IS NULL
                          AND v_operation_status = 'dead_letter'
                          AND v_operation_unknown IS FALSE)
                    THEN 'closed'
                    WHEN v_replay.status = 'abandoned'
                      OR v_operation_status IN ('refused', 'dead_letter', 'abandoned')
                    THEN 'unconfirmed'
                    ELSE 'open'
                  END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.begin_recurring_gift(p_tenant_id uuid, p_host text, p_surface text, p_key text, p_lines jsonb, p_fee bigint, p_pm text, p_anon boolean, p_source text, p_contact jsonb, p_actor jsonb, p_site_id uuid, p_cadence text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_host text;
  v_site uuid;
  v_user uuid;
  v_email text;
  v_key text;
  v_digest text;
  v_existing record;
  v_line jsonb;
  v_entity uuid;
  v_target_entity uuid;
  v_binding record;
  v_fee_fund uuid;
  v_code text;
  v_source uuid;
  v_group uuid;
  v_cohort uuid;
  v_leg uuid;
  v_epoch uuid;
  v_op uuid;
  v_total bigint;
  v_anchor date;
  v_params jsonb;
  v_customer text;
  v_items jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_host := lower(regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''));
  v_user := (p_actor->>'user_id')::uuid;
  v_email := lower(btrim(p_contact->>'email'));
  v_code := lower(btrim(p_source));
  v_group := gen_random_uuid();
  v_cohort := gen_random_uuid();
  v_leg := gen_random_uuid();
  v_epoch := gen_random_uuid();
  v_op := gen_random_uuid();
  v_total := p_fee;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE='25001';
  END IF;
  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'organization_inactive' USING ERRCODE='55000';
  END IF;
  IF p_surface = 'website' AND p_actor IS NULL AND p_site_id IS NULL THEN
    PERFORM 1 FROM private.share_lock_site_domain(p_tenant_id,v_host) d
     WHERE d.state='active' AND 'website'=ANY(d.surfaces);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
    END IF;
    SELECT s.id INTO v_site FROM public.site_domains d
      JOIN public.sites s ON s.tenant_id=d.tenant_id AND s.id=d.site_id
     WHERE d.tenant_id=p_tenant_id AND d.host=v_host AND s.status='active' FOR SHARE OF s;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
    END IF;
  ELSIF p_surface='donor_account' AND v_user IS NOT NULL THEN
    IF private.lock_donor_assignment(p_tenant_id,v_user) IS NOT TRUE
       OR NOT EXISTS (
         SELECT FROM public.account_links al
          WHERE al.tenant_id=p_tenant_id AND al.user_id=v_user AND al.party_id IS NOT NULL
       )
       OR private.own_giving_record(p_tenant_id,v_user,p_actor) IS NOT TRUE
       OR v_email IS DISTINCT FROM lower(btrim(p_actor->>'email')) THEN
      RAISE EXCEPTION 'donor_assignment_required' USING ERRCODE='42501';
    END IF;
    IF p_site_id IS NOT NULL THEN
      SELECT s.id INTO v_site FROM public.sites s WHERE s.tenant_id=p_tenant_id
       AND s.id=p_site_id AND s.status='active' FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'source_site_not_admitted' USING ERRCODE='22023';
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
  END IF;

  IF (length(p_key) BETWEEN 1 AND 200 AND p_key !~ '[[:cntrl:]]'
      AND (v_user IS NOT NULL OR p_key NOT LIKE 'login:%')) IS NOT TRUE THEN
    RAISE EXCEPTION 'client_key_invalid' USING ERRCODE='22023';
  END IF;
  v_key := encode(sha256(convert_to(coalesce('login:'||v_user::text||':','')||p_key,'UTF8')),'hex');
  v_digest := encode(sha256(convert_to(jsonb_build_array(v_host,p_surface,v_site,p_lines,p_fee,
    p_pm,p_anon,v_code,p_contact - 'shown_terms',p_actor,p_cadence)::text,'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended('monthly:'||p_tenant_id::text||':'||v_key,0));

  SELECT g.id,g.req_digest,g.commitment_status,g.provider_account_id,g.currency,c.id AS cohort_id,
         c.ctrl_state,l.sub_id,e.giving_tz,e.anchor_date,o.expected_cents,op.id AS op_id,
         -- Collection can precede allocation. Only the invoice returned by
         -- this checkout's create operation can confirm its first payment.
         EXISTS (
           SELECT FROM public.recurring_invoices i
           JOIN public.recurring_invoice_effects fx
             ON fx.tenant_id=i.tenant_id AND fx.inv_row_id=i.id
            AND (fx.provider_account_id,fx.livemode,fx.invoice_id)=(i.provider_account_id,i.livemode,i.invoice_id)
            AND fx.effect_kind='paid' AND fx.amount_cents=i.paid_cents
           WHERE i.tenant_id=g.tenant_id AND i.group_id=g.id AND i.leg_id=l.id
             AND i.provider_account_id=g.provider_account_id AND i.livemode=g.livemode
             AND op.request_kind='create_subscription' AND i.invoice_id=op.res_payload->>'latest_invoice_id'
             AND i.due_cents>0 AND i.paid_cents>0 AND i.pi_id IS NOT NULL
         ) AS first_invoice_paid,
         (op.request_kind='create_subscription' AND op.status='refused' AND NOT op.unknown_out
          AND g.commitment_status='not_started' AND o.status='not_started' AND l.sub_id IS NULL) AS creation_refused,
         op.res_payload->>'latest_invoice_id' AS invoice
    INTO v_existing
    FROM public.recurring_groups g
    JOIN public.recurring_cohorts c ON c.tenant_id=g.tenant_id AND c.group_id=g.id
    JOIN public.recurring_schedule_epochs e ON e.tenant_id=g.tenant_id AND e.cohort_id=c.id AND e.epoch_num=1
    JOIN public.recurring_execution_legs l ON l.tenant_id=g.tenant_id AND l.cohort_id=c.id AND l.leg_index=1 AND l.binding_epoch=1
    JOIN public.recurring_occurrences o ON o.tenant_id=g.tenant_id AND o.leg_id=l.id AND o.occ_num=1
    JOIN public.recurring_provider_ops op ON op.tenant_id=g.tenant_id AND op.cohort_id=c.id AND op.cohort_seq=1
   WHERE g.tenant_id=p_tenant_id AND g.key_digest=v_key;
  IF FOUND THEN
    IF v_existing.req_digest <> v_digest THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE='23505';
    END IF;
    IF v_existing.ctrl_state <> 'managed'
       AND NOT (v_existing.ctrl_state='control_lost' AND v_existing.creation_refused) THEN
      RAISE EXCEPTION 'binding_unavailable' USING ERRCODE='55000';
    END IF;
    RETURN jsonb_build_object('outcome','replayed','group_id',v_existing.id,'cohort_id',v_existing.cohort_id,
      'op_id',v_existing.op_id,'amount_cents',v_existing.expected_cents,'currency',v_existing.currency,
      'giving_tz',v_existing.giving_tz,'anchor_date',v_existing.anchor_date,'provider_account_id',v_existing.provider_account_id,
      'sub_id',v_existing.sub_id,'latest_invoice_id',v_existing.invoice,'status',v_existing.commitment_status,
      'first_invoice_paid',v_existing.first_invoice_paid);
  END IF;

  IF (p_pm='card' AND p_cadence='monthly' AND p_anon IS NOT NULL
      AND jsonb_typeof(p_lines)='array' AND jsonb_array_length(p_lines) BETWEEN 1 AND 20
      AND jsonb_array_length(p_lines)+(p_fee>0)::int<=20 AND p_fee BETWEEN 0 AND 99999999) IS NOT TRUE THEN
    RAISE EXCEPTION 'lines_invalid' USING ERRCODE='22023';
  END IF;
  IF (v_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
      AND length(v_email)<=254 AND length(coalesce(p_contact->>'first_name',''))<=200
      AND length(coalesce(p_contact->>'last_name',''))<=200) IS NOT TRUE THEN
    RAISE EXCEPTION 'contact_required' USING ERRCODE='22023';
  END IF;
  -- Match the close command's shortcut lock order without reordering stored lines.
  FOR v_line IN
    SELECT value FROM pg_catalog.jsonb_array_elements(p_lines)
    ORDER BY (value->>'fund_id')::uuid
  LOOP
    IF (jsonb_typeof(v_line->'amount')='number' AND v_line->>'amount' ~ '^[1-9][0-9]{0,7}$'
        AND (v_line ? 'fund_id') <> (v_line ? 'missionary_id')) IS NOT TRUE THEN
      RAISE EXCEPTION 'lines_invalid' USING ERRCODE='22023';
    END IF;
    IF v_line ? 'fund_id' THEN
      SELECT f.legal_entity_id INTO v_target_entity FROM public.funds f
       WHERE f.tenant_id=p_tenant_id AND f.id=(v_line->>'fund_id')::uuid
         AND f.is_active AND f.public_visibility<>'hidden' AND NOT f.is_reserved_fee_cover FOR SHARE;
    ELSE
      SELECT m.legal_entity_id INTO v_target_entity FROM public.missionaries m
       WHERE m.tenant_id=p_tenant_id AND m.id=(v_line->>'missionary_id')::uuid;
    END IF;
    IF v_target_entity IS NULL THEN
      RAISE EXCEPTION 'target_not_found' USING ERRCODE='22023';
    END IF;
    IF v_entity <> v_target_entity THEN
      RAISE EXCEPTION 'lines_span_entities' USING ERRCODE='22023';
    END IF;
    v_entity := v_target_entity;
    v_total := v_total+(v_line->>'amount')::bigint;
  END LOOP;
  IF v_total NOT BETWEEN 50 AND 99999999 OR p_fee*100>(v_total-p_fee)*5+10000 THEN
    RAISE EXCEPTION 'amount_out_of_range' USING ERRCODE='22023';
  END IF;
  SELECT b.id,b.provider_account_ref AS account INTO v_binding FROM public.payment_account_bindings b
    JOIN public.legal_entities e ON e.tenant_id=b.tenant_id AND e.id=b.legal_entity_id
   WHERE b.tenant_id=p_tenant_id AND b.legal_entity_id=v_entity AND NOT b.livemode
     AND b.status='active' AND e.currency='usd' FOR SHARE OF b;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'binding_unavailable' USING ERRCODE='55000';
  END IF;
  IF private.shown_terms_changed(p_tenant_id,p_lines,p_contact->'shown_terms') THEN
    RAISE EXCEPTION 'terms_changed' USING ERRCODE='22023',
      DETAIL=private.checkout_terms_for(p_tenant_id,p_lines)::text;
  END IF;
  IF p_fee>0 THEN
    SELECT f.id INTO STRICT v_fee_fund FROM public.funds f WHERE f.tenant_id=p_tenant_id
      AND f.legal_entity_id=v_entity AND f.is_reserved_fee_cover;
    p_lines := p_lines || jsonb_build_object('fund_id',v_fee_fund,'amount',p_fee);
  END IF;
  IF v_code ~ '^[a-z0-9][a-z0-9_-]{0,63}$' THEN
    SELECT id INTO v_source FROM public.giving_source_codes WHERE tenant_id=p_tenant_id AND code=v_code AND is_active;
  ELSE
    v_code := NULL;
  END IF;

  v_anchor := (clock_timestamp() AT TIME ZONE 'UTC')::date;
  IF p_contact->>'anchor_date' IS DISTINCT FROM to_char(v_anchor,'YYYY-MM-DD') THEN
    RAISE EXCEPTION 'schedule_changed' USING ERRCODE='22023', DETAIL=to_char(v_anchor,'YYYY-MM-DD');
  END IF;

  INSERT INTO public.recurring_groups
    (tenant_id,id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,
     cover_fees,pm_class,is_anonymous,site_id,surface,source_code_id,unlisted_code,
     key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
  VALUES (p_tenant_id,v_group,v_entity,v_binding.id,v_binding.account,false,'usd','monthly',
          p_fee>0,'card',p_anon,v_site,p_surface,v_source,CASE WHEN v_source IS NULL THEN v_code END,
          v_key,v_digest,false,'pending',1);
  INSERT INTO public.recurring_intake_contacts
    (tenant_id,group_id,email,first_name,last_name,address,actor_user_id,actor_email,email_confirmed)
  VALUES (p_tenant_id,v_group,v_email,nullif(btrim(p_contact->>'first_name'),''),
          nullif(btrim(p_contact->>'last_name'),''),nullif(p_contact->'address','null'::jsonb),
          v_user,p_actor->>'email',coalesce((p_actor->>'email_confirmed')::boolean,false));

  WITH "added" AS (
    INSERT INTO public.recurring_lines
      (tenant_id,group_id,legal_entity_id,line_num,fund_id,missionary_id,is_fee_cover,status)
    SELECT p_tenant_id,v_group,v_entity,n,(l->>'fund_id')::uuid,(l->>'missionary_id')::uuid,
           p_fee>0 AND n=jsonb_array_length(p_lines),'active'
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS lines(l,n)
    RETURNING *
  ), "terms" AS (
    INSERT INTO public.recurring_line_terms
      (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,
       amount_cents,effective_date,by_kind,by_user_id,purpose_snapshot)
    SELECT tenant_id,group_id,id,1,1,fund_id,missionary_id,is_fee_cover,
           (p_lines->(line_num-1)->>'amount')::bigint,v_anchor,'intake',v_user,
           pg_catalog.jsonb_build_object('shown_digest',p_contact->'shown_terms'->>fund_id::text) FROM "added"
    RETURNING line_id,amount_cents
  )
  SELECT jsonb_agg(jsonb_build_object('line_id',t.line_id,'amount_cents',t.amount_cents) ORDER BY a.line_num)
    INTO v_items FROM "terms" t JOIN "added" a ON a.id=t.line_id;

  IF v_user IS NOT NULL THEN
    SELECT pc.customer_id INTO v_customer FROM public.account_links al
      JOIN public.donors d ON d.tenant_id=al.tenant_id AND d.party_id=al.party_id
      JOIN public.donor_provider_customers pc ON pc.tenant_id=d.tenant_id AND pc.donor_id=d.id
     WHERE al.tenant_id=p_tenant_id AND al.user_id=v_user AND pc.binding_id=v_binding.id
       AND pc.provider_account_id=v_binding.account AND NOT pc.livemode;
  END IF;
  INSERT INTO public.recurring_cohorts
    (tenant_id,id,group_id,binding_id,provider_account_id,livemode,customer_id,ctrl_state,cohort_rev)
  VALUES (p_tenant_id,v_cohort,v_group,v_binding.id,v_binding.account,false,v_customer,'managed',1);
  INSERT INTO public.recurring_schedule_epochs
    (tenant_id,id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
  VALUES (p_tenant_id,v_epoch,v_cohort,1,'monthly','UTC',v_anchor,extract(day FROM v_anchor),v_anchor);
  INSERT INTO public.recurring_execution_legs
    (tenant_id,id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,is_current)
  VALUES (p_tenant_id,v_leg,v_cohort,1,1,v_binding.account,false,true);
  INSERT INTO public.recurring_occurrences
    (tenant_id,cohort_id,leg_id,epoch_id,term_rev,occ_num,scheduled_date,expected_cents,status)
  VALUES (p_tenant_id,v_cohort,v_leg,v_epoch,1,1,v_anchor,v_total,'scheduled');

  v_params := jsonb_build_object('group_id',v_group,'currency','usd',
    'customer_id',v_customer,'items',v_items,'anchor_date',v_anchor);
  INSERT INTO public.recurring_provider_ops
    (tenant_id,id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,
     idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
  VALUES (p_tenant_id,v_op,v_group,v_cohort,1,v_binding.id,v_binding.account,false,'create_subscription',
          'rec:'||v_group::text||':create_subscription',v_params,
          encode(sha256(convert_to(v_params::text,'UTF8')),'hex'),'queued',0,5,now(),false);
  RETURN jsonb_build_object('outcome','created','group_id',v_group,'cohort_id',v_cohort,
    'op_id',v_op,'amount_cents',v_total,'currency','usd','giving_tz','UTC','anchor_date',v_anchor,
    'provider_account_id',v_binding.account,'sub_id',NULL,'latest_invoice_id',NULL,'status','pending','first_invoice_paid',false);
END;

$function$;

CREATE OR REPLACE FUNCTION tenant_guard.signed_in_gift(p_tenant_id uuid, p_anchor jsonb, p_step text, p_request jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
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
       WHERE al.tenant_id = p_tenant_id
         AND al.user_id = v_user
    );
    RETURN pg_catalog.jsonb_build_object(
      'connected_account_id', v_config.connected_account_id,
      'way_back_host', v_config.way_back_host,
      'recipient_name', v_config.recipient_name,
      'needs_legal_name', v_needs_legal_name,
      'fund_terms', CASE WHEN v_live THEN private.checkout_terms_for(p_tenant_id, p_request -> 'targets') ELSE '[]'::jsonb END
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- Triggers run in the order of their names: this one after
-- posted_gift_lines_name, whose value it completes.
CREATE TRIGGER posted_gift_lines_shown_terms
  BEFORE INSERT ON public.posted_gift_lines
  FOR EACH ROW
  WHEN (
    NEW.purpose_snapshot #>> '{donor_terms,state}' = 'not_captured'
    AND NEW.purpose_snapshot #>> '{allocation,state}' = 'as_intake'
  )
  EXECUTE FUNCTION private.shown_terms_of_posted_line();

COMMENT ON COLUMN public.donation_intake_lines.purpose_snapshot IS
  'What the gift was for at giving, filled by the table itself; NULL on lines from before AL-695, which are never filled in later. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. donor_terms.state is captured: text is exactly what checkout showed for this fund when the gift was started; a repeated request keeps it. It is built by private.checkout_fund_terms() and never sent by the browser, and is saved with its reference and digest. not_captured: checkout showed no such words, or an older page did not say; not_applicable on the fee line. That digest is lowercase hex SHA-256 of the UTF-8 bytes of (jsonb with text and reference)::text. A worker is saved by ID only: missionary_display_name is always null here. Evidence digest: lowercase hex SHA-256 of the UTF-8 bytes of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text. monthly_signup_terms is not_applicable when the gift is not monthly, not_recorded on monthly lines from before sign-up terms were kept, and otherwise an object with a state. found: what the donor signed up for, in the version this payment was charged under. allocated_by_staff: the same, but the payment did not match the terms and staff divided it, so the amounts may differ. signup_older_than_record: the donor signed up before Core kept this. terms_version_not_found: no terms are known for this payment or line. line_not_identified: staff divided the payment and two sign-up lines have this target. Its digest covers its own identity in the same way. Its donor_terms has the words of the sign-up page. Only postgres reads it.';
COMMENT ON COLUMN public.recurring_line_terms.purpose_snapshot IS
  'What this line of the monthly gift was for, filled by the table itself. identity_as_of signup: as it was on the day the donor signed up. A change of amount copies the previous version, but has its own amount as coverage and asks for a worker''s name again. terms_change: the fund or worker is another one than before, taken that day. NULL when the sign-up is from before AL-695, also on later changes of its amount; never filled in later. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. donor_terms is as on donation_intake_lines, from the sign-up page, and a change of amount keeps it. Evidence digest: lowercase hex SHA-256 of the UTF-8 bytes of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text. Only postgres reads it: a worker named here may since have been restricted.';
COMMENT ON COLUMN public.posted_gift_lines.purpose_snapshot IS
  'What the gift was for, filled by the table itself at posting; NULL on lines from before AL-695, which are never filled in later. A fund keeps the donor''s version from the intake line; a worker''s name is asked at posting. allocation.state chosen_by_staff means that staff chose the fund or worker of a payment that had no checkout. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. Evidence digest, as lowercase hex SHA-256 of UTF-8 bytes: of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text; when allocation.state is changed_in_review, of the text of allocation.donor_lines as a jsonb array, each element without missionary_display_name; for an import, the row_hash of the import row, NULL when that row was not found. monthly_signup_terms has the states described on donation_intake_lines, and changed_in_review when staff changed the split: the intake lines then keep the terms. donor_terms has the state and words of the donor''s intake line, with text null when the fund is a worker''s now, and is not_captured when staff changed the split: the intake lines then keep the words. Only postgres reads it: a worker may since have been restricted.';
COMMENT ON COLUMN public.posted_gift_successors.purpose_snapshot IS
  'For a fund correction, the fund the money was moved to, as it was that day, filled by the table itself; coverage is the amount moved. NULL on every other action and on rows from before AL-695, which are never filled in later. Staff moved the money, so donor_terms is not_applicable here and the correction changes nothing about the donor''s terms. What Core knows of those terms is on the original posted line: in donor_terms, or for a monthly payment in monthly_signup_terms.donor_terms, and nothing at all on lines from before AL-695. Digest: lowercase hex SHA-256 of the UTF-8 bytes of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text. Only postgres reads it: a worker named here may since have been restricted.';

NOTIFY pgrst, 'reload schema';
COMMIT;
