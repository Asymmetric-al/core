-- AL-2681 WP8c. An unposted line-based gift whose whole amount has gone back
-- (confirmed refunds, lost disputes, or both) is closed: 'refunded' when
-- refunds alone returned it, 'voided' when a lost dispute is part of the
-- return, with a plain reason and one audit_logs entry. A refund that fails
-- after confirmation, or a dispute won after it was lost, reopens it to
-- 'needs_review' with an audit_logs entry. The ledger never records it and
-- nothing is deleted. The close condition is the posting path's own: the
-- confirmed unposted refunds and lost unposted disputes that
-- private.finalize_preposted_gift_effects books cover the amount, so posting
-- would refuse the gift with 'Pre-posted reversals exhaust gift balance.'.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role keeps USAGE and every function privilege it had. issue=AL-2681
--
-- New: private.settle_returned_staged_gift (the one rule, tenant_guard only),
-- private.lock_staged_gift_payment and private.receipt_resend_has_source
-- (tenant_guard only), private.returned_staged_gift_closed (postgres only),
-- and the staff command tenant_guard.close_returned_staged_gift behind
-- public.close_returned_staged_gift (authenticated only). Patched by text,
-- each target proved to occur exactly once: private.apply_refund_evidence,
-- tenant_guard.reduce_deferred_dispute, tenant_guard.resolve_gift_hold,
-- tenant_guard.auto_post_staged_gift, platform.set_tenant_status and
-- private.queue_receipt_resend. No function is replaced whole and every mark
-- (volatility, PARALLEL, SECURITY, search path, owner, grants) stays as the
-- catalog has it. The migration changes no row; a gift stuck open before it
-- closes on its next refund or dispute event, on the automatic-posting
-- sweep's refusal, on resolving its last hold, or by the staff command.
--
-- Locks (row locks in the order taken; D = donations, S = staged_gifts,
-- H = staged_gift_holds, R = private.gift_refunds; before -> after):
--   apply_refund_evidence (under reduce_deferred_refund: event, mail rows,
--     D, S): before, D, then R FOR UPDATE, then an optional UPDATE of S on
--     the failed-refund and unposted branches, then UPDATE of D. After, D,
--     then R FOR UPDATE, then the optional UPDATE of S on the failed-refund
--     branch, then on the unposted branch the helper re-takes the held D and
--     S and may UPDATE S, then UPDATE of D. D always comes before S.
--   reduce_deferred_dispute: event, mail rows, D, S, dispute -> unchanged,
--     then the helper re-takes the held D and S.
--   resolve_gift_hold: S, H -> D, S, H, then the helper re-takes D and S.
--   auto_post_staged_gift: D, S inside the posting block; after its rollback
--     on an exhausted refusal it held none -> the helper takes D, S.
--   close_returned_staged_gift (new): tenant share, membership share, D, S.
-- Every other taker of both rows takes D before S: approve_and_post,
-- auto_post, finalize_preposted_gift_effects, both deferred reducers, the
-- staff refund and adjustment commands, relink and queue_receipt_resend.
-- Takers of S alone (review and allocation commands, mail delivery) take no
-- D after it. So resolve_gift_hold now matches that order and no pair inverts.
--
-- Down: run rollback_20270202010000_al2681_returned_gift_closing_state.sql. It
-- restores the previous bodies by the same exactly-once proof and drops the
-- new functions. Gifts closed or reopened stay as they are, with their
-- audit_logs entries.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- The one rule. Close an exhausted unposted line-based gift; reopen a closed
-- one only when a refund fails or a dispute is won. Returns the new status, or
-- NULL when nothing changed. Locks the donation, then the staged gift.
CREATE FUNCTION private.settle_returned_staged_gift(
  p_tenant uuid,
  p_donation uuid,
  p_trigger text,
  p_actor_id uuid DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  d RECORD;
  s RECORD;
  refunded_total bigint;
  disputed_total bigint;
  refund_mismatch boolean;
  dispute_mismatch boolean;
  next_status text;
  next_reason text;
  next_action text;
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  IF p_trigger IS NULL OR p_trigger NOT IN (
    'refund_confirmed', 'refund_failed', 'dispute_lost', 'dispute_won',
    'auto_post', 'hold_resolved', 'staff_close'
  ) THEN
    RAISE EXCEPTION 'returned_gift_trigger_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT dn.id, dn.status, dn.amount, dn.currency, dn.intake_format,
         dn.provider_account_ref, dn.livemode
    INTO d
    FROM public.donations AS dn
   WHERE dn.tenant_id = p_tenant
     AND dn.id = p_donation
     FOR NO KEY UPDATE;

  IF NOT FOUND OR d.intake_format IS DISTINCT FROM 'line_based' THEN
    RETURN NULL;
  END IF;

  SELECT sg.id, sg.status, sg.intake_format
    INTO s
    FROM public.staged_gifts AS sg
   WHERE sg.tenant_id = p_tenant
     AND sg.donation_id = p_donation
     FOR NO KEY UPDATE;

  IF NOT FOUND
     OR s.intake_format IS DISTINCT FROM 'line_based'
     OR s.status IN ('posted', 'failed')
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = p_tenant
          AND (pg.donation_id = p_donation OR pg.staged_gift_id = s.id)
     ) THEN
    RETURN NULL;
  END IF;

  -- The rows finalize_preposted_gift_effects books before its exhaustion
  -- check. A row on another account, mode or currency makes posting refuse
  -- for that mismatch instead, so it never closes the gift.
  SELECT COALESCE(pg_catalog.sum(gf.amount), 0)::bigint,
         COALESCE(pg_catalog.bool_or(
           (gf.account, gf.livemode, gf.currency) IS DISTINCT FROM
           (d.provider_account_ref, d.livemode, d.currency)), false)
    INTO refunded_total, refund_mismatch
    FROM private.gift_refunds AS gf
   WHERE gf.tenant_id = p_tenant
     AND gf.donation_id = p_donation
     AND gf.state = 'confirmed'
     AND NOT gf.posted;

  SELECT COALESCE(pg_catalog.sum(gd.amount_cents), 0)::bigint,
         COALESCE(pg_catalog.bool_or(
           (gd.provider_account_ref, gd.livemode, gd.currency) IS DISTINCT FROM
           (d.provider_account_ref, d.livemode, d.currency)), false)
    INTO disputed_total, dispute_mismatch
    FROM public.gift_disputes AS gd
   WHERE gd.tenant_id = p_tenant
     AND gd.donation_id = p_donation
     AND gd.status = 'lost'
     AND NOT gd.loss_posted;

  IF d.status = 'completed'
     AND NOT refund_mismatch
     AND NOT dispute_mismatch
     AND d.amount - disputed_total - refunded_total <= 0 THEN
    next_status := CASE WHEN disputed_total > 0 THEN 'voided' ELSE 'refunded' END;
    IF s.status = next_status THEN
      RETURN NULL;
    END IF;
    next_reason := CASE
      WHEN disputed_total = 0 THEN 'Full amount refunded before posting.'
      WHEN refunded_total = 0 THEN 'Full amount reversed by a lost payment dispute before posting.'
      ELSE 'Full amount returned by refunds and a lost payment dispute before posting.'
    END;
    next_action := 'staged_gift_closed_returned';
  ELSIF s.status IN ('refunded', 'voided') AND p_trigger IN ('refund_failed', 'dispute_won') THEN
    next_status := 'needs_review';
    next_reason := CASE WHEN p_trigger = 'refund_failed'
      THEN 'Refund failed after confirmation' ELSE 'held' END;
    next_action := 'staged_gift_reopened_after_reversal';
  ELSE
    RETURN NULL;
  END IF;

  UPDATE public.staged_gifts AS sg
     SET status = next_status,
         review_reason = next_reason,
         updated_at = pg_catalog.now()
   WHERE sg.tenant_id = p_tenant
     AND sg.id = s.id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant,
    p_actor_id,
    next_action,
    'staged_gift',
    s.id::text,
    pg_catalog.jsonb_build_object(
      'donation_id', p_donation,
      'previous_status', s.status,
      'status', next_status,
      'refunded_cents', refunded_total,
      'disputed_cents', disputed_total,
      'trigger', p_trigger
    )
  );

  RETURN next_status;
