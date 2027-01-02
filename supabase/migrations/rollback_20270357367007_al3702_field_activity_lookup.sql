-- AL-3702: restore private.accounting_earlier_activity to its 20270357366687 body.
-- Same signature, owner, security mode, search_path, comment and EXECUTE grantees.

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
        (2, 'field_accounts', EXISTS (
           SELECT 1 FROM private.field_account_occurrences AS o
            WHERE o.tenant_id = p_tenant_id
              AND o.legal_entity_id = p_legal_entity_id
              AND (p_dated_before IS NULL OR o.occurred_on < p_dated_before)
         )),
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
