-- EXPAND-EXCEPTION: Adds a nullable column to two tables and replaces private.recurring_gift() in place with the same signature, owner, grants and answer; only the order of two of its statements changes. SELECT on recurring_line_terms becomes SELECT on each of its fourteen present columns for tenant_guard, its only reader besides the owner, so only the new column stays closed and only a read of the whole row would fail: every function of tenant_guard names single present columns. The REVOKEs on the new functions only clear the default PUBLIC grant. issue=AL-695
-- AL-695, Phase 13 PRD section D rule 6: a monthly gift keeps what it was for
-- from the day the donor signed up, and a fund correction keeps what the money
-- was moved to. It extends recurring_line_terms (WP12) and
-- posted_gift_successors (WP8c2) with the column purpose_snapshot of
-- 20270313060000, in the same format and version, built by that file's helpers.
-- There is no new table.
--
-- 1. recurring_line_terms.purpose_snapshot, filled by the trigger
--    recurring_line_terms_purpose. At sign-up it is the fund or worker of that
--    day (identity_as_of signup). A change of amount copies the value of the
--    line's previous version, so the evidence still names the sign-up. It takes
--    its own amount as coverage and asks for a worker's name again, because the
--    worker may have been restricted since. If the fund or worker differs from
--    the previous version it is no copy: the value is taken that day and says
--    so (identity_as_of terms_change). No command does that today.
-- 2. monthly_signup_terms, inside the purpose_snapshot of each monthly intake
--    line and posted line. 20270313060000 wrote not_recorded there. It is now
--    an object with one of these states:
--      found                     the version the payment was charged under:
--                                term_id, term_rev, version_number, and what
--                                that version held: identity, identity_as_of,
--                                organization_fund_class, coverage, digest
--      allocated_by_staff        the same fields, but the payment did not match
--                                the terms and staff divided it. The version is
--                                the one of the payment's date, and the line's
--                                own amount may differ from the coverage
--      signup_older_than_record  the version is from before this file, or is a
--                                change of amount to such a sign-up
--      terms_version_not_found   the payment has no invoice, no gift date or no
--                                revision here, or its line names a target that
--                                the version does not have
--      line_not_identified       staff divided the payment, and two lines of
--                                the sign-up have the target of this line
--      changed_in_review         posted lines only: staff changed the split, so
--                                no posted line is one line of the sign-up. The
--                                intake lines keep the terms
-- 3. posted_gift_successors.purpose_snapshot, for a fund correction only: the
--    new fund on that day, with the amount moved as coverage. donor_terms is
--    not_applicable and allocation says corrected_by_staff with
--    donor_restriction unchanged: staff moved the money, and that changes
--    nothing about the donor's terms. It does not say that a restriction is
--    recorded: what Core knows of those terms is in donor_terms on the original
--    posted line, not_captured today and nothing on lines from before AL-695.
--    That line stays as it is.
--
-- How a line finds its version. When the lines of a monthly gift are inserted,
-- neither the invoice nor the gift date names the donation yet, but both
-- callers of private.recurring_gift() have saved the payment on the invoice.
-- So private.recurring_gift() now saves the payment on the donation before it
-- inserts the lines, and the trigger goes from the line's donation, by
-- account, mode and payment (a unique key), to the invoice, its gift date
-- (recurring_occurrences) and that date's term_rev. The version of a line is its
-- newest one at or below that term_rev, the rule by which tenant_guard.apply_invoice()
-- takes the amounts. Nothing is passed in by a caller or a setting.
--   apply_invoice() inserts one line for each line of the sign-up, in line
--   order, so there place, target and amount name the line, also when two lines
--   have one target. For a payment that staff divided only the target counts,
--   and only when one line of the sign-up has it.
--
-- Posting asks again for the donor's intake line that 20270313060000 paired
-- with the posted line. The versions and the payment cannot change in between,
-- so the answer is the same but for a worker's name.
--
-- Names. The terms keep the public name of the day, from
-- private.posted_line_name. It never reaches a gift: the value on a gift goes
-- through private.line_purpose_at_posting(), which asks for the name again and
-- empties the texts of a fund that is a worker's now. An intake line has no
-- name at all. The digest in monthly_signup_terms covers the identity shown
-- there without missionary_display_name.
--
-- This runs inside every monthly gift, so nothing here raises. The cases it
-- expects, each with its own answer:
--   the invoice, the gift date or the revision       terms_version_not_found
--   is missing, or is another organization's
--   no version at or below the revision              terms_version_not_found
--   the line's target is not in the version          terms_version_not_found
--   the version has no saved value                   signup_older_than_record
--   two sign-up lines fit and staff divided          line_not_identified
--   posting cannot pair the posted line              terms_version_not_found
--   a parked payment that staff adopted without a    not_applicable stays, or
--   checkout: no monthly invoice has it, or one has  the states above
--   the corrected line is gone                       coverage amount NULL; the
--                                                    foreign key then refuses it
-- There is no exception handler: an error outside this list is a fault in this
-- file and must show. The two casts read values that the trigger of
-- 20270313060000 wrote just before. No function reads app.current_tenant_id:
-- each works from the tenant of the new row.
--
-- Rows from before this file keep NULL in both tables, and gifts keep
-- not_recorded. None is rewritten.
--
-- Nobody but the owner, postgres, reads the new columns. posted_gift_successors
-- already grants SELECT by column. tenant_guard had SELECT on all of
-- recurring_line_terms and keeps it on the fourteen present columns.
--
-- Locks: brief ACCESS EXCLUSIVE locks on recurring_line_terms and
-- posted_gift_successors and SHARE ROW EXCLUSIVE on posted_gift_lines and
-- donation_intake_lines, held until COMMIT. Each column is nullable without a
-- default and each check is NOT VALID, so no row is read or written.
-- lock_timeout is 5s, so the file stops rather than queue behind traffic. If
-- Postgres ends this run with a deadlock (40P01), nothing was changed and the
-- file can run again.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first ALTER TABLE
-- (the column exists, 42701). This file has committed when this read-only
-- check is true: SELECT to_regprocedure('private.purpose_recurring_line_term()')
-- IS NOT NULL. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270349610000.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.recurring_line_terms
  ADD COLUMN purpose_snapshot JSONB,
  ADD CONSTRAINT recurring_line_terms_purpose_snapshot_check CHECK (
    purpose_snapshot IS NULL
    OR (pg_catalog.jsonb_typeof(purpose_snapshot) = 'object'
        AND pg_catalog.jsonb_typeof(purpose_snapshot -> 'version') = 'number') IS TRUE
  ) NOT VALID;

