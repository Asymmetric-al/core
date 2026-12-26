-- Rollback of 20270357366000_al2671_worker_identity_writer.sql. The four
-- replaced functions and the table comment return, byte for byte, to the text in
-- force before it, with their owners and grants, and the writer is dropped. No
-- stored row changes: workers already imported keep their audit rows.
--
-- Run it before the rollback of 20270326010000, which replaces the import
-- function by a full text. Either order with the application works.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected RECORD;
BEGIN
  FOR v_expected IN
    SELECT * FROM (VALUES
      ('tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)', '58443a7c472520186629ea5d933c9ff9'),
      ('private.import_create_person_or_fund(uuid,uuid,bigint)', '4ed2924fd3fdce675a002ccd56aa09ef'),
      ('tenant_guard.commit_import(uuid,uuid,text,jsonb,text)', '7ac6964f78ce806708d988b3d0a67fa2'),
      ('tenant_guard.apply_import_person_or_fund(uuid,uuid,bigint)', '212b90cf3855164293454c9e05fd68b8')
    ) AS f (signature, body)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.body THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_expected.signature;
    END IF;
  END LOOP;
END
$check$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.set_worker_identity(p_tenant_id uuid, p_party_id uuid, p_legal_name text, p_real_country text, p_precise_location text, p_display_name text, p_security_level text, p_public_alias text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id UUID;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_reason TEXT;
  v_legal TEXT;
  v_party RECORD;
  v_open_gifts uuid[];
  v_gift_id uuid;
  v_after RECORD;
  v_created BOOLEAN;
  v_fresh BOOLEAN;
  v_level TEXT;
  v_source TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;
  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR ('safety.restrict_publication' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  v_legal := private.normalize_safety_text(p_legal_name);
  IF v_legal IS NULL THEN
    RAISE EXCEPTION 'A legal name is required' USING ERRCODE = '22023';
  END IF;

  FOR attempt IN 1..5 LOOP
    BEGIN
      SELECT COALESCE(array_agg(g.id ORDER BY g.id),'{}'::uuid[]) INTO v_open_gifts
        FROM (SELECT s.id FROM public.staged_gifts s
               WHERE s.tenant_id=p_tenant_id AND s.id IN (SELECT private.open_gifts_for_worker_party(p_tenant_id,p_party_id))
               ORDER BY s.id FOR UPDATE OF s) g;
      PERFORM p.id FROM public.parties p WHERE p.tenant_id=p_tenant_id
       AND (p.id=p_party_id OR p.id IN (
         SELECT m.party_id FROM public.staged_gift_allocations a
         LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(a.tenant_id,a.fund_id)
         JOIN public.missionaries m ON (m.tenant_id,m.id)=(a.tenant_id,COALESCE(a.missionary_id,f.missionary_id))
         WHERE a.tenant_id=p_tenant_id AND a.staged_gift_id=ANY(v_open_gifts)))
       ORDER BY p.id FOR UPDATE OF p;
      IF EXISTS (SELECT 1 FROM private.open_gifts_for_worker_party(p_tenant_id,p_party_id) id
                  WHERE NOT (id = ANY(v_open_gifts))) THEN
        RAISE EXCEPTION 'Worker gift set changed' USING ERRCODE='P6001';
      END IF;
      EXIT;
    EXCEPTION WHEN SQLSTATE 'P6001' THEN
      IF attempt=5 THEN RAISE EXCEPTION 'Worker gifts changed during restriction. Retry.' USING ERRCODE='40001'; END IF;
    END;
  END LOOP;
  SELECT p.id, p.security_level, p.security_level_source, p.public_alias, p.do_not_publish
    INTO v_party
    FROM public.parties AS p
   WHERE p.id = p_party_id
     AND p.tenant_id = v_ctx.tenant_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Party with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1 FROM private.party_restricted AS r WHERE r.party_id = v_party.id FOR UPDATE;
  v_created := NOT FOUND;
  v_fresh := v_party.security_level = 'standard'
             AND v_party.security_level_source = 'unreviewed_default'
             AND v_party.public_alias IS NULL;

  IF v_created AND v_fresh THEN
    v_level := COALESCE(p_security_level, 'standard');
    v_source := CASE WHEN p_security_level IS NULL THEN 'unreviewed_default' ELSE 'manual' END;
    IF v_level NOT IN ('standard', 'sensitive', 'restricted', 'high_risk') THEN
      RAISE EXCEPTION 'Unknown security level' USING ERRCODE = '22023';
    END IF;
    UPDATE public.parties AS p
       SET security_level = v_level,
           security_level_source = v_source,
           public_alias = private.normalize_safety_text(p_public_alias),
           display_name = COALESCE(NULLIF(pg_catalog.btrim(p_display_name), ''), p.display_name),
           updated_at = pg_catalog.now()
     WHERE p.id = v_party.id;
  ELSE
    IF p_security_level IS NOT NULL OR p_public_alias IS NOT NULL THEN
      RAISE EXCEPTION 'A worker''s level and alias change through restrict_worker_publication and lift_worker_restriction'
        USING ERRCODE = '22023';
    END IF;
    IF NULLIF(pg_catalog.btrim(p_display_name), '') IS NOT NULL THEN
      UPDATE public.parties AS p
         SET display_name = pg_catalog.btrim(p_display_name),
             updated_at = pg_catalog.now()
       WHERE p.id = v_party.id;
    END IF;
  END IF;

  IF v_created THEN
    INSERT INTO private.party_restricted (party_id, tenant_id, legal_name, real_country, precise_location)
    VALUES (v_party.id, v_ctx.tenant_id, v_legal,
            NULLIF(pg_catalog.btrim(p_real_country), ''), NULLIF(pg_catalog.btrim(p_precise_location), ''));
  ELSE
    UPDATE private.party_restricted AS r
       SET legal_name = v_legal,
           real_country = NULLIF(pg_catalog.btrim(p_real_country), ''),
           precise_location = NULLIF(pg_catalog.btrim(p_precise_location), ''),
           updated_at = pg_catalog.now()
     WHERE r.party_id = v_party.id;
  END IF;

  SELECT p.security_level, p.security_level_source, p.public_alias, p.do_not_publish
    INTO v_after
    FROM public.parties AS p
   WHERE p.id = v_party.id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'worker_identity_set',
    'party',
    v_party.id::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'created', v_created,
      'security_level', v_after.security_level,
      'security_level_source', v_after.security_level_source,
      'before', pg_catalog.jsonb_build_object(
        'security_level', v_party.security_level,
        'security_level_source', v_party.security_level_source,
        'alias_set', v_party.public_alias IS NOT NULL,
        'do_not_publish', v_party.do_not_publish
      ),
      'after', pg_catalog.jsonb_build_object(
        'security_level', v_after.security_level,
        'security_level_source', v_after.security_level_source,
        'alias_set', v_after.public_alias IS NOT NULL,
        'do_not_publish', v_after.do_not_publish
      ),
      'alias_changed', private.normalize_safety_text(v_party.public_alias)
                       IS DISTINCT FROM private.normalize_safety_text(v_after.public_alias)
    )
  );

  IF p_security_level IS NOT NULL AND p_security_level NOT IN ('standard','sensitive')
     AND v_party.security_level IS DISTINCT FROM p_security_level THEN
    FOREACH v_gift_id IN ARRAY v_open_gifts LOOP
      PERFORM private.hold_restricted_gift_lines(p_tenant_id,v_gift_id,true);
    END LOOP;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'party_id', v_party.id,
    'created', v_created,
    'security_level', v_after.security_level,
    'security_level_source', v_after.security_level_source
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION tenant_guard.commit_import(uuid, uuid, text, jsonb, text) TO tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.commit_import(uuid,uuid,text,jsonb,text)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  change text[];
BEGIN
  FOREACH change SLICE 1 IN ARRAY ARRAY[
    ARRAY[$old$  IF COALESCE((v_batch.expected #>> '{counts,worker}')::BIGINT, 0) > 0 THEN
    PERFORM tenant_guard.lock_live_assignment(v_ctx, 'safety.restrict_publication');
  END IF;

  v_now := pg_catalog.clock_timestamp();

  UPDATE private.import_batches AS b
     SET actor_id = v_ctx.actor_id,
$old$, $new$  v_now := pg_catalog.clock_timestamp();

  UPDATE private.import_batches AS b
     SET actor_id = v_ctx.actor_id,
$new$]
  ] LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, change[1])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    definition := pg_catalog.replace(definition, change[1], change[2]);
  END LOOP;
  EXECUTE definition;
END
$patch$;

REVOKE EXECUTE ON FUNCTION tenant_guard.commit_import(uuid, uuid, text, jsonb, text) FROM tenant_guard;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.apply_import_person_or_fund(uuid,uuid,bigint)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  change text[];
BEGIN
  FOREACH change SLICE 1 IN ARRAY ARRAY[
    ARRAY[$old$    RETURN pg_catalog.jsonb_build_object('result', 'paused', 'problem', 'target_conflict');
  END IF;

  IF v_row.kind = 'worker'
     AND NOT tenant_guard.prove_live_assignment(
       p_tenant_id, v_batch.actor_id, v_batch.assignment_id, 'safety.restrict_publication'
     ) THEN
    RETURN pg_catalog.jsonb_build_object('result', 'paused', 'problem', 'authority_revoked');
  END IF;

$old$, $new$    RETURN pg_catalog.jsonb_build_object('result', 'paused', 'problem', 'target_conflict');
  END IF;

$new$],
    ARRAY[$old$  SELECT b.state, b.phase, b.actor_id, b.assignment_id
    INTO v_batch
$old$, $new$  SELECT b.state, b.phase
    INTO v_batch
$new$]
  ] LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, change[1])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    definition := pg_catalog.replace(definition, change[1], change[2]);
  END LOOP;
  EXECUTE definition;
