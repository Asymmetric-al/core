-- Rollback of 20270326010000_al2671_worker_safety_alias_rule.sql, run after the
-- application release that calls the new signatures is rolled back. The seven
-- replaced functions return, byte for byte, to the text in force before that
-- file, with their owners, grants and comments unchanged. The new functions
-- and private.worker_pseudonym_confirmations are dropped: the confirmations are
-- lost, their audit rows stay. No Party changes in either direction.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.worker_alias_warnings();
DROP FUNCTION public.create_worker(uuid, text, text, text, text, text, text, uuid, text, boolean);
DROP FUNCTION public.restrict_worker_publication(uuid, uuid, text, text, boolean, text, boolean);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.restrict_worker_publication(p_tenant_id uuid, p_party_id uuid, p_security_level text, p_public_alias text, p_do_not_publish boolean, p_reason text)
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
  v_party RECORD;
  v_open_gifts uuid[];
  v_gift_id uuid;
  v_levels TEXT[];
  v_after RECORD;
  v_alias TEXT;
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
  v_alias := private.normalize_safety_text(p_public_alias);
  v_levels := ARRAY['standard', 'sensitive', 'restricted', 'high_risk'];
  IF p_security_level IS NOT NULL AND NOT (p_security_level = ANY (v_levels)) THEN
    RAISE EXCEPTION 'Unknown security level' USING ERRCODE = '22023';
  END IF;
  IF p_do_not_publish IS FALSE THEN
    RAISE EXCEPTION 'Clearing do-not-publish is lift_worker_restriction''s' USING ERRCODE = '22023';
  END IF;
  IF p_security_level IS NULL AND v_alias IS NULL AND p_do_not_publish IS NULL THEN
    RAISE EXCEPTION 'Nothing to change' USING ERRCODE = '22023';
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
  IF p_security_level IS NOT NULL
     AND pg_catalog.array_position(v_levels, p_security_level) < pg_catalog.array_position(v_levels, v_party.security_level) THEN
    RAISE EXCEPTION 'Lowering a level is lift_worker_restriction''s' USING ERRCODE = '22023';
  END IF;

  UPDATE public.parties AS p
     SET security_level = COALESCE(p_security_level, p.security_level),
         security_level_source = CASE WHEN p_security_level IS NULL THEN p.security_level_source ELSE 'manual' END,
         public_alias = COALESCE(v_alias, p.public_alias),
         do_not_publish = COALESCE(p_do_not_publish, p.do_not_publish),
         updated_at = pg_catalog.now()
   WHERE p.id = v_party.id
  RETURNING p.security_level, p.security_level_source, p.public_alias, p.do_not_publish INTO v_after;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'worker_publication_restricted',
    'party',
    v_party.id::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'before', pg_catalog.jsonb_build_object(
        'security_level', v_party.security_level,
        'security_level_source', v_party.security_level_source,
        'do_not_publish', v_party.do_not_publish
      ),
      'after', pg_catalog.jsonb_build_object(
        'security_level', v_after.security_level,
        'security_level_source', v_after.security_level_source,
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
    'security_level', v_after.security_level,
    'security_level_source', v_after.security_level_source,
    'do_not_publish', v_after.do_not_publish
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.create_worker(p_tenant_id uuid, p_display_name text, p_legal_name text, p_real_country text, p_precise_location text, p_security_level text, p_public_alias text, p_legal_entity_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_reason TEXT;
  v_display TEXT;
  v_party UUID;
  v_worker UUID;
  v_identity JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  v_display := private.normalize_safety_text(p_display_name);
  IF v_display IS NULL THEN
    RAISE EXCEPTION 'A display name is required' USING ERRCODE = '22023';
  END IF;
  IF private.normalize_safety_text(p_legal_name) IS NULL THEN
    RAISE EXCEPTION 'A legal name is required' USING ERRCODE = '22023';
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

  SELECT w.party_id, w.assignment_id
    INTO v_party, v_worker
    FROM private.insert_worker(v_ctx.tenant_id, v_display, p_legal_entity_id) AS w;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'worker_created',
    'party',
    v_party::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'worker_id', v_worker
    )
  );

  v_identity := tenant_guard.set_worker_identity(
    v_ctx.tenant_id, v_party, p_legal_name, p_real_country, p_precise_location,
    v_display, p_security_level, p_public_alias, p_reason
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_ctx.tenant_id,
    'party_id', v_party,
    'assignment_id', v_worker,
    'security_level', v_identity->>'security_level',
    'security_level_source', v_identity->>'security_level_source'
  );