ALTER TABLE public.posted_gift_successors
  ADD COLUMN purpose_snapshot JSONB,
  ADD CONSTRAINT posted_gift_successors_purpose_snapshot_check CHECK (
    purpose_snapshot IS NULL
    OR (pg_catalog.jsonb_typeof(purpose_snapshot) = 'object'
        AND pg_catalog.jsonb_typeof(purpose_snapshot -> 'version') = 'number') IS TRUE
  ) NOT VALID;

COMMENT ON COLUMN public.recurring_line_terms.purpose_snapshot IS
  'What this line of the monthly gift was for, filled by the table itself. identity_as_of signup: as it was on the day the donor signed up. A change of amount copies the previous version, but has its own amount as coverage and asks for a worker''s name again. terms_change: the fund or worker is another one than before, taken that day. NULL when the sign-up is from before AL-695, also on later changes of its amount; never filled in later. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. donor_terms never says that a donor accepted terms. Evidence digest: lowercase hex SHA-256 of the UTF-8 bytes of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text. Only postgres reads it: a worker named here may since have been restricted.';
COMMENT ON COLUMN public.posted_gift_successors.purpose_snapshot IS
  'For a fund correction, the fund the money was moved to, as it was that day, filled by the table itself; coverage is the amount moved. NULL on every other action and on rows from before AL-695, which are never filled in later. Staff moved the money, so donor_terms is not_applicable here and the correction changes nothing about the donor''s terms. What Core knows of those terms is in donor_terms on the original posted line: not_captured today, and nothing at all on lines from before AL-695. Digest: lowercase hex SHA-256 of the UTF-8 bytes of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text. Only postgres reads it: a worker named here may since have been restricted.';
