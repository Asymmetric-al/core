-- AL-2899 (criterion 4): a Support conversation is handed to Member Care and
-- sealed.
--
-- The accepted rule: openspec/contracts/platform-boundaries.md, "Member Care
-- Confidentiality And Support Hub Sealed Handoff". The content leaves Support
-- Hub at once and only a neutral notice without any content stays there.
--
-- 1. The conversation is moved, not hidden. One command copies the thread to
--    private care tables and removes it from Support: messages, notes, drafts,
--    labels, assignments, Support audit lines and communication history lines.
--    So every Support list, count, search, report and export gives the answer
--    of a conversation that never existed, with no filter anybody can forget.
--    The original record stays inside the sealed intake and no function
--    returns it.
-- 2. The received mail keeps its row, so that the provider's message is not
--    stored twice, but loses its content. withdrawn_at marks it, and a
--    restrictive policy closes it to every tenant_guard function: a command
--    that names it gets the answer for an unknown id.
-- 3. A reply needs one thread and a compatible destination. A routing
--    decision that is still pending takes precedence over a thread match.
--    A missing parent can arrive later. Do not publish its reply as a new
--    conversation in the meantime. Handover has the exclusive lock.
-- 4. Who receives: people with live Member Care access whom a colleague with
--    that access named. An intake waits for them all. Once a carer starts a
--    sealed case from it, it belongs to the participants of that case.
--    Without a receiving carer nothing can be handed over, and an intake that
--    already waits shows everybody with Member Care access a number, no more.
-- 5. Lock order: the tenant, memberships, the handover lock, the received mail
--    of the conversation, the conversation, other received mail, the intake,
--    then the worker and the case as before.
--
-- Down: rollback_20270357366574_al2899_support_handover.sql, which refuses
-- while a receiving carer, an intake, held mail or withdrawn mail is on record.
--
-- Recovery. The file is one transaction and is not written to run twice: a run
-- lost between its COMMIT and its ledger row stops on the next run at its first
-- CREATE TABLE (private.sealed_care_receivers, 42P07) and changes nothing. This
-- file has committed when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.transfer_support_conversation(text)') IS NOT NULL AS committed;
-- Check ends
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270357366574, in place of the section's own.
--

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Tables.

CREATE TABLE private.sealed_care_receivers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  named_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  named_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  ended_by UUID REFERENCES auth.users (id) ON DELETE RESTRICT,
  ended_at TIMESTAMPTZ,
  CONSTRAINT sealed_care_receivers_ended_check
    CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);

CREATE UNIQUE INDEX sealed_care_receivers_named_once_key
  ON private.sealed_care_receivers (tenant_id, user_id)
  WHERE ended_at IS NULL;
CREATE INDEX sealed_care_receivers_user_idx
  ON private.sealed_care_receivers (user_id);
CREATE INDEX sealed_care_receivers_named_by_idx
  ON private.sealed_care_receivers (named_by);
CREATE INDEX sealed_care_receivers_ended_by_idx
  ON private.sealed_care_receivers (ended_by);

CREATE TABLE private.sealed_care_intakes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  conversation_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  sender_email TEXT NOT NULL,
  sender_name TEXT,
  transferred_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  transferred_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  last_arrived_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  reply_waiting_since TIMESTAMPTZ,
  case_id UUID,
  linked_by UUID REFERENCES auth.users (id) ON DELETE RESTRICT,
  linked_at TIMESTAMPTZ,
  closed_by UUID REFERENCES auth.users (id) ON DELETE RESTRICT,
  closed_at TIMESTAMPTZ,
  support_record JSONB NOT NULL,
  CONSTRAINT sealed_care_intakes_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT sealed_care_intakes_conversation_key UNIQUE (tenant_id, conversation_id),
  CONSTRAINT sealed_care_intakes_case_same_tenant_fk
    FOREIGN KEY (tenant_id, case_id)
    REFERENCES private.sealed_care_cases (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_intakes_linked_check
    CHECK (num_nulls(case_id, linked_by, linked_at) IN (0, 3)),
  CONSTRAINT sealed_care_intakes_closed_check
    CHECK ((closed_at IS NULL) = (closed_by IS NULL)),
  CONSTRAINT sealed_care_intakes_case_or_closed_check
    CHECK (case_id IS NULL OR closed_at IS NULL)
);

CREATE INDEX sealed_care_intakes_waiting_idx
  ON private.sealed_care_intakes (tenant_id, last_arrived_at DESC, id DESC)
  WHERE closed_at IS NULL;
CREATE INDEX sealed_care_intakes_case_idx
  ON private.sealed_care_intakes (tenant_id, case_id)
  WHERE case_id IS NOT NULL;
CREATE INDEX sealed_care_intakes_transferred_by_idx
  ON private.sealed_care_intakes (transferred_by);
CREATE INDEX sealed_care_intakes_linked_by_idx
  ON private.sealed_care_intakes (linked_by);
CREATE INDEX sealed_care_intakes_closed_by_idx
  ON private.sealed_care_intakes (closed_by);

CREATE TABLE private.sealed_care_intake_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  intake_id UUID NOT NULL,
  message_no INTEGER NOT NULL,
  kind TEXT NOT NULL,
  author_name TEXT,
  author_email TEXT,
  body_text TEXT NOT NULL,
  body_html TEXT,
  posted_at TIMESTAMPTZ NOT NULL,
  sealed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  arrived_after BOOLEAN NOT NULL,
  message_id_header TEXT,
  inbound_email_id UUID,
  file_count INTEGER,
  file_names TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  routing_outcomes JSONB,
  original JSONB NOT NULL,
  CONSTRAINT sealed_care_intake_messages_number_key
    UNIQUE (tenant_id, intake_id, message_no),
  CONSTRAINT sealed_care_intake_messages_intake_same_tenant_fk
    FOREIGN KEY (tenant_id, intake_id)
    REFERENCES private.sealed_care_intakes (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_intake_messages_number_check CHECK (message_no > 0),
  CONSTRAINT sealed_care_intake_messages_kind_check
    CHECK (kind IN ('received', 'reply', 'note', 'system')),
  CONSTRAINT sealed_care_intake_messages_files_check CHECK (file_count >= 0)
);

CREATE UNIQUE INDEX sealed_care_intake_messages_mail_key
  ON private.sealed_care_intake_messages (tenant_id, inbound_email_id)
  WHERE inbound_email_id IS NOT NULL;
CREATE INDEX sealed_care_intake_messages_header_idx
  ON private.sealed_care_intake_messages (tenant_id, message_id_header)
  WHERE message_id_header IS NOT NULL;

COMMENT ON TABLE private.sealed_care_receivers IS
  'The people who receive conversations from Support for Member Care: who named them and who ended it (AL-2899). Rows are ended, never deleted. Being named counts only with live Member Care access.';
ALTER TABLE private.sealed_care_receivers ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sealed_care_receivers FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sealed_care_receivers
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.sealed_care_receivers
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.sealed_care_receivers TO tenant_guard;
GRANT UPDATE (ended_by, ended_at) ON TABLE private.sealed_care_receivers TO tenant_guard;

COMMENT ON TABLE private.sealed_care_intakes IS
  'Conversations handed over from Support to Member Care and sealed (AL-2899). conversation_id is the id the conversation had in Support; it is how Support knows to show its neutral notice.';
COMMENT ON COLUMN private.sealed_care_intakes.support_record IS
  'What Support held beside the messages: the conversation row, drafts, labels, assignments, Support audit lines and history lines. Kept because the transfer removes them from Support. No function returns it.';
ALTER TABLE private.sealed_care_intakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sealed_care_intakes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sealed_care_intakes
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.sealed_care_intakes
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.sealed_care_intakes TO tenant_guard;
GRANT UPDATE (
  last_arrived_at, reply_waiting_since, case_id, linked_by, linked_at, closed_by, closed_at
) ON TABLE private.sealed_care_intakes TO tenant_guard;

COMMENT ON TABLE private.sealed_care_intake_messages IS
  'The messages of a conversation handed over from Support, and later replies to it (AL-2899). Rows are only added. inbound_email_id has no foreign key: received mail may be removed one day, the sealed message stays.';
COMMENT ON COLUMN private.sealed_care_intake_messages.body_html IS
  'The formatted text, kept here only when the message had no plain text. The screens show it as plain text.';
COMMENT ON COLUMN private.sealed_care_intake_messages.file_count IS
  'How many files came with the message. NULL when Core could not find out. Core does not keep the files of Support mail.';
COMMENT ON COLUMN private.sealed_care_intake_messages.original IS
  'The rows this message was made from, as they were. No function returns it.';
COMMENT ON COLUMN private.sealed_care_intake_messages.routing_outcomes IS
  'Dispatch ids with a recorded routing failure and the outcome for each. Workflow summaries consult only this field, never the original mail or its audit.';
ALTER TABLE private.sealed_care_intake_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sealed_care_intake_messages FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sealed_care_intake_messages
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.sealed_care_intake_messages
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.sealed_care_intake_messages TO tenant_guard;

-- 2. The confidential log also records intakes and who receives them.

ALTER TABLE private.sealed_care_log ADD COLUMN intake_id UUID;
ALTER TABLE private.sealed_care_log
  ADD CONSTRAINT sealed_care_log_intake_same_tenant_fk
    FOREIGN KEY (tenant_id, intake_id)
    REFERENCES private.sealed_care_intakes (tenant_id, id) ON DELETE RESTRICT,
  DROP CONSTRAINT sealed_care_log_action_check,
  ADD CONSTRAINT sealed_care_log_action_check CHECK (action IN (
    'case_started', 'case_closed', 'case_reopened',
    'participant_added', 'participant_removed', 'participant_changed',
    'entry_added', 'case_opened', 'case_opened_in_emergency',
    'emergency_started', 'emergency_ended', 'case_taken_over',
    'emergency_reviewed',
    'receiver_named', 'receiver_removed',
    'intake_transferred', 'intake_opened', 'intake_opened_in_emergency',
    'intake_closed', 'intake_reopened', 'intake_linked'
  )),
  DROP CONSTRAINT sealed_care_log_subject_check,
  ADD CONSTRAINT sealed_care_log_subject_check CHECK (
    CASE
      WHEN action IN ('receiver_named', 'receiver_removed')
      THEN person_user_id IS NOT NULL AND num_nonnulls(case_id, emergency_id, intake_id) = 0
      WHEN action LIKE 'intake\_%' THEN intake_id IS NOT NULL
      ELSE intake_id IS NULL AND (case_id IS NOT NULL OR emergency_id IS NOT NULL)
    END
  ),
  DROP CONSTRAINT sealed_care_log_opened_check,
  ADD CONSTRAINT sealed_care_log_opened_check
    CHECK ((action IN ('case_opened', 'intake_opened')) = (opened_on IS NOT NULL));

CREATE UNIQUE INDEX sealed_care_log_intake_opened_once_a_day_key
  ON private.sealed_care_log (tenant_id, intake_id, actor_user_id, opened_on)
  WHERE intake_id IS NOT NULL AND opened_on IS NOT NULL;

-- 3. Received mail that was sealed. The row stays for the provider's message
-- id; no command in the guard's lane can read or change it any more.

ALTER TABLE public.email_inbound_messages
  ADD COLUMN withdrawn_at TIMESTAMPTZ,
  ADD COLUMN thread_review_required BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN public.email_inbound_messages.thread_review_required IS
  'The original mail waits for a confidential routing decision. It belongs to neither conversation until then (AL-2899).';
ALTER TABLE public.support_inbound_routing_reviews
  ADD COLUMN awaiting_thread BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN public.support_inbound_routing_reviews.awaiting_thread IS
  'Only an automatic wait for missing thread evidence can be reconsidered on arrival. A destination review remains a separate decision (AL-2899).';

CREATE POLICY hold_uncertain_mail ON public.email_inbound_messages
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND NOT thread_review_required
    AND (body_retrieval_status = 'available' OR conversation_id IS NOT NULL OR support_message_id IS NOT NULL)
  );
CREATE POLICY hold_uncertain_reviews ON public.support_inbound_routing_reviews
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND EXISTS (
      SELECT 1 FROM public.email_inbound_messages AS i
       WHERE i.tenant_id = support_inbound_routing_reviews.tenant_id
         AND i.id = support_inbound_routing_reviews.inbound_email_id
    )
  );
CREATE POLICY hold_uncertain_history ON public.support_audit_log
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  tenant_id = (SELECT authz.current_tenant_id())
  AND (
    metadata ->> 'inboundEmailId' IS NULL
    OR EXISTS (
      SELECT 1 FROM public.email_inbound_messages AS i
       WHERE i.tenant_id = support_audit_log.tenant_id
         AND i.id = CASE WHEN pg_catalog.pg_input_is_valid(support_audit_log.metadata ->> 'inboundEmailId', 'uuid')
                         THEN (support_audit_log.metadata ->> 'inboundEmailId')::UUID END
    )
  )
);
COMMENT ON COLUMN public.email_inbound_messages.withdrawn_at IS
  'When the content of this message left Support Hub for good. The row then holds no address, subject or text (AL-2899).';

CREATE POLICY withdrawn_mail_is_closed ON public.email_inbound_messages
  AS RESTRICTIVE FOR ALL TO tenant_guard
  USING (withdrawn_at IS NULL)
  WITH CHECK (withdrawn_at IS NULL);

CREATE FUNCTION private.inbound_email_is_withdrawn(
  p_tenant_id UUID,
  p_inbound_email_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.email_inbound_messages AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.tenant_id =
           NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID
       AND i.id = p_inbound_email_id
       AND i.withdrawn_at IS NOT NULL
  );
