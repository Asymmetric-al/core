-- AL-2683. Only an unused installation can return to a two-kind writer.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
LOCK TABLE private.outside_journal_kinds, private.outside_journal_records,
  private.outside_journal_sources IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM private.outside_journal_kinds WHERE kind = 'support_transferred')
     OR EXISTS (SELECT FROM private.outside_journal_records WHERE kind = 'support_transferred')
     OR EXISTS (SELECT FROM private.outside_journal_sources) THEN
    RAISE EXCEPTION 'Journal in use. Keep its evidence and repair forward.' USING ERRCODE = '55000';
  END IF;
END;
$$;
DROP TRIGGER outside_journal_handover ON private.sealed_care_intakes;
DROP TRIGGER outside_journal_source_key ON public.support_conversations;
DROP TRIGGER outside_journal_source ON public.support_conversations;
DROP FUNCTION private.outside_journal_handover_state();
DROP FUNCTION private.outside_journal_handover();
DROP FUNCTION private.outside_journal_source();
DROP TABLE private.outside_journal_sources;
DROP INDEX private.outside_journal_one_transfer;
ALTER TABLE private.outside_journal_records
  DROP CONSTRAINT outside_journal_no_skip,
  DROP CONSTRAINT outside_journal_records_kind_check,
  ADD CONSTRAINT outside_journal_records_kind_check CHECK (kind IN ('organization_closed', 'monthly_gift_stopped'));
ALTER TABLE private.outside_journal_kinds
  DROP COLUMN pending_handover_cut, DROP COLUMN pending_handover_state,
  DROP COLUMN verified_target, DROP COLUMN handover_cut, DROP COLUMN handover_state,
  DROP CONSTRAINT outside_journal_kinds_kind_check,
  ADD CONSTRAINT outside_journal_kinds_kind_check CHECK (kind IN ('organization_closed', 'monthly_gift_stopped'));
-- Restore the original bulk move command without changing completed moves.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $bulk_move$
DECLARE
  definition text := pg_catalog.pg_get_functiondef(
    'tenant_guard.support_bulk_move_conversations(uuid,text[],text,text,boolean)'::regprocedure);
  prior_lock constant text := $prior$  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, FALSE);

  PERFORM c.id
    FROM public.support_conversations AS c$prior$;
  revised_lock constant text := $revised$  PERFORM c.id
    FROM public.support_conversations AS c$revised$;
  prior_write constant text := $prior$  SELECT v_batch_id, v_ctx.tenant_id, p_destination_inbox_id, v_reason, v_actor_profile,
         pg_catalog.jsonb_agg(item.value ORDER BY item.ordinality),
         CASE WHEN pg_catalog.bool_or(item.value ->> 'status' <> 'moved')
              THEN 'partial' ELSE 'completed' END, NULL
    FROM pg_catalog.jsonb_array_elements(v_items) WITH ORDINALITY AS item
   WHERE NOT EXISTS (
     SELECT FROM private.sealed_care_intakes AS i
      WHERE i.tenant_id = v_ctx.tenant_id
        AND i.conversation_id = item.value ->> 'conversationId'
   )
  HAVING pg_catalog.count(*) > 0;
  IF NOT FOUND THEN
    v_batch_id := NULL;
  END IF;$prior$;
  revised_write constant text := $revised$  VALUES (
    v_batch_id, v_ctx.tenant_id, p_destination_inbox_id, v_reason, v_actor_profile, v_items, v_status, NULL
  );$revised$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, prior_lock)) <> 2
     OR pg_catalog.cardinality(pg_catalog.string_to_array(definition, prior_write)) <> 2 THEN
    RAISE EXCEPTION 'AL-2683: unexpected Support bulk move definition';
  END IF;
  definition := pg_catalog.replace(definition, prior_lock, revised_lock);
  EXECUTE pg_catalog.replace(definition, prior_write, revised_write);
END;
$bulk_move$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
