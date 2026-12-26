-- EXPAND-EXCEPTION: The REVOKE statements clear the default grants of the tables and functions this file creates. issue=AL-620
-- AL-620 (narrowed). One command creates a person in the CRM: one Party, one donor row, one audit
-- event and one receipt, in one transaction.
--
-- 1. public.crm_audit_events (Phase 9 PRD, section D): who did what to which CRM record, with the
--    values before and after. It is append-only. Two indexes: by record, newest first, for the
--    Audit tab of one person; and by organization, newest first, for a read over all records.
-- 2. public.crm_person_receipts: which call made which person. The same call gets the same answer,
--    and other values under the same identity are refused. An erasure empties the person and the
--    digest and sets erased_at. Nothing else about a receipt ever changes.
-- 3. tenant_guard.create_person is the core. Two entries stand in front of it:
--    create_crm_person for staff with admin.crm.manage in their own session, and
--    create_imported_person for the server, for a row of a running People import. The second
--    proves the import, the person who confirmed it, that person's stored assignment with
--    imports.run and admin.crm.manage, and the confirmed row with the same values.
-- 4. A field the CRM has no place for is refused (value_not_accepted) and never dropped.
-- 5. The unique index on the e-mail of a donor decides a race. Its error, and no other, becomes
--    email_taken. That answer says nothing about the other person.
--
-- The e-mail address is stored as unproven (private.track_donor_email_provenance), so it opens no
-- claim on the record. Nothing here sends a mail or makes a task.
--
-- Today no assignment holds imports.run, so create_imported_person answers authority_lost to
-- everybody. No page, route or job calls either entry yet.
--
-- Lock order: the organization, the assignment, the receipt's key, the Party, the donor.
--
-- Locks of this file: the foreign keys of the new tables take SHARE ROW EXCLUSIVE on
-- public.tenants and public.parties until COMMIT. Each lock waits at most five seconds. The new
-- tables are empty, so no row is scanned. The field policy insert takes ROW EXCLUSIVE.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regclass('public.crm_person_receipts') IS NOT NULL;
-- Down: rollback_20270357401000_al620_create_person.sql, only while no person was made by this
-- command. After the first one, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.crm_audit_events (
  id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id uuid NOT NULL,
  actor_profile_id uuid,
  actor_kind text NOT NULL,
  operation text NOT NULL,
  resource_type text NOT NULL,
  resource_id uuid NOT NULL,
  source_surface text NOT NULL,
  reason text,
  before_snapshot jsonb,
  after_snapshot jsonb,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT crm_audit_events_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT crm_audit_events_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES public.tenants (id) ON DELETE RESTRICT,
  CONSTRAINT crm_audit_events_actor_kind_check CHECK (actor_kind IN ('human', 'system')),
  CONSTRAINT crm_audit_events_operation_check CHECK (operation ~ '^[a-z][a-z_.]{0,79}$'),
  CONSTRAINT crm_audit_events_resource_type_check
    CHECK (resource_type IN ('party', 'relationship', 'note')),
  CONSTRAINT crm_audit_events_source_surface_check
    CHECK (source_surface IN ('crm_record', 'crm_list', 'merge_workbench', 'api'))
);

CREATE INDEX crm_audit_events_resource_idx
  ON public.crm_audit_events (tenant_id, resource_type, resource_id, created_at DESC, id);
CREATE INDEX crm_audit_events_tenant_created_idx
  ON public.crm_audit_events (tenant_id, created_at DESC, id);

COMMENT ON TABLE public.crm_audit_events IS
  'Append-only history of changes to CRM records (AL-620). tenant_guard grants: INSERT on public.crm_audit_events';

