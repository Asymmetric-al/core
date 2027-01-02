-- Rollback for 20270357470600_al2598_run_reversal.sql.
-- Only before any Import reversal has been confirmed or opened a turn.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_imports,
           public.imports_migration_import_reversals,
           public.imports_migration_job_turns IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_import_reversals WHERE confirmed_at IS NOT NULL)
     OR EXISTS (SELECT FROM public.imports_migration_job_turns) THEN
    RAISE EXCEPTION 'imports: cannot roll back after an import reversal has been confirmed' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.ack_reversal_notice(uuid, uuid, bigint);
DROP FUNCTION IF EXISTS public.read_reversal_notice(uuid, uuid, bigint);
DROP FUNCTION IF EXISTS public.apply_reversal_chunk(uuid, uuid, bigint);
DROP FUNCTION IF EXISTS public.start_waiting_reversal(uuid, uuid, bigint);
DROP FUNCTION IF EXISTS public.resume_import_reversal(uuid, uuid, uuid, uuid, uuid, bigint, integer);
DROP FUNCTION IF EXISTS public.stop_import_reversal(uuid, uuid, uuid, uuid, uuid, bigint, integer);
DROP FUNCTION IF EXISTS public.confirm_import_reversal(uuid, uuid, uuid, uuid, uuid, bigint, integer, jsonb);

CREATE OR REPLACE FUNCTION tenant_guard.hold_reversal(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_needs_lease boolean, p_giving_up boolean DEFAULT false, OUT outcome text, OUT refusal text, OUT parent public.imports_migration_imports, OUT attempt public.imports_migration_import_reversals, OUT lease public.workflow_chunk_leases, OUT chunk integer)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_dispatch public.workflow_dispatch_requests%ROWTYPE;
  v_generation integer;
  v_proved boolean;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT d.* INTO v_dispatch
    FROM public.workflow_dispatch_requests AS d
   WHERE d.id = p_dispatch_request_id AND d.tenant_id = p_tenant_id
     FOR NO KEY UPDATE OF d;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant' USING ERRCODE = '42501';
  END IF;

  outcome := 'not_found';
  IF (v_dispatch.product_area = 'imports-migration' AND v_dispatch.workflow_name = 'workflows/chunk.requested'
      AND v_dispatch.subject_type = 'import_reversal'
      AND v_dispatch.subject_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      AND v_dispatch.context ->> 'planRevision' ~ '^[1-9][0-9]{0,8}$'
      AND v_dispatch.context ->> 'chunk' ~ '^[1-9][0-9]{0,8}$') IS NOT TRUE THEN
    RETURN;
  END IF;
  v_generation := (v_dispatch.context ->> 'planRevision')::integer;
  chunk := (v_dispatch.context ->> 'chunk')::integer;
  IF v_dispatch.idempotency_key IS DISTINCT FROM
     'workflow-chunk/import_reversal/' || v_dispatch.subject_id || '/' || v_generation::text || '/' || chunk::text THEN
    RETURN;
  END IF;

  SELECT l.* INTO lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id AND l.subject_type = v_dispatch.subject_type
     AND l.subject_id = v_dispatch.subject_id AND l.plan_revision = v_generation AND l.chunk_key = chunk
     FOR UPDATE OF l;
  IF p_needs_lease IS NOT FALSE AND (lease.dispatch_request_id = p_dispatch_request_id
       AND lease.fencing_token = p_fencing_token
       AND (lease.status = 'completed' OR lease.lease_expires_at > pg_catalog.clock_timestamp())) IS NOT TRUE THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  SELECT a.* INTO attempt
    FROM public.imports_migration_import_reversals AS a
   WHERE a.tenant_id = p_tenant_id AND a.environment = private.imports_environment()
     AND a.reversal_id = v_dispatch.subject_id::uuid;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_proved := tenant_guard.prove_live_assignment(
    p_tenant_id, attempt.acting_user, attempt.acting_assignment, 'imports.reverse');

  SELECT i.* INTO STRICT parent
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id AND i.environment = attempt.environment AND i.id = attempt.import_id
     FOR UPDATE OF i;
  SELECT a.* INTO STRICT attempt
    FROM public.imports_migration_import_reversals AS a
   WHERE a.tenant_id = p_tenant_id AND a.environment = attempt.environment AND a.import_id = attempt.import_id
     AND a.reversal_id = attempt.reversal_id
     FOR UPDATE OF a;

  outcome := 'found';
  IF attempt.generation <> v_generation OR v_dispatch.context IS DISTINCT FROM pg_catalog.jsonb_build_object(
       'planRevision', v_generation, 'chunk', chunk, 'actorId', attempt.acting_profile) THEN
    refusal := 'gone';
  ELSIF chunk < attempt.next_chunk THEN
    refusal := 'replayed';
  ELSIF attempt.state <> 'preparing' OR attempt.abandoned_at IS NOT NULL OR chunk > attempt.next_chunk
        OR (v_dispatch.status = 'dead_letter' AND p_giving_up IS NOT TRUE) THEN
    refusal := 'gone';
  ELSIF v_proved IS NOT TRUE
        OR private.eve_actor_profile_id(attempt.acting_user) IS DISTINCT FROM attempt.acting_profile THEN
    refusal := 'authority_lost';
  ELSE
    PERFORM tenant_guard.hold_reversal_switches(p_tenant_id);
    IF tenant_guard.reversal_is_on(p_tenant_id) THEN
      refusal := tenant_guard.reversal_closed(attempt, parent, pg_catalog.clock_timestamp());
    ELSE
      refusal := 'import_reversal_off';
    END IF;
  END IF;

  IF p_needs_lease IS NOT FALSE AND lease.status <> 'completed'
     AND lease.lease_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.hold_import_write(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_import_id uuid, p_plan_revision integer, p_acting_profile_id uuid, p_row_number integer)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_end bigint;
