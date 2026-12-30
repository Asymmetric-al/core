-- AL-2683: verify the original Support handover at the outside journal's cut.
-- No application grants. The journal is still off until start. Only the new
-- writer understands this kind. Do not retrofit it to a running journal.
-- Recovery. A second run fails on duplicate column handover_cut (42701).
-- One transaction. The following check proves it committed:
-- Check begins
-- SELECT pg_catalog.to_regclass('private.outside_journal_sources') IS NOT NULL AS committed;
-- Check ends
-- If true, follow docs/ops/release-job.md for a missing ledger row, version
-- 20270357366701. Otherwise retry after resolving the failure.
-- Grants: docs/security/function-execute-grants/al-2683-journal-handover.md.
-- Down: rollback_20270357366701_al2683_journal_handover.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE private.outside_journal_kinds
  DROP CONSTRAINT outside_journal_kinds_kind_check,
  ADD CONSTRAINT outside_journal_kinds_kind_check
    CHECK (kind IN ('organization_closed', 'monthly_gift_stopped', 'support_transferred')),
  ADD COLUMN verified_target text,
  ADD COLUMN handover_cut uuid,
  ADD COLUMN handover_state bytea,
  ADD COLUMN pending_handover_cut uuid,
  ADD COLUMN pending_handover_state bytea;
ALTER TABLE private.outside_journal_records
  DROP CONSTRAINT outside_journal_records_kind_check,
  ADD CONSTRAINT outside_journal_records_kind_check
    CHECK (kind IN ('organization_closed', 'monthly_gift_stopped', 'support_transferred')),
  ADD CONSTRAINT outside_journal_no_skip CHECK (kind <> 'support_transferred' OR NOT left_out);
CREATE UNIQUE INDEX outside_journal_one_transfer
  ON private.outside_journal_records (organization_id, subject_id) WHERE kind = 'support_transferred';

-- A key identifies one incarnation, including when a text id is later reused.
-- Only the local, locked-down map knows the Support key, then the intake.
CREATE TABLE private.outside_journal_sources (
  source_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  conversation_id text,
  intake_id uuid,
  UNIQUE (tenant_id, conversation_id),
  UNIQUE (tenant_id, intake_id),
  CHECK (num_nonnulls(conversation_id, intake_id) = 1)
);
ALTER TABLE private.outside_journal_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.outside_journal_sources FORCE ROW LEVEL SECURITY;
-- Only the journal owner and its triggers write here. Like the records
-- table, the source map must stay closed to every role subject to RLS.
CREATE POLICY journal_sources_closed ON private.outside_journal_sources
  AS RESTRICTIVE FOR ALL USING (false) WITH CHECK (false);
REVOKE ALL ON private.outside_journal_sources FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.outside_journal_source()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM private.outside_journal_kinds WHERE kind = 'support_transferred') THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    DELETE FROM private.outside_journal_sources
     WHERE tenant_id = OLD.tenant_id AND conversation_id = OLD.id;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    INSERT INTO private.outside_journal_sources (tenant_id, conversation_id)
    VALUES (NEW.tenant_id, NEW.id);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.outside_journal_source() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER outside_journal_source
  AFTER INSERT OR DELETE ON public.support_conversations
  FOR EACH ROW EXECUTE FUNCTION private.outside_journal_source();
CREATE TRIGGER outside_journal_source_key
  AFTER UPDATE OF tenant_id, id ON public.support_conversations
  FOR EACH ROW WHEN ((OLD.tenant_id, OLD.id) IS DISTINCT FROM (NEW.tenant_id, NEW.id))
  EXECUTE FUNCTION private.outside_journal_source();

CREATE FUNCTION private.outside_journal_handover()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_source uuid;
BEGIN
  IF NOT EXISTS (SELECT FROM private.outside_journal_kinds WHERE kind = 'support_transferred') THEN
    RETURN NULL;
  END IF;
  UPDATE private.outside_journal_sources
     SET conversation_id = NULL, intake_id = NEW.id
   WHERE tenant_id = NEW.tenant_id AND conversation_id = NEW.conversation_id
   RETURNING source_id INTO STRICT v_source;
  INSERT INTO private.outside_journal_records (kind, organization_id, subject_id, recorded_at)
  VALUES ('support_transferred', NEW.tenant_id, v_source, NEW.transferred_at);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.outside_journal_handover() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER outside_journal_handover
  AFTER INSERT ON private.sealed_care_intakes
  FOR EACH ROW WHEN (NEW.source = 'support') EXECUTE FUNCTION private.outside_journal_handover();

