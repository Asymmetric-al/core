-- Rollback of 20270357366807_al3702_late_refund_excess.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. It refuses
-- once a lost dispute has taken money that came back later: the functions before it know one
-- loss for each dispute, and would give back too little when it is won. From functions the
-- migration changed in named places it takes only what it put there, and stops when it
-- doesn't find it.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.gift_dispute_steps IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.database_identity()') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366840 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT 1 FROM private.gift_dispute_steps AS s WHERE s.kind = 'lost_more') THEN
    RAISE EXCEPTION 'a lost dispute took money that came back later; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE OR REPLACE VIEW private.posted_gift_revision_state AS
 SELECT g.tenant_id, g.id AS posted_gift_id, last_change.id AS successor_id, facts.id AS current_facts_id,
        (COALESCE(last_change.staff_changes,0) + ledger.financial_changes + COALESCE(facts.label_changes,0))::integer AS revision,
        COALESCE(visibility.is_anonymous,g.is_anonymous) AS is_anonymous,
        COALESCE(last_change.action='imported_void',false) OR COALESCE(g.amount+ledger.delta<=0,false) AS is_void
   FROM public.posted_gifts g
   CROSS JOIN LATERAL (
     SELECT sum(e.amount_delta_cents) AS delta,
            count(DISTINCT (e.entry_kind,split_part(e.source_key,'/',1))) FILTER (
              WHERE e.entry_kind IN ('refund_reversal','refund_reinstatement','dispute_reversal','dispute_reinstatement')
            ) AS financial_changes
       FROM public.posted_gift_entries e WHERE e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
   ) ledger
   LEFT JOIN LATERAL (SELECT s.id,s.action,count(*) OVER () AS staff_changes FROM public.posted_gift_successors s
     WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id ORDER BY s.revision DESC LIMIT 1) last_change ON true
   LEFT JOIN LATERAL (SELECT s.is_anonymous FROM public.posted_gift_successors s
     WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id AND s.action='anonymity_correction'
     ORDER BY s.revision DESC LIMIT 1) visibility ON true
   LEFT JOIN LATERAL (SELECT f.id,count(*) FILTER (WHERE f.fact_reason='worker_restricted') OVER () AS label_changes FROM public.gift_receipt_facts f
     WHERE f.tenant_id=g.tenant_id AND f.posted_gift_id=g.id ORDER BY f.facts_version DESC LIMIT 1) facts ON true;

DROP TRIGGER take_lost_excess_request ON private.posted_refund_reservations;
DROP TRIGGER take_lost_excess_attempt ON public.contribution_refund_attempts;
DROP TRIGGER take_lost_excess_claim ON public.contribution_refund_attempts;

