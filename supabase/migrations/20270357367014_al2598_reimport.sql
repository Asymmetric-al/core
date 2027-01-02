-- LOCK-REVIEWED: issue=AL-2598 People import is inactive, so the table of rows is empty while it gets one column and three indexes.
-- AL-2598 (P30-R04). The same file again after an Import reversal. The check finds by their source ID the
-- people whom the reversal archived, and asks once for all of them: restore them or leave their rows out.
-- Without that decision nobody is restored, and nobody is added a second time.
--
-- 1. decide_import_review_rows takes this decision for all rows with the reason archived_by_import. The caller
--    sends their number instead of a list. Any other number, a choice of single rows and "add as new" change
--    nothing.
-- 2. record_import_plan_rows accepts such a row only as one that needs a decision, for a person who is known
--    and can't be added. A new check asks again: it takes no earlier decision over.
-- 3. read_import_chunk tells the worker which rows restore their person. Nobody is added or restored without
--    the restrictions that any of their rows asks for, wherever that row stands in the file. So each row that
--    adds or restores somebody brings them along, and the worker saves them with a new person and before an
--    archived one is restored. If one can't be saved, the person isn't added or stays archived.
-- 4. count_writable_import_people counts a row that restores somebody also when nothing else of it may be
--    written, but no row that adds or restores somebody when a restriction of their rows may not be written.
-- 5. public.decide_import_review_rows and public.finish_import_plan may run for 60 seconds. One decision can now be
--    about each of the 100,000 rows a file may have, and so can one address, for example a placeholder that every
--    row has. That can take longer than the 8 seconds of an ordinary call.
-- 6. private.check_crm_people says what a row would fill in for an archived person when the row restores them.
--    For every other archived person it still names nothing to fill in.
-- 7. import_person_restrictions collects the restrictions that the rows of a person in Asym ask for, by an index
--    of its own. import_new_person_restrictions does the same for somebody whom a row adds or restores. Such a row
--    names only one earlier row (20270357366905), and none when it was left out at the check. So the check also
--    stores in person_row which rows stand for one person: rows with one source ID, rows with one address and an
--    agreeing first name when one of them has no source ID, and everything that these join. Rows of somebody in
--    Asym belong to them too: another of these rows can add a second person, for example when the source ID may not
--    be saved. Where the file can't tell two people apart, a restriction of one of them holds for both. Staff can:
--    what a row asks for that they matched to somebody by hand holds for nobody else in Asym.
-- 8. read_import_people_restrictions tells the page these restrictions, and after the import the rows that
--    restored somebody. A colleague can restore a person between the check and the import, and then no row did.
-- 9. private.analyze_import_rows_once collects the statistics of the table of rows also while there are only misleading
--    ones, and a decision about 100 rows or more calls it too. Two tables get statistics about the columns of an
--    import together. Without them PostgreSQL expects one row for an import as soon as it knows many small ones.
-- 10. count_household_people counts the people of each household of a batch by the index of the households.
-- 11. read_import_chunk finds the rows of its batch by their position and what became of them by their number. So
--     a batch costs the same whatever the statistics say, also right after this step, when they are still empty.
--
-- Lock order: as before. One table gets one column and three indexes, two tables get statistics.
--
-- Recovery. A second run changes nothing. This check is true after commit:
-- SELECT pg_catalog.pg_get_functiondef('tenant_guard.read_import_chunk(uuid,uuid,bigint)'::regprocedure) LIKE '%''restores''%';
-- Down: rollback_20270357367014_al2598_reimport.sql, only while no plan asks about an archived person.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- The first row of everything in the file that stands for the same person. NULL: this row is the first, or the only one.
ALTER TABLE public.imports_migration_staged_rows ADD COLUMN IF NOT EXISTS person_row integer;
ALTER TABLE public.imports_migration_staged_rows
  DROP CONSTRAINT IF EXISTS imports_migration_staged_rows_person_check,
  ADD CONSTRAINT imports_migration_staged_rows_person_check CHECK (person_row > 0 AND person_row < row_number) NOT VALID;
ALTER TABLE public.imports_migration_staged_rows VALIDATE CONSTRAINT imports_migration_staged_rows_person_check;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_staged_rows', 'person_row', s.surface, false, false, false, 'internal'
  FROM pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

-- All rows of a person in Asym. One that asks for nothing counts too: a row beside it can ask for something.
CREATE INDEX IF NOT EXISTS imports_migration_staged_rows_record_idx
  ON public.imports_migration_staged_rows (tenant_id, environment, import_id, plan_revision, record_id)
  WHERE record_id IS NOT NULL;

-- The rows that restrict somebody, by the first row that stands for the person. Often few rows do, but it can be all of them. A
-- row without the list in its content was planned before the list existed. CASE and not coalesce: the row rules of the table keep
-- coalesce out of an index condition, and then each person reads every row in this index.
CREATE INDEX IF NOT EXISTS imports_migration_staged_rows_person_restrictions_idx
  ON public.imports_migration_staged_rows (tenant_id, environment, import_id, plan_revision,
    (CASE WHEN person_row IS NULL THEN row_number ELSE person_row END))
  WHERE (content -> 'restrictions') IS DISTINCT FROM '[]'::jsonb;

CREATE INDEX IF NOT EXISTS imports_migration_staged_rows_person_idx
  ON public.imports_migration_staged_rows (tenant_id, environment, import_id, plan_revision, person_row)
  WHERE person_row IS NOT NULL;

CREATE OR REPLACE FUNCTION private.guard_imports_migration_staged_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.omitted_at_confirmation IS DISTINCT FROM OLD.omitted_at_confirmation THEN
    IF current_user <> 'tenant_guard' OR OLD.omitted_at_confirmation
       OR OLD.planned NOT IN ('new', 'fill_in', 'kept')
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_imports AS i
          WHERE i.tenant_id = OLD.tenant_id
            AND i.environment = OLD.environment
            AND i.id = OLD.import_id
            AND i.plan_revision = OLD.plan_revision
            AND i.confirmed_at IS NULL) THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;

    -- Compare the complete staged row with just the new flag put back.
    NEW.omitted_at_confirmation := OLD.omitted_at_confirmation;
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;
    NEW.omitted_at_confirmation := true;
    RETURN NEW;
  END IF;

  IF (NEW.tenant_id, NEW.environment, NEW.import_id, NEW.plan_revision, NEW.row_number, NEW.position,
      NEW.file_source_id, NEW.content_key, NEW.household_key, NEW.retention_class, NEW.address_key)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.environment, OLD.import_id, OLD.plan_revision, OLD.row_number, OLD.position,
      OLD.file_source_id, OLD.content_key, OLD.household_key, OLD.retention_class, OLD.address_key) THEN
    RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF OLD.planned <> 'checking' AND NEW.address_claims IS DISTINCT FROM OLD.address_claims THEN
    RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
  END IF;

  -- Who keeps a shared address, and which earlier row a row goes with: nothing else of the row may change.
  -- The relation is a fact of the file and is written once, before the plan can be seen. So is the first row of its person,
  -- but that can move to an earlier row for as long as the file is being checked.
  IF OLD.planned <> 'checking' AND current_user = 'tenant_guard' AND NEW.decision IS NOT DISTINCT FROM OLD.decision
     -- Choosing a different match resets the address before its new holder is calculated.
     -- Check that change against the stored match options below, like the first choice.
     AND NOT (NEW.decision IS NOT DISTINCT FROM 'use_match'
              AND NEW.record_id IS DISTINCT FROM OLD.record_id AND NEW.address_role IS NULL)
     AND (NEW.planned, NEW.address_role, NEW.address_basis, NEW.address_revision, NEW.related_row, NEW.person_row)
         IS DISTINCT FROM (OLD.planned, OLD.address_role, OLD.address_basis, OLD.address_revision, OLD.related_row, OLD.person_row)
     AND (pg_catalog.num_nonnulls(NEW.address_revision, OLD.address_revision, NEW.related_row) > 0
          OR NEW.person_row IS DISTINCT FROM OLD.person_row) THEN
    IF (NEW.content, NEW.reason_code, NEW.record_id, NEW.record_revision, NEW.matched_by, NEW.match_planned, NEW.changes,
        NEW.refused_choice, NEW.refused_fields, NEW.fitted_record_ids, NEW.left_out_fields)
       IS DISTINCT FROM
       (OLD.content, OLD.reason_code, OLD.record_id, OLD.record_revision, OLD.matched_by, OLD.match_planned, OLD.changes,
        OLD.refused_choice, OLD.refused_fields, OLD.fitted_record_ids, OLD.left_out_fields)
       OR NEW.planned IS DISTINCT FROM (CASE
            WHEN NEW.address_role = 'open' THEN 'needs_decision'
            WHEN OLD.address_role IS DISTINCT FROM 'open' THEN OLD.planned
            WHEN OLD.reason_code IS NULL THEN coalesce(OLD.match_planned, 'new')
            WHEN OLD.decision = 'add_as_new' THEN 'new'
            ELSE OLD.match_planned END)
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_imports AS i
          WHERE i.tenant_id = NEW.tenant_id AND i.environment = NEW.environment AND i.id = NEW.import_id
            AND i.confirmed_at IS NULL
            AND (NEW.person_row IS NOT DISTINCT FROM OLD.person_row OR i.checking_revision = NEW.plan_revision)
            AND CASE WHEN (NEW.related_row, NEW.relation) IS DISTINCT FROM (OLD.related_row, OLD.relation)
                     THEN OLD.related_row IS NULL AND i.checking_revision = NEW.plan_revision
                     ELSE NEW.plan_revision IN (i.plan_revision, i.checking_revision) END) THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF (NEW.relation, NEW.related_row, NEW.person_row) IS DISTINCT FROM (OLD.relation, OLD.related_row, OLD.person_row)
     OR ((NEW.address_role, NEW.address_revision, NEW.address_basis)
          IS DISTINCT FROM (OLD.address_role, OLD.address_revision, OLD.address_basis)
         AND (current_user <> 'tenant_guard' OR NEW.address_role IS NOT NULL)) THEN
    RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF OLD.planned = 'checking' THEN
    IF NEW.planned = 'checking'
       OR (NEW.planned <> 'needs_fixing' AND NEW.content <> OLD.content AND
           (current_user <> 'tenant_guard' OR NEW.reason_code IS NULL
            OR NEW.content - 'match_options' <> OLD.content OR OLD.content ? 'match_options'))
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_imports AS i
          WHERE i.tenant_id = NEW.tenant_id
            AND i.environment = NEW.environment
            AND i.id = NEW.import_id
            AND i.checking_revision = NEW.plan_revision) THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF OLD.reason_code IS NULL AND NEW.reason_code IS NULL AND OLD.decision IS NULL AND NEW.decision IS NULL
     AND (pg_catalog.to_jsonb(NEW) - 'planned' - 'content') = (pg_catalog.to_jsonb(OLD) - 'planned' - 'content')
     AND ((OLD.planned = 'needs_fixing' AND NEW.planned = 'left_out'
           AND NEW.content = OLD.content || '{"disposition":"proposed","excluded":true}'::jsonb)
       OR (OLD.planned = 'left_out' AND OLD.content ? 'excluded' AND NEW.planned = 'needs_fixing'
           AND NEW.content = (OLD.content - 'excluded') || '{"disposition":"needs_correction"}'::jsonb))
     AND EXISTS (
       SELECT FROM public.imports_migration_imports AS i
        WHERE i.tenant_id = NEW.tenant_id AND i.environment = NEW.environment AND i.id = NEW.import_id
          AND i.plan_revision = NEW.plan_revision AND i.confirmed_at IS NULL AND i.kind = 'people_import') THEN
    RETURN NEW;
  END IF;

  IF OLD.reason_code IS NULL OR NEW.decision IS NULL
     OR (NEW.content, NEW.reason_code, NEW.matched_by, NEW.refused_choice, NEW.refused_fields, NEW.fitted_record_ids,
         NEW.left_out_fields)
        IS DISTINCT FROM
        (OLD.content, OLD.reason_code, OLD.matched_by, OLD.refused_choice, OLD.refused_fields, OLD.fitted_record_ids,
         OLD.left_out_fields)
     OR ((NEW.record_id, NEW.record_revision, NEW.match_planned, NEW.changes)
         IS DISTINCT FROM (OLD.record_id, OLD.record_revision, OLD.match_planned, OLD.changes)
         AND (current_user <> 'tenant_guard' OR NEW.decision <> 'use_match'
          OR NOT EXISTS (
            SELECT FROM pg_catalog.jsonb_array_elements(OLD.content -> 'match_options') AS o (item)
             WHERE o.item = pg_catalog.jsonb_build_object(
               'record_id', NEW.record_id, 'record_revision', NEW.record_revision,
               'match_planned', NEW.match_planned, 'changes', NEW.changes))))
     OR NOT EXISTS (
       SELECT FROM public.imports_migration_imports AS i
        WHERE i.tenant_id = NEW.tenant_id
          AND i.environment = NEW.environment
          AND i.id = NEW.import_id
          AND i.plan_revision = NEW.plan_revision
          AND i.confirmed_at IS NULL) THEN
    RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

