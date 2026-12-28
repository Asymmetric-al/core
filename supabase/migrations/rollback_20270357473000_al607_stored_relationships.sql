-- AL-607. Keep the shared audit vocabulary. Permanent events and other
-- relationship writers may already be using the added field names.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.tenants, public.crm_relationship_types, public.crm_relationships IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.crm_relationships) THEN
    RAISE EXCEPTION 'Relationship history exists. Repair forward.' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (
    WITH expected AS (
      SELECT t.id, s.*, true FROM public.tenants t CROSS JOIN private.crm_relationship_type_seed() s
    ), actual AS (
      SELECT tenant_id, key, forward_label, inverse_label, from_party_kinds, to_party_kinds,
             role_vocabulary, requires_staff_from, is_system
        FROM public.crm_relationship_types
    )
    (SELECT * FROM actual EXCEPT SELECT * FROM expected)
    UNION ALL
    (SELECT * FROM expected EXCEPT SELECT * FROM actual)
  ) THEN
    RAISE EXCEPTION 'Relationship types have changed. Repair forward.' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP TRIGGER tenants_crm_relationship_types_delete ON public.tenants;
DROP TRIGGER tenants_crm_relationship_types ON public.tenants;
DROP FUNCTION private.crm_relationship_types_before_tenant_delete();
DROP FUNCTION private.crm_relationship_types_after_tenants();
DROP FUNCTION private.crm_relationship_type_seed();

DROP FUNCTION tenant_guard.change_crm_relationship_role(uuid,uuid,text,boolean,uuid,uuid,text);
DROP FUNCTION tenant_guard.end_crm_relationship(uuid,uuid,timestamptz,uuid,uuid,text);
DROP FUNCTION tenant_guard.add_crm_relationship(uuid,text,uuid,uuid,text,boolean,timestamptz,uuid,uuid,text);
DROP FUNCTION private.audit_crm_relationship(uuid,uuid,uuid,uuid,text,text,jsonb,jsonb);
DROP FUNCTION private.lock_crm_relationship(uuid,uuid);
DROP TABLE public.crm_relationships;
DROP FUNCTION private.check_crm_relationship();
DROP FUNCTION private.crm_relationship_problem(uuid,uuid,uuid,uuid,text,boolean);
DROP TABLE public.crm_relationship_types;
DROP FUNCTION private.crm_relationship_roles_valid(text[]);
DROP FUNCTION private.crm_derived_relationship_kinds();

DELETE FROM public.field_policies WHERE tenant_id IS NULL
  AND record_type IN ('crm_relationship_types', 'crm_relationships');
COMMIT;