END
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'private.import_create_person_or_fund(uuid,uuid,bigint)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  change text[];
BEGIN
  FOREACH change SLICE 1 IN ARRAY ARRAY[
    ARRAY[$old$      VALUES (v_party, p_tenant_id, private.fold_name_for_screening(v_alias), 'import', v_now);
    END IF;

    PERFORM private.write_worker_identity(
      p_tenant_id, v_batch.actor_id, v_batch.assignment_id, v_party,
      v_legal_name, NULL, NULL, NULL,
      CASE WHEN v_level_source = 'manual' THEN v_level END,
      v_alias, NULL, p_batch_id, p_row_no
    );

    IF v_alias IS NOT NULL THEN
      UPDATE public.parties AS p SET display_name = v_alias WHERE p.id = v_party;
    END IF;

$old$, $new$      VALUES (v_party, p_tenant_id, private.fold_name_for_screening(v_alias), 'import', v_now);
    END IF;

$new$],
    ARRAY[$old$    -- An alias becomes the display name after the level is set: the alias rule
    -- compares the two when the level rises.
    INSERT INTO public.parties (tenant_id, display_name, import_batch_id)
    VALUES (p_tenant_id, CASE WHEN v_alias IS NULL THEN 'Imported worker' ELSE '-' END, p_batch_id)
    RETURNING id INTO v_party;

$old$, $new$    INSERT INTO public.parties (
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

$new$],
    ARRAY[$old$  SELECT b.state, b.phase, b.source, b.actor_id, b.assignment_id
    INTO v_batch
$old$, $new$  SELECT b.state, b.phase, b.source
    INTO v_batch
$new$]
  ] LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, change[1])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    definition := pg_catalog.replace(definition, change[1], change[2]);
  END LOOP;
  EXECUTE definition;
END
$patch$;

DROP FUNCTION private.write_worker_identity(uuid, uuid, uuid, uuid, text, text, text, text, text, text, text, uuid, bigint);

COMMENT ON TABLE private.party_restricted IS
  'A worker''s legal identity (Phase 10, AL-2678). Read only through public.read_party_restricted; written only by tenant_guard.set_worker_identity.';

COMMIT;
