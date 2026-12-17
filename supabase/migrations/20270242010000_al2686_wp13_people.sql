-- AL-2686 / AL-2671. WP13 lane 2: imported people, funds and reversal.
--
-- 1. Replaces the raising owner stubs tenant_guard.apply_import_person_or_fund
--    and tenant_guard.archive_import_person with their owners, keeping the
--    contract's signatures, return shape, marks and grants. The caller keeps
--    locks, outcomes, counts and cursor.
-- 2. Adds private.import_create_person_or_fund, the one writer that inserts an
--    imported worker (Party, private legal name, ministry assignment), donor
--    (Party, donor) or hidden organization fund, each stamped with the batch
--    and an external identifier typed to its target. It runs only inside the
--    entered organization and only for a batch that is applying.
-- 3. Adds private.import_person_touch and private.import_person_latch with
--    AFTER triggers on the person rows and on every table that names an
--    imported worker, donor or Party. Any later edit or dependent activity,
--    including a later deletion, latches the binding's touched_at under the
--    binding's row lock; a new claim, assignment or giving target that names an
--    archived person is refused with SQLSTATE 55000.
-- 4. Replaces public.unreviewed_worker_security_levels so an archived worker
--    leaves the unreviewed signal.
-- 5. In tenant_guard.money_apply_payment_event, a retained email on an
--    archived donor leaves the paid gift unassigned for staff review.
--
-- Expand only: new functions and triggers, two raising stubs, a reader and a payment command
-- replaced in place with unchanged signatures, return shapes and grants. No
-- table, column or grant is dropped, renamed or revoked from an existing
-- caller. Reversal archives and never erases: rows stay, the Party gains
-- import_archived_at and the donor gains status archived.
--
-- LOCK-REVIEWED: issue=AL-2686 The guest block replaces money_apply_payment_event without running its donor and Party lookup. Later trigger installation takes SHARE ROW EXCLUSIVE on public.donors and public.parties with a 5s lock timeout per acquisition. No row scan or rewrite follows before commit.
-- Locks: CREATE OR REPLACE TRIGGER, and on the three posted tables a plain
-- CREATE TRIGGER only where the trigger is absent, takes SHARE ROW EXCLUSIVE
-- on each table it names until COMMIT, blocking writes to that table for the
-- moment the migration holds it, without a scan or rewrite. The tables include the large
-- tables public.donors, public.parties, public.posted_gifts,
-- public.posted_gift_lines, public.gift_receipt_facts, public.staged_gifts,
-- public.donations, public.recurring_groups, public.donation_saga_outbox,
-- public.notification_queue and
-- public.contribution_operation_audit_events. lock_timeout is 5s, so a busy
-- table fails the migration instead of queueing writers behind it. CREATE OR
-- REPLACE FUNCTION, ALTER FUNCTION OWNER and GRANT take catalog locks only.
--
-- Read-only check:
-- Check begins
-- SELECT (
--          SELECT pg_catalog.strpos(p.prosrc, 'not_implemented') FROM pg_catalog.pg_proc AS p
--           WHERE p.oid = 'tenant_guard.apply_import_person_or_fund(uuid,uuid,bigint)'::regprocedure
--        ) = 0
--    AND (
--          SELECT pg_catalog.strpos(p.prosrc, 'not_implemented') FROM pg_catalog.pg_proc AS p
--           WHERE p.oid = 'tenant_guard.archive_import_person(uuid,uuid,bigint)'::regprocedure
--        ) = 0
--    AND to_regprocedure('private.import_create_person_or_fund(uuid,uuid,bigint)') IS NOT NULL
--    AND to_regprocedure('private.import_person_latch(uuid,text,text,boolean)') IS NOT NULL
--    AND to_regprocedure('private.import_person_touch()') IS NOT NULL
--    AND (
--          SELECT pg_catalog.count(*) FROM pg_catalog.pg_trigger AS t
--           WHERE t.tgname LIKE 'import\_person\_touch\_%'
--             AND NOT t.tgisinternal
--        ) = 60
--    AND EXISTS (
--          SELECT 1 FROM pg_catalog.pg_trigger AS t
--           WHERE t.tgrelid = 'public.recurring_groups'::regclass
--             AND t.tgname = 'import_person_touch_donor_id'
--             AND t.tgfoid = 'private.import_person_touch()'::regprocedure
--             AND t.tgenabled = 'O'
--        )
--    AND (
--          SELECT pg_catalog.strpos(p.prosrc, 'import_archived_at') FROM pg_catalog.pg_proc AS p
--           WHERE p.oid = 'public.unreviewed_worker_security_levels()'::regprocedure
--        ) > 0
--    AND (
--          SELECT pg_catalog.strpos(p.prosrc, 'archived_donor') FROM pg_catalog.pg_proc AS p
--           WHERE p.oid = 'tenant_guard.money_apply_payment_event(uuid)'::regprocedure
--        ) > 0;
-- Check ends
-- Expected: true.
--
-- Grants: docs/security/function-execute-grants/al-2686-wp13-people.md.
-- Guard reach: tests/unit/acceptance/issue-2250/guard-reach/al-2686-wp13-people.json.
--
-- Down: roll back the application first, then any later WP13 lane that calls
-- these owners, and let no import batch be committing or reversing. Keep the
-- donor status check because archived donors retain their email after the
-- Party archive column is removed. Run as the migrating postgres role:
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- DO $guest$
-- DECLARE
--   v_definition TEXT := pg_catalog.pg_get_functiondef('tenant_guard.money_apply_payment_event(uuid)'::regprocedure);
--   v_before CONSTANT TEXT := $before$            v_via := 'another_login';
--           ELSIF v_donor_id IS NOT NULL AND NOT EXISTS (
--             SELECT 1
--               FROM public.donors AS d
--               JOIN public.parties AS p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
--              WHERE d.tenant_id = v_intake.tenant_id
--                AND d.id = v_donor_id
--                AND d.status IS DISTINCT FROM 'archived'
--                AND p.import_archived_at IS NULL
--                FOR SHARE OF p
--           ) THEN
--             v_donor_id := NULL;
--             v_donor_name := NULL;
--             v_via := 'archived_donor';
--           ELSIF v_donor_id IS NOT NULL THEN
--             v_via := 'email_match';$before$;
--   v_after CONSTANT TEXT := pg_catalog.replace(v_before,
--     E'\n               AND p.import_archived_at IS NULL', '');
-- BEGIN
--   IF v_after = v_before OR pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_before)) <> 2 THEN
--     RAISE EXCEPTION 'Expected exactly one email match branch in tenant_guard.money_apply_payment_event';
--   END IF;
--   EXECUTE pg_catalog.replace(v_definition, v_before, v_after);
-- END
-- $guest$;
-- DROP TRIGGER IF EXISTS import_person_touch_ministry_assignment_id ON public.donors;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.funds;
-- DROP TRIGGER IF EXISTS import_person_touch_ministry_assignment_id ON public.posts;
-- DROP TRIGGER IF EXISTS import_person_touch_ministry_assignment_id ON public.follows;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.donor_pledges;
-- DROP TRIGGER IF EXISTS import_person_touch_ministry_assignment_id ON public.follower_requests;
-- DROP TRIGGER IF EXISTS import_person_touch_ministry_assignment_id ON public.missionary_tasks;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.campaigns;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.member_care_activities;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.member_care_goals;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.member_care_requirements;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.member_care_private_notes;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.staged_gifts;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.staged_gift_allocations;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.giving_target_entity_locks;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.donation_intake_lines;
-- DROP TRIGGER IF EXISTS import_person_touch_ministry_assignment_id ON public.publication_policies;
-- DROP TRIGGER IF EXISTS import_person_touch_ministry_assignment_id ON public.ministry_media_uploads;
-- DROP TRIGGER IF EXISTS import_person_touch_ministry_assignment_id ON public.ministry_profile_revisions;
-- DROP TRIGGER IF EXISTS import_person_touch_worker_id ON private.profile_review_holds;
-- DROP TRIGGER IF EXISTS import_person_touch_ministry_assignment_id ON public.publish_intents;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.donations;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.donation_saga_outbox;
-- DROP TRIGGER IF EXISTS import_person_touch_missionary_id ON public.posted_gift_lines;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.donations;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.recurring_groups;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.follows;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.donor_feed_preferences;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.donor_activities;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.donor_pledges;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.follower_requests;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.missionary_tasks;
-- DROP TRIGGER IF EXISTS import_person_touch_creator_donor_id ON public.campaigns;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.notification_queue;
-- DROP TRIGGER IF EXISTS import_person_touch_recipient_donor_id ON public.notification_queue;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.pledge_charge_attempts;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.donation_saga_outbox;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.staged_gifts;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.contribution_operation_audit_events;
-- DROP TRIGGER IF EXISTS import_person_touch_recipient_donor_id ON public.contribution_notification_events;
-- DROP TRIGGER IF EXISTS import_person_touch_existing_donor_id ON public.donor_merge_candidates;
-- DROP TRIGGER IF EXISTS import_person_touch_incoming_donor_id ON public.donor_merge_candidates;
-- DROP TRIGGER IF EXISTS import_person_touch_merged_donor_id ON public.donor_merge_redirects;
-- DROP TRIGGER IF EXISTS import_person_touch_surviving_donor_id ON public.donor_merge_redirects;
-- DROP TRIGGER IF EXISTS import_person_touch_merged_donor_id ON public.donor_merge_audit;
-- DROP TRIGGER IF EXISTS import_person_touch_surviving_donor_id ON public.donor_merge_audit;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_avatar_donor_id ON public.media_uses;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.posted_gifts;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.gift_receipt_facts;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.donor_avatar_uploads;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON public.donor_avatar_clears;
-- DROP TRIGGER IF EXISTS import_person_touch_donor_id ON private.receipt_resend_authorizations;
-- DROP TRIGGER IF EXISTS import_person_touch_party_id ON public.account_links;
-- DROP TRIGGER IF EXISTS import_person_touch_party_id ON public.membership_invitations;
-- DROP TRIGGER IF EXISTS import_person_touch_linked_record_id ON public.crm_notes;
-- DROP TRIGGER IF EXISTS import_person_touch_record_id ON public.mission_control_task_links;
-- DROP TRIGGER IF EXISTS import_person_touch_self ON public.parties;
-- DROP TRIGGER IF EXISTS import_person_touch_self ON private.party_restricted;
-- DROP TRIGGER IF EXISTS import_person_touch_self ON public.donors;
-- DROP TRIGGER IF EXISTS import_person_touch_self ON public.missionaries;
-- DROP FUNCTION IF EXISTS private.import_person_touch();
-- DROP FUNCTION IF EXISTS private.import_person_latch(uuid, text, text, boolean);
-- CREATE OR REPLACE FUNCTION tenant_guard.apply_import_person_or_fund(p_tenant_id uuid, p_batch_id uuid, p_row_no bigint)
-- RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
-- AS $$ BEGIN RAISE EXCEPTION 'apply_import_person_or_fund_not_implemented' USING ERRCODE = '0A000'; END; $$;
-- CREATE OR REPLACE FUNCTION tenant_guard.archive_import_person(p_tenant_id uuid, p_batch_id uuid, p_row_no bigint)
-- RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
-- AS $$ BEGIN RAISE EXCEPTION 'archive_import_person_not_implemented' USING ERRCODE = '0A000'; END; $$;
-- DROP FUNCTION IF EXISTS private.import_create_person_or_fund(uuid, uuid, bigint);
-- CREATE OR REPLACE FUNCTION public.unreviewed_worker_security_levels()
-- RETURNS TABLE(party_id uuid, missionary_id uuid, display_name text, security_level text, created_at timestamptz)
-- LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
-- AS $$
--   SELECT p.id, m.id, p.display_name, p.security_level, p.created_at
--     FROM public.parties AS p
--     JOIN public.missionaries AS m ON m.tenant_id = p.tenant_id AND m.party_id = p.id
--    WHERE p.tenant_id = authz.current_tenant_id()
--      AND p.security_level_source = 'unreviewed_default'
--      AND authz.has_staff_membership(authz.current_tenant_id(), NULL)
--    ORDER BY p.created_at, p.id;
-- $$;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.import_create_person_or_fund(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_row_no BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_entered UUID;
  v_batch RECORD;
  v_row RECORD;
  v_payload JSONB;
  v_source TEXT;
  v_external TEXT;
  v_target UUID;
  v_party UUID;
  v_entity UUID;
  v_entity_currency TEXT;
  v_entity_ids UUID[];
  v_entity_currencies TEXT[];
  v_level TEXT;
  v_level_source TEXT;
  v_alias TEXT;
  v_legal_name TEXT;
  v_name TEXT;
  v_email TEXT;
  v_restriction_class TEXT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  v_entered := NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID;
  IF p_tenant_id IS NULL OR (v_entered = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'import_create_person_or_fund: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT b.state, b.phase, b.source
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  IF NOT FOUND OR v_batch.state <> 'committing' OR v_batch.phase <> 'apply' THEN
    RAISE EXCEPTION 'import_batch_not_applying'
      USING ERRCODE = '55000';
  END IF;

  SELECT r.kind, r.external_id, r.payload, r.code
    INTO v_row
    FROM private.import_rows AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.batch_id = p_batch_id
     AND r.row_no = p_row_no;

  IF NOT FOUND
     OR v_row.code IS NOT NULL
     OR v_row.kind IS NULL
     OR v_row.kind NOT IN ('worker', 'fund', 'donor')
     OR pg_catalog.jsonb_typeof(v_row.payload) IS DISTINCT FROM 'object'
     OR (v_row.payload ->> 'kind') IS DISTINCT FROM v_row.kind
     OR (v_row.payload ->> 'external_id') IS DISTINCT FROM v_row.external_id
     OR (v_row.payload ->> 'id') IS NULL
     OR (v_row.payload ->> 'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
  END IF;

  v_payload := v_row.payload;
  v_source := v_payload ->> 'source';
  v_external := v_row.external_id;
  v_target := (v_payload ->> 'id')::UUID;

  IF v_source IS NULL OR v_source !~ '^[A-Za-z0-9_-]{1,100}$'
     OR v_external IS NULL OR v_external !~ '^[A-Za-z0-9_-]{1,100}$' THEN
    RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.external_identifiers AS x
     WHERE x.tenant_id = p_tenant_id
       AND x.source = v_source
       AND x.external_id = v_external
  ) THEN
    RETURN pg_catalog.jsonb_build_object('problem', 'external_identifier_conflict');
  END IF;

  IF (v_row.kind = 'worker' AND EXISTS (SELECT 1 FROM public.missionaries AS m WHERE m.id = v_target))
     OR (v_row.kind = 'donor' AND EXISTS (SELECT 1 FROM public.donors AS d WHERE d.id = v_target))
     OR (v_row.kind = 'fund' AND EXISTS (SELECT 1 FROM public.funds AS f WHERE f.id = v_target)) THEN
    RETURN pg_catalog.jsonb_build_object('problem', 'target_conflict');
  END IF;

  IF v_row.kind IN ('worker', 'fund') THEN
    IF NULLIF(v_payload ->> 'legal_entity_id', '') IS NOT NULL THEN
      IF (v_payload ->> 'legal_entity_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
      END IF;

      SELECT le.id, le.currency
        INTO v_entity, v_entity_currency
        FROM public.legal_entities AS le
       WHERE le.tenant_id = p_tenant_id
         AND le.id = (v_payload ->> 'legal_entity_id')::UUID
         FOR SHARE;

      IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('problem', 'legal_entity_not_found');
      END IF;
    ELSE
      SELECT pg_catalog.array_agg(e.id), pg_catalog.array_agg(e.currency)
        INTO v_entity_ids, v_entity_currencies
        FROM (
          SELECT le.id, le.currency
            FROM public.legal_entities AS le
           WHERE le.tenant_id = p_tenant_id
           ORDER BY le.id
             FOR SHARE
        ) AS e;

      IF COALESCE(pg_catalog.cardinality(v_entity_ids), 0) <> 1 THEN
        RETURN pg_catalog.jsonb_build_object('problem', 'legal_entity_required');
      END IF;

      v_entity := v_entity_ids[1];
      v_entity_currency := v_entity_currencies[1];
    END IF;
  END IF;

  IF v_row.kind = 'worker' THEN
    v_legal_name := private.normalize_safety_text(v_payload ->> 'legal_name');
    v_alias := private.normalize_safety_text(v_payload ->> 'alias');
    v_level := COALESCE(NULLIF(v_payload ->> 'security_level', ''), 'standard');
    v_level_source := COALESCE(
      NULLIF(v_payload ->> 'security_level_source', ''),
      CASE WHEN NULLIF(v_payload ->> 'security_level', '') IS NULL THEN 'unreviewed_default' ELSE 'manual' END
    );

    IF v_legal_name IS NULL
       OR pg_catalog.char_length(v_legal_name) > 200
       OR (v_alias IS NOT NULL AND pg_catalog.char_length(v_alias) > 200)
       OR v_level NOT IN ('standard', 'sensitive', 'restricted', 'high_risk')
       OR v_level_source NOT IN ('manual', 'unreviewed_default')
       OR (v_level_source = 'unreviewed_default' AND v_level <> 'standard') THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
    END IF;

    IF v_level IN ('restricted', 'high_risk')
       AND (
         v_alias IS NULL
         OR pg_catalog.lower(private.normalize_safety_text(pg_catalog.normalize(v_alias, 'NFKC')))
          = pg_catalog.lower(private.normalize_safety_text(pg_catalog.normalize(v_legal_name, 'NFKC')))
       ) THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'worker_alias_invalid');
    END IF;

    INSERT INTO public.parties (
      tenant_id,
      display_name,
      security_level,
      security_level_source,
      public_alias,
      import_batch_id,
      created_at,
      updated_at
    )
    VALUES (
      p_tenant_id,
      COALESCE(v_alias, 'Imported worker'),
      v_level,
      v_level_source,
      v_alias,
      p_batch_id,
      v_now,
      v_now
    )
    RETURNING id INTO v_party;

    INSERT INTO private.party_restricted (party_id, tenant_id, legal_name, created_at, updated_at)
    VALUES (v_party, p_tenant_id, v_legal_name, v_now, v_now);

    INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id, import_batch_id)
    VALUES (v_target, p_tenant_id, v_party, v_entity, p_batch_id);

    INSERT INTO public.external_identifiers (
      tenant_id, source, external_id, target_type, target_id, missionary_id, import_batch_id
    )
    VALUES (p_tenant_id, v_source, v_external, 'missionary', v_target, v_target, p_batch_id);
  ELSIF v_row.kind = 'donor' THEN
    v_name := private.normalize_safety_text(v_payload ->> 'name');
    v_email := NULLIF(pg_catalog.btrim(v_payload ->> 'email'), '');

    IF v_name IS NULL OR pg_catalog.char_length(v_name) > 200 THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
    END IF;

    IF v_email IS NOT NULL AND EXISTS (
      SELECT 1
        FROM public.donors AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.email_normalized = public.normalize_email(v_email)
    ) THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'donor_email_conflict');
    END IF;

    INSERT INTO public.parties (tenant_id, display_name, import_batch_id, created_at, updated_at)
    VALUES (p_tenant_id, v_name, p_batch_id, v_now, v_now)
    RETURNING id INTO v_party;

    INSERT INTO public.donors (
      id, tenant_id, party_id, ministry_assignment_id, name, email, status, import_batch_id, created_at, updated_at
    )
    VALUES (v_target, p_tenant_id, v_party, NULL, v_name, v_email, 'active', p_batch_id, v_now, v_now);

    INSERT INTO public.external_identifiers (
      tenant_id, source, external_id, target_type, target_id, donor_id, import_batch_id
    )
    VALUES (p_tenant_id, v_source, v_external, 'donor', v_target, v_target, p_batch_id);
  ELSE
    BEGIN
      v_name := private.normalize_fund_text(v_payload ->> 'name');
    EXCEPTION WHEN invalid_parameter_value THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'fund_text_invalid_characters');
    END;
    v_restriction_class := COALESCE(NULLIF(pg_catalog.btrim(v_payload ->> 'restriction_class'), ''), 'unrestricted');

    IF v_name IS NULL
       OR pg_catalog.char_length(
            pg_catalog.regexp_replace(v_name, E'[​‌‍⁠﻿]', '', 'g')
          ) < 1
       OR pg_catalog.char_length(v_name) NOT BETWEEN 1 AND 160
       OR v_restriction_class NOT IN ('unrestricted', 'purpose_restricted') THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
    END IF;

    INSERT INTO public.funds (
      id,
      tenant_id,
      legal_entity_id,
      name,
      currency,
      fund_kind,
      public_visibility,
      restriction_class,
      is_active,
      import_batch_id,
      created_at,
      updated_at
    )
    VALUES (
      v_target,
      p_tenant_id,
      v_entity,
      v_name,
      v_entity_currency,
      'organization',
      'hidden',
      v_restriction_class,
      TRUE,
      p_batch_id,
      v_now,
      v_now
    );

    INSERT INTO public.external_identifiers (
      tenant_id, source, external_id, target_type, target_id, fund_id, import_batch_id
    )
    VALUES (p_tenant_id, v_source, v_external, 'fund', v_target, v_target, p_batch_id);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'target_id', v_target,
    'party_id', v_party,
    'source', v_source,
    'external_id', v_external
  );
