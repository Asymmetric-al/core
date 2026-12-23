-- EXPAND-EXCEPTION: The REVOKE CREATE statement removes only this transaction's temporary CREATE grant on the tenant_guard schema. Five functions are replaced in place with their signature, owner and grants, and one trigger with a wider condition, so the running release still works. issue=AL-696
-- AL-696: staff close every kind of fund, not only an organization fund.
--
-- 1. The trigger require_settled_fund_commitments fires for every fund but a
--    system fund. Its function is unchanged: no fund closes while a monthly
--    gift names it or collected money waits. It changes in the same
--    transaction as the command, so no kind can close without it.
-- 2. tenant_guard.close_organization_fund accepts organization, missionary,
--    project, campaign and other funds. A system fund stays refused, now with a
--    sentence staff can read, as is a fund that is already closed. The answer
--    leaves out the name and note of a worker's fund, which can hold a withheld
--    name, and the restriction class of the other kinds, which nobody chose.
-- 3. A closed fund of any of these kinds counts as closed where only a closed
--    organization fund did (ADR-0124):
--    private.check_publish_worker_safety refuses to publish a gift to it and
--    locks every fund a page names; public.web_studio_fund_subject does not
--    offer it to bind; private.unavailable_site_funds takes its Give links off
--    a live page and reports it to Web Studio; and
--    tenant_guard.adopt_recurring_invoice_case puts a late monthly payment,
--    collected before the stop, on the closed fund it was given to.
--    In Web Studio "hidden" still counts only for an organization fund.
--    Checkout, monthly sign-up and corrections refuse a hidden fund of any
--    kind, as before.
--
-- public.read_public_project_frame is not replaced. It returns the card of a
-- closed fund of another kind, and the page leaves out the Give button because
-- checkout refuses the fund.
--
-- Locks. SHARE ROW EXCLUSIVE on public.funds for the trigger, taken first and
-- NOWAIT, so nothing queues behind this file while it waits. Reads go on; writes
-- wait until COMMIT. When the table is in use, the file sleeps 0.10 to 0.25
-- seconds and tries again, 40 times at most. Then it stops with 55P03
-- al696_close_every_fund_busy, having changed nothing, and can be run again.
--
-- Recovery. Running this file twice gives the same result. It has committed when
-- this read-only check is true: SELECT pg_catalog.pg_get_triggerdef(t.oid) LIKE
-- '%<> ''system''%' FROM pg_catalog.pg_trigger AS t WHERE t.tgrelid =
-- 'public.funds'::regclass AND t.tgname = 'require_settled_fund_commitments';
--
-- Down: rollback_20270326020000_al696_close_every_fund.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.funds IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'al696_close_every_fund_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held public.funds on each of 40 tries; this file holds no lock and changed nothing.',
                HINT = 'Run the file again.';
      END IF;
      RAISE NOTICE 'al696_lock_retry try=%', v_try;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

