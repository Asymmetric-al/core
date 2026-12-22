-- AL-553. Communication history: one tenant-scoped header for each meaningful
-- message, and the records it is about. The delivery facts stay in
-- email_send_logs and the support text stays in support_messages; a header
-- points at them. No address, subject or body is stored here.
--
-- Expand only. Two new tables that nothing writes yet, so no request role gets
-- a right. The first writer brings its own grant, and the reads bring theirs.
-- scope_kind admits only an organization until a platform registry exists.
--
-- A staff member is kept as the login, not as the membership: erasing a person
-- and closing an account delete memberships and keep the login (ADR-0239). An
-- insert checks that a recipient login is a live member of the organization.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on tenants, parties,
-- auth.users, support_conversations, support_messages, email_send_logs and
-- sites until COMMIT, without a scan or rewrite, because both referencing
-- tables are new and empty. The field policy insert takes ROW EXCLUSIVE. Wait
-- at most five seconds for each lock.
--
-- Partitioning by month on occurred_at stays possible later. It is not needed
-- at the present volume.
--
-- Read-only check:
-- Check begins
-- SELECT (SELECT count(*) = 2 FROM pg_catalog.pg_class
--          WHERE oid IN (to_regclass('public.communication_events'),
--                        to_regclass('public.communication_event_relations'))
--            AND relrowsecurity AND relforcerowsecurity)
--   AND NOT has_table_privilege('authenticated', 'public.communication_events', 'SELECT')
--   AND NOT has_table_privilege('service_role', 'public.communication_events', 'INSERT');
-- Check ends
-- Expected: true.
--
-- Down: rollback_20270268110000_al553_communication_history_tables.sql, only
-- while both tables are empty. After the first row, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.communication_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  scope_kind text NOT NULL DEFAULT 'tenant' CHECK (scope_kind = 'tenant'),
  scope_owner_id uuid NOT NULL GENERATED ALWAYS AS (tenant_id) STORED,
  recipient_kind text NOT NULL
    CHECK (recipient_kind IN ('party', 'login', 'support_conversation')),
  recipient_party_id uuid,
  recipient_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  recipient_conversation_id text,
  direction text NOT NULL CHECK (direction IN ('outbound', 'inbound', 'internal')),
  channel text NOT NULL
    CHECK (channel IN ('email', 'support', 'sms', 'push', 'whatsapp', 'mail', 'in_product')),
  kind text NOT NULL
    CHECK (kind IN (
      'receipt', 'updated_receipt', 'correction_notice', 'account_access', 'support_message',
      'statement', 'crm_alert', 'acknowledgment', 'notification', 'receipt_void', 'statement_supersede'
    )),
  reason text
    CHECK (reason IN (
      'receipt', 'updated_receipt', 'correction_notice', 'approval_notice', 'operator_notification',
      'auth_recovery', 'auth_registration', 'auth_invitation', 'auth_address_change_current',
      'auth_address_change_new', 'auth_address_changed', 'auth_account_claim'
    )),
  status text NOT NULL,
  occurred_at timestamptz NOT NULL,
  email_send_log_id uuid,
  support_message_id text,
  consent_snapshot jsonb,
  visibility text NOT NULL DEFAULT 'staff_only'
    CHECK (visibility IN ('staff_only', 'donor_visible', 'missionary_visible', 'credited_party_visible')),
  retention_class text NOT NULL CHECK (retention_class IN ('official', 'operational', 'ephemeral')),
  actor_kind text NOT NULL CHECK (actor_kind IN ('staff', 'system', 'recipient')),
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  site_id uuid,
  rendered_locale text CHECK (rendered_locale ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$'),
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (scope_kind, scope_owner_id, id),
  CONSTRAINT communication_events_idempotency_key UNIQUE (scope_kind, scope_owner_id, idempotency_key),
  CONSTRAINT communication_events_one_recipient_check CHECK (
    num_nonnulls(recipient_party_id, recipient_user_id, recipient_conversation_id) = 1
    AND (recipient_kind = 'party') = (recipient_party_id IS NOT NULL)
    AND (recipient_kind = 'login') = (recipient_user_id IS NOT NULL)
    AND (recipient_kind = 'support_conversation') = (recipient_conversation_id IS NOT NULL)
  ),
  CONSTRAINT communication_events_one_source_check
    CHECK (num_nonnulls(email_send_log_id, support_message_id) <= 1),
  CONSTRAINT communication_events_in_product_check
    CHECK (channel <> 'in_product' OR email_send_log_id IS NULL),
  CONSTRAINT communication_events_status_check CHECK (
    CASE
      WHEN channel = 'in_product' THEN status = 'available'
      WHEN direction <> 'outbound' THEN status = 'recorded'
      WHEN channel = 'mail' THEN status IN ('queued', 'printed', 'mailed', 'returned', 'suppressed')
      ELSE status IN (
        'queued', 'sent', 'delayed', 'delivered', 'bounced', 'failed', 'not_sent', 'unknown', 'suppressed'
      )
    END
  ),
  CONSTRAINT communication_events_retention_check CHECK (
    CASE
      WHEN kind IN ('receipt', 'updated_receipt', 'statement', 'receipt_void', 'statement_supersede')
        THEN retention_class = 'official'
      WHEN kind IN ('acknowledgment', 'notification') THEN retention_class = 'operational'
      ELSE true
    END
  ),
  CONSTRAINT communication_events_actor_check CHECK (
    (actor_kind = 'staff') = (actor_user_id IS NOT NULL)
    AND (actor_kind = 'recipient') = (direction = 'inbound')
  ),
  CONSTRAINT communication_events_consent_check CHECK (
    consent_snapshot IS NULL
    OR (
      jsonb_typeof(consent_snapshot) = 'object'
      AND coalesce(jsonb_typeof(consent_snapshot -> 'snapshot_version'), '') = 'number'
      AND coalesce(consent_snapshot ->> 'snapshot_version', '') ~ '^[1-9][0-9]{0,8}$'
      AND NOT jsonb_path_exists(consent_snapshot,
        'strict $.** ? (@.type() == "string" && !(@ like_regex "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$"))')
      AND NOT jsonb_path_exists(consent_snapshot,
        'strict $.** ? (@.type() == "object").keyvalue() ? (!(@.key like_regex "^[a-z][a-z0-9_]{0,63}$"))')
    )
  ),
  CONSTRAINT communication_events_key_check
    CHECK (idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9_./:-]{0,255}$'),
  FOREIGN KEY (tenant_id, recipient_party_id) REFERENCES public.parties(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recipient_conversation_id)
    REFERENCES public.support_conversations(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, email_send_log_id) REFERENCES public.email_send_logs(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, support_message_id) REFERENCES public.support_messages(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, site_id) REFERENCES public.sites(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX communication_events_party_timeline_idx
  ON public.communication_events (tenant_id, recipient_party_id, occurred_at DESC, id DESC)
  WHERE recipient_party_id IS NOT NULL;
CREATE INDEX communication_events_login_timeline_idx
  ON public.communication_events (tenant_id, recipient_user_id, occurred_at DESC, id DESC)
  WHERE recipient_user_id IS NOT NULL;
CREATE INDEX communication_events_conversation_timeline_idx
  ON public.communication_events (tenant_id, recipient_conversation_id, occurred_at DESC, id DESC)
  WHERE recipient_conversation_id IS NOT NULL;
CREATE INDEX communication_events_email_send_log_idx
  ON public.communication_events (tenant_id, email_send_log_id)
  WHERE email_send_log_id IS NOT NULL;
CREATE INDEX communication_events_support_message_idx
  ON public.communication_events (tenant_id, support_message_id)
  WHERE support_message_id IS NOT NULL;

CREATE TABLE public.communication_event_relations (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  event_id uuid NOT NULL,
  related_type text NOT NULL
    CHECK (related_type IN (
      'gift', 'campaign', 'receipt', 'statement', 'fund', 'import', 'report', 'event', 'public_page',
      'contribution_credit', 'contribution_tribute', 'tribute', 'matching_gift_expectancy',
      'party', 'person', 'household', 'org_contact',
      'recurring_group', 'recurring_cohort', 'recurring_line', 'recurring_occurrence', 'recurring_attempt',
      'fixed_total_pledge', 'fixed_pledge_expectation', 'fixed_pledge_expectation_line',
      'provider_control_incident'
    )),
  related_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, related_type, related_id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES public.communication_events(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX communication_event_relations_record_idx
  ON public.communication_event_relations (tenant_id, related_type, related_id);

CREATE TRIGGER communication_events_fixed_facts
  BEFORE UPDATE OF id, tenant_id, scope_kind, recipient_kind, recipient_party_id, recipient_user_id,
    recipient_conversation_id, direction, channel, kind, reason, email_send_log_id, support_message_id,
    actor_kind, actor_user_id, site_id, rendered_locale, correlation_id, idempotency_key, created_at
  ON public.communication_events
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.communication_events ENABLE ALWAYS TRIGGER communication_events_fixed_facts;

CREATE TRIGGER communication_events_dispatched_facts
  BEFORE UPDATE OF consent_snapshot, occurred_at ON public.communication_events
  FOR EACH ROW WHEN (OLD.status <> 'queued' OR OLD.channel = 'mail')
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.communication_events ENABLE ALWAYS TRIGGER communication_events_dispatched_facts;

CREATE TRIGGER communication_events_no_requeue
  BEFORE UPDATE OF status ON public.communication_events
  FOR EACH ROW WHEN (OLD.status <> 'queued' AND NEW.status = 'queued')
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.communication_events ENABLE ALWAYS TRIGGER communication_events_no_requeue;

CREATE FUNCTION private.require_communication_recipient_member()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM authz.memberships AS m
     WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.recipient_user_id AND m.is_active
  ) THEN
    RAISE EXCEPTION 'communication_recipient_not_member' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.require_communication_recipient_member()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER communication_events_recipient_member
  BEFORE INSERT ON public.communication_events
  FOR EACH ROW WHEN (NEW.recipient_user_id IS NOT NULL)
  EXECUTE FUNCTION private.require_communication_recipient_member();

CREATE TRIGGER communication_event_relations_fixed_facts
  BEFORE UPDATE ON public.communication_event_relations
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.communication_event_relations
  ENABLE ALWAYS TRIGGER communication_event_relations_fixed_facts;

CREATE TRIGGER import_person_touch_recipient_party_id
  AFTER INSERT OR DELETE OR UPDATE OF recipient_party_id ON public.communication_events
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'recipient_party_id', 'latch');
CREATE TRIGGER import_person_touch_related_id
  AFTER INSERT ON public.communication_event_relations
  FOR EACH ROW WHEN (NEW.related_type = 'party')
  EXECUTE FUNCTION private.import_person_touch('party', 'related_id', 'latch');

ALTER TABLE public.communication_events ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE public.communication_event_relations ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_events, public.communication_event_relations
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.communication_events FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation ON public.communication_event_relations FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

INSERT INTO public.field_policies (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT record_type, field_key, surface, false, false, false, category::public.field_sensitivity_category
FROM (VALUES
  ('communication_events', 'internal', 'id tenant_id scope_kind scope_owner_id recipient_kind recipient_party_id recipient_user_id recipient_conversation_id direction channel kind email_send_log_id support_message_id consent_snapshot visibility retention_class actor_kind actor_user_id rendered_locale correlation_id idempotency_key created_at updated_at'),
  ('communication_events', 'care', 'reason status occurred_at'),
  ('communication_events', 'public', 'site_id'),
  ('communication_event_relations', 'internal', 'tenant_id event_id related_type related_id created_at')
) AS policy(record_type, category, field_keys)
CROSS JOIN LATERAL unnest(string_to_array(field_keys, ' ')) AS field(field_key)
CROSS JOIN (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export')) AS surfaces(surface);

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