END;
$$;

ALTER FUNCTION private.import_create_person_or_fund(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.import_create_person_or_fund(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.import_create_person_or_fund(UUID, UUID, BIGINT) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.apply_import_person_or_fund(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_row_no BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_batch RECORD;
  v_row RECORD;
  v_binding RECORD;
  v_source TEXT;
  v_target UUID;
  v_live BOOLEAN;
  v_created JSONB;
BEGIN
  IF p_tenant_id IS NULL OR (tenant_guard.current_tenant_id() = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'apply_import_person_or_fund: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT b.state, b.phase
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  IF NOT FOUND OR v_batch.state <> 'committing' OR v_batch.phase <> 'apply' THEN
    RAISE EXCEPTION 'import_batch_not_applying'
      USING ERRCODE = '55000';
  END IF;

  SELECT r.kind, r.external_id, r.payload, r.row_hash, r.code
    INTO v_row
    FROM private.import_rows AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.batch_id = p_batch_id
     AND r.row_no = p_row_no;

  IF NOT FOUND
     OR v_row.code IS NOT NULL
     OR v_row.kind IS NULL
     OR v_row.kind NOT IN ('worker', 'fund', 'donor')
     OR (v_row.payload ->> 'id') IS NULL
     OR (v_row.payload ->> 'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN pg_catalog.jsonb_build_object('result', 'paused', 'problem', 'invalid_staged_row');
  END IF;

  v_source := v_row.payload ->> 'source';
  v_target := (v_row.payload ->> 'id')::UUID;

  SELECT ib.kind, ib.row_hash, ib.target_id, ib.party_id, ib.archived_at
    INTO v_binding
    FROM private.import_bindings AS ib
   WHERE ib.tenant_id = p_tenant_id
     AND ib.source = v_source
     AND ib.external_id = v_row.external_id
     FOR UPDATE;

  IF FOUND THEN
    IF v_binding.archived_at IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object('result', 'paused', 'problem', 'binding_archived');
    END IF;

    IF v_binding.kind IS DISTINCT FROM v_row.kind
       OR v_binding.row_hash IS DISTINCT FROM v_row.row_hash
       OR v_binding.target_id IS DISTINCT FROM v_target THEN
      RETURN pg_catalog.jsonb_build_object('result', 'paused', 'problem', 'binding_conflict');
    END IF;

    IF v_row.kind = 'fund' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.funds AS f
         WHERE f.tenant_id = p_tenant_id
           AND f.id = v_target
           AND f.is_active
           AND f.is_reserved_fee_cover IS FALSE
           AND f.system_purpose IS NULL
           FOR SHARE
      ) INTO v_live;
    ELSIF v_row.kind = 'worker' THEN
      SELECT EXISTS (
        SELECT 1
          FROM public.missionaries AS m
          JOIN public.parties AS p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
         WHERE m.tenant_id = p_tenant_id
           AND m.id = v_target
           AND m.party_id = v_binding.party_id
           AND p.import_archived_at IS NULL
      ) INTO v_live;
    ELSE
      SELECT EXISTS (
        SELECT 1
          FROM public.donors AS d
          JOIN public.parties AS p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
         WHERE d.tenant_id = p_tenant_id
           AND d.id = v_target
           AND d.party_id = v_binding.party_id
           AND d.status IS DISTINCT FROM 'archived'
           AND p.import_archived_at IS NULL
      ) INTO v_live;
    END IF;

    IF v_live IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('result', 'paused', 'problem', 'binding_archived');
    END IF;

    RETURN pg_catalog.jsonb_build_object('result', 'unchanged', 'target_id', v_target);
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.import_bindings AS ib
     WHERE ib.tenant_id = p_tenant_id
       AND ib.kind = v_row.kind
       AND ib.target_id = v_target
  ) THEN
    RETURN pg_catalog.jsonb_build_object('result', 'paused', 'problem', 'target_conflict');
  END IF;

  BEGIN
    v_created := private.import_create_person_or_fund(p_tenant_id, p_batch_id, p_row_no);

    IF v_created ? 'problem' THEN
      RETURN pg_catalog.jsonb_build_object('result', 'paused', 'problem', v_created ->> 'problem');
    END IF;

    INSERT INTO private.import_bindings (
      tenant_id,
      source,
      external_id,
      kind,
      row_hash,
      batch_id,
      row_no,
      target_id,
      party_id
    )
    VALUES (
      p_tenant_id,
      v_created ->> 'source',
      v_created ->> 'external_id',
      v_row.kind,
      v_row.row_hash,
      p_batch_id,
      p_row_no,
      (v_created ->> 'target_id')::UUID,
      NULLIF(v_created ->> 'party_id', '')::UUID
    );
  EXCEPTION
    WHEN unique_violation OR foreign_key_violation OR exclusion_violation THEN
      RAISE EXCEPTION 'import_race_conflict'
        USING HINT = 'import_pause';
    WHEN check_violation OR not_null_violation OR string_data_right_truncation THEN
      RAISE EXCEPTION 'invalid_staged_row'
        USING HINT = 'import_pause';
  END;

  RETURN pg_catalog.jsonb_build_object('result', 'created', 'target_id', v_target);
END;
$$;

ALTER FUNCTION tenant_guard.apply_import_person_or_fund(UUID, UUID, BIGINT) OWNER TO postgres;

CREATE OR REPLACE FUNCTION tenant_guard.archive_import_person(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_row_no BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_batch RECORD;
  v_binding RECORD;
  v_lock RECORD;
  v_party RECORD;
  v_kind TEXT;
  v_target UUID;
  v_target_party UUID;
  v_target_status TEXT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF p_tenant_id IS NULL OR (tenant_guard.current_tenant_id() = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'archive_import_person: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT b.state, b.phase
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  IF NOT FOUND OR v_batch.state <> 'reversing' OR v_batch.phase <> 'reverse' THEN
    RAISE EXCEPTION 'import_batch_not_reversing'
      USING ERRCODE = '55000';
  END IF;

  SELECT ib.kind, ib.target_id, ib.party_id
    INTO v_binding
    FROM private.import_bindings AS ib
   WHERE ib.tenant_id = p_tenant_id
     AND ib.batch_id = p_batch_id
     AND ib.row_no = p_row_no;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('result', 'skipped', 'target_id', NULL);
  END IF;

  v_kind := v_binding.kind;
  v_target := v_binding.target_id;

  IF v_binding.kind NOT IN ('worker', 'donor') OR v_binding.party_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('result', 'skipped', 'target_id', v_binding.target_id);
  END IF;

  SELECT p.import_archived_at
    INTO v_party
    FROM public.parties AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.id = v_binding.party_id
     FOR UPDATE;

  IF NOT FOUND OR v_party.import_archived_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('result', 'skipped', 'target_id', v_binding.target_id);
  END IF;

  IF v_binding.kind = 'worker' THEN
    SELECT m.party_id
      INTO v_target_party
      FROM public.missionaries AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.id = v_binding.target_id
       FOR UPDATE;
  ELSE
    SELECT d.party_id, d.status
      INTO v_target_party, v_target_status
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.id = v_binding.target_id
       FOR UPDATE;
  END IF;

  IF NOT FOUND
     OR v_target_party IS DISTINCT FROM v_binding.party_id
     OR (v_binding.kind = 'donor' AND v_target_status IS DISTINCT FROM 'active') THEN
    RETURN pg_catalog.jsonb_build_object('result', 'skipped', 'target_id', v_binding.target_id);
  END IF;

  SELECT ib.touched_at, ib.archived_at
    INTO v_lock
    FROM private.import_bindings AS ib
   WHERE ib.tenant_id = p_tenant_id
     AND ib.batch_id = p_batch_id
     AND ib.row_no = p_row_no
     FOR UPDATE;

  IF NOT FOUND OR v_lock.touched_at IS NOT NULL OR v_lock.archived_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('result', 'skipped', 'target_id', v_target);
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.account_links AS al
     WHERE al.tenant_id = p_tenant_id
       AND al.party_id = v_target_party
  ) THEN
    RETURN pg_catalog.jsonb_build_object('result', 'skipped', 'target_id', v_target);
  END IF;

  UPDATE private.import_bindings AS ib
     SET archived_at = v_now
   WHERE ib.tenant_id = p_tenant_id
     AND ib.batch_id = p_batch_id
     AND ib.row_no = p_row_no;

  UPDATE public.parties AS p
     SET import_archived_at = v_now,
         updated_at = v_now
   WHERE p.tenant_id = p_tenant_id
     AND p.id = v_target_party;

  IF v_kind = 'donor' THEN
    UPDATE public.donors AS d
       SET status = 'archived',
           updated_at = v_now
     WHERE d.tenant_id = p_tenant_id
       AND d.id = v_target;
  END IF;

  RETURN pg_catalog.jsonb_build_object('result', 'archived', 'target_id', v_target);
END;
$$;

ALTER FUNCTION tenant_guard.archive_import_person(UUID, UUID, BIGINT) OWNER TO postgres;

-- Keep the unique email candidate out of the new-donor branch. A share lock
-- on the Party orders this decision with archive_import_person's FOR UPDATE.
-- Preserve the rest of the payment command and its catalog attributes.
DO $guest$
DECLARE
  v_definition TEXT := pg_catalog.pg_get_functiondef('tenant_guard.money_apply_payment_event(uuid)'::regprocedure);
  v_before TEXT := $before$            v_via := 'another_login';
          ELSIF v_donor_id IS NOT NULL THEN
            v_via := 'email_match';$before$;
  v_after CONSTANT TEXT := $after$            v_via := 'another_login';
          ELSIF v_donor_id IS NOT NULL AND NOT EXISTS (
            SELECT 1
              FROM public.donors AS d
              JOIN public.parties AS p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
             WHERE d.tenant_id = v_intake.tenant_id
               AND d.id = v_donor_id
               AND d.status IS DISTINCT FROM 'archived'
               AND p.import_archived_at IS NULL
               FOR SHARE OF p
          ) THEN
            v_donor_id := NULL;
            v_donor_name := NULL;
            v_via := 'archived_donor';
          ELSIF v_donor_id IS NOT NULL THEN
            v_via := 'email_match';$after$;
  v_fallback CONSTANT TEXT := pg_catalog.replace(v_after,
    E'\n               AND p.import_archived_at IS NULL', '');
BEGIN
  IF v_fallback = v_after THEN
    RAISE EXCEPTION 'Expected the Party archive check on the matched donor';
  END IF;
  IF pg_catalog.strpos(v_definition, v_fallback) > 0 THEN
    v_before := v_fallback;
  END IF;
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_before)) <> 2 THEN
    RAISE EXCEPTION 'Expected exactly one email match branch in tenant_guard.money_apply_payment_event';
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_before, v_after);
END
$guest$;

CREATE OR REPLACE FUNCTION private.import_person_latch(
  p_tenant_id UUID,
  p_kind TEXT,
  p_id TEXT,
  p_refuse BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_id UUID;
  v_key RECORD;
  v_binding RECORD;
BEGIN
  IF p_tenant_id IS NULL
     OR p_id IS NULL
     OR p_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN;
  END IF;

  v_id := p_id::UUID;

  FOR v_key IN
    SELECT ib.source, ib.external_id
      FROM private.import_bindings AS ib
     WHERE ib.tenant_id = p_tenant_id
       AND p_kind = 'party'
       AND ib.party_id = v_id
       AND ib.touched_at IS NULL
    UNION ALL
    SELECT ib.source, ib.external_id
      FROM private.import_bindings AS ib
     WHERE ib.tenant_id = p_tenant_id
       AND p_kind IN ('worker', 'donor', 'person')
       AND ib.kind IN ('worker', 'donor')
       AND (p_kind = 'person' OR ib.kind = p_kind)
       AND ib.target_id = v_id
       AND ib.touched_at IS NULL
  LOOP
    SELECT ib.touched_at, ib.archived_at
      INTO v_binding
      FROM private.import_bindings AS ib
     WHERE ib.tenant_id = p_tenant_id
       AND ib.source = v_key.source
       AND ib.external_id = v_key.external_id
       FOR UPDATE;

    IF v_binding.archived_at IS NOT NULL THEN
      IF p_refuse THEN
        RAISE EXCEPTION 'import_person_archived'
          USING ERRCODE = '55000',
                DETAIL = 'This person was archived when an import was reversed.';
      END IF;
    ELSIF v_binding.touched_at IS NULL THEN
      UPDATE private.import_bindings AS ib
         SET touched_at = pg_catalog.clock_timestamp()
       WHERE ib.tenant_id = p_tenant_id
         AND ib.source = v_key.source
         AND ib.external_id = v_key.external_id;
    END IF;
  END LOOP;
END;
$$;

ALTER FUNCTION private.import_person_latch(UUID, TEXT, TEXT, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.import_person_latch(UUID, TEXT, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION private.import_person_touch()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_kind TEXT := TG_ARGV[0];
  v_column TEXT := TG_ARGV[1];
  v_mode TEXT := TG_ARGV[2];
  v_new JSONB;
  v_old JSONB;
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_new := pg_catalog.to_jsonb(NEW);
  END IF;

  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_old := pg_catalog.to_jsonb(OLD);
  END IF;

  IF v_mode = 'self' THEN
    PERFORM private.import_person_latch(
      NULLIF(v_old ->> 'tenant_id', '')::UUID,
      v_kind,
      v_old ->> v_column,
      FALSE
    );

    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE'
     AND (v_new ->> v_column) IS NOT DISTINCT FROM (v_old ->> v_column)
     AND (v_new ->> 'tenant_id') IS NOT DISTINCT FROM (v_old ->> 'tenant_id') THEN
    RETURN NULL;
  END IF;

  IF (v_new ->> v_column) IS NOT NULL THEN
    PERFORM private.import_person_latch(
      NULLIF(v_new ->> 'tenant_id', '')::UUID,
      v_kind,
      v_new ->> v_column,
      v_mode = 'refuse'
    );
  END IF;

  IF (v_old ->> v_column) IS NOT NULL THEN
    PERFORM private.import_person_latch(
      NULLIF(v_old ->> 'tenant_id', '')::UUID,
      v_kind,
      v_old ->> v_column,
      FALSE
    );
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.import_person_touch() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.import_person_touch()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE TRIGGER import_person_touch_ministry_assignment_id
  AFTER INSERT OR DELETE OR UPDATE OF ministry_assignment_id ON public.donors
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'ministry_assignment_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.funds
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_ministry_assignment_id
  AFTER INSERT OR DELETE OR UPDATE OF ministry_assignment_id ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'ministry_assignment_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_ministry_assignment_id
  AFTER INSERT OR DELETE OR UPDATE OF ministry_assignment_id ON public.follows
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'ministry_assignment_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.donor_pledges
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_ministry_assignment_id
  AFTER INSERT OR DELETE OR UPDATE OF ministry_assignment_id ON public.follower_requests
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'ministry_assignment_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_ministry_assignment_id
  AFTER INSERT OR DELETE OR UPDATE OF ministry_assignment_id ON public.missionary_tasks
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'ministry_assignment_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.campaigns
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.member_care_activities
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.member_care_goals
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.member_care_requirements
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.member_care_private_notes
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.staged_gifts
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.staged_gift_allocations
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.giving_target_entity_locks
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.donation_intake_lines
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_ministry_assignment_id
  AFTER INSERT OR DELETE OR UPDATE OF ministry_assignment_id ON public.publication_policies
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'ministry_assignment_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_ministry_assignment_id
  AFTER INSERT OR DELETE OR UPDATE OF ministry_assignment_id ON public.ministry_media_uploads
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'ministry_assignment_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_ministry_assignment_id
  AFTER INSERT OR DELETE OR UPDATE OF ministry_assignment_id ON public.ministry_profile_revisions
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'ministry_assignment_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_worker_id
  AFTER INSERT OR DELETE OR UPDATE OF worker_id ON private.profile_review_holds
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'worker_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_ministry_assignment_id
  AFTER INSERT OR DELETE OR UPDATE OF ministry_assignment_id ON public.publish_intents
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'ministry_assignment_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.donations
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.donation_saga_outbox
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.donations
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

-- A monthly payment can bind a donor before staff resolve its allocation.
-- Such a donor is already in use even if there is no donation row yet.
CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.recurring_groups
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.follows
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.donor_feed_preferences
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.donor_activities
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.donor_pledges
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.follower_requests
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.missionary_tasks
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_creator_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF creator_donor_id ON public.campaigns
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'creator_donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.notification_queue
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_recipient_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF recipient_donor_id ON public.notification_queue
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'recipient_donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.pledge_charge_attempts
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.donation_saga_outbox
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.staged_gifts
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.contribution_operation_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_recipient_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF recipient_donor_id ON public.contribution_notification_events
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'recipient_donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_existing_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF existing_donor_id ON public.donor_merge_candidates
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'existing_donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_incoming_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF incoming_donor_id ON public.donor_merge_candidates
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'incoming_donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_merged_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF merged_donor_id ON public.donor_merge_redirects
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'merged_donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_surviving_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF surviving_donor_id ON public.donor_merge_redirects
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'surviving_donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_merged_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF merged_donor_id ON public.donor_merge_audit
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'merged_donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_surviving_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF surviving_donor_id ON public.donor_merge_audit
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'surviving_donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_avatar_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_avatar_donor_id ON public.media_uses
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_avatar_donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.donor_avatar_uploads
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.donor_avatar_clears
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF donor_id ON private.receipt_resend_authorizations
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_party_id
  AFTER INSERT OR DELETE OR UPDATE OF party_id ON public.account_links
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('party', 'party_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_party_id
  AFTER INSERT OR DELETE OR UPDATE OF party_id ON public.membership_invitations
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('party', 'party_id', 'refuse');

CREATE OR REPLACE TRIGGER import_person_touch_linked_record_id
  AFTER INSERT OR DELETE OR UPDATE OF linked_record_id ON public.crm_notes
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('person', 'linked_record_id', 'latch');

CREATE OR REPLACE TRIGGER import_person_touch_record_id
  AFTER INSERT OR DELETE OR UPDATE OF record_id ON public.mission_control_task_links
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('person', 'record_id', 'latch');

DO $posted$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_trigger AS t
     WHERE t.tgrelid = 'public.posted_gift_lines'::regclass
       AND t.tgname = 'import_person_touch_missionary_id'
       AND NOT t.tgisinternal
  ) THEN
    CREATE TRIGGER import_person_touch_missionary_id
      AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON public.posted_gift_lines
      FOR EACH ROW
      EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'latch');
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_trigger AS t
     WHERE t.tgrelid = 'public.posted_gifts'::regclass
       AND t.tgname = 'import_person_touch_donor_id'
       AND NOT t.tgisinternal
  ) THEN
    CREATE TRIGGER import_person_touch_donor_id
      AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.posted_gifts
      FOR EACH ROW
      EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_trigger AS t
     WHERE t.tgrelid = 'public.gift_receipt_facts'::regclass
       AND t.tgname = 'import_person_touch_donor_id'
       AND NOT t.tgisinternal
  ) THEN
    CREATE TRIGGER import_person_touch_donor_id
      AFTER INSERT OR DELETE OR UPDATE OF donor_id ON public.gift_receipt_facts
      FOR EACH ROW
      EXECUTE FUNCTION private.import_person_touch('donor', 'donor_id', 'latch');
  END IF;
END
$posted$;

CREATE OR REPLACE TRIGGER import_person_touch_self
  AFTER UPDATE OR DELETE ON public.parties
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('party', 'id', 'self');

CREATE OR REPLACE TRIGGER import_person_touch_self
  AFTER UPDATE OR DELETE ON private.party_restricted
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('party', 'party_id', 'self');

CREATE OR REPLACE TRIGGER import_person_touch_self
  AFTER UPDATE OR DELETE ON public.donors
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('donor', 'id', 'self');

CREATE OR REPLACE TRIGGER import_person_touch_self
  AFTER UPDATE OR DELETE ON public.missionaries
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'id', 'self');

CREATE OR REPLACE FUNCTION public.unreviewed_worker_security_levels()
RETURNS TABLE (
  party_id UUID,
  missionary_id UUID,
  display_name TEXT,
  security_level TEXT,
  created_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p.id, m.id, p.display_name, p.security_level, p.created_at
    FROM public.parties AS p
    JOIN public.missionaries AS m
      ON m.tenant_id = p.tenant_id
     AND m.party_id = p.id
   WHERE p.tenant_id = authz.current_tenant_id()
     AND p.security_level_source = 'unreviewed_default'
     AND p.import_archived_at IS NULL
     AND authz.has_staff_membership(authz.current_tenant_id(), NULL)
   ORDER BY p.created_at, p.id;
$$;

ALTER FUNCTION public.unreviewed_worker_security_levels() OWNER TO postgres;

COMMENT ON FUNCTION public.unreviewed_worker_security_levels() IS
  'Workers of the request''s tenant whose security level was never confirmed (W5-R7), for the tenant''s staff (AL-2678). A worker archived by an import reversal leaves the list (AL-2686).';

NOTIFY pgrst, 'reload schema';

COMMIT;
