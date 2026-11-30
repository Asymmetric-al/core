-- AL-2681 (WP8b PR 2a, M2; plan lines 431, 441, 1151): immutable receipt facts
-- (public.gift_receipt_facts, never public.receipts) with ENABLE ALWAYS
-- refusal triggers, per-entity sequential numbering without reuse
-- (public.legal_entity_receipt_sequences), baseline public.field_policies rows,
-- and the human command tenant_guard.set_legal_entity_tax_id /
-- public.set_legal_entity_tax_id (payments.manage_account, kernel trim,
-- digest-only command log).
--
-- Locks, taken first in writer order and held to COMMIT:
--   SHARE ROW EXCLUSIVE on public.tenants, public.legal_entities,
--     public.donors, public.posted_gifts;
--   ROW EXCLUSIVE on public.field_policies.
-- lock_timeout = '5s' stops the run rather than queue behind live traffic.
--
-- Recovery. A run lost between COMMIT and its ledger row stops on replay at
-- CREATE TABLE public.legal_entity_receipt_sequences (42P07).
-- This file has committed when this read-only check returns true:
--   SELECT to_regclass('public.gift_receipt_facts') IS NOT NULL
--      AND to_regprocedure('public.set_legal_entity_tax_id(uuid,uuid,text,text)') IS NOT NULL AS committed;
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with version 20261130051100.
--
-- Down (operator last resort, after Down of 20261130051200-20261130051300;
-- refuses with 55000 while any receipt fact or issued receipt number exists):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DO $$ BEGIN
--     IF (to_regclass('public.gift_receipt_facts') IS NOT NULL AND EXISTS (SELECT 1 FROM public.gift_receipt_facts))
--        OR (to_regclass('public.legal_entity_receipt_sequences') IS NOT NULL AND EXISTS (SELECT 1 FROM public.legal_entity_receipt_sequences)) THEN
--       RAISE EXCEPTION 'Down of 20261130051100 refused: receipt facts or sequences exist' USING ERRCODE = '55000';
--     END IF;
--   END $$;
--   DROP FUNCTION public.set_legal_entity_tax_id(uuid, uuid, text, text);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.set_legal_entity_tax_id(uuid, uuid, text, text);
--   RESET ROLE;
--   REVOKE UPDATE (tax_id) ON TABLE public.legal_entities FROM tenant_guard;
--   DELETE FROM public.field_policies WHERE record_type = 'gift_receipt_facts';
--   DROP TABLE public.gift_receipt_facts, public.legal_entity_receipt_sequences;
--   DROP FUNCTION private.gift_receipt_facts_insert_guard(),
--                 private.receipt_sequence_monotonic();
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.tenants IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.legal_entities IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.donors IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.posted_gifts IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE public.legal_entity_receipt_sequences (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  next_number BIGINT NOT NULL DEFAULT 1
    CONSTRAINT legal_entity_receipt_sequences_next_positive_check CHECK (next_number >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT legal_entity_receipt_sequences_pkey PRIMARY KEY (tenant_id, legal_entity_id),
  CONSTRAINT legal_entity_receipt_sequences_entity_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id)
    ON DELETE RESTRICT
);

CREATE FUNCTION private.receipt_sequence_monotonic()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'receipt_sequence_immutable'
      USING ERRCODE = '23514',
            DETAIL = 'Receipt sequences are monotonic and never deleted or truncated.';
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
     OR NEW.next_number <= OLD.next_number THEN
    RAISE EXCEPTION 'receipt_sequence_non_monotonic'
      USING ERRCODE = '23514',
            DETAIL = 'Receipt sequence numbers must strictly increase and never reuse a number.';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.receipt_sequence_monotonic() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_sequence_monotonic()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER legal_entity_receipt_sequences_monotonic
  BEFORE UPDATE OR DELETE ON public.legal_entity_receipt_sequences
  FOR EACH ROW
  EXECUTE FUNCTION private.receipt_sequence_monotonic();