CREATE OR REPLACE TRIGGER require_settled_fund_commitments
  BEFORE UPDATE OF is_active ON public.funds
  FOR EACH ROW WHEN (OLD.fund_kind <> 'system' AND OLD.is_active AND NEW.is_active IS NOT TRUE)
  EXECUTE FUNCTION private.require_settled_fund_commitments();

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.close_organization_fund(
  p_tenant_id UUID,
  p_fund_id UUID,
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
  v_reason_visible_len INTEGER;
  v_fund RECORD;
  v_pin_removed BOOLEAN;
  v_remaining_ids UUID[];
  v_idx INTEGER;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_before JSONB;
  v_after JSONB;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');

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

  v_capability_held := 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  IF p_fund_id IS NULL THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  v_reason := private.normalize_fund_text(p_reason);
  v_reason_visible_len := pg_catalog.char_length(
    pg_catalog.regexp_replace(COALESCE(v_reason, ''), E'[\u200B\u200C\u200D\u2060\uFEFF]', '', 'g')
  );
  IF v_reason IS NULL
     OR v_reason_visible_len < 3
     OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'fund_close_reason_required'
      USING ERRCODE = '22023',
            DETAIL = 'A non-blank reason of 3 to 500 characters is required to close a fund.';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('org_fund_pins:' || v_ctx.tenant_id::TEXT, 0)
  );

  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = v_ctx.tenant_id
      AND (f.shortcut_rank IS NOT NULL OR f.id = p_fund_id)
    ORDER BY f.id
      FOR UPDATE;

  SELECT f.id,
         f.tenant_id,
         f.legal_entity_id,
         f.name,
         f.currency,
         f.fund_kind,
         f.missionary_id,
         f.public_visibility,
         f.restriction_class,
         f.public_note,
         f.is_active,
         f.is_reserved_fee_cover,
         f.shortcut_rank,
         f.created_at,
         f.updated_at
    INTO v_fund
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_fund.fund_kind = 'system' OR v_fund.is_reserved_fee_cover THEN
    RAISE EXCEPTION 'Core uses this fund itself, so it cannot be closed.'
      USING ERRCODE = '23514',
            HINT = 'fund_not_closable';
  END IF;

  IF v_fund.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'This fund is already closed.'
      USING ERRCODE = '23514',
            HINT = 'fund_already_closed';
  END IF;

  v_pin_removed := v_fund.shortcut_rank IS NOT NULL;
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.funds AS f
     SET is_active = false,
         shortcut_rank = NULL,
         updated_at = v_now
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id;

  SELECT COALESCE(pg_catalog.array_agg(f.id ORDER BY f.shortcut_rank ASC), ARRAY[]::UUID[])
    INTO v_remaining_ids
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.shortcut_rank IS NOT NULL;

  IF v_pin_removed AND COALESCE(pg_catalog.cardinality(v_remaining_ids), 0) > 0 THEN
    FOR v_idx IN 1 .. pg_catalog.cardinality(v_remaining_ids) LOOP
      UPDATE public.funds AS f
         SET shortcut_rank = v_idx::SMALLINT,
             updated_at = v_now
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.id = v_remaining_ids[v_idx];
    END LOOP;
  END IF;

  v_before := pg_catalog.jsonb_build_object(
    'is_active', v_fund.is_active,
    'public_visibility', v_fund.public_visibility,
    'shortcut_rank', v_fund.shortcut_rank
  );
  v_after := pg_catalog.jsonb_build_object(
    'is_active', false,
    'public_visibility', v_fund.public_visibility,
    'shortcut_rank', NULL
  );

  v_payload := pg_catalog.jsonb_build_object(
    'fund_id', p_fund_id,
    'reason', v_reason,
    'pin_removed', v_pin_removed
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
    v_profile_id,
    'contributions.organization_fund.close',
    'fund',
    p_fund_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'before', v_before,
      'after', v_after,
      'pin_removed', v_pin_removed,
      'remaining_shortcut_fund_ids', v_remaining_ids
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
    'organization_fund_closed',
    'fund',
    p_fund_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', p_fund_id,
      'reason', v_reason,
      'reason_sha256', v_reason_digest,
      'pin_removed', v_pin_removed,
      'previous_shortcut_rank', v_fund.shortcut_rank,
      'remaining_shortcut_fund_ids', v_remaining_ids,
      'before', v_before,
      'after', v_after
    )
  );

  -- The name and note of a worker's fund are free text and can hold a withheld
  -- name. Only an organization fund's class was chosen by a person.
  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'id', v_fund.id,
    'legal_entity_id', v_fund.legal_entity_id,
    'name', CASE WHEN v_fund.missionary_id IS NULL THEN v_fund.name END,
    'currency', v_fund.currency,
    'fund_kind', v_fund.fund_kind,
    'public_visibility', v_fund.public_visibility,
    'restriction_class', CASE WHEN v_fund.fund_kind = 'organization' THEN v_fund.restriction_class END,
    'public_note', CASE WHEN v_fund.missionary_id IS NULL THEN v_fund.public_note END,
    'is_active', false,
    'shortcut_rank', NULL,
    'pin_removed', v_pin_removed,
    'remaining_shortcut_fund_ids', v_remaining_ids,
    'created_at', v_fund.created_at,
    'updated_at', v_now
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.adopt_recurring_invoice_case(p_tenant uuid, p_case uuid, p_lines jsonb, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  ctx tenant_guard.command_context;
  v_reason text;
  g record;
  v_ctrl_state text;
  inv record;
  k record;
  v_line jsonb;
  v_line_id uuid;
  v_seen uuid[];
  v_funds uuid[];
  v_eligible integer;
  v_lines jsonb;
  v_total bigint;
  v_fund uuid;
  v_worker uuid;
  v_fee boolean;
  v_submitted_fee jsonb;
  v_paid_fee jsonb;
  v_cents bigint;
  v_event_name text;
  v_giver_holds jsonb;
  v_gift jsonb;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant, 'contributions.use_provider_actions');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Select an assignment' USING ERRCODE = '42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(ctx, 'contributions.use_provider_actions');
  v_seen := ARRAY[]::uuid[];
  v_funds := ARRAY[]::uuid[];
  v_lines := '[]'::jsonb;
  v_total := 0;

  v_reason := pg_catalog.btrim(p_reason);
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'A reason of 3 to 500 characters is required' USING ERRCODE = '22023';
  END IF;

  SELECT x.id, x.donor_id, x.legal_entity_id, x.cover_fees
    INTO g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = (
       SELECT i.group_id
         FROM public.recurring_invoice_cases AS c
         JOIN public.recurring_invoices AS i ON i.tenant_id = c.tenant_id AND i.id = c.inv_row_id
        WHERE c.tenant_id = p_tenant
          AND c.id = p_case)
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Case unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT y.ctrl_state
    INTO STRICT v_ctrl_state
    FROM public.recurring_cohorts AS y
    JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
    JOIN public.recurring_invoices AS i ON i.tenant_id = z.tenant_id AND i.leg_id = z.id
    JOIN public.recurring_invoice_cases AS c ON c.tenant_id = i.tenant_id AND c.inv_row_id = i.id
   WHERE c.tenant_id = p_tenant
     AND c.id = p_case
     FOR SHARE OF y;

  SELECT i.id, i.pi_id, i.donation_id, i.occurrence_id
    INTO STRICT inv
    FROM public.recurring_invoices AS i
    JOIN public.recurring_invoice_cases AS c ON c.tenant_id = i.tenant_id AND c.inv_row_id = i.id
   WHERE c.tenant_id = p_tenant
     AND c.id = p_case
     FOR NO KEY UPDATE OF i;

  SELECT c.id, c.kind, c.event_id, c.paid_cents, c.currency, c.resolved_at, c.res_outcome, c.adopted_id
    INTO STRICT k
    FROM public.recurring_invoice_cases AS c
   WHERE c.tenant_id = p_tenant
     AND c.id = p_case
     FOR NO KEY UPDATE;

  IF k.res_outcome = 'adopted' THEN
    v_gift := pg_catalog.jsonb_build_object(
      'case_id', k.id,
      'donation_id', k.adopted_id,
      'staged_gift_id', (SELECT s.id FROM public.staged_gifts AS s
                          WHERE s.tenant_id = p_tenant AND s.donation_id = k.adopted_id));

    -- The immutable intake stores destinations and amounts, not recurring
    -- line ids. Compare their multisets, retaining the fee flag and duplicates.
    RETURN (
      SELECT v_gift || CASE
        WHEN pg_catalog.count(*) = pg_catalog.count(DISTINCT s.id)
         AND pg_catalog.jsonb_agg(s.allocation ORDER BY s.allocation) = (
           SELECT pg_catalog.jsonb_agg(r.allocation ORDER BY r.allocation)
             FROM (
               SELECT pg_catalog.jsonb_build_array(d.fund_id, d.missionary_id, d.is_fee_cover, d.amount) AS allocation
                 FROM public.donation_intake_lines AS d
                WHERE d.tenant_id = p_tenant AND d.donation_id = k.adopted_id
             ) AS r)
        THEN pg_catalog.jsonb_build_object('outcome', 'already_adopted')
        ELSE pg_catalog.jsonb_build_object('outcome', 'allocation_conflict', 'recorded_lines', (
          SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'line_id', (SELECT l.id FROM public.recurring_lines AS l
                         WHERE l.tenant_id = p_tenant AND l.group_id = g.id
                           AND l.fund_id IS NOT DISTINCT FROM d.fund_id
                           AND l.missionary_id IS NOT DISTINCT FROM d.missionary_id
                           AND l.is_fee_cover = d.is_fee_cover
                         ORDER BY l.line_num LIMIT 1),
            'amount_cents', d.amount) ORDER BY d.line_number)
            FROM public.donation_intake_lines AS d
           WHERE d.tenant_id = p_tenant AND d.donation_id = k.adopted_id))
      END
      FROM (
        SELECT l.id,
               pg_catalog.jsonb_build_array(l.fund_id, l.missionary_id, l.is_fee_cover, x.value -> 'amount_cents') AS allocation
          FROM pg_catalog.jsonb_array_elements(
            CASE WHEN pg_catalog.jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]'::jsonb END
          ) AS x
          LEFT JOIN public.recurring_lines AS l
            ON l.tenant_id = p_tenant AND l.group_id = g.id
           AND l.id::text = pg_catalog.lower(x.value ->> 'line_id')
      ) AS s
    );
  END IF;

  IF k.resolved_at IS NOT NULL
     OR v_ctrl_state NOT IN ('managed', 'control_lost')
     OR k.kind NOT IN ('amount_mismatch', 'unexpected_period')
     OR inv.donation_id IS NOT NULL
     OR inv.pi_id IS NULL
     OR k.paid_cents <= 0 THEN
    RAISE EXCEPTION 'Case is unavailable for adoption' USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.jsonb_typeof(p_lines) IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_lines) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid staff allocation' USING ERRCODE = '22023';
  END IF;

  FOR v_line IN SELECT x.value FROM pg_catalog.jsonb_array_elements(p_lines) AS x LOOP
    IF (pg_catalog.jsonb_typeof(v_line) = 'object'
        AND v_line - ARRAY['line_id', 'amount_cents'] = '{}'::jsonb
        AND pg_catalog.jsonb_typeof(v_line -> 'line_id') = 'string'
        AND (v_line ->> 'line_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        AND pg_catalog.jsonb_typeof(v_line -> 'amount_cents') = 'number'
        AND (v_line ->> 'amount_cents') ~ '^[1-9][0-9]{0,14}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid staff allocation' USING ERRCODE = '22023';
    END IF;
    v_line_id := (v_line ->> 'line_id')::uuid;
    v_cents := (v_line ->> 'amount_cents')::bigint;
    SELECT l.fund_id, l.missionary_id, l.is_fee_cover
      INTO v_fund, v_worker, v_fee
      FROM public.recurring_lines AS l
     WHERE l.tenant_id = p_tenant
       AND l.group_id = g.id
       AND l.legal_entity_id = g.legal_entity_id
       AND l.id = v_line_id
       FOR SHARE;
    IF NOT FOUND OR v_line_id = ANY(v_seen) THEN
      RAISE EXCEPTION 'Allocation target unavailable' USING ERRCODE = '22023';
    END IF;
    v_seen := pg_catalog.array_append(v_seen, v_line_id);
    IF v_fee THEN
      PERFORM f.id FROM public.funds AS f
       WHERE f.tenant_id = p_tenant AND f.legal_entity_id = g.legal_entity_id
         AND f.id = v_fund AND f.is_reserved_fee_cover AND f.currency = k.currency
       FOR SHARE;
      IF NOT FOUND OR NOT g.cover_fees THEN
        RAISE EXCEPTION 'Fee cover target unavailable' USING ERRCODE = '22023';
      END IF;
      v_submitted_fee := pg_catalog.jsonb_build_object(
        'line_id', v_line_id, 'fund_id', v_fund, 'amount_cents', v_cents);
    ELSIF v_fund IS NOT NULL AND v_fund <> ALL(v_funds) THEN
      v_funds := pg_catalog.array_append(v_funds, v_fund);
    END IF;
    v_total := v_total + v_cents;
    v_lines := v_lines || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'line_id', v_line_id, 'fund_id', v_fund, 'missionary_id', v_worker,
      'is_fee_cover', v_fee, 'amount', v_cents));
  END LOOP;

  IF v_total <> k.paid_cents THEN
    RAISE EXCEPTION 'Allocations must equal the collected amount' USING ERRCODE = '22023';
  END IF;

  -- A closed fund is never a new choice. The stop had to precede closure,
  -- so a payment before that stop is historical even if reported later.
  -- The fund's updated_at alone can move when someone edits its details.
  PERFORM f.id FROM public.funds AS f
   WHERE f.tenant_id = p_tenant AND f.legal_entity_id = g.legal_entity_id
     AND f.id = ANY(v_funds) AND f.currency = k.currency
     AND NOT f.is_reserved_fee_cover
     AND ((f.is_active AND f.public_visibility <> 'hidden')
       OR (NOT f.is_active AND f.fund_kind <> 'system' AND k.kind = 'amount_mismatch' AND EXISTS (
       SELECT FROM public.recurring_invoices AS i
       JOIN public.recurring_groups AS stopped ON stopped.tenant_id = i.tenant_id AND stopped.id = i.group_id
       JOIN public.recurring_invoice_effects AS fx ON fx.tenant_id = i.tenant_id AND fx.inv_row_id = i.id
         AND (fx.provider_account_id, fx.livemode, fx.invoice_id) = (i.provider_account_id, i.livemode, i.invoice_id)
       JOIN (
         SELECT e.tenant_id, e.id,
                e.raw_payload #> '{data,object,lines,data}' AS items,
                e.raw_payload #> '{data,object,lines,has_more}' AS has_more,
                e.raw_payload #>> '{data,object,status_transitions,paid_at}' AS paid_at
           FROM public.stripe_connect_events AS e
       ) AS evidence ON evidence.tenant_id = fx.tenant_id AND evidence.id = fx.event_id
       WHERE i.tenant_id = p_tenant AND i.id = inv.id AND i.group_id = g.id AND i.currency = k.currency
         AND fx.event_id = k.event_id AND fx.effect_kind = 'paid' AND fx.amount_cents = k.paid_cents
         AND stopped.ended_at <= f.updated_at
         AND CASE WHEN evidence.paid_at IS NULL THEN fx.provider_at
                  WHEN evidence.paid_at ~ '^[1-9][0-9]{0,10}$'
                  THEN pg_catalog.to_timestamp(evidence.paid_at::double precision)
             END < pg_catalog.date_trunc('second', stopped.ended_at)
         AND evidence.has_more = 'false'::jsonb
         -- Require a bijection between the complete paid items and the
         -- submitted split, using the destinations sealed for this invoice.
         AND CASE WHEN pg_catalog.jsonb_typeof(evidence.items) = 'array' THEN (
           SELECT pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(evidence.items)
              AND pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(v_lines)
             FROM pg_catalog.jsonb_array_elements(evidence.items) AS item
             JOIN public.recurring_item_bindings AS b
               ON b.tenant_id = i.tenant_id AND b.leg_id = i.leg_id
              AND b.item_id = item.value #>> '{parent,subscription_item_details,subscription_item}'
             JOIN public.recurring_line_terms AS term
               ON term.tenant_id = i.tenant_id AND term.group_id = i.group_id AND term.line_id = b.line_id
              AND term.term_rev = (
                SELECT pg_catalog.max(t.term_rev)
                  FROM public.recurring_line_terms AS t
                 WHERE t.tenant_id = i.tenant_id AND t.group_id = i.group_id
                   AND t.line_id = b.line_id AND t.term_rev <= i.term_rev
              )
            WHERE item.value ->> 'currency' = k.currency
              AND v_lines @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'line_id', b.line_id, 'fund_id', term.fund_id, 'missionary_id', term.missionary_id,
                'is_fee_cover', term.is_fee_cover, 'amount', item.value -> 'amount'))
         ) END
     )))
   ORDER BY f.id FOR SHARE;
  GET DIAGNOSTICS v_eligible = ROW_COUNT;
  IF v_eligible <> pg_catalog.cardinality(v_funds) THEN
    RAISE EXCEPTION 'Allocation target unavailable' USING ERRCODE = '22023';
  END IF;

  SELECT e.stripe_event_id, e.processing_outcome -> 'fee_cover',
         CASE WHEN pg_catalog.jsonb_typeof(e.processing_outcome -> 'giver_holds') = 'array'
              THEN e.processing_outcome -> 'giver_holds' ELSE '[]'::jsonb END
    INTO v_event_name, v_paid_fee, v_giver_holds
    FROM public.stripe_connect_events AS e
   WHERE e.tenant_id = p_tenant
     AND e.id = k.event_id;

  IF g.cover_fees AND (v_submitted_fee IS NULL OR v_submitted_fee IS DISTINCT FROM v_paid_fee) THEN
    RAISE EXCEPTION 'Fee cover must match the verified invoice line' USING ERRCODE = '22023';
  END IF;

  v_gift := private.recurring_gift(p_tenant, g.id, v_lines, k.paid_cents, k.currency, inv.pi_id, g.donor_id,
    v_event_name, COALESCE(v_giver_holds, '[]'::jsonb) || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'reason', 'provider_adoption_review',
      'details', pg_catalog.jsonb_build_object('case_id', k.id, 'event_id', k.event_id))));

  UPDATE public.recurring_invoice_cases AS c
     SET resolved_at = pg_catalog.clock_timestamp(),
         res_outcome = 'adopted',
         res_user_id = ctx.actor_id,
         res_assignment_id = ctx.assignment_id,
         res_reason = v_reason,
         adopted_id = (v_gift ->> 'donation_id')::uuid,
         updated_at = pg_catalog.clock_timestamp()
   WHERE c.tenant_id = p_tenant
     AND c.id = k.id;

  UPDATE public.recurring_invoices AS i
     SET donation_id = (v_gift ->> 'donation_id')::uuid,
         invoice_status = 'paid',
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_tenant
     AND i.id = inv.id;

  UPDATE public.recurring_occurrences AS o
     SET status = 'paid',
         updated_at = pg_catalog.clock_timestamp()
   WHERE o.tenant_id = p_tenant
     AND o.id = inv.occurrence_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant, ctx.actor_id, 'recurring_invoice_case_adopted', 'recurring_invoice_case', k.id::text,
    pg_catalog.jsonb_build_object('donation_id', v_gift -> 'donation_id', 'assignment_id', ctx.assignment_id));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'adopted',
    'case_id', k.id,
    'donation_id', v_gift -> 'donation_id',
    'staged_gift_id', v_gift -> 'staged_gift_id');
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.check_publish_worker_safety(
  p_tenant_id UUID,
  p_worker_ids UUID[],
  p_fund_ids UUID[],
  p_reach TEXT
)
RETURNS UUID[]
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_clean_funds UUID[];
  v_closed_or_hidden_fund UUID;
  v_direct_workers UUID[];
  v_found_funds BIGINT;
  v_fund_workers UUID[];
  v_all_workers UUID[];
  v_found_workers BIGINT;
  v_missing_fund UUID;
  v_missing_worker UUID;
  v_no_party_worker UUID;
  v_ref_detail TEXT;
  v_party RECORD;
