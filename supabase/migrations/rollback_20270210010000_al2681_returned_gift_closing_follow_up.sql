-- Down for 20270210010000_al2681_returned_gift_closing_follow_up.sql. Puts
-- back the two orders in tenant_guard.resolve_gift_hold that
-- 20270202010000_al2681_returned_gift_closing_state.sql left, by the same
-- exactly-once proof: the closed-gift check before the already-resolved
-- check, and the settle call before the open holds are counted. Run it before
-- rollback_20270202010000_al2681_returned_gift_closing_state.sql, as the
-- migrating postgres role. No row changes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $restore$
DECLARE
  target regprocedure := 'tenant_guard.resolve_gift_hold(uuid,uuid,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $new$  IF v_hold.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'gift_hold_already_resolved'
      USING ERRCODE = '55000',
            DETAIL = 'This gift hold is resolved.';
  END IF;

  IF v_gift.status IN ('refunded', 'voided', 'failed') THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514',
            DETAIL = 'This gift is closed. Its holds stay as evidence.';
  END IF;
$new$,
    $new$  SELECT pg_catalog.count(*)
    INTO v_open
    FROM public.staged_gift_holds AS h
   WHERE h.tenant_id = v_ctx.tenant_id
     AND h.staged_gift_id = v_hold.staged_gift_id
     AND h.resolved_at IS NULL;

  -- A gift whose whole amount went back before its last open hold was
  -- resolved closes now instead of waiting for a posting that must refuse it.
  IF v_open = 0 THEN
    PERFORM private.settle_returned_staged_gift(v_ctx.tenant_id, v_payment, 'hold_resolved', v_ctx.actor_id);
  END IF;
$new$
  ];
  revised text[] := ARRAY[
    $old$  IF v_gift.status IN ('refunded', 'voided', 'failed') THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514',
            DETAIL = 'This gift is closed. Its holds stay as evidence.';
  END IF;

  IF v_hold.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'gift_hold_already_resolved'
      USING ERRCODE = '55000',
            DETAIL = 'This gift hold is resolved.';
  END IF;
$old$,
    $old$  -- A gift whose whole amount went back before this hold was resolved
  -- closes now instead of waiting for a posting that must refuse it.
  PERFORM private.settle_returned_staged_gift(v_ctx.tenant_id, v_payment, 'hold_resolved', v_ctx.actor_id);

  SELECT pg_catalog.count(*)
    INTO v_open
    FROM public.staged_gift_holds AS h
   WHERE h.tenant_id = v_ctx.tenant_id
     AND h.staged_gift_id = v_hold.staged_gift_id
     AND h.resolved_at IS NULL;
$old$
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
$restore$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
