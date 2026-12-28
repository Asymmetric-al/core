-- Restore the person commands only after the audit values migration has been reverted.
-- Recovery. If a marker or separation decision exists, keep the evidence and repair forward.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_imports, public.crm_shared_mailboxes, public.crm_person_receipts IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF pg_catalog.to_regclass('private.crm_audit_values') IS NOT NULL THEN
    RAISE EXCEPTION 'AL-620: roll back 20270357366596 before 20270357366594' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT FROM public.crm_shared_mailboxes)
     OR EXISTS (SELECT FROM public.crm_person_receipts WHERE separation_digest IS NOT NULL) THEN
    RAISE EXCEPTION 'AL-620 shared mailbox is in use: repair forward' USING ERRCODE = '55000';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.file_crm_duplicate(
  p_tenant_id uuid,
  p_import_id uuid,
  p_identity text,
  p_added_party_id uuid,
  p_matched_party_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_filing private.crm_duplicate_filings%ROWTYPE;
  v_added uuid;
  v_matched uuid;
  v_status text;
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('crm_duplicate_filing'), pg_catalog.hashtext(p_tenant_id::text));

  SELECT f.* INTO v_filing
    FROM private.crm_duplicate_filings AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.identity = p_identity;

  IF NOT FOUND THEN
    v_filing.tenant_id := p_tenant_id;
    v_filing.identity := p_identity;
    v_filing.import_id := p_import_id;
    v_filing.filed_at := pg_catalog.clock_timestamp();

    SELECT private.crm_surviving_donor(p_tenant_id, d.id) INTO v_added
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.party_id = p_added_party_id;

    SELECT private.crm_surviving_donor(p_tenant_id, d.id) INTO v_matched
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.party_id = p_matched_party_id;

    IF v_added <> v_matched THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('donor_merge_candidate'),
        pg_catalog.hashtext(
          p_tenant_id::text || ':' || LEAST(v_added, v_matched)::text || ':' || GREATEST(v_added, v_matched)::text));

      SELECT c.id, c.status INTO v_filing.candidate_id, v_status
        FROM public.donor_merge_candidates AS c
       WHERE c.tenant_id = p_tenant_id
         AND ((c.existing_donor_id = v_matched AND c.incoming_donor_id = v_added)
           OR (c.existing_donor_id = v_added AND c.incoming_donor_id = v_matched))
       ORDER BY c.status = 'open', c.created_at DESC, c.id
       LIMIT 1;

      IF NOT FOUND THEN
        INSERT INTO public.donor_merge_candidates
          (tenant_id, existing_donor_id, incoming_donor_id, confidence, signals)
        VALUES (p_tenant_id, v_matched, v_added, 'possible',
                pg_catalog.jsonb_build_array('people_import', p_reason))
        RETURNING id, status INTO v_filing.candidate_id, v_status;
      END IF;

      IF v_status = 'open' THEN
        v_filing.duplicate_kind := 'possible_duplicate';
        SELECT d.party_id INTO v_filing.other_party_id
          FROM public.donors AS d
         WHERE d.tenant_id = p_tenant_id
           AND d.id = v_matched;
      ELSE
        v_filing.candidate_id := NULL;
      END IF;
    END IF;

    INSERT INTO private.crm_duplicate_filings SELECT v_filing.*;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'duplicate_id', v_filing.candidate_id,
    'duplicate_kind', v_filing.duplicate_kind,
    'other_record_id', v_filing.other_party_id);
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_crm_person(p_tenant_id uuid, p_operation_id uuid, p_values jsonb)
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

CREATE OR REPLACE FUNCTION tenant_guard.create_imported_person(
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
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
  v_staged jsonb;
  v_person jsonb;
  v_identity text;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  -- hold_import locks the organization and the assignment before the import, so this does too.
  SELECT i.confirmed_by, i.acting_assignment_id
    INTO v_actor_id, v_assignment_id
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  v_proved := tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.run')
    AND tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'admin.crm.manage');

  SELECT * INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id
     FOR SHARE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  IF v_proved IS NOT TRUE OR p_acting_profile_id IS DISTINCT FROM v_import.acting_profile_id THEN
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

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
  v_party uuid;
  v_constraint text;
