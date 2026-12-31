-- AL-2575 (P30-E10, part C2). Phase 30: a matched column with one value can replace what is in Asym.
--
-- 1. tenant_guard.import_plan_needs is the one place that turns a checked plan into the rights it
--    needs: the right to run, and the right to replace values when the plan replaces a field.
-- 2. count_writable_import_people also counts, for each replaced field, the people whose existing
--    value a row changes. The number is "replaces" in the result, and the key exists only when the
--    plan replaces something.
-- 3. hold_import asks for every right of the import at each worker step until the import has ended.
--    Without one of them the import stops with the reason authority_lost, as without the right to run.
-- 4. set_data_import_column_mode takes "replace" from a person who holds imports.replace_values. It
--    refuses it for a restriction. Which other fields hold one value is known to their owner, so the
--    API, the check and the worker decide that. Taking Replace back needs no more than Prepare.
-- 5. confirm_data_import and resume_data_import ask for the same rights. Confirm keeps them in
--    acting_needs, which no command changes afterwards, so they name the use of Replace.
-- 6. read_data_import gives the rights and the numbers to people who prepare or run. After Confirm it
--    gives no number, and count_data_import_people neither. For staff who can run but not prepare
--    it shows Replace as it shows Ignore.
-- 7. read_import_job names the right to run alone once the import has ended, because the only work
--    left is to file possible duplicates.
-- 8. read_import_chunk hands the worker the mark of a replacement on each change, and on each change
--    that is withheld from it.
-- 9. record_data_import_columns keeps a choice only with its column and its field, in the same file.
--    Another file, another sheet or another field forgets it, also the choice of Ignore.
-- 10. private.guard_imports_migration_import takes the numbers of replaced values along when a check
--     replaces another one, as "replaces" in replaced_counts, beside the numbers of the groups.
--
-- Lock order, as before: the organization, the assignment, the own import. This file changes only
-- functions. It locks no table.
--
-- Recovery. A second run stops at CREATE FUNCTION import_plan_needs (42723) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('tenant_guard.import_plan_needs(jsonb)') IS NOT NULL;
-- Down: rollback_20270357366752_al2575_replace_values.sql, only before the first stored Replace.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION tenant_guard.import_plan_needs(p_content jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT '[{"key": "imports.run"}]'::jsonb
    || CASE WHEN coalesce(p_content #> '{use,replace}', '[]'::jsonb) <> '[]'::jsonb
            THEN '[{"key": "imports.replace_values"}]'::jsonb ELSE '[]'::jsonb END;
$function$;
ALTER FUNCTION tenant_guard.import_plan_needs(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_plan_needs(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_plan_needs(jsonb) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.count_writable_import_people(p_import public.imports_migration_imports, p_left_out_fields text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
  WITH plan AS MATERIALIZED (
    SELECT tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['email']) - p_left_out_fields AS emails,
           ARRAY(SELECT pg_catalog.jsonb_array_elements_text(
                   tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['email']) - p_left_out_fields)) AS email_keys,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['restriction']) AS restrictions,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_id']) AS households,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_person']) AS seconds,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['source_id']) ?| p_left_out_fields AS lacks_source,
           tenant_guard.import_fields_of_kinds(
             p.content::jsonb, ARRAY['makes_current', 'makes_primary', 'restriction', 'source_id']) AS not_alone,
           p.content::jsonb -> 'requiredFields' AS required,
           NULLIF(p.content::jsonb #> '{use,replace}', '[]'::jsonb) AS replaced
      FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = p_import.tenant_id
       AND p.environment = p_import.environment
       AND p.import_id = p_import.id
       AND p.revision = p_import.plan_revision
  ), every_row AS MATERIALIZED (
    SELECT r.row_number, r.planned, r.record_id,
           CASE WHEN plan.emails <> '[]'::jsonb THEN (
             -- Printable non-space ASCII survives both normalizations unchanged.
             SELECT CASE WHEN m.raw_email COLLATE "C" ~ '^[!-~]+$' THEN pg_catalog.lower(m.raw_email)
                         ELSE public.normalize_email(private.normalize_safety_text(m.raw_email)) END
               FROM (
                 SELECT CASE WHEN r.planned = 'new' THEN (
                          SELECT e.item ->> 'value'
                            FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') WITH ORDINALITY AS e (item, place)
                           WHERE plan.emails ? (e.item ->> 'field')
                           ORDER BY e.place
                           LIMIT 1)
                        WHEN found.fields ?| plan.email_keys THEN
                          pg_catalog.jsonb_path_query_first(
                            r.changes, '$[*] ? (@.kept == false && @.field == $emails[*])',
                            pg_catalog.jsonb_build_object('emails', plan.emails)) ->> 'result' END AS raw_email
                 OFFSET 0) AS m)
           END AS email,
           CASE WHEN NOT plan.lacks_source THEN r.file_source_id END AS file_source_id,
           (pg_catalog.cardinality(p_left_out_fields) = 0
            -- Most people keep at least one change. That is known sooner than which fields the row names.
            OR (r.planned <> 'new'
                AND NOT coalesce(r.content -> 'restrictions',
                                 tenant_guard.import_row_restrictions(r.content, plan.restrictions)) ?| p_left_out_fields
                AND coalesce(pg_catalog.jsonb_path_exists(
                      r.changes, '$[*] ? (@.kept == false && !(@.field == $out[*]))',
                      pg_catalog.jsonb_build_object(
                        'out', pg_catalog.to_jsonb(p_left_out_fields)
                               || CASE WHEN family.alone THEN plan.households ELSE '[]'::jsonb END)), false))
            OR NOT pg_catalog.jsonb_path_query_array(r.content, '$.effects[*].field') ?| p_left_out_fields
            OR (r.planned = 'new'
                AND NOT coalesce(r.content -> 'restrictions',
                                 tenant_guard.import_row_restrictions(r.content, plan.restrictions)) ?| p_left_out_fields
                AND NOT EXISTS (
                      SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
                       WHERE e.item ->> 'field' = ANY (p_left_out_fields)
                         AND plan.required ? (e.item ->> 'field'))
                AND (pg_catalog.jsonb_array_length(coalesce(r.content -> 'restrictions',
                       tenant_guard.import_row_restrictions(r.content, plan.restrictions))) > 0
                     OR EXISTS (
                       SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
                        WHERE NOT (e.item ->> 'field' = ANY (p_left_out_fields))
                          AND NOT plan.not_alone ? (e.item ->> 'field')
                          AND NOT (family.alone AND plan.households ? (e.item ->> 'field')))))) AS is_writable,
           CASE WHEN plan.replaced IS NOT NULL THEN found.fields END AS replaced_fields
      FROM public.imports_migration_staged_rows AS r
     CROSS JOIN plan
     CROSS JOIN LATERAL (
       -- The changes of a row are long, so they are read once for the address and the replaced fields.
       SELECT CASE WHEN r.planned <> 'new' AND (plan.replaced IS NOT NULL OR plan.emails <> '[]'::jsonb)
                   THEN pg_catalog.jsonb_path_query_array(
                r.changes, '$[*] ? (@.kept == false && (@.replaces == true || @.field == $emails[*])).field',
                pg_catalog.jsonb_build_object('emails', plan.emails)) END AS fields
       OFFSET 0) AS found
     CROSS JOIN LATERAL (
       SELECT r.household_key IS NOT NULL
          AND pg_catalog.cardinality(p_left_out_fields) > 0
          AND NOT EXISTS (
            SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
             WHERE plan.seconds ? (e.item ->> 'field')
               AND NOT (e.item ->> 'field' = ANY (p_left_out_fields)))
          AND NOT EXISTS (
            SELECT FROM public.imports_migration_staged_rows AS h
             WHERE h.tenant_id = r.tenant_id
               AND h.environment = r.environment
               AND h.import_id = r.import_id
               AND h.plan_revision = r.plan_revision
               AND h.household_key = r.household_key
               AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')
               AND h.row_number <> r.row_number
               AND (h.planned = 'new' OR r.planned = 'new' OR h.record_id IS DISTINCT FROM r.record_id))
     ) AS family (alone)
     WHERE r.tenant_id = p_import.tenant_id
       AND r.environment = p_import.environment
       AND r.import_id = p_import.id
       AND r.plan_revision = p_import.plan_revision
       AND (r.planned IN ('new', 'fill_in')
            OR (r.planned = 'kept' AND r.changes @> '[{"kept": false}]'::jsonb))
  ), planned AS MATERIALIZED (
    SELECT e.* FROM every_row AS e WHERE e.is_writable
  ), additions AS (
    -- One person holds an address, and one person is bound to a source ID. So a row adds nobody when an
    -- earlier row added somebody with its address or its ID. With two IDs at one address nobody can tell:
    -- the rules let two people of one file come in, and the address has one holder.
    SELECT f.is_first,
           (f.email IS NOT NULL AND pg_catalog.bool_or(f.is_first) OVER (PARTITION BY f.email)
            AND (f.file_source_id IS NULL OR f.id_of_first IS NULL OR f.file_source_id = f.id_of_first))
           OR (f.file_source_id IS NOT NULL AND pg_catalog.bool_or(f.is_first) OVER (PARTITION BY f.file_source_id)) AS is_known
      FROM (
        SELECT p.email, p.file_source_id,
               pg_catalog.first_value(p.file_source_id) OVER (PARTITION BY p.email ORDER BY p.row_number) AS id_of_first,
               (p.email IS NULL
                OR pg_catalog.row_number() OVER (PARTITION BY p.email ORDER BY p.row_number) = 1)
               AND (p.file_source_id IS NULL
                    OR pg_catalog.row_number() OVER (PARTITION BY p.file_source_id ORDER BY p.row_number) = 1) AS is_first
          FROM planned AS p
         WHERE p.planned = 'new') AS f
  ), replaced AS (
    -- One person and one field are one existing value, also when two rows of the file bring it.
    -- The fields are put together for each person. Most people share one set of fields, so equal sets
    -- are counted first, and each set is taken apart once.
    SELECT pg_catalog.jsonb_object_agg(f.field, coalesce(n.people, 0)) AS counts
      FROM plan
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(plan.replaced) AS f (field)
      LEFT JOIN (
        SELECT e.field, pg_catalog.sum(p.people)::bigint AS people
          FROM (
            SELECT o.of_rows, pg_catalog.count(*) AS people
              FROM (
                SELECT pg_catalog.array_agg(d.replaced_fields) AS of_rows
                  FROM planned AS d
                 WHERE d.replaced_fields <> '[]'::jsonb
                 GROUP BY d.record_id) AS o
             GROUP BY o.of_rows) AS p
         CROSS JOIN LATERAL (
           SELECT DISTINCT k.field
             FROM pg_catalog.unnest(p.of_rows) AS r (fields)
            CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(r.fields) AS k (field)) AS e
         GROUP BY e.field) AS n ON n.field = f.field
     WHERE NOT (f.field = ANY (p_left_out_fields))
  )
  SELECT pg_catalog.jsonb_build_object(
    'not_writable', (SELECT pg_catalog.count(*) FROM every_row AS e WHERE NOT e.is_writable))
    || CASE WHEN EXISTS (
         SELECT FROM planned AS d
          WHERE d.file_source_id IS NOT NULL
          GROUP BY d.file_source_id
         HAVING pg_catalog.count(DISTINCT CASE WHEN d.planned = 'new' THEN 'new' ELSE d.record_id::text END) > 1)
       THEN '{"source_conflict":true,"new":0,"updates":0}'::jsonb
       ELSE pg_catalog.jsonb_build_object(
         'new', (SELECT pg_catalog.count(*) FROM additions AS a WHERE a.is_first),
         'updates', (SELECT pg_catalog.count(DISTINCT d.record_id) FROM planned AS d WHERE d.planned <> 'new'))
         -- No number when it depends on more than the order of the rows: an address that a known person
         -- gets as well, or a row that repeats one which may not come in itself.
         || CASE WHEN EXISTS (SELECT FROM additions AS a WHERE NOT a.is_first AND NOT a.is_known)
              OR EXISTS (
                SELECT FROM planned AS d
                 WHERE d.email IS NOT NULL
                 GROUP BY d.email
                HAVING pg_catalog.bool_or(d.planned <> 'new')
                   AND pg_catalog.count(DISTINCT CASE WHEN d.planned = 'new' THEN 'new' ELSE d.record_id::text END) > 1)
            THEN '{"uncertain":true}'::jsonb ELSE '{}'::jsonb END
       END
    || coalesce((
         SELECT pg_catalog.jsonb_build_object('replaces', coalesce(r.counts, '{}'::jsonb))
           FROM plan
          CROSS JOIN replaced AS r
          WHERE plan.replaced IS NOT NULL), '{}'::jsonb);