COMMENT ON COLUMN public.donation_intake_lines.purpose_snapshot IS
  'What the gift was for at giving, filled by the table itself; NULL on lines from before AL-695, which are never filled in later. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. donor_terms never says that a donor accepted terms: not_captured, or not_applicable on the fee line. A worker is saved by ID only: missionary_display_name is always null here. Evidence digest: lowercase hex SHA-256 of the UTF-8 bytes of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text. monthly_signup_terms is not_applicable when the gift is not monthly, not_recorded on monthly lines from before sign-up terms were kept, and otherwise an object with a state. found: what the donor signed up for, in the version this payment was charged under. allocated_by_staff: the same, but the payment did not match the terms and staff divided it, so the amounts may differ. signup_older_than_record: the donor signed up before Core kept this. terms_version_not_found: no terms are known for this payment or line. line_not_identified: staff divided the payment and two sign-up lines have this target. Its digest covers its own identity in the same way. Only postgres reads it.';
COMMENT ON COLUMN public.posted_gift_lines.purpose_snapshot IS
  'What the gift was for, filled by the table itself at posting; NULL on lines from before AL-695, which are never filled in later. A fund keeps the donor''s version from the intake line; a worker''s name is asked at posting. allocation.state chosen_by_staff means that staff chose the fund or worker of a payment that had no checkout. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. Evidence digest, as lowercase hex SHA-256 of UTF-8 bytes: of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text; when allocation.state is changed_in_review, of the text of allocation.donor_lines as a jsonb array, each element without missionary_display_name; for an import, the row_hash of the import row, NULL when that row was not found. monthly_signup_terms has the states described on donation_intake_lines, and changed_in_review when staff changed the split: the intake lines then keep the terms. Only postgres reads it: a worker may since have been restricted.';

REVOKE SELECT ON TABLE public.recurring_line_terms FROM tenant_guard;
GRANT SELECT (
  id,
  tenant_id,
  group_id,
  line_id,
  term_rev,
  version_num,
  fund_id,
  missionary_id,
  is_fee_cover,
  amount_cents,
  effective_date,
  by_kind,
  by_user_id,
  created_at
) ON TABLE public.recurring_line_terms TO tenant_guard;