BEGIN
  IF p_actor_profile_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: a person is created for a known person' USING ERRCODE = '42501';
  END IF;

  -- Somebody who matches now (#2569): the matching rule is asked here, under this transaction's
  -- locks, with the values and without the people in p_separate_from. A match adds nobody. The
  -- import then answers refused / changed_since_check. The staff entry does not know that answer
  -- and needs one of its own. Until that function exists the unique index below is the only check,
  -- and p_separate_from changes nothing.

  -- Settlement takes the same lock before it looks for the person of an address.
  IF p_person ? 'email' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('donor_email_writer'),
      pg_catalog.hashtext(p_tenant_id::text || ':' || private.crm_email_key(p_person ->> 'email')));
  END IF;

  BEGIN
    v_party := public.donor_party_for_insert(p_tenant_id, NULL, v_name, NULL);

    PERFORM private.insert_crm_donor(
      p_tenant_id,
      v_party,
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

CREATE OR REPLACE FUNCTION tenant_guard.person_receipt_answer(p_tenant_id uuid, p_identity text, p_person jsonb)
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

CREATE OR REPLACE FUNCTION tenant_guard.person_values(p_values jsonb)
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

    IF v_item - ARRAY['field', 'value', 'country'] <> '{}'::jsonb
       OR (v_item ? 'country' AND v_item ->> 'field' IS DISTINCT FROM 'phone')
       OR (v_item ? 'country' AND (v_item ->> 'country' ~ '^[A-Z]{2}$') IS NOT TRUE)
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
      WHEN v_field = 'email' THEN pg_catalog.normalize(private.normalize_safety_text(v_item ->> 'value'), 'NFKC')
      ELSE private.normalize_safety_text(v_item ->> 'value')
    END;

    IF pg_catalog.char_length(v_text) > v_limit THEN
      RETURN NULL;
    END IF;

    IF v_text IS NOT NULL THEN
      v_person := v_person || pg_catalog.jsonb_build_object(v_field, v_text);

      IF v_item ? 'country' THEN
        v_person := v_person || pg_catalog.jsonb_build_object('phone_country', v_item -> 'country');
      END IF;
    END IF;
  END LOOP;

  IF NOT (v_person ? 'first_name' OR v_person ? 'last_name')
     OR (v_person ? 'email'
         AND (private.crm_email_key(v_person ->> 'email')
              ~ '^[^[:space:]@<>,;:"()\[\]\\]+@([a-z0-9-]|[^\u0001-\u007F])+(\.([a-z0-9-]|[^\u0001-\u007F])+)+$') IS NOT TRUE) THEN
    RETURN NULL;
  END IF;

  RETURN v_person;
END;
$$;

CREATE OR REPLACE FUNCTION private.check_crm_people(p_tenant_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row record;
  v_item record;
  v_limit integer;
  v_text text;
  v_seen text[];
  v_refused text[];
  v_given jsonb;
  v_person public.donors%ROWTYPE;
  v_archived boolean;
  v_holders uuid[];
  v_email text;
  v_name text;
  v_has_address boolean;
  v_same_address boolean;
  v_now text;
  v_kept boolean;
  v_changes jsonb;
  v_answers jsonb := '[]'::jsonb;
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);

  FOR v_row IN
    SELECT asked.row_number, asked.record_id, asked.given
      FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS asked (row_number integer, record_id uuid, given jsonb)
  LOOP
    v_seen := ARRAY[]::text[];
    v_refused := ARRAY[]::text[];
    v_given := '{}'::jsonb;
    v_changes := '[]'::jsonb;
    v_email := NULL;

    FOR v_item IN
      SELECT item.value ->> 'field' AS field,
             item.value ->> 'value' AS value,
             item.value - ARRAY['field', 'value', 'country'] = '{}'::jsonb
               AND pg_catalog.jsonb_typeof(item.value -> 'value') IS NOT DISTINCT FROM 'string'
               AND (NOT item.value ? 'country'
                    OR (item.value ->> 'field' = 'phone'
                        AND (item.value ->> 'country' ~ '^[A-Z]{2}$') IS TRUE)) AS is_known
        FROM pg_catalog.jsonb_array_elements(v_row.given) AS item (value)
    LOOP
      v_limit := CASE v_item.field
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
      v_text := private.normalize_safety_text(v_item.value);

      IF v_item.field = 'email' THEN
        v_text := pg_catalog.normalize(v_text, 'NFKC');
      END IF;

      IF v_limit IS NULL
         OR NOT v_item.is_known
         OR v_item.field = ANY (v_seen)
         OR pg_catalog.char_length(v_text) > v_limit
         OR (v_item.field = 'email'
             AND v_text IS NOT NULL
             AND (public.normalize_email(v_text)
                  ~ '^[^[:space:]@<>,;:"()\[\]\\]+@[^[:space:]\u0001-\u002C\u002E\u002F\u003A-\u0040\u005B-\u0060\u007B-\u007F]+(\.[^[:space:]\u0001-\u002C\u002E\u002F\u003A-\u0040\u005B-\u0060\u007B-\u007F]+)+$') IS NOT TRUE) THEN
        v_refused := v_refused || v_item.field;
      ELSIF v_text IS NOT NULL THEN
        v_given := v_given || pg_catalog.jsonb_build_object(v_item.field, v_text);

        IF v_item.field = 'email' THEN
          v_email := v_item.value;
        END IF;
      END IF;

      v_seen := v_seen || v_item.field;
    END LOOP;

    v_holders := ARRAY(SELECT h.id FROM private.crm_people_by_email(p_tenant_id, v_email) AS h);

    IF v_row.record_id IS NULL THEN
      -- The search would have found the one person who holds the address and agrees. With several
      -- holders, or with another value to correct, a second search would say the same again.
      IF pg_catalog.cardinality(v_holders) = 1
         AND pg_catalog.cardinality(v_refused) = 0
         AND EXISTS (
           SELECT
             FROM public.donors AS d
            WHERE d.tenant_id = p_tenant_id
              AND d.id = v_holders[1]
              AND private.crm_first_name_agrees(
                    d.type, private.crm_present_name(d), v_given ->> 'first_name', v_given ->> 'last_name')) THEN
        RAISE EXCEPTION 'crm: a person moved after the search' USING ERRCODE = 'CRM01';
      END IF;

      -- The e-mail address stands on one person of an organization, so a second one is refused here.
      IF pg_catalog.cardinality(v_holders) > 0 THEN
        v_refused := v_refused || 'email'::text;
      END IF;

      IF NOT (v_given ? 'first_name' OR v_given ? 'last_name') THEN
        v_refused := v_refused || ARRAY['first_name', 'last_name'];
      END IF;
    ELSE
      SELECT d.* INTO v_person
        FROM public.donors AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.party_id = v_row.record_id
         AND NOT EXISTS (
           SELECT FROM public.donor_merge_redirects AS m
            WHERE m.tenant_id = p_tenant_id AND m.merged_donor_id = d.id);

      IF NOT FOUND THEN
        RAISE EXCEPTION 'crm: a person moved after the search' USING ERRCODE = 'CRM01';
      END IF;

      v_archived := v_person.status IS NOT DISTINCT FROM 'archived' OR EXISTS (
        SELECT FROM public.parties AS p
         WHERE p.tenant_id = p_tenant_id
           AND p.id = v_person.party_id
           AND p.import_archived_at IS NOT NULL);

      IF pg_catalog.cardinality(v_holders) > 0
         AND v_person.email_normalized IS NULL
         AND NOT v_archived
         AND v_person.id <> ALL (v_holders) THEN
        v_refused := v_refused || 'email'::text;
      END IF;

      v_name := private.crm_folded_text(private.crm_present_name(v_person));

      SELECT pg_catalog.bool_or(private.normalize_safety_text(part.value) IS NOT NULL),
             pg_catalog.bool_and(
               private.crm_folded_text(part.value)
               IS NOT DISTINCT FROM private.crm_folded_text(v_given ->> ('address_' || part.key)))
        INTO v_has_address, v_same_address
        FROM (SELECT keys.key, v_person.address ->> keys.key AS value
                FROM pg_catalog.unnest(ARRAY['street', 'street2', 'city', 'state', 'zip', 'country']) AS keys (key)) AS part;

      FOR v_item IN
        SELECT given.key AS field, given.value
          FROM pg_catalog.jsonb_each_text(v_given) AS given
         ORDER BY pg_catalog.array_position(v_seen, given.key)
      LOOP
        v_kept := NULL;
        v_text := private.crm_folded_text(v_item.value);

        IF v_item.field = 'first_name' THEN
          IF v_name IS NULL THEN
            v_kept := false;
          ELSIF v_name <> v_text AND NOT pg_catalog.starts_with(v_name, v_text || ' ') THEN
            v_kept := true;
          END IF;
        ELSIF v_item.field = 'last_name' THEN
          IF v_name IS NULL THEN
            v_kept := false;
          ELSIF v_name <> v_text
                AND pg_catalog.right(v_name, pg_catalog.char_length(v_text) + 1) <> ' ' || v_text THEN
            v_kept := true;
          END IF;
        ELSIF v_item.field = 'email' THEN
          -- An address that the person's own merged record holds is this person's address.
          IF v_person.id <> ALL (v_holders) THEN
            v_kept := v_person.email_normalized IS NOT NULL;
          END IF;
        ELSIF v_item.field = 'phone' THEN
          v_now := private.crm_folded_text(v_person.phone);

          IF v_now IS NULL THEN
            v_kept := false;
          ELSIF v_now <> v_text THEN
            v_kept := true;
          END IF;
        ELSIF NOT v_has_address THEN
          v_kept := false;
        ELSIF NOT v_same_address THEN
          v_kept := true;
        END IF;

        IF v_kept THEN
          v_changes := v_changes || pg_catalog.jsonb_build_object('field', v_item.field, 'kept', true);
        ELSIF NOT v_kept AND NOT v_archived THEN
          v_changes := v_changes
            || pg_catalog.jsonb_build_object('field', v_item.field, 'kept', false, 'result', v_item.value);
        END IF;
      END LOOP;
    END IF;

    v_answers := v_answers || pg_catalog.jsonb_build_object(
      'row_number', v_row.row_number,
      'refused', (SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT r.field), '[]'::jsonb)
                    FROM pg_catalog.unnest(v_refused) AS r (field)),
      'changes', v_changes);
  END LOOP;

  RETURN v_answers;
