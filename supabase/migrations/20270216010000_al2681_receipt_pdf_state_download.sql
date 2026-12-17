-- EXPAND-EXCEPTION: The revoke on public.donor_own_receipt_file_states(uuid[]) restates existing exclusions for PUBLIC, anon, service_role and tenant_guard and re-grants EXECUTE to authenticated in the same transaction. Signatures, owners, marks and grants for running callers stay unchanged. issue=AL-2681
-- AL-2681 / AL-2671: scoped caller-session receipt PDF state and download
-- readers built on the single current-receipt source decision.
--
-- What changes:
-- 1. private.receipt_file_projection_proof(uuid, jsonb): computes whether a
--    facts snapshot references a worker or fund, detects missing fund targets,
--    and returns the permitted printed receiptProjection SHA-256 digests
--    (live and frozen publication-safe worker projections).
-- 2. private.current_receipt_file_projection(uuid, uuid): evaluates
--    private.current_receipt_source(tenant, gift) on the highest facts_version
--    first, selects only the admitted template_version row (never falling back
--    to an older facts_version or to template 1 on v>=2), verifies storage
--    object presence, receiptProjection and byte size, and returns a typed
--    projection covering ready, pending, reissuing, unavailable and not_due.
-- 3. public.donor_own_receipt_file_states(uuid[]) (replaced whole): keeps its
--    exact signature, owner, marks, grants and status domain for the previous
--    release during rollout, while routing through
--    private.current_receipt_file_projection so withdrawn, out-of-scope,
--    inconsistent, wrong-template or unsafe files are never reported ready.
-- 4. public.donor_own_receipt_file_projections(uuid[]): caller-session reader
--    for donor giving history, returning safe state only (no storage keys or
--    hashes) for the caller's own gifts in the active tenant.
-- 5. public.donor_own_receipt_file_download(uuid): caller-session download
--    gate for GET /api/donor/receipt-files/[postedGiftId]; returns no rows for
--    unowned, foreign or not_due gifts, hides storage details unless ready,
--    and supports currentness reproof after storage lookup.
-- 6. public.staff_receipt_file_projection(uuid): caller-session reader for
--    GET /api/admin/contributions/[contributionId]/receipt-file and /pdf;
--    requires active staff assignment holding admin.gifts.manage, resolves the
--    posted gift in authz.current_tenant_id(), returns no rows for unknown,
--    foreign or not_due gifts before checking the tenant policy's
--    pdf_capability via authz.assignment_holds, and hides storage details
--    unless ready.
--
-- Expand only: two private helpers, three new authenticated SECURITY DEFINER
-- functions, and one backwards-compatible body replacement. No table DDL, no
-- row mutation, and no edits to private.receipt_reissues queue writers or
-- consumers.
--
-- Locks: read on a replay of every migration, CREATE FUNCTION, CREATE OR
-- REPLACE FUNCTION, ALTER FUNCTION OWNER, REVOKE and GRANT take only catalog
-- locks and zero table DDL locks. lock_timeout = '5s' prevents queueing.
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('private.receipt_file_projection_proof(uuid,jsonb)') IS NOT NULL
--    AND to_regprocedure('private.current_receipt_file_projection(uuid,uuid)') IS NOT NULL
--    AND to_regprocedure('public.donor_own_receipt_file_projections(uuid[])') IS NOT NULL
--    AND to_regprocedure('public.donor_own_receipt_file_download(uuid)') IS NOT NULL
--    AND to_regprocedure('public.staff_receipt_file_projection(uuid)') IS NOT NULL
--    AND has_function_privilege('authenticated', 'public.donor_own_receipt_file_projections(uuid[])', 'EXECUTE')
--    AND has_function_privilege('authenticated', 'public.donor_own_receipt_file_download(uuid)', 'EXECUTE')
--    AND has_function_privilege('authenticated', 'public.staff_receipt_file_projection(uuid)', 'EXECUTE')
--    AND NOT has_function_privilege('anon', 'public.donor_own_receipt_file_download(uuid)', 'EXECUTE')
--    AND NOT has_function_privilege('anon', 'public.staff_receipt_file_projection(uuid)', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: after rolling back the application first so no caller invokes the
-- three new RPCs, run as the migrating postgres role to drop the new
-- functions and restore public.donor_own_receipt_file_states(uuid[]) to its
-- prior definition and grants:
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- CREATE OR REPLACE FUNCTION public.donor_own_receipt_file_states(
--   p_posted_gift_ids UUID[]
-- )
-- RETURNS TABLE(
--   posted_gift_id UUID,
--   facts_id UUID,
--   facts_version INTEGER,
--   template_version INTEGER,
--   status TEXT,
--   claimed_at TIMESTAMPTZ,
--   receipt_file_reissue_pending BOOLEAN
-- )
-- LANGUAGE plpgsql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
-- DECLARE
--   v_scope RECORD;
-- BEGIN
--   SELECT s.out_tenant_id AS tenant_id,
--          s.out_user_id AS user_id,
--          s.out_assignment_id AS assignment_id,
--          s.out_donor_id AS donor_id
--     INTO v_scope
--     FROM private.require_caller_donor_scope() AS s;
--
--   IF v_scope.donor_id IS NULL OR p_posted_gift_ids IS NULL OR pg_catalog.cardinality(p_posted_gift_ids) = 0 THEN
--     RETURN;
--   END IF;
--
--   RETURN QUERY
--   WITH latest_facts AS (
--     SELECT DISTINCT ON (f.posted_gift_id)
--            f.id AS facts_id,
--            f.posted_gift_id,
--            f.facts_version,
--            f.donor_id
--       FROM public.gift_receipt_facts AS f
--      WHERE f.tenant_id = v_scope.tenant_id
--        AND f.posted_gift_id = ANY (p_posted_gift_ids)
--      ORDER BY f.posted_gift_id, f.facts_version DESC
--   ),
--   latest_files AS (
--     SELECT DISTINCT ON (rf.facts_id)
--            rf.facts_id,
--            rf.template_version,
--            rf.status,
--            rf.claimed_at,
--            public.receipt_file_reissue_pending(rf) AS receipt_file_reissue_pending
--       FROM public.gift_receipt_files AS rf
--       JOIN latest_facts AS lf
--         ON lf.facts_id = rf.facts_id
--      WHERE rf.tenant_id = v_scope.tenant_id
--        AND lf.donor_id = v_scope.donor_id
--      ORDER BY rf.facts_id, rf.template_version DESC
--   )
--   SELECT lf.posted_gift_id,
--          lf.facts_id,
--          lf.facts_version,
--          rf.template_version,
--          rf.status,
--          rf.claimed_at,
--          rf.receipt_file_reissue_pending
--     FROM latest_facts AS lf
--     JOIN latest_files AS rf
--       ON rf.facts_id = lf.facts_id
--    WHERE lf.donor_id = v_scope.donor_id;
-- END;
-- $$;
--
-- ALTER FUNCTION public.donor_own_receipt_file_states(UUID[]) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.donor_own_receipt_file_states(UUID[])
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.donor_own_receipt_file_states(UUID[])
--   TO authenticated;
--
-- DROP FUNCTION IF EXISTS public.staff_receipt_file_projection(uuid);
-- DROP FUNCTION IF EXISTS public.donor_own_receipt_file_download(uuid);
-- DROP FUNCTION IF EXISTS public.donor_own_receipt_file_projections(uuid[]);
-- DROP FUNCTION IF EXISTS private.current_receipt_file_projection(uuid, uuid);
-- DROP FUNCTION IF EXISTS private.receipt_file_projection_proof(uuid, jsonb);
--
-- COMMIT;
-- SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.receipt_file_projection_proof(
  p_tenant uuid,
  p_lines jsonb
)
RETURNS TABLE(
  has_target_ref boolean,
  missing_fund_ref boolean,
  expected_digests text[]
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_invalid boolean;
  v_live_digest text;
  v_frozen_digest text;
BEGIN
  IF p_lines IS NULL
     OR pg_catalog.jsonb_typeof(p_lines) <> 'array'
     OR pg_catalog.jsonb_array_length(p_lines) = 0 THEN
    has_target_ref := true;
    missing_fund_ref := true;
    expected_digests := ARRAY[]::text[];
    RETURN NEXT;
    RETURN;
  END IF;

  BEGIN
    WITH parsed AS (
      SELECT x.line,
             pg_catalog.jsonb_typeof(x.line) = 'object'
               AND (x.line->>'line_number') ~ '^[1-9][0-9]*$' AS line_ok,
             CASE
               WHEN pg_catalog.jsonb_typeof(x.line) = 'object'
                    AND (x.line->>'line_number') ~ '^[1-9][0-9]*$'
               THEN (x.line->>'line_number')::integer
             END AS line_no,
             CASE
               WHEN pg_catalog.jsonb_typeof(x.line) = 'object'
               THEN NULLIF(x.line->>'missionary_id', '')::uuid
             END AS missionary_id,
             CASE
               WHEN pg_catalog.jsonb_typeof(x.line) = 'object'
               THEN NULLIF(x.line->>'fund_id', '')::uuid
             END AS fund_id
        FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS x(line, ord)
    ),
    resolved AS (
      SELECT p.line,
             p.line_ok,
             p.line_no,
             p.missionary_id,
             p.fund_id,
             f.id AS found_fund_id,
             COALESCE(p.missionary_id, f.missionary_id) AS worker_id
        FROM parsed AS p
        LEFT JOIN public.funds AS f
          ON (f.tenant_id, f.id) = (p_tenant, p.fund_id)
    ),
    worker_labels AS (
      SELECT r.line_no,
             COALESCE(
               NULLIF(
                 pg_catalog.btrim(
                   private.worker_published_name(p_tenant, r.worker_id)
                 ),
                 ''
               ),
               'Project'
             ) AS live_label,
             COALESCE(
               private.receipt_worker_label(
                 p_tenant,
                 r.worker_id,
                 CASE WHEN r.missionary_id IS NOT NULL THEN r.line->>'label' END
               ),
               'Project'
             ) AS frozen_label
        FROM resolved AS r
       WHERE r.line_ok
         AND r.worker_id IS NOT NULL
    )
    SELECT COALESCE(pg_catalog.bool_or(NOT r.line_ok), false),
           COALESCE(pg_catalog.bool_or(r.missionary_id IS NOT NULL OR r.fund_id IS NOT NULL), false),
           COALESCE(pg_catalog.bool_or(r.fund_id IS NOT NULL AND r.missionary_id IS NULL AND r.found_fund_id IS NULL), false),
           (
             SELECT pg_catalog.encode(
                      pg_catalog.sha256(
                        pg_catalog.convert_to(
                          '[' || COALESCE(
                            pg_catalog.string_agg(
                              '[' || wl.line_no::text || ',' || pg_catalog.to_json(wl.live_label)::text || ']',
                              ',' ORDER BY wl.line_no
                            ),
                            ''
                          ) || ']',
                          'UTF8'
                        )
                      ),
                      'hex'
                    )
               FROM worker_labels AS wl
           ),
           (
             SELECT pg_catalog.encode(
                      pg_catalog.sha256(
                        pg_catalog.convert_to(
                          '[' || COALESCE(
                            pg_catalog.string_agg(
                              '[' || wl.line_no::text || ',' || pg_catalog.to_json(wl.frozen_label)::text || ']',
                              ',' ORDER BY wl.line_no
                            ),
                            ''
                          ) || ']',
                          'UTF8'
                        )
                      ),
                      'hex'
                    )
               FROM worker_labels AS wl
           )
      INTO v_invalid, has_target_ref, missing_fund_ref, v_live_digest, v_frozen_digest
      FROM resolved AS r;
  EXCEPTION WHEN invalid_text_representation THEN
    has_target_ref := true;
    missing_fund_ref := true;
    expected_digests := ARRAY[]::text[];
    RETURN NEXT;
    RETURN;
  END;

  IF v_invalid OR missing_fund_ref THEN
    has_target_ref := true;
    missing_fund_ref := true;
    expected_digests := ARRAY[]::text[];
  ELSIF v_frozen_digest IS NOT DISTINCT FROM v_live_digest THEN
    expected_digests := ARRAY[v_live_digest];
  ELSE
    expected_digests := ARRAY[v_live_digest, v_frozen_digest];
  END IF;

  RETURN NEXT;
END;
$function$;

ALTER FUNCTION private.receipt_file_projection_proof(uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_file_projection_proof(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.current_receipt_file_projection(
  p_tenant uuid,
  p_gift uuid
)
RETURNS TABLE(
  posted_gift_id uuid,
  donor_id uuid,
  source_decision private.receipt_source_decision,
  file_state text,
  pending_reason text,
  facts_id uuid,
  facts_version integer,
  receipt_number bigint,
  template_version integer,
  file_id uuid,
  file_status text,
  claimed_at timestamptz,
  receipt_file_reissue_pending boolean,
  storage_key text,
  sha256 text,
  byte_size bigint,
  requires_projection_check boolean,
  expected_projection_digests text[]
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_gift public.posted_gifts%ROWTYPE;
  v_head public.gift_receipt_facts%ROWTYPE;
  v_source record;
  v_template integer;
  v_file public.gift_receipt_files%ROWTYPE;
  v_proof record;
  v_obj record;
BEGIN
  SELECT g.*
    INTO v_gift
    FROM public.posted_gifts AS g
   WHERE (g.tenant_id, g.id) = (p_tenant, p_gift);

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT f.*
    INTO v_head
    FROM public.gift_receipt_facts AS f
   WHERE (f.tenant_id, f.posted_gift_id) = (p_tenant, p_gift)
   ORDER BY f.facts_version DESC
   LIMIT 1;

  SELECT s.decision, s.facts_id, s.facts_version
    INTO v_source
    FROM private.current_receipt_source(p_tenant, p_gift) AS s;

  posted_gift_id := v_gift.id;
  donor_id := v_gift.donor_id;
  source_decision := v_source.decision;
  pending_reason := NULL;
  facts_id := NULL;
  facts_version := NULL;
  receipt_number := NULL;
  template_version := NULL;
  file_id := NULL;
  file_status := NULL;
  claimed_at := NULL;
  receipt_file_reissue_pending := false;
  storage_key := NULL;
  sha256 := NULL;
  byte_size := NULL;
  requires_projection_check := true;
  expected_projection_digests := ARRAY[]::text[];

  IF v_source.decision IN (
    'out_of_scope',
    'issuer_not_supported',
    'issuer_tax_id_missing',
    'donor_legal_name_missing',
    'withdrawn'
  ) THEN
    file_state := 'not_due';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_source.decision IS NULL
     OR v_source.decision NOT IN ('current', 'pending_reissue', 'unsafe_projection')
     OR v_head.id IS NULL
     OR (v_source.decision = 'current' AND
         (v_source.facts_id, v_source.facts_version) IS DISTINCT FROM (v_head.id, v_head.facts_version)) THEN
    file_state := 'unavailable';
    pending_reason := CASE WHEN v_source.decision = 'missing_facts' THEN 'missing_facts' ELSE 'inconsistent' END;
    IF v_head.id IS NOT NULL AND v_head.donor_id = v_gift.donor_id THEN
      facts_id := v_head.id;
      facts_version := v_head.facts_version;
      receipt_number := v_head.receipt_number;
    END IF;
    RETURN NEXT;
    RETURN;
  END IF;

  facts_id := v_head.id;
  facts_version := v_head.facts_version;
  receipt_number := v_head.receipt_number;
  v_template := private.receipt_file_template(v_head.facts_version);
  template_version := v_template;

  SELECT r.*
    INTO v_file
    FROM public.gift_receipt_files AS r
   WHERE (r.tenant_id, r.facts_id, r.template_version) = (p_tenant, v_head.id, v_template);

  IF FOUND THEN
    file_id := v_file.id;
    file_status := v_file.status;
    claimed_at := v_file.claimed_at;
  END IF;

  IF v_source.decision = 'pending_reissue' THEN
    file_state := 'reissuing';
    pending_reason := 'awaiting_safe_reissue';
    receipt_file_reissue_pending := true;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_file.id IS NULL THEN
    IF v_template > 1 AND EXISTS (
      SELECT 1
        FROM public.gift_receipt_files AS old_r
       WHERE old_r.tenant_id = p_tenant
         AND old_r.facts_id = v_head.id
         AND old_r.template_version < v_template
         AND old_r.status = 'ready'
    ) THEN
      file_state := 'unavailable';
      pending_reason := 'template_unknown';
      RETURN NEXT;
      RETURN;
    END IF;

    file_state := 'pending';
    pending_reason := 'awaiting_render';
    RETURN NEXT;
    RETURN;
  END IF;

  IF public.receipt_file_reissue_pending(v_file) IS TRUE THEN
    file_state := 'reissuing';
    pending_reason := 'awaiting_safe_reissue';
    receipt_file_reissue_pending := true;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_file.status = 'ready'
     AND v_file.storage_key IS NOT NULL
     AND v_file.sha256 IS NOT NULL
     AND v_file.byte_size IS NOT NULL
     AND v_file.byte_size > 0 THEN
    SELECT pr.has_target_ref, pr.missing_fund_ref, pr.expected_digests
      INTO v_proof
      FROM private.receipt_file_projection_proof(p_tenant, v_head.lines_snapshot) AS pr;

    IF v_proof.missing_fund_ref OR pg_catalog.cardinality(v_proof.expected_digests) = 0 THEN
      file_state := 'reissuing';
      pending_reason := 'awaiting_safe_reissue';
      receipt_file_reissue_pending := true;
      RETURN NEXT;
      RETURN;
    END IF;

    SELECT o.id,
           COALESCE(
             pg_catalog.to_jsonb(o)->'user_metadata'->>'receiptProjection',
             o.metadata->>'receiptProjection'
           ) AS printed_projection,
           o.metadata->>'size' AS stored_size
      INTO v_obj
      FROM storage.objects AS o
     WHERE o.bucket_id = 'gift-files'
       AND o.name COLLATE "C" = v_file.storage_key;

    IF NOT FOUND OR v_obj.stored_size IS DISTINCT FROM v_file.byte_size::text THEN
      file_state := 'unavailable';
      pending_reason := 'storage_unavailable';
      RETURN NEXT;
      RETURN;
    END IF;

    IF (v_obj.printed_projection IS NULL AND v_proof.has_target_ref)
       OR (
         v_obj.printed_projection IS NOT NULL
         AND NOT (v_obj.printed_projection = ANY(v_proof.expected_digests))
       ) THEN
      file_state := 'reissuing';
      pending_reason := 'awaiting_safe_reissue';
      receipt_file_reissue_pending := true;
      RETURN NEXT;
      RETURN;
    END IF;

    file_state := 'ready';
    pending_reason := NULL;
    storage_key := v_file.storage_key;
    sha256 := v_file.sha256;
    byte_size := v_file.byte_size;
    requires_projection_check := v_proof.has_target_ref;
    expected_projection_digests := v_proof.expected_digests;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_file.status = 'rendering' THEN
    file_state := 'pending';
    pending_reason := 'awaiting_render';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_file.pending_reason IN ('render_failed', 'template_unknown', 'renderer_not_configured') THEN
    file_state := 'unavailable';
    pending_reason := v_file.pending_reason;
    RETURN NEXT;
    RETURN;
  END IF;

  file_state := 'pending';
  pending_reason := COALESCE(v_file.pending_reason, 'awaiting_render');
  RETURN NEXT;
END;
$function$;

ALTER FUNCTION private.current_receipt_file_projection(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.current_receipt_file_projection(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION public.donor_own_receipt_file_states(
  p_posted_gift_ids UUID[]
)
RETURNS TABLE(
  posted_gift_id UUID,
  facts_id UUID,
  facts_version INTEGER,
  template_version INTEGER,
  status TEXT,
  claimed_at TIMESTAMPTZ,
  receipt_file_reissue_pending BOOLEAN
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL OR p_posted_gift_ids IS NULL OR pg_catalog.cardinality(p_posted_gift_ids) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH requested AS (
    SELECT DISTINCT g_id
      FROM pg_catalog.unnest(p_posted_gift_ids) AS g_id
     WHERE g_id IS NOT NULL
  )
  SELECT p.posted_gift_id,
         p.facts_id,
         p.facts_version,
         p.template_version,
         CASE
           WHEN p.file_state = 'ready' THEN 'ready'
           WHEN p.file_state = 'reissuing' THEN
             CASE
               WHEN p.file_status IN ('ready', 'pending', 'rendering') THEN p.file_status
               ELSE 'pending'
             END
           ELSE
             CASE
               WHEN p.file_status IN ('pending', 'rendering') THEN p.file_status
               ELSE 'pending'
             END
         END AS status,
         p.claimed_at,
         (p.file_state = 'reissuing') AS receipt_file_reissue_pending
    FROM requested AS r
    CROSS JOIN LATERAL private.current_receipt_file_projection(v_scope.tenant_id, r.g_id) AS p
   WHERE p.donor_id = v_scope.donor_id
     AND p.facts_id IS NOT NULL
     AND p.template_version IS NOT NULL
     AND p.file_state IN ('ready', 'pending', 'reissuing');
END;
$function$;

ALTER FUNCTION public.donor_own_receipt_file_states(UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.donor_own_receipt_file_states(UUID[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.donor_own_receipt_file_states(UUID[])
  TO authenticated;

CREATE FUNCTION public.donor_own_receipt_file_projections(
  p_posted_gift_ids uuid[]
)
RETURNS TABLE(
  posted_gift_id uuid,
  file_state text,
  pending_reason text,
  facts_id uuid,
  facts_version integer,
  template_version integer,
  file_status text,
  claimed_at timestamptz,
  receipt_file_reissue_pending boolean
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_scope record;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL OR p_posted_gift_ids IS NULL OR pg_catalog.cardinality(p_posted_gift_ids) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH requested AS (
    SELECT DISTINCT g_id
      FROM pg_catalog.unnest(p_posted_gift_ids) AS g_id
     WHERE g_id IS NOT NULL
  )
  SELECT p.posted_gift_id,
         p.file_state,
         p.pending_reason,
         p.facts_id,
         p.facts_version,
         p.template_version,
         p.file_status,
         p.claimed_at,
         p.receipt_file_reissue_pending
    FROM requested AS r
    CROSS JOIN LATERAL private.current_receipt_file_projection(v_scope.tenant_id, r.g_id) AS p
   WHERE p.donor_id = v_scope.donor_id;
END;
$function$;

ALTER FUNCTION public.donor_own_receipt_file_projections(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.donor_own_receipt_file_projections(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.donor_own_receipt_file_projections(uuid[])
  TO authenticated;

CREATE FUNCTION public.donor_own_receipt_file_download(
  p_posted_gift_id uuid
)
RETURNS TABLE(
  file_state text,
  pending_reason text,
  facts_id uuid,
  facts_version integer,
  receipt_number bigint,
  storage_key text,
  sha256 text,
  byte_size bigint,
  requires_projection_check boolean,
  expected_projection_digests text[]
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_scope record;
  v_proj record;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL OR p_posted_gift_id IS NULL THEN
    RETURN;
  END IF;

  SELECT p.*
    INTO v_proj
    FROM private.current_receipt_file_projection(v_scope.tenant_id, p_posted_gift_id) AS p;

  IF NOT FOUND
     OR v_proj.donor_id IS DISTINCT FROM v_scope.donor_id
     OR v_proj.file_state = 'not_due' THEN
    RETURN;
  END IF;

  file_state := v_proj.file_state;
  pending_reason := v_proj.pending_reason;
  facts_id := v_proj.facts_id;
  facts_version := v_proj.facts_version;
  receipt_number := v_proj.receipt_number;
  storage_key := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.storage_key ELSE NULL END;
  sha256 := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.sha256 ELSE NULL END;
  byte_size := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.byte_size ELSE NULL END;
  requires_projection_check := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.requires_projection_check ELSE true END;
  expected_projection_digests := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.expected_projection_digests ELSE ARRAY[]::text[] END;
  RETURN NEXT;
END;
$function$;

ALTER FUNCTION public.donor_own_receipt_file_download(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.donor_own_receipt_file_download(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.donor_own_receipt_file_download(uuid)
  TO authenticated;

CREATE FUNCTION public.staff_receipt_file_projection(
  p_contribution_id uuid
)
RETURNS TABLE(
  file_state text,
  pending_reason text,
  facts_id uuid,
  facts_version integer,
  receipt_number bigint,
  file_status text,
  storage_key text,
  sha256 text,
  byte_size bigint,
  requires_projection_check boolean,
  expected_projection_digests text[]
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_posted_gift_id uuid;
  v_proj record;
  v_pdf_capability text;
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_contribution_id IS NULL THEN
    RETURN;
  END IF;

  SELECT g.id
    INTO v_posted_gift_id
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = v_tenant_id
     AND g.donation_id = p_contribution_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT p.*
    INTO v_proj
    FROM private.current_receipt_file_projection(v_tenant_id, v_posted_gift_id) AS p;

  IF NOT FOUND OR v_proj.file_state = 'not_due' THEN
    RETURN;
  END IF;

  SELECT COALESCE(pol.pdf_capability, 'contributions.manage_receipts')
    INTO v_pdf_capability
    FROM public.contribution_receipt_delivery_policies AS pol
   WHERE pol.tenant_id = v_tenant_id;

  v_pdf_capability := COALESCE(v_pdf_capability, 'contributions.manage_receipts');

  IF authz.assignment_holds(v_pdf_capability) IS NOT TRUE THEN
    RAISE EXCEPTION 'Forbidden: requires %', v_pdf_capability
      USING ERRCODE = '42501',
            HINT = 'missing_pdf_capability';
  END IF;

  file_state := v_proj.file_state;
  pending_reason := v_proj.pending_reason;
  facts_id := v_proj.facts_id;
  facts_version := v_proj.facts_version;
  receipt_number := v_proj.receipt_number;
  file_status := v_proj.file_status;
  storage_key := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.storage_key ELSE NULL END;
  sha256 := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.sha256 ELSE NULL END;
  byte_size := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.byte_size ELSE NULL END;
  requires_projection_check := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.requires_projection_check ELSE true END;
  expected_projection_digests := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.expected_projection_digests ELSE ARRAY[]::text[] END;
  RETURN NEXT;
END;
$function$;

ALTER FUNCTION public.staff_receipt_file_projection(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_receipt_file_projection(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_receipt_file_projection(uuid)
  TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
