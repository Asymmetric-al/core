-- Down: rollback_20270357472100_al570_household_commands.sql
-- Recovery. A second run fails at CREATE FUNCTION (42723). Check for commit with
--   SELECT EXISTS (SELECT FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.create_crm_household(uuid,uuid,jsonb)'));
-- If present, reconcile the ledger. Otherwise retry the file.
-- Rollback preserves facts, audit history and the wider field vocabulary.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.crm_audit_events DROP CONSTRAINT crm_audit_events_fields_check,
  ADD CONSTRAINT crm_audit_events_fields_check CHECK (
    pg_catalog.cardinality(changed_fields) > 0 AND pg_catalog.array_ndims(changed_fields) = 1
    AND pg_catalog.array_position(changed_fields, NULL) IS NULL
    AND changed_fields <@ ARRAY[
      'first_name','last_name','email','phone','address_street','address_street2','address_city','address_state','address_zip','address_country','body',
      'display_name','party_kind','org_type','legal_name','ein','is_matching_gift_company',
      'household_id','head_party_id','member_party_id','role','include_in_name','include_in_greeting',
      'org_party_id','contact_party_id','started_at','ended_at',
      'relationship_type','from_party_id','to_party_id','relationship_role','is_primary']
  ) NOT VALID;

GRANT INSERT (tenant_id, display_name, party_kind, party_kind_source), UPDATE (party_kind, party_kind_source) ON public.parties TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.record_party_kind(uuid, uuid, text, text, text, text) TO tenant_guard;
GRANT SELECT (tenant_id, id, head_party_id, include_in_name, include_in_greeting), INSERT (tenant_id, id, head_party_id, include_in_name, include_in_greeting) ON public.households TO tenant_guard;
GRANT SELECT (tenant_id, id, household_id, member_party_id, started_at, ended_at), INSERT (tenant_id, household_id, member_party_id, role, include_in_name, include_in_greeting, started_at) ON public.household_members TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_person(p_tenant_id uuid, p_identity text, p_actor_profile_id uuid, p_source_surface text, p_person jsonb, p_separate_from uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_name text := pg_catalog.concat_ws(' ', p_person ->> 'first_name', p_person ->> 'last_name');
  v_typed_email text := p_person ->> 'typed_email';
  v_written jsonb;
  v_address text;
  v_party uuid;
  v_event uuid := pg_catalog.gen_random_uuid();
  v_constraint text;
BEGIN
  IF p_actor_profile_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: a person is created for a known person' USING ERRCODE = '42501';
  END IF;

  IF p_source_surface = 'api' AND NOT (p_person ? 'typed_email') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  p_person := p_person - 'typed_email';
  v_written := p_person;

  -- Settlement takes the same lock before it looks for the person of an address.
  IF p_person ? 'email' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('donor_email_writer'),
      pg_catalog.hashtext(p_tenant_id::text || ':' || private.crm_email_key(p_person ->> 'email')));

    v_address := private.crm_address_now(
      p_tenant_id, v_typed_email, p_person ->> 'first_name', p_person ->> 'last_name', p_separate_from);

    IF v_address IN ('changed_since_check', 'email_taken') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', v_address);
    END IF;

    IF v_address = 'left_out' THEN
      v_written := p_person - 'email';
    END IF;
  END IF;

  BEGIN
    v_party := public.donor_party_for_insert(p_tenant_id, NULL, v_name, NULL);

    PERFORM private.record_party_kind(
      p_tenant_id, v_party, 'person',
      CASE WHEN p_identity LIKE 'import/%' THEN 'import' ELSE 'staff' END, NULL, NULL);

    PERFORM private.insert_crm_donor(
      p_tenant_id,
      v_party,
      v_name,
      v_written ->> 'email',
      p_person ->> 'phone',
      NULLIF(
        pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
          'street', p_person -> 'address_street',
          'street2', p_person -> 'address_street2',
          'city', p_person -> 'address_city',
          'state', p_person -> 'address_state',
          'zip', p_person -> 'address_zip',
          'country', p_person -> 'address_country')),
        '{}'::jsonb));
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;

    IF v_constraint IS DISTINCT FROM 'donors_tenant_email_normalized_uidx' THEN
      RAISE;
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'email_taken');
  END;

  -- Only actual fields belong to the permanent change. A phone's country is input context.
  -- Keep the omission as a field name even when the separate values have been erased.
  WITH event AS (
    INSERT INTO public.crm_audit_events
      (tenant_id, id, actor_profile_id, actor_kind, operation, resource_type, resource_id, source_surface, changed_fields, left_out)
    VALUES (p_tenant_id, v_event, p_actor_profile_id, 'human', 'person.create', 'party', v_party, p_source_surface,
            ARRAY(SELECT k.field FROM pg_catalog.jsonb_object_keys(v_written - 'phone_country') AS k (field)
                   ORDER BY k.field COLLATE "C"),
            CASE WHEN v_address = 'left_out' THEN ARRAY['email'] ELSE ARRAY[]::text[] END)
    RETURNING 1
  )
  INSERT INTO private.crm_audit_values (tenant_id, event_id, after_snapshot)
  SELECT p_tenant_id, v_event, v_written
    FROM event;

  IF v_address = 'left_out' THEN
    INSERT INTO public.crm_shared_mailboxes (tenant_id, party_id, email_normalized, identity)
    VALUES (p_tenant_id, v_party, private.crm_email_key(p_person ->> 'email'), p_identity);
  END IF;

  -- Activity event (#617): the record_created row of crm_activity_events belongs here, in this
  -- transaction, once that table exists.

  INSERT INTO public.crm_person_receipts (tenant_id, identity, values_digest, separation_digest, party_id)
  VALUES (
    p_tenant_id,
    p_identity,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_person::text, 'UTF8')), 'hex'),
    private.crm_separation_digest(p_separate_from),
    v_party);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'added', 'personId', v_party, 'repeated', false, 'state', 'present')
    || CASE WHEN v_address = 'left_out' THEN '{"leftOut": ["email"]}'::jsonb ELSE '{}'::jsonb END;
