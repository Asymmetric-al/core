-- Down for 20270357366100_al2671_adopted_gift_late_success.sql. Restores the
-- previous text of the payment reducer, with the same owner and grants, and drops
-- private.date_adopted_gift_from_success and
-- private.lock_undated_adopted_gift_entity.
-- No row changes. A gift that was dated keeps its event, payment time and date,
-- which stay valid, and its audit row.
-- After this, a gift adopted without a payment time stays undated when its signed
-- success arrives. A success sealed in that time is not read again after a new
-- apply.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    ('tenant_guard.money_apply_payment_event(uuid)'::regprocedure,
$old$       AND d.stripe_payment_intent_id = v_pi;
    v_found := FOUND;

    IF v_found THEN
$old$,
$new$       AND d.stripe_payment_intent_id = v_pi;
    v_found := FOUND;

    IF v_found THEN
      IF v_effect = 'succeeded' THEN
        PERFORM private.lock_undated_adopted_gift_entity(v_event.tenant_id, v_candidate);
      END IF;

$new$),
    ('tenant_guard.money_apply_payment_event(uuid)'::regprocedure,
$old$      IF FOUND THEN
        v_gift_id := NULL;
      ELSE
$old$,
$new$      IF FOUND THEN
        PERFORM private.date_adopted_gift_from_success(p_event_id);
        v_gift_id := NULL;
      ELSE
$new$)
  ) AS edits(target, replacement, needle) LOOP
    body := pg_catalog.pg_get_functiondef(edit.target);
    IF length(body) - length(replace(body, edit.needle, '')) <> length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.target;
    END IF;
    EXECUTE replace(body, edit.needle, edit.replacement);
  END LOOP;
END $patch$;

DROP FUNCTION private.date_adopted_gift_from_success(uuid);
DROP FUNCTION private.lock_undated_adopted_gift_entity(uuid, uuid);

COMMIT;
