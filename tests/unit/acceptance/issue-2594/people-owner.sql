-- A stand-in for the owner of people. It keeps people in tables of its own and corrects them the way the real
-- owner will have to: every lock of a page first and in one order, the last write compared under these locks,
-- one entry in the history and one receipt for each correction. The check before a page is prepared and the
-- one at the moment of change are the same function.

CREATE SCHEMA people_owner;

CREATE TABLE people_owner.records (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('person', 'household')),
  head_id uuid,
  lifecycle text NOT NULL DEFAULT 'active',
  donor_status text NOT NULL DEFAULT 'active',
  import_archived_at timestamptz,
  erased_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);

-- A field, the tags as one field, and which detail is the main one ("main/phone").
CREATE TABLE people_owner.fields (
  tenant_id uuid NOT NULL,
  record_id uuid NOT NULL,
  field_key text NOT NULL,
  state text NOT NULL CHECK (state IN ('absent', 'null', 'empty', 'value')),
  value_type text,
  value text,
  write_id uuid,
  PRIMARY KEY (tenant_id, record_id, field_key),
  CHECK ((state = 'value') = (value IS NOT NULL) AND (state = 'absent' OR write_id IS NOT NULL))
);

-- Contact details, addresses, list memberships, shared mailboxes and household links, and what no correction
-- may ever touch: restrictions and the evidence of an opt-in.
CREATE TABLE people_owner.details (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  record_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('contact', 'address', 'list', 'mailbox', 'link', 'restriction', 'evidence')),
  field_key text,
  parent_id uuid,
  write_id uuid NOT NULL,
  ended_on text,
  end_write uuid,
  entered_in_error_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);

-- Everything that ever happened to a record. An import and its reversal are named by the import.
CREATE TABLE people_owner.history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL,
  record_id uuid NOT NULL,
  detail_id uuid,
  what text NOT NULL,
  write_id uuid,
  origin text NOT NULL CHECK (origin IN ('staff', 'import', 'import_reversal')),
  actor_id uuid,
  confirmed_by uuid,
  import_id uuid,
  reversal_id uuid,
  item_no bigint
);

CREATE TABLE people_owner.receipts (
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  reversal_id uuid NOT NULL,
  item_no bigint NOT NULL,
  action text NOT NULL,
  dispatch_id uuid NOT NULL,
  generation integer NOT NULL,
  token bigint NOT NULL,
  history_id uuid NOT NULL REFERENCES people_owner.history (id),
  PRIMARY KEY (tenant_id, reversal_id, item_no)
);

-- What the owner is to say instead, to "lock" or to the number of an item.
CREATE TABLE people_owner.told (place text PRIMARY KEY, answer jsonb NOT NULL);

