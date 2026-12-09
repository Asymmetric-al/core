-- AL-2677: WP4b PR 2 — Support Hub server lanes, P12 active agent authorship,
-- caller-token member names reader, governed report export field policies, and
-- anchored inbound email worker commands.
--
-- Changes:
--   1. Move four Support/inbound tables off rls-deny-by-default exceptions:
--      - public.email_inbound_messages: column-level SELECT grant for
--        authenticated (excluding provider internals/raw payloads/errors) +
--        staff_read() SELECT policy; preserves has_table_privilege(SELECT)=false.
--      - public.support_inbound_routing_reviews: authenticated SELECT +
--        staff_read() SELECT policy.
--      - public.support_bulk_move_operations: authenticated SELECT +
--        staff_read() SELECT policy.
--      - public.support_inbound_routes: authenticated SELECT +
--        assignment_is_tenant_admin() SELECT policy.
--   2. Ordinary staff RLS write grants and assignment_is('staff') policies on
--      low-sensitivity Support Hub tables (ownership-aware on saved views and
--      notification preferences; column-level UPDATE on support_conversations
--      excluding inbox_id and server-maintained counters).
--   3. Caller-token STABLE SECURITY DEFINER reader public.support_member_names
--      (includeRevoked: true, tenant-scoped via authz.memberships, never
--      reading profiles.tenant_id).
--   4. Seed 30 baseline public.field_policies rows for derived record type
--      support_hub_report_buckets (manifest.json parity).
--   5. Minimum tenant_guard grants and tenant_guard_isolation policies on
--      Support tables + email_inbound_messages, column-level INSERT (context)
--      on workflow_dispatch_requests, and narrowed ALTER POLICY
--      member_invitation_dispatch_insert to also allow
--      email/inbound-email.process.requested retry and route-resume dispatches.
--   6. Twelve human Support Hub commands (tenant_guard.* + public.* wrappers,
--      authenticated-only) enforcing tenant_guard.begin_human_command,
--      lock_live_assignment (tenant + assignment FOR SHARE), P12 active
--      support_agents authorship, and tenant-admin checks on route management.
--   7. Six anchored inbound email worker commands (tenant_guard.* + public.*
--      wrappers taking p_expected_tenant_id + p_inbound_email_id,
--      service_role-only).
--
-- Locks acquired:
--   - SHARE ROW EXCLUSIVE on Support tables, email_inbound_messages, and
--     workflow_dispatch_requests for GRANT/POLICY DDL.
--   - ROW EXCLUSIVE on public.field_policies for 30 baseline row inserts.
--   - Routine catalog locks on new public and tenant_guard functions.
-- SET LOCAL lock_timeout = '5s' rolls back the whole transaction on contention.
--
-- Recovery:
--   SELECT
--     pg_catalog.to_regprocedure('public.support_member_names(uuid,uuid[])') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.support_send_reply(uuid,text,text,jsonb,text,text,jsonb)') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.inbound_email_route_to_support_hub(uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamp with time zone)') IS NOT NULL
--     AND (SELECT count(*) FROM public.field_policies WHERE record_type = 'support_hub_report_buckets' AND tenant_id IS NULL) = 30
--     AS committed;
--
-- Down (run inside a transaction only after rolling back application callers):
--
-- -- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- DROP FUNCTION IF EXISTS public.inbound_email_route_to_support_hub(uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamp with time zone);
-- DROP FUNCTION IF EXISTS public.inbound_email_link_support_message(uuid, uuid, text, text);
-- DROP FUNCTION IF EXISTS public.inbound_email_ensure_routing_review(uuid, uuid, text, text[]);
-- DROP FUNCTION IF EXISTS public.inbound_email_record_attachments(uuid, uuid, text, integer, integer, text);
-- DROP FUNCTION IF EXISTS public.inbound_email_record_body(uuid, uuid, text, integer, text, text, text, text, text[], text);
-- DROP FUNCTION IF EXISTS public.inbound_email_release_dispatch(uuid, uuid, uuid);
--
-- DROP FUNCTION IF EXISTS public.support_create_ticket(uuid, text, uuid, text, text, text, text, text, text);
-- DROP FUNCTION IF EXISTS public.support_delete_inbound_route(uuid, uuid);
-- DROP FUNCTION IF EXISTS public.support_update_inbound_route(uuid, uuid, text, boolean);
-- DROP FUNCTION IF EXISTS public.support_save_inbound_route_and_resume(uuid, uuid, text, text, text, boolean);
-- DROP FUNCTION IF EXISTS public.support_finish_inbound_dispatch(uuid, uuid, uuid, uuid, text, text, text);
-- DROP FUNCTION IF EXISTS public.support_request_inbound_retry(uuid, uuid, text);
-- DROP FUNCTION IF EXISTS public.support_retry_bulk_move(uuid, uuid, boolean);
-- DROP FUNCTION IF EXISTS public.support_bulk_move_conversations(uuid, text[], text, text, boolean);
-- DROP FUNCTION IF EXISTS public.support_move_conversation(uuid, text, text, text, boolean);
-- DROP FUNCTION IF EXISTS public.support_run_macro(uuid, text, text);
-- DROP FUNCTION IF EXISTS public.support_add_private_note(uuid, text, text, text);
-- DROP FUNCTION IF EXISTS public.support_send_reply(uuid, text, text, jsonb, text, text, jsonb);
-- DROP FUNCTION IF EXISTS public.support_member_names(uuid, uuid[]);
--
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION IF EXISTS tenant_guard.inbound_email_route_to_support_hub(uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamp with time zone);
-- DROP FUNCTION IF EXISTS tenant_guard.inbound_email_link_support_message(uuid, uuid, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.inbound_email_ensure_routing_review(uuid, uuid, text, text[]);
-- DROP FUNCTION IF EXISTS tenant_guard.inbound_email_record_attachments(uuid, uuid, text, integer, integer, text);
-- DROP FUNCTION IF EXISTS tenant_guard.inbound_email_record_body(uuid, uuid, text, integer, text, text, text, text, text[], text);
-- DROP FUNCTION IF EXISTS tenant_guard.inbound_email_release_dispatch(uuid, uuid, uuid);
-- DROP FUNCTION IF EXISTS tenant_guard.support_create_ticket(uuid, text, uuid, text, text, text, text, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.support_delete_inbound_route(uuid, uuid);
-- DROP FUNCTION IF EXISTS tenant_guard.support_update_inbound_route(uuid, uuid, text, boolean);
-- DROP FUNCTION IF EXISTS tenant_guard.support_save_inbound_route_and_resume(uuid, uuid, text, text, text, boolean);
-- DROP FUNCTION IF EXISTS tenant_guard.support_finish_inbound_dispatch(uuid, uuid, uuid, uuid, text, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.support_request_inbound_retry(uuid, uuid, text);
-- DROP FUNCTION IF EXISTS tenant_guard.support_retry_bulk_move(uuid, uuid, boolean);
-- DROP FUNCTION IF EXISTS tenant_guard.support_bulk_move_conversations(uuid, text[], text, text, boolean);
-- DROP FUNCTION IF EXISTS tenant_guard.support_move_conversation(uuid, text, text, text, boolean);
-- DROP FUNCTION IF EXISTS tenant_guard.support_run_macro(uuid, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.support_add_private_note(uuid, text, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.support_send_reply(uuid, text, text, jsonb, text, text, jsonb);
-- RESET ROLE;
--
-- ALTER POLICY member_invitation_dispatch_insert ON public.workflow_dispatch_requests
--   WITH CHECK (
--     product_area = 'identity'
--     AND workflow_name = 'membership/invitation.requested'
--     AND subject_type = 'membership_invitation'
--     AND idempotency_key = ('membership/invitation/' || subject_id)
--     AND status = 'pending'
--     AND context = '{}'::jsonb
--     AND dispatch_attempts = 0
--   );
-- REVOKE INSERT (context) ON TABLE public.workflow_dispatch_requests FROM tenant_guard;
--
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.email_inbound_messages;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_tickets;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_inbound_routing_reviews;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_inbound_routes;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_bulk_move_operations;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_audit_log;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_message_attachments;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_messages;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_assignments;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_conversation_labels;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_conversations;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_contacts;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_macros;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_labels;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_inboxes;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.support_agents;
--
-- REVOKE ALL ON TABLE
--   public.email_inbound_messages,
--   public.support_tickets,
--   public.support_inbound_routing_reviews,
--   public.support_inbound_routes,
--   public.support_bulk_move_operations,
--   public.support_audit_log,
--   public.support_message_attachments,
--   public.support_messages,
--   public.support_assignments,
--   public.support_conversation_labels,
--   public.support_conversations,
--   public.support_contacts,
--   public.support_macros,
--   public.support_labels,
--   public.support_inboxes,
--   public.support_agents
--   FROM tenant_guard;
--
-- DELETE FROM public.field_policies
--  WHERE record_type = 'support_hub_report_buckets'
--    AND tenant_id IS NULL;
--
-- DROP POLICY IF EXISTS "support conversations staff update" ON public.support_conversations;
-- DROP POLICY IF EXISTS "support conversation labels staff delete" ON public.support_conversation_labels;
-- DROP POLICY IF EXISTS "support conversation labels staff insert" ON public.support_conversation_labels;
-- DROP POLICY IF EXISTS "support assignments staff insert" ON public.support_assignments;
-- DROP POLICY IF EXISTS "support inbox settings staff delete" ON public.support_inbox_settings;
-- DROP POLICY IF EXISTS "support inbox settings staff update" ON public.support_inbox_settings;
-- DROP POLICY IF EXISTS "support inbox settings staff insert" ON public.support_inbox_settings;
-- DROP POLICY IF EXISTS "support automation rules staff delete" ON public.support_automation_rules;
-- DROP POLICY IF EXISTS "support automation rules staff update" ON public.support_automation_rules;
-- DROP POLICY IF EXISTS "support automation rules staff insert" ON public.support_automation_rules;
-- DROP POLICY IF EXISTS "support teams staff delete" ON public.support_teams;
-- DROP POLICY IF EXISTS "support teams staff update" ON public.support_teams;
-- DROP POLICY IF EXISTS "support teams staff insert" ON public.support_teams;
-- DROP POLICY IF EXISTS "support canned responses staff delete" ON public.support_canned_responses;
-- DROP POLICY IF EXISTS "support canned responses staff update" ON public.support_canned_responses;
-- DROP POLICY IF EXISTS "support canned responses staff insert" ON public.support_canned_responses;
-- DROP POLICY IF EXISTS "support macros staff delete" ON public.support_macros;
-- DROP POLICY IF EXISTS "support macros staff update" ON public.support_macros;
-- DROP POLICY IF EXISTS "support macros staff insert" ON public.support_macros;
-- DROP POLICY IF EXISTS "support signatures staff delete" ON public.support_signatures;
-- DROP POLICY IF EXISTS "support signatures staff update" ON public.support_signatures;
-- DROP POLICY IF EXISTS "support signatures staff insert" ON public.support_signatures;
-- DROP POLICY IF EXISTS "support sla policies staff delete" ON public.support_sla_policies;
-- DROP POLICY IF EXISTS "support sla policies staff update" ON public.support_sla_policies;
-- DROP POLICY IF EXISTS "support sla policies staff insert" ON public.support_sla_policies;
-- DROP POLICY IF EXISTS "support business hours staff delete" ON public.support_business_hours;
-- DROP POLICY IF EXISTS "support business hours staff update" ON public.support_business_hours;
-- DROP POLICY IF EXISTS "support business hours staff insert" ON public.support_business_hours;
-- DROP POLICY IF EXISTS "support notification preferences staff delete" ON public.support_notification_preferences;
-- DROP POLICY IF EXISTS "support notification preferences staff update" ON public.support_notification_preferences;
-- DROP POLICY IF EXISTS "support notification preferences staff insert" ON public.support_notification_preferences;
-- DROP POLICY IF EXISTS "support saved views staff delete" ON public.support_saved_views;
-- DROP POLICY IF EXISTS "support saved views staff update" ON public.support_saved_views;
-- DROP POLICY IF EXISTS "support saved views staff insert" ON public.support_saved_views;
-- DROP POLICY IF EXISTS "support labels staff delete" ON public.support_labels;
-- DROP POLICY IF EXISTS "support labels staff update" ON public.support_labels;
-- DROP POLICY IF EXISTS "support labels staff insert" ON public.support_labels;
--
-- REVOKE UPDATE ON TABLE public.support_conversations FROM authenticated;
-- REVOKE INSERT, DELETE ON TABLE public.support_conversation_labels FROM authenticated;
-- REVOKE INSERT (tenant_id, conversation_id, assignee_agent_id, team_id, reason) ON TABLE public.support_assignments FROM authenticated;
-- REVOKE INSERT, UPDATE, DELETE ON TABLE
--   public.support_labels,
--   public.support_saved_views,
--   public.support_notification_preferences,
--   public.support_business_hours,
--   public.support_sla_policies,
--   public.support_signatures,
--   public.support_macros,
--   public.support_canned_responses,
--   public.support_teams,
--   public.support_automation_rules,
--   public.support_inbox_settings
--   FROM authenticated;
--
-- DROP POLICY IF EXISTS "support inbound routes admin select" ON public.support_inbound_routes;
-- DROP POLICY IF EXISTS "support bulk move operations staff select" ON public.support_bulk_move_operations;
-- DROP POLICY IF EXISTS "support inbound routing reviews staff select" ON public.support_inbound_routing_reviews;
-- DROP POLICY IF EXISTS "email inbound messages staff select" ON public.email_inbound_messages;
--
-- REVOKE SELECT ON TABLE
--   public.support_inbound_routes,
--   public.support_bulk_move_operations,
--   public.support_inbound_routing_reviews,
--   public.email_inbound_messages
--   FROM authenticated;
--
-- COMMIT;
-- SELECT pg_notify('pgrst', 'reload schema');
-- -- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ============================================================================
-- 1. Authenticated read grants & RLS policies (4 tables leaving exceptions)
-- ============================================================================

GRANT SELECT (
  id,
  tenant_id,
  from_email,
  subject,
  to_recipients,
  cc_recipients,
  bcc_recipients,
  attachment_count,
  received_at,
  created_at,
  conversation_id,
  support_message_id,
  body_retrieval_status,
  body_retrieval_attempts,
  body_retrieved_at,
  attachment_retrieval_status,
  attachment_retrieval_attempts,
  attachments_retrieved_at
) ON TABLE public.email_inbound_messages TO authenticated;

CREATE POLICY "email inbound messages staff select"
  ON public.email_inbound_messages
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

GRANT SELECT ON TABLE public.support_inbound_routing_reviews TO authenticated;
CREATE POLICY "support inbound routing reviews staff select"
  ON public.support_inbound_routing_reviews
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

GRANT SELECT ON TABLE public.support_bulk_move_operations TO authenticated;
CREATE POLICY "support bulk move operations staff select"
  ON public.support_bulk_move_operations
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

GRANT SELECT ON TABLE public.support_inbound_routes TO authenticated;
CREATE POLICY "support inbound routes admin select"
  ON public.support_inbound_routes
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
  );

-- ============================================================================
-- 2. Ordinary staff RLS writes (separate INSERT/UPDATE/DELETE policies)
-- ============================================================================

GRANT INSERT, UPDATE, DELETE ON TABLE
  public.support_labels,
  public.support_saved_views,
  public.support_notification_preferences,
  public.support_business_hours,
  public.support_sla_policies,
  public.support_signatures,
  public.support_macros,
  public.support_canned_responses,
  public.support_teams,
  public.support_automation_rules,
  public.support_inbox_settings
  TO authenticated;

GRANT INSERT (tenant_id, conversation_id, assignee_agent_id, team_id, reason) ON TABLE public.support_assignments TO authenticated;
GRANT INSERT, DELETE ON TABLE public.support_conversation_labels TO authenticated;
GRANT UPDATE (
  assignee_agent_id,
  team_id,
  status,
  priority,
  snoozed_until,
  resolved_at,
  updated_at
) ON TABLE public.support_conversations TO authenticated;

CREATE POLICY "support labels staff insert" ON public.support_labels
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support labels staff update" ON public.support_labels
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)))
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support labels staff delete" ON public.support_labels
  FOR DELETE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

CREATE POLICY "support saved views staff insert" ON public.support_saved_views
  FOR INSERT TO authenticated
  WITH CHECK (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('staff'::authz.membership_role))
    AND (
      (SELECT authz.assignment_is_tenant_admin())
      OR (
        scope = 'personal'
        AND owner_agent_id IN (
          SELECT a.id FROM public.support_agents a
           WHERE a.tenant_id = (SELECT authz.current_tenant_id())
             AND a.user_id = (SELECT authz.current_user_id())
        )
      )
    )
  );
