-- Staff decisions on parked provider requests and verified collection evidence.
-- Index builds take SHARE on donation_saga_outbox, payment_event_cases and stripe_connect_events.
-- Changing checks takes ACCESS EXCLUSIVE on donation_saga_outbox, staged_gift_holds and payment_event_cases, then SHARE UPDATE EXCLUSIVE
-- for validation. Foreign keys take SHARE ROW EXCLUSIVE on tenants, donations and stripe_connect_events.
-- Rebuilding the task-link index takes ACCESS EXCLUSIVE on mission_control_task_links.
-- New tables take ACCESS EXCLUSIVE. Field classification takes ROW EXCLUSIVE on field_policies.
-- Updating the observation FK validates the stable tenant/intake/account/mode binding; the insert trigger checks the active object.
-- Runtime locks the evidence event, provider account, operation and intake in order. No provider call.
-- Down: rollback_20270103010000_wp8c2_parked.sql closes the staff commands and retains the evidence.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE TABLE IF NOT EXISTS public.parked_provider_resolutions (
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
 item_kind text NOT NULL CHECK(item_kind IN ('operation','event_case','event')), item_id uuid NOT NULL,
 attempt_generation integer NOT NULL CHECK(attempt_generation>=0),
 outcome text NOT NULL CHECK(outcome IN ('retried','adopted','abandoned')),
 reason text NOT NULL CHECK(char_length(reason) BETWEEN 3 AND 500),
 actor_user_id uuid NOT NULL, assignment_id uuid NOT NULL, resolved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 source_donation_id uuid, donation_id uuid, evidence_event_id uuid,
 provider_account_ref text NOT NULL, livemode boolean NOT NULL, payment_object_id text,
 PRIMARY KEY(tenant_id,item_kind,item_id,attempt_generation),
 FOREIGN KEY(tenant_id,source_donation_id) REFERENCES public.donations(tenant_id,id),
 FOREIGN KEY(tenant_id,donation_id) REFERENCES public.donations(tenant_id,id),
 FOREIGN KEY(tenant_id,evidence_event_id,provider_account_ref,livemode)
 REFERENCES public.stripe_connect_events(tenant_id,id,provider_account_id,livemode),
 CHECK(outcome<>'adopted' OR (evidence_event_id IS NOT NULL AND donation_id IS NOT NULL AND payment_object_id IS NOT NULL))
);
ALTER TABLE public.parked_provider_resolutions DROP CONSTRAINT parked_provider_resolutions_item_kind_check,
 ADD CONSTRAINT parked_provider_resolutions_item_kind_check CHECK(item_kind IN ('operation','event_case','event'));
CREATE UNIQUE INDEX IF NOT EXISTS parked_work_adopted_object ON public.parked_provider_resolutions
 (tenant_id,provider_account_ref,livemode,payment_object_id) WHERE outcome='adopted';
