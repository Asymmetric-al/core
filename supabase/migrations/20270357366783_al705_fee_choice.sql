-- AL-705, first part: the organization decides whether donors pay the card
-- processing fee, and at which rate checkout works it out.
--
-- 1. public.tenant_fee_cover_config: one row for each organization and payment
--    method, now only card. enabled and mode are the three answers: donors
--    don't pay it, can add it (optional_opt_in), or pay it unless they take it
--    off (optional_opt_out). rate_bps is the organization's card rate, above 0
--    and at most 5 %. A required fee is not among the answers: the card
--    networks don't allow one on debit cards, and Core does not know the kind
--    of card before the payment. The fixed 30 cents stay a constant in
--    packages/api/src/donate/fee-policy.ts.
-- 2. private.checkout_card_fee(tenant) is the one place that reads the setting
--    and holds the default for an organization without a row: donors pay it
--    unless they take it off, at 2.9 %. public.checkout_card_fee(host) answers
--    it, with the organization's ID, for the server of the public website, for
--    a name that public.checkout_shown_terms admits too.
-- 3. tenant_guard.read_card_fee_setting and tenant_guard.set_card_fee_setting,
--    with their public wrappers (payments.manage_account). The command copies
--    tenant_guard.set_legal_entity_tax_time_zone: fresh staff proof, a reason,
--    a command log and an audit row with the reason only as a digest. It names
--    the revision that staff saw, 0 for no row, and a differing one is refused
--    (40001 card_fee_setting_changed).
-- 4. tenant_guard.begin_line_gift and tenant_guard.begin_recurring_gift ask
--    private.shown_card_fee_changed for a new key only. A fee that is not
--    offered any more, or was worked out with another rate than the present
--    one, is refused (22023 fee_changed) with the present setting as detail,
--    before a gift or a payment request exists. Core still works out the
--    amount; the page only says which rate it showed, and none means 2.9 %. A
--    known key answers with the gift it began, whatever the setting is now.
-- 5. The upper limit of a fee in the three intake functions goes from 5 % to
--    6 % of the lines, plus 100 cents as before. At a rate of 5 % the fee
--    itself is 5.27 % of the gift.
-- 6. private.queue_recurring_change checks a donor's own change of a monthly
--    amount with the organization's present rate, where it had 2.9 % written
--    in. While donors don't pay the fee, the fee of a running gift can only
--    stay or go down: a higher one than the gift has now is refused. A fee
--    other than the one due now is refused by a name of its own (55000
--    recurring_fee_changed), so the page can show the new total. 22023 stays
--    for an amount or a line that can't be right.
--    private.recurring_donor_page answers the rate and whether the fee is
--    offered. A monthly gift that nobody changes keeps its amount: no setting
--    touches a running one.
-- 7. The reserved Fund is called Processing Fee Fund: new ones by
--    private.create_legal_entity_with_starter_funds, present ones where the
--    name is still exactly Fee cover. The line in the donor's monthly gift is
--    called Processing fee. Names on posted lines, receipts and imports stay.
-- 8. public.donor_annual_activity separates a processing fee even when the
--    gift has only one purpose. Gross amounts precede refunds and disputes.
--
-- Replaced in place, with signature, owner, security and grants as they were:
-- tenant_guard.begin_line_gift, begin_recurring_gift,
-- check_signed_in_repeat_gift and signed_in_gift (its config step answers the
-- setting), private.queue_recurring_change, private.recurring_donor_page and
-- private.create_legal_entity_with_starter_funds and public.donor_annual_activity.
--
-- Locks: the foreign key takes SHARE ROW EXCLUSIVE on public.tenants while the
-- empty table is created. The rename takes ROW EXCLUSIVE on public.funds and
-- locks one row for each Legal Entity. The field policies take ROW EXCLUSIVE.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('public.tenant_fee_cover_config') IS NOT NULL;
-- Down: rollback_20270357366783_al705_fee_choice.sql, which refuses while an
-- organization has saved a choice.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.tenant_fee_cover_config (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  method TEXT NOT NULL
    CONSTRAINT tenant_fee_cover_config_method_check CHECK (method = 'card'),
  enabled BOOLEAN NOT NULL,
  rate_bps INTEGER NOT NULL
    CONSTRAINT tenant_fee_cover_config_rate_bps_check CHECK (rate_bps BETWEEN 1 AND 500),
  mode TEXT NOT NULL
    CONSTRAINT tenant_fee_cover_config_mode_check CHECK (mode IN ('optional_opt_out', 'optional_opt_in')),
  revision BIGINT NOT NULL DEFAULT 1
    CONSTRAINT tenant_fee_cover_config_revision_check CHECK (revision >= 1),
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT tenant_fee_cover_config_tenant_method_key UNIQUE (tenant_id, method)
);

ALTER TABLE public.tenant_fee_cover_config OWNER TO postgres;
ALTER TABLE public.tenant_fee_cover_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_fee_cover_config FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tenant_fee_cover_config
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE public.tenant_fee_cover_config TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON public.tenant_fee_cover_config
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE public.tenant_fee_cover_config IS
  'Whether donors of an organization are offered the card processing fee, how the box starts and the card rate. No row means the default of private.checkout_card_fee (AL-705).';

