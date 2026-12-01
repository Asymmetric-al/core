-- AL-2681 (WP8b PR 2a, M1; plan lines 431, 1147, 1152, 1170, 1171; rulings
-- WP8b PR 2a split and Plan 431 amendment): immutable posted gift truth tables
-- (public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries)
-- with ENABLE ALWAYS (tgenabled = 'A') refusal triggers across all roles and
-- session_replication_role modes, ON DELETE RESTRICT foreign keys, deferred line
-- balance verification, open-hold and legacy-intake guards, retirement of
-- ready_to_post on line-based staged_gifts with a 55000 count gate, and
-- baseline public.field_policies rows matching docs/security/field-policies/manifest.json.
--
-- Locks, taken first in writer order and held to COMMIT:
--   SHARE ROW EXCLUSIVE on public.tenants, public.legal_entities,
--     public.payment_account_bindings, public.donations, public.donors,
--     public.funds, public.missionaries, public.sites, public.giving_source_codes;
--   ACCESS EXCLUSIVE on public.staged_gifts (constraint + validation).
--   ROW EXCLUSIVE on public.field_policies (baseline rows).
-- lock_timeout = '5s' stops the run rather than queue behind live traffic.
--
-- Pre-release check (read-only; go value: 0; stop and reconcile or retire any
-- matching rows before applying this migration):
--   SELECT count(*) AS line_based_ready_or_posted
--     FROM public.staged_gifts
--    WHERE intake_format = 'line_based'
--      AND status IN ('ready_to_post', 'posted');
--
-- Recovery. A run lost between COMMIT and its ledger row stops on replay at
-- ALTER TABLE public.staged_gifts ADD CONSTRAINT staged_gifts_line_based_no_ready_to_post
-- (42710: constraint "staged_gifts_line_based_no_ready_to_post" for relation "staged_gifts" already exists).
-- This file has committed when this read-only check returns true:
--   SELECT to_regclass('public.posted_gifts') IS NOT NULL
--      AND to_regclass('public.posted_gift_lines') IS NOT NULL
--      AND to_regclass('public.posted_gift_entries') IS NOT NULL AS committed;
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with version 20261130051000.
--
-- Down (operator last resort, after Down of 20261130051100-20261130051300;
-- refuses with 55000 while any posted row exists):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   LOCK TABLE public.staged_gifts IN ACCESS EXCLUSIVE MODE;
--   DO $$ BEGIN
--     IF (to_regclass('public.posted_gifts') IS NOT NULL AND EXISTS (SELECT 1 FROM public.posted_gifts))
--        OR (to_regclass('public.posted_gift_lines') IS NOT NULL AND EXISTS (SELECT 1 FROM public.posted_gift_lines))
--        OR (to_regclass('public.posted_gift_entries') IS NOT NULL AND EXISTS (SELECT 1 FROM public.posted_gift_entries)) THEN
--       RAISE EXCEPTION 'Down of 20261130051000 refused: posted rows exist' USING ERRCODE = '55000';
--     END IF;
--   END $$;
--   DELETE FROM public.field_policies
--    WHERE record_type IN ('posted_gifts', 'posted_gift_lines', 'posted_gift_entries');
--   DROP TABLE public.posted_gift_entries, public.posted_gift_lines, public.posted_gifts;
--   DROP TRIGGER staged_gifts_line_based_posted_requires_row ON public.staged_gifts;
--   DROP FUNCTION private.staged_gifts_line_based_posted_guard(),
--                 private.posted_gift_lines_balance_check(),
--                 private.posted_gifts_insert_guard(),
--                 private.refuse_posted_fact_mutation();
--   ALTER TABLE public.staged_gifts DROP CONSTRAINT staged_gifts_line_based_no_ready_to_post;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.tenants IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.legal_entities IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.payment_account_bindings IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.donations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.staged_gifts IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.donors IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.funds IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.missionaries IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.sites IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.giving_source_codes IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  v_count BIGINT;
BEGIN
  SELECT pg_catalog.count(*)
    INTO v_count
    FROM public.staged_gifts AS g
   WHERE g.intake_format = 'line_based'
     AND g.status = 'ready_to_post';

  IF v_count > 0 THEN
    RAISE EXCEPTION 'line_based_ready_to_post_count=%', v_count
      USING ERRCODE = '55000',
            DETAIL = 'Retire or post line-based staged_gifts in ready_to_post before applying 20261130051000.';
  END IF;
