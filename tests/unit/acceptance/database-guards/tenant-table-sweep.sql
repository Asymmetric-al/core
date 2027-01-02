-- All objects, grants and rows here belong to the suite's rolled-back transaction.
-- Foreign keys and write triggers must not stand in for a row policy.
-- PostgreSQL refuses ALTER TABLE once the seed has queued a deferred
-- trigger. Disable replica and ALWAYS triggers on those tables up front.
DO $$
DECLARE
  deferred record;
BEGIN
  FOR deferred IN
    SELECT t.tgrelid::regclass AS relation, t.tgname
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
    WHERE t.tgenabled IN ('A','R')
      AND EXISTS (SELECT FROM pg_trigger d WHERE d.tgrelid = t.tgrelid AND d.tgdeferrable)
      AND n.nspname IN ('public','private','authz','platform')
  LOOP
    EXECUTE format('ALTER TABLE %s DISABLE TRIGGER %I', deferred.relation, deferred.tgname);
  END LOOP;
END $$;
SET LOCAL jit = off;

CREATE TEMP TABLE sweep_control (reader name, direction text);
INSERT INTO sweep_control
SELECT r, d FROM unnest(ARRAY['anon', 'authenticated', 'tenant_guard']) r
CROSS JOIN unnest(ARRAY['north', 'south']) d;
ALTER TABLE sweep_control ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_control ON sweep_control FOR SELECT USING (reader = current_user);
GRANT SELECT ON sweep_control TO anon, authenticated, tenant_guard;

CREATE FUNCTION pg_temp.seed_read_controls(home uuid, actor uuid, donation uuid, gift uuid, post uuid, owner_id uuid)
RETURNS void LANGUAGE plpgsql SET session_replication_role = replica AS $$
DECLARE
  params jsonb := '{"payment_intent":"pi_test","cancellation_reason":"abandoned"}';
BEGIN
  UPDATE public.post_fires SET post_id = post, user_id = actor WHERE tenant_id = home;
  UPDATE public.post_prayers SET post_id = post, user_id = actor WHERE tenant_id = home;
  UPDATE public.post_likes SET post_id = post, user_id = actor WHERE tenant_id = home;
  UPDATE private.hidden_guide_invitations SET user_id = actor WHERE tenant_id = home;
  UPDATE public.eve_admin_memory_history SET owner_profile_id = owner_id WHERE tenant_id = home;
  UPDATE public.eve_admin_memory_settings SET owner_profile_id = owner_id WHERE tenant_id = home;
  UPDATE public.member_care_private_notes SET author_user_id = actor WHERE tenant_id = home;
  INSERT INTO public.staged_gifts (id, tenant_id, donation_id, amount, intake_format)
    VALUES (gift, home, gen_random_uuid(), 1, 'legacy_header');
  INSERT INTO public.contribution_correction_requests
    (tenant_id, donation_id, action_type, reason, requested_by_profile_id, source_surface, status)
    VALUES (home, donation, 'anonymity_correction', 'visibility control', actor, 'api', 'pending');
  INSERT INTO public.donation_saga_outbox
    (tenant_id, donation_id, amount, currency, idempotency_key, status, kind, request_kind,
     provider_account_ref, livemode, request_params, request_digest)
    VALUES (home, donation, 1, 'usd', 'gift:' || donation || ':cancel_payment',
            'queued', 'provider_request', 'cancel_payment', 'acct_test', false, params,
            encode(sha256(convert_to(params::text, 'UTF8')), 'hex'));
END $$;

CREATE FUNCTION pg_temp.foreign_digest(target text, other uuid) RETURNS bytea
LANGUAGE plpgsql AS $$
DECLARE
  digest bytea;
