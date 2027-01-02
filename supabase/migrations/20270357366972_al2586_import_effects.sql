-- EXPAND-EXCEPTION: The REVOKE on the sequence clears default grants of the identity column that this file creates. issue=AL-2586
-- AL-2586 (P30-R01). What an import changes on a person is stored in the transaction that stores the
-- outcome of the row, so that a later Import reversal knows what to take back. Each write is one effect:
-- IDs, kind and the owner's write, without a value. The value that stood there before is kept apart and
-- may go when the time to request an Import reversal has ended. A row saved in a review of held rows
-- stores its effects the same way, under its reviewer.
--
-- Lock order: request, lease, organization, assignment, import, then the two new tables. No new lock.
-- The row lock on the import keeps the order in which its effects are stored.
--
-- Deletion rule version 16. Earlier values are due at the stored end of the time to request an Import
-- reversal. They stay while the import runs or is resumed, and under a Legal hold. Effects stay with
-- the import. Reviewed digest: d863070e990c64edea5f291995cec5d0422535bd6dd9322bbc6453fd978a179b
--
-- Recovery. A second run stops at ADD COLUMN captured_effects (42701) and changes nothing. This check
-- is true after commit: SELECT to_regclass('public.imports_migration_reversal_prior_values') IS NOT NULL;
-- Down: rollback_20270357366972_al2586_import_effects.sql, only before the first effect.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_row_outcomes
  ADD COLUMN captured_effects integer,
  ADD CONSTRAINT imports_migration_outcomes_captured_effects_check CHECK (captured_effects >= 0) NOT VALID;
COMMENT ON COLUMN public.imports_migration_row_outcomes.captured_effects IS
  'How many effects this row has in imports_migration_import_effects (AL-2586). Empty when its writer did not say, so nobody can prove what the row changed.';

-- A new version stops every deletion until the sweep has reported with the new rule.
CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 16;
$function$;

CREATE TABLE public.imports_migration_import_effects (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 0),
  ordinal smallint NOT NULL CHECK (ordinal > 0),
  write_order bigint GENERATED ALWAYS AS IDENTITY,
  kind text NOT NULL CHECK (kind IN (
    'person_created', 'person_unarchived', 'restriction_added', 'evidence_kept', 'household_created', 'household_linked',
    'field_filled', 'field_replaced', 'field_cleared', 'tags_changed', 'contact_added', 'contact_made_main',
    'address_added', 'address_ended', 'list_joined', 'mailbox_shared')),
  part text NOT NULL CHECK (part IN ('person', 'restriction', 'fill_in', 'opt_in', 'household')),
  stays boolean NOT NULL CHECK (stays = (kind IN ('restriction_added', 'evidence_kept'))),
  record_id uuid NOT NULL,
  field_key text CHECK (pg_catalog.btrim(field_key) <> '' AND pg_catalog.octet_length(field_key) <= 200),
  item_id uuid,
  parent_id uuid,
  write_id uuid CHECK (write_id IS NOT NULL OR kind = 'person_created'),
  written_in text NOT NULL CHECK (written_in IN ('import', 'held_review')),
  written_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, row_number, ordinal),
  FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT,
  CHECK ((field_key IS NULL) = (kind IN (
    'person_created', 'person_unarchived', 'household_created', 'household_linked'))),
  CHECK ((item_id IS NULL) = (kind IN (
    'person_created', 'person_unarchived', 'field_filled', 'field_replaced', 'field_cleared', 'tags_changed', 'mailbox_shared'))),
  CHECK ((parent_id IS NOT NULL) = (kind IN ('household_linked', 'address_ended', 'list_joined')))
);
CREATE INDEX imports_migration_import_effects_record_idx
  ON public.imports_migration_import_effects (tenant_id, environment, record_id);
-- PostgreSQL takes the columns for independent of each other. As soon as it knows many small imports, it expects
-- one row for an import, so each index that starts with the import costs the same. Its own foreign-key check
-- then takes any of them and can read all effects of an import for each line. These statistics tell it that an
-- import has one organization and one environment.
CREATE STATISTICS public.imports_migration_import_effects_import_stats (dependencies)
  ON tenant_id, environment, import_id FROM public.imports_migration_import_effects;

COMMENT ON TABLE public.imports_migration_import_effects IS
  'Each write of an import on a person, by IDs and without a value (AL-2586). tenant_guard grants: SELECT, INSERT on public.imports_migration_import_effects';
ALTER TABLE public.imports_migration_import_effects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_import_effects FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_import_effects FROM PUBLIC, anon, authenticated, service_role;
-- The table revoke does not reach the identity sequence, which the hosted default privileges in public
-- open to service_role. With setval somebody could change the order in which effects count as written.
REVOKE ALL ON SEQUENCE public.imports_migration_import_effects_write_order_seq
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_import_effects TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_import_effects
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_import_effects_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_import_effects
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_import_effects ENABLE ALWAYS TRIGGER imports_migration_import_effects_no_mutate;
CREATE TRIGGER imports_migration_import_effects_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_import_effects
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_import_effects ENABLE ALWAYS TRIGGER imports_migration_import_effects_no_truncate;

