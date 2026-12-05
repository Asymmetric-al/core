-- WP8b pull request 3, P3b-2b (AL-2681): a signed provider event attaches to
-- the record that carries its message, in that record's organization, or is
-- held. No event row and no hold keeps an address, a link or the payload.
--
-- 1. private.mail_event_holds: one row per signed event that attached to
--    nothing. It holds the provider's event id (unique), the message id,
--    the event type, the cause (no_record, no_message,
--    inbound_no_organization or inbound_many_organizations), when the event
--    happened and when it came. It has no organization, no address, no
--    link and no payload. Row security is on and forced, with no policy;
--    every privilege is revoked from PUBLIC, anon, authenticated and
--    service_role. Only the two functions below, run as their owner, write
--    it; an operator reads it as the owner.
-- 2. public.email_events.recipient_email may be NULL, and a row trigger,
--    private.email_events_keep_no_address(), runs before every insert and
--    update of public.email_events, as its owner:
--    - an insert is dropped (nothing stored, no error) unless a record of
--      public.email_send_logs carries its message in its organization;
--    - the address, the clicked link, the user agent, the network address
--      and the payload are always emptied (raw_event becomes {});
--    - for a sign-in record (a purpose that starts with auth_), or a row no
--      record carries, the bounce type and text are emptied too, so the row
--      keeps its organization, the provider's event id, the message id, the
--      event type and its time;
--    - for any other record the bounce type stays, and the bounce text
--      stays with every address and every link replaced
--      (private.mail_text_without_address, the gateway's own rule).
-- 3. public.mail_delivery_apply_event(event) is replaced and runs as its
--    owner. It holds an inbound event (the caller names the cause), an
--    event with no message id, and an event whose message no record
--    carries; the same provider event id is held once. Otherwise it locks
--    the one record that carries the message, of any purpose, and writes
--    in that record's organization: the event row (as above, so with no
--    address), the record's status by the gateway's rule (sent never goes
--    back; bounced and complained never change), the gift into sent, and a
--    suppression of the event's one recipient when the record and the
--    event each name exactly one recipient. A hold of the same event id is
--    deleted. The bounce text is stored on the record without an address
--    or a link. The organization never comes from the event.
-- 4. public.mail_delivery_sweep(limit, purpose, source kind) is replaced and
--    runs as its owner: as before, and it also deletes holds received more
--    than 90 days ago, 500 a run, oldest first, and answers how many.
--
-- Under the build before this pull request, for the minutes before the new
-- build is promoted and after a rollback of the build alone: its webhook
-- calls the replaced function first, with the same argument. An event whose
-- message a record carries is attached as above and answered 200, and the
-- older webhook stops there. An event no record carries is held; the older
-- webhook then answers a marked event 503, as before, and takes an
-- unmarked one down its old path: its event insert is dropped by the
-- trigger, and its suppression write is refused once 20261218010100 has
-- run (before that, for the moments between the two files, it is written
-- under the organization the payload names, as it is today). Its legacy
-- status write matches no row, since no record carries the message. The
-- older mail schedule reads the sweep's expired and rows, unchanged.
--
-- Locks: CREATE TABLE and CREATE INDEX on the new table; ALTER TABLE ...
-- DROP NOT NULL and CREATE TRIGGER each take a lock on public.email_events
-- (ACCESS EXCLUSIVE, then SHARE ROW EXCLUSIVE) for a catalog change, with no
-- scan of its rows; the two replaced functions take no table lock.
-- lock_timeout = '5s' stops the run rather than let it queue behind live
-- traffic.
--
-- Recovery. This file has committed when this read-only check is true
-- (false, never an error, before it has):
--   SELECT pg_catalog.to_regclass('private.mail_event_holds') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261218010000.
--
-- Down, an operator's last resort, only after the build that sends every
-- event to the function is rolled back, and after 20261218010100 is undone
-- as its own header says. Event rows emptied by the trigger stay empty, by
-- design, and recipient_email stays nullable, since such rows exist. The
-- full Down:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP TRIGGER email_events_keep_no_address ON public.email_events;
--   DROP FUNCTION private.email_events_keep_no_address();
-- then CREATE OR REPLACE public.mail_delivery_apply_event(jsonb) and
-- public.mail_delivery_sweep(integer, text, text) with their bodies from
-- 20261211010000_wp8b_3_p3_mail_gateway.sql, unchanged and SECURITY
-- INVOKER, each followed by its REVOKE and GRANT lines from that file; then
--   DROP FUNCTION private.mail_text_without_address(text);
--   DROP TABLE private.mail_event_holds;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- The held events are lost with the table; read them first as the owner:
--   SELECT * FROM private.mail_event_holds ORDER BY received_at;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.mail_event_holds (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  provider_event_id TEXT NOT NULL,
  message_id TEXT,
  event_type TEXT NOT NULL,
  cause TEXT NOT NULL
    CONSTRAINT mail_event_holds_cause_check CHECK (cause IN (
      'no_record', 'no_message', 'inbound_no_organization',
      'inbound_many_organizations', 'inbound_domain_unproved',
      'inbound_other_organization'
    )),
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT mail_event_holds_pkey PRIMARY KEY (id),
  CONSTRAINT mail_event_holds_provider_event_id_key UNIQUE (provider_event_id)
);

