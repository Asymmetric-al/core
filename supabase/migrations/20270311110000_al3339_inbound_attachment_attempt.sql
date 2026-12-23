-- EXPAND-EXCEPTION: The final REVOKE removes only the temporary schema CREATE granted in this transaction to replace the function as its owner. Existing runtime privileges stay unchanged. issue=AL-3339
-- AL-3339, ISM-15. Both old and new workers submit the count read before
-- listing plus one. A delayed write must not replace a more recent result.
-- Down: restore tenant_guard.inbound_email_record_attachments from 20270135010000.
BEGIN;
SET LOCAL lock_timeout = '5s';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.inbound_email_record_attachments(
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
  v_status TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  -- Non-retry workers opt out of consuming a concurrent staff claim. Plain
  -- statuses remain valid for the matching retry worker and older callers.
  v_status := pg_catalog.regexp_replace(p_status, '^unless_retrying:', '');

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
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