CREATE OR REPLACE TRIGGER deferred_payment_attention_dispute
AFTER INSERT OR UPDATE OF status, last_event_id ON public.gift_disputes
FOR EACH ROW EXECUTE FUNCTION private.deferred_payment_attention_changed();

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts
      FROM (VALUES
      ('private.book_gift_effect_entries(uuid,uuid,uuid,text,bigint,jsonb,text,boolean)', 1,
       $old$    -- A lost dispute can have taken from the gift more than once (AL-3702).
    SELECT pg_catalog.jsonb_object_agg(t.line_id, t.cents)
      INTO changes
      FROM (
        SELECT e.posted_gift_line_id AS line_id, -pg_catalog.sum(e.amount_delta_cents) AS cents
          FROM public.posted_gift_entries e
         WHERE e.tenant_id = p_tenant
           AND e.posted_gift_id = p_gift
           AND e.entry_kind = p_effect || '_reversal'
           AND pg_catalog.split_part(e.source_key, '/', 1) = p_source
         GROUP BY e.posted_gift_line_id
      ) t;$old$,
       $new$    SELECT pg_catalog.jsonb_object_agg(e.posted_gift_line_id, -e.amount_delta_cents)
      INTO changes
      FROM public.posted_gift_entries e
     WHERE e.tenant_id = p_tenant
       AND e.posted_gift_id = p_gift
       AND e.entry_kind = p_effect || '_reversal'
       AND e.source_key = source_prefix || e.posted_gift_line_id::text;$new$),
      ('private.book_gift_effect_entries(uuid,uuid,uuid,text,bigint,jsonb,text,boolean)', 2,
       $old$         n.line_id,
         g.legal_entity_id,
         g.currency,
         kind,
         n.source_key,
         n.cents,
         written_at
    FROM (
      SELECT c.key::uuid AS line_id, source_prefix || c.key AS source_key, c.value::bigint AS cents
        FROM pg_catalog.jsonb_each_text(changes) c
       WHERE NOT p_reinstate
      UNION ALL
      SELECT e.posted_gift_line_id, e.source_key, -e.amount_delta_cents
        FROM public.posted_gift_entries e
       WHERE p_reinstate
         AND e.tenant_id = p_tenant
         AND e.posted_gift_id = p_gift
         AND e.entry_kind = p_effect || '_reversal'
         AND pg_catalog.split_part(e.source_key, '/', 1) = p_source
    ) n
   ORDER BY n.line_id, n.source_key;$old$,
       $new$         n.key::uuid,
         g.legal_entity_id,
         g.currency,
         kind,
         source_prefix || n.key,
         n.value::bigint,
         written_at
    FROM pg_catalog.jsonb_each_text(changes) n
   ORDER BY n.key::uuid;$new$),
      ('private.serialize_receipt_fact_version()', 1,
       $old$e.entry_kind='dispute_reinstatement' AND pg_catalog.split_part(e.source_key,'/',1)=c.dispute_id))$old$,
       $new$e.entry_kind='dispute_reinstatement' AND e.source_key=c.dispute_id||'/'||e.posted_gift_line_id::text))$new$),
      ('private.current_receipt_source(uuid,uuid)', 1,
       $old$         AND pg_catalog.split_part(e.source_key, '/', 1) = proof.reference
$old$,
       $new$         AND e.source_key = proof.reference || '/' || e.posted_gift_line_id::text
$new$),
      ('private.gift_dispute_step_complete()', 1,
       $old$            WHEN 'lost' THEN 'lost'
            WHEN 'lost_more' THEN 'lost'
            WHEN 'called_off'$old$,
       $new$            WHEN 'lost' THEN 'lost'
            WHEN 'called_off'$new$),
      ('private.gift_dispute_step_complete()', 2,
       $old$      AND (NEW.kind = 'opened' OR NEW.line_shares = CASE NEW.kind
        WHEN 'lost_more' THEN private.gift_dispute_late_shares(
          NEW.tenant_id, v_gift_id, v_dispute.dispute_id, NEW.step)
        ELSE private.gift_dispute_entry_shares(
          NEW.tenant_id, v_gift_id, v_dispute.dispute_id, NEW.kind) END)
$old$,
       $new$      AND (NEW.kind = 'opened' OR NEW.line_shares = private.gift_dispute_entry_shares(
        NEW.tenant_id, v_gift_id, v_dispute.dispute_id, NEW.kind))
$new$),
      ('private.gift_change_happened_at(public.posted_gift_entries)', 1,
       $old$        SELECT CASE
                 WHEN p_entry.entry_kind = 'dispute_reinstatement' THEN t.changed_at
                 WHEN pg_catalog.split_part(p_entry.source_key, '/', 3) = '' THEN t.lost_at
                 ELSE (
                   SELECT private.gift_dispute_late_day(s)
                     FROM private.gift_dispute_steps AS s
                    WHERE s.tenant_id = c.tenant_id
                      AND s.gift_dispute_id = c.id
                      AND s.step = pg_catalog.split_part(p_entry.source_key, '/', 2)::INTEGER)
               END
$old$,
       $new$        SELECT CASE p_entry.entry_kind WHEN 'dispute_reversal' THEN t.lost_at ELSE t.changed_at END
$new$),
      ('private.posted_gift_change_history(uuid,uuid)', 1,
       $old$pg_catalog.split_part(e.source_key,'/',1)
             || CASE WHEN e.entry_kind='dispute_reversal' AND pg_catalog.split_part(e.source_key,'/',3)<>''
                     THEN '/'||pg_catalog.split_part(e.source_key,'/',2) ELSE '' END AS source
$old$,
       $new$pg_catalog.split_part(e.source_key,'/',1) AS source
$new$),
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer)', 1,
       $old$ELSE pg_catalog.split_part(e.source_key, '/', 1) = m.source_id