$$;

COMMENT ON FUNCTION private.inbound_email_is_withdrawn(UUID, UUID) IS
  'Whether this received message was withdrawn from Support (AL-2899). It runs as its owner, because the guard role cannot see such a row. EXECUTE for tenant_guard only.';
ALTER FUNCTION private.inbound_email_is_withdrawn(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.inbound_email_is_withdrawn(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.inbound_email_is_withdrawn(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.withdraw_sealed_mail(
  p_tenant_id UUID,
  p_intake_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_mail UUID[];
BEGIN
  IF p_tenant_id IS DISTINCT FROM
     NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID THEN
    RAISE EXCEPTION 'tenant_guard: another tenant is set' USING ERRCODE = '42501';
  END IF;

  v_mail := ARRAY(
    SELECT i.id
      FROM private.sealed_care_intake_messages AS sealed
      JOIN public.email_inbound_messages AS i
        ON i.tenant_id = sealed.tenant_id AND i.id = sealed.inbound_email_id
     WHERE sealed.tenant_id = p_tenant_id
       AND sealed.intake_id = p_intake_id
       AND i.withdrawn_at IS NULL
     ORDER BY i.id
       FOR UPDATE OF i
  );

  -- Freeze the result of each exhausted run before clearing its evidence.
  -- A retry does not turn an earlier failure into a success. If the same
  -- run could have recovered, only a receipt for this very message tells
  -- us which run delivered it. Older deliveries may lack that receipt.
  WITH history AS (
    SELECT i.id, a.verb, a.metadata,
           a.metadata ->> 'dispatchRequestId' AS dispatch
      FROM public.email_inbound_messages AS i
      JOIN public.support_audit_log AS a
        ON a.tenant_id = i.tenant_id AND a.metadata ->> 'inboundEmailId' = i.id::TEXT
      JOIN public.workflow_dispatch_requests AS d
        ON d.tenant_id = i.tenant_id AND d.subject_id = i.id::TEXT
       AND d.product_area = 'email' AND d.workflow_name = 'email/inbound-email.process.requested'
       AND d.subject_type = 'email_inbound_message'
       AND d.id = CASE WHEN pg_catalog.pg_input_is_valid(a.metadata ->> 'dispatchRequestId', 'uuid')
                       THEN (a.metadata ->> 'dispatchRequestId')::UUID END
     WHERE i.tenant_id = p_tenant_id AND i.id = ANY (v_mail)
       AND a.verb IN ('inbound_routing_failed', 'inbound_routing_retry_requested', 'inbound_routing_settled')
       AND a.conversation_id IS NULL
  ), failures AS (
    SELECT i.id, i.routing_failure_dispatch_id::TEXT AS dispatch
      FROM public.email_inbound_messages AS i
     WHERE i.tenant_id = p_tenant_id AND i.id = ANY (v_mail)
       AND i.routing_failure_dispatch_id IS NOT NULL
    UNION
    SELECT h.id, h.dispatch FROM history AS h WHERE h.verb = 'inbound_routing_failed'
  ), deliveries AS (
    -- The message and its receipt can commit before the worker links
    -- the mail. Match the captured Support message, including when a
    -- different legacy copy holds the intake's one mail reference.
    SELECT i.id, m.original #>> '{message,id}' AS message
      FROM private.sealed_care_intake_messages AS m
      JOIN public.email_inbound_messages AS i
        ON i.tenant_id = m.tenant_id AND i.id = ANY (v_mail)
       AND m.original #>> '{message,inbound_email_id}' = i.id::TEXT
       AND (i.support_message_id IS NULL OR m.original #>> '{message,id}' = i.support_message_id)
     WHERE m.tenant_id = p_tenant_id AND m.intake_id = p_intake_id
       AND m.original #>> '{message,id}' IS NOT NULL
  ), receipts AS (
    SELECT h.id, pg_catalog.min(h.dispatch) AS winner
      FROM history AS h
      JOIN deliveries AS m ON m.id = h.id
     WHERE h.verb = 'inbound_routing_settled'
       AND h.metadata = pg_catalog.jsonb_build_object(
             'dispatchRequestId', h.dispatch, 'inboundEmailId', h.id,
             'outcome', 'completed', 'supportMessageId', m.message)
     GROUP BY h.id HAVING pg_catalog.count(DISTINCT h.dispatch) = 1
  ), outcomes AS (
    SELECT f.id, pg_catalog.jsonb_object_agg(f.dispatch,
             CASE
               WHEN w.winner = f.dispatch THEN 'completed'
               WHEN w.winner IS NOT NULL
                    OR (i.support_message_id IS NULL AND NOT EXISTS (
                      SELECT 1 FROM deliveries AS m WHERE m.id = f.id
                    ))
                    OR EXISTS (
                      SELECT 1 FROM history AS h
                       WHERE h.id = f.id AND h.dispatch = f.dispatch
                         AND h.verb = 'inbound_routing_retry_requested'
                    ) THEN 'failed'
               ELSE 'unconfirmed'
             END) AS results
      FROM failures AS f
      JOIN public.email_inbound_messages AS i ON i.tenant_id = p_tenant_id AND i.id = f.id
      LEFT JOIN receipts AS w ON w.id = f.id
     GROUP BY f.id
  )
  UPDATE private.sealed_care_intake_messages AS m SET routing_outcomes = o.results
    FROM outcomes AS o
   WHERE m.tenant_id = p_tenant_id AND m.intake_id = p_intake_id AND m.inbound_email_id = o.id;

  DELETE FROM public.support_inbound_routing_reviews AS r
   WHERE r.tenant_id = p_tenant_id AND r.inbound_email_id = ANY (v_mail);

  DELETE FROM public.support_audit_log AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.metadata ->> 'inboundEmailId' = ANY (v_mail::TEXT[]);

  UPDATE public.email_inbound_messages AS i
     SET from_email = 'unknown@example.invalid',
         subject = NULL,
         to_recipients = '{}'::TEXT[],
         cc_recipients = '{}'::TEXT[],
         bcc_recipients = '{}'::TEXT[],
         payload = '{}'::JSONB,
         parsed_text = NULL,
         parsed_html = NULL,
         message_id_header = NULL,
         in_reply_to_header = NULL,
         references_headers = '{}'::TEXT[],
         conversation_id = NULL,
         support_message_id = 'withdrawn',
         routing_failure_dispatch_id = NULL,
         withdrawn_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_tenant_id AND i.id = ANY (v_mail);
END;
$$;

COMMENT ON FUNCTION private.withdraw_sealed_mail(UUID, UUID) IS
  'Empties the received mail whose copy is sealed in this intake, and removes its routing reviews and Support audit lines (AL-2899). It touches no other mail. EXECUTE for tenant_guard only.';
ALTER FUNCTION private.withdraw_sealed_mail(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdraw_sealed_mail(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.withdraw_sealed_mail(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.withdraw_support_conversation(
  p_tenant_id UUID,
  p_intake_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conversation_id TEXT;
  v_history UUID[];
  v_moves UUID[];
BEGIN
  IF p_tenant_id IS DISTINCT FROM
     NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID THEN
    RAISE EXCEPTION 'tenant_guard: another tenant is set' USING ERRCODE = '42501';
  END IF;

  SELECT i.conversation_id INTO STRICT v_conversation_id
    FROM private.sealed_care_intakes AS i
   WHERE i.tenant_id = p_tenant_id AND i.id = p_intake_id;

  v_history := ARRAY(
    SELECT e.id
      FROM public.communication_events AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.recipient_conversation_id = v_conversation_id
    UNION
    SELECT e.id
      FROM public.support_messages AS m
      JOIN public.communication_events AS e
        ON e.tenant_id = m.tenant_id AND e.support_message_id = m.id
     WHERE m.tenant_id = p_tenant_id
       AND m.conversation_id = v_conversation_id
  );

  v_moves := ARRAY(
    SELECT b.id
      FROM public.support_bulk_move_operations AS b
     WHERE b.tenant_id = p_tenant_id
       AND b.items @> pg_catalog.jsonb_build_array(
             pg_catalog.jsonb_build_object('conversationId', v_conversation_id)
           )
     ORDER BY b.id
       FOR UPDATE
  );

  UPDATE private.sealed_care_intakes AS i
     SET support_record = i.support_record || pg_catalog.jsonb_build_object(
           'history', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(e) ORDER BY e.occurred_at, e.id), '[]'::JSONB)
               FROM public.communication_events AS e
              WHERE e.tenant_id = p_tenant_id AND e.id = ANY (v_history)
           ),
           'history_relations', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) ORDER BY r.created_at, r.related_id), '[]'::JSONB)
               FROM public.communication_event_relations AS r
              WHERE r.tenant_id = p_tenant_id AND r.event_id = ANY (v_history)
           ),
           'bulk_moves', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.to_jsonb(b) || pg_catalog.jsonb_build_object('items', own.items)
                      ORDER BY b.created_at, b.id
                    ), '[]'::JSONB)
               FROM public.support_bulk_move_operations AS b
              CROSS JOIN LATERAL (
                SELECT pg_catalog.jsonb_agg(item.value ORDER BY item.ordinality) AS items
                  FROM pg_catalog.jsonb_array_elements(b.items) WITH ORDINALITY AS item
                 WHERE item.value ->> 'conversationId' = v_conversation_id
              ) AS own
              WHERE b.tenant_id = p_tenant_id AND b.id = ANY (v_moves)
           )
         )
   WHERE i.tenant_id = p_tenant_id AND i.id = p_intake_id;

  -- A move of several conversations at once stays for the others, as if this
  -- one had never been in it. A move of this one alone goes.
  UPDATE public.support_bulk_move_operations AS b
     SET items = others.items,
         status = others.status
    FROM (
      SELECT kept.id,
             pg_catalog.jsonb_agg(item.value ORDER BY item.ordinality) AS items,
             CASE
               WHEN pg_catalog.bool_or(item.value ->> 'status' = 'failed') THEN 'partial'
               ELSE 'completed'
             END AS status
        FROM public.support_bulk_move_operations AS kept
       CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(kept.items) WITH ORDINALITY AS item
       WHERE kept.tenant_id = p_tenant_id
         AND kept.id = ANY (v_moves)
         AND item.value ->> 'conversationId' IS DISTINCT FROM v_conversation_id
       GROUP BY kept.id
    ) AS others
   WHERE b.tenant_id = p_tenant_id AND b.id = others.id;
  DELETE FROM public.support_bulk_move_operations AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = ANY (v_moves)
     AND b.items @> pg_catalog.jsonb_build_array(
           pg_catalog.jsonb_build_object('conversationId', v_conversation_id)
         );

  DELETE FROM public.communication_events AS e
   WHERE e.tenant_id = p_tenant_id AND e.id = ANY (v_history);
  DELETE FROM public.support_conversations AS c
   WHERE c.tenant_id = p_tenant_id AND c.id = v_conversation_id;
END;
$$;

COMMENT ON FUNCTION private.withdraw_support_conversation(UUID, UUID) IS
  'Removes from Support the one conversation this intake is the sealed copy of, with its history lines and its place in earlier bulk moves, which it adds to the sealed record first (AL-2899). EXECUTE for tenant_guard only.';
