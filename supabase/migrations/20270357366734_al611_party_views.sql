-- AL-611. Personal and system views for the five party lists.
-- Recovery. A second run fails at CREATE FUNCTION private.crm_table_ids().
-- This file has committed if this returns true:
--   SELECT to_regprocedure('private.seed_crm_party_views(uuid[])') IS NOT NULL;
-- If false, the transaction rolled back. Retry the file. If true, do not replay it.
-- Down: rollback_20270357366734_al611_party_views.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.crm_table_ids()
RETURNS text[] LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT ARRAY['crm.giftHistory','crm.records','crm.people','crm.churches','crm.organizations','crm.households']
$$;

-- The existing patch function preserves omitted gift settings. Party lists can store only a choice.
DO $$
BEGIN
  EXECUTE pg_catalog.format(
    $check$ALTER TABLE public.crm_table_tenant_defaults ADD CONSTRAINT crm_party_default_settings
      CHECK (table_id <> ALL(%L::text[]) OR
        (pinned_action_id IS NULL AND jsonb_typeof(settings) = 'object'
          AND settings - 'activeViewId' = '{}'::jsonb
          AND (NOT (settings ? 'activeViewId') OR jsonb_typeof(settings -> 'activeViewId') IN ('string', 'null'))))$check$,
    pg_catalog.array_remove(private.crm_table_ids(), 'crm.giftHistory'));
END;
$$;

ALTER TABLE public.crm_table_named_views
  ALTER COLUMN profile_id DROP NOT NULL,
  ADD COLUMN visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','team','everyone')),
  ADD COLUMN view_type text NOT NULL DEFAULT 'table' CHECK (view_type IN ('table','board')),
  ADD COLUMN position integer CHECK (position > 0),
  ADD COLUMN system_key text,
  ADD COLUMN is_system boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT crm_view_owner CHECK (is_system = (profile_id IS NULL)),
  ADD CONSTRAINT crm_view_system_key CHECK (
    (NOT is_system AND system_key IS NULL) OR
    (is_system AND system_key IS NOT NULL AND position IS NOT NULL AND NOT is_default AND table_id <> 'crm.giftHistory')
  ),
  ADD CONSTRAINT crm_view_system_identity UNIQUE (tenant_id, table_id, system_key);

GRANT SELECT (is_system, system_key, position, visibility, view_type, updated_at)
  ON public.crm_table_named_views TO authenticated;

ALTER POLICY "crm staff read" ON public.crm_table_named_views USING (
  tenant_id = (SELECT authz.current_tenant_id())
  AND (SELECT authz.assignment_is('staff'))
  AND (is_system OR profile_id IN (SELECT authz.caller_profile_ids()))
  AND (table_id = 'crm.giftHistory' OR (SELECT authz.assignment_holds('admin.crm.manage')))
);

CREATE FUNCTION private.seed_crm_party_views(p_tenants uuid[])
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  INSERT INTO public.crm_table_named_views
    (tenant_id, table_id, name, is_system, system_key, position, settings)
  SELECT t.id, l.table_id,
    CASE v.key
      WHEN 'active' THEN 'Active ' || pg_catalog.split_part(l.table_id, '.', 2)
      WHEN 'recent' THEN 'Recently changed'
      WHEN 'unknown' THEN 'Kind not known'
      ELSE 'Archived and merged'
    END, true, v.key, v.position,
    pg_catalog.jsonb_build_object(
      'version', 1, 'viewType', 'table',
      'columns', ARRAY['name','kind','lifecycleStatus','email','phone','lastTouchAt'],
      'sort', CASE WHEN v.key = 'recent'
        THEN '[{"field":"lastTouchAt","dir":"desc"}]'::jsonb
        ELSE '[{"field":"name","dir":"asc"}]'::jsonb END,
      'filters', CASE v.key
        WHEN 'active' THEN '{"and":[{"field":"lifecycleStatus","op":"in","value":["active"]}]}'::jsonb
        WHEN 'unknown' THEN '{"and":[{"field":"kind","op":"in","value":[null]}]}'::jsonb
        WHEN 'archived' THEN '{"and":[{"field":"lifecycleStatus","op":"in","value":["archived","merged"]}]}'::jsonb
        ELSE '{"and":[]}'::jsonb END
    )
    FROM pg_catalog.unnest(p_tenants) AS t(id)
    CROSS JOIN pg_catalog.unnest(private.crm_table_ids()) AS l(table_id)
    CROSS JOIN (VALUES ('active',1),('recent',2),('unknown',3),('archived',3)) AS v(key,position)
   WHERE l.table_id <> 'crm.giftHistory'
     AND (v.key <> 'unknown' OR l.table_id = 'crm.records')
     AND (v.key <> 'archived' OR l.table_id <> 'crm.records')
   ORDER BY t.id, l.table_id, v.position
  ON CONFLICT (tenant_id, table_id, system_key) DO NOTHING