$function$;

CREATE OR REPLACE FUNCTION private.guard_imports_migration_import()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_identity text[] := ARRAY['tenant_id', 'environment', 'id', 'kind', 'created_by', 'created_at'];
  v_after_confirm text[] := ARRAY['status', 'revision', 'updated_at', 'written_count',
    'not_written_count', 'filled_in_count', 'not_filled_in_count', 'kept_outcome_count', 'kept_saved_count',
    'moved_to_kept_count', 'incomplete_count', 'acting_profile_id', 'acting_needs', 'importing_stopped',
    'started_at', 'finished_at', 'handed_out_to', 'writing_token', 'failed_start_token', 'filing_given_up', 'filing_stopped', 'look_up_requested', 'part_saved', 'name', 'file_name',
    'expired_count'];
  v_resume text[] := ARRAY['status', 'revision', 'finished_at', 'updated_at', 'resumed_by',
    'acting_profile_id', 'acting_assignment_id', 'resume_first_chunk', 'resume_chunk_shift',
    'importing_stopped', 'look_up_requested', 'part_saved', 'filing_given_up', 'filing_stopped',
    'no_result_count', 'partly_saved_count'];
  v_when_finished text[] := ARRAY['name', 'file_name', 'filing_given_up', 'filing_stopped', 'expired_count'];
  v_new jsonb;
  v_old jsonb;
  v_planned integer;
  v_planned_at timestamptz;
  v_last integer;
  v_checking integer;
  v_counted boolean := false;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'imports_migration_import_is_kept' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.confirmed_at IS NOT NULL OR OLD.status = 'discarded' THEN
      RAISE EXCEPTION 'imports_migration_import_is_kept' USING ERRCODE = '23514';
    END IF;

    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.revision <> 1 OR NEW.first_finished_at IS NOT NULL THEN
      RAISE EXCEPTION 'imports_migration_import_starts_as_draft' USING ERRCODE = '23514';
    END IF;

    NEW.plan_started_at := NULL;
    NEW.replaced_counts := NULL;

    RETURN NEW;
  END IF;

  v_new := pg_catalog.to_jsonb(NEW);
  v_old := pg_catalog.to_jsonb(OLD);

  IF OLD.status = 'discarded' OR NEW.first_finished_at IS DISTINCT FROM OLD.first_finished_at THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'discarded' THEN
    IF current_user = 'tenant_guard' AND OLD.confirmed_at IS NULL
       AND NEW.revision = OLD.revision + 1 AND NEW.updated_at = NEW.discarded_at
       AND v_new - ARRAY['status','revision','updated_at','discarded_at','retention_class']
         = (v_old || '{"file_id":null,"file_name":null,"file_type":null,"file_bytes":null,"file_choice":null,
             "mapping_version":null,"plan_revision":null,"plan_started_at":null,"checking_revision":null,
             "checking_operation_id":null,"checking_profile_id":null,"checking_actor_id":null,
             "checking_assignment_id":null,"checking_started_at":null,"checking_stopped":null}'::jsonb)
           - ARRAY['status','revision','updated_at','discarded_at','retention_class']
       AND EXISTS (
         SELECT FROM public.imports_migration_import_steps AS s
          WHERE s.tenant_id = OLD.tenant_id AND s.environment = OLD.environment AND s.import_id = OLD.id
            AND s.revision = NEW.revision AND s.recorded_at = NEW.discarded_at
            AND s.step IN ('draft_discarded','draft_expired')) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF v_new = v_old THEN
    RETURN NEW;
  END IF;

  -- A resume is authorized by the step just appended by the guarded command.
  -- All original plan, confirmation, handoff and outcome facts stay fixed.
  IF OLD.status = 'needs_attention' AND OLD.importing_stopped IS NOT NULL
     AND NEW.status = 'importing' AND current_user = 'tenant_guard'
     AND NEW.revision = OLD.revision + 1 AND NEW.finished_at IS NULL
     AND NEW.resume_first_chunk > coalesce(OLD.resume_first_chunk, 0)
     AND NEW.acting_assignment_id IS NOT NULL
     AND NEW.no_result_count = 0 AND NEW.partly_saved_count = 0
     AND v_new - v_resume = v_old - v_resume
     AND EXISTS (SELECT FROM public.imports_migration_import_steps AS s
                  WHERE s.tenant_id = OLD.tenant_id AND s.environment = OLD.environment
                    AND s.import_id = OLD.id AND s.revision = NEW.revision
                    AND s.step = 'import_resumed' AND s.actor_id = NEW.resumed_by) THEN
    NEW.resume_partly_saved_count := OLD.partly_saved_count;
    NEW.saved_before_resume := OLD.saved_before_resume OR OLD.part_saved
      OR OLD.written_count + OLD.filled_in_count + OLD.kept_saved_count > 0
      OR tenant_guard.import_saved_part(OLD);
    NEW.first_finished_at := coalesce(OLD.first_finished_at, OLD.finished_at);
    RETURN NEW;
  END IF;

  IF (OLD.status IN ('done', 'needs_attention', 'stopped', 'failed')
      AND v_new - v_when_finished <> v_old - v_when_finished)
     OR NEW.saved_before_resume IS DISTINCT FROM OLD.saved_before_resume
     OR NEW.resume_partly_saved_count IS DISTINCT FROM OLD.resume_partly_saved_count
     OR NEW.revision < OLD.revision
     OR (NEW.handed_out_to > OLD.handed_out_to AND OLD.status <> 'importing')
     OR (NEW.handed_out_to < OLD.handed_out_to
         AND (OLD.status = 'stopping' AND NEW.status <> 'stopping') IS NOT TRUE)
     OR (NEW.writing_token IS NOT NULL AND NEW.writing_token IS DISTINCT FROM OLD.writing_token
         AND (OLD.status <> 'importing' OR NEW.status <> 'importing'))
     OR (OLD.filing_given_up AND (NOT NEW.filing_given_up OR NEW.filing_stopped IS DISTINCT FROM OLD.filing_stopped))
     OR (OLD.look_up_requested AND NOT NEW.look_up_requested)
     OR (NEW.checking_revision = OLD.checking_revision
         AND NEW.checking_assignment_id IS DISTINCT FROM OLD.checking_assignment_id)
     OR EXISTS (SELECT FROM pg_catalog.unnest(v_identity) AS f (field)
                 WHERE v_new -> f.field IS DISTINCT FROM v_old -> f.field)
     OR (OLD.confirmed_at IS NOT NULL
         AND (v_new - v_after_confirm <> v_old - v_after_confirm
              OR (NEW.file_name IS NOT NULL AND NEW.file_name IS DISTINCT FROM OLD.file_name)))
  THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  -- The count only follows the rows: up, after the review ended, and to the rows that were left out.
  IF NEW.expired_count <> OLD.expired_count
     AND (NEW.expired_count < OLD.expired_count
          OR NOT tenant_guard.import_review_ended(NEW, pg_catalog.clock_timestamp())
          OR NEW.expired_count <> (
            SELECT pg_catalog.count(*)
              FROM public.imports_migration_held_rows AS h
             WHERE h.tenant_id = NEW.tenant_id
               AND h.environment = NEW.environment
               AND h.import_id = NEW.id
               AND h.plan_revision = NEW.plan_revision
               AND h.state = 'expired'))
  THEN
    RAISE EXCEPTION 'imports_migration_expired_rows_are_miscounted' USING ERRCODE = '23514';
  END IF;

  IF NEW.plan_revision IS NOT NULL AND NEW.plan_revision = OLD.plan_revision
     AND (NEW.mapping_version, NEW.row_count, NEW.new_count, NEW.needs_fixing_count, NEW.needs_decision_count,
          NEW.fill_in_count, NEW.no_change_count, NEW.kept_count, NEW.left_out_count, NEW.held_count,
          NEW.update_count)
         IS DISTINCT FROM
         (OLD.mapping_version, OLD.row_count, OLD.new_count, OLD.needs_fixing_count, OLD.needs_decision_count,
          OLD.fill_in_count, OLD.no_change_count, OLD.kept_count, OLD.left_out_count, OLD.held_count,
          OLD.update_count)
  THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  NEW.plan_started_at := CASE WHEN NEW.plan_revision = OLD.plan_revision THEN OLD.plan_started_at END;
  NEW.replaced_counts := CASE
    WHEN NEW.reviewed_plan_revision IS NULL THEN NULL
    WHEN OLD.plan_revision IS NULL OR NEW.plan_revision = OLD.plan_revision THEN OLD.replaced_counts
    ELSE pg_catalog.jsonb_build_object(
           'needs_fixing', OLD.needs_fixing_count, 'needs_decision', coalesce(OLD.needs_decision_count, 0),
           'new', OLD.new_count, 'fill_in', coalesce(OLD.fill_in_count, 0),
           'no_change', coalesce(OLD.no_change_count, 0), 'kept', coalesce(OLD.kept_count, 0),
           'left_out', coalesce(OLD.left_out_count, 0), 'held', coalesce(OLD.held_count, 0))
         || coalesce((SELECT pg_catalog.jsonb_build_object('replaces', c.people -> 'replaces')
                        FROM public.imports_migration_review_counts AS c
                       WHERE c.tenant_id = OLD.tenant_id AND c.environment = OLD.environment AND c.import_id = OLD.id
                         AND c.plan_revision = OLD.plan_revision AND c.people ? 'replaces'), '{}'::jsonb)
  END;

  -- A corrected cell waits for the next check and moves no row. Only the command
  -- that wrote such an edit at this revision takes the last counts with it.
  IF NEW.plan_revision = OLD.plan_revision AND NEW.confirmed_at IS NULL AND NEW.revision <> OLD.revision
     AND EXISTS (
       SELECT FROM public.imports_migration_plan_edits AS e
        WHERE e.tenant_id = NEW.tenant_id AND e.environment = NEW.environment AND e.import_id = NEW.id
          AND e.plan_revision = NEW.plan_revision AND e.revision = NEW.revision AND e.column_number > 0) THEN
    UPDATE public.imports_migration_review_counts AS c
       SET revision = NEW.revision
     WHERE c.tenant_id = NEW.tenant_id AND c.environment = NEW.environment AND c.import_id = NEW.id
       AND c.plan_revision = NEW.plan_revision AND c.revision = OLD.revision;
    v_counted := FOUND;
  END IF;

  IF NEW.plan_revision IS NULL THEN
    NEW.needs_decision_count := NULL;
    NEW.fill_in_count := NULL;
    NEW.no_change_count := NULL;
    NEW.kept_count := NULL;
    NEW.left_out_count := NULL;
    NEW.held_count := NULL;
    NEW.update_count := NULL;
  ELSIF NEW.plan_revision IS DISTINCT FROM OLD.plan_revision
     OR (NEW.confirmed_at IS NULL AND NEW.revision <> OLD.revision AND NOT v_counted) THEN
    SELECT p.row_count, p.recorded_at
      INTO v_planned, v_planned_at
      FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = NEW.tenant_id
       AND p.environment = NEW.environment
       AND p.import_id = NEW.id
       AND p.revision = NEW.plan_revision
       AND p.mapping_version = NEW.mapping_version;

    SELECT pg_catalog.count(*),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'new'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'needs_fixing'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'needs_decision'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'fill_in'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'no_change'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'kept'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'left_out'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'held'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'fill_in'
                                          OR (r.planned = 'kept' AND r.changes @> '[{"kept": false}]'::jsonb)),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'checking'),
           coalesce(pg_catalog.max(r.position), 0)
      INTO NEW.row_count, NEW.new_count, NEW.needs_fixing_count, NEW.needs_decision_count,
           NEW.fill_in_count, NEW.no_change_count, NEW.kept_count, NEW.left_out_count, NEW.held_count,
           NEW.update_count, v_checking, v_last
      FROM public.imports_migration_staged_rows AS r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.environment = NEW.environment
       AND r.import_id = NEW.id
       AND r.plan_revision = NEW.plan_revision;

    IF NEW.row_count IS DISTINCT FROM v_planned OR NEW.row_count <> v_last OR v_checking > 0 THEN
      RAISE EXCEPTION 'imports_migration_plan_is_incomplete' USING ERRCODE = '23514';
    END IF;

    -- A group containing a match always goes through the live record query.
    -- Grouping sets also serve the unfiltered request without double counting.
    INSERT INTO public.imports_migration_review_counts AS c
      (tenant_id, environment, import_id, plan_revision, revision, people, groups, retention_class)
    SELECT NEW.tenant_id, NEW.environment, NEW.id, NEW.plan_revision, NEW.revision,
           tenant_guard.count_writable_import_people(NEW, '{}'::text[]),
           coalesce(pg_catalog.jsonb_object_agg(g.label, g.records), '{}'::jsonb), 'run_staging'
      FROM (
        SELECT coalesce(b.planned, '*') AS label,
               CASE WHEN pg_catalog.bool_or(b.matched) THEN 'null'::jsonb
                    ELSE pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'record_id', NULL, 'multiple', b.multiple, 'reason_code', b.reason_code, 'refused_choice', b.refused_choice,
                      'left_out_fields', NULL,
                      'excluded', b.excluded, 'address_from_service', b.from_service,
                      'rows', b.found, 'last_row', b.last_row)) END AS records
          FROM (
            SELECT r.planned, coalesce(pg_catalog.cardinality(r.fitted_record_ids) > 1, false) AS multiple,
                   r.reason_code, r.refused_choice, r.content ? 'excluded' AS excluded,
                   coalesce((r.content ->> 'address_from_service')::boolean, false) AS from_service,
                   pg_catalog.bool_or(r.record_id IS NOT NULL OR r.left_out_fields IS NOT NULL) AS matched,
                   pg_catalog.count(*) AS found, pg_catalog.max(r.row_number) AS last_row
              FROM public.imports_migration_staged_rows AS r
             WHERE r.tenant_id = NEW.tenant_id AND r.environment = NEW.environment
               AND r.import_id = NEW.id AND r.plan_revision = NEW.plan_revision
             GROUP BY GROUPING SETS ((r.planned), ()), coalesce(pg_catalog.cardinality(r.fitted_record_ids) > 1, false),
                      r.reason_code, r.refused_choice,
                      r.content ? 'excluded', coalesce((r.content ->> 'address_from_service')::boolean, false)
          ) AS b
         GROUP BY b.planned
      ) AS g
    ON CONFLICT (tenant_id, environment, import_id) DO UPDATE
       SET plan_revision = excluded.plan_revision, revision = excluded.revision,
           people = excluded.people, groups = excluded.groups;

    NEW.reviewed_plan_revision := NEW.plan_revision;

    IF NEW.plan_revision IS DISTINCT FROM OLD.plan_revision THEN
      NEW.plan_started_at := CASE WHEN NEW.plan_revision = OLD.checking_revision THEN OLD.checking_started_at
                                  ELSE v_planned_at END;
    END IF;
  END IF;

  IF NEW.plan_revision IS NOT NULL
     OR (NEW.checking_revision = OLD.checking_revision
         AND (NEW.file_id, NEW.mapping_version) IS DISTINCT FROM (OLD.file_id, OLD.mapping_version)) THEN
    NEW.checking_revision := NULL;
    NEW.checking_operation_id := NULL;
    NEW.checking_profile_id := NULL;
    NEW.checking_actor_id := NULL;
    NEW.checking_assignment_id := NULL;
    NEW.checking_started_at := NULL;
    NEW.checking_stopped := NULL;
  END IF;

  -- An early end takes the counts as they are: every outcome was counted when it was recorded.
  IF NEW.status IN ('needs_attention', 'stopped', 'failed')
     AND OLD.status <> NEW.status
     AND NEW.importing_stopped IS NOT NULL
     AND (NEW.written_count, NEW.not_written_count, NEW.filled_in_count, NEW.not_filled_in_count,
          NEW.kept_outcome_count, NEW.kept_saved_count, NEW.moved_to_kept_count, NEW.incomplete_count)
         IS DISTINCT FROM
         (OLD.written_count, OLD.not_written_count, OLD.filled_in_count, OLD.not_filled_in_count,
          OLD.kept_outcome_count, OLD.kept_saved_count, OLD.moved_to_kept_count, OLD.incomplete_count)
  THEN
    RAISE EXCEPTION 'imports_migration_outcomes_are_incomplete' USING ERRCODE = '23514';
  END IF;

  IF NEW.status IN ('done', 'needs_attention')
     AND NEW.importing_stopped IS NULL
     AND OLD.status NOT IN ('done', 'needs_attention')
     AND (NEW.written_count, NEW.not_written_count, NEW.filled_in_count, NEW.not_filled_in_count,
          NEW.kept_outcome_count, NEW.kept_saved_count, NEW.moved_to_kept_count, NEW.incomplete_count) <> (
       SELECT pg_catalog.count(*) FILTER (WHERE o.outcome = 'added'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_added'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'filled_in'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_filled_in'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'kept'),
              pg_catalog.count(*) FILTER (WHERE o.saved_with_kept),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'kept' AND r.planned = 'fill_in'),
              pg_catalog.count(*) FILTER (WHERE o.outcome NOT IN ('not_added', 'not_filled_in')
                                             AND o.reason_code IS NOT NULL)
         FROM public.imports_migration_row_outcomes AS o
         JOIN public.imports_migration_staged_rows AS r
           ON r.tenant_id = o.tenant_id
          AND r.environment = o.environment
          AND r.import_id = o.import_id
          AND r.plan_revision = NEW.plan_revision
          AND r.row_number = o.row_number
        WHERE o.tenant_id = NEW.tenant_id
          AND o.environment = NEW.environment
          AND o.import_id = NEW.id)
  THEN
    RAISE EXCEPTION 'imports_migration_outcomes_are_incomplete' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.hold_import(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_needs_lease boolean, OUT outcome text, OUT import public.imports_migration_imports, OUT lease public.workflow_chunk_leases)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
  v_suspended boolean;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT r.*
    INTO v_request
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant'
      USING ERRCODE = '42501';
  END IF;

  IF (v_request.workflow_name = 'workflows/chunk.requested'
      AND v_request.subject_type = 'import'
      AND v_request.subject_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  IF p_needs_lease IS NOT FALSE THEN
    SELECT l.*
      INTO lease
      FROM public.workflow_chunk_leases AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_request.subject_type
       AND l.subject_id = v_request.subject_id
       AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
       AND l.chunk_key = (v_request.context ->> 'chunk')::integer
       FOR UPDATE OF l;

    IF (lease.dispatch_request_id = p_dispatch_request_id
        AND lease.fencing_token = p_fencing_token
        AND lease.status = 'leased'
        AND lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
      RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
    END IF;

    IF lease.chunk_size IS NULL THEN
      RAISE EXCEPTION 'imports: the chunk has no size' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- A human command locks the organization and the assignment before the import, so this does too.
  SELECT coalesce(i.resumed_by, i.confirmed_by), i.acting_assignment_id
    INTO v_actor_id, v_assignment_id
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = v_request.subject_id::uuid
     AND i.confirmed_at IS NOT NULL;

  v_suspended := private.share_lock_tenant(p_tenant_id) = 'suspended';
  v_proved := NOT v_suspended AND tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.run');

  SELECT i.*
    INTO import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = v_request.subject_id::uuid
     AND i.confirmed_at IS NOT NULL
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  outcome := CASE
    WHEN (import.plan_revision = (v_request.context ->> 'planRevision')::integer
          AND (v_request.context ->> 'chunk')::integer >= coalesce(import.resume_first_chunk, 1)
          AND import.acting_assignment_id IS NOT DISTINCT FROM v_assignment_id
          AND coalesce(import.resumed_by, import.confirmed_by) IS NOT DISTINCT FROM v_actor_id
          AND import.acting_profile_id::text = v_request.context ->> 'actorId'
          AND (import.status <> 'waiting_to_start'
               OR (p_needs_lease IS FALSE AND v_request.status <> 'dead_letter'))) IS TRUE THEN 'held'
    ELSE 'replaced'
  END;

  IF outcome <> 'held' THEN
    RETURN;
  END IF;

  -- The acting person needs every right of this import until its last row. What comes after the end,
  -- such as possible duplicates, needs only the right to run.
  IF v_proved AND import.finished_at IS NULL THEN
    v_proved := (authz.assignment_capabilities(v_assignment_id) @> ARRAY(
      SELECT n.item ->> 'key' FROM pg_catalog.jsonb_array_elements(import.acting_needs) AS n (item))) IS TRUE;
  END IF;

  -- The lease was checked under its physical key. Row readers use its
  -- position within the original plan, including the first partial batch.
  IF p_needs_lease IS NOT FALSE THEN
    lease.chunk_key := lease.chunk_key - coalesce(import.resume_chunk_shift, 0);
  END IF;

  -- Keep the first waiting dispatch alive. The next attempt checks the same
  -- assignment, file, plan age and heavy-job slot before it can start. A filing
  -- waits too, whether the suspension came before its batch or inside it.
  IF v_suspended AND (
       import.status = 'waiting_to_start' OR
       (import.finished_at IS NOT NULL AND
        tenant_guard.import_still_files_duplicates(p_tenant_id, import.id))) THEN
    outcome := 'paused';
    RETURN;
  END IF;

  IF import.finished_at IS NOT NULL AND v_proved IS NOT TRUE AND NOT v_suspended THEN
    PERFORM tenant_guard.ask_import_to_stop(import, 'authority_lost');
  END IF;

  -- After an early end only the open filing may proceed. No row write has a token then.
  IF import.finished_at IS NOT NULL AND (
       v_proved IS NOT TRUE OR import.filing_given_up OR
       (import.importing_stopped IS NOT NULL AND (
          v_request.lease_expires_at IS NULL OR v_request.status = 'dead_letter'
          OR NOT tenant_guard.import_still_files_duplicates(p_tenant_id, import.id)))) THEN
    outcome := 'ended';
    RETURN;
  END IF;

  IF v_proved IS NOT TRUE THEN
    outcome := 'authority_lost';

    -- No caller writes another row. The reason stored for staff
    -- distinguishes a suspension from a revoked assignment.
    PERFORM tenant_guard.ask_import_to_stop(import,
      CASE WHEN v_suspended THEN 'organization_suspended' ELSE outcome END);

    SELECT i.*
      INTO import
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.environment = private.imports_environment()
       AND i.id = v_request.subject_id::uuid;

    -- The stop itself may leave a possible duplicate on a row already saved.
    -- Keep this dispatch open to file it when the ministry returns.
    IF v_suspended AND import.finished_at IS NOT NULL
       AND tenant_guard.import_still_files_duplicates(p_tenant_id, import.id) THEN
      outcome := 'paused';
    END IF;
  END IF;
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.set_data_import_column_mode(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer, p_plan_revision integer, p_column integer, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_on boolean;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_columns jsonb;
  v_chosen jsonb;
  v_choice jsonb;
  v_modes jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF (p_mode IN ('fill_empty', 'replace', 'ignore')) IS NOT TRUE THEN
    RAISE EXCEPTION 'column_mode_is_not_known' USING ERRCODE = '22023';
  END IF;

  -- Before the import is read, so the answer tells nothing about an ID of somebody else.
  IF p_mode = 'replace'
     AND ('imports.replace_values' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replace_not_held');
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

  SELECT s.is_on
    INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.target = v_import.kind
   ORDER BY s.revision DESC
   LIMIT 1;

  IF v_on IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  v_choice := pg_catalog.jsonb_build_object(
    'planRevision', p_plan_revision, 'column', p_column, 'mode', p_mode);

  SELECT s.*
    INTO v_step
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND THEN
    IF (v_step.import_id, v_step.actor_id, v_step.step, v_step.revision - 1)
       IS DISTINCT FROM (v_import.id, v_ctx.actor_id, 'columns_confirmed'::text, p_expected_revision)
       OR v_step.column_mode_choice IS DISTINCT FROM v_choice THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing',
      'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  SELECT m.columns
    INTO v_columns
    FROM public.imports_migration_mapping_versions AS m
   WHERE m.tenant_id = v_import.tenant_id
     AND m.environment = v_import.environment
     AND m.import_id = v_import.id
     AND m.version = v_import.mapping_version
     AND m.confirmed;

  SELECT c.item
    INTO v_chosen
    FROM pg_catalog.jsonb_array_elements(v_columns) AS c (item)
   WHERE (c.item ->> 'column')::integer = p_column
     AND c.item ->> 'field' IS NOT NULL;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL OR v_import.status = 'discarded'
     OR v_import.checking_revision IS NOT NULL
     OR v_import.plan_revision IS NULL
     OR v_import.plan_revision IS DISTINCT FROM p_plan_revision
     OR v_chosen IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF p_mode <> 'fill_empty' AND v_chosen ->> 'restrictionField' IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE p_mode WHEN 'ignore' THEN 'column_always_used' ELSE 'column_cannot_replace' END);
  END IF;

  SELECT coalesce(pg_catalog.jsonb_agg(o.item ORDER BY (o.item ->> 'column')::integer), '[]'::jsonb)
    INTO v_modes
    FROM pg_catalog.jsonb_array_elements(coalesce(v_import.column_modes, '[]'::jsonb)) AS o (item)
   WHERE EXISTS (
     SELECT FROM pg_catalog.jsonb_array_elements(v_columns) AS c (item)
      WHERE c.item -> 'column' = o.item -> 'column'
        AND c.item -> 'field' = o.item -> 'field');

  IF coalesce((
       SELECT k.item ->> 'mode' FROM pg_catalog.jsonb_array_elements(v_modes) AS k (item)
        WHERE (k.item ->> 'column')::integer = p_column), 'fill_empty') = p_mode THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing',
      'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  -- Replace holds only while its column is the one that writes the field, so every changed choice
  -- ends it on another column of the same field.
  SELECT coalesce(pg_catalog.jsonb_agg(o.item ORDER BY (o.item ->> 'column')::integer), '[]'::jsonb)
    INTO v_modes
    FROM (
      SELECT k.item FROM pg_catalog.jsonb_array_elements(v_modes) AS k (item)
       WHERE (k.item ->> 'column')::integer <> p_column
         AND NOT (k.item ->> 'mode' = 'replace' AND k.item -> 'field' = v_chosen -> 'field')
      UNION ALL
      SELECT pg_catalog.jsonb_build_object('column', p_column, 'field', v_chosen -> 'field', 'mode', p_mode)
       WHERE p_mode <> 'fill_empty') AS o (item);

  UPDATE public.imports_migration_imports AS i
     SET column_modes = NULLIF(v_modes, '[]'::jsonb),
         edited_plan_revision = i.plan_revision,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class, column_mode_choice
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    'columns_confirmed', v_ctx.actor_id, 'run_evidence', v_choice
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.count_data_import_people(p_tenant_id uuid, p_import_id uuid, p_left_out_fields jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.require_import_reader(v_ctx);

  IF pg_catalog.jsonb_typeof(p_left_out_fields) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the fields to leave out are not a list' USING ERRCODE = '22023';
  END IF;

  IF p_left_out_fields <> '[]'::jsonb
     AND (authz.assignment_capabilities(v_ctx.assignment_id) && ARRAY['imports.prepare', 'imports.run']) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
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

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'people', tenant_guard.count_writable_import_people(v_import, ARRAY(
      SELECT f.field_key FROM pg_catalog.jsonb_array_elements_text(p_left_out_fields) AS f (field_key)))
      -- After Confirm the number of the whole file would tell how many values the people hold whom
      -- the confirmer couldn't see.
      - CASE WHEN v_import.confirmed_at IS NULL
                  AND (authz.assignment_capabilities(v_ctx.assignment_id)
                       && ARRAY['imports.prepare', 'imports.run']) IS TRUE
             THEN '{}'::text[] ELSE ARRAY['replaces'] END);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import(p_tenant_id uuid, p_import_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_rights text[];
  v_import public.imports_migration_imports%ROWTYPE;
  v_runs_check boolean;
  v_needs jsonb;
  v_people jsonb;
  v_ready boolean;
  v_replaces boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.require_import_reader(v_ctx);

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_rights := authz.assignment_capabilities(v_ctx.assignment_id);
  -- Confirm compares the checked file and columns. Only a finished check needs that.
  v_runs_check := 'imports.run' = ANY(v_rights)
    AND v_import.plan_revision IS NOT NULL AND v_import.confirmed_at IS NULL;

  IF v_rights && ARRAY['imports.prepare', 'imports.run'] THEN
    v_needs := CASE WHEN v_import.confirmed_at IS NOT NULL THEN v_import.acting_needs ELSE (
      SELECT tenant_guard.import_plan_needs(p.content::jsonb)
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.plan_revision) END;
  END IF;

  v_ready := v_import.confirmed_at IS NULL AND v_import.plan_revision IS NOT NULL
    AND v_import.needs_fixing_count + coalesce(v_import.needs_decision_count, 0) = 0;
  -- The number of replaced values also shows while rows still wait for a decision.
  v_replaces := (v_import.confirmed_at IS NULL
                 AND v_needs @> '[{"key": "imports.replace_values"}]'::jsonb) IS TRUE;

  IF v_ready OR v_replaces THEN
    v_people := tenant_guard.count_import_people(v_import);
  END IF;

  -- The numbers of the last check go to the same people, for as long as those of this one.
  IF NOT v_replaces THEN
    v_import.replaced_counts := v_import.replaced_counts - 'replaces';
  END IF;

  RETURN tenant_guard.import_results(v_import) || tenant_guard.import_last_rename(v_import)
    || pg_catalog.jsonb_build_object(
      -- A draft that has to be kept shows no discard date.
      'discard_at', CASE WHEN v_import.discarded_at IS NULL
                          AND NOT tenant_guard.artifact_is_held(v_import.tenant_id, 'imports', v_import.id)
                         THEN tenant_guard.draft_discard_due(v_import) END,
      'discarded_at', v_import.discarded_at,
      'expired', v_import.discarded_at IS NOT NULL AND EXISTS (
        SELECT FROM public.imports_migration_import_steps AS ending
         WHERE ending.tenant_id = v_import.tenant_id AND ending.environment = v_import.environment
           AND ending.import_id = v_import.id AND ending.revision = v_import.revision AND ending.step = 'draft_expired'))
    || CASE WHEN 'imports.run' = ANY(v_rights)
                 AND v_import.status = 'needs_attention' AND v_import.importing_stopped IS NOT NULL
                 AND v_import.new_count + coalesce(v_import.update_count, 0) >
                     v_import.written_count + v_import.not_written_count + v_import.filled_in_count
                     + v_import.not_filled_in_count + v_import.kept_outcome_count
       THEN pg_catalog.jsonb_build_object('resume_fields', (
         SELECT coalesce(pg_catalog.jsonb_agg(keys.field ORDER BY keys.first_place), '[]'::jsonb)
           FROM (
             SELECT c.item ->> 'field' AS field, pg_catalog.min(c.place) AS first_place
               FROM pg_catalog.jsonb_array_elements(v_import.mapped_fields) WITH ORDINALITY AS c(item, place)
              WHERE c.item ->> 'field' IS NOT NULL
              GROUP BY c.item ->> 'field') AS keys),
         -- The fields whose values this import replaces, with the kind that Review saw.
         'resume_replaces', (
         SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                  'key', used.item -> 'key', 'kind', used.item -> 'kind') ORDER BY used.place), '[]'::jsonb)
           FROM public.imports_migration_plan_revisions AS p
          CROSS JOIN LATERAL (SELECT p.content::jsonb -> 'use' AS use) AS c
          CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(c.use -> 'fields')
                       WITH ORDINALITY AS used (item, place)
          WHERE p.tenant_id = v_import.tenant_id
            AND p.environment = v_import.environment
            AND p.import_id = v_import.id
            AND p.revision = v_import.plan_revision
            AND c.use -> 'replace' ? (used.item ->> 'key')))
       ELSE '{}'::jsonb END
    || CASE WHEN v_rights && ARRAY['imports.prepare', 'imports.run'] THEN pg_catalog.jsonb_build_object(
         'needs', v_needs, 'replaces', CASE WHEN v_replaces THEN v_people -> 'replaces' END)
       ELSE '{}'::jsonb END
    || pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'started_by_name', tenant_guard.import_person_name(v_import.tenant_id, v_import.created_by),
    'shown_status', tenant_guard.shown_import_status(v_import),
    'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id)
      || CASE WHEN v_runs_check THEN pg_catalog.jsonb_build_object(
           'file_id', v_import.file_id, 'file_type', v_import.file_type,
           'mapping_version', v_import.mapping_version)
         ELSE '{}'::jsonb END,
    'time_zone', private.imports_ministry_time_zone(v_import.tenant_id),
    'history', CASE WHEN v_rights && ARRAY['imports.prepare', 'imports.run']
                    THEN tenant_guard.import_history(v_import, v_ctx.actor_id) ELSE '[]'::jsonb END,
    'stopped_for', CASE WHEN v_import.importing_stopped = 'authority_lost'
                        THEN tenant_guard.import_person_name(v_import.tenant_id, coalesce(v_import.resumed_by, v_import.confirmed_by)) END,
    'people', CASE WHEN v_ready THEN v_people - 'replaces' END,
    'waits_for', CASE WHEN v_import.status = 'waiting_to_start' THEN coalesce(
      (SELECT pg_catalog.jsonb_build_object(
                'job', CASE WHEN j.import_id IS NULL THEN 'first_importer' ELSE 'import' END,
                'kind', j.kind, 'started_at', j.started_at, 'started_by', j.started_by_name)
         FROM tenant_guard.running_heavy_job(v_import.tenant_id) AS j
        ORDER BY j.import_id NULLS LAST
        LIMIT 1),
      (SELECT pg_catalog.jsonb_build_object(
                'job', 'older_import', 'kind', NULL, 'started_at', NULL, 'started_by', NULL)
         FROM public.imports_migration_imports AS i
        WHERE i.tenant_id = v_import.tenant_id
          AND i.environment = v_import.environment
          AND i.status = 'waiting_to_start'
          AND (i.confirmed_at, i.id) < (v_import.confirmed_at, v_import.id)
        LIMIT 1)) END,
    'reading_changed', v_rights && ARRAY['imports.prepare', 'imports.run']
                       AND tenant_guard.import_reading_changed(v_import),
    'check_opened', EXISTS (
      SELECT FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'mapping', (
      SELECT pg_catalog.jsonb_build_object(
               'confirmed', m.confirmed,
               'columns', (SELECT coalesce(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object('field', c.value -> 'field')
                 || CASE WHEN m.confirmed AND c.value ->> 'field' IS NOT NULL THEN coalesce((
                      SELECT pg_catalog.jsonb_build_object('mode', k.item -> 'mode')
                        FROM pg_catalog.jsonb_array_elements(v_import.column_modes) AS k (item)
                       WHERE k.item -> 'column' = c.value -> 'column'
                         AND k.item -> 'field' = c.value -> 'field'), '{}'::jsonb)
                      ELSE '{}'::jsonb END
                 || CASE WHEN m.confirmed AND c.value ->> 'field' IS NOT NULL
                              AND c.value #>> '{rules,override,at}' IS NOT NULL
                      THEN pg_catalog.jsonb_build_object('override', pg_catalog.jsonb_build_object(
                        'column', c.value -> 'column',
                        'at', c.value #> '{rules,override,at}',
                        'yours', (c.value #>> '{rules,override,by}') IS NOT DISTINCT FROM private.caller_profile_id()::text))
                      ELSE '{}'::jsonb END
                 ORDER BY c.ordinality), '[]'::jsonb)
                 FROM pg_catalog.jsonb_array_elements(m.columns) WITH ORDINALITY AS c))
        FROM public.imports_migration_mapping_versions AS m
       WHERE ('imports.prepare' = ANY(v_rights) OR v_runs_check)
         AND m.tenant_id = v_import.tenant_id
         AND m.environment = v_import.environment
         AND m.import_id = v_import.id
         AND m.version = v_import.mapping_version),
    'left_out_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'field_key', l.field_key, 'reason_code', l.reason_code, 'first_row', l.first_row,
                 -- The next resume ended the run that had lost this field.
                 'last_row', CASE WHEN l.reason_code = 'right_ended' THEN (
                   SELECT s.last_row
                     FROM public.imports_migration_import_steps AS s
                    WHERE s.tenant_id = l.tenant_id
                      AND s.environment = l.environment
                      AND s.import_id = l.import_id
                      AND s.step = 'import_resumed'
                      AND s.revision > l.run_revision
                    ORDER BY s.revision
                    LIMIT 1) END)
               ORDER BY l.recorded_at, l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE ('imports.prepare' = ANY(v_rights)
              -- Whoever confirmed agreed to leave these fields out.
              OR ('imports.run' = ANY(v_rights) AND v_import.confirmed_by = v_ctx.actor_id
                  AND l.reason_code = 'confirmer_cannot_edit'))
         AND l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.confirm_data_import(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_expected_revision integer, p_may_wait boolean, p_left_out_fields jsonb, p_omitted_rows jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_on boolean;
  v_import public.imports_migration_imports%ROWTYPE;
  v_plan public.imports_migration_plan_revisions%ROWTYPE;
  v_content jsonb;
  v_person_id uuid;
  v_key text;
  v_request_id uuid;
  v_waits boolean;
  v_left_out text[];
  v_writable jsonb;
  v_omitted integer;
  v_now timestamptz;
  v_replay boolean;
  v_withheld jsonb;
  v_needs jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.run');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.run');

  -- The API reads these keys. Without Prepare they have no value.
  v_withheld := '{"file_id": null, "file_name": null, "file_type": null, "file_bytes": null,
    "mapping_version": null, "checking_profile_id": null, "acting_profile_id": null}';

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

  v_key := 'workflow-chunk/import/' || v_import.id::text || '/' || v_import.plan_revision::text || '/1';

  SELECT s.import_id = v_import.id AND s.step = 'import_confirmed'
    INTO v_replay
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND AND NOT v_replay THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  IF v_import.confirmed_at IS NOT NULL THEN
    IF v_import.plan_revision IS DISTINCT FROM p_plan_revision
       OR (v_replay IS NOT TRUE AND NOT EXISTS (
         SELECT FROM public.imports_migration_import_steps AS s
          WHERE s.tenant_id = v_ctx.tenant_id
            AND s.environment = v_environment
            AND s.import_id = v_import.id
            AND s.step = 'import_confirmed'
            AND s.revision - 1 = p_expected_revision
            AND CASE WHEN pg_catalog.jsonb_typeof(p_left_out_fields) = 'array' THEN (
              SELECT pg_catalog.count(*) = pg_catalog.jsonb_array_length(p_left_out_fields)
                 AND coalesce(pg_catalog.bool_and(p_left_out_fields ? f.field_key), true)
                FROM public.imports_migration_left_out_fields AS f
               WHERE f.tenant_id = s.tenant_id
                 AND f.environment = s.environment
                 AND f.import_id = s.import_id
                 AND f.reason_code = 'confirmer_cannot_edit')
              ELSE false END
            AND CASE WHEN pg_catalog.jsonb_typeof(p_omitted_rows) = 'array' THEN (
              SELECT pg_catalog.count(*) = pg_catalog.jsonb_array_length(p_omitted_rows)
                 AND coalesce(pg_catalog.bool_and(p_omitted_rows @> pg_catalog.to_jsonb(r.row_number)), true)
                FROM public.imports_migration_staged_rows AS r
               WHERE r.tenant_id = s.tenant_id
                 AND r.environment = s.environment
                 AND r.import_id = s.import_id
                 AND r.plan_revision = p_plan_revision
                 AND r.omitted_at_confirmation)
              ELSE false END
       )) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;

    SELECT r.id
      INTO v_request_id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.idempotency_key = v_key
       AND r.status = 'pending'
       AND (v_import.status <> 'waiting_to_start' OR NOT EXISTS (
         SELECT FROM tenant_guard.running_heavy_job(v_import.tenant_id) AS j
          WHERE j.import_id IS NULL));

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing',
      'import', v_withheld || tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id)
        -- The API sends the new request in this person's name.
        || CASE WHEN v_request_id IS NULL THEN '{}'::jsonb
                ELSE pg_catalog.jsonb_build_object('acting_profile_id', v_import.acting_profile_id) END,
      'request_id', v_request_id);
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || v_ctx.tenant_id::text, 0));
  v_now := pg_catalog.clock_timestamp();

  SELECT s.is_on
    INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.target = v_import.kind
   ORDER BY s.revision DESC
   LIMIT 1;

  IF v_on IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  IF v_import.plan_revision IS NULL
     OR v_import.plan_revision IS DISTINCT FROM p_plan_revision
     OR v_import.revision IS DISTINCT FROM p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  -- The rows were checked with another row of names or separator than the one that is picked now.
  IF tenant_guard.import_reading_changed(v_import) THEN
    RETURN '{"outcome": "check_out_of_date", "reading_changed": true}'::jsonb;
  END IF;

  IF (v_import.plan_started_at >= v_now - interval '24 hours') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'check_out_of_date');
  END IF;

  IF v_import.needs_fixing_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'needs_fixing');
  END IF;

  IF v_import.needs_decision_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'needs_decision');
  END IF;

  IF v_import.new_count + coalesce(v_import.update_count, 0) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_to_add');
  END IF;

  v_waits := EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.environment = v_environment
       AND i.status = 'waiting_to_start')
    OR EXISTS (SELECT FROM tenant_guard.running_heavy_job(v_ctx.tenant_id))
    OR tenant_guard.import_still_files_duplicates(v_ctx.tenant_id);

  IF v_waits AND p_may_wait IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'other_import_running');
  END IF;

  v_person_id := private.caller_profile_id();

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
  END IF;

  SELECT p.*
    INTO STRICT v_plan
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id
     AND p.revision = v_import.plan_revision;

  v_content := v_plan.content::jsonb;
  v_needs := tenant_guard.import_plan_needs(v_content);

  IF (authz.assignment_capabilities(v_ctx.assignment_id) @> ARRAY(
        SELECT n.item ->> 'key' FROM pg_catalog.jsonb_array_elements(v_needs) AS n (item))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replace_not_held');
  END IF;

  IF pg_catalog.jsonb_typeof(p_left_out_fields) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the fields to leave out are not a list' USING ERRCODE = '22023';
  END IF;

  v_left_out := ARRAY(SELECT DISTINCT f.field_key
                        FROM pg_catalog.jsonb_array_elements_text(p_left_out_fields) AS f (field_key));

  IF pg_catalog.cardinality(v_left_out) <> pg_catalog.jsonb_array_length(p_left_out_fields)
     OR (v_left_out <@ ARRAY(
           SELECT c.item ->> 'field'
             FROM pg_catalog.jsonb_array_elements(v_content #> '{mapping,columns}') AS c (item)
            WHERE c.item ->> 'field' IS NOT NULL)) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a field to leave out is not in the plan' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.cardinality(v_left_out) > 0
     OR (v_import.source_namespace_id IS NOT NULL AND v_import.update_count > 0) THEN
    v_writable := tenant_guard.count_writable_import_people(v_import, v_left_out);
    IF v_writable ? 'source_conflict' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'needs_fixing');
    END IF;
    IF v_writable @> '{"new": 0, "updates": 0}'::jsonb THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_editable');
    END IF;
  END IF;

  IF pg_catalog.jsonb_typeof(p_omitted_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the rows to omit are not a list' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_array_length(p_omitted_rows) > 0 THEN
    IF pg_catalog.jsonb_array_length(p_omitted_rows) >= v_import.new_count + coalesce(v_import.update_count, 0)
       OR EXISTS (
         SELECT FROM pg_catalog.jsonb_array_elements(p_omitted_rows) AS f (line)
          WHERE CASE WHEN pg_catalog.jsonb_typeof(f.line) = 'number'
                     THEN f.line::text !~ '^[1-9][0-9]{0,9}$' OR f.line::numeric > 2147483647
                     ELSE true END) THEN
      RAISE EXCEPTION 'imports: invalid omitted rows' USING ERRCODE = '22023';
    END IF;

    UPDATE public.imports_migration_staged_rows AS s
       SET omitted_at_confirmation = true
      FROM pg_catalog.jsonb_array_elements_text(p_omitted_rows) AS f (line)
     WHERE s.tenant_id = v_import.tenant_id
       AND s.environment = v_import.environment
       AND s.import_id = v_import.id
       AND s.plan_revision = v_import.plan_revision
       AND s.row_number = f.line::integer
       AND (s.planned = 'fill_in' OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb)
            OR (s.planned = 'new' AND s.decision = 'add_as_new'));

    GET DIAGNOSTICS v_omitted = ROW_COUNT;
    IF v_omitted <> pg_catalog.jsonb_array_length(p_omitted_rows) THEN
      RAISE EXCEPTION 'imports: invalid omitted rows' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET status = CASE WHEN v_waits THEN 'waiting_to_start' ELSE 'importing' END,
         started_at = CASE WHEN v_waits THEN NULL ELSE v_now END,
         confirmed_by = v_ctx.actor_id,
         confirmed_at = v_now,
         acting_profile_id = v_person_id,
         acting_assignment_id = v_ctx.assignment_id,
         acting_needs = v_needs,
         file_sha256 = v_content ->> 'sourceDigest',
         plan_sha256 = v_plan.content_sha256,
         schema_version = v_plan.schema_version,
         profile_id = v_plan.profile_id,
         profile_version = v_plan.profile_version,
         mapped_fields = (
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object('column', c.item -> 'column', 'field',
                      -- Email and source ID may still find people when the checked plan ignores them for writing.
                      CASE WHEN v_content -> 'columnModes' @> pg_catalog.jsonb_build_array(
                             pg_catalog.jsonb_build_object('column', c.item -> 'column', 'mode', 'ignore'))
                           THEN NULL ELSE c.item -> 'field' END)
                    ORDER BY c.place)
             FROM pg_catalog.jsonb_array_elements(v_content #> '{mapping,columns}')
                    WITH ORDINALITY AS c (item, place)),
         retention_class = 'run_evidence',
         revision = i.revision + 1,
         updated_at = v_now
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    'import_confirmed', v_ctx.actor_id, 'run_evidence'
  );

  INSERT INTO public.imports_migration_left_out_fields (
    tenant_id, environment, import_id, field_key, reason_code, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, f.field_key, 'confirmer_cannot_edit', 'run_evidence'
    FROM pg_catalog.unnest(v_left_out) AS f (field_key);

  -- An import that waits gets its request when its turn comes. Nothing may be running
  -- while an older one waits, so this asks for that one again.
  IF v_waits THEN
    v_request_id := tenant_guard.request_next_import(v_import.tenant_id);
    -- Confirm can send only its own request. An older waiter has a different subject.
    -- While the first importer runs, leave the first send to the recovery scan.
    IF v_request_id IS NOT NULL AND NOT EXISTS (
      SELECT FROM public.workflow_dispatch_requests AS r
       WHERE r.tenant_id = v_import.tenant_id AND r.id = v_request_id
         AND r.subject_id = v_import.id::text
         AND NOT EXISTS (
           SELECT FROM tenant_guard.running_heavy_job(v_import.tenant_id) AS j
            WHERE j.import_id IS NULL)
    ) THEN
      v_request_id := NULL;
    END IF;
  ELSE
    INSERT INTO public.workflow_dispatch_requests (
      tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
    )
    VALUES (
      v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', v_import.id::text, v_key,
      pg_catalog.jsonb_build_object(
        'planRevision', v_import.plan_revision, 'chunk', 1, 'actorId', v_person_id)
    )
    RETURNING id INTO v_request_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'import', v_withheld || tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id)
      -- The API sends the new request in this person's name.
      || CASE WHEN v_request_id IS NULL THEN '{}'::jsonb
              ELSE pg_catalog.jsonb_build_object('acting_profile_id', v_import.acting_profile_id) END,
    'request_id', v_request_id);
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
  IF (authz.assignment_capabilities(v_ctx.assignment_id) @> ARRAY(
        SELECT n.item ->> 'key' FROM pg_catalog.jsonb_array_elements(v_import.acting_needs) AS n (item))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replace_not_held');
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

  IF EXISTS (SELECT FROM tenant_guard.running_heavy_job(v_ctx.tenant_id))
     OR EXISTS (SELECT FROM public.imports_migration_imports AS i
                 WHERE i.tenant_id = v_ctx.tenant_id AND i.environment = v_import.environment
                   AND i.status = 'waiting_to_start')
     -- This import may go on while it files its own possible duplicates. Its first batch files the rest.
     OR EXISTS (SELECT FROM public.workflow_dispatch_requests AS r
                 WHERE r.tenant_id = v_ctx.tenant_id AND r.workflow_name = 'workflows/chunk.requested'
                   AND r.subject_type = 'import' AND r.subject_id <> v_import.id::text
                   AND r.status <> 'dead_letter' AND r.lease_expires_at IS NOT NULL
                   AND CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid')
                            THEN tenant_guard.import_still_files_duplicates(v_ctx.tenant_id, r.subject_id::uuid)
                            ELSE false END) THEN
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

CREATE OR REPLACE FUNCTION tenant_guard.read_import_job(p_tenant_id uuid, p_dispatch_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, NULL, false);

  IF v_held.outcome = 'paused' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'paused', 'tenant_id', p_tenant_id);
  END IF;

  IF v_held.outcome NOT IN ('held', 'authority_lost', 'ended') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_held.outcome = 'held' OR v_import.status = 'stopping' THEN 'found'
                    WHEN v_held.outcome = 'authority_lost' AND v_import.importing_stopped = 'organization_suspended'
                    THEN 'organization_suspended'
                    ELSE v_held.outcome END,
    'is_stopping', v_import.status = 'stopping',
    'tenant_id', v_import.tenant_id,
    'import_id', v_import.id,
    'kind', v_import.kind,
    'plan_revision', v_import.plan_revision,
    'acting_profile_id', v_import.acting_profile_id,
    -- After the end only possible duplicates are left to file.
    'acting_needs', CASE WHEN v_import.finished_at IS NULL THEN v_import.acting_needs
                         ELSE tenant_guard.import_plan_needs('{}') END,
    'profile_id', v_import.profile_id,
    'profile_version', v_import.profile_version,
    'waiting', CASE WHEN v_import.status = 'waiting_to_start' THEN (
      SELECT pg_catalog.jsonb_build_object(
               'upload', tenant_guard.describe_import_upload(v_import.tenant_id, v_import.file_id) || (
                 SELECT pg_catalog.jsonb_build_object('file_sha256', u.file_sha256, 'column_ends', u.column_ends)
                   FROM public.imports_migration_uploads AS u
                  WHERE u.tenant_id = v_import.tenant_id AND u.environment = v_import.environment
                    AND u.import_id = v_import.id AND u.id = v_import.file_id),
               'mapping_version', v_import.mapping_version, 'content', p.content,
               'is_out_of_date',
               (v_import.plan_started_at >= pg_catalog.clock_timestamp() - interval '24 hours') IS NOT TRUE)
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.plan_revision) END);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_chunk(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_is_stopping boolean;
  v_replay boolean;
  v_content jsonb;
  v_run integer;
  v_left_out text[];
  v_restrictions jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_is_stopping := v_import.status = 'stopping';

  IF v_held.outcome <> 'held' AND (v_held.outcome = 'authority_lost' AND v_is_stopping) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  -- From here on nobody can say that nothing of these rows was written, so this is stored
  -- before the rows are given out. While the import is stopping no more rows are given out.
  v_replay := v_import.handed_out_to >= v_from + v_lease.chunk_size;
  IF v_is_stopping AND v_import.writing_token IS NOT NULL THEN
    UPDATE public.imports_migration_imports AS i
       SET writing_token = NULL
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id;
  ELSIF v_import.status = 'importing' AND v_from < v_import.row_count
     AND v_import.handed_out_to <= v_from + v_lease.chunk_size THEN
    UPDATE public.imports_migration_imports AS i
       SET handed_out_to = v_from + v_lease.chunk_size,
           writing_token = p_fencing_token,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;
  END IF;

  SELECT p.content::jsonb
    INTO v_content
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id
     AND p.revision = v_import.plan_revision;

  -- Only a finished import can have lost its plan to the sweep. It has no row left to give out.
  IF NOT FOUND AND v_import.finished_at IS NULL THEN
    RAISE EXCEPTION 'imports: the plan is missing' USING ERRCODE = 'P0002';
  END IF;

  v_run := tenant_guard.import_run_revision(v_import);
  v_left_out := ARRAY(
    SELECT l.field_key
      FROM public.imports_migration_left_out_fields AS l
     WHERE l.tenant_id = v_import.tenant_id
       AND l.environment = v_import.environment
       AND l.import_id = v_import.id
       AND (l.reason_code = 'confirmer_cannot_edit' OR l.run_revision = v_run)
     ORDER BY l.recorded_at, l.field_key);

  v_restrictions := tenant_guard.import_fields_of_kinds(v_content, ARRAY['restriction']);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'row_count', v_import.row_count,
    'row_offset', v_from,
    'resuming', v_import.resume_first_chunk IS NOT NULL,
    'is_stopping', v_is_stopping,
    'is_filing', v_import.finished_at IS NOT NULL,
    'is_replay', v_replay,
    'plan_revision', v_import.plan_revision,
    'confirmed_on', (v_import.confirmed_at AT TIME ZONE 'UTC')::date,
    'use', v_content -> 'use',
    'left_out_fields', pg_catalog.to_jsonb(v_left_out),
    'lost_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(l.field_key ORDER BY l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id
         AND l.reason_code = 'right_ended'
         AND l.run_revision = v_run),
    -- Only the first batch after a resume can hold a person whom an earlier run had already
    -- written without one of these fields, and whose answer it had lost.
    'lost_before', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'field', l.field_key, 'first_row', l.first_row) ORDER BY l.run_revision, l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE v_lease.chunk_key + v_import.resume_chunk_shift = v_import.resume_first_chunk
         AND l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id
         AND l.reason_code = 'right_ended'
         AND l.run_revision < v_run),
    'required_fields', v_content -> 'requiredFields',
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               CASE WHEN s.omitted_at_confirmation THEN pg_catalog.jsonb_build_object(
                      'ordinal', s.row_number, 'planned', s.planned, 'omitted', true)
                    ELSE pg_catalog.jsonb_build_object(
                 'ordinal', s.row_number,
                 'planned', s.planned,
                 'has_source_id', s.file_source_id IS NOT NULL,
                 'effects', (
                   SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                            'field', e.item -> 'field', 'value', e.item -> 'value',
                            'date', e.item -> 'date', 'country', e.item -> 'country')) ORDER BY e.place), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') WITH ORDINALITY AS e (item, place)
                    WHERE NOT (e.item ->> 'field' = ANY (v_left_out))),
                 'withheld', (
                   SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT e.item ->> 'field'), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
                    WHERE e.item ->> 'field' = ANY (v_left_out)),
                 'withheld_restrictions', (
                   SELECT coalesce(pg_catalog.jsonb_agg(w.field_key), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements_text(
                            tenant_guard.import_row_restrictions(s.content, v_restrictions)) AS w (field_key)
                    WHERE w.field_key = ANY (v_left_out)),
                 'household_rows', CASE WHEN s.household_key IS NULL THEN 0 ELSE (
                                     SELECT pg_catalog.count(DISTINCT coalesce(
                                              CASE WHEN h.planned <> 'new' THEN h.record_id::text END, h.row_number::text))
                                       FROM public.imports_migration_staged_rows AS h
                                      WHERE h.tenant_id = s.tenant_id
                                        AND h.environment = s.environment
                                        AND h.import_id = s.import_id
                                        AND h.plan_revision = s.plan_revision
                                        AND h.household_key = s.household_key
                                        AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')) END)
               || CASE WHEN s.planned = 'new' THEN '{}'::jsonb
                       ELSE pg_catalog.jsonb_build_object(
                              'record_id', s.record_id,
                              'record_revision', s.record_revision,
                              'fitted_record_ids', s.fitted_record_ids,
                              'changes', (
                                SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                                         'field', c.item -> 'field', 'kept', c.item -> 'kept',
                                         'alreadyRestricted', c.item -> 'alreadyRestricted',
                                         'replaces', c.item -> 'replaces',
                                         'result', c.item -> 'result')) ORDER BY c.place), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) WITH ORDINALITY AS c (item, place)
                                 WHERE NOT (c.item ->> 'field' = ANY (v_left_out))),
                              'withheld_changes', (
                                SELECT coalesce(pg_catalog.jsonb_agg(c.item -> 'field'), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) AS c (item)
                                 WHERE c.item -> 'kept' = 'false'::jsonb
                                   AND c.item ->> 'field' = ANY (v_left_out)),
                              'withheld_replacements', (
                                SELECT coalesce(pg_catalog.jsonb_agg(c.item -> 'field'), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) AS c (item)
                                 WHERE c.item -> 'kept' = 'false'::jsonb
                                   AND c.item -> 'replaces' = 'true'::jsonb
                                   AND c.item ->> 'field' = ANY (v_left_out))) END END
               ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE v_import.finished_at IS NULL
         AND s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.position > v_from
         AND s.position <= LEAST(v_from + v_lease.chunk_size, v_import.handed_out_to)
         AND (s.planned IN ('new', 'fill_in')
              OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
         AND NOT EXISTS (
           SELECT FROM public.imports_migration_row_outcomes AS o
            WHERE o.tenant_id = s.tenant_id
              AND o.environment = s.environment
              AND o.import_id = s.import_id
              AND o.row_number = s.row_number)));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.record_data_import_columns(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer, p_header_row integer, p_separator text, p_text_encoding text, p_columns jsonb, p_confirmed boolean, p_source_namespace_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_on boolean;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_version integer;
  v_source_namespace_id uuid;
  v_earlier jsonb;
  v_columns jsonb;
  v_person_id uuid;
  v_now timestamptz;
  v_sheet integer;
  v_sheet_name text;
  v_reviewed_sheet_name text;
  v_sets_aside boolean;
  v_name text;
  v_file_choice jsonb;
  v_review_first boolean;
  v_choice_keys text[];
  v_new_source text;
  v_offer jsonb;
  v_mapping_only boolean;
  v_remember_source_id uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();
  v_columns := p_columns;
  v_offer := p_columns -> 'remembered';
  v_mapping_only := p_confirmed IS TRUE AND (p_columns @> '{"mappingOnly":true}') IS TRUE;
  v_name := CASE
    WHEN p_columns @> '{"fileChoice": true}' THEN 'file_choice_saved'
    WHEN p_confirmed THEN 'columns_confirmed'
    WHEN p_columns @> '{"choices": true}' THEN 'columns_saved'
    ELSE 'header_confirmed'
  END;
  -- What Confirm of a header row does not decide.
  v_choice_keys := ARRAY['field', 'chosen', 'reason', 'rules', 'fromAddressService', 'examples', 'found'];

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

  SELECT s.is_on
    INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.target = v_import.kind
   ORDER BY s.revision DESC
   LIMIT 1;

  IF v_on IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  SELECT s.*
    INTO v_step
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_step.import_id <> v_import.id OR v_step.step <> v_name
       OR v_step.column_mode_choice IS NOT NULL
       OR (v_name IN ('columns_confirmed', 'columns_saved') AND (
         (v_step.actor_id, v_step.revision - 1) IS DISTINCT FROM (v_ctx.actor_id, p_expected_revision)
         OR NOT EXISTS (
           SELECT FROM public.imports_migration_mapping_versions AS m
            WHERE m.tenant_id = v_import.tenant_id AND m.environment = v_import.environment
              AND m.import_id = v_import.id AND m.version = v_step.column_mapping_version
              AND (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(c.item -> 'column', c.item -> 'field') ORDER BY c.place)
                     FROM pg_catalog.jsonb_array_elements(m.columns) WITH ORDINALITY AS c (item, place))
                IS NOT DISTINCT FROM (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(c.item -> 'column', c.item -> 'field') ORDER BY c.place)
                     FROM pg_catalog.jsonb_array_elements(coalesce(p_columns -> 'columns', p_columns))
                       WITH ORDINALITY AS c (item, place))))) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL
     OR v_import.file_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF v_name = 'file_choice_saved' THEN
    SELECT pg_catalog.jsonb_build_object(
             'file_id', u.id, 'read_revision', u.read_revision, 'separator', p_separator, 'header_row', p_header_row)
      INTO v_file_choice
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = v_import.tenant_id
       AND u.environment = v_import.environment
       AND u.id = v_import.file_id;

    IF v_file_choice = v_import.file_choice THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
    END IF;

    UPDATE public.imports_migration_imports AS i
       SET file_choice = v_file_choice,
           revision = i.revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;

    INSERT INTO public.imports_migration_import_steps (
      tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
    )
    VALUES (
      v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
      v_name, v_ctx.actor_id, 'run_evidence'
    );

    RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  v_source_namespace_id := CASE v_name
    WHEN 'columns_confirmed' THEN p_source_namespace_id
    WHEN 'columns_saved' THEN coalesce(p_source_namespace_id, v_import.source_namespace_id)
  END;

  IF pg_catalog.jsonb_typeof(p_columns) = 'object'
     AND (p_columns -> 'resetEdits' = 'true'::jsonb OR v_name = 'columns_saved' OR p_columns ? 'newSource'
          OR v_offer IS NOT NULL OR p_columns @> '{"mappingOnly":true}')
     AND pg_catalog.jsonb_typeof(p_columns -> 'columns') = 'array' THEN
    v_new_source := p_columns ->> 'newSource';

    IF p_columns ? 'newSource'
       AND (v_name <> 'header_confirmed' AND p_source_namespace_id IS NULL
            AND pg_catalog.jsonb_typeof(p_columns -> 'newSource') = 'string'
            AND v_new_source ~ '^[a-z][a-z0-9_]{0,79}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: this source cannot be registered' USING ERRCODE = '22023';
    END IF;

    v_sets_aside := p_columns @> '{"resetEdits": true}';
    p_columns := p_columns -> 'columns';
    v_columns := p_columns;
  END IF;

  v_review_first := v_sets_aside IS NOT TRUE AND (EXISTS (
      SELECT FROM private.import_mapped_edits AS e
       WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
         AND e.import_id = v_import.id AND e.file_id = v_import.file_id
         AND e.mapping_version BETWEEN (SELECT tenant_guard.import_mapping_base(v_import)) AND v_import.mapping_version)
      OR EXISTS (
        SELECT FROM public.imports_migration_plan_revisions AS p
         WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
           AND p.import_id = v_import.id AND p.revision = v_import.reviewed_plan_revision
           AND p.revision IS DISTINCT FROM v_import.edits_set_aside_revision
           AND p.mapping_version BETWEEN (SELECT tenant_guard.import_mapping_base(v_import)) AND v_import.mapping_version
           AND p.content::jsonb ->> 'hasEdits' = 'true'));

  IF p_source_namespace_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.imports_migration_source_namespaces AS n
     WHERE n.tenant_id = v_import.tenant_id
       AND n.environment = v_import.environment
       AND n.id = p_source_namespace_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'source_not_found');
  END IF;

  SELECT coalesce(pg_catalog.max(m.version), 0) + 1
    INTO v_version
    FROM public.imports_migration_mapping_versions AS m
   WHERE m.tenant_id = v_import.tenant_id
     AND m.environment = v_import.environment
     AND m.import_id = v_import.id;

  IF pg_catalog.jsonb_typeof(p_columns) = 'array' AND EXISTS (
    SELECT
      FROM pg_catalog.jsonb_array_elements(p_columns) AS c (item)
     WHERE c.item #> '{rules,override}' IS NOT NULL
  ) THEN
    IF EXISTS (
      SELECT
        FROM pg_catalog.jsonb_array_elements(p_columns) AS c (item)
       WHERE c.item #> '{rules,override}' IS NOT NULL
         AND (pg_catalog.jsonb_typeof(c.item #> '{rules,override,reason}') = 'string'
              AND pg_catalog.char_length(pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n'))
                  BETWEEN 1 AND 500) IS NOT TRUE
    ) THEN
      RAISE EXCEPTION 'override_reason_is_not_usable' USING ERRCODE = '22023';
    END IF;

    v_person_id := private.caller_profile_id();

    IF v_person_id IS NULL THEN
      RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
    END IF;

    v_now := pg_catalog.clock_timestamp();

    SELECT m.columns
      INTO v_earlier
      FROM public.imports_migration_mapping_versions AS m
     WHERE m.tenant_id = v_import.tenant_id
       AND m.environment = v_import.environment
       AND m.import_id = v_import.id
       AND m.version = v_import.mapping_version;

    SELECT pg_catalog.jsonb_agg(
             CASE
               WHEN c.item #> '{rules,override}' IS NULL THEN c.item
               ELSE pg_catalog.jsonb_set(
                      c.item, '{rules,override}',
                      coalesce(
                        (SELECT e.item #> '{rules,override}'
                           FROM pg_catalog.jsonb_array_elements(v_earlier) AS e (item)
                          WHERE e.item -> 'column' = c.item -> 'column'
                            AND e.item -> 'header' = c.item -> 'header'
                            AND e.item #>> '{rules,override,reason}'
                                = pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n')
                          LIMIT 1),
                        pg_catalog.jsonb_build_object(
                          'reason', pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n'),
                          'by', v_person_id,
                          'at', v_now)))
             END
             ORDER BY c.place)
      INTO v_columns
      FROM pg_catalog.jsonb_array_elements(p_columns) WITH ORDINALITY AS c (item, place);
  END IF;

  -- The caller never names the sheet of an Excel file: it is the one the read has stored.
  IF v_import.file_type = 'xlsx' THEN
    SELECT u.sheet, s.sheet ->> 'name'
      INTO v_sheet, v_sheet_name
      FROM public.imports_migration_uploads AS u
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(u.sheets) AS s (sheet)
     WHERE u.tenant_id = v_import.tenant_id
       AND u.environment = v_import.environment
       AND u.import_id = v_import.id
       AND u.id = v_import.file_id
       AND u.row_count IS NOT NULL
       AND s.sheet ->> 'ordinal' = u.sheet::text;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;
  END IF;

  -- Offers belong to existing sources. Reject a stale offer before registering anything.
  IF v_new_source IS NOT NULL AND v_offer IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF v_new_source IS NOT NULL THEN
    INSERT INTO public.imports_migration_source_namespaces (
      tenant_id, environment, source_system, installation, mode, registered_by, retention_class
    )
    VALUES (
      v_import.tenant_id, v_import.environment, v_new_source, 'main', 'live', v_ctx.actor_id, 'run_evidence'
    )
    ON CONFLICT ON CONSTRAINT imports_migration_source_namespaces_source_key DO NOTHING;

    SELECT n.id
      INTO STRICT v_source_namespace_id
      FROM public.imports_migration_source_namespaces AS n
     WHERE n.tenant_id = v_import.tenant_id
       AND n.environment = v_import.environment
       AND n.source_system = v_new_source
       AND n.installation = 'main'
       AND n.mode = 'live';
  END IF;

  -- Remember a layout even when the file has no IDs to use for identity matching.
  v_remember_source_id := v_source_namespace_id;
  IF v_mapping_only THEN
    v_source_namespace_id := NULL;
  END IF;

  -- The same answer again changes nothing: no revision, no step and no new check.
  IF v_sets_aside IS NOT TRUE AND EXISTS (
    SELECT
      FROM public.imports_migration_mapping_versions AS m
     WHERE m.tenant_id = v_import.tenant_id
       AND m.environment = v_import.environment
       AND m.import_id = v_import.id
       AND m.version = v_import.mapping_version
       AND (m.header_row, m.separator, m.text_encoding, m.sheet)
           IS NOT DISTINCT FROM (p_header_row, p_separator, p_text_encoding, v_sheet)
       AND CASE
             WHEN v_name = 'header_confirmed' THEN
               (SELECT pg_catalog.jsonb_agg(c.item - v_choice_keys ORDER BY c.place)
                  FROM pg_catalog.jsonb_array_elements(m.columns) WITH ORDINALITY AS c (item, place))
               IS NOT DISTINCT FROM
               (SELECT pg_catalog.jsonb_agg(c.item - v_choice_keys ORDER BY c.place)
                  FROM pg_catalog.jsonb_array_elements(v_columns) WITH ORDINALITY AS c (item, place))
             ELSE m.columns = v_columns
                  AND (m.confirmed OR NOT p_confirmed)
                  AND v_import.source_namespace_id IS NOT DISTINCT FROM v_source_namespace_id
                  AND (NOT v_mapping_only OR EXISTS (
                    SELECT FROM public.imports_migration_remembered_versions AS v
                      JOIN public.imports_migration_remembered_mappings AS r
                        ON (r.tenant_id, r.environment, r.id) = (v.tenant_id, v.environment, v.mapping_id)
                     WHERE (v.tenant_id, v.environment, v.import_id, v.mapping_version)
                           = (m.tenant_id, m.environment, m.import_id, coalesce((m.value_choice ->> 'base')::integer, m.version))
                       AND r.source_namespace_id = v_remember_source_id))
           END
  ) THEN
    -- Whoever confirms this header row again has settled another pick for the same read of the
    -- file. Left there, it would close Review and come back with the next confirmed columns.
    IF v_name = 'header_confirmed' AND EXISTS (
      SELECT
        FROM public.imports_migration_uploads AS u
       WHERE u.tenant_id = v_import.tenant_id
         AND u.environment = v_import.environment
         AND u.id = v_import.file_id
         AND v_import.file_choice @> pg_catalog.jsonb_build_object(
               'file_id', u.id, 'read_revision', u.read_revision)
         AND ((v_import.file_choice ->> 'header_row')::integer <> p_header_row
              OR v_import.file_choice ->> 'separator' <> p_separator)) THEN
      UPDATE public.imports_migration_imports AS i
         SET file_choice = NULL,
             revision = i.revision + 1,
             updated_at = pg_catalog.clock_timestamp()
       WHERE i.tenant_id = v_import.tenant_id
         AND i.environment = v_import.environment
         AND i.id = v_import.id
      RETURNING i.* INTO v_import;

      INSERT INTO public.imports_migration_import_steps (
        tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
      )
      VALUES (
        v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
        v_name, v_ctx.actor_id, 'run_evidence'
      );

      RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  IF v_review_first THEN
    RAISE EXCEPTION 'review_existing_edits_first' USING ERRCODE = '22023';
  END IF;

  IF v_sheet_name IS NOT NULL AND v_import.reviewed_plan_revision IS NOT NULL THEN
    SELECT m.sheet_name
      INTO v_reviewed_sheet_name
      FROM public.imports_migration_plan_revisions AS p
      JOIN public.imports_migration_mapping_versions AS m
        ON m.tenant_id = p.tenant_id
       AND m.environment = p.environment
       AND m.import_id = p.import_id
       AND m.version = p.mapping_version
     WHERE p.tenant_id = v_import.tenant_id
       AND p.environment = v_import.environment
       AND p.import_id = v_import.id
       AND p.revision = v_import.reviewed_plan_revision;
  END IF;

  IF p_confirmed AND NOT tenant_guard.remember_import_mapping(
       v_import, v_ctx.actor_id, v_remember_source_id, v_version, v_columns, v_offer, NULL) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  INSERT INTO public.imports_migration_mapping_versions (
    tenant_id, environment, import_id, version, header_row, separator, text_encoding, columns,
    confirmed, sheet, sheet_name, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_version, p_header_row, p_separator,
    p_text_encoding, v_columns, p_confirmed, v_sheet, v_sheet_name, 'run_staging'
  );

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = v_version,
         source_namespace_id = v_source_namespace_id,
         file_choice = CASE WHEN v_name <> 'header_confirmed' THEN i.file_choice END,
         -- A choice stays only with the column and the field it was made for, in the same file.
         column_modes = CASE WHEN i.mapping_version IS NOT NULL THEN (
           SELECT pg_catalog.jsonb_agg(o.item ORDER BY o.place)
             FROM pg_catalog.jsonb_array_elements(i.column_modes) WITH ORDINALITY AS o (item, place)
            WHERE EXISTS (
              SELECT FROM pg_catalog.jsonb_array_elements(v_columns) AS c (item)
               WHERE c.item -> 'column' = o.item -> 'column'
                 AND c.item -> 'field' = o.item -> 'field')) END,
         reviewed_plan_revision = CASE
           WHEN i.source_namespace_id IS NOT DISTINCT FROM v_source_namespace_id
                AND (v_sheet_name IS NULL
                     OR v_reviewed_sheet_name IS NULL
                     OR v_sheet_name = v_reviewed_sheet_name)
           THEN i.reviewed_plan_revision
         END,
         -- Decisions still carry from this plan. Its corrections never do again.
         edits_set_aside_revision = CASE WHEN v_sets_aside THEN i.reviewed_plan_revision
                                         ELSE i.edits_set_aside_revision END,
         plan_revision = NULL,
         row_count = NULL,
         new_count = NULL,
         needs_fixing_count = NULL,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class, column_mapping_version
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    v_name, v_ctx.actor_id, 'run_evidence',
    CASE WHEN v_name IN ('columns_confirmed', 'columns_saved') THEN v_version END
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
