-- Rollback of 20270357352690_al3702_donor_terms.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the
-- newest applied and after the application that calls these functions is rolled
-- back. It refuses while any decision exists.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_terms_decisions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_terms_decisions) THEN
    RAISE EXCEPTION 'decisions on donor terms exist; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.decide_accounting_donor_terms(
  UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID);
DROP FUNCTION public.read_accounting_donor_terms(UUID, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.decide_accounting_donor_terms(
  UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.read_accounting_donor_terms(UUID, UUID);
RESET ROLE;
DROP FUNCTION private.accounting_terms_line(UUID, UUID, UUID, TEXT);
DROP FUNCTION private.accounting_terms_sets(UUID, UUID, DATE);

CREATE OR REPLACE FUNCTION private.accounting_gift_line_terms(
  p_tenant_id UUID,
  p_posted_gift_id UUID
)
RETURNS TABLE (
  posted_gift_line_id UUID,
  donor_restriction TEXT,
  support_condition TEXT,
  held_as TEXT,
  terms_key TEXT,
  terms_version BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT l.id,
         CASE WHEN l.is_fee_cover
                   AND l.purpose_snapshot #>> '{donor_terms,state}' = 'not_applicable'
              THEN 'not_applicable' END,
         NULL::TEXT,
         NULL::TEXT,
         NULL::TEXT,
         NULL::BIGINT
    FROM public.posted_gift_lines AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.posted_gift_id = p_posted_gift_id;
$$;

DROP TABLE private.accounting_terms_decisions;
DROP FUNCTION private.accounting_line_terms(JSONB);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