END;
$function$;

DROP FUNCTION tenant_guard.create_worker(uuid, text, text, text, text, text, text, uuid, text, boolean);
DROP FUNCTION tenant_guard.restrict_worker_publication(uuid, uuid, text, text, boolean, text, boolean);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.withheld_folded_names_for_parties(p_tenant_id uuid, p_party_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH target_workers AS (
    SELECT m.id AS worker_id,
           p.id AS party_id,
           p.display_name,
           p.public_alias,
           p.do_not_publish,
           CASE
             WHEN p.do_not_publish IS FALSE
               THEN NULLIF(private.fold_name_for_screening(p.public_alias), '')
             ELSE NULL
           END AS allowed_alias,
           CASE
             WHEN p.do_not_publish IS FALSE
               THEN NULLIF(private.web_address_segment_for_screening(p.public_alias), '')
             ELSE NULL
           END AS allowed_alias_slug
      FROM public.missionaries AS m
      JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id
       AND p.id = m.party_id
     WHERE m.tenant_id = p_tenant_id
       AND (p_party_ids IS NULL OR p.id = ANY (p_party_ids))
       AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'))
  ),
  raw_names AS (
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, tw.display_name AS raw_name
      FROM target_workers AS tw
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, tw.public_alias AS raw_name
      FROM target_workers AS tw
     WHERE tw.do_not_publish IS TRUE
       AND tw.public_alias IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, pr.legal_name AS raw_name
      FROM target_workers AS tw
      JOIN private.party_restricted AS pr
        ON pr.tenant_id = p_tenant_id
       AND pr.party_id = tw.party_id
     WHERE pr.legal_name IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, prof_name.val AS raw_name
      FROM target_workers AS tw
      JOIN public.account_links AS al
        ON al.tenant_id = p_tenant_id
       AND al.party_id = tw.party_id
      JOIN public.profiles AS prof
        ON prof.user_id = al.user_id
      CROSS JOIN LATERAL (
        VALUES
          (prof.full_name),
          (prof.display_name),
          (CASE
             WHEN NULLIF(pg_catalog.btrim(COALESCE(prof.first_name, '')), '') IS NOT NULL
              AND NULLIF(pg_catalog.btrim(COALESCE(prof.last_name, '')), '') IS NOT NULL
               THEN pg_catalog.btrim(prof.first_name) || ' ' || pg_catalog.btrim(prof.last_name)
             ELSE NULL
           END),
          (CASE
             WHEN NULLIF(pg_catalog.btrim(COALESCE(prof.first_name, '')), '') IS NOT NULL
              AND NULLIF(pg_catalog.btrim(COALESCE(prof.last_name, '')), '') IS NOT NULL
               THEN pg_catalog.btrim(prof.last_name) || ', ' || pg_catalog.btrim(prof.first_name)
             ELSE NULL
           END)
      ) AS prof_name(val)
     WHERE prof_name.val IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, rev.display_name AS raw_name
      FROM target_workers AS tw
      JOIN public.ministry_profile_revisions AS rev
        ON rev.tenant_id = p_tenant_id
       AND rev.ministry_assignment_id = tw.worker_id
     WHERE rev.display_name IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, f.name AS raw_name
      FROM target_workers AS tw
      JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.missionary_id = tw.worker_id
       AND f.system_purpose IS NULL
     WHERE f.name IS NOT NULL
  ),
  folded_names AS (
    SELECT private.fold_name_for_screening(rn.raw_name) AS folded,
           private.web_address_segment_for_screening(rn.raw_name) AS addr_slug,
           rn.allowed_alias,
           rn.allowed_alias_slug
      FROM raw_names AS rn
     WHERE rn.raw_name IS NOT NULL
  ),
  patterns AS (
    SELECT ' ' || fn.folded || ' ' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
    UNION
    SELECT '-' || fn.addr_slug || '-' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND pg_catalog.strpos(fn.addr_slug, '-') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
       AND (fn.allowed_alias_slug IS NULL OR fn.addr_slug <> fn.allowed_alias_slug)
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT pt.pat ORDER BY pt.pat), '{}'::TEXT[])
    FROM patterns AS pt;
$function$;

