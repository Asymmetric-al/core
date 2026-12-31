-- Rollback of 20270357366788_al1142_same_time_same_request.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. The command
-- gets its older text back in the named places. No row changes: a receipt that the page asked
-- for has the hash the older text gives it, and any other one with a time is then known again
-- only when that time comes in UTC, to the millisecond, or to the microsecond when it is that
-- exact.
BEGIN;
SET LOCAL lock_timeout = '5s';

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
      ('tenant_guard.save_field_support_person(uuid,jsonb,uuid,uuid)', 1,
       $new$       OR (v_receipt.command_payload = ANY (private.field_person_request_digests(p_request))) IS NOT TRUE THEN
$new$,
       $old$       OR v_receipt.command_payload IS DISTINCT FROM v_digest THEN
$old$),
      ('tenant_guard.save_field_support_person(uuid,jsonb,uuid,uuid)', 2,
       $new$  v_digest := (private.field_person_request_digests(p_request))[1];
$new$,
       $old$  v_digest := pg_catalog.jsonb_build_object(
    'sha256',
    pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(p_request::TEXT, 'UTF8')), 'hex')
  );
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

    SET LOCAL ROLE tenant_guard;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.field_person_request_digests(JSONB);

COMMIT;