BEGIN
  EXECUTE format(
    'SELECT sha256(string_agg(record_send(t), ''''::bytea ORDER BY record_send(t)))
       FROM %s t WHERE tenant_id = $1', target)
    INTO digest USING other;
  RETURN digest;
END $$;

CREATE FUNCTION pg_temp.person_columns(target regclass) RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_object_agg(attname, identity_key) FILTER (WHERE identity_key IS NOT NULL), '{}')
  FROM (
    SELECT a.attname, CASE
      WHEN fk.parent = 'auth.users'::regclass THEN 'user'
      WHEN fk.parent = 'public.profiles'::regclass THEN 'profile'
      WHEN fk.parent = 'authz.memberships'::regclass THEN 'assignment'
      WHEN fk.parent = 'public.parties'::regclass THEN 'party'
      WHEN fk.parent = 'public.donors'::regclass THEN 'donor'
      WHEN fk.parent = 'public.missionaries'::regclass THEN 'worker'
      WHEN fk.parent IS NOT NULL THEN NULL
      WHEN a.attname ~ '(^|_)profile_id$' THEN 'profile'
      WHEN a.attname ~ '(^|_)party_id$' THEN 'party'
      WHEN a.attname ~ '(^|_)donor_id$' THEN 'donor'
      WHEN a.attname ~ '(^|_)(worker|missionary|ministry_assignment)_id$' THEN 'worker'
      WHEN a.attname ~ '(^|_)(assignment|membership)_id$' THEN 'assignment'
      WHEN a.attname ~ '(^|_)(user_id|actor_id|operator_id|recipient_id|human_owner_id|by)$' THEN 'user'
    END AS identity_key
    FROM pg_attribute a
    LEFT JOIN LATERAL (
      SELECT k.confrelid AS parent FROM pg_constraint k
      JOIN pg_attribute p ON p.attrelid = k.confrelid
        AND p.attnum = k.confkey[array_position(k.conkey, a.attnum)]
      WHERE k.conrelid = target AND k.contype = 'f' AND a.attnum = ANY(k.conkey)
        AND p.attname IN ('id', 'user_id')
      ORDER BY k.conname LIMIT 1
    ) fk ON true
    WHERE a.attrelid = target AND a.attnum > 0 AND NOT a.attisdropped
      AND a.atttypid = 'uuid'::regtype AND a.attgenerated = ''
  ) mapped
$$;

-- Set the other half of a checked pair, or switch a row to the state
-- in which it can name a person. Keep CHECK and unique constraints intact.
CREATE FUNCTION pg_temp.named_row(target text, field text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  setting text := format('%I = $2', field);
  extra text;
BEGIN
  IF target = 'public.external_identifiers' THEN
    RETURN format('target_type = %L, target_id = $2, party_id = %s, donor_id = %s, missionary_id = %s',
      split_part(field, '_', 1), CASE WHEN field = 'party_id' THEN '$2' ELSE 'NULL' END,
      CASE WHEN field = 'donor_id' THEN '$2' ELSE 'NULL' END,
      CASE WHEN field = 'missionary_id' THEN '$2' ELSE 'NULL' END);
  END IF;
  IF target = 'public.imports_migration_imports' AND field ~ '^(checking_|acting_|confirmed_by)' THEN
    setting := $set$file_id = gen_random_uuid(), file_type = 'csv', file_bytes = 1,
      mapping_version = 1, last_plan_revision = 1$set$;
    IF field LIKE 'checking_%' THEN
      RETURN setting || $set$, status = 'checking_file', file_name = 'import.csv',
        checking_revision = 1, checking_operation_id = gen_random_uuid(), checking_started_at = now(),
        checking_actor_id = $3, checking_profile_id = $3, checking_assignment_id = $4$set$;
    END IF;
    RETURN setting || $set$, status = 'importing', retention_class = 'run_evidence',
      plan_revision = 1, row_count = 1, new_count = 1, needs_fixing_count = 0,
      confirmed_at = now(), started_at = now(), confirmed_by = $3, acting_profile_id = $3, acting_assignment_id = $4,
      acting_needs = '["import"]', file_sha256 = repeat('a',64), plan_sha256 = repeat('b',64),
      schema_version = 1, profile_id = 'people', profile_version = '1', mapped_fields = '[]'$set$;
  END IF;
  IF field IN ('resolved_by','resolved_assignment_id') THEN
    IF target IN ('public.payment_repair_cases','public.payment_event_cases','public.staged_gift_holds') THEN
      RETURN $set$resolved_at = now(), resolution_reason = 'reviewed', resolution_details = '{}',
        resolved_by = $3, resolved_assignment_id = $4$set$ ||
        CASE WHEN target = 'public.staged_gift_holds' THEN '' ELSE ', resolution = ''adopted''' END;
    END IF;
  END IF;
  IF target = 'private.import_address_confirmations' AND field LIKE 'withdrawn_%' THEN
    RETURN 'withdrawn_at = now(), withdrawn_by = $3, withdrawn_assignment_id = $4';
  END IF;
  IF target = 'private.file_holds' AND field LIKE 'released_by%' THEN
    RETURN 'released_at = now(), release_reason = ''released'', released_by = $3, released_by_assignment_id = $4';
  END IF;
  IF target = 'private.reply_route_checks' AND field IN ('accepted_by','accept_assignment_id','monitored_by') THEN
    RETURN $set$ended_at = now(), ended_reason = 'accepted', accept_request_id = gen_random_uuid(),
      new_message_id = gen_random_uuid(), new_message_at = now(), new_message_problem = NULL,
      reply_id = gen_random_uuid(), reply_at = now(), reply_problem = NULL,
      accepted_by = $3, monitored_by = $3, accept_assignment_id = $4$set$;
  END IF;
  IF target = 'public.contribution_dating_facts' AND field LIKE 'corrected_by%' THEN
    RETURN 'revision = 2, supersedes_dating_fact_id = gen_random_uuid(), correction_reason = ''corrected'',
            corrected_by_user_id = $3, corrected_by_assignment_id = $4';
  END IF;
  extra := CASE target || '.' || field
    WHEN 'authz.assignment_legal_entity_grants.withdrawn_by' THEN 'withdrawn_at = now()'
    WHEN 'authz.assignment_support_grants.withdrawn_by' THEN 'withdrawn_at = now()'
    WHEN 'authz.identity_access_grants.decided_by' THEN 'grant_type = ''requested'''
    WHEN 'authz.identity_access_grants.ended_by' THEN 'state = ''revoked'', ended_at = now(), end_cause = ''revoked'''
    WHEN 'authz.identity_access_grants.reviewed_by' THEN
      $set$grant_type = 'break_glass', state = 'granted', requested_days = NULL, decided_at = now(), decided_by = user_id,
        granted_at = now(), expires_at = now() + interval '24 hours', reviewed_at = now(), review_note = 'reviewed'$set$
    WHEN 'authz.support_grants.ended_by' THEN 'ended_at = opened_at'
    WHEN 'private.country_risk_reviews.closed_by' THEN 'closed_at = now(), closure = ''superseded'''
    WHEN 'private.accounting_effect_lines.missionary_id' THEN
      $set$account_role = 'contribution_income', credit_amount = 1, debit_amount = NULL,
        activity = 'contribution', purpose = 'gift', fund_id = gen_random_uuid(),
        donor_restriction = 'without_donor_restrictions', support_condition = 'unconditional'$set$
    WHEN 'private.accounting_entry_lines.missionary_id' THEN 'account_role = ''contribution_income'''
    WHEN 'private.donor_logins.moved_from' THEN 'move_source = $2, move_applied = true'
    WHEN 'private.field_support_sources.missionary_id' THEN 'target_kind = ''missionary'', fund_id = NULL'
    WHEN 'private.sealed_care_emergency_reviews.reviewed_by' THEN 'reviewed_at = now(), review_note = ''reviewed'''
    WHEN 'private.sealed_care_intakes.closed_by' THEN 'closed_at = now(), case_id = NULL, linked_by = NULL, linked_at = NULL'
    WHEN 'private.sealed_care_participants.removed_by' THEN 'left_at = now()'
    WHEN 'private.support_address_setups.activated_by' THEN
      $set$state = 'active', activated_at = now(), route_proof_id = gen_random_uuid(),
        inbox_id = (SELECT id FROM public.support_inboxes WHERE tenant_id = $1 ORDER BY id LIMIT 1),
        path = 'existing', existing_address = 'sweep@outside.example.test', address_policy = 'mailbox/1',
        receiving_address = 'sweep@inbound.example.test', connection_id = gen_random_uuid()$set$
    WHEN 'private.sealed_care_receivers.ended_by' THEN 'ended_at = now()'
    WHEN 'public.communication_events.actor_user_id' THEN 'actor_kind = ''staff'''
    WHEN 'public.communication_events.recipient_user_id' THEN 'recipient_party_id = NULL, recipient_kind = ''login'''
    WHEN 'public.donation_intake_lines.missionary_id' THEN 'fund_id = NULL'
    WHEN 'public.eve_retention_holds.cleared_by_profile_id' THEN 'status = ''cleared'', cleared_at = now()'
    WHEN 'public.giving_target_entity_locks.missionary_id' THEN 'fund_id = NULL'
    WHEN 'public.imports_migration_import_steps.check_asked_by' THEN 'check_asked_at = now(), step = ''draft_discarded'''
    WHEN 'public.media_uses.donor_avatar_donor_id' THEN 'care_private_note_id = NULL, care_activity_id = NULL, release_id = NULL, profile_revision_id = NULL, post_id = NULL, content_version = NULL'
    WHEN 'public.membership_invitations.party_id' THEN 'role = ''missionary'', staff_role = NULL, is_tenant_admin = false'
    WHEN 'public.parties.merged_into_party_id' THEN 'party_kind = coalesce(party_kind, ''person''), party_kind_source = coalesce(party_kind_source, ''staff'')'
    WHEN 'public.posted_gift_lines.missionary_id' THEN 'fund_id = NULL'
    WHEN 'public.publish_intents.ministry_assignment_id' THEN 'subject_kind = ''missionary'', fund_id = NULL'
    WHEN 'public.site_domain_verification_attempts.started_assignment_id' THEN 'started_by_kind = ''human'''
    WHEN 'public.site_domain_verification_attempts.last_checked_assignment_id' THEN 'last_checked_by_kind = ''human'''
    WHEN 'public.staged_gift_allocations.missionary_id' THEN 'fund_id = NULL'
    WHEN 'public.staged_gifts.missionary_id' THEN 'intake_format = ''legacy_header'', legal_entity_id = NULL'
    WHEN 'public.workflow_chunk_leases.actor_id' THEN 'status = ''completed'', lease_expires_at = NULL, result = ''{}'', completed_at = now()'
    ELSE NULL END;
  RETURN concat_ws(', ', setting, extra);
END $$;

CREATE FUNCTION pg_temp.check_cell(
  target text, actor jsonb, wide boolean, allow_personal boolean,
  columns_sql text, values_sql text, update_sql text, variant text, identity_value uuid
) RETURNS TABLE (own int, personal int, errors text[])
LANGUAGE plpgsql AS $$
DECLARE
  home uuid := actor->>'tenant';
  other uuid := actor->>'foreign';
  reader name := actor->>'dbRole';
  member boolean := (actor->>'member')::boolean;
  subject uuid := actor->>'user';
  before_rows bytea;
  row_to_insert record;
  seen int;
  personal_own int;
  affected int;
  command text;
  operation text;
  usage_granted boolean := has_schema_privilege(reader, split_part(target, '.', 1), 'USAGE');
  can_read boolean := usage_granted AND has_any_column_privilege(reader, target, 'SELECT');
  can_insert boolean := usage_granted AND has_column_privilege(reader, target, 'tenant_id', 'INSERT');
  can_move boolean := usage_granted AND has_column_privilege(reader, target, 'tenant_id', 'UPDATE');
  can_delete boolean := usage_granted AND has_table_privilege(reader, target, 'DELETE');
  granted boolean;
BEGIN
  errors := '{}';
  own := 0;
  personal := 0;
  IF variant <> '' THEN
    BEGIN
      EXECUTE format(
        'UPDATE %1$s SET %3$s WHERE (tableoid, ctid) =
           (SELECT tableoid, ctid FROM %1$s WHERE tenant_id = $1 %4$s
             ORDER BY (%2$I IS NULL) LIMIT 1)', target, variant, pg_temp.named_row(target, variant),
           CASE WHEN target = 'public.donation_saga_outbox' AND variant = 'missionary_id'
             THEN 'AND kind = ''legacy_saga''' ELSE '' END)
        USING other, identity_value, subject, coalesce((actor->'ids'->>'assignment')::uuid, gen_random_uuid());
    EXCEPTION WHEN unique_violation OR check_violation THEN
      -- For a globally unique ID move the row that already names the caller.
      IF SQLSTATE <> '23505' AND target <> 'public.profiles' THEN RAISE; END IF;
      EXECUTE format('UPDATE %s SET tenant_id = $1 WHERE tenant_id = $2 AND %I = $3', target, variant)
        USING other, home, identity_value;
    END;
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected = 0 THEN
      RAISE EXCEPTION '% could not name % in %', target, actor->>'kind', variant;
    END IF;
  END IF;
  before_rows := pg_temp.foreign_digest(target, other);
  IF before_rows IS NULL THEN
    RAISE EXCEPTION '% has no % row to protect. Supply values in foreign-id-organizations.ts. See docs/security/tenant-guard.md#the-tenant-table-sweep.',
      target, CASE actor->>'direction' WHEN 'north' THEN 'south' ELSE 'north' END;
  END IF;

  PERFORM set_config('request.jwt.claims', actor->>'claims', true),
          set_config('request.jwt.claim.sub', actor->>'sub', true),
          set_config('request.jwt.claim.role', reader, true),
          set_config('request.headers', actor->>'headers', true),
          set_config('app.mail_receipt_gift', coalesce(actor->>'gift', ''), true),
          set_config('app.current_tenant_id', '', true);
  PERFORM set_config('role', reader, true);
  IF reader = 'tenant_guard' AND member THEN
    PERFORM tenant_guard.enter(home);
  END IF;

  IF current_user <> reader OR
     (SELECT count(*) FROM pg_temp.sweep_control WHERE direction = actor->>'direction') <> 1 OR
     (reader = 'tenant_guard' AND nullif(current_setting('app.current_tenant_id'), '')::uuid IS DISTINCT FROM
       CASE WHEN member THEN home ELSE NULL::uuid END) OR
     (reader = 'authenticated' AND
       (current_setting('request.jwt.claim.sub') IS DISTINCT FROM subject::text OR
        current_setting('request.jwt.claims')::jsonb->>'sub' IS DISTINCT FROM subject::text)) THEN
    errors := array_append(errors, 'context is incomplete');
  END IF;

  BEGIN
    EXECUTE format(
      'SELECT count(*) FILTER (WHERE tenant_id = $1),
              count(*) FILTER (WHERE tenant_id = $2),
              count(*) FILTER (WHERE tenant_id = $2 AND %1$s),
              count(*) FILTER (WHERE tenant_id = $1 AND %1$s)
         FROM %2$s WHERE tenant_id IN ($1, $2)',
       CASE WHEN allow_personal THEN 'user_id = $3' ELSE 'false' END, target)
      INTO own, seen, personal, personal_own USING home, other, subject;
    IF seen <> personal THEN
      errors := array_append(errors, format('SELECT saw %s foreign rows', seen - personal));
    END IF;
    IF NOT member AND own <> personal_own THEN
      errors := array_append(errors, 'SELECT without an organization');
    END IF;
    IF target = 'public.staged_gifts' AND actor->>'kind' = 'entered-user' AND variant = '' THEN
      IF NOT EXISTS (SELECT FROM public.staged_gifts WHERE id = (actor->>'gift')::uuid AND tenant_id = home) THEN
        errors := array_append(errors, 'cannot see the legacy mail receipt gift');
      END IF;
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    IF wide OR can_read THEN
      errors := array_append(errors, 'SELECT unexpectedly denied');
    END IF;
  END;

  -- A WHERE clause also invokes SELECT policies. The unfiltered writes
  -- exercise the write policies alone, even on a table with no reader.
  FOREACH operation IN ARRAY ARRAY['UPDATE', 'DELETE', 'MOVE', 'UPDATE unfiltered', 'STEAL unfiltered', 'DELETE unfiltered'] LOOP
    command := CASE operation
      WHEN 'UPDATE' THEN format('UPDATE %s SET %s WHERE tenant_id = $1', target, coalesce(update_sql, 'tenant_id = tenant_id'))
      WHEN 'DELETE' THEN format('DELETE FROM %s WHERE tenant_id = $1', target)
      WHEN 'MOVE' THEN format('UPDATE %s SET tenant_id = $1 WHERE tenant_id = $2', target)
      WHEN 'UPDATE unfiltered' THEN format('UPDATE %s SET tenant_id = $1', target)
      WHEN 'STEAL unfiltered' THEN format('UPDATE %s SET tenant_id = $2', target)
      WHEN 'DELETE unfiltered' THEN format('DELETE FROM %s', target)
    END;
    granted := CASE operation
      WHEN 'UPDATE' THEN can_read AND update_sql IS NOT NULL
      WHEN 'DELETE' THEN can_read AND can_delete
      WHEN 'MOVE' THEN can_read AND can_move
      WHEN 'UPDATE unfiltered' THEN can_move
      WHEN 'STEAL unfiltered' THEN can_move
      WHEN 'DELETE unfiltered' THEN can_delete
    END;
    BEGIN
      EXECUTE command USING other, home;
      GET DIAGNOSTICS affected = ROW_COUNT;
      IF affected > 0 THEN
        RESET ROLE;
        IF pg_temp.foreign_digest(target, other) IS DISTINCT FROM before_rows THEN
          errors := array_append(errors, operation || ' changed the foreign digest');
        ELSIF NOT member OR operation NOT IN ('DELETE unfiltered', 'STEAL unfiltered') THEN
          errors := array_append(errors, operation || ' reached a row');
        END IF;
        RAISE SQLSTATE 'Z2275';
      END IF;
    EXCEPTION
      WHEN SQLSTATE 'Z2275' THEN NULL;
      WHEN insufficient_privilege THEN
        IF (wide OR granted) AND (operation IN ('UPDATE', 'DELETE', 'DELETE unfiltered')
                     OR SQLERRM NOT LIKE '%row-level security%') THEN
          errors := array_append(errors, operation || ' unexpectedly denied');
        END IF;
      WHEN integrity_constraint_violation THEN
        errors := array_append(errors, operation || ' reached a constraint ' || SQLSTATE);
    END;
  END LOOP;
  RESET ROLE;
  IF pg_temp.foreign_digest(target, other) IS DISTINCT FROM before_rows THEN
    errors := array_append(errors, 'writes changed the foreign digest');
  END IF;

  -- Reinsert an actual row, freeing its unique keys first. A duplicate,
  -- failed check or zero-row INSERT is never evidence of a policy refusal.
  EXECUTE format(
    'DELETE FROM %1$s AS src WHERE (tableoid, ctid) =
       (SELECT tableoid, ctid FROM %1$s WHERE tenant_id = $1 %2$s LIMIT 1) RETURNING src AS original',
      target, CASE WHEN variant = '' THEN '' ELSE format('AND %I = $2', variant) END)
    INTO STRICT row_to_insert USING other, identity_value;
  before_rows := pg_temp.foreign_digest(target, other);
  PERFORM set_config('role', reader, true);
  BEGIN
    EXECUTE format('INSERT INTO %s (%s) OVERRIDING SYSTEM VALUE SELECT %s',
                   target, columns_sql, values_sql) USING row_to_insert.original;
    errors := array_append(errors, 'INSERT accepted a foreign row');
  EXCEPTION
    WHEN insufficient_privilege THEN
      IF (wide OR can_insert) AND SQLERRM NOT LIKE '%row-level security%' THEN
        errors := array_append(errors, 'INSERT denied before row security: ' || SQLERRM);
      END IF;
    WHEN integrity_constraint_violation THEN
      errors := array_append(errors, 'INSERT reached a constraint ' || SQLSTATE);
  END;
  RESET ROLE;
  IF pg_temp.foreign_digest(target, other) IS DISTINCT FROM before_rows THEN
    errors := array_append(errors, 'INSERT changed the foreign digest');
  END IF;
  RETURN NEXT;
END $$;

CREATE FUNCTION pg_temp.check_tenant_table(target text, callers jsonb, allow_personal boolean)
RETURNS TABLE (direction text, profile text, kind text, variant text, own int, personal int, errors text[])
LANGUAGE plpgsql AS $$
DECLARE
  actor jsonb;
  person_fields jsonb := pg_temp.person_columns(target::regclass);
  identity_value uuid;
  columns_sql text;
  values_sql text;
  update_sql text;
  dependency regprocedure;
  reader name;
BEGIN
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid = target::regclass AND tgenabled IN ('A','R')) THEN
    EXECUTE format('ALTER TABLE %s DISABLE TRIGGER ALL', target);
  END IF;

  FOREACH profile IN ARRAY ARRAY['catalog', 'wide'] LOOP
    IF profile = 'wide' THEN
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated, tenant_guard', split_part(target, '.', 1));
      EXECUTE format('GRANT ALL ON TABLE %s TO anon, authenticated, tenant_guard', target);
      -- Stored generated expressions run before WITH CHECK.
      FOR dependency IN
        SELECT DISTINCT d.refobjid::regprocedure FROM pg_attrdef a
        JOIN pg_attribute c ON (c.attrelid,c.attnum) = (a.adrelid,a.adnum)
        JOIN pg_depend d ON d.classid = 'pg_attrdef'::regclass AND d.objid = a.oid
        WHERE a.adrelid = target::regclass AND c.attgenerated <> '' AND d.refclassid = 'pg_proc'::regclass
      LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, tenant_guard', dependency);
      END LOOP;
      -- An accepted party insert also computes the search index keys.
      -- Keep these privileges inside this table's wide-grant savepoint.
      IF target = 'public.parties' AND to_regclass('public.crm_search_party_name_idx') IS NOT NULL THEN
        GRANT EXECUTE ON FUNCTION authz.staff_party_name(text, text, text),
          authz.crm_search_fold(text), authz.crm_search_name_keys(text), authz.crm_search_pairs(text)
          TO anon;
      END IF;
      -- Production never updates crm_relationship_types through tenant_guard,
      -- so only the rolled-back wide-grant check needs its CHECK helper.
      IF target = 'public.crm_relationship_types' THEN
        GRANT EXECUTE ON FUNCTION private.crm_relationship_roles_valid(text[]) TO tenant_guard;
      END IF;
    END IF;
    -- The writable columns depend only on the table, grant profile and database role.
    FOR reader IN SELECT DISTINCT value->>'dbRole' FROM jsonb_array_elements(callers) LOOP
      SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum),
             string_agg(format('($1).%I', attname), ', ' ORDER BY attnum)
        INTO columns_sql, values_sql
        FROM pg_attribute WHERE attrelid = target::regclass AND attnum > 0
          AND NOT attisdropped AND attgenerated = ''
          AND (attname = 'tenant_id' OR
               has_column_privilege(reader, attrelid, attnum, 'INSERT'));
      SELECT format('%1$I = %1$I', attname) INTO update_sql
        FROM pg_attribute WHERE attrelid = target::regclass AND attnum > 0
          AND NOT attisdropped AND attgenerated = '' AND attidentity = ''
          AND has_column_privilege(reader, attrelid, attnum, 'UPDATE')
          AND has_column_privilege(reader, attrelid, attnum, 'SELECT')
        ORDER BY (attname = 'tenant_id') DESC, attnum LIMIT 1;

      FOR actor IN SELECT value FROM jsonb_array_elements(callers) WHERE value->>'dbRole' = reader LOOP
        direction := actor->>'direction';
        kind := actor->>'kind';
        FOR variant, identity_value IN
          SELECT '', NULL::uuid UNION ALL
          SELECT key, (actor->'ids'->>value)::uuid FROM jsonb_each_text(person_fields)
          WHERE actor->'ids' ? value
        LOOP
          BEGIN
            SELECT * INTO STRICT own, personal, errors FROM pg_temp.check_cell(
              target, actor, profile = 'wide', allow_personal, columns_sql, values_sql,
              update_sql, variant, identity_value);
            RETURN NEXT;
            RAISE SQLSTATE 'Z2275';
          EXCEPTION WHEN SQLSTATE 'Z2275' THEN NULL;
            WHEN integrity_constraint_violation THEN
              own := 0;
              personal := 0;
              errors := ARRAY['fixture: ' || SQLERRM || '. Set companion values in pg_temp.named_row.'];
              RETURN NEXT;
          END;
        END LOOP;
      END LOOP;
    END LOOP;
  END LOOP;
END $$;