CREATE POLICY "support saved views staff update" ON public.support_saved_views
  FOR UPDATE TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('staff'::authz.membership_role))
    AND (
      (SELECT authz.assignment_is_tenant_admin())
      OR (
        scope = 'personal'
        AND owner_agent_id IN (
          SELECT a.id FROM public.support_agents a
           WHERE a.tenant_id = (SELECT authz.current_tenant_id())
             AND a.user_id = (SELECT authz.current_user_id())
        )
      )
    )
  )
  WITH CHECK (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('staff'::authz.membership_role))
    AND (
      (SELECT authz.assignment_is_tenant_admin())
      OR (
        scope = 'personal'
        AND owner_agent_id IN (
          SELECT a.id FROM public.support_agents a
           WHERE a.tenant_id = (SELECT authz.current_tenant_id())
             AND a.user_id = (SELECT authz.current_user_id())
        )
      )
    )
  );
CREATE POLICY "support saved views staff delete" ON public.support_saved_views
  FOR DELETE TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('staff'::authz.membership_role))
    AND (
      (SELECT authz.assignment_is_tenant_admin())
      OR (
        scope = 'personal'
        AND owner_agent_id IN (
          SELECT a.id FROM public.support_agents a
           WHERE a.tenant_id = (SELECT authz.current_tenant_id())
             AND a.user_id = (SELECT authz.current_user_id())
        )
      )
    )
  );

CREATE POLICY "support notification preferences staff insert" ON public.support_notification_preferences
  FOR INSERT TO authenticated
  WITH CHECK (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('staff'::authz.membership_role))
    AND (
      (SELECT authz.assignment_is_tenant_admin())
      OR agent_id IN (
        SELECT a.id FROM public.support_agents a
         WHERE a.tenant_id = (SELECT authz.current_tenant_id())
           AND a.user_id = (SELECT authz.current_user_id())
      )
    )
  );
CREATE POLICY "support notification preferences staff update" ON public.support_notification_preferences
  FOR UPDATE TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('staff'::authz.membership_role))
    AND (
      (SELECT authz.assignment_is_tenant_admin())
      OR agent_id IN (
        SELECT a.id FROM public.support_agents a
         WHERE a.tenant_id = (SELECT authz.current_tenant_id())
           AND a.user_id = (SELECT authz.current_user_id())
      )
    )
  )
  WITH CHECK (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('staff'::authz.membership_role))
    AND (
      (SELECT authz.assignment_is_tenant_admin())
      OR agent_id IN (
        SELECT a.id FROM public.support_agents a
         WHERE a.tenant_id = (SELECT authz.current_tenant_id())
           AND a.user_id = (SELECT authz.current_user_id())
      )
    )
  );
CREATE POLICY "support notification preferences staff delete" ON public.support_notification_preferences
  FOR DELETE TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('staff'::authz.membership_role))
    AND (
      (SELECT authz.assignment_is_tenant_admin())
      OR agent_id IN (
        SELECT a.id FROM public.support_agents a
         WHERE a.tenant_id = (SELECT authz.current_tenant_id())
           AND a.user_id = (SELECT authz.current_user_id())
      )
    )
  );

CREATE POLICY "support business hours staff insert" ON public.support_business_hours
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support business hours staff update" ON public.support_business_hours
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)))
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support business hours staff delete" ON public.support_business_hours
  FOR DELETE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

CREATE POLICY "support sla policies staff insert" ON public.support_sla_policies
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support sla policies staff update" ON public.support_sla_policies
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)))
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support sla policies staff delete" ON public.support_sla_policies
  FOR DELETE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

CREATE POLICY "support signatures staff insert" ON public.support_signatures
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support signatures staff update" ON public.support_signatures
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)))
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support signatures staff delete" ON public.support_signatures
  FOR DELETE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

CREATE POLICY "support macros staff insert" ON public.support_macros
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support macros staff update" ON public.support_macros
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)))
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support macros staff delete" ON public.support_macros
  FOR DELETE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

CREATE POLICY "support canned responses staff insert" ON public.support_canned_responses
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support canned responses staff update" ON public.support_canned_responses
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)))
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support canned responses staff delete" ON public.support_canned_responses
  FOR DELETE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

CREATE POLICY "support teams staff insert" ON public.support_teams
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support teams staff update" ON public.support_teams
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)))
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support teams staff delete" ON public.support_teams
  FOR DELETE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

CREATE POLICY "support automation rules staff insert" ON public.support_automation_rules
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support automation rules staff update" ON public.support_automation_rules
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)))
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support automation rules staff delete" ON public.support_automation_rules
  FOR DELETE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

CREATE POLICY "support inbox settings staff insert" ON public.support_inbox_settings
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support inbox settings staff update" ON public.support_inbox_settings
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)))
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support inbox settings staff delete" ON public.support_inbox_settings
  FOR DELETE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

CREATE POLICY "support assignments staff insert" ON public.support_assignments
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

CREATE POLICY "support conversation labels staff insert" ON public.support_conversation_labels
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));
CREATE POLICY "support conversation labels staff delete" ON public.support_conversation_labels
  FOR DELETE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

CREATE POLICY "support conversations staff update" ON public.support_conversations
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)))
  WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('staff'::authz.membership_role)));

-- Backfill legacy email-only support_agents.user_id rows where a unique
-- verified auth.users account with an active staff membership in the same
-- tenant matches by normalized email and is not already linked to another
-- support_agents row in that tenant. Idempotent and preserved on Down.
WITH matched AS (
  SELECT sa.tenant_id,
         sa.id AS agent_id,
         (pg_catalog.array_agg(DISTINCT u.id))[1] AS matched_user_id,
         pg_catalog.count(DISTINCT u.id) AS user_match_count
    FROM public.support_agents AS sa
    JOIN auth.users AS u
      ON u.email_confirmed_at IS NOT NULL
     AND u.email IS NOT NULL
     AND pg_catalog.lower(pg_catalog.btrim(u.email)) = pg_catalog.lower(pg_catalog.btrim(sa.email))
   WHERE sa.user_id IS NULL
     AND EXISTS (
       SELECT 1
         FROM authz.memberships AS m
        WHERE m.tenant_id = sa.tenant_id
          AND m.user_id = u.id
          AND m.role = 'staff'::authz.membership_role
          AND m.is_active IS TRUE
          AND m.revoked_at IS NULL
     )
     AND NOT EXISTS (
       SELECT 1
         FROM public.support_agents AS existing
        WHERE existing.tenant_id = sa.tenant_id
          AND existing.user_id = u.id
     )
   GROUP BY sa.tenant_id, sa.id
),
unique_per_user AS (
  SELECT m.tenant_id,
         m.agent_id,
         m.matched_user_id
    FROM matched AS m
   WHERE m.user_match_count = 1
     AND NOT EXISTS (
       SELECT 1
         FROM matched AS other
        WHERE other.tenant_id = m.tenant_id
          AND other.matched_user_id = m.matched_user_id
          AND other.agent_id <> m.agent_id
     )
)
UPDATE public.support_agents AS sa
   SET user_id = u.matched_user_id,
       updated_at = pg_catalog.now()
  FROM unique_per_user AS u
 WHERE sa.tenant_id = u.tenant_id
   AND sa.id = u.agent_id
   AND sa.user_id IS NULL;

-- ============================================================================
-- 3. Caller-token member names reader (includeRevoked: true, NR-68)
-- ============================================================================