-- PostgreSQL takes the columns for independent of each other. As soon as it knows many small imports, it expects one row for an import,
-- so each index that starts with the import costs the same. Its own foreign-key checks and many joins then read a whole import for each
-- row. These statistics tell it that an import has one organization, one environment and few plans.
CREATE STATISTICS IF NOT EXISTS public.imports_migration_staged_rows_plan_stats (dependencies)
  ON tenant_id, environment, import_id, plan_revision FROM public.imports_migration_staged_rows;
CREATE STATISTICS IF NOT EXISTS public.imports_migration_row_outcomes_import_stats (dependencies)
  ON tenant_id, environment, import_id FROM public.imports_migration_row_outcomes;

-- The functions below follow the rule for reading this table in 20270357366905: with enable_sort off, ORDER BY
-- picks the index. Otherwise a file that has just been checked could be read once for each of its rows.

-- As in 20270357366905, and once more while the statistics say nothing about the columns of an import together, or come from a handful
-- of rows. Those mislead PostgreSQL as much as none: the number of imports is then stored as a share of the rows, below zero, and grows
-- with the table. A few rows of several imports are also what is left when old plans were deleted.
CREATE OR REPLACE FUNCTION private.analyze_import_rows_once()
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_stats AS s
                  WHERE s.schemaname = 'public' AND s.tablename = 'imports_migration_staged_rows'
                    AND s.attname = 'import_id' AND s.n_distinct > 0)
     OR NOT EXISTS (SELECT FROM pg_catalog.pg_stats_ext AS x
                     WHERE x.schemaname = 'public' AND x.tablename = 'imports_migration_staged_rows'
                       AND x.dependencies IS NOT NULL) THEN
    ANALYZE (SKIP_LOCKED) public.imports_migration_staged_rows
      (tenant_id, environment, import_id, plan_revision, row_number, position, planned, content_key, file_source_id, address_key, household_key);
  END IF;
END $f$;

-- As in 20270357366905, and person_row with the first row of somebody under this source ID. There a row that was left out counts too:
-- the decision can still change, and the file still says whose row it is.
CREATE OR REPLACE FUNCTION tenant_guard.relate_source_rows(p_tenant uuid, p_env text, p_import uuid, p_plan integer, p_rows integer[])
 RETURNS integer LANGUAGE sql SET search_path TO '' SET jit TO 'off' SET plan_cache_mode TO 'force_generic_plan' SET enable_sort TO 'off' AS $f$
  WITH found AS MATERIALIZED (
    SELECT r.place, e.row_number AS earlier, p.row_number AS person_row
      FROM (
        SELECT s.ctid AS place, s.row_number, s.file_source_id,
               s.planned IN ('new', 'needs_decision', 'fill_in', 'no_change', 'kept') AS is_placed,
               s.planned IN ('new', 'needs_decision', 'fill_in', 'no_change', 'kept') OR s.reason_code IS NOT NULL AS is_somebody
          FROM public.imports_migration_staged_rows AS s
         WHERE s.tenant_id = p_tenant AND s.environment = p_env AND s.import_id = p_import AND s.plan_revision = p_plan
           AND s.row_number = ANY (p_rows) AND s.file_source_id IS NOT NULL
         ORDER BY s.row_number OFFSET 0) AS r
      LEFT JOIN LATERAL (
       -- The first row with this source ID; it is the given row itself when there is no earlier one.
       SELECT f.row_number FROM public.imports_migration_staged_rows AS f
        WHERE r.is_placed AND f.tenant_id = p_tenant AND f.environment = p_env AND f.import_id = p_import AND f.plan_revision = p_plan
          AND f.file_source_id BETWEEN r.file_source_id AND r.file_source_id
          AND f.planned IN ('new', 'needs_decision', 'fill_in', 'no_change', 'kept')
        ORDER BY f.file_source_id, f.row_number LIMIT 1) AS e ON e.row_number < r.row_number
      LEFT JOIN LATERAL (
       SELECT f.row_number FROM public.imports_migration_staged_rows AS f
        WHERE r.is_somebody AND f.tenant_id = p_tenant AND f.environment = p_env AND f.import_id = p_import AND f.plan_revision = p_plan
          AND f.file_source_id BETWEEN r.file_source_id AND r.file_source_id
          AND (f.planned IN ('new', 'needs_decision', 'fill_in', 'no_change', 'kept') OR f.reason_code IS NOT NULL)
        ORDER BY f.file_source_id, f.row_number LIMIT 1) AS p ON p.row_number < r.row_number
     WHERE e.row_number IS NOT NULL OR p.row_number IS NOT NULL
  ), written AS (
    UPDATE public.imports_migration_staged_rows AS s
       SET related_row = f.earlier, relation = CASE WHEN f.earlier IS NOT NULL THEN 'same_source_id' END, person_row = f.person_row
      FROM found AS f
     WHERE s.ctid = f.place
       AND (s.tenant_id, s.environment, s.import_id, s.plan_revision) IS NOT DISTINCT FROM (p_tenant, p_env, p_import, p_plan)
    RETURNING 1
  )
  SELECT pg_catalog.count(*)::integer FROM written;
$f$;

-- Joins the people whom one of these addresses shows to be the same: their first names agree (private.crm_first_name_agrees), read from
-- either row, and one of the two rows has no source ID. Names agree when they are equal or when one of them is the other's first name and
-- one more word. So each row only has to meet one row under its name, one under its first name and one under its name without the last
-- word; no two names are compared. That is the first one without a source ID, which everybody there may meet, and else the first one that
-- this row may meet. A person can meet others at several addresses, so the links are followed to the first row before anything is written.
CREATE OR REPLACE FUNCTION tenant_guard.join_address_people(p_tenant uuid, p_env text, p_import uuid, p_plan integer, p_keys text[])
 RETURNS void LANGUAGE plpgsql SET search_path TO '' SET jit TO 'off' SET plan_cache_mode TO 'force_generic_plan' SET enable_sort TO 'off' AS $f$
DECLARE
  v_people integer[]; -- The first row of each person, in ascending order. The other lists name people by their place in this one.
  v_from integer[];
  v_to integer[];
  v_first integer[];
  a integer;
  b integer;