ALTER FUNCTION private.withdraw_support_conversation(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdraw_support_conversation(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.withdraw_support_conversation(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.record_withdrawn_mail_files(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_status TEXT,
  p_attempts INTEGER,
  p_count INTEGER,
  p_error TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status TEXT;
BEGIN
  IF p_tenant_id IS DISTINCT FROM
     NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID THEN
    RAISE EXCEPTION 'tenant_guard: another tenant is set' USING ERRCODE = '42501';
  END IF;

  -- Sealing changes who can read the message, not which worker owns the attempt.
  v_status := pg_catalog.regexp_replace(p_status, '^unless_retrying:', '');
  UPDATE public.email_inbound_messages AS i
     SET attachment_retrieval_status = v_status,
         attachment_retrieval_attempts = p_attempts,
         attachment_retrieval_error = CASE WHEN v_status = 'failed' THEN p_error END,
         attachment_count = CASE
           WHEN v_status = 'failed' THEN i.attachment_count
           ELSE GREATEST(0, COALESCE(p_count, 0))
         END,
         attachments_retrieved_at = CASE
           WHEN v_status = 'failed' THEN i.attachments_retrieved_at
           ELSE pg_catalog.now()
         END
   WHERE i.tenant_id = p_tenant_id
     AND i.id = p_inbound_email_id
     AND i.withdrawn_at IS NOT NULL
     AND i.attachment_retrieval_attempts::BIGINT + 1 = p_attempts
     AND (p_status = v_status OR i.attachment_retrieval_status <> 'retrying');

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF v_status <> 'failed' THEN
    UPDATE private.sealed_care_intake_messages AS m
       SET file_count = GREATEST(0, COALESCE(p_count, 0))
     WHERE m.tenant_id = p_tenant_id
       AND m.inbound_email_id = p_inbound_email_id;
  END IF;
  RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION private.record_withdrawn_mail_files(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT) IS
  'Records on a withdrawn message, and on its sealed copy, how many files came with it, when the mail step finds out after the message was sealed (AL-2899). EXECUTE for tenant_guard only.';
ALTER FUNCTION private.record_withdrawn_mail_files(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.record_withdrawn_mail_files(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.record_withdrawn_mail_files(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT) TO tenant_guard;

-- Keep the access check and every unrelated outcome of the Mission Control workflow reader.
DO $patch$
DECLARE
  definition TEXT := pg_catalog.pg_get_functiondef('public.admin_workflow_run_summaries()'::regprocedure);
  change RECORD;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ($before$         AND r.subject_type NOT IN ('import_sweep', 'import_legal_hold')$before$,
     $after$         AND r.subject_type NOT IN ('import_sweep', 'import_legal_hold')
         AND NOT EXISTS (
           SELECT 1 FROM public.email_inbound_messages AS held
            WHERE r.subject_type = 'email_inbound_message'
              AND held.tenant_id = r.tenant_id
              AND held.thread_review_required
              AND held.id = CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid')
                                 THEN r.subject_id::UUID END
         )$after$),
    ($before$             WHEN r.invitation_key IS NOT NULL OR r.receipt_facts_id IS NOT NULL$before$,
     $after$             WHEN inbound.routing_outcome = 'failed' THEN 'failed'
             WHEN inbound.routing_outcome = 'unconfirmed' THEN 'processing'
             WHEN inbound.routing_outcome = 'completed' THEN 'completed'
             WHEN r.invitation_key IS NOT NULL OR r.receipt_facts_id IS NOT NULL$after$),
    ($before$             WHEN invitation.status IN ('sent', 'delivered') THEN NULL$before$,
     $after$             WHEN invitation.status IN ('sent', 'delivered') THEN NULL
             WHEN inbound.routing_outcome = 'failed' THEN 'inbound_routing_failed'
             WHEN inbound.routing_outcome = 'unconfirmed' THEN 'inbound_routing_unconfirmed'
             WHEN inbound.routing_outcome = 'completed' THEN NULL$after$),
    ($before$               i.support_message_id,
               i.body_retrieval_status,$before$,
     $after$               i.support_message_id,
               CASE WHEN i.withdrawn_at IS NOT NULL AND r.status <> 'dead_letter'
                          AND r.product_area = 'email' AND r.workflow_name = 'email/inbound-email.process.requested'
                          AND mail.outcome IS DISTINCT FROM 'attachments_failed'
                    THEN (
                      SELECT m.routing_outcomes ->> r.id::TEXT
                        FROM private.sealed_care_intake_messages AS m
                       WHERE m.tenant_id = i.tenant_id AND m.inbound_email_id = i.id
                    )
               END AS routing_outcome,
               i.body_retrieval_status,$after$)
  ) AS changes(before_text, after_text) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, change.before_text)) <> 2 THEN
      RAISE EXCEPTION 'AL-2899: unexpected workflow summary definition';
    END IF;
    definition := pg_catalog.replace(definition, change.before_text, change.after_text);
  END LOOP;
  EXECUTE definition;
END;
$patch$;

-- 4. Helpers of the entry points. Only the guard role runs them.

CREATE FUNCTION tenant_guard.lock_support_handover(
  p_tenant_id UUID,
  p_alone BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_key BIGINT := pg_catalog.hashtextextended('support_handover:' || p_tenant_id::TEXT, 0);
BEGIN
  PERFORM private.share_lock_tenant(p_tenant_id);

  IF p_alone THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(v_key);
  ELSE
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(v_key);
  END IF;
END;
$$;

COMMENT ON FUNCTION tenant_guard.lock_support_handover(UUID, BOOLEAN) IS
  'Lets a handover or receiving carer change run alone. Mail intake and bulk move retries share the lock. All lock the tenant first (AL-2899).';
ALTER FUNCTION tenant_guard.lock_support_handover(UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.lock_support_handover(UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lock_support_handover(UUID, BOOLEAN) TO tenant_guard;

CREATE FUNCTION tenant_guard.holds_care_access(
  p_tenant_id UUID,
  p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.user_id = p_user_id
       AND m.is_active
       AND m.revoked_at IS NULL
       AND 'care.access' = ANY (authz.assignment_capabilities(m.id))
  );
$$;

COMMENT ON FUNCTION tenant_guard.holds_care_access(UUID, UUID) IS
  'Whether this person holds live Member Care access in the organization now (AL-2899).';
ALTER FUNCTION tenant_guard.holds_care_access(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.holds_care_access(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.holds_care_access(UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.sealed_care_live_receivers(
  p_tenant_id UUID
)
RETURNS UUID[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.array_agg(r.user_id ORDER BY r.named_at, r.id), ARRAY[]::UUID[])
    FROM private.sealed_care_receivers AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.ended_at IS NULL
     AND tenant_guard.holds_care_access(r.tenant_id, r.user_id);
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_live_receivers(UUID) IS
  'The named receiving carers who hold live Member Care access now (AL-2899).';
ALTER FUNCTION tenant_guard.sealed_care_live_receivers(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_live_receivers(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_live_receivers(UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.sealed_care_intake_standing(
  p_tenant_id UUID,
  p_intake_id UUID,
  p_user_id UUID
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN i.case_id IS NOT NULL
           THEN tenant_guard.sealed_care_standing(i.tenant_id, i.case_id, p_user_id)
           WHEN p_user_id = ANY (tenant_guard.sealed_care_live_receivers(i.tenant_id))
           THEN 'receiver'
         END
    FROM private.sealed_care_intakes AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.id = p_intake_id;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_intake_standing(UUID, UUID, UUID) IS
  'What this person is to a sealed intake now: a receiving carer while it belongs to no case, then what they are to its case. NULL means the intake does not exist for them (AL-2899).';
ALTER FUNCTION tenant_guard.sealed_care_intake_standing(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_intake_standing(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_intake_standing(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.lock_sealed_care_intake(
  p_tenant_id UUID,
  p_intake_id UUID,
  p_user_id UUID
)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_standing TEXT;
BEGIN
  IF tenant_guard.sealed_care_intake_standing(p_tenant_id, p_intake_id, p_user_id) IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
     FROM private.sealed_care_intakes AS i
    WHERE i.tenant_id = p_tenant_id AND i.id = p_intake_id
      FOR UPDATE;

  v_standing := tenant_guard.sealed_care_intake_standing(p_tenant_id, p_intake_id, p_user_id);

  IF v_standing IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_standing;
END;
$$;

COMMENT ON FUNCTION tenant_guard.lock_sealed_care_intake(UUID, UUID, UUID) IS
  'Locks a sealed intake for a command and returns what the caller is to it. Somebody it does not exist for is answered before any lock on it, as for an unknown id (AL-2899).';
ALTER FUNCTION tenant_guard.lock_sealed_care_intake(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.lock_sealed_care_intake(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lock_sealed_care_intake(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.mail_thread_key(
  p_sender TEXT,
  p_subject TEXT
)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.lower(pg_catalog.btrim(COALESCE(
           pg_catalog.substring(p_sender, '<([^<>]+)>'), p_sender
         ))) || E'\n' || pg_catalog.lower(said.subject)
    FROM (
      SELECT pg_catalog.btrim(pg_catalog.regexp_replace(
               COALESCE(p_subject, ''), '^(\s*(re|fw|fwd)\s*:)+', '', 'i'
             )) AS subject
    ) AS said
   WHERE said.subject <> '';
$$;

COMMENT ON FUNCTION tenant_guard.mail_thread_key(TEXT, TEXT) IS
  'Sender and subject without reply marks. A possible match needs a decision and cannot by itself join two messages. NULL without a subject (AL-2899).';
ALTER FUNCTION tenant_guard.mail_thread_key(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.mail_thread_key(TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mail_thread_key(TEXT, TEXT) TO tenant_guard;

CREATE FUNCTION tenant_guard.mail_reply_ids(p_headers TEXT[])
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT ARRAY(
    SELECT DISTINCT candidate
      FROM pg_catalog.regexp_split_to_table(
        pg_catalog.array_to_string(p_headers, ' '), '[[:space:]]+|(?<=>)(?=<)'
      ) AS candidate
     WHERE candidate <> ''
  );
$$;

COMMENT ON FUNCTION tenant_guard.mail_reply_ids(TEXT[]) IS
  'Every message id in In-Reply-To and References, including several in a single header (AL-2899).';
ALTER FUNCTION tenant_guard.mail_reply_ids(TEXT[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.mail_reply_ids(TEXT[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mail_reply_ids(TEXT[]) TO tenant_guard;

CREATE FUNCTION tenant_guard.sealed_care_intake_of_mail(
  p_tenant_id UUID,
  p_answers TEXT[],
  p_thread_key TEXT
)
RETURNS TABLE (intake_id UUID, needs_review BOOLEAN, missing_parent BOOLEAN)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH headers AS (
    SELECT tenant_guard.mail_reply_ids(p_answers) AS ids
  ), named AS (
    SELECT DISTINCT i.id, i.conversation_id
      FROM private.sealed_care_intake_messages AS m
      JOIN private.sealed_care_intakes AS i
        ON i.tenant_id = m.tenant_id AND i.id = m.intake_id
     WHERE m.tenant_id = p_tenant_id
       AND m.message_id_header = ANY ((SELECT ids FROM headers)::TEXT[])
       AND pg_catalog.btrim(m.message_id_header) <> ''
  ), matches AS (
    SELECT ARRAY(SELECT n.id FROM named AS n) AS ids,
           EXISTS (
             SELECT 1
               FROM public.support_messages AS s
              WHERE s.tenant_id = p_tenant_id
                AND s.email_headers ? 'messageId'
                AND s.email_headers ->> 'messageId' = ANY ((SELECT ids FROM headers)::TEXT[])
                AND pg_catalog.btrim(s.email_headers ->> 'messageId') <> ''
                AND NOT EXISTS (
                  SELECT 1 FROM named AS n WHERE n.conversation_id = s.conversation_id
                )
           ) AS other_thread,
           pg_catalog.cardinality((SELECT ids FROM headers)) > 0 AS has_reference
  )
  SELECT CASE WHEN pg_catalog.cardinality(matches.ids) = 1 AND NOT matches.other_thread
              THEN matches.ids[1] END,
         CASE WHEN pg_catalog.cardinality(matches.ids) > 0
              THEN pg_catalog.cardinality(matches.ids) > 1 OR matches.other_thread
              ELSE NOT matches.other_thread AND p_thread_key IS NOT NULL AND EXISTS (
                SELECT 1
                  FROM private.sealed_care_intakes AS i
                  LEFT JOIN private.sealed_care_cases AS c
                    ON c.tenant_id = i.tenant_id AND c.id = i.case_id
                 WHERE i.tenant_id = p_tenant_id
                   AND i.closed_at IS NULL AND c.closed_at IS NULL
                   AND tenant_guard.mail_thread_key(i.sender_email, i.subject) = p_thread_key
              )
          END,
         matches.has_reference AND NOT matches.other_thread AND pg_catalog.cardinality(matches.ids) = 0
    FROM matches;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_intake_of_mail(UUID, TEXT[], TEXT) IS
  'Only an explicit reference to one sealed thread can attach a message. Conflicting references or a sender and subject shared with an open intake need a routing decision (AL-2899).';
ALTER FUNCTION tenant_guard.sealed_care_intake_of_mail(UUID, TEXT[], TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_intake_of_mail(UUID, TEXT[], TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_intake_of_mail(UUID, TEXT[], TEXT) TO tenant_guard;

CREATE FUNCTION tenant_guard.seal_received_mail(
  p_tenant_id UUID,
  p_intake_id UUID,
  p_inbound_email_id UUID,
  p_arrived_after BOOLEAN
)
RETURNS VOID
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  INSERT INTO private.sealed_care_intake_messages (
    tenant_id, intake_id, message_no, kind, author_email, body_text, body_html,
    posted_at, arrived_after, message_id_header, inbound_email_id, file_count, original
  )
  SELECT i.tenant_id, p_intake_id,
         1 + COALESCE((
           SELECT pg_catalog.max(m.message_no)
             FROM private.sealed_care_intake_messages AS m
            WHERE m.tenant_id = i.tenant_id AND m.intake_id = p_intake_id
         ), 0),
         'received', i.from_email, COALESCE(i.parsed_text, ''),
         CASE WHEN COALESCE(i.parsed_text, '') !~ '[^[:space:]]' THEN i.parsed_html END,
         COALESCE(i.received_at, i.created_at), p_arrived_after, i.message_id_header, i.id,
         CASE
           WHEN i.attachment_retrieval_status = 'available' THEN i.attachment_count
           WHEN i.attachment_retrieval_status = 'none' AND i.attachments_retrieved_at IS NOT NULL THEN 0
         END,
         pg_catalog.jsonb_build_object(
           'mail', pg_catalog.to_jsonb(i),
           'audit', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) ORDER BY a.created_at, a.id), '[]'::JSONB)
               FROM public.support_audit_log AS a
              WHERE a.tenant_id = i.tenant_id
                AND a.metadata ->> 'inboundEmailId' = i.id::TEXT
           )
         )
    FROM public.email_inbound_messages AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.id = p_inbound_email_id;
$$;

COMMENT ON FUNCTION tenant_guard.seal_received_mail(UUID, UUID, UUID, BOOLEAN) IS
  'Adds one received message to a sealed intake. The caller holds the handover lock and withdraws the mail afterwards (AL-2899).';
ALTER FUNCTION tenant_guard.seal_received_mail(UUID, UUID, UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.seal_received_mail(UUID, UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.seal_received_mail(UUID, UUID, UUID, BOOLEAN) TO tenant_guard;

-- A worker can stop between saving the body and looking up the destination.
-- Preserve an existing review, or open one in the same transaction as the hold.
CREATE FUNCTION tenant_guard.hold_support_thread(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_inboxes TEXT[],
  p_awaiting_thread BOOLEAN DEFAULT FALSE
)
RETURNS VOID
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH held AS (
    UPDATE public.email_inbound_messages AS i
       SET thread_review_required = TRUE
     WHERE i.tenant_id = p_tenant_id AND i.id = p_inbound_email_id
       AND i.support_message_id IS NULL AND i.conversation_id IS NULL
    RETURNING i.tenant_id, i.id
  )
  INSERT INTO public.support_inbound_routing_reviews (
    tenant_id, inbound_email_id, status, reason, candidate_inbox_ids, awaiting_thread
  )
  SELECT tenant_id, id, 'pending', 'ambiguous', p_inboxes, p_awaiting_thread FROM held
  ON CONFLICT (tenant_id, inbound_email_id) WHERE status = 'pending' DO NOTHING;
$$;
COMMENT ON FUNCTION tenant_guard.hold_support_thread(UUID, UUID, TEXT[], BOOLEAN) IS
  'Keep one unassigned message and its pending review together, outside ordinary staff views, while correlation is uncertain (AL-2899).';
ALTER FUNCTION tenant_guard.hold_support_thread(UUID, UUID, TEXT[], BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.hold_support_thread(UUID, UUID, TEXT[], BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_support_thread(UUID, UUID, TEXT[], BOOLEAN) TO tenant_guard;

-- Only the absence of a parent can be cured by later mail. A worker must
-- already have confirmed this one inbox. Process parents before children
-- without calling a function recursively on user-supplied headers.
CREATE FUNCTION tenant_guard.collect_waiting_replies(
  p_tenant_id UUID,
  p_intake_id UUID,
  p_arrived_after BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_inbox TEXT;
  v_waiting UUID;
  v_added BOOLEAN;
BEGIN
  SELECT i.support_record #>> '{conversation,inbox_id}' INTO v_inbox
    FROM private.sealed_care_intakes AS i
   WHERE i.tenant_id = p_tenant_id AND i.id = p_intake_id;
  LOOP
    v_added := FALSE;
    FOR v_waiting IN
      SELECT i.id
        FROM public.support_inbound_routing_reviews AS r
        JOIN public.email_inbound_messages AS i
          ON i.tenant_id = r.tenant_id AND i.id = r.inbound_email_id
        CROSS JOIN LATERAL tenant_guard.sealed_care_intake_of_mail(
          i.tenant_id, i.references_headers || i.in_reply_to_header, NULL
        ) AS decision
       WHERE r.tenant_id = p_tenant_id AND r.status = 'pending'
         AND r.awaiting_thread AND r.candidate_inbox_ids = ARRAY[v_inbox]
         AND i.thread_review_required AND i.body_retrieval_status = 'available'
         AND i.conversation_id IS NULL AND i.support_message_id IS NULL
         AND decision.intake_id = p_intake_id
         AND NOT EXISTS (
           SELECT 1 FROM private.sealed_care_intake_messages AS m
            WHERE m.tenant_id = i.tenant_id AND m.inbound_email_id = i.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM public.support_messages AS m
            WHERE m.tenant_id = i.tenant_id AND m.inbound_email_id = i.id
         )
       ORDER BY i.received_at, i.id
       FOR UPDATE OF i, r
    LOOP
      PERFORM tenant_guard.seal_received_mail(p_tenant_id, p_intake_id, v_waiting, p_arrived_after);
      v_added := TRUE;
    END LOOP;
    EXIT WHEN NOT v_added;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION tenant_guard.collect_waiting_replies(UUID, UUID, BOOLEAN) IS
  'Collects replies that now have one known parent thread in the confirmed inbox. The caller holds the exclusive handover lock and withdraws the copies together (AL-2899).';
ALTER FUNCTION tenant_guard.collect_waiting_replies(UUID, UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.collect_waiting_replies(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.collect_waiting_replies(UUID, UUID, BOOLEAN) TO tenant_guard;

CREATE FUNCTION tenant_guard.seal_later_reply(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_inbox_id TEXT DEFAULT NULL,
  p_transferring UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_mail public.email_inbound_messages%ROWTYPE;
  v_intake_id UUID;
  v_needs_review BOOLEAN;
  v_missing_parent BOOLEAN;
  v_review public.support_inbound_routing_reviews%ROWTYPE;
  v_recipients TEXT[];
  v_destination TEXT;
  v_expected TEXT;
BEGIN
  SELECT i.* INTO v_mail
    FROM public.email_inbound_messages AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.id = p_inbound_email_id
     AND i.support_message_id IS NULL
     AND i.body_retrieval_status = 'available'
     AND NOT EXISTS (
       SELECT 1
         FROM public.support_messages AS m
        WHERE m.tenant_id = i.tenant_id AND m.inbound_email_id = i.id
     )
     FOR UPDATE OF i;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  SELECT r.* INTO v_review
    FROM public.support_inbound_routing_reviews AS r
   WHERE r.tenant_id = p_tenant_id AND r.inbound_email_id = v_mail.id
     AND r.status = 'pending'
     FOR UPDATE;
  IF v_mail.thread_review_required AND NOT COALESCE(v_review.awaiting_thread, FALSE) THEN
    RETURN FALSE;
  END IF;

  SELECT decision.intake_id, decision.needs_review, decision.missing_parent
    INTO v_intake_id, v_needs_review, v_missing_parent
    FROM tenant_guard.sealed_care_intake_of_mail(
      p_tenant_id,
      v_mail.references_headers || v_mail.in_reply_to_header,
      tenant_guard.mail_thread_key(v_mail.from_email, v_mail.subject)
    ) AS decision;
  IF v_needs_review OR v_missing_parent THEN
    PERFORM tenant_guard.hold_support_thread(
      p_tenant_id, p_inbound_email_id, ARRAY[]::TEXT[], v_missing_parent
    );
    RETURN FALSE;
  END IF;
  IF v_intake_id IS NULL OR (p_transferring IS NOT NULL AND p_transferring <> v_intake_id) THEN
    RETURN FALSE;
  END IF;

  -- A direct, single inbox address can be checked before the worker finishes
  -- routing. Leave aliases, names and multiple recipients to the resolver.
  -- A review that predated handover always keeps its own evidence.
  SELECT i.support_record #>> '{conversation,inbox_id}' INTO v_expected
    FROM private.sealed_care_intakes AS i
   WHERE i.tenant_id = p_tenant_id AND i.id = v_intake_id;
  v_recipients := v_mail.to_recipients || v_mail.cc_recipients || v_mail.bcc_recipients;
  IF pg_catalog.cardinality(v_recipients) = 1 THEN
    SELECT i.id INTO v_destination FROM public.support_inboxes AS i
     WHERE i.tenant_id = p_tenant_id
       AND pg_catalog.lower(i.inbound_address) = pg_catalog.lower(v_recipients[1]);
  END IF;
  v_destination := COALESCE(v_destination, p_inbox_id);
  IF v_destination IS NULL OR v_destination IS DISTINCT FROM v_expected
     OR (p_inbox_id IS NOT NULL AND p_inbox_id <> v_expected)
     OR (v_review.id IS NOT NULL AND NOT v_review.awaiting_thread)
     OR (pg_catalog.cardinality(v_review.candidate_inbox_ids) > 0
         AND v_review.candidate_inbox_ids <> ARRAY[v_expected]) THEN
    PERFORM tenant_guard.hold_support_thread(
      p_tenant_id, p_inbound_email_id,
      pg_catalog.array_remove(ARRAY[v_destination], NULL), v_destination IS NULL
    );
    RETURN FALSE;
  END IF;

  PERFORM 1 FROM private.sealed_care_intakes AS i
   WHERE i.tenant_id = p_tenant_id AND i.id = v_intake_id FOR UPDATE;
  PERFORM tenant_guard.seal_received_mail(
    p_tenant_id, v_intake_id, p_inbound_email_id, p_transferring IS NULL
  );
  IF p_transferring IS NOT NULL THEN
    RETURN TRUE;
  END IF;
  PERFORM tenant_guard.collect_waiting_replies(p_tenant_id, v_intake_id, TRUE);
  PERFORM private.withdraw_sealed_mail(p_tenant_id, v_intake_id);

  UPDATE private.sealed_care_intakes AS i
     SET last_arrived_at = pg_catalog.clock_timestamp(),
         reply_waiting_since = COALESCE(i.reply_waiting_since, pg_catalog.clock_timestamp()),
         closed_at = NULL,
         closed_by = NULL
   WHERE i.tenant_id = p_tenant_id AND i.id = v_intake_id;

  RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION tenant_guard.seal_later_reply(UUID, UUID, TEXT, UUID) IS
  'Seals a received message that continues a handed over conversation with its intake, before Support can show it, and answers whether it did (AL-2899). A closed intake waits again. The caller holds the handover lock.';
ALTER FUNCTION tenant_guard.seal_later_reply(UUID, UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.seal_later_reply(UUID, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.seal_later_reply(UUID, UUID, TEXT, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- A retry locks its batch before the conversations. Handover removes a
-- conversation from each batch after locking the conversation. Take the
-- shared handover lock before the batch so the two cannot wait on each other.
DO $retry$
DECLARE
  definition TEXT := pg_catalog.pg_get_functiondef(
    'tenant_guard.support_retry_bulk_move(uuid,uuid,boolean)'::regprocedure);
  previous TEXT := $before$  SELECT b.*
    INTO v_batch
    FROM public.support_bulk_move_operations AS b$before$;
  replacement TEXT := $after$  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, FALSE);

  SELECT b.*
    INTO v_batch
    FROM public.support_bulk_move_operations AS b$after$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, previous)) <> 2 THEN
    RAISE EXCEPTION 'AL-2899: unexpected Support bulk retry definition';
  END IF;
  EXECUTE pg_catalog.replace(definition, previous, replacement);
END;
$retry$;

-- Saving a destination can also resume other mail to that address. Keep
-- the source and its siblings on hold until their thread is known.
DO $human_retries$
DECLARE
  target REGPROCEDURE;
  definition TEXT;
  previous TEXT := 'AND m.id = p_inbound_email_id';
  replacement TEXT := 'AND m.id = p_inbound_email_id AND NOT m.thread_review_required';
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'tenant_guard.support_request_inbound_retry(uuid,uuid,text)'::REGPROCEDURE,
    'tenant_guard.support_retry_inbound_routing(uuid,uuid,uuid)'::REGPROCEDURE
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, previous)) <> 2
       OR pg_catalog.strpos(definition, replacement) > 0 THEN
      RAISE EXCEPTION 'AL-2899: unexpected inbound retry definition for %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, previous, replacement);
  END LOOP;
END;
$human_retries$;

DO $save_route$
DECLARE
  definition TEXT := pg_catalog.pg_get_functiondef(
    'tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure);
  primary_before TEXT := $primary$  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_inbound_email_id;$primary$;
  primary_after TEXT := $primary$  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, TRUE);

  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_inbound_email_id
     AND NOT m.thread_review_required;$primary$;
  siblings_before TEXT := $siblings$       AND rev.inbound_email_id <> p_inbound_email_id$siblings$;
  siblings_after TEXT := $siblings$       AND rev.inbound_email_id <> p_inbound_email_id
       AND NOT m.thread_review_required$siblings$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, primary_before)) <> 2
     OR pg_catalog.cardinality(pg_catalog.string_to_array(definition, siblings_before)) <> 2 THEN
    RAISE EXCEPTION 'AL-2899: unexpected Support route save definition';
  END IF;
  EXECUTE pg_catalog.replace(
    pg_catalog.replace(definition, primary_before, primary_after),
    siblings_before, siblings_after
  );
END;
$save_route$;

-- 5. Support: the transfer, and what a visit to the old address finds.

CREATE FUNCTION tenant_guard.transfer_support_conversation(
  p_tenant_id UUID,
  p_conversation_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_conversation public.support_conversations%ROWTYPE;
  v_intake_id UUID;
  v_mail RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  IF NOT EXISTS (
    SELECT 1
      FROM public.support_agents AS a
     WHERE a.tenant_id = v_ctx.tenant_id
       AND a.user_id = v_ctx.actor_id
       AND a.is_active IS TRUE
  ) THEN
    RAISE EXCEPTION 'support_active_agent_required' USING ERRCODE = '42501';
  END IF;

  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, TRUE);

  IF EXISTS (
    SELECT 1
      FROM private.sealed_care_intakes AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.conversation_id = p_conversation_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('transferred', TRUE);
  END IF;

  PERFORM 1
     FROM public.email_inbound_messages AS i
    WHERE i.tenant_id = v_ctx.tenant_id
      AND (
        i.conversation_id = p_conversation_id
        OR i.id IN (
          SELECT m.inbound_email_id
            FROM public.support_messages AS m
           WHERE m.tenant_id = v_ctx.tenant_id AND m.conversation_id = p_conversation_id
        )
      )
    ORDER BY i.id
      FOR UPDATE;

  SELECT c.* INTO v_conversation
    FROM public.support_conversations AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = p_conversation_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown conversation: %', p_conversation_id USING ERRCODE = 'P0002';
  END IF;

  IF tenant_guard.sealed_care_live_receivers(v_ctx.tenant_id) = ARRAY[]::UUID[] THEN
    RAISE EXCEPTION 'Transfer unavailable'
      USING ERRCODE = '55000', HINT = 'SUPPORT_TRANSFER_UNAVAILABLE';
  END IF;

  INSERT INTO private.sealed_care_intakes (
    tenant_id, conversation_id, subject, sender_email, sender_name, transferred_by, support_record
  )
  VALUES (
    v_ctx.tenant_id, v_conversation.id, v_conversation.subject,
    v_conversation.external_contact_email, v_conversation.external_contact_name, v_ctx.actor_id,
    pg_catalog.jsonb_build_object(
      'conversation', pg_catalog.to_jsonb(v_conversation),
      'drafts', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m) ORDER BY m.created_at, m.id), '[]'::JSONB)
          FROM public.support_messages AS m
         WHERE m.tenant_id = v_ctx.tenant_id
           AND m.conversation_id = v_conversation.id
           AND m.delivery_state = 'draft'
      ),
      'labels', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l)), '[]'::JSONB)
          FROM public.support_conversation_labels AS l
         WHERE l.tenant_id = v_ctx.tenant_id AND l.conversation_id = v_conversation.id
      ),
      'assignments', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) ORDER BY a.created_at, a.id), '[]'::JSONB)
          FROM public.support_assignments AS a
         WHERE a.tenant_id = v_ctx.tenant_id AND a.conversation_id = v_conversation.id
      ),
      'audit', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) ORDER BY a.created_at, a.id), '[]'::JSONB)
          FROM public.support_audit_log AS a
         WHERE a.tenant_id = v_ctx.tenant_id AND a.conversation_id = v_conversation.id
      )
    )
  )
  RETURNING id INTO v_intake_id;

  INSERT INTO private.sealed_care_intake_messages (
    tenant_id, intake_id, message_no, kind, author_name, author_email, body_text, body_html,
    posted_at, arrived_after, message_id_header, inbound_email_id, file_count, file_names, original
  )
  SELECT m.tenant_id, v_intake_id,
         pg_catalog.row_number() OVER (ORDER BY m.posted_at, m.created_at, m.id),
         CASE
           WHEN m.type <> 'email' THEN m.type
           WHEN m.is_private THEN 'note'
           WHEN m.direction = 'inbound' THEN 'received'
           ELSE 'reply'
         END,
         m.author ->> 'name', m.author ->> 'email', COALESCE(m.body ->> 'text', ''),
         CASE WHEN COALESCE(m.body ->> 'text', '') !~ '[^[:space:]]' THEN m.body ->> 'html' END,
         m.posted_at, FALSE,
         COALESCE(NULLIF(pg_catalog.btrim(m.email_headers ->> 'messageId'), ''), i.message_id_header),
         CASE
           WHEN pg_catalog.row_number() OVER (
             PARTITION BY m.inbound_email_id
             ORDER BY (m.id IS NOT DISTINCT FROM i.support_message_id) DESC, m.created_at, m.id
           ) = 1 THEN i.id
         END,
         CASE
           WHEN i.id IS NULL
             OR (i.attachment_retrieval_status = 'none' AND i.attachments_retrieved_at IS NOT NULL)
           THEN files.held
           WHEN i.attachment_retrieval_status = 'available' THEN GREATEST(files.held, i.attachment_count)
         END,
         files.names,
         pg_catalog.jsonb_build_object(
           'message', pg_catalog.to_jsonb(m),
           'files', files.rows,
           'mail', pg_catalog.to_jsonb(i),
           'audit', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) ORDER BY a.created_at, a.id), '[]'::JSONB)
               FROM public.support_audit_log AS a
              WHERE a.tenant_id = i.tenant_id
                AND a.conversation_id IS NULL
                AND a.metadata ->> 'inboundEmailId' = i.id::TEXT
           )
         )
    FROM public.support_messages AS m
    LEFT JOIN public.email_inbound_messages AS i
      ON i.tenant_id = m.tenant_id AND i.id = m.inbound_email_id
    CROSS JOIN LATERAL (
      SELECT pg_catalog.count(*)::INTEGER AS held,
             COALESCE(pg_catalog.array_agg(f.filename ORDER BY f.created_at, f.id), ARRAY[]::TEXT[]) AS names,
             COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(f) ORDER BY f.created_at, f.id), '[]'::JSONB) AS rows
        FROM public.support_message_attachments AS f
       WHERE f.tenant_id = m.tenant_id AND f.message_id = m.id
    ) AS files
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.conversation_id = v_conversation.id
     AND m.delivery_state <> 'draft';

  FOR v_mail IN
    SELECT i.id, i.conversation_id
      FROM public.email_inbound_messages AS i
      LEFT JOIN LATERAL tenant_guard.sealed_care_intake_of_mail(
        i.tenant_id,
        i.references_headers || i.in_reply_to_header,
        tenant_guard.mail_thread_key(i.from_email, i.subject)
      ) AS decision ON i.conversation_id IS NULL
     WHERE i.tenant_id = v_ctx.tenant_id
       AND (NOT i.thread_review_required OR EXISTS (
             SELECT 1 FROM public.support_inbound_routing_reviews AS r
              WHERE r.tenant_id = i.tenant_id AND r.inbound_email_id = i.id
                AND r.status = 'pending' AND r.awaiting_thread
           ))
       AND NOT EXISTS (
         SELECT 1
           FROM private.sealed_care_intake_messages AS sealed
          WHERE sealed.tenant_id = i.tenant_id AND sealed.inbound_email_id = i.id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.support_messages AS m
          WHERE m.tenant_id = i.tenant_id
            AND m.inbound_email_id = i.id
            AND m.conversation_id <> v_conversation.id
       )
       AND (
         i.conversation_id = v_conversation.id
         OR (
           i.conversation_id IS NULL AND i.support_message_id IS NULL
           AND i.body_retrieval_status = 'available'
           AND (decision.intake_id = v_intake_id OR decision.needs_review)
         )
       )
     ORDER BY i.received_at, i.id
  LOOP
    IF v_mail.conversation_id IS NULL THEN
      PERFORM tenant_guard.seal_later_reply(v_ctx.tenant_id, v_mail.id, NULL, v_intake_id);
    ELSE
      PERFORM tenant_guard.seal_received_mail(v_ctx.tenant_id, v_intake_id, v_mail.id, FALSE);
    END IF;
  END LOOP;

  PERFORM private.withdraw_support_conversation(v_ctx.tenant_id, v_intake_id);
  PERFORM tenant_guard.collect_waiting_replies(v_ctx.tenant_id, v_intake_id, FALSE);
  PERFORM private.withdraw_sealed_mail(v_ctx.tenant_id, v_intake_id);

  INSERT INTO private.sealed_care_log (tenant_id, intake_id, actor_user_id, action)
  VALUES (v_ctx.tenant_id, v_intake_id, v_ctx.actor_id, 'intake_transferred');

  RETURN pg_catalog.jsonb_build_object('transferred', TRUE);
END;
$$;

COMMENT ON FUNCTION tenant_guard.transfer_support_conversation(UUID, TEXT) IS
  'Human command (AL-2899): moves a Support conversation into a sealed Member Care intake and removes it from Support. For an active Support agent, who gains no right to read it. The same conversation again answers the same. Refuses before any change while nobody receives.';
REVOKE ALL ON FUNCTION tenant_guard.transfer_support_conversation(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.transfer_support_conversation(UUID, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.support_conversation_was_transferred(
  p_tenant_id UUID,
  p_conversation_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');

  RETURN EXISTS (
    SELECT 1
      FROM private.sealed_care_intakes AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.conversation_id = p_conversation_id
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.support_conversation_was_transferred(UUID, TEXT) IS
  'Whether the conversation with exactly this id was handed over, for the neutral notice in Support Hub (AL-2899). It says nothing else: not to whom, by whom, when or why.';
REVOKE ALL ON FUNCTION tenant_guard.support_conversation_was_transferred(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.support_conversation_was_transferred(UUID, TEXT) TO authenticated;

-- 6. Member Care: who receives, the intakes, one intake, and what to do with it.

CREATE FUNCTION tenant_guard.sealed_care_receiving(
  p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_people JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'user_id', person.user_id,
             'name', person.name,
             'is_you', person.user_id = v_ctx.actor_id,
             'has_access', person.has_access,
             'receives', person.named_at IS NOT NULL,
             'named_at', person.named_at,
             'named_by_name', person.named_by_name
           ) ORDER BY person.name, person.user_id
         ), '[]'::JSONB)
    INTO v_people
    FROM (
      SELECT who.user_id,
             private.profile_display_name(who.user_id) AS name,
             tenant_guard.holds_care_access(v_ctx.tenant_id, who.user_id) AS has_access,
             r.named_at,
             CASE WHEN r.id IS NOT NULL THEN private.profile_display_name(r.named_by) END AS named_by_name
        FROM (
          SELECT m.user_id
            FROM authz.memberships AS m
           WHERE m.tenant_id = v_ctx.tenant_id AND m.is_active AND m.revoked_at IS NULL
          UNION
          SELECT named.user_id
            FROM private.sealed_care_receivers AS named
           WHERE named.tenant_id = v_ctx.tenant_id AND named.ended_at IS NULL
        ) AS who
        LEFT JOIN private.sealed_care_receivers AS r
          ON r.tenant_id = v_ctx.tenant_id
         AND r.user_id = who.user_id
         AND r.ended_at IS NULL
    ) AS person
   WHERE person.has_access OR person.named_at IS NOT NULL;

  RETURN pg_catalog.jsonb_build_object('people', v_people);
END;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_receiving(UUID) IS
  'Everybody who can receive conversations from Support, whether they do and who named them (AL-2899). A named person whose Member Care access ended is listed as such.';
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_receiving(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_receiving(UUID) TO authenticated;

CREATE FUNCTION tenant_guard.set_sealed_care_receiver(
  p_tenant_id UUID,
  p_user_id UUID,
  p_receives BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_changed BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  IF p_receives IS NULL THEN
    RAISE EXCEPTION 'Say whether this person receives conversations' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, TRUE);

  IF p_receives THEN
    IF NOT tenant_guard.holds_care_access(v_ctx.tenant_id, p_user_id) THEN
      RAISE EXCEPTION 'This person does not hold Member Care access'
        USING ERRCODE = '55000', HINT = 'SEALED_CARE_RECEIVER';
    END IF;

    INSERT INTO private.sealed_care_receivers (tenant_id, user_id, named_by)
    VALUES (v_ctx.tenant_id, p_user_id, v_ctx.actor_id)
    ON CONFLICT (tenant_id, user_id) WHERE ended_at IS NULL DO NOTHING;
  ELSE
    UPDATE private.sealed_care_receivers AS r
       SET ended_at = pg_catalog.clock_timestamp(), ended_by = v_ctx.actor_id
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.user_id = p_user_id
       AND r.ended_at IS NULL;
  END IF;

  v_changed := FOUND;

  IF v_changed THEN
    INSERT INTO private.sealed_care_log (tenant_id, actor_user_id, person_user_id, action)
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, p_user_id,
      CASE WHEN p_receives THEN 'receiver_named' ELSE 'receiver_removed' END
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object('changed', v_changed);
END;
$$;

COMMENT ON FUNCTION tenant_guard.set_sealed_care_receiver(UUID, UUID, BOOLEAN) IS
  'Human command (AL-2899): names a colleague with live Member Care access to receive conversations from Support, or ends that. Each change is recorded in the confidential log.';
REVOKE ALL ON FUNCTION tenant_guard.set_sealed_care_receiver(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_sealed_care_receiver(UUID, UUID, BOOLEAN) TO authenticated;

CREATE FUNCTION tenant_guard.sealed_care_intakes(
  p_tenant_id UUID,
  p_closed BOOLEAN,
  p_before TIMESTAMPTZ,
  p_before_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_receivers UUID[];
  v_receives BOOLEAN;
  v_items JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  v_receivers := tenant_guard.sealed_care_live_receivers(v_ctx.tenant_id);
  v_receives := v_ctx.actor_id = ANY (v_receivers);

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', page.id,
             'subject', page.subject,
             'sender_name', page.sender_name,
             'sender_email', page.sender_email,
             'transferred_at', page.transferred_at,
             'last_arrived_at', page.last_arrived_at,
             'new_reply', page.reply_waiting_since IS NOT NULL,
             'closed_at', page.closed_at,
             'personnel_id', page.missionary_id
           ) ORDER BY page.last_arrived_at DESC, page.id DESC
         ), '[]'::JSONB)
    INTO v_items
    FROM (
      SELECT i.id, i.subject, i.sender_name, i.sender_email, i.transferred_at, i.last_arrived_at,
             i.reply_waiting_since, i.closed_at, c.missionary_id
        FROM private.sealed_care_intakes AS i
        LEFT JOIN private.sealed_care_cases AS c
          ON c.tenant_id = i.tenant_id AND c.id = i.case_id
       WHERE i.tenant_id = v_ctx.tenant_id
         AND (i.closed_at IS NOT NULL) = COALESCE(p_closed, FALSE)
         AND CASE
               WHEN i.case_id IS NULL THEN v_receives
               ELSE i.reply_waiting_since IS NOT NULL
                 AND tenant_guard.sealed_care_standing(i.tenant_id, i.case_id, v_ctx.actor_id)
                     IN ('lead', 'counselor', 'carer')
             END
         AND (
           p_before IS NULL OR p_before_id IS NULL
           OR (i.last_arrived_at, i.id) < (p_before, p_before_id)
         )
       ORDER BY i.last_arrived_at DESC, i.id DESC
       LIMIT 51
    ) AS page;

  RETURN pg_catalog.jsonb_build_object(
    'receives', v_receives,
    'has_receiver', v_receivers <> ARRAY[]::UUID[],
    'waiting_for_receiver', CASE
      WHEN v_receivers = ARRAY[]::UUID[] THEN (
        SELECT pg_catalog.count(*)
          FROM private.sealed_care_intakes AS i
         WHERE i.tenant_id = v_ctx.tenant_id AND i.case_id IS NULL AND i.closed_at IS NULL
      )
      ELSE 0
    END,
    'items', CASE WHEN pg_catalog.jsonb_array_length(v_items) > 50 THEN v_items - 50 ELSE v_items END,
    'has_more', pg_catalog.jsonb_array_length(v_items) > 50
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_intakes(UUID, BOOLEAN, TIMESTAMPTZ, UUID) IS
  'The handed over conversations that wait for the caller, or the closed ones: all of them for a receiving carer, and new replies in a case of the callers own (AL-2899). While nobody receives, everybody with Member Care access gets the number that waits and nothing more.';
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_intakes(UUID, BOOLEAN, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_intakes(UUID, BOOLEAN, TIMESTAMPTZ, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.sealed_care_case_intakes(
  p_tenant_id UUID,
  p_case_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_items JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', i.id,
             'subject', i.subject,
             'transferred_at', i.transferred_at,
             'last_arrived_at', i.last_arrived_at,
             'new_reply', i.reply_waiting_since IS NOT NULL
           ) ORDER BY i.last_arrived_at DESC, i.id DESC
         ), '[]'::JSONB)
    INTO v_items
    FROM private.sealed_care_intakes AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.case_id = p_case_id;

  RETURN pg_catalog.jsonb_build_object('items', v_items);
END;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_case_intakes(UUID, UUID) IS
  'The conversations from Support that belong to a sealed case, for somebody the case exists for (AL-2899). Anybody else gets the answer of an unknown id.';
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_case_intakes(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_case_intakes(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.sealed_care_intake(
  p_tenant_id UUID,
  p_intake_id UUID,
  p_before_no INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_standing TEXT;
  v_case_id UUID;
  v_emergency_id UUID;
  v_opening TEXT;
  v_logged TEXT;
  v_messages JSONB;
  v_next INTEGER;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  LOOP
    v_standing := tenant_guard.lock_sealed_care_intake(v_ctx.tenant_id, p_intake_id, v_ctx.actor_id);
    SELECT i.case_id INTO v_case_id
      FROM private.sealed_care_intakes AS i
     WHERE i.tenant_id = v_ctx.tenant_id AND i.id = p_intake_id;
    v_emergency_id := tenant_guard.sealed_care_open_emergency(v_ctx.tenant_id, v_case_id, v_ctx.actor_id);
    IF v_standing = 'emergency' AND v_emergency_id IS NULL THEN
      RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
    END IF;

    v_opening := CASE WHEN v_standing = 'emergency' THEN v_emergency_id::TEXT ELSE 'own' END;
    EXIT WHEN v_opening = v_logged;

    IF v_standing = 'emergency' THEN
      INSERT INTO private.sealed_care_log (tenant_id, intake_id, case_id, emergency_id, actor_user_id, action)
      VALUES (v_ctx.tenant_id, p_intake_id, v_case_id, v_emergency_id, v_ctx.actor_id, 'intake_opened_in_emergency');
    ELSE
      INSERT INTO private.sealed_care_log (tenant_id, intake_id, actor_user_id, action, opened_on)
      VALUES (
        v_ctx.tenant_id, p_intake_id, v_ctx.actor_id, 'intake_opened',
        (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::DATE
      )
      ON CONFLICT (tenant_id, intake_id, actor_user_id, opened_on)
        WHERE intake_id IS NOT NULL AND opened_on IS NOT NULL
      DO NOTHING;
      UPDATE private.sealed_care_intakes AS i
         SET reply_waiting_since = NULL
       WHERE i.tenant_id = v_ctx.tenant_id
         AND i.id = p_intake_id
         AND i.reply_waiting_since IS NOT NULL
         AND p_before_no IS NULL;
    END IF;

    v_logged := v_opening;
  END LOOP;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', page.id,
             'message_no', page.message_no,
             'kind', page.kind,
             'author_name', page.author_name,
             'author_email', page.author_email,
             'text', page.body_text,
             'html', page.body_html,
             'posted_at', page.posted_at,
             'arrived_after', page.arrived_after,
             'was_sent', CASE
               WHEN page.kind = 'reply'
               THEN page.original #>> '{message,delivery_state}' IN ('sent', 'delivered')
             END,
             'file_count', page.file_count,
             'file_names', page.file_names
           ) ORDER BY page.message_no
         ), '[]'::JSONB),
         CASE WHEN pg_catalog.min(page.message_no) > 1 THEN pg_catalog.min(page.message_no) END
    INTO v_messages, v_next
    FROM (
      SELECT m.*
        FROM private.sealed_care_intake_messages AS m
       WHERE m.tenant_id = v_ctx.tenant_id
         AND m.intake_id = p_intake_id
         AND (p_before_no IS NULL OR m.message_no < p_before_no)
       ORDER BY m.message_no DESC
       LIMIT 50
    ) AS page;

  SELECT pg_catalog.jsonb_build_object(
           'id', i.id,
           'subject', i.subject,
           'sender_name', i.sender_name,
           'sender_email', i.sender_email,
           'transferred_at', i.transferred_at,
           'transferred_by_name', private.profile_display_name(i.transferred_by),
           'closed_at', i.closed_at,
           'standing', v_standing,
           'case', (
             SELECT pg_catalog.jsonb_build_object('id', c.id, 'personnel_id', c.missionary_id, 'purpose', c.purpose)
               FROM private.sealed_care_cases AS c
              WHERE c.tenant_id = i.tenant_id AND c.id = i.case_id
           ),
           'people', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'user_id', reader.user_id,
                        'name', private.profile_display_name(reader.user_id),
                        'is_you', reader.user_id = v_ctx.actor_id,
                        'until', reader.until
                      ) ORDER BY reader.until NULLS FIRST, reader.since, reader.user_id
                    ), '[]'::JSONB)
               FROM (
                 SELECT r.user_id, r.named_at AS since, NULL::TIMESTAMPTZ AS until
                   FROM private.sealed_care_receivers AS r
                  WHERE i.case_id IS NULL
                    AND r.tenant_id = i.tenant_id
                    AND r.ended_at IS NULL
                    AND tenant_guard.holds_care_access(r.tenant_id, r.user_id)
                 UNION ALL
                 SELECT pt.user_id, pt.joined_at, NULL
                   FROM private.sealed_care_participants AS pt
                   JOIN private.sealed_care_cases AS c
                     ON c.tenant_id = pt.tenant_id AND c.id = pt.case_id
                  WHERE pt.tenant_id = i.tenant_id
                    AND pt.case_id = i.case_id
                    AND pt.left_at IS NULL
                    AND tenant_guard.sealed_care_person_is_live(c.tenant_id, c.missionary_id, pt.user_id)
                 UNION ALL
                 SELECT e.user_id, e.started_at, e.expires_at
                   FROM private.sealed_care_emergency_reviews AS r
                   JOIN private.sealed_care_emergencies AS e
                     ON e.tenant_id = r.tenant_id AND e.id = r.emergency_id
                  WHERE r.tenant_id = i.tenant_id
                    AND r.case_id = i.case_id
                    AND e.id = tenant_guard.sealed_care_open_emergency(r.tenant_id, r.case_id, e.user_id)
                    AND tenant_guard.sealed_care_standing(r.tenant_id, r.case_id, e.user_id) = 'emergency'
               ) AS reader
           ),
           'messages', v_messages,
           'next_before_no', v_next
         )
    INTO v_answer
    FROM private.sealed_care_intakes AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.id = p_intake_id;

  RETURN v_answer;
END;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_intake(UUID, UUID, INTEGER) IS
  'One handed over conversation for somebody it exists for: who can see it and a page of its messages (AL-2899). Records the opening, and decides again after that write, which can wait. Anybody else gets the answer of an unknown id.';
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_intake(UUID, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_intake(UUID, UUID, INTEGER) TO authenticated;

CREATE FUNCTION tenant_guard.set_sealed_care_intake_closed(
  p_tenant_id UUID,
  p_intake_id UUID,
  p_closed BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_changed BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  IF p_closed IS NULL THEN
    RAISE EXCEPTION 'Say whether to close it' USING ERRCODE = '22023';
  END IF;

  IF tenant_guard.lock_sealed_care_intake(v_ctx.tenant_id, p_intake_id, v_ctx.actor_id) <> 'receiver' THEN
    RAISE EXCEPTION 'This conversation belongs to a case'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_INTAKE_LINKED';
  END IF;

  IF p_closed AND EXISTS (
    SELECT 1
      FROM private.sealed_care_intakes AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.id = p_intake_id
       AND i.reply_waiting_since IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'A new reply waits to be read'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_INTAKE_NEW_REPLY';
  END IF;

  UPDATE private.sealed_care_intakes AS i
     SET closed_at = CASE WHEN p_closed THEN pg_catalog.clock_timestamp() END,
         closed_by = CASE WHEN p_closed THEN v_ctx.actor_id END
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.id = p_intake_id
     AND (i.closed_at IS NOT NULL) <> p_closed;
  v_changed := FOUND;

  IF v_changed THEN
    INSERT INTO private.sealed_care_log (tenant_id, intake_id, actor_user_id, action)
    VALUES (
      v_ctx.tenant_id, p_intake_id, v_ctx.actor_id,
      CASE WHEN p_closed THEN 'intake_closed' ELSE 'intake_reopened' END
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object('changed', v_changed);
END;
$$;

COMMENT ON FUNCTION tenant_guard.set_sealed_care_intake_closed(UUID, UUID, BOOLEAN) IS
  'Human command (AL-2899): a receiving carer closes a handed over conversation that needs no case, or opens it again. It refuses to close one while a new reply waits to be read. A new reply opens it by itself.';
REVOKE ALL ON FUNCTION tenant_guard.set_sealed_care_intake_closed(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_sealed_care_intake_closed(UUID, UUID, BOOLEAN) TO authenticated;

CREATE FUNCTION tenant_guard.start_sealed_care_case_from_intake(
  p_tenant_id UUID,
  p_intake_id UUID,
  p_personnel_id UUID,
  p_request_id UUID,
  p_purpose TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_intake private.sealed_care_intakes%ROWTYPE;
  v_sent_before UUID;
  v_case JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');
  PERFORM tenant_guard.lock_sealed_care_intake(v_ctx.tenant_id, p_intake_id, v_ctx.actor_id);

  SELECT i.* INTO v_intake
    FROM private.sealed_care_intakes AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.id = p_intake_id;
  SELECT c.id INTO v_sent_before
    FROM private.sealed_care_cases AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.created_by = v_ctx.actor_id
     AND c.request_id = p_request_id;

  IF v_intake.case_id IS DISTINCT FROM v_sent_before THEN
    RAISE EXCEPTION 'This conversation belongs to another case'
      USING ERRCODE = '55000',
            HINT = CASE
              WHEN v_intake.case_id IS NULL THEN 'SEALED_CARE_REQUEST_REUSED'
              ELSE 'SEALED_CARE_INTAKE_LINKED'
            END;
  END IF;

  v_case := tenant_guard.start_sealed_care_case(v_ctx.tenant_id, p_personnel_id, p_request_id, p_purpose);

  IF v_intake.case_id IS NULL THEN
    -- The same request may have started this case for another conversation
    -- just now. The unique key made this call wait until that was committed.
    IF EXISTS (
      SELECT 1
        FROM private.sealed_care_intakes AS i
       WHERE i.tenant_id = v_ctx.tenant_id AND i.case_id = (v_case ->> 'id')::UUID
    ) THEN
      RAISE EXCEPTION 'This request id was used for something else'
        USING ERRCODE = '55000', HINT = 'SEALED_CARE_REQUEST_REUSED';
    END IF;

    UPDATE private.sealed_care_intakes AS i
       SET case_id = (v_case ->> 'id')::UUID,
           linked_by = v_ctx.actor_id,
           linked_at = pg_catalog.clock_timestamp(),
           closed_at = NULL,
           closed_by = NULL
     WHERE i.tenant_id = v_ctx.tenant_id AND i.id = p_intake_id;

    INSERT INTO private.sealed_care_log (tenant_id, intake_id, actor_user_id, action)
    VALUES (v_ctx.tenant_id, p_intake_id, v_ctx.actor_id, 'intake_linked');
  END IF;

  RETURN v_case;
END;
$$;

COMMENT ON FUNCTION tenant_guard.start_sealed_care_case_from_intake(UUID, UUID, UUID, UUID, TEXT) IS
  'Human command (AL-2899): starts a sealed case about the worker a receiving carer chose and gives it this conversation. From then on only that case has it. The same request again answers with that case.';
REVOKE ALL ON FUNCTION tenant_guard.start_sealed_care_case_from_intake(UUID, UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_sealed_care_case_from_intake(UUID, UUID, UUID, UUID, TEXT) TO authenticated;

-- The case log: a lead also reads what was done with the conversations that
-- belong to the case. Everything else is as before.

CREATE OR REPLACE FUNCTION tenant_guard.set_sealed_care_case_closed(
  p_tenant_id UUID,
  p_case_id UUID,
  p_closed BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_standing TEXT;
  v_closed BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  IF p_closed IS NULL THEN
    RAISE EXCEPTION 'Say whether the case is closed or reopened' USING ERRCODE = '22023';
  END IF;

  IF p_closed THEN
    IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) IS NULL THEN
      RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
    END IF;

    -- Mail marks a new reply while holding the intake. Lock it even when
    -- nothing waits yet, before taking the case lock used by the log.
    PERFORM 1
       FROM private.sealed_care_intakes AS i
      WHERE i.tenant_id = v_ctx.tenant_id AND i.case_id = p_case_id
      ORDER BY i.id
        FOR UPDATE;
  END IF;

  v_standing := tenant_guard.lock_sealed_care_case(v_ctx.tenant_id, p_case_id, v_ctx.actor_id);
  IF v_standing <> 'lead' THEN
    RAISE EXCEPTION 'Only a lead of this case can do this'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_LEAD_ONLY';
  END IF;

  IF p_closed AND tenant_guard.sealed_care_awaits_review(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) THEN
    RAISE EXCEPTION 'Your emergency access to this case waits for its review'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_REVIEW_FIRST';
  END IF;

  SELECT c.closed_at IS NOT NULL INTO v_closed
    FROM private.sealed_care_cases AS c
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id;
  IF v_closed = p_closed THEN
    RETURN pg_catalog.jsonb_build_object('changed', false);
  END IF;

  IF p_closed AND EXISTS (
    SELECT 1
      FROM private.sealed_care_intakes AS i
     WHERE i.tenant_id = v_ctx.tenant_id AND i.case_id = p_case_id
       AND i.reply_waiting_since IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'A new reply waits to be read'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_INTAKE_NEW_REPLY';
  END IF;

  UPDATE private.sealed_care_cases AS c
     SET closed_at = CASE WHEN p_closed THEN pg_catalog.clock_timestamp() END
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id;

  INSERT INTO private.sealed_care_log (tenant_id, case_id, actor_user_id, action)
  VALUES (
    v_ctx.tenant_id, p_case_id, v_ctx.actor_id,
    CASE WHEN p_closed THEN 'case_closed' ELSE 'case_reopened' END
  );

  RETURN pg_catalog.jsonb_build_object('changed', true);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.sealed_care_case_log(
  p_tenant_id UUID,
  p_case_id UUID,
  p_before TIMESTAMPTZ,
  p_before_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_items JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) IS DISTINCT FROM 'lead' THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', page.id,
             'action', page.action,
             'actor_name', private.profile_display_name(page.actor_user_id),
             'person_name', CASE
               WHEN page.person_user_id IS NOT NULL
               THEN private.profile_display_name(page.person_user_id)
             END,
             'care_role', page.care_role,
             'logged_at', page.logged_at
           ) ORDER BY page.logged_at DESC, page.id DESC
         ), '[]'::JSONB)
    INTO v_items
    FROM (
      SELECT l.id, l.action, l.actor_user_id, l.person_user_id, l.care_role, l.logged_at
        FROM private.sealed_care_log AS l
       WHERE l.tenant_id = v_ctx.tenant_id
         AND (
           l.case_id = p_case_id
           OR l.intake_id IN (
             SELECT i.id
               FROM private.sealed_care_intakes AS i
              WHERE i.tenant_id = v_ctx.tenant_id AND i.case_id = p_case_id
           )
         )
         AND (p_before IS NULL OR p_before_id IS NULL OR (l.logged_at, l.id) < (p_before, p_before_id))
       ORDER BY l.logged_at DESC, l.id DESC
       LIMIT 51
    ) AS page;

  RETURN pg_catalog.jsonb_build_object(
    'items', CASE WHEN pg_catalog.jsonb_array_length(v_items) > 50 THEN v_items - 50 ELSE v_items END,
    'has_more', pg_catalog.jsonb_array_length(v_items) > 50
  );
END;
$$;

-- 7. Reply bodies and routing take the exclusive lock before reading mail.
-- Concurrent arrivals then see either their parent or the waiting child.

CREATE OR REPLACE FUNCTION tenant_guard.inbound_email_record_body(p_tenant_id uuid, p_inbound_email_id uuid, p_status text, p_attempts integer, p_parsed_text text, p_parsed_html text, p_message_id_header text, p_in_reply_to_header text, p_references_headers text[], p_error text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.lock_support_handover(
    p_tenant_id,
    p_status = 'available' AND (p_in_reply_to_header IS NOT NULL OR pg_catalog.cardinality(p_references_headers) > 0)
  );

  IF private.inbound_email_is_withdrawn(p_tenant_id, p_inbound_email_id) THEN
    RETURN pg_catalog.jsonb_build_object('status', p_status, 'updated', TRUE);
  END IF;

  IF p_status = 'available' THEN
    UPDATE public.email_inbound_messages AS m
       SET parsed_text = p_parsed_text,
           parsed_html = p_parsed_html,
           message_id_header = p_message_id_header,
           in_reply_to_header = p_in_reply_to_header,
           references_headers = COALESCE(p_references_headers, m.references_headers),
           body_retrieval_status = 'available',
           body_retrieval_attempts = COALESCE(p_attempts, m.body_retrieval_attempts),
           body_retrieved_at = pg_catalog.now(),
           body_retrieval_error = NULL
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id
       AND NOT m.thread_review_required;
  ELSIF p_status = 'attempt_failed' THEN
    UPDATE public.email_inbound_messages AS m
       SET body_retrieval_attempts = COALESCE(p_attempts, m.body_retrieval_attempts),
           body_retrieval_error = p_error
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id;
  ELSIF p_status = 'failed' AND p_attempts IS NULL THEN
    UPDATE public.email_inbound_messages AS m
       SET body_retrieval_status = 'failed'
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id
       AND m.body_retrieval_status IN ('pending', 'processing');
  ELSIF p_status = 'failed' THEN
    UPDATE public.email_inbound_messages AS m
       SET body_retrieval_status = 'failed',
           body_retrieval_attempts = p_attempts,
           body_retrieval_error = p_error
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id;
  ELSE
    RAISE EXCEPTION 'Invalid body retrieval status.' USING ERRCODE = '22023';
  END IF;

  GET DIAGNOSTICS v_count = ROW_COUNT;

  IF p_status = 'available' AND v_count > 0 THEN
    PERFORM tenant_guard.seal_later_reply(p_tenant_id, p_inbound_email_id);
  END IF;

  RETURN pg_catalog.jsonb_build_object('status', p_status, 'updated', v_count > 0);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.inbound_email_record_attachments(p_tenant_id uuid, p_inbound_email_id uuid, p_status text, p_attempts integer, p_count integer, p_error text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_count INTEGER;
  v_status TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.lock_support_handover(p_tenant_id, FALSE);

  -- Non-retry workers opt out of consuming a concurrent staff claim. Plain
  -- statuses remain valid for the matching retry worker and older callers.
  v_status := pg_catalog.regexp_replace(p_status, '^unless_retrying:', '');

  IF v_status IN ('available', 'none', 'failed')
     AND private.inbound_email_is_withdrawn(p_tenant_id, p_inbound_email_id) THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', v_status,
      'updated', private.record_withdrawn_mail_files(
        p_tenant_id, p_inbound_email_id, p_status, p_attempts, p_count, p_error
      )
    );
  END IF;

  IF v_status IN ('available', 'none') THEN
    UPDATE public.email_inbound_messages AS m
       SET attachment_count = GREATEST(0, COALESCE(p_count, 0)),
           attachment_retrieval_status = v_status,
           attachment_retrieval_attempts = p_attempts,
           attachments_retrieved_at = pg_catalog.now(),
           attachment_retrieval_error = NULL
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id
       AND m.attachment_retrieval_attempts::BIGINT + 1 = p_attempts
       AND (p_status = v_status OR m.attachment_retrieval_status <> 'retrying');
  ELSIF v_status = 'failed' THEN
    UPDATE public.email_inbound_messages AS m
       SET attachment_retrieval_status = 'failed',
           attachment_retrieval_attempts = p_attempts,
           attachment_retrieval_error = p_error
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id
       AND m.attachment_retrieval_attempts::BIGINT + 1 = p_attempts
       AND (p_status = v_status OR m.attachment_retrieval_status <> 'retrying');
  ELSE
    RAISE EXCEPTION 'Invalid attachment retrieval status.' USING ERRCODE = '22023';
  END IF;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN pg_catalog.jsonb_build_object('status', v_status, 'updated', v_count > 0);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.inbound_email_ensure_routing_review(p_tenant_id uuid, p_inbound_email_id uuid, p_reason text, p_candidate_inbox_ids text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_created BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_reason IS NULL OR p_reason NOT IN ('no_route', 'ambiguous') THEN
    RAISE EXCEPTION 'Invalid routing review reason.' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_support_handover(p_tenant_id, FALSE);
  IF private.inbound_email_is_withdrawn(p_tenant_id, p_inbound_email_id) THEN
    RETURN pg_catalog.jsonb_build_object('created', FALSE);
  END IF;

  v_created := TRUE;
  BEGIN
    INSERT INTO public.support_inbound_routing_reviews (
      tenant_id, inbound_email_id, status, reason, candidate_inbox_ids
    )
    VALUES (
      p_tenant_id, p_inbound_email_id, 'pending', p_reason, COALESCE(p_candidate_inbox_ids, '{}'::TEXT[])
    );
  EXCEPTION WHEN unique_violation THEN
    v_created := FALSE;
    -- The body or the handover can precede the inbox lookup. Record that
    -- lookup once without replacing an earlier choice or its evidence.
    UPDATE public.support_inbound_routing_reviews AS r
       SET reason = p_reason,
           awaiting_thread = FALSE,
           candidate_inbox_ids = COALESCE(p_candidate_inbox_ids, '{}'::TEXT[]),
           updated_at = pg_catalog.clock_timestamp()
      FROM public.email_inbound_messages AS i
     WHERE r.tenant_id = p_tenant_id AND r.inbound_email_id = p_inbound_email_id
       AND i.tenant_id = r.tenant_id AND i.id = r.inbound_email_id
       AND i.thread_review_required AND r.status = 'pending'
       AND r.reason = 'ambiguous' AND (r.awaiting_thread OR pg_catalog.cardinality(r.candidate_inbox_ids) = 0)
       AND (p_reason = 'no_route' OR pg_catalog.cardinality(p_candidate_inbox_ids) > 0);
  END;

  RETURN pg_catalog.jsonb_build_object('created', v_created);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.inbound_email_route_to_support_hub(p_tenant_id uuid, p_inbound_email_id uuid, p_inbox_id text, p_from_address text, p_from_name text, p_to_addresses text[], p_cc_addresses text[], p_bcc_addresses text[], p_subject text, p_message_id_header text, p_in_reply_to_header text, p_references_headers text[], p_body_text text, p_body_html text, p_received_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_status TEXT;
  v_inbox_exists BOOLEAN;
  v_existing_conv_id TEXT;
  v_existing_msg_id TEXT;
  v_header_candidates TEXT[];
  v_conv public.support_conversations%ROWTYPE;
  v_found BOOLEAN;
  v_created BOOLEAN;
  v_threads TEXT[];
  v_received TIMESTAMPTZ;
  v_conv_id TEXT;
  v_msg_id TEXT;
  v_held BOOLEAN;
  v_saved_headers TEXT[];
  v_initial_message TEXT;
  v_arrived TEXT[];
  v_mail public.email_inbound_messages%ROWTYPE;
  v_subject TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT EXISTS(
    SELECT 1 FROM public.support_inboxes AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.id = p_inbox_id
  ) INTO v_inbox_exists;
  IF NOT v_inbox_exists THEN
    RAISE EXCEPTION 'Unknown support inbox: %', p_inbox_id USING ERRCODE = 'P0002';
  END IF;

  v_tenant_status := private.share_lock_tenant(p_tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'tenant_inactive',
      'conversation_id', NULL,
      'message_id', NULL,
      'created', FALSE
    );
  END IF;

  PERFORM tenant_guard.lock_support_handover(
    p_tenant_id, p_in_reply_to_header IS NOT NULL OR pg_catalog.cardinality(p_references_headers) > 0
  );
  IF private.inbound_email_is_withdrawn(p_tenant_id, p_inbound_email_id)
     OR tenant_guard.seal_later_reply(p_tenant_id, p_inbound_email_id, p_inbox_id) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'routed',
      'conversation_id', 'withdrawn',
      'message_id', 'withdrawn',
      'created', FALSE
    );
  END IF;

  SELECT m.thread_review_required,
         tenant_guard.mail_reply_ids(ARRAY[m.in_reply_to_header] || m.references_headers)
    INTO v_held, v_saved_headers
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_inbound_email_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;

  SELECT m.conversation_id, m.id
    INTO v_existing_conv_id, v_existing_msg_id
    FROM public.support_messages AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.inbound_email_id = p_inbound_email_id
   ORDER BY m.created_at ASC, m.id ASC
   LIMIT 1;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'routed',
      'conversation_id', v_existing_conv_id,
      'message_id', v_existing_msg_id,
      'created', FALSE
    );
  END IF;

  v_found := FALSE;
  v_header_candidates := tenant_guard.mail_reply_ids(ARRAY[p_in_reply_to_header] || p_references_headers);

  IF pg_catalog.cardinality(v_header_candidates) > 0 THEN
    -- Several references to the same conversation are one answer. More than
    -- one conversation, or a different inbox, needs an individual decision.
    v_threads := ARRAY(
      SELECT DISTINCT m.conversation_id
        FROM public.support_messages AS m
       WHERE m.tenant_id = p_tenant_id
         AND m.email_headers ? 'messageId'
         AND m.email_headers ->> 'messageId' = ANY (v_header_candidates)
       LIMIT 2
    );
    IF pg_catalog.cardinality(v_threads) = 1 THEN
      SELECT c.* INTO v_conv
        FROM public.support_conversations AS c
       WHERE c.tenant_id = p_tenant_id AND c.id = v_threads[1] AND c.inbox_id = p_inbox_id
       FOR UPDATE;
      v_found := FOUND;
    END IF;
    IF NOT v_found AND pg_catalog.cardinality(v_threads) > 0 THEN
      PERFORM tenant_guard.hold_support_thread(p_tenant_id, p_inbound_email_id, ARRAY[p_inbox_id]);
      RETURN pg_catalog.jsonb_build_object('outcome', 'review_pending');
    END IF;
  END IF;
  IF v_held THEN
    -- Only the provisional wait for this very parent may end here.
    -- An address decision, including a review with one candidate, stands.
    UPDATE public.support_inbound_routing_reviews AS r
       SET candidate_inbox_ids = ARRAY[p_inbox_id]
     WHERE r.tenant_id = p_tenant_id AND r.inbound_email_id = p_inbound_email_id
       AND r.status = 'pending' AND r.reason = 'ambiguous'
       AND pg_catalog.cardinality(r.candidate_inbox_ids) = 0;
    IF NOT v_found OR v_saved_headers IS DISTINCT FROM v_header_candidates OR NOT EXISTS (
      SELECT 1
        FROM public.support_inbound_routing_reviews AS r
        CROSS JOIN tenant_guard.sealed_care_intake_of_mail(p_tenant_id, v_saved_headers, NULL) AS decision
       WHERE r.tenant_id = p_tenant_id AND r.inbound_email_id = p_inbound_email_id
         AND r.status = 'pending' AND r.reason = 'ambiguous' AND r.awaiting_thread
         AND r.candidate_inbox_ids = ARRAY[p_inbox_id]
         AND decision.intake_id IS NULL AND NOT decision.needs_review AND NOT decision.missing_parent
       FOR UPDATE OF r
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'review_pending');
    END IF;
  END IF;
  -- A familiar sender and subject alone do not continue an ordinary thread.

  v_tenant_status := private.share_lock_tenant(p_tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'tenant_inactive',
      'conversation_id', NULL,
      'message_id', NULL,
      'created', FALSE
    );
  END IF;

  v_received := COALESCE(p_received_at, pg_catalog.now());
  v_created := NOT v_found;

  IF NOT v_found THEN
    v_conv_id := 'conv-' || pg_catalog.gen_random_uuid()::TEXT;
    v_subject := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_subject, '')), ''), '(no subject)');
    INSERT INTO public.support_conversations (
      tenant_id, id, inbox_id, subject, status, priority, channel,
      external_contact_email, external_contact_name, contact_ref,
      unread_count, message_count, first_message_at, last_message_at,
      last_customer_message_at, last_message_direction, board_order,
      created_at, updated_at
    )
    VALUES (
      p_tenant_id, v_conv_id, p_inbox_id, v_subject, 'open', 'normal', 'email',
      p_from_address, p_from_name, NULL,
      0, 0, v_received, v_received,
      v_received, 'inbound', 0,
      v_received, v_received
    )
    RETURNING * INTO v_conv;

    v_tenant_status := private.share_lock_tenant(p_tenant_id);
    IF v_tenant_status IS DISTINCT FROM 'active' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'tenant_inactive',
        'conversation_id', v_conv.id,
        'message_id', NULL,
        'created', TRUE
      );
    END IF;
  END IF;

  v_arrived := '{}';
  v_mail.id := p_inbound_email_id;
  v_mail.from_email := p_from_address;
  v_mail.parsed_html := p_body_html;
  v_mail.parsed_text := p_body_text;
  v_mail.message_id_header := p_message_id_header;
  v_mail.in_reply_to_header := p_in_reply_to_header;
  v_mail.references_headers := p_references_headers;
  v_mail.subject := p_subject;
  v_mail.to_recipients := p_to_addresses;
  v_mail.cc_recipients := p_cc_addresses;
  v_mail.bcc_recipients := p_bcc_addresses;
  LOOP
    v_msg_id := 'msg-inbound-' || pg_catalog.gen_random_uuid()::TEXT;
    INSERT INTO public.support_messages (
      tenant_id, id, conversation_id, type, direction, is_private, delivery_state,
      author, body, email_headers, outbound_send_log_id, inbound_email_id, posted_at
    )
    VALUES (
      p_tenant_id,
      v_msg_id,
      v_conv.id,
      'email',
      'inbound',
      FALSE,
      'delivered',
      pg_catalog.jsonb_build_object(
        'id', 'donor:' || pg_catalog.lower(v_mail.from_email),
        'role', 'donor',
        'name', COALESCE(CASE WHEN v_initial_message IS NULL THEN p_from_name END, v_mail.from_email),
        'email', v_mail.from_email,
        'avatarUrl', NULL
      ),
      pg_catalog.jsonb_build_object(
        'json', NULL,
        'html', COALESCE(v_mail.parsed_html, '<p>' || COALESCE(v_mail.parsed_text, '') || '</p>'),
        'text', COALESCE(v_mail.parsed_text, '')
      ),
      pg_catalog.jsonb_build_object(
        'messageId', v_mail.message_id_header,
        'inReplyTo', v_mail.in_reply_to_header,
        'references', COALESCE(pg_catalog.to_jsonb(v_mail.references_headers), '[]'::jsonb),
        'subject', v_mail.subject,
        'from', v_mail.from_email,
        'to', COALESCE(pg_catalog.to_jsonb(v_mail.to_recipients), '[]'::jsonb),
        'cc', COALESCE(pg_catalog.to_jsonb(v_mail.cc_recipients), '[]'::jsonb),
        'bcc', COALESCE(pg_catalog.to_jsonb(v_mail.bcc_recipients), '[]'::jsonb)
      ),
      NULL,
      v_mail.id,
      v_received
    );

    UPDATE public.support_conversations AS c
       SET message_count = c.message_count + 1,
           unread_count = c.unread_count + 1,
           last_message_at = GREATEST(c.last_message_at, v_received),
           last_customer_message_at = GREATEST(c.last_customer_message_at, v_received),
           last_message_direction = 'inbound',
           status = 'open',
           snoozed_until = NULL,
           resolved_at = NULL,
           updated_at = pg_catalog.now()
     WHERE c.tenant_id = p_tenant_id
       AND c.id = v_conv.id;

    IF v_held THEN
      UPDATE public.support_inbound_routing_reviews AS r
         SET status = 'resolved', resolved_at = pg_catalog.now(), awaiting_thread = FALSE
       WHERE r.tenant_id = p_tenant_id AND r.inbound_email_id = v_mail.id
         AND r.status = 'pending' AND r.awaiting_thread;
      UPDATE public.email_inbound_messages AS m
         SET thread_review_required = FALSE, conversation_id = v_conv.id, support_message_id = v_msg_id
       WHERE m.tenant_id = p_tenant_id AND m.id = v_mail.id;
    END IF;

    v_initial_message := COALESCE(v_initial_message, v_msg_id);
    EXIT WHEN v_mail.message_id_header IS NULL AND pg_catalog.cardinality(v_arrived) = 0;
    v_arrived := pg_catalog.array_append(v_arrived, v_mail.message_id_header);

    -- The worker may have finished before this parent arrived. Follow only
    -- its saved inbox decision, using the stored body and the same insert.
    SELECT i.* INTO v_mail
      FROM public.support_inbound_routing_reviews AS r
      JOIN public.email_inbound_messages AS i
        ON i.tenant_id = r.tenant_id AND i.id = r.inbound_email_id
      CROSS JOIN LATERAL tenant_guard.mail_reply_ids(i.references_headers || i.in_reply_to_header) AS h(ids)
      CROSS JOIN LATERAL tenant_guard.sealed_care_intake_of_mail(i.tenant_id, h.ids, NULL) AS decision
     WHERE r.tenant_id = p_tenant_id AND r.status = 'pending'
       AND r.awaiting_thread AND r.reason = 'ambiguous' AND r.candidate_inbox_ids = ARRAY[p_inbox_id]
       AND i.thread_review_required AND i.body_retrieval_status = 'available'
       AND i.conversation_id IS NULL AND i.support_message_id IS NULL
       AND h.ids && v_arrived
       AND decision.intake_id IS NULL AND NOT decision.needs_review AND NOT decision.missing_parent
       AND NOT EXISTS (
         SELECT 1 FROM public.support_messages AS m
          WHERE m.tenant_id = i.tenant_id AND m.inbound_email_id = i.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.support_messages AS m
          WHERE m.tenant_id = i.tenant_id AND m.conversation_id <> v_conv.id
            AND m.email_headers ? 'messageId' AND m.email_headers ->> 'messageId' = ANY (h.ids)
       )
     ORDER BY i.received_at, i.id LIMIT 1
     FOR UPDATE OF i, r;
    EXIT WHEN NOT FOUND;
    v_held := TRUE;
    v_received := COALESCE(v_mail.received_at, pg_catalog.now());
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'routed',
    'conversation_id', v_conv.id,
    'message_id', v_initial_message,
    'created', v_created
  );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- 8. Wrappers for the Data API. They run as the caller and take the tenant from the request.

CREATE FUNCTION public.transfer_support_conversation(
  p_conversation_id TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.transfer_support_conversation(authz.current_tenant_id(), p_conversation_id);
$$;
COMMENT ON FUNCTION public.transfer_support_conversation(TEXT) IS
  'Wrapper of tenant_guard.transfer_support_conversation for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.transfer_support_conversation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.transfer_support_conversation(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transfer_support_conversation(TEXT) TO authenticated;

CREATE FUNCTION public.support_conversation_was_transferred(
  p_conversation_id TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_conversation_was_transferred(authz.current_tenant_id(), p_conversation_id);
$$;
COMMENT ON FUNCTION public.support_conversation_was_transferred(TEXT) IS
  'Wrapper of tenant_guard.support_conversation_was_transferred for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.support_conversation_was_transferred(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.support_conversation_was_transferred(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.support_conversation_was_transferred(TEXT) TO authenticated;

CREATE FUNCTION public.sealed_care_receiving()
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.sealed_care_receiving(authz.current_tenant_id());
$$;
COMMENT ON FUNCTION public.sealed_care_receiving() IS
  'Wrapper of tenant_guard.sealed_care_receiving for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.sealed_care_receiving() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sealed_care_receiving()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sealed_care_receiving() TO authenticated;

CREATE FUNCTION public.set_sealed_care_receiver(
  p_user_id UUID,
  p_receives BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_sealed_care_receiver(authz.current_tenant_id(), p_user_id, p_receives);
$$;
COMMENT ON FUNCTION public.set_sealed_care_receiver(UUID, BOOLEAN) IS
  'Wrapper of tenant_guard.set_sealed_care_receiver for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.set_sealed_care_receiver(UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_sealed_care_receiver(UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_sealed_care_receiver(UUID, BOOLEAN) TO authenticated;

CREATE FUNCTION public.sealed_care_intakes(
  p_closed BOOLEAN,
  p_before TIMESTAMPTZ,
  p_before_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.sealed_care_intakes(authz.current_tenant_id(), p_closed, p_before, p_before_id);
$$;
COMMENT ON FUNCTION public.sealed_care_intakes(BOOLEAN, TIMESTAMPTZ, UUID) IS
  'Wrapper of tenant_guard.sealed_care_intakes for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.sealed_care_intakes(BOOLEAN, TIMESTAMPTZ, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sealed_care_intakes(BOOLEAN, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sealed_care_intakes(BOOLEAN, TIMESTAMPTZ, UUID) TO authenticated;

CREATE FUNCTION public.sealed_care_case_intakes(
  p_case_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.sealed_care_case_intakes(authz.current_tenant_id(), p_case_id);
$$;
COMMENT ON FUNCTION public.sealed_care_case_intakes(UUID) IS
  'Wrapper of tenant_guard.sealed_care_case_intakes for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.sealed_care_case_intakes(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sealed_care_case_intakes(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sealed_care_case_intakes(UUID) TO authenticated;

CREATE FUNCTION public.sealed_care_intake(
  p_intake_id UUID,
  p_before_no INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.sealed_care_intake(authz.current_tenant_id(), p_intake_id, p_before_no);
$$;
COMMENT ON FUNCTION public.sealed_care_intake(UUID, INTEGER) IS
  'Wrapper of tenant_guard.sealed_care_intake for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.sealed_care_intake(UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sealed_care_intake(UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sealed_care_intake(UUID, INTEGER) TO authenticated;

CREATE FUNCTION public.set_sealed_care_intake_closed(
  p_intake_id UUID,
  p_closed BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_sealed_care_intake_closed(authz.current_tenant_id(), p_intake_id, p_closed);
$$;
COMMENT ON FUNCTION public.set_sealed_care_intake_closed(UUID, BOOLEAN) IS
  'Wrapper of tenant_guard.set_sealed_care_intake_closed for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.set_sealed_care_intake_closed(UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_sealed_care_intake_closed(UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_sealed_care_intake_closed(UUID, BOOLEAN) TO authenticated;

CREATE FUNCTION public.start_sealed_care_case_from_intake(
  p_intake_id UUID,
  p_personnel_id UUID,
  p_request_id UUID,
  p_purpose TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_sealed_care_case_from_intake(
    authz.current_tenant_id(), p_intake_id, p_personnel_id, p_request_id, p_purpose
  );
$$;
COMMENT ON FUNCTION public.start_sealed_care_case_from_intake(UUID, UUID, UUID, TEXT) IS
  'Wrapper of tenant_guard.start_sealed_care_case_from_intake for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.start_sealed_care_case_from_intake(UUID, UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_sealed_care_case_from_intake(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_sealed_care_case_from_intake(UUID, UUID, UUID, TEXT) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
