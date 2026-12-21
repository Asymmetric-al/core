-- Rollback of 20270257010000_al2671_issuer_tax_time_zone.sql (AL-2671 FR-01).
-- Apply it after rollback_20270257020000. The tax time zone command
-- (tenant_guard.set_legal_entity_tax_time_zone and its public wrapper) and the
-- 7-argument platform.provision_tenant and its wrapper are dropped; the
-- 6-argument forms are untouched. tenant_guard.list_payment_legal_entities
-- returns to its earlier definition, owner and grants, without
-- tax_time_zone. The validation trigger and its functions are dropped, as
-- are the grants signed-in callers and tenant_guard received. The columns
-- legal_entities.tax_time_zone, posted_gifts.gift_date_time_zone and
-- gift_receipt_facts.gift_date_time_zone, their values and their
-- field_policies rows stay, so docs/security/field-policies/manifest.json
-- still describes the database.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.provision_tenant(text, text, text, text, text, text, text);
DROP FUNCTION platform.provision_tenant(text, text, text, text, text, text, text);
DROP FUNCTION public.set_legal_entity_tax_time_zone(uuid, uuid, text, text);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.set_legal_entity_tax_time_zone(uuid, uuid, text, text);

CREATE OR REPLACE FUNCTION tenant_guard.list_payment_legal_entities(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_rows JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'payments.manage_account');

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', le.id,
               'tenant_id', le.tenant_id,
               'name', le.name,
               'legal_name', le.legal_name,
               'country_code', le.country_code,
               'currency', le.currency,
               'tax_id', le.tax_id,
               'created_at', le.created_at
             )
             ORDER BY le.created_at, le.id
           ),
           '[]'::JSONB
         )
    INTO v_rows
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id;

  RETURN v_rows;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP TRIGGER legal_entities_tax_time_zone_guard ON public.legal_entities;
DROP FUNCTION private.legal_entities_tax_time_zone_guard();
DROP FUNCTION private.is_tax_time_zone(text);

REVOKE UPDATE (tax_time_zone) ON public.legal_entities FROM tenant_guard;
REVOKE SELECT (paid_at, gift_date, gift_date_time_zone) ON public.staged_gifts FROM authenticated;
REVOKE SELECT (gift_date_time_zone) ON public.gift_receipt_facts FROM authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