CREATE FUNCTION public.support_member_names(
  p_tenant_id UUID,
  p_profile_ids UUID[]
)
RETURNS TABLE(profile_id UUID, first_name TEXT, last_name TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS DISTINCT FROM authz.current_tenant_id()
     OR authz.caller_assignment(p_tenant_id, 'staff'::authz.membership_role) IS NULL THEN
    RAISE EXCEPTION 'Support member names require an active staff assignment in the selected tenant.'
      USING ERRCODE = '42501';
  END IF;
  IF COALESCE(pg_catalog.cardinality(p_profile_ids), 0) > 150 THEN
    RAISE EXCEPTION 'Support member names accept at most 150 profile IDs.'
      USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT p.id, p.first_name, p.last_name
      FROM public.profiles AS p
     WHERE p.id = ANY (p_profile_ids)
       AND EXISTS (
         SELECT 1
           FROM authz.memberships AS m
          WHERE m.user_id = p.user_id
            AND m.tenant_id = p_tenant_id
       );
END;
$$;

ALTER FUNCTION public.support_member_names(UUID, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.support_member_names(UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.support_member_names(UUID, UUID[])
  TO authenticated;

-- ============================================================================
-- 4. Field-policy classification for derived support_hub_report_buckets
-- ============================================================================

INSERT INTO public.field_policies
  (record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category)
SELECT 'support_hub_report_buckets', field_key, surface, NULL,
       admitted AND surface = 'mission_control',
       false,
       admitted AND surface = 'mission_control',
       category::public.field_sensitivity_category
  FROM (VALUES
    ('id', 'internal', false),
    ('tenant_id', 'internal', false),
    ('key', 'public', true),
    ('label', 'contact', true),
    ('value', 'public', true),
    ('secondary', 'public', true)
  ) AS fields(field_key, category, admitted)
 CROSS JOIN (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export')) AS surfaces(surface);

-- ============================================================================
-- 5. Minimum tenant_guard grants and isolation policies
-- ============================================================================

GRANT SELECT ON TABLE
  public.support_agents,
  public.support_inboxes,
  public.support_labels,
  public.support_macros,
  public.support_contacts
  TO tenant_guard;

GRANT SELECT, INSERT ON TABLE
  public.support_assignments,
  public.support_messages,
  public.support_message_attachments,
  public.support_audit_log,
  public.support_tickets
  TO tenant_guard;

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.support_conversations,
  public.support_bulk_move_operations,
  public.support_inbound_routing_reviews
  TO tenant_guard;

GRANT SELECT, INSERT, DELETE ON TABLE public.support_conversation_labels TO tenant_guard;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.support_inbound_routes TO tenant_guard;
GRANT SELECT, UPDATE ON TABLE public.email_inbound_messages TO tenant_guard;

GRANT INSERT (context) ON TABLE public.workflow_dispatch_requests TO tenant_guard;

ALTER POLICY member_invitation_dispatch_insert ON public.workflow_dispatch_requests
  WITH CHECK (
    (
      product_area = 'identity'
      AND workflow_name = 'membership/invitation.requested'
      AND subject_type = 'membership_invitation'
      AND idempotency_key = ('membership/invitation/' || subject_id)
      AND status = 'pending'
      AND context = '{}'::jsonb
      AND dispatch_attempts = 0
    )
    OR (
      product_area = 'email'
      AND workflow_name = 'email/inbound-email.process.requested'
      AND subject_type = 'email_inbound_message'
      AND status = 'pending'
      AND dispatch_attempts = 0
      AND (
        idempotency_key LIKE ('inbound-email-retry/' || subject_id || '/%')
        OR idempotency_key LIKE ('inbound-email-route-resume/' || subject_id || '/%')
      )
    )
  );

CREATE POLICY tenant_guard_isolation ON public.support_agents
  FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_inboxes
  FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_labels
  FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_macros
  FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_contacts
  FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_conversations
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_conversation_labels
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_assignments
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_messages
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_message_attachments
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_audit_log
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_bulk_move_operations
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_inbound_routes
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_inbound_routing_reviews
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.support_tickets
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation ON public.email_inbound_messages
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

-- ============================================================================
-- 6. Twelve human Support Hub commands (tenant_guard + public wrappers)
-- ============================================================================

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

CREATE FUNCTION tenant_guard.support_send_reply(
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
    CASE WHEN v_is_draft THEN 'draft' ELSE 'queued' END,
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

CREATE FUNCTION public.support_send_reply(
  p_tenant_id UUID,
  p_conversation_id TEXT,
  p_mode TEXT,
  p_body_json JSONB,
  p_body_html TEXT,
  p_body_text TEXT,
  p_attachments JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_send_reply(
    p_tenant_id,
    p_conversation_id,
    p_mode,
    p_body_json,
    p_body_html,
    p_body_text,
    p_attachments
  );
$$;

CREATE FUNCTION tenant_guard.support_add_private_note(
  p_tenant_id UUID,
  p_conversation_id TEXT,
  p_body_text TEXT,
  p_body_html TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_agent public.support_agents%ROWTYPE;
  v_conv public.support_conversations%ROWTYPE;
  v_msg public.support_messages%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_author JSONB;
  v_actor_profile UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  IF p_body_text IS NULL OR pg_catalog.btrim(p_body_text) = '' THEN
    RAISE EXCEPTION 'Note body is required.' USING ERRCODE = '22023';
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
    'msg-note-' || pg_catalog.gen_random_uuid()::TEXT,
    v_conv.id,
    'note',
    'outbound',
    TRUE,
    'delivered',
    v_author,
    pg_catalog.jsonb_build_object(
      'json', NULL,
      'html', COALESCE(p_body_html, '<p>' || p_body_text || '</p>'),
      'text', p_body_text
    ),
    NULL,
    NULL,
    NULL,
    v_now
  )
  RETURNING * INTO v_msg;

  UPDATE public.support_conversations AS c
     SET message_count = c.message_count + 1,
         last_message_at = v_now,
         updated_at = v_now
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = v_conv.id;

  v_actor_profile := private.caller_profile_id();
  INSERT INTO public.support_audit_log (
    tenant_id, conversation_id, actor_profile_id, actor_agent_id, verb, body, metadata
  )
  VALUES (
    v_ctx.tenant_id,
    v_conv.id,
    v_actor_profile,
    v_agent.id,
    'private_note_added',
    'Added internal note.',
    pg_catalog.jsonb_build_object('messageId', v_msg.id)
  );

  RETURN pg_catalog.jsonb_build_object(
    'message', pg_catalog.to_jsonb(v_msg),
    'attachments', '[]'::jsonb
  );
END;
$$;

CREATE FUNCTION public.support_add_private_note(
  p_tenant_id UUID,
  p_conversation_id TEXT,
  p_body_text TEXT,
  p_body_html TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_add_private_note(
    p_tenant_id,
    p_conversation_id,
    p_body_text,
    p_body_html
  );
$$;

CREATE FUNCTION tenant_guard.support_run_macro(
  p_tenant_id UUID,
  p_conversation_id TEXT,
  p_macro_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_agent public.support_agents%ROWTYPE;
  v_conv public.support_conversations%ROWTYPE;
  v_macro public.support_macros%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_author JSONB;
  v_actor_profile UUID;
  v_outcomes JSONB;
  v_ok BOOLEAN;
  v_elem RECORD;
  v_kind TEXT;
  v_status TEXT;
  v_message TEXT;
  v_target_name TEXT;
  v_hours INTEGER;
  v_note_text TEXT;
  v_label_id TEXT;
  v_target_agent_id TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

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
    RAISE EXCEPTION 'This conversation is no longer available.' USING ERRCODE = 'P0002';
  END IF;

  SELECT m.*
    INTO v_macro
    FROM public.support_macros AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_macro_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This macro is no longer available.' USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.now();
  v_actor_profile := private.caller_profile_id();
  v_author := pg_catalog.jsonb_build_object(
    'id', v_agent.id,
    'role', 'agent',
    'name', v_agent.name,
    'email', v_agent.email,
    'avatarUrl', v_agent.avatar_url
  );
  v_outcomes := '[]'::jsonb;
  v_ok := TRUE;

  FOR v_elem IN
    SELECT elem.action, (elem.ord - 1)::INTEGER AS idx
      FROM pg_catalog.jsonb_array_elements(COALESCE(v_macro.actions, '[]'::jsonb)) WITH ORDINALITY AS elem(action, ord)
  LOOP
    v_kind := v_elem.action->>'kind';
    v_status := 'ok';
    v_message := '';

    BEGIN
      IF v_kind = 'set_status' THEN
        UPDATE public.support_conversations AS c
           SET status = v_elem.action->>'status',
               snoozed_until = NULL,
               resolved_at = CASE WHEN (v_elem.action->>'status') = 'resolved' THEN pg_catalog.now() ELSE NULL END,
               updated_at = pg_catalog.now()
         WHERE c.tenant_id = v_ctx.tenant_id
           AND c.id = v_conv.id;
        v_message := 'Status set to ' || COALESCE(v_elem.action->>'status', '') || '.';
      ELSIF v_kind = 'set_priority' THEN
        UPDATE public.support_conversations AS c
           SET priority = v_elem.action->>'priority',
               updated_at = pg_catalog.now()
         WHERE c.tenant_id = v_ctx.tenant_id
           AND c.id = v_conv.id;
        v_message := 'Priority set to ' || COALESCE(v_elem.action->>'priority', '') || '.';
      ELSIF v_kind = 'assign_agent' THEN
        v_target_agent_id := v_elem.action->>'agentId';
        SELECT a.name INTO v_target_name
          FROM public.support_agents AS a
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.id = v_target_agent_id;
        UPDATE public.support_conversations AS c
           SET assignee_agent_id = v_target_agent_id,
               updated_at = pg_catalog.now()
         WHERE c.tenant_id = v_ctx.tenant_id
           AND c.id = v_conv.id;
        INSERT INTO public.support_assignments (
          tenant_id, conversation_id, assignee_agent_id, team_id, reason, assigned_by_profile_id
        )
        VALUES (
          v_ctx.tenant_id, v_conv.id, v_target_agent_id, NULL, 'macro', v_actor_profile
        );
        v_message := 'Assigned to ' || COALESCE(v_target_name, 'the selected agent') || '.';
      ELSIF v_kind = 'assign_team' THEN
        v_status := 'skipped';
        v_message := 'Skipped: conversations can''t be assigned to a team yet.';
      ELSIF v_kind = 'add_label' THEN
        v_label_id := v_elem.action->>'labelId';
        SELECT l.name INTO v_target_name
          FROM public.support_labels AS l
         WHERE l.tenant_id = v_ctx.tenant_id
           AND l.id = v_label_id;
        INSERT INTO public.support_conversation_labels (tenant_id, conversation_id, label_id)
        VALUES (v_ctx.tenant_id, v_conv.id, v_label_id)
        ON CONFLICT DO NOTHING;
        UPDATE public.support_conversations AS c
           SET updated_at = pg_catalog.now()
         WHERE c.tenant_id = v_ctx.tenant_id
           AND c.id = v_conv.id;
        v_message := 'Added label ' || COALESCE(v_target_name, 'the selected label') || '.';
      ELSIF v_kind = 'remove_label' THEN
        v_label_id := v_elem.action->>'labelId';
        SELECT l.name INTO v_target_name
          FROM public.support_labels AS l
         WHERE l.tenant_id = v_ctx.tenant_id
           AND l.id = v_label_id;
        DELETE FROM public.support_conversation_labels AS cl
         WHERE cl.tenant_id = v_ctx.tenant_id
           AND cl.conversation_id = v_conv.id
           AND cl.label_id = v_label_id;
        UPDATE public.support_conversations AS c
           SET updated_at = pg_catalog.now()
         WHERE c.tenant_id = v_ctx.tenant_id
           AND c.id = v_conv.id;
        v_message := 'Removed label ' || COALESCE(v_target_name, 'the selected label') || '.';
      ELSIF v_kind = 'snooze' THEN
        v_hours := GREATEST(1, COALESCE((v_elem.action->>'hours')::INTEGER, 1));
        UPDATE public.support_conversations AS c
           SET status = 'snoozed',
               snoozed_until = pg_catalog.now() + pg_catalog.make_interval(hours => v_hours),
               updated_at = pg_catalog.now()
         WHERE c.tenant_id = v_ctx.tenant_id
           AND c.id = v_conv.id;
        v_message := 'Snoozed for ' || v_hours::TEXT || 'h.';
      ELSIF v_kind = 'send_canned_response' THEN
        v_status := 'skipped';
        v_message := 'Skipped: insert the canned response in the reply composer.';
      ELSIF v_kind = 'add_private_note' THEN
        v_note_text := COALESCE(v_elem.action->>'bodyText', '');
        IF pg_catalog.btrim(v_note_text) = '' THEN
          RAISE EXCEPTION 'Note body is required.' USING ERRCODE = '22023';
        END IF;
        v_now := pg_catalog.now();
        INSERT INTO public.support_messages (
          tenant_id, id, conversation_id, type, direction, is_private, delivery_state,
          author, body, email_headers, outbound_send_log_id, inbound_email_id, posted_at
        )
        VALUES (
          v_ctx.tenant_id,
          'msg-note-' || pg_catalog.gen_random_uuid()::TEXT,
          v_conv.id,
          'note',
          'outbound',
          TRUE,
          'delivered',
          v_author,
          pg_catalog.jsonb_build_object(
            'json', NULL,
            'html', '<p>' || v_note_text || '</p>',
            'text', v_note_text
          ),
          NULL,
          NULL,
          NULL,
          v_now
        );
        UPDATE public.support_conversations AS c
           SET message_count = c.message_count + 1,
               last_message_at = v_now,
               updated_at = v_now
         WHERE c.tenant_id = v_ctx.tenant_id
           AND c.id = v_conv.id;
        v_message := 'Internal note added.';
      ELSE
        v_status := 'skipped';
        v_message := 'Unknown macro action.';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_status := 'failed';
      v_message := 'Could not complete this action. Try again.';
      v_ok := FALSE;
    END;

    v_outcomes := v_outcomes || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'index', v_elem.idx,
        'action', v_elem.action,
        'status', v_status,
        'message', v_message
      )
    );
  END LOOP;

  INSERT INTO public.support_audit_log (
    tenant_id, conversation_id, actor_profile_id, actor_agent_id, verb, body, metadata
  )
  VALUES (
    v_ctx.tenant_id,
    v_conv.id,
    v_actor_profile,
    v_agent.id,
    'macro_executed',
    'Ran macro ' || v_macro.name || '.',
    pg_catalog.jsonb_build_object(
      'macroId', v_macro.id,
      'ok', v_ok,
      'actionCount', pg_catalog.jsonb_array_length(v_outcomes)
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'macroId', v_macro.id,
    'conversationId', v_conv.id,
    'outcomes', v_outcomes,
    'ok', v_ok
  );
END;
$$;

CREATE FUNCTION public.support_run_macro(
  p_tenant_id UUID,
  p_conversation_id TEXT,
  p_macro_id TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_run_macro(p_tenant_id, p_conversation_id, p_macro_id);
$$;

CREATE FUNCTION tenant_guard.support_move_conversation(
  p_tenant_id UUID,
  p_conversation_id TEXT,
  p_destination_inbox_id TEXT,
  p_reason TEXT,
  p_confirm_resolved BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_conv public.support_conversations%ROWTYPE;
  v_dest_exists BOOLEAN;
  v_agent_active BOOLEAN;
  v_assignee_cleared BOOLEAN;
  v_actor_profile UUID;
  v_now TIMESTAMPTZ;
  v_shared JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  v_reason := pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^\s+|\s+$', '', 'g');
  IF pg_catalog.char_length(v_reason) < 5 OR pg_catalog.char_length(v_reason) > 500 THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'failed',
      'conversationId', p_conversation_id,
      'code', 'reason_invalid',
      'message', 'Please enter a short reason (5-500 characters) for this move.'
    );
  END IF;

  SELECT c.*
    INTO v_conv
    FROM public.support_conversations AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = p_conversation_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'failed',
      'conversationId', p_conversation_id,
      'code', 'conversation_not_found',
      'message', 'This conversation is not available to move.'
    );
  END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.support_inboxes AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.id = p_destination_inbox_id
  ) INTO v_dest_exists;
  IF NOT v_dest_exists THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'failed',
      'conversationId', p_conversation_id,
      'code', 'destination_not_found',
      'message', 'The destination inbox is not available.'
    );
  END IF;

  IF v_conv.inbox_id = p_destination_inbox_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'failed',
      'conversationId', p_conversation_id,
      'code', 'same_inbox',
      'message', 'This conversation is already in that inbox.'
    );
  END IF;

  IF v_conv.status = 'resolved' AND COALESCE(p_confirm_resolved, FALSE) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'failed',
      'conversationId', p_conversation_id,
      'code', 'resolved_confirmation_required',
      'message', 'This conversation is resolved. Confirm that you want to move closed work.'
    );
  END IF;

  v_assignee_cleared := FALSE;
  IF v_conv.assignee_agent_id IS NOT NULL THEN
    SELECT a.is_active
      INTO v_agent_active
      FROM public.support_agents AS a
     WHERE a.tenant_id = v_ctx.tenant_id
       AND a.id = v_conv.assignee_agent_id;
    IF NOT FOUND OR v_agent_active IS NOT TRUE THEN
      v_assignee_cleared := TRUE;
    END IF;
  END IF;

  v_now := pg_catalog.now();
  v_actor_profile := private.caller_profile_id();

  UPDATE public.support_conversations AS c
     SET inbox_id = p_destination_inbox_id,
         assignee_agent_id = CASE WHEN v_assignee_cleared THEN NULL ELSE c.assignee_agent_id END,
         updated_at = v_now
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = v_conv.id;

  v_shared := pg_catalog.jsonb_build_object(
    'movedItemId', v_conv.id,
    'sourceInboxId', v_conv.inbox_id,
    'destinationInboxId', p_destination_inbox_id,
    'reason', v_reason,
    'assigneeCleared', v_assignee_cleared,
    'previousAssigneeId', CASE WHEN v_assignee_cleared THEN v_conv.assignee_agent_id ELSE NULL END,
    'retained', pg_catalog.jsonb_build_object(
      'labels', TRUE,
      'priority', v_conv.priority,
      'status', v_conv.status,
      'snoozedUntil', v_conv.snoozed_until
    ),
    'batchOperationId', NULL,
    'isRetry', FALSE,
    'movedAt', v_now
  );

  INSERT INTO public.support_audit_log (tenant_id, conversation_id, actor_profile_id, verb, body, metadata)
  VALUES
    (v_ctx.tenant_id, v_conv.id, v_actor_profile, 'conversation_moved', 'Moved from another inbox: ' || v_reason, v_shared || '{"marker":"moved_from"}'::jsonb),
    (v_ctx.tenant_id, v_conv.id, v_actor_profile, 'conversation_moved_out', 'Moved to another inbox: ' || v_reason, v_shared || '{"marker":"moved_to"}'::jsonb);

  RETURN pg_catalog.jsonb_build_object(
    'status', 'moved',
    'conversationId', v_conv.id,
    'sourceInboxId', v_conv.inbox_id,
    'destinationInboxId', p_destination_inbox_id,
    'assigneeCleared', v_assignee_cleared
  );
END;
$$;

CREATE FUNCTION public.support_move_conversation(
  p_tenant_id UUID,
  p_conversation_id TEXT,
  p_destination_inbox_id TEXT,
  p_reason TEXT,
  p_confirm_resolved BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_move_conversation(
    p_tenant_id,
    p_conversation_id,
    p_destination_inbox_id,
    p_reason,
    p_confirm_resolved
  );
$$;

CREATE FUNCTION tenant_guard.support_bulk_move_conversations(
  p_tenant_id UUID,
  p_conversation_ids TEXT[],
  p_destination_inbox_id TEXT,
  p_reason TEXT,
  p_confirm_resolved BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_batch_id UUID;
  v_actor_profile UUID;
  v_dest_exists BOOLEAN;
  v_items JSONB;
  v_conv_id TEXT;
  v_conv public.support_conversations%ROWTYPE;
  v_agent_active BOOLEAN;
  v_assignee_cleared BOOLEAN;
  v_now TIMESTAMPTZ;
  v_shared JSONB;
  v_moved INTEGER;
  v_failed INTEGER;
  v_status TEXT;
  v_claimed BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  IF p_conversation_ids IS NULL
     OR pg_catalog.cardinality(p_conversation_ids) < 1
     OR pg_catalog.cardinality(p_conversation_ids) > 100 THEN
    RAISE EXCEPTION 'Bulk move requires between 1 and 100 conversation IDs.'
      USING ERRCODE = '22023';
  END IF;

  v_batch_id := pg_catalog.gen_random_uuid();
  v_items := '[]'::jsonb;
  v_moved := 0;
  v_failed := 0;
  v_reason := pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^\s+|\s+$', '', 'g');

  IF pg_catalog.char_length(v_reason) < 5 OR pg_catalog.char_length(v_reason) > 500 THEN
    FOREACH v_conv_id IN ARRAY p_conversation_ids LOOP
      v_failed := v_failed + 1;
      v_items := v_items || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'conversationId', v_conv_id,
          'status', 'failed',
          'code', 'reason_invalid',
          'message', 'Please enter a short reason (5-500 characters) for this move.'
        )
      );
    END LOOP;
    RETURN pg_catalog.jsonb_build_object(
      'batchOperationId', NULL,
      'status', 'partial',
      'moved', 0,
      'failed', v_failed,
      'items', v_items
    );
  END IF;

  v_actor_profile := private.caller_profile_id();
  SELECT EXISTS(
    SELECT 1 FROM public.support_inboxes AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.id = p_destination_inbox_id
  ) INTO v_dest_exists;

  IF NOT v_dest_exists THEN
    FOREACH v_conv_id IN ARRAY p_conversation_ids LOOP
      v_failed := v_failed + 1;
      v_items := v_items || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'conversationId', v_conv_id,
          'status', 'failed',
          'code', 'destination_not_found',
          'message', 'The destination inbox is not available.'
        )
      );
    END LOOP;
    RETURN pg_catalog.jsonb_build_object(
      'batchOperationId', NULL,
      'status', 'partial',
      'moved', 0,
      'failed', v_failed,
      'items', v_items
    );
  END IF;

  PERFORM c.id
    FROM public.support_conversations AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = ANY (p_conversation_ids)
   ORDER BY c.id ASC
   FOR UPDATE;

  FOREACH v_conv_id IN ARRAY p_conversation_ids LOOP
      SELECT EXISTS(
        SELECT 1 FROM public.workflow_work_claims AS w
         WHERE w.tenant_id = v_ctx.tenant_id
           AND w.subject_type = 'support_conversation_move'
           AND w.subject_id = v_conv_id
           AND w.status = 'active'
           AND w.expires_at > pg_catalog.now()
      ) INTO v_claimed;
      IF v_claimed THEN
        v_failed := v_failed + 1;
        v_items := v_items || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'conversationId', v_conv_id,
            'status', 'skipped_claimed',
            'message', 'Another move for this conversation is already in progress.'
          )
        );
        CONTINUE;
      END IF;

      SELECT c.*
        INTO v_conv
        FROM public.support_conversations AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.id = v_conv_id
         FOR UPDATE;
      IF NOT FOUND THEN
        v_failed := v_failed + 1;
        v_items := v_items || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'conversationId', v_conv_id,
            'status', 'failed',
            'code', 'conversation_not_found',
            'message', 'This conversation is not available to move.'
          )
        );
        CONTINUE;
      END IF;

      IF v_conv.inbox_id = p_destination_inbox_id THEN
        v_failed := v_failed + 1;
        v_items := v_items || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'conversationId', v_conv_id,
            'status', 'failed',
            'code', 'same_inbox',
            'message', 'This conversation is already in that inbox.'
          )
        );
        CONTINUE;
      END IF;

      IF v_conv.status = 'resolved' AND COALESCE(p_confirm_resolved, FALSE) IS NOT TRUE THEN
        v_failed := v_failed + 1;
        v_items := v_items || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'conversationId', v_conv_id,
            'status', 'failed',
            'code', 'resolved_confirmation_required',
            'message', 'This conversation is resolved. Confirm that you want to move closed work.'
          )
        );
        CONTINUE;
      END IF;

      v_assignee_cleared := FALSE;
      IF v_conv.assignee_agent_id IS NOT NULL THEN
        SELECT a.is_active
          INTO v_agent_active
          FROM public.support_agents AS a
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.id = v_conv.assignee_agent_id;
        IF NOT FOUND OR v_agent_active IS NOT TRUE THEN
          v_assignee_cleared := TRUE;
        END IF;
      END IF;

      v_now := pg_catalog.now();
      UPDATE public.support_conversations AS c
         SET inbox_id = p_destination_inbox_id,
             assignee_agent_id = CASE WHEN v_assignee_cleared THEN NULL ELSE c.assignee_agent_id END,
             updated_at = v_now
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.id = v_conv.id;

      v_shared := pg_catalog.jsonb_build_object(
        'movedItemId', v_conv.id,
        'sourceInboxId', v_conv.inbox_id,
        'destinationInboxId', p_destination_inbox_id,
        'reason', v_reason,
        'assigneeCleared', v_assignee_cleared,
        'previousAssigneeId', CASE WHEN v_assignee_cleared THEN v_conv.assignee_agent_id ELSE NULL END,
        'retained', pg_catalog.jsonb_build_object(
          'labels', TRUE,
          'priority', v_conv.priority,
          'status', v_conv.status,
          'snoozedUntil', v_conv.snoozed_until
        ),
        'batchOperationId', v_batch_id,
        'isRetry', FALSE,
        'movedAt', v_now
      );

      INSERT INTO public.support_audit_log (tenant_id, conversation_id, actor_profile_id, verb, body, metadata)
      VALUES
        (v_ctx.tenant_id, v_conv.id, v_actor_profile, 'conversation_moved', 'Moved from another inbox: ' || v_reason, v_shared || '{"marker":"moved_from"}'::jsonb),
        (v_ctx.tenant_id, v_conv.id, v_actor_profile, 'conversation_moved_out', 'Moved to another inbox: ' || v_reason, v_shared || '{"marker":"moved_to"}'::jsonb);

      v_moved := v_moved + 1;
      v_items := v_items || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('conversationId', v_conv.id, 'status', 'moved')
      );
  END LOOP;

  v_status := CASE WHEN v_failed = 0 THEN 'completed' ELSE 'partial' END;
  INSERT INTO public.support_bulk_move_operations (
    id, tenant_id, destination_inbox_id, reason, created_by_profile_id, items, status, retry_of
  )
  VALUES (
    v_batch_id, v_ctx.tenant_id, p_destination_inbox_id, v_reason, v_actor_profile, v_items, v_status, NULL
  );

  RETURN pg_catalog.jsonb_build_object(
    'batchOperationId', v_batch_id,
    'status', v_status,
    'moved', v_moved,
    'failed', v_failed,
    'items', v_items
  );