ALTER TABLE public.parked_provider_resolutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parked_provider_resolutions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_guard_isolation ON public.parked_provider_resolutions;
CREATE POLICY tenant_guard_isolation ON public.parked_provider_resolutions FOR ALL TO tenant_guard
 USING(tenant_id=(SELECT tenant_guard.current_tenant_id())) WITH CHECK(tenant_id=(SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON public.parked_provider_resolutions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.parked_provider_resolutions TO tenant_guard;
CREATE OR REPLACE TRIGGER parked_decisions_sealed BEFORE UPDATE OR DELETE ON public.parked_provider_resolutions
 FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE OR REPLACE TRIGGER parked_decisions_no_truncate BEFORE TRUNCATE ON public.parked_provider_resolutions
 FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();

ALTER TABLE public.parked_provider_resolutions ENABLE ALWAYS TRIGGER parked_decisions_sealed;
ALTER TABLE public.parked_provider_resolutions ENABLE ALWAYS TRIGGER parked_decisions_no_truncate;

-- A payment observation retains its original intake, account, mode and event.
-- A signed adoption can subsequently transfer the active object to a held intake.
-- Validate the object at insertion under the same row lock used for a transfer.
CREATE OR REPLACE FUNCTION private.check_observation_intake_object()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 PERFORM d.id FROM public.donations d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.donation_id
 AND d.provider_account_ref=NEW.provider_account_ref AND d.livemode=NEW.livemode
 AND d.stripe_payment_intent_id=NEW.payment_object_id FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'payment_observations_intake_fk' USING ERRCODE='23503',CONSTRAINT='payment_observations_intake_fk'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.check_observation_intake_object() FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER payment_observation_object BEFORE INSERT ON public.payment_observations
 FOR EACH ROW EXECUTE FUNCTION private.check_observation_intake_object();
ALTER TABLE public.payment_observations DROP CONSTRAINT payment_observations_intake_fk,
 ADD CONSTRAINT payment_observations_intake_fk FOREIGN KEY (tenant_id,donation_id,provider_account_ref,livemode)
 REFERENCES public.donations(tenant_id,id,provider_account_ref,livemode) ON DELETE RESTRICT NOT VALID;
ALTER TABLE public.payment_observations VALIDATE CONSTRAINT payment_observations_intake_fk;

CREATE UNIQUE INDEX IF NOT EXISTS parked_work_transferred_source ON public.parked_provider_resolutions(tenant_id,source_donation_id)
 WHERE outcome='adopted' AND source_donation_id<>donation_id;
-- Check a first binding against sealed decisions without granting writers access to them.
CREATE OR REPLACE FUNCTION private.refuse_superseded_payment_reference()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.parked_provider_resolutions r
            WHERE r.tenant_id=OLD.tenant_id AND r.source_donation_id=OLD.id
              AND r.outcome='adopted' AND r.source_donation_id<>r.donation_id) THEN
   RAISE EXCEPTION 'donation_payment_reference_fixed' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.refuse_superseded_payment_reference() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE OR REPLACE TRIGGER donations_refuse_superseded_reference BEFORE UPDATE ON public.donations
 FOR EACH ROW WHEN (OLD.intake_format='line_based' AND OLD.stripe_payment_intent_id IS NULL AND NEW.stripe_payment_intent_id IS NOT NULL)
 EXECUTE FUNCTION private.refuse_superseded_payment_reference();

CREATE OR REPLACE FUNCTION private.donations_intake_generation()
 RETURNS trigger
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  v_format TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_format := CASE WHEN current_user = 'tenant_guard' THEN 'line_based' ELSE 'legacy_header' END;
    IF NEW.intake_format IS NULL THEN
      NEW.intake_format := v_format;
    END IF;
    IF (NEW.intake_format = v_format) IS NOT TRUE THEN
      RAISE EXCEPTION 'donation_intake_format_mismatch'
        USING ERRCODE = '42501',
              DETAIL = pg_catalog.format('%s may insert only %s intakes', current_user, v_format);
    END IF;
    IF NEW.intake_format = 'legacy_header' AND current_user <> 'postgres' THEN
      RAISE EXCEPTION 'donation_legacy_intake_retired'
        USING ERRCODE = '23514',
              DETAIL = 'The legacy intake is retired: only the line-based intake writes a gift.';
    END IF;
    IF NEW.intake_format = 'line_based' THEN
      IF (NEW.currency ~ '^[a-z]{3}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'donation_line_intake_invalid'
          USING ERRCODE = '23514',
                DETAIL = 'A line-based intake names its currency as three lower-case letters.';
      END IF;
      IF (NEW.donor_id IS NULL
          AND NEW.stripe_payment_intent_id IS NULL
          AND NEW.stripe_charge_id IS NULL
          AND NEW.abandoned_by IS NULL) IS NOT TRUE THEN
        RAISE EXCEPTION 'donation_line_intake_invalid'
          USING ERRCODE = '23514',
                DETAIL = 'A line-based intake is created with no donor, payment reference, charge or abandonment.';
      END IF;
      IF NEW.is_anonymous IS NULL THEN
        NEW.is_anonymous := false;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF (OLD.intake_format <> 'line_based') IS NOT TRUE THEN
      RAISE EXCEPTION 'donation_line_intake_sealed'
        USING ERRCODE = '23514',
              DETAIL = 'A line-based intake is never deleted.';
    END IF;
    RETURN OLD;
  END IF;

  IF (NEW.intake_format = OLD.intake_format) IS NOT TRUE THEN
    RAISE EXCEPTION 'donation_intake_format_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'An intake keeps the format it was created with.';
  END IF;

  IF OLD.tenant_id IS NOT NULL AND (NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'donation_tenant_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'An intake keeps the organization it was recorded in.';
  END IF;

  IF OLD.intake_format = 'line_based' THEN
    IF (NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
        AND NEW.amount IS NOT DISTINCT FROM OLD.amount
        AND NEW.currency IS NOT DISTINCT FROM OLD.currency
        AND NEW.fund_id IS NOT DISTINCT FROM OLD.fund_id
        AND NEW.missionary_id IS NOT DISTINCT FROM OLD.missionary_id
        AND NEW.legal_entity_id IS NOT DISTINCT FROM OLD.legal_entity_id
        AND NEW.payment_account_binding_id IS NOT DISTINCT FROM OLD.payment_account_binding_id
        AND NEW.provider_account_ref IS NOT DISTINCT FROM OLD.provider_account_ref
        AND NEW.livemode IS NOT DISTINCT FROM OLD.livemode
        AND NEW.is_anonymous IS NOT DISTINCT FROM OLD.is_anonymous
        AND NEW.site_id IS NOT DISTINCT FROM OLD.site_id
        AND NEW.entry_surface IS NOT DISTINCT FROM OLD.entry_surface
        AND NEW.source_code_id IS NOT DISTINCT FROM OLD.source_code_id
        AND NEW.unlisted_source_code IS NOT DISTINCT FROM OLD.unlisted_source_code) IS NOT TRUE THEN
      RAISE EXCEPTION 'donation_line_intake_sealed'
        USING ERRCODE = '23514',
              DETAIL = 'A line-based intake keeps its tenant, amount, currency, target, entity, binding, account, mode, anonymity and attribution.';
    END IF;
    IF OLD.stripe_payment_intent_id IS NOT NULL
       AND NEW.stripe_payment_intent_id IS DISTINCT FROM OLD.stripe_payment_intent_id THEN
      -- Only the guard may release a recorded reference under a matching signed decision.
      IF current_user='tenant_guard' AND NEW.stripe_payment_intent_id IS NULL THEN
        IF EXISTS (
          SELECT 1 FROM public.parked_provider_resolutions r WHERE r.tenant_id=OLD.tenant_id
          AND r.source_donation_id=OLD.id AND r.outcome='adopted' AND r.source_donation_id<>r.donation_id
          AND r.payment_object_id=OLD.stripe_payment_intent_id AND r.provider_account_ref=OLD.provider_account_ref
          AND r.livemode=OLD.livemode
        ) THEN RETURN NEW; END IF;
      END IF;
      RAISE EXCEPTION 'donation_payment_reference_fixed'
        USING ERRCODE = '23514', DETAIL = 'Only a signed adoption can transfer a recorded payment reference.';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- A terminal visit can recur without a new provider send (deadline or disconnection).
-- The queue and task link share a fence independent of the actual send counter.
CREATE OR REPLACE FUNCTION private.parked_operation_generation(p_tenant uuid,p_operation uuid,p_attempt integer)
RETURNS integer LANGUAGE sql STABLE STRICT PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT greatest(p_attempt,(SELECT r.attempt_generation+1 FROM public.parked_provider_resolutions r
   WHERE r.tenant_id=p_tenant AND r.item_kind='operation' AND r.item_id=p_operation
   ORDER BY r.attempt_generation DESC LIMIT 1))
$$;
REVOKE ALL ON FUNCTION private.parked_operation_generation(uuid,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.parked_operation_generation(uuid,uuid,integer) TO tenant_guard;
CREATE OR REPLACE FUNCTION private.stamp_dead_letter_generation()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 NEW.metadata:=NEW.metadata||jsonb_build_object('decision_generation',private.parked_operation_generation(
   NEW.tenant_id,NEW.record_id::uuid,(NEW.metadata->>'attempt')::integer));
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.stamp_dead_letter_generation() FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER stamp_dead_letter_generation BEFORE INSERT ON public.mission_control_task_links
 FOR EACH ROW WHEN (NEW.relationship='provider_request_dead_letter' AND NEW.record_type='donation_saga_outbox')
 EXECUTE FUNCTION private.stamp_dead_letter_generation();

-- Dead-letter tasks are unique per fenced attempt. A newly exhausted allowance
-- creates new evidence while the earlier task and link remain intact.
DROP INDEX IF EXISTS public.mission_control_task_links_provider_request_key;
-- Older links are retained as evidence even when the attempt was omitted.
-- Every new dead-letter link must carry its actual generation.
ALTER TABLE public.mission_control_task_links DROP CONSTRAINT IF EXISTS provider_dead_letter_link_attempt_check,
 ADD CONSTRAINT provider_dead_letter_link_attempt_check CHECK(relationship<>'provider_request_dead_letter' OR
   (jsonb_typeof(metadata->'attempt')='number' AND metadata->>'attempt' ~ '^(0|[1-9][0-9]*)$') IS TRUE) NOT VALID;
CREATE UNIQUE INDEX mission_control_task_links_provider_request_key ON public.mission_control_task_links
 (tenant_id,record_type,record_id,relationship,
 (CASE WHEN relationship='provider_request_dead_letter' THEN coalesce(metadata->>'decision_generation',metadata->>'attempt','') ELSE '' END))
 WHERE relationship IN ('provider_request_dead_letter','provider_request_parked');

CREATE INDEX IF NOT EXISTS parked_provider_operation_page ON public.donation_saga_outbox(tenant_id,created_at DESC,id DESC)
 WHERE kind='provider_request' AND status IN ('parked','dead_letter');
CREATE INDEX IF NOT EXISTS parked_provider_case_page ON public.payment_event_cases(tenant_id,created_at DESC,id DESC)
 WHERE resolved_at IS NULL AND kind IN ('unmatched_payment','paid_after_abandon','paid_while_parked','operation_contradiction','amount_mismatch');
CREATE INDEX IF NOT EXISTS parked_provider_event_page ON public.stripe_connect_events(tenant_id,received_at DESC,id DESC)
 WHERE processing_status='dead_letter' AND processing_outcome->>'outcome' IS DISTINCT FROM 'operation_contradiction' AND (event_type LIKE 'payment_intent.%' OR event_type LIKE 'refund.%' OR event_type LIKE 'charge.refund%' OR event_type LIKE 'charge.dispute.%');
CREATE INDEX IF NOT EXISTS parked_work_signed_operation ON public.stripe_connect_events
 (tenant_id,provider_account_id,livemode,(raw_payload#>>'{data,object,metadata,asym_operation}'),event_created_at DESC,id DESC)
 WHERE event_type IN ('payment_intent.succeeded','payment_intent.canceled');
CREATE INDEX IF NOT EXISTS parked_work_signed_object ON public.stripe_connect_events
 (tenant_id,provider_account_id,livemode,(raw_payload#>>'{data,object,id}'),event_created_at DESC,id DESC)
 WHERE event_type IN ('payment_intent.succeeded','payment_intent.canceled');
CREATE UNIQUE INDEX IF NOT EXISTS parked_work_open_contradiction ON public.payment_event_cases(tenant_id,donation_id)
 WHERE kind='operation_contradiction' AND resolved_at IS NULL;

ALTER TABLE public.payment_event_cases DROP CONSTRAINT payment_event_cases_kind_check,
 ADD CONSTRAINT payment_event_cases_kind_check CHECK(kind IN ('unmatched_payment','paid_after_abandon','paid_while_parked','amount_mismatch','effect_missing_in_core','effect_missing_at_provider','operation_contradiction')) NOT VALID;
ALTER TABLE public.payment_event_cases VALIDATE CONSTRAINT payment_event_cases_kind_check;
ALTER TABLE public.payment_event_cases DROP CONSTRAINT payment_event_cases_provenance_check,
 ADD CONSTRAINT payment_event_cases_provenance_check CHECK ((((provenance = 'event'::text) AND (event_id IS NOT NULL) AND (provider_account_ref IS NULL) AND (livemode IS NULL) AND (provider_object IS NULL) AND (kind = ANY (ARRAY['unmatched_payment'::text, 'paid_after_abandon'::text, 'paid_while_parked'::text, 'operation_contradiction'::text]))) OR ((provenance = 'reconciliation'::text) AND (event_id IS NULL) AND (provider_account_ref IS NOT NULL) AND (livemode IS NOT NULL) AND (provider_object IS NOT NULL) AND (provider_account_ref ~ '^acct_[A-Za-z0-9]+$'::text) AND (livemode = false) AND (jsonb_typeof(provider_object) = 'object'::text) AND (kind = ANY (ARRAY['unmatched_payment'::text, 'amount_mismatch'::text, 'effect_missing_in_core'::text, 'effect_missing_at_provider'::text]))))) NOT VALID;
ALTER TABLE public.payment_event_cases VALIDATE CONSTRAINT payment_event_cases_provenance_check;
ALTER TABLE public.donation_saga_outbox DROP CONSTRAINT donation_saga_outbox_park_reason_check,
 ADD CONSTRAINT donation_saga_outbox_park_reason_check CHECK(kind<>'provider_request' OR
 (((park_reason IS NULL)=(parked_at IS NULL)) AND (park_reason IS NULL OR park_reason IN ('outcome_unknown','binding_disconnected','dead_letter'))) IS TRUE) NOT VALID;
ALTER TABLE public.donation_saga_outbox VALIDATE CONSTRAINT donation_saga_outbox_park_reason_check;

CREATE OR REPLACE FUNCTION private.donation_saga_outbox_provider_rules()
 RETURNS trigger
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  v_edge BOOLEAN;
  v_binding_status TEXT;
  v_intake_reference TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF (OLD.kind <> 'provider_request') IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_sealed'
        USING ERRCODE = '23514',
              DETAIL = 'A provider request is evidence and is never deleted.';
    END IF;
    RETURN OLD;
  END IF;

  IF (NEW.kind = 'provider_request') IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF (NEW.status = 'queued'
        AND NEW.attempt_count = 0
        AND NOT NEW.outcome_unknown
        AND NEW.first_sent_at IS NULL
        AND NEW.send_deadline IS NULL
        AND NEW.lease_expires_at IS NULL
        AND NEW.provider_object_id IS NULL
        AND NEW.parked_at IS NULL
        AND NEW.park_reason IS NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_created_unsent'
        USING ERRCODE = '23514',
              DETAIL = 'A provider request is created queued, unsent, unleased, unlinked and known.';
    END IF;
    IF NEW.request_kind = 'cancel_payment' THEN
      SELECT d.stripe_payment_intent_id
        INTO v_intake_reference
        FROM public.donations AS d
       WHERE d.tenant_id = NEW.tenant_id
         AND d.id = NEW.donation_id;
      IF (v_intake_reference IS NOT NULL
          AND (NEW.request_params ->> 'payment_intent') = v_intake_reference) IS NOT TRUE THEN
        RAISE EXCEPTION 'provider_request_cancel_foreign_object'
          USING ERRCODE = '23514',
                DETAIL = 'A cancel names the PaymentIntent its intake recorded.';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF (current_user = 'tenant_guard') IS NOT TRUE THEN
    RAISE EXCEPTION 'provider_request_guard_only'
      USING ERRCODE = '42501',
            DETAIL = 'Only the guard role changes a provider request.';
  END IF;

  IF (NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
      AND NEW.donation_id IS NOT DISTINCT FROM OLD.donation_id
      AND NEW.donor_id IS NOT DISTINCT FROM OLD.donor_id
      AND NEW.fund_id IS NOT DISTINCT FROM OLD.fund_id
      AND NEW.missionary_id IS NOT DISTINCT FROM OLD.missionary_id
      AND NEW.kind IS NOT DISTINCT FROM OLD.kind
      AND NEW.request_kind IS NOT DISTINCT FROM OLD.request_kind
      AND NEW.provider_account_ref IS NOT DISTINCT FROM OLD.provider_account_ref
      AND NEW.livemode IS NOT DISTINCT FROM OLD.livemode
      AND NEW.idempotency_key IS NOT DISTINCT FROM OLD.idempotency_key
      AND NEW.request_params::text IS NOT DISTINCT FROM OLD.request_params::text
      AND NEW.request_digest IS NOT DISTINCT FROM OLD.request_digest
      AND NEW.amount IS NOT DISTINCT FROM OLD.amount
      AND NEW.currency IS NOT DISTINCT FROM OLD.currency
      AND NEW.fee_extras::text IS NOT DISTINCT FROM OLD.fee_extras::text
      AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
      AND (OLD.first_sent_at IS NULL OR NEW.first_sent_at IS NOT DISTINCT FROM OLD.first_sent_at)
      AND (OLD.send_deadline IS NULL OR NEW.send_deadline IS NOT DISTINCT FROM OLD.send_deadline)
      AND (OLD.provider_object_id IS NULL OR NEW.provider_object_id IS NOT DISTINCT FROM OLD.provider_object_id)
      AND NEW.max_attempts >= OLD.max_attempts) IS NOT TRUE THEN
    RAISE EXCEPTION 'provider_request_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'A provider request keeps what it was created with, its send times and its object.';
  END IF;

  IF (NEW.attempt_count = OLD.attempt_count
      OR NEW.attempt_count = OLD.attempt_count + 1) IS NOT TRUE THEN
    RAISE EXCEPTION 'provider_request_attempt_step'
      USING ERRCODE = '23514',
            DETAIL = 'A provider request counts its attempts up one claim at a time.';
  END IF;

  IF NEW.attempt_count = OLD.attempt_count + 1 THEN
    IF (NEW.status = 'sending') IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_bad_move'
        USING ERRCODE = '23514',
              DETAIL = 'A claim moves a provider request to sending.';
    END IF;
    IF (OLD.status IN ('queued', 'retry_wait')
        OR (OLD.status = 'sending' AND OLD.lease_expires_at <= pg_catalog.clock_timestamp())) IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_not_claimable'
        USING ERRCODE = '55000',
              DETAIL = 'Only a queued request, a request waiting to retry or an expired lease can be claimed.';
    END IF;
    IF OLD.first_sent_at IS NULL THEN
      NEW.first_sent_at := pg_catalog.clock_timestamp();
      NEW.send_deadline := NEW.first_sent_at + interval '23 hours';
    END IF;
    IF OLD.status = 'sending' THEN
      NEW.outcome_unknown := true;
    END IF;
    IF (pg_catalog.clock_timestamp() < NEW.lease_expires_at
        AND NEW.lease_expires_at <= NEW.send_deadline) IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_window_passed'
        USING ERRCODE = '55000',
              DETAIL = 'A claim needs a live lease that ends inside the send window.';
    END IF;
  ELSE
    v_edge := (OLD.status = 'sending' AND NEW.status IN ('linked', 'refused', 'retry_wait', 'parked', 'dead_letter'))
      OR (OLD.status = 'retry_wait' AND NEW.status IN ('parked', 'dead_letter'))
      OR (OLD.status = 'queued' AND NEW.status IN ('abandoned', 'parked'))
      OR (OLD.status = 'parked' AND NEW.status IN ('adopted', 'abandoned', 'retry_wait'))
      OR (OLD.status='parked' AND OLD.first_sent_at IS NULL AND NEW.status='queued')
      OR (OLD.status='dead_letter' AND NEW.status IN ('retry_wait','abandoned','adopted'));
    IF v_edge IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_bad_move'
        USING ERRCODE = '23514',
              DETAIL = pg_catalog.format('No move from %s to %s.', OLD.status, NEW.status);
    END IF;
    IF NEW.status = 'parked' AND OLD.status <> 'parked' AND NOT NEW.outcome_unknown THEN
      SELECT b.status
        INTO v_binding_status
        FROM public.donations AS d
        JOIN public.payment_account_bindings AS b
          ON b.tenant_id = d.tenant_id
         AND b.id = d.payment_account_binding_id
       WHERE d.tenant_id = NEW.tenant_id
         AND d.id = NEW.donation_id;
      IF (OLD.status IN ('queued', 'retry_wait')
          AND NOT OLD.outcome_unknown
          AND v_binding_status = 'disconnected') IS NOT TRUE THEN
        RAISE EXCEPTION 'provider_request_bad_move'
          USING ERRCODE = '23514',
                DETAIL = 'A known request parks only while its binding is disconnected.';
      END IF;
    ELSIF OLD.status = 'queued' AND NEW.status = 'parked' THEN
      RAISE EXCEPTION 'provider_request_bad_move'
        USING ERRCODE = '23514',
              DETAIL = 'An unsent request parks only as known, for a disconnected binding.';
    END IF;
  END IF;

  IF OLD.status = 'sending' AND NEW.status IN ('retry_wait', 'refused', 'dead_letter') THEN
    IF (OLD.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_lease_expired'
        USING ERRCODE = '55000',
              DETAIL = 'Only a live lease moves a request out of sending to retry, refused or dead letter.';
    END IF;
  END IF;

  IF NEW.status = 'retry_wait' AND OLD.status <> 'retry_wait' THEN
    IF (GREATEST(NEW.next_attempt_at, pg_catalog.clock_timestamp()) + interval '900 seconds'
        <= NEW.send_deadline) IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_retry_outside_window'
        USING ERRCODE = '23514',
              DETAIL = 'A retry must fall due at least 900 seconds before the send deadline.';
    END IF;
  END IF;

  IF (NOT (OLD.outcome_unknown AND NOT NEW.outcome_unknown)
      OR NEW.status IN ('linked', 'refused', 'adopted', 'abandoned')) IS NOT TRUE THEN
    RAISE EXCEPTION 'provider_request_unknown_cleared'
      USING ERRCODE = '23514',
            DETAIL = 'An unknown outcome is cleared only by an answer or a resolution.';
  END IF;

  IF NEW.status = 'parked' AND OLD.status <> 'parked' THEN
    NEW.parked_at := pg_catalog.clock_timestamp();
    NEW.park_reason := CASE WHEN NEW.outcome_unknown THEN 'outcome_unknown' ELSE 'binding_disconnected' END;
  ELSIF OLD.status='dead_letter' AND NEW.status IN ('adopted','abandoned') THEN
    NEW.parked_at:=pg_catalog.clock_timestamp();
    NEW.park_reason:='dead_letter';
  ELSIF OLD.status='parked' AND NEW.status IN ('retry_wait','queued') THEN
    NEW.parked_at := NULL;
    NEW.park_reason := NULL;
  ELSIF (NEW.parked_at IS NOT DISTINCT FROM OLD.parked_at
         AND NEW.park_reason IS NOT DISTINCT FROM OLD.park_reason) IS NOT TRUE THEN
    RAISE EXCEPTION 'provider_request_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'The database alone sets and clears the parking time and reason.';
  END IF;

  RETURN NEW;
END;
$function$;

-- Only the two established processor fields are eligible. The tenant override
-- takes precedence, including when it hides a field visible in the baseline.
CREATE OR REPLACE FUNCTION private.parked_visible_fields() RETURNS text[]
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(array_agg(p.field_key) FILTER(WHERE p.visible),'{}') FROM (
   SELECT f.field_key,bool_and(f.visible) AND count(*) FILTER(WHERE f.tenant_id IS NULL)=1 AS visible
   FROM public.field_policies f WHERE f.surface='mission_control' AND f.record_type='donations'
     AND f.field_key IN ('provider_account_ref','stripe_payment_intent_id','amount','currency')
     AND (f.tenant_id IS NULL OR f.tenant_id=(SELECT authz.current_tenant_id()))
   GROUP BY f.field_key
 ) p
$$;
REVOKE ALL ON FUNCTION private.parked_visible_fields() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.parked_visible_fields() TO tenant_guard;

CREATE OR REPLACE FUNCTION private.parked_payment_proof(p_tenant uuid,p_event uuid,p_account text,p_live boolean)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT e.raw_payload->'data'->'object' FROM public.stripe_connect_events e
 WHERE e.tenant_id=p_tenant AND e.id=p_event AND e.provider_account_id=p_account AND e.livemode=p_live
  AND e.event_type IN ('payment_intent.succeeded','payment_intent.canceled')
  AND e.raw_payload->>'object'='event' AND e.raw_payload->>'id'=e.stripe_event_id
  AND e.raw_payload->>'type'=e.event_type AND e.raw_payload->>'account'=p_account
  AND e.raw_payload->'livemode'=to_jsonb(p_live) AND e.raw_payload->'created'=to_jsonb(extract(epoch FROM e.event_created_at)::bigint)
  AND e.raw_payload#>>'{data,object,object}'='payment_intent'
  AND e.raw_payload#>>'{data,object,status}'=split_part(e.event_type,'.',2)
  AND e.raw_payload#>'{data,object,livemode}'=to_jsonb(p_live)
  AND e.raw_payload#>>'{data,object,id}' ~ '^pi_[A-Za-z0-9]+$'
  AND jsonb_typeof(e.raw_payload#>'{data,object,amount}')='number' AND e.raw_payload#>>'{data,object,amount}' ~ '^[1-9][0-9]{0,14}$'
  AND jsonb_typeof(e.raw_payload#>'{data,object,amount_received}')='number' AND e.raw_payload#>>'{data,object,amount_received}' ~ '^(0|[1-9][0-9]{0,14})$'
  AND e.raw_payload#>>'{data,object,currency}' ~ '^[a-z]{3}$'
  AND jsonb_typeof(e.raw_payload#>'{data,object,metadata}')='object'
$$;
REVOKE ALL ON FUNCTION private.parked_payment_proof(uuid,uuid,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.parked_payment_proof(uuid,uuid,text,boolean) TO tenant_guard;

-- Only a verified success matching the sealed checkout can re-enter payment apply.
CREATE OR REPLACE FUNCTION private.parked_checkout_matches(p_tenant uuid,p_intake uuid,p_event uuid,p_object jsonb)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.donations d WHERE d.tenant_id=p_tenant AND d.id=p_intake
    AND d.status IN ('pending','processing','failed') AND d.amount=(p_object->>'amount')::bigint
    AND d.amount=(p_object->>'amount_received')::bigint AND d.currency=p_object->>'currency'
    AND (d.stripe_payment_intent_id IS NULL OR d.stripe_payment_intent_id=p_object->>'id')
    AND NOT EXISTS(SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=d.tenant_id AND l.record_type='stripe_connect_event'
     AND l.record_id=p_event::text AND l.relationship='payment_contradiction'))
$$;
REVOKE ALL ON FUNCTION private.parked_checkout_matches(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.parked_checkout_matches(uuid,uuid,uuid,jsonb) TO tenant_guard;

-- No request joins or evidence reads occur until the ordered indexes have
-- supplied one combined page. The cursor preserves the database timestamp.
CREATE OR REPLACE FUNCTION private.parked_work_page(p_tenant uuid,p_before timestamptz,p_id uuid,p_limit integer)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 WITH candidates AS MATERIALIZED (
  (SELECT 'operation' AS kind,o.id,o.created_at FROM public.donation_saga_outbox o
   WHERE o.tenant_id=p_tenant AND o.kind='provider_request' AND o.status IN ('parked','dead_letter')
    AND (o.created_at,o.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY o.created_at DESC,o.id DESC LIMIT p_limit+1)
  UNION ALL
  (SELECT 'event_case',c.id,c.created_at FROM public.payment_event_cases c
   WHERE c.tenant_id=p_tenant AND c.resolved_at IS NULL
    AND c.kind IN ('unmatched_payment','paid_after_abandon','paid_while_parked','operation_contradiction','amount_mismatch')
    AND (c.created_at,c.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY c.created_at DESC,c.id DESC LIMIT p_limit+1)
  UNION ALL
  (SELECT 'event',e.id,e.received_at FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant AND e.processing_status='dead_letter' AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'operation_contradiction' AND (e.event_type LIKE 'payment_intent.%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%')
    AND (e.received_at,e.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit+1)
  ORDER BY created_at DESC,id DESC LIMIT p_limit+1
 ), page AS MATERIALIZED (SELECT * FROM candidates ORDER BY created_at DESC,id DESC LIMIT p_limit),
 visible AS MATERIALIZED (SELECT private.parked_visible_fields() AS fields),
 items AS (
  SELECT p.created_at,p.id,jsonb_strip_nulls(jsonb_build_object('id',p.id,'kind',p.kind,'createdAt',p.created_at,
   'generation',coalesce(private.parked_operation_generation(p_tenant,o.id,o.attempt_count),CASE WHEN p.kind='event' THEN e.process_attempts END,0),'attempt',o.attempt_count,'state',coalesce(o.status,c.kind,e.processing_status),'requestKind',o.request_kind,
   'donationId',coalesce(o.donation_id,c.donation_id),'evidenceEventId',CASE WHEN verified.obj IS NOT NULL THEN coalesce(c.event_id,proof.id) END,
   'evidenceStatus',verified.obj->>'status',
   'collectedAmount',CASE WHEN 'amount'=ANY(v.fields) AND verified.obj->>'status'='succeeded' THEN (verified.obj->>'amount_received')::bigint END,
   'collectedCurrency',CASE WHEN 'currency'=ANY(v.fields) AND verified.obj->>'status'='succeeded' THEN verified.obj->>'currency' END,
   'requiresLines',CASE WHEN o.request_kind IS DISTINCT FROM 'cancel_payment' AND verified.obj->>'status'='succeeded' THEN NOT private.parked_checkout_matches(p_tenant,o.donation_id,coalesce(c.event_id,proof.id),verified.obj) END,
   'amount',CASE WHEN 'amount'=ANY(v.fields) THEN coalesce(o.amount,CASE WHEN e.raw_payload#>>'{data,object,amount_received}' ~ '^[0-9]{1,15}$' THEN (e.raw_payload#>>'{data,object,amount_received}')::bigint END) END,
   'currency',CASE WHEN 'currency'=ANY(v.fields) THEN coalesce(o.currency,e.raw_payload#>>'{data,object,currency}') END,
   'account',CASE WHEN 'provider_account_ref'=ANY(v.fields) THEN coalesce(o.provider_account_ref,c.provider_account_ref,e.provider_account_id) END,
   'paymentObject',CASE WHEN 'stripe_payment_intent_id'=ANY(v.fields) THEN coalesce(d.stripe_payment_intent_id,c.payment_object_id,proof.pi) END)) AS item
  FROM page p CROSS JOIN visible v
  LEFT JOIN public.donation_saga_outbox o ON p.kind='operation' AND o.tenant_id=p_tenant AND o.id=p.id
  LEFT JOIN public.donations d ON d.tenant_id=p_tenant AND d.id=o.donation_id
  LEFT JOIN public.payment_event_cases c ON p.kind='event_case' AND c.tenant_id=p_tenant AND c.id=p.id
  LEFT JOIN public.stripe_connect_events e ON e.tenant_id=p_tenant AND e.id=CASE WHEN p.kind='event' THEN p.id ELSE c.event_id END
  LEFT JOIN LATERAL (
   SELECT s.id,s.raw_payload#>>'{data,object,id}' AS pi FROM public.stripe_connect_events s WHERE s.tenant_id=p_tenant
    AND s.provider_account_id=coalesce(o.provider_account_ref,c.provider_account_ref)
    AND s.livemode=coalesce(o.livemode,c.livemode) AND s.event_type IN ('payment_intent.succeeded','payment_intent.canceled')
    AND ((s.raw_payload#>>'{data,object,metadata,asym_operation}'=o.id::text AND s.raw_payload#>>'{data,object,metadata,asym_intake}'=o.donation_id::text)
     OR s.raw_payload#>>'{data,object,id}'=coalesce(d.stripe_payment_intent_id,c.payment_object_id))
   ORDER BY s.event_created_at DESC,s.id DESC LIMIT 1
  ) proof ON true
  CROSS JOIN LATERAL (SELECT private.parked_payment_proof(p_tenant,coalesce(c.event_id,proof.id),
    coalesce(o.provider_account_ref,c.provider_account_ref,e.provider_account_id),coalesce(o.livemode,c.livemode,e.livemode)) AS obj) verified
 )
 SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(item ORDER BY created_at DESC,id DESC) FROM items),'[]'::jsonb),
   'next',CASE WHEN (SELECT count(*) FROM candidates)>p_limit THEN
   (SELECT jsonb_build_object('createdAt',created_at,'id',id) FROM page ORDER BY created_at,id LIMIT 1) END)
$$;
REVOKE ALL ON FUNCTION private.parked_work_page(uuid,timestamptz,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.parked_work_page(uuid,timestamptz,uuid,integer) TO tenant_guard;

ALTER TABLE public.staged_gift_holds DROP CONSTRAINT staged_gift_holds_reason_check,
 ADD CONSTRAINT staged_gift_holds_reason_check CHECK(reason IN ('name_mismatch','possible_duplicate','restricted_worker',
 'large_gift','threshold_currency_unknown','auto_post_failed','dispute_review','provider_adoption_review')) NOT VALID;
ALTER TABLE public.staged_gift_holds VALIDATE CONSTRAINT staged_gift_holds_reason_check;

GRANT UPDATE(donation_id) ON public.gift_disputes TO tenant_guard;
GRANT UPDATE(max_attempts) ON public.stripe_connect_events TO tenant_guard;
GRANT SELECT(created_at),UPDATE(max_attempts) ON public.donation_saga_outbox TO tenant_guard;
GRANT UPDATE(resolution,resolution_reason,resolved_by,resolved_assignment_id,resolved_at,resolution_details)
 ON public.payment_repair_cases,public.payment_event_cases TO tenant_guard;
REVOKE INSERT(status) ON public.donations FROM tenant_guard;
GRANT INSERT(tenant_id,donation_id,legal_entity_id,line_number,fund_id,missionary_id,is_fee_cover,amount) ON public.donation_intake_lines TO tenant_guard;

-- Exception path for a signed collection which cannot pass checkout's exact
-- amount match. The original amount, checkout lines and event remain sealed. No donor or
-- fee line is inferred and the hold requires a separate staff review.
CREATE OR REPLACE FUNCTION private.parked_held_collection(p_tenant uuid,p_source uuid,p_binding uuid,p_event uuid,p_object jsonb,p_lines jsonb)
RETURNS uuid LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE b record; existing uuid; actual bigint; target uuid:=pg_catalog.gen_random_uuid(); stage uuid;
 line jsonb; n integer:=0; cents bigint; total bigint:=0; fund uuid; worker uuid; pi text:=p_object->>'id'; event_name text;
BEGIN
 SELECT id,legal_entity_id,provider_account_ref,livemode INTO STRICT b FROM public.payment_account_bindings
  WHERE tenant_id=p_tenant AND id=p_binding;
 actual:=(p_object->>'amount_received')::bigint;
 IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Staff allocations required' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 100 OR actual<=0 THEN RAISE EXCEPTION 'Invalid staff allocation' USING ERRCODE='22023'; END IF;
 SELECT d.id INTO existing FROM public.donations d WHERE d.tenant_id=p_tenant AND d.intake_format='line_based'
   AND d.provider_account_ref=b.provider_account_ref AND d.livemode=b.livemode AND d.stripe_payment_intent_id=pi FOR NO KEY UPDATE;
 IF existing IS NOT NULL AND existing IS DISTINCT FROM p_source THEN RAISE EXCEPTION 'Collection already has an intake' USING ERRCODE='55000'; END IF;
 IF EXISTS (SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=p_tenant AND s.donation_id=p_source)
 OR EXISTS (SELECT 1 FROM public.payment_observations o WHERE o.tenant_id=p_tenant AND o.provider_account_ref=b.provider_account_ref
     AND o.livemode=b.livemode AND o.payment_object_id=pi AND o.effect_kind='succeeded') THEN
   RAISE EXCEPTION 'Collection already accounted for' USING ERRCODE='55000';
 END IF;
 INSERT INTO public.donations(id,tenant_id,legal_entity_id,payment_account_binding_id,provider_account_ref,livemode,amount,currency,is_anonymous)
 VALUES(target,p_tenant,b.legal_entity_id,b.id,b.provider_account_ref,b.livemode,actual,p_object->>'currency',true);
 -- Hold the destinations in a stable order through the staff decision.
 PERFORM f.id FROM public.funds f WHERE f.tenant_id=p_tenant AND f.id IN (
   SELECT (value->>'fund_id')::uuid FROM pg_catalog.jsonb_array_elements(p_lines)
 ) ORDER BY f.id FOR SHARE;
 PERFORM m.id FROM public.missionaries m WHERE m.tenant_id=p_tenant AND m.id IN (
   SELECT private.line_worker_id(p_tenant,(l->>'missionary_id')::uuid,(l->>'fund_id')::uuid)
   FROM jsonb_array_elements(p_lines) l
 ) ORDER BY m.id FOR SHARE;
 PERFORM p.id FROM public.parties p JOIN public.missionaries m ON m.tenant_id=p.tenant_id AND m.party_id=p.id
 WHERE p.tenant_id=p_tenant AND m.id IN (SELECT private.line_worker_id(p_tenant,(l->>'missionary_id')::uuid,(l->>'fund_id')::uuid)
   FROM jsonb_array_elements(p_lines) l) ORDER BY p.id FOR SHARE OF p;
 FOR line IN SELECT value FROM pg_catalog.jsonb_array_elements(p_lines) LOOP
   IF (jsonb_typeof(line)='object' AND line-ARRAY['fund_id','missionary_id','amount']='{}'::jsonb
     AND jsonb_typeof(line->'amount')='number' AND line->>'amount' ~ '^[1-9][0-9]{0,14}$') IS NOT TRUE THEN
     RAISE EXCEPTION 'Invalid staff allocation' USING ERRCODE='22023'; END IF;
   fund:=(line->>'fund_id')::uuid; worker:=(line->>'missionary_id')::uuid; cents:=(line->>'amount')::bigint;
   IF num_nonnulls(fund,worker)<>1 OR (fund IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.funds f WHERE f.id=fund
    AND f.tenant_id=p_tenant AND f.legal_entity_id=b.legal_entity_id AND f.is_active AND f.public_visibility<>'hidden' AND NOT f.is_reserved_fee_cover AND f.currency=p_object->>'currency'))
    OR (worker IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.missionaries m WHERE m.id=worker AND m.tenant_id=p_tenant AND m.legal_entity_id=b.legal_entity_id)) THEN
     RAISE EXCEPTION 'Allocation target unavailable' USING ERRCODE='22023'; END IF;
   n:=n+1;total:=total+cents;
   INSERT INTO public.donation_intake_lines(tenant_id,donation_id,legal_entity_id,line_number,fund_id,missionary_id,is_fee_cover,amount)
   VALUES(p_tenant,target,b.legal_entity_id,n,fund,worker,false,cents);
 END LOOP;
 IF total<>actual THEN RAISE EXCEPTION 'Allocations must equal the collected amount' USING ERRCODE='22023'; END IF;
 SELECT e.stripe_event_id INTO STRICT event_name FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant AND e.id=p_event;
 INSERT INTO public.staged_gifts(tenant_id,donation_id,legal_entity_id,amount,currency,status,donor_match_status,allocation_status,review_reason,stripe_payment_intent_id,stripe_event_id)
 VALUES(p_tenant,target,b.legal_entity_id,actual,p_object->>'currency','needs_review','needs_review','needs_review','held',pi,event_name) RETURNING id INTO stage;
 INSERT INTO public.staged_gift_allocations(tenant_id,staged_gift_id,legal_entity_id,line_number,fund_id,missionary_id,is_fee_cover,amount)
 SELECT p_tenant,stage,b.legal_entity_id,l.line_number,l.fund_id,l.missionary_id,false,l.amount FROM public.donation_intake_lines l WHERE l.tenant_id=p_tenant AND l.donation_id=target;
 INSERT INTO public.staged_gift_holds(tenant_id,staged_gift_id,donation_id,legal_entity_id,reason,details)
 VALUES(p_tenant,stage,target,b.legal_entity_id,'provider_adoption_review',jsonb_build_object('event_id',p_event));
 INSERT INTO public.staged_gift_holds(tenant_id,staged_gift_id,donation_id,legal_entity_id,reason,details)
 SELECT p_tenant,stage,target,b.legal_entity_id,'restricted_worker',jsonb_build_object('missionary_ids',array_agg(DISTINCT m.id ORDER BY m.id))
 FROM public.donation_intake_lines l JOIN public.missionaries m ON m.tenant_id=l.tenant_id
   AND m.id=private.line_worker_id(l.tenant_id,l.missionary_id,l.fund_id)
 LEFT JOIN public.parties p ON p.tenant_id=m.tenant_id AND p.id=m.party_id
 WHERE l.tenant_id=p_tenant AND l.donation_id=target AND (p.security_level IN ('standard','sensitive')) IS NOT TRUE
 HAVING count(*)>0;
 INSERT INTO public.staged_gift_holds(tenant_id,staged_gift_id,donation_id,legal_entity_id,reason,details)
 SELECT p_tenant,stage,target,b.legal_entity_id,h.reason,jsonb_build_object('amount',actual,'currency',p_object->>'currency','threshold_cents',cp.large_gift_threshold_cents)
 FROM public.contribution_approval_policies cp
 CROSS JOIN LATERAL (SELECT private.money_large_gift_hold(actual,p_object->>'currency',cp.large_gift_threshold_cents) AS reason) h
 WHERE cp.tenant_id=p_tenant AND h.reason IS NOT NULL;
 RETURN target;
END $$;
REVOKE ALL ON FUNCTION private.parked_held_collection(uuid,uuid,uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.parked_held_collection(uuid,uuid,uuid,uuid,jsonb,jsonb) TO tenant_guard;

-- The original and adopted intakes, and any existing dispute, must satisfy the
-- active-object foreign key at the end of the same SQL statement.
CREATE OR REPLACE FUNCTION private.transfer_parked_payment_reference(p_tenant uuid,p_source uuid,p_target uuid,p_pi text)
RETURNS void LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 WITH released AS (
   UPDATE public.donations s SET stripe_payment_intent_id=NULL
   WHERE s.tenant_id=p_tenant AND s.id=p_source AND s.stripe_payment_intent_id=p_pi
     AND EXISTS (SELECT 1 FROM public.parked_provider_resolutions r WHERE r.tenant_id=p_tenant AND r.outcome='adopted'
       AND r.source_donation_id=s.id AND r.donation_id=p_target AND r.source_donation_id<>r.donation_id
       AND r.provider_account_ref=s.provider_account_ref AND r.livemode=s.livemode AND r.payment_object_id=p_pi)
   RETURNING s.tenant_id,s.provider_account_ref,s.livemode
 ), acquired AS (
   UPDATE public.donations d SET status='completed',stripe_payment_intent_id=p_pi FROM released s
   WHERE d.tenant_id=s.tenant_id AND d.id=p_target AND d.status='pending' AND d.stripe_payment_intent_id IS NULL
     AND d.provider_account_ref=s.provider_account_ref AND d.livemode=s.livemode
   RETURNING d.id,d.tenant_id,d.provider_account_ref,d.livemode
 )
 UPDATE public.gift_disputes c SET donation_id=a.id FROM acquired a WHERE c.tenant_id=a.tenant_id
   AND c.donation_id=p_source AND c.provider_account_ref=a.provider_account_ref AND c.livemode=a.livemode AND c.payment_intent_id=p_pi;
$$;
REVOKE ALL ON FUNCTION private.transfer_parked_payment_reference(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.transfer_parked_payment_reference(uuid,uuid,uuid,text) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.run_local_giving_reconciliation(p_tenant_id uuid, p_after uuid)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_keys uuid[];
  v_result jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.gifts.manage');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.gifts.manage');

  IF p_after IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.donations AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.intake_format = 'line_based' AND d.id = p_after
  ) THEN
    RAISE EXCEPTION 'Reconciliation cursor not found.' USING ERRCODE = 'P0002';
  END IF;

  -- The extra key signals another page. Only the first fifty reach the evidence query.
  v_keys := ARRAY(
    SELECT d.id FROM public.donations AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.intake_format = 'line_based'
       AND d.id >= COALESCE(p_after, '00000000-0000-0000-0000-000000000000'::uuid)
       AND (p_after IS NULL OR d.id > p_after)
     ORDER BY d.id LIMIT 51
  );

  SELECT pg_catalog.jsonb_build_object(
    'runId', NULL,
    'status', CASE WHEN count(paid.reason) = 0 THEN 'succeeded' ELSE 'failed' END,
    'nextCursor', CASE WHEN cardinality(v_keys) = 51 THEN v_keys[50] END,
    'checkedCounts', pg_catalog.jsonb_build_object(
      'intakes', least(cardinality(v_keys), 50), 'paid', count(*),
      'staged', count(paid.stage_id), 'posted', count(paid.posted_id)),
    'findings', COALESCE(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('donationId', paid.id, 'reason', paid.reason) ORDER BY paid.id
    ) FILTER (WHERE paid.reason IS NOT NULL), '[]'::jsonb)
  ) INTO v_result
  FROM (
    SELECT p.id, s.id AS stage_id, g.id AS posted_id,
           CASE WHEN s.id IS NULL THEN 'paid_not_staged'
                WHEN s.status = 'posted' AND g.id IS NULL THEN 'posted_stage_without_posted_gift'
                WHEN g.id IS NOT NULL AND (g.staged_gift_id IS DISTINCT FROM s.id OR s.status <> 'posted')
                  THEN 'posted_gift_stage_mismatch'
           END AS reason
      FROM public.donations AS p
      LEFT JOIN public.staged_gifts AS s
        ON s.tenant_id = p.tenant_id AND s.donation_id = p.id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = p.tenant_id AND g.donation_id = p.id
     WHERE p.tenant_id = v_ctx.tenant_id AND p.id = ANY(v_keys[1:50])
       AND (EXISTS (
         SELECT 1 FROM public.payment_observations AS o
          WHERE o.tenant_id = p.tenant_id AND o.donation_id = p.id AND o.effect_kind = 'succeeded'
            AND o.provider_account_ref = p.provider_account_ref AND o.livemode = p.livemode
            AND o.payment_object_id = p.stripe_payment_intent_id
       ) OR EXISTS (
         -- These matched successes leave a case before the applier writes an observation.
         SELECT 1 FROM public.payment_event_cases AS c
         JOIN public.stripe_connect_events AS e ON e.tenant_id = c.tenant_id AND e.id = c.event_id
          WHERE c.tenant_id = p.tenant_id AND c.donation_id = p.id
            AND c.kind IN ('paid_after_abandon','paid_while_parked')
            AND (p.stripe_payment_intent_id IS NULL OR c.payment_object_id = p.stripe_payment_intent_id)
            AND e.provider_account_id = p.provider_account_ref AND e.livemode = p.livemode
            AND e.event_type = 'payment_intent.succeeded'
            AND NOT EXISTS (SELECT 1 FROM public.parked_provider_resolutions r
              WHERE r.tenant_id=p.tenant_id AND r.source_donation_id=p.id AND r.source_donation_id<>r.donation_id
                AND r.outcome='adopted' AND r.provider_account_ref=e.provider_account_id AND r.livemode=e.livemode
                AND r.payment_object_id=c.payment_object_id)
       ))
  ) AS paid;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.parked_provider_work(p_tenant_id uuid,p_before timestamptz,p_id uuid,p_limit integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE ctx tenant_guard.command_context;
BEGIN
 ctx:=tenant_guard.begin_human_command(p_tenant_id,'contributions.use_provider_actions');
 IF tenant_guard.request_assignment_id() IS NULL THEN RAISE EXCEPTION 'Select an assignment' USING ERRCODE='42501'; END IF;
 PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.use_provider_actions');
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR (p_before IS NULL)<>(p_id IS NULL) THEN
  RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
 RETURN private.parked_work_page(ctx.tenant_id,p_before,p_id,p_limit);
END $$;

CREATE OR REPLACE FUNCTION tenant_guard.resolve_parked_provider_work(
 p_tenant_id uuid,p_kind text,p_id uuid,p_generation integer,p_action text,p_reason text,p_confirmed boolean,p_event uuid,p_lines jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
 ctx tenant_guard.command_context; op record; ec record; inbound record; intake record; prior record; obj jsonb; applied jsonb;
 v_account text; v_mode boolean; v_source uuid; v_target uuid; v_binding uuid; v_proof uuid; pi text; v_decision text;
 reason text; stage uuid; v_unchanged boolean; v_cancel boolean; v_dead_letter boolean; v_prior_case uuid; v_live_binding text; v_entity uuid;
BEGIN
 ctx:=tenant_guard.begin_human_command(p_tenant_id,'contributions.use_provider_actions');
 IF tenant_guard.request_assignment_id() IS NULL THEN RAISE EXCEPTION 'Select an assignment' USING ERRCODE='42501'; END IF;
 PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.use_provider_actions');
 reason:=private.confirm_contribution_change(p_reason,p_confirmed);
 IF p_generation IS NULL OR p_generation<0 OR p_id IS NULL OR p_action IS NULL OR p_action NOT IN ('adopt','abandon','retry')
  OR p_kind IS NULL OR p_kind NOT IN ('operation','event_case','event') THEN RAISE EXCEPTION 'Invalid decision' USING ERRCODE='22023'; END IF;
 v_decision:=CASE p_action WHEN 'adopt' THEN 'adopted' WHEN 'abandon' THEN 'abandoned' ELSE 'retried' END;
 IF p_kind='event' THEN
   SELECT e.id,e.provider_account_id,e.livemode,e.processing_status,e.process_attempts,e.processing_outcome INTO inbound
   FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant_id AND e.id=p_id AND (e.event_type LIKE 'payment_intent.%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%') FOR NO KEY UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Event unavailable' USING ERRCODE='P0002'; END IF;
   IF p_action<>'retry' OR p_event IS NOT NULL OR p_lines IS NOT NULL THEN RAISE EXCEPTION 'Only a retry is available' USING ERRCODE='22023'; END IF;
   IF EXISTS(SELECT 1 FROM public.parked_provider_resolutions r WHERE r.tenant_id=p_tenant_id AND r.item_kind='event'
      AND r.item_id=p_id AND r.attempt_generation=p_generation AND r.outcome='retried') THEN
     RETURN jsonb_build_object('outcome','retried','replayed',true);
   END IF;
   IF inbound.processing_status<>'dead_letter' OR inbound.process_attempts<>p_generation OR inbound.processing_outcome->>'outcome'='operation_contradiction' THEN
     RAISE EXCEPTION 'Event is unavailable for retry' USING ERRCODE='55000';
   END IF;
   UPDATE public.stripe_connect_events e SET processing_status='failed',dead_letter_at=NULL,
      max_attempts=greatest(e.max_attempts,e.process_attempts+1),next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
    WHERE e.id=p_id AND e.tenant_id=p_tenant_id;
   INSERT INTO public.parked_provider_resolutions(tenant_id,item_kind,item_id,attempt_generation,outcome,reason,actor_user_id,assignment_id,
     evidence_event_id,provider_account_ref,livemode)
   VALUES(p_tenant_id,p_kind,p_id,p_generation,'retried',reason,ctx.actor_id,ctx.assignment_id,p_id,inbound.provider_account_id,inbound.livemode);
   INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
   VALUES(p_tenant_id,ctx.actor_id,'parked_provider_work_resolved',p_kind,p_id::text,jsonb_build_object('outcome','retried','generation',p_generation,'assignment_id',ctx.assignment_id));
   RETURN jsonb_build_object('outcome','retried','replayed',false);
 END IF;
 IF p_kind='operation' THEN
   SELECT o.provider_account_ref,o.livemode INTO v_account,v_mode FROM public.donation_saga_outbox o
    WHERE o.tenant_id=p_tenant_id AND o.id=p_id AND o.kind='provider_request';
   IF NOT FOUND THEN RAISE EXCEPTION 'Item unavailable' USING ERRCODE='P0002'; END IF;
   v_proof:=p_event;
 ELSE
   SELECT c.kind,c.event_id,c.provenance,c.payment_object_id,c.donation_id,coalesce(c.provider_account_ref,e.provider_account_id) acc,
     coalesce(c.livemode,e.livemode) live INTO ec FROM public.payment_event_cases c
     LEFT JOIN public.stripe_connect_events e ON e.tenant_id=c.tenant_id AND e.id=c.event_id
    WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.kind IN ('unmatched_payment','paid_after_abandon','paid_while_parked','amount_mismatch','operation_contradiction');
   IF NOT FOUND THEN RAISE EXCEPTION 'Item unavailable' USING ERRCODE='P0002'; END IF;
   IF p_event IS NOT NULL AND ec.event_id IS NOT NULL AND p_event<>ec.event_id THEN RAISE EXCEPTION 'Evidence unavailable' USING ERRCODE='P0002'; END IF;
   v_account:=ec.acc;v_mode:=ec.live;v_proof:=coalesce(ec.event_id,p_event);v_source:=ec.donation_id;
 END IF;
 IF v_proof IS NOT NULL THEN
   PERFORM e.id FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant_id AND e.id=v_proof
    AND e.provider_account_id=v_account AND e.livemode=v_mode FOR NO KEY UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Evidence unavailable' USING ERRCODE='P0002'; END IF;
 END IF;
 SELECT a.legal_entity_id INTO v_entity FROM public.payment_provider_accounts a WHERE a.tenant_id=p_tenant_id AND a.provider_account_id=v_account AND a.livemode=v_mode FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Account unavailable' USING ERRCODE='P0002'; END IF;
 IF p_kind='operation' THEN
   SELECT o.id,o.status,o.request_kind,o.donation_id,o.attempt_count,o.max_attempts,o.outcome_unknown,o.park_reason,o.request_params,o.first_sent_at,o.send_deadline
    INTO STRICT op FROM public.donation_saga_outbox o WHERE o.tenant_id=p_tenant_id AND o.id=p_id AND o.kind='provider_request' FOR NO KEY UPDATE;
   v_source:=op.donation_id; v_cancel:=op.request_kind='cancel_payment'; v_dead_letter:=op.status='dead_letter';
 ELSE
   PERFORM c.id FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id AND c.id=p_id FOR NO KEY UPDATE;
 END IF;
 SELECT r.outcome,r.donation_id,r.evidence_event_id INTO prior FROM public.parked_provider_resolutions r
  WHERE r.tenant_id=p_tenant_id AND r.item_kind=p_kind AND r.item_id=p_id AND r.attempt_generation=p_generation;
 IF FOUND THEN
   -- Compare the UUID values that the original decision wrote, preserving allocation order.
   IF p_action='adopt' AND jsonb_typeof(p_lines)='array' THEN
     BEGIN
       SELECT coalesce(jsonb_agg((j.line-ARRAY['fund_id','missionary_id']) ||
         jsonb_strip_nulls(jsonb_build_object('fund_id',(j.line->>'fund_id')::uuid,
           'missionary_id',(j.line->>'missionary_id')::uuid)) ORDER BY j.pos),'[]'::jsonb)
       INTO p_lines FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY j(line,pos);
     EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'Item already decided' USING ERRCODE='55000';
     END;
   END IF;
   IF prior.outcome<>v_decision OR prior.evidence_event_id IS DISTINCT FROM v_proof
     OR (p_action='adopt' AND p_lines IS DISTINCT FROM (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
       'fund_id',l.fund_id,'missionary_id',l.missionary_id,'amount',l.amount)) ORDER BY l.line_number)
       FROM public.donation_intake_lines l WHERE l.tenant_id=p_tenant_id AND l.donation_id=prior.donation_id
       AND prior.donation_id IS DISTINCT FROM v_source)) THEN RAISE EXCEPTION 'Item already decided' USING ERRCODE='55000'; END IF;
   RETURN jsonb_build_object('outcome',prior.outcome,'donationId',prior.donation_id,'replayed',true);
 END IF;
 IF p_kind='operation' THEN
   IF op.status NOT IN ('parked','dead_letter') OR private.parked_operation_generation(p_tenant_id,p_id,op.attempt_count)<>p_generation THEN RAISE EXCEPTION 'Item changed' USING ERRCODE='55000'; END IF;
   SELECT c.id INTO v_prior_case FROM public.payment_repair_cases c WHERE c.tenant_id=p_tenant_id AND c.operation_id=op.id AND c.resolved_at IS NULL FOR NO KEY UPDATE;
 ELSIF p_generation<>0 OR p_action<>'adopt' OR EXISTS(SELECT 1 FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.resolved_at IS NOT NULL) THEN
   RAISE EXCEPTION 'Case is unavailable for this decision' USING ERRCODE='55000';
 END IF;
 SELECT d.id,d.status,d.amount,d.currency,d.stripe_payment_intent_id,d.payment_account_binding_id,d.legal_entity_id,d.abandoned_by
 INTO intake FROM public.donations d WHERE d.tenant_id=p_tenant_id AND d.id=v_source AND d.provider_account_ref=v_account AND d.livemode=v_mode FOR NO KEY UPDATE;
 IF v_source IS NOT NULL AND NOT FOUND THEN RAISE EXCEPTION 'Intake unavailable' USING ERRCODE='P0002'; END IF;
 IF v_source IS NULL THEN
   SELECT b.id INTO v_binding FROM public.payment_account_bindings b WHERE b.tenant_id=p_tenant_id AND b.provider_account_ref=v_account AND b.livemode=v_mode AND b.legal_entity_id=v_entity ORDER BY b.version DESC,b.id LIMIT 1;
 ELSE v_binding:=intake.payment_account_binding_id; END IF;
 SELECT b.status INTO v_live_binding FROM public.payment_account_bindings b WHERE b.id=v_binding AND b.tenant_id=p_tenant_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Binding unavailable' USING ERRCODE='P0002'; END IF;
 IF v_proof IS NOT NULL THEN
   obj:=private.parked_payment_proof(p_tenant_id,v_proof,v_account,v_mode);pi:=obj->>'id';
   IF obj IS NULL THEN RAISE EXCEPTION 'Verified payment evidence required' USING ERRCODE='55000'; END IF;
   IF p_kind='operation' THEN
     IF op.request_kind='cancel_payment' THEN
       IF op.request_params->>'payment_intent' IS DISTINCT FROM pi OR
         (obj#>>'{metadata,asym_intake}' IS NOT NULL AND obj#>>'{metadata,asym_intake}'<>v_source::text) THEN
         RAISE EXCEPTION 'Evidence does not identify this cancellation' USING ERRCODE='55000';
       END IF;
     ELSIF (intake.stripe_payment_intent_id IS NOT NULL AND intake.stripe_payment_intent_id<>pi)
       OR ((obj#>>'{metadata,asym_operation}'=p_id::text AND obj#>>'{metadata,asym_intake}'=v_source::text)
       OR (intake.stripe_payment_intent_id=pi AND (obj#>>'{metadata,asym_operation}' IS NULL OR obj#>>'{metadata,asym_operation}'=p_id::text)
         AND (obj#>>'{metadata,asym_intake}' IS NULL OR obj#>>'{metadata,asym_intake}'=v_source::text))) IS NOT TRUE THEN
       RAISE EXCEPTION 'Evidence does not identify this operation' USING ERRCODE='55000';
     END IF;
   ELSIF ec.payment_object_id IS DISTINCT FROM pi OR (intake.stripe_payment_intent_id IS NOT NULL AND intake.stripe_payment_intent_id<>pi) THEN RAISE EXCEPTION 'Evidence does not identify this case' USING ERRCODE='55000'; END IF;
 END IF;
 v_target:=v_source;
 IF p_action IN ('retry','abandon') THEN
   IF EXISTS (SELECT 1 FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant_id AND e.provider_account_id=v_account
     AND e.livemode=v_mode AND e.event_type='payment_intent.succeeded'
     AND ((e.raw_payload#>>'{data,object,metadata,asym_operation}'=p_id::text AND e.raw_payload#>>'{data,object,metadata,asym_intake}'=v_source::text)
      OR e.raw_payload#>>'{data,object,id}'=intake.stripe_payment_intent_id)
     AND private.parked_payment_proof(p_tenant_id,e.id,v_account,v_mode) IS NOT NULL) AND op.request_kind='create_payment' THEN
      RAISE EXCEPTION 'Collection already reported' USING ERRCODE='55000';
   END IF;
 END IF;
 IF p_action='retry' THEN
   IF v_live_binding='disconnected' OR (op.first_sent_at IS NOT NULL AND clock_timestamp()+interval '900 seconds'>op.send_deadline) THEN
     RAISE EXCEPTION 'A full lease must fit on the original binding' USING ERRCODE='55000'; END IF;
   UPDATE public.donation_saga_outbox o SET status=CASE WHEN op.first_sent_at IS NULL THEN 'queued' ELSE 'retry_wait' END,
    max_attempts=greatest(o.max_attempts,o.attempt_count+1),next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
    WHERE o.tenant_id=p_tenant_id AND o.id=p_id;
 ELSIF p_action='abandon' THEN
   IF NOT ((op.status='dead_letter' AND NOT op.outcome_unknown) OR (op.first_sent_at IS NULL AND NOT op.outcome_unknown)
     OR (op.request_kind='cancel_payment' AND obj->>'status'='succeeded' AND (obj->>'amount_received')::bigint>0)
     OR (op.request_kind='create_payment' AND obj->>'status'='canceled' AND (obj->>'amount_received')::bigint=0)) IS TRUE THEN
      RAISE EXCEPTION 'Nonperformance proof required' USING ERRCODE='55000'; END IF;
   UPDATE public.donation_saga_outbox o SET status='abandoned',outcome_unknown=false,updated_at=clock_timestamp() WHERE o.tenant_id=p_tenant_id AND o.id=p_id;
   IF op.request_kind='create_payment' THEN
     IF (intake.status NOT IN ('pending','failed','processing') AND (intake.status='abandoned' AND intake.abandoned_by='sweep') IS NOT TRUE) OR EXISTS(SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.donation_id=v_source) THEN
       RAISE EXCEPTION 'Only an unpaid intake can be closed' USING ERRCODE='55000'; END IF;
     IF intake.status='processing' THEN UPDATE public.donations d SET status='failed' WHERE d.tenant_id=p_tenant_id AND d.id=v_source; END IF;
     UPDATE public.donations d SET status='abandoned',abandoned_by='staff',updated_at=clock_timestamp() WHERE d.tenant_id=p_tenant_id AND d.id=v_source AND d.status<>'abandoned';
   END IF;
 ELSIF v_cancel THEN
   IF (obj->>'status'='canceled' AND (obj->>'amount_received')::bigint=0 AND p_lines IS NULL) IS NOT TRUE THEN
     RAISE EXCEPTION 'Signed cancellation required' USING ERRCODE='55000';
   END IF;
   UPDATE public.donation_saga_outbox o SET status='adopted',provider_object_id=pi,outcome_unknown=false,updated_at=clock_timestamp()
   WHERE o.tenant_id=p_tenant_id AND o.id=p_id;
 ELSE
   IF EXISTS(SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=p_tenant_id AND l.record_type='stripe_connect_event'
       AND l.record_id=v_proof::text AND l.relationship='payment_contradiction' AND (l.metadata->>'reason' IS DISTINCT FROM 'amount_mismatch'
         AND (v_dead_letter AND l.metadata->>'reason'='request_dead_letter') IS NOT TRUE)) THEN
     RAISE EXCEPTION 'Resolve the conflicting payment evidence first' USING ERRCODE='55000';
   END IF;
   IF (obj->>'status'='succeeded' AND (obj->>'amount_received')::bigint>0) IS NOT TRUE THEN RAISE EXCEPTION 'Collection proof required' USING ERRCODE='55000'; END IF;
   IF p_kind='operation' THEN
     IF op.request_kind<>'create_payment' THEN RAISE EXCEPTION 'Evidence must prove a collection' USING ERRCODE='55000'; END IF;
   END IF;
   IF EXISTS(SELECT 1 FROM public.parked_provider_resolutions r WHERE r.tenant_id=p_tenant_id AND r.outcome='adopted'
    AND r.provider_account_ref=v_account AND r.livemode=v_mode AND r.payment_object_id=pi) THEN RAISE EXCEPTION 'Collection already adopted' USING ERRCODE='55000'; END IF;
   IF p_kind='event_case' AND EXISTS(SELECT 1 FROM public.donation_saga_outbox o WHERE o.tenant_id=p_tenant_id
    AND o.provider_account_ref=v_account AND o.livemode=v_mode AND o.request_kind='create_payment'
    AND (o.id::text=obj#>>'{metadata,asym_operation}' OR o.donation_id=v_source) AND o.status IN ('parked','dead_letter')) THEN RAISE EXCEPTION 'Resolve the linked operation' USING ERRCODE='55000'; END IF;
   v_unchanged:=p_kind='operation' AND private.parked_checkout_matches(p_tenant_id,v_source,v_proof,obj);
   IF p_kind='operation' THEN
     UPDATE public.donation_saga_outbox o SET status='adopted',provider_object_id=pi,outcome_unknown=false,updated_at=clock_timestamp()
      WHERE o.tenant_id=p_tenant_id AND o.id=p_id;
   END IF;
   IF v_unchanged THEN
     IF p_lines IS NOT NULL THEN RAISE EXCEPTION 'Use the sealed checkout allocations' USING ERRCODE='22023'; END IF;
     UPDATE public.donations d SET stripe_payment_intent_id=pi WHERE d.tenant_id=p_tenant_id AND d.id=v_source;
     applied:=tenant_guard.money_apply_payment_event(v_proof);
     IF applied->>'outcome' IS DISTINCT FROM 'applied' OR NOT EXISTS(SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.donation_id=v_source) THEN
       RAISE EXCEPTION 'Collection could not be applied' USING ERRCODE='55000'; END IF;
   ELSE
     v_target:=private.parked_held_collection(p_tenant_id,v_source,v_binding,v_proof,obj,p_lines);
     IF v_source IS NOT NULL AND intake.status IN ('pending','processing','failed') THEN
       IF intake.status='processing' THEN UPDATE public.donations d SET status='failed' WHERE d.tenant_id=p_tenant_id AND d.id=v_source; END IF;
       UPDATE public.donations d SET status='abandoned',abandoned_by='staff',updated_at=clock_timestamp() WHERE d.tenant_id=p_tenant_id AND d.id=v_source;
     END IF;
   END IF;
 END IF;
 INSERT INTO public.parked_provider_resolutions(tenant_id,item_kind,item_id,attempt_generation,outcome,reason,actor_user_id,assignment_id,
  source_donation_id,donation_id,evidence_event_id,provider_account_ref,livemode,payment_object_id)
 VALUES(p_tenant_id,p_kind,p_id,p_generation,v_decision,reason,ctx.actor_id,ctx.assignment_id,v_source,v_target,v_proof,v_account,v_mode,coalesce(pi,intake.stripe_payment_intent_id));
 IF p_action='adopt' AND v_target IS DISTINCT FROM v_source THEN
   -- Financial decisions already attached to the original intake need individual review.
   IF EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=p_tenant_id AND f.donation_id=v_source)
      OR EXISTS (SELECT 1 FROM public.contribution_refund_attempts a WHERE a.tenant_id=p_tenant_id AND a.donation_id=v_source) THEN
     RAISE EXCEPTION 'Review existing refund or dispute before transfer' USING ERRCODE='55000';
   END IF;
   IF intake.stripe_payment_intent_id IS NULL THEN
     UPDATE public.donations d SET status='completed',stripe_payment_intent_id=pi WHERE d.tenant_id=p_tenant_id AND d.id=v_target;
   ELSE
     PERFORM private.transfer_parked_payment_reference(p_tenant_id,v_source,v_target,pi);
   END IF;
   INSERT INTO public.payment_observations(tenant_id,donation_id,event_id,provider_account_ref,livemode,payment_object_id,effect_kind,provider_created_at,amount,currency)
   SELECT p_tenant_id,v_target,e.id,v_account,v_mode,pi,'succeeded',e.event_created_at,(obj->>'amount_received')::bigint,obj->>'currency'
     FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant_id AND e.id=v_proof;
 END IF;
 IF v_prior_case IS NOT NULL THEN
   UPDATE public.payment_repair_cases c SET resolution=v_decision,resolution_reason=reason,resolved_by=ctx.actor_id,resolved_assignment_id=ctx.assignment_id,
    resolved_at=clock_timestamp(),resolution_details=jsonb_build_object('evidence_event_id',v_proof,'donation_id',v_target)
    WHERE c.id=v_prior_case AND c.tenant_id=p_tenant_id AND c.resolved_at IS NULL;
 END IF;
 IF p_action='adopt' AND obj->>'status'='succeeded' THEN
   UPDATE public.payment_event_cases c SET resolution='adopted',resolution_reason=reason,resolved_by=ctx.actor_id,resolved_assignment_id=ctx.assignment_id,
    resolved_at=clock_timestamp(),resolution_details=jsonb_build_object('evidence_event_id',v_proof,'donation_id',v_target)
    WHERE c.tenant_id=p_tenant_id AND c.resolved_at IS NULL AND
     ((p_kind='event_case' AND c.id=p_id) OR (c.payment_object_id=pi AND (
       (c.event_id=v_proof AND c.donation_id IS NOT DISTINCT FROM v_source)
       OR (c.event_id IS NULL AND c.provenance='reconciliation' AND c.provider_account_ref=v_account AND c.livemode=v_mode
         AND (c.donation_id=v_source OR c.donation_id IS NULL) AND c.kind IN ('amount_mismatch','unmatched_payment','effect_missing_in_core')
         AND c.provider_object @> jsonb_build_object('id',pi,'status','succeeded','amount_received',obj->'amount_received','currency',obj->>'currency')))));
 END IF;
 INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
 VALUES(p_tenant_id,ctx.actor_id,'parked_provider_work_resolved',p_kind,p_id::text,jsonb_build_object('outcome',v_decision,'generation',p_generation,'assignment_id',ctx.assignment_id));
 RETURN jsonb_build_object('outcome',v_decision,'donationId',v_target,'replayed',false);
END $$;
REVOKE ALL ON FUNCTION tenant_guard.parked_provider_work(uuid,timestamptz,uuid,integer),
 tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.parked_provider_work(uuid,timestamptz,uuid,integer),
 tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb) TO authenticated;
CREATE OR REPLACE FUNCTION tenant_guard.apply_payment_outcome(p_tenant_id uuid, p_event_id uuid, p_attempt integer)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_event RECORD;
  v_found BOOLEAN;
  v_account RECORD;
  v_now TIMESTAMPTZ;
  v_result JSONB;
  v_case_id UUID;
  v_task_id UUID;
  abandoned record; proof jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The worker entry runs only at READ COMMITTED.';
  END IF;

  SELECT e.id, e.tenant_id, e.stripe_event_id, e.event_type, e.livemode, e.provider_account_id,
         e.event_created_at, e.raw_payload, e.processing_status, e.process_attempts,
         e.max_attempts, e.lease_expires_at, e.processing_outcome
    INTO v_event
    FROM public.stripe_connect_events AS e
   WHERE e.id = p_event_id
     FOR NO KEY UPDATE;
  v_found := FOUND;

  IF NOT v_found THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501',
            DETAIL = 'No payment event with this id in the entered tenant.';
  END IF;

  SELECT a.id, a.sync_lease_event_id
    INTO v_account
    FROM public.payment_provider_accounts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.provider_account_id = v_event.provider_account_id
     AND a.livemode = v_event.livemode
     FOR NO KEY UPDATE;
  v_found := FOUND;

  IF NOT v_found THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501',
            DETAIL = 'No payment provider account for this event in the entered tenant.';
  END IF;

  IF p_attempt IS DISTINCT FROM v_event.process_attempts THEN
    RAISE EXCEPTION 'stale_attempt'
      USING ERRCODE = '55000',
            DETAIL = pg_catalog.format('Attempt %s is not the current attempt %s.', p_attempt, v_event.process_attempts);
  END IF;

  IF (v_event.processing_status = 'processed' OR (v_event.processing_status='dead_letter' AND v_event.processing_outcome->>'outcome'='operation_contradiction'))
     AND (v_event.processing_outcome ->> 'attempt') = p_attempt::TEXT THEN
    RETURN v_event.processing_outcome
      || pg_catalog.jsonb_build_object(
           'replayed', true,
           'event_id', p_event_id,
           'tenant_id', tenant_guard.current_tenant_id()
         );
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF (v_event.processing_status = 'processing'
      AND v_event.lease_expires_at > v_now
      AND v_account.sync_lease_event_id = p_event_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'lease_lost'
      USING ERRCODE = '55000',
            DETAIL = 'The attempt no longer holds a live event lease and its account''s sync lease.';
  END IF;

  IF v_event.event_type='payment_intent.succeeded' THEN
    proof:=private.parked_payment_proof(p_tenant_id,p_event_id,v_event.provider_account_id,v_event.livemode);
    IF proof IS NOT NULL AND (proof->>'amount_received')::bigint>0 THEN
      SELECT r.source_donation_id,d.legal_entity_id INTO abandoned FROM public.parked_provider_resolutions r
      JOIN public.donations d ON d.tenant_id=r.tenant_id AND d.id=r.source_donation_id
      JOIN public.donation_saga_outbox o ON o.tenant_id=r.tenant_id AND o.id=r.item_id AND o.request_kind='create_payment'
      WHERE r.tenant_id=p_tenant_id AND r.item_kind='operation' AND r.outcome='abandoned'
        AND r.provider_account_ref=v_event.provider_account_id AND r.livemode=v_event.livemode
        AND ((r.item_id::text=proof#>>'{metadata,asym_operation}' AND r.source_donation_id::text=proof#>>'{metadata,asym_intake}')
          OR r.payment_object_id=proof->>'id')
      LIMIT 1;
      IF FOUND THEN
        SELECT c.id INTO v_case_id FROM public.parked_provider_resolutions r
          JOIN public.payment_event_cases c ON c.tenant_id=r.tenant_id AND c.id=r.item_id AND c.kind='operation_contradiction'
          JOIN public.stripe_connect_events prev ON prev.tenant_id=r.tenant_id AND prev.id=r.evidence_event_id
         WHERE r.tenant_id=p_tenant_id AND r.item_kind='event_case' AND r.outcome='adopted'
           AND r.source_donation_id=abandoned.source_donation_id AND r.payment_object_id=proof->>'id'
           AND r.provider_account_ref=v_event.provider_account_id AND r.livemode=v_event.livemode
           AND prev.raw_payload#>'{data,object,amount_received}'=proof->'amount_received'
           AND prev.raw_payload#>'{data,object,currency}'=proof->'currency';
        IF NOT FOUND THEN
          INSERT INTO public.payment_event_cases(tenant_id,kind,event_id,payment_object_id,donation_id,legal_entity_id)
          VALUES(p_tenant_id,'operation_contradiction',p_event_id,proof->>'id',abandoned.source_donation_id,abandoned.legal_entity_id)
          ON CONFLICT (tenant_id,donation_id) WHERE kind='operation_contradiction' AND resolved_at IS NULL DO NOTHING
          RETURNING id INTO v_case_id;
          IF v_case_id IS NULL THEN
            SELECT c.id INTO STRICT v_case_id FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id
             AND c.donation_id=abandoned.source_donation_id AND c.kind='operation_contradiction' AND c.resolved_at IS NULL;
          END IF;
        END IF;
        v_result:=pg_catalog.jsonb_build_object('outcome','operation_contradiction','case_id',v_case_id,'attempt',p_attempt);
        UPDATE public.stripe_connect_events e SET processing_status='dead_letter',dead_letter_at=v_now,lease_expires_at=NULL,
         processing_outcome=v_result,updated_at=v_now WHERE e.tenant_id=p_tenant_id AND e.id=p_event_id;
        UPDATE public.payment_provider_accounts a SET sync_lease_event_id=NULL,sync_lease_expires_at=NULL,updated_at=v_now
         WHERE a.tenant_id=p_tenant_id AND a.id=v_account.id;
        RETURN v_result;
      END IF;
    END IF;
  END IF;

  v_result := tenant_guard.money_apply_payment_event(p_event_id);

  IF (v_result ->> 'outcome') = 'unmatched' THEN
    IF v_event.process_attempts < v_event.max_attempts THEN
      RETURN v_result
        || pg_catalog.jsonb_build_object(
             'attempt', p_attempt,
             'replayed', false,
             'event_id', p_event_id,
             'tenant_id', tenant_guard.current_tenant_id()
           );
    END IF;

    INSERT INTO public.payment_event_cases (tenant_id, kind, event_id, payment_object_id)
    VALUES (p_tenant_id, 'unmatched_payment', p_event_id, v_result ->> 'payment_object_id')
    RETURNING id INTO v_case_id;

    INSERT INTO public.mission_control_tasks (
      tenant_id,
      title,
      description,
      status,
      urgency,
      source_module,
      issue_type,
      created_by_kind
    )
    VALUES (
      p_tenant_id,
      'Unmatched payment parked',
      pg_catalog.format(
        'Payment event %s (Stripe event %s, %s, account %s, livemode %s) on PaymentIntent %s matched no intake or request after attempt %s of %s (%s). Case %s holds it; no money row was changed.',
        p_event_id, v_event.stripe_event_id, v_event.event_type, v_event.provider_account_id,
        v_event.livemode, v_result ->> 'payment_object_id', v_event.process_attempts,
        v_event.max_attempts, v_result ->> 'reason', v_case_id
      ),
      'open',
      'high',
      'payments',
      'payment_unmatched',
      'system'
    )
    RETURNING id INTO v_task_id;

    INSERT INTO public.mission_control_task_links (
      tenant_id,
      task_id,
      record_type,
      record_id,
      relationship,
      metadata
    )
    VALUES (
      p_tenant_id,
      v_task_id,
      'payment_event_case',
      v_case_id::TEXT,
      'payment_event_case_opened',
      pg_catalog.jsonb_build_object(
        'kind', 'unmatched_payment',
        'event_id', p_event_id,
        'payment_object_id', v_result ->> 'payment_object_id',
        'reason', v_result ->> 'reason'
      )
    );

    v_result := pg_catalog.jsonb_build_object(
      'outcome', 'parked',
      'reason', v_result ->> 'reason',
      'effect', v_result ->> 'effect',
      'payment_object_id', v_result ->> 'payment_object_id',
      'case_id', v_case_id,
      'task_id', v_task_id
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();

  UPDATE public.stripe_connect_events
     SET processing_status = 'processed',
         processed_at = v_now,
         lease_expires_at = NULL,
         processing_outcome = v_result || pg_catalog.jsonb_build_object('attempt', p_attempt),
         updated_at = v_now
   WHERE id = p_event_id;

  UPDATE public.payment_provider_accounts
     SET sync_lease_event_id = NULL,
         sync_lease_expires_at = NULL,
         updated_at = v_now
   WHERE id = v_account.id;

  RETURN v_result
    || pg_catalog.jsonb_build_object(
         'attempt', p_attempt,
         'replayed', false,
         'event_id', p_event_id,
         'tenant_id', tenant_guard.current_tenant_id()
       );
END;
$function$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.parked_provider_work(p_before timestamptz DEFAULT NULL,p_id uuid DEFAULT NULL,p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_requested_tenant uuid:=authz.request_tenant_id();
BEGIN
 IF v_requested_tenant IS NULL OR authz.request_assignment_id() IS NULL THEN RAISE EXCEPTION 'Select an assignment' USING ERRCODE='42501'; END IF;
 RETURN tenant_guard.parked_provider_work(v_requested_tenant,p_before,p_id,p_limit);
END $$;
REVOKE ALL ON FUNCTION public.parked_provider_work(timestamptz,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.parked_provider_work(timestamptz,uuid,integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.resolve_parked_provider_work(p_kind text,p_id uuid,p_generation integer,p_action text,p_reason text,p_confirmed boolean,p_event uuid DEFAULT NULL,p_lines jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_requested_tenant uuid:=authz.request_tenant_id();
BEGIN
 IF v_requested_tenant IS NULL OR authz.request_assignment_id() IS NULL THEN RAISE EXCEPTION 'Select an assignment' USING ERRCODE='42501'; END IF;
 RETURN tenant_guard.resolve_parked_provider_work(v_requested_tenant,p_kind,p_id,p_generation,p_action,p_reason,p_confirmed,p_event,p_lines);
END $$;
REVOKE ALL ON FUNCTION public.resolve_parked_provider_work(text,uuid,integer,text,text,boolean,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.resolve_parked_provider_work(text,uuid,integer,text,text,boolean,uuid,jsonb) TO authenticated;
INSERT INTO public.field_policies(record_type,field_key,surface,visible,editable,exportable,sensitivity_category)
SELECT 'parked_provider_resolutions',field_key,surface,shown AND surface='mission_control',false,false,category::public.field_sensitivity_category
FROM (VALUES
 ('tenant_id','internal',true),
 ('item_kind','internal',true),
 ('item_id','internal',true),
 ('attempt_generation','internal',true),
 ('outcome','care',true),
 ('reason','care',true),
 ('actor_user_id','internal',true),
 ('assignment_id','internal',true),
 ('resolved_at','security',true),
 ('source_donation_id','internal',true),
 ('donation_id','internal',true),
 ('evidence_event_id','internal',true),
 ('provider_account_ref','financial',false),
 ('livemode','internal',true),
 ('payment_object_id','financial',false)
) fields(field_key,category,shown) CROSS JOIN unnest(ARRAY['mission_control','donor','missionary','public','export']) surface
ON CONFLICT DO NOTHING;
NOTIFY pgrst,'reload schema';
COMMIT;
