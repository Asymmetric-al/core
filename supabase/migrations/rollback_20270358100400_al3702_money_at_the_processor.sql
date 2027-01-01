-- Rollback of 20270358100400_al3702_money_at_the_processor.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. It only
-- takes functions away and gives read_payout its older answer, so no row is lost.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.read_processor_money(UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts
      FROM (VALUES
      ('tenant_guard.read_payout(uuid,uuid,text,text,integer)', 1,
       $new$    'balance_window', v_payout.balance_window,
    'in_books', v_payout.in_books,
$new$,
       $old$    'balance_window', v_payout.balance_window,
$old$),
      ('tenant_guard.read_payout(uuid,uuid,text,text,integer)', 2,
       $new$  SELECT e.entry,
         private.accounting_payout_in_books(
           v_ctx.tenant_id, v_entity, e.settlement_account_id, e.payout_id) AS in_books,
$new$,
       $old$  SELECT e.entry,
$old$)
      ) AS v(target, place, new_text, old_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.new_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.new_texts[v_place], ''))
         <> pg_catalog.length(change.new_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.new_texts[v_place], change.old_texts[v_place]);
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

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_processor_money(UUID, UUID);
RESET ROLE;

DROP FUNCTION private.accounting_payout_in_books(UUID, UUID, UUID, TEXT);
DROP FUNCTION private.accounting_processor_money(UUID, UUID, BIGINT, DATE);

NOTIFY pgrst, 'reload schema';
COMMIT;