$old$,
       $new$ELSE e.source_key = m.source_id || '/' || t.id::TEXT
$new$),
      ('private.online_gift_payment(uuid,uuid,bigint)', 1,
       $old$  -- What the gift has today is no news about the payment. A correction that lowers the
  -- gift, or leaves it as it is, is never above the limit.
  maximum := GREATEST(0, paid - refunded - lost, private.posted_gift_present_cents(p_tenant, p_gift));
$old$,
       $new$  maximum := GREATEST(0, paid - refunded - lost);
$new$),
      ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)', 1,
       $old$     END IF;
   END IF;
   PERFORM private.take_lost_excess(p_tenant,p_donation,refund,p_event,NULL);
   RETURN 'failed';
$old$,
       $new$     END IF;
   END IF;
   RETURN 'failed';
$new$),
      ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)', 2,
       $old$   UPDATE private.gift_refunds f SET posted=true WHERE f.tenant_id=p_tenant AND f.account=r.account AND f.livemode=r.livemode AND f.refund_id=refund;
   IF delta<0 THEN
     PERFORM private.take_lost_excess(p_tenant,p_donation,refund,p_event,NULL);
   END IF;
$old$,
       $new$   UPDATE private.gift_refunds f SET posted=true WHERE f.tenant_id=p_tenant AND f.account=r.account AND f.livemode=r.livemode AND f.refund_id=refund;
$new$),
      ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)', 3,
       $old$   IF delta<0 THEN
     -- What the gift shows as refunded decides how much a lost dispute can still take.
     UPDATE public.donations v SET refund_amount=total,refunded_at=CASE WHEN total>0 THEN now() END
      WHERE v.tenant_id=p_tenant AND v.id=p_donation;
   END IF;
   PERFORM private.take_lost_excess(p_tenant,p_donation,refund,p_event,NULL);
   -- The posting path's sums close or reopen the unposted gift.
$old$,
       $new$   -- The posting path's sums close or reopen the unposted gift.
$new$),
      ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)', 4,
       $old$ IF status IN ('pending','requires_action') THEN
   PERFORM private.take_lost_excess(p_tenant,p_donation,refund,p_event,NULL);
   RETURN 'pending';
 END IF;
$old$,
       $new$ IF status IN ('pending','requires_action') THEN RETURN 'pending'; END IF;
$new$),
      ('private.unposted_refund_cash(uuid,uuid,text,uuid)', 1,
       $old$r.amount AS review_amount,
     coalesce(l.state='failed',false) AS failed,
$old$,
       $new$r.amount AS review_amount,
$new$),
      ('private.unposted_refund_cash(uuid,uuid,text,uuid)', 2,
       $old$greatest(paid,held,CASE WHEN NOT failed THEN review_amount END)$old$,
       $new$greatest(paid,held,review_amount)$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 1,
       $old$CASE WHEN next_state='won' THEN 'dispute_won' ELSE 'dispute_lost' END);
       END IF;
       IF next_state IN ('won','closed') THEN
         PERFORM private.take_lost_excess(p_tenant_id,intake.id,provider_id,p_event_id,NULL);
       END IF;
$old$,
       $new$CASE WHEN next_state='won' THEN 'dispute_won' ELSE 'dispute_lost' END);
       END IF;