BEGIN
  WITH shared AS MATERIALIZED (
    SELECT pg_catalog.array_agg(k.address_key) AS keys
      FROM (
        SELECT r.address_key
          FROM (
            SELECT s.address_key, s.file_source_id, coalesce(s.person_row, s.row_number) AS person
              FROM public.imports_migration_staged_rows AS s
             WHERE s.tenant_id = p_tenant AND s.environment = p_env AND s.import_id = p_import AND s.plan_revision = p_plan
               AND s.address_key = ANY (p_keys)
               AND (s.planned IN ('new', 'needs_decision', 'fill_in', 'no_change', 'kept') OR s.reason_code IS NOT NULL)
             ORDER BY s.address_key, s.row_number OFFSET 0) AS r
         GROUP BY r.address_key
        HAVING pg_catalog.count(*) > pg_catalog.count(r.file_source_id)
           AND pg_catalog.min(r.person) < pg_catalog.max(r.person)) AS k
  ), named AS MATERIALIZED (
    SELECT pg_catalog.dense_rank() OVER (ORDER BY r.person)::integer AS place, r.person, r.address_key, r.no_id, w.given, w.whole,
           w.given IS NOT NULL AS has_first
      FROM shared
     CROSS JOIN LATERAL (
       SELECT s.address_key, coalesce(s.person_row, s.row_number) AS person, s.file_source_id IS NULL AS no_id, s.content
         FROM public.imports_migration_staged_rows AS s
        WHERE s.tenant_id = p_tenant AND s.environment = p_env AND s.import_id = p_import AND s.plan_revision = p_plan
          AND s.address_key = ANY (shared.keys)
          AND (s.planned IN ('new', 'needs_decision', 'fill_in', 'no_change', 'kept') OR s.reason_code IS NOT NULL)
        ORDER BY s.address_key, s.row_number OFFSET 0) AS r
     CROSS JOIN LATERAL (
       SELECT pg_catalog.max(e.item ->> 'value') FILTER (WHERE e.item ->> 'field' = 'first_name') AS first,
              pg_catalog.max(e.item ->> 'value') FILTER (WHERE e.item ->> 'field' = 'last_name') AS last
         FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)) AS n
     CROSS JOIN LATERAL (SELECT pg_catalog.concat_ws(' ', n.first, n.last) AS t) AS t
     CROSS JOIN LATERAL (
       SELECT CASE WHEN n.first COLLATE "C" ~ '^[!-~]+( [!-~]+)*$' THEN pg_catalog.lower(n.first) ELSE private.crm_folded_text(n.first) END AS given,
              CASE WHEN t.t COLLATE "C" ~ '^[!-~]+( [!-~]+)*$' THEN pg_catalog.lower(t.t) ELSE private.crm_folded_text(t.t) END AS whole OFFSET 0) AS w
     WHERE w.whole IS NOT NULL
  ), met AS (
    SELECT k.place,
           CASE k.part
             -- Two equal names say nothing when neither row has a first name.
             WHEN 'whole' THEN coalesce(
               pg_catalog.min(k.place) FILTER (WHERE k.no_id AND k.has_first AND k.part = 'whole') OVER same,
               CASE WHEN k.no_id THEN pg_catalog.min(k.place) FILTER (WHERE k.has_first AND k.part = 'whole') OVER same
                    WHEN k.has_first THEN pg_catalog.min(k.place) FILTER (WHERE k.no_id AND k.part = 'whole') OVER same END)
             WHEN 'given' THEN coalesce(
               pg_catalog.min(k.place) FILTER (WHERE k.no_id AND k.part = 'rest') OVER same,
               CASE WHEN k.no_id THEN pg_catalog.min(k.place) FILTER (WHERE k.part = 'rest') OVER same END)
             ELSE coalesce(
               pg_catalog.min(k.place) FILTER (WHERE k.no_id AND k.part = 'given') OVER same,
               CASE WHEN k.no_id THEN pg_catalog.min(k.place) FILTER (WHERE k.part = 'given') OVER same END) END AS other
      FROM (
        SELECT n.place, n.no_id, n.has_first, n.address_key, p.part, p.name
          FROM named AS n
         CROSS JOIN LATERAL (VALUES ('whole', n.whole), ('given', n.given),
                                    ('rest', CASE WHEN n.whole LIKE '% %' THEN
                                      pg_catalog."left"(n.whole, pg_catalog.length(n.whole) - pg_catalog.strpos(pg_catalog.reverse(n.whole), ' ')) END)) AS p (part, name)
         WHERE p.name IS NOT NULL) AS k
    WINDOW same AS (PARTITION BY k.address_key, k.name)
  ), pairs AS (
    SELECT DISTINCT m.place, m.other FROM met AS m WHERE m.other <> m.place
  )
  SELECT (SELECT pg_catalog.array_agg(DISTINCT n.person ORDER BY n.person) FROM named AS n), pg_catalog.array_agg(p.place), pg_catalog.array_agg(p.other)
    INTO v_people, v_from, v_to
    FROM pairs AS p;

  IF v_from IS NULL THEN RETURN; END IF;

  v_first := ARRAY(SELECT pg_catalog.generate_series(1, pg_catalog.cardinality(v_people)));
  FOR i IN 1 .. pg_catalog.cardinality(v_from) LOOP
    a := v_from[i];
    WHILE v_first[a] < a LOOP
      v_first[a] := v_first[v_first[a]];
      a := v_first[a];
    END LOOP;
    b := v_to[i];
    WHILE v_first[b] < b LOOP
      v_first[b] := v_first[v_first[b]];
      b := v_first[b];
    END LOOP;
    IF a < b THEN
      v_first[b] := a;
    ELSE
      v_first[a] := b;
    END IF;
  END LOOP;
  -- Each place names a lower one, which already names its first row.
  FOR i IN 1 .. pg_catalog.cardinality(v_first) LOOP
    v_first[i] := v_first[v_first[i]];
  END LOOP;

  WITH joined AS MATERIALIZED (
    SELECT v_people[i] AS person, v_people[v_first[i]] AS first_row
      FROM pg_catalog.generate_series(1, pg_catalog.cardinality(v_people)) AS g (i)
     WHERE v_first[i] < i
  ), found AS MATERIALIZED (
    SELECT r.place, j.first_row
      FROM joined AS j
     CROSS JOIN LATERAL (
       (SELECT s.ctid AS place FROM public.imports_migration_staged_rows AS s
         WHERE s.tenant_id = p_tenant AND s.environment = p_env AND s.import_id = p_import AND s.plan_revision = p_plan
           AND s.row_number BETWEEN j.person AND j.person
         ORDER BY s.row_number LIMIT 1)
       UNION ALL
       (SELECT s.ctid FROM public.imports_migration_staged_rows AS s
         WHERE s.tenant_id = p_tenant AND s.environment = p_env AND s.import_id = p_import AND s.plan_revision = p_plan
           AND s.person_row BETWEEN j.person AND j.person
         ORDER BY s.person_row OFFSET 0)) AS r
  )
  UPDATE public.imports_migration_staged_rows AS s SET person_row = f.first_row
    FROM found AS f
   WHERE s.ctid = f.place
     AND (s.tenant_id, s.environment, s.import_id, s.plan_revision) IS NOT DISTINCT FROM (p_tenant, p_env, p_import, p_plan);
END $f$;

REVOKE ALL ON FUNCTION tenant_guard.join_address_people(uuid, text, uuid, integer, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.join_address_people(uuid, text, uuid, integer, text[]) TO tenant_guard;

-- Body of the step in finish_import_plan. False: more than 500 rows want one address, nothing is written.
CREATE OR REPLACE FUNCTION tenant_guard.link_address_slice(p_tenant uuid, p_env text, p_import uuid, p_plan integer, p_from integer, p_low text, p_high text,
  p_revision integer, p_operation uuid)
 RETURNS boolean LANGUAGE plpgsql SET search_path TO '' SET jit TO 'off' SET plan_cache_mode TO 'force_generic_plan' SET enable_sort TO 'off' AS $f$
DECLARE v_keys text[]; v_most bigint; v_written integer; v_emails jsonb;
BEGIN
  SELECT tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['email']) INTO v_emails
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = p_tenant AND p.environment = p_env AND p.import_id = p_import AND p.revision = p_plan;

  SELECT pg_catalog.array_agg(k.address_key), pg_catalog.max(k.wanted) INTO v_keys, v_most
    FROM (SELECT r.address_key,
                 pg_catalog.count(*) FILTER (WHERE r.relation IS NULL AND tenant_guard.import_row_wants_address(r.planned, r.changes, v_emails, r.address_key)) AS wanted
            FROM (SELECT s.address_key, s.planned, s.changes, s.relation, s.address_role
                    FROM public.imports_migration_staged_rows AS s
                   WHERE s.tenant_id = p_tenant AND s.environment = p_env AND s.import_id = p_import AND s.plan_revision = p_plan
                     AND s.address_key >= p_low AND s.address_key < p_high
                   ORDER BY s.address_key, s.row_number OFFSET 0) AS r
           GROUP BY r.address_key
          HAVING pg_catalog.count(*) > 1 AND pg_catalog.count(r.address_role) = 0
             AND pg_catalog.count(*) FILTER (WHERE r.relation IN ('same_person', 'possible_duplicate')) = 0) AS k;
  IF v_keys IS NULL THEN RETURN true; END IF;
  IF v_most > 500 THEN RETURN false; END IF;
  PERFORM tenant_guard.relate_address_rows(p_tenant, p_env, p_import, p_plan, v_keys);
  PERFORM tenant_guard.join_address_people(p_tenant, p_env, p_import, p_plan, v_keys);
  v_written := tenant_guard.set_address_roles(p_tenant, p_env, p_import, p_plan, v_keys, p_revision, false);
  IF p_from IS NOT NULL AND v_written > 0 THEN
    PERFORM tenant_guard.keep_address_holders(p_tenant, p_env, p_import, p_plan, p_from, v_keys, p_revision, p_operation);
  END IF;
  RETURN true;
END $f$;

-- What the file asks for whomever one of the given rows stands for, with the person in Asym if the row has one. Every row counts that
-- stands for the same person (person_row), also one of somebody in Asym who has all of this already. A row that needs fixing, is held
-- or left out asks for nothing. Only somebody whom the import adds or restores gets all of this, so only their rows are given here.
-- That stays so when the field that links two rows may not be saved: then each of them can add somebody, and the file asks the same
-- for all of them. Each person is read once: one can have thousands of rows.
-- A row that staff matched to somebody in Asym by hand asks nothing for anybody else in Asym. So for a row with a person such rows are
-- left out, also that person's own ones: import_person_restrictions adds them. In a file of an address service staff only confirm the
-- new address of a person whom the check found, and "restore" says nothing about who a row is, so neither counts as matched by hand.
CREATE OR REPLACE FUNCTION tenant_guard.import_new_person_restrictions(p_import public.imports_migration_imports, p_rows integer[])
 RETURNS TABLE(row_number integer, record_id uuid, fields text[])
 LANGUAGE sql
 STABLE STRICT
 SET search_path TO ''
 SET jit TO 'off'
 SET plan_cache_mode TO 'force_generic_plan'
 SET enable_sort TO 'off'
AS $function$
  WITH plan AS MATERIALIZED (
    SELECT tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['restriction']) AS restrictions
      FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = p_import.tenant_id
       AND p.environment = p_import.environment
       AND p.import_id = p_import.id
       AND p.revision = p_import.plan_revision
  ), people AS MATERIALIZED (
    SELECT r.person, pg_catalog.array_agg(r.row_number) AS rows, pg_catalog.array_agg(r.record_id) AS records
      FROM (
        SELECT s.row_number, CASE WHEN s.planned <> 'new' THEN s.record_id END AS record_id,
               coalesce(s.person_row, s.row_number) AS person
          FROM public.imports_migration_staged_rows AS s
         WHERE s.tenant_id = p_import.tenant_id
           AND s.environment = p_import.environment
           AND s.import_id = p_import.id
           AND s.plan_revision = p_import.plan_revision
           AND s.row_number = ANY (p_rows)
           AND s.planned IN ('new', 'fill_in', 'no_change', 'kept')
         ORDER BY s.row_number OFFSET 0) AS r
     GROUP BY r.person
  )
  SELECT r.row_number, r.record_id, f.fields
    FROM people AS p
   CROSS JOIN plan
   CROSS JOIN LATERAL (
     SELECT pg_catalog.array_agg(DISTINCT w.field_key ORDER BY w.field_key) AS of_all,
            pg_catalog.array_agg(DISTINCT w.field_key ORDER BY w.field_key) FILTER (WHERE NOT r.by_hand) AS of_others
       FROM (
         SELECT tenant_guard.import_row_restrictions(s.content, plan.restrictions) AS asks,
                coalesce(s.decision = 'use_match' AND s.reason_code NOT IN ('address_from_service', 'archived_by_import'), false) AS by_hand
           FROM public.imports_migration_staged_rows AS s
          WHERE s.tenant_id = p_import.tenant_id
            AND s.environment = p_import.environment
            AND s.import_id = p_import.id
            AND s.plan_revision = p_import.plan_revision
            AND CASE WHEN s.person_row IS NULL THEN s.row_number ELSE s.person_row END BETWEEN p.person AND p.person
            AND (s.content -> 'restrictions') IS DISTINCT FROM '[]'::jsonb
            AND s.planned IN ('new', 'fill_in', 'no_change', 'kept')
          ORDER BY CASE WHEN s.person_row IS NULL THEN s.row_number ELSE s.person_row END OFFSET 0) AS r
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(r.asks) AS w (field_key)) AS a
   CROSS JOIN LATERAL ROWS FROM (pg_catalog.unnest(p.rows), pg_catalog.unnest(p.records)) AS r (row_number, record_id)
   CROSS JOIN LATERAL (SELECT CASE WHEN r.record_id IS NULL THEN a.of_all ELSE a.of_others END) AS f (fields)
   WHERE f.fields IS NOT NULL;