$$;

CREATE FUNCTION private.crm_views_after_tenant_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM private.seed_crm_party_views(ARRAY(SELECT id FROM new_tenants));
  RETURN NULL;
END;
$$;

CREATE FUNCTION private.crm_views_before_tenant_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.crm_table_named_views
   WHERE tenant_id = OLD.id AND table_id = ANY(private.crm_table_ids()) AND table_id <> 'crm.giftHistory';
  DELETE FROM public.crm_table_user_preferences
   WHERE tenant_id = OLD.id AND table_id = ANY(private.crm_table_ids()) AND table_id <> 'crm.giftHistory';
  DELETE FROM public.crm_table_tenant_defaults
   WHERE tenant_id = OLD.id AND table_id = ANY(private.crm_table_ids()) AND table_id <> 'crm.giftHistory';
  DELETE FROM public.crm_table_preference_audit_events
   WHERE tenant_id = OLD.id AND table_id = ANY(private.crm_table_ids()) AND table_id <> 'crm.giftHistory';
  RETURN OLD;
END;
$$;

CREATE TRIGGER tenants_crm_party_views
  AFTER INSERT ON public.tenants REFERENCING NEW TABLE AS new_tenants
  FOR EACH STATEMENT EXECUTE FUNCTION private.crm_views_after_tenant_insert();
CREATE TRIGGER tenants_crm_party_views_delete
  BEFORE DELETE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION private.crm_views_before_tenant_delete();
-- Replica-mode tenant cleanup skips ordinary triggers and foreign keys. Leave no list rows behind.
ALTER TABLE public.tenants ENABLE ALWAYS TRIGGER tenants_crm_party_views_delete;

SELECT private.seed_crm_party_views(ARRAY(SELECT id FROM public.tenants));

CREATE FUNCTION private.write_crm_party_view(
  p_tenant_id uuid, p_profile_id uuid, p_table_id text, p_view_id text, p_name text,
  p_settings jsonb, p_is_default boolean
) RETURNS public.crm_table_named_views
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_row public.crm_table_named_views;
  v_definition jsonb := p_settings -> 'definition';
  v_position integer;