$new$),
      ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)', 1,
       $old$observed+reinstated_cents,reinstated_cents)||private.late_excess_note(p_tenant_id,intake,p_event_id)
$old$,
       $new$observed+reinstated_cents,reinstated_cents)||private.lost_excess_note(p_tenant_id,intake)
$new$),
      ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)', 2,
       $old$CASE WHEN observed<0 THEN private.late_excess_note(p_tenant_id,intake,p_event_id) ELSE '' END$old$,
       $new$CASE WHEN observed<0 THEN private.lost_excess_note(p_tenant_id,intake) ELSE '' END$new$),
      ('private.refresh_deferred_payment_attention(uuid,uuid,boolean)', 1,
       $old$  IF reinstated AND EXISTS (
    SELECT 1
      FROM private.gift_dispute_steps AS s
      JOIN public.gift_disputes AS c ON c.tenant_id = s.tenant_id AND c.id = s.gift_dispute_id
      JOIN private.gift_refunds AS f
        ON f.tenant_id = c.tenant_id AND f.donation_id = c.donation_id AND f.refund_id = s.returned_by
      JOIN public.stripe_connect_events AS e ON e.tenant_id = f.tenant_id AND e.id = f.last_event_id
     WHERE s.tenant_id = p_tenant AND c.donation_id = intake AND s.kind = 'lost_more'
       AND e.processing_outcome->>'task_id' = p_task::text
  ) THEN
    refund_note := refund_note || ' A lost dispute took this money, or part of it, from the gift.';
  ELSIF reinstated AND private.lost_excess_note(p_tenant, intake) <> '' THEN
$old$,
       $new$  IF reinstated AND private.lost_excess_note(p_tenant, intake) <> '' THEN
$new$),
      ('private.deferred_payment_attention_changed()', 1,
       $old$(OLD.status, OLD.last_event_id, OLD.gift_cents)
         IS NOT DISTINCT FROM (NEW.status, NEW.last_event_id, NEW.gift_cents) THEN$old$,
       $new$(OLD.status, OLD.last_event_id)
         IS NOT DISTINCT FROM (NEW.status, NEW.last_event_id) THEN$new$),
      ('private.field_account_line_changes(uuid,uuid)', 1,
       $old$                    THEN private.gift_change_source(e.entry_kind, e.source_key)
                  ELSE e.id::TEXT END AS source
$old$,
       $new$                    THEN pg_catalog.split_part(e.source_key, '/', 1)
                  ELSE e.id::TEXT END AS source
$new$),
      ('private.settle_field_account_gift(uuid,uuid)', 1,
       $old$                 SELECT pg_catalog.to_jsonb(d) || COALESCE((
                          SELECT pg_catalog.jsonb_build_object('step', s.step, 'returned_by', s.returned_by)
                            FROM private.gift_dispute_steps AS s
                           WHERE s.tenant_id = c.tenant_id AND s.gift_dispute_id = c.id
                             AND item.provider_source = c.dispute_id || '/' || s.step::TEXT), '{}'::JSONB)
                   FROM public.gift_disputes AS c
                   CROSS JOIN LATERAL private.gift_dispute_days(c) AS d
                  WHERE c.tenant_id = p_tenant_id AND c.donation_id = gift.donation_id
                    AND c.dispute_id = pg_catalog.split_part(item.provider_source, '/', 1)
$old$,
       $new$                 SELECT pg_catalog.to_jsonb(d) FROM public.gift_disputes AS c
                   CROSS JOIN LATERAL private.gift_dispute_days(c) AS d
                  WHERE c.tenant_id = p_tenant_id AND c.donation_id = gift.donation_id
                    AND c.dispute_id = item.provider_source
$new$),
      ('private.settle_field_account_gift(uuid,uuid)', 2,
       $old$           AND e.entry_kind = item.provider_kind AND private.gift_change_source(e.entry_kind, e.source_key) = item.provider_source;
$old$,
       $new$           AND e.entry_kind = item.provider_kind AND pg_catalog.split_part(e.source_key, '/', 1) = item.provider_source;
$new$),
      ('private.rebuild_gift_dispute_steps(public.gift_disputes)', 1,
       $old$      v_unknown, NULL
    )::private.gift_dispute_steps;$old$,
       $new$      v_unknown
    )::private.gift_dispute_steps;$new$),
      ('private.finalize_preposted_gift_effects(uuid,uuid)', 1,
       $old$      PERFORM private.book_lost_dispute_entries(c, g.id);
$old$,
       $new$      PERFORM private.book_gift_effect_entries(
        c.tenant_id, g.id, c.donation_id, c.dispute_id, c.gift_cents, NULL, 'dispute', false
      );
$new$),
      ('private.accounting_staged_gifts_left(uuid,uuid,date,uuid[])', 1,
       $old$      SELECT c.gift_cents - COALESCE((
               SELECT pg_catalog.sum(s.gift_cents - before.gift_cents)
                 FROM private.gift_dispute_steps AS s
                 JOIN private.gift_dispute_steps AS before
                   ON before.tenant_id = s.tenant_id AND before.gift_dispute_id = s.gift_dispute_id
                  AND before.step = s.step - 1
                WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = c.id AND s.kind = 'lost_more'
                  AND (private.gift_dispute_late_day(s) AT TIME ZONE v_zone)::DATE >= p_before), 0)
        FROM public.gift_disputes AS c
       CROSS JOIN LATERAL private.gift_dispute_days(c) AS t
$old$,
       $new$      SELECT c.gift_cents
        FROM public.gift_disputes AS c
       CROSS JOIN LATERAL private.gift_dispute_days(c) AS t
$new$)
      ) AS v(target, place, old_text, new_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.old_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.old_texts[v_place], ''))
         <> pg_catalog.length(change.old_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.old_texts[v_place], change.new_texts[v_place]);
    END LOOP;

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE VIEW private.effective_gift_dispute_steps WITH (security_invoker = true) AS
SELECT s.tenant_id, s.gift_dispute_id, s.step, s.kind, s.amount_cents, s.gift_cents,
       s.line_shares, COALESCE(source.id, s.event_id) AS event_id,
       COALESCE(day.effective_at, s.happened_at) AS happened_at, s.recorded_at,
       s.event_id AS applied_event_id, s.happened_at AS applied_happened_at, s.shares_unknown
  FROM private.gift_dispute_steps AS s
  JOIN public.gift_disputes AS d ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
 CROSS JOIN LATERAL private.gift_dispute_days(d) AS t
 CROSS JOIN LATERAL (
   SELECT CASE
     WHEN s.kind = 'opened' AND s.after_close THEN private.gift_dispute_hold_day(s)
     WHEN s.kind = 'opened' AND s.step = 1 THEN t.opened_at
     WHEN s.kind = 'lost' THEN t.lost_at
     WHEN s.kind IN ('won', 'won_after_loss') THEN t.changed_at
     WHEN s.kind = 'called_off' THEN private.gift_dispute_called_off_at(s)
   END AS effective_at
 ) AS day
  LEFT JOIN LATERAL (
    SELECT e.id
      FROM private.provider_dispute_reports AS e
     CROSS JOIN LATERAL (
       SELECT e.raw_payload #> '{data,object}' AS told,
              s.kind = 'opened' AND day.effective_at = ANY (e.withdrawals) AS took
     ) AS m
     WHERE e.tenant_id = d.tenant_id
       AND e.provider_account_id = d.provider_account_ref
       AND e.livemode = d.livemode
       AND e.raw_payload #>> '{data,object,id}' = d.dispute_id
       AND e.dates_dispute
       AND (day.effective_at IS DISTINCT FROM s.happened_at OR (s.kind = 'opened' AND s.step = 1))
       AND CASE s.kind
         WHEN 'opened' THEN
           (e.event_created_at = day.effective_at
             AND m.told ->> 'status' IN ('needs_response', 'under_review', 'lost', 'won'))
           OR private.provider_time(m.told -> 'created') = day.effective_at
           OR m.took
         ELSE e.event_created_at = day.effective_at AND m.told ->> 'status' = CASE s.kind
           WHEN 'lost' THEN 'lost' WHEN 'called_off' THEN 'prevented' ELSE 'won' END
       END
     ORDER BY m.took IS TRUE DESC,
              (e.id = s.event_id) DESC, e.event_created_at, e.id
     LIMIT 1
  ) AS source ON TRUE;

