-- Rollback of 20270357366944_al2687_sealed_care_read_audit.sql. Run the rollback of the care readers first.
-- It refuses while a sealed opening is on record: the list it brings back shows
-- every care line to all of Member Care, and so that a sealed case exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.sensitive_read_audit IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM private.sensitive_read_audit AS a
     WHERE a.sensitivity_category = 'care' AND a.origin LIKE 'sealed\_care\_%'
  ) THEN
    RAISE EXCEPTION 'Sealed care openings are on record: this migration cannot be rolled back'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DO $check$
DECLARE
  v_name TEXT;
BEGIN
  SELECT expected.name INTO v_name
    FROM (VALUES
    ('tenant_guard.sealed_care_case(uuid,uuid,integer)', '2b940e557cf82fbe3f49fe30d30ab107'),
    ('tenant_guard.sealed_care_intake(uuid,uuid,integer)', 'c3b7794f46f25f8c0e5652bb717f54a8'),
    ('tenant_guard.open_sealed_care_file(uuid,uuid)', '1e290fe4b6328ec1ae62cdc4d2f7b56a'),
    ('tenant_guard.read_sensitive_reads(uuid,text,timestamptz,uuid,uuid)', '6caf51b08cd79f2520f46313cb30479c')
    ) AS expected (name, body)
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = pg_catalog.to_regprocedure(expected.name)
   WHERE pg_catalog.md5(p.prosrc) IS DISTINCT FROM expected.body
   LIMIT 1;
  IF v_name IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_name;
  END IF;