CREATE TABLE public.crm_person_receipts (
  tenant_id uuid NOT NULL,
  identity text NOT NULL,
  values_digest text,
  party_id uuid,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  erased_at timestamptz,
  CONSTRAINT crm_person_receipts_pkey PRIMARY KEY (tenant_id, identity),
  CONSTRAINT crm_person_receipts_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES public.tenants (id) ON DELETE RESTRICT,
  CONSTRAINT crm_person_receipts_party_fkey
    FOREIGN KEY (tenant_id, party_id) REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT crm_person_receipts_identity_check
    CHECK (pg_catalog.char_length(identity) BETWEEN 1 AND 200),
  CONSTRAINT crm_person_receipts_values_digest_check CHECK (values_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT crm_person_receipts_erased_check
    CHECK (pg_catalog.num_nonnulls(party_id, values_digest)
           = CASE WHEN erased_at IS NULL THEN 2 ELSE 0 END)
);

CREATE INDEX crm_person_receipts_party_idx
  ON public.crm_person_receipts (tenant_id, party_id) WHERE party_id IS NOT NULL;

COMMENT ON TABLE public.crm_person_receipts IS
  'Which call made which person (AL-620). tenant_guard grants: SELECT, INSERT on public.crm_person_receipts';

ALTER TABLE public.crm_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_audit_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_audit_events FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT ON TABLE public.crm_audit_events TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.crm_audit_events
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

ALTER TABLE public.crm_person_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_person_receipts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_person_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.crm_person_receipts TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.crm_person_receipts
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER crm_audit_events_append_only
  BEFORE UPDATE OR DELETE ON public.crm_audit_events
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.crm_audit_events ENABLE ALWAYS TRIGGER crm_audit_events_append_only;
CREATE TRIGGER crm_audit_events_no_truncate
  BEFORE TRUNCATE ON public.crm_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.crm_audit_events ENABLE ALWAYS TRIGGER crm_audit_events_no_truncate;

CREATE FUNCTION private.guard_crm_person_receipt()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.erased_at IS NULL
     AND NEW.erased_at IS NOT NULL
     AND (NEW.tenant_id, NEW.identity, NEW.created_at)
         IS NOT DISTINCT FROM (OLD.tenant_id, OLD.identity, OLD.created_at) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'crm_person_receipt_is_kept' USING ERRCODE = '23514';
END;
$$;

ALTER FUNCTION private.guard_crm_person_receipt() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_crm_person_receipt()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER crm_person_receipts_guard
  BEFORE UPDATE OR DELETE ON public.crm_person_receipts
  FOR EACH ROW EXECUTE FUNCTION private.guard_crm_person_receipt();
ALTER TABLE public.crm_person_receipts ENABLE ALWAYS TRIGGER crm_person_receipts_guard;
CREATE TRIGGER crm_person_receipts_no_truncate
  BEFORE TRUNCATE ON public.crm_person_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.crm_person_receipts ENABLE ALWAYS TRIGGER crm_person_receipts_no_truncate;

-- One column name has one category in the manifest: actor_profile_id is security and reason is care
-- through other tables. No surface shows these columns; the manifest adds their own category, internal.
INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT field.record_type, field.field_key, surfaces.surface, false, false, false,
       (CASE field.field_key
          WHEN 'actor_profile_id' THEN 'security'
          WHEN 'reason' THEN 'care'
          WHEN 'before_snapshot' THEN 'contact'
          WHEN 'after_snapshot' THEN 'contact'
          ELSE 'internal'
        END)::public.field_sensitivity_category
  FROM (
    SELECT 'crm_audit_events' AS record_type, a.field_key
      FROM unnest(ARRAY[
        'id', 'tenant_id', 'actor_profile_id', 'actor_kind', 'operation', 'resource_type',
        'resource_id', 'source_surface', 'reason', 'before_snapshot', 'after_snapshot', 'created_at'
      ]) AS a (field_key)
    UNION ALL
    SELECT 'crm_person_receipts', r.field_key
      FROM unnest(ARRAY[
        'tenant_id', 'identity', 'values_digest', 'party_id', 'created_at', 'erased_at'
      ]) AS r (field_key)
  ) AS field
 CROSS JOIN unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

GRANT INSERT (email) ON TABLE public.donors TO tenant_guard;

-- How the CRM stores a name and a phone number, and how it compares an e-mail address: without
-- invisible characters and extra spaces, and NULL when nothing is left. The check of an import
-- before Confirm uses the same three functions.
CREATE FUNCTION private.crm_name_text(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.normalize_safety_text(p_value);
$$;

CREATE FUNCTION private.crm_phone_text(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.normalize_safety_text(p_value);
$$;

-- The same key as public.donors.email_normalized of the stored address.
CREATE FUNCTION private.crm_email_key(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT public.normalize_email(private.normalize_safety_text(p_value));
$$;

ALTER FUNCTION private.crm_name_text(text) OWNER TO postgres;
ALTER FUNCTION private.crm_phone_text(text) OWNER TO postgres;
ALTER FUNCTION private.crm_email_key(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_name_text(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.crm_phone_text(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.crm_email_key(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.crm_name_text(text) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.crm_phone_text(text) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.crm_email_key(text) TO tenant_guard;

-- What became of a person since the receipt was written. It answers for the entered organization.
CREATE FUNCTION private.crm_person_state(p_tenant_id uuid, p_party_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_state text;
BEGIN
  IF (NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'crm_person_state: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT CASE
           WHEN EXISTS (
             SELECT FROM public.donor_merge_redirects AS m
              WHERE m.tenant_id = p_tenant_id AND m.merged_donor_id = d.id
           ) THEN 'merged'
           WHEN p.import_archived_at IS NOT NULL OR d.status = 'archived' THEN 'archived'
           ELSE 'present'
         END
    INTO v_state
    FROM public.parties AS p
    LEFT JOIN public.donors AS d ON d.tenant_id = p.tenant_id AND d.party_id = p.id
   WHERE p.tenant_id = p_tenant_id
     AND p.id = p_party_id;

  RETURN v_state;
END;
$$;

ALTER FUNCTION private.crm_person_state(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_person_state(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.crm_person_state(uuid, uuid) TO tenant_guard;

-- The cleaned values of a list of {field, value}, or NULL when one of them cannot be accepted.
-- An empty text is a value that was not given.
CREATE FUNCTION tenant_guard.person_values(p_values jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_field text;
  v_limit integer;
  v_text text;
  v_seen text[] := ARRAY[]::text[];
  v_person jsonb := '{}'::jsonb;
BEGIN
  IF pg_catalog.jsonb_typeof(p_values) IS DISTINCT FROM 'array' THEN
    RETURN NULL;
  END IF;

  FOR v_item IN SELECT item.value FROM pg_catalog.jsonb_array_elements(p_values) AS item (value) LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object' THEN
      RETURN NULL;
    END IF;

    IF v_item - ARRAY['field', 'value'] <> '{}'::jsonb
       OR pg_catalog.jsonb_typeof(v_item -> 'field') IS DISTINCT FROM 'string'
       OR pg_catalog.jsonb_typeof(v_item -> 'value') IS DISTINCT FROM 'string' THEN
      RETURN NULL;
    END IF;

    v_field := v_item ->> 'field';
    v_limit := CASE v_field
      WHEN 'first_name' THEN 100
      WHEN 'last_name' THEN 100
      WHEN 'email' THEN 254
      WHEN 'phone' THEN 50
      WHEN 'address_street' THEN 200
      WHEN 'address_street2' THEN 200
      WHEN 'address_city' THEN 200
      WHEN 'address_state' THEN 200
      WHEN 'address_zip' THEN 200
      WHEN 'address_country' THEN 200
    END;

    IF v_limit IS NULL OR v_field = ANY (v_seen) THEN
      RETURN NULL;
    END IF;

    v_seen := v_seen || v_field;
    v_text := CASE
      WHEN v_field IN ('first_name', 'last_name') THEN private.crm_name_text(v_item ->> 'value')
      WHEN v_field = 'phone' THEN private.crm_phone_text(v_item ->> 'value')
      ELSE private.normalize_safety_text(v_item ->> 'value')
    END;

    IF pg_catalog.char_length(v_text) > v_limit THEN
      RETURN NULL;
    END IF;

    IF v_text IS NOT NULL THEN
      v_person := v_person || pg_catalog.jsonb_build_object(v_field, v_text);
    END IF;
  END LOOP;

  IF NOT (v_person ? 'first_name' OR v_person ? 'last_name')
     OR (v_person ? 'email'
         AND (private.crm_email_key(v_person ->> 'email')
              ~ '^[^[:space:]@<>,;:"()\[\]\\]+@[^[:space:]@<>,;:"()\[\]\\]+\.[^[:space:]@<>,;:"()\[\]\\.]+$') IS NOT TRUE) THEN
    RETURN NULL;
  END IF;

  RETURN v_person;
END;
$$;

ALTER FUNCTION tenant_guard.person_values(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.person_values(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.person_values(jsonb) TO tenant_guard;

-- Takes the key of a receipt until the end of the transaction and gives the answer the receipt
-- holds, or NULL when this call has made nobody yet.
CREATE FUNCTION tenant_guard.person_receipt_answer(p_tenant_id uuid, p_identity text, p_person jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_receipt public.crm_person_receipts%ROWTYPE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('crm_person_receipt'),
    pg_catalog.hashtext(p_tenant_id::text || ':' || p_identity));

  SELECT * INTO v_receipt
    FROM public.crm_person_receipts AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.identity = p_identity;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_receipt.erased_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'erased');
  END IF;

  IF v_receipt.values_digest
     IS DISTINCT FROM pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_person::text, 'UTF8')), 'hex') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'identity_used');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'added',
    'personId', v_receipt.party_id,
    'repeated', true,
    'state', private.crm_person_state(p_tenant_id, v_receipt.party_id));
END;
$$;

ALTER FUNCTION tenant_guard.person_receipt_answer(uuid, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.person_receipt_answer(uuid, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.person_receipt_answer(uuid, text, jsonb) TO tenant_guard;

-- The core. The entry has proved the right, cleaned the values with person_values and taken the
-- receipt's key with person_receipt_answer.
CREATE FUNCTION tenant_guard.create_person(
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
  v_party uuid;
  v_constraint text;
BEGIN
  IF p_actor_profile_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: a person is created for a known person' USING ERRCODE = '42501';
  END IF;

  -- Somebody who matches now (#2569): the matching rule is asked here, under this transaction's
  -- locks, with the values and without the people in p_separate_from. A match adds nobody and
  -- answers refused / changed_since_check. Until that function exists the unique index below is
  -- the only check, and p_separate_from changes nothing.

  BEGIN
    v_party := public.donor_party_for_insert(p_tenant_id, NULL, v_name, NULL);

    INSERT INTO public.donors (tenant_id, party_id, type, name, email, phone, address)
    VALUES (
      p_tenant_id,
      v_party,
      'individual',
      v_name,
      p_person ->> 'email',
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
  VALUES (p_tenant_id, p_actor_profile_id, 'human', 'person.create', 'party', v_party, p_source_surface, p_person);

  -- Activity event (#617): the record_created row of crm_activity_events belongs here, in this
  -- transaction, once that table exists.

  INSERT INTO public.crm_person_receipts (tenant_id, identity, values_digest, party_id)
  VALUES (
    p_tenant_id,
    p_identity,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_person::text, 'UTF8')), 'hex'),
    v_party);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'added', 'personId', v_party, 'repeated', false, 'state', 'present');
END;
$$;

ALTER FUNCTION tenant_guard.create_person(uuid, text, uuid, text, jsonb, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.create_person(uuid, text, uuid, text, jsonb, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_person(uuid, text, uuid, text, jsonb, uuid[]) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.create_crm_person(p_tenant_id uuid, p_operation_id uuid, p_values jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_person jsonb;
  v_identity text;
  v_answer jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');

  IF p_operation_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: an operation id is required' USING ERRCODE = '22023';
  END IF;

  v_person := tenant_guard.person_values(p_values);

  IF v_person IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  v_identity := 'crm/' || p_operation_id::text;
  v_answer := tenant_guard.person_receipt_answer(v_ctx.tenant_id, v_identity, v_person);

  IF v_answer IS NOT NULL THEN
    RETURN v_answer;
  END IF;

  RETURN tenant_guard.create_person(
    v_ctx.tenant_id, v_identity, private.caller_profile_id(), 'crm_record', v_person, ARRAY[]::uuid[]);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.create_crm_person(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_crm_person(uuid, uuid, jsonb) TO authenticated;

CREATE FUNCTION tenant_guard.create_imported_person(
  p_tenant_id uuid,
  p_import_id uuid,
  p_row_number integer,
  p_acting_profile_id uuid,
  p_values jsonb,
  p_separate_from uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_import public.imports_migration_imports%ROWTYPE;
  v_staged jsonb;
  v_person jsonb;
  v_identity text;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT * INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  IF p_acting_profile_id IS DISTINCT FROM v_import.acting_profile_id
     OR NOT tenant_guard.prove_live_assignment(
       p_tenant_id, v_import.confirmed_by, v_import.acting_assignment_id, 'imports.run')
     OR NOT tenant_guard.prove_live_assignment(
       p_tenant_id, v_import.confirmed_by, v_import.acting_assignment_id, 'admin.crm.manage') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'authority_lost');
  END IF;

  v_person := tenant_guard.person_values(p_values);

  IF v_person IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  v_identity := 'import/' || p_import_id::text || '/row/' || p_row_number::text;

  IF v_identity IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'row_not_open');
  END IF;

  v_answer := tenant_guard.person_receipt_answer(p_tenant_id, v_identity, v_person);

  -- The import knows one answer for a person who was erased, or was added with other values.
  IF v_answer ->> 'outcome' <> 'added' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'changed_since_check');
  END IF;

  IF v_answer IS NOT NULL THEN
    RETURN v_answer;
  END IF;

  IF v_import.status <> 'importing' OR v_import.importing_stopped IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'import_not_running');
  END IF;

  SELECT (SELECT pg_catalog.jsonb_agg(effect.value - 'column')
            FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS effect (value))
    INTO v_staged
    FROM public.imports_migration_staged_rows AS s
   WHERE s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = p_row_number
     AND s.planned = 'new'
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = s.tenant_id
          AND o.environment = s.environment
          AND o.import_id = s.import_id
          AND o.row_number = s.row_number);

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'row_not_open');
  END IF;

  -- No field comes twice (person_values), so containment both ways is the same list in any order.
  IF (v_staged @> p_values AND p_values @> v_staged) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  RETURN tenant_guard.create_person(p_tenant_id, v_identity, v_import.acting_profile_id, 'api', v_person, p_separate_from);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_crm_person(p_tenant_id uuid, p_operation_id uuid, p_values jsonb)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.create_crm_person(p_tenant_id, p_operation_id, p_values);
$$;

ALTER FUNCTION public.create_crm_person(uuid, uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_crm_person(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_crm_person(uuid, uuid, jsonb) TO authenticated;

CREATE FUNCTION public.create_imported_person(
  p_expected_tenant_id uuid,
  p_import_id uuid,
  p_row_number integer,
  p_acting_profile_id uuid,
  p_values jsonb,
  p_separate_from uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_subject text := p_import_id::text;
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id
     AND r.subject_id = v_subject
     AND r.subject_type = 'import';

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.create_imported_person(
    v_tenant, p_import_id, p_row_number, p_acting_profile_id, p_values, p_separate_from);
END;
$$;

ALTER FUNCTION public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
