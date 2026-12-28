-- Before reverting 20270357366595 and 20270357366594, and only before the first event.
-- Recovery. An erased value is never reconstructed. A populated installation must repair forward.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.crm_audit_events, private.crm_audit_values IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.crm_audit_events) OR EXISTS (SELECT FROM private.crm_audit_values) THEN
    RAISE EXCEPTION 'AL-620: CRM audit history is in use, repair forward' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION private.erase_crm_audit_values(uuid, text, uuid);
DROP FUNCTION private.crm_audit_history(uuid, text, uuid);
-- The original three columns preceded created_at. Rebuild that last column and its
-- two indexes on the locked, empty table to restore the original row type.
ALTER TABLE public.crm_audit_events
  DROP CONSTRAINT crm_audit_events_values_fkey,
  DROP COLUMN changed_fields,
  DROP COLUMN left_out,
  DROP COLUMN created_at,
  ADD COLUMN reason text,
  ADD COLUMN before_snapshot jsonb,
  ADD COLUMN after_snapshot jsonb,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp();

CREATE INDEX crm_audit_events_resource_idx
  ON public.crm_audit_events (tenant_id, resource_type, resource_id, created_at DESC, id);
CREATE INDEX crm_audit_events_tenant_created_idx
  ON public.crm_audit_events (tenant_id, created_at DESC, id);
DROP TABLE private.crm_audit_values;
DROP FUNCTION private.guard_crm_audit_values();

DELETE FROM public.field_policies
 WHERE record_type = 'crm_audit_events' AND tenant_id IS NULL AND field_key IN ('changed_fields', 'left_out');
INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'crm_audit_events', f.field_key, s.surface, false, false, false,
       (CASE f.field_key WHEN 'reason' THEN 'care' ELSE 'contact' END)::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['reason', 'before_snapshot', 'after_snapshot']) AS f (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s (surface);

CREATE OR REPLACE FUNCTION tenant_guard.create_person(
  p_tenant_id uuid,
  p_identity text,
  p_actor_profile_id uuid,
  p_source_surface text,
  p_person jsonb,
  p_separate_from uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_name text := pg_catalog.concat_ws(' ', p_person ->> 'first_name', p_person ->> 'last_name');
  v_typed_email text := p_person ->> 'typed_email';
  v_written jsonb;
  v_address text;
  v_party uuid;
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

  INSERT INTO public.crm_audit_events
    (tenant_id, actor_profile_id, actor_kind, operation, resource_type, resource_id, source_surface, after_snapshot)
  VALUES (p_tenant_id, p_actor_profile_id, 'human', 'person.create', 'party', v_party, p_source_surface,
          v_written || CASE WHEN v_address = 'left_out' THEN '{"left_out": ["email"]}'::jsonb ELSE '{}'::jsonb END);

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
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
