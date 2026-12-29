-- Down: rollback_20270357472110_al570_organization_commands.sql
-- Recovery. A second run fails at CREATE FUNCTION (42723). Check for commit with
--   SELECT EXISTS (SELECT FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.set_crm_party_kind(uuid,uuid[],text,text)'));
-- If present, reconcile the ledger. Otherwise retry the file.
-- Rollback preserves facts, audit history and the wider field vocabulary.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.crm_audit_events VALIDATE CONSTRAINT crm_audit_events_fields_check;
GRANT INSERT (tenant_id, id, org_type, legal_name, ein, is_matching_gift_company) ON public.org_profiles TO tenant_guard;

CREATE FUNCTION tenant_guard.organization_patch(p_values jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_name text := private.crm_name_text(p_values ->> 'name');
  v_legal text := private.normalize_safety_text(p_values ->> 'legal_name');
BEGIN
  IF jsonb_typeof(p_values) IS DISTINCT FROM 'object' OR p_values = '{}'
     OR p_values - ARRAY['name','org_type','legal_name','ein','is_matching_gift_company'] <> '{}'
     OR (p_values ? 'name' AND (jsonb_typeof(p_values -> 'name') <> 'string' OR v_name IS NULL OR char_length(v_name) NOT BETWEEN 1 AND 200))
     OR p_values ->> 'org_type' NOT IN ('church','school','foundation','business','daf_sponsor','partner','agency')
     OR jsonb_typeof(p_values -> 'legal_name') NOT IN ('string','null') OR char_length(v_legal) > 200
     OR jsonb_typeof(p_values -> 'ein') NOT IN ('string','null') OR p_values ->> 'ein' !~ '^[0-9]{2}-?[0-9]{7}$'
     OR jsonb_typeof(p_values -> 'is_matching_gift_company') <> 'boolean' THEN
    RETURN NULL;
  END IF;
  IF p_values ? 'name' THEN
    p_values := (p_values - 'name') || jsonb_build_object('display_name',v_name);
  END IF;
  IF p_values ? 'legal_name' THEN p_values := p_values || jsonb_build_object('legal_name',v_legal); END IF;
  IF p_values ? 'ein' THEN p_values := p_values || jsonb_build_object('ein',replace(p_values ->> 'ein','-','')); END IF;
  RETURN p_values;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.organization_patch(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.organization_patch(jsonb) TO tenant_guard;

CREATE FUNCTION tenant_guard.organization_values(p_values jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_keys text[] := ARRAY['email','phone','address_street','address_street2','address_city','address_state','address_zip','address_country'];
  v_profile jsonb;
  v_contact jsonb;
BEGIN
  IF jsonb_typeof(p_values) IS DISTINCT FROM 'object' OR NOT p_values ? 'name' THEN RETURN NULL; END IF;
  v_profile := tenant_guard.organization_patch(p_values - v_keys);
  IF v_profile IS NULL THEN RETURN NULL; END IF;
  SELECT private.crm_person_values(COALESCE(jsonb_agg(jsonb_build_object('field',key,'value',value)),'[]'))
    INTO v_contact FROM pg_catalog.jsonb_each(p_values) WHERE key = ANY(v_keys);
  IF v_contact -> 'refused' IS DISTINCT FROM '[]'::jsonb THEN RETURN NULL; END IF;
  RETURN '{"org_type":null,"legal_name":null,"ein":null,"is_matching_gift_company":false}'::jsonb
    || v_profile || (v_contact -> 'person');
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.organization_values(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.organization_values(jsonb) TO tenant_guard;

CREATE FUNCTION tenant_guard.organization_donor_type(p_type text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT COALESCE(tenant_guard.stored_organization_type(p_type),'organization');
$$;
REVOKE ALL ON FUNCTION tenant_guard.organization_donor_type(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.organization_donor_type(text) TO tenant_guard;

-- Like insert_crm_donor, keep the e-mail column out of the guard's grants.
CREATE FUNCTION private.insert_crm_organization_donor(
  p_tenant_id uuid, p_party_id uuid, p_name text, p_email text, p_phone text, p_address jsonb,
  p_type text, p_organization text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);
  INSERT INTO public.donors (tenant_id,party_id,name,email,phone,address,type,organization)
  VALUES (p_tenant_id,p_party_id,p_name,p_email,p_phone,p_address,p_type,p_organization);
END;
$$;
REVOKE ALL ON FUNCTION private.insert_crm_organization_donor(uuid, uuid, text, text, text, jsonb, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.insert_crm_organization_donor(uuid, uuid, text, text, text, jsonb, text, text) TO tenant_guard;

CREATE FUNCTION tenant_guard.create_organization(
  p_tenant_id uuid, p_identity text, p_actor_profile_id uuid, p_source_surface text, p_organization jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_answer jsonb;
  v_id uuid;
  v_email text := p_organization ->> 'email';
  v_name text := p_organization ->> 'display_name';
  v_type text := p_organization ->> 'org_type';
  v_legal text := p_organization ->> 'legal_name';
  v_constraint text;
BEGIN
  IF p_actor_profile_id IS NULL THEN RAISE insufficient_privilege; END IF;
  v_answer := tenant_guard.party_receipt_answer(p_tenant_id,p_identity,p_organization,'organizationId');
  IF v_answer IS NOT NULL THEN RETURN v_answer; END IF;
  IF v_email IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('donor_email_writer'),hashtext(p_tenant_id::text || ':' || private.crm_email_key(v_email)));
    IF private.crm_address_now(p_tenant_id,v_email,NULL,NULL,NULL) <> 'free' THEN
      RETURN '{"outcome":"refused","code":"email_taken"}'::jsonb;
    END IF;
  END IF;
  BEGIN
    INSERT INTO public.parties (tenant_id,display_name,party_kind,party_kind_source)
    VALUES (p_tenant_id,v_name,'org',CASE WHEN p_identity LIKE 'import/%' THEN 'import' ELSE 'staff' END)
    RETURNING id INTO v_id;
    INSERT INTO public.org_profiles (tenant_id,id,org_type,legal_name,ein,is_matching_gift_company)
    VALUES (p_tenant_id,v_id,v_type,v_legal,p_organization ->> 'ein',(p_organization ->> 'is_matching_gift_company')::boolean);
    PERFORM private.insert_crm_organization_donor(p_tenant_id,v_id,v_name,v_email,p_organization ->> 'phone',
      NULLIF(jsonb_strip_nulls(jsonb_build_object(
        'street',p_organization -> 'address_street','street2',p_organization -> 'address_street2',
        'city',p_organization -> 'address_city','state',p_organization -> 'address_state',
        'zip',p_organization -> 'address_zip','country',p_organization -> 'address_country')),'{}'),
      tenant_guard.organization_donor_type(v_type),v_legal);
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint IS DISTINCT FROM 'donors_tenant_email_normalized_uidx' THEN RAISE; END IF;
    RETURN '{"outcome":"refused","code":"email_taken"}'::jsonb;
  END;
  PERFORM tenant_guard.party_audit(p_tenant_id,p_actor_profile_id,p_source_surface,'organization.create',v_id,NULL,p_organization);
  INSERT INTO public.crm_person_receipts (tenant_id,identity,values_digest,party_id)
  VALUES (p_tenant_id,p_identity,encode(sha256(convert_to(p_organization::text,'UTF8')),'hex'),v_id);
  RETURN jsonb_build_object('outcome','added','organizationId',v_id,'repeated',false,'state','present');
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.create_organization(uuid, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_organization(uuid, text, uuid, text, jsonb) TO tenant_guard;

CREATE FUNCTION tenant_guard.create_crm_organization(p_tenant_id uuid, p_operation_id uuid, p_organization jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_values jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');
  v_values := tenant_guard.organization_values(p_organization);
  IF p_operation_id IS NULL OR v_values IS NULL THEN
    RETURN '{"outcome":"refused","code":"value_not_accepted"}'::jsonb;
  END IF;
  RETURN tenant_guard.create_organization(v_ctx.tenant_id,'crm/' || p_operation_id,private.caller_profile_id(),'crm_record',v_values);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.create_crm_organization(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_crm_organization(uuid, uuid, jsonb) TO authenticated;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.create_crm_organization(uuid, uuid, jsonb) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_crm_organization(p_tenant_id uuid, p_operation_id uuid, p_organization jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.create_crm_organization(p_tenant_id, p_operation_id, p_organization);
$$;
REVOKE ALL ON FUNCTION public.create_crm_organization(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_crm_organization(uuid, uuid, jsonb) TO authenticated;

GRANT SELECT (tenant_id, id, org_type, legal_name, ein, is_matching_gift_company), UPDATE (org_type, legal_name, ein, is_matching_gift_company, updated_at) ON public.org_profiles TO tenant_guard;

CREATE FUNCTION tenant_guard.update_crm_organization(p_tenant_id uuid, p_organization_id uuid, p_values jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_patch jsonb;
  v_copy jsonb;
  v_mirror jsonb;
  v_fields jsonb;
  v_before jsonb;
  v_after jsonb;
  v_code text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');
  v_patch := tenant_guard.organization_patch(p_values);
  IF p_organization_id IS NULL OR v_patch IS NULL THEN
    RETURN '{"outcome":"refused","code":"value_not_accepted"}'::jsonb;
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Organization updates require read committed' USING ERRCODE = '25001';
  END IF;
  PERFORM tenant_guard.lock_crm_parties(p_tenant_id,ARRAY[p_organization_id]);
  v_code := tenant_guard.party_problem(p_tenant_id,p_organization_id,'org');
  IF v_code IS NOT NULL THEN RETURN jsonb_build_object('outcome','refused','code',v_code); END IF;
  -- Lock the donor before a party or profile edit can touch its import binding.
  SELECT jsonb_build_object('display_name',name,'org_type',type,'legal_name',organization)
    INTO v_copy FROM public.donors
   WHERE tenant_id = p_tenant_id AND party_id = p_organization_id FOR UPDATE;
  SELECT jsonb_build_object('display_name',p.display_name,'org_type',o.org_type,'legal_name',o.legal_name,
      'ein',o.ein,'is_matching_gift_company',o.is_matching_gift_company)
    INTO v_before FROM public.org_profiles o JOIN public.parties p USING (tenant_id,id)
   WHERE o.tenant_id = p_tenant_id AND o.id = p_organization_id;
  IF NOT FOUND THEN RETURN '{"outcome":"refused","code":"not_found"}'::jsonb; END IF;
  IF v_copy IS NOT NULL THEN
    v_mirror := v_patch - ARRAY['ein','is_matching_gift_company'];
    IF v_mirror ? 'org_type' THEN
      v_mirror := v_mirror || jsonb_build_object('org_type',tenant_guard.organization_donor_type(v_patch ->> 'org_type'));
    END IF;
    v_mirror := tenant_guard.party_changes(v_copy,v_mirror);
  END IF;
  v_patch := tenant_guard.party_changes(v_before,v_patch);
  IF v_patch IS NULL AND v_mirror IS NULL THEN RETURN '{"outcome":"unchanged"}'::jsonb; END IF;
  v_after := v_before || v_patch;
  IF v_patch ? 'display_name' THEN
    UPDATE public.parties SET display_name = v_after ->> 'display_name', updated_at = clock_timestamp()
     WHERE tenant_id = p_tenant_id AND id = p_organization_id;
  END IF;
  IF v_patch - 'display_name' <> '{}' THEN
    UPDATE public.org_profiles SET org_type = v_after ->> 'org_type', legal_name = v_after ->> 'legal_name',
      ein = v_after ->> 'ein', is_matching_gift_company = (v_after ->> 'is_matching_gift_company')::boolean,
      updated_at = clock_timestamp()
     WHERE tenant_id = p_tenant_id AND id = p_organization_id;
  END IF;
  IF v_mirror IS NOT NULL THEN
    UPDATE public.donors
       SET name = COALESCE(v_mirror ->> 'display_name',name),
           type = COALESCE(v_mirror ->> 'org_type',type),
           organization = CASE WHEN v_mirror ? 'legal_name' THEN v_mirror ->> 'legal_name' ELSE organization END,
           updated_at = clock_timestamp()
     WHERE tenant_id = p_tenant_id AND party_id = p_organization_id;
  END IF;

  -- For copy-only repairs keep the actual donor values. A profile change takes precedence.
  v_fields := COALESCE(v_mirror,'{}') || COALESCE(v_patch,'{}');
  PERFORM tenant_guard.party_audit(p_tenant_id,private.caller_profile_id(),'crm_record','organization.update',p_organization_id,
    (SELECT jsonb_object_agg(k,CASE WHEN v_patch ? k THEN v_before -> k ELSE v_copy -> k END)
       FROM pg_catalog.jsonb_object_keys(v_fields) k),v_fields);
  RETURN '{"outcome":"changed"}'::jsonb;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.update_crm_organization(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.update_crm_organization(uuid, uuid, jsonb) TO authenticated;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.update_crm_organization(uuid, uuid, jsonb) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.update_crm_organization(p_tenant_id uuid, p_organization_id uuid, p_values jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.update_crm_organization(p_tenant_id, p_organization_id, p_values);
$$;
REVOKE ALL ON FUNCTION public.update_crm_organization(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_crm_organization(uuid, uuid, jsonb) TO authenticated;

GRANT SELECT (tenant_id, id, org_party_id, contact_party_id, started_at, ended_at), INSERT (tenant_id, org_party_id, contact_party_id, started_at) ON public.org_contacts TO tenant_guard;

CREATE FUNCTION tenant_guard.add_crm_organization_contact(
  p_tenant_id uuid, p_organization_id uuid, p_person_id uuid, p_started_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor uuid;
  v_code text;
  v_id uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');
  IF p_organization_id IS NULL OR p_person_id IS NULL OR NOT isfinite(p_started_at) OR p_started_at > clock_timestamp() THEN
    RETURN '{"outcome":"refused","code":"value_not_accepted"}'::jsonb;
  END IF;
  PERFORM tenant_guard.lock_crm_parties(p_tenant_id,ARRAY[p_organization_id,p_person_id]);
  v_code := tenant_guard.party_problem(p_tenant_id,p_organization_id,'org');
  IF v_code IS NOT NULL THEN RETURN jsonb_build_object('outcome','refused','code',v_code); END IF;
  IF NOT EXISTS (SELECT FROM public.org_profiles WHERE tenant_id = p_tenant_id AND id = p_organization_id) THEN
    RETURN '{"outcome":"refused","code":"not_found"}'::jsonb;
  END IF;
  v_code := tenant_guard.party_problem(p_tenant_id,p_person_id,'person');
  IF v_code IS NOT NULL THEN
    RETURN jsonb_build_object('outcome','refused','code',v_code,'personId',p_person_id);
  END IF;
  SELECT id INTO v_id FROM public.org_contacts
   WHERE tenant_id = p_tenant_id AND org_party_id = p_organization_id AND contact_party_id = p_person_id AND ended_at IS NULL;
  IF FOUND THEN RETURN jsonb_build_object('outcome','unchanged','contactId',v_id); END IF;

  v_actor := private.caller_profile_id();
  p_started_at := COALESCE(p_started_at,clock_timestamp());
  PERFORM tenant_guard.document_person(p_tenant_id,p_person_id,'staff',v_actor,'crm_record');
  INSERT INTO public.org_contacts (tenant_id,org_party_id,contact_party_id,started_at)
  VALUES (p_tenant_id,p_organization_id,p_person_id,p_started_at) RETURNING id INTO v_id;
  PERFORM tenant_guard.party_audit(p_tenant_id,v_actor,'crm_record','organization.contact_add',v_id,NULL,
    jsonb_build_object('org_party_id',p_organization_id,'contact_party_id',p_person_id,'started_at',p_started_at));
  RETURN jsonb_build_object('outcome','added','contactId',v_id);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.add_crm_organization_contact(uuid, uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.add_crm_organization_contact(uuid, uuid, uuid, timestamptz) TO authenticated;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.add_crm_organization_contact(uuid, uuid, uuid, timestamptz) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.add_crm_organization_contact(
  p_tenant_id uuid, p_organization_id uuid, p_person_id uuid, p_started_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.add_crm_organization_contact(p_tenant_id, p_organization_id, p_person_id, p_started_at);
$$;
REVOKE ALL ON FUNCTION public.add_crm_organization_contact(uuid, uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_crm_organization_contact(uuid, uuid, uuid, timestamptz) TO authenticated;

GRANT UPDATE (ended_at, updated_at) ON public.org_contacts TO tenant_guard;

CREATE FUNCTION tenant_guard.end_crm_organization_contact(
  p_tenant_id uuid, p_contact_id uuid, p_ended_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_org uuid;
  v_person uuid;
  v_row record;
  v_actor uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');
  IF p_contact_id IS NULL OR NOT isfinite(p_ended_at) OR p_ended_at > clock_timestamp() THEN
    RETURN '{"outcome":"refused","code":"value_not_accepted"}'::jsonb;
  END IF;
  SELECT org_party_id, contact_party_id INTO v_org, v_person FROM public.org_contacts
   WHERE tenant_id = p_tenant_id AND id = p_contact_id;
  IF NOT FOUND THEN RETURN '{"outcome":"refused","code":"not_found"}'::jsonb; END IF;
  PERFORM tenant_guard.lock_crm_parties(p_tenant_id,ARRAY[v_org,v_person]);
  SELECT started_at, ended_at INTO v_row FROM public.org_contacts
   WHERE tenant_id = p_tenant_id AND id = p_contact_id
     AND org_party_id = v_org AND contact_party_id = v_person FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"outcome":"refused","code":"not_found"}'::jsonb; END IF;
  IF v_row.ended_at IS NOT NULL THEN RETURN '{"outcome":"unchanged"}'::jsonb; END IF;
  p_ended_at := COALESCE(p_ended_at,clock_timestamp());
  IF p_ended_at <= v_row.started_at THEN RETURN '{"outcome":"refused","code":"value_not_accepted"}'::jsonb; END IF;

  v_actor := private.caller_profile_id();
  UPDATE public.org_contacts SET ended_at = p_ended_at, updated_at = clock_timestamp()
   WHERE tenant_id = p_tenant_id AND id = p_contact_id;
  PERFORM tenant_guard.party_audit(p_tenant_id,v_actor,'crm_record','organization.contact_end',p_contact_id,
    '{"ended_at":null}',jsonb_build_object('ended_at',p_ended_at));
  RETURN '{"outcome":"changed"}'::jsonb;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.end_crm_organization_contact(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.end_crm_organization_contact(uuid, uuid, timestamptz) TO authenticated;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.end_crm_organization_contact(uuid, uuid, timestamptz) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.end_crm_organization_contact(
  p_tenant_id uuid, p_contact_id uuid, p_ended_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.end_crm_organization_contact(p_tenant_id, p_contact_id, p_ended_at);
$$;
REVOKE ALL ON FUNCTION public.end_crm_organization_contact(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.end_crm_organization_contact(uuid, uuid, timestamptz) TO authenticated;

CREATE FUNCTION tenant_guard.set_crm_party_kind(
  p_tenant_id uuid, p_party_ids uuid[], p_kind text, p_org_type text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor uuid;
  v_id uuid;
  v_code text;
  v_kind text;
  v_stored text;
  v_type text;
  v_legal text;
  v_before jsonb;
  v_after jsonb;
  v_result jsonb;
  v_records jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');
  IF p_kind IS NULL OR p_kind NOT IN ('person','org')
     OR (p_org_type IS NOT NULL AND (p_kind <> 'org' OR p_org_type NOT IN
         ('church','school','foundation','business','daf_sponsor','partner','agency')))
     OR p_party_ids IS NULL OR array_ndims(p_party_ids) <> 1 OR cardinality(p_party_ids) NOT BETWEEN 1 AND 100
     OR (SELECT count(DISTINCT id) FROM pg_catalog.unnest(p_party_ids) id) <> cardinality(p_party_ids) THEN
    RETURN '{"outcome":"refused","code":"value_not_accepted"}'::jsonb;
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Party kind classification requires read committed' USING ERRCODE = '25001';
  END IF;
  PERFORM tenant_guard.lock_crm_parties(p_tenant_id,p_party_ids);
  v_actor := private.caller_profile_id();
  v_records := '[]';
  FOREACH v_id IN ARRAY p_party_ids LOOP
    v_code := tenant_guard.party_problem(p_tenant_id,v_id,NULL);
    SELECT party_kind INTO v_kind FROM public.parties WHERE tenant_id = p_tenant_id AND id = v_id;
    IF v_code IS NOT NULL THEN
      v_result := jsonb_build_object('outcome','refused','code',v_code);
    ELSIF v_kind = p_kind THEN
      v_result := '{"outcome":"unchanged"}';
    ELSIF v_kind IS NOT NULL OR (p_kind = 'org' AND EXISTS (
      SELECT FROM public.missionaries WHERE tenant_id = p_tenant_id AND party_id = v_id)) THEN
      v_result := '{"outcome":"refused","code":"kind_is_set"}';
    ELSE
      -- The first change to an imported party also locks its import binding.
      SELECT type, NULLIF(btrim(organization),'') INTO v_stored, v_legal FROM public.donors
       WHERE tenant_id = p_tenant_id AND party_id = v_id FOR UPDATE;
      v_before := '{"party_kind":null}';
      v_after := jsonb_build_object('party_kind',p_kind);
      IF p_kind = 'org' THEN
        v_type := COALESCE(p_org_type,NULLIF(private.donor_organization_evidence(p_tenant_id,v_id),'organization'));
        v_after := v_after || jsonb_build_object('org_type',v_type,'legal_name',v_legal);
      ELSE
        IF tenant_guard.stored_organization_type(v_stored) IS NOT NULL THEN
          v_before := v_before || jsonb_build_object('org_type',v_stored);
          v_after := v_after || '{"org_type":null}'::jsonb;
        END IF;
        v_type := NULL;
        v_legal := NULL;
      END IF;

      PERFORM private.record_party_kind(p_tenant_id,v_id,p_kind,'staff',v_type,v_legal);
      UPDATE public.parties SET updated_at = clock_timestamp() WHERE tenant_id = p_tenant_id AND id = v_id;
      IF p_kind = 'org' THEN
        UPDATE public.donors SET type = tenant_guard.organization_donor_type(v_type),
          organization = v_legal, updated_at = clock_timestamp()
         WHERE tenant_id = p_tenant_id AND party_id = v_id
           AND (type,organization) IS DISTINCT FROM (tenant_guard.organization_donor_type(v_type),v_legal);
      ELSE
        UPDATE public.donors SET type = 'individual', updated_at = clock_timestamp()
         WHERE tenant_id = p_tenant_id AND party_id = v_id AND type IS DISTINCT FROM 'individual';
      END IF;
      PERFORM tenant_guard.party_audit(p_tenant_id,v_actor,'crm_list','party.kind_set',v_id,v_before,v_after);
      v_result := '{"outcome":"changed"}';
    END IF;
    v_records := v_records || (jsonb_build_object('partyId',v_id) || v_result);
  END LOOP;
  RETURN jsonb_build_object('outcome','done','records',v_records);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.set_crm_party_kind(uuid, uuid[], text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_crm_party_kind(uuid, uuid[], text, text) TO authenticated;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.set_crm_party_kind(uuid, uuid[], text, text) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_crm_party_kind(
  p_tenant_id uuid, p_party_ids uuid[], p_kind text, p_org_type text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.set_crm_party_kind(p_tenant_id, p_party_ids, p_kind, p_org_type);
$$;
REVOKE ALL ON FUNCTION public.set_crm_party_kind(uuid, uuid[], text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_crm_party_kind(uuid, uuid[], text, text) TO authenticated;

COMMIT;
