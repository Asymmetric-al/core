-- AL-2594 (P30-R03). Takes back what an import changed on people, one page of corrections at a time. The
-- owner of people is asked for every correction in the transaction that stores its outcome. It takes all
-- locks of the page first, in its own order, and compares the last write again under them, so nothing is
-- overwritten that somebody wrote after the page was prepared. No owner is connected yet: both of its
-- functions answer "paused" here, and nothing is corrected. Nothing calls this step before an Import
-- reversal can run.
--
-- Lock order: the caller holds the request, the lease, the organization, the assignment, the import and the
-- attempt. The locks of the owner come last.
--
-- Recovery. A second run stops at CREATE FUNCTION tenant_guard.lock_people_corrections (42723) and changes
-- nothing. This check is true after commit:
-- SELECT to_regprocedure('tenant_guard.correct_people_record(uuid,jsonb)') IS NOT NULL;
-- Down: rollback_20270357367012_al2594_correct_people.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- The owner of people replaces the next two functions when it can correct people. Both run in the caller's
-- transaction, never commit, and raise only for what nobody expects.
--
-- The first one takes every lock for a list of corrections, once and in the owner's own order. It answers
-- "locked", "paused" when the owner is not available, or "authority_lost".
CREATE FUNCTION tenant_guard.lock_people_corrections(p_tenant_id uuid, p_changes jsonb)
 RETURNS text
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT 'paused'::text;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.lock_people_corrections(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lock_people_corrections(uuid, jsonb) TO tenant_guard;

-- The second one makes one of these corrections if the import's write is still the last one, and stores the
-- owner's history and receipt with it. It answers {"answer": "applied", "action", "receipt_id"},
-- {"answer": "stays", "code"}, {"answer": "paused"} or {"answer": "authority_lost"}. The same attempt and
-- item get the same answer again, and nothing changes twice. The origin "import_reversal" in the change
-- means that no message is sent and no automation runs because of it. "dispatch_id", "generation" and "token"
-- name the delivery that makes the correction. The kind "person_unarchived" is somebody who was there before the
-- import and whom it restored: only what happened to them after "write_id" keeps them from being archived again.
CREATE FUNCTION tenant_guard.correct_people_record(p_tenant_id uuid, p_change jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_build_object('answer', 'paused');
$function$;
REVOKE ALL ON FUNCTION tenant_guard.correct_people_record(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.correct_people_record(uuid, jsonb) TO tenant_guard;

-- What stood in a field before the write at this row and ordinal. Null when it is no longer stored.
CREATE FUNCTION tenant_guard.earlier_value(p_attempt public.imports_migration_import_reversals, p_place jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
           'state', p.before_state, 'type', p.value_type, 'value', p.before_value, 'write_id', p.before_write_id))
    FROM public.imports_migration_reversal_prior_values AS p
   WHERE p.tenant_id = p_attempt.tenant_id AND p.environment = p_attempt.environment
     AND p.import_id = p_attempt.import_id AND p.row_number = (p_place ->> 0)::integer
     AND p.ordinal = (p_place ->> 1)::smallint;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.earlier_value(public.imports_migration_import_reversals, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.earlier_value(public.imports_migration_import_reversals, jsonb) TO tenant_guard;

-- Stored corrections as their owner gets them: who confirmed and who acts, the delivery, the write that has to
-- be the last one, and the value that stood before. A value that is no longer stored is missing there, and "complete" is
-- false. The owner may answer only "erased" to such a change. Each write is read by its key. Without
-- enable_sort off, the first import of an organization was read whole for every correction until the
-- statistics knew it.
CREATE FUNCTION tenant_guard.reversal_changes(p_attempt public.imports_migration_import_reversals, p_items public.imports_migration_reversal_items[], p_dispatch_request_id uuid, p_fencing_token bigint)
 RETURNS TABLE (item_no bigint, work_rank smallint, action text, complete boolean, change jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET enable_sort TO 'off'
 SET jit TO 'off'
AS $function$
DECLARE
  v_records uuid[];
  v_targets text[];
BEGIN
  SELECT pg_catalog.array_agg(e.record_id ORDER BY i.place),
         pg_catalog.array_agg(tenant_guard.reversal_target(e.kind, e.field_key, e.item_id, e.parent_id) ORDER BY i.place)
    INTO v_records, v_targets
    FROM pg_catalog.generate_subscripts(p_items, 1) AS i (place)
   CROSS JOIN LATERAL (
     SELECT e.record_id, e.kind, e.field_key, e.item_id, e.parent_id
       FROM public.imports_migration_import_effects AS e
      WHERE e.tenant_id = p_attempt.tenant_id AND e.environment = p_attempt.environment
        AND e.import_id = p_attempt.import_id
        AND e.row_number BETWEEN (p_items[i.place]).row_number AND (p_items[i.place]).row_number
        AND e.ordinal = (p_items[i.place]).ordinal
      ORDER BY e.row_number LIMIT 1) AS e;

  RETURN QUERY
  SELECT i.item_no, i.work_rank, i.action,
         NOT u.broken AND (u.earlier ? 'before') = (v.before IS NOT NULL) AND (u.earlier ? 'main') = (v.main IS NOT NULL)
           AND v.all_ended,
         u.unit - 'before' || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
           'origin', 'import_reversal', 'import_id', p_attempt.import_id, 'reversal_id', p_attempt.reversal_id,
           'item_no', i.item_no, 'confirmed_by', p_attempt.confirmed_by, 'acting_user', p_attempt.acting_user,
           'acting_profile', p_attempt.acting_profile, 'acting_assignment', p_attempt.acting_assignment,
           'dispatch_id', p_dispatch_request_id, 'generation', p_attempt.generation, 'token', p_fencing_token,
           'before', v.before,
           'main', CASE WHEN u.unit ? 'main' THEN pg_catalog.jsonb_build_object(
             'write_id', u.unit -> 'main' -> 'write_id', 'before', v.main) END,
           'ended', v.ended))
    FROM tenant_guard.reversal_units(p_attempt, v_records, v_targets) AS u
   CROSS JOIN LATERAL pg_catalog.unnest(p_items[u.place::integer : u.place::integer]) AS i
   CROSS JOIN LATERAL (
     SELECT tenant_guard.earlier_value(p_attempt, u.earlier -> 'before') AS before,
            tenant_guard.earlier_value(p_attempt, u.earlier -> 'main') AS main,
            coalesce(pg_catalog.bool_and(w.before IS NOT NULL), true) AS all_ended,
            pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'item_id', e.line -> 'item_id', 'write_id', e.line -> 'write_id', 'before', w.before) ORDER BY e.place)
              AS ended
       FROM pg_catalog.jsonb_array_elements(u.unit -> 'ended') WITH ORDINALITY AS e (line, place)
      CROSS JOIN LATERAL (
        SELECT tenant_guard.earlier_value(p_attempt, u.earlier -> 'ended' -> (e.place - 1)::integer) AS before) AS w
   ) AS v
   ORDER BY u.place;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_changes(public.imports_migration_import_reversals, public.imports_migration_reversal_items[], uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_changes(public.imports_migration_import_reversals, public.imports_migration_reversal_items[], uuid, bigint)
  TO tenant_guard;

-- Everybody whom the import put into the household, at least one person, is archived by this attempt or belongs
-- to these corrections. People are corrected in the order of their IDs, so the last one is looked at first: as
-- long as anybody of a large household waits, that is mostly one look. Each table is read by its key, one row
-- at a time. With enable_sort off, only the index with the order of ORDER BY can answer. Without that and
-- without statistics, a household of 5,000 people took 18 seconds.
CREATE FUNCTION tenant_guard.household_is_emptied(p_attempt public.imports_migration_import_reversals, p_household uuid, p_with bigint[])
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET enable_sort TO 'off'
 SET jit TO 'off'
AS $function$
  SELECT EXISTS (
           SELECT FROM (
             SELECT FROM public.imports_migration_import_effects AS k
              WHERE k.tenant_id = p_attempt.tenant_id AND k.environment = p_attempt.environment
                AND k.import_id = p_attempt.import_id AND k.kind = 'household_linked'
                AND k.parent_id BETWEEN p_household AND p_household AND k.write_order <= p_attempt.through_write
              ORDER BY k.parent_id LIMIT 1) AS k)
     AND NOT EXISTS (
           SELECT FROM (
             SELECT k.record_id
               FROM public.imports_migration_import_effects AS k
              WHERE k.tenant_id = p_attempt.tenant_id AND k.environment = p_attempt.environment
                AND k.import_id = p_attempt.import_id AND k.kind = 'household_linked'
                AND k.parent_id BETWEEN p_household AND p_household AND k.write_order <= p_attempt.through_write
              ORDER BY k.parent_id DESC, k.record_id DESC
             OFFSET 0) AS k
             LEFT JOIN LATERAL (
               SELECT e.row_number, e.ordinal
                 FROM public.imports_migration_import_effects AS e
                WHERE e.tenant_id = p_attempt.tenant_id AND e.environment = p_attempt.environment
                  AND e.import_id = p_attempt.import_id AND e.record_id BETWEEN k.record_id AND k.record_id
                  AND e.kind IN ('person_created', 'person_unarchived') AND e.write_order <= p_attempt.through_write
                ORDER BY e.record_id, e.write_order DESC
                LIMIT 1) AS e ON true
             LEFT JOIN LATERAL (
               SELECT i.item_no
                 FROM public.imports_migration_reversal_items AS i
                WHERE i.tenant_id = p_attempt.tenant_id AND i.environment = p_attempt.environment
                  AND i.import_id = p_attempt.import_id AND i.reversal_id = p_attempt.reversal_id
                  AND i.row_number BETWEEN e.row_number AND e.row_number AND i.ordinal = e.ordinal
                ORDER BY i.row_number LIMIT 1) AS i ON true
             LEFT JOIN LATERAL (
               SELECT true AS archived
                 FROM public.imports_migration_reversal_outcomes AS o
                WHERE o.tenant_id = p_attempt.tenant_id AND o.environment = p_attempt.environment
                  AND o.import_id = p_attempt.import_id AND o.reversal_id = p_attempt.reversal_id
                  AND o.item_no BETWEEN i.item_no AND i.item_no AND o.code = 'person_archived'
                ORDER BY o.item_no LIMIT 1) AS a ON true
            WHERE NOT coalesce(a.archived, i.item_no = ANY (p_with), false));
$function$;
REVOKE ALL ON FUNCTION tenant_guard.household_is_emptied(public.imports_migration_import_reversals, uuid, bigint[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.household_is_emptied(public.imports_migration_import_reversals, uuid, bigint[])
  TO tenant_guard;

-- The households that this import created and that are empty once this page is done, as far as they wait for
-- their outcome and don't belong to the page themselves. The households of the page lead, and every other
-- table is read by its key, one row at a time: without statistics the planner otherwise starts from all items
-- of the attempt.
CREATE FUNCTION tenant_guard.waiting_households(p_attempt public.imports_migration_import_reversals, p_items public.imports_migration_reversal_items[])
 RETURNS public.imports_migration_reversal_items[]
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET enable_sort TO 'off'
 SET jit TO 'off'
AS $function$
  WITH h AS MATERIALIZED (
      SELECT DISTINCT k.parent_id
        FROM pg_catalog.unnest(p_items) AS n
       CROSS JOIN LATERAL (
         SELECT e.record_id
           FROM public.imports_migration_import_effects AS e
          WHERE e.tenant_id = p_attempt.tenant_id AND e.environment = p_attempt.environment
            AND e.import_id = p_attempt.import_id AND e.row_number BETWEEN n.row_number AND n.row_number
            AND e.ordinal = n.ordinal
          ORDER BY e.row_number LIMIT 1) AS e
       CROSS JOIN LATERAL (
         SELECT k.parent_id
           FROM (
             SELECT k.kind, k.parent_id
               FROM public.imports_migration_import_effects AS k
              WHERE k.tenant_id = p_attempt.tenant_id AND k.environment = p_attempt.environment
                AND k.import_id = p_attempt.import_id
                AND k.record_id BETWEEN e.record_id AND e.record_id
                AND k.write_order <= p_attempt.through_write
              ORDER BY k.record_id
             OFFSET 0) AS k
          WHERE k.kind = 'household_linked') AS k
       WHERE n.action = 'archive_person')
  SELECT coalesce(pg_catalog.array_agg(w.i ORDER BY (w.i).item_no), ARRAY[]::public.imports_migration_reversal_items[])
    FROM h
   CROSS JOIN LATERAL (
     SELECT c.row_number, c.ordinal
       FROM public.imports_migration_import_effects AS c
      WHERE c.tenant_id = p_attempt.tenant_id AND c.environment = p_attempt.environment
        AND c.import_id = p_attempt.import_id AND c.kind = 'household_created'
        AND c.item_id BETWEEN h.parent_id AND h.parent_id AND c.write_order <= p_attempt.through_write
      ORDER BY c.item_id LIMIT 1) AS c
   CROSS JOIN LATERAL (
     SELECT i, (SELECT EXISTS (
                  SELECT FROM public.imports_migration_reversal_outcomes AS o
                   WHERE o.tenant_id = i.tenant_id AND o.environment = i.environment AND o.import_id = i.import_id
                     AND o.reversal_id = i.reversal_id AND o.item_no BETWEEN i.item_no AND i.item_no
                   ORDER BY o.item_no LIMIT 1)) AS done
       FROM public.imports_migration_reversal_items AS i
      WHERE i.tenant_id = p_attempt.tenant_id AND i.environment = p_attempt.environment
        AND i.import_id = p_attempt.import_id AND i.reversal_id = p_attempt.reversal_id
        AND i.row_number BETWEEN c.row_number AND c.row_number AND i.ordinal = c.ordinal AND i.bucket = 'now'
      ORDER BY i.row_number LIMIT 1) AS w
   WHERE NOT w.done
     AND (w.i).item_no <> ALL (ARRAY(SELECT n.item_no FROM pg_catalog.unnest(p_items) AS n))
     AND tenant_guard.household_is_emptied(
           p_attempt, h.parent_id, ARRAY(SELECT n.item_no FROM pg_catalog.unnest(p_items) AS n));
$function$;
REVOKE ALL ON FUNCTION tenant_guard.waiting_households(public.imports_migration_import_reversals, public.imports_migration_reversal_items[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.waiting_households(public.imports_migration_import_reversals, public.imports_migration_reversal_items[])
  TO tenant_guard;

-- Makes one correction, or learns why it stays, and stores that once. A household stays as long as one of its
-- members does. IMR01 carries the answer of an owner who can't go on, and the caller takes the whole page back.
CREATE FUNCTION tenant_guard.correct_reversal_item(p_attempt public.imports_migration_import_reversals, p_item_no bigint, p_action text, p_complete boolean, p_change jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_answer jsonb;
  v_code text;
  v_fits boolean;
BEGIN
  IF p_action = 'archive_household'
     AND NOT tenant_guard.household_is_emptied(p_attempt, (p_change ->> 'item_id')::uuid, '{}') THEN
    v_code := 'member_remains';
  ELSE
    v_answer := tenant_guard.correct_people_record(p_attempt.tenant_id, p_change);
    IF v_answer IN ('{"answer": "paused"}'::jsonb, '{"answer": "authority_lost"}'::jsonb) THEN
      RAISE EXCEPTION USING ERRCODE = 'IMR01', MESSAGE = v_answer ->> 'answer';
    END IF;

    IF v_answer ->> 'answer' = 'stays' THEN
      v_code := v_answer ->> 'code';
      v_fits := v_answer - ARRAY['answer', 'code'] = '{}'::jsonb
        AND (SELECT d.bucket = 'stays' FROM tenant_guard.reversal_decision(p_change ->> 'target', v_code) AS d);
    ELSIF v_answer ->> 'answer' = 'applied' THEN
      v_code := v_answer ->> 'action';
      v_fits := v_answer - ARRAY['answer', 'action', 'receipt_id'] = '{}'::jsonb
        AND pg_catalog.pg_input_is_valid(v_answer ->> 'receipt_id', 'uuid')
        AND v_code = CASE p_action WHEN 'restore' THEN 'restored' WHEN 'remove' THEN 'removed'
                       WHEN 'archive_person' THEN 'person_archived' WHEN 'archive_household' THEN 'household_archived' END;
    END IF;
    IF v_fits IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: the answer of the owner does not fit the correction' USING ERRCODE = '22023';
    END IF;
    IF v_code <> 'erased' AND p_complete IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: an earlier value is no longer stored' USING ERRCODE = '55000';
    END IF;
  END IF;

  INSERT INTO public.imports_migration_reversal_outcomes (
    tenant_id, environment, import_id, reversal_id, item_no, generation, chunk, actor_id, happened_at, code,
    receipt_id, retention_class
  ) VALUES (
    p_attempt.tenant_id, p_attempt.environment, p_attempt.import_id, p_attempt.reversal_id, p_item_no,
    p_attempt.generation, p_attempt.next_chunk, p_attempt.acting_user, pg_catalog.clock_timestamp(), v_code,
    (v_answer ->> 'receipt_id')::uuid, 'run_evidence');
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.correct_reversal_item(public.imports_migration_import_reversals, bigint, text, boolean, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.correct_reversal_item(public.imports_migration_import_reversals, bigint, text, boolean, jsonb)
  TO tenant_guard;

-- The next corrections of a running attempt: fields, details and links first, then people, then households.
-- A household goes in the transaction of its last member, also when its own place comes later. It counts to
-- the size of the page, so that a page never corrects or locks more, and somebody who presses Stop waits for
-- no more than one page. Only a page of one correction takes its household along on top. When the owner can't
-- go on, nothing of the page stays, and the answer is "paused" or "authority_lost".
CREATE FUNCTION tenant_guard.correct_reversal_page(p_attempt public.imports_migration_import_reversals, p_size integer, p_dispatch_request_id uuid, p_fencing_token bigint, OUT interrupted text, OUT last_rank smallint, OUT last_no bigint, OUT examined bigint, OUT applied bigint)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_items public.imports_migration_reversal_items[];
  v_households public.imports_migration_reversal_items[];
  v_count integer;
  v_over integer;
  v_changes jsonb;
  v_locked text;
  v_line record;
BEGIN
  v_items := ARRAY(
    SELECT i
      FROM public.imports_migration_reversal_items AS i
      LEFT JOIN LATERAL (
        SELECT true AS done
          FROM public.imports_migration_reversal_outcomes AS o
         WHERE o.tenant_id = p_attempt.tenant_id AND o.environment = p_attempt.environment
           AND o.import_id = p_attempt.import_id AND o.reversal_id = p_attempt.reversal_id
           AND o.item_no BETWEEN i.item_no AND i.item_no
         ORDER BY o.item_no LIMIT 1) AS o ON true
     WHERE i.tenant_id = p_attempt.tenant_id AND i.environment = p_attempt.environment
       AND i.import_id = p_attempt.import_id AND i.reversal_id = p_attempt.reversal_id AND i.bucket = 'now'
       AND (i.work_rank, i.item_no) > (p_attempt.work_rank, p_attempt.work_no)
       AND o.done IS NULL
     ORDER BY i.work_rank, i.item_no LIMIT p_size);
  IF pg_catalog.cardinality(v_items) = 0 THEN
    RAISE EXCEPTION 'imports: no correction of this attempt is left' USING ERRCODE = '55000';
  END IF;

  -- Each pass takes fewer people, who never touch more households than those before. One pass is enough as
  -- long as nobody belongs to two households of the import.
  LOOP
    v_households := tenant_guard.waiting_households(p_attempt, v_items);
    v_count := pg_catalog.cardinality(v_items);
    v_over := v_count + pg_catalog.cardinality(v_households) - p_size;
    EXIT WHEN v_over <= 0 OR v_count = 1;
    v_items := v_items[1:GREATEST(v_count - v_over, v_count / 2)];
  END LOOP;

  last_rank := (v_items[pg_catalog.cardinality(v_items)]).work_rank;
  last_no := (v_items[pg_catalog.cardinality(v_items)]).item_no;

  -- Only people have an owner who corrects anything.
  IF EXISTS (SELECT FROM pg_catalog.unnest(v_items) AS i WHERE i.family <> 'people') THEN
    interrupted := 'paused';
    RETURN;
  END IF;

  BEGIN
    SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c)) INTO v_changes
      FROM tenant_guard.reversal_changes(
        p_attempt, v_items || v_households, p_dispatch_request_id, p_fencing_token) AS c;

    v_locked := tenant_guard.lock_people_corrections(p_attempt.tenant_id, (
      SELECT pg_catalog.jsonb_agg(c.line -> 'change') FROM pg_catalog.jsonb_array_elements(v_changes) AS c (line)));
    IF v_locked IN ('paused', 'authority_lost') THEN
      RAISE EXCEPTION USING ERRCODE = 'IMR01', MESSAGE = v_locked;
    ELSIF v_locked IS DISTINCT FROM 'locked' THEN
      RAISE EXCEPTION 'imports: the owner does not say whether it holds the corrections' USING ERRCODE = '22023';
    END IF;

    FOR v_line IN
      SELECT c.*
        FROM pg_catalog.jsonb_to_recordset(v_changes) AS c (
          item_no bigint, work_rank smallint, action text, complete boolean, change jsonb)
       ORDER BY c.work_rank, c.item_no
    LOOP
      PERFORM tenant_guard.correct_reversal_item(
        p_attempt, v_line.item_no, v_line.action, v_line.complete, v_line.change);
    END LOOP;
  EXCEPTION WHEN SQLSTATE 'IMR01' THEN
    interrupted := SQLERRM;
    RETURN;
  END;

  SELECT pg_catalog.count(*), pg_catalog.count(o.receipt_id) INTO examined, applied
    FROM public.imports_migration_reversal_outcomes AS o
   WHERE o.tenant_id = p_attempt.tenant_id AND o.environment = p_attempt.environment
     AND o.import_id = p_attempt.import_id AND o.reversal_id = p_attempt.reversal_id
     AND o.generation = p_attempt.generation AND o.chunk = p_attempt.next_chunk;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.correct_reversal_page(public.imports_migration_import_reversals, integer, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.correct_reversal_page(public.imports_migration_import_reversals, integer, uuid, bigint)
  TO tenant_guard;

COMMIT;