$function$;

REVOKE ALL ON FUNCTION tenant_guard.import_new_person_restrictions(public.imports_migration_imports, integer[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_new_person_restrictions(public.imports_migration_imports, integer[]) TO tenant_guard;

-- What the file asks for these people in Asym: their own rows that the import may write. For somebody whom a row restores all of their
-- own rows count, also one that found nothing to change when the file was checked, and the rows above for each of them, whether staff or
-- the check matched it to them.
CREATE OR REPLACE FUNCTION tenant_guard.import_person_restrictions(p_import public.imports_migration_imports, p_people uuid[])
 RETURNS TABLE(record_id uuid, fields text[])
 LANGUAGE sql
 STABLE STRICT
 SET search_path TO ''
 SET jit TO 'off'
 SET plan_cache_mode TO 'force_generic_plan'
 SET enable_sort TO 'off'
AS $function$
  WITH plan AS MATERIALIZED (
    SELECT tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['restriction']) AS restrictions
      FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = p_import.tenant_id
       AND p.environment = p_import.environment
       AND p.import_id = p_import.id
       AND p.revision = p_import.plan_revision
  ), own AS MATERIALIZED (
    SELECT r.record_id, r.row_number, r.restores, r.writes, r.asks
      FROM plan
     CROSS JOIN LATERAL (
       SELECT s.record_id, s.row_number, s.reason_code = 'archived_by_import' AND s.decision = 'use_match' AS restores,
              s.planned <> 'no_change' AS writes,
              CASE WHEN s.planned IN ('fill_in', 'no_change', 'kept')
                   THEN tenant_guard.import_row_restrictions(s.content, plan.restrictions) END AS asks
         FROM public.imports_migration_staged_rows AS s
        WHERE s.tenant_id = p_import.tenant_id
          AND s.environment = p_import.environment
          AND s.import_id = p_import.id
          AND s.plan_revision = p_import.plan_revision
          AND s.record_id = ANY (p_people)
        ORDER BY s.record_id OFFSET 0) AS r
  ), restored AS MATERIALIZED (
    SELECT o.record_id, pg_catalog.array_agg(o.row_number) AS rows
      FROM own AS o
     GROUP BY o.record_id
    HAVING pg_catalog.bool_or(o.restores)
  )
  SELECT k.record_id, pg_catalog.array_agg(DISTINCT w.field_key ORDER BY w.field_key)
    FROM (
      SELECT o.record_id, o.asks
        FROM own AS o
       WHERE o.writes OR o.record_id IN (SELECT r.record_id FROM restored AS r)
       UNION ALL
      SELECT f.record_id, pg_catalog.to_jsonb(f.fields)
        FROM tenant_guard.import_new_person_restrictions(p_import, ARRAY(
               SELECT pg_catalog.unnest(r.rows) FROM restored AS r)) AS f
       -- A row can name this person and still add somebody else. What it asks for isn't theirs.
       WHERE f.record_id IS NOT NULL) AS k
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(k.asks) AS w (field_key)
   GROUP BY k.record_id;
$function$;

REVOKE ALL ON FUNCTION tenant_guard.import_person_restrictions(public.imports_migration_imports, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_person_restrictions(public.imports_migration_imports, uuid[]) TO tenant_guard;

-- How many people of the file belong to each household of these places, by the key of the household. All rows of a file
-- can name one household, and each row can name its own: a household is always read by the index of the households.
CREATE OR REPLACE FUNCTION tenant_guard.count_household_people(p_import public.imports_migration_imports, p_from bigint, p_to bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
 SET plan_cache_mode TO 'force_generic_plan'
 SET enable_sort TO 'off'
AS $function$
  SELECT pg_catalog.jsonb_object_agg(k.household_key, (
           SELECT pg_catalog.count(DISTINCT coalesce(
                    CASE WHEN h.planned <> 'new' THEN h.record_id::text END, h.row_number::text))
             FROM (
               SELECT s.planned, s.record_id, s.row_number
                 FROM public.imports_migration_staged_rows AS s
                WHERE s.tenant_id = p_import.tenant_id
                  AND s.environment = p_import.environment
                  AND s.import_id = p_import.id
                  AND s.plan_revision = p_import.plan_revision
                  AND s.household_key BETWEEN k.household_key AND k.household_key
                  AND s.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')
                ORDER BY s.household_key OFFSET 0) AS h))
    FROM (
      SELECT DISTINCT r.household_key
        FROM (
          SELECT s.household_key
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = p_import.tenant_id
             AND s.environment = p_import.environment
             AND s.import_id = p_import.id
             AND s.plan_revision = p_import.plan_revision
             AND s.position > p_from
             AND s.position <= p_to
             AND s.household_key IS NOT NULL
           ORDER BY s.position OFFSET 0) AS r) AS k;
$function$;

REVOKE ALL ON FUNCTION tenant_guard.count_household_people(public.imports_migration_imports, bigint, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.count_household_people(public.imports_migration_imports, bigint, bigint) TO tenant_guard;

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
           NULLIF(p.content::jsonb #> '{use,replace}', '[]'::jsonb) AS replaced,
           NULLIF(p.content::jsonb #> '{use,clear}', '[]'::jsonb) AS cleared,
           coalesce(p.content::jsonb #> '{use,clear}' ?| p_left_out_fields, false) AS leaves_out_clear,
           -- What each path below compares with is the same for every row, so it is put together once.
           pg_catalog.jsonb_build_object(
             'emails', tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['email']) - p_left_out_fields) AS looks_at,
           pg_catalog.jsonb_build_object('out', pg_catalog.to_jsonb(p_left_out_fields)) AS leaves_out,
           pg_catalog.jsonb_build_object(
             'out', pg_catalog.to_jsonb(p_left_out_fields)
                    || tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_id'])) AS leaves_out_alone
      FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = p_import.tenant_id
       AND p.environment = p_import.environment
       AND p.import_id = p_import.id
       AND p.revision = p_import.plan_revision
  ), stays_archived AS MATERIALIZED (
    SELECT w.record_id
      FROM tenant_guard.import_person_restrictions(p_import, CASE WHEN pg_catalog.cardinality(p_left_out_fields) > 0 THEN ARRAY(
             SELECT DISTINCT r.record_id
               FROM public.imports_migration_staged_rows AS r
              WHERE r.tenant_id = p_import.tenant_id
                AND r.environment = p_import.environment
                AND r.import_id = p_import.id
                AND r.plan_revision = p_import.plan_revision
                AND r.planned = 'fill_in'
                AND r.reason_code = 'archived_by_import'
                AND r.decision = 'use_match') END) AS w
     WHERE w.fields && p_left_out_fields
  ), not_added AS MATERIALIZED (
    -- Nobody is added when one of their rows asks for a restriction that may not be written.
    SELECT DISTINCT coalesce(r.person_row, r.row_number) AS person
      FROM public.imports_migration_staged_rows AS r
     CROSS JOIN plan
     WHERE pg_catalog.cardinality(p_left_out_fields) > 0
       AND r.tenant_id = p_import.tenant_id
       AND r.environment = p_import.environment
       AND r.import_id = p_import.id
       AND r.plan_revision = p_import.plan_revision
       AND r.planned IN ('new', 'fill_in', 'no_change', 'kept')
       AND (r.content -> 'restrictions') IS DISTINCT FROM '[]'::jsonb
       AND tenant_guard.import_row_restrictions(r.content, plan.restrictions) ?| p_left_out_fields
  ), shared_households AS MATERIALIZED (
    -- More than one person of the file belongs to each of these. A new person counts by the row, anybody else once.
    SELECT h.household_key
      FROM public.imports_migration_staged_rows AS h
     WHERE pg_catalog.cardinality(p_left_out_fields) > 0
       AND h.tenant_id = p_import.tenant_id
       AND h.environment = p_import.environment
       AND h.import_id = p_import.id
       AND h.plan_revision = p_import.plan_revision
       AND h.household_key IS NOT NULL
       AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')
     GROUP BY h.household_key
    HAVING pg_catalog.count(DISTINCT coalesce(
             CASE WHEN h.planned <> 'new' THEN h.record_id::text END, h.row_number::text)) > 1
  ), every_row AS MATERIALIZED (
    SELECT r.row_number, r.planned, r.record_id, r.address_role, r.address_basis, r.relation, r.related_row,
           CASE WHEN plan.emails <> '[]'::jsonb THEN (
             -- Printable non-space ASCII survives both normalizations unchanged.
             SELECT CASE WHEN m.raw_email IS NULL THEN NULL
                         WHEN m.raw_email COLLATE "C" ~ '^[!-~]+$' THEN pg_catalog.lower(m.raw_email)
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
                            plan.looks_at) ->> 'result' END AS raw_email
                 OFFSET 0) AS m)
           END AS email,
           CASE WHEN NOT plan.lacks_source THEN r.file_source_id END AS file_source_id,
           ((pg_catalog.cardinality(p_left_out_fields) = 0
            -- Most people keep at least one change. That is known sooner than which fields the row names.
            OR (r.planned <> 'new'
                AND NOT coalesce(r.content -> 'restrictions',
                                 tenant_guard.import_row_restrictions(r.content, plan.restrictions)) ?| p_left_out_fields
                AND coalesce(pg_catalog.jsonb_path_exists(
                      r.changes, '$[*] ? (@.kept == false && !(@.field == $out[*]))',
                      CASE WHEN family.alone THEN plan.leaves_out_alone ELSE plan.leaves_out END), false))
            OR (NOT pg_catalog.jsonb_path_query_array(r.content, '$.effects[*].field') ?| p_left_out_fields
                -- A cleared field is no effect of the row. A row that only clears such fields writes nothing.
                AND (r.planned = 'new' OR NOT plan.leaves_out_clear
                     OR coalesce(pg_catalog.jsonb_path_exists(
                          r.changes, '$[*] ? (@.kept == false && !(@.field == $out[*]))',
                          plan.leaves_out), false)))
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
                          AND NOT (family.alone AND plan.households ? (e.item ->> 'field')))))
            -- Somebody can be restored even if no other value of the row may be written.
            OR coalesce(r.reason_code = 'archived_by_import' AND r.decision = 'use_match', false))
            AND (r.reason_code IS DISTINCT FROM 'archived_by_import' OR r.decision IS DISTINCT FROM 'use_match'
                 OR r.record_id NOT IN (SELECT a.record_id FROM stays_archived AS a))
            AND (r.planned <> 'new' OR coalesce(r.person_row, r.row_number) NOT IN (SELECT a.person FROM not_added AS a))
           ) AS is_writable,
           CASE WHEN plan.replaced IS NOT NULL OR plan.cleared IS NOT NULL THEN found.fields END AS marked_fields
      FROM public.imports_migration_staged_rows AS r
     CROSS JOIN plan
     CROSS JOIN LATERAL (
       -- The changes of a row are long, so they are read once for the address and the marked fields.
       SELECT CASE WHEN r.planned <> 'new'
                        AND (plan.replaced IS NOT NULL OR plan.cleared IS NOT NULL OR plan.emails <> '[]'::jsonb)
                   THEN pg_catalog.jsonb_path_query_array(
                r.changes,
                '$[*] ? (@.kept == false && (@.replaces == true || @.clears == true || @.field == $emails[*])).field',
                plan.looks_at) END AS fields
       OFFSET 0) AS found
     CROSS JOIN LATERAL (
       SELECT r.household_key IS NOT NULL
          AND pg_catalog.cardinality(p_left_out_fields) > 0
          AND NOT EXISTS (
            SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
             WHERE plan.seconds ? (e.item ->> 'field')
               AND NOT (e.item ->> 'field' = ANY (p_left_out_fields)))
          AND r.household_key NOT IN (SELECT h.household_key FROM shared_households AS h)
     ) AS family (alone)
     WHERE r.tenant_id = p_import.tenant_id
       AND r.environment = p_import.environment
       AND r.import_id = p_import.id
       AND r.plan_revision = p_import.plan_revision
       AND (r.planned IN ('new', 'fill_in')
            OR (r.planned = 'kept' AND r.changes @> '[{"kept": false}]'::jsonb))
  ), added_rows AS MATERIALIZED (
    SELECT pg_catalog.array_agg(e.row_number ORDER BY e.row_number) AS rows
      FROM every_row AS e WHERE e.planned = 'new' AND e.is_writable
  ), ranked AS (
    SELECT e.*, root.earlier, pg_catalog.min(e.row_number) OVER (PARTITION BY root.earlier) AS first_repeat
      FROM every_row AS e
     CROSS JOIN LATERAL (
       SELECT CASE WHEN e.planned = 'new'
                        AND ((e.relation = 'same_source_id' AND e.file_source_id IS NOT NULL)
                          OR (e.relation = 'same_person' AND e.email IS NOT NULL))
                   THEN e.related_row END AS earlier) AS root
     WHERE e.is_writable
  ), planned AS MATERIALIZED (
    SELECT r.row_number, r.planned, r.record_id, r.file_source_id, r.marked_fields,
           CASE WHEN r.address_role IS DISTINCT FROM 'shares' OR r.address_basis = 'in_asym' THEN r.email END AS email
      FROM ranked AS r
     -- The list is read once. As a joined row it could be copied for every row of the file.
     WHERE r.earlier IS NULL OR (r.row_number = r.first_repeat AND
           (SELECT a.rows FROM added_rows AS a)[
             pg_catalog.width_bucket(r.earlier, (SELECT a.rows FROM added_rows AS a))] IS DISTINCT FROM r.earlier)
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
  ), sets AS MATERIALIZED (
    -- Each person counts once, even with several rows. People with the same fields
    -- share a set, so their list of fields only needs to be opened once.
    SELECT (pg_catalog.row_number() OVER ())::integer AS set_id, o.of_rows, pg_catalog.count(*) AS people,
           pg_catalog.array_agg(o.record_id) FILTER (
             WHERE (SELECT plan.cleared IS NOT NULL FROM plan)
               AND pg_catalog.cardinality(p_left_out_fields) = 0 AND p_import.confirmed_at IS NULL) AS ids
      FROM (
        SELECT d.record_id, pg_catalog.array_agg(d.marked_fields) AS of_rows
          FROM planned AS d
         WHERE d.marked_fields <> '[]'::jsonb
         GROUP BY d.record_id) AS o
     GROUP BY o.of_rows
  ), marked AS MATERIALIZED (
    SELECT f.field, coalesce(n.people, 0) AS people, n.set_ids
      FROM plan
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(
             coalesce(plan.replaced, '[]'::jsonb) || coalesce(plan.cleared, '[]'::jsonb)) AS f (field)
      LEFT JOIN (
        SELECT e.field, pg_catalog.sum(p.people)::bigint AS people,
               pg_catalog.array_agg(p.set_id) FILTER (WHERE p.ids IS NOT NULL) AS set_ids
          FROM sets AS p
         CROSS JOIN LATERAL (
           SELECT DISTINCT k.field
             FROM pg_catalog.unnest(p.of_rows) AS r (fields)
            CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(r.fields) AS k (field)) AS e
         GROUP BY e.field) AS n ON n.field = f.field
     WHERE NOT (f.field = ANY (p_left_out_fields))
  ), targets AS MATERIALIZED (
    -- These set numbers only group fields in this query. A decision can split a set
    -- without changing who loses a particular field. Compare only the sorted UUIDs.
    SELECT m.set_ids, (
             SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.string_agg(
                      pg_catalog.uuid_send(t.person), ''::bytea ORDER BY t.person)), 'hex')
               FROM pg_catalog.unnest(m.set_ids) AS pick (set_id)
               JOIN sets AS s ON s.set_id = pick.set_id
              CROSS JOIN LATERAL pg_catalog.unnest(s.ids) AS t (person)) AS fingerprint
      FROM (SELECT DISTINCT k.set_ids FROM marked AS k CROSS JOIN plan
             WHERE k.set_ids IS NOT NULL AND plan.cleared ? k.field) AS m
  ), clears AS (
    SELECT k.field, k.people, t.fingerprint,
           CASE WHEN c.people #>> ARRAY['clear_targets', k.field, 'fingerprint'] = t.fingerprint
                THEN c.people #> ARRAY['clear_targets', k.field, 'revision']
                ELSE pg_catalog.to_jsonb(p_import.revision) END AS changed_at
      FROM marked AS k CROSS JOIN plan
      LEFT JOIN targets AS t ON t.set_ids = k.set_ids
      LEFT JOIN public.imports_migration_review_counts AS c
        ON c.tenant_id = p_import.tenant_id AND c.environment = p_import.environment
       AND c.import_id = p_import.id AND c.plan_revision = p_import.plan_revision
       AND c.revision BETWEEN p_import.revision - 1 AND p_import.revision
     WHERE plan.cleared ? k.field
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
         SELECT CASE WHEN plan.replaced IS NOT NULL THEN pg_catalog.jsonb_build_object(
                       'replaces', coalesce((SELECT pg_catalog.jsonb_object_agg(k.field, k.people)
                                              FROM marked AS k WHERE plan.replaced ? k.field), '{}'::jsonb))
                     ELSE '{}'::jsonb END
             || CASE WHEN plan.cleared IS NOT NULL THEN (
                       SELECT pg_catalog.jsonb_build_object(
                         'clears', coalesce(pg_catalog.jsonb_object_agg(k.field, k.people), '{}'::jsonb),
                         'clear_targets', coalesce(pg_catalog.jsonb_object_agg(k.field, pg_catalog.jsonb_build_object(
                           'fingerprint', k.fingerprint, 'revision', k.changed_at)), '{}'::jsonb))
                         FROM clears AS k)
                     ELSE '{}'::jsonb END
           FROM plan), '{}'::jsonb);