END
$check$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.sealed_care_case(p_tenant_id uuid, p_case_id uuid, p_before_no integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_standing TEXT;
  v_emergency_id UUID;
  v_opening TEXT;
  v_logged TEXT;
  v_answer JSONB;
  v_entries JSONB;
  v_next INTEGER;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  LOOP
    v_standing := tenant_guard.sealed_care_standing(v_ctx.tenant_id, p_case_id, v_ctx.actor_id);
    v_emergency_id := tenant_guard.sealed_care_open_emergency(v_ctx.tenant_id, p_case_id, v_ctx.actor_id);
    IF v_standing IS NULL OR (v_standing = 'emergency' AND v_emergency_id IS NULL) THEN
      RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
    END IF;

    v_opening := CASE WHEN v_standing = 'emergency' THEN v_emergency_id::TEXT ELSE 'participant' END;
    EXIT WHEN v_opening = v_logged;

    IF v_standing = 'emergency' THEN
      INSERT INTO private.sealed_care_log (tenant_id, case_id, emergency_id, actor_user_id, action)
      VALUES (v_ctx.tenant_id, p_case_id, v_emergency_id, v_ctx.actor_id, 'case_opened_in_emergency');
    ELSE
      INSERT INTO private.sealed_care_log (tenant_id, case_id, actor_user_id, action, opened_on)
      VALUES (
        v_ctx.tenant_id, p_case_id, v_ctx.actor_id, 'case_opened',
        (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::DATE
      )
      ON CONFLICT (tenant_id, case_id, actor_user_id, opened_on) WHERE opened_on IS NOT NULL
      DO NOTHING;
    END IF;

    v_logged := v_opening;
  END LOOP;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', page.id,
             'entry_no', page.entry_no,
             'corrects_no', page.corrects_no,
             'author_name', page.author_name_snapshot,
             'content', page.content,
             'created_at', page.created_at
           ) ORDER BY page.entry_no DESC
         ), '[]'::JSONB),
         CASE WHEN pg_catalog.min(page.entry_no) > 1 THEN pg_catalog.min(page.entry_no) END
    INTO v_entries, v_next
    FROM (
      SELECT en.id, en.entry_no, en.corrects_no, en.author_name_snapshot, en.content, en.created_at
        FROM private.sealed_care_entries AS en
       WHERE en.tenant_id = v_ctx.tenant_id
         AND en.case_id = p_case_id
         AND (p_before_no IS NULL OR en.entry_no < p_before_no)
       ORDER BY en.entry_no DESC
       LIMIT 50
    ) AS page;

  SELECT pg_catalog.jsonb_build_object(
           'id', c.id,
           'personnel_id', c.missionary_id,
           'purpose', c.purpose,
           'created_at', c.created_at,
           'closed_at', c.closed_at,
           'standing', v_standing,
           'can_take_over', v_standing = 'emergency'
             AND tenant_guard.sealed_care_use_to_take_over(c.tenant_id, c.id, v_ctx.actor_id) IS NOT NULL
             AND NOT tenant_guard.sealed_care_has_live_participant(c.tenant_id, c.id, NULL, 'lead'),
           'awaits_review', tenant_guard.sealed_care_awaits_review(c.tenant_id, c.id, v_ctx.actor_id),
           'emergency', (
             SELECT pg_catalog.jsonb_build_object('id', e.id, 'expires_at', e.expires_at)
               FROM private.sealed_care_emergencies AS e
              WHERE e.tenant_id = c.tenant_id AND e.id = v_emergency_id
           ),
           'people', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'user_id', pt.user_id,
                        'name', private.profile_display_name(pt.user_id),
                        'care_role', pt.care_role,
                        'joined_at', pt.joined_at,
                        'has_access', tenant_guard.sealed_care_person_is_live(c.tenant_id, c.missionary_id, pt.user_id),
                        'is_you', pt.user_id = v_ctx.actor_id
                      ) ORDER BY pt.care_role <> 'lead', pt.joined_at, pt.id
                    ), '[]'::JSONB)
               FROM private.sealed_care_participants AS pt
              WHERE pt.tenant_id = c.tenant_id AND pt.case_id = c.id AND pt.left_at IS NULL
           ),
           'emergency_people', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'name', private.profile_display_name(e.user_id),
                        'expires_at', e.expires_at,
                        'is_you', e.user_id = v_ctx.actor_id
                      ) ORDER BY e.expires_at, e.id
                    ), '[]'::JSONB)
               FROM private.sealed_care_emergency_reviews AS r
               JOIN private.sealed_care_emergencies AS e
                 ON e.tenant_id = r.tenant_id AND e.id = r.emergency_id
              WHERE r.tenant_id = c.tenant_id
                AND r.case_id = c.id
                AND e.id = tenant_guard.sealed_care_open_emergency(c.tenant_id, c.id, e.user_id)
                AND tenant_guard.sealed_care_standing(c.tenant_id, c.id, e.user_id) = 'emergency'
           ),
           'entries', v_entries,
           'next_before_no', v_next
         )
    INTO v_answer
    FROM private.sealed_care_cases AS c
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id;

  RETURN v_answer;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.sealed_care_intake(p_tenant_id uuid, p_intake_id uuid, p_before_no integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_standing TEXT;
  v_case_id UUID;
  v_emergency_id UUID;
  v_opening TEXT;
  v_logged TEXT;
  v_messages JSONB;
  v_next INTEGER;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  LOOP
    v_standing := tenant_guard.lock_sealed_care_intake(v_ctx.tenant_id, p_intake_id, v_ctx.actor_id);
    SELECT i.case_id INTO v_case_id
      FROM private.sealed_care_intakes AS i
     WHERE i.tenant_id = v_ctx.tenant_id AND i.id = p_intake_id;
    v_emergency_id := tenant_guard.sealed_care_open_emergency(v_ctx.tenant_id, v_case_id, v_ctx.actor_id);
    IF v_standing = 'emergency' AND v_emergency_id IS NULL THEN
      RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
    END IF;

    v_opening := CASE WHEN v_standing = 'emergency' THEN v_emergency_id::TEXT ELSE 'own' END;
    EXIT WHEN v_opening = v_logged;

    IF v_standing = 'emergency' THEN
      INSERT INTO private.sealed_care_log (tenant_id, intake_id, case_id, emergency_id, actor_user_id, action)
      VALUES (v_ctx.tenant_id, p_intake_id, v_case_id, v_emergency_id, v_ctx.actor_id, 'intake_opened_in_emergency');
    ELSE
      INSERT INTO private.sealed_care_log (tenant_id, intake_id, actor_user_id, action, opened_on)
      VALUES (
        v_ctx.tenant_id, p_intake_id, v_ctx.actor_id, 'intake_opened',
        (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::DATE
      )
      ON CONFLICT (tenant_id, intake_id, actor_user_id, opened_on)
        WHERE intake_id IS NOT NULL AND opened_on IS NOT NULL
      DO NOTHING;
      UPDATE private.sealed_care_intakes AS i
         SET reply_waiting_since = NULL
       WHERE i.tenant_id = v_ctx.tenant_id
         AND i.id = p_intake_id
         AND i.reply_waiting_since IS NOT NULL
         AND p_before_no IS NULL;
    END IF;

    v_logged := v_opening;
  END LOOP;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', page.id,
             'message_no', page.message_no,
             'kind', page.kind,
             'author_name', page.author_name,
             'author_email', page.author_email,
             'text', page.body_text,
             'html', page.body_html,
             'posted_at', page.posted_at,
             'arrived_after', page.arrived_after,
             'was_sent', CASE
               WHEN page.kind = 'reply'
               THEN page.original #>> '{message,delivery_state}' IN ('sent', 'delayed', 'delivered')
             END,
             'file_count', page.file_count,
             'file_names', page.file_names
           ) ORDER BY page.message_no
         ), '[]'::JSONB),
         CASE WHEN pg_catalog.min(page.message_no) > 1 THEN pg_catalog.min(page.message_no) END
    INTO v_messages, v_next
    FROM (
      SELECT m.*
        FROM private.sealed_care_intake_messages AS m
       WHERE m.tenant_id = v_ctx.tenant_id
         AND m.intake_id = p_intake_id
         AND (p_before_no IS NULL OR m.message_no < p_before_no)
       ORDER BY m.message_no DESC
       LIMIT 50
    ) AS page;

  SELECT pg_catalog.jsonb_build_object(
           'id', i.id,
           'subject', i.subject,
           'sender_name', i.sender_name,
           'sender_email', i.sender_email,
           'request', CASE WHEN i.support_record #>> '{conversation,channel}' <> 'email' THEN
             pg_catalog.jsonb_build_object(
               'channel', i.support_record #> '{conversation,channel}',
               'callback', i.support_record #> '{conversation,request_callback}',
               'received_at', i.support_record #> '{conversation,request_received_at}',
               'received_on', i.support_record #> '{conversation,request_received_on}',
               'recorded_at', i.support_record #> '{conversation,created_at}')
           END,
           'transferred_at', i.transferred_at,
           'source', i.source,
           'transferred_by_name', CASE WHEN i.transferred_by IS NOT NULL
                                       THEN private.profile_display_name(i.transferred_by) END,
           'closed_at', i.closed_at,
           'standing', v_standing,
           'case', (
             SELECT pg_catalog.jsonb_build_object('id', c.id, 'personnel_id', c.missionary_id, 'purpose', c.purpose)
               FROM private.sealed_care_cases AS c
              WHERE c.tenant_id = i.tenant_id AND c.id = i.case_id
           ),
           'people', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'user_id', reader.user_id,
                        'name', private.profile_display_name(reader.user_id),
                        'is_you', reader.user_id = v_ctx.actor_id,
                        'until', reader.until
                      ) ORDER BY reader.until NULLS FIRST, reader.since, reader.user_id
                    ), '[]'::JSONB)
               FROM (
                 SELECT r.user_id, r.named_at AS since, NULL::TIMESTAMPTZ AS until
                   FROM private.sealed_care_receivers AS r
                  WHERE i.case_id IS NULL
                    AND r.tenant_id = i.tenant_id
                    AND r.ended_at IS NULL
                    AND tenant_guard.holds_care_access(r.tenant_id, r.user_id)
                 UNION ALL
                 SELECT pt.user_id, pt.joined_at, NULL
                   FROM private.sealed_care_participants AS pt
                   JOIN private.sealed_care_cases AS c
                     ON c.tenant_id = pt.tenant_id AND c.id = pt.case_id
                  WHERE pt.tenant_id = i.tenant_id
                    AND pt.case_id = i.case_id
                    AND pt.left_at IS NULL
                    AND tenant_guard.sealed_care_person_is_live(c.tenant_id, c.missionary_id, pt.user_id)
                 UNION ALL
                 SELECT e.user_id, e.started_at, e.expires_at
                   FROM private.sealed_care_emergency_reviews AS r
                   JOIN private.sealed_care_emergencies AS e
                     ON e.tenant_id = r.tenant_id AND e.id = r.emergency_id
                  WHERE r.tenant_id = i.tenant_id
                    AND r.case_id = i.case_id
                    AND e.id = tenant_guard.sealed_care_open_emergency(r.tenant_id, r.case_id, e.user_id)
                    AND tenant_guard.sealed_care_standing(r.tenant_id, r.case_id, e.user_id) = 'emergency'
               ) AS reader
           ),
           'messages', v_messages,
           'next_before_no', v_next
         )
    INTO v_answer
    FROM private.sealed_care_intakes AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.id = p_intake_id;

  RETURN v_answer;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.open_sealed_care_file(p_tenant_id uuid, p_file_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_file private.sealed_care_files%ROWTYPE;
  v_standing TEXT;
  v_emergency_id UUID;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');

  SELECT f.* INTO v_file
    FROM private.sealed_care_files AS f
   WHERE f.tenant_id = v_ctx.tenant_id AND f.file_id = p_file_id;

  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, v_file.case_id, v_ctx.actor_id) IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  -- The lock the log line takes, taken before the decision: joining and leaving
  -- a case need it FOR UPDATE, so neither can happen until this ends.
  PERFORM 1
     FROM private.sealed_care_cases AS c
    WHERE c.tenant_id = v_ctx.tenant_id AND c.id = v_file.case_id
      FOR KEY SHARE;

  v_standing := tenant_guard.sealed_care_standing(v_ctx.tenant_id, v_file.case_id, v_ctx.actor_id);
  v_emergency_id := tenant_guard.sealed_care_open_emergency(v_ctx.tenant_id, v_file.case_id, v_ctx.actor_id);
  IF v_standing IS NULL OR (v_standing = 'emergency' AND v_emergency_id IS NULL) THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO private.sealed_care_log (tenant_id, case_id, file_id, emergency_id, actor_user_id, action)
  VALUES (
    v_ctx.tenant_id, v_file.case_id, v_file.file_id,
    CASE WHEN v_standing = 'emergency' THEN v_emergency_id END,
    v_ctx.actor_id,
    CASE WHEN v_standing = 'emergency' THEN 'file_opened_in_emergency' ELSE 'file_opened' END
  );

  -- The line can wait for another row, and access can end meanwhile.
  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, v_file.case_id, v_ctx.actor_id) IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'opened', TRUE,
           'file_id', s.id,
           'bucket', s.bucket,
           'object_key', s.object_key,
           'file_name', v_file.file_name,
           'content_type', s.content_type,
           'byte_size', s.byte_size,
           'sha256', s.sha256
         )
    INTO STRICT v_answer
    FROM private.stored_files AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.kind = v_file.kind
     AND s.id = v_file.file_id
     AND s.status = 'ready';

  RETURN v_answer;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_sensitive_reads(
  p_tenant_id UUID,
  p_category TEXT,
  p_before_at TIMESTAMPTZ,
  p_before_id UUID,
  p_grant_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);

  IF (p_category = ANY (ARRAY['security', 'care'])) IS NOT TRUE
     OR (p_grant_id IS NOT NULL AND p_category <> 'security')
     OR (p_before_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'Unknown page of the record' USING ERRCODE = '22023';
  END IF;
  IF p_category = 'security' THEN
    PERFORM tenant_guard.require_security_clearance(v_ctx);
  ELSIF ('care.access' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  RETURN (
    WITH page AS (
      SELECT a.*
        FROM private.sensitive_read_audit AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.sensitivity_category = p_category
         AND (p_grant_id IS NULL OR a.grant_id = p_grant_id)
         AND (p_before_at IS NULL OR (a.read_at, a.id) < (p_before_at, p_before_id))
       ORDER BY a.read_at DESC, a.id DESC
       LIMIT 51
    ), shown AS (
      SELECT p.* FROM page AS p ORDER BY p.read_at DESC, p.id DESC LIMIT 50
    )
    SELECT pg_catalog.jsonb_build_object(
      'has_more', (SELECT pg_catalog.count(*) > 50 FROM page),
      'reads', COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', s.id,
        'read_at', s.read_at,
        'user_id', s.actor_user_id,
        'person_name', private.support_person_name(s.tenant_id, s.actor_user_id),
        'party_id', s.record_ref,
        'action', s.action,
        'access_basis', s.access_basis,
        'grant_id', s.grant_id,
        'reason', s.reason,
        'origin', s.origin
      ) ORDER BY s.read_at DESC, s.id DESC), '[]'::JSONB)
    )
    FROM shown AS s
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_case(UUID, UUID, INTEGER) IS
  'One sealed case for somebody it exists for: who can see it and a page of its entries (AL-2899). Records the opening, and decides again after that write, which can wait. Anybody else gets the answer of an unknown id.';
COMMENT ON FUNCTION tenant_guard.sealed_care_intake(UUID, UUID, INTEGER) IS
  'One handed over conversation for somebody it exists for: who can see it and a page of its messages (AL-2899). Records the opening, and decides again after that write, which can wait. Anybody else gets the answer of an unknown id.';
COMMENT ON FUNCTION tenant_guard.open_sealed_care_file(UUID, UUID) IS
  'Opens one file of a sealed case for somebody the case exists for (AL-2899). Locks the case, decides, records the opening in one line of private.sealed_care_log and nowhere else, and decides again after that write, which can wait. Anybody else gets the answer of an unknown id.';
COMMENT ON FUNCTION tenant_guard.read_sensitive_reads(UUID, TEXT, TIMESTAMPTZ, UUID, UUID) IS
  'The record of sensitive reads, newest first, 50 at a time (AL-2687): security for Security Clearance, care for care.access. Never a value that was read.';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION tenant_guard.record_care_reads(tenant_guard.command_context, UUID[], TEXT);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