-- "absent" means that no write ever set the field, "null" that a write left it blank.
CREATE TABLE public.imports_migration_reversal_prior_values (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 0),
  ordinal smallint NOT NULL CHECK (ordinal > 0),
  before_state text NOT NULL CHECK (before_state IN ('absent', 'null', 'empty', 'value')),
  value_type text,
  before_value text,
  before_write_id uuid,
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'reversal_prior_values'),
  PRIMARY KEY (tenant_id, environment, import_id, row_number, ordinal),
  FOREIGN KEY (tenant_id, environment, import_id, row_number, ordinal)
    REFERENCES public.imports_migration_import_effects (tenant_id, environment, import_id, row_number, ordinal)
    ON DELETE RESTRICT,
  CHECK ((before_state = 'value') = (value_type IS NOT NULL)),
  CHECK ((before_state = 'value') = (before_value IS NOT NULL)),
  CHECK (before_write_id IS NOT NULL OR before_state = 'absent')
);

COMMENT ON TABLE public.imports_migration_reversal_prior_values IS
  'What stood in a field before an import changed it, until the time to request an Import reversal ends (AL-2586). tenant_guard grants: SELECT, INSERT on public.imports_migration_reversal_prior_values';
ALTER TABLE public.imports_migration_reversal_prior_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_reversal_prior_values FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_reversal_prior_values FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.imports_migration_reversal_prior_values TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_reversal_prior_values
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_reversal_prior_values_no_mutate
  BEFORE UPDATE ON public.imports_migration_reversal_prior_values
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_reversal_prior_values ENABLE ALWAYS TRIGGER imports_migration_reversal_prior_values_no_mutate;
CREATE TRIGGER imports_migration_reversal_prior_values_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_reversal_prior_values
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_reversal_prior_values ENABLE ALWAYS TRIGGER imports_migration_reversal_prior_values_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT f.name, k.field_key, s.surface, false, false, false, f.category::public.field_sensitivity_category
  FROM (VALUES
    ('imports_migration_row_outcomes', 'internal', ARRAY['captured_effects']),
    ('imports_migration_import_effects', 'internal', ARRAY['tenant_id', 'environment', 'import_id', 'row_number',
      'ordinal', 'write_order', 'kind', 'part', 'stays', 'record_id', 'field_key', 'item_id', 'parent_id', 'write_id',
      'written_in', 'written_by', 'recorded_at', 'retention_class']),
    ('imports_migration_reversal_prior_values', 'internal', ARRAY['tenant_id', 'environment', 'import_id', 'row_number',
      'ordinal', 'before_state', 'value_type', 'before_write_id', 'retention_class']),
    ('imports_migration_reversal_prior_values', 'care', ARRAY['before_value'])
  ) AS f(name, category, keys)
 CROSS JOIN LATERAL pg_catalog.unnest(f.keys) AS k(field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control','donor','missionary','public','export']) AS s(surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

-- One item of p_rows for each row its caller stored in this transaction, in the order of writing. The
-- caller takes everything but the effects from stored data. A key with null counts as missing, and an
-- item without effects is skipped. No refusal names a value.
CREATE FUNCTION tenant_guard.store_import_effects(p_import public.imports_migration_imports, p_rows jsonb, p_written_in text, p_written_by uuid)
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
REVOKE ALL ON FUNCTION tenant_guard.store_import_effects(public.imports_migration_imports, jsonb, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.store_import_effects(public.imports_migration_imports, jsonb, text, uuid)
  TO tenant_guard;
COMMENT ON FUNCTION tenant_guard.store_import_effects(public.imports_migration_imports, jsonb, text, uuid) IS
  'The only function that stores what an import changed (AL-2586). tenant_guard grants: INSERT on public.imports_migration_import_effects. tenant_guard grants: INSERT on public.imports_migration_reversal_prior_values';

CREATE OR REPLACE FUNCTION tenant_guard.store_held_review(p_import public.imports_migration_imports, p_held public.imports_migration_held_rows, p_result jsonb)
 RETURNS public.imports_migration_imports
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_line public.imports_migration_held_reviews%ROWTYPE;
  v_parent public.imports_migration_imports%ROWTYPE;
  v_outcome text := p_result ->> 'outcome';
  v_reason text := p_result ->> 'reason_code';
  v_changed boolean := p_result -> 'changed' = 'true'::jsonb;
  v_kept boolean := coalesce(p_result -> 'saved_with_kept' = 'true'::jsonb, false);
  v_write boolean := p_held.review_changes @> '[{"kept":false}]'::jsonb;
  v_keep boolean;
  v_effects jsonb := nullif(p_result -> 'effects', 'null'::jsonb);
BEGIN
  SELECT EXISTS (
    SELECT FROM pg_catalog.jsonb_array_elements(p_held.review_changes) AS c(item)
     WHERE c.item -> 'kept' = 'true'::jsonb AND NOT (c.item ? 'alreadyRestricted')) INTO v_keep;

  IF (p_held.review_handed_out AND pg_catalog.jsonb_typeof(p_result) = 'object'
      AND p_result - ARRAY['row_number','outcome','reason_code','added_record_id','changed',
                           'saved_with_kept','left_out_fields','effects'] = '{}'::jsonb
      AND p_result -> 'row_number' = pg_catalog.to_jsonb(p_held.row_number)
      AND p_result -> 'added_record_id' = 'null'::jsonb
      AND pg_catalog.jsonb_typeof(p_result -> 'changed') = 'boolean'
      AND (p_result -> 'reason_code' = 'null'::jsonb OR v_reason IN (
        'value_not_accepted','changed_since_check','email_taken','restriction_not_saved','owner_refused',
        'restriction_partly_saved','row_unfinished','nothing_written','same_person_in_file','fields_not_editable'))
      AND (NOT p_result ? 'saved_with_kept' OR (v_outcome = 'kept'
           AND pg_catalog.jsonb_typeof(p_result -> 'saved_with_kept') = 'boolean'))
      AND (NOT p_result ? 'left_out_fields' OR (p_result -> 'left_out_fields' = '["email"]'::jsonb
           AND v_outcome IN ('filled_in','kept')))
      AND CASE v_outcome
        WHEN 'no_change' THEN NOT v_write AND NOT v_keep AND NOT v_changed AND v_reason IS NULL
        WHEN 'filled_in' THEN v_write AND NOT v_keep
        WHEN 'kept' THEN (v_keep OR v_write) AND (NOT v_kept OR v_write) AND (NOT v_changed OR v_kept)
        WHEN 'not_filled_in' THEN v_write AND v_reason IS NOT NULL
          AND (NOT v_changed OR v_reason IN ('restriction_partly_saved','row_unfinished'))
        ELSE false END) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: the result must match the handed-out row' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.imports_migration_held_reviews
    (tenant_id, environment, import_id, plan_revision, row_number, operation_id, import_revision,
     decision, outcome, reason_code, saved_with_kept, actor_id, retention_class, matched_record_id,
     changed, left_out_fields, captured_effects)
  SELECT q.tenant_id, q.environment, q.import_id, q.plan_revision, p_held.row_number, q.operation_id,
         q.import_revision, 'bring_in', v_outcome, v_reason, v_kept, q.actor_id, 'run_evidence', p_held.record_id,
         v_outcome = 'filled_in' OR v_changed, p_result -> 'left_out_fields',
         CASE WHEN v_effects IS NULL THEN CASE WHEN NOT v_write THEN 0 END
              WHEN pg_catalog.jsonb_typeof(v_effects) = 'array' THEN pg_catalog.jsonb_array_length(v_effects) END
    FROM public.imports_migration_held_review_requests AS q
   WHERE q.tenant_id = p_import.tenant_id AND q.environment = p_import.environment
     AND q.import_id = p_import.id AND q.plan_revision = p_import.plan_revision
     AND q.request_id = p_held.review_request_id AND p_held.row_number = ANY(q.rows)
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = q.tenant_id AND o.environment = q.environment
          AND o.import_id = q.import_id AND o.row_number = p_held.row_number)
  RETURNING * INTO STRICT v_line;

  IF tenant_guard.store_import_effects(p_import, pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
       'row_number', v_line.row_number, 'outcome', v_line.outcome, 'reason_code', v_line.reason_code,
       'saved_with_kept', v_line.saved_with_kept, 'record_id', p_held.record_id, 'changes', p_held.review_changes,
       'changed', v_line.changed, 'effects', v_effects)), 'held_review', v_line.actor_id)
     <> coalesce(v_line.captured_effects, 0) THEN
    RAISE EXCEPTION 'imports: the stored effects are not the counted ones' USING ERRCODE = '55000';
  END IF;

  UPDATE public.imports_migration_held_rows AS h SET state = 'reviewed'
   WHERE h.tenant_id = v_line.tenant_id AND h.environment = v_line.environment
     AND h.import_id = v_line.import_id AND h.plan_revision = v_line.plan_revision
     AND h.row_number = v_line.row_number AND h.review_request_id = p_held.review_request_id
     AND h.state = 'held' AND h.review_code IS NULL AND h.review_handed_out;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: this review is no longer open' USING ERRCODE = '55000';
  END IF;

  UPDATE public.imports_migration_imports AS i SET
    reviewed_count = i.reviewed_count + 1,
    review_filled_in_count = i.review_filled_in_count + (v_outcome = 'filled_in')::integer,
    review_not_filled_in_count = i.review_not_filled_in_count + (v_outcome = 'not_filled_in')::integer,
    review_no_change_count = i.review_no_change_count + (v_outcome = 'no_change')::integer,
    review_kept_count = i.review_kept_count + (v_outcome = 'kept')::integer,
    review_saved_at = coalesce(i.review_saved_at,
      CASE WHEN tenant_guard.held_review_saved(v_line) THEN v_line.reviewed_at END)
   WHERE i.tenant_id = v_line.tenant_id AND i.environment = v_line.environment
     AND i.id = v_line.import_id AND i.plan_revision = v_line.plan_revision
  RETURNING i.* INTO STRICT v_parent;
  RETURN v_parent;
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.record_import_outcomes(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_outcomes jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
 SET enable_sort TO 'off'
AS $function$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_planned integer;
  v_new record;
  v_open bigint;
  v_left bigint;
  v_lost boolean;
  v_chunk_rows integer[];
  v_chunk jsonb;
  v_proven boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome NOT IN ('held', 'authority_lost') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  -- What was written exists, so that is recorded also without the right. A refused row
  -- then stays undecided: whoever resumes gets it decided again under their own right.
  v_lost := v_held.outcome = 'authority_lost'
    OR (v_import.status = 'stopping' AND v_import.importing_stopped = 'authority_lost');
  v_lease := v_held.lease;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  IF v_held.outcome = 'authority_lost' AND v_import.status <> 'stopping' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  -- After the last outcomes are stored the worker can still owe the chunk its completion. Then it
  -- sends no outcome and hears the counts.
  IF v_import.status NOT IN ('importing', 'stopping')
     AND (v_import.finished_at IS NULL OR p_outcomes IS DISTINCT FROM '[]'::jsonb) THEN
    RAISE EXCEPTION 'imports: the import is not importing' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_outcomes) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the outcomes are not a list' USING ERRCODE = '22023';
  END IF;

  -- Each row of the plan is looked up by its own number. The planner would rather read through the whole
  -- import, twice for each chunk, when most imports are small.
  SELECT pg_catalog.count(*)
    INTO v_planned
    FROM pg_catalog.jsonb_to_recordset(p_outcomes) AS g (row_number integer, outcome text, reason_code text, added_record_id uuid)
   CROSS JOIN LATERAL (
      SELECT p.planned, p.changes, p.omitted_at_confirmation, p.position
        FROM public.imports_migration_staged_rows AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.plan_revision = v_import.plan_revision
         AND p.row_number BETWEEN g.row_number AND g.row_number
       ORDER BY p.row_number LIMIT 1) AS s
   WHERE (NOT s.omitted_at_confirmation OR (
          g.outcome IN ('not_added', 'not_filled_in') AND g.reason_code = 'changed_since_check'
          AND g.added_record_id IS NULL))
     AND CASE s.planned
           WHEN 'new' THEN g.outcome IN ('added', 'not_added')
           WHEN 'fill_in' THEN g.outcome IN ('filled_in', 'not_filled_in', 'kept')
           WHEN 'kept' THEN g.outcome IN ('not_filled_in', 'kept') AND s.changes @> '[{"kept": false}]'::jsonb
           ELSE false END
     AND s.position > v_from
     AND s.position <= LEAST(v_from + v_lease.chunk_size, v_import.handed_out_to);

  IF v_planned <> pg_catalog.jsonb_array_length(p_outcomes) THEN
    RAISE EXCEPTION 'imports: a row is not in this chunk of the plan' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_outcomes) AS g (row_number integer, outcome text, left_out_fields jsonb)
     WHERE g.left_out_fields IS NOT NULL
       AND (g.left_out_fields = '["email"]'::jsonb AND (g.outcome = 'added' OR
            (g.outcome IN ('filled_in', 'kept') AND (
              SELECT p.address_role
                FROM public.imports_migration_staged_rows AS p
               WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
                 AND p.import_id = v_import.id AND p.plan_revision = v_import.plan_revision
                 AND p.row_number BETWEEN g.row_number AND g.row_number
               ORDER BY p.row_number LIMIT 1) = 'shares'))) IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: unexpected fields left out by the row' USING ERRCODE = '22023';
  END IF;

  -- The worker says only that it changed the matched person. Which person that is comes from the plan.
  IF EXISTS (
    SELECT
      FROM pg_catalog.jsonb_to_recordset(p_outcomes)
             AS g (row_number integer, outcome text, reason_code text, saved_with_kept boolean, changed boolean)
     CROSS JOIN LATERAL (
      SELECT p.planned, p.record_id
        FROM public.imports_migration_staged_rows AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.plan_revision = v_import.plan_revision
         AND p.row_number BETWEEN g.row_number AND g.row_number
       ORDER BY p.row_number LIMIT 1) AS s
     WHERE g.changed
       AND (s.planned <> 'new'
            AND s.record_id IS NOT NULL
            AND (g.outcome = 'filled_in'
                 OR (g.outcome = 'kept' AND g.saved_with_kept)
                 OR (g.outcome = 'not_filled_in'
                     AND g.reason_code IN ('restriction_partly_saved', 'row_unfinished')))) IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: this row changed no matched person' USING ERRCODE = '22023';
  END IF;

  -- hold_import locks the import, which the command that adds a person reads FOR SHARE. So the receipt
  -- of a person whose answer got lost is visible here, and the row is never stored as not added.
  WITH recorded AS (
    INSERT INTO public.imports_migration_row_outcomes (
      tenant_id, environment, import_id, row_number, outcome, reason_code, added_record_id, saved_with_kept,
      left_out_fields, chunk_key, changed_record_id, captured_effects, retention_class
    )
    SELECT v_import.tenant_id, v_import.environment, v_import.id, g.row_number,
           CASE WHEN r.party_id IS NOT NULL THEN 'added' ELSE g.outcome END,
           CASE WHEN r.party_id IS NOT NULL AND (g.outcome = 'not_added' OR r.party_id IS DISTINCT FROM g.added_record_id)
                THEN 'row_unfinished' ELSE g.reason_code END,
           coalesce(r.party_id, g.added_record_id), coalesce(g.saved_with_kept, false),
           CASE WHEN r.party_id IS NULL THEN g.left_out_fields
                WHEN EXISTS (
                  SELECT FROM public.crm_shared_mailboxes AS m
                   WHERE m.tenant_id = r.tenant_id
                     AND m.party_id = r.party_id
                     AND m.identity = r.identity) THEN '["email"]'::jsonb END,
           v_lease.chunk_key + coalesce(v_import.resume_chunk_shift, 0),
           CASE WHEN g.outcome = 'filled_in' OR (g.changed AND g.outcome IN ('kept', 'not_filled_in'))
                THEN s.record_id END,
           CASE WHEN g.effects IS NULL THEN NULL
                WHEN r.party_id IS NOT NULL AND (g.outcome = 'not_added' OR r.party_id IS DISTINCT FROM g.added_record_id)
                THEN 1
                WHEN pg_catalog.jsonb_typeof(g.effects) = 'array' THEN pg_catalog.jsonb_array_length(g.effects) END,
           'run_evidence'
      FROM pg_catalog.jsonb_to_recordset(p_outcomes)
             AS g (row_number integer, outcome text, reason_code text, added_record_id uuid, saved_with_kept boolean,
                   left_out_fields jsonb, changed boolean, effects jsonb)
     CROSS JOIN LATERAL (
      SELECT p.record_id
        FROM public.imports_migration_staged_rows AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.plan_revision = v_import.plan_revision
         AND p.row_number BETWEEN g.row_number AND g.row_number
       ORDER BY p.row_number LIMIT 1) AS s
      LEFT JOIN public.crm_person_receipts AS r
        ON g.outcome IN ('added', 'not_added')
       AND r.tenant_id = v_import.tenant_id
       AND r.identity = 'import/' || v_import.id::text || '/row/' || g.row_number::text
       AND r.erased_at IS NULL
     WHERE NOT v_lost OR g.outcome NOT IN ('not_added', 'not_filled_in') OR r.party_id IS NOT NULL
    ON CONFLICT (tenant_id, environment, import_id, row_number) DO NOTHING
    RETURNING row_number, outcome, reason_code, saved_with_kept, added_record_id, changed_record_id,
              captured_effects
  )
  SELECT pg_catalog.count(*) AS found,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'added') AS added,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'not_added') AS not_added,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'filled_in') AS filled_in,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'not_filled_in') AS not_filled_in,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'kept') AS kept,
         pg_catalog.count(*) FILTER (WHERE r.saved_with_kept) AS kept_saved,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'kept' AND s.planned = 'fill_in') AS moved,
         pg_catalog.count(*) FILTER (WHERE r.outcome NOT IN ('not_added', 'not_filled_in')
                                        AND r.reason_code IS NOT NULL) AS incomplete,
         coalesce(pg_catalog.sum(r.captured_effects), 0) AS effects,
         pg_catalog.jsonb_object_agg(r.row_number, pg_catalog.jsonb_build_object(
           'row_number', r.row_number, 'outcome', r.outcome, 'reason_code', r.reason_code,
           'saved_with_kept', r.saved_with_kept, 'record_id', coalesce(r.added_record_id, s.record_id),
           'changes', s.changes, 'changed', r.changed_record_id IS NOT NULL,
           'restores', s.reason_code = 'archived_by_import' AND s.decision = 'use_match')) AS stored
    INTO v_new
    FROM recorded AS r
   CROSS JOIN LATERAL (
      SELECT p.planned, p.record_id, p.changes, p.reason_code, p.decision
        FROM public.imports_migration_staged_rows AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.plan_revision = v_import.plan_revision
         AND p.row_number BETWEEN r.row_number AND r.row_number
       ORDER BY p.row_number LIMIT 1) AS s;

  IF v_new.found > 0 THEN
    v_open := v_import.new_count + coalesce(v_import.update_count, 0)
              - v_import.written_count - v_import.not_written_count - v_import.filled_in_count
              - v_import.not_filled_in_count - v_import.kept_outcome_count - v_new.found;
    v_left := v_import.not_written_count + v_import.not_filled_in_count + v_import.incomplete_count
              + v_new.not_added + v_new.not_filled_in + v_new.incomplete
              + coalesce(v_import.left_out_count, 0) + coalesce(v_import.held_count, 0);

    -- Only a row stored by this call brings its effects along. The worker cannot name the person whose
    -- answer got lost, so that one effect is made here. People finds its write by the receipt of the row.
    IF tenant_guard.store_import_effects(v_import, (
         SELECT pg_catalog.jsonb_agg(CASE
                  WHEN coalesce(g.item -> 'effects', 'null'::jsonb) = 'null'::jsonb THEN r.item
                  WHEN r.item ->> 'outcome' = 'added' AND (g.item ->> 'outcome' <> 'added'
                       OR (r.item ->> 'record_id')::uuid IS DISTINCT FROM (g.item ->> 'added_record_id')::uuid)
                    THEN r.item || pg_catalog.jsonb_build_object('by_receipt', true, 'effects',
                           pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                             'part', 'person', 'kind', 'person_created', 'record_id', r.item -> 'record_id')))
                  ELSE r.item || pg_catalog.jsonb_build_object('effects', g.item -> 'effects') END ORDER BY g.place)
           FROM pg_catalog.jsonb_array_elements(p_outcomes) WITH ORDINALITY AS g (item, place)
          CROSS JOIN LATERAL (SELECT v_new.stored -> (g.item ->> 'row_number')::integer::text) AS r (item)
          WHERE r.item IS NOT NULL),
         'import', coalesce(v_import.resumed_by, v_import.confirmed_by)) <> v_new.effects THEN
      RAISE EXCEPTION 'imports: the stored effects are not the counted ones' USING ERRCODE = '55000';
    END IF;

    UPDATE public.imports_migration_imports AS i
       SET written_count = i.written_count + v_new.added,
           not_written_count = i.not_written_count + v_new.not_added,
           filled_in_count = i.filled_in_count + v_new.filled_in,
           not_filled_in_count = i.not_filled_in_count + v_new.not_filled_in,
           kept_outcome_count = i.kept_outcome_count + v_new.kept,
           kept_saved_count = i.kept_saved_count + v_new.kept_saved,
           moved_to_kept_count = i.moved_to_kept_count + v_new.moved,
           incomplete_count = i.incomplete_count + v_new.incomplete,
           status = CASE WHEN v_open > 0 THEN i.status
                         WHEN v_left = 0 THEN 'done'
                         ELSE 'needs_attention' END,
           finished_at = CASE WHEN v_open > 0 THEN NULL ELSE pg_catalog.clock_timestamp() END,
           importing_stopped = CASE WHEN v_open > 0 THEN i.importing_stopped END,
           writing_token = CASE WHEN v_open > 0 THEN i.writing_token END,
           revision = i.revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;

    IF v_import.status NOT IN ('importing', 'stopping') THEN
      PERFORM tenant_guard.request_next_import(v_import.tenant_id);
    END IF;
  END IF;

  -- The plan has every position, also of a row that needs no write. While the whole range is there its
  -- index finds the rows of this chunk.
  v_chunk_rows := ARRAY(
    SELECT s.row_number
      FROM public.imports_migration_staged_rows AS s
     WHERE s.tenant_id = v_import.tenant_id
       AND s.environment = v_import.environment
       AND s.import_id = v_import.id
       AND s.plan_revision = v_import.plan_revision
       AND s.position > v_from
       AND s.position <= v_from + v_lease.chunk_size
     ORDER BY s.position OFFSET 0);

  IF pg_catalog.cardinality(v_chunk_rows) <> greatest(0, least(v_lease.chunk_size, v_import.row_count - v_from)) THEN
    -- The sweep took the plan, or a part of it. The chunk key of each outcome is left. One outcome
    -- without a key, or one that is missing, makes every count a guess.
    SELECT coalesce(pg_catalog.array_agg(o.row_number) FILTER (WHERE o.chunk_key = v_lease.chunk_key + coalesce(v_import.resume_chunk_shift, 0)), '{}'),
           pg_catalog.count(o.chunk_key) = pg_catalog.count(*)
             AND pg_catalog.count(*) = v_import.written_count + v_import.not_written_count
               + v_import.filled_in_count + v_import.not_filled_in_count + v_import.kept_outcome_count
      INTO v_chunk_rows, v_proven
      FROM public.imports_migration_row_outcomes AS o
     WHERE o.tenant_id = v_import.tenant_id
       AND o.environment = v_import.environment
       AND o.import_id = v_import.id;

    IF v_proven IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: incomplete chunk evidence' USING ERRCODE = '55000';
    END IF;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'added', pg_catalog.count(*) FILTER (WHERE o.outcome = 'added'),
           'not_added', pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_added'),
           'filled_in', pg_catalog.count(*) FILTER (WHERE o.outcome = 'filled_in'),
           'not_filled_in', pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_filled_in'),
           'kept', pg_catalog.count(*) FILTER (WHERE o.outcome = 'kept'))
    INTO v_chunk
    FROM public.imports_migration_row_outcomes AS o
   WHERE o.tenant_id = v_import.tenant_id
     AND o.environment = v_import.environment
     AND o.import_id = v_import.id
     AND o.row_number = ANY (v_chunk_rows)
     AND (v_import.resume_first_chunk IS NULL OR o.chunk_key = v_lease.chunk_key + v_import.resume_chunk_shift);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'tenant_id', v_import.tenant_id,
    'status', v_import.status,
    'chunk_counts', v_chunk,
    'written_count', v_import.written_count,
    'not_written_count', v_import.not_written_count);
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.sweep_sources()
 RETURNS TABLE(source text, place integer, cadence text, classes public.imports_migration_retention_class[], tables text[])
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  VALUES (
    'imports', 1, 'daily',
    ARRAY['import_draft', 'run_staging']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_plan_edit_values', 'imports_migration_plan_edits',
          'imports_migration_held_rows', 'imports_migration_plan_decisions', 'imports_migration_staged_rows',
          'imports_migration_review_counts', 'imports_migration_plan_revisions', 'imports_migration_mapping_versions']),
  ('uploads', 2, 'daily',
    ARRAY['unfinished_upload', 'import_file', 'import_draft']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_uploads']),
  ('plan_edit_values', 3, 'daily',
    ARRAY['plan_edit_cell_values']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_plan_edit_values']),
  ('reversal_prior_values', 4, 'daily',
    ARRAY['reversal_prior_values']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_reversal_prior_values']);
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

CREATE OR REPLACE FUNCTION tenant_guard.sweep_artifact_size(p_tenant_id uuid, p_source text, p_artifact_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_environment text := private.imports_environment();
BEGIN
  IF p_source = 'uploads' THEN
    RETURN (SELECT u.received_bytes FROM public.imports_migration_uploads AS u
             WHERE u.tenant_id = p_tenant_id AND u.environment = v_environment AND u.id = p_artifact_id);
  END IF;

  IF p_source = 'plan_edit_values' THEN
    RETURN (SELECT coalesce(pg_catalog.sum(pg_catalog.pg_column_size(v.*)), 0)
              FROM public.imports_migration_plan_edit_values AS v
             WHERE v.tenant_id = p_tenant_id AND v.environment = v_environment AND v.import_id = p_artifact_id);
  END IF;

  IF p_source = 'reversal_prior_values' THEN
    RETURN (SELECT coalesce(pg_catalog.sum(pg_catalog.pg_column_size(v.*)), 0)
              FROM public.imports_migration_reversal_prior_values AS v
             WHERE v.tenant_id = p_tenant_id AND v.environment = v_environment AND v.import_id = p_artifact_id);
  END IF;

  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN coalesce((
    SELECT pg_catalog.sum(z.bytes)
      FROM (
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_plan_edits AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
           AND EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL)
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_plan_edit_values AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
           AND EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL)
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_held_rows AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_plan_decisions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_staged_rows AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_review_counts AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_plan_revisions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_mapping_versions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
      ) AS z), 0)::bigint;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_sweep_piece(p_tenant_id uuid, p_source text, p_artifact_id uuid, p_limit integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_environment text := private.imports_environment();
  v_generation text;
  v_left integer := p_limit;
  v_gone integer;
BEGIN
  IF p_source = 'uploads' THEN
    SELECT u.generation INTO v_generation
      FROM public.imports_migration_uploads AS u
      JOIN public.imports_migration_imports AS i
        ON i.tenant_id = u.tenant_id AND i.environment = u.environment AND i.id = u.import_id
     WHERE u.tenant_id = p_tenant_id AND u.environment = v_environment AND u.id = p_artifact_id
       AND u.retention_class = 'import_file' AND i.status = 'discarded'
       AND i.confirmed_at IS NULL AND i.discarded_at <= pg_catalog.clock_timestamp()
       FOR UPDATE OF u;
    IF NOT FOUND OR private.remove_discarded_import_file(
        p_tenant_id, v_environment, p_artifact_id, v_generation) IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: custody has not confirmed that the file is gone' USING ERRCODE = '55000';
    END IF;

    DELETE FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = p_tenant_id AND u.environment = v_environment
       AND u.id = p_artifact_id AND u.generation = v_generation;

    RETURN NOT EXISTS (
      SELECT FROM public.imports_migration_uploads AS u
       WHERE u.tenant_id = p_tenant_id AND u.environment = v_environment AND u.id = p_artifact_id);
  END IF;

  IF p_source NOT IN ('imports', 'plan_edit_values', 'reversal_prior_values') OR (p_limit > 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a known source and a piece size are required' USING ERRCODE = '22023';
  END IF;

  IF p_source = 'imports' AND EXISTS (
    SELECT FROM public.imports_migration_imports AS i WHERE i.tenant_id = p_tenant_id
       AND i.environment = v_environment AND i.id = p_artifact_id AND i.confirmed_at IS NULL
       AND i.status <> 'discarded') THEN
    RAISE EXCEPTION 'imports: the draft must end first' USING ERRCODE = '55000';
  END IF;

  IF p_source IN ('plan_edit_values', 'reversal_prior_values') AND NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
       AND i.id = p_artifact_id AND i.confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'imports: the values belong to a draft' USING ERRCODE = '22023';
  END IF;

  IF p_source = 'reversal_prior_values' THEN
    DELETE FROM public.imports_migration_reversal_prior_values AS t
     WHERE t.ctid = ANY (ARRAY(
       SELECT d.ctid FROM public.imports_migration_reversal_prior_values AS d
        WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
        LIMIT v_left));

    RETURN NOT EXISTS (SELECT FROM public.imports_migration_reversal_prior_values AS d
                        WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id);
  END IF;

  IF p_source = 'plan_edit_values' OR EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL) THEN
    DELETE FROM public.imports_migration_plan_edit_values AS t
     WHERE t.ctid = ANY (ARRAY(
       SELECT d.ctid FROM public.imports_migration_plan_edit_values AS d
        WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
        LIMIT v_left));
    GET DIAGNOSTICS v_gone = ROW_COUNT;
    v_left := v_left - v_gone;

    IF p_source = 'plan_edit_values' THEN
      RETURN NOT EXISTS (SELECT FROM public.imports_migration_plan_edit_values AS d
                          WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id);
    END IF;

    DELETE FROM public.imports_migration_plan_edits AS t
     WHERE t.ctid = ANY (ARRAY(
       SELECT d.ctid FROM public.imports_migration_plan_edits AS d
        WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
        LIMIT v_left));
    GET DIAGNOSTICS v_gone = ROW_COUNT;
    v_left := v_left - v_gone;
  END IF;

  DELETE FROM public.imports_migration_held_rows AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_held_rows AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_plan_decisions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_plan_decisions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_staged_rows AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_staged_rows AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_plan_revisions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_plan_revisions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_mapping_versions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_mapping_versions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  RETURN NOT (
    EXISTS (SELECT FROM public.imports_migration_held_rows AS d
             WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_plan_decisions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_staged_rows AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_plan_revisions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_mapping_versions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id));
END;
$function$;

COMMENT ON FUNCTION tenant_guard.delete_sweep_piece(uuid, text, uuid, integer) IS
  'The only function that deletes an artifact with a Retention class (AL-2555). tenant_guard grants: DELETE on public.imports_migration_held_rows. tenant_guard grants: DELETE on public.imports_migration_plan_decisions. tenant_guard grants: DELETE on public.imports_migration_staged_rows. tenant_guard grants: DELETE on public.imports_migration_plan_revisions. tenant_guard grants: DELETE on public.imports_migration_mapping_versions. tenant_guard grants: DELETE on public.imports_migration_uploads. tenant_guard grants: DELETE on public.imports_migration_plan_edit_values. tenant_guard grants: DELETE on public.imports_migration_plan_edits. tenant_guard grants: DELETE on public.imports_migration_reversal_prior_values.';

CREATE OR REPLACE FUNCTION tenant_guard.standing_legal_holds(p_tenant_id uuid, p_source text, p_artifact_id uuid)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_import_id uuid := p_artifact_id;
BEGIN
  IF p_source = 'uploads' THEN
    SELECT u.origin_import_id INTO STRICT v_import_id
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = p_tenant_id
       AND u.environment = private.imports_environment()
       AND u.id = p_artifact_id;
  ELSIF p_source NOT IN ('imports', 'plan_edit_values', 'reversal_prior_values') THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT h.id
    FROM public.imports_migration_legal_holds AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.environment = private.imports_environment()
     AND (h.scope = 'ministry' OR h.import_id = v_import_id)
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_legal_hold_releases AS r
        WHERE r.tenant_id = h.tenant_id
          AND r.environment = h.environment
          AND r.hold_id = h.id);
END;
$function$;

NOTIFY pgrst, 'reload schema';

COMMIT;