END;
$function$;

CREATE FUNCTION tenant_guard.party_audit(
  p_tenant_id uuid, p_actor uuid, p_surface text, p_operation text, p_id uuid,
  p_before jsonb, p_after jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_event uuid := pg_catalog.gen_random_uuid();
  v_fields text[];
BEGIN
  SELECT array_agg(k ORDER BY k COLLATE "C") INTO v_fields
    FROM pg_catalog.jsonb_object_keys(p_after) k;
  INSERT INTO public.crm_audit_events
    (tenant_id, id, actor_profile_id, actor_kind, operation, resource_type, resource_id, source_surface, changed_fields)
  VALUES (p_tenant_id, v_event, p_actor, 'human', p_operation,
    CASE WHEN p_operation IN ('household.member_add','household.member_end','organization.contact_add','organization.contact_end')
         THEN 'relationship' ELSE 'party' END, p_id, p_surface, v_fields);
  INSERT INTO private.crm_audit_values (tenant_id, event_id, before_snapshot, after_snapshot)
  VALUES (p_tenant_id, v_event, p_before, p_after);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.party_audit(uuid, uuid, text, text, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.party_audit(uuid, uuid, text, text, uuid, jsonb, jsonb) TO tenant_guard;

-- Hold the complete set before checking a kind, a lifecycle or an open relationship.
CREATE FUNCTION tenant_guard.lock_crm_parties(p_tenant_id uuid, p_ids uuid[])
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT p.id FROM public.parties p
   WHERE p.tenant_id = p_tenant_id AND p.id = ANY(p_ids)
   ORDER BY EXISTS (SELECT FROM public.missionaries m
                     WHERE m.tenant_id = p.tenant_id AND m.party_id = p.id), p.id
   FOR UPDATE OF p;
$$;
REVOKE ALL ON FUNCTION tenant_guard.lock_crm_parties(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lock_crm_parties(uuid, uuid[]) TO tenant_guard;

-- The same stored words and normalization as private.fill_party_kinds.
CREATE FUNCTION tenant_guard.stored_organization_type(p_type text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN word IN ('church','foundation','organization') THEN word END
    FROM (SELECT lower(btrim(p_type)) AS word) normalized;
$$;
REVOKE ALL ON FUNCTION tenant_guard.stored_organization_type(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stored_organization_type(text) TO tenant_guard;

-- Creation-time organization evidence from a party's donor row, matching private.fill_party_kinds.
CREATE FUNCTION private.donor_organization_evidence(p_tenant_id uuid, p_party_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_donor record;
  v_word text;
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);
  SELECT d.id, d.type, d.import_batch_id INTO v_donor
    FROM public.donors d
   WHERE d.tenant_id = p_tenant_id AND d.party_id = p_party_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_donor.import_batch_id IS NOT NULL THEN
    SELECT private.import_donor_type(b) INTO v_word
      FROM private.import_bindings b
     WHERE (b.tenant_id, b.party_id, b.batch_id, b.target_id) =
           (p_tenant_id, p_party_id, v_donor.import_batch_id, v_donor.id)
       AND b.kind = 'donor'
     ORDER BY b.row_no LIMIT 1;
  ELSIF EXISTS (
    SELECT FROM private.party_kind_donor_exclusions e
     WHERE e.tenant_id = p_tenant_id AND e.donor_id = v_donor.id
  ) THEN
    RETURN NULL;
  ELSE
    v_word := lower(btrim(v_donor.type));
  END IF;
  RETURN CASE WHEN v_word IN ('church','foundation','organization') THEN v_word END;
END;
$$;
REVOKE ALL ON FUNCTION private.donor_organization_evidence(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.donor_organization_evidence(uuid, uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.party_problem(p_tenant_id uuid, p_id uuid, p_kind text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_kind text;
  v_closed boolean;
BEGIN
  SELECT party_kind, merged_into_party_id IS NOT NULL OR lifecycle_status = 'archived' OR import_archived_at IS NOT NULL
    INTO v_kind, v_closed FROM public.parties WHERE tenant_id = p_tenant_id AND id = p_id;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_closed THEN RETURN 'record_closed'; END IF;
  IF p_kind = 'person' AND v_kind <> 'person' THEN RETURN 'not_a_person'; END IF;
  IF p_kind = 'person' AND v_kind IS NULL THEN
    PERFORM FROM public.donors WHERE tenant_id = p_tenant_id AND party_id = p_id FOR UPDATE;
    IF private.donor_organization_evidence(p_tenant_id, p_id) IS NOT NULL THEN RETURN 'not_a_person'; END IF;
  END IF;
  IF p_kind = 'household' AND v_kind IS DISTINCT FROM 'household' THEN RETURN 'not_a_household'; END IF;
  IF p_kind = 'org' AND v_kind IS DISTINCT FROM 'org' THEN RETURN 'not_an_organization'; END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.party_problem(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.party_problem(uuid, uuid, text) TO tenant_guard;

CREATE FUNCTION tenant_guard.document_person(
  p_tenant_id uuid, p_id uuid, p_source text, p_actor uuid, p_surface text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT FROM public.parties WHERE tenant_id = p_tenant_id AND id = p_id AND party_kind IS NULL) THEN
    PERFORM private.record_party_kind(p_tenant_id, p_id, 'person', p_source, NULL, NULL);
    UPDATE public.parties SET updated_at = clock_timestamp() WHERE tenant_id = p_tenant_id AND id = p_id;
    PERFORM tenant_guard.party_audit(p_tenant_id, p_actor, p_surface, 'party.kind_set', p_id,
      '{"party_kind":null}', '{"party_kind":"person"}');
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.document_person(uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.document_person(uuid, uuid, text, uuid, text) TO tenant_guard;

CREATE FUNCTION tenant_guard.household_values(p_values jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' SET timezone = 'UTC'
AS $$
DECLARE
  v_name text := private.crm_name_text(p_values ->> 'name');
  v_head uuid;
  v_member jsonb;
  v_person uuid;
  v_start timestamptz;
  v_members jsonb := '[]';
  v_seen uuid[] := '{}';
BEGIN
  IF jsonb_typeof(p_values) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_values -> 'name') IS DISTINCT FROM 'string'
     OR v_name IS NULL OR char_length(v_name) NOT BETWEEN 1 AND 200
     OR jsonb_typeof(p_values -> 'head_party_id') NOT IN ('string','null')
     OR jsonb_typeof(p_values -> 'members') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_values -> 'include_in_name') <> 'boolean'
     OR jsonb_typeof(p_values -> 'include_in_greeting') <> 'boolean'
     OR p_values - ARRAY['name','head_party_id','include_in_name','include_in_greeting','members'] <> '{}'::jsonb THEN
    RETURN NULL;
  END IF;
  IF jsonb_array_length(p_values -> 'members') NOT BETWEEN 1 AND 50 THEN RETURN NULL; END IF;
  v_head := (p_values ->> 'head_party_id')::uuid;
  FOR v_member IN SELECT value FROM pg_catalog.jsonb_array_elements(p_values -> 'members') LOOP
    IF jsonb_typeof(v_member) <> 'object'
       OR jsonb_typeof(v_member -> 'party_id') IS DISTINCT FROM 'string'
       OR v_member ->> 'role' NOT IN ('spouse','partner','child')
       OR jsonb_typeof(v_member -> 'include_in_name') <> 'boolean'
       OR jsonb_typeof(v_member -> 'include_in_greeting') <> 'boolean'
       OR jsonb_typeof(v_member -> 'started_at') NOT IN ('string','null')
       OR v_member - ARRAY['party_id','role','include_in_name','include_in_greeting','started_at'] <> '{}'::jsonb THEN
      RETURN NULL;
    END IF;
    v_person := (v_member ->> 'party_id')::uuid;
    v_start := (v_member ->> 'started_at')::timestamptz;
    IF v_person = ANY(v_seen) OR NOT isfinite(v_start) OR v_start > clock_timestamp() THEN RETURN NULL; END IF;
    v_seen := array_append(v_seen, v_person);
    v_members := v_members || jsonb_build_object(
      'party_id', v_person, 'role', v_member -> 'role', 'started_at', v_start,
      'include_in_name', COALESCE(v_member -> 'include_in_name','true'),
      'include_in_greeting', COALESCE(v_member -> 'include_in_greeting','true'));
  END LOOP;
  RETURN jsonb_build_object('name', v_name, 'head_party_id', v_head, 'members', v_members,
    'include_in_name', COALESCE(p_values -> 'include_in_name','true'),
    'include_in_greeting', COALESCE(p_values -> 'include_in_greeting','true'));
EXCEPTION WHEN data_exception THEN
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.household_values(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.household_values(jsonb) TO tenant_guard;

CREATE FUNCTION tenant_guard.membership_problem(
  p_tenant_id uuid, p_household uuid, p_person uuid, p_start timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_code text := tenant_guard.party_problem(p_tenant_id, p_person, 'person');
  v_open record;
BEGIN
  IF v_code IS NULL THEN
    SELECT id, household_id INTO v_open FROM public.household_members
     WHERE tenant_id = p_tenant_id AND member_party_id = p_person AND ended_at IS NULL;
    IF FOUND THEN
      IF v_open.household_id = p_household THEN
        RETURN jsonb_build_object('outcome','unchanged','membershipId',v_open.id);
      END IF;
      RETURN jsonb_build_object('outcome','refused','code','already_in_household',
        'personId',p_person,'householdId',v_open.household_id);
    END IF;
    IF EXISTS (SELECT FROM public.household_members WHERE tenant_id = p_tenant_id
                 AND member_party_id = p_person AND ended_at > p_start) THEN
      v_code := 'dates_overlap';
    END IF;
  END IF;
  IF v_code IS NOT NULL THEN
    RETURN jsonb_build_object('outcome','refused','code',v_code,'personId',p_person);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.membership_problem(uuid, uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.membership_problem(uuid, uuid, uuid, timestamptz) TO tenant_guard;

CREATE FUNCTION tenant_guard.insert_household_member(
  p_tenant_id uuid, p_household uuid, p_person uuid, p_role text, p_name boolean,
  p_greeting boolean, p_start timestamptz, p_actor uuid, p_surface text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Household membership requires read committed' USING ERRCODE = '25001';
  END IF;
  INSERT INTO public.household_members
    (tenant_id, household_id, member_party_id, role, include_in_name, include_in_greeting, started_at)
  VALUES (p_tenant_id,p_household,p_person,p_role,p_name,p_greeting,p_start)
  RETURNING id INTO v_id;
  PERFORM tenant_guard.party_audit(p_tenant_id,p_actor,p_surface,'household.member_add',v_id,NULL,
    jsonb_build_object('household_id',p_household,'member_party_id',p_person,'role',p_role,
      'include_in_name',p_name,'include_in_greeting',p_greeting,'started_at',p_start));
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.insert_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.insert_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz, uuid, text) TO tenant_guard;

CREATE FUNCTION tenant_guard.party_receipt_answer(p_tenant_id uuid, p_identity text, p_values jsonb, p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_answer jsonb := tenant_guard.person_receipt_answer(p_tenant_id,p_identity,p_values);
  v_state text;
BEGIN
  IF v_answer ? 'personId' THEN
    SELECT CASE WHEN merged_into_party_id IS NOT NULL THEN 'merged'
                WHEN lifecycle_status = 'archived' OR import_archived_at IS NOT NULL THEN 'archived'
                ELSE v_answer ->> 'state' END INTO v_state
      FROM public.parties WHERE tenant_id = p_tenant_id AND id = (v_answer ->> 'personId')::uuid;
    RETURN (v_answer - 'personId') || jsonb_build_object(p_key,v_answer -> 'personId','state',v_state);
  END IF;
  RETURN v_answer;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.party_receipt_answer(uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.party_receipt_answer(uuid, text, jsonb, text) TO tenant_guard;

CREATE FUNCTION tenant_guard.create_household(
  p_tenant_id uuid, p_identity text, p_actor_profile_id uuid, p_source_surface text, p_household jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_source text := CASE WHEN p_identity LIKE 'import/%' THEN 'import' ELSE 'staff' END;
  v_head uuid := (p_household ->> 'head_party_id')::uuid;
  v_id uuid;
  v_member record;
  v_now timestamptz;
  v_people uuid[];
  v_answer jsonb;
  v_code text;
BEGIN
  IF p_actor_profile_id IS NULL THEN RAISE insufficient_privilege; END IF;
  v_answer := tenant_guard.party_receipt_answer(p_tenant_id,p_identity,p_household,'householdId');
  IF v_answer IS NOT NULL THEN RETURN v_answer; END IF;

  SELECT array_agg((m ->> 'party_id')::uuid ORDER BY (m ->> 'party_id')::uuid) INTO v_people
    FROM pg_catalog.jsonb_array_elements(p_household -> 'members') m;
  PERFORM tenant_guard.lock_crm_parties(p_tenant_id, array_append(v_people,v_head));
  v_now := clock_timestamp();
  IF v_head IS NOT NULL AND NOT v_head = ANY(v_people) THEN
    v_code := tenant_guard.party_problem(p_tenant_id,v_head,'person');
    RETURN jsonb_build_object('outcome','refused','code',COALESCE(v_code,'head_not_a_member'),'personId',v_head);
  END IF;
  FOR v_member IN SELECT * FROM pg_catalog.jsonb_to_recordset(p_household -> 'members')
      AS m(party_id uuid, started_at timestamptz) ORDER BY party_id LOOP
    v_answer := tenant_guard.membership_problem(p_tenant_id,NULL,v_member.party_id,COALESCE(v_member.started_at,v_now));
    IF v_answer IS NOT NULL THEN RETURN v_answer; END IF;
  END LOOP;

  FOR v_id IN SELECT unnest(v_people) LOOP
    PERFORM tenant_guard.document_person(p_tenant_id,v_id,v_source,p_actor_profile_id,p_source_surface);
  END LOOP;
  INSERT INTO public.parties (tenant_id,display_name,party_kind,party_kind_source)
  VALUES (p_tenant_id,p_household ->> 'name','household',v_source) RETURNING id INTO v_id;
  INSERT INTO public.households (tenant_id,id,head_party_id,include_in_name,include_in_greeting)
  VALUES (p_tenant_id,v_id,v_head,(p_household ->> 'include_in_name')::boolean,(p_household ->> 'include_in_greeting')::boolean);
  PERFORM tenant_guard.party_audit(p_tenant_id,p_actor_profile_id,p_source_surface,'household.create',v_id,NULL,
    (p_household - ARRAY['members','name']) || jsonb_build_object('display_name',p_household -> 'name'));
  FOR v_member IN SELECT * FROM pg_catalog.jsonb_to_recordset(p_household -> 'members')
      AS m(party_id uuid, role text, include_in_name boolean, include_in_greeting boolean, started_at timestamptz)
      ORDER BY party_id LOOP
    PERFORM tenant_guard.insert_household_member(p_tenant_id,v_id,v_member.party_id,v_member.role,
      v_member.include_in_name,v_member.include_in_greeting,COALESCE(v_member.started_at,v_now),p_actor_profile_id,p_source_surface);
  END LOOP;
  INSERT INTO public.crm_person_receipts (tenant_id,identity,values_digest,party_id)
  VALUES (p_tenant_id,p_identity,encode(sha256(convert_to(p_household::text,'UTF8')),'hex'),v_id);
  RETURN jsonb_build_object('outcome','added','householdId',v_id,'repeated',false,'state','present');
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.create_household(uuid, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_household(uuid, text, uuid, text, jsonb) TO tenant_guard;

CREATE FUNCTION tenant_guard.create_crm_household(p_tenant_id uuid, p_operation_id uuid, p_household jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_values jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');
  v_values := tenant_guard.household_values(p_household);
  IF p_operation_id IS NULL OR v_values IS NULL THEN
    RETURN '{"outcome":"refused","code":"value_not_accepted"}'::jsonb;
  END IF;
  RETURN tenant_guard.create_household(v_ctx.tenant_id,'crm/' || p_operation_id,private.caller_profile_id(),'crm_record',v_values);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.create_crm_household(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_crm_household(uuid, uuid, jsonb) TO authenticated;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.create_crm_household(uuid, uuid, jsonb) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_crm_household(p_tenant_id uuid, p_operation_id uuid, p_household jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.create_crm_household(p_tenant_id, p_operation_id, p_household);
$$;
REVOKE ALL ON FUNCTION public.create_crm_household(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_crm_household(uuid, uuid, jsonb) TO authenticated;

GRANT UPDATE (head_party_id, include_in_name, include_in_greeting, updated_at) ON public.households TO tenant_guard;

-- Compare only the keys supplied. JSON null is an explicit request to clear a value.
CREATE FUNCTION tenant_guard.party_changes(p_before jsonb, p_patch jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT jsonb_object_agg(key,value) FROM pg_catalog.jsonb_each(p_patch)
   WHERE value IS DISTINCT FROM p_before -> key;
$$;
REVOKE ALL ON FUNCTION tenant_guard.party_changes(jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.party_changes(jsonb, jsonb) TO tenant_guard;

CREATE FUNCTION tenant_guard.update_crm_household(p_tenant_id uuid, p_household_id uuid, p_values jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_head uuid;
  v_name text;
  v_code text;
  v_before jsonb;
  v_patch jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');
  v_name := private.crm_name_text(p_values ->> 'name');
  IF p_household_id IS NULL OR jsonb_typeof(p_values) IS DISTINCT FROM 'object' OR p_values = '{}'
     OR p_values - ARRAY['name','head_party_id','include_in_name','include_in_greeting'] <> '{}'
     OR (p_values ? 'name' AND (jsonb_typeof(p_values -> 'name') <> 'string' OR v_name IS NULL OR char_length(v_name) NOT BETWEEN 1 AND 200))
     OR jsonb_typeof(p_values -> 'include_in_name') <> 'boolean'
     OR jsonb_typeof(p_values -> 'include_in_greeting') <> 'boolean'
     OR jsonb_typeof(p_values -> 'head_party_id') NOT IN ('string','null')
     OR NOT pg_input_is_valid(p_values ->> 'head_party_id','uuid') THEN
    RETURN '{"outcome":"refused","code":"value_not_accepted"}'::jsonb;
  END IF;
  v_head := (p_values ->> 'head_party_id')::uuid;
  IF v_head IS NOT NULL AND pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Household membership requires read committed' USING ERRCODE = '25001';
  END IF;
  PERFORM tenant_guard.lock_crm_parties(p_tenant_id,ARRAY[p_household_id,v_head]);
  v_code := tenant_guard.party_problem(p_tenant_id,p_household_id,'household');
  IF v_code IS NOT NULL THEN RETURN jsonb_build_object('outcome','refused','code',v_code); END IF;
  SELECT jsonb_build_object('display_name',p.display_name,'head_party_id',h.head_party_id,
      'include_in_name',h.include_in_name,'include_in_greeting',h.include_in_greeting)
    INTO v_before FROM public.households h JOIN public.parties p USING (tenant_id,id)
   WHERE h.tenant_id = p_tenant_id AND h.id = p_household_id;
  IF NOT FOUND THEN RETURN '{"outcome":"refused","code":"not_found"}'::jsonb; END IF;
  IF v_head IS NOT NULL THEN
    v_code := tenant_guard.party_problem(p_tenant_id,v_head,'person');
    IF v_code IS NOT NULL OR NOT EXISTS (SELECT FROM public.household_members
      WHERE tenant_id = p_tenant_id AND household_id = p_household_id AND member_party_id = v_head
        AND ended_at IS NULL AND started_at <= clock_timestamp()) THEN
      RETURN jsonb_build_object('outcome','refused','code',COALESCE(v_code,'head_not_a_member'),'personId',v_head);
    END IF;
  END IF;
  v_patch := p_values - 'name';
  IF p_values ? 'name' THEN v_patch := v_patch || jsonb_build_object('display_name',v_name); END IF;
  IF p_values ? 'head_party_id' THEN v_patch := v_patch || jsonb_build_object('head_party_id',v_head); END IF;
  v_patch := tenant_guard.party_changes(v_before,v_patch);
  IF v_patch IS NULL THEN RETURN '{"outcome":"unchanged"}'::jsonb; END IF;
  IF v_patch ? 'display_name' THEN
    UPDATE public.parties SET display_name = v_name, updated_at = clock_timestamp()
     WHERE tenant_id = p_tenant_id AND id = p_household_id;
  END IF;
  IF v_patch - 'display_name' <> '{}' THEN
    UPDATE public.households
       SET head_party_id = CASE WHEN v_patch ? 'head_party_id' THEN v_head ELSE head_party_id END,
           include_in_name = COALESCE((v_patch ->> 'include_in_name')::boolean,include_in_name),
           include_in_greeting = COALESCE((v_patch ->> 'include_in_greeting')::boolean,include_in_greeting),
           updated_at = clock_timestamp()
     WHERE tenant_id = p_tenant_id AND id = p_household_id;
  END IF;
  PERFORM tenant_guard.party_audit(p_tenant_id,private.caller_profile_id(),'crm_record','household.update',p_household_id,
    (SELECT jsonb_object_agg(k,v_before -> k) FROM pg_catalog.jsonb_object_keys(v_patch) k),v_patch);
  RETURN '{"outcome":"changed"}'::jsonb;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.update_crm_household(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.update_crm_household(uuid, uuid, jsonb) TO authenticated;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.update_crm_household(uuid, uuid, jsonb) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.update_crm_household(p_tenant_id uuid, p_household_id uuid, p_values jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.update_crm_household(p_tenant_id, p_household_id, p_values);
$$;
REVOKE ALL ON FUNCTION public.update_crm_household(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_crm_household(uuid, uuid, jsonb) TO authenticated;

CREATE FUNCTION tenant_guard.add_crm_household_member(
  p_tenant_id uuid, p_household_id uuid, p_person_id uuid, p_role text DEFAULT NULL,
  p_include_in_name boolean DEFAULT true, p_include_in_greeting boolean DEFAULT true,
  p_started_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor uuid;
  v_answer jsonb;
  v_code text;
  v_id uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');
  IF p_household_id IS NULL OR p_person_id IS NULL OR p_role NOT IN ('spouse','partner','child')
     OR p_include_in_name IS NULL OR p_include_in_greeting IS NULL
     OR NOT isfinite(p_started_at) OR p_started_at > clock_timestamp() THEN
    RETURN '{"outcome":"refused","code":"value_not_accepted"}'::jsonb;
  END IF;
  PERFORM tenant_guard.lock_crm_parties(p_tenant_id,ARRAY[p_household_id,p_person_id]);
  v_code := tenant_guard.party_problem(p_tenant_id,p_household_id,'household');
  IF v_code IS NOT NULL THEN RETURN jsonb_build_object('outcome','refused','code',v_code); END IF;
  IF NOT EXISTS (SELECT FROM public.households WHERE tenant_id = p_tenant_id AND id = p_household_id) THEN
    RETURN '{"outcome":"refused","code":"not_found"}'::jsonb;
  END IF;
  p_started_at := COALESCE(p_started_at,clock_timestamp());
  v_answer := tenant_guard.membership_problem(p_tenant_id,p_household_id,p_person_id,p_started_at);
  IF v_answer IS NOT NULL THEN RETURN v_answer; END IF;

  v_actor := private.caller_profile_id();
  PERFORM tenant_guard.document_person(p_tenant_id,p_person_id,'staff',v_actor,'crm_record');
  v_id := tenant_guard.insert_household_member(p_tenant_id,p_household_id,p_person_id,p_role,
    p_include_in_name,p_include_in_greeting,p_started_at,v_actor,'crm_record');
  RETURN jsonb_build_object('outcome','added','membershipId',v_id);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.add_crm_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.add_crm_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz) TO authenticated;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.add_crm_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.add_crm_household_member(
  p_tenant_id uuid, p_household_id uuid, p_person_id uuid, p_role text DEFAULT NULL,
  p_include_in_name boolean DEFAULT true, p_include_in_greeting boolean DEFAULT true,
  p_started_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.add_crm_household_member(p_tenant_id, p_household_id, p_person_id, p_role, p_include_in_name, p_include_in_greeting, p_started_at);
$$;
REVOKE ALL ON FUNCTION public.add_crm_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_crm_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz) TO authenticated;

GRANT UPDATE (ended_at, updated_at) ON public.household_members TO tenant_guard;

CREATE FUNCTION tenant_guard.end_crm_household_member(
  p_tenant_id uuid, p_membership_id uuid, p_ended_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_house uuid;
  v_person uuid;
  v_row record;
  v_actor uuid;
  v_cleared boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');
  IF p_membership_id IS NULL OR NOT isfinite(p_ended_at) OR p_ended_at > clock_timestamp() THEN
    RETURN '{"outcome":"refused","code":"value_not_accepted"}'::jsonb;
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Household membership requires read committed' USING ERRCODE = '25001';
  END IF;
  SELECT household_id, member_party_id INTO v_house, v_person FROM public.household_members
   WHERE tenant_id = p_tenant_id AND id = p_membership_id;
  IF NOT FOUND THEN RETURN '{"outcome":"refused","code":"not_found"}'::jsonb; END IF;
  PERFORM tenant_guard.lock_crm_parties(p_tenant_id,ARRAY[v_house,v_person]);
  SELECT started_at, ended_at INTO v_row FROM public.household_members
   WHERE tenant_id = p_tenant_id AND id = p_membership_id
     AND household_id = v_house AND member_party_id = v_person FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"outcome":"refused","code":"not_found"}'::jsonb; END IF;
  IF v_row.ended_at IS NOT NULL THEN RETURN '{"outcome":"unchanged"}'::jsonb; END IF;
  p_ended_at := COALESCE(p_ended_at,clock_timestamp());
  IF p_ended_at <= v_row.started_at THEN RETURN '{"outcome":"refused","code":"value_not_accepted"}'::jsonb; END IF;

  v_actor := private.caller_profile_id();
  UPDATE public.household_members SET ended_at = p_ended_at, updated_at = clock_timestamp()
   WHERE tenant_id = p_tenant_id AND id = p_membership_id;
  PERFORM tenant_guard.party_audit(p_tenant_id,v_actor,'crm_record','household.member_end',p_membership_id,
    '{"ended_at":null}',jsonb_build_object('ended_at',p_ended_at));
  UPDATE public.households SET head_party_id = NULL, updated_at = clock_timestamp()
   WHERE tenant_id = p_tenant_id AND id = v_house AND head_party_id = v_person;
  v_cleared := FOUND;
  IF v_cleared THEN
    PERFORM tenant_guard.party_audit(p_tenant_id,v_actor,'crm_record','household.update',v_house,
      jsonb_build_object('head_party_id',v_person),'{"head_party_id":null}');
  END IF;
  RETURN jsonb_build_object('outcome','changed','headCleared',v_cleared);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.end_crm_household_member(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.end_crm_household_member(uuid, uuid, timestamptz) TO authenticated;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.end_crm_household_member(uuid, uuid, timestamptz) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.end_crm_household_member(
  p_tenant_id uuid, p_membership_id uuid, p_ended_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.end_crm_household_member(p_tenant_id, p_membership_id, p_ended_at);
$$;
REVOKE ALL ON FUNCTION public.end_crm_household_member(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.end_crm_household_member(uuid, uuid, timestamptz) TO authenticated;

COMMIT;
