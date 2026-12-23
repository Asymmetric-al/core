-- AL-573: how each gift's date was decided, stored once.
--
-- posted_gifts holds the date of a gift and, since 20270257010000, the tax
-- time zone it was read in. It does not say why that day: which rule, which
-- evidence, which tender, which tax year. This file adds
-- public.contribution_dating_facts (decision A14, Phase 7), one first row for
-- each gift from now on, written by an insert trigger on posted_gifts, so in
-- the gift's own transaction and for every way a gift is posted: one time and
-- monthly, approved by staff, posted automatically, adopted from parked work,
-- and imported. No posting function is replaced.
--
-- One rule, not two. The date itself is still decided where 20270257020000
-- decides it. This trigger copies the posted date and zone and never works
-- them out again. The pure resolver, packages/api/src/receipts/gift-dating.ts,
-- states the same rule for callers in the API, and one table of cases
-- (tests/unit/packages/api/receipts/gift-dating-cases.ts) runs against both.
--
-- What a row says:
--   settlement       a payment the provider settled. gift_method is card or
--                    ach only when the provider's own event names that one
--                    method; otherwise it is NULL, which means not known. For
--                    a monthly gift the event names the only method its
--                    invoice allowed. A payment that someone attached to the
--                    invoice by hand in Stripe can differ from that; its date
--                    is right all the same. The kind of card (credit, debit,
--                    prepaid) is not in the event and is not claimed.
--   source_recorded  a gift recorded outside Asym (ADR-IM-013). The date is
--                    the source's own. No U.S. rule, time zone or tender is
--                    claimed for it.
--   postmark, mailing_attestation, received
--                    offline gifts. Nothing posts them yet; the checks below
--                    already hold for the command that will.
-- For the three date bases and source_recorded, gift_date is the evidence's
-- own date; evidence_ref says where it is.
--
-- Not recorded is not blocked. A posted gift without a row was posted before
-- this file (there is no backfill, decision A19), by a path that names no
-- evidence, or for an issuer outside the U.S., which has no dating rules yet. A gift that cannot be dated is never posted: it stays in
-- staged_gifts with gift_date NULL and the reasons 20270257020000 gives.
--
-- Corrections come with a later command. Here is only what keeps them safe:
-- rows never change, a revision follows exactly the one before it, no revision
-- has two successors, and issuer and tender stay as first recorded.
--
-- This refuses no gift that posts today: the trigger only writes, from values
-- the posting guard has already required. If that guard is ever rolled back, a
-- gift posted without a time zone still posts, and reads as not recorded.
--
-- Locks: SHARE ROW EXCLUSIVE on posted_gifts and tenants for the trigger and
-- the foreign keys, held to the end of this short transaction; ROW EXCLUSIVE on
-- field_policies. lock_timeout is five seconds.
--
-- Recovery. One transaction. A second run fails at CREATE TABLE and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('public.contribution_dating_facts') IS NOT NULL
--      AND EXISTS (SELECT 1 FROM pg_trigger
--                   WHERE tgrelid = 'public.posted_gifts'::regclass
--                     AND tgname = 'posted_gifts_record_dating_fact') AS committed;
--
-- Down: rollback_20270271020000_al573_gift_dating_facts.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.contribution_dating_facts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  posted_gift_id UUID NOT NULL,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
    CONSTRAINT contribution_dating_facts_revision_check CHECK (revision > 0),
  supersedes_dating_fact_id UUID,
  gift_method TEXT
    CONSTRAINT contribution_dating_facts_gift_method_check
      CHECK (gift_method IN ('card', 'ach', 'check', 'cash', 'securities', 'in_kind', 'church_remittance')),
  delivery_basis TEXT NOT NULL
    CONSTRAINT contribution_dating_facts_delivery_basis_check
      CHECK (delivery_basis IN ('postmark', 'mailing_attestation', 'received', 'settlement', 'source_recorded')),
  policy_identity TEXT,
  policy_version INTEGER,
  policy_digest TEXT,
  time_zone TEXT,
  settlement_at TIMESTAMPTZ,
  evidence_ref TEXT,
  gift_date DATE NOT NULL,
  tax_year INTEGER NOT NULL
    CONSTRAINT contribution_dating_facts_tax_year_check
      CHECK (tax_year = EXTRACT(YEAR FROM gift_date)::INTEGER),
  resolved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source_digest BYTEA NOT NULL
    CONSTRAINT contribution_dating_facts_source_digest_check
      CHECK (pg_catalog.octet_length(source_digest) = 32),
  idempotency_key TEXT NOT NULL
    CONSTRAINT contribution_dating_facts_idempotency_key_check
      CHECK (pg_catalog.btrim(idempotency_key) <> ''),
  corrected_by_user_id UUID,
  corrected_by_assignment_id UUID,
  correction_reason TEXT
    CONSTRAINT contribution_dating_facts_correction_reason_check
      CHECK (pg_catalog.char_length(pg_catalog.btrim(correction_reason)) BETWEEN 3 AND 500),
  CONSTRAINT contribution_dating_facts_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT contribution_dating_facts_gift_id_key UNIQUE (tenant_id, posted_gift_id, id),
  CONSTRAINT contribution_dating_facts_revision_key UNIQUE (tenant_id, posted_gift_id, revision),
  CONSTRAINT contribution_dating_facts_successor_key UNIQUE (tenant_id, supersedes_dating_fact_id),
  CONSTRAINT contribution_dating_facts_idempotency_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT contribution_dating_facts_gift_fk
    FOREIGN KEY (tenant_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES public.posted_gifts (tenant_id, id, legal_entity_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT contribution_dating_facts_supersedes_fk
    FOREIGN KEY (tenant_id, posted_gift_id, supersedes_dating_fact_id)
    REFERENCES public.contribution_dating_facts (tenant_id, posted_gift_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT contribution_dating_facts_correction_check CHECK (
    (revision = 1) = (supersedes_dating_fact_id IS NULL)
    AND (revision = 1) = (corrected_by_user_id IS NULL)
    AND (revision = 1) = (corrected_by_assignment_id IS NULL)
    AND (revision = 1) = (correction_reason IS NULL)
  ),
  CONSTRAINT contribution_dating_facts_policy_check CHECK (
    (delivery_basis = 'source_recorded') = (policy_identity IS NULL)
    AND (delivery_basis = 'source_recorded') = (policy_version IS NULL)
    AND (delivery_basis = 'source_recorded') = (policy_digest IS NULL)
    AND (delivery_basis = 'source_recorded') = (time_zone IS NULL)
  ),
  CONSTRAINT contribution_dating_facts_evidence_check CHECK (
    (delivery_basis = 'settlement') = (settlement_at IS NOT NULL)
    AND (delivery_basis NOT IN ('mailing_attestation', 'source_recorded') OR evidence_ref IS NOT NULL)
  ),
  CONSTRAINT contribution_dating_facts_method_basis_check CHECK (
    CASE delivery_basis
      WHEN 'settlement' THEN COALESCE(gift_method, 'card') IN ('card', 'ach', 'securities')
      WHEN 'postmark' THEN COALESCE(gift_method, '') IN ('check', 'church_remittance', 'securities')
      WHEN 'mailing_attestation' THEN COALESCE(gift_method, '') IN ('check', 'church_remittance')
      WHEN 'received' THEN COALESCE(gift_method, '') IN ('check', 'church_remittance', 'cash', 'in_kind', 'securities')
      ELSE true
    END
  )
);

COMMENT ON TABLE public.contribution_dating_facts IS
  'How the date of each posted gift was decided (A14). Append-only; the current fact is the row no other row supersedes. A posted gift without a row is not recorded, never blocked.';

CREATE FUNCTION private.contribution_dating_facts_insert_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.revision > 1 AND NOT EXISTS (
    SELECT 1
      FROM public.contribution_dating_facts AS prior
     WHERE prior.tenant_id = NEW.tenant_id
       AND prior.posted_gift_id = NEW.posted_gift_id
       AND prior.id = NEW.supersedes_dating_fact_id
       AND prior.revision = NEW.revision - 1
       AND prior.gift_method IS NOT DISTINCT FROM NEW.gift_method
  ) THEN
    RAISE EXCEPTION 'dating_fact_successor_invalid'
      USING ERRCODE = '23514',
            DETAIL = 'A dating fact follows the revision directly before it and keeps its tender.';
  END IF;

  NEW.source_digest := pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(
      NEW.posted_gift_id, NEW.legal_entity_id, NEW.revision, NEW.gift_method, NEW.delivery_basis,
      NEW.policy_identity, NEW.policy_version, NEW.policy_digest, NEW.time_zone,
      EXTRACT(EPOCH FROM NEW.settlement_at), NEW.evidence_ref,
      pg_catalog.to_char(NEW.gift_date, 'YYYY-MM-DD'), NEW.tax_year
    )::TEXT,
    'UTF8'
  ));

  RETURN NEW;