ALTER TABLE public.legal_entity_receipt_sequences ENABLE ALWAYS TRIGGER legal_entity_receipt_sequences_monotonic;

CREATE TRIGGER legal_entity_receipt_sequences_no_truncate
  BEFORE TRUNCATE ON public.legal_entity_receipt_sequences
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.receipt_sequence_monotonic();
ALTER TABLE public.legal_entity_receipt_sequences ENABLE ALWAYS TRIGGER legal_entity_receipt_sequences_no_truncate;

ALTER TABLE public.legal_entity_receipt_sequences
  ENABLE ROW LEVEL SECURITY,
  FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.legal_entity_receipt_sequences
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE public.legal_entity_receipt_sequences TO tenant_guard;
GRANT UPDATE (next_number, updated_at) ON TABLE public.legal_entity_receipt_sequences TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON public.legal_entity_receipt_sequences
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TABLE public.gift_receipt_facts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  posted_gift_id UUID NOT NULL,
  legal_entity_id UUID NOT NULL,
  donor_id UUID NOT NULL,
  receipt_number BIGINT NOT NULL
    CONSTRAINT gift_receipt_facts_receipt_number_check CHECK (receipt_number > 0),
  facts_version INTEGER NOT NULL DEFAULT 1
    CONSTRAINT gift_receipt_facts_version_check CHECK (facts_version > 0),
  fact_reason TEXT NOT NULL
    CONSTRAINT gift_receipt_facts_reason_check
      CHECK (fact_reason IN ('initial', 'correction', 'refund', 'dispute', 'void')),
  donor_legal_name TEXT NOT NULL
    CONSTRAINT gift_receipt_facts_donor_name_check
      CHECK (pg_catalog.char_length(pg_catalog.btrim(donor_legal_name)) > 0),
  donor_address JSONB
    CONSTRAINT gift_receipt_facts_donor_address_check
      CHECK (donor_address IS NULL OR pg_catalog.jsonb_typeof(donor_address) = 'object'),
  issuer_legal_name TEXT NOT NULL
    CONSTRAINT gift_receipt_facts_issuer_name_check
      CHECK (pg_catalog.char_length(pg_catalog.btrim(issuer_legal_name)) > 0),
  issuer_country_code TEXT NOT NULL
    CONSTRAINT gift_receipt_facts_issuer_country_check CHECK (issuer_country_code = 'US'),
  issuer_tax_id TEXT NOT NULL
    CONSTRAINT gift_receipt_facts_issuer_tax_id_check
      CHECK (pg_catalog.char_length(pg_catalog.btrim(issuer_tax_id)) > 0),
  currency TEXT NOT NULL
    CONSTRAINT gift_receipt_facts_currency_check CHECK (currency ~ '^[a-z]{3}$'),
  gift_date DATE NOT NULL,
  total_amount_cents BIGINT NOT NULL
    CONSTRAINT gift_receipt_facts_total_amount_check CHECK (total_amount_cents > 0),
  tax_deductible_amount_cents BIGINT NOT NULL
    CONSTRAINT gift_receipt_facts_deductible_check
      CHECK (tax_deductible_amount_cents >= 0 AND tax_deductible_amount_cents <= total_amount_cents),
  lines_snapshot JSONB NOT NULL
    CONSTRAINT gift_receipt_facts_lines_snapshot_check
      CHECK (
        pg_catalog.jsonb_typeof(lines_snapshot) = 'array'
        AND pg_catalog.jsonb_array_length(lines_snapshot) > 0
      ),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT gift_receipt_facts_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT gift_receipt_facts_gift_version_key UNIQUE (tenant_id, posted_gift_id, facts_version),
  CONSTRAINT gift_receipt_facts_entity_number_version_key
    UNIQUE (tenant_id, legal_entity_id, receipt_number, facts_version),
  CONSTRAINT gift_receipt_facts_gift_fk
    FOREIGN KEY (tenant_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES public.posted_gifts (tenant_id, id, legal_entity_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT gift_receipt_facts_donor_same_tenant_fk
    FOREIGN KEY (tenant_id, donor_id)
    REFERENCES public.donors (tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT gift_receipt_facts_legal_entity_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX gift_receipt_facts_initial_number_unique
  ON public.gift_receipt_facts (tenant_id, legal_entity_id, receipt_number)
  WHERE facts_version = 1;

CREATE INDEX gift_receipt_facts_tenant_donor_idx
  ON public.gift_receipt_facts (tenant_id, donor_id, issued_at DESC);

CREATE FUNCTION private.gift_receipt_facts_insert_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.facts_version = 1 AND NEW.fact_reason <> 'initial' THEN
    RAISE EXCEPTION 'receipt_fact_initial_reason_required'
      USING ERRCODE = '23514',
            DETAIL = 'Initial receipt facts (facts_version = 1) must have fact_reason = initial.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) AS el
     WHERE pg_catalog.jsonb_typeof(el) <> 'object'
        OR el ? 'memo'
  ) THEN
    RAISE EXCEPTION 'receipt_fact_memo_forbidden'
      USING ERRCODE = '23514',
            DETAIL = 'Receipt facts lines_snapshot entries must be objects and never contain free-text memo.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = NEW.tenant_id
       AND g.id = NEW.posted_gift_id
       AND g.receipt_eligibility = 'eligible'
  ) THEN
    RAISE EXCEPTION 'receipt_fact_ineligible_gift'
      USING ERRCODE = '23514',
            DETAIL = 'Receipt facts require an eligible posted gift.';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.gift_receipt_facts_insert_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_receipt_facts_insert_guard()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER gift_receipt_facts_insert_guard
  BEFORE INSERT ON public.gift_receipt_facts
  FOR EACH ROW
  EXECUTE FUNCTION private.gift_receipt_facts_insert_guard();

CREATE TRIGGER gift_receipt_facts_no_mutate
  BEFORE UPDATE OR DELETE ON public.gift_receipt_facts
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.gift_receipt_facts ENABLE ALWAYS TRIGGER gift_receipt_facts_no_mutate;

CREATE TRIGGER gift_receipt_facts_no_truncate
  BEFORE TRUNCATE ON public.gift_receipt_facts
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.gift_receipt_facts ENABLE ALWAYS TRIGGER gift_receipt_facts_no_truncate;

ALTER TABLE public.gift_receipt_facts
  ENABLE ROW LEVEL SECURITY,
  FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.gift_receipt_facts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT SELECT (
  id,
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
  currency,
  gift_date,
  total_amount_cents,
  tax_deductible_amount_cents,
  lines_snapshot,
  issued_at,
  created_at
) ON TABLE public.gift_receipt_facts TO authenticated;
GRANT SELECT ON TABLE public.gift_receipt_facts
  TO service_role, tenant_guard;
GRANT INSERT ON TABLE public.gift_receipt_facts
  TO tenant_guard;

CREATE POLICY "gift receipt facts staff tenant select"
  ON public.gift_receipt_facts
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY tenant_guard_isolation
  ON public.gift_receipt_facts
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
SELECT 'gift_receipt_facts',
       f.field_key,
       s.surface,
       pg_catalog.substr(s.flags, 1, 1) = 'v',
       pg_catalog.substr(s.flags, 2, 1) = 'e',
       pg_catalog.substr(s.flags, 3, 1) = 'x',
       f.category::public.field_sensitivity_category
  FROM (
    VALUES
      ('id', 'internal', 'v--', '---', '---', '---', '---'),
      ('tenant_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('posted_gift_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('legal_entity_id', 'financial', 'v--', '---', '---', '---', '---'),
      ('donor_id', 'internal', 'v--', '---', '---', '---', '---'),
      ('receipt_number', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('facts_version', 'financial', 'v--', 'v--', '---', '---', '---'),
      ('fact_reason', 'financial', 'v--', '---', '---', '---', '---'),
      ('donor_legal_name', 'contact', 'v-x', 'v--', '---', '---', 'v-x'),
      ('donor_address', 'contact', 'v-x', 'v--', '---', '---', 'v-x'),
      ('issuer_legal_name', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('issuer_country_code', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('issuer_tax_id', 'financial', 'v--', 'v--', '---', '---', '---'),
      ('currency', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('gift_date', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('total_amount_cents', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('tax_deductible_amount_cents', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('lines_snapshot', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('issued_at', 'financial', 'v-x', 'v--', '---', '---', 'v-x'),
      ('created_at', 'internal', 'v--', '---', '---', '---', '---')
  ) AS f(field_key, category, mc, dn, ms, pb, ex)
 CROSS JOIN LATERAL (
   VALUES
     ('mission_control', f.mc),
     ('donor', f.dn),
     ('missionary', f.ms),
     ('public', f.pb),
     ('export', f.ex)
 ) AS s(surface, flags);

GRANT UPDATE (tax_id) ON TABLE public.legal_entities TO tenant_guard;

CREATE FUNCTION tenant_guard.set_legal_entity_tax_id(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_tax_id TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_tax_id TEXT;
  v_reason TEXT;
  v_entity_country TEXT;
  v_existing_tax_id TEXT;
  v_entity_found BOOLEAN;
  v_had_tax_id BOOLEAN;
  v_changed BOOLEAN;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'payments.manage_account');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'payments.manage_account' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_tax_id := pg_catalog.btrim(
    COALESCE(p_tax_id, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_tax_id) BETWEEN 1 AND 64) IS NOT TRUE THEN
    RAISE EXCEPTION 'legal_entity_tax_id_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A non-empty issuer tax ID of 1 to 64 characters is required.';
  END IF;

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'legal_entity_tax_id_reason_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A reason of 3 to 500 characters is required.';
  END IF;

  IF p_legal_entity_id IS NULL THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT le.country_code, le.tax_id
    INTO v_entity_country, v_existing_tax_id
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = p_legal_entity_id
     FOR UPDATE;
  v_entity_found := FOUND;

  IF NOT v_entity_found THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002',
            DETAIL = 'No legal entity with this id in the entered organization.';
  END IF;

  v_had_tax_id := v_existing_tax_id IS NOT NULL;
  v_changed := v_existing_tax_id IS DISTINCT FROM v_tax_id;

  UPDATE public.legal_entities AS le
     SET tax_id = v_tax_id
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = p_legal_entity_id;

  v_payload := pg_catalog.jsonb_build_object(
    'legal_entity_id', p_legal_entity_id,
    'tax_id', v_tax_id,
    'reason', v_reason
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
    'hex'
  );

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    NULL,
    'payments.legal_entity.set_tax_id',
    'legal_entity',
    p_legal_entity_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'legal_entity_id', p_legal_entity_id,
      'had_tax_id', v_had_tax_id,
      'changed', v_changed
    )
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'legal_entity_tax_id_set',
    'legal_entity',
    p_legal_entity_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'had_tax_id', v_had_tax_id,
      'changed', v_changed,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'legal_entity_id', p_legal_entity_id,
    'country_code', v_entity_country,
    'has_tax_id', true,
    'changed', v_changed
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.set_legal_entity_tax_id(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_legal_entity_tax_id(UUID, UUID, TEXT, TEXT)
  TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.set_legal_entity_tax_id(UUID, UUID, TEXT, TEXT) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_legal_entity_tax_id(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_tax_id TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_legal_entity_tax_id(p_tenant_id, p_legal_entity_id, p_tax_id, p_reason);
$$;

ALTER FUNCTION public.set_legal_entity_tax_id(UUID, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_legal_entity_tax_id(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_legal_entity_tax_id(UUID, UUID, TEXT, TEXT)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