END
$$;

ALTER TABLE public.staged_gifts
  ADD CONSTRAINT staged_gifts_line_based_no_ready_to_post
  CHECK (intake_format <> 'line_based' OR status <> 'ready_to_post') NOT VALID;

ALTER TABLE public.staged_gifts
  VALIDATE CONSTRAINT staged_gifts_line_based_no_ready_to_post;

CREATE FUNCTION private.refuse_posted_fact_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'posted_fact_immutable'
    USING ERRCODE = '23514',
          DETAIL = pg_catalog.format(
            '%s is refused on immutable table %I.%I.',
            TG_OP,
            TG_TABLE_SCHEMA,
            TG_TABLE_NAME
          );
END;
$$;

ALTER FUNCTION private.refuse_posted_fact_mutation() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.refuse_posted_fact_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.posted_gifts_insert_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.staged_gift_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.staged_gifts AS g
       WHERE g.tenant_id = NEW.tenant_id
         AND g.id = NEW.staged_gift_id
         AND g.intake_format = 'line_based'
    ) THEN
      RAISE EXCEPTION 'posted_gift_legacy_staged_refused'
        USING ERRCODE = '23514',
              DETAIL = 'Only a line-based staged gift may produce a posted gift.';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.staged_gift_holds AS h
       WHERE h.tenant_id = NEW.tenant_id
         AND h.staged_gift_id = NEW.staged_gift_id
         AND h.resolved_at IS NULL
    ) THEN
      RAISE EXCEPTION 'posted_gift_open_hold_refused'
        USING ERRCODE = '23514',
              DETAIL = 'A staged gift with an open hold cannot be posted.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.posted_gifts_insert_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.posted_gifts_insert_guard()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.posted_gifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  donation_id UUID,
  staged_gift_id UUID,
  source_occurrence_key TEXT NOT NULL
    CONSTRAINT posted_gifts_source_occurrence_key_check
      CHECK (pg_catalog.char_length(pg_catalog.btrim(source_occurrence_key)) > 0),
  posting_kind TEXT NOT NULL
    CONSTRAINT posted_gifts_posting_kind_check
      CHECK (posting_kind IN ('online_intake', 'import', 'manual')),
  donor_id UUID NOT NULL,
  legal_entity_id UUID NOT NULL,
  payment_account_binding_id UUID,
  is_anonymous BOOLEAN NOT NULL DEFAULT false,
  amount BIGINT NOT NULL
    CONSTRAINT posted_gifts_amount_check CHECK (amount > 0),
  fee_cover_amount_cents BIGINT NOT NULL DEFAULT 0
    CONSTRAINT posted_gifts_fee_cover_check
      CHECK (fee_cover_amount_cents >= 0 AND fee_cover_amount_cents < amount),
  currency TEXT NOT NULL
    CONSTRAINT posted_gifts_currency_check CHECK (currency ~ '^[a-z]{3}$'),
  gift_date DATE NOT NULL,
  site_id UUID,
  entry_surface TEXT
    CONSTRAINT posted_gifts_entry_surface_check
      CHECK (entry_surface IS NULL OR entry_surface IN ('website', 'donor_account', 'mission_control', 'import')),
  source_code_id UUID,
  recorded_outside_asym BOOLEAN NOT NULL DEFAULT false,
  import_batch_id UUID,
  receipt_eligibility TEXT NOT NULL
    CONSTRAINT posted_gifts_receipt_eligibility_check
      CHECK (receipt_eligibility IN ('eligible', 'issuer_tax_id_missing', 'issuer_not_supported', 'donor_legal_name_missing', 'recorded_outside_asym')),
  receipt_ineligibility_reason TEXT,
  posted_by_mode TEXT NOT NULL
    CONSTRAINT posted_gifts_posted_by_mode_check
      CHECK (posted_by_mode IN ('human', 'auto', 'import')),
  posted_by_user_id UUID,
  posted_by_assignment_id UUID,
  auto_posting_policy_version INTEGER
    CONSTRAINT posted_gifts_auto_policy_version_positive_check
      CHECK (auto_posting_policy_version IS NULL OR auto_posting_policy_version > 0),
  posted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT posted_gifts_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT posted_gifts_tenant_id_entity_currency_key
    UNIQUE (tenant_id, id, legal_entity_id, currency),
  CONSTRAINT posted_gifts_source_occurrence_unique
    UNIQUE (tenant_id, source_occurrence_key, posting_kind),
  CONSTRAINT posted_gifts_donor_same_tenant_fk
    FOREIGN KEY (tenant_id, donor_id)
    REFERENCES public.donors (tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT posted_gifts_legal_entity_currency_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency)
    REFERENCES public.legal_entities (tenant_id, id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT posted_gifts_binding_fk
    FOREIGN KEY (tenant_id, payment_account_binding_id)
    REFERENCES public.payment_account_bindings (tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT posted_gifts_donation_fk
    FOREIGN KEY (tenant_id, donation_id, legal_entity_id, amount, currency)
    REFERENCES public.donations (tenant_id, id, legal_entity_id, amount, currency)
    ON DELETE RESTRICT,
  CONSTRAINT posted_gifts_staged_gift_fk
    FOREIGN KEY (tenant_id, staged_gift_id, legal_entity_id)
    REFERENCES public.staged_gifts (tenant_id, id, legal_entity_id)
    ON DELETE RESTRICT,
  CONSTRAINT posted_gifts_site_fk
    FOREIGN KEY (tenant_id, site_id)
    REFERENCES public.sites (tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT posted_gifts_source_code_fk
    FOREIGN KEY (tenant_id, source_code_id)
    REFERENCES public.giving_source_codes (tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT posted_gifts_recorded_outside_asym_check
    CHECK (
      NOT recorded_outside_asym
      OR (
        posting_kind = 'import'
        AND import_batch_id IS NOT NULL
        AND receipt_eligibility = 'recorded_outside_asym'
      )
    ),
  CONSTRAINT posted_gifts_online_intake_check
    CHECK (
      posting_kind <> 'online_intake'
      OR (
        donation_id IS NOT NULL
        AND staged_gift_id IS NOT NULL
        AND payment_account_binding_id IS NOT NULL
        AND NOT recorded_outside_asym
      )
    ),
  CONSTRAINT posted_gifts_eligibility_reason_check
    CHECK (
      (receipt_eligibility = 'eligible' AND receipt_ineligibility_reason IS NULL)
      OR (
        receipt_eligibility <> 'eligible'
        AND receipt_ineligibility_reason IS NOT NULL
        AND receipt_ineligibility_reason = receipt_eligibility
      )
    ),
  CONSTRAINT posted_gifts_auto_version_check
    CHECK (
      (
        posted_by_mode = 'auto'
        AND auto_posting_policy_version IS NOT NULL
        AND posted_by_user_id IS NULL
        AND posted_by_assignment_id IS NULL
      )
      OR (
        posted_by_mode <> 'auto'
        AND auto_posting_policy_version IS NULL
      )
    )
);

CREATE UNIQUE INDEX posted_gifts_tenant_donation_unique
  ON public.posted_gifts (tenant_id, donation_id)
  WHERE donation_id IS NOT NULL;

CREATE UNIQUE INDEX posted_gifts_tenant_staged_gift_unique
  ON public.posted_gifts (tenant_id, staged_gift_id)
  WHERE staged_gift_id IS NOT NULL;

CREATE INDEX posted_gifts_tenant_donor_date_idx
  ON public.posted_gifts (tenant_id, donor_id, gift_date DESC, id DESC);

CREATE INDEX posted_gifts_tenant_posted_at_idx
  ON public.posted_gifts (tenant_id, posted_at DESC, id DESC);

CREATE TABLE public.posted_gift_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  posted_gift_id UUID NOT NULL,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL
    CONSTRAINT posted_gift_lines_currency_check CHECK (currency ~ '^[a-z]{3}$'),
  line_number INTEGER NOT NULL
    CONSTRAINT posted_gift_lines_line_number_check CHECK (line_number > 0),
  fund_id UUID,
  missionary_id UUID,
  is_fee_cover BOOLEAN NOT NULL DEFAULT false,
  amount BIGINT NOT NULL
    CONSTRAINT posted_gift_lines_amount_check CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT posted_gift_lines_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT posted_gift_lines_entry_target_key
    UNIQUE (tenant_id, id, posted_gift_id, legal_entity_id, currency),
  CONSTRAINT posted_gift_lines_gift_line_number_key
    UNIQUE (tenant_id, posted_gift_id, line_number),
  CONSTRAINT posted_gift_lines_gift_fk
    FOREIGN KEY (tenant_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES public.posted_gifts (tenant_id, id, legal_entity_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT posted_gift_lines_fund_fk
    FOREIGN KEY (tenant_id, fund_id, legal_entity_id, is_fee_cover)
    REFERENCES public.funds (tenant_id, id, legal_entity_id, is_reserved_fee_cover)
    ON DELETE RESTRICT,
  CONSTRAINT posted_gift_lines_missionary_fk
    FOREIGN KEY (tenant_id, missionary_id, legal_entity_id)
    REFERENCES public.missionaries (tenant_id, id, legal_entity_id)
    ON DELETE RESTRICT,
  CONSTRAINT posted_gift_lines_target_check
    CHECK (((fund_id IS NOT NULL)::INTEGER + (missionary_id IS NOT NULL)::INTEGER) = 1),
  CONSTRAINT posted_gift_lines_fee_cover_target_check
    CHECK (NOT is_fee_cover OR (fund_id IS NOT NULL AND missionary_id IS NULL))
);

CREATE UNIQUE INDEX posted_gift_lines_one_fee_cover_idx
  ON public.posted_gift_lines (tenant_id, posted_gift_id)
  WHERE is_fee_cover;

CREATE INDEX posted_gift_lines_tenant_missionary_idx
  ON public.posted_gift_lines (tenant_id, missionary_id)
  WHERE missionary_id IS NOT NULL;

CREATE INDEX posted_gift_lines_tenant_fund_idx
  ON public.posted_gift_lines (tenant_id, fund_id)
  WHERE fund_id IS NOT NULL;

CREATE TABLE public.posted_gift_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  posted_gift_id UUID NOT NULL,
  posted_gift_line_id UUID,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL
    CONSTRAINT posted_gift_entries_currency_check CHECK (currency ~ '^[a-z]{3}$'),
  entry_kind TEXT NOT NULL
    CONSTRAINT posted_gift_entries_kind_check
      CHECK (entry_kind IN (
        'correction_delta',
        'refund_reversal',
        'refund_reinstatement',
        'dispute_reversal',
        'dispute_reinstatement'
      )),
  amount_delta_cents BIGINT NOT NULL
    CONSTRAINT posted_gift_entries_amount_delta_check CHECK (amount_delta_cents <> 0),
  source_key TEXT NOT NULL
    CONSTRAINT posted_gift_entries_source_key_check
      CHECK (pg_catalog.char_length(pg_catalog.btrim(source_key)) > 0),
  effective_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_user_id UUID,
  actor_assignment_id UUID,
  entry_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT posted_gift_entries_source_unique
    UNIQUE (tenant_id, posted_gift_id, entry_kind, source_key),
  CONSTRAINT posted_gift_entries_gift_fk
    FOREIGN KEY (tenant_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES public.posted_gifts (tenant_id, id, legal_entity_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT posted_gift_entries_line_fk
    FOREIGN KEY (tenant_id, posted_gift_line_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES public.posted_gift_lines (tenant_id, id, posted_gift_id, legal_entity_id, currency)
    ON DELETE RESTRICT
);

CREATE INDEX posted_gift_entries_tenant_gift_idx
  ON public.posted_gift_entries (tenant_id, posted_gift_id, effective_at DESC);

CREATE FUNCTION private.posted_gift_lines_balance_check()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_gift_id UUID;
  v_gift_amount BIGINT;
  v_gift_fee BIGINT;
  v_line_count BIGINT;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_fee_count BIGINT;
BEGIN
  IF TG_TABLE_NAME = 'posted_gifts' THEN
    v_gift_id := NEW.id;
  ELSE
    v_gift_id := NEW.posted_gift_id;
  END IF;

  SELECT g.amount, g.fee_cover_amount_cents
    INTO v_gift_amount, v_gift_fee
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = NEW.tenant_id
     AND g.id = v_gift_id;

  SELECT pg_catalog.count(*),
         COALESCE(pg_catalog.sum(l.amount), 0),
         COALESCE(pg_catalog.sum(l.amount) FILTER (WHERE l.is_fee_cover), 0),
         pg_catalog.count(*) FILTER (WHERE l.is_fee_cover)
    INTO v_line_count, v_line_total, v_fee_total, v_fee_count
    FROM public.posted_gift_lines AS l
   WHERE l.tenant_id = NEW.tenant_id
     AND l.posted_gift_id = v_gift_id;

  IF v_line_count < 1
     OR v_line_total <> v_gift_amount
     OR v_fee_total <> v_gift_fee
     OR v_fee_count > 1 THEN
    RAISE EXCEPTION 'posted_gift_lines_unbalanced'
      USING ERRCODE = '23514',
            DETAIL = 'Posted gift lines must be non-empty, sum to posted_gifts.amount, and match fee_cover_amount_cents.';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.posted_gift_lines_balance_check() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.posted_gift_lines_balance_check()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.staged_gifts_line_based_posted_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.intake_format = 'line_based' AND NEW.status = 'posted' THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.posted_gifts AS pg
       WHERE pg.tenant_id = NEW.tenant_id
         AND pg.staged_gift_id = NEW.id
    ) THEN
      RAISE EXCEPTION 'staged_gift_posted_requires_posted_row'
        USING ERRCODE = '23514',
              DETAIL = 'A line-based staged gift cannot be marked posted without a matching posted_gifts row.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.staged_gifts_line_based_posted_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staged_gifts_line_based_posted_guard()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER staged_gifts_line_based_posted_requires_row
  BEFORE INSERT OR UPDATE ON public.staged_gifts
  FOR EACH ROW
  EXECUTE FUNCTION private.staged_gifts_line_based_posted_guard();

CREATE TRIGGER posted_gifts_insert_guard
  BEFORE INSERT ON public.posted_gifts
  FOR EACH ROW
  EXECUTE FUNCTION private.posted_gifts_insert_guard();

CREATE CONSTRAINT TRIGGER posted_gifts_lines_balance
  AFTER INSERT ON public.posted_gifts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION private.posted_gift_lines_balance_check();

CREATE CONSTRAINT TRIGGER posted_gift_lines_balance
  AFTER INSERT ON public.posted_gift_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION private.posted_gift_lines_balance_check();

CREATE TRIGGER posted_gifts_no_mutate
  BEFORE UPDATE OR DELETE ON public.posted_gifts
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.posted_gifts ENABLE ALWAYS TRIGGER posted_gifts_no_mutate;

CREATE TRIGGER posted_gifts_no_truncate
  BEFORE TRUNCATE ON public.posted_gifts
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.posted_gifts ENABLE ALWAYS TRIGGER posted_gifts_no_truncate;

CREATE TRIGGER posted_gift_lines_no_mutate
  BEFORE UPDATE OR DELETE ON public.posted_gift_lines
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.posted_gift_lines ENABLE ALWAYS TRIGGER posted_gift_lines_no_mutate;

CREATE TRIGGER posted_gift_lines_no_truncate
  BEFORE TRUNCATE ON public.posted_gift_lines
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.posted_gift_lines ENABLE ALWAYS TRIGGER posted_gift_lines_no_truncate;

CREATE TRIGGER posted_gift_entries_no_mutate
  BEFORE UPDATE OR DELETE ON public.posted_gift_entries
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.posted_gift_entries ENABLE ALWAYS TRIGGER posted_gift_entries_no_mutate;

CREATE TRIGGER posted_gift_entries_no_truncate
  BEFORE TRUNCATE ON public.posted_gift_entries
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.posted_gift_entries ENABLE ALWAYS TRIGGER posted_gift_entries_no_truncate;

ALTER TABLE public.posted_gifts
  ENABLE ROW LEVEL SECURITY,
  FORCE ROW LEVEL SECURITY;
ALTER TABLE public.posted_gift_lines
  ENABLE ROW LEVEL SECURITY,
  FORCE ROW LEVEL SECURITY;
ALTER TABLE public.posted_gift_entries
  ENABLE ROW LEVEL SECURITY,
  FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT SELECT ON TABLE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries
  TO authenticated, service_role, tenant_guard;
GRANT INSERT ON TABLE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries
  TO tenant_guard;

CREATE POLICY "posted gifts staff tenant select"
  ON public.posted_gifts
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY tenant_guard_isolation
  ON public.posted_gifts
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY "posted gift lines staff tenant select"
  ON public.posted_gift_lines
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY tenant_guard_isolation
  ON public.posted_gift_lines
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY "posted gift entries staff tenant select"
  ON public.posted_gift_entries
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY tenant_guard_isolation
  ON public.posted_gift_entries
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT f.record_type,
       f.field_key,
       s.surface,
       pg_catalog.substr(s.flags, 1, 1) = 'v',
       pg_catalog.substr(s.flags, 2, 1) = 'e',
       pg_catalog.substr(s.flags, 3, 1) = 'x',
       f.category::public.field_sensitivity_category
  FROM (
    VALUES
      ('posted_gifts', 'id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'tenant_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'donation_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'staged_gift_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'source_occurrence_key', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'posting_kind', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'donor_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'legal_entity_id', 'financial', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'payment_account_binding_id', 'financial', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'is_anonymous', 'financial', 'v-x', 'v--', 'v--', '---', 'v-x'),
      ('posted_gifts', 'amount', 'financial', 'v-x', 'v--', 'v--', '---', 'v-x'),
      ('posted_gifts', 'fee_cover_amount_cents', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('posted_gifts', 'currency', 'financial', 'v-x', 'v--', 'v--', '---', 'v-x'),
      ('posted_gifts', 'gift_date', 'financial', 'v-x', 'v--', 'v--', '---', 'v-x'),
      ('posted_gifts', 'site_id', 'public', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'entry_surface', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'source_code_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'recorded_outside_asym', 'financial', 'v-x', '---', '---', '---', 'v-x'),
      ('posted_gifts', 'import_batch_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'receipt_eligibility', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('posted_gifts', 'receipt_ineligibility_reason', 'financial', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'posted_by_mode', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'posted_by_user_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'posted_by_assignment_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'auto_posting_policy_version', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gifts', 'posted_at', 'financial', 'v-x', 'v--', 'v--', '---', 'v-x'),
      ('posted_gifts', 'created_at', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_lines', 'id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_lines', 'tenant_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_lines', 'posted_gift_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_lines', 'legal_entity_id', 'financial', 'v--', '---', '---', '---', '---'),
      ('posted_gift_lines', 'currency', 'financial', 'v-x', 'v--', 'v--', '---', 'v-x'),
      ('posted_gift_lines', 'line_number', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_lines', 'fund_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_lines', 'missionary_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_lines', 'is_fee_cover', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('posted_gift_lines', 'amount', 'financial', 'v-x', 'v--', 'v--', '---', 'v-x'),
      ('posted_gift_lines', 'created_at', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_entries', 'id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_entries', 'tenant_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_entries', 'posted_gift_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_entries', 'posted_gift_line_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_entries', 'legal_entity_id', 'financial', 'v--', '---', '---', '---', '---'),
      ('posted_gift_entries', 'currency', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('posted_gift_entries', 'entry_kind', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('posted_gift_entries', 'amount_delta_cents', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('posted_gift_entries', 'source_key', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_entries', 'effective_at', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('posted_gift_entries', 'actor_user_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_entries', 'actor_assignment_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_entries', 'entry_reason', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_entries', 'created_at', 'internal', 'v--', '---', '---', '---', '---')
  ) AS f(record_type, field_key, category, mc, dn, ms, pb, ex)
 CROSS JOIN LATERAL (
   VALUES
     ('mission_control', f.mc),
     ('donor', f.dn),
     ('missionary', f.ms),
     ('public', f.pb),
     ('export', f.ex)
 ) AS s(surface, flags);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