END;
$$;
ALTER FUNCTION private.contribution_dating_facts_insert_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.contribution_dating_facts_insert_guard()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER contribution_dating_facts_insert_guard
  BEFORE INSERT ON public.contribution_dating_facts
  FOR EACH ROW
  EXECUTE FUNCTION private.contribution_dating_facts_insert_guard();

CREATE TRIGGER contribution_dating_facts_no_mutate
  BEFORE UPDATE OR DELETE ON public.contribution_dating_facts
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.contribution_dating_facts ENABLE ALWAYS TRIGGER contribution_dating_facts_no_mutate;

CREATE TRIGGER contribution_dating_facts_no_truncate
  BEFORE TRUNCATE ON public.contribution_dating_facts
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.contribution_dating_facts ENABLE ALWAYS TRIGGER contribution_dating_facts_no_truncate;

ALTER TABLE public.contribution_dating_facts
  ENABLE ROW LEVEL SECURITY,
  FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.contribution_dating_facts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON TABLE public.contribution_dating_facts TO service_role, tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON public.contribution_dating_facts
  FOR SELECT
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

-- The tender, from the provider's own payment object: a PaymentIntent or an
-- invoice. An object that allows several methods does not say which one the
-- giver used.
CREATE FUNCTION private.provider_gift_method(p_object JSONB)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE COALESCE(
                p_object -> 'payment_method_types',
                p_object #> '{payment_settings,payment_method_types}'
              )
           WHEN '["card"]'::JSONB THEN 'card'
           WHEN '["us_bank_account"]'::JSONB THEN 'ach'
         END;