CREATE OR REPLACE VIEW private.field_account_provider_date_conflicts WITH (security_invoker = true) AS
SELECT p.tenant_id, p.posted_gift_id, p.entry_kind, p.provider_source, p.occurrence_id,
       o.occurred_on AS recorded_day, d.observed_day
  FROM private.field_account_provider_dates AS p
  JOIN private.field_account_occurrences AS o ON o.tenant_id = p.tenant_id AND o.id = p.occurrence_id
  CROSS JOIN LATERAL (
    SELECT (pg_catalog.min(private.gift_change_happened_at(e)) AT TIME ZONE p.cutover_tz)::DATE AS observed_day
      FROM public.posted_gift_entries AS e
     WHERE e.tenant_id = p.tenant_id AND e.posted_gift_id = p.posted_gift_id
       AND e.entry_kind = p.entry_kind AND pg_catalog.split_part(e.source_key, '/', 1) = p.provider_source
  ) AS d
 WHERE d.observed_day IS DISTINCT FROM o.occurred_on;

CREATE OR REPLACE FUNCTION private.gift_dispute_entry_shares(
  p_tenant_id UUID,
  p_gift_id UUID,
  p_dispute_id TEXT,
  p_kind TEXT
)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT COALESCE(pg_catalog.jsonb_object_agg(
           e.posted_gift_line_id, pg_catalog.abs(e.amount_delta_cents)), '{}'::JSONB)
    FROM public.posted_gift_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.posted_gift_id = p_gift_id
     AND e.entry_kind = CASE p_kind WHEN 'lost' THEN 'dispute_reversal'
                          WHEN 'won_after_loss' THEN 'dispute_reinstatement' END
     AND e.source_key = p_dispute_id || '/' || e.posted_gift_line_id::TEXT;