INSERT INTO public.field_policies (
  record_type, field_key, surface, visible, editable, exportable, sensitivity_category
)
SELECT 'tenant_fee_cover_config', f.field_key, s.surface,
       f.shown AND s.surface = 'mission_control', FALSE, FALSE,
       f.category::public.field_sensitivity_category
  FROM (VALUES
    ('id', FALSE, 'internal'),
    ('tenant_id', TRUE, 'internal'),
    ('method', TRUE, 'internal'),
    ('enabled', TRUE, 'internal'),
    ('rate_bps', TRUE, 'internal'),
    ('mode', TRUE, 'internal'),
    ('revision', TRUE, 'internal'),
    ('created_by', FALSE, 'internal'),
    ('created_at', FALSE, 'internal'),
    ('updated_at', FALSE, 'internal')
  ) AS f (field_key, shown, category)
 CROSS JOIN (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export')) AS s (surface);

CREATE FUNCTION private.checkout_card_fee(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(
           (SELECT pg_catalog.jsonb_build_object(
                     'choice', CASE WHEN c.enabled THEN c.mode ELSE 'off' END,
                     'rate_bps', c.rate_bps
                   )
              FROM public.tenant_fee_cover_config AS c
             WHERE c.tenant_id = p_tenant_id
               AND c.method = 'card'),
           pg_catalog.jsonb_build_object('choice', 'optional_opt_out', 'rate_bps', 290)
         );
$$;

CREATE FUNCTION private.shown_card_fee_changed(p_tenant_id UUID, p_fee_cover BIGINT, p_shown_rate_bps JSONB)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_fee_cover > 0
     AND (f.now ->> 'choice' = 'off'
          OR COALESCE(p_shown_rate_bps, '290'::JSONB) IS DISTINCT FROM f.now -> 'rate_bps')
    FROM (SELECT private.checkout_card_fee(p_tenant_id)) AS f(now);
$$;

CREATE FUNCTION public.checkout_card_fee(p_host TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.checkout_card_fee(d.tenant_id)
         || pg_catalog.jsonb_build_object('tenant_id', d.tenant_id)
    FROM public.site_domains AS d
    JOIN public.tenants AS t
      ON t.id = d.tenant_id
     AND t.status = 'active'
    JOIN public.sites AS s
      ON s.tenant_id = d.tenant_id
     AND s.id = d.site_id
     AND s.status = 'active'
   WHERE d.host = CASE
           WHEN pg_catalog.octet_length(p_host) <= 300
           THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
         END
     AND d.state = 'active'
     AND 'website' = ANY (d.surfaces);
$$;

ALTER FUNCTION private.checkout_card_fee(UUID) OWNER TO postgres;
ALTER FUNCTION private.shown_card_fee_changed(UUID, BIGINT, JSONB) OWNER TO postgres;
ALTER FUNCTION public.checkout_card_fee(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.checkout_card_fee(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.shown_card_fee_changed(UUID, BIGINT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.checkout_card_fee(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.checkout_card_fee(UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.shown_card_fee_changed(UUID, BIGINT, JSONB) TO tenant_guard;
GRANT EXECUTE ON FUNCTION public.checkout_card_fee(TEXT) TO service_role;

DO $annual_activity$
DECLARE
  target CONSTANT regprocedure := 'public.donor_annual_activity(integer)'::regprocedure;
  before CONSTANT text := $old$CASE WHEN count(DISTINCT ROW(coalesce(n.missionary_id,n.fund_id), n.name)) FILTER (WHERE NOT n.is_fee_cover AND n.gross>0)>1
                    THEN jsonb_build_object(
                      'purposes', jsonb_agg(jsonb_build_object('name', n.name, 'gross', n.gross) ORDER BY n.line_number)
                        FILTER (WHERE NOT n.is_fee_cover AND n.gross>0),$old$;
  after CONSTANT text := $new$CASE WHEN count(DISTINCT ROW(coalesce(n.missionary_id,n.fund_id), n.name)) FILTER (WHERE NOT n.is_fee_cover AND n.gross>0)>1
                      OR sum(n.gross) FILTER (WHERE n.is_fee_cover)>0
                    THEN jsonb_build_object(
                      'purposes', coalesce(jsonb_agg(jsonb_build_object('name', n.name, 'gross', n.gross) ORDER BY n.line_number)
                        FILTER (WHERE NOT n.is_fee_cover AND n.gross>0), '[]'::jsonb),$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$annual_activity$;

CREATE OR REPLACE FUNCTION private.queue_recurring_change(p_tenant uuid, p_user_id uuid, p_donor uuid, p_group uuid, p_rev integer, p_key text, p_kind text, p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  g public.recurring_groups;
  c public.recurring_cohorts;
  op public.recurring_provider_ops;
  v_key text;
  v_request jsonb;
  v_sub text;
  v_leg uuid;
  v_idem text;
  v_term integer;
  v_effective date;
  v_total bigint;
  v_fee bigint;
  v_due bigint;
  v_item jsonb;
  v_line uuid;
  v_setup uuid;
  v_answer jsonb;
  v_rev integer;
  v_stop uuid;
  v_record_only boolean;
  v_today date;
  v_occ uuid;
  v_terms record;
  v_pause jsonb;
  v_op_id uuid;
  v_event public.recurring_pause_events;
BEGIN
  c := private.lock_recurring_cohort(p_tenant,p_donor,p_group,p_kind='cancel_subscription');
  v_record_only := c.ctrl_state='control_lost';
  SELECT * INTO STRICT g FROM public.recurring_groups WHERE tenant_id=p_tenant AND id=p_group;
  IF p_key IS NULL OR length(btrim(p_key)) NOT BETWEEN 1 AND 200 OR p_rev IS NULL THEN
    RAISE EXCEPTION 'Missing request key or revision' USING ERRCODE='22023';
  END IF;
  v_key := encode(sha256(convert_to(p_user_id::text||':'||p_key,'UTF8')),'hex');
  v_request := jsonb_build_object('revision',p_rev+1,'change',p_change);
  IF p_kind IN ('pause_collection','resume_collection') THEN
    -- A pause that needs no provider change leaves only its record.
    SELECT * INTO v_event FROM public.recurring_pause_events
      WHERE tenant_id=p_tenant AND cohort_id=c.id AND key_digest=v_key;
    IF FOUND THEN
      IF v_event.command_rev<>p_rev OR (CASE v_event.kind
           WHEN 'opened' THEN p_kind='pause_collection' AND v_event.starts_on=(p_change->>'starts_on')::date
             AND v_event.resumes_on IS NOT DISTINCT FROM (p_change->>'resumes_on')::date
           ELSE p_kind='resume_collection' AND v_event.ended_on=(p_change->>'ends_on')::date END) IS NOT TRUE THEN
        RAISE EXCEPTION 'Request key reused' USING ERRCODE='40001';
      END IF;
      IF v_event.op_id IS NOT NULL THEN
        PERFORM private.recurring_require_sendable(p_tenant,c.id,v_event.op_id);
        SELECT * INTO STRICT op FROM public.recurring_provider_ops WHERE tenant_id=p_tenant AND id=v_event.op_id;
      END IF;
      RETURN jsonb_build_object('outcome',coalesce(op.status,'recorded'),'group_id',p_group,'revision',p_rev+1,'op_id',op.id)||p_change;
    END IF;
  END IF;
  SELECT * INTO op FROM public.recurring_provider_ops
    WHERE tenant_id=p_tenant AND cohort_id=c.id AND key_digest=v_key;
  IF FOUND THEN
    IF op.request_kind<>p_kind OR (op.req_params->'change') IS DISTINCT FROM p_change
       OR (op.req_params->>'revision')::integer IS DISTINCT FROM p_rev+1 THEN
      RAISE EXCEPTION 'Request key reused' USING ERRCODE='40001';
    END IF;
    IF v_record_only THEN
      IF op.status<>'parked' OR op.park_reason IS DISTINCT FROM 'binding_disconnected' THEN
        RAISE EXCEPTION 'recurring_cancel_unsendable' USING ERRCODE='55000';
      END IF;
    ELSIF p_kind='cancel_subscription' THEN
      PERFORM private.recurring_resend_cancel(p_tenant,c.id);
      SELECT * INTO STRICT op FROM public.recurring_provider_ops WHERE tenant_id=p_tenant AND id=op.id;
    ELSE
      PERFORM private.recurring_require_sendable(p_tenant,c.id,op.id);
    END IF;
  ELSIF p_kind='cancel_subscription' AND g.commitment_status='stop_pending' THEN
    IF v_record_only THEN
      SELECT id INTO v_stop FROM public.recurring_provider_ops
       WHERE tenant_id=p_tenant AND cohort_id=c.id AND request_kind='cancel_subscription'
         AND status='parked' AND park_reason='binding_disconnected';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'recurring_cancel_unsendable' USING ERRCODE='55000';
      END IF;
    ELSE
      v_stop := private.recurring_resend_cancel(p_tenant,c.id);
    END IF;
    SELECT * INTO STRICT op FROM public.recurring_provider_ops
      WHERE tenant_id=p_tenant AND id=v_stop;
    v_rev := g.commitment_revision;
  ELSE
    IF g.commitment_revision<>p_rev OR g.commitment_status NOT IN ('active','past_due') THEN
      RAISE EXCEPTION 'Monthly gift changed' USING ERRCODE='40001';
    END IF;
    SELECT id,sub_id INTO STRICT v_leg,v_sub FROM public.recurring_execution_legs
      WHERE tenant_id=p_tenant AND cohort_id=c.id AND is_current AND sub_id IS NOT NULL
        AND provider_account_id=c.provider_account_id AND livemode=c.livemode;
    v_idem := 'rec:'||p_group;
    v_request := v_request || jsonb_build_object('sub_id',v_sub);
    IF p_kind<>'cancel_subscription' THEN
      PERFORM private.require_recurring_edit(p_tenant,p_group);
      PERFORM private.recurring_require_sendable(p_tenant,c.id,NULL);
    END IF;
    IF p_kind='update_item_amount' THEN
      v_line := (p_change->>'line_id')::uuid;
      IF EXISTS (SELECT FROM public.recurring_provider_ops o
                  WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind=p_kind
                    AND (o.status IN ('queued','sending','retry_wait') OR o.unknown_out)) THEN
        RAISE EXCEPTION 'recurring_change_unsendable' USING ERRCODE='55000';
      END IF;
      IF (SELECT b.active_cents FROM public.recurring_item_bindings b
           WHERE b.tenant_id=p_tenant AND b.leg_id=v_leg AND b.line_id=v_line AND b.is_current) = (p_change->>'cents')::bigint THEN
        RAISE EXCEPTION 'Amount unchanged' USING ERRCODE='22023';
      END IF;
      v_fee := (p_change->>'fee')::bigint;
      v_effective := private.recurring_next_date(p_tenant,c.id);
      SELECT max(term_rev)+1 INTO v_term FROM public.recurring_line_terms WHERE tenant_id=p_tenant AND group_id=p_group;
      WITH latest AS (
        SELECT DISTINCT ON (l.id) l.id,l.is_fee_cover,l.fund_id,l.missionary_id,t.version_num,
          CASE WHEN l.is_fee_cover THEN v_fee WHEN l.id=v_line THEN (p_change->>'cents')::bigint ELSE b.active_cents END AS amount,
          t.amount_cents <> b.active_cents AS unconfirmed,
          b.item_id
        FROM public.recurring_lines l
        JOIN public.recurring_line_terms t ON t.tenant_id=l.tenant_id AND t.group_id=l.group_id AND t.line_id=l.id
        LEFT JOIN public.recurring_item_bindings b ON b.tenant_id=l.tenant_id AND b.line_id=l.id AND b.leg_id=v_leg AND b.is_current
        WHERE l.tenant_id=p_tenant AND l.group_id=p_group AND l.status='active'
        ORDER BY l.id,t.version_num DESC
      ), changed AS (
        INSERT INTO public.recurring_line_terms
          (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,by_kind,by_user_id)
        SELECT p_tenant,p_group,id,v_term,version_num+1,fund_id,missionary_id,is_fee_cover,amount,v_effective,'donor',p_user_id
          -- A later revision must not inherit an earlier failed proposal on a sibling.
          -- Carry the confirmed cents forward without sending that item again.
          FROM latest WHERE ((id=v_line OR unconfirmed) AND NOT is_fee_cover OR is_fee_cover AND g.cover_fees)
            AND item_id IS NOT NULL AND amount BETWEEN 1 AND 99999999
        RETURNING line_id,amount_cents,is_fee_cover
      )
      SELECT (SELECT CASE WHEN bool_and(item_id IS NOT NULL) THEN sum(amount) END FROM latest WHERE NOT is_fee_cover),
        jsonb_agg(jsonb_build_object('item_id',l.item_id,'line_id',x.line_id,'amount_cents',x.amount_cents) ORDER BY x.is_fee_cover)
          FILTER (WHERE x.line_id=v_line OR x.is_fee_cover)
        INTO v_total,v_item FROM changed x JOIN latest l ON l.id=x.line_id;
      -- The fee of now, or none. An organization that doesn't ask donors for
      -- the fee never gets a higher one out of a gift that already runs.
      SELECT CASE WHEN NOT g.cover_fees THEN 0
                  WHEN s.fee->>'choice'='off' THEN least(s.due,(
                    SELECT b.active_cents FROM public.recurring_item_bindings b
                      JOIN public.recurring_lines l ON l.tenant_id=b.tenant_id AND l.id=b.line_id AND l.is_fee_cover
                     WHERE b.tenant_id=p_tenant AND b.leg_id=v_leg AND b.is_current))
                  ELSE s.due END
        INTO v_due
        FROM (SELECT f.fee,round((v_total+30)*10000::numeric/(10000-(f.fee->>'rate_bps')::integer))::bigint-v_total AS due
                FROM (SELECT private.checkout_card_fee(p_tenant) AS fee) f) s;
      IF v_effective IS NOT NULL AND g.cover_fees AND v_fee<>v_due THEN
        RAISE EXCEPTION 'recurring_fee_changed' USING ERRCODE='55000';
      END IF;
      IF v_effective IS NULL OR v_total IS NULL OR v_fee IS DISTINCT FROM v_due
         OR v_total+v_fee NOT BETWEEN 50 AND 99999999 OR jsonb_array_length(v_item) IS DISTINCT FROM (CASE WHEN g.cover_fees THEN 2 ELSE 1 END) THEN
        RAISE EXCEPTION 'Invalid monthly amount or line' USING ERRCODE='22023';
      END IF;
      v_idem := v_idem||':rev:'||(p_rev+1)||':update_amount';
      v_request := v_request||jsonb_build_object('items',v_item,'currency',g.currency,'term_rev',v_term,
        'effective_date',v_effective,'new_total_cents',v_total+v_fee,'proration_behavior','none');
    ELSIF p_kind='set_payment_method' THEN
      v_setup := (p_change->>'setup_id')::uuid;
      UPDATE public.recurring_pm_setups SET status='applied',updated_at=now()
        WHERE tenant_id=p_tenant AND id=v_setup AND cohort_id=c.id AND binding_id=c.binding_id
          AND provider_account_id=c.provider_account_id AND livemode=c.livemode AND customer_id=c.customer_id
          AND req_user_id=p_user_id AND status='created' AND setup_intent_id=p_change->>'setup_intent_id'
          AND created_at>clock_timestamp()-interval '1 hour';
      IF NOT FOUND OR (p_change->>'pm_id' ~ '^pm_[a-zA-Z0-9]+$') IS NOT TRUE THEN
        RAISE EXCEPTION 'Unknown card setup' USING ERRCODE='P0002';
      END IF;
      v_idem := v_idem||':pm:'||v_setup||':set_pm';
      v_request := v_request||p_change||jsonb_build_object('proration_behavior','none');
    ELSIF p_kind='skip_occurrence' THEN
      v_effective := (p_change->>'date')::date;
      IF v_effective IS NULL THEN
        RAISE EXCEPTION 'Missing gift date' USING ERRCODE='22023';
      END IF;
      SELECT (clock_timestamp() AT TIME ZONE e.giving_tz)::date INTO STRICT v_today
        FROM public.recurring_schedule_epochs e
       WHERE e.tenant_id=p_tenant AND e.cohort_id=c.id ORDER BY e.epoch_num DESC LIMIT 1;
      IF v_effective<=v_today OR EXISTS (
        SELECT FROM public.recurring_invoices i
          JOIN public.recurring_schedule_epochs e ON e.tenant_id=i.tenant_id AND e.cohort_id=c.id
         WHERE i.tenant_id=p_tenant AND i.group_id=p_group AND i.leg_id=v_leg AND i.reason='subscription_cycle'
           AND (i.period_start AT TIME ZONE e.giving_tz)::date=v_effective) THEN
        RAISE EXCEPTION 'recurring_skip_too_late' USING ERRCODE='55000';
      END IF;
      IF v_effective IS DISTINCT FROM private.recurring_next_date(p_tenant,c.id) THEN
        RAISE EXCEPTION 'Monthly gift changed' USING ERRCODE='40001';
      END IF;
      IF coalesce(private.recurring_schedule_facts(p_tenant,c.id,v_effective)#>>'{pause,state}','failed')<>'failed' THEN
        RAISE EXCEPTION 'recurring_gift_paused' USING ERRCODE='55000';
      END IF;
      IF private.recurring_skip_facts(p_tenant,c.id,v_effective)#>>'{skip,state}' IN ('requested','confirmed','uncertain') THEN
        RAISE EXCEPTION 'recurring_skip_open' USING ERRCODE='55000';
      END IF;
      -- A failed earlier request leaves its row planned. Name the same row again.
      SELECT o.id INTO v_occ FROM public.recurring_occurrences o
       WHERE o.tenant_id=p_tenant AND o.leg_id=v_leg AND o.scheduled_date=v_effective
         AND o.period_start IS NULL AND o.status='scheduled'
       ORDER BY o.occ_num LIMIT 1;
      IF v_occ IS NULL THEN
        SELECT * INTO STRICT v_terms FROM private.recurring_terms_on(p_tenant,p_group,c.id,v_effective,clock_timestamp());
        INSERT INTO public.recurring_occurrences
          (tenant_id,cohort_id,leg_id,epoch_id,term_rev,occ_num,scheduled_date,expected_cents,status)
        SELECT p_tenant,c.id,v_leg,v_terms.epoch_id,v_terms.term_rev,coalesce(max(o.occ_num),0)+1,v_effective,v_terms.expected_cents,'scheduled'
          FROM public.recurring_occurrences o WHERE o.tenant_id=p_tenant AND o.leg_id=v_leg
        RETURNING id INTO v_occ;
      END IF;
      v_idem := v_idem||':rev:'||(p_rev+1)||':skip';
      v_request := v_request||jsonb_build_object('occurrence_id',v_occ,'user_id',p_user_id,'proration_behavior','none');
    ELSIF p_kind IN ('pause_collection','resume_collection') THEN
      v_pause := private.record_recurring_pause(p_tenant,p_user_id,p_group,c.id,p_rev,v_key,p_kind,p_change);
      v_op_id := (v_pause->>'op_id')::uuid;
      v_idem := v_idem||':rev:'||(p_rev+1)||':'||p_kind;
      v_request := v_request||jsonb_build_object('first_date',v_pause->'first_date','user_id',p_user_id);
    ELSIF p_kind='cancel_subscription' THEN
      UPDATE public.recurring_groups SET cancel_at=now(),cancel_kind='donor',cancel_user_id=p_user_id,commitment_status='stop_pending'
        WHERE tenant_id=p_tenant AND id=p_group;
      v_idem := v_idem||':cancel';
      v_request := v_request||jsonb_build_object('invoice_now',false,'prorate',false);
    ELSE
      RAISE EXCEPTION 'Invalid operation' USING ERRCODE='22023';
    END IF;
    UPDATE public.recurring_groups SET commitment_revision=commitment_revision+1,updated_at=now() WHERE tenant_id=p_tenant AND id=p_group;
    UPDATE public.recurring_cohorts SET cohort_rev=cohort_rev+1,updated_at=now() WHERE tenant_id=p_tenant AND id=c.id;
    IF v_pause IS NOT NULL AND v_op_id IS NULL THEN
      RETURN jsonb_build_object('outcome','recorded','group_id',p_group,'revision',p_rev+1,'op_id',NULL)||p_change;
    END IF;
    INSERT INTO public.recurring_provider_ops
      (id,tenant_id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,idem_key,key_digest,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out,park_reason,parked_at)
    SELECT coalesce(v_op_id,gen_random_uuid()),p_tenant,p_group,c.id,coalesce(max(cohort_seq),0)+1,c.binding_id,c.provider_account_id,c.livemode,
      coalesce(v_pause->>'send',p_kind),v_idem,v_key,v_request,encode(sha256(convert_to(v_request::text,'UTF8')),'hex'),
      CASE WHEN v_record_only THEN 'parked' ELSE 'queued' END,0,8,now(),false,
      CASE WHEN v_record_only THEN 'binding_disconnected' END,
      CASE WHEN v_record_only THEN clock_timestamp() END
    FROM public.recurring_provider_ops WHERE tenant_id=p_tenant AND cohort_id=c.id
    RETURNING * INTO op;
  END IF;
  v_answer := jsonb_build_object('outcome',op.status,'group_id',p_group,'revision',COALESCE(v_rev,p_rev+1),'op_id',op.id);
  IF p_kind='update_item_amount' THEN
    RETURN v_answer||jsonb_build_object('term_rev',op.req_params->'term_rev','effective_date',op.req_params->'effective_date','new_total_cents',op.req_params->'new_total_cents');
  ELSIF p_kind='skip_occurrence' THEN
    RETURN v_answer||jsonb_build_object('effective_date',op.req_params#>'{change,date}');
  ELSIF p_kind IN ('pause_collection','resume_collection') THEN
    RETURN v_answer||p_change;
  ELSIF p_kind='cancel_subscription' THEN
    RETURN v_answer||jsonb_build_object('status',CASE WHEN g.commitment_status='cancelled' THEN 'cancelled' ELSE 'stop_pending' END);
  END IF;
  RETURN v_answer;
END;
$$;

CREATE OR REPLACE FUNCTION private.recurring_donor_page(p_tenant uuid, p_donor uuid, p_limit integer, p_after uuid, p_after_current boolean)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH visible AS NOT MATERIALIZED (
    SELECT r.*,r.commitment_status IN ('active','past_due','stop_pending') AS current_gift
      FROM public.recurring_groups r
     WHERE r.tenant_id=p_tenant AND r.donor_id=p_donor
  )
  -- A gift awaiting proof answers only these keys: no amount, line, date,
  -- invoice or card, until a mailbox code proves the donor gave it.
  SELECT coalesce(jsonb_agg(CASE WHEN r.needs_proof THEN jsonb_build_object(
      'group_id',r.o->'group_id','status',r.o->'status','revision',r.o->'revision',
      'ctrl_state',r.o->'ctrl_state','unverified',true,
      'can_request_stop',r.o->'can_request_stop','stop_failed',r.o->'stop_failed')
    ELSE r.o END ORDER BY r.current_gift DESC,r.created_at DESC,r.id DESC),'[]'::jsonb)
  FROM (SELECT g.needs_proof,g.current_gift,g.created_at,g.id,jsonb_build_object(
    'group_id',g.id,'status',g.commitment_status,'revision',g.commitment_revision,
    'stop_failed',g.commitment_status='stop_pending' AND EXISTS (
      SELECT FROM public.recurring_provider_ops o
       WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind='cancel_subscription'
         AND o.status IN ('dead_letter','refused','abandoned','parked')
         AND NOT (o.status='parked' AND o.park_reason IS NOT DISTINCT FROM 'binding_disconnected'
                  AND (c.ctrl_state<>'managed' OR b.status='disconnected'))),
    'amount_change',(SELECT CASE
      WHEN o.unknown_out OR o.status='parked' THEN 'uncertain'
      WHEN o.status IN ('dead_letter','refused','abandoned') THEN 'failed'
      WHEN o.status<>'linked' THEN 'pending' END
      FROM public.recurring_provider_ops o
      WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind='update_item_amount'
      ORDER BY o.cohort_seq DESC LIMIT 1),
    'ctrl_state',CASE WHEN c.ctrl_state='quarantined' THEN 'quarantined'
                      WHEN b.status NOT IN ('active','restricted') OR c.livemode THEN 'control_lost'
                      ELSE c.ctrl_state END,
    'can_request_stop',NOT c.livemode AND g.commitment_status IN ('active','past_due')
      AND c.ctrl_state IN ('managed','control_lost') AND b.status IN ('active','restricted','disconnected')
      AND EXISTS (SELECT 1 FROM public.recurring_execution_legs leg
                   WHERE leg.tenant_id=p_tenant AND leg.cohort_id=c.id AND leg.is_current AND leg.sub_id IS NOT NULL),
    'can_edit',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due'),
    'currency',g.currency,'cover_fees',g.cover_fees,'card_rate_bps',private.checkout_card_fee(p_tenant)->'rate_bps',
    'card_fee_offered',private.checkout_card_fee(p_tenant)->>'choice'<>'off','amount_cents',lines.total,'lines',lines.items,
    'giving_tz',e.giving_tz,'anchor_date',e.anchor_date,
    'next_date',skips.facts->'next_date','following_date',skips.facts->'following_date',
    'skip',skips.facts->'skip','skipped_dates',skips.facts->'skipped_dates','paused_dates',skips.facts->'paused_dates',
    'pause',skips.facts->'pause',
    'can_pause',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due')
      AND (skips.facts->'can_change')::boolean AND private.share_lock_tenant(p_tenant)='active',
    'can_resume',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due')
      AND (skips.facts->'can_change')::boolean
      AND coalesce(skips.facts#>>'{pause,state}','')=ANY(ARRAY['requested','paused','resume_blocked'])
      AND private.share_lock_tenant(p_tenant)='active',
    'can_skip',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due')
      AND skips.facts->>'next_date' IS NOT NULL
      AND coalesce(skips.facts#>>'{pause,state}','failed')='failed'
      AND coalesce(skips.facts#>>'{skip,state}','failed')='failed'
      AND private.share_lock_tenant(p_tenant)='active',
    'invoice_status',(SELECT i.invoice_status FROM public.recurring_invoices i WHERE i.tenant_id=p_tenant AND i.group_id=g.id
        ORDER BY (i.invoice_status='payment_failed') DESC,i.period_start DESC NULLS LAST,i.created_at DESC,i.id LIMIT 1),
    'restart',private.recurring_restart_state(p_tenant,g.id),
    'restart_of',links.history->'restart_of','restarted_as',links.history->'restarted_as',
    'card_change',card.outcome,
    'pm_brand',c.pm_brand,'pm_last4',c.pm_last4,'pm_exp_month',c.pm_exp_month,'pm_exp_year',c.pm_exp_year
  ) AS o
  FROM (
    SELECT v.* FROM visible v
     WHERE p_after IS NULL OR (v.current_gift,v.created_at,v.id) < (
       SELECT coalesce(p_after_current,a.current_gift),a.created_at,a.id FROM visible a WHERE a.id=p_after
     )
     ORDER BY v.current_gift DESC,v.created_at DESC,v.id DESC
     LIMIT least(greatest(coalesce(p_limit,50),1),100)
  ) g
  JOIN public.recurring_cohorts c ON c.tenant_id=p_tenant AND c.group_id=g.id AND c.binding_id=g.binding_id
    AND c.provider_account_id=g.provider_account_id AND c.livemode=g.livemode
  JOIN public.payment_account_bindings b ON b.tenant_id=p_tenant AND b.id=c.binding_id
  LEFT JOIN LATERAL (
    SELECT CASE
      WHEN o.unknown_out OR o.status='parked' THEN 'uncertain'
      WHEN o.status='linked' THEN 'succeeded'
      WHEN o.status IN ('refused','dead_letter','abandoned') THEN 'failed'
      ELSE 'pending' END AS outcome
      FROM public.recurring_provider_ops o
     WHERE o.tenant_id=p_tenant AND o.group_id=g.id AND o.cohort_id=c.id
       AND o.request_kind='set_payment_method'
     ORDER BY o.cohort_seq DESC LIMIT 1
  ) card ON true
  JOIN LATERAL (
    SELECT giving_tz,anchor_date,anchor_day,final_date FROM public.recurring_schedule_epochs
    WHERE tenant_id=p_tenant AND cohort_id=c.id ORDER BY epoch_num DESC LIMIT 1
  ) e ON true
  CROSS JOIN LATERAL (
    SELECT private.recurring_schedule_facts(p_tenant,c.id,
      CASE WHEN g.commitment_status IN ('active','past_due') THEN private.recurring_next_date(e.giving_tz,e.anchor_day,e.final_date) END) AS facts
  ) skips
  CROSS JOIN LATERAL (SELECT private.recurring_restart_history(p_tenant,g.id,p_donor,true) AS history) links
  JOIN LATERAL (
    SELECT sum(t.amount_cents) AS total,jsonb_agg(jsonb_build_object(
      'line_id',l.id,'amount_cents',t.amount_cents,'is_fee_cover',l.is_fee_cover,
      'label',CASE WHEN l.is_fee_cover THEN 'Processing fee'
                   WHEN f.missionary_id IS NOT NULL THEN coalesce((
                     SELECT nullif(private.worker_public_name_in_tenant(p_tenant,m.id),'')
                     FROM public.missionaries m
                     JOIN public.parties party ON (party.tenant_id,party.id)=(m.tenant_id,m.party_id)
                     WHERE m.tenant_id=p_tenant AND m.id=f.missionary_id AND NOT party.do_not_publish),'Missionary support')
                   WHEN l.fund_id IS NOT NULL THEN coalesce(f.name,'Fund')
                   ELSE coalesce(private.worker_public_name_in_tenant(p_tenant,l.missionary_id),'Missionary support') END
    ) ORDER BY l.line_num) AS items
    FROM public.recurring_lines l
    LEFT JOIN public.funds f ON f.tenant_id=p_tenant AND f.id=l.fund_id
    JOIN LATERAL (
      SELECT coalesce(i.active_cents,v.amount_cents) AS amount_cents
      FROM public.recurring_line_terms v
      LEFT JOIN public.recurring_execution_legs x ON x.tenant_id=v.tenant_id AND x.cohort_id=c.id AND x.is_current
      LEFT JOIN public.recurring_item_bindings i ON i.tenant_id=v.tenant_id AND i.leg_id=x.id AND i.line_id=v.line_id AND i.is_current
      WHERE v.tenant_id=p_tenant AND v.group_id=g.id AND v.line_id=l.id AND v.by_kind='intake'
      ORDER BY v.version_num DESC LIMIT 1
    ) t ON true
    WHERE l.tenant_id=p_tenant AND l.group_id=g.id
  ) lines ON lines.total IS NOT NULL) r;
$$;

CREATE OR REPLACE FUNCTION private.create_legal_entity_with_starter_funds(
  p_tenant_id UUID,
  p_name TEXT,
  p_country_code TEXT DEFAULT 'US',
  p_currency TEXT DEFAULT 'usd',
  p_legal_name TEXT DEFAULT NULL
)
RETURNS TABLE (
  legal_entity_id UUID,
  fee_cover_fund_id UUID,
  starter_fund_id UUID
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_country TEXT;
  v_currency TEXT;
  v_legal_name TEXT;
  v_entity UUID;
  v_fee_fund UUID;
  v_starter_fund UUID;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'private: organization not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
     FROM public.tenants AS t
    WHERE t.id = p_tenant_id
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'private: organization not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_name IS NULL
     OR p_name ~ '^[[:space:]]|[[:space:]]$'
     OR pg_catalog.length(p_name) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'private: a valid legal entity name is required' USING ERRCODE = '22023';
  END IF;

  v_country := COALESCE(NULLIF(pg_catalog.upper(pg_catalog.btrim(p_country_code)), ''), 'US');
  v_currency := COALESCE(NULLIF(pg_catalog.lower(pg_catalog.btrim(p_currency)), ''), 'usd');
  v_legal_name := COALESCE(NULLIF(p_legal_name, ''), p_name);

  INSERT INTO public.legal_entities (tenant_id, name, country_code, currency, legal_name)
  VALUES (p_tenant_id, p_name, v_country, v_currency, v_legal_name)
  RETURNING id INTO v_entity;

  INSERT INTO public.funds (
    tenant_id,
    legal_entity_id,
    name,
    currency,
    system_purpose,
    fund_kind,
    public_visibility,
    restriction_class,
    is_active
  )
  VALUES (
    p_tenant_id,
    v_entity,
    'Processing Fee Fund',
    v_currency,
    'fee_cover',
    'system',
    'hidden',
    'unrestricted',
    true
  )
  RETURNING id INTO v_fee_fund;

  INSERT INTO public.funds (
    id,
    tenant_id,
    legal_entity_id,
    name,
    currency,
    fund_kind,
    public_visibility,
    restriction_class,
    is_active
  )
  VALUES (
    pg_catalog.md5(v_entity::TEXT || ':starter_org_fund')::UUID,
    p_tenant_id,
    v_entity,
    'General Fund',
    v_currency,
    'organization',
    'hidden',
    'unrestricted',
    true
  )
  RETURNING id INTO v_starter_fund;

  RETURN QUERY SELECT v_entity, v_fee_fund, v_starter_fund;
END;
$$;

UPDATE public.funds
   SET name = 'Processing Fee Fund'
 WHERE is_reserved_fee_cover
   AND name = 'Fee cover';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_card_fee_setting(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'payments.manage_account');

  RETURN private.checkout_card_fee(v_ctx.tenant_id) || pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'revision', COALESCE((
      SELECT c.revision
        FROM public.tenant_fee_cover_config AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.method = 'card'
    ), 0)
  );
END;
$$;

CREATE FUNCTION tenant_guard.set_card_fee_setting(
  p_tenant_id UUID,
  p_choice TEXT,
  p_rate_bps INTEGER,
  p_expected_revision BIGINT,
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
  v_reason TEXT;
  v_previous JSONB;
  v_saved JSONB;
  v_id UUID;
  v_revision BIGINT;
  v_changed BOOLEAN;
  v_payload JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'payments.manage_account');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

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

  IF (p_choice IN ('off', 'optional_opt_in', 'optional_opt_out')
      AND p_rate_bps BETWEEN 1 AND 500
      AND p_expected_revision >= 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'card_fee_setting_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'The choice is off, optional_opt_in or optional_opt_out, and the card rate is 1 to 500 basis points.';
  END IF;

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'card_fee_setting_reason_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A reason of 3 to 500 characters is required.';
  END IF;

  -- The row lock, or the unique key while there is no row yet, makes the second
  -- of two people who save at once wait, and then find another revision.
  PERFORM 1
     FROM public.tenant_fee_cover_config AS c
    WHERE c.tenant_id = v_ctx.tenant_id
      AND c.method = 'card'
      FOR UPDATE;
  v_previous := private.checkout_card_fee(v_ctx.tenant_id);

  IF p_expected_revision = 0 THEN
    INSERT INTO public.tenant_fee_cover_config AS c (tenant_id, method, enabled, rate_bps, mode, created_by)
    VALUES (
      v_ctx.tenant_id, 'card', p_choice <> 'off', p_rate_bps,
      CASE WHEN p_choice = 'off' THEN 'optional_opt_out' ELSE p_choice END,
      v_ctx.actor_id
    )
    ON CONFLICT (tenant_id, method) DO NOTHING
    RETURNING c.id, c.revision INTO v_id, v_revision;
  ELSE
    UPDATE public.tenant_fee_cover_config AS c
       SET enabled = p_choice <> 'off',
           rate_bps = p_rate_bps,
           mode = CASE WHEN p_choice = 'off' THEN c.mode ELSE p_choice END,
           revision = c.revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.method = 'card'
       AND c.revision = p_expected_revision
    RETURNING c.id, c.revision INTO v_id, v_revision;
  END IF;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'card_fee_setting_changed'
      USING ERRCODE = '40001',
            DETAIL = 'Somebody else saved this setting after it was read. Nothing was changed.';
  END IF;

  v_saved := private.checkout_card_fee(v_ctx.tenant_id);
  v_changed := v_saved IS DISTINCT FROM v_previous;
  v_payload := v_saved || pg_catalog.jsonb_build_object('reason', v_reason);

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
    'payments.card_fee.set',
    'tenant_fee_cover_config',
    v_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')), 'hex'
    )),
    pg_catalog.jsonb_build_object('revision', v_revision, 'changed', v_changed)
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
    'card_fee_setting_set',
    'tenant_fee_cover_config',
    v_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'previous', v_previous,
      'saved', v_saved,
      'revision', v_revision,
      'changed', v_changed,
      'reason_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')), 'hex'
      )
    )
  );

  RETURN v_saved || pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'revision', v_revision,
    'changed', v_changed
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_card_fee_setting(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.set_card_fee_setting(UUID, TEXT, INTEGER, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_card_fee_setting(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.set_card_fee_setting(UUID, TEXT, INTEGER, BIGINT, TEXT) TO authenticated;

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
  v_target RECORD;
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

      SELECT t.legal_entity_id, t.currency, t.standing
        INTO v_target
        FROM private.new_gift_target(
               p_tenant_id, (v_line.value ->> 'fund_id')::UUID, (v_line.value ->> 'missionary_id')::UUID
             ) AS t;

      IF v_target.standing = 'reserved' THEN
        RAISE EXCEPTION 'reserved_fund_line'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names the reserved fee-cover fund.', v_line.ordinality);
      END IF;
      IF (v_target.standing = 'open') IS NOT TRUE THEN
        RAISE EXCEPTION 'target_not_found'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
      END IF;
      IF v_entity IS NULL THEN
        v_entity := v_target.legal_entity_id;
        v_currency := v_target.currency;
      ELSIF v_entity <> v_target.legal_entity_id THEN
        RAISE EXCEPTION 'lines_span_entities'
          USING ERRCODE = '22023',
                DETAIL = 'A gift''s lines name targets of one legal entity.';
      END IF;
      v_sum := v_sum + (v_line.value ->> 'amount')::BIGINT;
    END LOOP;

    IF p_fee_cover * 100 > v_sum * 6 + 10000 THEN
      RAISE EXCEPTION 'fee_cover_out_of_range'
        USING ERRCODE = '22023',
              DETAIL = 'A fee cover is at most six percent of the donor''s lines plus 100 cents.';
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

    IF private.shown_card_fee_changed(p_tenant_id, p_fee_cover, p_contact -> 'shown_card_rate_bps') THEN
      RAISE EXCEPTION 'fee_changed'
        USING ERRCODE = '22023',
              DETAIL = private.checkout_card_fee(p_tenant_id)::TEXT;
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

CREATE OR REPLACE FUNCTION tenant_guard.check_signed_in_repeat_gift(p_tenant_id uuid, p_entry_surface text, p_client_key text, p_lines jsonb, p_fee_cover bigint, p_user_id uuid, p_provider jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_target RECORD;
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
      AND p_entry_surface = 'donor_account'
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

  IF private.lock_donor_assignment(p_tenant_id, p_user_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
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
    SELECT t.legal_entity_id, t.currency, t.standing
      INTO v_target
      FROM private.new_gift_target(
             p_tenant_id, (v_line.value ->> 'fund_id')::UUID, (v_line.value ->> 'missionary_id')::UUID
           ) AS t;
    IF v_target.standing = 'reserved' THEN
      RAISE EXCEPTION 'reserved_fund_line'
        USING ERRCODE = '22023',
              DETAIL = pg_catalog.format('Line %s names the reserved fee-cover fund.', v_line.ordinality);
    END IF;
    IF (v_target.standing = 'open') IS NOT TRUE THEN
      RAISE EXCEPTION 'target_not_found'
        USING ERRCODE = '22023',
              DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
    END IF;
    IF v_entity IS NULL THEN
      v_entity := v_target.legal_entity_id;
      v_currency := v_target.currency;
    ELSIF v_entity <> v_target.legal_entity_id THEN
      RAISE EXCEPTION 'lines_span_entities'
        USING ERRCODE = '22023',
              DETAIL = 'A gift''s lines name targets of one legal entity.';
    END IF;
    v_sum := v_sum + (v_line.value ->> 'amount')::BIGINT;
  END LOOP;

  IF p_fee_cover * 100 > v_sum * 6 + 10000 THEN
    RAISE EXCEPTION 'fee_cover_out_of_range'
      USING ERRCODE = '22023',
            DETAIL = 'A fee cover is at most six percent of the donor''s lines plus 100 cents.';
  END IF;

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
  v_pred uuid;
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
    p_pm,p_anon,v_code,p_contact - '{shown_terms,shown_card_rate_bps}'::text[] #- '{restart,known}',p_actor,p_cadence)::text,'UTF8')),'hex');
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
  IF p_contact ? 'restart' THEN
    v_pred := private.lock_restarted_gift(p_tenant_id,v_user,p_contact->'restart',p_lines);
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
    -- The lock comes first, so that a close that was under way is seen.
    PERFORM f.id FROM public.funds f
     WHERE f.tenant_id=p_tenant_id AND f.id=(v_line->>'fund_id')::uuid FOR SHARE;
    SELECT t.legal_entity_id INTO v_target_entity
      FROM private.new_gift_target(p_tenant_id,(v_line->>'fund_id')::uuid,(v_line->>'missionary_id')::uuid) t
     WHERE t.standing='open';
    IF v_target_entity IS NULL THEN
      RAISE EXCEPTION 'target_not_found' USING ERRCODE='22023';
    END IF;
    IF v_entity <> v_target_entity THEN
      RAISE EXCEPTION 'lines_span_entities' USING ERRCODE='22023';
    END IF;
    v_entity := v_target_entity;
    v_total := v_total+(v_line->>'amount')::bigint;
  END LOOP;
  IF v_total NOT BETWEEN 50 AND 99999999 OR p_fee*100>(v_total-p_fee)*6+10000 THEN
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
  IF private.shown_card_fee_changed(p_tenant_id,p_fee,p_contact->'shown_card_rate_bps') THEN
    RAISE EXCEPTION 'fee_changed' USING ERRCODE='22023',
      DETAIL=private.checkout_card_fee(p_tenant_id)::text;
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
     key_digest,req_digest,needs_proof,commitment_status,commitment_revision,pred_group_id)
  VALUES (p_tenant_id,v_group,v_entity,v_binding.id,v_binding.account,false,'usd','monthly',
          p_fee>0,'card',p_anon,v_site,p_surface,v_source,CASE WHEN v_source IS NULL THEN v_code END,
          v_key,v_digest,false,'pending',1,v_pred);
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
  v_held_monthly BOOLEAN;
  v_active BOOLEAN;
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

  v_active := private.share_lock_tenant(p_tenant_id) = 'active';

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
  SELECT t.standing = 'open'
    INTO v_live
    FROM private.new_gift_target(p_tenant_id, v_fund, v_worker) AS t
   WHERE t.standing <> 'reserved';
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
  -- begin_recurring_gift stores its key in another form, with the login in it.
  v_held_monthly := false;
  IF v_live IS FALSE AND v_key IS NOT NULL AND p_step IN ('config', 'limit') THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.recurring_groups AS g
        JOIN public.recurring_lines AS l
          ON l.tenant_id = g.tenant_id
         AND l.group_id = g.id
       WHERE g.tenant_id = p_tenant_id
         AND g.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
               'login:' || v_user::TEXT || ':' || (p_request ->> 'key'), 'UTF8')), 'hex')
         AND l.line_num = 1
         AND ((v_fund IS NOT NULL AND l.fund_id = v_fund)
              OR (v_worker IS NOT NULL AND l.missionary_id = v_worker))
    ) INTO v_held_monthly;
  END IF;
  IF v_live IS NOT TRUE
     AND (v_live IS NULL OR NOT (v_held OR v_held_monthly)
          OR p_step NOT IN ('config','limit','check','begin','checked_begin')) THEN
    RAISE EXCEPTION 'target_not_found'
      USING ERRCODE = '22023',
            DETAIL = 'The designation is not an active fund or worker of an organization.';
  END IF;

  -- Asked after the target, so that a closed target of a suspended organization
  -- answers as one that does not exist.
  IF v_active IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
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
    -- A Fund can start or stop standing for a missionary between statements.
    -- Read its recipient and words under the same snapshot.
    SELECT c.connected_account_id, c.way_back_host, c.recipient_name,
           CASE WHEN v_live THEN private.checkout_terms_for(p_tenant_id, p_request -> 'targets')
                ELSE '[]'::JSONB END AS fund_terms
      INTO v_config
      FROM private.giving_config_for(
             p_tenant_id, p_request -> 'targets', v_site, CASE WHEN v_live IS NOT TRUE THEN COALESCE(v_fund, v_worker) END,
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
      'card_fee', private.checkout_card_fee(p_tenant_id),
      'fund_terms', v_config.fund_terms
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

CREATE FUNCTION public.read_card_fee_setting(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_card_fee_setting(p_tenant_id);
$$;

CREATE FUNCTION public.set_card_fee_setting(
  p_tenant_id UUID,
  p_choice TEXT,
  p_rate_bps INTEGER,
  p_expected_revision BIGINT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_card_fee_setting(p_tenant_id, p_choice, p_rate_bps, p_expected_revision, p_reason);
$$;

ALTER FUNCTION public.read_card_fee_setting(UUID) OWNER TO postgres;
ALTER FUNCTION public.set_card_fee_setting(UUID, TEXT, INTEGER, BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_card_fee_setting(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_card_fee_setting(UUID, TEXT, INTEGER, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_card_fee_setting(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_card_fee_setting(UUID, TEXT, INTEGER, BIGINT, TEXT) TO authenticated;

COMMIT;