CREATE OR REPLACE FUNCTION private.parties_alias_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_problem TEXT;
BEGIN
  v_problem := private.party_alias_problem(NEW.id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.party_restricted_alias_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_problem TEXT;
BEGIN
  PERFORM 1 FROM public.parties AS p WHERE p.id = NEW.party_id FOR SHARE;
  v_problem := private.party_alias_problem(NEW.party_id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.validate_import_row(p_tenant_id uuid, p_batch_id uuid, p_row_no bigint, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  kinds CONSTANT TEXT[] := ARRAY['worker','fund','donor','gift'];
  slug CONSTANT TEXT := '^[A-Za-z0-9_-]{1,100}$';
  uuid_pattern CONSTANT TEXT := '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$';
  amount_pattern CONSTANT TEXT := '^[1-9][0-9]{0,14}$';
  src TEXT;
  k TEXT := p_input->>'kind';
  ext TEXT := p_input->>'external_id';
  hash TEXT := encode(sha256(convert_to(p_input::text, 'UTF8')), 'hex');
  payload JSONB := p_input;
  allowed TEXT[];
  previous TEXT;
  binding private.import_bindings%ROWTYPE;
  ident RECORD;
  target UUID;
  entity UUID;
  target_entity UUID;
  name_key TEXT := CASE WHEN k = 'worker' THEN 'legal_name' ELSE 'name' END;
  normalized_name TEXT;
  normalized_alias TEXT;
  level_name TEXT;
  email_key TEXT;
  line JSONB;
  lines JSONB := '[]';
  pos INTEGER;
  ref TEXT;
  ref_kind TEXT;
  ref_id UUID;
  ref_party UUID;
  staged JSONB;
  v_donor_id UUID;
  total NUMERIC := 0;
  problem TEXT;
BEGIN
  SELECT b.source INTO STRICT src FROM private.import_batches b
   WHERE b.tenant_id = p_tenant_id AND b.id = p_batch_id AND b.state = 'validating';

  <<validate>>
  BEGIN
    allowed := ARRAY['kind','source','external_id'] || CASE k
      WHEN 'worker' THEN ARRAY['legal_name','alias','security_level','legal_entity_id']
      WHEN 'fund' THEN ARRAY['name','restriction_class','legal_entity_id']
      WHEN 'donor' THEN ARRAY['name','email','type']
      WHEN 'gift' THEN ARRAY['donor_ref','gift_date','currency','amount','is_anonymous','lines']
    END;
    IF k IS NULL OR NOT k = ANY(kinds)
       OR jsonb_typeof(p_input->'source') IS DISTINCT FROM 'string'
       OR p_input->>'source' IS DISTINCT FROM src
       OR jsonb_typeof(p_input->'external_id') IS DISTINCT FROM 'string'
       OR ext !~ slug OR p_input - allowed <> '{}'::jsonb THEN
      problem := 'invalid_row';
      EXIT validate;
    END IF;

    SELECT r.kind INTO previous FROM private.import_rows r
     WHERE r.tenant_id = p_tenant_id AND r.batch_id = p_batch_id
       AND r.row_no < p_row_no AND r.code IS NULL
     ORDER BY r.row_no DESC LIMIT 1;
    IF array_position(kinds, previous) > array_position(kinds, k) THEN
      problem := 'wrong_order';
      EXIT validate;
    END IF;
    IF EXISTS (SELECT FROM private.import_rows r WHERE r.tenant_id = p_tenant_id
        AND r.batch_id = p_batch_id AND r.code IS NULL AND r.external_id = ext) THEN
      problem := 'duplicate_id';
      EXIT validate;
    END IF;

    SELECT ib.* INTO binding FROM private.import_bindings ib
     WHERE ib.tenant_id = p_tenant_id AND ib.source = src AND ib.external_id = ext;
    IF FOUND AND (binding.kind <> k OR binding.row_hash <> hash OR binding.archived_at IS NOT NULL) THEN
      problem := 'binding_conflict';
      EXIT validate;
    END IF;
    SELECT e.target_type, e.target_id INTO ident FROM public.external_identifiers e
     WHERE e.tenant_id = p_tenant_id AND e.source = src AND e.external_id = ext;
    IF FOUND AND (ident.target_id IS DISTINCT FROM binding.target_id OR
       ident.target_type <> CASE WHEN k = 'worker' THEN 'missionary' ELSE k END) THEN
      problem := 'identifier_conflict';
      EXIT validate;
    END IF;
    target := coalesce(binding.target_id, gen_random_uuid());

    IF k <> 'gift' THEN
      IF jsonb_typeof(p_input->name_key) IS DISTINCT FROM 'string' THEN
        problem := 'invalid_name';
        EXIT validate;
      END IF;
      IF k = 'fund' THEN
        BEGIN
          normalized_name := private.normalize_fund_text(p_input->>'name');
        EXCEPTION WHEN invalid_parameter_value THEN
          problem := 'fund_text_invalid_characters';
          EXIT validate;
        END;
        IF char_length(normalized_name) NOT BETWEEN 1 AND 160
           OR private.normalize_safety_text(normalized_name) IS NULL THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
      ELSE
        normalized_name := private.normalize_safety_text(p_input->>name_key);
        IF normalized_name IS NULL OR char_length(normalized_name) > 200 THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
      END IF;
    END IF;
    IF k = 'donor' AND coalesce(p_input->'type', 'null')
       NOT IN ('null','"individual"','"church"','"foundation"','"organization"') THEN
      problem := 'invalid_donor_type';
      EXIT validate;
    END IF;
    IF k IN ('worker','fund') THEN
      -- An exact repeat with no explicit entity inherits it from the live target below.
      IF binding.target_id IS NULL OR p_input->>'legal_entity_id' IS NOT NULL THEN
        IF p_input->>'legal_entity_id' IS NULL THEN
          SELECT (array_agg(e.id))[1] INTO entity FROM public.legal_entities e
           WHERE e.tenant_id = p_tenant_id HAVING count(*) = 1;
        ELSIF p_input->>'legal_entity_id' ~ uuid_pattern THEN
          SELECT e.id INTO entity FROM public.legal_entities e
           WHERE e.tenant_id = p_tenant_id AND e.id = (p_input->>'legal_entity_id')::uuid;
        END IF;
        IF entity IS NULL THEN
          problem := 'invalid_entity';
          EXIT validate;
        END IF;
      END IF;
      IF k = 'worker' THEN
        level_name := coalesce(p_input->>'security_level', 'standard');
        IF level_name NOT IN ('standard','sensitive','restricted','high_risk')
           OR jsonb_typeof(p_input->'alias') NOT IN ('string','null') THEN
          problem := 'invalid_worker';
          EXIT validate;
        END IF;
        normalized_alias := private.normalize_safety_text(p_input->>'alias');
        IF char_length(normalized_alias) > 200 THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
        IF level_name IN ('restricted','high_risk') AND (
           normalized_alias IS NULL OR
           lower(private.normalize_safety_text(pg_catalog.normalize(normalized_alias,'NFKC'))) =
           lower(private.normalize_safety_text(pg_catalog.normalize(normalized_name,'NFKC')))) THEN
          problem := 'distinct_alias_required';
          EXIT validate;
        END IF;
        payload := payload || jsonb_build_object('security_level',level_name,
          'security_level_source',CASE WHEN p_input->>'security_level' IS NULL THEN 'unreviewed_default' ELSE 'manual' END);
      ELSIF coalesce(p_input->>'restriction_class','') NOT IN ('unrestricted','purpose_restricted') THEN
        problem := 'invalid_restriction';
        EXIT validate;
      END IF;
    ELSIF k = 'donor' AND p_input->>'email' IS NOT NULL THEN
      email_key := public.normalize_email(p_input->>'email');
      IF jsonb_typeof(p_input->'email') <> 'string' OR email_key IS NULL OR octet_length(email_key) > 254
         OR email_key !~ '^[^[:space:]@]+@[^[:space:]@]+$' THEN
        problem := 'invalid_email';
        EXIT validate;
      END IF;
      IF EXISTS (SELECT FROM private.import_rows r
          WHERE r.tenant_id = p_tenant_id AND r.batch_id = p_batch_id AND r.code IS NULL
            AND r.kind = 'donor' AND public.normalize_email(r.payload->>'email') = email_key)
         OR EXISTS (SELECT FROM public.donors d WHERE d.tenant_id = p_tenant_id
              AND d.email_normalized = email_key AND d.id IS DISTINCT FROM binding.target_id) THEN
        problem := 'email_conflict';
        EXIT validate;
      END IF;
    END IF;
    IF k = 'gift' THEN
      IF jsonb_typeof(p_input->'amount') IS DISTINCT FROM 'string'
         OR p_input->>'amount' !~ amount_pattern
         OR jsonb_typeof(p_input->'is_anonymous') IS DISTINCT FROM 'boolean'
         OR coalesce(p_input->>'currency','') !~ '^[a-z]{3}$'
         OR coalesce(p_input->>'gift_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         OR NOT pg_input_is_valid(p_input->>'gift_date','date')
         OR jsonb_typeof(p_input->'lines') IS DISTINCT FROM 'array' THEN
        problem := 'invalid_gift';
        EXIT validate;
      END IF;
      IF jsonb_array_length(p_input->'lines') NOT BETWEEN 1 AND 20 THEN
        problem := 'invalid_gift';
        EXIT validate;
      END IF;
    END IF;

    -- Position zero is the donor. Reuse the same live-target checks for
    -- repeats of an owner row, even when no gift references that owner.
    IF k = 'gift' OR binding.target_id IS NOT NULL THEN
      FOR pos IN 0..coalesce(jsonb_array_length(p_input->'lines'),0) LOOP
        ref_party := NULL;
        target_entity := NULL;
        staged := NULL;
        IF k <> 'gift' THEN
          ref_kind := k;
          ref_id := binding.target_id;
          ref_party := binding.party_id;
        ELSE
          IF pos = 0 THEN
            ref_kind := 'donor';
            ref := p_input->>'donor_ref';
          ELSE
            line := p_input->'lines'->(pos-1);
            IF jsonb_typeof(line) IS DISTINCT FROM 'object' THEN
              problem := 'invalid_allocation';
              EXIT validate;
            END IF;
            ref_kind := line->>'kind';
            ref := line->>'target_ref';
            IF coalesce(ref_kind,'') NOT IN ('worker','fund')
               OR line - ARRAY['kind','target_ref','amount'] <> '{}'::jsonb
               OR jsonb_typeof(line->'amount') IS DISTINCT FROM 'string'
               OR line->>'amount' !~ amount_pattern THEN
              problem := 'invalid_allocation';
              EXIT validate;
            END IF;
            total := total + (line->>'amount')::numeric;
          END IF;
          IF left(ref,4) = 'ext:' AND substr(ref,5) ~ slug THEN
            SELECT r.payload INTO staged FROM private.import_rows r
             WHERE r.tenant_id = p_tenant_id AND r.batch_id = p_batch_id
               AND r.external_id = substr(ref,5) AND r.code IS NULL
               AND r.kind = ref_kind AND r.row_no < p_row_no;
            -- Only a new staged owner can be used without a live target.
            IF FOUND AND NOT EXISTS (
              SELECT FROM private.import_bindings ib
               WHERE ib.tenant_id = p_tenant_id AND ib.source = src
                 AND ib.external_id = substr(ref,5)
            ) THEN
              ref_id := (staged->>'id')::uuid;
              target_entity := (staged->>'legal_entity_id')::uuid;
            ELSE
              SELECT ib.target_id, ib.party_id INTO ref_id, ref_party
                FROM private.import_bindings ib
               WHERE ib.tenant_id = p_tenant_id AND ib.source = src
                 AND ib.external_id = substr(ref,5) AND ib.kind = ref_kind
                 AND ib.archived_at IS NULL
                 AND (staged IS NULL OR ib.target_id = (staged->>'id')::uuid)
                 AND NOT EXISTS (SELECT FROM public.external_identifiers e
                   WHERE e.tenant_id = p_tenant_id AND e.source = src
                     AND e.external_id = ib.external_id AND (e.target_id <> ib.target_id
                       OR e.target_type <> CASE WHEN ref_kind = 'worker' THEN 'missionary' ELSE ref_kind END));
              staged := NULL;
            END IF;
          ELSIF left(ref,5) = 'core:' AND substr(ref,6) ~ uuid_pattern THEN
            ref_id := substr(ref,6)::uuid;
          ELSE
            problem := 'invalid_reference';
            EXIT validate;
          END IF;
        END IF;

        IF staged IS NULL THEN
          IF ref_kind = 'donor' THEN
            SELECT d.id INTO ref_id FROM public.donors d
              JOIN public.parties p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
             WHERE d.tenant_id = p_tenant_id AND d.id = ref_id AND d.status = 'active'
               AND (ref_party IS NULL OR p.id = ref_party) AND p.import_archived_at IS NULL;
          ELSIF ref_kind = 'worker' THEN
            SELECT m.id, m.legal_entity_id INTO ref_id, target_entity FROM public.missionaries m
              JOIN public.parties p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
             WHERE m.tenant_id = p_tenant_id AND m.id = ref_id
               AND (ref_party IS NULL OR p.id = ref_party) AND p.import_archived_at IS NULL;
          ELSE
            SELECT f.id, f.legal_entity_id INTO ref_id, target_entity FROM public.funds f
             WHERE f.tenant_id = p_tenant_id AND f.id = ref_id AND f.is_active
               AND NOT f.is_reserved_fee_cover AND f.system_purpose IS NULL;
          END IF;
        END IF;
        IF ref_id IS NULL THEN
          problem := 'target_unavailable';
          EXIT validate;
        END IF;
        IF ref_kind = 'donor' THEN
          v_donor_id := ref_id;
        ELSE
          entity := coalesce(entity,target_entity);
          IF target_entity IS NULL OR target_entity <> entity THEN
            problem := 'entity_mismatch';
            EXIT validate;
          END IF;
          IF k = 'gift' THEN
            lines := lines || jsonb_build_array(line || jsonb_build_object('target_ref',ref_id));
          END IF;
        END IF;
      END LOOP;
    END IF;

    IF k IN ('worker','fund') THEN
      payload := payload || jsonb_build_object('legal_entity_id',entity);
    ELSIF k = 'gift' THEN
      IF total <> (p_input->>'amount')::numeric THEN
        problem := 'allocation_sum';
        EXIT validate;
      END IF;
      IF NOT EXISTS (SELECT FROM public.legal_entities e
          WHERE e.tenant_id = p_tenant_id AND e.id = entity AND e.currency = p_input->>'currency') THEN
        problem := 'currency_mismatch';
        EXIT validate;
      END IF;
      IF binding.target_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM public.posted_gifts g
         WHERE g.tenant_id = p_tenant_id AND g.id = target AND g.posting_kind = 'import'
           AND g.legal_entity_id = entity AND g.donor_id = v_donor_id
           AND g.source_occurrence_key = src || ':' || ext
           AND (SELECT jsonb_agg(jsonb_build_object(
                       'kind',CASE WHEN l.missionary_id IS NULL THEN 'fund' ELSE 'worker' END,
                       'target_ref',coalesce(l.missionary_id,l.fund_id),'amount',l.amount::text)
                       ORDER BY l.line_number)
                  FROM public.posted_gift_lines l
                 WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = g.id) = lines
      ) THEN
        problem := 'binding_conflict';
        EXIT validate;
      END IF;
      payload := payload || jsonb_build_object('donor_ref',v_donor_id,'lines',lines,'legal_entity_id',entity);
    END IF;
  END validate;

  IF problem IS NOT NULL THEN
    RETURN jsonb_build_object('kind',NULL,'external_id',NULL,'payload',NULL,'row_hash',hash,'code',problem);
  END IF;
  RETURN jsonb_build_object('kind',k,'external_id',ext,'payload',payload || jsonb_build_object('id',target),
                            'row_hash',hash,'code',NULL);
END;
$function$;

CREATE OR REPLACE FUNCTION private.import_create_person_or_fund(p_tenant_id uuid, p_batch_id uuid, p_row_no bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

    IF v_name IS NULL OR pg_catalog.char_length(v_name) > 200
       OR v_payload ->> 'type' NOT IN ('individual', 'church', 'foundation', 'organization') THEN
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
      id, tenant_id, party_id, ministry_assignment_id, name, email, type, status, import_batch_id, created_at, updated_at
    )
    VALUES (v_target, p_tenant_id, v_party, NULL, v_name, v_email, v_payload ->> 'type', 'active', p_batch_id, v_now, v_now);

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
$function$;

DROP FUNCTION private.require_confirmable_pseudonym(text, text);
DROP FUNCTION private.require_distinct_worker_alias(uuid, uuid);
DROP FUNCTION private.worker_alias_conflicts(uuid, uuid[]);
DROP FUNCTION private.worker_known_names(uuid, uuid[]);
DROP TABLE private.worker_pseudonym_confirmations;
DROP FUNCTION private.alias_is_confirmable(text, text);
DROP FUNCTION private.alias_repeats_name(text, text);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