$$;
ALTER FUNCTION private.provider_gift_method(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.provider_gift_method(JSONB)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.posted_gifts_record_dating_fact()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.recorded_outside_asym THEN
    INSERT INTO public.contribution_dating_facts (
      tenant_id, posted_gift_id, legal_entity_id, currency,
      delivery_basis, evidence_ref, gift_date, tax_year, idempotency_key
    )
    VALUES (
      NEW.tenant_id, NEW.id, NEW.legal_entity_id, NEW.currency,
      'source_recorded', NEW.source_occurrence_key, NEW.gift_date,
      EXTRACT(YEAR FROM NEW.gift_date)::INTEGER, 'initial:' || NEW.id
    );
  ELSE
    INSERT INTO public.contribution_dating_facts (
      tenant_id, posted_gift_id, legal_entity_id, currency,
      gift_method, delivery_basis, policy_identity, policy_version, policy_digest,
      time_zone, settlement_at, evidence_ref, gift_date, tax_year, idempotency_key
    )
    SELECT NEW.tenant_id, NEW.id, NEW.legal_entity_id, NEW.currency,
           private.provider_gift_method(e.raw_payload #> '{data,object}'),
           'settlement', 'us-gift-dating', 1,
           'fd0922a60791c7eaaa415578aeeb67a416da067024ffd6b41cd4d2b843df2fb6',
           NEW.gift_date_time_zone, s.paid_at,
           COALESCE(s.stripe_event_id, s.stripe_payment_intent_id),
           NEW.gift_date, EXTRACT(YEAR FROM NEW.gift_date)::INTEGER, 'initial:' || NEW.id
      FROM public.staged_gifts AS s
      JOIN public.legal_entities AS le
        ON le.tenant_id = NEW.tenant_id AND le.id = NEW.legal_entity_id AND le.country_code = 'US'
      LEFT JOIN public.stripe_connect_events AS e
        ON e.tenant_id = s.tenant_id AND e.stripe_event_id = s.stripe_event_id
     WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.staged_gift_id
       AND s.paid_at IS NOT NULL;
  END IF;

  RETURN NULL;
END;
$$;
ALTER FUNCTION private.posted_gifts_record_dating_fact() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.posted_gifts_record_dating_fact()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER posted_gifts_record_dating_fact
  AFTER INSERT ON public.posted_gifts
  FOR EACH ROW
  WHEN (NEW.recorded_outside_asym OR (NEW.staged_gift_id IS NOT NULL AND NEW.gift_date_time_zone IS NOT NULL))
  EXECUTE FUNCTION private.posted_gifts_record_dating_fact();

INSERT INTO public.field_policies (
  record_type, field_key, surface, visible, editable, exportable, sensitivity_category
)
SELECT 'contribution_dating_facts', f.key, s.surface,
       f.shown AND s.surface = 'mission_control', false, false,
       f.category::public.field_sensitivity_category
  FROM (VALUES
    ('id', 'internal', true),
    ('tenant_id', 'internal', true),
    ('posted_gift_id', 'internal', true),
    ('legal_entity_id', 'financial', true),
    ('currency', 'financial', true),
    ('revision', 'internal', true),
    ('supersedes_dating_fact_id', 'internal', true),
    ('gift_method', 'financial', true),
    ('delivery_basis', 'financial', true),
    ('policy_identity', 'internal', true),
    ('policy_version', 'internal', true),
    ('policy_digest', 'internal', true),
    ('time_zone', 'financial', true),
    ('settlement_at', 'financial', true),
    ('evidence_ref', 'security', false),
    ('gift_date', 'financial', true),
    ('tax_year', 'financial', true),
    ('resolved_at', 'security', false),
    ('source_digest', 'security', false),
    ('idempotency_key', 'internal', false),
    ('corrected_by_user_id', 'internal', true),
    ('corrected_by_assignment_id', 'internal', true),
    ('correction_reason', 'care', true)
  ) AS f(key, category, shown)
 CROSS JOIN unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']::TEXT[]) AS s(surface);

COMMIT;
SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
