-- EXPAND-EXCEPTION: Adds a nullable column to two tables and replaces private.name_posted_gift_line() in place with the same signature, owner and grants; it still gives posted_name the same answer. SELECT on donation_intake_lines becomes SELECT on each of its fourteen present columns for tenant_guard, its only reader besides the owner, so only the new column stays closed and only a read of the whole row would fail: every function of tenant_guard names single present columns. The REVOKEs on the new functions only clear the default PUBLIC grant. issue=AL-695
-- AL-695, Phase 13 PRD section D rule 6: every gift line keeps what the gift
-- was for. It extends donation_intake_lines (WP8a) and posted_gift_lines
-- (WP8b, 20261130051000) with one column each. There is no new table.
--
-- 1. purpose_snapshot on public.donation_intake_lines: what the donor gave
--    for, as it was at giving. The trigger donation_intake_lines_purpose
--    fills it for every writer: checkout, a monthly payment and a parked
--    collection that staff allocated.
-- 2. purpose_snapshot on public.posted_gift_lines: private.name_posted_gift_line(),
--    which already gives the line its posted_name, now fills both.
--    A value a caller sends is replaced in both tables. The seal on intake
--    lines and the refusal to change posted rows already cover a new column.
--
-- The value, version 1 (the column comments say the same in short):
--   identity                 the fund or the ministry assignment: kind, its
--                            ID, fund_kind, fund_code, and the names below
--   identity_as_of           giving, or posting when the giving value is
--                            missing, was changed in review or never existed
--   organization_fund_class  the class the organization gave its own fund. It
--                            is not what the donor asked for. not_recorded for
--                            a fund of any other kind, because older funds
--                            were filled in bulk, and for a worker
--   policy_version           not_recorded: Core has no authored purpose policy
--                            yet. The digest of the evidence stands beside it
--   coverage                 the line's own amount and currency
--   donor_terms              not_applicable on the line that covers fees,
--                            not_captured on every other line: checkout shows
--                            no terms yet, so nothing here says that a donor
--                            accepted any. With the evidence for that state
--   monthly_signup_terms     not_recorded on a monthly payment, until sign-up
--                            keeps them; not_applicable on any other gift
--   allocation               posted lines only: as_intake, changed_in_review
--                            with the donor's own lines, chosen_by_staff for a
--                            payment without a checkout that staff allocated,
--                            not_recorded, or not_applicable for a gift with
--                            no intake
--
-- A parked payment that staff adopted has an intake of its own, and staff wrote
-- its lines. The posted line therefore reads the donor's lines from the
-- checkout the payment belongs to (parked_provider_resolutions). The intake
-- line cannot tell: the decision is written after it.
--
-- Names. A worker's name comes only from private.posted_line_name, as
-- posted_name does, so the two agree. For a worker, or a fund of a worker,
-- fund_name, public_note and external_ref are NULL: staff wrote those texts
-- and nothing checks them for the worker's name. A worker may be restricted
-- between giving and posting, so the intake line keeps the worker's ID and no
-- name (missionary_display_name is NULL there), and the posted line asks for the
-- name at posting, also in the list of the donor's own lines. No
-- digest covers a worker's name either.
--
-- This runs inside every gift, so nothing here raises. The cases it expects,
-- each with its own answer:
--   the fund or worker is not this tenant's    empty identity; the foreign key
--                                              of the line then refuses it
--   the worker has no name to publish          missionary_display_name NULL
--   an outside reference is missing            NULL; several are a list
--   the intake line is from before this file,  identity as of posting
--   or its value has another shape
--   the gift's donation or staged lines do     allocation not_recorded
--   not contain the posted line
--   an import row is gone or not found         evidence digest NULL
--   a manual gift has no donation              allocation not_applicable
-- There is no exception handler: an error outside this list is a fault in this
-- file and must show. No function here casts text or reads
-- app.current_tenant_id: each works from the tenant of the new row.
--
-- What rows from before this file show: NULL in both tables. None is
-- rewritten. What a fund said on that day was not kept, and today's text would
-- be a guess.
--
-- Nobody but the owner, postgres, reads the column: a saved name can outlive
-- the worker's consent to show it. posted_gift_lines already grants SELECT by
-- column. tenant_guard had SELECT on all of donation_intake_lines and keeps it
-- on the fourteen present columns.
--
-- Locks: brief ACCESS EXCLUSIVE locks on posted_gift_lines and then on
-- donation_intake_lines, held until COMMIT, in the order in which posting
-- takes them. Each column is nullable without a default and each check is NOT
-- VALID, so no row is read or written. lock_timeout is 5s, so the file stops
-- rather than queue behind traffic. tenant_guard.gift_deductibility_inputs reads
-- the two tables in the other order. If Postgres ends this run with a deadlock
-- (40P01), nothing was changed and the file can run again.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first ALTER TABLE
-- (the column exists, 42701). This file has committed when this read-only
-- check is true: SELECT to_regprocedure('private.purpose_donation_intake_line()')
-- IS NOT NULL. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270313060000.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.posted_gift_lines
  ADD COLUMN purpose_snapshot JSONB,
  ADD CONSTRAINT posted_gift_lines_purpose_snapshot_check CHECK (
    purpose_snapshot IS NULL
    OR (pg_catalog.jsonb_typeof(purpose_snapshot) = 'object'
        AND pg_catalog.jsonb_typeof(purpose_snapshot -> 'version') = 'number') IS TRUE
  ) NOT VALID;

