-- Resolve received mail in PostgreSQL. The previous build supplies tenant_id as
-- an additional restriction. It still stops before this call on an unresolved
-- replay. Deploy the new webhook to retry a stored message after disconnection.
-- Older readers ignore received_via_connection. Deploy the inbound workflow
-- before enabling recovery at reconnect. The earlier worker uses its platform
-- account for body and attachment reads and can fail on another account.
-- On rollback, stop new recoveries and finish tenant-account retrievals with
-- the new worker first. A new worker can still process earlier webhook rows.
-- The previous webhook can read replies stored by either build and uses the
-- same tenant-scoped dispatch key. No stored message or recipient is rewritten.
-- Release: count connected organizations whose sender domain lacks proof.
-- SELECT count(*) FROM public.tenant_email_settings AS s
-- WHERE s.is_connected AND (s.inbound_domain_proven IS NULL OR
--   lower(s.inbound_domain_proven) IS DISTINCT FROM private.mail_inbound_domain(s.default_from_email));
-- If the count is above zero, stop promotion, have the affected administrators reconnect
-- with a key that can verify the sender domain, and rerun the query until it returns zero.
-- Recovery: if the release ledger entry is missing, verify the committed schema as owner.
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'public.email_inbound_messages'::regclass
--   AND attname = 'received_via_connection' AND NOT attisdropped)
--   AND pg_catalog.to_regprocedure('private.mail_inbound_domain(text)') IS NOT NULL
--   AND NOT pg_catalog.has_table_privilege('service_role', 'public.email_inbound_messages', 'INSERT') AS installed;
-- If installed, follow docs/ops/release-job.md to reconcile the ledger before retrying.
-- Down: after draining recoveries, deploy the earlier webhook, connect route and inbound
-- worker before restoring public.mail_inbound_store(jsonb)
-- from 20261221010200 with CREATE OR REPLACE, then drop
-- private.mail_inbound_domain(text) and the received_via_connection column on
-- public.email_inbound_messages after draining recovery work. Owners and
-- dispatch history survive. Restore the prior service_role table grant from 20260426100000. Earlier settings readers ignore recovery notices.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL ROLE postgres;

REVOKE ALL ON TABLE public.email_inbound_messages FROM service_role;
GRANT SELECT, UPDATE ON TABLE public.email_inbound_messages TO service_role;

ALTER TABLE public.email_inbound_messages ADD COLUMN received_via_connection BOOLEAN NOT NULL DEFAULT false;