END;
$$;

CREATE FUNCTION public.support_bulk_move_conversations(
  p_tenant_id UUID,
  p_conversation_ids TEXT[],
  p_destination_inbox_id TEXT,
  p_reason TEXT,
  p_confirm_resolved BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_bulk_move_conversations(
    p_tenant_id,
    p_conversation_ids,
    p_destination_inbox_id,
    p_reason,
    p_confirm_resolved
  );
$$;

CREATE FUNCTION tenant_guard.support_retry_bulk_move(
  p_tenant_id UUID,
  p_batch_operation_id UUID,
  p_confirm_resolved BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_batch public.support_bulk_move_operations%ROWTYPE;
  v_actor_profile UUID;
  v_claimed BOOLEAN;
  v_merged JSONB;
  v_item JSONB;
  v_conv_id TEXT;
  v_conv public.support_conversations%ROWTYPE;
  v_agent_active BOOLEAN;
  v_assignee_cleared BOOLEAN;
  v_now TIMESTAMPTZ;
  v_shared JSONB;
  v_has_failed BOOLEAN;
  v_moved INTEGER;
  v_failed INTEGER;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT b.*
    INTO v_batch
    FROM public.support_bulk_move_operations AS b
   WHERE b.tenant_id = v_ctx.tenant_id
     AND b.id = p_batch_operation_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('status', 'nothing_to_retry');
  END IF;

  SELECT EXISTS(
    SELECT 1 FROM pg_catalog.jsonb_array_elements(COALESCE(v_batch.items, '[]'::jsonb)) AS elem
     WHERE COALESCE(elem->>'status', '') <> 'moved'
  ) INTO v_has_failed;
  IF NOT v_has_failed THEN
    RETURN pg_catalog.jsonb_build_object('status', 'nothing_to_retry');
  END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.workflow_work_claims AS w
     WHERE w.tenant_id = v_ctx.tenant_id
       AND w.subject_type = 'support_bulk_move_retry'
       AND w.subject_id = p_batch_operation_id::TEXT
       AND w.status = 'active'
       AND w.expires_at > pg_catalog.now()
  ) INTO v_claimed;
  IF v_claimed THEN
    RETURN pg_catalog.jsonb_build_object('status', 'active_retry_in_progress');
  END IF;

  v_actor_profile := private.caller_profile_id();
  v_merged := '[]'::jsonb;
  v_moved := 0;
  v_failed := 0;

  PERFORM c.id
    FROM public.support_conversations AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id IN (
       SELECT elem->>'conversationId'
         FROM pg_catalog.jsonb_array_elements(COALESCE(v_batch.items, '[]'::jsonb)) AS elem
        WHERE COALESCE(elem->>'status', '') <> 'moved'
          AND elem->>'conversationId' IS NOT NULL
     )
   ORDER BY c.id ASC
   FOR UPDATE;

  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(COALESCE(v_batch.items, '[]'::jsonb)) LOOP
    IF COALESCE(v_item->>'status', '') = 'moved' THEN
      v_moved := v_moved + 1;
      v_merged := v_merged || pg_catalog.jsonb_build_array(v_item);
      CONTINUE;
    END IF;

    v_conv_id := v_item->>'conversationId';
    SELECT c.*
      INTO v_conv
      FROM public.support_conversations AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.id = v_conv_id
       FOR UPDATE;
    IF NOT FOUND THEN
      v_failed := v_failed + 1;
      v_merged := v_merged || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'conversationId', v_conv_id,
          'status', 'failed',
          'code', 'conversation_not_found',
          'message', 'This conversation is not available to move.'
        )
      );
      CONTINUE;
    END IF;

    IF v_conv.inbox_id = v_batch.destination_inbox_id THEN
      v_moved := v_moved + 1;
      v_merged := v_merged || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('conversationId', v_conv_id, 'status', 'moved')
      );
      CONTINUE;
    END IF;

    IF v_conv.status = 'resolved' AND COALESCE(p_confirm_resolved, FALSE) IS NOT TRUE THEN
      v_failed := v_failed + 1;
      v_merged := v_merged || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'conversationId', v_conv_id,
          'status', 'failed',
          'code', 'resolved_confirmation_required',
          'message', 'This conversation is resolved. Confirm that you want to move closed work.'
        )
      );
      CONTINUE;
    END IF;

    v_assignee_cleared := FALSE;
    IF v_conv.assignee_agent_id IS NOT NULL THEN
      SELECT a.is_active
        INTO v_agent_active
        FROM public.support_agents AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.id = v_conv.assignee_agent_id;
      IF NOT FOUND OR v_agent_active IS NOT TRUE THEN
        v_assignee_cleared := TRUE;
      END IF;
    END IF;

    v_now := pg_catalog.now();
    UPDATE public.support_conversations AS c
       SET inbox_id = v_batch.destination_inbox_id,
           assignee_agent_id = CASE WHEN v_assignee_cleared THEN NULL ELSE c.assignee_agent_id END,
           updated_at = v_now
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.id = v_conv.id;

    v_shared := pg_catalog.jsonb_build_object(
      'movedItemId', v_conv.id,
      'sourceInboxId', v_conv.inbox_id,
      'destinationInboxId', v_batch.destination_inbox_id,
      'reason', v_batch.reason,
      'assigneeCleared', v_assignee_cleared,
      'previousAssigneeId', CASE WHEN v_assignee_cleared THEN v_conv.assignee_agent_id ELSE NULL END,
      'retained', pg_catalog.jsonb_build_object(
        'labels', TRUE,
        'priority', v_conv.priority,
        'status', v_conv.status,
        'snoozedUntil', v_conv.snoozed_until
      ),
      'batchOperationId', v_batch.id,
      'isRetry', TRUE,
      'movedAt', v_now
    );

    INSERT INTO public.support_audit_log (tenant_id, conversation_id, actor_profile_id, verb, body, metadata)
    VALUES
      (v_ctx.tenant_id, v_conv.id, v_actor_profile, 'conversation_moved', 'Moved from another inbox: ' || v_batch.reason, v_shared || '{"marker":"moved_from"}'::jsonb),
      (v_ctx.tenant_id, v_conv.id, v_actor_profile, 'conversation_moved_out', 'Moved to another inbox: ' || v_batch.reason, v_shared || '{"marker":"moved_to"}'::jsonb);

    v_moved := v_moved + 1;
    v_merged := v_merged || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('conversationId', v_conv_id, 'status', 'moved')
    );
  END LOOP;

  UPDATE public.support_bulk_move_operations AS b
     SET items = v_merged,
         status = CASE WHEN v_failed = 0 THEN 'completed' ELSE 'partial' END,
         updated_at = pg_catalog.now()
   WHERE b.tenant_id = v_ctx.tenant_id
     AND b.id = v_batch.id;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'retried',
    'batchOperationId', v_batch.id,
    'moved', v_moved,
    'failed', v_failed,
    'items', v_merged
  );