ALTER TABLE public.donation_intake_lines
  ADD COLUMN purpose_snapshot JSONB,
  ADD CONSTRAINT donation_intake_lines_purpose_snapshot_check CHECK (
    purpose_snapshot IS NULL
    OR (pg_catalog.jsonb_typeof(purpose_snapshot) = 'object'
        AND pg_catalog.jsonb_typeof(purpose_snapshot -> 'version') = 'number') IS TRUE
  ) NOT VALID;

COMMENT ON COLUMN public.donation_intake_lines.purpose_snapshot IS
  'What the gift was for at giving, filled by the table itself; NULL on lines from before AL-695, which are never filled in later. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. donor_terms never says that a donor accepted terms: not_captured, or not_applicable on the fee line. A worker is saved by ID only: missionary_display_name is always null here. Evidence digest: lowercase hex SHA-256 of the UTF-8 bytes of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text. Only postgres reads it.';
COMMENT ON COLUMN public.posted_gift_lines.purpose_snapshot IS
  'What the gift was for, filled by the table itself at posting; NULL on lines from before AL-695, which are never filled in later. A fund keeps the donor''s version from the intake line; a worker''s name is asked at posting. allocation.state chosen_by_staff means that staff chose the fund or worker of a payment that had no checkout. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. Evidence digest, as lowercase hex SHA-256 of UTF-8 bytes: of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text; when allocation.state is changed_in_review, of the text of allocation.donor_lines as a jsonb array, each element without missionary_display_name; for an import, the row_hash of the import row, NULL when that row was not found. Only postgres reads it: a worker may since have been restricted.';

REVOKE SELECT ON TABLE public.donation_intake_lines FROM tenant_guard;
GRANT SELECT (
  id,
  tenant_id,
  donation_id,
  legal_entity_id,
  line_number,
  fund_id,
  missionary_id,
  is_fee_cover,
  amount,
  created_at,
  deductibility_policy,
  goods_services_fmv,
  quid_pro_quo,
  in_kind_description
) ON TABLE public.donation_intake_lines TO tenant_guard;