-- What happened to somebody since the import, other than looking at them. What the import itself did, and what
-- its reversal corrected, does not count. Nor does what came before this import restored them.
CREATE FUNCTION people_owner.touched(p_tenant uuid, p_record uuid, p_import uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $$
  SELECT CASE WHEN h.what IN ('merge_source', 'merge_target') THEN 'merged'
              WHEN h.origin = 'import' THEN 'later_import'
              WHEN h.what = 'edit' THEN 'edited'
              -- Whoever confirms a list has given a consent, which is what the person stays for.
              WHEN h.what = 'confirmed' THEN 'consent' ELSE h.what END
    FROM people_owner.history AS h
   WHERE h.tenant_id = p_tenant AND h.record_id = p_record AND h.import_id IS DISTINCT FROM p_import
     AND h.what NOT IN ('existed', 'viewed', 'searched', 'exported', 'open_duplicate')
     AND h.seq > coalesce((
           SELECT max(u.seq) FROM people_owner.history AS u
            WHERE u.tenant_id = p_tenant AND u.record_id = p_record AND u.import_id = p_import
              AND u.what = 'unarchived'), 0)
   ORDER BY h.what NOT IN ('merge_source', 'merge_target'), h.seq
   LIMIT 1;
$$;

-- "p_ahead" asks before anybody confirmed: a household passes when all its members would be archived.
CREATE FUNCTION people_owner.verdict(p_tenant uuid, p_change jsonb, p_ahead boolean)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
AS $$
DECLARE
  v_target text := p_change ->> 'target';
  v_import uuid := (p_change ->> 'import_id')::uuid;
  v_write uuid := (p_change ->> 'write_id')::uuid;
  v_id uuid := (CASE WHEN v_target = 'household' THEN p_change ->> 'item_id' ELSE p_change ->> 'record_id' END)::uuid;
  v_record people_owner.records%ROWTYPE;
  v_field people_owner.fields%ROWTYPE;
  v_detail people_owner.details%ROWTYPE;
  v_main people_owner.fields%ROWTYPE;
BEGIN
  SELECT r.* INTO STRICT v_record FROM people_owner.records AS r WHERE r.tenant_id = p_tenant AND r.id = v_id;
  IF v_record.erased_at IS NOT NULL THEN
    RETURN 'erased';
  ELSIF people_owner.touched(p_tenant, v_id, v_import) = 'merged' THEN
    RETURN 'merged';
  END IF;

  IF v_target IN ('field', 'tags') THEN
    SELECT f.* INTO v_field FROM people_owner.fields AS f
     WHERE f.tenant_id = p_tenant AND f.record_id = v_id
       AND f.field_key = CASE WHEN v_target = 'tags' THEN 'tag' ELSE p_change ->> 'field_key' END;
    RETURN CASE
      WHEN v_field.write_id = v_write THEN 'last_write'
      WHEN v_target = 'tags' THEN 'tags_changed'
      WHEN EXISTS (SELECT FROM people_owner.history AS h
                    WHERE h.write_id = v_field.write_id AND h.origin = 'import' AND h.import_id <> v_import)
        THEN 'later_import'
      ELSE 'edited' END;
  END IF;

  IF v_target IN ('contact', 'address', 'list', 'mailbox', 'link') THEN
    SELECT d.* INTO v_detail FROM people_owner.details AS d
     WHERE d.tenant_id = p_tenant AND d.record_id = v_id AND d.kind = v_target
       AND CASE WHEN v_target = 'mailbox' THEN d.field_key = p_change ->> 'field_key' AND d.write_id = v_write
             ELSE d.id = (p_change ->> 'item_id')::uuid END;
    SELECT f.* INTO v_main FROM people_owner.fields AS f
     WHERE f.tenant_id = p_tenant AND f.record_id = v_id AND f.field_key = 'main/' || v_detail.field_key;

    RETURN CASE
      WHEN (v_detail.write_id = v_write AND v_detail.end_write IS NULL AND v_detail.entered_in_error_at IS NULL)
           IS NOT TRUE THEN 'detail_changed'
      WHEN p_change ? 'main' AND v_main.write_id IS DISTINCT FROM (p_change -> 'main' ->> 'write_id')::uuid
        THEN 'detail_changed'
      WHEN NOT p_change ? 'main' AND v_main.value = v_detail.id::text THEN 'detail_changed'
      WHEN EXISTS (
        SELECT FROM jsonb_array_elements(p_change -> 'ended') AS e (line)
         WHERE NOT EXISTS (
           SELECT FROM people_owner.details AS o
            WHERE o.tenant_id = p_tenant AND o.id = (e.line ->> 'item_id')::uuid
              AND o.end_write = (e.line ->> 'write_id')::uuid AND o.entered_in_error_at IS NULL)) THEN 'detail_changed'
      WHEN EXISTS (SELECT FROM people_owner.history AS h
                    WHERE h.tenant_id = p_tenant AND h.what = 'sent'
                      AND (h.detail_id = v_detail.id OR (v_target = 'link' AND h.record_id = v_detail.parent_id)))
        THEN 'sent'
      WHEN EXISTS (SELECT FROM people_owner.history AS h
                    WHERE h.tenant_id = p_tenant AND h.what = 'confirmed' AND h.detail_id = v_detail.id)
        THEN 'confirmed'
      ELSE 'unused' END;
  END IF;

  IF v_target = 'person' THEN
    RETURN coalesce(people_owner.touched(p_tenant, v_id, v_import), 'untouched');
  END IF;

  RETURN CASE
    WHEN people_owner.touched(p_tenant, v_id, v_import) IS NOT NULL THEN 'household_used'
    WHEN EXISTS (
      SELECT FROM people_owner.details AS d
       WHERE d.tenant_id = p_tenant AND d.kind = 'link' AND d.parent_id = v_id
         AND d.end_write IS NULL AND d.entered_in_error_at IS NULL
         AND NOT EXISTS (SELECT FROM jsonb_array_elements(p_change -> 'members') AS m (line)
                          WHERE (m.line ->> 'link_id')::uuid = d.id)) THEN 'member_remains'
    WHEN EXISTS (
      SELECT FROM jsonb_array_elements(p_change -> 'members') AS m (line)
        JOIN people_owner.records AS r ON r.tenant_id = p_tenant AND r.id = (m.line ->> 'record_id')::uuid
       WHERE CASE WHEN p_ahead THEN people_owner.touched(p_tenant, r.id, v_import) IS NOT NULL OR r.erased_at IS NOT NULL
               ELSE r.import_archived_at IS NULL END) THEN 'member_remains'
    ELSE 'untouched' END;
END;
$$;

-- Every lock of a page, once, people and households together in the order of their IDs.
CREATE FUNCTION people_owner.hold(p_tenant uuid, p_changes jsonb)
 RETURNS text
 LANGUAGE plpgsql
AS $$
DECLARE
  v_ids uuid[];
BEGIN
  IF EXISTS (SELECT FROM people_owner.told AS t WHERE t.place = 'lock') THEN
    RETURN (SELECT t.answer #>> '{}' FROM people_owner.told AS t WHERE t.place = 'lock');
  END IF;

  SELECT array_agg(DISTINCT n.id) INTO v_ids
    FROM jsonb_array_elements(p_changes) AS c (line)
   CROSS JOIN LATERAL (
     SELECT (c.line ->> 'record_id')::uuid AS id
     UNION ALL SELECT (c.line ->> 'item_id')::uuid WHERE c.line ->> 'target' = 'household'
     UNION ALL SELECT (c.line ->> 'parent_id')::uuid WHERE c.line ->> 'target' = 'link'
     UNION ALL SELECT (m.line ->> 'record_id')::uuid FROM jsonb_array_elements(c.line -> 'members') AS m (line)) AS n;
  PERFORM FROM people_owner.records AS r
    WHERE r.tenant_id = p_tenant AND r.id = ANY (v_ids) ORDER BY r.id FOR UPDATE OF r;
  PERFORM set_config('people_owner.held', v_ids::text, true);
  RETURN 'locked';
END;
$$;

CREATE FUNCTION people_owner.correct(p_tenant uuid, p_change jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $$
DECLARE
  v_target text := p_change ->> 'target';
  v_id uuid := (CASE WHEN v_target = 'household' THEN p_change ->> 'item_id' ELSE p_change ->> 'record_id' END)::uuid;
  v_detail uuid := (p_change ->> 'item_id')::uuid;
  v_removed integer;
  v_before jsonb := p_change -> 'before';
  v_action text;
  v_code text;
  v_history uuid;
  v_receipt people_owner.receipts%ROWTYPE;
BEGIN
  IF EXISTS (SELECT FROM people_owner.told AS t WHERE t.place = p_change ->> 'item_no') THEN
    RETURN (SELECT t.answer FROM people_owner.told AS t WHERE t.place = p_change ->> 'item_no');
  END IF;

  SELECT r.* INTO v_receipt FROM people_owner.receipts AS r
   WHERE r.tenant_id = p_tenant AND r.reversal_id = (p_change ->> 'reversal_id')::uuid
     AND r.item_no = (p_change ->> 'item_no')::bigint;
  IF FOUND THEN
    RETURN jsonb_build_object('answer', 'applied', 'action', v_receipt.action, 'receipt_id', v_receipt.id);
  END IF;

  IF (v_id = ANY (current_setting('people_owner.held', true)::uuid[])) IS NOT TRUE THEN
    RAISE EXCEPTION 'people_owner: this record was not locked with its page';
  ELSIF p_change ->> 'origin' IS DISTINCT FROM 'import_reversal' OR p_change ->> 'confirmed_by' IS NULL
        OR p_change ->> 'acting_user' IS NULL THEN
    RAISE EXCEPTION 'people_owner: nobody says who corrects this';
  END IF;

  v_code := people_owner.verdict(p_tenant, p_change, false);
  IF v_code NOT IN ('last_write', 'unused', 'untouched') THEN
    RETURN jsonb_build_object('answer', 'stays', 'code', v_code);
  ELSIF (v_target IN ('field', 'tags') AND v_before IS NULL)
        OR (p_change ? 'main' AND p_change -> 'main' -> 'before' IS NULL)
        OR EXISTS (SELECT FROM jsonb_array_elements(p_change -> 'ended') AS e (line) WHERE e.line -> 'before' IS NULL) THEN
    RAISE EXCEPTION 'people_owner: nobody says what stood before';
  END IF;

  IF v_target IN ('field', 'tags') THEN
    v_action := 'restored';
    UPDATE people_owner.fields AS f
       SET state = v_before ->> 'state', value_type = v_before ->> 'type', value = v_before ->> 'value',
           write_id = (v_before ->> 'write_id')::uuid
     WHERE f.tenant_id = p_tenant AND f.record_id = v_id
       AND f.field_key = CASE WHEN v_target = 'tags' THEN 'tag' ELSE p_change ->> 'field_key' END;
  ELSIF v_target IN ('person', 'household') THEN
    v_action := v_target || '_archived';
    UPDATE people_owner.records AS r
       SET import_archived_at = clock_timestamp(), donor_status = 'archived'
     WHERE r.tenant_id = p_tenant AND r.id = v_id;
  ELSE
    v_action := 'removed';
    UPDATE people_owner.details AS d
       SET entered_in_error_at = clock_timestamp()
     WHERE d.tenant_id = p_tenant AND d.record_id = v_id AND d.kind = v_target
       AND CASE WHEN v_target = 'mailbox'
                THEN d.field_key = p_change ->> 'field_key' AND d.write_id = (p_change ->> 'write_id')::uuid
                ELSE d.id = v_detail END;
    GET DIAGNOSTICS v_removed = ROW_COUNT;
    IF v_removed <> 1 THEN
      RAISE EXCEPTION 'people_owner: one correction removed % details', v_removed;
    END IF;
    UPDATE people_owner.fields AS f
       SET state = m.before ->> 'state', value_type = m.before ->> 'type', value = m.before ->> 'value',
           write_id = (m.before ->> 'write_id')::uuid
      FROM (SELECT p_change -> 'main' -> 'before' AS before) AS m
     WHERE f.tenant_id = p_tenant AND f.record_id = v_id AND p_change ? 'main'
       AND f.field_key = 'main/' || (p_change ->> 'field_key');
    UPDATE people_owner.details AS d
       SET ended_on = e.line -> 'before' ->> 'value', end_write = (e.line -> 'before' ->> 'write_id')::uuid
      FROM jsonb_array_elements(p_change -> 'ended') AS e (line)
     WHERE d.tenant_id = p_tenant AND d.id = (e.line ->> 'item_id')::uuid;
  END IF;

  INSERT INTO people_owner.history (
    tenant_id, record_id, detail_id, what, write_id, origin, actor_id, confirmed_by, import_id, reversal_id, item_no
  ) VALUES (
    p_tenant, v_id, CASE WHEN v_target <> 'household' THEN v_detail END, v_action, NULL, 'import_reversal',
    (p_change ->> 'acting_user')::uuid, (p_change ->> 'confirmed_by')::uuid, (p_change ->> 'import_id')::uuid,
    (p_change ->> 'reversal_id')::uuid, (p_change ->> 'item_no')::bigint
  ) RETURNING id INTO v_history;
  INSERT INTO people_owner.receipts (tenant_id, reversal_id, item_no, action, dispatch_id, generation, token, history_id)
  VALUES (p_tenant, (p_change ->> 'reversal_id')::uuid, (p_change ->> 'item_no')::bigint, v_action,
          (p_change ->> 'dispatch_id')::uuid, (p_change ->> 'generation')::integer, (p_change ->> 'token')::bigint, v_history)
  RETURNING * INTO v_receipt;
  RETURN jsonb_build_object('answer', 'applied', 'action', v_action, 'receipt_id', v_receipt.id);
END;
$$;

-- Everybody else who writes on a person takes the same lock first.
CREATE FUNCTION people_owner.write_field(p_tenant uuid, p_record uuid, p_field text, p_state text, p_type text, p_value text, p_origin text, p_import uuid)
 RETURNS TABLE (write_id uuid, before jsonb)
 LANGUAGE plpgsql
AS $$
DECLARE
  v_write uuid := gen_random_uuid();
  v_before jsonb;
BEGIN
  PERFORM FROM people_owner.records AS r WHERE r.tenant_id = p_tenant AND r.id = p_record FOR UPDATE OF r;
  SELECT jsonb_strip_nulls(jsonb_build_object('state', f.state, 'type', f.value_type, 'value', f.value, 'write_id', f.write_id))
    INTO v_before
    FROM people_owner.fields AS f
   WHERE f.tenant_id = p_tenant AND f.record_id = p_record AND f.field_key = p_field;

  INSERT INTO people_owner.fields AS f (tenant_id, record_id, field_key, state, value_type, value, write_id)
  VALUES (p_tenant, p_record, p_field, p_state, p_type, p_value, v_write)
  ON CONFLICT (tenant_id, record_id, field_key) DO UPDATE
     SET state = EXCLUDED.state, value_type = EXCLUDED.value_type, value = EXCLUDED.value, write_id = EXCLUDED.write_id;
  INSERT INTO people_owner.history (tenant_id, record_id, what, write_id, origin, import_id)
  VALUES (p_tenant, p_record, 'edit', v_write, p_origin, p_import);
  RETURN QUERY SELECT v_write, coalesce(v_before, '{"state": "absent"}'::jsonb);
END;
$$;

-- Whoever joins a household holds it as well, in the order of the IDs, and joins it only while it is there.
CREATE FUNCTION people_owner.add_detail(p_tenant uuid, p_record uuid, p_kind text, p_field text, p_parent uuid, p_import uuid)
 RETURNS people_owner.details
 LANGUAGE plpgsql
AS $$
DECLARE
  v_added people_owner.details%ROWTYPE;
BEGIN
  PERFORM FROM people_owner.records AS r
    WHERE r.tenant_id = p_tenant AND r.id IN (p_record, p_parent) ORDER BY r.id FOR UPDATE OF r;
  IF p_kind = 'link' AND NOT EXISTS (
       SELECT FROM people_owner.records AS r
        WHERE r.tenant_id = p_tenant AND r.id = p_parent AND r.import_archived_at IS NULL) THEN
    RAISE EXCEPTION 'people_owner: nobody joins an archived household';
  END IF;

  INSERT INTO people_owner.details (tenant_id, id, record_id, kind, field_key, parent_id, write_id)
  VALUES (p_tenant, gen_random_uuid(), p_record, p_kind, p_field, p_parent, gen_random_uuid())
  RETURNING * INTO v_added;
  INSERT INTO people_owner.history (tenant_id, record_id, detail_id, what, origin, import_id)
  VALUES (p_tenant, p_record, v_added.id, 'edit', CASE WHEN p_import IS NULL THEN 'staff' ELSE 'import' END, p_import);
  RETURN v_added;
END;
$$;

-- What a job does around one page: it holds the attempt, and stores how far the page came.
CREATE FUNCTION people_owner.run_page(p_tenant uuid, p_reversal uuid, p_size integer)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $$
DECLARE
  v_attempt public.imports_migration_import_reversals%ROWTYPE;
  v_page record;
BEGIN
  PERFORM tenant_guard.enter(p_tenant);
  SELECT a.* INTO STRICT v_attempt FROM public.imports_migration_import_reversals AS a
   WHERE a.reversal_id = p_reversal FOR UPDATE;
  SELECT c.* INTO STRICT v_page FROM tenant_guard.correct_reversal_page(v_attempt, p_size, p_reversal, 1) AS c;
  UPDATE public.imports_migration_import_reversals AS a
     SET version = a.version + 1, next_chunk = a.next_chunk + 1, last_progress_at = clock_timestamp(),
         work_rank = v_page.last_rank, work_no = v_page.last_no, examined = a.examined + v_page.examined,
         applied = a.applied + v_page.applied, skipped = a.skipped + v_page.examined - v_page.applied
   WHERE a.reversal_id = p_reversal AND v_page.interrupted IS NULL;
  RETURN to_jsonb(v_page);
END;
$$;

GRANT USAGE ON SCHEMA people_owner TO tenant_guard;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA people_owner TO tenant_guard;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA people_owner TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.lock_people_corrections(p_tenant_id uuid, p_changes jsonb)
 RETURNS text
 LANGUAGE sql
 SET search_path TO ''
AS $$ SELECT people_owner.hold(p_tenant_id, p_changes); $$;

CREATE OR REPLACE FUNCTION tenant_guard.correct_people_record(p_tenant_id uuid, p_change jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $$ SELECT people_owner.correct(p_tenant_id, p_change); $$;