END;
$$;

CREATE FUNCTION public.support_retry_bulk_move(
  p_tenant_id UUID,
  p_batch_operation_id UUID,
  p_confirm_resolved BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_retry_bulk_move(
    p_tenant_id,
    p_batch_operation_id,
    p_confirm_resolved
  );
$$;

CREATE FUNCTION tenant_guard.support_request_inbound_retry(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_kind TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_row public.email_inbound_messages%ROWTYPE;
  v_claim_id UUID;
  v_attempts INTEGER;
  v_key TEXT;
  v_req public.workflow_dispatch_requests%ROWTYPE;
  v_reused BOOLEAN;
  v_now TIMESTAMPTZ;
  v_actor_profile UUID;
  v_actor_agent_id TEXT;
  v_audit_conv_id TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  IF p_kind IS NULL OR p_kind NOT IN ('body', 'attachments') THEN
    RAISE EXCEPTION 'Invalid retry kind.' USING ERRCODE = '22023';
  END IF;

  SELECT m.*
    INTO v_row
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_inbound_email_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('status', 'not_found');
  END IF;

  IF (p_kind = 'body' AND v_row.body_retrieval_status = 'available')
     OR (p_kind = 'attachments' AND v_row.attachment_retrieval_status = 'available') THEN
    RETURN pg_catalog.jsonb_build_object('status', 'not_needed');
  END IF;

  v_now := pg_catalog.now();
  UPDATE public.workflow_work_claims AS w
     SET status = 'expired',
         updated_at = v_now
   WHERE w.tenant_id = v_ctx.tenant_id
     AND w.subject_type = 'inbound_email_' || p_kind || '_retry'
     AND w.subject_id = v_row.id::TEXT
     AND w.status = 'active'
     AND w.expires_at <= v_now;

  BEGIN
    INSERT INTO public.workflow_work_claims (
      tenant_id, subject_type, subject_id, claimed_by, status, expires_at
    )
    VALUES (
      v_ctx.tenant_id,
      'inbound_email_' || p_kind || '_retry',
      v_row.id::TEXT,
      'staff-retry:' || v_ctx.actor_id::TEXT,
      'active',
      v_now + INTERVAL '15 minutes'
    )
    RETURNING id INTO v_claim_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN pg_catalog.jsonb_build_object('status', 'active_retry_in_progress');
  END;

  v_attempts := CASE WHEN p_kind = 'body' THEN v_row.body_retrieval_attempts ELSE v_row.attachment_retrieval_attempts END;
  v_key := 'inbound-email-retry/' || v_row.id::TEXT || '/' || p_kind || '/attempt-' || v_attempts::TEXT;
  v_reused := FALSE;

  BEGIN
    INSERT INTO public.workflow_dispatch_requests (
      tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
    )
    VALUES (
      v_ctx.tenant_id,
      'email',
      'email/inbound-email.process.requested',
      'email_inbound_message',
      v_row.id::TEXT,
      v_key,
      pg_catalog.jsonb_build_object('retryKind', p_kind, 'requestedBy', v_ctx.actor_id::TEXT)
    )
    RETURNING * INTO v_req;
  EXCEPTION WHEN unique_violation THEN
    v_reused := TRUE;
    SELECT r.*
      INTO v_req
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.idempotency_key = v_key
       FOR UPDATE;
  END;

  v_actor_profile := private.caller_profile_id();
  SELECT a.id
    INTO v_actor_agent_id
    FROM public.support_agents AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.user_id = v_ctx.actor_id
     AND a.is_active IS TRUE
   ORDER BY a.id ASC
   LIMIT 1;
  v_audit_conv_id := NULL;
  IF v_row.conversation_id IS NOT NULL THEN
    SELECT c.id
      INTO v_audit_conv_id
      FROM public.support_conversations AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.id = v_row.conversation_id;
  END IF;

  IF v_req.status = 'dead_letter' THEN
    UPDATE public.workflow_work_claims AS w
       SET status = 'released',
           released_at = v_now,
           updated_at = v_now
     WHERE w.tenant_id = v_ctx.tenant_id
       AND w.id = v_claim_id
       AND w.status = 'active';

    INSERT INTO public.support_audit_log (
      tenant_id, conversation_id, actor_profile_id, actor_agent_id, verb, body, metadata
    )
    VALUES (
      v_ctx.tenant_id,
      v_audit_conv_id,
      v_actor_profile,
      v_actor_agent_id,
      'inbound_retry_dead_letter',
      'Inbound ' || p_kind || ' retry blocked by dead-letter dispatch.',
      pg_catalog.jsonb_build_object(
        'inboundEmailId', v_row.id,
        'kind', p_kind,
        'dispatchRequestId', v_req.id,
        'dispatchStatus', v_req.status,
        'reused', TRUE
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'status', 'dead_letter',
      'claim_id', NULL,
      'request', pg_catalog.to_jsonb(v_req),
      'reused', TRUE
    );
  END IF;

  IF p_kind = 'body' THEN
    UPDATE public.email_inbound_messages AS m
       SET body_retrieval_status = 'pending',
           body_retrieval_error = NULL
     WHERE m.tenant_id = v_ctx.tenant_id
       AND m.id = v_row.id;
  ELSE
    UPDATE public.email_inbound_messages AS m
       SET attachment_retrieval_status = 'retrying',
           attachment_retrieval_error = NULL
     WHERE m.tenant_id = v_ctx.tenant_id
       AND m.id = v_row.id;
  END IF;

  INSERT INTO public.support_audit_log (
    tenant_id, conversation_id, actor_profile_id, actor_agent_id, verb, body, metadata
  )
  VALUES (
    v_ctx.tenant_id,
    v_audit_conv_id,
    v_actor_profile,
    v_actor_agent_id,
    'inbound_retry_requested',
    'Requested inbound ' || p_kind || ' retry.',
    pg_catalog.jsonb_build_object(
      'inboundEmailId', v_row.id,
      'kind', p_kind,
      'dispatchRequestId', v_req.id,
      'dispatchStatus', v_req.status,
      'reused', v_reused
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'status', 'retry_dispatched',
    'claim_id', v_claim_id,
    'request', pg_catalog.to_jsonb(v_req),
    'reused', v_reused
  );
END;
$$;

CREATE FUNCTION public.support_request_inbound_retry(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_kind TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_request_inbound_retry(p_tenant_id, p_inbound_email_id, p_kind);
$$;

CREATE FUNCTION tenant_guard.support_finish_inbound_dispatch(
  p_tenant_id UUID,
  p_request_id UUID,
  p_claim_id UUID,
  p_inbound_email_id UUID,
  p_kind TEXT,
  p_error_code TEXT,
  p_error_message TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_req public.workflow_dispatch_requests%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_attempts INTEGER;
  v_released_rows INTEGER;
  v_claim_released BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  v_now := pg_catalog.now();
  v_claim_released := FALSE;

  IF p_claim_id IS NOT NULL THEN
    IF p_inbound_email_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('body', 'attachments') THEN
      RAISE EXCEPTION 'Invalid inbound retry claim parameters.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.workflow_work_claims AS w
       SET status = 'released',
           released_at = v_now,
           updated_at = v_now
     WHERE w.tenant_id = v_ctx.tenant_id
       AND w.id = p_claim_id
       AND w.status = 'active'
       AND w.subject_type = 'inbound_email_' || p_kind || '_retry'
       AND w.subject_id = p_inbound_email_id::TEXT
       AND w.claimed_by = 'staff-retry:' || v_ctx.actor_id::TEXT;
    GET DIAGNOSTICS v_released_rows = ROW_COUNT;
    v_claim_released := v_released_rows > 0;
  END IF;

  IF p_request_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'released_only',
      'claim_released', v_claim_released
    );
  END IF;

  SELECT r.*
    INTO v_req
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.id = p_request_id
     AND r.product_area = 'email'
     AND r.workflow_name = 'email/inbound-email.process.requested'
     AND r.subject_type = 'email_inbound_message'
     AND (
       r.idempotency_key LIKE ('inbound-email-retry/' || r.subject_id || '/%')
       OR r.idempotency_key LIKE ('inbound-email-route-resume/' || r.subject_id || '/%')
     )
     AND (p_inbound_email_id IS NULL OR r.subject_id = p_inbound_email_id::TEXT)
     AND (p_kind IS NULL OR r.context->>'retryKind' = p_kind)
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'unknown_request',
      'claim_released', v_claim_released
    );
  END IF;

  IF v_req.status NOT IN ('pending', 'failed') THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'unchanged',
      'status', v_req.status,
      'claim_released', v_claim_released,
      'request', pg_catalog.to_jsonb(v_req)
    );
  END IF;

  v_attempts := v_req.dispatch_attempts + 1;
  UPDATE public.workflow_dispatch_requests AS r
     SET status = 'failed',
         dispatch_attempts = v_attempts,
         last_error_code = COALESCE(NULLIF(pg_catalog.btrim(p_error_code), ''), 'workflow_dispatch_failed'),
         last_error_message = pg_catalog.left(COALESCE(p_error_message, 'workflow dispatch failed'), 240),
         next_attempt_at = v_now + pg_catalog.make_interval(secs => (60 * v_attempts)::DOUBLE PRECISION),
         updated_at = v_now
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.id = v_req.id
   RETURNING * INTO v_req;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'status', v_req.status,
    'claim_released', v_claim_released,
    'request', pg_catalog.to_jsonb(v_req)
  );
END;
$$;

CREATE FUNCTION public.support_finish_inbound_dispatch(
  p_tenant_id UUID,
  p_request_id UUID,
  p_claim_id UUID,
  p_inbound_email_id UUID,
  p_kind TEXT,
  p_error_code TEXT,
  p_error_message TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_finish_inbound_dispatch(
    p_tenant_id,
    p_request_id,
    p_claim_id,
    p_inbound_email_id,
    p_kind,
    p_error_code,
    p_error_message
  );
$$;

CREATE FUNCTION tenant_guard.support_save_inbound_route_and_resume(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_inbox_id TEXT,
  p_scope TEXT,
  p_match_value TEXT,
  p_domain_default_confirmed BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_agent public.support_agents%ROWTYPE;
  v_actor_profile UUID;
  v_match_value TEXT;
  v_route_id UUID;
  v_now TIMESTAMPTZ;
  v_inbox_exists BOOLEAN;
  v_primary_key TEXT;
  v_primary_req public.workflow_dispatch_requests%ROWTYPE;
  v_review RECORD;
  v_review_key TEXT;
  v_review_req public.workflow_dispatch_requests%ROWTYPE;
  v_resumed_requests JSONB;
  v_resumed_count INTEGER;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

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

  IF p_scope IS NULL OR p_scope NOT IN ('recipient', 'alias', 'domain_default') THEN
    RAISE EXCEPTION 'Invalid inbound route scope.' USING ERRCODE = '22023';
  END IF;

  v_match_value := pg_catalog.lower(
    pg_catalog.regexp_replace(COALESCE(p_match_value, ''), '^\s+|\s+$', '', 'g')
  );
  IF pg_catalog.char_length(v_match_value) < 3 OR pg_catalog.char_length(v_match_value) > 320 THEN
    RAISE EXCEPTION 'Invalid inbound route match value.' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_inbound_email_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inbound email not found.' USING ERRCODE = 'P0002';
  END IF;

  v_actor_profile := private.caller_profile_id();

  IF p_scope = 'domain_default' AND COALESCE(p_domain_default_confirmed, FALSE) IS NOT TRUE THEN
    INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, actor_agent_id, verb, body, metadata)
    VALUES (
      v_ctx.tenant_id,
      v_actor_profile,
      v_agent.id,
      'inbound_route_confirmation_required',
      'Tenant-domain default route for ' || v_match_value || ' requires explicit confirmation.',
      pg_catalog.jsonb_build_object(
        'savedScope', p_scope,
        'savedValue', v_match_value,
        'domainDefaultConfirmationAccepted', FALSE,
        'inboundEmailId', p_inbound_email_id
      )
    );
    RETURN pg_catalog.jsonb_build_object(
      'status', 'confirmation_required',
      'route_id', NULL,
      'primary_request', NULL,
      'resumed_requests', '[]'::jsonb,
      'resumed_pending_reviews', 0
    );
  END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.support_inboxes AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.id = p_inbox_id
  ) INTO v_inbox_exists;
  IF NOT v_inbox_exists THEN
    RAISE EXCEPTION 'Unknown support inbox.' USING ERRCODE = '22023';
  END IF;

  BEGIN
    INSERT INTO public.support_inbound_routes (
      tenant_id, scope, match_value, inbox_id, is_active, created_by_profile_id
    )
    VALUES (
      v_ctx.tenant_id, p_scope, v_match_value, p_inbox_id, TRUE, v_actor_profile
    )
    RETURNING id INTO v_route_id;
  EXCEPTION WHEN unique_violation THEN
    UPDATE public.support_inbound_routes AS r
       SET inbox_id = p_inbox_id,
           created_by_profile_id = v_actor_profile,
           updated_at = pg_catalog.now()
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.scope = p_scope
       AND r.match_value = v_match_value
       AND r.is_active IS TRUE
     RETURNING id INTO v_route_id;
  END;

  v_now := pg_catalog.now();

  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, actor_agent_id, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id,
    v_actor_profile,
    v_agent.id,
    'inbound_route_saved',
    'Saved ' || p_scope || ' inbound route ' || v_match_value || '.',
    pg_catalog.jsonb_build_object(
      'savedScope', p_scope,
      'savedValue', v_match_value,
      'savedInboxId', p_inbox_id,
      'domainDefaultConfirmationAccepted', CASE WHEN p_scope = 'domain_default' THEN TRUE ELSE NULL END,
      'inboundEmailId', p_inbound_email_id,
      'routeId', v_route_id
    )
  );

  UPDATE public.support_inbound_routing_reviews AS rev
     SET status = 'resolved',
         resolved_by_profile_id = v_actor_profile,
         resolved_route_id = v_route_id,
         resolved_at = v_now,
         updated_at = v_now
   WHERE rev.tenant_id = v_ctx.tenant_id
     AND rev.inbound_email_id = p_inbound_email_id
     AND rev.status = 'pending';

  v_primary_key := 'inbound-email-route-resume/' || p_inbound_email_id::TEXT || '/route-' || v_route_id::TEXT;
  BEGIN
    INSERT INTO public.workflow_dispatch_requests (
      tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
    )
    VALUES (
      v_ctx.tenant_id,
      'email',
      'email/inbound-email.process.requested',
      'email_inbound_message',
      p_inbound_email_id::TEXT,
      v_primary_key,
      pg_catalog.jsonb_build_object('resumedByRouteId', v_route_id::TEXT)
    )
    RETURNING * INTO v_primary_req;
  EXCEPTION WHEN unique_violation THEN
    SELECT r.*
      INTO v_primary_req
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.idempotency_key = v_primary_key;
  END;

  v_resumed_requests := '[]'::jsonb;
  v_resumed_count := 0;

  FOR v_review IN
    SELECT rev.id AS review_id,
           rev.inbound_email_id
      FROM public.support_inbound_routing_reviews AS rev
      JOIN public.email_inbound_messages AS m
        ON m.tenant_id = rev.tenant_id AND m.id = rev.inbound_email_id
     WHERE rev.tenant_id = v_ctx.tenant_id
       AND rev.status = 'pending'
       AND rev.inbound_email_id <> p_inbound_email_id
       AND EXISTS (
         SELECT 1
           FROM (
             SELECT pg_catalog.lower(private.mail_bare_address(r.raw_addr)) AS clean_addr
               FROM pg_catalog.unnest(
                      COALESCE(m.to_recipients, '{}'::TEXT[])
                      || COALESCE(m.cc_recipients, '{}'::TEXT[])
                      || COALESCE(m.bcc_recipients, '{}'::TEXT[])
                    ) AS r(raw_addr)
           ) AS norm
          WHERE norm.clean_addr IS NOT NULL
            AND (
              (p_scope = 'domain_default' AND pg_catalog.split_part(norm.clean_addr, '@', 2) = v_match_value)
              OR (p_scope <> 'domain_default' AND norm.clean_addr = v_match_value)
            )
       )
     ORDER BY rev.created_at ASC
     LIMIT 50
  LOOP
    UPDATE public.support_inbound_routing_reviews AS rev
       SET status = 'resolved',
           resolved_by_profile_id = v_actor_profile,
           resolved_route_id = v_route_id,
           resolved_at = v_now,
           updated_at = v_now
     WHERE rev.tenant_id = v_ctx.tenant_id
       AND rev.id = v_review.review_id
       AND rev.status = 'pending';

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    v_review_key := 'inbound-email-route-resume/' || v_review.inbound_email_id::TEXT || '/route-' || v_route_id::TEXT;
    BEGIN
      INSERT INTO public.workflow_dispatch_requests (
        tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
      )
      VALUES (
        v_ctx.tenant_id,
        'email',
        'email/inbound-email.process.requested',
        'email_inbound_message',
        v_review.inbound_email_id::TEXT,
        v_review_key,
        pg_catalog.jsonb_build_object('resumedByRouteId', v_route_id::TEXT)
      )
      RETURNING * INTO v_review_req;
    EXCEPTION WHEN unique_violation THEN
      SELECT r.*
        INTO v_review_req
        FROM public.workflow_dispatch_requests AS r
       WHERE r.tenant_id = v_ctx.tenant_id
         AND r.idempotency_key = v_review_key;
    END;

    v_resumed_count := v_resumed_count + 1;
    v_resumed_requests := v_resumed_requests || pg_catalog.jsonb_build_array(pg_catalog.to_jsonb(v_review_req));
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'saved',
    'route_id', v_route_id,
    'primary_request', pg_catalog.to_jsonb(v_primary_req),
    'resumed_requests', v_resumed_requests,
    'resumed_pending_reviews', v_resumed_count
  );
