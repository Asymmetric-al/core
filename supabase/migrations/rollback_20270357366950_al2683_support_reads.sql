-- Down for 20270357366950_al2683_support_reads.sql (AL-2683). Grants then read nothing
-- but field_policies. It loses no record.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP POLICY "operator support read" ON public.contribution_approval_policies;
DROP POLICY "operator support read" ON public.contribution_receipt_delivery_policies;
DROP POLICY "operator support read" ON public.email_send_logs;
DROP POLICY "operator support read" ON public.funds;
DROP POLICY "operator support read" ON public.giving_source_codes;
DROP POLICY "operator support read" ON public.legal_entities;
DROP POLICY "operator support read" ON public.posted_gifts;
DROP POLICY "no own link under operator support" ON public.account_links;

COMMIT;
