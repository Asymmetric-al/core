-- AL-3702: keep private.accounting_earlier_activity's Field Account lookup
-- bounded to one index probe on private.field_account_occurrences_entity_date_idx.
--
-- Replacing EXISTS (... AND (p_dated_before IS NULL OR o.occurred_on < p_dated_before))
-- with (SELECT pg_catalog.min(o.occurred_on) ...) < COALESCE(p_dated_before, 'infinity'::DATE)
-- lets PostgreSQL use its min-aggregate index optimization regardless of generic
-- plans or single-tenant row skew. occurred_on is NOT NULL and finite by check
-- constraint (20270357366687), so no row yields NULL (falsy in WHERE k.held) and
-- every stored day is strictly less than 'infinity'::DATE.
--
-- Expand only: replaces the function body in place; same signature, owner,
-- security mode, search_path, comment and EXECUTE grantees.
--
-- Locks. Brief ACCESS EXCLUSIVE on the pg_proc row only. lock_timeout = '5s'.
-- Recovery. A second run runs again unchanged because CREATE OR REPLACE FUNCTION
-- is idempotent. Check whether this file has committed with
-- SELECT pg_catalog.pg_get_functiondef('private.accounting_earlier_activity(uuid,uuid,date)'::regprocedure) LIKE '%pg_catalog.min(o.occurred_on)%';
-- Down: rollback_20270358101400_al3702_field_activity_lookup.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.accounting_earlier_activity(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_dated_before DATE
)
RETURNS TEXT[]
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_earlier_activity: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN ARRAY(
    SELECT k.kind
      FROM (VALUES
        (1, 'gifts', private.accounting_gifts_held(
           p_tenant_id, p_legal_entity_id, NULL, p_dated_before)),
        (2, 'field_accounts', (
           SELECT pg_catalog.min(o.occurred_on) FROM private.field_account_occurrences AS o
            WHERE o.tenant_id = p_tenant_id
              AND o.legal_entity_id = p_legal_entity_id
         ) < COALESCE(p_dated_before, 'infinity'::DATE)),
        (3, 'releases', EXISTS (
           SELECT 1 FROM private.accounting_releases AS r
            WHERE r.tenant_id = p_tenant_id AND r.legal_entity_id = p_legal_entity_id
         )),
        (4, 'books', EXISTS (
           SELECT 1 FROM private.accounting_destinations AS b
            WHERE b.tenant_id = p_tenant_id AND b.legal_entity_id = p_legal_entity_id
         ))
      ) AS k(place, kind, held)
     WHERE k.held
     ORDER BY k.place
  );
END;
$$;

COMMIT;