BEGIN
  IF EXISTS (
    SELECT FROM public.workflow_dispatch_requests AS d
     WHERE d.tenant_id = p_tenant_id AND d.id = p_dispatch_request_id
       AND d.subject_type = 'import_review') THEN
    RETURN tenant_guard.hold_held_row_write(p_tenant_id, p_dispatch_request_id, p_fencing_token,
      p_import_id, p_plan_revision, p_acting_profile_id, p_row_number);
  END IF;

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  IF v_held.outcome IS DISTINCT FROM 'held' THEN
    RETURN v_held.outcome;
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_end := v_lease.chunk_key::bigint * v_lease.chunk_size;
  IF (v_import.id = p_import_id
      AND v_import.plan_revision = p_plan_revision
      AND v_import.acting_profile_id = p_acting_profile_id
      AND v_import.writing_token = p_fencing_token
      AND v_import.handed_out_to = v_end
      AND (v_import.status = 'importing' OR
           (v_import.status = 'stopping' AND v_import.importing_stopped = 'stopped_by_person'))
      AND v_lease.lease_expires_at > pg_catalog.clock_timestamp()
      AND EXISTS (
        SELECT FROM public.imports_migration_staged_rows AS s
         WHERE s.tenant_id = v_import.tenant_id
           AND s.environment = v_import.environment
           AND s.import_id = v_import.id
           AND s.plan_revision = v_import.plan_revision
           AND s.row_number = p_row_number
           AND NOT s.omitted_at_confirmation
           AND s.position > v_end - v_lease.chunk_size
           AND s.position <= v_end
           AND (s.planned IN ('new', 'fill_in')
                OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
           AND NOT EXISTS (
             SELECT FROM public.imports_migration_row_outcomes AS o
              WHERE o.tenant_id = s.tenant_id
                AND o.environment = s.environment
                AND o.import_id = s.import_id
                AND o.row_number = s.row_number))) IS NOT TRUE THEN
    RETURN 'refused';
  END IF;

  RETURN 'held';
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.hold_held_review(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_needs_lease boolean, p_giving_up boolean DEFAULT false, OUT outcome text, OUT refusal text, OUT parent public.imports_migration_imports, OUT held public.imports_migration_held_rows, OUT lease public.workflow_chunk_leases)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_dispatch public.workflow_dispatch_requests%ROWTYPE;
  v_receipt public.imports_migration_held_review_requests%ROWTYPE;
  v_chunk integer;
  v_plan integer;
  v_proved boolean;
  v_suspended boolean;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT d.* INTO v_dispatch
    FROM public.workflow_dispatch_requests AS d
   WHERE d.id = p_dispatch_request_id AND d.tenant_id = p_tenant_id
     FOR NO KEY UPDATE OF d;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant' USING ERRCODE = '42501';
  END IF;

  outcome := 'not_found';
  IF (v_dispatch.product_area = 'imports-migration' AND v_dispatch.workflow_name = 'workflows/chunk.requested'
      AND v_dispatch.subject_type = 'import_review'
      AND v_dispatch.subject_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      AND v_dispatch.context ->> 'planRevision' ~ '^[1-9][0-9]{0,8}$'
      AND v_dispatch.context ->> 'chunk' ~ '^[1-9][0-9]{0,2}$'
      AND v_dispatch.context ->> 'actorId' IS NOT NULL) IS NOT TRUE THEN
    RETURN;
  END IF;
  v_chunk := (v_dispatch.context ->> 'chunk')::integer;
  v_plan := (v_dispatch.context ->> 'planRevision')::integer;
  IF v_dispatch.idempotency_key IS DISTINCT FROM
     'workflow-chunk/import_review/' || v_dispatch.subject_id || '/' || v_plan::text || '/' || v_chunk::text THEN
    RETURN;
  END IF;

  SELECT l.* INTO lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id AND l.subject_type = v_dispatch.subject_type
     AND l.subject_id = v_dispatch.subject_id AND l.plan_revision = v_plan AND l.chunk_key = v_chunk
     FOR UPDATE OF l;
  IF p_needs_lease IS NOT FALSE AND (lease.dispatch_request_id = p_dispatch_request_id
       AND lease.fencing_token = p_fencing_token AND lease.chunk_size = 1
       AND lease.status = 'leased' AND lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  SELECT q.* INTO v_receipt
    FROM public.imports_migration_held_review_requests AS q
   WHERE q.tenant_id = p_tenant_id AND q.environment = private.imports_environment()
     AND q.request_id = v_dispatch.subject_id::uuid AND q.plan_revision = v_plan;
  IF NOT FOUND OR v_receipt.rows[v_chunk] IS NULL
     OR v_dispatch.context IS DISTINCT FROM pg_catalog.jsonb_build_object(
       'planRevision', v_plan, 'chunk', v_chunk, 'actorId', v_receipt.profile_id) THEN
    RETURN;
  END IF;

  v_suspended := private.share_lock_tenant(p_tenant_id) = 'suspended';
  v_proved := NOT v_suspended AND tenant_guard.prove_live_assignment(
    p_tenant_id, v_receipt.actor_id, v_receipt.assignment_id, 'imports.run');

  SELECT i.* INTO parent
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id AND i.environment = v_receipt.environment AND i.id = v_receipt.import_id
     AND i.plan_revision = v_receipt.plan_revision AND i.confirmed_at IS NOT NULL AND i.kind = 'people_import'
     FOR UPDATE OF i;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF p_needs_lease IS FALSE AND lease.status = 'completed' AND lease.dispatch_request_id = p_dispatch_request_id THEN
    outcome := 'completed';
    RETURN;
  END IF;

  outcome := 'ended';
  IF v_dispatch.status = 'dead_letter' AND p_giving_up IS NOT TRUE THEN
    RETURN;
  END IF;
  SELECT h.* INTO held
    FROM public.imports_migration_held_rows AS h
   WHERE h.tenant_id = parent.tenant_id AND h.environment = parent.environment
     AND h.import_id = parent.id AND h.plan_revision = parent.plan_revision
     AND h.state = 'held' AND h.review_request_id = v_receipt.request_id AND h.review_code IS NULL
   ORDER BY h.row_number LIMIT 1 FOR UPDATE OF h;
  IF NOT FOUND OR held.row_number <> v_receipt.rows[v_chunk] THEN
    RETURN;
  END IF;

  outcome := 'held';
  IF v_suspended THEN
    refusal := 'organization_suspended';
  ELSIF v_proved IS NOT TRUE OR private.eve_actor_profile_id(v_receipt.actor_id) IS DISTINCT FROM v_receipt.profile_id
        OR (authz.assignment_capabilities(v_receipt.assignment_id)
          @> ARRAY['imports.view','imports.prepare','imports.run']) IS NOT TRUE THEN
    refusal := 'authority_lost';
  ELSIF (SELECT s.is_on FROM public.imports_migration_switch_changes AS s
          WHERE s.tenant_id = parent.tenant_id AND s.environment = parent.environment AND s.target = parent.kind
          ORDER BY s.revision DESC LIMIT 1) IS NOT TRUE THEN
    refusal := 'not_switched_on';
  ELSIF held.review_changes @> '[{"kept":false,"replaces":true}]'::jsonb
        AND ('imports.replace_values' = ANY(authz.assignment_capabilities(v_receipt.assignment_id))) IS NOT TRUE THEN
    refusal := 'replace_not_held';
  END IF;

  IF p_needs_lease IS NOT FALSE AND lease.lease_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.store_import_effects(p_import public.imports_migration_imports, p_rows jsonb, p_written_in text, p_written_by uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_rows jsonb := pg_catalog.jsonb_strip_nulls(p_rows);
  v_broken integer;
  v_stored integer;
BEGIN
  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_array_elements(v_rows) AS r (item)
     WHERE pg_catalog.jsonb_typeof(r.item -> 'effects') <> 'array') THEN
    RAISE EXCEPTION 'imports: the effects of a row are not a list' USING ERRCODE = '22023';
  END IF;

  WITH kinds AS (
    SELECT * FROM (VALUES
      ('person_created', ARRAY['person', 'household'], false, false, false, NULL::text[], NULL::text),
      ('person_unarchived', ARRAY['person'], false, false, false, NULL, NULL),
      ('restriction_added', ARRAY['person', 'restriction'], true, true, false, NULL, NULL),
      ('evidence_kept', ARRAY['opt_in'], true, true, false, NULL, NULL),
      ('household_created', ARRAY['household'], false, true, false, NULL, NULL),
      ('household_linked', ARRAY['household'], false, true, true, NULL, NULL),
      ('field_filled', ARRAY['fill_in'], true, false, false, ARRAY['absent', 'null', 'empty'], NULL),
      ('field_replaced', ARRAY['fill_in'], true, false, false, ARRAY['value'], NULL),
      ('field_cleared', ARRAY['fill_in'], true, false, false, ARRAY['value'], NULL),
      ('tags_changed', ARRAY['fill_in'], true, false, false, ARRAY['absent', 'empty', 'value'], 'tag_set'),
      ('contact_added', ARRAY['fill_in'], true, true, false, NULL, NULL),
      ('contact_made_main', ARRAY['fill_in'], true, true, false, ARRAY['absent', 'value'], 'detail'),
      ('address_added', ARRAY['fill_in'], true, true, false, NULL, NULL),
      ('address_ended', ARRAY['fill_in'], true, true, true, ARRAY['null', 'value'], 'date'),
      ('list_joined', ARRAY['person', 'fill_in'], true, true, true, NULL, NULL),
      ('mailbox_shared', ARRAY['fill_in'], true, false, false, NULL, NULL)
    ) AS v (kind, parts, has_field, has_item, has_parent, states, value_type)
  ), rows AS (
    SELECT i.place, r.*
      FROM pg_catalog.jsonb_array_elements(v_rows) WITH ORDINALITY AS i (item, place)
     CROSS JOIN LATERAL pg_catalog.jsonb_to_record(i.item) AS r (
             outcome text, reason_code text, saved_with_kept boolean, record_id uuid, changes jsonb, changed boolean,
             restores boolean, by_receipt boolean, effects jsonb)
     WHERE r.effects IS NOT NULL
  ), planned AS (
    -- The changes of the row that were to be written, once for each field.
    SELECT r.place, c.item ->> 'field' AS field_key,
           pg_catalog.bool_or(c.item ->> 'replaces' IS DISTINCT FROM 'true'
                              AND c.item ->> 'clears' IS DISTINCT FROM 'true') AS fills,
           pg_catalog.bool_or(c.item -> 'replaces' = 'true'::jsonb) AS replaces,
           pg_catalog.bool_or(c.item -> 'clears' = 'true'::jsonb) AS clears
      FROM rows AS r
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(r.changes) AS c (item)
     WHERE c.item -> 'kept' = 'false'::jsonb
     GROUP BY r.place, c.item ->> 'field'
  ), effects AS (
    SELECT r.place, e.item, e.item ->> 'kind' AS kind, e.item ->> 'part' AS part, e.item -> 'before' AS before
      FROM rows AS r
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(r.effects) AS e (item)
  ), broken AS (
    -- The branches keep their order, so that an ID is read as one only after it has been checked.
    SELECT CASE
             WHEN (CASE WHEN pg_catalog.jsonb_typeof(e.item) = 'object'
                     THEN e.item - ARRAY['part', 'kind', 'record_id', 'field_key', 'item_id', 'parent_id', 'write_id',
                                         'before'] = '{}'::jsonb
                     ELSE false END
                   AND e.part = ANY (k.parts)
                   AND (e.item ? 'field_key') = k.has_field
                   AND (e.item ? 'item_id') = k.has_item
                   AND (e.item ? 'parent_id') = k.has_parent
                   AND (e.item ? 'before') = (k.states IS NOT NULL)
                   AND (e.item ? 'write_id' OR (r.by_receipt AND e.kind = 'person_created'))
                   AND (NOT k.has_field
                        OR (pg_catalog.jsonb_typeof(e.item -> 'field_key') = 'string'
                            AND pg_catalog.btrim(e.item ->> 'field_key') <> ''
                            AND pg_catalog.octet_length(e.item ->> 'field_key') <= 200))
                   AND CASE WHEN pg_catalog.jsonb_typeof(e.before) = 'object'
                         THEN e.before - ARRAY['state', 'type', 'value', 'write_id'] = '{}'::jsonb
                         ELSE k.states IS NULL END
                   AND pg_catalog.pg_input_is_valid(e.item ->> 'record_id', 'uuid')
                   AND coalesce(pg_catalog.pg_input_is_valid(e.item ->> 'item_id', 'uuid'), true)
                   AND coalesce(pg_catalog.pg_input_is_valid(e.item ->> 'parent_id', 'uuid'), true)
                   AND coalesce(pg_catalog.pg_input_is_valid(e.item ->> 'write_id', 'uuid'), true)) IS NOT TRUE THEN 1
             WHEN (e.item ->> 'record_id')::uuid IS DISTINCT FROM r.record_id
                  AND NOT (e.part = 'household' AND e.kind IN ('person_created', 'household_linked')) THEN 2
             WHEN CASE e.kind
                    WHEN 'field_filled' THEN p.fills AND e.before ->> 'state' IS DISTINCT FROM 'value'
                    WHEN 'field_replaced' THEN p.replaces AND e.before ->> 'state' = 'value'
                    WHEN 'field_cleared' THEN p.clears AND e.before ->> 'state' = 'value'
                    WHEN 'mailbox_shared' THEN p.field_key IS NOT NULL
                    ELSE true END IS NOT TRUE THEN 3
             WHEN k.states IS NOT NULL
                  AND (e.before ->> 'state' = ANY (k.states)
                       AND CASE WHEN e.before ->> 'state' = 'value'
                             THEN pg_catalog.jsonb_typeof(e.before -> 'type') = 'string'
                                  AND pg_catalog.jsonb_typeof(e.before -> 'value') = 'string'
                                  AND e.before ->> 'type' = coalesce(k.value_type, e.before ->> 'type')
                             ELSE NOT (e.before ? 'type' OR e.before ? 'value') END
                       AND coalesce(pg_catalog.pg_input_is_valid(e.before ->> 'write_id', 'uuid'),
                                    e.before ->> 'state' = 'absent')) IS NOT TRUE THEN 4
           END AS rule
      FROM effects AS e
      JOIN rows AS r ON r.place = e.place
      LEFT JOIN kinds AS k ON k.kind = e.kind
      LEFT JOIN planned AS p ON p.place = e.place AND p.field_key = e.item ->> 'field_key'
    UNION ALL
    SELECT CASE
             WHEN n.restored > coalesce(r.restores, false)::integer THEN 5
             WHEN CASE r.outcome
                    WHEN 'added' THEN n.created = 1 AND n.filled = 0
                    WHEN 'filled_in' THEN n.created = 0 AND n.stored > 0
                    WHEN 'kept' THEN n.created = 0 AND (n.stored = 0 OR r.saved_with_kept)
                    WHEN 'not_filled_in' THEN n.created = 0
                      AND (n.stored = 0 OR r.reason_code IN ('restriction_partly_saved', 'row_unfinished'))
                    ELSE n.stored = 0 END IS NOT TRUE THEN 5
             WHEN r.outcome NOT IN ('added', 'not_added')
                  AND coalesce(r.changed, false) <> (n.stored > 0) THEN 6
           END
      FROM rows AS r
     CROSS JOIN LATERAL (
             SELECT pg_catalog.count(*) AS stored,
                    pg_catalog.count(*) FILTER (WHERE e.item ->> 'part' = 'fill_in') AS filled,
                    pg_catalog.count(*) FILTER (WHERE e.item ->> 'part' = 'person'
                                                  AND e.item ->> 'kind' = 'person_created') AS created,
                    pg_catalog.count(*) FILTER (WHERE e.item ->> 'kind' = 'person_unarchived') AS restored
               FROM pg_catalog.jsonb_array_elements(r.effects) AS e (item)) AS n
  )
  SELECT pg_catalog.min(b.rule) INTO v_broken FROM broken AS b;

  IF v_broken IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = (ARRAY[
      'imports: an effect does not fit its kind',
      'imports: an effect names another person',
      'imports: an effect does not fit the planned change',
      'imports: an earlier value is not complete',
      'imports: the effects do not fit the outcome',
      'imports: the effects do not fit what the row changed'])[v_broken];
  END IF;

  INSERT INTO public.imports_migration_import_effects (
    tenant_id, environment, import_id, row_number, ordinal, kind, part, stays, record_id, field_key, item_id,
    parent_id, write_id, written_in, written_by, retention_class
  )
  SELECT p_import.tenant_id, p_import.environment, p_import.id, (r.item ->> 'row_number')::integer, i.ordinal,
         e.kind, e.part, e.kind IN ('restriction_added', 'evidence_kept'), e.record_id, e.field_key, e.item_id,
         e.parent_id, e.write_id, p_written_in, p_written_by, 'run_evidence'
    FROM pg_catalog.jsonb_array_elements(v_rows) WITH ORDINALITY AS r (item, place)
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(r.item -> 'effects') WITH ORDINALITY AS i (effect, ordinal)
   CROSS JOIN LATERAL pg_catalog.jsonb_to_record(i.effect) AS e (
           kind text, part text, record_id uuid, field_key text, item_id uuid, parent_id uuid, write_id uuid)
   ORDER BY r.place, i.ordinal;
  GET DIAGNOSTICS v_stored = ROW_COUNT;

  INSERT INTO public.imports_migration_reversal_prior_values (
    tenant_id, environment, import_id, row_number, ordinal, before_state, value_type, before_value,
    before_write_id, retention_class
  )
  SELECT p_import.tenant_id, p_import.environment, p_import.id, (r.item ->> 'row_number')::integer, i.ordinal,
         b.state, b.type, b.value, b.write_id, 'reversal_prior_values'
    FROM pg_catalog.jsonb_array_elements(v_rows) AS r (item)
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(r.item -> 'effects') WITH ORDINALITY AS i (effect, ordinal)
   CROSS JOIN LATERAL pg_catalog.jsonb_to_record(i.effect -> 'before') AS b (
           state text, type text, value text, write_id uuid)
   WHERE i.effect ? 'before';

  RETURN v_stored;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.list_sweep_artifacts(p_tenant_id uuid, p_source text, p_after uuid, p_limit integer, p_only uuid)
 RETURNS TABLE(artifact_id uuid, artifact_class public.imports_migration_retention_class, needed_classes text[], due_at timestamp with time zone, kept_because text)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_closed timestamptz := private.imports_tenant_closed_at(p_tenant_id);
BEGIN
  IF p_source = 'uploads' THEN
    RETURN QUERY SELECT * FROM tenant_guard.list_upload_artifacts(p_tenant_id, p_after, p_limit, p_only);
    RETURN;
  END IF;

  IF p_source = 'plan_edit_values' THEN
    RETURN QUERY
    SELECT i.id, 'plan_edit_cell_values'::public.imports_migration_retention_class,
           ARRAY['plan_edit_cell_values'],
           private.imports_deletion_date('plan_edit_cell_values', pg_catalog.jsonb_build_object(
             'reversal_window_ends_at', coalesce(i.first_finished_at, i.finished_at) + interval '720 hours')),
           CASE WHEN i.finished_at IS NULL THEN 'in_use' END
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id AND i.environment = private.imports_environment()
       AND i.confirmed_at IS NOT NULL
       AND (p_only IS NULL OR i.id = p_only)
       AND (p_after IS NULL OR i.id > p_after)
       AND EXISTS (SELECT FROM public.imports_migration_plan_edit_values AS v
                    WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.import_id = i.id)
     ORDER BY i.id LIMIT p_limit;
    RETURN;
  END IF;

  -- An import that was resumed keeps its date while it runs, so its end is asked as well.
  IF p_source = 'reversal_prior_values' THEN
    RETURN QUERY
    SELECT i.id, 'reversal_prior_values'::public.imports_migration_retention_class,
           ARRAY['reversal_prior_values'],
           private.imports_deletion_date('reversal_prior_values', pg_catalog.jsonb_build_object(
             'reversal_window_ends_at', i.reversal_deadline, 'reversal_running', false)),
           CASE WHEN i.finished_at IS NULL OR i.reversal_deadline IS NULL THEN 'in_use' END
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id AND i.environment = private.imports_environment()
       AND i.confirmed_at IS NOT NULL
       AND (p_only IS NULL OR i.id = p_only)
       AND (p_after IS NULL OR i.id > p_after)
       AND EXISTS (SELECT FROM public.imports_migration_reversal_prior_values AS v
                    WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.import_id = i.id)
     ORDER BY i.id LIMIT p_limit;
    RETURN;
  END IF;

  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT i.id,
         k.artifact_class,
         CASE WHEN k.artifact_class = 'import_draft' AND s.staged THEN ARRAY['import_draft', 'run_staging']
              ELSE ARRAY[k.artifact_class::text] END,
         CASE k.artifact_class
           WHEN 'import_draft' THEN tenant_guard.draft_discard_due(i)
           WHEN 'run_staging' THEN private.imports_deletion_date('run_staging', pg_catalog.jsonb_build_object(
             'committed_at', coalesce(i.first_finished_at, i.finished_at), 'final_run', false, 'tenant_closed_at', v_closed))
         END,
         CASE
           WHEN k.artifact_class = 'import_draft'
                AND tenant_guard.import_draft_file_in_use(i.tenant_id, i.id, i.file_id) THEN 'in_use'
           WHEN k.artifact_class = 'import_draft'
                AND i.checking_revision IS NOT NULL AND i.checking_stopped IS NULL
                AND EXISTS (
                  SELECT FROM public.workflow_dispatch_requests AS r
                   WHERE r.tenant_id = i.tenant_id
                     AND r.subject_type = 'import_plan'
                     AND r.subject_id = i.id::text
                     AND r.context ->> 'planRevision' = i.checking_revision::text
                     AND (r.status IN ('pending', 'processing', 'failed')
                          OR (r.status = 'dispatched' AND r.lease_expires_at IS NOT NULL))) THEN 'in_use'
           WHEN k.artifact_class = 'run_staging'
                AND i.status IN ('waiting_to_start', 'importing', 'stopping') THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND i.status IN ('done', 'needs_attention', 'stopped', 'failed')
                AND tenant_guard.import_still_files_duplicates(i.tenant_id, i.id) THEN 'in_use'
           WHEN k.artifact_class = 'run_staging'
                AND i.id = tenant_guard.import_with_open_review(i.tenant_id) THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND i.status NOT IN ('stopped', 'failed') AND EXISTS (
             SELECT FROM public.imports_migration_held_rows AS h
              WHERE h.tenant_id = i.tenant_id
                AND h.environment = i.environment
                AND h.import_id = i.id
                AND h.plan_revision = i.plan_revision
                AND h.state = 'held') THEN 'waiting_for_review'
         END
    FROM public.imports_migration_imports AS i
   CROSS JOIN LATERAL (
     SELECT EXISTS (
       SELECT FROM public.imports_migration_mapping_versions AS m
        WHERE m.tenant_id = i.tenant_id
          AND m.environment = i.environment
          AND m.import_id = i.id) AS staged) AS s
   CROSS JOIN LATERAL (
     SELECT (CASE WHEN i.confirmed_at IS NULL THEN
                    CASE WHEN i.kind IN ('people_import', 'gift_file')
                              AND (i.status <> 'discarded' OR s.staged) THEN 'import_draft' END
                  WHEN s.staged THEN 'run_staging'
             END)::public.imports_migration_retention_class AS artifact_class) AS k
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND (p_only IS NULL OR i.id = p_only)
     AND (p_after IS NULL OR i.id > p_after)
   ORDER BY i.id
   LIMIT p_limit;
END;
$function$;

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 16;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.import_results(i public.imports_migration_imports)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'finished_at', i.finished_at,
    'reversal_deadline', i.reversal_deadline,
    'review_deadline', CASE WHEN i.held_count > i.expired_count + i.reviewed_count
      THEN tenant_guard.import_review_ends_at(i) END,
    'review_ended', coalesce(i.held_count > i.expired_count + i.reviewed_count, false)
      AND tenant_guard.import_review_ended(i, pg_catalog.statement_timestamp()),
    'outcomes', CASE WHEN i.confirmed_at IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'added', i.written_count,
      'not_added', i.not_written_count,
      'filled_in', i.filled_in_count + i.review_filled_in_count,
      'not_filled_in', i.not_filled_in_count + i.review_not_filled_in_count,
      'no_change', coalesce(i.no_change_count, 0) + i.review_no_change_count,
      'kept', coalesce(i.kept_count, 0) - coalesce(i.update_count - i.fill_in_count, 0)
              + i.kept_outcome_count + i.review_kept_count,
      'left_out', coalesce(i.left_out_count, 0) + i.expired_count + i.review_left_out_count,
      'held', coalesce(i.held_count, 0) - i.expired_count - i.reviewed_count,
      'waiting', CASE WHEN i.finished_at IS NULL THEN remaining ELSE 0 END,
      'partly_saved', i.partly_saved_count,
      'no_result', i.no_result_count,
      'not_reached', CASE WHEN i.finished_at IS NOT NULL THEN remaining - i.partly_saved_count - i.no_result_count ELSE 0 END)
    END)
  FROM (SELECT coalesce(i.new_count, 0) + coalesce(i.update_count, 0)
               - i.written_count - i.not_written_count - i.filled_in_count
               - i.not_filled_in_count - i.kept_outcome_count AS remaining) AS pending;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.import_history(p_import public.imports_migration_imports, p_viewer uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH snap AS (
    SELECT s.prior_history_kinds AS kinds
      FROM public.imports_migration_import_steps AS s
     WHERE s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
       AND s.prior_history_kinds IS NOT NULL
     ORDER BY s.revision DESC
     LIMIT 1
  ), done AS (
    SELECT s.revision, s.actor_id, s.recorded_at,
           coalesce(
             s.history_kind,
             (SELECT snap.kinds ->> s.revision::text FROM snap),
             CASE
               WHEN s.step = 'rows_decided' AND s.revision IN (
                 SELECT e.revision
                   FROM public.imports_migration_plan_edits AS e
                  WHERE e.tenant_id = p_import.tenant_id
                    AND e.environment = p_import.environment
                    AND e.import_id = p_import.id
                    AND e.edit_kind <> 'exclude') THEN 'rows_corrected'
               WHEN s.step = 'file_recorded' AND NOT EXISTS (
                 SELECT FROM public.imports_migration_uploads AS u
                  WHERE u.tenant_id = s.tenant_id
                    AND u.environment = s.environment
                    AND u.operation_id = s.operation_id) AND EXISTS (
                 SELECT FROM public.imports_migration_uploads AS u
                  WHERE u.tenant_id = p_import.tenant_id
                    AND u.environment = p_import.environment
                    AND u.id = p_import.file_id) THEN 'file_read_again'
               WHEN s.clear_choice IS NOT NULL THEN 'clear_' || (s.clear_choice ->> 'action')
               ELSE s.step END) AS kind
      FROM public.imports_migration_import_steps AS s
     WHERE s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
    UNION ALL
    SELECT p_import.revision, p_import.checking_actor_id, p_import.checking_started_at, 'check_asked'
     WHERE p_import.checking_started_at IS NOT NULL
    UNION ALL
    -- A discarded draft keeps no open check. Its last step says who had asked for one.
    SELECT s.revision - 1, s.check_asked_by, s.check_asked_at, 'check_asked'
      FROM public.imports_migration_import_steps AS s
     WHERE s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
       AND s.check_asked_at IS NOT NULL
    UNION ALL
    -- One line for each reviewer, decision and revision: reviewers who take turns push no line out.
    SELECT r.import_revision, r.actor_id, pg_catalog.max(r.reviewed_at),
           CASE r.decision WHEN 'leave_out' THEN 'held_rows_left_out' ELSE 'held_rows_brought_in' END
      FROM public.imports_migration_held_reviews AS r
     WHERE r.tenant_id = p_import.tenant_id
       AND r.environment = p_import.environment
       AND r.import_id = p_import.id
     GROUP BY r.import_revision, r.actor_id, r.decision
  ), runs AS (
    SELECT d.*,
           pg_catalog.row_number() OVER (ORDER BY d.revision, d.recorded_at)
           - pg_catalog.row_number() OVER (PARTITION BY d.kind, d.actor_id ORDER BY d.revision, d.recorded_at) AS run
      FROM done AS d
  ), newest AS (
    (SELECT r.kind, r.actor_id,
            pg_catalog.min(r.recorded_at) AS first_at,
            pg_catalog.max(r.recorded_at) AS last_at,
            pg_catalog.max(r.revision) AS revision
       FROM runs AS r
      GROUP BY r.kind, r.actor_id, r.run
      ORDER BY pg_catalog.max(r.revision) DESC, pg_catalog.max(r.recorded_at) DESC
      LIMIT 200)
    UNION ALL
    -- A download changes nothing, so it has a limit of its own and pushes no step out. One line for each
    -- person, kind of download and revision.
    (SELECT a.activity, a.actor_id,
            pg_catalog.min(a.recorded_at),
            pg_catalog.max(a.recorded_at),
            a.import_revision
       FROM public.imports_migration_import_activity AS a
      WHERE a.tenant_id = p_import.tenant_id
        AND a.environment = p_import.environment
        AND a.import_id = p_import.id
        AND a.activity IN ('rows_downloaded', 'results_downloaded')
      GROUP BY a.import_revision, a.actor_id, a.activity
      ORDER BY a.import_revision DESC, pg_catalog.max(a.recorded_at) DESC
      LIMIT 20)
  )
  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', n.kind, 'name', p.name, 'yours', n.actor_id IS NOT DISTINCT FROM p_viewer,
             'first_at', n.first_at, 'last_at', n.last_at, 'revision', n.revision)
           ORDER BY n.revision, n.last_at), '[]'::jsonb)
    FROM newest AS n
    LEFT JOIN (
      SELECT a.actor_id, CASE WHEN a.actor_id IS NOT NULL THEN tenant_guard.import_person_name(p_import.tenant_id, a.actor_id) END AS name
        FROM (SELECT DISTINCT m.actor_id FROM newest AS m) AS a
    ) AS p ON p.actor_id IS NOT DISTINCT FROM n.actor_id;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION IF EXISTS tenant_guard.ack_reversal_notice(uuid, uuid, bigint);
