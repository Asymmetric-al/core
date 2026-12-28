-- EXPAND-EXCEPTION: No page or job calls the only writer. Replace it with the columns in one transaction, only on an empty history. issue=AL-620
-- LOCK-REVIEWED: issue=AL-620 The exclusive schema change and all three foreign keys apply only before the first event. The locked emptiness check refuses any populated deployment.
-- The event is permanent. Its values, including the free-text reason, can be cleared once.
-- Neither the history read nor the erasure primitive is an application entry point. ADR-0239
-- leaves the decision to erase to the owner. An account closure does not make that decision.
--
-- Recovery. A second run stops at CREATE TABLE (42P07), or at the emptiness check (55000) after a write. Check for commit with
--   SELECT to_regclass('private.crm_audit_values') IS NOT NULL;
-- On 55000 preserve the old history and prepare a separate forward data migration. Do not
-- truncate it or bypass the guard. Roll back only before the first write, then repair forward.
-- Down: rollback_20270357366596_al620_audit_values.sql before reverting 20270357366595 and 20270357366594.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.crm_audit_events IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.crm_audit_events) THEN
    RAISE EXCEPTION 'AL-620: preserve existing CRM audit history and migrate its values in a separate forward migration before retrying'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

CREATE TABLE private.crm_audit_values (
  tenant_id uuid NOT NULL,
  event_id uuid NOT NULL,
  reason text,
  before_snapshot jsonb,
  after_snapshot jsonb,
  erased_at timestamptz,
  CONSTRAINT crm_audit_values_pkey PRIMARY KEY (tenant_id, event_id),
  CONSTRAINT crm_audit_values_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES public.tenants (id) ON DELETE RESTRICT,
  CONSTRAINT crm_audit_values_event_fkey FOREIGN KEY (tenant_id, event_id)
    REFERENCES public.crm_audit_events (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT crm_audit_values_erased_check CHECK (
    CASE WHEN erased_at IS NULL THEN before_snapshot IS NOT NULL OR after_snapshot IS NOT NULL
         ELSE reason IS NULL AND before_snapshot IS NULL AND after_snapshot IS NULL END)
);

ALTER TABLE private.crm_audit_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.crm_audit_values FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.crm_audit_values FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT INSERT ON TABLE private.crm_audit_values TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.crm_audit_values
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.crm_audit_values IS
  'One snapshot pair per CRM event. Only the owner can clear it. tenant_guard grants: INSERT on private.crm_audit_values';

-- The reverse key catches a missing values write at commit, even for a writer that forgets it.
ALTER TABLE public.crm_audit_events
  DROP COLUMN reason,
  DROP COLUMN before_snapshot,
  DROP COLUMN after_snapshot,
  ADD COLUMN changed_fields text[] NOT NULL,
  ADD COLUMN left_out text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT crm_audit_events_left_out_check CHECK (
    left_out IN ('{}', '{email}') AND NOT left_out && changed_fields),
  ADD CONSTRAINT crm_audit_events_fields_check CHECK (
    pg_catalog.cardinality(changed_fields) > 0 AND pg_catalog.array_ndims(changed_fields) = 1
    AND pg_catalog.array_position(changed_fields, NULL) IS NULL
    -- Extend this vocabulary with the owning writer. A key supplied by a caller is not a field name.
    AND changed_fields <@ ARRAY[
      'first_name', 'last_name', 'email', 'phone', 'address_street', 'address_street2',
      'address_city', 'address_state', 'address_zip', 'address_country', 'body'
    ]),
  ADD CONSTRAINT crm_audit_events_values_fkey FOREIGN KEY (tenant_id, id)
    REFERENCES private.crm_audit_values (tenant_id, event_id) DEFERRABLE INITIALLY DEFERRED;

DELETE FROM public.field_policies
 WHERE record_type = 'crm_audit_events' AND tenant_id IS NULL
   AND field_key IN ('reason', 'before_snapshot', 'after_snapshot');
INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'crm_audit_events', f.field_key, s.surface, false, false, false, 'internal'
  FROM pg_catalog.unnest(ARRAY['changed_fields', 'left_out']) AS f (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s (surface);

CREATE FUNCTION private.guard_crm_audit_values()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.erased_at IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL
     AND (NEW.tenant_id, NEW.event_id) = (OLD.tenant_id, OLD.event_id) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'crm_audit_values_are_kept' USING ERRCODE = '23514';
END;
$$;

REVOKE ALL ON FUNCTION private.guard_crm_audit_values() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.guard_crm_audit_values() TO postgres;
CREATE TRIGGER crm_audit_values_guard
  BEFORE INSERT OR UPDATE OR DELETE ON private.crm_audit_values
  FOR EACH ROW EXECUTE FUNCTION private.guard_crm_audit_values();
ALTER TABLE private.crm_audit_values ENABLE ALWAYS TRIGGER crm_audit_values_guard;
CREATE TRIGGER crm_audit_values_no_truncate
  BEFORE TRUNCATE ON private.crm_audit_values
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.crm_audit_values ENABLE ALWAYS TRIGGER crm_audit_values_no_truncate;

CREATE FUNCTION private.crm_audit_history(p_tenant_id uuid, p_resource_type text, p_resource_id uuid)
RETURNS TABLE (
  tenant_id uuid, id uuid, actor_profile_id uuid, actor_kind text, operation text,
  resource_type text, resource_id uuid, source_surface text, created_at timestamptz,
  changed_fields text[], left_out text[], reason text, before_snapshot jsonb, after_snapshot jsonb, erased_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);
  RETURN QUERY
  SELECT e.tenant_id, e.id, e.actor_profile_id, e.actor_kind, e.operation,
         e.resource_type, e.resource_id, e.source_surface, e.created_at,
         e.changed_fields, e.left_out, v.reason, v.before_snapshot, v.after_snapshot, v.erased_at
    FROM public.crm_audit_events AS e
    JOIN private.crm_audit_values AS v ON v.tenant_id = e.tenant_id AND v.event_id = e.id
   WHERE e.tenant_id = p_tenant_id AND e.resource_type = p_resource_type AND e.resource_id = p_resource_id
   ORDER BY e.created_at DESC, e.id;
END;
$$;

REVOKE ALL ON FUNCTION private.crm_audit_history(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.crm_audit_history(uuid, text, uuid) TO postgres;

CREATE FUNCTION private.erase_crm_audit_values(p_tenant_id uuid, p_resource_type text, p_resource_id uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_count bigint;
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);
  UPDATE private.crm_audit_values AS v
     SET reason = NULL, before_snapshot = NULL, after_snapshot = NULL, erased_at = pg_catalog.statement_timestamp()
    FROM public.crm_audit_events AS e
   WHERE e.tenant_id = p_tenant_id AND e.resource_type = p_resource_type AND e.resource_id = p_resource_id
     AND v.tenant_id = e.tenant_id AND v.event_id = e.id AND v.erased_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION private.erase_crm_audit_values(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.erase_crm_audit_values(uuid, text, uuid) TO postgres;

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
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
