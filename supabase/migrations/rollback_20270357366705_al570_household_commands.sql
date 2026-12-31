-- Keep all records, receipts, audit history and the wider field vocabulary.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.end_crm_household_member(uuid, uuid, timestamptz);
DROP FUNCTION public.add_crm_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz);
DROP FUNCTION public.update_crm_household(uuid, uuid, jsonb);
DROP FUNCTION public.create_crm_household(uuid, uuid, jsonb);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.end_crm_household_member(uuid, uuid, timestamptz);
DROP FUNCTION tenant_guard.add_crm_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz);
DROP FUNCTION tenant_guard.update_crm_household(uuid, uuid, jsonb);
DROP FUNCTION tenant_guard.create_crm_household(uuid, uuid, jsonb);
RESET ROLE;

DROP FUNCTION tenant_guard.party_changes(jsonb, jsonb);
DROP FUNCTION tenant_guard.create_household(uuid, text, uuid, text, jsonb);
DROP FUNCTION tenant_guard.party_receipt_answer(uuid, text, jsonb, text);
DROP FUNCTION tenant_guard.insert_household_member(uuid, uuid, uuid, text, boolean, boolean, timestamptz, uuid, text);
DROP FUNCTION tenant_guard.membership_problem(uuid, uuid, uuid, timestamptz);
DROP FUNCTION tenant_guard.household_values(jsonb);
DROP FUNCTION tenant_guard.document_person(uuid, uuid, text, uuid, text);
DROP FUNCTION tenant_guard.party_problem(uuid, uuid, text);
DROP FUNCTION private.donor_organization_evidence(uuid, uuid);
DROP FUNCTION tenant_guard.stored_organization_type(text);
DROP FUNCTION tenant_guard.lock_crm_parties(uuid, uuid[]);
DROP FUNCTION tenant_guard.party_audit(uuid, uuid, text, text, uuid, jsonb, jsonb);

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

REVOKE EXECUTE ON FUNCTION private.record_party_kind(uuid, uuid, text, text, text, text) FROM tenant_guard;
REVOKE INSERT (tenant_id, display_name, party_kind, party_kind_source), UPDATE (party_kind, party_kind_source) ON public.parties FROM tenant_guard;
REVOKE SELECT (tenant_id, id, head_party_id, include_in_name, include_in_greeting), INSERT (tenant_id, id, head_party_id, include_in_name, include_in_greeting) ON public.households FROM tenant_guard;
REVOKE SELECT (tenant_id, id, household_id, member_party_id, started_at, ended_at), INSERT (tenant_id, household_id, member_party_id, role, include_in_name, include_in_greeting, started_at) ON public.household_members FROM tenant_guard;
REVOKE UPDATE (head_party_id, include_in_name, include_in_greeting, updated_at) ON public.households FROM tenant_guard;
REVOKE UPDATE (ended_at, updated_at) ON public.household_members FROM tenant_guard;

COMMIT;