DROP FUNCTION IF EXISTS tenant_guard.read_reversal_notice(uuid, uuid, bigint);
DROP FUNCTION IF EXISTS tenant_guard.apply_reversal_chunk(uuid, uuid, bigint);
DROP FUNCTION IF EXISTS tenant_guard.start_waiting_reversal(uuid, uuid, bigint);
DROP FUNCTION IF EXISTS tenant_guard.resume_import_reversal(uuid, uuid, uuid, uuid, uuid, uuid, bigint, integer);
DROP FUNCTION IF EXISTS tenant_guard.stop_import_reversal(uuid, uuid, uuid, uuid, uuid, uuid, bigint, integer);
DROP FUNCTION IF EXISTS tenant_guard.confirm_import_reversal(uuid, uuid, uuid, uuid, uuid, uuid, bigint, integer, jsonb);

CREATE OR REPLACE FUNCTION tenant_guard.read_import_reversals(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.reversal_reader(
    p_tenant_id, p_membership_id, p_actor_user_id, ARRAY['imports.reverse', 'imports.prepare', 'imports.view']);

  IF (pg_catalog.cardinality(p_import_ids) BETWEEN 1 AND 100
      AND pg_catalog.array_position(p_import_ids, NULL) IS NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: 1 to 100 imports can be read at a time' USING ERRCODE = '22023';
  END IF;

  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN pg_catalog.jsonb_build_object('outcome', 'not_found')
           ELSE pg_catalog.jsonb_build_object('outcome', 'found', 'tenant_id', p_tenant_id, 'reversals',
             coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'import_id', i.id, 'reversal_id', a.reversal_id, 'state', a.state, 'version', a.version,
               'source_revision', a.source_revision, 'deadline', tenant_guard.reversal_time(i.reversal_deadline),
               'requested_at', tenant_guard.reversal_time(a.requested_at),
               'prepared_at', tenant_guard.reversal_time(a.prepared_at),
               'expires_at', tenant_guard.reversal_time(a.expires_at),
               'abandon_code', a.abandon_code, 'closed', c.closed, 'prepared_by', a.prepared_by,
               'counts', CASE WHEN a.state <> 'preparing' AND c.closed IS NULL THEN pg_catalog.jsonb_build_object(
                 'total', a.total, 'effects', a.effects, 'ready', a.ready, 'owner', a.owner_count, 'stays', a.stays,
                 'restores', a.restores, 'empties', a.empties, 'removals', a.removals, 'people', a.people,
                 'households', a.households, 'trashes', a.trashes, 'revisions', a.revisions) END,
               'steps', (
                 SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                          'seq', s.seq, 'step', s.step, 'at', tenant_guard.reversal_time(s.at),
                          'actor_id', s.actor_id, 'cause', s.cause) ORDER BY s.seq), '[]'::jsonb)
                   FROM public.imports_migration_reversal_steps AS s
                  WHERE s.tenant_id = a.tenant_id AND s.environment = a.environment AND s.import_id = a.import_id
                    AND s.reversal_id = a.reversal_id AND s.step <> 'joined')) ORDER BY i.place)
               FILTER (WHERE a.reversal_id IS NOT NULL), '[]'::jsonb)) END
    INTO v_answer
    FROM (
      SELECT i.*, asked.place, i AS line
        FROM (
          SELECT n.id, pg_catalog.min(n.place) AS place
            FROM pg_catalog.unnest(p_import_ids) WITH ORDINALITY AS n (id, place)
           GROUP BY n.id) AS asked
        JOIN public.imports_migration_imports AS i
          ON i.tenant_id = p_tenant_id AND i.environment = private.imports_environment() AND i.id = asked.id
    ) AS i
    LEFT JOIN LATERAL (
      SELECT a.*, a AS line
        FROM public.imports_migration_import_reversals AS a
       WHERE a.tenant_id = i.tenant_id AND a.environment = i.environment AND a.import_id = i.id
       ORDER BY a.requested_at DESC, a.reversal_id LIMIT 1) AS a ON true
    LEFT JOIN LATERAL (
      SELECT CASE
        WHEN a.state = 'expired' THEN a.cause
        WHEN a.state IN ('preparing', 'prepared') AND a.abandoned_at IS NULL THEN coalesce(
          tenant_guard.reversal_closed(a.line, i.line, pg_catalog.clock_timestamp()),
          CASE WHEN NOT tenant_guard.reversal_is_on(p_tenant_id) THEN 'import_reversal_off' END) END AS closed
    ) AS c ON true;

  RETURN v_answer;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.interrupt_reversal(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_work record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_attempt public.imports_migration_import_reversals%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF (p_code IN ('superseded', 'still_writing', 'window_closed', 'authority_lost', 'import_reversal_off',
                 'evidence_unavailable')) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: this code does not end the preparation' USING ERRCODE = '22023';
  END IF;

  v_work := tenant_guard.hold_reversal(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  IF v_work.outcome <> 'found' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  v_lease := v_work.lease;
  v_attempt := v_work.attempt;

  IF v_lease.status = 'completed' AND v_lease.result ? 'code' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'abandoned', 'tenant_id', p_tenant_id, 'code', v_lease.result -> 'code');
  END IF;
  IF v_lease.status = 'completed' OR (v_work.refusal IN ('gone', 'replayed') AND v_attempt.abandoned_at IS NULL) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unchanged', 'tenant_id', p_tenant_id);
  END IF;
  RETURN tenant_guard.end_reversal_chunk(
    v_attempt, p_dispatch_request_id, p_fencing_token, coalesce(v_work.refusal, p_code));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.give_up_reversal(p_tenant_id uuid, p_dispatch_request_id uuid, p_held_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_unchanged jsonb;
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_work record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_attempt public.imports_migration_import_reversals%ROWTYPE;
  v_runs boolean;
  v_turn public.imports_migration_job_turns%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_unchanged := pg_catalog.jsonb_build_object('outcome', 'unchanged', 'tenant_id', p_tenant_id);
  SELECT r.* INTO v_request FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id AND r.tenant_id = p_tenant_id
     AND r.product_area = 'imports-migration' AND r.workflow_name = 'workflows/chunk.requested'
     AND r.subject_type = 'import_reversal'
     FOR NO KEY UPDATE OF r;
  IF NOT FOUND OR v_request.status = 'processing' THEN
    RETURN v_unchanged;
  END IF;

  v_work := tenant_guard.hold_reversal(p_tenant_id, p_dispatch_request_id, NULL, false, true);
  v_lease := v_work.lease;
  v_attempt := v_work.attempt;
  -- An attempt that runs is settled by the request of its next chunk and of nobody else.
  v_runs := v_work.outcome = 'found' AND v_attempt.state = 'running'
    AND v_request.context = pg_catalog.jsonb_build_object(
      'planRevision', v_attempt.generation, 'chunk', v_attempt.next_chunk, 'actorId', v_attempt.acting_profile);
  IF v_work.outcome <> 'found' OR (v_work.refusal IN ('gone', 'replayed') AND v_runs IS NOT TRUE)
     OR v_lease.status = 'completed'
     OR (v_lease.dispatch_request_id IS NOT NULL AND v_lease.dispatch_request_id <> p_dispatch_request_id)
     OR (p_held_token IS NOT NULL AND p_held_token IS DISTINCT FROM v_lease.fencing_token)
     OR (p_held_token IS NULL AND v_lease.dispatch_request_id IS NOT NULL
         AND (v_request.status <> 'dead_letter' OR v_lease.lease_expires_at > pg_catalog.clock_timestamp())) THEN
    RETURN v_unchanged;
  END IF;

  IF v_request.status IN ('pending', 'failed') THEN
    PERFORM tenant_guard.record_workflow_dispatch_outcome(
      p_tenant_id, p_dispatch_request_id, true, v_request.event_ids, NULL, NULL, NULL);
  END IF;
  PERFORM tenant_guard.claim_workflow_chunk(
    p_tenant_id, p_dispatch_request_id, NULL, p_held_token => p_held_token, p_stop => true);

  IF v_runs THEN
    SELECT t.* INTO v_turn
      FROM public.imports_migration_job_turns AS t
     WHERE t.tenant_id = v_attempt.tenant_id AND t.environment = v_attempt.environment
       AND t.import_id = v_attempt.import_id AND t.job_id = v_attempt.reversal_id AND t.released_at IS NULL;
    IF NOT FOUND THEN
      v_turn := tenant_guard.open_job_turn(v_attempt);
    END IF;

    UPDATE public.imports_migration_import_reversals AS a
       SET version = a.version + 1, state = 'failed', failed_at = pg_catalog.clock_timestamp(),
           cause = 'repeated_failure'
     WHERE a.tenant_id = v_attempt.tenant_id AND a.environment = v_attempt.environment
       AND a.import_id = v_attempt.import_id AND a.reversal_id = v_attempt.reversal_id
    RETURNING a.* INTO STRICT v_attempt;
    PERFORM tenant_guard.store_reversal_step(
      v_attempt, 'failed', 'failed', v_attempt.acting_user, 'repeated_failure');
    PERFORM tenant_guard.release_job_turn(v_turn, 'failed');
  -- The arm for an attempt that is stopping belongs here, together with the command that stops one.
  ELSE
    PERFORM tenant_guard.seal_reversal(v_attempt, 'repeated_failure');
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'given_up', 'tenant_id', p_tenant_id,
    'failure', pg_catalog.jsonb_build_object(
      'import_id', v_attempt.import_id, 'reversal_id', v_attempt.reversal_id, 'code', 'repeated_failure'));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_held_import_rows(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_row_number integer, p_after_row integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
 SET enable_sort TO 'off'
 SET jit TO 'off'
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_open boolean;
  v_content jsonb;
  v_restrictions jsonb;
  v_clears jsonb;
  v_left_out text[];
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF (authz.assignment_capabilities(v_ctx.assignment_id)
      @> ARRAY['imports.view', 'imports.prepare', 'imports.run']) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: only Manage reviews held rows' USING ERRCODE = '42501';
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF v_import.confirmed_at IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF p_row_number IS NULL AND (p_after_row >= 0 AND p_limit BETWEEN 1 AND 1000) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: between 1 and 1000 held rows are read at a time' USING ERRCODE = '22023';
  END IF;

  v_open := tenant_guard.import_review_ends_at(v_import) IS NOT NULL
            AND NOT tenant_guard.import_review_ended(v_import, pg_catalog.clock_timestamp());

  SELECT p.content::jsonb INTO v_content FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
     AND p.import_id = v_import.id AND p.revision = v_import.plan_revision;
  v_left_out := ARRAY(
    SELECT l.field_key FROM public.imports_migration_left_out_fields AS l
     WHERE l.tenant_id = v_import.tenant_id AND l.environment = v_import.environment
       AND l.import_id = v_import.id
       AND (l.reason_code = 'confirmer_cannot_edit'
            OR l.run_revision = tenant_guard.import_run_revision(v_import))
     ORDER BY l.recorded_at, l.field_key);
  v_clears := coalesce(v_content #> '{use,clear}', '[]'::jsonb);
  v_restrictions := tenant_guard.import_fields_of_kinds(v_content, ARRAY['restriction']);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found', 'tenant_id', v_import.tenant_id,
    'use', (v_content -> 'use') - 'clear', 'required_fields', v_content -> 'requiredFields',
    'left_out_fields', v_left_out, 'rows', (
      WITH page AS MATERIALIZED (
        SELECT selected.entry AS held, h.row_number, h.record_id, h.state, h.review_request_id,
               s.household_key, s.visible_cells,
               h.state = 'held' AND h.review_request_id IS NOT NULL AND h.review_code IS NULL AS is_open,
               q.actor_id IS NOT DISTINCT FROM v_ctx.actor_id AS own
          FROM (
            SELECT h AS entry
              FROM public.imports_migration_held_rows AS h
             WHERE h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
               AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
               AND h.row_number >= coalesce(p_row_number, p_after_row)
               AND h.row_number <= coalesce(p_row_number, 2147483647)
               AND (p_row_number IS NOT NULL
                    OR (v_open AND h.state = 'held' AND h.row_number > p_after_row))
             ORDER BY h.row_number
             LIMIT CASE WHEN p_row_number IS NULL THEN p_limit ELSE 1 END
          ) AS selected
         CROSS JOIN LATERAL (SELECT (selected.entry).*) AS h
         CROSS JOIN LATERAL (
           SELECT s.household_key, src.visible_cells
             FROM public.imports_migration_staged_rows AS s
            CROSS JOIN LATERAL (
              SELECT src.visible_cells FROM private.import_review_source AS src
               WHERE src.tenant_id = v_import.tenant_id AND src.environment = v_import.environment
                 AND src.import_id = v_import.id AND src.plan_revision = v_import.plan_revision
                 AND src.row_number BETWEEN h.row_number AND h.row_number
               ORDER BY src.row_number LIMIT 1) AS src
            WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
              AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
              AND s.row_number BETWEEN h.row_number AND h.row_number
            ORDER BY s.row_number LIMIT 1) AS s
          LEFT JOIN public.imports_migration_held_review_requests AS q
            ON q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment
           AND q.import_id = v_import.id AND q.plan_revision = v_import.plan_revision
           AND q.request_id = h.review_request_id
      ), households AS MATERIALIZED (
        SELECT keys.household_key, (
          SELECT pg_catalog.count(DISTINCT CASE WHEN m.planned = 'held' THEN h.record_id::text
                 WHEN m.planned = 'new' THEN m.row_number::text ELSE coalesce(m.record_id::text, m.row_number::text) END)
            FROM (
              SELECT s.planned, s.row_number, s.record_id
                FROM public.imports_migration_staged_rows AS s
               WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
                 AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
                 AND s.household_key BETWEEN keys.household_key AND keys.household_key
                 AND s.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision', 'held')
               ORDER BY s.household_key OFFSET 0) AS m
            LEFT JOIN LATERAL (
              SELECT h.record_id FROM public.imports_migration_held_rows AS h
               WHERE m.planned = 'held' AND h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
                 AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
                 AND h.row_number BETWEEN m.row_number AND m.row_number
                 AND (h.state = 'held' OR (h.state = 'reviewed' AND h.review_code IS NULL AND h.review_handed_out))
               ORDER BY h.row_number LIMIT 1) AS h ON true) AS members
          FROM (SELECT DISTINCT household_key FROM page
                 WHERE household_key IS NOT NULL AND state = 'held' AND NOT is_open AND v_open) AS keys
      )
      SELECT coalesce(pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'row', p.row_number, 'record_id', p.record_id, 'state', p.state,
          'record_revision', (p.held).record_revision,
          'prior_request_id', p.review_request_id, 'open', p.is_open, 'own', p.own,
          'review_code', CASE WHEN p.own THEN (p.held).review_code END,
          'cells', CASE WHEN v_clears = '[]'::jsonb THEN p.visible_cells ELSE (
            SELECT coalesce(pg_catalog.jsonb_agg(c.item ORDER BY c.place), '[]'::jsonb)
              FROM pg_catalog.jsonb_array_elements(p.visible_cells) WITH ORDINALITY AS c(item, place)
             WHERE (v_clears ? (c.item ->> 'field')) IS NOT TRUE) END)
        || CASE WHEN v_open AND p.state = 'held' AND NOT p.is_open THEN
             (tenant_guard.held_review_row(p.held, v_restrictions, v_left_out, v_clears)
              - ARRAY['changes','withheld_changes','withheld_replacements','ordinal','fitted_record_ids'])
             || pg_catalog.jsonb_build_object('household_rows', coalesce(households.members, 0))
           ELSE '{}'::jsonb END ORDER BY p.row_number), '[]'::jsonb)
        FROM page AS p LEFT JOIN households ON households.household_key = p.household_key));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.leave_out_held_import_row(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_row_number integer, p_record_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_import public.imports_migration_imports%ROWTYPE;
  v_repeated boolean;
  v_revision integer;
  v_state text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF (authz.assignment_capabilities(v_ctx.assignment_id)
      @> ARRAY['imports.view', 'imports.prepare', 'imports.run']) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: only Manage reviews held rows' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = v_environment
     AND i.id = p_import_id
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF (SELECT s.is_on
        FROM public.imports_migration_switch_changes AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.environment = v_environment
         AND s.target = v_import.kind
       ORDER BY s.revision DESC
       LIMIT 1) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  IF v_import.confirmed_at IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF (p_operation_id <> '00000000-0000-0000-0000-000000000000'
      AND p_row_number > 0 AND p_record_id IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a review has an operation, a row and the matched person' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.concat_ws(':', 'imports_held_review', v_import.tenant_id, v_import.environment, p_operation_id), 0));

  SELECT pg_catalog.bool_and((r.import_id, r.plan_revision, r.row_number, r.actor_id, r.decision)
                             = (v_import.id, v_import.plan_revision, p_row_number, v_ctx.actor_id, 'leave_out')),
         pg_catalog.max(r.import_revision)
    INTO v_repeated, v_revision
    FROM public.imports_migration_held_reviews AS r
   WHERE r.tenant_id = v_import.tenant_id
     AND r.environment = v_import.environment
     AND r.operation_id = p_operation_id;

  IF NOT v_repeated OR EXISTS (
    SELECT FROM public.imports_migration_held_review_requests AS q
     WHERE q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment
       AND q.operation_id = p_operation_id) THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  IF v_repeated IS NULL THEN
    SELECT h.state
      INTO v_state
      FROM public.imports_migration_held_rows AS h
     WHERE h.tenant_id = v_import.tenant_id
       AND h.environment = v_import.environment
       AND h.import_id = v_import.id
       AND h.plan_revision = v_import.plan_revision
       AND h.row_number = p_row_number
       AND h.record_id = p_record_id
       FOR UPDATE OF h;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'held_row_not_found');
    END IF;

    -- A new operation of the same person with the same decision is the same review.
    IF v_state = 'reviewed' THEN
      SELECT r.import_revision
        INTO v_revision
        FROM public.imports_migration_held_reviews AS r
       WHERE r.tenant_id = v_import.tenant_id
         AND r.environment = v_import.environment
         AND r.import_id = v_import.id
         AND r.plan_revision = v_import.plan_revision
         AND r.row_number = p_row_number
         AND r.actor_id = v_ctx.actor_id
         AND r.decision = 'leave_out';

      IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'already_reviewed');
      END IF;

      v_repeated := true;
    END IF;
  END IF;

  -- The first answer named the revision the import had then, and Resume raises it.
  IF v_repeated THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing',
      'import', pg_catalog.to_jsonb(v_import) || pg_catalog.jsonb_build_object('revision', v_revision),
      'tenant_id', v_import.tenant_id);
  END IF;

  IF v_state = 'expired' OR tenant_guard.import_review_ended(v_import, pg_catalog.clock_timestamp()) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'review_time_over');
  END IF;

  IF tenant_guard.import_review_ends_at(v_import) IS NULL OR EXISTS (
    SELECT FROM public.imports_migration_held_rows AS h
     WHERE h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
       AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
       AND h.row_number = p_row_number AND h.review_request_id IS NOT NULL AND h.review_code IS NULL) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  INSERT INTO public.imports_migration_held_reviews (
    tenant_id, environment, import_id, plan_revision, row_number, operation_id, import_revision,
    decision, outcome, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.plan_revision, p_row_number,
    p_operation_id, v_import.revision, 'leave_out', 'left_out', v_ctx.actor_id, 'run_evidence'
  );

  UPDATE public.imports_migration_held_rows AS h
     SET state = 'reviewed'
   WHERE h.tenant_id = v_import.tenant_id
     AND h.environment = v_import.environment
     AND h.import_id = v_import.id
     AND h.plan_revision = v_import.plan_revision
     AND h.row_number = p_row_number;

  UPDATE public.imports_migration_imports AS i
     SET reviewed_count = i.reviewed_count + 1,
         review_left_out_count = i.review_left_out_count + 1
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO STRICT v_import;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'tenant_id', v_import.tenant_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.bring_in_held_import_row(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_items jsonb, p_probe boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_import public.imports_migration_imports%ROWTYPE;
  v_asked integer[];
  v_rows integer[];
  v_refused integer[];
  v_held public.imports_migration_held_rows%ROWTYPE;
  v_receipt public.imports_migration_held_review_requests%ROWTYPE;
  v_open public.imports_migration_held_review_requests%ROWTYPE;
  v_existing uuid;
  v_item jsonb;
  v_row integer;
  v_replay boolean;
  v_expired boolean;
  v_stale boolean;
  v_pointers jsonb;
  v_profile uuid;
  v_request uuid;
  v_now timestamptz;
  v_count integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF (authz.assignment_capabilities(v_ctx.assignment_id)
      @> ARRAY['imports.view', 'imports.prepare', 'imports.run']) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: only Manage reviews held rows' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = v_environment
     AND i.id = p_import_id
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF (SELECT s.is_on
        FROM public.imports_migration_switch_changes AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.environment = v_environment
         AND s.target = v_import.kind
       ORDER BY s.revision DESC
       LIMIT 1) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  IF v_import.kind <> 'people_import' OR v_import.confirmed_at IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  v_rows := '{}';
  v_refused := '{}';
  v_expired := false;
  v_stale := false;
  v_pointers := '{}'::jsonb;

  IF (p_operation_id <> '00000000-0000-0000-0000-000000000000'
      AND p_probe IS NOT NULL AND pg_catalog.jsonb_typeof(p_items) = 'array'
      AND pg_catalog.jsonb_array_length(p_items) BETWEEN 1 AND 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a review needs one to one hundred rows' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_array_elements(p_items) AS a(item)
     WHERE (pg_catalog.jsonb_typeof(a.item -> 'row_number') = 'number'
        AND a.item ->> 'row_number' ~ '^[1-9][0-9]{0,9}$'
        AND (a.item ->> 'row_number')::numeric <= 2147483647
        AND a.item ->> 'record_id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: each row names its match' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT a.row_number ORDER BY a.row_number) INTO v_asked
    FROM pg_catalog.jsonb_to_recordset(p_items) AS a(row_number integer);

  IF pg_catalog.cardinality(v_asked) <> pg_catalog.jsonb_array_length(p_items) THEN
    RAISE EXCEPTION 'imports: each row is named once' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.concat_ws(':', 'imports_held_review', v_import.tenant_id, v_import.environment, p_operation_id), 0));

  SELECT q.* INTO v_receipt
    FROM public.imports_migration_held_review_requests AS q
   WHERE q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment AND q.operation_id = p_operation_id;
  v_replay := FOUND;

  IF v_replay THEN
    IF (v_receipt.import_id, v_receipt.plan_revision, v_receipt.actor_id)
       IS DISTINCT FROM (p_import_id, p_plan_revision, p_actor_user_id)
       OR v_asked <> ARRAY(SELECT n FROM pg_catalog.unnest(v_receipt.rows || v_receipt.refused) AS a(n) ORDER BY n) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;
  ELSIF EXISTS (
    SELECT FROM public.imports_migration_held_reviews AS r
     WHERE r.tenant_id = v_import.tenant_id AND r.environment = v_import.environment AND r.operation_id = p_operation_id) THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT item FROM pg_catalog.jsonb_array_elements(p_items) AS a(item)
                 ORDER BY (item ->> 'row_number')::integer LOOP
    v_row := (v_item ->> 'row_number')::integer;
    SELECT h.* INTO v_held
      FROM public.imports_migration_held_rows AS h
     WHERE h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
       AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
       AND h.row_number = v_row AND h.record_id = (v_item ->> 'record_id')::uuid
       FOR UPDATE OF h;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'held_row_not_found');
    END IF;
    CONTINUE WHEN v_replay;

    IF v_held.state = 'reviewed' OR (v_held.state = 'held' AND v_held.review_request_id IS NOT NULL
                                      AND v_held.review_code IS NULL) THEN
      SELECT q.* INTO v_open
        FROM public.imports_migration_held_review_requests AS q
       WHERE q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment
         AND q.import_id = v_import.id AND q.plan_revision = v_import.plan_revision
         AND q.request_id = v_held.review_request_id AND q.actor_id = v_ctx.actor_id
         AND v_held.review_code IS NULL;

      IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'already_reviewed');
      END IF;
      IF v_existing IS NOT NULL AND v_existing <> v_open.request_id THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
      END IF;
      v_existing := v_open.request_id;
    ELSE
      v_expired := v_expired OR v_held.state = 'expired';
      v_stale := v_stale OR (v_item ->> 'prior_request_id') IS DISTINCT FROM v_held.review_request_id::text;
      v_pointers := v_pointers || pg_catalog.jsonb_build_object(v_row::text, v_held.review_request_id);
    END IF;
  END LOOP;

  IF v_existing IS NOT NULL THEN
    IF v_pointers <> '{}'::jsonb THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;
    v_receipt := v_open;
  END IF;

  IF v_replay OR v_existing IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'tenant_id', v_import.tenant_id,
      'import', pg_catalog.to_jsonb(v_import) || pg_catalog.jsonb_build_object('revision', v_receipt.import_revision),
      'refused', v_receipt.refused, 'request_id', NULL, 'review_id', NULL);
  END IF;

  IF v_expired OR tenant_guard.import_review_ended(v_import, pg_catalog.clock_timestamp()) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'review_time_over');
  END IF;
  IF tenant_guard.import_review_ends_at(v_import) IS NULL OR (NOT p_probe AND v_stale) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;
  IF p_probe THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ready', 'tenant_id', v_import.tenant_id, 'pointers', v_pointers);
  END IF;

  FOR v_item IN SELECT item FROM pg_catalog.jsonb_array_elements(p_items) AS a(item)
                 ORDER BY (item ->> 'row_number')::integer LOOP
    v_row := (v_item ->> 'row_number')::integer;
    IF (pg_catalog.jsonb_typeof(v_item -> 'changes') = 'array'
          AND pg_catalog.jsonb_typeof(v_item -> 'household_rows') = 'number'
          AND v_item ->> 'household_rows' ~ '^(0|[1-9][0-9]{0,8})$'
          AND v_item - ARRAY['row_number', 'record_id', 'prior_request_id', 'changes', 'email_match',
                             'household_rows', 'may_replace'] = '{}'::jsonb) IS NOT TRUE
       OR EXISTS (
         SELECT FROM pg_catalog.jsonb_array_elements(v_item -> 'changes') AS c(item)
          WHERE (pg_catalog.jsonb_typeof(c.item -> 'field') = 'string' AND c.item ->> 'field' <> ''
             AND CASE c.item -> 'kept'
               WHEN 'true'::jsonb THEN c.item - ARRAY['field','kept','alreadyRestricted'] = '{}'::jsonb
                 AND (NOT c.item ? 'alreadyRestricted' OR c.item -> 'alreadyRestricted' = 'true'::jsonb)
               WHEN 'false'::jsonb THEN c.item - ARRAY['field','kept','replaces','result'] = '{}'::jsonb
                 AND pg_catalog.jsonb_typeof(c.item -> 'result') = 'string'
                 AND (NOT c.item ? 'replaces' OR c.item -> 'replaces' = 'true'::jsonb)
               ELSE false END) IS NOT TRUE)
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_staged_rows AS s
          WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
            AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
            AND s.row_number = v_row AND s.planned = 'held')
       OR EXISTS (
         SELECT FROM public.imports_migration_row_outcomes AS o
          WHERE o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
            AND o.import_id = v_import.id AND o.row_number = v_row) THEN
      RAISE EXCEPTION 'imports: not a held row plan' USING ERRCODE = '22023';
    END IF;

    IF v_item -> 'changes' @> '[{"kept":false,"replaces":true}]'::jsonb
       AND (v_item -> 'may_replace' = 'true'::jsonb AND
            'imports.replace_values' = ANY(authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
      v_refused := pg_catalog.array_append(v_refused, v_row);
    ELSE
      v_rows := pg_catalog.array_append(v_rows, v_row);
    END IF;
  END LOOP;

  IF pg_catalog.cardinality(v_rows) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replace_not_held');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('imports_active:' || v_import.tenant_id::text, 0));
  v_now := pg_catalog.clock_timestamp();
  IF tenant_guard.import_review_ended(v_import, v_now) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'review_time_over');
  END IF;
  IF tenant_guard.heavy_blocker(v_import.tenant_id, 'import_review', p_operation_id) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'other_import_running');
  END IF;

  v_profile := private.eve_actor_profile_id(v_ctx.actor_id);
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'imports: no current profile' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.imports_migration_held_review_requests (
    tenant_id, environment, import_id, plan_revision, import_revision, actor_id, assignment_id, profile_id,
    operation_id, request_id, rows, refused, asked_at, retention_class
  ) VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.plan_revision, v_import.revision,
    v_ctx.actor_id, v_ctx.assignment_id, v_profile, p_operation_id, pg_catalog.gen_random_uuid(),
    v_rows, v_refused, v_now, 'run_evidence'
  ) RETURNING * INTO STRICT v_receipt;

  UPDATE public.imports_migration_held_rows AS h
     SET review_request_id = v_receipt.request_id, review_handed_out = false, review_code = NULL,
         review_changes = a.changes, review_email_match = a.email_match, review_household_rows = a.household_rows
    FROM pg_catalog.jsonb_to_recordset(p_items) AS a(row_number integer, changes jsonb, email_match jsonb, household_rows integer)
   WHERE h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
     AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
     AND h.row_number = a.row_number AND h.row_number = ANY(v_rows) AND h.state = 'held'
     AND (h.review_request_id IS NULL OR h.review_code IS NOT NULL);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> pg_catalog.cardinality(v_rows) THEN
    RAISE EXCEPTION 'imports: the held rows changed' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  ) VALUES (
    v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_review', v_receipt.request_id::text,
    'workflow-chunk/import_review/' || v_receipt.request_id::text || '/' || v_import.plan_revision::text || '/1',
    pg_catalog.jsonb_build_object('planRevision', v_import.plan_revision, 'chunk', 1, 'actorId', v_profile)
  ) RETURNING id INTO v_request;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'tenant_id', v_import.tenant_id, 'import', pg_catalog.to_jsonb(v_import),
    'refused', v_refused, 'request_id', v_request, 'review_id', v_receipt.request_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.resume_data_import(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer, p_left_out_fields jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_on boolean;
  v_profile uuid;
  v_size integer;
  v_first integer;
  v_count integer;
  v_chunk integer;
  v_shift integer;
  v_request uuid;
  v_context jsonb;
  v_withheld jsonb;
  v_missing text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.run');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.run');

  v_withheld := '{"file_id": null, "file_name": null, "file_type": null, "file_bytes": null,
    "mapping_version": null, "checking_profile_id": null, "acting_profile_id": null}';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT i.* INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.environment = private.imports_environment()
     AND i.id = p_import_id
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT s.* INTO v_step
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.environment = v_import.environment
     AND s.operation_id = p_operation_id;

  IF FOUND THEN
    IF (v_step.import_id, v_step.step, v_step.actor_id, v_step.revision)
       IS DISTINCT FROM (p_import_id, 'import_resumed'::text, v_ctx.actor_id, p_expected_revision + 1) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'request', NULL,
      'import', v_withheld || tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  IF v_import.status = 'importing' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_running');
  END IF;

  IF v_import.status <> 'needs_attention' OR v_import.importing_stopped IS NULL
     OR v_import.finished_at IS NULL OR v_import.plan_revision IS NULL
     OR v_import.new_count + coalesce(v_import.update_count, 0) <=
       v_import.written_count + v_import.not_written_count + v_import.filled_in_count
       + v_import.not_filled_in_count + v_import.kept_outcome_count THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_ended');
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  -- Whoever continues an import acts for it from then on.
  SELECT n.item ->> 'key'
    INTO v_missing
    FROM pg_catalog.jsonb_array_elements(v_import.acting_needs) WITH ORDINALITY AS n (item, place)
   WHERE (n.item ->> 'key' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE
   ORDER BY n.place
   LIMIT 1;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE v_missing WHEN 'imports.clear_values' THEN 'clear_not_held' ELSE 'replace_not_held' END);
  END IF;

  -- A confirmed reversal must close this path when reversal is introduced.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || v_ctx.tenant_id::text, 0));

  SELECT s.is_on INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.environment = v_import.environment
     AND s.target = v_import.kind
   ORDER BY s.revision DESC LIMIT 1;

  IF v_on IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  IF tenant_guard.heavy_blocker(v_ctx.tenant_id, 'import', v_import.id) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'other_import_running');
  END IF;

  -- The retention worker holds this same import lock while deleting any part.
  SELECT pg_catalog.count(*) INTO v_count
    FROM public.imports_migration_staged_rows AS s
   WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
     AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision;

  SELECT s.position INTO v_first
    FROM public.imports_migration_staged_rows AS s
   WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
     AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
     AND (s.planned IN ('new', 'fill_in')
          OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
     AND s.row_number NOT IN (
       SELECT o.row_number FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
          AND o.import_id = v_import.id)
   ORDER BY s.position LIMIT 1;

  IF v_count <> v_import.row_count OR v_first IS NULL OR NOT EXISTS (
    SELECT FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
       AND p.import_id = v_import.id AND p.revision = v_import.plan_revision) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'rows_no_longer_kept');
  END IF;

  v_profile := private.caller_profile_id();

  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.jsonb_typeof(p_left_out_fields) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: expected the fields left out at confirmation' USING ERRCODE = '22023';
  END IF;

  IF NOT (
    SELECT pg_catalog.count(*) = pg_catalog.jsonb_array_length(p_left_out_fields)
       AND coalesce(pg_catalog.bool_and(p_left_out_fields ? l.field_key), true)
      FROM public.imports_migration_left_out_fields AS l
     WHERE l.tenant_id = v_import.tenant_id AND l.environment = v_import.environment
       AND l.import_id = v_import.id AND l.reason_code = 'confirmer_cannot_edit'
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  -- A previous delivery may still finish and ask for its successor. Skip that
  -- number too, keeping the old leases and every row identity intact.
  SELECT coalesce(pg_catalog.max((r.context ->> 'chunk')::integer), 0) + 2 INTO v_chunk
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = v_import.tenant_id AND r.subject_type = 'import'
     AND r.subject_id = v_import.id::text AND r.context ->> 'planRevision' = v_import.plan_revision::text;

  v_size := tenant_guard.import_chunk_size(v_import);
  v_shift := v_chunk - (1 + coalesce((v_first - 1) / v_size, 0));
  v_context := pg_catalog.jsonb_build_object(
    'planRevision', v_import.plan_revision, 'chunk', v_chunk, 'actorId', v_profile);

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class, last_row
  ) VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision + 1, p_operation_id,
    'import_resumed', v_ctx.actor_id, 'run_evidence',
    coalesce((SELECT o.row_number
                FROM public.imports_migration_row_outcomes AS o
               WHERE o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
                 AND o.import_id = v_import.id
               ORDER BY o.row_number DESC
               LIMIT 1), 0)
  );

  UPDATE public.imports_migration_imports AS i
     SET status = 'importing', finished_at = NULL, importing_stopped = NULL,
         resumed_by = v_ctx.actor_id, acting_profile_id = v_profile, acting_assignment_id = v_ctx.assignment_id,
         resume_first_chunk = v_chunk, resume_chunk_shift = v_shift,
         no_result_count = 0, partly_saved_count = 0,
         look_up_requested = false, part_saved = false, filing_given_up = false, filing_stopped = NULL,
         revision = i.revision + 1, updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id AND i.environment = v_import.environment AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  ) VALUES (
    v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', v_import.id::text,
    'workflow-chunk/import/' || v_import.id::text || '/' || v_import.plan_revision::text || '/'
      || v_chunk::text || '/' || p_operation_id::text, v_context
  ) RETURNING id INTO v_request;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'import', v_withheld || tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id),
    'request', pg_catalog.jsonb_build_object('id', v_request, 'import_id', v_import.id, 'context', v_context));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.admin_workflow_run_summaries(p_tenant_id uuid)
 RETURNS TABLE(dispatch_request_id uuid, product_area text, workflow_name text, subject_type text, subject_id text, state text, attempts integer, last_error_code text, created_at timestamp with time zone, dispatched_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');

  RETURN QUERY
    SELECT r.dispatch_request_id, r.product_area, r.workflow_name, r.subject_type, r.subject_id,
           CASE WHEN ended.status = 'done' THEN 'completed'
                ELSE coalesce(ended.status, r.state) END,
           r.attempts,
           CASE WHEN ended.status IS NOT NULL THEN ended.code ELSE r.last_error_code END,
           r.created_at, r.dispatched_at
      FROM private.workflow_dispatch_summaries() AS r
      LEFT JOIN LATERAL (
        SELECT i.status,
               CASE WHEN i.importing_stopped IN ('cancelled_by_person', 'stopped_by_person', 'authority_lost',
                       'organization_suspended',
                       'not_switched_on', 'switch_unknown', 'check_out_of_date', 'changed_elsewhere',
                       'file_not_safe', 'file_infected', 'upload_out_of_date', 'file_too_large',
                       'file_type_not_readable', 'repeated_failure', 'write_not_confirmed')
                    THEN i.importing_stopped
                    WHEN i.status = 'needs_attention' AND i.importing_stopped IS NULL THEN (
                      SELECT o.reason_code
                        FROM public.imports_migration_row_outcomes AS o
                       WHERE o.tenant_id = i.tenant_id AND o.environment = i.environment AND o.import_id = i.id
                         AND o.reason_code IN ('value_not_accepted', 'changed_since_check', 'email_taken',
                           'restriction_not_saved', 'owner_refused', 'restriction_partly_saved', 'row_unfinished',
                           'nothing_written', 'fields_not_editable')
                       ORDER BY o.row_number
                       LIMIT 1)
               END AS code
          FROM public.imports_migration_imports AS i
         WHERE r.subject_type = 'import' AND r.workflow_name = 'workflows/chunk.requested'
           AND i.tenant_id = v_ctx.tenant_id AND i.environment = private.imports_environment()
           AND i.id = CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid') THEN r.subject_id::uuid END
           AND i.status IN ('done', 'needs_attention', 'stopped', 'failed')
      ) AS ended ON true
     ORDER BY r.created_at DESC;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_reversal_items(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_reversal_id uuid, p_version bigint, p_bucket text, p_family text, p_reason text, p_after_page_key uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET enable_sort TO 'off'
 SET jit TO 'off'
AS $function$
DECLARE
  v_import public.imports_migration_imports%ROWTYPE;
  v_attempt public.imports_migration_import_reversals%ROWTYPE;
  v_after bigint;
  v_items public.imports_migration_reversal_items[];
  v_records uuid[];
  v_targets text[];
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.reversal_reader(
    p_tenant_id, p_membership_id, p_actor_user_id, ARRAY['imports.reverse', 'imports.prepare']);

  IF (p_limit BETWEEN 1 AND 1000) IS NOT TRUE OR p_bucket NOT IN ('now', 'owner', 'stays')
     OR p_family NOT IN ('people', 'gift_batches', 'website', 'giving_history', 'recurring_tail', 'records',
                         'created_fields', 'retired_designations', 'protections')
     OR p_reason !~ '^[a-z][a-z_]{0,39}$' THEN
    RAISE EXCEPTION 'imports: this page of corrections cannot be asked for' USING ERRCODE = '22023';
  END IF;

  SELECT i.* INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id AND i.environment = private.imports_environment() AND i.id = p_import_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  SELECT a.* INTO v_attempt
    FROM public.imports_migration_import_reversals AS a
   WHERE a.tenant_id = v_import.tenant_id AND a.environment = v_import.environment
     AND a.import_id = v_import.id AND a.reversal_id = p_reversal_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF v_attempt.version IS DISTINCT FROM p_version OR v_attempt.state IN ('preparing', 'expired')
     OR (v_attempt.state = 'prepared'
         AND (tenant_guard.reversal_closed(v_attempt, v_import, pg_catalog.clock_timestamp()) IS NOT NULL
              OR NOT tenant_guard.reversal_is_on(p_tenant_id))) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere', 'tenant_id', p_tenant_id);
  END IF;

  IF p_after_page_key IS NOT NULL THEN
    SELECT i.item_no INTO v_after
      FROM public.imports_migration_reversal_items AS i
     WHERE i.tenant_id = v_attempt.tenant_id AND i.environment = v_attempt.environment
       AND i.import_id = v_attempt.import_id AND i.reversal_id = v_attempt.reversal_id
       AND i.page_key = p_after_page_key;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'imports: this place is not in the list of corrections' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_items := ARRAY(
    SELECT i
      FROM public.imports_migration_reversal_items AS i
     WHERE i.tenant_id = v_attempt.tenant_id AND i.environment = v_attempt.environment
       AND i.import_id = v_attempt.import_id AND i.reversal_id = v_attempt.reversal_id
       AND i.item_no > coalesce(v_after, 0)
       AND (p_bucket IS NULL OR i.bucket = p_bucket) AND (p_family IS NULL OR i.family = p_family)
       AND (p_reason IS NULL OR i.reason = p_reason)
     ORDER BY i.item_no LIMIT p_limit + 1);

  SELECT pg_catalog.array_agg(e.record_id ORDER BY i.item_no),
         pg_catalog.array_agg(tenant_guard.reversal_target(e.kind, e.field_key, e.item_id, e.parent_id) ORDER BY i.item_no)
    INTO v_records, v_targets
    FROM pg_catalog.unnest(v_items[1:p_limit]) AS i
   CROSS JOIN LATERAL (
     SELECT e.record_id, e.kind, e.field_key, e.item_id, e.parent_id
       FROM public.imports_migration_import_effects AS e
      WHERE e.tenant_id = i.tenant_id AND e.environment = i.environment AND e.import_id = i.import_id
        AND e.row_number BETWEEN i.row_number AND i.row_number AND e.ordinal = i.ordinal
      ORDER BY e.row_number LIMIT 1) AS e;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found', 'tenant_id', p_tenant_id, 'version', v_attempt.version,
    'next', CASE WHEN pg_catalog.cardinality(v_items) > p_limit THEN v_items[p_limit].page_key END,
    'items', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'page_key', i.page_key, 'item_no', i.item_no, 'bucket', i.bucket, 'family', i.family,
               'reason', i.reason, 'action', i.action, 'empties', i.empties, 'covered', i.covered,
               'target', u.unit -> 'target', 'kind', u.unit -> 'kind', 'record_id', u.unit -> 'record_id',
               'field_key', u.unit -> 'field_key',
               'item_id', coalesce(u.unit -> 'item_id', pg_catalog.to_jsonb(i.external_id)),
               'parent_id', u.unit -> 'parent_id', 'row_number', i.row_number, 'before_state', u.before_state)
               ORDER BY i.item_no), '[]'::jsonb)
        FROM pg_catalog.unnest(v_items[1:p_limit]) AS i
        LEFT JOIN tenant_guard.reversal_units(v_attempt, v_records, v_targets) AS u
          ON u.row_number = i.row_number AND u.ordinal = i.ordinal));
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION IF EXISTS tenant_guard.hold_reversal_notice(uuid, uuid, bigint);
DROP FUNCTION IF EXISTS tenant_guard.finish_reversal_chunk(public.imports_migration_import_reversals, public.imports_migration_imports, smallint, bigint, bigint, bigint, boolean);
DROP FUNCTION IF EXISTS tenant_guard.corrections_are_left(public.imports_migration_import_reversals, smallint, bigint);
DROP FUNCTION IF EXISTS tenant_guard.settle_reversal_stop(public.imports_migration_import_reversals, uuid, uuid, bigint, integer);
DROP FUNCTION IF EXISTS tenant_guard.stop_reversal(public.imports_migration_import_reversals, uuid, text);
DROP FUNCTION IF EXISTS tenant_guard.enqueue_reversal_chunk(public.imports_migration_import_reversals);
DROP FUNCTION IF EXISTS tenant_guard.store_reversal_command_step(public.imports_migration_import_reversals, text, text, uuid, text, uuid, bigint, integer, uuid);
DROP FUNCTION IF EXISTS tenant_guard.import_closed_to_writes(public.imports_migration_imports);
DROP FUNCTION IF EXISTS tenant_guard.timely_reversal(public.imports_migration_import_reversals, public.imports_migration_imports);

NOTIFY pgrst, 'reload schema';

COMMIT;