BEGIN
  -- Ignore whitespace and zero-width characters at both ends. Reject controls and bidi overrides.
  IF p_name IS NOT NULL THEN
    IF p_name COLLATE "C" ~ U&'[\0001-\001F\007F-\009F\061C\200E\200F\2028-\202E\2066-\2069]' THEN
      RAISE EXCEPTION 'invalid_view' USING ERRCODE = '22023';
    END IF;
    p_name := pg_catalog.btrim(p_name, U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\200B\200C\200D\202F\205F\2060\3000\FEFF');
    IF p_name = '' THEN
      RAISE EXCEPTION 'invalid_view' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_settings ? 'visibility' AND p_settings ->> 'visibility' IS DISTINCT FROM 'private' THEN
    RAISE EXCEPTION 'view_sharing_unavailable' USING ERRCODE = '42501';
  END IF;
  IF p_settings ->> 'viewType' = 'board' OR v_definition ->> 'viewType' = 'board' THEN
    RAISE EXCEPTION 'board_unavailable' USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.jsonb_typeof(p_settings) IS DISTINCT FROM 'object'
     OR p_settings - ARRAY['definition','expectedUpdatedAt','position','visibility'] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'invalid_view' USING ERRCODE = '22023';
  END IF;
  IF p_view_id IS NOT NULL THEN
    SELECT * INTO v_row FROM public.crm_table_named_views
     WHERE tenant_id = p_tenant_id AND table_id = p_table_id AND id = p_view_id::uuid
       AND (profile_id = p_profile_id OR is_system)
     FOR UPDATE;
    IF v_row.is_system THEN
      RAISE EXCEPTION 'system_view' USING ERRCODE = '42501';
    END IF;
    IF NOT FOUND OR v_row.updated_at IS DISTINCT FROM (p_settings ->> 'expectedUpdatedAt')::timestamptz THEN
      RAISE EXCEPTION 'view_changed' USING ERRCODE = 'PT409';
    END IF;
    v_definition := COALESCE(v_definition, v_row.settings);
  END IF;
  IF pg_catalog.octet_length(v_definition::text) > 65536
     OR v_definition -> 'version' IS DISTINCT FROM '1'::jsonb
     OR v_definition ->> 'viewType' IS DISTINCT FROM 'table'
     OR pg_catalog.jsonb_typeof(v_definition -> 'filters') IS DISTINCT FROM 'object'
     OR pg_catalog.jsonb_typeof(v_definition -> 'columns') IS DISTINCT FROM 'array'
     OR (v_definition ? 'keepVisible' AND pg_catalog.jsonb_typeof(v_definition -> 'keepVisible') IS DISTINCT FROM 'array')
     OR pg_catalog.jsonb_typeof(v_definition -> 'sort') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(v_definition -> 'sort') <> 1
     OR v_definition - ARRAY['version','viewType','columns','filters','sort','keepVisible'] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'invalid_view' USING ERRCODE = '22023';
  END IF;
  v_position := CASE WHEN p_settings ? 'position' THEN (p_settings ->> 'position')::integer ELSE v_row.position END;
  IF p_view_id IS NULL THEN
    -- Serialize writers of the same personal list before counting its slots.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      p_tenant_id::text || ':' || p_profile_id::text || ':' || p_table_id, 611));
    IF (SELECT count(*) FROM public.crm_table_named_views
         WHERE tenant_id = p_tenant_id AND profile_id = p_profile_id AND table_id = p_table_id) >= 100 THEN
      RAISE EXCEPTION 'view_limit' USING ERRCODE = 'PT409';
    END IF;
    INSERT INTO public.crm_table_named_views(tenant_id, profile_id, table_id, name, settings, position)
      VALUES (p_tenant_id, p_profile_id, p_table_id, btrim(p_name), v_definition, v_position)
      RETURNING * INTO v_row;
  ELSE
    UPDATE public.crm_table_named_views
       SET name = COALESCE(btrim(p_name), name), settings = v_definition, position = v_position,
           updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
     WHERE id = v_row.id AND tenant_id = p_tenant_id AND profile_id = p_profile_id
       AND table_id = p_table_id AND NOT is_system
     RETURNING * INTO STRICT v_row;
  END IF;
  IF p_is_default THEN
    PERFORM public.save_crm_user_table_preference(p_tenant_id, p_table_id, NULL, false, 1,
      jsonb_build_object('activeViewId',v_row.id));
  ELSIF p_is_default IS FALSE THEN
    UPDATE public.crm_table_user_preferences SET settings = settings - 'activeViewId', updated_at = clock_timestamp()
     WHERE tenant_id = p_tenant_id AND profile_id = p_profile_id AND table_id = p_table_id
       AND settings ->> 'activeViewId' = v_row.id::text;
  END IF;
  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION private.crm_table_ids(), private.seed_crm_party_views(uuid[]),
  private.crm_views_after_tenant_insert(), private.crm_views_before_tenant_delete(),
  private.write_crm_party_view(uuid,uuid,text,text,text,jsonb,boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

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

    IF p_table_id <> 'crm.giftHistory' AND NOT COALESCE(
        'admin.crm.manage' = ANY(authz.assignment_capabilities(v_assignment_id)), FALSE) THEN
        RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;

    actor_can_manage_defaults :=
        'crm.gift_history.manage_view_defaults' = ANY (authz.assignment_capabilities(v_assignment_id));

    IF p_table_id IS NULL OR NOT (p_table_id = ANY(private.crm_table_ids())) THEN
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

    IF p_table_id <> 'crm.giftHistory' THEN
        RETURN private.write_crm_party_view(p_tenant_id, v_actor_profile_id, p_table_id, NULL,
            p_name, p_settings, p_is_default);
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

    IF p_table_id <> 'crm.giftHistory' THEN
        IF p_view_id IS NULL THEN
            RAISE EXCEPTION 'view_changed' USING ERRCODE = 'PT409';
        END IF;
        RETURN private.write_crm_party_view(p_tenant_id, v_actor_profile_id, p_table_id, p_view_id,
            CASE WHEN p_name_is_set THEN p_name END, p_settings,
            CASE WHEN p_is_default_is_set THEN p_is_default END);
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

    IF p_table_id <> 'crm.giftHistory' THEN
        IF EXISTS (SELECT FROM public.crm_table_named_views
                   WHERE id = p_view_id::uuid AND tenant_id = p_tenant_id AND table_id = p_table_id AND is_system) THEN
            RAISE EXCEPTION 'system_view' USING ERRCODE = '42501';
        END IF;
        IF p_next_default_view_id IS NOT NULL THEN
            RAISE EXCEPTION 'invalid_view' USING ERRCODE = '22023';
        END IF;
        IF NOT EXISTS (SELECT FROM public.crm_table_named_views
                   WHERE id = p_view_id::uuid AND tenant_id = p_tenant_id AND table_id = p_table_id
                     AND profile_id = v_actor_profile_id FOR UPDATE) THEN
            RAISE EXCEPTION 'view_changed' USING ERRCODE = 'PT409';
        END IF;
        p_view_id := p_view_id::uuid::text;
    END IF;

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
    v_is_system boolean;
    v_view_id uuid;
BEGIN
    SELECT a.actor_profile_id, a.actor_can_manage_defaults
    INTO v_actor_profile_id, v_actor_can_manage_defaults
    FROM private.crm_table_preference_actor(p_tenant_id, p_table_id) AS a;

    IF p_table_id <> 'crm.giftHistory' THEN
        -- The gift command below provides the same per-list lock, patch and audit snapshots.
        -- A gift-history delegation does not grant access to organization-wide party choices.
        IF NOT COALESCE(v_actor_can_manage_defaults, false) THEN
            RAISE EXCEPTION 'Forbidden: requires crm.gift_history.manage_view_defaults' USING ERRCODE = '42501';
        END IF;
        IF p_pinned_action_id_is_set OR p_pinned_action_id IS NOT NULL
           OR p_schema_version IS DISTINCT FROM 1 OR jsonb_typeof(p_settings_patch) IS DISTINCT FROM 'object'
           OR NOT (p_settings_patch ? 'activeViewId') OR p_settings_patch - 'activeViewId' <> '{}'::jsonb THEN
            RAISE EXCEPTION 'invalid_view' USING ERRCODE = '22023';
        END IF;
        IF p_settings_patch ->> 'activeViewId' IS NOT NULL THEN
            v_view_id := (p_settings_patch ->> 'activeViewId')::uuid;
            SELECT is_system INTO v_is_system FROM public.crm_table_named_views
             WHERE tenant_id = p_tenant_id AND table_id = p_table_id AND id = v_view_id
               AND (is_system OR profile_id = v_actor_profile_id)
             FOR KEY SHARE;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'Active named view not found.' USING ERRCODE = 'P0002';
            ELSIF NOT v_is_system THEN
                RAISE EXCEPTION 'view_sharing_unavailable' USING ERRCODE = '42501';
            END IF;
        END IF;
        p_settings_patch := jsonb_build_object('activeViewId', v_view_id);
    END IF;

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

CREATE OR REPLACE FUNCTION public.save_crm_user_table_preference(p_tenant_id uuid, p_table_id text, p_pinned_action_id text, p_pinned_action_id_is_set boolean, p_schema_version integer, p_settings_patch jsonb)
 RETURNS public.crm_table_user_preferences
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_actor_profile_id UUID;
    v_view_id UUID;
    v_row public.crm_table_user_preferences;
BEGIN
    SELECT a.actor_profile_id
    INTO v_actor_profile_id
    FROM private.crm_table_preference_actor(p_tenant_id, p_table_id) AS a;

    IF p_table_id <> 'crm.giftHistory' THEN
        IF p_pinned_action_id_is_set OR jsonb_typeof(p_settings_patch) IS DISTINCT FROM 'object'
           OR NOT (p_settings_patch ? 'activeViewId') OR p_settings_patch - 'activeViewId' <> '{}'::jsonb THEN
            RAISE EXCEPTION 'invalid_view' USING ERRCODE = '22023';
        END IF;
        IF p_settings_patch ->> 'activeViewId' IS NOT NULL THEN
            v_view_id := (p_settings_patch ->> 'activeViewId')::uuid;
            PERFORM 1 FROM public.crm_table_named_views
              WHERE tenant_id = p_tenant_id AND table_id = p_table_id AND id = v_view_id
                AND (profile_id = v_actor_profile_id OR is_system)
              FOR KEY SHARE;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'Active named view not found.' USING ERRCODE = 'P0002';
            END IF;
        END IF;
        INSERT INTO public.crm_table_user_preferences (tenant_id, profile_id, table_id, settings)
          VALUES (p_tenant_id, v_actor_profile_id, p_table_id,
            jsonb_strip_nulls(jsonb_build_object('activeViewId', v_view_id)))
          ON CONFLICT (tenant_id, profile_id, table_id)
          DO UPDATE SET settings = EXCLUDED.settings, updated_at = clock_timestamp()
          RETURNING * INTO v_row;
        RETURN v_row;
    END IF;

    RETURN private.save_crm_user_table_preference(
        p_tenant_id,
        v_actor_profile_id,
        p_table_id,
        p_pinned_action_id,
        p_pinned_action_id_is_set,
        p_schema_version,
        p_settings_patch
    );
END;
$function$;

NOTIFY pgrst, 'reload schema';
COMMIT;
