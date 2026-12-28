-- Keep all records, receipts, audit history and the wider field vocabulary.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.set_crm_party_kind(uuid, uuid[], text, text);
DROP FUNCTION public.end_crm_organization_contact(uuid, uuid, timestamptz);
DROP FUNCTION public.add_crm_organization_contact(uuid, uuid, uuid, timestamptz);
DROP FUNCTION public.update_crm_organization(uuid, uuid, jsonb);
DROP FUNCTION public.create_crm_organization(uuid, uuid, jsonb);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.set_crm_party_kind(uuid, uuid[], text, text);
DROP FUNCTION tenant_guard.end_crm_organization_contact(uuid, uuid, timestamptz);
DROP FUNCTION tenant_guard.add_crm_organization_contact(uuid, uuid, uuid, timestamptz);
DROP FUNCTION tenant_guard.update_crm_organization(uuid, uuid, jsonb);
DROP FUNCTION tenant_guard.create_crm_organization(uuid, uuid, jsonb);
RESET ROLE;

DROP FUNCTION tenant_guard.create_organization(uuid, text, uuid, text, jsonb);
DROP FUNCTION private.insert_crm_organization_donor(uuid, uuid, text, text, text, jsonb, text, text);
DROP FUNCTION tenant_guard.organization_donor_type(text);
DROP FUNCTION tenant_guard.organization_values(jsonb);
DROP FUNCTION tenant_guard.organization_patch(jsonb);

REVOKE INSERT (tenant_id, id, org_type, legal_name, ein, is_matching_gift_company) ON public.org_profiles FROM tenant_guard;
REVOKE SELECT (tenant_id, id, org_type, legal_name, ein, is_matching_gift_company), UPDATE (org_type, legal_name, ein, is_matching_gift_company, updated_at) ON public.org_profiles FROM tenant_guard;
REVOKE SELECT (tenant_id, id, org_party_id, contact_party_id, started_at, ended_at), INSERT (tenant_id, org_party_id, contact_party_id, started_at) ON public.org_contacts FROM tenant_guard;
REVOKE UPDATE (ended_at, updated_at) ON public.org_contacts FROM tenant_guard;

COMMIT;