END $$;

ALTER FUNCTION private.settle_returned_staged_gift(uuid, uuid, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.settle_returned_staged_gift(uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settle_returned_staged_gift(uuid, uuid, text, uuid)
  TO tenant_guard;

-- Lock a staged gift's donation before the gift itself, the order every
-- posting, refund and dispute path uses. Returns the donation id.
CREATE FUNCTION private.lock_staged_gift_payment(
  p_tenant uuid,
  p_staged_gift uuid
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_donation uuid;
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  SELECT sg.donation_id
    INTO v_donation
    FROM public.staged_gifts AS sg
   WHERE sg.tenant_id = p_tenant
     AND sg.id = p_staged_gift;

  IF v_donation IS NOT NULL THEN
    PERFORM 1
       FROM public.donations AS dn
      WHERE dn.tenant_id = p_tenant
        AND dn.id = v_donation
        FOR NO KEY UPDATE;
  END IF;

  RETURN v_donation;
END $$;

ALTER FUNCTION private.lock_staged_gift_payment(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.lock_staged_gift_payment(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.lock_staged_gift_payment(uuid, uuid)
  TO tenant_guard;

-- A refunded staged gift keeps its receipt resend only when it has a posted
-- gift or a receipt delivery to resend (a legacy gift refunded after its
-- receipt went out).
CREATE FUNCTION private.receipt_resend_has_source(
  p_tenant uuid,
  p_staged_gift uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
           SELECT 1
             FROM public.posted_gifts AS pg
            WHERE pg.tenant_id = p_tenant
              AND pg.staged_gift_id = p_staged_gift
         )
      OR EXISTS (
           SELECT 1
             FROM public.email_send_logs AS l
            WHERE l.tenant_id = p_tenant
              AND l.staged_gift_id = p_staged_gift
              AND l.purpose IN ('receipt', 'updated_receipt')
         )
      OR EXISTS (
           SELECT 1
             FROM public.staged_gifts AS sg
            WHERE sg.tenant_id = p_tenant
              AND sg.id = p_staged_gift
              AND sg.receipt_send_log_id IS NOT NULL
         );
$$;

ALTER FUNCTION private.receipt_resend_has_source(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_resend_has_source(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.receipt_resend_has_source(uuid, uuid)
  TO tenant_guard;

-- Tenant closure exempts a donation whose unposted line-based gift is closed.
CREATE FUNCTION private.returned_staged_gift_closed(
  p_tenant uuid,
  p_donation uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.staged_gifts AS sg
      JOIN public.donations AS d
        ON d.tenant_id = sg.tenant_id
       AND d.id = sg.donation_id
     WHERE sg.tenant_id = p_tenant
       AND sg.donation_id = p_donation
       AND d.intake_format = 'line_based'
       AND sg.status IN ('refunded', 'voided')
       AND NOT EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = sg.tenant_id
            AND pg.donation_id = sg.donation_id
       )
  );
$$;

ALTER FUNCTION private.returned_staged_gift_closed(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.returned_staged_gift_closed(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- Postgres-owned bodies, patched as the migrating role.
DO $patch$
DECLARE
  target regprocedure := 'private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  start_text text := $old$   IF total=d.amount OR EXISTS($old$;
  end_text text := $old$   IF total=d.amount OR delta<0 OR COALESCE(d.refund_amount,0)>0 THEN$old$;
  first_at integer;
  last_at integer;
  region text;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, start_text)) <> 2
     OR pg_catalog.cardinality(pg_catalog.string_to_array(body, end_text)) <> 2
     OR pg_catalog.cardinality(pg_catalog.string_to_array(body, 'cash record; listed boolean;')) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  first_at := pg_catalog.strpos(body, start_text);
  last_at := pg_catalog.strpos(body, end_text) + pg_catalog.length(end_text);
  region := pg_catalog.substr(body, first_at, last_at - first_at);
  -- The replayed close block: six lines, read from the catalog at the base.
  IF first_at < 1 OR last_at <= first_at OR pg_catalog.md5(region) <> 'aaf44864515c8876fd810104cba855ce' THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  body := pg_catalog.replace(body, 'cash record; listed boolean;', 'cash record; listed boolean; settled text;');
  body := pg_catalog.replace(body, region, $new$   -- The posting path's sums close or reopen the unposted gift.
   settled:=private.settle_returned_staged_gift(p_tenant,p_donation,CASE WHEN delta<0 THEN 'refund_failed' ELSE 'refund_confirmed' END);
   IF total=d.amount OR settled IN ('refunded','voided') OR delta<0 OR COALESCE(d.refund_amount,0)>0 THEN$new$);
  EXECUTE body;
END
$patch$;

DO $patch$
DECLARE
  target regprocedure := 'private.queue_receipt_resend(tenant_guard.command_context,uuid,uuid,uuid,text,text,jsonb)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  old_text text := $old$  IF v_gift.status NOT IN ('posted', 'refunded') THEN
$old$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, old_text)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(body, old_text, $new$  IF v_gift.status NOT IN ('posted', 'refunded')
     OR (v_gift.status = 'refunded'
         AND NOT private.receipt_resend_has_source(p_ctx.tenant_id, p_staged_gift_id)) THEN
$new$);
END
$patch$;

DO $patch$
DECLARE
  target regprocedure := 'platform.set_tenant_status(uuid,text,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$sg.status = 'refunded' AND NOT EXISTS ($old$,
    $old$(gd.status = 'lost' AND NOT gd.loss_posted))$old$
  ];
  revised text[] := ARRAY[
    $new$sg.status IN ('refunded', 'voided') AND NOT EXISTS ($new$,
    $new$(gd.status = 'lost' AND NOT gd.loss_posted
                 AND NOT private.returned_staged_gift_closed(gd.tenant_id, gd.donation_id)))$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

-- Tenant_guard-owned bodies and the new command, as tenant_guard.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  old_text text := $old$s.status NOT IN ('posted','refunded','voided','failed');
       END IF;$old$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, old_text)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(body, old_text, $new$s.status NOT IN ('posted','refunded','voided','failed');
         PERFORM private.settle_returned_staged_gift(p_tenant_id,intake.id,CASE WHEN next_state='won' THEN 'dispute_won' ELSE 'dispute_lost' END);
       END IF;$new$);
END
$patch$;

DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.resolve_gift_hold(uuid,uuid,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$  v_open BIGINT;
$old$,
    $old$  SELECT g.id, g.status
    INTO v_gift
$old$,
    $old$  IF v_hold.resolved_at IS NOT NULL THEN
$old$,
    $old$  SELECT pg_catalog.count(*)
    INTO v_open
$old$
  ];
  revised text[] := ARRAY[
    $new$  v_open BIGINT;
  v_payment UUID;
$new$,
    $new$  -- Lock the payment before the gift, as posting and the appliers do.
  v_payment := private.lock_staged_gift_payment(v_ctx.tenant_id, v_hold.staged_gift_id);

  SELECT g.id, g.status
    INTO v_gift
$new$,
    $new$  IF v_gift.status IN ('refunded', 'voided', 'failed') THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514',
            DETAIL = 'This gift is closed. Its holds stay as evidence.';
  END IF;

  IF v_hold.resolved_at IS NOT NULL THEN
$new$,
    $new$  -- A gift whose whole amount went back before this hold was resolved
  -- closes now instead of waiting for a posting that must refuse it.
  PERFORM private.settle_returned_staged_gift(v_ctx.tenant_id, v_payment, 'hold_resolved', v_ctx.actor_id);

  SELECT pg_catalog.count(*)
    INTO v_open
$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.auto_post_staged_gift(uuid,uuid)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  old_text text := $old$      'Unmatched pre-posted refund amount.'
    ) THEN
$old$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, old_text)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  -- The posting block rolled back. The close commits with this refusal.
  EXECUTE pg_catalog.replace(body, old_text, $new$      'Unmatched pre-posted refund amount.'
    ) THEN
      PERFORM private.settle_returned_staged_gift(p_tenant_id, v_donation_id, 'auto_post');
$new$);
END
$patch$;

-- The staff path for a gift already stuck open: close it when, and only when,
-- the one rule closes it. It reopens nothing and is safe to call twice.
CREATE FUNCTION tenant_guard.close_returned_staged_gift(
  p_tenant_id uuid,
  p_staged_gift_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_donation_id UUID;
  v_settled TEXT;
  v_status TEXT;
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

  IF p_staged_gift_id IS NULL THEN
    RAISE EXCEPTION 'staged_gift_close_input_invalid'
      USING ERRCODE = '22023';
  END IF;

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

  v_settled := private.settle_returned_staged_gift(
    v_ctx.tenant_id, v_donation_id, 'staff_close', v_ctx.actor_id
  );

  SELECT g.status
    INTO v_status
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'status', v_status,
    'changed', v_settled IS NOT NULL
  );
END $$;

REVOKE ALL ON FUNCTION tenant_guard.close_returned_staged_gift(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.close_returned_staged_gift(uuid, uuid)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.close_returned_staged_gift(
  p_tenant_id uuid,
  p_staged_gift_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.close_returned_staged_gift(p_tenant_id, p_staged_gift_id);
$$;

ALTER FUNCTION public.close_returned_staged_gift(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.close_returned_staged_gift(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_returned_staged_gift(uuid, uuid)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
