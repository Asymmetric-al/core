-- EXPAND-EXCEPTION: Replaces tenant_guard.approve_and_post_staged_gift, tenant_guard.auto_post_staged_gift, public.money_due_work, private.posted_gifts_insert_guard and private.gift_receipt_facts_insert_guard in place, each from its definition in force (pg_get_functiondef), keeping signature, return shape, marks, owner, grants and search_path; adds functions and triggers. The final REVOKE removes only this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2671
-- LOCK-REVIEWED: issue=AL-2671 Item 7 updates only undated, unposted line-based gifts and their matching intakes. The hosted projects have no staged gifts at review. Trigger installation holds SHARE ROW EXCLUSIVE through this one-time fill and COMMIT, blocking other writers. This pre-launch exception assumes an empty or small staging table. lock_timeout is 5s.
-- AL-2671 / FR-01, part 2 of 2: an online gift is dated once, at payment, in
-- its issuer's tax time zone, and posting no longer reads the session's date.
--
-- Before this file both posting functions dated a gift
-- COALESCE(donations.gift_date, (donations.created_at AT TIME ZONE 'UTC')::date),
-- and donations.gift_date is DEFAULT CURRENT_DATE, which no writer sets: the
-- gift took the database session's calendar day when its intake row was
-- written, then became immutable on posted_gifts and gift_receipt_facts.
--
-- 1. private.staged_gift_paid_at: the provider's own time of the payment, read
--    from the stored evidence the staged gift names. For the event in
--    staged_gifts.stripe_event_id: its event_created_at (equal to the signed
--    payload's created, checked when the event was applied); for a paid
--    invoice, LEAST(event_created_at, status_transitions.paid_at), the paid
--    time tenant_guard.apply_invoice already uses. With no event (a payment
--    adopted from reconciliation), only the snapshot finance selected for
--    this gift. The resolution is inserted after the staged gift, so its
--    AFTER INSERT trigger supplies that payment time in the same transaction.
--    Nothing here reads clock or session time.
-- 2. Trigger staged_gifts_resolve_gift_date (BEFORE INSERT, and BEFORE UPDATE
--    OF the three columns), on line-based staged gifts only. On insert, which
--    is when a payment is recorded as succeeded (or a paid invoice applied),
--    it sets paid_at, then, under FOR SHARE on the legal entity row, gift_date
--    := (paid_at AT TIME ZONE tax_time_zone)::date and gift_date_time_zone :=
--    the zone used. With no zone, or no provider time, both stay NULL and the
--    gift waits; intake and payment recording are never refused for it. On
--    update, paid_at and a resolved date and zone never change, and a waiting
--    gift may be dated only from its own paid_at in its issuer's current zone.
-- 3. Trigger legal_entities_resolve_waiting_gifts (AFTER UPDATE OF
--    tax_time_zone, when the zone becomes set or changes): dates the entity's
--    waiting, unposted line-based gifts from their own paid_at, in the zone
--    just set. A gift already dated keeps its date and zone. updated_at is
--    not touched, so a reviewer's revision stays valid. It first locks the
--    waiting gifts' intake rows (public.donations, FOR NO KEY UPDATE, in id
--    order) and only then the gifts: every command that locks both takes the
--    intake row first, so the two cannot deadlock.
-- 4. tenant_guard.approve_and_post_staged_gift and
--    tenant_guard.auto_post_staged_gift copy the staged gift's gift_date and
--    gift_date_time_zone onto posted_gifts and gift_receipt_facts. An
--    undated gift is refused to staff, 23514
--    staged_gift_payment_time_unknown when it has no paid_at (no provider
--    time exists; paid_at never depends on the zone) and otherwise
--    staged_gift_issuer_tax_time_zone_missing, and automatic posting answers
--    {outcome: waiting, waiting_on: payment_time | issuer_tax_time_zone} by
--    the same rule, each at the point where the date was read, so every
--    earlier refusal keeps its precedence.
-- 5. public.money_due_work lists an undated gift no more for automatic
--    posting, so a gift waiting for its zone cannot hold the oldest places of
--    the list.
-- 6. private.posted_gifts_insert_guard: a posted gift from a staged gift
--    carries exactly that staged gift's resolved date and zone
--    (23514 posted_gift_date_unresolved). private.gift_receipt_facts_insert_guard
--    copies the posted gift's zone onto every receipt fact version, including
--    the successor and reissue writers that copy the prior fact, and refuses
--    a different one.
-- 7. After installing the triggers, fill missing payment times from item 1
--    for undated, unposted line-based gifts. If the issuer already has a
--    zone, date the gift and its intake together. Otherwise item 3 dates
--    them when staff set the zone. Never substitute the session's date.
-- 8. Trigger staged_gifts_date_intake (AFTER INSERT, and AFTER UPDATE OF
--    paid_at or gift_date), on line-based staged gifts: the statement that dates the
--    staged gift, at payment (item 2) or when its zone is set (item 3), also
--    writes that date into public.donations.gift_date of its intake row. One
--    write, at resolution: an intake row's date is otherwise never written.
-- 9. Trigger donations_seal_gift_date (BEFORE UPDATE of a line-based intake
--    row whose gift_date would change): once the intake's staged gift is
--    dated, the row's gift_date is that date and no statement changes it,
--    whoever runs it (23514 donation_gift_date_sealed); a later zone change
--    dates nothing already dated (items 2 and 3). Before its gift is dated,
--    an intake row is as editable as before. The column keeps NOT NULL and
--    its default, and no reader changes: each one that reads an intake's
--    date now reads the date its posted gift carries.
--
-- Imported gifts (tenant_guard.post_import_gift) keep the date their file
-- supplies and have no intake or staged row, and the legacy header intake is
-- still refused by both posting functions; neither is changed here, and items
-- 8 and 9 never touch either. Posted gifts are immutable and none exists on
-- the hosted databases. Item 7 leaves posted gifts and their intakes alone.
--
-- Locks: take the SHARE ROW EXCLUSIVE lock required by CREATE TRIGGER on
-- public.donations before public.staged_gifts, matching payment writers.
-- A refund can write staged_gifts before updating donations. If it holds
-- the staged lock, fail this transaction with 55P03 instead of waiting
-- for the refund while blocking its intake update.
-- Trigger creation also locks public.parked_provider_resolutions and
-- public.legal_entities through COMMIT. Check volume before release. Item 7 scans for
-- waiting gifts while these locks are held and item 8 updates only the
-- corresponding intakes whose dates differ. No posted row is updated.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first CREATE
-- FUNCTION (42723), before item 7's UPDATE. Item 7 runs in this file's one
-- transaction, so a run that stops before its COMMIT leaves every paid_at as
-- it was. This file has committed when this read-only check is true: SELECT
-- to_regprocedure('private.staged_gift_paid_at(uuid,uuid,text,text)') IS NOT
-- NULL. Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270257020000, in place of the section's own.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.staged_gift_paid_at(
  p_tenant_id UUID,
  p_donation_id UUID,
  p_stripe_event_id TEXT,
  p_payment_intent_id TEXT
)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    (
      SELECT CASE
               WHEN e.raw_payload #>> '{data,object,object}' = 'invoice'
                AND (e.raw_payload #>> '{data,object,status_transitions,paid_at}') ~ '^[0-9]{1,11}$'
               THEN LEAST(
                 e.event_created_at,
                 pg_catalog.to_timestamp((e.raw_payload #>> '{data,object,status_transitions,paid_at}')::DOUBLE PRECISION)
               )
               ELSE e.event_created_at
             END
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.stripe_event_id = p_stripe_event_id
    ),
    (
      SELECT pg_catalog.to_timestamp((c.provider_object ->> 'paid_at')::DOUBLE PRECISION)
        FROM public.parked_provider_resolutions AS r
        JOIN public.payment_event_cases AS c
          ON c.tenant_id = r.tenant_id AND c.id = r.item_id
        JOIN public.donations AS d
          ON d.tenant_id = r.tenant_id AND d.id = r.donation_id
       WHERE p_stripe_event_id IS NULL
         AND r.tenant_id = p_tenant_id
         AND r.donation_id = p_donation_id
         AND r.item_kind = 'event_case' AND r.outcome = 'adopted'
         AND r.evidence_event_id IS NULL
         AND r.payment_object_id = p_payment_intent_id
         AND r.provider_account_ref = d.provider_account_ref AND r.livemode = d.livemode
         AND c.provenance = 'reconciliation'
         AND c.event_id IS NULL
         AND c.payment_object_id = p_payment_intent_id
         AND c.provider_account_ref = d.provider_account_ref
         AND c.livemode = d.livemode
         AND pg_catalog.jsonb_typeof(c.provider_object -> 'paid_at') = 'number'
         AND (c.provider_object ->> 'paid_at') ~ '^[1-9][0-9]{0,10}$'
    )
  );
$$;

ALTER FUNCTION private.staged_gift_paid_at(UUID, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staged_gift_paid_at(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.staged_gifts_resolve_gift_date()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.intake_format IS DISTINCT FROM 'line_based' THEN
      RETURN NEW;
    END IF;

    IF NEW.stripe_event_id IS NOT NULL THEN
      NEW.paid_at := COALESCE(
        private.staged_gift_paid_at(NEW.tenant_id, NEW.donation_id, NEW.stripe_event_id, NEW.stripe_payment_intent_id),
        NEW.paid_at
      );
    END IF;
    NEW.gift_date := NULL;
    NEW.gift_date_time_zone := NULL;
  END IF;

  -- A snapshot adoption records the selected case just after staging.
  -- Use the same issuer lock and conversion when that payment time arrives.
  IF TG_OP = 'INSERT' OR (
    OLD.intake_format = 'line_based' AND OLD.paid_at IS NULL AND OLD.gift_date IS NULL
    AND NEW.paid_at IS NOT NULL AND NEW.gift_date IS NULL AND NEW.gift_date_time_zone IS NULL
  ) THEN
    IF NEW.paid_at IS NULL THEN
      RETURN NEW;
    END IF;

    SELECT le.tax_time_zone
      INTO v_zone
      FROM public.legal_entities AS le
     WHERE le.tenant_id = NEW.tenant_id
       AND le.id = NEW.legal_entity_id
       FOR SHARE;

    IF v_zone IS NOT NULL THEN
      BEGIN
        NEW.gift_date := (NEW.paid_at AT TIME ZONE v_zone)::DATE;
        NEW.gift_date_time_zone := v_zone;
      EXCEPTION
        WHEN invalid_parameter_value THEN
          NEW.gift_date := NULL;
          NEW.gift_date_time_zone := NULL;
      END;
    END IF;

    RETURN NEW;
  END IF;

  IF OLD.intake_format IS DISTINCT FROM 'line_based' THEN
    RETURN NEW;
  END IF;

  IF OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at
     OR OLD.gift_date IS NOT NULL AND (
       NEW.gift_date IS DISTINCT FROM OLD.gift_date
       OR NEW.gift_date_time_zone COLLATE "C" IS DISTINCT FROM OLD.gift_date_time_zone COLLATE "C"
     ) THEN
    RAISE EXCEPTION 'staged_gift_gift_date_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'A staged gift keeps its payment time, and its gift date and tax time zone once resolved.';
  END IF;

  IF OLD.gift_date IS NULL AND (NEW.gift_date IS NOT NULL OR NEW.gift_date_time_zone IS NOT NULL) THEN
    SELECT le.tax_time_zone
      INTO v_zone
      FROM public.legal_entities AS le
     WHERE le.tenant_id = NEW.tenant_id
       AND le.id = NEW.legal_entity_id;

    IF (
      NEW.paid_at IS NOT NULL
      AND v_zone IS NOT NULL
      AND NEW.gift_date_time_zone COLLATE "C" = v_zone COLLATE "C"
      AND NEW.gift_date = (NEW.paid_at AT TIME ZONE v_zone)::DATE
    ) IS NOT TRUE THEN
      RAISE EXCEPTION 'staged_gift_gift_date_invalid'
        USING ERRCODE = '23514',
              DETAIL = 'A gift is dated only from its own payment time, in its issuer''s tax time zone.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.staged_gifts_resolve_gift_date() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staged_gifts_resolve_gift_date()
  FROM PUBLIC, anon, authenticated, service_role;

-- Take the intake trigger's lock now. A writer that already modified an
-- intake can finish staging it before we lock the staged gift table.
LOCK TABLE public.donations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.staged_gifts IN SHARE ROW EXCLUSIVE MODE NOWAIT;

CREATE TRIGGER staged_gifts_resolve_gift_date
  BEFORE INSERT OR UPDATE OF paid_at, gift_date, gift_date_time_zone ON public.staged_gifts
  FOR EACH ROW
  EXECUTE FUNCTION private.staged_gifts_resolve_gift_date();

CREATE FUNCTION private.date_adopted_snapshot_gift()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_paid_at TIMESTAMPTZ;
BEGIN
  v_paid_at := private.staged_gift_paid_at(NEW.tenant_id, NEW.donation_id, NULL, NEW.payment_object_id);
  IF v_paid_at IS NOT NULL THEN
    UPDATE public.staged_gifts AS s
       SET paid_at = v_paid_at
     WHERE s.tenant_id = NEW.tenant_id AND s.donation_id = NEW.donation_id
       AND s.stripe_payment_intent_id = NEW.payment_object_id AND s.stripe_event_id IS NULL
       AND s.intake_format = 'line_based' AND s.status <> 'posted'
       AND s.paid_at IS NULL AND s.gift_date IS NULL;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.date_adopted_snapshot_gift() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.date_adopted_snapshot_gift()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER date_adopted_snapshot_gift
  AFTER INSERT ON public.parked_provider_resolutions
  FOR EACH ROW
  WHEN (NEW.item_kind = 'event_case' AND NEW.outcome = 'adopted' AND NEW.evidence_event_id IS NULL)
  EXECUTE FUNCTION private.date_adopted_snapshot_gift();

CREATE FUNCTION private.legal_entities_resolve_waiting_gifts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1
     FROM public.donations AS d
    WHERE d.tenant_id = NEW.tenant_id
      AND d.id IN (
        SELECT s.donation_id
          FROM public.staged_gifts AS s
         WHERE s.tenant_id = NEW.tenant_id
           AND s.legal_entity_id = NEW.id
           AND s.intake_format = 'line_based'
           AND s.gift_date IS NULL
           AND s.status <> 'posted'
      )
    ORDER BY d.id
      FOR NO KEY UPDATE OF d;

  UPDATE public.staged_gifts AS g
     SET paid_at = w.paid_at,
         gift_date = (w.paid_at AT TIME ZONE NEW.tax_time_zone)::DATE,
         gift_date_time_zone = NEW.tax_time_zone
    FROM (
      SELECT s.id,
             COALESCE(
               s.paid_at,
               private.staged_gift_paid_at(s.tenant_id, s.donation_id, s.stripe_event_id, s.stripe_payment_intent_id)
             ) AS paid_at
        FROM public.staged_gifts AS s
       WHERE s.tenant_id = NEW.tenant_id
         AND s.legal_entity_id = NEW.id
         AND s.intake_format = 'line_based'
         AND s.gift_date IS NULL
         AND s.status <> 'posted'
         AND NOT EXISTS (
           SELECT 1
             FROM public.posted_gifts AS p
            WHERE p.tenant_id = s.tenant_id
              AND p.staged_gift_id = s.id
         )
    ) AS w
   WHERE g.tenant_id = NEW.tenant_id
     AND g.id = w.id
     AND g.gift_date IS NULL
     AND w.paid_at IS NOT NULL;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.legal_entities_resolve_waiting_gifts() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.legal_entities_resolve_waiting_gifts()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER legal_entities_resolve_waiting_gifts
  AFTER UPDATE OF tax_time_zone ON public.legal_entities
  FOR EACH ROW
  WHEN (NEW.tax_time_zone IS NOT NULL AND NEW.tax_time_zone IS DISTINCT FROM OLD.tax_time_zone)
  EXECUTE FUNCTION private.legal_entities_resolve_waiting_gifts();

CREATE FUNCTION private.staged_gifts_date_intake()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.gift_date IS NOT NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.donations AS d
     SET gift_date = NEW.gift_date
   WHERE d.tenant_id = NEW.tenant_id
     AND d.id = NEW.donation_id
     AND d.intake_format = 'line_based'
     AND d.gift_date IS DISTINCT FROM NEW.gift_date;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.staged_gifts_date_intake() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staged_gifts_date_intake()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER staged_gifts_date_intake
  AFTER INSERT OR UPDATE OF paid_at, gift_date ON public.staged_gifts
  FOR EACH ROW
  WHEN (NEW.intake_format = 'line_based' AND NEW.gift_date IS NOT NULL)
  EXECUTE FUNCTION private.staged_gifts_date_intake();

CREATE FUNCTION private.donations_seal_gift_date()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_resolved DATE;
BEGIN
  SELECT s.gift_date
    INTO v_resolved
    FROM public.staged_gifts AS s
   WHERE s.tenant_id = OLD.tenant_id
     AND s.donation_id = OLD.id
     AND s.gift_date IS NOT NULL;

  IF v_resolved IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.gift_date = v_resolved AND OLD.gift_date IS DISTINCT FROM v_resolved THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'donation_gift_date_sealed'
    USING ERRCODE = '23514',
          DETAIL = 'A line-based gift''s date is the date resolved for it at payment and never changes.';
END;
$$;

ALTER FUNCTION private.donations_seal_gift_date() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donations_seal_gift_date()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER donations_seal_gift_date
  BEFORE UPDATE ON public.donations
  FOR EACH ROW
  WHEN (OLD.intake_format = 'line_based' AND NEW.gift_date IS DISTINCT FROM OLD.gift_date)
  EXECUTE FUNCTION private.donations_seal_gift_date();

WITH waiting AS MATERIALIZED (
  SELECT s.id, s.tenant_id, le.tax_time_zone,
         COALESCE(
           s.paid_at,
           private.staged_gift_paid_at(s.tenant_id, s.donation_id, s.stripe_event_id, s.stripe_payment_intent_id)
         ) AS paid_at
    FROM public.staged_gifts AS s
    LEFT JOIN public.legal_entities AS le
      ON le.tenant_id = s.tenant_id AND le.id = s.legal_entity_id
   WHERE s.intake_format = 'line_based'
     AND s.gift_date IS NULL
     AND s.status <> 'posted'
     AND NOT EXISTS (
       SELECT 1
         FROM public.posted_gifts AS p
        WHERE p.tenant_id = s.tenant_id
          AND p.staged_gift_id = s.id
     )
)
UPDATE public.staged_gifts AS g
   SET paid_at = w.paid_at,
       gift_date = (w.paid_at AT TIME ZONE w.tax_time_zone)::DATE,
       gift_date_time_zone = w.tax_time_zone
  FROM waiting AS w
 WHERE g.tenant_id = w.tenant_id AND g.id = w.id
   AND w.paid_at IS NOT NULL
   AND (g.paid_at IS NULL OR w.tax_time_zone IS NOT NULL);

CREATE OR REPLACE FUNCTION private.posted_gifts_insert_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

    IF NOT EXISTS (
      SELECT 1
        FROM public.staged_gifts AS g
       WHERE g.tenant_id = NEW.tenant_id
         AND g.id = NEW.staged_gift_id
         AND g.gift_date IS NOT NULL
         AND g.gift_date_time_zone IS NOT NULL
         AND g.gift_date = NEW.gift_date
         AND g.gift_date_time_zone COLLATE "C" = NEW.gift_date_time_zone COLLATE "C"
    ) THEN
      RAISE EXCEPTION 'posted_gift_date_unresolved'
        USING ERRCODE = '23514',
              DETAIL = 'A posted online gift carries the gift date and tax time zone its staged gift resolved at payment.';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$

;

CREATE OR REPLACE FUNCTION private.gift_receipt_facts_insert_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_zone TEXT;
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

  SELECT g.gift_date_time_zone
    INTO v_zone
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = NEW.tenant_id
     AND g.id = NEW.posted_gift_id;

  IF NEW.gift_date_time_zone IS NULL THEN
    NEW.gift_date_time_zone := v_zone;
  ELSIF v_zone IS NULL OR NEW.gift_date_time_zone COLLATE "C" <> v_zone COLLATE "C" THEN
    RAISE EXCEPTION 'receipt_fact_gift_date_time_zone_mismatch'
      USING ERRCODE = '23514',
            DETAIL = 'Receipt facts carry their posted gift''s gift date time zone.';
  END IF;

  RETURN NEW;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.money_due_work(p_limit integer)
 RETURNS TABLE(kind text, id uuid, tenant_id uuid, detail text)
 LANGUAGE sql
 SET search_path TO ''
BEGIN ATOMIC
( SELECT 'dispute_event'::text AS text,
     e.id,
     e.tenant_id,
     e.event_type
    FROM public.stripe_connect_events e
   WHERE (has_function_privilege('service_role'::name, 'public.claim_deferred_dispute(uuid)'::text, 'EXECUTE'::text) AND (e.processing_status = 'deferred'::text) AND (e.event_type ~~ 'charge.dispute.%'::text) AND ((COALESCE((e.processing_outcome ->> 'outcome'::text), ''::text) <> ALL (ARRAY['needs_review'::text, 'awaiting_stage'::text])) OR (((e.processing_outcome ->> 'awaiting_stage'::text) = 'true'::text) AND (NOT (e.processing_outcome ? 'recovery_attempt'::text)) AND (EXISTS ( SELECT 1
            FROM (public.donations anchor
              JOIN public.staged_gifts stage ON (((stage.tenant_id = anchor.tenant_id) AND (stage.donation_id = anchor.id))))
           WHERE ((anchor.tenant_id = e.tenant_id) AND (anchor.provider_account_ref = e.provider_account_id) AND (anchor.livemode = e.livemode) AND (anchor.stripe_payment_intent_id = (e.raw_payload #>> '{data,object,payment_intent}'::text[]))))))) AND ((NOT COALESCE((e.processing_outcome ? 'dispute_attempt'::text), false)) OR (e.next_attempt_at <= clock_timestamp())))
   ORDER BY e.next_attempt_at NULLS FIRST, e.received_at, e.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT 'refund_event'::text AS text,
     e.id,
     e.tenant_id,
     e.event_type
    FROM public.stripe_connect_events e
   WHERE ((e.processing_status = 'deferred'::text) AND ((e.event_type ~~ 'refund.%'::text) OR (e.event_type ~~ 'charge.refund%'::text)) AND has_function_privilege('service_role'::name, 'public.claim_deferred_refund(uuid)'::text, 'EXECUTE'::text) AND ((COALESCE((e.processing_outcome ->> 'outcome'::text), ''::text) <> ALL (ARRAY['needs_review'::text, 'awaiting_stage'::text])) OR (((e.processing_outcome ->> 'awaiting_stage'::text) = 'true'::text) AND (NOT (e.processing_outcome ? 'recovery_attempt'::text)) AND (EXISTS ( SELECT 1
            FROM (public.donations anchor
              JOIN public.staged_gifts stage ON (((stage.tenant_id = anchor.tenant_id) AND (stage.donation_id = anchor.id))))
           WHERE ((anchor.tenant_id = e.tenant_id) AND (anchor.provider_account_ref = e.provider_account_id) AND (anchor.livemode = e.livemode) AND (anchor.stripe_payment_intent_id = (e.raw_payload #>> '{data,object,payment_intent}'::text[]))))))) AND ((NOT COALESCE((e.processing_outcome ? 'refund_attempt'::text), false)) OR (e.next_attempt_at <= clock_timestamp())))
   ORDER BY e.next_attempt_at NULLS FIRST, e.received_at, e.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT
         CASE
             WHEN (o.request_kind = 'refund'::text) THEN 'refund_operation'::text
             ELSE 'operation'::text
         END AS "case",
     o.id,
     o.tenant_id,
     o.request_kind
    FROM public.donation_saga_outbox o
   WHERE ((o.kind = 'provider_request'::text) AND (((o.status = 'queued'::text) AND (o.next_attempt_at <= (clock_timestamp() - '00:02:00'::interval))) OR ((o.status = 'retry_wait'::text) AND (o.next_attempt_at <= clock_timestamp())) OR ((o.status = 'sending'::text) AND (o.lease_expires_at < clock_timestamp()))) AND ((o.attempt_count >= o.max_attempts) OR ((o.first_sent_at IS NOT NULL) AND (o.send_deadline <= (clock_timestamp() + '00:15:00'::interval))) OR (((o.request_kind <> 'create_payment'::text) OR (EXISTS ( SELECT 1
            FROM public.tenants t
           WHERE ((t.id = o.tenant_id) AND (t.status = 'active'::text))))) AND (EXISTS ( SELECT 1
            FROM (public.donations d
              JOIN public.payment_account_bindings b ON (((b.tenant_id = d.tenant_id) AND (b.id = d.payment_account_binding_id))))
           WHERE ((d.tenant_id = o.tenant_id) AND (d.id = o.donation_id) AND ((b.status = 'active'::text) OR ((o.request_kind = 'refund'::text) AND (b.status = 'restricted'::text)))))))))
   ORDER BY o.next_attempt_at, o.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT 'refund_operation'::text AS text,
     o.id,
     o.tenant_id,
     o.request_kind
    FROM (((public.donation_saga_outbox o
      JOIN private.posted_refund_reservations r ON (((r.tenant_id = o.tenant_id) AND (r.operation_id = o.id))))
      JOIN public.donations d ON (((d.tenant_id = o.tenant_id) AND (d.id = o.donation_id))))
      JOIN public.payment_account_bindings b ON (((b.tenant_id = d.tenant_id) AND (b.id = d.payment_account_binding_id) AND (b.status = 'active'::text) AND (b.provider_account_ref = o.provider_account_ref) AND (b.livemode = o.livemode))))
   WHERE ((o.kind = 'provider_request'::text) AND (o.status = 'parked'::text) AND (o.request_kind = 'refund'::text) AND o.outcome_unknown AND (NOT o.livemode) AND (o.send_deadline <= statement_timestamp()) AND (r.read_failures < 8) AND ((r.read_after IS NULL) OR (r.read_after <= statement_timestamp())))
   ORDER BY COALESCE(r.read_after, o.send_deadline), o.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT 'unpaid'::text AS text,
     d.id,
     d.tenant_id,
     NULL::text AS text
    FROM public.donations d
   WHERE ((d.intake_format = 'line_based'::text) AND (d.status = ANY (ARRAY['pending'::text, 'failed'::text])) AND (d.created_at <= (clock_timestamp() - '7 days'::interval)))
   ORDER BY d.created_at, d.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT
         CASE
             WHEN (e.event_type ~~ 'v2.core.account%'::text) THEN 'account_event'::text
             ELSE 'payment_event'::text
         END AS "case",
     e.id,
     e.tenant_id,
         CASE
             WHEN (e.event_type ~~ 'v2.core.account%'::text) THEN ((e.event_type || '|'::text) || e.provider_account_id)
             ELSE e.event_type
         END AS event_type
    FROM public.stripe_connect_events e
   WHERE ((e.tenant_id IS NOT NULL) AND (NOT ((NOT e.livemode) AND (e.event_type = ANY (public.recurring_event_types())))) AND (((e.processing_status = 'received'::text) AND (e.received_at <= (clock_timestamp() - '00:02:00'::interval))) OR ((e.processing_status = 'failed'::text) AND (e.next_attempt_at <= clock_timestamp())) OR ((e.processing_status = 'processing'::text) AND (e.lease_expires_at < clock_timestamp()))))
   ORDER BY e.received_at, e.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT 'auto_post'::text AS text,
     g.id,
     g.tenant_id,
     NULL::text AS text
    FROM ((public.staged_gifts g
      JOIN public.contribution_approval_policies cp ON (((cp.tenant_id = g.tenant_id) AND cp.auto_posting_enabled)))
      JOIN public.donations d ON (((d.tenant_id = g.tenant_id) AND (d.id = g.donation_id))))
   WHERE ((NOT (EXISTS ( SELECT 1
            FROM public.gift_disputes c
           WHERE ((c.tenant_id = g.tenant_id) AND (c.donation_id = g.donation_id) AND (c.status = 'open'::text))))) AND (g.intake_format = 'line_based'::text) AND (g.status <> ALL (ARRAY['posted'::text, 'refunded'::text, 'voided'::text, 'failed'::text])) AND (g.donor_id IS NOT NULL) AND (g.gift_date IS NOT NULL) AND (d.status = 'completed'::text) AND ((COALESCE(d.refund_amount, (0)::bigint) = 0) OR private.preposted_refund_matches(d.tenant_id, d.id)) AND (EXISTS ( SELECT 1
            FROM public.tenants t
           WHERE ((t.id = g.tenant_id) AND (t.status = 'active'::text)))) AND (NOT (EXISTS ( SELECT 1
            FROM public.posted_gifts p
           WHERE ((p.tenant_id = g.tenant_id) AND ((p.staged_gift_id = g.id) OR (p.donation_id = g.donation_id)))))) AND (NOT (EXISTS ( SELECT 1
            FROM public.staged_gift_holds h
           WHERE ((h.tenant_id = g.tenant_id) AND (h.staged_gift_id = g.id))))) AND (NOT (EXISTS ( SELECT 1
            FROM public.contribution_refund_attempts r
           WHERE ((r.tenant_id = g.tenant_id) AND (r.donation_id = g.donation_id) AND ((r.state = 'claimed'::text) OR ((r.state = 'finalized'::text) AND (COALESCE((r.provider_outcome ->> 'status'::text), ''::text) <> ALL (ARRAY['failed'::text, 'canceled'::text])) AND (NOT ((COALESCE((r.provider_outcome ->> 'status'::text), ''::text) = ANY (ARRAY['local_update_failed'::text, 'succeeded'::text])) AND private.preposted_attempt_matches(r.tenant_id, r.donation_id, r.provider_reference_id, r.requested_amount))))))))) AND (NOT ((d.stripe_payment_intent_id IS NOT NULL) AND (EXISTS ( SELECT 1
            FROM public.stripe_connect_events e
           WHERE ((e.tenant_id = g.tenant_id) AND (e.processing_status <> ALL (ARRAY['processed'::text, 'ignored'::text])) AND (e.provider_account_id = d.provider_account_ref) AND (e.livemode = d.livemode) AND ((e.event_type ~~ 'charge.refund%'::text) OR (e.event_type ~~ 'refund.%'::text) OR (e.event_type ~~ 'charge.dispute.%'::text)) AND ((((e.raw_payload -> 'data'::text) -> 'object'::text) ->> 'payment_intent'::text) = d.stripe_payment_intent_id)))))) AND (NOT (EXISTS ( SELECT 1
            FROM (public.mission_control_task_links l
              JOIN public.mission_control_tasks mt ON (((mt.id = l.task_id) AND (mt.tenant_id = l.tenant_id))))
           WHERE ((l.tenant_id = g.tenant_id) AND (l.record_type = 'donation'::text) AND (l.record_id = (g.donation_id)::text) AND (mt.issue_type = 'payment_event_deferred'::text) AND (mt.status <> ALL (ARRAY['resolved'::text, 'closed'::text, 'completed'::text])))))) AND ((g.amount)::numeric = ( SELECT sum(a.amount) AS sum
            FROM public.staged_gift_allocations a
           WHERE ((a.tenant_id = g.tenant_id) AND (a.staged_gift_id = g.id)))))
   ORDER BY g.created_at, g.id
  LIMIT money_due_work.p_limit)
 UNION ALL
 ( SELECT w.kind,
     w.id,
     w.tenant_id,
     w.detail
    FROM (( SELECT 'account'::text AS kind,
             a.id,
             a.tenant_id,
             a.provider_account_id AS detail,
             a.reconciled_at AS sort_at
            FROM (public.payment_provider_accounts a
              JOIN public.payment_account_bindings b ON (((b.tenant_id = a.tenant_id) AND (b.legal_entity_id = a.legal_entity_id) AND (b.provider_account_ref = a.provider_account_id) AND (b.livemode = a.livemode))))
           WHERE ((NOT a.livemode) AND (b.status = ANY (ARRAY['pending'::text, 'active'::text, 'restricted'::text])))
           ORDER BY a.reconciled_at NULLS FIRST, b.id
          LIMIT money_due_work.p_limit)
         UNION ALL
         ( SELECT 'ended_account'::text AS kind,
             b.id,
             a.tenant_id,
             NULL::text AS detail,
             s.checked_at AS sort_at
            FROM ((public.payment_provider_accounts a
              JOIN public.payment_account_bindings b ON (((b.tenant_id = a.tenant_id) AND (b.legal_entity_id = a.legal_entity_id) AND (b.provider_account_ref = a.provider_account_id) AND (b.livemode = a.livemode))))
              LEFT JOIN private.ended_payment_cursors s ON (((s.tenant_id = b.tenant_id) AND (s.binding_id = b.id))))
           WHERE ((NOT a.livemode) AND (b.status = 'disconnected'::text) AND (NOT COALESCE(s.finished, false)) AND has_function_privilege('service_role'::name, 'public.ended_payment_comparison(uuid,jsonb)'::text, 'EXECUTE'::text) AND (((NOT COALESCE(s.access_lost, false)) AND ((s.lease_until IS NULL) OR (s.lease_until <= clock_timestamp()))) OR (b.disconnected_at IS NULL) OR ((b.disconnected_at + make_interval(days => ( SELECT p.tail_days
                    FROM private.ended_payment_policy p
                   WHERE p.singleton))) <= clock_timestamp())))
           ORDER BY s.checked_at NULLS FIRST, b.id
          LIMIT money_due_work.p_limit)) w
   ORDER BY w.sort_at NULLS FIRST, w.id);
END

;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.approve_and_post_staged_gift(p_tenant_id uuid, p_staged_gift_id uuid, p_expected_updated_at timestamp with time zone, p_idempotency_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_reason TEXT;
  v_key TEXT;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_log RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_line_count BIGINT;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_net_by_line JSONB;
  v_net_total BIGINT;
  v_net_line_count BIGINT;
  v_snapshot_total BIGINT;
  v_snapshot_count BIGINT;
  v_snapshot_matched BOOLEAN;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
  v_workers UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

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

  v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_approve_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_expected_updated_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'staged_gift_approve_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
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

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT d.id,
         d.status,
         d.amount,
         d.currency,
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
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT g.id,
         g.donation_id,
         g.donor_id,
         g.legal_entity_id,
         g.amount,
         g.currency,
         g.status,
         g.updated_at,
         g.paid_at,
         g.gift_date,
         g.gift_date_time_zone
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT l.id, l.action, l.actor_user_id, l.resource_id, l.command_payload, l.result_summary
    INTO v_log
    FROM public.crm_command_logs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.idempotency_key = v_key;

  IF FOUND THEN
    IF v_log.action IS DISTINCT FROM 'contributions.staged_gift.approve_and_post'
       OR v_log.actor_user_id IS DISTINCT FROM v_ctx.actor_id
       OR v_log.resource_id IS DISTINCT FROM p_staged_gift_id::TEXT
       OR v_log.command_payload IS DISTINCT FROM pg_catalog.jsonb_build_object('sha256', v_digest) THEN
      RAISE EXCEPTION 'approve_idempotency_key_conflict'
        USING ERRCODE = '23505';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id,
      'posted_gift_id', (v_log.result_summary ->> 'posted_gift_id')::UUID,
      'receipt_eligibility', v_log.result_summary ->> 'receipt_eligibility',
      'receipt_fact_id', NULLIF(v_log.result_summary ->> 'receipt_fact_id', '')::UUID,
      'receipt_number', NULLIF(v_log.result_summary ->> 'receipt_number', '')::BIGINT,
      'duplicate', true
    );
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status IN ('refunded', 'voided', 'failed')
     OR v_donation.status = 'refunded'
     OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT (
       v_donation.refund_amount<v_gift.amount AND v_donation.refund_amount=(
         SELECT COALESCE(sum(f.amount),0) FROM private.gift_refunds f WHERE f.tenant_id=v_ctx.tenant_id
          AND f.donation_id=v_donation.id AND f.state='confirmed' AND NOT f.posted))) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF v_donation.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'staged_gift_unpaid'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  IF v_gift.donor_id IS NULL THEN
    RAISE EXCEPTION 'staged_gift_donor_required'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.staged_gift_holds AS h
     WHERE h.tenant_id = v_ctx.tenant_id
       AND h.staged_gift_id = p_staged_gift_id
       AND h.resolved_at IS NULL
  ) THEN
    RAISE EXCEPTION 'staged_gift_held'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND (
         r.state = 'claimed'
         OR (
           r.state = 'finalized'
           AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
         )
       )
  ) THEN
    RAISE EXCEPTION 'staged_gift_refund_reserved'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND r.state = 'finalized'
       AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
       AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=r.tenant_id
         AND f.donation_id=r.donation_id AND f.account=v_donation.provider_account_ref AND f.livemode=v_donation.livemode
         AND f.refund_id=r.provider_reference_id AND f.amount=r.requested_amount AND f.state='confirmed'
         AND f.currency=v_gift.currency AND NOT f.posted AND r.provider_outcome->>'status' IN ('succeeded','local_update_failed'))
  ) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF (
    v_donation.stripe_payment_intent_id IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.processing_status NOT IN ('processed', 'ignored')
         AND e.provider_account_id = v_donation.provider_account_ref
         AND e.livemode = v_donation.livemode
         AND (
           e.event_type LIKE 'charge.refund%'
           OR e.event_type LIKE 'refund.%'
           OR e.event_type LIKE 'charge.dispute.%'
         )
         AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = v_donation.stripe_payment_intent_id
    )
  ) OR EXISTS (
    SELECT 1
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t
        ON t.id = l.task_id
       AND t.tenant_id = v_ctx.tenant_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = v_donation.id::TEXT
       AND t.issue_type = 'payment_event_deferred'
       AND t.status NOT IN ('resolved', 'closed', 'completed')
  ) THEN
    RAISE EXCEPTION 'staged_gift_deferred_event'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*),
         COALESCE(pg_catalog.sum(a.amount), 0),
         COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
    INTO v_line_count, v_line_total, v_fee_total
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id;

  IF v_line_count < 1 OR v_line_total <> v_gift.amount THEN
    RAISE EXCEPTION 'staged_gift_allocations_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
    INTO v_workers
    FROM (
      SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.staged_gift_id = p_staged_gift_id
    ) AS w
   WHERE w.missionary_id IS NOT NULL;

  PERFORM 1
     FROM public.parties AS p
    WHERE p.tenant_id = v_ctx.tenant_id
      AND p.id IN (
        SELECT m.party_id
          FROM public.missionaries AS m
         WHERE m.tenant_id = v_ctx.tenant_id
           AND m.id = ANY (v_workers)
      )
    ORDER BY p.id
      FOR SHARE OF p;

  SELECT le.legal_name, le.country_code, le.tax_id
    INTO v_entity
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = v_gift.legal_entity_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT dn.name, dn.address
    INTO v_donor
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = v_gift.donor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_entity.country_code IS DISTINCT FROM 'US' THEN
    v_eligibility := 'issuer_not_supported';
    v_ineligibility := 'issuer_not_supported';
  ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
    v_eligibility := 'issuer_tax_id_missing';
    v_ineligibility := 'issuer_tax_id_missing';
  ELSIF v_donor.name IS NULL OR pg_catalog.btrim(v_donor.name) = '' THEN
    v_eligibility := 'donor_legal_name_missing';
    v_ineligibility := 'donor_legal_name_missing';
  ELSE
    v_eligibility := 'eligible';
    v_ineligibility := NULL;
  END IF;

  IF v_gift.gift_date IS NULL OR v_gift.gift_date_time_zone IS NULL THEN
    IF v_gift.paid_at IS NULL THEN
      RAISE EXCEPTION 'staged_gift_payment_time_unknown'
        USING ERRCODE = '23514',
              DETAIL = 'No stored provider record gives the time of this payment, so its gift date is not resolved.';
    END IF;
    RAISE EXCEPTION 'staged_gift_issuer_tax_time_zone_missing'
      USING ERRCODE = '23514',
            DETAIL = 'The gift''s legal entity has no usable tax time zone, so its gift date is not resolved yet.';
  END IF;

  v_gift_date := v_gift.gift_date;
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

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
    gift_date_time_zone,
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
    v_ctx.tenant_id,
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
    v_gift.gift_date_time_zone,
    v_donation.site_id,
    v_donation.entry_surface,
    v_donation.source_code_id,
    false,
    NULL,
    v_eligibility,
    v_ineligibility,
    'human',
    v_ctx.actor_id,
    v_ctx.assignment_id,
    NULL,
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
  SELECT v_ctx.tenant_id,
         v_posted_gift_id,
         v_gift.legal_entity_id,
         v_gift.currency,
         a.line_number,
         a.fund_id,
         a.missionary_id,
         a.is_fee_cover,
         a.amount
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id
   ORDER BY a.line_number;

  SELECT pg_catalog.jsonb_object_agg(f.line_number::TEXT, f.net_amount_cents),
         COALESCE(pg_catalog.sum(f.net_amount_cents), 0),
         pg_catalog.count(*)
    INTO v_net_by_line, v_net_total, v_net_line_count
    FROM private.finalize_preposted_gift_effects(v_ctx.tenant_id, v_posted_gift_id) AS f;

  IF v_net_line_count < 1 OR v_net_total IS NULL OR v_net_total <= 0 THEN
    RAISE EXCEPTION 'Pre-posted reversals exhaust gift balance.'
      USING ERRCODE = '23514';
  END IF;

  v_receipt_fact_id := NULL;
  v_receipt_number := NULL;

  IF v_eligibility = 'eligible' THEN
    SELECT pg_catalog.jsonb_agg(
             x.item || pg_catalog.jsonb_build_object(
               'amount_cents',
               (v_net_by_line ->> (x.item ->> 'line_number'))::BIGINT
             )
             ORDER BY x.n
           ),
           pg_catalog.sum((v_net_by_line ->> (x.item ->> 'line_number'))::BIGINT),
           pg_catalog.count(*),
           pg_catalog.bool_and(v_net_by_line ? (x.item ->> 'line_number'))
      INTO v_lines_snapshot, v_snapshot_total, v_snapshot_count, v_snapshot_matched
      FROM pg_catalog.jsonb_array_elements(
             private.receipt_fact_lines(v_ctx.tenant_id, p_staged_gift_id)
           ) WITH ORDINALITY AS x(item, n);

    IF v_lines_snapshot IS NULL
       OR v_snapshot_matched IS NOT TRUE
       OR v_snapshot_count IS DISTINCT FROM v_net_line_count
       OR v_snapshot_total IS DISTINCT FROM v_net_total
       OR v_snapshot_total <= 0 THEN
      RAISE EXCEPTION 'Unbalanced initial receipt snapshot.'
        USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.legal_entity_receipt_sequences (
      tenant_id,
      legal_entity_id,
      next_number,
      updated_at
    )
    VALUES (
      v_ctx.tenant_id,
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
      gift_date_time_zone,
      total_amount_cents,
      tax_deductible_amount_cents,
      lines_snapshot,
      issued_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_posted_gift_id,
      v_gift.legal_entity_id,
      v_gift.donor_id,
      v_receipt_number,
      1,
      'initial',
      pg_catalog.btrim(v_donor.name),
      v_donor.address,
      v_entity.legal_name,
      v_entity.country_code,
      v_entity.tax_id,
      v_gift.currency,
      v_gift_date,
      v_gift.gift_date_time_zone,
      v_net_total,
      v_net_total,
      v_lines_snapshot,
      v_now
    )
    RETURNING id INTO v_receipt_fact_id;
  END IF;

  UPDATE public.staged_gifts AS g
     SET status = 'posted',
         posted_at = v_now,
         posted_by_profile_id = v_profile_id,
         reviewed_at = COALESCE(g.reviewed_at, v_now),
         reviewed_by_profile_id = COALESCE(g.reviewed_by_profile_id, v_profile_id),
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    idempotency_key,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.staged_gift.approve_and_post',
    'staged_gift',
    p_staged_gift_id::TEXT,
    v_key,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'posted_gift_id', v_posted_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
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
    'staged_gift_posted',
    'posted_gift',
    v_posted_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'staged_gift_id', p_staged_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'posted_gift_id', v_posted_gift_id,
    'receipt_eligibility', v_eligibility,
    'receipt_fact_id', v_receipt_fact_id,
    'receipt_number', v_receipt_number,
    'duplicate', false
  );
END;
$function$

;

CREATE OR REPLACE FUNCTION tenant_guard.auto_post_staged_gift(p_tenant_id uuid, p_staged_gift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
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
  v_net_by_line JSONB;
  v_net_total BIGINT;
  v_net_line_count BIGINT;
  v_snapshot_total BIGINT;
  v_snapshot_count BIGINT;
  v_snapshot_matched BOOLEAN;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
  v_seen INTEGER;
  v_failed_sqlstate TEXT;
  v_failed_message TEXT;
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
           g.status,
           g.paid_at,
           g.gift_date,
           g.gift_date_time_zone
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

    IF v_gift.gift_date IS NULL OR v_gift.gift_date_time_zone IS NULL THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', CASE WHEN v_gift.paid_at IS NULL
                           THEN 'payment_time'
                           ELSE 'issuer_tax_time_zone'
                      END,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    v_gift_date := v_gift.gift_date;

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
      gift_date_time_zone,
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
      v_gift.gift_date_time_zone,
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

    SELECT pg_catalog.jsonb_object_agg(f.line_number::TEXT, f.net_amount_cents),
           COALESCE(pg_catalog.sum(f.net_amount_cents), 0),
           pg_catalog.count(*)
      INTO v_net_by_line, v_net_total, v_net_line_count
      FROM private.finalize_preposted_gift_effects(p_tenant_id, v_posted_gift_id) AS f;

    IF v_net_line_count < 1 OR v_net_total IS NULL OR v_net_total <= 0 THEN
      RAISE EXCEPTION 'Pre-posted reversals exhaust gift balance.'
        USING ERRCODE = '23514';
    END IF;

    v_receipt_fact_id := NULL;
    v_receipt_number := NULL;

    IF v_eligibility = 'eligible' THEN
      SELECT pg_catalog.jsonb_agg(
               x.item || pg_catalog.jsonb_build_object(
                 'amount_cents',
                 (v_net_by_line ->> (x.item ->> 'line_number'))::BIGINT
               )
               ORDER BY x.n
             ),
             pg_catalog.sum((v_net_by_line ->> (x.item ->> 'line_number'))::BIGINT),
             pg_catalog.count(*),
             pg_catalog.bool_and(v_net_by_line ? (x.item ->> 'line_number'))
        INTO v_lines_snapshot, v_snapshot_total, v_snapshot_count, v_snapshot_matched
        FROM pg_catalog.jsonb_array_elements(
               private.receipt_fact_lines(p_tenant_id, p_staged_gift_id)
             ) WITH ORDINALITY AS x(item, n);

      IF v_lines_snapshot IS NULL
         OR v_snapshot_matched IS NOT TRUE
         OR v_snapshot_count IS DISTINCT FROM v_net_line_count
         OR v_snapshot_total IS DISTINCT FROM v_net_total
         OR v_snapshot_total <= 0 THEN
        RAISE EXCEPTION 'Unbalanced initial receipt snapshot.'
          USING ERRCODE = '23514';
      END IF;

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
        gift_date_time_zone,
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
        v_gift.gift_date_time_zone,
        v_net_total,
        v_net_total,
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
      GET STACKED DIAGNOSTICS
        v_failed_sqlstate = RETURNED_SQLSTATE,
        v_failed_message = MESSAGE_TEXT;
  END;

  IF v_failed_sqlstate = '23514' THEN
    IF v_failed_message IN (
      'Pre-posted reversals exhaust gift balance.',
      'staged_gift_refunded_or_closed',
      'Unmatched pre-posted refund amount.'
    ) THEN
      PERFORM private.settle_returned_staged_gift(p_tenant_id, v_donation_id, 'auto_post');
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_refunded_or_closed',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    ELSIF v_failed_message = 'staged_gift_refund_reserved' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'refund_reserved',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    ELSIF v_failed_message = 'Posting waits for the open dispute.' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'dispute_reserved',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    ELSIF v_failed_message = 'staged_gift_deferred_event' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'deferred_event',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;
  END IF;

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
$function$

;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