CREATE INDEX mail_event_holds_received_at_idx
  ON private.mail_event_holds (received_at);

ALTER TABLE public.tenant_email_settings
  ADD COLUMN inbound_domain_proven TEXT,
  ADD COLUMN inbound_domain_proven_at TIMESTAMPTZ;

ALTER TABLE private.mail_event_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.mail_event_holds FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.mail_event_holds FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.mail_reason_tokens(p_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.string_agg(k.token, ' ' ORDER BY k.first)
    FROM (
      SELECT w.token, pg_catalog.min(w.n) AS first
        FROM (
          SELECT pg_catalog.btrim(p.part, '.') AS token, p.n
            FROM pg_catalog.regexp_split_to_table(
                   COALESCE(p_text, ''), '[^0-9A-Za-z.]+'
                 ) WITH ORDINALITY AS p(part, n)
        ) AS w
       WHERE w.token IN (
               'Permanent', 'Transient', 'Temporary', 'Undetermined',
               'General', 'NoEmail', 'Suppressed', 'OnAccountSuppressionList',
               'MailboxFull', 'MessageTooLarge', 'ContentRejected',
               'AttachmentRejected', 'MessageRejected'
             )
          OR w.token ~ '^[245][0-9]{2}$'
          OR w.token ~ '^[245]\.[0-9]{1,3}\.[0-9]{1,3}$'
       GROUP BY w.token
    ) AS k;
$$;

ALTER FUNCTION private.mail_reason_tokens(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.mail_reason_tokens(TEXT) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.email_events_keep_no_address()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_purpose TEXT;
  v_carried BOOLEAN;
BEGIN
  SELECT l.purpose INTO v_purpose
    FROM public.email_send_logs AS l
   WHERE l.resend_message_id = NEW.resend_message_id
     AND l.tenant_id = NEW.tenant_id;
  v_carried := FOUND;
  IF NOT v_carried AND TG_OP = 'INSERT' THEN
    RETURN NULL;
  END IF;

  NEW.recipient_email := NULL;
  NEW.click_url := NULL;
  NEW.user_agent := NULL;
  NEW.ip_address := NULL;
  NEW.raw_event := '{}'::JSONB;
  NEW.campaign_id := NULL;
  IF NOT v_carried OR pg_catalog.starts_with(COALESCE(v_purpose, ''), 'auth_') THEN
    NEW.bounce_type := NULL;
    NEW.bounce_reason := NULL;
  ELSE
    IF NEW.bounce_type NOT IN ('Permanent', 'Transient', 'Temporary', 'Undetermined') THEN
      NEW.bounce_type := NULL;
    END IF;
    NEW.bounce_reason := private.mail_reason_tokens(NEW.bounce_reason);
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.email_events_keep_no_address() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.email_events_keep_no_address() FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.email_events ALTER COLUMN recipient_email DROP NOT NULL;

CREATE TRIGGER email_events_keep_no_address
  BEFORE INSERT OR UPDATE ON public.email_events
  FOR EACH ROW EXECUTE FUNCTION private.email_events_keep_no_address();

CREATE FUNCTION private.mail_bare_address(p_value TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN c.candidate = '' THEN NULL
    WHEN c.candidate ~ '[][[:space:]\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF[:cntrl:]\u0080-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F\u3002<>()\\,;:"[]' THEN NULL
    WHEN c.candidate IS NOT NFKC NORMALIZED THEN NULL
    WHEN c.candidate !~ '^[^@]+@[a-z0-9-]+(\.[a-z0-9-]+)+$' THEN NULL
    ELSE c.candidate
  END
  FROM (
    SELECT pg_catalog.lower(pg_catalog.regexp_replace(
      COALESCE(
        pg_catalog.substring(t.trimmed, '<([^<>]*)>$'),
        t.trimmed
      ),
      '^[[:space:]\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[[:space:]\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+$', '', 'g'
    )) AS candidate
    FROM (
      SELECT pg_catalog.regexp_replace(
        p_value, '^[[:space:]\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[[:space:]\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+$', '', 'g'
      ) AS trimmed
    ) AS t
  ) AS c;
$$;

ALTER FUNCTION private.mail_bare_address(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.mail_bare_address(TEXT) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.email_suppressions_normal_form()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.email IS DISTINCT FROM OLD.email THEN
    NEW.email := public.normalize_email(private.mail_bare_address(NEW.email));
    IF NEW.email IS NULL THEN
      RAISE EXCEPTION 'mail_suppression_address_invalid'
        USING ERRCODE = '22023';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.reason IS DISTINCT FROM OLD.reason THEN
    NEW.reason := private.mail_reason_tokens(NEW.reason);
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.email_suppressions_normal_form() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.email_suppressions_normal_form() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER email_suppressions_normal_form
  BEFORE INSERT OR UPDATE OF email, reason ON public.email_suppressions
  FOR EACH ROW EXECUTE FUNCTION private.email_suppressions_normal_form();

CREATE OR REPLACE FUNCTION public.mail_delivery_apply_event(
  p_event JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_message TEXT := NULLIF(p_event->>'message_id', '');
  v_type TEXT := NULLIF(p_event->>'type', '');
  v_event TEXT := NULLIF(p_event->>'event_id', '');
  v_legacy TEXT := COALESCE(NULLIF(p_event->>'legacy_event_id', ''), NULLIF(p_event->>'event_id', ''));
  v_cause TEXT;
  v_occurred TIMESTAMPTZ := COALESCE(
    NULLIF(p_event->>'occurred_at', '')::TIMESTAMPTZ,
    pg_catalog.clock_timestamp()
  );
  v_reason TEXT := private.mail_reason_tokens(pg_catalog.concat_ws(' ',
    p_event->>'bounce_type', p_event->>'bounce_sub_type', p_event->>'reason'
  ));
  v_recipients TEXT[];
  v_row public.email_send_logs%ROWTYPE;
  v_sign_in BOOLEAN;
  v_target TEXT;
  v_suppression_type TEXT;
  v_suppression TEXT;
  v_suppressed_address TEXT;
  v_inserted UUID;
  v_duplicate BOOLEAN;
  v_held UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF v_type IS NULL OR v_event IS NULL THEN
    RAISE EXCEPTION 'mail_event_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF v_type = 'email.received' AND v_message IS NULL THEN
    v_cause := 'no_message';
  ELSIF v_type = 'email.received' THEN
    v_cause := NULLIF(p_event->>'hold_cause', '');
    IF v_cause IS NULL
       OR v_cause NOT IN (
         'inbound_no_organization', 'inbound_many_organizations',
         'inbound_domain_unproved'
       ) THEN
      RAISE EXCEPTION 'mail_event_invalid'
        USING ERRCODE = '22023';
    END IF;
  ELSIF v_message IS NULL THEN
    v_cause := 'no_message';
  ELSE
    SELECT l.* INTO v_row
      FROM public.email_send_logs AS l
     WHERE l.resend_message_id = v_message
       FOR UPDATE;
    IF NOT FOUND THEN
      v_cause := 'no_record';
    END IF;
  END IF;

  IF v_cause IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM private.mail_event_holds AS h
       WHERE h.provider_event_id = v_legacy
    ) THEN
      INSERT INTO private.mail_event_holds (
        provider_event_id, message_id, event_type, cause, occurred_at
      )
      VALUES (v_event, v_message, v_type, v_cause, v_occurred)
      ON CONFLICT (provider_event_id) DO NOTHING
      RETURNING id INTO v_held;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'attached', false, 'held', true, 'duplicate', v_held IS NULL,
      'cause', v_cause
    );
  END IF;

  DELETE FROM private.mail_event_holds AS h
   WHERE h.provider_event_id IN (v_event, v_legacy);

  v_sign_in := pg_catalog.starts_with(COALESCE(v_row.purpose, ''), 'auth_');

  SELECT pg_catalog.array_agg(r.value)
    INTO v_recipients
    FROM pg_catalog.jsonb_array_elements_text(
      COALESCE(p_event->'recipients', '[]'::JSONB)
    ) AS r(value);
  v_recipients := COALESCE(v_recipients, ARRAY[]::TEXT[]);

  v_duplicate := EXISTS (
    SELECT 1 FROM public.email_events AS e
     WHERE e.tenant_id = v_row.tenant_id
       AND e.resend_event_id IN (v_event, v_legacy)
  );

  IF NOT v_duplicate THEN
    INSERT INTO public.email_events (
      tenant_id, resend_event_id, resend_message_id, event_type,
      recipient_email, occurred_at, bounce_type, bounce_reason, click_url,
      user_agent, ip_address, raw_event
    )
    VALUES (
      v_row.tenant_id,
      v_event,
      v_message,
      v_type,
      NULL,
      v_occurred,
      CASE WHEN v_sign_in THEN NULL ELSE NULLIF(p_event->>'bounce_type', '') END,
      CASE WHEN v_sign_in THEN NULL ELSE v_reason END,
      NULL,
      NULL,
      NULL,
      '{}'::JSONB
    )
    ON CONFLICT (tenant_id, resend_event_id) WHERE resend_event_id IS NOT NULL
    DO NOTHING
    RETURNING id INTO v_inserted;
    v_duplicate := v_inserted IS NULL;
  END IF;

  v_target := CASE v_type
    WHEN 'email.sent' THEN 'sent'
    WHEN 'email.delivered' THEN 'sent'
    WHEN 'email.delivery_delayed' THEN 'sent'
    WHEN 'email.opened' THEN 'sent'
    WHEN 'email.clicked' THEN 'sent'
    WHEN 'email.bounced' THEN 'bounced'
    WHEN 'email.suppressed' THEN 'bounced'
    WHEN 'email.complained' THEN 'complained'
  END;

  IF v_target = 'sent' AND v_row.status IN ('pending', 'submitting', 'unknown', 'failed') THEN
    UPDATE public.email_send_logs AS l
       SET status = 'sent',
           sent_at = COALESCE(l.sent_at, v_occurred),
           error_code = NULL,
           error_message = NULL
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
    IF v_row.staged_gift_id IS NOT NULL THEN
      UPDATE public.staged_gifts AS g
         SET receipt_status = 'sent',
             receipt_send_log_id = v_row.id,
             last_error_code = NULL,
             last_error_message = NULL,
             updated_at = v_now
       WHERE g.tenant_id = v_row.tenant_id
         AND g.id = v_row.staged_gift_id
         AND g.receipt_status IS DISTINCT FROM 'sent';
    END IF;
  ELSIF v_target IN ('bounced', 'complained')
        AND v_row.status NOT IN ('bounced', 'complained') THEN
    UPDATE public.email_send_logs AS l
       SET status = v_target,
           error_code = v_type,
           error_message = v_reason
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
  END IF;

  v_suppression_type := CASE v_type
    WHEN 'email.bounced' THEN 'bounce'
    WHEN 'email.complained' THEN 'spam'
    WHEN 'email.suppressed' THEN 'manual'
  END;

  IF v_suppression_type IS NOT NULL THEN
    IF v_row.recipient_count = 1
       AND pg_catalog.cardinality(v_recipients) = 1 THEN
      v_suppressed_address := public.normalize_email(
        private.mail_bare_address(v_recipients[1])
      );
    END IF;
    IF v_suppressed_address IS NOT NULL THEN
      INSERT INTO public.email_suppressions (
        tenant_id, email, suppression_type, source, reason
      )
      VALUES (
        v_row.tenant_id,
        v_suppressed_address,
        v_suppression_type,
        'resend',
        v_reason
      )
      ON CONFLICT (tenant_id, email, suppression_type) DO NOTHING;
      v_suppression := 'written';
    ELSE
      v_suppression := 'skipped_recipients';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'attached', true, 'held', false, 'duplicate', v_duplicate,
    'tenant_id', v_row.tenant_id, 'id', v_row.id, 'status', v_row.status,
    'suppression', v_suppression
  );
END;
$$;

CREATE FUNCTION public.mail_inbound_store(
  p_message JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID := NULLIF(p_message->>'tenant_id', '')::UUID;
  v_email TEXT := NULLIF(p_message->>'resend_email_id', '');
  v_event TEXT := NULLIF(p_message->>'event_id', '');
  v_legacy TEXT := COALESCE(
    NULLIF(p_message->>'legacy_event_id', ''),
    NULLIF(p_message->>'event_id', '')
  );
  v_received TIMESTAMPTZ := COALESCE(
    NULLIF(p_message->>'received_at', '')::TIMESTAMPTZ,
    pg_catalog.clock_timestamp()
  );
  v_id UUID;
  v_owner UUID;
  v_created BOOLEAN := false;
  v_held UUID;
BEGIN
  IF v_tenant IS NULL OR v_email IS NULL OR v_event IS NULL THEN
    RAISE EXCEPTION 'mail_inbound_invalid'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.email_inbound_messages (
    tenant_id, resend_email_id, event_type, from_email, subject,
    to_recipients, cc_recipients, bcc_recipients, received_at, payload
  )
  VALUES (
    v_tenant,
    v_email,
    'email.received',
    COALESCE(NULLIF(p_message->>'from_email', ''), 'unknown@example.invalid'),
    NULLIF(p_message->>'subject', ''),
    ARRAY(SELECT pg_catalog.jsonb_array_elements_text(COALESCE(p_message->'to_recipients', '[]'::JSONB))),
    ARRAY(SELECT pg_catalog.jsonb_array_elements_text(COALESCE(p_message->'cc_recipients', '[]'::JSONB))),
    ARRAY(SELECT pg_catalog.jsonb_array_elements_text(COALESCE(p_message->'bcc_recipients', '[]'::JSONB))),
    v_received,
    COALESCE(p_message->'payload', '{}'::JSONB)
  )
  ON CONFLICT (resend_email_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    v_created := true;
    v_owner := v_tenant;
  ELSE
    SELECT m.id, m.tenant_id INTO v_id, v_owner
      FROM public.email_inbound_messages AS m
     WHERE m.resend_email_id = v_email;
  END IF;

  IF v_owner IS DISTINCT FROM v_tenant THEN
    IF NOT EXISTS (
      SELECT 1 FROM private.mail_event_holds AS h
       WHERE h.provider_event_id IN (v_event, v_legacy)
    ) THEN
      INSERT INTO private.mail_event_holds (
        provider_event_id, message_id, event_type, cause, occurred_at
      )
      VALUES (
        v_event, v_email, 'email.received', 'inbound_other_organization',
        v_received
      )
      ON CONFLICT (provider_event_id) DO NOTHING
      RETURNING id INTO v_held;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'stored', false, 'held', true, 'duplicate', v_held IS NULL,
      'cause', 'inbound_other_organization'
    );
  END IF;

  DELETE FROM private.mail_event_holds AS h
   WHERE h.provider_event_id IN (v_event, v_legacy)
      OR (h.message_id = v_email AND h.event_type = 'email.received');

  RETURN pg_catalog.jsonb_build_object(
    'stored', true, 'held', false, 'created', v_created,
    'id', v_id, 'tenant_id', v_owner
  );
END;
$$;

CREATE FUNCTION private.email_inbound_messages_keep_organization()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SET search_path = ''
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     AND CURRENT_USER <> (
       SELECT pg_catalog.pg_get_userbyid(c.relowner)
         FROM pg_catalog.pg_class AS c
        WHERE c.oid = TG_RELID
     ) THEN
    RAISE EXCEPTION 'mail_inbound_organization_fixed'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.email_inbound_messages_keep_organization() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.email_inbound_messages_keep_organization() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER email_inbound_messages_keep_organization
  BEFORE UPDATE OF tenant_id ON public.email_inbound_messages
  FOR EACH ROW EXECUTE FUNCTION private.email_inbound_messages_keep_organization();

CREATE OR REPLACE FUNCTION public.mail_delivery_sweep(
  p_limit INTEGER,
  p_purpose TEXT,
  p_source_kind TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_expired INTEGER;
  v_batch INTEGER;
  v_purged INTEGER := 0;
  v_rows JSONB;
BEGIN
  UPDATE public.email_send_logs AS l
     SET status = 'unknown',
         error_code = CASE l.status
           WHEN 'submitting' THEN 'outcome_unknown'
           ELSE 'not_taken_up'
         END,
         error_message = NULL
   WHERE l.purpose IS NOT NULL
     AND l.status IN ('pending', 'submitting')
     AND l.requested_at <= v_now - INTERVAL '23 hours';
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  LOOP
    DELETE FROM private.mail_event_holds AS h
     WHERE h.id IN (
       SELECT o.id
         FROM private.mail_event_holds AS o
        WHERE o.received_at < v_now - INTERVAL '90 days'
        ORDER BY o.received_at, o.id
        LIMIT 500
          FOR UPDATE SKIP LOCKED
     );
    GET DIAGNOSTICS v_batch = ROW_COUNT;
    v_purged := v_purged + v_batch;
    EXIT WHEN v_batch < 500
           OR pg_catalog.clock_timestamp() - v_now > INTERVAL '3 seconds';
  END LOOP;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(w) ORDER BY w.requested_at, w.id), '[]'::JSONB)
    INTO v_rows
    FROM (
      SELECT l.id, l.tenant_id, l.purpose, l.source_kind, l.source_id,
             l.staged_gift_id, l.recipient_kind, l.recipient_id,
             l.idempotency_key AS submission_key, l.status, l.requested_at,
             l.resend_of
        FROM public.email_send_logs AS l
       WHERE l.purpose = p_purpose
         AND l.source_kind = p_source_kind
         AND (
           (l.status = 'pending' AND l.requested_at < v_now - INTERVAL '2 minutes')
           OR (l.status = 'submitting' AND l.claimed_at < v_now - INTERVAL '10 minutes')
         )
       ORDER BY l.requested_at, l.id
       LIMIT GREATEST(COALESCE(p_limit, 25), 0)
    ) AS w;

  RETURN pg_catalog.jsonb_build_object(
    'expired', v_expired, 'purged', v_purged, 'rows', v_rows
  );
END;
$$;

ALTER FUNCTION public.mail_delivery_apply_event(JSONB) OWNER TO postgres;
ALTER FUNCTION public.mail_delivery_sweep(INTEGER, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.mail_inbound_store(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.mail_delivery_apply_event(JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mail_delivery_sweep(INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mail_inbound_store(JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mail_delivery_apply_event(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.mail_delivery_sweep(INTEGER, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.mail_inbound_store(JSONB) TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