END;
$$;

CREATE OR REPLACE FUNCTION private.find_crm_people(p_tenant_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);

  RETURN (
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'row_number', asked.row_number,
             'id', person.party_id,
             'revision', private.crm_person_revision(person),
             'agrees', private.crm_first_name_agrees(
               person.type, private.crm_present_name(person), asked.first_name, asked.last_name))
             ORDER BY asked.row_number, person.party_id), '[]'::jsonb)
      FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS asked (row_number integer, email text, first_name text, last_name text)
     CROSS JOIN LATERAL private.crm_people_by_email(p_tenant_id, asked.email) AS person);
END;
$$;

DROP FUNCTION private.crm_address_now(uuid, text, text, text, uuid[]);
DROP FUNCTION private.crm_surviving_people(uuid, uuid[]);
DROP FUNCTION private.crm_people_at_email(uuid, text);
DROP FUNCTION private.crm_typed_email(jsonb);
DROP FUNCTION private.crm_person_values(jsonb, boolean);

CREATE OR REPLACE FUNCTION private.guard_crm_person_receipt()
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

DROP FUNCTION private.crm_separation_digest(uuid[]);
DELETE FROM public.field_policies WHERE record_type = 'crm_person_receipts' AND field_key = 'separation_digest';
ALTER TABLE public.crm_person_receipts DROP COLUMN separation_digest;
DELETE FROM public.field_policies WHERE record_type = 'crm_shared_mailboxes';
DROP TABLE public.crm_shared_mailboxes;

NOTIFY pgrst, 'reload schema';

COMMIT;