END;
$$;

CREATE FUNCTION public.support_save_inbound_route_and_resume(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_inbox_id TEXT,
  p_scope TEXT,
  p_match_value TEXT,
  p_domain_default_confirmed BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_save_inbound_route_and_resume(
    p_tenant_id,
    p_inbound_email_id,
    p_inbox_id,
    p_scope,
    p_match_value,
    p_domain_default_confirmed
  );
$$;

CREATE FUNCTION tenant_guard.support_update_inbound_route(
  p_tenant_id UUID,
  p_route_id UUID,
  p_inbox_id TEXT DEFAULT NULL,
  p_is_active BOOLEAN DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_actor_profile UUID;
  v_now TIMESTAMPTZ;
  v_patch JSONB;
  v_updated UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage inbound routes.'
      USING ERRCODE = '42501';
  END IF;

  v_now := pg_catalog.now();
  UPDATE public.support_inbound_routes AS r
     SET inbox_id = COALESCE(p_inbox_id, r.inbox_id),
         is_active = COALESCE(p_is_active, r.is_active),
         disabled_at = CASE WHEN p_is_active IS FALSE THEN v_now ELSE r.disabled_at END,
         updated_at = v_now
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.id = p_route_id
   RETURNING r.id INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inbound route not found.' USING ERRCODE = 'P0002';
  END IF;

  v_actor_profile := private.caller_profile_id();
  v_patch := pg_catalog.jsonb_strip_nulls(
    pg_catalog.jsonb_build_object('inbox_id', p_inbox_id, 'is_active', p_is_active)
  );

  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id,
    v_actor_profile,
    CASE WHEN p_is_active IS FALSE THEN 'inbound_route_disabled' ELSE 'inbound_route_updated' END,
    'Inbound route ' || p_route_id::TEXT || ' updated.',
    pg_catalog.jsonb_build_object('routeId', p_route_id, 'patch', v_patch)
  );

  RETURN pg_catalog.jsonb_build_object('updated', TRUE, 'route_id', v_updated);
END;
$$;

CREATE FUNCTION public.support_update_inbound_route(
  p_tenant_id UUID,
  p_route_id UUID,
  p_inbox_id TEXT DEFAULT NULL,
  p_is_active BOOLEAN DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_update_inbound_route(p_tenant_id, p_route_id, p_inbox_id, p_is_active);
$$;

CREATE FUNCTION tenant_guard.support_delete_inbound_route(
  p_tenant_id UUID,
  p_route_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_actor_profile UUID;
  v_deleted UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage inbound routes.'
      USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.support_inbound_routes AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.id = p_route_id
   RETURNING r.id INTO v_deleted;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inbound route not found.' USING ERRCODE = 'P0002';
  END IF;

  v_actor_profile := private.caller_profile_id();
  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id,
    v_actor_profile,
    'inbound_route_deleted',
    'Inbound route ' || p_route_id::TEXT || ' deleted.',
    pg_catalog.jsonb_build_object('routeId', p_route_id)
  );

  RETURN pg_catalog.jsonb_build_object('deleted', TRUE, 'route_id', v_deleted);
END;
$$;

CREATE FUNCTION public.support_delete_inbound_route(
  p_tenant_id UUID,
  p_route_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_delete_inbound_route(p_tenant_id, p_route_id);
$$;

CREATE FUNCTION tenant_guard.support_create_ticket(
  p_tenant_id UUID,
  p_public_id TEXT,
  p_contact_id UUID,
  p_contact_name TEXT,
  p_contact_email TEXT,
  p_priority TEXT,
  p_queue_id TEXT,
  p_subject TEXT,
  p_summary TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_contact_name TEXT;
  v_contact_email TEXT;
  v_contact public.support_contacts%ROWTYPE;
  v_ticket public.support_tickets%ROWTYPE;
  v_actor_profile UUID;
  v_actor_agent_id TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  v_contact_name := p_contact_name;
  v_contact_email := NULLIF(pg_catalog.btrim(COALESCE(p_contact_email, '')), '');

  IF p_contact_id IS NOT NULL THEN
    SELECT c.*
      INTO v_contact
      FROM public.support_contacts AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.id = p_contact_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Choose a contact in this workspace.' USING ERRCODE = '22023';
    END IF;
    v_contact_name := v_contact.name;
    v_contact_email := v_contact.email;
  END IF;

  INSERT INTO public.support_tickets (
    tenant_id, public_id, contact_id, contact_name_snapshot, contact_email_snapshot,
    created_by, queue_id, status, priority, channel, subject, summary, tags, follow_up_at
  )
  VALUES (
    v_ctx.tenant_id,
    p_public_id,
    p_contact_id,
    v_contact_name,
    v_contact_email,
    v_ctx.actor_id,
    p_queue_id,
    'open',
    p_priority,
    'form',
    p_subject,
    p_summary,
    '{}'::TEXT[],
    NULL
  )
  RETURNING * INTO v_ticket;

  v_actor_profile := private.caller_profile_id();
  SELECT a.id
    INTO v_actor_agent_id
    FROM public.support_agents AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.user_id = v_ctx.actor_id
     AND a.is_active IS TRUE
   ORDER BY a.id ASC
   LIMIT 1;

  INSERT INTO public.support_audit_log (
    tenant_id, conversation_id, actor_profile_id, actor_agent_id, verb, body, metadata
  )
  VALUES (
    v_ctx.tenant_id,
    NULL,
    v_actor_profile,
    v_actor_agent_id,
    'ticket_created',
    'Created support ticket ' || v_ticket.public_id || '.',
    pg_catalog.jsonb_build_object(
      'ticketId', v_ticket.id,
      'publicId', v_ticket.public_id,
      'queueId', v_ticket.queue_id,
      'priority', v_ticket.priority
    )
  );

  RETURN pg_catalog.to_jsonb(v_ticket);
END;
$$;

CREATE FUNCTION public.support_create_ticket(
  p_tenant_id UUID,
  p_public_id TEXT,
  p_contact_id UUID,
  p_contact_name TEXT,
  p_contact_email TEXT,
  p_priority TEXT,
  p_queue_id TEXT,
  p_subject TEXT,
  p_summary TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_create_ticket(
    p_tenant_id,
    p_public_id,
    p_contact_id,
    p_contact_name,
    p_contact_email,
    p_priority,
    p_queue_id,
    p_subject,
    p_summary
  );
$$;

-- ============================================================================
-- 7. Six anchored inbound email worker commands (service_role only)
-- ============================================================================

CREATE FUNCTION tenant_guard.inbound_email_release_dispatch(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_dispatch_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  UPDATE public.email_inbound_messages AS m
     SET initial_dispatch_request_id = NULL
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_inbound_email_id
     AND m.initial_dispatch_request_id = p_dispatch_request_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object('released', v_count > 0);
END;
$$;

CREATE FUNCTION public.inbound_email_release_dispatch(
  p_expected_tenant_id UUID,
  p_inbound_email_id UUID,
  p_dispatch_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT m.tenant_id
    INTO v_tenant
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id
     AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.inbound_email_release_dispatch(
    v_tenant,
    p_inbound_email_id,
    p_dispatch_request_id
  );
END;
$$;

CREATE FUNCTION tenant_guard.inbound_email_record_body(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_status TEXT,
  p_attempts INTEGER,
  p_parsed_text TEXT,
  p_parsed_html TEXT,
  p_message_id_header TEXT,
  p_in_reply_to_header TEXT,
  p_references_headers TEXT[],
  p_error TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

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
       AND m.id = p_inbound_email_id;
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
  RETURN pg_catalog.jsonb_build_object('status', p_status, 'updated', v_count > 0);
END;
$$;

CREATE FUNCTION public.inbound_email_record_body(
  p_expected_tenant_id UUID,
  p_inbound_email_id UUID,
  p_status TEXT,
  p_attempts INTEGER,
  p_parsed_text TEXT,
  p_parsed_html TEXT,
  p_message_id_header TEXT,
  p_in_reply_to_header TEXT,
  p_references_headers TEXT[],
  p_error TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT m.tenant_id
    INTO v_tenant
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id
     AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.inbound_email_record_body(
    v_tenant,
    p_inbound_email_id,
    p_status,
    p_attempts,
    p_parsed_text,
    p_parsed_html,
    p_message_id_header,
    p_in_reply_to_header,
    p_references_headers,
    p_error
  );
END;
$$;

CREATE FUNCTION tenant_guard.inbound_email_record_attachments(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_status TEXT,
  p_attempts INTEGER,
  p_count INTEGER,
  p_error TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_status IN ('available', 'none') THEN
    UPDATE public.email_inbound_messages AS m
       SET attachment_count = GREATEST(0, COALESCE(p_count, 0)),
           attachment_retrieval_status = p_status,
           attachment_retrieval_attempts = COALESCE(p_attempts, m.attachment_retrieval_attempts),
           attachments_retrieved_at = pg_catalog.now(),
           attachment_retrieval_error = NULL
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id;
  ELSIF p_status = 'failed' THEN
    UPDATE public.email_inbound_messages AS m
       SET attachment_retrieval_status = 'failed',
           attachment_retrieval_attempts = COALESCE(p_attempts, m.attachment_retrieval_attempts),
           attachment_retrieval_error = p_error
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_inbound_email_id;
  ELSE
    RAISE EXCEPTION 'Invalid attachment retrieval status.' USING ERRCODE = '22023';
  END IF;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN pg_catalog.jsonb_build_object('status', p_status, 'updated', v_count > 0);
END;
$$;

CREATE FUNCTION public.inbound_email_record_attachments(
  p_expected_tenant_id UUID,
  p_inbound_email_id UUID,
  p_status TEXT,
  p_attempts INTEGER,
  p_count INTEGER,
  p_error TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT m.tenant_id
    INTO v_tenant
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id
     AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.inbound_email_record_attachments(
    v_tenant,
    p_inbound_email_id,
    p_status,
    p_attempts,
    p_count,
    p_error
  );
END;
$$;

CREATE FUNCTION tenant_guard.inbound_email_ensure_routing_review(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_reason TEXT,
  p_candidate_inbox_ids TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_created BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_reason IS NULL OR p_reason NOT IN ('no_route', 'ambiguous') THEN
    RAISE EXCEPTION 'Invalid routing review reason.' USING ERRCODE = '22023';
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
  END;

  RETURN pg_catalog.jsonb_build_object('created', v_created);
END;
$$;

CREATE FUNCTION public.inbound_email_ensure_routing_review(
  p_expected_tenant_id UUID,
  p_inbound_email_id UUID,
  p_reason TEXT,
  p_candidate_inbox_ids TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT m.tenant_id
    INTO v_tenant
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id
     AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.inbound_email_ensure_routing_review(
    v_tenant,
    p_inbound_email_id,
    p_reason,
    p_candidate_inbox_ids
  );
END;
$$;

CREATE FUNCTION tenant_guard.inbound_email_link_support_message(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_conversation_id TEXT,
  p_support_message_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  UPDATE public.email_inbound_messages AS m
     SET conversation_id = p_conversation_id,
         support_message_id = p_support_message_id
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_inbound_email_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object('linked', v_count > 0);
END;
$$;

CREATE FUNCTION public.inbound_email_link_support_message(
  p_expected_tenant_id UUID,
  p_inbound_email_id UUID,
  p_conversation_id TEXT,
  p_support_message_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT m.tenant_id
    INTO v_tenant
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id
     AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.inbound_email_link_support_message(
    v_tenant,
    p_inbound_email_id,
    p_conversation_id,
    p_support_message_id
  );
END;
$$;

CREATE FUNCTION tenant_guard.inbound_email_route_to_support_hub(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_inbox_id TEXT,
  p_from_address TEXT,
  p_from_name TEXT,
  p_to_addresses TEXT[],
  p_cc_addresses TEXT[],
  p_bcc_addresses TEXT[],
  p_subject TEXT,
  p_message_id_header TEXT,
  p_in_reply_to_header TEXT,
  p_references_headers TEXT[],
  p_body_text TEXT,
  p_body_html TEXT,
  p_received_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status TEXT;
  v_inbox_exists BOOLEAN;
  v_existing_conv_id TEXT;
  v_existing_msg_id TEXT;
  v_header_candidates TEXT[];
  v_conv public.support_conversations%ROWTYPE;
  v_found BOOLEAN;
  v_created BOOLEAN;
  v_norm_subject TEXT;
  v_received TIMESTAMPTZ;
  v_conv_id TEXT;
  v_msg_id TEXT;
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

  PERFORM 1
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
  v_header_candidates := ARRAY(
    SELECT candidate
      FROM pg_catalog.unnest(
        CASE WHEN p_in_reply_to_header IS NOT NULL AND pg_catalog.btrim(p_in_reply_to_header) <> ''
             THEN ARRAY[p_in_reply_to_header] || COALESCE(p_references_headers, '{}'::TEXT[])
             ELSE COALESCE(p_references_headers, '{}'::TEXT[])
        END
      ) AS candidate
     WHERE candidate IS NOT NULL AND pg_catalog.btrim(candidate) <> ''
  );

  IF pg_catalog.cardinality(v_header_candidates) > 0 THEN
    SELECT c.*
      INTO v_conv
      FROM public.support_messages AS m
      JOIN public.support_conversations AS c
        ON c.tenant_id = m.tenant_id AND c.id = m.conversation_id
     WHERE m.tenant_id = p_tenant_id
       AND (m.email_headers->>'messageId') = ANY (v_header_candidates)
     LIMIT 1;
    v_found := FOUND;
  END IF;

  IF NOT v_found THEN
    v_norm_subject := pg_catalog.lower(
      pg_catalog.btrim(
        pg_catalog.regexp_replace(COALESCE(p_subject, ''), '^\s*(re|fw|fwd):\s*', '', 'i')
      )
    );
    SELECT c.*
      INTO v_conv
      FROM public.support_conversations AS c
     WHERE c.tenant_id = p_tenant_id
       AND pg_catalog.lower(c.external_contact_email) = pg_catalog.lower(p_from_address)
       AND c.status <> 'resolved'
       AND pg_catalog.lower(
             pg_catalog.btrim(
               pg_catalog.regexp_replace(COALESCE(c.subject, ''), '^\s*(re|fw|fwd):\s*', '', 'i')
             )
           ) = v_norm_subject
     ORDER BY c.updated_at DESC
     LIMIT 1;
    v_found := FOUND;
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
      'id', 'donor:' || pg_catalog.lower(p_from_address),
      'role', 'donor',
      'name', COALESCE(p_from_name, p_from_address),
      'email', p_from_address,
      'avatarUrl', NULL
    ),
    pg_catalog.jsonb_build_object(
      'json', NULL,
      'html', COALESCE(p_body_html, '<p>' || COALESCE(p_body_text, '') || '</p>'),
      'text', COALESCE(p_body_text, '')
    ),
    pg_catalog.jsonb_build_object(
      'messageId', p_message_id_header,
      'inReplyTo', p_in_reply_to_header,
      'references', COALESCE(pg_catalog.to_jsonb(p_references_headers), '[]'::jsonb),
      'subject', p_subject,
      'from', p_from_address,
      'to', COALESCE(pg_catalog.to_jsonb(p_to_addresses), '[]'::jsonb),
      'cc', COALESCE(pg_catalog.to_jsonb(p_cc_addresses), '[]'::jsonb),
      'bcc', COALESCE(pg_catalog.to_jsonb(p_bcc_addresses), '[]'::jsonb)
    ),
    NULL,
    p_inbound_email_id,
    v_received
  );

  UPDATE public.support_conversations AS c
     SET message_count = c.message_count + 1,
         unread_count = c.unread_count + 1,
         last_message_at = v_received,
         last_customer_message_at = v_received,
         last_message_direction = 'inbound',
         status = CASE WHEN c.status = 'resolved' THEN 'open' ELSE c.status END,
         resolved_at = CASE WHEN c.status = 'resolved' THEN NULL ELSE c.resolved_at END,
         updated_at = pg_catalog.now()
   WHERE c.tenant_id = p_tenant_id
     AND c.id = v_conv.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'routed',
    'conversation_id', v_conv.id,
    'message_id', v_msg_id,
    'created', v_created
  );
END;
$$;

CREATE FUNCTION public.inbound_email_route_to_support_hub(
  p_expected_tenant_id UUID,
  p_inbound_email_id UUID,
  p_inbox_id TEXT,
  p_from_address TEXT,
  p_from_name TEXT,
  p_to_addresses TEXT[],
  p_cc_addresses TEXT[],
  p_bcc_addresses TEXT[],
  p_subject TEXT,
  p_message_id_header TEXT,
  p_in_reply_to_header TEXT,
  p_references_headers TEXT[],
  p_body_text TEXT,
  p_body_html TEXT,
  p_received_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT m.tenant_id
    INTO v_tenant
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id
     AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.inbound_email_route_to_support_hub(
    v_tenant,
    p_inbound_email_id,
    p_inbox_id,
    p_from_address,
    p_from_name,
    p_to_addresses,
    p_cc_addresses,
    p_bcc_addresses,
    p_subject,
    p_message_id_header,
    p_in_reply_to_header,
    p_references_headers,
    p_body_text,
    p_body_html,
    p_received_at
  );
END;
$$;

-- ============================================================================
-- 8. Function ownership and exact EXECUTE grants
-- ============================================================================

REVOKE ALL ON FUNCTION
  tenant_guard.support_send_reply(UUID, TEXT, TEXT, JSONB, TEXT, TEXT, JSONB),
  public.support_send_reply(UUID, TEXT, TEXT, JSONB, TEXT, TEXT, JSONB),
  tenant_guard.support_add_private_note(UUID, TEXT, TEXT, TEXT),
  public.support_add_private_note(UUID, TEXT, TEXT, TEXT),
  tenant_guard.support_run_macro(UUID, TEXT, TEXT),
  public.support_run_macro(UUID, TEXT, TEXT),
  tenant_guard.support_move_conversation(UUID, TEXT, TEXT, TEXT, BOOLEAN),
  public.support_move_conversation(UUID, TEXT, TEXT, TEXT, BOOLEAN),
  tenant_guard.support_bulk_move_conversations(UUID, TEXT[], TEXT, TEXT, BOOLEAN),
  public.support_bulk_move_conversations(UUID, TEXT[], TEXT, TEXT, BOOLEAN),
  tenant_guard.support_retry_bulk_move(UUID, UUID, BOOLEAN),
  public.support_retry_bulk_move(UUID, UUID, BOOLEAN),
  tenant_guard.support_request_inbound_retry(UUID, UUID, TEXT),
  public.support_request_inbound_retry(UUID, UUID, TEXT),
  tenant_guard.support_finish_inbound_dispatch(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT),
  public.support_finish_inbound_dispatch(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT),
  tenant_guard.support_save_inbound_route_and_resume(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN),
  public.support_save_inbound_route_and_resume(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN),
  tenant_guard.support_update_inbound_route(UUID, UUID, TEXT, BOOLEAN),
  public.support_update_inbound_route(UUID, UUID, TEXT, BOOLEAN),
  tenant_guard.support_delete_inbound_route(UUID, UUID),
  public.support_delete_inbound_route(UUID, UUID),
  tenant_guard.support_create_ticket(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT),
  public.support_create_ticket(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT EXECUTE ON FUNCTION
  tenant_guard.support_send_reply(UUID, TEXT, TEXT, JSONB, TEXT, TEXT, JSONB),
  public.support_send_reply(UUID, TEXT, TEXT, JSONB, TEXT, TEXT, JSONB),
  tenant_guard.support_add_private_note(UUID, TEXT, TEXT, TEXT),
  public.support_add_private_note(UUID, TEXT, TEXT, TEXT),
  tenant_guard.support_run_macro(UUID, TEXT, TEXT),
  public.support_run_macro(UUID, TEXT, TEXT),
  tenant_guard.support_move_conversation(UUID, TEXT, TEXT, TEXT, BOOLEAN),
  public.support_move_conversation(UUID, TEXT, TEXT, TEXT, BOOLEAN),
  tenant_guard.support_bulk_move_conversations(UUID, TEXT[], TEXT, TEXT, BOOLEAN),
  public.support_bulk_move_conversations(UUID, TEXT[], TEXT, TEXT, BOOLEAN),
  tenant_guard.support_retry_bulk_move(UUID, UUID, BOOLEAN),
  public.support_retry_bulk_move(UUID, UUID, BOOLEAN),
  tenant_guard.support_request_inbound_retry(UUID, UUID, TEXT),
  public.support_request_inbound_retry(UUID, UUID, TEXT),
  tenant_guard.support_finish_inbound_dispatch(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT),
  public.support_finish_inbound_dispatch(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT),
  tenant_guard.support_save_inbound_route_and_resume(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN),
  public.support_save_inbound_route_and_resume(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN),
  tenant_guard.support_update_inbound_route(UUID, UUID, TEXT, BOOLEAN),
  public.support_update_inbound_route(UUID, UUID, TEXT, BOOLEAN),
  tenant_guard.support_delete_inbound_route(UUID, UUID),
  public.support_delete_inbound_route(UUID, UUID),
  tenant_guard.support_create_ticket(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT),
  public.support_create_ticket(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT)
  TO authenticated;

REVOKE ALL ON FUNCTION
  tenant_guard.inbound_email_release_dispatch(UUID, UUID, UUID),
  public.inbound_email_release_dispatch(UUID, UUID, UUID),
  tenant_guard.inbound_email_record_body(UUID, UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT),
  public.inbound_email_record_body(UUID, UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT),
  tenant_guard.inbound_email_record_attachments(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT),
  public.inbound_email_record_attachments(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT),
  tenant_guard.inbound_email_ensure_routing_review(UUID, UUID, TEXT, TEXT[]),
  public.inbound_email_ensure_routing_review(UUID, UUID, TEXT, TEXT[]),
  tenant_guard.inbound_email_link_support_message(UUID, UUID, TEXT, TEXT),
  public.inbound_email_link_support_message(UUID, UUID, TEXT, TEXT),
  tenant_guard.inbound_email_route_to_support_hub(UUID, UUID, TEXT, TEXT, TEXT, TEXT[], TEXT[], TEXT[], TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, TIMESTAMPTZ),
  public.inbound_email_route_to_support_hub(UUID, UUID, TEXT, TEXT, TEXT, TEXT[], TEXT[], TEXT[], TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT EXECUTE ON FUNCTION
  tenant_guard.inbound_email_release_dispatch(UUID, UUID, UUID),
  public.inbound_email_release_dispatch(UUID, UUID, UUID),
  tenant_guard.inbound_email_record_body(UUID, UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT),
  public.inbound_email_record_body(UUID, UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT),
  tenant_guard.inbound_email_record_attachments(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT),
  public.inbound_email_record_attachments(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT),
  tenant_guard.inbound_email_ensure_routing_review(UUID, UUID, TEXT, TEXT[]),
  public.inbound_email_ensure_routing_review(UUID, UUID, TEXT, TEXT[]),
  tenant_guard.inbound_email_link_support_message(UUID, UUID, TEXT, TEXT),
  public.inbound_email_link_support_message(UUID, UUID, TEXT, TEXT),
  tenant_guard.inbound_email_route_to_support_hub(UUID, UUID, TEXT, TEXT, TEXT, TEXT[], TEXT[], TEXT[], TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, TIMESTAMPTZ),
  public.inbound_email_route_to_support_hub(UUID, UUID, TEXT, TEXT, TEXT, TEXT[], TEXT[], TEXT[], TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, TIMESTAMPTZ)
  TO service_role;

ALTER FUNCTION tenant_guard.support_send_reply(UUID, TEXT, TEXT, JSONB, TEXT, TEXT, JSONB) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_add_private_note(UUID, TEXT, TEXT, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_run_macro(UUID, TEXT, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_move_conversation(UUID, TEXT, TEXT, TEXT, BOOLEAN) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_bulk_move_conversations(UUID, TEXT[], TEXT, TEXT, BOOLEAN) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_retry_bulk_move(UUID, UUID, BOOLEAN) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_request_inbound_retry(UUID, UUID, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_finish_inbound_dispatch(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_save_inbound_route_and_resume(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_update_inbound_route(UUID, UUID, TEXT, BOOLEAN) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_delete_inbound_route(UUID, UUID) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_create_ticket(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) OWNER TO tenant_guard;

ALTER FUNCTION tenant_guard.inbound_email_release_dispatch(UUID, UUID, UUID) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.inbound_email_record_body(UUID, UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.inbound_email_record_attachments(UUID, UUID, TEXT, INTEGER, INTEGER, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.inbound_email_ensure_routing_review(UUID, UUID, TEXT, TEXT[]) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.inbound_email_link_support_message(UUID, UUID, TEXT, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.inbound_email_route_to_support_hub(UUID, UUID, TEXT, TEXT, TEXT, TEXT[], TEXT[], TEXT[], TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, TIMESTAMPTZ) OWNER TO tenant_guard;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
