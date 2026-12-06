-- Expand before deploying the application. The previous build keeps calling its
-- store and ledger commands; its successful ledger inserts also populate this link.
-- Requests that predate this migration keep their existing keys. The earlier build
-- relies on webhook retries for missing requests and the stable Inngest event ID for
-- deduplication; deploy the claim-aware handlers before the new recovery worker.
-- A stored row with no organization is not an accepted handoff. A failed or
-- dead-lettered request remains the ledger scan's responsibility.
-- Release: a 5s lock wait or 30s statement timeout rolls back the file. Dispatch
-- Release anew on production after contention subsides. As owner verify:
-- SELECT pg_catalog.to_regclass('public.email_inbound_missing_dispatch') IS NOT NULL;
-- Down: deploy the previous recovery scan first. In one transaction as postgres,
-- drop the workflow_inbound_dispatch_link trigger on public.workflow_dispatch_requests,
-- private.link_inbound_dispatch_request() and public.email_inbound_messages.initial_dispatch_request_id.
-- Its indexes disappear with the column. Messages and ledger requests stay recorded.
BEGIN;
SET LOCAL ROLE postgres;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Take the ledger lock before the inbox lock, as a live handoff does.
LOCK TABLE public.workflow_dispatch_requests IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE public.email_inbound_messages ADD COLUMN initial_dispatch_request_id uuid
  REFERENCES public.workflow_dispatch_requests(id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION private.link_inbound_dispatch_request()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  UPDATE public.email_inbound_messages AS m SET initial_dispatch_request_id = NEW.id
   WHERE m.tenant_id = NEW.tenant_id
     AND m.id = CASE WHEN pg_catalog.pg_input_is_valid(NEW.subject_id, 'uuid') THEN NEW.subject_id::uuid END
     AND NEW.idempotency_key IN ('inbound-email/' || m.resend_email_id, 'inbound-email-row/' || m.id::text);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.link_inbound_dispatch_request() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER workflow_inbound_dispatch_link AFTER INSERT ON public.workflow_dispatch_requests
  FOR EACH ROW WHEN (NEW.workflow_name = 'email/inbound-email.process.requested'
    AND NEW.subject_type = 'email_inbound_message' AND NEW.product_area = 'email'
    AND (pg_catalog.starts_with(NEW.idempotency_key, 'inbound-email/') OR NEW.idempotency_key = 'inbound-email-row/' || NEW.subject_id))
  EXECUTE FUNCTION private.link_inbound_dispatch_request();

-- Check historical links during the backfill, before building the indexes.
SET CONSTRAINTS public.email_inbound_messages_initial_dispatch_request_id_fkey IMMEDIATE;
UPDATE public.email_inbound_messages AS m SET initial_dispatch_request_id = r.id
  FROM public.workflow_dispatch_requests AS r
 WHERE r.tenant_id = m.tenant_id AND r.idempotency_key IN ('inbound-email/' || m.resend_email_id, 'inbound-email-row/' || m.id::text)
   AND r.subject_type = 'email_inbound_message' AND r.subject_id = m.id::text
   AND r.workflow_name = 'email/inbound-email.process.requested' AND r.product_area = 'email';
CREATE INDEX email_inbound_missing_dispatch ON public.email_inbound_messages(created_at, id)
 WHERE initial_dispatch_request_id IS NULL AND tenant_id IS NOT NULL;
CREATE INDEX email_inbound_initial_dispatch_request ON public.email_inbound_messages(initial_dispatch_request_id)
 WHERE initial_dispatch_request_id IS NOT NULL;
COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