$function$;

CREATE OR REPLACE FUNCTION public.decide_import_review_rows(p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_choice text, p_reason_code text, p_rows jsonb, p_seen_decision integer, p_skip_changed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
 SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'imports: the assignment is not known' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.decide_import_review_rows(v_tenant, p_membership_id, p_actor_user_id, p_operation_id, p_import_id, p_plan_revision, p_choice, p_reason_code, p_rows, p_seen_decision, p_skip_changed);
END;
$function$;

ALTER FUNCTION public.finish_import_plan(uuid, bigint) SET statement_timeout TO '60s';

CREATE OR REPLACE FUNCTION private.check_crm_people(p_tenant_id uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_row record;
  v_item record;
  v_values jsonb;
  v_text text;
  v_refused text[];
  v_given jsonb;
  v_person public.donors%ROWTYPE;
  v_archived boolean;
  v_holders uuid[];
  v_sharers uuid[];
  v_agreeing uuid[];
  v_beside uuid[];
  v_left_out boolean;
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
    SELECT asked.*
      FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS asked (row_number integer, record_id uuid, given jsonb, separate_from uuid[],
                       email_candidates uuid[], marked boolean, record_revision text, restores boolean)
  LOOP
    v_values := private.crm_person_values(v_row.given);

    IF v_values IS NULL THEN
      RAISE EXCEPTION 'crm: the values are not a list of fields' USING ERRCODE = '22023';
    END IF;

    v_given := v_values -> 'person';
    v_refused := ARRAY(SELECT pg_catalog.jsonb_array_elements_text(v_values -> 'refused'));
    v_changes := '[]'::jsonb;
    v_left_out := false;
    v_email := NULL;

    IF v_given ? 'email' THEN
      v_email := private.crm_typed_email(v_row.given);
    END IF;

    SELECT coalesce(pg_catalog.array_agg((known.person).party_id) FILTER (WHERE NOT known.shares), '{}'),
           coalesce(pg_catalog.array_agg((known.person).party_id) FILTER (WHERE known.shares), '{}'),
           coalesce(pg_catalog.array_agg((known.person).party_id) FILTER (WHERE v_row.record_id IS NULL
             AND private.crm_first_name_agrees(
                   private.crm_match_kind(known.person), private.crm_present_name(known.person),
                   v_given ->> 'first_name', v_given ->> 'last_name')), '{}')
      INTO v_holders, v_sharers, v_agreeing
      FROM private.crm_people_at_email(p_tenant_id, v_email) AS known;

    IF v_row.email_candidates IS NOT NULL AND pg_catalog.cardinality(v_refused) = 0
       AND (NOT (v_holders || v_sharers) <@ v_row.email_candidates
            OR NOT v_row.email_candidates <@ (v_holders || v_sharers)
            OR v_row.marked IS DISTINCT FROM EXISTS (
              SELECT FROM public.crm_shared_mailboxes AS m
               WHERE m.tenant_id = p_tenant_id
                 AND m.email_normalized = private.crm_email_key(v_email))) THEN
      RAISE EXCEPTION 'crm: the mailbox changed after the search' USING ERRCODE = 'CRM01';
    END IF;

    IF v_row.record_id IS NULL THEN
      v_beside := private.crm_surviving_people(p_tenant_id, v_row.separate_from);

      -- Without a reviewed list the planner retries only for a single agreeing holder.
      -- With a list, every agreeing person must have been in the search and every sharer
      -- must be covered by the decision. Never retry a row that has a value to correct.
      IF pg_catalog.cardinality(v_refused) = 0 AND (
          (v_row.separate_from IS NULL AND pg_catalog.cardinality(v_holders) = 1
           AND v_holders && v_agreeing)
          OR (v_row.separate_from IS NOT NULL
              AND (NOT v_agreeing <@ v_row.separate_from OR NOT v_sharers <@ v_beside))) THEN
        RAISE EXCEPTION 'crm: a person moved after the search' USING ERRCODE = 'CRM01';
      END IF;

      -- One person of an organization holds an address. Beside a holder whom the search named, the new
      -- person comes without it; the address of anybody else is refused.
      IF pg_catalog.cardinality(v_holders) > 0 THEN
        IF v_holders <@ v_beside THEN
          v_left_out := true;
        ELSE
          v_refused := v_refused || 'email'::text;
        END IF;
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

      IF NOT FOUND OR (v_row.record_revision IS NOT NULL
                       AND private.crm_person_revision(v_person) <> v_row.record_revision) THEN
        RAISE EXCEPTION 'crm: a person moved after the search' USING ERRCODE = 'CRM01';
      END IF;

      -- Nothing is filled in for an archived person, except when the row restores them first.
      v_archived := v_row.restores IS NOT TRUE
        AND (v_person.status IS NOT DISTINCT FROM 'archived' OR EXISTS (
        SELECT FROM public.parties AS p
         WHERE p.tenant_id = p_tenant_id
           AND p.id = v_person.party_id
           AND p.import_archived_at IS NOT NULL));

      IF pg_catalog.cardinality(v_holders) > 0
         AND v_person.email_normalized IS NULL
         AND NOT v_archived
         AND v_person.party_id <> ALL (v_holders || v_sharers) THEN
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
        SELECT given.value ->> 'field' AS field, v_given ->> (given.value ->> 'field') AS value
          FROM pg_catalog.jsonb_array_elements(v_row.given) WITH ORDINALITY AS given (value, place)
         WHERE v_given ? (given.value ->> 'field')
           AND given.value ->> 'field' <> ALL (v_refused)
         ORDER BY given.place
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
          -- A holder includes the survivor of a merged record. Skip a sharer's address
          -- only while it still has a holder. A marker alone does not reserve it.
          IF pg_catalog.cardinality(v_holders) = 0
             OR v_person.party_id <> ALL (v_holders || v_sharers) THEN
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

    v_answers := v_answers || (pg_catalog.jsonb_build_object(
      'row_number', v_row.row_number,
      'refused', (SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT r.field), '[]'::jsonb)
                    FROM pg_catalog.unnest(v_refused) AS r (field)),
      'changes', v_changes)
      || CASE WHEN v_left_out THEN '{"left_out": ["email"]}'::jsonb ELSE '{}'::jsonb END);
  END LOOP;

  RETURN v_answers;
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.decide_import_review_rows(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_choice text, p_reason_code text, p_rows jsonb, p_seen_decision integer, p_skip_changed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
 SET enable_sort TO 'off'
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_on boolean;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_rows integer[];
  v_fit integer[];
  v_pick jsonb;
  v_ids text[];
  v_keys text[];
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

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
    IF v_step.import_id <> v_import.id OR v_step.step <> 'rows_decided' OR EXISTS (
       SELECT FROM public.imports_migration_plan_decisions AS d WHERE d.tenant_id = v_import.tenant_id
        AND d.environment = v_environment AND d.import_id = v_import.id AND d.operation_id = p_operation_id
        AND d.reason_code = 'same_address') THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import),
      'tenant_id', v_import.tenant_id,
      'decided', (
        SELECT pg_catalog.count(*)
          FROM public.imports_migration_plan_decisions AS d
         WHERE d.tenant_id = v_import.tenant_id
           AND d.environment = v_import.environment
           AND d.import_id = v_import.id
           AND d.operation_id = p_operation_id));
  END IF;

  IF v_import.plan_revision IS NULL
     OR v_import.plan_revision IS DISTINCT FROM p_plan_revision
     OR v_import.confirmed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  -- One decision for everybody whom an Import reversal archived. The caller names no rows, only how many it
  -- has read, so none of them is decided alone, and none is decided that nobody has seen.
  IF p_reason_code = 'archived_by_import' THEN
    SELECT pg_catalog.array_agg(s.row_number)
      INTO v_rows
      FROM public.imports_migration_staged_rows AS s
     WHERE s.tenant_id = v_import.tenant_id
       AND s.environment = v_import.environment
       AND s.import_id = v_import.id
       AND s.plan_revision = v_import.plan_revision
       AND s.reason_code = p_reason_code;

    IF (p_choice IN ('use_match', 'leave_out') AND NOT p_skip_changed
        AND p_rows = pg_catalog.to_jsonb(pg_catalog.cardinality(v_rows))) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;
  ELSIF (p_choice IN ('add_as_new', 'use_match', 'leave_out')
      AND pg_catalog.jsonb_typeof(p_rows) = 'array'
      AND pg_catalog.jsonb_array_length(p_rows) BETWEEN 1 AND 10000) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: the decision is not readable' USING ERRCODE = '22023';
  ELSIF pg_catalog.jsonb_typeof(p_rows -> 0) = 'object' THEN
    IF p_choice <> 'use_match' OR p_skip_changed IS NOT FALSE OR pg_catalog.jsonb_array_length(p_rows) <> 1 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;

    v_rows := ARRAY[(p_rows -> 0 ->> 'row')::integer];
    SELECT m.item INTO v_pick
      FROM public.imports_migration_staged_rows AS s
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(s.content -> 'match_options') AS m (item)
     WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
       AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
       AND s.row_number = v_rows[1] AND pg_catalog.cardinality(s.fitted_record_ids) > 1
       AND (m.item ->> 'record_id')::uuid = ANY (s.fitted_record_ids)
       AND m.item ->> 'record_id' = p_rows -> 0 ->> 'record_id';

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;
  ELSE
    SELECT pg_catalog.array_agg(g.item::integer)
      INTO v_rows
      FROM pg_catalog.jsonb_array_elements_text(p_rows) AS g (item);
  END IF;

  SELECT coalesce(pg_catalog.array_agg(f.row_number), '{}')
    INTO v_fit
    FROM (
      SELECT s.row_number
        FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.row_number = ANY (v_rows)
         AND s.reason_code = p_reason_code
         AND (p_choice <> 'use_match' OR (s.record_id IS NOT NULL
              AND (v_pick IS NOT NULL OR pg_catalog.cardinality(s.fitted_record_ids) = 1)))
         AND s.refused_choice IS DISTINCT FROM p_choice
         AND (s.planned = 'needs_decision' OR s.decision IS NOT NULL)
         AND (
           SELECT pg_catalog.max(d.revision)
             FROM public.imports_migration_plan_decisions AS d
            WHERE d.tenant_id = s.tenant_id
              AND d.environment = s.environment
              AND d.import_id = s.import_id
              AND d.plan_revision = s.plan_revision
              AND d.row_number = s.row_number AND d.reason_code <> 'same_address') IS NOT DISTINCT FROM p_seen_decision
       ORDER BY s.row_number OFFSET 0) AS f;

  IF p_skip_changed IS NOT TRUE
     AND pg_catalog.cardinality(v_fit) <> pg_catalog.cardinality(v_rows) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF pg_catalog.cardinality(v_fit) = 0 THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import),
      'tenant_id', v_import.tenant_id, 'decided', 0);
  END IF;

  -- Every line of the decision is checked against its row. Without statistics each check can read the whole file.
  IF pg_catalog.cardinality(v_fit) >= 100 THEN
    PERFORM private.analyze_import_rows_once();
  END IF;

  UPDATE public.imports_migration_staged_rows AS s
     SET decision = p_choice, address_role = NULL, address_revision = NULL, address_basis = NULL,
         record_id = coalesce((v_pick ->> 'record_id')::uuid, s.record_id),
         record_revision = coalesce(v_pick ->> 'record_revision', s.record_revision),
         match_planned = coalesce(v_pick ->> 'match_planned', s.match_planned),
         changes = coalesce(v_pick -> 'changes', s.changes),
         planned = CASE p_choice WHEN 'add_as_new' THEN 'new'
                                 WHEN 'leave_out' THEN 'left_out'
                                 ELSE coalesce(v_pick ->> 'match_planned', s.match_planned) END
    FROM (
      SELECT r.ctid AS place
        FROM public.imports_migration_staged_rows AS r
       WHERE r.tenant_id = v_import.tenant_id AND r.environment = v_import.environment
         AND r.import_id = v_import.id AND r.plan_revision = v_import.plan_revision AND r.row_number = ANY (v_fit)
       ORDER BY r.row_number OFFSET 0) AS f
   WHERE s.ctid = f.place
     AND (s.tenant_id, s.environment, s.import_id, s.plan_revision)
         IS NOT DISTINCT FROM (v_import.tenant_id, v_import.environment, v_import.id, v_import.plan_revision);

  SELECT pg_catalog.array_agg(DISTINCT f.file_source_id) FILTER (WHERE f.file_source_id IS NOT NULL),
         pg_catalog.array_agg(DISTINCT f.address_key) FILTER (WHERE f.address_key IS NOT NULL)
    INTO v_ids, v_keys
    FROM (
      SELECT s.file_source_id, s.address_key
        FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
         AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision AND s.row_number = ANY (v_fit)
       ORDER BY s.row_number OFFSET 0) AS f;

  -- The source IDs are a list and no join: a join can read all decided rows once for each row of the file. Each ID is
  -- looked up in the index of the source IDs: as a mere condition, each row of the file is compared with the whole list.
  v_keys := ARRAY(
    SELECT k.address_key FROM pg_catalog.unnest(v_keys) AS k (address_key)
    UNION
    SELECT f.address_key
      FROM (
        SELECT s.address_key
          FROM public.imports_migration_staged_rows AS s
         WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
           AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision AND s.address_key IS NOT NULL
           AND s.file_source_id = ANY (v_ids)
         ORDER BY s.file_source_id OFFSET 0) AS f);
  IF pg_catalog.cardinality(v_keys) > 0 THEN
    PERFORM tenant_guard.set_address_roles(v_import.tenant_id, v_import.environment, v_import.id,
      v_import.plan_revision, v_keys, v_import.revision + 1, true);
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_plan_decisions (
    tenant_id, environment, import_id, plan_revision, row_number, revision, choice, reason_code,
    actor_id, operation_id, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.plan_revision, d.row_number,
         v_import.revision, p_choice, p_reason_code, v_ctx.actor_id, p_operation_id, 'run_staging'
    FROM pg_catalog.unnest(v_fit) AS d (row_number);

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    'rows_decided', v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import),
    'tenant_id', v_import.tenant_id, 'decided', pg_catalog.cardinality(v_fit));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.record_import_plan_rows(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_rows jsonb)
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
  v_found integer;
  v_same_file boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  IF pg_catalog.jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the rows are not a list' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS g (planned text, held_record_id uuid, held_record_revision text)
     WHERE pg_catalog.num_nonnulls(g.held_record_id, g.held_record_revision)
           <> CASE g.planned WHEN 'held' THEN 2 ELSE 0 END) THEN
    RAISE EXCEPTION 'imports: a held row, and no other row, names the record it is held for'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS g (reason_code text, record_id uuid, fitted_record_ids uuid[])
     WHERE (g.reason_code IS NULL) <> (g.fitted_record_ids IS NULL)
        OR pg_catalog.array_position(g.fitted_record_ids, NULL) IS NOT NULL
        OR (g.record_id IS NOT NULL AND g.record_id <> ALL (g.fitted_record_ids))) THEN
    RAISE EXCEPTION 'imports: an uncertain row, and no other row, names every record it fits'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS g (reason_code text, refused_choice text, left_out_fields jsonb)
     WHERE g.left_out_fields IS NOT NULL
       AND (g.reason_code IS NOT NULL
            AND g.refused_choice IS DISTINCT FROM 'add_as_new'
            AND g.left_out_fields = '["email"]'::jsonb) IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: only a row that can be added as new after a decision names what it leaves out'
      USING ERRCODE = '22023';
  END IF;

  -- The check sends a separate, validated write plan for each usable person.
  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_rows) AS g (
      match_options jsonb, fitted_record_ids uuid[], record_id uuid, record_revision text,
      changes jsonb, match_planned text, planned text)
     WHERE g.match_options IS NOT NULL AND (
       g.planned IS DISTINCT FROM 'needs_decision' OR coalesce(pg_catalog.cardinality(g.fitted_record_ids), 0) < 2
       OR EXISTS (
         SELECT FROM pg_catalog.jsonb_to_recordset(g.match_options)
           AS m (record_id uuid, record_revision text, changes jsonb, match_planned text)
          WHERE (m.record_id = ANY(g.fitted_record_ids) AND m.record_revision <> ''
             AND pg_catalog.jsonb_typeof(m.changes) = 'array'
             AND m.match_planned IN ('no_change', 'fill_in', 'kept')) IS NOT TRUE)
       OR (SELECT pg_catalog.count(DISTINCT m.item ->> 'record_id')
             FROM pg_catalog.jsonb_array_elements(g.match_options) AS m (item))
          <> pg_catalog.jsonb_array_length(g.match_options)
       OR (g.match_planned IS NOT NULL AND NOT EXISTS (
         SELECT FROM pg_catalog.jsonb_array_elements(g.match_options) AS m (item)
          WHERE m.item = pg_catalog.jsonb_build_object(
            'record_id', g.record_id, 'record_revision', g.record_revision,
            'changes', g.changes, 'match_planned', g.match_planned))))) THEN
    RAISE EXCEPTION 'imports: invalid choice of person' USING ERRCODE = '22023';
  END IF;

  -- Such a person comes back only by a decision. So the check can neither plan the row without one nor
  -- offer to add somebody a second time.
  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_rows) AS g (
      planned text, reason_code text, record_id uuid, match_planned text, refused_choice text)
     WHERE g.reason_code = 'archived_by_import'
       AND (g.planned = 'needs_decision' AND g.record_id IS NOT NULL AND g.match_planned = 'fill_in'
            AND g.refused_choice = 'add_as_new') IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: a person whom an Import reversal archived needs a decision' USING ERRCODE = '22023';
  END IF;

  v_from := (v_lease.chunk_key::bigint - 2) * v_lease.chunk_size;

  SELECT p.content::jsonb ->> 'sourceRef' = v_import.file_id::text
         AND old_map.sheet IS NOT DISTINCT FROM current_map.sheet INTO v_same_file
    FROM public.imports_migration_plan_revisions AS p
    JOIN public.imports_migration_mapping_versions AS old_map
      ON old_map.tenant_id = p.tenant_id AND old_map.environment = p.environment
     AND old_map.import_id = p.import_id AND old_map.version = p.mapping_version
    JOIN public.imports_migration_mapping_versions AS current_map
      ON current_map.tenant_id = p.tenant_id AND current_map.environment = p.environment
     AND current_map.import_id = p.import_id AND current_map.version = v_import.mapping_version
   WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
     AND p.import_id = v_import.id AND p.revision = v_import.reviewed_plan_revision;

  WITH given AS (
    SELECT g.*,
           CASE WHEN g.fitted_record_ids IS NOT NULL
                THEN ARRAY(SELECT DISTINCT f.id FROM pg_catalog.unnest(g.fitted_record_ids) AS f (id) ORDER BY f.id)
           END AS fitted
      FROM pg_catalog.jsonb_to_recordset(p_rows) AS g (
             row_number integer, planned text, reason_code text, record_id uuid, record_revision text,
             fitted_record_ids uuid[], matched_by text, match_planned text, changes jsonb, refused_choice text,
             refused_fields jsonb, left_out_fields jsonb, problems jsonb, match_options jsonb, address_claims text[])
  ), asked AS (
    SELECT g.row_number, s.content_key, g.reason_code, m.record_id, m.record_revision, g.fitted, g.refused_choice,
           g.left_out_fields
      FROM given AS g
     CROSS JOIN LATERAL (
       SELECT r.content_key
         FROM public.imports_migration_staged_rows AS r
        WHERE r.tenant_id = v_import.tenant_id
          AND r.environment = v_import.environment
          AND r.import_id = v_import.id
          AND r.plan_revision = v_import.checking_revision
          AND r.row_number BETWEEN g.row_number AND g.row_number
        ORDER BY r.row_number LIMIT 1) AS s
     CROSS JOIN LATERAL (
       SELECT g.record_id, g.record_revision
       UNION ALL
       SELECT o.record_id, o.record_revision
         FROM pg_catalog.jsonb_to_recordset(g.match_options) AS o (record_id uuid, record_revision text)
        WHERE o.record_id <> g.record_id
     ) AS m
     -- Whether to restore somebody is asked again with each check.
     WHERE g.planned = 'needs_decision' AND g.reason_code <> 'archived_by_import'
  ), reviewed AS MATERIALIZED (
    SELECT q.*, b.choice, b.rows_before, n.rows_now
      FROM (SELECT DISTINCT a.content_key, a.reason_code, a.record_id, a.record_revision, a.fitted,
                              a.refused_choice, a.left_out_fields
              FROM asked AS a WHERE v_same_file IS NOT TRUE) AS q
     CROSS JOIN LATERAL (
       SELECT pg_catalog.min(e.decision) AS choice,
              pg_catalog.array_agg(e.row_number ORDER BY e.row_number) AS rows_before
         FROM (
           SELECT r.decision, r.row_number, r.record_id, r.record_revision
             FROM public.imports_migration_staged_rows AS r
            WHERE r.tenant_id = v_import.tenant_id
              AND r.environment = v_import.environment
              AND r.import_id = v_import.id
              AND r.plan_revision = v_import.reviewed_plan_revision
              AND r.content_key BETWEEN q.content_key AND q.content_key
              AND r.reason_code = q.reason_code
              AND r.fitted_record_ids = q.fitted
              AND r.left_out_fields IS NOT DISTINCT FROM q.left_out_fields
            ORDER BY r.content_key OFFSET 0) AS e
       HAVING pg_catalog.bool_and(e.record_id IS NOT DISTINCT FROM q.record_id
                                AND e.record_revision IS NOT DISTINCT FROM q.record_revision)
          AND pg_catalog.count(e.decision) = pg_catalog.count(*)
          AND pg_catalog.min(e.decision) = pg_catalog.max(e.decision)
     ) AS b
     CROSS JOIN LATERAL (
       SELECT pg_catalog.array_agg(w.row_number ORDER BY w.row_number) AS rows_now
         FROM (
           SELECT r.row_number
             FROM public.imports_migration_staged_rows AS r
            WHERE r.tenant_id = v_import.tenant_id
              AND r.environment = v_import.environment
              AND r.import_id = v_import.id
              AND r.plan_revision = v_import.checking_revision
              AND r.content_key BETWEEN q.content_key AND q.content_key
            ORDER BY r.content_key OFFSET 0) AS w
     ) AS n
     WHERE b.choice IS DISTINCT FROM q.refused_choice
       AND pg_catalog.cardinality(b.rows_before) >= pg_catalog.cardinality(n.rows_now)
    UNION ALL
    SELECT a.content_key, a.reason_code, a.record_id, a.record_revision, a.fitted,
           a.refused_choice, a.left_out_fields, e.decision, ARRAY[a.row_number], ARRAY[a.row_number]
      FROM asked AS a
     CROSS JOIN LATERAL (
       SELECT r.content_key, r.reason_code, r.record_id, r.record_revision, r.fitted_record_ids, r.left_out_fields,
              r.decision
         FROM public.imports_migration_staged_rows AS r
        WHERE r.tenant_id = v_import.tenant_id
          AND r.environment = v_import.environment
          AND r.import_id = v_import.id
          AND r.plan_revision = v_import.reviewed_plan_revision
          AND r.row_number BETWEEN a.row_number AND a.row_number
        ORDER BY r.row_number LIMIT 1) AS e
     WHERE v_same_file AND e.content_key = a.content_key
       AND e.reason_code = a.reason_code AND e.record_id IS NOT DISTINCT FROM a.record_id
       AND e.record_revision IS NOT DISTINCT FROM a.record_revision AND e.fitted_record_ids = a.fitted
       AND e.left_out_fields IS NOT DISTINCT FROM a.left_out_fields
       AND e.decision IS NOT NULL AND e.decision IS DISTINCT FROM a.refused_choice
  ), carried AS (
    SELECT a.row_number, r.choice, r.record_id, (
             SELECT d.actor_id
               FROM public.imports_migration_plan_decisions AS d
              WHERE d.tenant_id = v_import.tenant_id
                AND d.environment = v_import.environment
                AND d.import_id = v_import.id
                AND d.plan_revision = v_import.reviewed_plan_revision
                AND d.row_number = r.rows_before[p.place] AND d.reason_code <> 'same_address'
              ORDER BY d.revision DESC
              LIMIT 1) AS actor_id
      FROM reviewed AS r
     CROSS JOIN LATERAL pg_catalog.unnest(r.rows_now) WITH ORDINALITY AS p (row_number, place)
      JOIN asked AS a
        ON a.row_number = p.row_number
       AND a.reason_code = r.reason_code
       AND a.record_id IS NOT DISTINCT FROM r.record_id
       AND a.record_revision IS NOT DISTINCT FROM r.record_revision
       AND a.fitted = r.fitted
       AND a.refused_choice IS NOT DISTINCT FROM r.refused_choice
       AND a.left_out_fields IS NOT DISTINCT FROM r.left_out_fields
  ), changed AS (
    UPDATE public.imports_migration_staged_rows AS s
       SET planned = CASE c.choice WHEN 'add_as_new' THEN 'new'
                                   WHEN 'leave_out' THEN 'left_out'
                                   WHEN 'use_match' THEN coalesce(m.match_planned, g.match_planned)
                                   ELSE g.planned END,
           decision = c.choice, address_claims = g.address_claims,
           reason_code = g.reason_code,
           record_id = coalesce(m.record_id, g.record_id),
           record_revision = coalesce(m.record_revision, g.record_revision),
           fitted_record_ids = g.fitted,
           matched_by = g.matched_by,
           match_planned = coalesce(m.match_planned, g.match_planned),
           changes = coalesce(m.changes, g.changes),
           refused_choice = g.refused_choice,
           refused_fields = g.refused_fields,
           left_out_fields = g.left_out_fields,
           content = CASE WHEN g.planned = 'needs_fixing'
                          THEN s.content || pg_catalog.jsonb_build_object(
                                 'disposition', 'needs_correction', 'effects', '[]'::jsonb,
                                 'cells', s.content -> 'effects', 'problems', g.problems)
                          WHEN g.match_options IS NOT NULL
                          THEN s.content || pg_catalog.jsonb_build_object('match_options', g.match_options)
                          ELSE s.content END
      FROM given AS g
     CROSS JOIN LATERAL (
       SELECT r.ctid AS place
         FROM public.imports_migration_staged_rows AS r
        WHERE r.tenant_id = v_import.tenant_id
          AND r.environment = v_import.environment
          AND r.import_id = v_import.id
          AND r.plan_revision = v_import.checking_revision
          AND r.row_number BETWEEN g.row_number AND g.row_number
          AND r.position > v_from
          AND r.position <= v_from + v_lease.chunk_size
          AND r.planned = 'checking'
        ORDER BY r.row_number LIMIT 1) AS f
      LEFT JOIN carried AS c ON c.row_number = g.row_number
      LEFT JOIN LATERAL pg_catalog.jsonb_to_recordset(g.match_options)
        AS m (record_id uuid, record_revision text, match_planned text, changes jsonb)
        ON m.record_id = c.record_id
     WHERE s.ctid = f.place
       AND (s.tenant_id, s.environment, s.import_id, s.plan_revision)
           IS NOT DISTINCT FROM (v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision)
    RETURNING s.row_number
  ), kept AS (
    INSERT INTO public.imports_migration_plan_decisions (
      tenant_id, environment, import_id, plan_revision, row_number, revision, choice, reason_code,
      actor_id, operation_id, carried_from, retention_class
    )
    SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision, c.row_number,
           v_import.revision, c.choice, g.reason_code, c.actor_id, v_import.checking_operation_id,
           v_import.reviewed_plan_revision, 'run_staging'
      FROM carried AS c
      JOIN given AS g ON g.row_number = c.row_number
      JOIN changed AS w ON w.row_number = c.row_number
  )
  SELECT pg_catalog.count(*) INTO v_found FROM changed;

  IF v_found <> pg_catalog.jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'imports: a row is not in this chunk of the plan' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.relate_source_rows(v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision,
      ARRAY(SELECT g.row_number FROM pg_catalog.jsonb_to_recordset(p_rows) AS g (row_number integer)));

  INSERT INTO public.imports_migration_held_rows (
    tenant_id, environment, import_id, plan_revision, row_number, record_id, record_revision, state,
    prepared_by, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision, g.row_number,
         g.held_record_id, g.held_record_revision, 'held', v_import.checking_profile_id, 'run_staging'
    FROM pg_catalog.jsonb_to_recordset(p_rows)
           AS g (row_number integer, planned text, held_record_id uuid, held_record_revision text)
   WHERE g.planned = 'held';

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'tenant_id', v_import.tenant_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_chunk(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET enable_sort TO 'off'
 SET jit TO 'off'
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
  v_asked_for jsonb;
  v_households jsonb;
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

  -- Once for each person of the batch: one person can have thousands of rows.
  SELECT pg_catalog.jsonb_object_agg(w.record_id, w.fields)
    INTO v_asked_for
    FROM tenant_guard.import_person_restrictions(v_import, ARRAY(
      SELECT DISTINCT b.record_id
        FROM (
          SELECT s.record_id, s.reason_code, s.decision
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND s.position > v_from
             AND s.position <= v_from + v_lease.chunk_size
           ORDER BY s.position OFFSET 0) AS b
       WHERE b.reason_code = 'archived_by_import' AND b.decision = 'use_match')) AS w;

  SELECT coalesce(v_asked_for, '{}'::jsonb) || coalesce(pg_catalog.jsonb_object_agg(w.row_number, w.fields), '{}'::jsonb)
    INTO v_asked_for
    FROM tenant_guard.import_new_person_restrictions(v_import, ARRAY(
      SELECT b.row_number
        FROM (
          SELECT s.row_number, s.planned
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND s.position > v_from
             AND s.position <= v_from + v_lease.chunk_size
           ORDER BY s.position OFFSET 0) AS b
       WHERE b.planned = 'new')) AS w;

  v_households := tenant_guard.count_household_people(v_import, v_from, v_from + v_lease.chunk_size);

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
    'clears_confirmed', CASE WHEN v_content #> '{use,clear}' IS NOT NULL
                             THEN tenant_guard.import_clears_confirmed(v_import) END,
    'lost_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(l.field_key ORDER BY l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id
         AND l.reason_code = 'right_ended'
         AND l.run_revision = v_run),
    -- Only the first batch after a resume can hold a person whom an earlier run had already
    -- written without one of these fields, and whose answer it had lost. Which run gave that batch
    -- out isn't stored, so the losses of every earlier run count: a complete person can be called
    -- unfinished then, but an unfinished one never complete.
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
                    WHERE NOT (e.item ->> 'field' = ANY (v_left_out))) || (
                   SELECT coalesce(pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object('field', w.field_key, 'value', 'yes')), '[]'::jsonb)
                     FROM pg_catalog.unnest(others.fields) AS w (field_key)
                    WHERE NOT (w.field_key = ANY (v_left_out))),
                 'withheld', (
                   SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT w.field_key), '[]'::jsonb)
                     FROM (SELECT e.item ->> 'field'
                             FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
                            UNION ALL
                           SELECT pg_catalog.unnest(others.fields)) AS w (field_key)
                    WHERE w.field_key = ANY (v_left_out)),
                 'withheld_restrictions', (
                   SELECT coalesce(pg_catalog.jsonb_agg(w.field_key), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements_text(
                            tenant_guard.import_row_restrictions(s.content, v_restrictions)
                            || pg_catalog.to_jsonb(others.fields)) AS w (field_key)
                    WHERE w.field_key = ANY (v_left_out)),
                 'household_rows', coalesce(v_households -> s.household_key, '0'::jsonb))
               || CASE WHEN s.planned = 'new' THEN '{}'::jsonb
                       ELSE pg_catalog.jsonb_build_object(
                              'record_id', s.record_id,
                              'record_revision', s.record_revision,
                              'fitted_record_ids', s.fitted_record_ids,
                              'changes', (
                                SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                                         'field', c.item -> 'field', 'kept', c.item -> 'kept',
                                         'alreadyRestricted', c.item -> 'alreadyRestricted',
                                         'replaces', c.item -> 'replaces', 'clears', c.item -> 'clears',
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
                                   AND c.item ->> 'field' = ANY (v_left_out)),
                              'restores', coalesce(
                                s.reason_code = 'archived_by_import' AND s.decision = 'use_match', false)) END END
               ORDER BY s.position), '[]'::jsonb)
        FROM (
          SELECT p.*
            FROM public.imports_migration_staged_rows AS p
           WHERE v_import.finished_at IS NULL
             AND p.tenant_id = v_import.tenant_id
             AND p.environment = v_import.environment
             AND p.import_id = v_import.id
             AND p.plan_revision = v_import.plan_revision
             AND p.position > v_from
             AND p.position <= LEAST(v_from + v_lease.chunk_size, v_import.handed_out_to)
           ORDER BY p.position OFFSET 0) AS s
       CROSS JOIN LATERAL (
         SELECT ARRAY(
           SELECT w.field_key
             FROM pg_catalog.jsonb_array_elements_text(
                    CASE WHEN s.planned = 'new' THEN v_asked_for -> s.row_number::text
                         WHEN s.reason_code = 'archived_by_import' AND s.decision = 'use_match'
                         THEN v_asked_for -> s.record_id::text END) AS w (field_key)
            WHERE NOT tenant_guard.import_row_restrictions(s.content, v_restrictions) ? w.field_key
            ORDER BY w.field_key) AS fields) AS others
       WHERE (s.planned IN ('new', 'fill_in')
              OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
         AND (
           SELECT 1
             FROM public.imports_migration_row_outcomes AS o
            WHERE o.tenant_id = s.tenant_id
              AND o.environment = s.environment
              AND o.import_id = s.import_id
              AND o.row_number BETWEEN s.row_number AND s.row_number
            ORDER BY o.row_number LIMIT 1) IS NULL));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_people_restrictions(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_people uuid[], p_row_numbers integer[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,
    CASE WHEN 'imports.prepare' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))
         THEN 'imports.prepare' ELSE 'imports.view' END);

  IF (pg_catalog.cardinality(p_people) <= 1000 AND pg_catalog.cardinality(p_row_numbers) <= 1000) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: ask about at most 1000 people and 1000 rows at once' USING ERRCODE = '22023';
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id FOR SHARE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'row', w.row_number, 'restrictions', w.fields) ORDER BY w.row_number), '[]'::jsonb)
        FROM tenant_guard.import_new_person_restrictions(v_import, p_row_numbers) AS w
       WHERE w.record_id IS NULL),
    'people', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_id', person.id,
               'restrictions', coalesce(w.fields, '{}'),
               'restored_in', e.rows) ORDER BY person.id), '[]'::jsonb)
        FROM (SELECT DISTINCT asked.id FROM pg_catalog.unnest(p_people) AS asked (id)) AS person
        LEFT JOIN tenant_guard.import_person_restrictions(v_import, p_people) AS w ON w.record_id = person.id
       CROSS JOIN LATERAL (
         SELECT ARRAY(
           SELECT e.row_number
             FROM public.imports_migration_import_effects AS e
            WHERE e.tenant_id = v_import.tenant_id
              AND e.environment = v_import.environment
              AND e.import_id = v_import.id
              AND e.record_id = person.id
              AND e.kind = 'person_unarchived'
            ORDER BY e.row_number) AS rows) AS e
       WHERE w.fields IS NOT NULL OR e.rows <> '{}'));
END;
$function$;

REVOKE ALL ON FUNCTION tenant_guard.read_import_people_restrictions(uuid, uuid, uuid, uuid, integer, uuid[], integer[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_people_restrictions(uuid, uuid, uuid, uuid, integer, uuid[], integer[]) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.read_import_people_restrictions(p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_people uuid[], p_row_numbers integer[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'imports: the assignment is not known' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.read_import_people_restrictions(
    v_tenant, p_membership_id, p_actor_user_id, p_import_id, p_plan_revision, p_people, p_row_numbers);
END;
$function$;

REVOKE ALL ON FUNCTION public.read_import_people_restrictions(uuid, uuid, uuid, integer, uuid[], integer[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_people_restrictions(uuid, uuid, uuid, integer, uuid[], integer[]) TO service_role;

COMMIT;