BEGIN
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT f_id ORDER BY f_id), '{}'::UUID[])
    INTO v_clean_funds
    FROM pg_catalog.unnest(COALESCE(p_fund_ids, '{}'::UUID[])) AS u(f_id)
   WHERE f_id IS NOT NULL;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w_id ORDER BY w_id), '{}'::UUID[])
    INTO v_direct_workers
    FROM pg_catalog.unnest(COALESCE(p_worker_ids, '{}'::UUID[])) AS u(w_id)
   WHERE w_id IS NOT NULL;

  IF pg_catalog.cardinality(v_clean_funds) > 0 THEN
    SELECT pg_catalog.count(*),
           COALESCE(pg_catalog.array_agg(DISTINCT f.missionary_id) FILTER (WHERE f.missionary_id IS NOT NULL), '{}'::UUID[])
      INTO v_found_funds, v_fund_workers
      FROM (
        SELECT f0.id, f0.missionary_id
          FROM public.funds AS f0
         WHERE f0.tenant_id = p_tenant_id
           AND f0.id = ANY (v_clean_funds)
           AND f0.system_purpose IS NULL
         ORDER BY f0.id
      ) AS f;
    IF v_found_funds <> pg_catalog.cardinality(v_clean_funds) THEN
      SELECT u.f_id
        INTO v_missing_fund
        FROM pg_catalog.unnest(v_clean_funds) AS u(f_id)
       WHERE NOT EXISTS (
         SELECT 1
           FROM public.funds AS f0
          WHERE f0.tenant_id = p_tenant_id
            AND f0.id = u.f_id
            AND f0.system_purpose IS NULL
       )
       ORDER BY u.f_id
       LIMIT 1;
      RAISE EXCEPTION 'Referenced fund is not available in this organization'
        USING ERRCODE = '42501',
              HINT = 'fund_unavailable',
              DETAIL = 'fund_id=' || v_missing_fund::TEXT;
    END IF;
    PERFORM 1
       FROM public.funds AS f0
      WHERE f0.tenant_id = p_tenant_id
        AND f0.id = ANY (v_clean_funds)
        AND f0.fund_kind <> 'system'
      ORDER BY f0.id
        FOR KEY SHARE;
    SELECT f0.id
      INTO v_closed_or_hidden_fund
      FROM public.funds AS f0
     WHERE f0.tenant_id = p_tenant_id
       AND f0.id = ANY (v_clean_funds)
       AND f0.fund_kind <> 'system'
       AND (f0.is_active IS NOT TRUE
            OR (f0.fund_kind = 'organization' AND f0.public_visibility = 'hidden'))
     ORDER BY f0.id
     LIMIT 1;
    IF v_closed_or_hidden_fund IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot publish a page that gives to a closed or hidden fund'
        USING ERRCODE = '42501',
              HINT = 'fund_closed_or_hidden',
              DETAIL = 'fund_id=' || v_closed_or_hidden_fund::TEXT;
    END IF;
  ELSE
    v_fund_workers := '{}'::UUID[];
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w_id ORDER BY w_id), '{}'::UUID[])
    INTO v_all_workers
    FROM pg_catalog.unnest(v_direct_workers || v_fund_workers) AS u(w_id)
   WHERE w_id IS NOT NULL;

  IF pg_catalog.cardinality(v_all_workers) = 0 THEN
    RETURN '{}'::UUID[];
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_found_workers
    FROM public.missionaries AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = ANY (v_all_workers);
  IF v_found_workers <> pg_catalog.cardinality(v_all_workers) THEN
    SELECT u.w_id
      INTO v_missing_worker
      FROM pg_catalog.unnest(v_all_workers) AS u(w_id)
     WHERE NOT EXISTS (
       SELECT 1
         FROM public.missionaries AS m0
        WHERE m0.tenant_id = p_tenant_id
          AND m0.id = u.w_id
     )
     ORDER BY u.w_id
     LIMIT 1;
    RAISE EXCEPTION 'Referenced missionary is not available in this organization'
      USING ERRCODE = '42501',
            HINT = 'worker_unavailable',
            DETAIL = 'worker_id=' || v_missing_worker::TEXT;
  END IF;

  FOR v_party IN
    SELECT p.id, p.security_level, p.security_level_source, p.do_not_publish
      FROM public.parties AS p
     WHERE p.tenant_id = p_tenant_id
       AND p.id IN (
         SELECT m.party_id
           FROM public.missionaries AS m
          WHERE m.tenant_id = p_tenant_id
            AND m.id = ANY (v_all_workers)
            AND m.party_id IS NOT NULL
       )
     ORDER BY p.id
       FOR SHARE
  LOOP
    IF v_party.do_not_publish IS TRUE
       OR v_party.security_level_source = 'unreviewed_default'
       OR (p_reach = 'listed' AND v_party.security_level IN ('restricted', 'high_risk')) THEN
      SELECT COALESCE(
        (
          SELECT 'worker_id=' || m.id::TEXT
            FROM public.missionaries AS m
           WHERE m.tenant_id = p_tenant_id
             AND m.party_id = v_party.id
             AND m.id = ANY (v_direct_workers)
           ORDER BY m.id
           LIMIT 1
        ),
        (
          SELECT 'fund_id=' || f.id::TEXT
            FROM public.funds AS f
            JOIN public.missionaries AS m
              ON m.tenant_id = f.tenant_id
             AND m.id = f.missionary_id
           WHERE f.tenant_id = p_tenant_id
             AND f.id = ANY (v_clean_funds)
             AND m.party_id = v_party.id
           ORDER BY f.id
           LIMIT 1
        ),
        (
          SELECT 'worker_id=' || m.id::TEXT
            FROM public.missionaries AS m
           WHERE m.tenant_id = p_tenant_id
             AND m.party_id = v_party.id
             AND m.id = ANY (v_all_workers)
           ORDER BY m.id
           LIMIT 1
        )
      ) INTO v_ref_detail;
    END IF;
    IF v_party.do_not_publish IS TRUE THEN
      RAISE EXCEPTION 'Cannot publish a worker marked do not publish'
        USING ERRCODE = '42501', HINT = 'worker_do_not_publish', DETAIL = v_ref_detail;
    END IF;
    IF v_party.security_level_source = 'unreviewed_default' THEN
      RAISE EXCEPTION 'Confirm or change the worker security level before publishing'
        USING ERRCODE = '42501', HINT = 'worker_unreviewed_security_level', DETAIL = v_ref_detail;
    END IF;
    IF p_reach = 'listed' AND v_party.security_level IN ('restricted', 'high_risk') THEN
      RAISE EXCEPTION 'Restricted and high-risk workers cannot be published as listed'
        USING ERRCODE = '42501', HINT = 'worker_listed_restricted', DETAIL = v_ref_detail;
    END IF;
  END LOOP;

  SELECT m.id
    INTO v_no_party_worker
    FROM public.missionaries AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = ANY (v_all_workers)
     AND m.party_id IS NULL
   ORDER BY m.id
   LIMIT 1;
  IF v_no_party_worker IS NOT NULL THEN
    RAISE EXCEPTION 'Referenced missionary has no safety record'
      USING ERRCODE = '42501',
            HINT = 'worker_no_party',
            DETAIL = 'worker_id=' || v_no_party_worker::TEXT;
  END IF;

  RETURN v_all_workers;