INSERT INTO public.field_policies (
  record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category
)
VALUES
  ('posted_gift_lines', 'purpose_snapshot', 'mission_control', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('posted_gift_lines', 'purpose_snapshot', 'donor', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('posted_gift_lines', 'purpose_snapshot', 'missionary', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('posted_gift_lines', 'purpose_snapshot', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('posted_gift_lines', 'purpose_snapshot', 'export', NULL, FALSE, FALSE, FALSE, 'financial');

-- The target of a line as it is now. One statement, so the name and the
-- worker it belongs to come from the same moment.
CREATE FUNCTION private.line_purpose_target(p_tenant_id UUID, p_fund_id UUID, p_missionary_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'identity', pg_catalog.jsonb_build_object(
             'kind', CASE WHEN p_missionary_id IS NULL THEN 'fund' ELSE 'ministry_assignment' END,
             'fund_id', p_fund_id,
             'missionary_id', p_missionary_id,
             'fund_kind', f.fund_kind,
             'fund_code', f.fund_code,
             'fund_name', CASE WHEN NOT target.is_worker THEN target.public_name END,
             'missionary_display_name', CASE WHEN target.is_worker THEN target.public_name END,
             'public_note', CASE WHEN NOT target.is_worker THEN f.public_note END,
             'external_ref', CASE WHEN NOT target.is_worker THEN (
               SELECT pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object('source', x.source, 'external_id', x.external_id)
                        ORDER BY x.source COLLATE "C", x.external_id COLLATE "C"
                      )
                 FROM public.external_identifiers AS x
                WHERE x.tenant_id = p_tenant_id
                  AND x.target_type = 'fund'
                  AND x.target_id = f.id
             ) END
           ),
           'organization_fund_class',
           CASE WHEN f.fund_kind = 'organization' THEN f.restriction_class ELSE 'not_recorded' END
         )
    FROM (SELECT p_fund_id AS id) AS line
    LEFT JOIN public.funds AS f
      ON f.tenant_id = p_tenant_id
     AND f.id = line.id
   CROSS JOIN LATERAL (
     SELECT COALESCE(p_missionary_id, f.missionary_id) IS NOT NULL AS is_worker,
            private.posted_line_name(p_tenant_id, p_fund_id, p_missionary_id) AS public_name
   ) AS target;
$$;

-- The donor's version of a target, with what may be shown of a worker now.
CREATE FUNCTION private.line_purpose_at_posting(p_given JSONB, p_present JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN (pg_catalog.jsonb_typeof(p_given -> 'identity') = 'object') IS NOT TRUE
             THEN p_present || '{"identity_as_of": "posting"}'::JSONB
           ELSE pg_catalog.jsonb_build_object(
             'identity',
             (p_given -> 'identity')
               || pg_catalog.jsonb_build_object(
                    'missionary_display_name', p_present -> 'identity' -> 'missionary_display_name'
                  )
               || CASE
                    WHEN p_present -> 'identity' ->> 'kind' = 'ministry_assignment'
                      OR p_present -> 'identity' ->> 'fund_kind' = 'missionary'
                      THEN '{"fund_name": null, "public_note": null, "external_ref": null}'::JSONB
                    ELSE '{}'::JSONB
                  END,
             'organization_fund_class',
             COALESCE(p_given -> 'organization_fund_class', '"not_recorded"'::JSONB),
             'identity_as_of', 'giving'
           )
         END;
$$;

CREATE FUNCTION private.line_purpose_digest(p_source JSONB)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(
           pg_catalog.sha256(pg_catalog.convert_to(p_source::TEXT, 'UTF8')), 'hex');
$$;

CREATE FUNCTION private.line_purpose_value(
  p_target JSONB,
  p_amount BIGINT,
  p_currency TEXT,
  p_is_fee_cover BOOLEAN,
  p_is_monthly BOOLEAN,
  p_evidence_kind TEXT,
  p_evidence_reference JSONB,
  p_evidence_digest TEXT
)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_target || pg_catalog.jsonb_build_object(
    'version', 1,
    'policy_version', pg_catalog.jsonb_build_object(
      'state', 'not_recorded',
      'digest', p_evidence_digest
    ),
    'coverage', pg_catalog.jsonb_build_object('amount', p_amount, 'currency', p_currency),
    'donor_terms', pg_catalog.jsonb_build_object(
      'state', CASE WHEN p_is_fee_cover THEN 'not_applicable' ELSE 'not_captured' END,
      'evidence', pg_catalog.jsonb_build_object(
        'kind', p_evidence_kind,
        'reference', p_evidence_reference,
        'digest', p_evidence_digest
      )
    ),
    'monthly_signup_terms', CASE WHEN p_is_monthly THEN 'not_recorded' ELSE 'not_applicable' END
  );
$$;

CREATE FUNCTION private.purpose_donation_intake_line()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_currency TEXT;
  v_is_monthly BOOLEAN;
  v_target JSONB;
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

  NEW.purpose_snapshot := private.line_purpose_value(
    v_target,
    NEW.amount,
    v_currency,
    NEW.is_fee_cover,
    v_is_monthly,
    'designation',
    pg_catalog.jsonb_build_object('donation_id', NEW.donation_id, 'line_number', NEW.line_number),
    private.line_purpose_digest((v_target -> 'identity') - 'missionary_display_name')
  );

  RETURN NEW;
END;
$$;

-- Every posted line asks whether staff adopted its payment. Most did not, and
-- without this index that answer reads all the organization's sealed decisions.
CREATE INDEX parked_work_adopted_gift
  ON public.parked_provider_resolutions (tenant_id, donation_id)
  WHERE outcome = 'adopted';

CREATE OR REPLACE FUNCTION private.name_posted_gift_line()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_gift RECORD;
  v_given_by UUID;
  v_checkout UUID;
  v_intake RECORD;
  v_is_monthly BOOLEAN;
  v_present JSONB;
  v_target JSONB;
  v_allocation JSONB := '{"state": "not_applicable"}'::JSONB;
  v_kind TEXT := 'designation';
  v_reference JSONB;
  v_digest TEXT;
BEGIN
  v_present := private.line_purpose_target(NEW.tenant_id, NEW.fund_id, NEW.missionary_id);
  NEW.posted_name := COALESCE(
    v_present -> 'identity' ->> 'missionary_display_name',
    v_present -> 'identity' ->> 'fund_name'
  );

  v_target := private.line_purpose_at_posting(NULL, v_present);
  v_digest := private.line_purpose_digest((v_target -> 'identity') - 'missionary_display_name');
  v_reference := pg_catalog.jsonb_build_object(
    'posted_gift_id', NEW.posted_gift_id, 'line_number', NEW.line_number);

  SELECT g.donation_id, g.staged_gift_id, g.posting_kind, g.import_batch_id, g.source_occurrence_key
    INTO v_gift
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = NEW.tenant_id
     AND g.id = NEW.posted_gift_id;

  IF v_gift.donation_id IS NOT NULL THEN
    SELECT d.is_recurring
      INTO v_is_monthly
      FROM public.donations AS d
     WHERE d.tenant_id = NEW.tenant_id
       AND d.id = v_gift.donation_id;

    -- Staff wrote the lines of an adopted payment's own donation. The donor's
    -- are on the checkout it belongs to, and v_given_by is NULL without one.
    v_given_by := v_gift.donation_id;

    SELECT r.source_donation_id
      INTO v_checkout
      FROM public.parked_provider_resolutions AS r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.donation_id = v_gift.donation_id
       AND r.outcome = 'adopted'
       AND r.source_donation_id IS DISTINCT FROM r.donation_id
     LIMIT 1;

    IF FOUND THEN
      v_given_by := v_checkout;
    END IF;

    v_allocation := '{"state": "not_recorded"}'::JSONB;
    v_reference := pg_catalog.jsonb_build_object(
      'donation_id', COALESCE(v_given_by, v_gift.donation_id), 'line_number', NULL);

    -- Review may split, merge and renumber lines, and two lines may name one
    -- target, so the whole gift is compared and never one line alone.
    IF v_given_by IS NULL THEN
      v_allocation := '{"state": "chosen_by_staff"}'::JSONB;
    ELSIF EXISTS (
      SELECT 1
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = NEW.tenant_id
         AND a.staged_gift_id = v_gift.staged_gift_id
         AND a.line_number = NEW.line_number
         AND a.fund_id IS NOT DISTINCT FROM NEW.fund_id
         AND a.missionary_id IS NOT DISTINCT FROM NEW.missionary_id
         AND a.is_fee_cover = NEW.is_fee_cover
         AND a.amount = NEW.amount
    ) AND EXISTS (
      SELECT 1
        FROM public.donation_intake_lines AS l
       WHERE l.tenant_id = NEW.tenant_id
         AND l.donation_id = v_given_by
    ) THEN
      IF EXISTS (
        (SELECT a.fund_id, a.missionary_id, a.is_fee_cover, a.amount
           FROM public.staged_gift_allocations AS a
          WHERE a.tenant_id = NEW.tenant_id
            AND a.staged_gift_id = v_gift.staged_gift_id
         EXCEPT ALL
         SELECT l.fund_id, l.missionary_id, l.is_fee_cover, l.amount
           FROM public.donation_intake_lines AS l
          WHERE l.tenant_id = NEW.tenant_id
            AND l.donation_id = v_given_by)
        UNION ALL
        (SELECT l.fund_id, l.missionary_id, l.is_fee_cover, l.amount
           FROM public.donation_intake_lines AS l
          WHERE l.tenant_id = NEW.tenant_id
            AND l.donation_id = v_given_by
         EXCEPT ALL
         SELECT a.fund_id, a.missionary_id, a.is_fee_cover, a.amount
           FROM public.staged_gift_allocations AS a
          WHERE a.tenant_id = NEW.tenant_id
            AND a.staged_gift_id = v_gift.staged_gift_id)
      ) THEN
        -- The list is the same on every line of the gift, so the first line
        -- builds it and the others copy it. Otherwise the work grows with the
        -- square of the lines, and a gift of 60 lines passes the 8 seconds a
        -- request has. created_at is the start of the transaction that wrote
        -- the line, so only a line of this posting is copied, never a worker's
        -- name from an earlier one.
        SELECT p.purpose_snapshot -> 'allocation',
               p.purpose_snapshot #>> '{donor_terms,evidence,digest}'
          INTO v_allocation, v_digest
          FROM public.posted_gift_lines AS p
         WHERE p.tenant_id = NEW.tenant_id
           AND p.posted_gift_id = NEW.posted_gift_id
           AND p.created_at = pg_catalog.transaction_timestamp()
           AND p.purpose_snapshot #>> '{allocation,state}' = 'changed_in_review'
         LIMIT 1;

        IF NOT FOUND THEN
          SELECT pg_catalog.jsonb_build_object(
                   'state', 'changed_in_review',
                   'donor_lines', pg_catalog.jsonb_agg(given.line ORDER BY given.line_number)
                 ),
                 private.line_purpose_digest(
                   pg_catalog.jsonb_agg(given.line - 'missionary_display_name' ORDER BY given.line_number)
                 )
            INTO v_allocation, v_digest
            FROM (
              SELECT l.line_number,
                     (donor.target -> 'identity') - ARRAY['public_note', 'external_ref']
                       || pg_catalog.jsonb_build_object(
                            'identity_as_of', donor.target -> 'identity_as_of',
                            'line_number', l.line_number,
                            'is_fee_cover', l.is_fee_cover,
                            'amount', l.amount
                          ) AS line
                FROM public.donation_intake_lines AS l
               CROSS JOIN LATERAL (
                 SELECT private.line_purpose_at_posting(
                          l.purpose_snapshot,
                          private.line_purpose_target(l.tenant_id, l.fund_id, l.missionary_id)
                        ) AS target
               ) AS donor
               WHERE l.tenant_id = NEW.tenant_id
                 AND l.donation_id = v_given_by
            ) AS given;
        END IF;
      ELSE
        -- A line takes the donor's line of the same number when the two are
        -- equal, as private.gift_line_answers does for the receipt. The equal
        -- lines left on both sides pair off in line order, so no two posted
        -- lines name one donor line.
        WITH given AS (
          SELECT l.line_number, l.purpose_snapshot
            FROM public.donation_intake_lines AS l
           WHERE l.tenant_id = NEW.tenant_id
             AND l.donation_id = v_given_by
             AND l.fund_id IS NOT DISTINCT FROM NEW.fund_id
             AND l.missionary_id IS NOT DISTINCT FROM NEW.missionary_id
             AND l.is_fee_cover = NEW.is_fee_cover
             AND l.amount = NEW.amount
        ), kept AS (
          SELECT a.line_number
            FROM public.staged_gift_allocations AS a
           WHERE a.tenant_id = NEW.tenant_id
             AND a.staged_gift_id = v_gift.staged_gift_id
             AND a.fund_id IS NOT DISTINCT FROM NEW.fund_id
             AND a.missionary_id IS NOT DISTINCT FROM NEW.missionary_id
             AND a.is_fee_cover = NEW.is_fee_cover
             AND a.amount = NEW.amount
        ), paired AS (
          SELECT g.line_number AS given_number, g.line_number AS kept_number
            FROM given AS g
            JOIN kept AS k ON k.line_number = g.line_number
          UNION ALL
          SELECT g.line_number, k.line_number
            FROM (
              SELECT x.line_number, pg_catalog.row_number() OVER (ORDER BY x.line_number) AS place
                FROM given AS x
               WHERE NOT EXISTS (SELECT 1 FROM kept AS y WHERE y.line_number = x.line_number)
            ) AS g
            JOIN (
              SELECT x.line_number, pg_catalog.row_number() OVER (ORDER BY x.line_number) AS place
                FROM kept AS x
               WHERE NOT EXISTS (SELECT 1 FROM given AS y WHERE y.line_number = x.line_number)
            ) AS k ON k.place = g.place
        )
        SELECT g.line_number, g.purpose_snapshot
          INTO v_intake
          FROM paired AS p
          JOIN given AS g ON g.line_number = p.given_number
         WHERE p.kept_number = NEW.line_number;

        v_target := private.line_purpose_at_posting(v_intake.purpose_snapshot, v_present);
        v_digest := private.line_purpose_digest((v_target -> 'identity') - 'missionary_display_name');
        v_allocation := '{"state": "as_intake"}'::JSONB;
        v_reference := pg_catalog.jsonb_build_object(
          'donation_id', v_given_by, 'line_number', v_intake.line_number);
      END IF;
    END IF;
  ELSIF v_gift.posting_kind = 'import' THEN
    -- private.import_bindings is written after the lines, so the row is found
    -- by its batch and outside ID.
    v_kind := 'import_row';
    v_reference := pg_catalog.jsonb_build_object(
      'import_batch_id', v_gift.import_batch_id,
      'source_occurrence_key', v_gift.source_occurrence_key
    );

    SELECT r.row_hash
      INTO v_digest
      FROM private.import_batches AS b
      JOIN private.import_rows AS r
        ON r.tenant_id = b.tenant_id
       AND r.batch_id = b.id
     WHERE b.tenant_id = NEW.tenant_id
       AND b.id = v_gift.import_batch_id
       AND r.kind = 'gift'
       AND r.code IS NULL
       AND r.external_id = pg_catalog.substr(v_gift.source_occurrence_key, pg_catalog.char_length(b.source) + 2)
       AND v_gift.source_occurrence_key = b.source || ':' || r.external_id
     LIMIT 1;
  END IF;

  NEW.purpose_snapshot := private.line_purpose_value(
    v_target, NEW.amount, NEW.currency, NEW.is_fee_cover, v_is_monthly, v_kind, v_reference, v_digest
  ) || pg_catalog.jsonb_build_object('allocation', v_allocation);

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.line_purpose_target(UUID, UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.line_purpose_at_posting(JSONB, JSONB) OWNER TO postgres;
ALTER FUNCTION private.line_purpose_digest(JSONB) OWNER TO postgres;
ALTER FUNCTION private.line_purpose_value(JSONB, BIGINT, TEXT, BOOLEAN, BOOLEAN, TEXT, JSONB, TEXT)
  OWNER TO postgres;
ALTER FUNCTION private.purpose_donation_intake_line() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.line_purpose_target(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.line_purpose_at_posting(JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.line_purpose_digest(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.line_purpose_value(JSONB, BIGINT, TEXT, BOOLEAN, BOOLEAN, TEXT, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.purpose_donation_intake_line()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER donation_intake_lines_purpose
  BEFORE INSERT ON public.donation_intake_lines
  FOR EACH ROW
  EXECUTE FUNCTION private.purpose_donation_intake_line();

NOTIFY pgrst, 'reload schema';
COMMIT;