INSERT INTO public.field_policies (
  record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category
)
VALUES
  ('recurring_line_terms', 'purpose_snapshot', 'mission_control', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('recurring_line_terms', 'purpose_snapshot', 'donor', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('recurring_line_terms', 'purpose_snapshot', 'missionary', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('recurring_line_terms', 'purpose_snapshot', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('recurring_line_terms', 'purpose_snapshot', 'export', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('posted_gift_successors', 'purpose_snapshot', 'mission_control', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('posted_gift_successors', 'purpose_snapshot', 'donor', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('posted_gift_successors', 'purpose_snapshot', 'missionary', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('posted_gift_successors', 'purpose_snapshot', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('posted_gift_successors', 'purpose_snapshot', 'export', NULL, FALSE, FALSE, FALSE, 'financial');

CREATE FUNCTION private.purpose_recurring_line_term()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_previous RECORD;
  v_is_signup BOOLEAN;
  v_currency TEXT;
  v_target JSONB;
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
  NEW.purpose_snapshot := private.line_purpose_value(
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
  ) - 'monthly_signup_terms';

  RETURN NEW;
END;
$$;

-- What the donor signed up for, for one intake line of a monthly payment. NULL
-- when no monthly invoice has the payment and the gift is not monthly.
CREATE FUNCTION private.monthly_signup_terms(
  p_tenant_id UUID,
  p_donation_id UUID,
  p_line_number INTEGER,
  p_fund_id UUID,
  p_missionary_id UUID,
  p_is_fee_cover BOOLEAN,
  p_amount BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_payment RECORD;
  v_match RECORD;
  v_held JSONB;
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

  v_held := private.line_purpose_at_posting(
    v_match.purpose_snapshot,
    private.line_purpose_target(p_tenant_id, p_fund_id, p_missionary_id)
  );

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
    'digest', private.line_purpose_digest((v_held -> 'identity') - 'missionary_display_name')
  );
END;
$$;

CREATE FUNCTION private.signup_terms_of_intake_line()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_terms JSONB;
BEGIN
  v_terms := private.monthly_signup_terms(
    NEW.tenant_id, NEW.donation_id, NEW.line_number,
    NEW.fund_id, NEW.missionary_id, NEW.is_fee_cover, NEW.amount
  );

  -- This row is sealed, and the worker may be restricted later.
  IF v_terms ? 'identity' THEN
    v_terms := pg_catalog.jsonb_set(v_terms, '{identity,missionary_display_name}', 'null'::JSONB);
  END IF;

  NEW.purpose_snapshot := NEW.purpose_snapshot
    || pg_catalog.jsonb_build_object('monthly_signup_terms', v_terms);

  RETURN NEW;
END;
$$;

CREATE FUNCTION private.signup_terms_of_posted_line()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_allocation TEXT := NEW.purpose_snapshot #>> '{allocation,state}';
  v_given JSONB := NEW.purpose_snapshot #> '{donor_terms,evidence,reference}';
  v_terms JSONB;
BEGIN
  IF v_allocation = 'changed_in_review' THEN
    v_terms := '{"state": "changed_in_review"}'::JSONB;
  ELSIF v_allocation IN ('as_intake', 'chosen_by_staff') THEN
    v_terms := private.monthly_signup_terms(
      NEW.tenant_id, (v_given ->> 'donation_id')::UUID, (v_given ->> 'line_number')::INTEGER,
      NEW.fund_id, NEW.missionary_id, NEW.is_fee_cover, NEW.amount
    );

    IF v_terms IS NULL THEN
      RETURN NEW;
    END IF;
  ELSE
    v_terms := '{"state": "terms_version_not_found"}'::JSONB;
  END IF;

  NEW.purpose_snapshot := NEW.purpose_snapshot
    || pg_catalog.jsonb_build_object('monthly_signup_terms', v_terms);

  RETURN NEW;
END;
$$;

CREATE FUNCTION private.purpose_posted_gift_successor()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_line RECORD;
  v_target JSONB;
  v_digest TEXT;
BEGIN
  NEW.purpose_snapshot := NULL;

  IF NEW.action IS DISTINCT FROM 'fund_correction' THEN
    RETURN NEW;
  END IF;

  -- The entries of this correction come after this row, so the line still
  -- shows the amount that moves.
  SELECT v.effective_amount_cents, v.currency
    INTO v_line
    FROM private.posted_gift_current_lines AS v
   WHERE v.tenant_id = NEW.tenant_id
     AND v.posted_gift_id = NEW.posted_gift_id
     AND v.posted_gift_line_id = NEW.posted_gift_line_id;

  v_target := private.line_purpose_target(NEW.tenant_id, NEW.fund_id, NULL)
    || '{"identity_as_of": "correction"}'::JSONB;
  v_digest := private.line_purpose_digest((v_target -> 'identity') - 'missionary_display_name');

  NEW.purpose_snapshot := pg_catalog.jsonb_set(
    private.line_purpose_value(
      v_target,
      v_line.effective_amount_cents,
      v_line.currency,
      FALSE,
      FALSE,
      'staff_correction',
      pg_catalog.jsonb_build_object(
        'posted_gift_id', NEW.posted_gift_id,
        'posted_gift_line_id', NEW.posted_gift_line_id,
        'revision', NEW.revision
      ),
      v_digest
    ) - 'monthly_signup_terms',
    '{donor_terms,state}',
    '"not_applicable"'::JSONB
  ) || '{"allocation": {"state": "corrected_by_staff", "donor_restriction": "unchanged"}}'::JSONB;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.recurring_gift(
  p_tenant uuid, p_group uuid, p_lines jsonb, p_amount bigint, p_currency text,
  p_pi text, p_donor uuid, p_event_name text, p_holds jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  g record;
  v_donation uuid := pg_catalog.gen_random_uuid();
  v_gift uuid;
  v_holds jsonb := COALESCE(p_holds, '[]'::jsonb);
  v_restricted uuid[];
  v_threshold bigint;
  v_large text;
  v_count bigint;
  v_held boolean;
BEGIN
  SELECT x.legal_entity_id, x.binding_id, x.provider_account_id, x.livemode, x.is_anonymous,
         x.site_id, x.surface, x.source_code_id, x.unlisted_code
    INTO STRICT g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = p_group;

  INSERT INTO public.donations
    (id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode,
     amount, currency, is_anonymous, site_id, entry_surface, source_code_id, unlisted_source_code,
     payment_method, is_recurring)
  VALUES
    (v_donation, p_tenant, g.legal_entity_id, g.binding_id, g.provider_account_id, g.livemode,
     p_amount, p_currency, g.is_anonymous, g.site_id,
     CASE WHEN g.surface = 'website' AND g.site_id IS NULL THEN NULL ELSE g.surface END,
     g.source_code_id, CASE WHEN g.source_code_id IS NULL THEN g.unlisted_code END,
     'card', true);

  -- The payment comes before the lines: their trigger finds the invoice by it.
  UPDATE public.donations AS d
     SET status = 'completed',
         donor_id = p_donor,
         stripe_payment_intent_id = p_pi,
         updated_at = pg_catalog.clock_timestamp()
   WHERE d.tenant_id = p_tenant
     AND d.id = v_donation;

  INSERT INTO public.donation_intake_lines
    (tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount)
  SELECT p_tenant, v_donation, g.legal_entity_id, l.ord::integer,
         (l.value ->> 'fund_id')::uuid, (l.value ->> 'missionary_id')::uuid,
         COALESCE((l.value ->> 'is_fee_cover')::boolean, false), (l.value ->> 'amount')::bigint
    FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ord)
   ORDER BY l.ord;

  PERFORM p.id
     FROM public.parties AS p
    WHERE p.tenant_id = p_tenant
      AND p.id IN (
        SELECT m.party_id
          FROM public.donation_intake_lines AS l
          JOIN public.missionaries AS m
            ON m.tenant_id = l.tenant_id
           AND m.id = private.line_worker_id(l.tenant_id, l.missionary_id, l.fund_id)
         WHERE l.tenant_id = p_tenant
           AND l.donation_id = v_donation)
    ORDER BY p.id
      FOR SHARE OF p;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::uuid[])
    INTO v_restricted
    FROM (
      SELECT private.line_worker_id(l.tenant_id, l.missionary_id, l.fund_id) AS missionary_id
        FROM public.donation_intake_lines AS l
       WHERE l.tenant_id = p_tenant
         AND l.donation_id = v_donation
    ) AS w
    LEFT JOIN public.missionaries AS m
      ON m.tenant_id = p_tenant
     AND m.id = w.missionary_id
    LEFT JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
   WHERE w.missionary_id IS NOT NULL
     AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;

  IF pg_catalog.cardinality(v_restricted) > 0 THEN
    v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'reason', 'restricted_worker',
      'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
  END IF;

  SELECT cp.large_gift_threshold_cents
    INTO v_threshold
    FROM public.contribution_approval_policies AS cp
   WHERE cp.tenant_id = p_tenant;
  v_large := private.money_large_gift_hold(p_amount, p_currency, v_threshold);
  IF v_large IS NOT NULL THEN
    v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'reason', v_large,
      'details', pg_catalog.jsonb_build_object(
        'amount', p_amount,
        'currency', p_currency,
        'threshold_cents', v_threshold)));
  END IF;

  v_held := p_donor IS NULL OR pg_catalog.jsonb_path_exists(
    v_holds, '$[*] ? (@.reason == "name_mismatch" || @.reason == "possible_duplicate")');

  SELECT pg_catalog.count(*)
    INTO v_count
    FROM public.donation_intake_lines AS l
   WHERE l.tenant_id = p_tenant
     AND l.donation_id = v_donation;

  INSERT INTO public.staged_gifts
    (tenant_id, donation_id, legal_entity_id, donor_id, amount, currency, status, donor_match_status,
     allocation_status, review_reason, stripe_payment_intent_id, stripe_event_id)
  VALUES
    (p_tenant, v_donation, g.legal_entity_id, p_donor, p_amount, p_currency, 'needs_review',
     CASE WHEN v_held THEN 'needs_review' ELSE 'matched' END,
     CASE WHEN v_count > 1 THEN 'split' ELSE 'single_allocation' END,
     CASE WHEN pg_catalog.jsonb_array_length(v_holds) > 0 THEN 'held' ELSE 'awaiting_review' END,
     p_pi, p_event_name)
  RETURNING id INTO v_gift;

  INSERT INTO public.staged_gift_allocations
    (tenant_id, staged_gift_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount)
  SELECT l.tenant_id, v_gift, l.legal_entity_id, l.line_number, l.fund_id, l.missionary_id, l.is_fee_cover, l.amount
    FROM public.donation_intake_lines AS l
   WHERE l.tenant_id = p_tenant
     AND l.donation_id = v_donation
   ORDER BY l.line_number;

  INSERT INTO public.staged_gift_holds
    (tenant_id, staged_gift_id, donation_id, legal_entity_id, reason, details)
  SELECT p_tenant, v_gift, v_donation, g.legal_entity_id, h.value ->> 'reason', h.value -> 'details'
    FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

  RETURN pg_catalog.jsonb_build_object('donation_id', v_donation, 'staged_gift_id', v_gift);
END;
$$;

ALTER FUNCTION private.purpose_recurring_line_term() OWNER TO postgres;
ALTER FUNCTION private.monthly_signup_terms(UUID, UUID, INTEGER, UUID, UUID, BOOLEAN, BIGINT) OWNER TO postgres;
ALTER FUNCTION private.signup_terms_of_intake_line() OWNER TO postgres;
ALTER FUNCTION private.signup_terms_of_posted_line() OWNER TO postgres;
ALTER FUNCTION private.purpose_posted_gift_successor() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.purpose_recurring_line_term()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.monthly_signup_terms(UUID, UUID, INTEGER, UUID, UUID, BOOLEAN, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.signup_terms_of_intake_line()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.signup_terms_of_posted_line()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.purpose_posted_gift_successor()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.purpose_recurring_line_term() TO postgres;
GRANT EXECUTE ON FUNCTION private.monthly_signup_terms(UUID, UUID, INTEGER, UUID, UUID, BOOLEAN, BIGINT) TO postgres;
GRANT EXECUTE ON FUNCTION private.signup_terms_of_intake_line() TO postgres;
GRANT EXECUTE ON FUNCTION private.signup_terms_of_posted_line() TO postgres;
GRANT EXECUTE ON FUNCTION private.purpose_posted_gift_successor() TO postgres;

CREATE TRIGGER recurring_line_terms_purpose
  BEFORE INSERT ON public.recurring_line_terms
  FOR EACH ROW
  EXECUTE FUNCTION private.purpose_recurring_line_term();

CREATE TRIGGER posted_gift_successors_purpose
  BEFORE INSERT ON public.posted_gift_successors
  FOR EACH ROW
  EXECUTE FUNCTION private.purpose_posted_gift_successor();

-- Triggers run in the order of their names: these two after
-- posted_gift_lines_name and donation_intake_lines_purpose, whose value they
-- complete. Their conditions leave every other gift alone.
CREATE TRIGGER posted_gift_lines_signup_terms
  BEFORE INSERT ON public.posted_gift_lines
  FOR EACH ROW
  WHEN (
    NEW.purpose_snapshot ->> 'monthly_signup_terms' = 'not_recorded'
    OR NEW.purpose_snapshot #>> '{allocation,state}' = 'chosen_by_staff'
  )
  EXECUTE FUNCTION private.signup_terms_of_posted_line();

CREATE TRIGGER donation_intake_lines_signup_terms
  BEFORE INSERT ON public.donation_intake_lines
  FOR EACH ROW
  WHEN (NEW.purpose_snapshot ->> 'monthly_signup_terms' = 'not_recorded')
  EXECUTE FUNCTION private.signup_terms_of_intake_line();

NOTIFY pgrst, 'reload schema';
COMMIT;