-- NULL is an inconsistent copy. Empty bytea means no transfers. Otherwise
-- compare with the writer's private fingerprint. No digest leaves Postgres.
CREATE FUNCTION private.outside_journal_handover_state()
RETURNS bytea LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET timezone = 'UTC' AS $$
  WITH decisions AS (
    SELECT * FROM private.outside_journal_records WHERE kind = 'support_transferred'
  ), sources AS (
    SELECT * FROM private.outside_journal_sources WHERE intake_id IS NOT NULL
  ), receivers AS MATERIALIZED (
    -- A designation can end while the carer is inactive. Record its history
    -- as well as who can receive today, once per organization with transfers.
    SELECT a.tenant_id, sha256(convert_to(
      jsonb_agg(a ORDER BY a.id)::text, 'UTF8')) AS history,
      tenant_guard.sealed_care_live_receivers(a.tenant_id) AS live
    FROM private.sealed_care_receivers a
    WHERE EXISTS (SELECT FROM sources s WHERE s.tenant_id = a.tenant_id)
    GROUP BY a.tenant_id
  ), evidence AS (
    SELECT r.subject_id,
      (r."position" IS NOT NULL AND NOT r.left_out AND t.id IS NOT NULL
       AND i.source = 'support' AND i.transferred_at = r.recorded_at
       AND i.support_record #>> '{conversation,id}' = i.conversation_id
       AND i.support_record #>> '{conversation,tenant_id}' = i.tenant_id::text
       AND (i.case_id IS NULL OR worker.id IS NOT NULL)
       AND EXISTS (SELECT FROM private.sealed_care_log l
                    WHERE l.tenant_id = i.tenant_id AND l.intake_id = i.id
                      AND l.actor_user_id = i.transferred_by AND l.action = 'intake_transferred')
       AND NOT EXISTS (SELECT FROM public.support_conversations x
                        WHERE x.tenant_id = i.tenant_id AND x.id = i.conversation_id)
       AND NOT EXISTS (SELECT FROM public.support_messages m
                        WHERE m.tenant_id = i.tenant_id AND m.conversation_id = i.conversation_id)
       AND NOT EXISTS (SELECT FROM public.email_inbound_messages e
                        WHERE e.tenant_id = i.tenant_id AND e.conversation_id = i.conversation_id)
       AND NOT EXISTS (SELECT FROM public.support_audit_log a
                        WHERE a.tenant_id = i.tenant_id AND a.conversation_id = i.conversation_id)
       AND NOT EXISTS (SELECT FROM public.communication_events e
                        WHERE e.tenant_id = i.tenant_id AND e.recipient_conversation_id = i.conversation_id)
       AND NOT EXISTS (SELECT FROM public.support_bulk_move_operations b
                        WHERE b.tenant_id = i.tenant_id
                          AND b.items @> jsonb_build_array(jsonb_build_object('conversationId', i.conversation_id)))
       AND NOT EXISTS (
         SELECT FROM private.sealed_care_intake_messages m
          WHERE m.tenant_id = i.tenant_id AND m.intake_id = i.id AND (
            EXISTS (SELECT FROM public.support_messages x
                     WHERE x.tenant_id = m.tenant_id AND (x.id = m.original #>> '{message,id}'
                       OR x.inbound_email_id = m.inbound_email_id))
            OR EXISTS (SELECT FROM public.support_inbound_routing_reviews r
                        WHERE r.tenant_id = m.tenant_id AND r.inbound_email_id = m.inbound_email_id)
            OR EXISTS (SELECT FROM public.support_audit_log a
                        WHERE a.tenant_id = m.tenant_id AND a.metadata ->> 'inboundEmailId' = m.inbound_email_id::text)))
       AND NOT EXISTS (
         SELECT FROM private.sealed_care_intake_messages m
          LEFT JOIN public.email_inbound_messages e ON (e.tenant_id, e.id) = (m.tenant_id, m.inbound_email_id)
          WHERE m.tenant_id = i.tenant_id AND m.intake_id = i.id AND m.inbound_email_id IS NOT NULL
            AND (e.withdrawn_at IS NULL OR e.conversation_id IS NOT NULL OR e.support_message_id IS DISTINCT FROM 'withdrawn'
              OR NULLIF(e.resend_email_id, '') IS NULL
              OR e.resend_email_id IS DISTINCT FROM (m.original #>> '{mail,resend_email_id}')
              OR e.id::text IS DISTINCT FROM (m.original #>> '{mail,id}')
              OR e.tenant_id::text IS DISTINCT FROM (m.original #>> '{mail,tenant_id}')
              OR e.from_email <> 'unknown@example.invalid' OR e.subject IS NOT NULL OR e.payload <> '{}'::jsonb
              OR e.parsed_text IS NOT NULL OR e.parsed_html IS NOT NULL OR e.message_id_header IS NOT NULL
              OR e.in_reply_to_header IS NOT NULL OR e.references_headers <> '{}' OR e.to_recipients <> '{}'
              OR e.cc_recipients <> '{}' OR e.bcc_recipients <> '{}'))
      ) IS TRUE AS contained,
      sha256(convert_to(jsonb_build_array(
        r."position", r.organization_id, r.subject_id, i, c,
        (SELECT jsonb_agg(m ORDER BY m.message_no) FROM private.sealed_care_intake_messages m
          WHERE (m.tenant_id, m.intake_id) = (i.tenant_id, i.id)),
        receivers.history, receivers.live,
        -- The owner checks every organization at once, without a request tenant.
        -- Match care_worker_is_user for the case without exporting the link.
        (SELECT jsonb_agg(jsonb_build_array(
                  p, tenant_guard.holds_care_access(p.tenant_id, p.user_id),
                  EXISTS (SELECT FROM public.account_links a
                           WHERE (a.tenant_id, a.party_id, a.user_id) = (worker.tenant_id, worker.party_id, p.user_id))
                ) ORDER BY p.id)
           FROM private.sealed_care_participants p WHERE (p.tenant_id, p.case_id) = (i.tenant_id, i.case_id)),
        (SELECT jsonb_agg(jsonb_build_array(
                  e, tenant_guard.holds_care_access(e.tenant_id, e.user_id),
                  EXISTS (SELECT FROM public.account_links a
                           WHERE (a.tenant_id, a.party_id, a.user_id) = (worker.tenant_id, worker.party_id, e.user_id))
                ) ORDER BY e.id)
           FROM private.sealed_care_emergencies e WHERE (e.tenant_id, e.missionary_id) = (i.tenant_id, c.missionary_id)),
        (SELECT jsonb_agg(review ORDER BY review.id)
           FROM private.sealed_care_emergency_reviews review
          WHERE (review.tenant_id, review.case_id) = (i.tenant_id, i.case_id))
      )::text, 'UTF8')) AS stamp
    FROM decisions r FULL JOIN sources s ON (s.tenant_id, s.source_id) = (r.organization_id, r.subject_id)
    LEFT JOIN public.tenants t ON t.id = r.organization_id
    LEFT JOIN private.sealed_care_intakes i ON (i.tenant_id, i.id) = (s.tenant_id, s.intake_id)
    LEFT JOIN receivers ON receivers.tenant_id = i.tenant_id
    LEFT JOIN private.sealed_care_cases c ON (c.tenant_id, c.id) = (i.tenant_id, i.case_id)
    LEFT JOIN public.missionaries worker ON (worker.tenant_id, worker.id) = (c.tenant_id, c.missionary_id)
  )
  SELECT CASE WHEN count(*) = 0 THEN ''::bytea
              WHEN bool_and(contained) THEN sha256(string_agg(stamp, ''::bytea ORDER BY subject_id))
         END FROM evidence
$$;
REVOKE ALL ON FUNCTION private.outside_journal_handover_state() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- A selection can predate a transfer. Keep the ordinary per-item reply,
-- but save only the items still eligible for Support history and retry.
-- Take the same shared handover lock as retry, before any conversation lock.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $bulk_move$
DECLARE
  definition text := pg_catalog.pg_get_functiondef(
    'tenant_guard.support_bulk_move_conversations(uuid,text[],text,text,boolean)'::regprocedure);
  prior_lock constant text := $prior$  PERFORM c.id
    FROM public.support_conversations AS c$prior$;
  revised_lock constant text := $revised$  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, FALSE);

  PERFORM c.id
    FROM public.support_conversations AS c$revised$;
  prior_write constant text := $prior$  VALUES (
    v_batch_id, v_ctx.tenant_id, p_destination_inbox_id, v_reason, v_actor_profile, v_items, v_status, NULL
  );$prior$;
  revised_write constant text := $revised$  SELECT v_batch_id, v_ctx.tenant_id, p_destination_inbox_id, v_reason, v_actor_profile,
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
  END IF;$revised$;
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
