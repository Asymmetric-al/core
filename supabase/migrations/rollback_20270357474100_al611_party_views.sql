-- AL-611. Restore the original command definitions and personal-only policy.
-- A downgrade must not discard personal lists. Export them and clear the new
-- personal rows before rolling back a deployment with saved preferences.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.crm_table_named_views WHERE NOT is_system AND table_id <> 'crm.giftHistory'
               AND table_id = ANY(private.crm_table_ids()) AND settings ? 'version')
    OR EXISTS (SELECT FROM public.crm_table_user_preferences WHERE table_id <> 'crm.giftHistory'
               AND table_id = ANY(private.crm_table_ids()) AND settings ? 'activeViewId') THEN
    RAISE EXCEPTION 'Preserve the personal party views before downgrading.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.crm_table_preference_actor(p_tenant_id uuid, p_table_id text, OUT actor_profile_id uuid, OUT actor_can_manage_defaults boolean)
 RETURNS record
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
    v_user_id UUID := auth.uid();
    v_assignment_id UUID;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Forbidden: CRM table preferences require a signed-in user.'
            USING ERRCODE = '42501';
    END IF;

    SELECT p.id
    INTO actor_profile_id
    FROM public.profiles AS p
    WHERE p.user_id = v_user_id;

    IF actor_profile_id IS NULL THEN
        RAISE EXCEPTION 'Forbidden: CRM table preferences require a profile.'
            USING ERRCODE = '42501';
    END IF;

    v_assignment_id := authz.caller_assignment(p_tenant_id, 'staff');
    IF v_assignment_id IS NULL THEN
        RAISE EXCEPTION 'Forbidden: CRM table preferences require a CRM role in this tenant.'
            USING ERRCODE = '42501';
    END IF;

    actor_can_manage_defaults :=
        'crm.gift_history.manage_view_defaults' = ANY (authz.assignment_capabilities(v_assignment_id));

    IF p_table_id IS DISTINCT FROM 'crm.giftHistory' THEN
        RAISE EXCEPTION 'Unknown CRM table id.'
            USING ERRCODE = '22023';
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_crm_table_named_view(p_tenant_id uuid, p_table_id text, p_name text, p_is_default boolean, p_schema_version integer, p_pinned_action_id text, p_settings jsonb)
 RETURNS public.crm_table_named_views
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_actor_profile_id UUID;
BEGIN
    SELECT a.actor_profile_id
    INTO v_actor_profile_id
    FROM private.crm_table_preference_actor(p_tenant_id, p_table_id) AS a;
    IF p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 80 THEN
        RAISE EXCEPTION 'A view name must be 1 to 80 characters.'
            USING ERRCODE = '22023';
    END IF;

    RETURN private.create_crm_table_named_view(
        p_tenant_id,
        v_actor_profile_id,
        p_table_id,
        p_name,
        p_is_default,
        p_schema_version,
        p_pinned_action_id,
        p_settings
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_crm_table_named_view(p_tenant_id uuid, p_table_id text, p_view_id text, p_name text, p_name_is_set boolean, p_is_default boolean, p_is_default_is_set boolean, p_schema_version integer, p_pinned_action_id text, p_pinned_action_id_is_set boolean, p_settings jsonb, p_settings_is_set boolean)
 RETURNS public.crm_table_named_views
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_actor_profile_id UUID;
BEGIN
    SELECT a.actor_profile_id
    INTO v_actor_profile_id
    FROM private.crm_table_preference_actor(p_tenant_id, p_table_id) AS a;
    IF p_name_is_set
       AND (p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 80) THEN
        RAISE EXCEPTION 'A view name must be 1 to 80 characters.'
            USING ERRCODE = '22023';
    END IF;

    RETURN private.update_crm_table_named_view(
        p_tenant_id,
        v_actor_profile_id,
        p_table_id,
        p_view_id,
        p_name,
        p_name_is_set,
        p_is_default,
        p_is_default_is_set,
        p_schema_version,
        p_pinned_action_id,
        p_pinned_action_id_is_set,
        p_settings,
        p_settings_is_set
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_crm_table_named_view(p_tenant_id uuid, p_table_id text, p_view_id text, p_next_default_view_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_actor_profile_id UUID;
BEGIN
    SELECT a.actor_profile_id
    INTO v_actor_profile_id
    FROM private.crm_table_preference_actor(p_tenant_id, p_table_id) AS a;

    RETURN private.delete_crm_table_named_view(
        p_tenant_id,
        v_actor_profile_id,
        p_table_id,
        p_view_id,
        p_next_default_view_id
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.save_crm_tenant_table_default(p_tenant_id uuid, p_table_id text, p_pinned_action_id text, p_pinned_action_id_is_set boolean, p_schema_version integer, p_settings_patch jsonb)
 RETURNS public.crm_table_tenant_defaults
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_actor_profile_id UUID;
    v_actor_can_manage_defaults BOOLEAN;
BEGIN
    SELECT a.actor_profile_id, a.actor_can_manage_defaults
    INTO v_actor_profile_id, v_actor_can_manage_defaults
    FROM private.crm_table_preference_actor(p_tenant_id, p_table_id) AS a;

    RETURN private.save_crm_tenant_table_default(
        p_tenant_id,
        p_table_id,
        p_pinned_action_id,
        p_pinned_action_id_is_set,
        p_schema_version,
        p_settings_patch,
        v_actor_profile_id,
        v_actor_can_manage_defaults
    );
END;
$function$;

CREATE OR REPLACE FUNCTION private.save_crm_user_table_preference(p_tenant_id uuid, p_profile_id uuid, p_table_id text, p_pinned_action_id text, p_pinned_action_id_is_set boolean, p_schema_version integer, p_settings_patch jsonb)
 RETURNS public.crm_table_user_preferences
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_active_view_id TEXT;
    v_row public.crm_table_user_preferences;
    v_settings_patch JSONB;
BEGIN
    v_settings_patch := COALESCE(p_settings_patch, '{}'::jsonb);

    IF v_settings_patch ? 'activeViewId'
       AND jsonb_typeof(v_settings_patch -> 'activeViewId') <> 'null' THEN
        IF jsonb_typeof(v_settings_patch -> 'activeViewId') <> 'string' THEN
            RAISE EXCEPTION 'Active named view id must be a string.'
                USING ERRCODE = '22023';
        END IF;

        v_active_view_id := v_settings_patch ->> 'activeViewId';
        IF v_active_view_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
            RAISE EXCEPTION 'Active named view id must be a UUID.'
                USING ERRCODE = '22023';
        END IF;

        PERFORM 1
        FROM public.crm_table_named_views
        WHERE tenant_id = p_tenant_id
          AND profile_id = p_profile_id
          AND table_id = p_table_id
          AND id = v_active_view_id::UUID
        FOR KEY SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Active named view not found.'
                USING ERRCODE = 'P0002';
        END IF;
    END IF;

    INSERT INTO public.crm_table_user_preferences (
        tenant_id,
        profile_id,
        table_id,
        pinned_action_id,
        schema_version,
        settings,
        updated_at
    )
    VALUES (
        p_tenant_id,
        p_profile_id,
        p_table_id,
        CASE
            WHEN p_pinned_action_id_is_set THEN p_pinned_action_id
            ELSE NULL
        END,
        COALESCE(p_schema_version, 1),
        public.apply_crm_view_settings_patch('{}'::jsonb, v_settings_patch),
        NOW()
    )
    ON CONFLICT (tenant_id, profile_id, table_id)
    DO UPDATE
    SET pinned_action_id = CASE
            WHEN p_pinned_action_id_is_set THEN EXCLUDED.pinned_action_id
            ELSE public.crm_table_user_preferences.pinned_action_id
        END,
        schema_version = EXCLUDED.schema_version,
        settings = public.apply_crm_view_settings_patch(
            public.crm_table_user_preferences.settings,
            v_settings_patch
        ),
        updated_at = NOW()
    RETURNING * INTO v_row;

    RETURN v_row;
END;
$function$;

DROP TRIGGER tenants_crm_party_views ON public.tenants;
DROP TRIGGER tenants_crm_party_views_delete ON public.tenants;
DROP FUNCTION private.crm_views_after_tenant_insert(), private.crm_views_before_tenant_delete(),
  private.write_crm_party_view(uuid,uuid,text,text,text,jsonb,boolean), private.seed_crm_party_views(uuid[]),
  private.crm_table_ids();
ALTER POLICY "crm staff read" ON public.crm_table_named_views USING (
  tenant_id = (SELECT authz.current_tenant_id())
  AND (SELECT authz.assignment_is('staff'))
  AND profile_id IN (SELECT authz.caller_profile_ids())
);
DELETE FROM public.crm_table_named_views WHERE is_system;
REVOKE SELECT (updated_at) ON public.crm_table_named_views FROM authenticated;
ALTER TABLE public.crm_table_named_views
  ALTER COLUMN profile_id SET NOT NULL,
  DROP COLUMN visibility, DROP COLUMN view_type, DROP COLUMN position, DROP COLUMN system_key, DROP COLUMN is_system;
NOTIFY pgrst, 'reload schema';
COMMIT;