CREATE FUNCTION private.mail_inbound_domain(p_address TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT CASE WHEN mailbox IS NFKC NORMALIZED
              THEN pg_catalog.split_part(mailbox, '@', 2) END
    FROM (SELECT pg_catalog.lower(private.mail_bare_address(p_address)) AS mailbox) AS parsed;
$$;
REVOKE ALL ON FUNCTION private.mail_inbound_domain(TEXT) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.mail_inbound_store(p_message JSONB)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_expected UUID := NULLIF(p_message->>'tenant_id', '')::UUID;
  v_email TEXT := NULLIF(p_message->>'resend_email_id', '');
  v_event TEXT := NULLIF(p_message->>'event_id', '');
  v_legacy TEXT := COALESCE(NULLIF(p_message->>'legacy_event_id', ''), v_event);
  v_received TIMESTAMPTZ := COALESCE(NULLIF(p_message->>'received_at', '')::TIMESTAMPTZ, pg_catalog.clock_timestamp());
  v_to TEXT[] := ARRAY(SELECT pg_catalog.jsonb_array_elements_text(NULLIF(p_message->'to_recipients', 'null'::jsonb)));
  v_cc TEXT[] := ARRAY(SELECT pg_catalog.jsonb_array_elements_text(NULLIF(p_message->'cc_recipients', 'null'::jsonb)));
  v_bcc TEXT[] := ARRAY(SELECT pg_catalog.jsonb_array_elements_text(NULLIF(p_message->'bcc_recipients', 'null'::jsonb)));
  v_owner UUID;
  v_id UUID;
  v_recovery UUID := NULLIF(p_message->>'recovery_tenant_id', '')::UUID;
  v_verified_at TIMESTAMPTZ := NULLIF(p_message->>'recovery_verified_at', '')::TIMESTAMPTZ;
  v_current BOOLEAN;
  v_matches INTEGER;
  v_proved UUID[];
  v_cause TEXT;
  v_created BOOLEAN := false;
  v_held UUID;
BEGIN
  IF v_email IS NULL OR v_event IS NULL THEN
    RAISE EXCEPTION 'mail_inbound_invalid' USING ERRCODE = '22023';
  END IF;
  -- A webhook retry and a recovery can carry different event IDs for the same
  -- message. Serialize their ownership decision using the stable message ID.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('asym-mail-provider-event:' || v_event, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('asym-mail-inbound-message'), pg_catalog.hashtext(v_email));

  SELECT id, tenant_id INTO v_id, v_owner FROM public.email_inbound_messages
   WHERE resend_email_id = v_email;
  IF v_id IS NULL OR v_recovery IS NOT NULL THEN
    BEGIN
      WITH domains AS (
        SELECT DISTINCT private.mail_inbound_domain(address) AS domain
          FROM pg_catalog.unnest(v_to || v_cc || v_bcc) AS recipients(address)
      )
      SELECT pg_catalog.count(*), pg_catalog.array_agg(s.tenant_id)
             FILTER (WHERE pg_catalog.lower(s.inbound_domain_proven) = d.domain),
             pg_catalog.bool_or(s.tenant_id = v_recovery AND s.connection_verified_at = v_verified_at)
        INTO v_matches, v_proved, v_current
        FROM public.tenant_email_settings AS s JOIN domains AS d
          ON d.domain = private.mail_inbound_domain(s.default_from_email)
       WHERE s.is_connected;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'mail_inbound_resolution_unavailable' USING ERRCODE = 'MI001', DETAIL = SQLSTATE;
    END;
    -- Recovery reads a provider account, which can be shared. Only the saved
    -- connection with this revision and the sole matching proof may import.
    IF v_recovery IS NOT NULL AND (
      v_current IS NOT TRUE OR v_proved IS DISTINCT FROM ARRAY[v_recovery]
      OR (v_id IS NOT NULL AND v_owner IS DISTINCT FROM v_recovery)
    ) THEN
      RETURN pg_catalog.jsonb_build_object('skipped',true);
    END IF;
    CASE COALESCE(pg_catalog.cardinality(v_proved), 0)
      WHEN 1 THEN v_owner := v_proved[1];
      WHEN 0 THEN v_cause := CASE WHEN v_matches = 0 THEN 'inbound_no_organization'
                                  ELSE 'inbound_domain_unproved' END;
      ELSE v_cause := 'inbound_many_organizations';
    END CASE;
  END IF;

  IF v_owner IS NOT NULL AND v_expected IS NOT NULL AND v_owner <> v_expected THEN
    v_cause := 'inbound_other_organization';
  END IF;
  IF v_cause IS NOT NULL THEN
    INSERT INTO private.mail_event_holds(provider_event_id, message_id, event_type, cause, occurred_at)
      SELECT v_event, v_email, 'email.received', v_cause, v_received
       WHERE NOT EXISTS (SELECT 1 FROM private.mail_event_holds AS h
                          WHERE h.provider_event_id = v_legacy AND h.event_type = 'email.received')
    ON CONFLICT (provider_event_id) DO NOTHING RETURNING id INTO v_held;
    RETURN pg_catalog.jsonb_build_object('stored', false, 'held', true, 'duplicate', v_held IS NULL, 'cause', v_cause);
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.email_inbound_messages(tenant_id, resend_email_id, event_type,
      from_email, subject, to_recipients, cc_recipients, bcc_recipients, received_at, payload, received_via_connection)
    VALUES (v_owner, v_email, 'email.received',
      COALESCE(NULLIF(p_message->>'from_email',''), 'unknown@example.invalid'),
      NULLIF(p_message->>'subject',''), v_to, v_cc, v_bcc, v_received, COALESCE(p_message->'payload','{}'::jsonb), v_recovery IS NOT NULL)
    RETURNING id INTO v_id;
    v_created := true;
  END IF;
  DELETE FROM private.mail_event_holds AS h
   WHERE h.provider_event_id = v_event
      OR (h.provider_event_id = v_legacy AND h.event_type = 'email.received')
      OR (h.message_id = v_email AND h.event_type = 'email.received' AND h.cause <> 'inbound_other_organization');
  RETURN pg_catalog.jsonb_build_object('stored', true, 'held', false, 'created', v_created, 'id', v_id, 'tenant_id', v_owner);
END;
$$;
COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
