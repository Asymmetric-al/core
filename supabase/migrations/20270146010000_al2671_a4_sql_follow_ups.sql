-- AL-2671 lane A4: SQL follow-ups from audit C1, WP3a and the plan-gap review.
-- Expand-only migration. It adds one private helper, one reader and one
-- delivery state, and replaces four functions in place with the same
-- signatures, owners and grants:
--   * private.legacy_gift_names_worker(uuid, uuid, uuid, uuid): whether a
--     legacy gift's applied corrections designate it to a worker, by the
--     rule Home and Analytics use (latest non-empty designation lines, else
--     the latest worker correction, else the stored worker). No grants.
--   * public.missionary_own_legacy_gifts(): the calling worker's legacy
--     gifts by that rule, so a gift moved to another worker shows for the
--     new worker and not the old one (audit C1 #4). Another worker's id
--     leaves as null.
--   * public.missionary_own_legacy_adjustments(uuid[]): also returns the
--     corrections of a gift moved onto the caller (audit C1 #4).
--   * platform.set_tenant_status: refuses any isolation but READ COMMITTED
--     (WP3a #1), and a legacy refund the gift already records, whole or
--     partial, no longer blocks closure (WP3a #3b).
--   * platform.operator_handoff_target: drops the always-true
--     core_completed_at IS NOT NULL test (WP3a #3c); the provisioning-row
--     join stays the check.
--   * public.support_messages: delivery state 'stored' (plan-gap miss 7);
--     tenant_guard.support_send_reply writes it for a reply that is only
--     stored. Existing 'queued' rows are not rewritten.
--
-- Locks: support_messages is ACCESS EXCLUSIVE while its check constraint is
-- swapped NOT VALID, then SHARE UPDATE EXCLUSIVE while it is validated; the
-- replaced functions take catalog locks only.
--
-- Check begins
-- SELECT
--   to_regprocedure('private.legacy_gift_names_worker(uuid,uuid,uuid,uuid)') IS NOT NULL AS names_worker,
--   to_regprocedure('public.missionary_own_legacy_gifts()') IS NOT NULL AS own_legacy_gifts,
--   pg_catalog.pg_get_functiondef('public.missionary_own_legacy_adjustments(uuid[])'::regprocedure) LIKE '%legacy_gift_names_worker%' AS moved_adjustments,
--   pg_catalog.pg_get_functiondef('platform.set_tenant_status(uuid,text,text)'::regprocedure) LIKE '%read_committed_required%' AS status_isolation_guard,
--   pg_catalog.pg_get_functiondef('platform.operator_handoff_target(uuid,uuid,text,text)'::regprocedure) NOT LIKE '%core_completed_at%' AS handoff_check,
--   pg_catalog.pg_get_functiondef('tenant_guard.support_send_reply(uuid,text,text,jsonb,text,text,jsonb)'::regprocedure) LIKE '%ELSE ''stored'' END%' AS stored_reply,
--   (SELECT c.convalidated AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%''stored''%'
--      FROM pg_catalog.pg_constraint AS c
--     WHERE c.conrelid = 'public.support_messages'::regclass
--       AND c.conname = 'support_messages_delivery_state_chk') AS stored_state;
-- Check ends
--
-- Down (only after the build that reads missionary_own_legacy_gifts and the
-- stored state is rolled back) restores the 20270141010000, 20270139010000,
-- 20270138500000 and 20270135010000 definitions, moves stored replies back
-- to queued, restores the constraint and drops the reader and the helper.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- CREATE OR REPLACE FUNCTION public.missionary_own_legacy_adjustments(
--   p_donation_ids UUID[]
-- )
-- RETURNS TABLE(
--   id UUID,
--   donation_id UUID,
--   status TEXT,
--   effective_values JSONB,
--   created_at TIMESTAMPTZ
-- )
-- LANGUAGE plpgsql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_scope RECORD;
-- BEGIN
--   SELECT s.out_tenant_id AS tenant_id,
--          s.out_worker_id AS worker_id
--     INTO v_scope
--     FROM private.require_caller_missionary_worker() AS s;
--
--   IF p_donation_ids IS NULL OR pg_catalog.cardinality(p_donation_ids) = 0 THEN
--     RETURN;
--   END IF;
--   IF pg_catalog.cardinality(p_donation_ids) > 1000 THEN
--     RAISE EXCEPTION 'missionary_own_legacy_adjustments: at most 1000 gifts per call'
--       USING ERRCODE = '22023', HINT = 'too_many_donation_ids';
--   END IF;
--
--   RETURN QUERY
--   SELECT adj.id,
--          adj.donation_id,
--          adj.status,
--          (
--            SELECT COALESCE(
--                     pg_catalog.jsonb_object_agg(
--                       kv.key,
--                       CASE
--                         WHEN kv.key = 'missionaryId'
--                              AND kv.value IS DISTINCT FROM pg_catalog.to_jsonb(v_scope.worker_id::TEXT) THEN 'null'::JSONB
--                         WHEN kv.key = 'designationLines'
--                              AND pg_catalog.jsonb_typeof(kv.value) = 'array' THEN (
--                           SELECT COALESCE(
--                                    pg_catalog.jsonb_agg(
--                                      (
--                                        SELECT COALESCE(
--                                                 pg_catalog.jsonb_object_agg(
--                                                   line_kv.key,
--                                                   CASE
--                                                     WHEN line_kv.key = 'missionaryId'
--                                                          AND line_kv.value IS DISTINCT FROM pg_catalog.to_jsonb(v_scope.worker_id::TEXT) THEN 'null'::JSONB
--                                                     ELSE line_kv.value
--                                                   END
--                                                 ),
--                                                 '{}'::JSONB
--                                               )
--                                          FROM pg_catalog.jsonb_each(
--                                                 CASE
--                                                   WHEN pg_catalog.jsonb_typeof(line.value) = 'object' THEN line.value
--                                                   ELSE '{}'::JSONB
--                                                 END
--                                               ) AS line_kv
--                                         WHERE line_kv.key IN ('id', 'amountCents', 'fundId', 'missionaryId')
--                                      )
--                                      ORDER BY line.ordinality
--                                    ),
--                                    '[]'::JSONB
--                                  )
--                             FROM pg_catalog.jsonb_array_elements(kv.value)
--                                  WITH ORDINALITY AS line(value, ordinality)
--                         )
--                         ELSE kv.value
--                       END
--                     ),
--                     '{}'::JSONB
--                   )
--              FROM pg_catalog.jsonb_each(
--                     CASE
--                       WHEN pg_catalog.jsonb_typeof(adj.effective_values) = 'object' THEN adj.effective_values
--                       ELSE '{}'::JSONB
--                     END
--                   ) AS kv
--             WHERE kv.key IN ('amountCents', 'currency', 'fundId', 'missionaryId', 'paymentStatus', 'designationLines')
--               AND (kv.key <> 'designationLines' OR pg_catalog.jsonb_typeof(kv.value) = 'array')
--          ),
--          adj.created_at
--     FROM public.contribution_adjustments AS adj
--     JOIN public.donations AS gift
--       ON gift.tenant_id = adj.tenant_id
--      AND gift.id = adj.donation_id
--    WHERE adj.tenant_id = v_scope.tenant_id
--      AND adj.status = 'applied'
--      AND adj.donation_id = ANY (p_donation_ids)
--      AND gift.missionary_id = v_scope.worker_id
--      AND gift.intake_format = 'legacy_header'
--    ORDER BY adj.created_at ASC, adj.id ASC;
-- END;
-- $$;
--
-- DROP FUNCTION IF EXISTS public.missionary_own_legacy_gifts();
-- DROP FUNCTION IF EXISTS private.legacy_gift_names_worker(uuid, uuid, uuid, uuid);
--
-- CREATE OR REPLACE FUNCTION platform.set_tenant_status(
--   p_tenant_id uuid,
--   p_status text,
--   p_reason text
-- )
-- RETURNS jsonb
-- LANGUAGE plpgsql
-- VOLATILE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_operator uuid := platform.require_operator();
--   v_reason text;
--   v_previous_status text;
--   v_updated_at timestamptz;
-- BEGIN
--   IF p_tenant_id IS NULL THEN
--     RAISE EXCEPTION 'platform: tenant id is required'
--       USING ERRCODE = '22023';
--   END IF;
--
--   IF p_status IS NULL OR p_status NOT IN ('active', 'suspended', 'closed') THEN
--     RAISE EXCEPTION 'platform: status must be active, suspended, or closed'
--       USING ERRCODE = '22023';
--   END IF;
--
--   v_reason := pg_catalog.btrim(
--     p_reason,
--     E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
--   );
--   IF p_reason IS NULL OR (pg_catalog.char_length(v_reason) BETWEEN 1 AND 500) IS NOT TRUE THEN
--     RAISE EXCEPTION 'platform: a reason of 1 to 500 characters is required'
--       USING ERRCODE = '22023';
--   END IF;
--
--   PERFORM 1
--      FROM authz.platform_operators AS o
--     WHERE o.user_id = v_operator
--       FOR SHARE;
--   PERFORM platform.require_operator();
--
--   SELECT t.status, t.updated_at
--     INTO v_previous_status, v_updated_at
--     FROM public.tenants AS t
--    WHERE t.id = p_tenant_id
--      FOR UPDATE;
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'platform: organization not found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   IF v_previous_status = p_status THEN
--     RETURN pg_catalog.jsonb_build_object(
--       'tenantId', p_tenant_id,
--       'previousStatus', v_previous_status,
--       'status', v_previous_status,
--       'changed', false,
--       'updatedAt', v_updated_at
--     );
--   END IF;
--
--   IF v_previous_status = 'closed' THEN
--     RAISE EXCEPTION 'tenant_closed_is_terminal'
--       USING ERRCODE = '40001';
--   END IF;
--
--   IF p_status = 'closed' THEN
--     IF EXISTS (
--          SELECT 1
--            FROM public.donor_pledges AS dp
--           WHERE dp.tenant_id = p_tenant_id
--             AND dp.status IN ('active', 'past_due', 'paused')
--        )
--        OR EXISTS (
--          SELECT 1 FROM public.donations AS d
--           WHERE d.tenant_id = p_tenant_id AND d.status IN ('pending', 'processing')
--        )
--        OR EXISTS (
--          SELECT 1 FROM public.donation_saga_outbox AS dso
--           WHERE dso.tenant_id = p_tenant_id
--             AND ((dso.kind = 'legacy_saga' AND dso.status <> 'completed')
--               OR (dso.kind = 'provider_request' AND (dso.outcome_unknown OR
--                   dso.status IN ('queued', 'sending', 'retry_wait', 'parked', 'dead_letter'))))
--        )
--        OR EXISTS (
--          SELECT 1 FROM public.stripe_connect_events AS e
--           WHERE e.tenant_id = p_tenant_id
--             AND e.processing_status IN ('received', 'processing', 'failed', 'dead_letter', 'deferred')
--        )
--        OR EXISTS (
--          SELECT 1 FROM public.stripe_raw_events AS e
--           WHERE e.tenant_id = p_tenant_id
--             AND e.processing_status IN ('received', 'processing', 'failed', 'dead_letter')
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.staged_gifts AS sg
--           WHERE sg.tenant_id = p_tenant_id
--             AND sg.status IN ('received', 'needs_review', 'ready_to_post')
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.contribution_correction_requests AS ccr
--           WHERE ccr.tenant_id = p_tenant_id
--             AND ccr.status IN ('pending', 'decision_pending')
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.contribution_refund_attempts AS cra
--           WHERE cra.tenant_id = p_tenant_id
--             AND (
--               cra.state = 'claimed'
--               OR cra.provider_outcome ->> 'status' IN ('pending', 'requires_action')
--               OR (cra.provider_outcome ->> 'status' = 'local_update_failed' AND NOT EXISTS (
--                 SELECT 1 FROM public.donations AS d
--                  WHERE d.tenant_id = cra.tenant_id AND d.id = cra.donation_id
--                    AND ((d.intake_format = 'legacy_header' AND d.status = 'refunded'
--                          AND d.refund_amount = d.amount AND cra.provider_reference_id = ANY(d.stripe_refund_ids))
--                      OR EXISTS (
--                        SELECT 1 FROM private.gift_refunds AS f
--                         WHERE f.tenant_id = d.tenant_id AND f.donation_id = d.id
--                           AND f.account = d.provider_account_ref AND f.livemode = d.livemode
--                           AND f.currency = d.currency AND f.refund_id = cra.provider_reference_id
--                           AND f.amount = cra.requested_amount AND f.state = 'confirmed'
--                      ))
--               ))
--             )
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM private.gift_refunds AS gr
--           WHERE gr.tenant_id = p_tenant_id
--             AND (gr.state = 'pending' OR (gr.state = 'confirmed' AND NOT gr.posted AND NOT EXISTS (
--               SELECT 1 FROM public.staged_gifts AS sg
--                 JOIN public.donations AS d ON d.tenant_id = sg.tenant_id AND d.id = sg.donation_id
--                WHERE sg.tenant_id = gr.tenant_id AND sg.donation_id = gr.donation_id
--                  AND d.intake_format = 'line_based' AND sg.status = 'refunded' AND NOT EXISTS (
--                    SELECT 1 FROM public.posted_gifts AS pg
--                     WHERE pg.tenant_id = sg.tenant_id AND pg.donation_id = sg.donation_id
--                  )
--             )))
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM private.posted_refund_reservations AS prr
--           WHERE prr.tenant_id = p_tenant_id
--             AND prr.state = 'held'
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.gift_disputes AS gd
--           WHERE gd.tenant_id = p_tenant_id
--             AND (gd.status IN ('warning', 'open') OR (gd.status = 'lost' AND NOT gd.loss_posted))
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.payment_repair_cases AS prc
--           WHERE prc.tenant_id = p_tenant_id
--             AND prc.resolved_at IS NULL
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.payment_event_cases AS pec
--           WHERE pec.tenant_id = p_tenant_id
--             AND pec.resolved_at IS NULL
--        ) THEN
--       RAISE EXCEPTION 'tenant_has_active_obligations'
--         USING ERRCODE = '40001';
--     END IF;
--   END IF;
--
--   UPDATE public.tenants
--      SET status = p_status,
--          updated_at = pg_catalog.now()
--    WHERE id = p_tenant_id
--   RETURNING updated_at INTO v_updated_at;
--
--   INSERT INTO public.audit_logs (
--     tenant_id,
--     user_id,
--     action,
--     resource_type,
--     resource_id,
--     details
--   )
--   VALUES (
--     p_tenant_id,
--     v_operator,
--     'tenant_status_changed',
--     'tenant',
--     p_tenant_id::text,
--     pg_catalog.jsonb_build_object(
--       'operator_user_id', v_operator,
--       'tenant_id', p_tenant_id,
--       'previous_status', v_previous_status,
--       'new_status', p_status,
--       'reason', v_reason
--     )
--   );
--
--   RETURN pg_catalog.jsonb_build_object(
--     'tenantId', p_tenant_id,
--     'previousStatus', v_previous_status,
--     'status', p_status,
--     'changed', true,
--     'updatedAt', v_updated_at
--   );
-- END;
-- $$;
--
-- CREATE OR REPLACE FUNCTION platform.operator_handoff_target(p_tenant_id uuid,p_target_id uuid,p_kind text,p_email text) RETURNS jsonb
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
-- DECLARE
--   actor uuid := platform.require_operator();
--   mailbox text := public.normalize_email(p_email);
--   login uuid;
--   surface text;
--   invitation_selector text;
--   expires timestamptz;
-- BEGIN
--   PERFORM 1 FROM public.tenants WHERE id=p_tenant_id AND status='active' FOR NO KEY UPDATE;
--   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
--   PERFORM 1 FROM authz.platform_operators WHERE user_id=actor FOR SHARE;
--   PERFORM platform.require_operator();
--   login := private.login_by_email(mailbox);
--   IF p_kind='invitation' THEN
--     SELECT i.selector, i.expires_at, i.role::text INTO invitation_selector, expires, surface
--       FROM platform.tenant_provisioning p JOIN public.membership_invitations i
--         ON i.tenant_id=p.tenant_id
--      WHERE p.tenant_id=p_tenant_id AND p.core_completed_at IS NOT NULL
--        AND i.id=p_target_id AND i.status='issued' AND i.revoked_at IS NULL AND i.accepted_at IS NULL
--        AND i.expires_at>clock_timestamp()+interval '1 minute'
--        AND i.email_normalized=mailbox AND i.is_tenant_admin AND i.purpose='operator_admin_invite'
--        AND i.delivery_mode='operator_handoff' AND i.role='staff'
--        AND NOT EXISTS (SELECT 1 FROM authz.memberships m WHERE m.tenant_id=p.tenant_id
--            AND m.is_tenant_admin AND m.is_active AND m.revoked_at IS NULL)
--      FOR UPDATE OF i;
--   ELSIF p_kind='recovery' THEN
--     SELECT CASE WHEN m.role='donor' THEN 'donor_account' ELSE m.role::text END INTO surface
--       FROM authz.memberships m
--      WHERE m.tenant_id=p_tenant_id AND m.id=p_target_id AND m.user_id=login
--        AND m.is_active AND m.revoked_at IS NULL AND private.recovery_recipient_eligible(p_tenant_id,login)
--        AND NOT EXISTS (SELECT 1 FROM public.tenant_email_settings s WHERE s.tenant_id=m.tenant_id
--          AND s.is_connected AND s.domain_authenticated AND nullif(btrim(s.resend_api_key_encrypted),'') IS NOT NULL
--          AND nullif(btrim(s.default_from_email),'') IS NOT NULL)
--      FOR SHARE OF m;
--   END IF;
--   IF surface IS NULL OR private.protected_link_host(p_tenant_id,0,surface) IS NULL THEN
--     RAISE insufficient_privilege;
--   END IF;
--   RETURN jsonb_build_object('email',mailbox,'user_id',login,'surface',surface,
--     'invitation_selector',invitation_selector,'expires_at',expires);
-- END;
-- $$;
--
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;
--
-- CREATE OR REPLACE FUNCTION tenant_guard.support_send_reply(
--   p_tenant_id UUID,
--   p_conversation_id TEXT,
--   p_mode TEXT,
--   p_body_json JSONB,
--   p_body_html TEXT,
--   p_body_text TEXT,
--   p_attachments JSONB DEFAULT '[]'::jsonb
-- )
-- RETURNS JSONB
-- LANGUAGE plpgsql
-- VOLATILE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_ctx tenant_guard.command_context;
--   v_agent public.support_agents%ROWTYPE;
--   v_conv public.support_conversations%ROWTYPE;
--   v_msg public.support_messages%ROWTYPE;
--   v_msg_id TEXT;
--   v_now TIMESTAMPTZ;
--   v_is_draft BOOLEAN;
--   v_author JSONB;
--   v_att JSONB;
--   v_att_id TEXT;
--   v_att_row public.support_message_attachments%ROWTYPE;
--   v_attachments JSONB;
--   v_actor_profile UUID;
-- BEGIN
--   v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
--   PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');
--
--   IF p_mode IS NULL OR p_mode NOT IN ('send', 'draft') THEN
--     RAISE EXCEPTION 'Invalid reply mode.' USING ERRCODE = '22023';
--   END IF;
--
--   SELECT a.*
--     INTO v_agent
--     FROM public.support_agents AS a
--    WHERE a.tenant_id = v_ctx.tenant_id
--      AND a.user_id = v_ctx.actor_id
--      AND a.is_active IS TRUE
--    ORDER BY a.id ASC
--    LIMIT 1;
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'support_active_agent_required' USING ERRCODE = '42501';
--   END IF;
--
--   SELECT c.*
--     INTO v_conv
--     FROM public.support_conversations AS c
--    WHERE c.tenant_id = v_ctx.tenant_id
--      AND c.id = p_conversation_id
--      FOR UPDATE;
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'Unknown conversation: %', p_conversation_id USING ERRCODE = 'P0002';
--   END IF;
--
--   v_now := pg_catalog.now();
--   v_is_draft := (p_mode = 'draft');
--   v_msg_id := 'msg-reply-' || pg_catalog.gen_random_uuid()::TEXT;
--   v_author := pg_catalog.jsonb_build_object(
--     'id', v_agent.id,
--     'role', 'agent',
--     'name', v_agent.name,
--     'email', v_agent.email,
--     'avatarUrl', v_agent.avatar_url
--   );
--
--   INSERT INTO public.support_messages (
--     tenant_id, id, conversation_id, type, direction, is_private, delivery_state,
--     author, body, email_headers, outbound_send_log_id, inbound_email_id, posted_at
--   )
--   VALUES (
--     v_ctx.tenant_id,
--     v_msg_id,
--     v_conv.id,
--     'email',
--     'outbound',
--     FALSE,
--     CASE WHEN v_is_draft THEN 'draft' ELSE 'queued' END,
--     v_author,
--     pg_catalog.jsonb_build_object(
--       'json', p_body_json,
--       'html', COALESCE(p_body_html, ''),
--       'text', COALESCE(p_body_text, '')
--     ),
--     pg_catalog.jsonb_build_object(
--       'messageId', '<support-reply-' || pg_catalog.gen_random_uuid()::TEXT || '@support.asymmetric.al>',
--       'inReplyTo', NULL,
--       'references', '[]'::jsonb,
--       'subject', 'Re: ' || v_conv.subject,
--       'from', v_agent.email,
--       'to', pg_catalog.jsonb_build_array(v_conv.external_contact_email),
--       'cc', '[]'::jsonb,
--       'bcc', '[]'::jsonb
--     ),
--     NULL,
--     NULL,
--     v_now
--   )
--   RETURNING * INTO v_msg;
--
--   v_attachments := '[]'::jsonb;
--   IF p_attachments IS NOT NULL AND pg_catalog.jsonb_typeof(p_attachments) = 'array' THEN
--     FOR v_att IN SELECT value FROM pg_catalog.jsonb_array_elements(p_attachments) LOOP
--       v_att_id := 'att-' || pg_catalog.gen_random_uuid()::TEXT;
--       INSERT INTO public.support_message_attachments (
--         tenant_id, id, message_id, filename, content_type, size_bytes, url
--       )
--       VALUES (
--         v_ctx.tenant_id,
--         v_att_id,
--         v_msg_id,
--         COALESCE(v_att->>'filename', 'attachment'),
--         COALESCE(v_att->>'contentType', 'application/octet-stream'),
--         GREATEST(0, COALESCE((v_att->>'sizeBytes')::INTEGER, 0)),
--         v_att->>'url'
--       )
--       RETURNING * INTO v_att_row;
--       v_attachments := v_attachments || pg_catalog.jsonb_build_array(pg_catalog.to_jsonb(v_att_row));
--     END LOOP;
--   END IF;
--
--   IF NOT v_is_draft THEN
--     UPDATE public.support_conversations AS c
--        SET message_count = c.message_count + 1,
--            last_message_at = v_now,
--            last_message_direction = 'outbound',
--            first_responded_at = COALESCE(c.first_responded_at, v_now),
--            snoozed_until = NULL,
--            status = CASE WHEN c.status = 'snoozed' THEN 'open' ELSE c.status END,
--            updated_at = v_now
--      WHERE c.tenant_id = v_ctx.tenant_id
--        AND c.id = v_conv.id;
--   END IF;
--
--   v_actor_profile := private.caller_profile_id();
--   INSERT INTO public.support_audit_log (
--     tenant_id, conversation_id, actor_profile_id, actor_agent_id, verb, body, metadata
--   )
--   VALUES (
--     v_ctx.tenant_id,
--     v_conv.id,
--     v_actor_profile,
--     v_agent.id,
--     CASE WHEN v_is_draft THEN 'reply_draft_saved' ELSE 'reply_recorded' END,
--     CASE WHEN v_is_draft THEN 'Saved reply draft.' ELSE 'Recorded reply in Support Hub.' END,
--     pg_catalog.jsonb_build_object(
--       'messageId', v_msg.id,
--       'mode', p_mode,
--       'deliveryState', v_msg.delivery_state,
--       'attachmentCount', pg_catalog.jsonb_array_length(v_attachments)
--     )
--   );
--
--   RETURN pg_catalog.jsonb_build_object(
--     'message', pg_catalog.to_jsonb(v_msg),
--     'attachments', v_attachments
--   );
-- END;
-- $$;
--
-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--
-- UPDATE public.support_messages SET delivery_state = 'queued' WHERE delivery_state = 'stored';
-- ALTER TABLE public.support_messages
--   DROP CONSTRAINT support_messages_delivery_state_chk,
--   ADD CONSTRAINT support_messages_delivery_state_chk
--     CHECK (delivery_state IN ('draft', 'queued', 'sending', 'sent', 'delivered', 'bounced', 'failed')) NOT VALID;
-- ALTER TABLE public.support_messages VALIDATE CONSTRAINT support_messages_delivery_state_chk;
--
-- COMMIT;
--
-- SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- =============================================================================
-- 1. Which worker a legacy gift's applied corrections designate it to
--    (audit C1 #4), and the calling worker's legacy gifts by that rule.
-- =============================================================================

CREATE FUNCTION private.legacy_gift_names_worker(
  p_tenant_id UUID,
  p_donation_id UUID,
  p_stored_worker_id UUID,
  p_worker_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH applied AS (
    SELECT adj.id,
           adj.created_at,
           adj.effective_values AS ev
      FROM public.contribution_adjustments AS adj
     WHERE adj.tenant_id = p_tenant_id
       AND adj.donation_id = p_donation_id
       AND adj.status = 'applied'
       AND pg_catalog.jsonb_typeof(adj.effective_values) = 'object'
  ),
  latest_lines AS (
    SELECT a.ev -> 'designationLines' AS lines
      FROM applied AS a
     WHERE pg_catalog.jsonb_typeof(a.ev -> 'designationLines') = 'array'
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT 1
  ),
  latest_worker AS (
    SELECT a.ev -> 'missionaryId' AS worker
      FROM applied AS a
     WHERE a.ev ? 'missionaryId'
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT 1
  )
  SELECT p_worker_id IS NOT NULL AND CASE
    WHEN EXISTS (
      SELECT 1 FROM latest_lines AS l WHERE pg_catalog.jsonb_array_length(l.lines) > 0
    ) THEN EXISTS (
      SELECT 1
        FROM latest_lines AS l
        CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(l.lines) AS line(value)
       WHERE pg_catalog.jsonb_typeof(line.value) = 'object'
         AND line.value -> 'missionaryId' = pg_catalog.to_jsonb(p_worker_id::TEXT)
    )
    WHEN EXISTS (SELECT 1 FROM latest_worker) THEN COALESCE(
      (SELECT w.worker = pg_catalog.to_jsonb(p_worker_id::TEXT) FROM latest_worker AS w),
      FALSE
    )
    ELSE p_stored_worker_id IS NOT DISTINCT FROM p_worker_id
  END;
$$;

ALTER FUNCTION private.legacy_gift_names_worker(UUID, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.legacy_gift_names_worker(UUID, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.missionary_own_legacy_gifts()
RETURNS TABLE(
  id UUID,
  tenant_id UUID,
  donor_id UUID,
  amount BIGINT,
  refund_amount BIGINT,
  fund_id UUID,
  missionary_id UUID,
  currency TEXT,
  status TEXT,
  donation_type TEXT,
  is_recurring BOOLEAN,
  gift_date DATE,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  SELECT gift.id,
         gift.tenant_id,
         gift.donor_id,
         gift.amount,
         gift.refund_amount,
         gift.fund_id,
         CASE WHEN gift.missionary_id = v_scope.worker_id THEN gift.missionary_id END,
         gift.currency,
         gift.status,
         gift.donation_type,
         gift.is_recurring,
         gift.gift_date,
         gift.created_at
    FROM public.donations AS gift
   WHERE gift.tenant_id = v_scope.tenant_id
     AND gift.intake_format = 'legacy_header'
     AND gift.id IN (
       SELECT stored.id
         FROM public.donations AS stored
        WHERE stored.tenant_id = v_scope.tenant_id
          AND stored.missionary_id = v_scope.worker_id
          AND stored.intake_format = 'legacy_header'
       UNION
       SELECT adj.donation_id
         FROM public.contribution_adjustments AS adj
        WHERE adj.tenant_id = v_scope.tenant_id
          AND adj.status = 'applied'
          AND (
            adj.effective_values -> 'missionaryId' = pg_catalog.to_jsonb(v_scope.worker_id::TEXT)
            OR adj.effective_values -> 'designationLines' @> pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('missionaryId', v_scope.worker_id::TEXT)
            )
          )
     )
     AND private.legacy_gift_names_worker(gift.tenant_id, gift.id, gift.missionary_id, v_scope.worker_id);
END;
$$;

ALTER FUNCTION public.missionary_own_legacy_gifts() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_legacy_gifts()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_legacy_gifts()
  TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_own_legacy_adjustments(
  p_donation_ids UUID[]
)
RETURNS TABLE(
  id UUID,
  donation_id UUID,
  status TEXT,
  effective_values JSONB,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  IF p_donation_ids IS NULL OR pg_catalog.cardinality(p_donation_ids) = 0 THEN
    RETURN;
  END IF;
  IF pg_catalog.cardinality(p_donation_ids) > 1000 THEN
    RAISE EXCEPTION 'missionary_own_legacy_adjustments: at most 1000 gifts per call'
      USING ERRCODE = '22023', HINT = 'too_many_donation_ids';
  END IF;

  RETURN QUERY
  SELECT adj.id,
         adj.donation_id,
         adj.status,
         (
           SELECT COALESCE(
                    pg_catalog.jsonb_object_agg(
                      kv.key,
                      CASE
                        WHEN kv.key = 'missionaryId'
                             AND kv.value IS DISTINCT FROM pg_catalog.to_jsonb(v_scope.worker_id::TEXT) THEN 'null'::JSONB
                        WHEN kv.key = 'designationLines'
                             AND pg_catalog.jsonb_typeof(kv.value) = 'array' THEN (
                          SELECT COALESCE(
                                   pg_catalog.jsonb_agg(
                                     (
                                       SELECT COALESCE(
                                                pg_catalog.jsonb_object_agg(
                                                  line_kv.key,
                                                  CASE
                                                    WHEN line_kv.key = 'missionaryId'
                                                         AND line_kv.value IS DISTINCT FROM pg_catalog.to_jsonb(v_scope.worker_id::TEXT) THEN 'null'::JSONB
                                                    ELSE line_kv.value
                                                  END
                                                ),
                                                '{}'::JSONB
                                              )
                                         FROM pg_catalog.jsonb_each(
                                                CASE
                                                  WHEN pg_catalog.jsonb_typeof(line.value) = 'object' THEN line.value
                                                  ELSE '{}'::JSONB
                                                END
                                              ) AS line_kv
                                        WHERE line_kv.key IN ('id', 'amountCents', 'fundId', 'missionaryId')
                                     )
                                     ORDER BY line.ordinality
                                   ),
                                   '[]'::JSONB
                                 )
                            FROM pg_catalog.jsonb_array_elements(kv.value)
                                 WITH ORDINALITY AS line(value, ordinality)
                        )
                        ELSE kv.value
                      END
                    ),
                    '{}'::JSONB
                  )
             FROM pg_catalog.jsonb_each(
                    CASE
                      WHEN pg_catalog.jsonb_typeof(adj.effective_values) = 'object' THEN adj.effective_values
                      ELSE '{}'::JSONB
                    END
                  ) AS kv
            WHERE kv.key IN ('amountCents', 'currency', 'fundId', 'missionaryId', 'paymentStatus', 'designationLines')
              AND (kv.key <> 'designationLines' OR pg_catalog.jsonb_typeof(kv.value) = 'array')
         ),
         adj.created_at
    FROM public.contribution_adjustments AS adj
    JOIN public.donations AS gift
      ON gift.tenant_id = adj.tenant_id
     AND gift.id = adj.donation_id
   WHERE adj.tenant_id = v_scope.tenant_id
     AND adj.status = 'applied'
     AND adj.donation_id = ANY (p_donation_ids)
     AND gift.intake_format = 'legacy_header'
     AND (
       gift.missionary_id = v_scope.worker_id
       OR private.legacy_gift_names_worker(gift.tenant_id, gift.id, gift.missionary_id, v_scope.worker_id)
     )
   ORDER BY adj.created_at ASC, adj.id ASC;
END;
$$;

-- =============================================================================
-- 2. Organization status: READ COMMITTED only (WP3a #1), and a legacy refund
--    the gift already records no longer blocks closure (WP3a #3b).
-- =============================================================================

CREATE OR REPLACE FUNCTION platform.set_tenant_status(
  p_tenant_id uuid,
  p_status text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text;
  v_previous_status text;
  v_updated_at timestamptz;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Changing an organization''s status runs only at READ COMMITTED, so its closure check sees every checkout that commits while it waits.';
  END IF;

  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant id is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_status IS NULL OR p_status NOT IN ('active', 'suspended', 'closed') THEN
    RAISE EXCEPTION 'platform: status must be active, suspended, or closed'
      USING ERRCODE = '22023';
  END IF;

  v_reason := pg_catalog.btrim(
    p_reason,
    E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF p_reason IS NULL OR (pg_catalog.char_length(v_reason) BETWEEN 1 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: a reason of 1 to 500 characters is required'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  SELECT t.status, t.updated_at
    INTO v_previous_status, v_updated_at
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: organization not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_previous_status = p_status THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenantId', p_tenant_id,
      'previousStatus', v_previous_status,
      'status', v_previous_status,
      'changed', false,
      'updatedAt', v_updated_at
    );
  END IF;

  IF v_previous_status = 'closed' THEN
    RAISE EXCEPTION 'tenant_closed_is_terminal'
      USING ERRCODE = '40001';
  END IF;

  IF p_status = 'closed' THEN
    IF EXISTS (
         SELECT 1
           FROM public.donor_pledges AS dp
          WHERE dp.tenant_id = p_tenant_id
            AND dp.status IN ('active', 'past_due', 'paused')
       )
       OR EXISTS (
         SELECT 1 FROM public.donations AS d
          WHERE d.tenant_id = p_tenant_id AND d.status IN ('pending', 'processing')
       )
       OR EXISTS (
         SELECT 1 FROM public.donation_saga_outbox AS dso
          WHERE dso.tenant_id = p_tenant_id
            AND ((dso.kind = 'legacy_saga' AND dso.status <> 'completed')
              OR (dso.kind = 'provider_request' AND (dso.outcome_unknown OR
                  dso.status IN ('queued', 'sending', 'retry_wait', 'parked', 'dead_letter'))))
       )
       OR EXISTS (
         SELECT 1 FROM public.stripe_connect_events AS e
          WHERE e.tenant_id = p_tenant_id
            AND e.processing_status IN ('received', 'processing', 'failed', 'dead_letter', 'deferred')
       )
       OR EXISTS (
         SELECT 1 FROM public.stripe_raw_events AS e
          WHERE e.tenant_id = p_tenant_id
            AND e.processing_status IN ('received', 'processing', 'failed', 'dead_letter')
       )
       OR EXISTS (
         SELECT 1
           FROM public.staged_gifts AS sg
          WHERE sg.tenant_id = p_tenant_id
            AND sg.status IN ('received', 'needs_review', 'ready_to_post')
       )
       OR EXISTS (
         SELECT 1
           FROM public.contribution_correction_requests AS ccr
          WHERE ccr.tenant_id = p_tenant_id
            AND ccr.status IN ('pending', 'decision_pending')
       )
       OR EXISTS (
         SELECT 1
           FROM public.contribution_refund_attempts AS cra
          WHERE cra.tenant_id = p_tenant_id
            AND (
              cra.state = 'claimed'
              OR cra.provider_outcome ->> 'status' IN ('pending', 'requires_action')
              OR (cra.provider_outcome ->> 'status' = 'local_update_failed' AND NOT EXISTS (
                SELECT 1 FROM public.donations AS d
                 WHERE d.tenant_id = cra.tenant_id AND d.id = cra.donation_id
                   AND ((d.intake_format = 'legacy_header'
                         AND cra.provider_reference_id = ANY(d.stripe_refund_ids)
                         AND d.refund_amount >= cra.requested_amount)
                     OR EXISTS (
                       SELECT 1 FROM private.gift_refunds AS f
                        WHERE f.tenant_id = d.tenant_id AND f.donation_id = d.id
                          AND f.account = d.provider_account_ref AND f.livemode = d.livemode
                          AND f.currency = d.currency AND f.refund_id = cra.provider_reference_id
                          AND f.amount = cra.requested_amount AND f.state = 'confirmed'
                     ))
              ))
            )
       )
       OR EXISTS (
         SELECT 1
           FROM private.gift_refunds AS gr
          WHERE gr.tenant_id = p_tenant_id
            AND (gr.state = 'pending' OR (gr.state = 'confirmed' AND NOT gr.posted AND NOT EXISTS (
              SELECT 1 FROM public.staged_gifts AS sg
                JOIN public.donations AS d ON d.tenant_id = sg.tenant_id AND d.id = sg.donation_id
               WHERE sg.tenant_id = gr.tenant_id AND sg.donation_id = gr.donation_id
                 AND d.intake_format = 'line_based' AND sg.status = 'refunded' AND NOT EXISTS (
                   SELECT 1 FROM public.posted_gifts AS pg
                    WHERE pg.tenant_id = sg.tenant_id AND pg.donation_id = sg.donation_id
                 )
            )))
       )
       OR EXISTS (
         SELECT 1
           FROM private.posted_refund_reservations AS prr
          WHERE prr.tenant_id = p_tenant_id
            AND prr.state = 'held'
       )
       OR EXISTS (
         SELECT 1
           FROM public.gift_disputes AS gd
          WHERE gd.tenant_id = p_tenant_id
            AND (gd.status IN ('warning', 'open') OR (gd.status = 'lost' AND NOT gd.loss_posted))
       )
       OR EXISTS (
         SELECT 1
           FROM public.payment_repair_cases AS prc
          WHERE prc.tenant_id = p_tenant_id
            AND prc.resolved_at IS NULL
       )
       OR EXISTS (
         SELECT 1
           FROM public.payment_event_cases AS pec
          WHERE pec.tenant_id = p_tenant_id
            AND pec.resolved_at IS NULL
       ) THEN
      RAISE EXCEPTION 'tenant_has_active_obligations'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  UPDATE public.tenants
     SET status = p_status,
         updated_at = pg_catalog.now()
   WHERE id = p_tenant_id
  RETURNING updated_at INTO v_updated_at;

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    p_tenant_id,
    v_operator,
    'tenant_status_changed',
    'tenant',
    p_tenant_id::text,
    pg_catalog.jsonb_build_object(
      'operator_user_id', v_operator,
      'tenant_id', p_tenant_id,
      'previous_status', v_previous_status,
      'new_status', p_status,
      'reason', v_reason
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenantId', p_tenant_id,
    'previousStatus', v_previous_status,
    'status', p_status,
    'changed', true,
    'updatedAt', v_updated_at
  );
END;
$$;

-- =============================================================================
-- 3. Operator handoff target without the always-true completion test
--    (WP3a #3c).
-- =============================================================================

CREATE OR REPLACE FUNCTION platform.operator_handoff_target(p_tenant_id uuid,p_target_id uuid,p_kind text,p_email text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid := platform.require_operator();
  mailbox text := public.normalize_email(p_email);
  login uuid;
  surface text;
  invitation_selector text;
  expires timestamptz;
BEGIN
  PERFORM 1 FROM public.tenants WHERE id=p_tenant_id AND status='active' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM authz.platform_operators WHERE user_id=actor FOR SHARE;
  PERFORM platform.require_operator();
  login := private.login_by_email(mailbox);
  IF p_kind='invitation' THEN
    SELECT i.selector, i.expires_at, i.role::text INTO invitation_selector, expires, surface
      FROM platform.tenant_provisioning p JOIN public.membership_invitations i
        ON i.tenant_id=p.tenant_id
     WHERE p.tenant_id=p_tenant_id
       AND i.id=p_target_id AND i.status='issued' AND i.revoked_at IS NULL AND i.accepted_at IS NULL
       AND i.expires_at>clock_timestamp()+interval '1 minute'
       AND i.email_normalized=mailbox AND i.is_tenant_admin AND i.purpose='operator_admin_invite'
       AND i.delivery_mode='operator_handoff' AND i.role='staff'
       AND NOT EXISTS (SELECT 1 FROM authz.memberships m WHERE m.tenant_id=p.tenant_id
           AND m.is_tenant_admin AND m.is_active AND m.revoked_at IS NULL)
     FOR UPDATE OF i;
  ELSIF p_kind='recovery' THEN
    SELECT CASE WHEN m.role='donor' THEN 'donor_account' ELSE m.role::text END INTO surface
      FROM authz.memberships m
     WHERE m.tenant_id=p_tenant_id AND m.id=p_target_id AND m.user_id=login
       AND m.is_active AND m.revoked_at IS NULL AND private.recovery_recipient_eligible(p_tenant_id,login)
       AND NOT EXISTS (SELECT 1 FROM public.tenant_email_settings s WHERE s.tenant_id=m.tenant_id
         AND s.is_connected AND s.domain_authenticated AND nullif(btrim(s.resend_api_key_encrypted),'') IS NOT NULL
         AND nullif(btrim(s.default_from_email),'') IS NOT NULL)
     FOR SHARE OF m;
  END IF;
  IF surface IS NULL OR private.protected_link_host(p_tenant_id,0,surface) IS NULL THEN
    RAISE insufficient_privilege;
  END IF;
  RETURN jsonb_build_object('email',mailbox,'user_id',login,'surface',surface,
    'invitation_selector',invitation_selector,'expires_at',expires);
END;
$$;

-- =============================================================================
-- 4. A support reply that is only stored is written as 'stored'
--    (plan-gap miss 7). 'queued' stays valid for the rows already written.
-- =============================================================================

ALTER TABLE public.support_messages
  DROP CONSTRAINT support_messages_delivery_state_chk,
  ADD CONSTRAINT support_messages_delivery_state_chk
    CHECK (delivery_state IN ('draft', 'queued', 'stored', 'sending', 'sent', 'delivered', 'bounced', 'failed')) NOT VALID;
ALTER TABLE public.support_messages VALIDATE CONSTRAINT support_messages_delivery_state_chk;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.support_send_reply(
  p_tenant_id UUID,
  p_conversation_id TEXT,
  p_mode TEXT,
  p_body_json JSONB,
  p_body_html TEXT,
  p_body_text TEXT,
  p_attachments JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_agent public.support_agents%ROWTYPE;
  v_conv public.support_conversations%ROWTYPE;
  v_msg public.support_messages%ROWTYPE;
  v_msg_id TEXT;
  v_now TIMESTAMPTZ;
  v_is_draft BOOLEAN;
  v_author JSONB;
  v_att JSONB;
  v_att_id TEXT;
  v_att_row public.support_message_attachments%ROWTYPE;
  v_attachments JSONB;
  v_actor_profile UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  IF p_mode IS NULL OR p_mode NOT IN ('send', 'draft') THEN
    RAISE EXCEPTION 'Invalid reply mode.' USING ERRCODE = '22023';
  END IF;

  SELECT a.*
    INTO v_agent
    FROM public.support_agents AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.user_id = v_ctx.actor_id
     AND a.is_active IS TRUE
   ORDER BY a.id ASC
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_active_agent_required' USING ERRCODE = '42501';
  END IF;

  SELECT c.*
    INTO v_conv
    FROM public.support_conversations AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = p_conversation_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown conversation: %', p_conversation_id USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.now();
  v_is_draft := (p_mode = 'draft');
  v_msg_id := 'msg-reply-' || pg_catalog.gen_random_uuid()::TEXT;
  v_author := pg_catalog.jsonb_build_object(
    'id', v_agent.id,
    'role', 'agent',
    'name', v_agent.name,
    'email', v_agent.email,
    'avatarUrl', v_agent.avatar_url
  );

  INSERT INTO public.support_messages (
    tenant_id, id, conversation_id, type, direction, is_private, delivery_state,
    author, body, email_headers, outbound_send_log_id, inbound_email_id, posted_at
  )
  VALUES (
    v_ctx.tenant_id,
    v_msg_id,
    v_conv.id,
    'email',
    'outbound',
    FALSE,
    CASE WHEN v_is_draft THEN 'draft' ELSE 'stored' END,
    v_author,
    pg_catalog.jsonb_build_object(
      'json', p_body_json,
      'html', COALESCE(p_body_html, ''),
      'text', COALESCE(p_body_text, '')
    ),
    pg_catalog.jsonb_build_object(
      'messageId', '<support-reply-' || pg_catalog.gen_random_uuid()::TEXT || '@support.asymmetric.al>',
      'inReplyTo', NULL,
      'references', '[]'::jsonb,
      'subject', 'Re: ' || v_conv.subject,
      'from', v_agent.email,
      'to', pg_catalog.jsonb_build_array(v_conv.external_contact_email),
      'cc', '[]'::jsonb,
      'bcc', '[]'::jsonb
    ),
    NULL,
    NULL,
    v_now
  )
  RETURNING * INTO v_msg;

  v_attachments := '[]'::jsonb;
  IF p_attachments IS NOT NULL AND pg_catalog.jsonb_typeof(p_attachments) = 'array' THEN
    FOR v_att IN SELECT value FROM pg_catalog.jsonb_array_elements(p_attachments) LOOP
      v_att_id := 'att-' || pg_catalog.gen_random_uuid()::TEXT;
      INSERT INTO public.support_message_attachments (
        tenant_id, id, message_id, filename, content_type, size_bytes, url
      )
      VALUES (
        v_ctx.tenant_id,
        v_att_id,
        v_msg_id,
        COALESCE(v_att->>'filename', 'attachment'),
        COALESCE(v_att->>'contentType', 'application/octet-stream'),
        GREATEST(0, COALESCE((v_att->>'sizeBytes')::INTEGER, 0)),
        v_att->>'url'
      )
      RETURNING * INTO v_att_row;
      v_attachments := v_attachments || pg_catalog.jsonb_build_array(pg_catalog.to_jsonb(v_att_row));
    END LOOP;
  END IF;

  IF NOT v_is_draft THEN
    UPDATE public.support_conversations AS c
       SET message_count = c.message_count + 1,
           last_message_at = v_now,
           last_message_direction = 'outbound',
           first_responded_at = COALESCE(c.first_responded_at, v_now),
           snoozed_until = NULL,
           status = CASE WHEN c.status = 'snoozed' THEN 'open' ELSE c.status END,
           updated_at = v_now
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.id = v_conv.id;
  END IF;

  v_actor_profile := private.caller_profile_id();
  INSERT INTO public.support_audit_log (
    tenant_id, conversation_id, actor_profile_id, actor_agent_id, verb, body, metadata
  )
  VALUES (
    v_ctx.tenant_id,
    v_conv.id,
    v_actor_profile,
    v_agent.id,
    CASE WHEN v_is_draft THEN 'reply_draft_saved' ELSE 'reply_recorded' END,
    CASE WHEN v_is_draft THEN 'Saved reply draft.' ELSE 'Recorded reply in Support Hub.' END,
    pg_catalog.jsonb_build_object(
      'messageId', v_msg.id,
      'mode', p_mode,
      'deliveryState', v_msg.delivery_state,
      'attachmentCount', pg_catalog.jsonb_array_length(v_attachments)
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'message', pg_catalog.to_jsonb(v_msg),
    'attachments', v_attachments
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