$function$;

DROP FUNCTION private.take_lost_excess_after_request();
DROP FUNCTION private.take_lost_excess(UUID, UUID, TEXT, UUID, BIGINT);
DROP FUNCTION private.late_excess_note(UUID, UUID, UUID);
DROP FUNCTION private.gift_change_source(TEXT, TEXT);
DROP FUNCTION private.excess_still_note(UUID, UUID);
DROP FUNCTION private.book_lost_dispute_entries(public.gift_disputes, UUID);
DROP FUNCTION private.gift_dispute_late_day(private.gift_dispute_steps);
DROP FUNCTION private.gift_dispute_late_shares(UUID, UUID, TEXT, INTEGER);

ALTER TABLE private.gift_dispute_steps
  DROP CONSTRAINT gift_dispute_steps_returned_by_check,
  DROP CONSTRAINT gift_dispute_steps_kind_check,
  ADD CONSTRAINT gift_dispute_steps_kind_check
    CHECK (kind IN ('opened', 'lost', 'won', 'won_after_loss', 'called_off')),
  DROP COLUMN returned_by;

COMMENT ON COLUMN private.gift_dispute_steps.event_id IS NULL;
COMMENT ON COLUMN public.gift_disputes.gift_cents IS
  'How much of amount_cents falls on the gift. The rest was above what was left of it then. Worked out when the dispute is first recorded, becomes open or is lost; never after the loss (AL-3702).';

COMMIT;