END;
$$;

CREATE OR REPLACE FUNCTION public.web_studio_fund_subject(
  p_tenant_id UUID,
  p_fund_id UUID
)
RETURNS TABLE (
  id UUID,
  public_name TEXT,
  public_description TEXT,
  is_active BOOLEAN,
  missionary_id UUID,
  worker_security_level TEXT,
  worker_security_level_source TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.id,
         CASE
           WHEN f.missionary_id IS NOT NULL
                AND p.security_level IN ('restricted', 'high_risk')
             THEN COALESCE(private.worker_published_name(f.tenant_id, f.missionary_id), 'Project')
           ELSE f.name
         END AS public_name,
         CASE
           WHEN f.fund_kind = 'organization'
             THEN f.public_note
           WHEN f.missionary_id IS NOT NULL
                AND p.security_level IN ('restricted', 'high_risk')
             THEN NULL
           ELSE f.description
         END AS public_description,
         f.is_active,
         f.missionary_id,
         p.security_level AS worker_security_level,
         p.security_level_source AS worker_security_level_source
    FROM public.funds AS f
    LEFT JOIN public.missionaries AS m
      ON m.tenant_id = f.tenant_id
     AND m.id = f.missionary_id
    LEFT JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
   WHERE f.tenant_id = p_tenant_id
     AND f.id = p_fund_id
     AND f.system_purpose IS NULL
     AND f.is_active IS TRUE
     AND (f.fund_kind <> 'organization' OR f.public_visibility <> 'hidden')
     AND (f.missionary_id IS NULL OR (p.id IS NOT NULL AND p.do_not_publish IS FALSE))
     AND p_tenant_id = authz.current_tenant_id()
     AND authz.assignment_holds('web_studio.edit');
$$;

CREATE OR REPLACE FUNCTION private.unavailable_site_funds(p_release public.site_releases)
RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_ids uuid[] := p_release.referenced_fund_ids;
BEGIN
  IF p_release.fund_id IS NOT NULL THEN
    v_ids := v_ids || p_release.fund_id;
  END IF;

  -- Only a UUID-bearing URL can acquire a fund reference. The decoded UUID
  -- is a cache hint only. The publish parser decides ownership and identity.
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_path_query(p_release.body,
        'strict $.** ? (@.type() == "object").keyvalue() ? (
          (@.key == "primaryCtaHref" || @.key == "buttonHref" || @.key == "url" || @.key == "href")
          && @.value.type() == "string" && @.value like_regex "^[^/#]|^//"
        ).value'
      ) AS candidate(href)
     WHERE (private.plain_link_text(candidate.href #>> '{}') COLLATE "C")
           ~* '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
  ) THEN
    SELECT v_ids || links.fund_ids INTO v_ids
      FROM private.extract_core_links_from_body(p_release.tenant_id, p_release.body) AS links;
  ELSIF pg_catalog.cardinality(v_ids) = 0 THEN
    RETURN NULL;
  END IF;

  RETURN ARRAY(
    SELECT f.id FROM public.funds AS f
     WHERE f.tenant_id = p_release.tenant_id
       AND f.id = ANY (v_ids)
       AND f.fund_kind <> 'system'
       AND (f.is_active IS NOT TRUE
            OR (f.fund_kind = 'organization' AND f.public_visibility = 'hidden'))
  );
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
