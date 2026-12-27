-- Rollback of 20270357210000_al578_receipt_disclosures.sql (AL-578).
-- The ten replaced functions get their earlier text back, the trigger and the
-- eight new functions are dropped, and the read policy of the attention items
-- gets its earlier text. The four columns of public.gift_receipt_facts stay with
-- their constraints and field policy rows, because issued versions never change
-- and they hold what each version stated and which gift date it used. A version
-- written while this file is in force gets disclosure = 'older' and no pinned
-- date.
--
-- After it, the receipt job makes a receipt that waited for an answer, without a
-- statement. So keep RECEIPT_FILE_RENDERING_ENABLED off until the migration is
-- applied again. A stored file with layout 3 or 4 is not offered or mailed. The
-- Finance work for waiting receipts stays open and nothing closes it: the
-- migration does that again after it is applied again. A gift that got a new
-- receipt version during the rollback stays as before this change. Its receipt
-- states nothing, and its open Finance work must be closed by hand. When the lines
-- of such a gift shared one benefit (deductibility.is_shared), that new version
-- takes the value off each line and loses the mark: check its amount by hand.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER gift_receipt_facts_answer_task ON public.gift_receipt_facts;

CREATE OR REPLACE FUNCTION private.receipt_deductibility(
  p_lines JSONB,
  p_total_cents BIGINT,
  OUT lines JSONB,
  OUT deductible_cents BIGINT
)
RETURNS RECORD
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_usable BOOLEAN;
BEGIN
  SELECT pg_catalog.bool_and(COALESCE(
           (x.line ->> 'amount_cents') ~ '^[0-9]{1,15}$'
           AND CASE x.line -> 'deductibility' ->> 'source'
                 WHEN 'fee_cover' THEN true
                 ELSE x.line -> 'deductibility' ->> 'source' IN ('line', 'fund', 'legal_entity', 'tenant', 'built_in')
                      AND CASE x.line #>> '{deductibility,answer,deductibility_policy}'
                            WHEN 'has_goods_services' THEN
                              (x.line #>> '{deductibility,answer,goods_services_fmv}') ~ '^[1-9][0-9]{0,7}$'
                            ELSE x.line #>> '{deductibility,answer,deductibility_policy}'
                                 IN ('fully_deductible', 'non_deductible', 'in_kind')
                          END
               END, false))
    INTO v_usable
    FROM pg_catalog.jsonb_array_elements(p_lines) AS x(line);
  IF v_usable IS NOT TRUE THEN
    RETURN;
  END IF;

  WITH item AS (
    SELECT x.n,
           x.line,
           (x.line ->> 'amount_cents')::BIGINT AS amount,
           x.line -> 'deductibility' AS d,
           x.line #>> '{deductibility,answer,deductibility_policy}' AS policy,
           CASE x.line -> 'deductibility' ->> 'source'
             WHEN 'line' THEN 'line:' || x.n
             WHEN 'fund' THEN 'fund:' || (x.line ->> 'fund_id')
             ELSE x.line -> 'deductibility' ->> 'source'
           END AS holder
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS x(line, n)
  ), shared AS (
    -- What is left of one answer's value once the lines before took theirs.
    SELECT i.*,
           GREATEST(0, (i.d #>> '{answer,goods_services_fmv}')::BIGINT - COALESCE(
             pg_catalog.sum(i.amount) OVER (
               PARTITION BY i.holder ORDER BY i.n ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0))::BIGINT AS value_left,
           i.n = pg_catalog.max(i.n) OVER (PARTITION BY i.holder) AS is_last
      FROM item AS i
  ), valued AS (
    SELECT s.*,
           CASE WHEN s.policy = 'has_goods_services' THEN
             CASE WHEN s.is_last THEN s.value_left ELSE LEAST(s.value_left, s.amount) END
           END AS value
      FROM shared AS s
  ), answered AS (
    SELECT v.*,
           CASE v.policy
             WHEN 'fully_deductible' THEN v.amount
             WHEN 'has_goods_services' THEN GREATEST(0, v.amount - v.value)
             WHEN 'non_deductible' THEN 0
           END AS deductible
      FROM valued AS v
  ), gift AS (
    -- A covered fee counts when something else in the gift does, and also when
    -- nothing else is left of a gift that counted in full.
    SELECT COALESCE(pg_catalog.bool_or(a.deductible > 0) FILTER (WHERE a.holder <> 'fee_cover')
                    OR pg_catalog.bool_and(a.policy = 'fully_deductible') FILTER (WHERE a.holder <> 'fee_cover'), false) AS is_deductible,
           COALESCE(pg_catalog.bool_and(a.d -> 'is_confirmed' = 'true'::JSONB) FILTER (WHERE a.holder <> 'fee_cover'), false) AS is_confirmed
      FROM answered AS a
  ), stated AS (
    SELECT a.n,
           a.line,
           a.amount,
           f.deductible,
           pg_catalog.jsonb_build_object(
             'source', a.d -> 'source',
             'answer', a.d -> 'answer',
             'deductibility_policy', f.policy,
             'deductible_amount', f.deductible,
             'goods_services_fmv', a.value,
             'quid_pro_quo', a.d #> '{answer,quid_pro_quo}',
             'in_kind_description', a.d #> '{answer,in_kind_description}',
             'is_deductible', CASE f.policy
                                WHEN 'fully_deductible' THEN true
                                WHEN 'has_goods_services' THEN f.deductible > 0
                                ELSE false
                              END,
             'is_confirmed', CASE WHEN a.holder = 'fee_cover' THEN g.is_confirmed
                                  ELSE COALESCE(a.d -> 'is_confirmed' = 'true'::JSONB, false) END
           ) AS facts
      FROM answered AS a
     CROSS JOIN gift AS g
     CROSS JOIN LATERAL (
       SELECT CASE WHEN a.holder <> 'fee_cover' THEN a.policy
                   WHEN g.is_deductible THEN 'fully_deductible'
                   ELSE 'non_deductible' END AS policy,
              CASE WHEN a.holder <> 'fee_cover' THEN a.deductible
                   WHEN g.is_deductible THEN a.amount
                   ELSE 0 END AS deductible
     ) AS f
  )
  SELECT pg_catalog.jsonb_agg(
           s.line || pg_catalog.jsonb_build_object('deductibility', s.facts) ORDER BY s.n),
         COALESCE(pg_catalog.sum(s.deductible), 0)
    INTO lines, deductible_cents
    FROM stated AS s
  HAVING pg_catalog.sum(s.amount) = p_total_cents;
END;
$$;

CREATE OR REPLACE FUNCTION private.serialize_receipt_fact_version()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  prior public.gift_receipt_facts%ROWTYPE;
  stated record;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW.posted_gift_id::text, 2681));
  SELECT f.* INTO prior FROM public.gift_receipt_facts f
   WHERE f.tenant_id=NEW.tenant_id AND f.posted_gift_id=NEW.posted_gift_id
   ORDER BY f.facts_version DESC LIMIT 1;
  IF NEW.fact_reason='void' AND EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) AS line
     WHERE (line->'amount_cents') IS DISTINCT FROM '0'::jsonb
  ) THEN
    RAISE EXCEPTION 'Every void receipt line must have a zero amount.' USING ERRCODE='23514';
  END IF;
  IF NEW.facts_version=1 AND prior.id IS NOT NULL THEN
    RETURN NEW; -- Existing initial inserts retain their unique/ON CONFLICT behavior.
  END IF;
  IF NEW.facts_version <> COALESCE(prior.facts_version,0)+1 THEN
    RAISE EXCEPTION 'Receipt version changed.' USING ERRCODE='40001';
  END IF;
  IF (prior.fact_reason='void' AND NOT (NEW.fact_reason='dispute' AND EXISTS (
    SELECT 1 FROM public.gift_disputes c JOIN public.posted_gifts g ON g.tenant_id=c.tenant_id AND g.donation_id=c.donation_id
      JOIN public.posted_gift_entries e ON e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
     WHERE g.tenant_id=NEW.tenant_id AND g.id=NEW.posted_gift_id AND c.status='won'
       AND c.loss_posted AND c.reinstates_void_id=prior.id AND c.reinstatement_fact_id=NEW.id
       AND e.entry_kind='dispute_reinstatement' AND e.source_key=c.dispute_id||'/'||e.posted_gift_line_id::text))
    AND NOT (NEW.fact_reason='refund' AND EXISTS (
    SELECT 1 FROM private.gift_refunds r JOIN public.posted_gifts g
     ON g.tenant_id=r.tenant_id AND g.donation_id=r.donation_id WHERE g.tenant_id=NEW.tenant_id
      AND g.id=NEW.posted_gift_id AND r.state='failed' AND r.posted
      AND r.reinstates_void_id=prior.id AND r.reinstatement_fact_id=NEW.id
      AND EXISTS (SELECT 1 FROM public.posted_gift_entries e WHERE e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
       AND e.entry_kind='refund_reinstatement' AND e.source_key=r.refund_id||'/'||e.posted_gift_line_id::text)))) OR (NEW.fact_reason='void' AND NEW.total_amount_cents<>0) THEN
    RAISE EXCEPTION 'Invalid void receipt revision.' USING ERRCODE='23514';
  END IF;
  IF NEW.fact_reason='worker_restricted' AND (
      prior.id IS NULL OR (NEW.donor_id,NEW.total_amount_cents,NEW.tax_deductible_amount_cents) IS DISTINCT FROM
        (prior.donor_id,prior.total_amount_cents,prior.tax_deductible_amount_cents)
      OR (SELECT pg_catalog.jsonb_agg(l - 'label' ORDER BY n) FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) WITH ORDINALITY a(l,n))
          IS DISTINCT FROM (SELECT pg_catalog.jsonb_agg(l - 'label' ORDER BY n) FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY a(l,n))
  ) THEN
    RAISE EXCEPTION 'A restricted reissue preserves the gift and its money.' USING ERRCODE='23514';
  END IF;
  IF prior.id IS NOT NULL AND (NEW.receipt_number<>prior.receipt_number OR NEW.fact_reason='initial') THEN
    RAISE EXCEPTION 'Invalid successor receipt.' USING ERRCODE='23514';
  END IF;
  IF NEW.fact_reason<>'worker_restricted' THEN
    -- A line that moved to another fund takes staff's own answer for the line,
    -- and without one that fund's. Lines of one receipt share one answer of a fund.
    IF prior.id IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(
        CASE WHEN l.line->'deductibility'->>'source' IN ('fund','legal_entity','tenant','built_in')
                  AND l.line->>'fund_id' IS DISTINCT FROM p.line->>'fund_id' THEN
          l.line || pg_catalog.jsonb_build_object('deductibility',CASE WHEN own.answer IS NOT NULL THEN
            pg_catalog.jsonb_build_object('source','line','answer',own.answer,'is_confirmed',own.is_confirmed)
          ELSE COALESCE(
            (SELECT pg_catalog.jsonb_build_object('source','fund','answer',o.line->'deductibility'->'answer','is_confirmed',true)
               FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) WITH ORDINALITY o(line,n)
              WHERE o.n<>l.n AND o.line->'deductibility'->>'source'='fund' AND o.line->>'fund_id'=l.line->>'fund_id'
              ORDER BY o.n LIMIT 1),
            private.deductibility_in_force(NEW.tenant_id,NEW.legal_entity_id,(l.line->>'fund_id')::uuid))
            || CASE WHEN own.is_confirmed IS FALSE THEN '{"is_confirmed":false}'::jsonb ELSE '{}'::jsonb END
          END)
        ELSE l.line END ORDER BY l.n)
        INTO NEW.lines_snapshot
        FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) WITH ORDINALITY l(line,n)
        LEFT JOIN LATERAL (
          SELECT o.line FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) o(line)
           WHERE o.line->'line_number'=l.line->'line_number' LIMIT 1
        ) p ON true
        LEFT JOIN (
          SELECT a.line_number,a.answer,a.is_confirmed
            FROM public.posted_gifts g
           CROSS JOIN LATERAL private.gift_line_answers(g.tenant_id,g.staged_gift_id,g.donation_id) a
           WHERE g.tenant_id=NEW.tenant_id AND g.id=NEW.posted_gift_id
        ) own ON pg_catalog.to_jsonb(own.line_number)=l.line->'line_number';
    END IF;
    SELECT d.* INTO stated FROM private.receipt_deductibility(NEW.lines_snapshot,NEW.total_amount_cents) d;
    IF stated.deductible_cents IS NOT NULL THEN
      NEW.lines_snapshot := stated.lines;
      NEW.tax_deductible_amount_cents := stated.deductible_cents;
    END IF;
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION private.gift_receipt_files_seed()
RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '1s'
AS $$
BEGIN
  IF NEW.fact_reason = 'void' THEN
    RETURN NULL;
  END IF;

  BEGIN
    INSERT INTO public.gift_receipt_files (tenant_id, facts_id, template_version)
    VALUES (NEW.tenant_id, NEW.id, private.receipt_file_template(NEW.facts_version))
    ON CONFLICT ON CONSTRAINT gift_receipt_files_facts_template_key DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'gift_receipt_files_seed skipped facts row % (%): the next claim seeds it', NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.receipt_file_admitted(r public.gift_receipt_files)
RETURNS boolean
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_facts public.gift_receipt_facts%ROWTYPE;
  v_source record;
BEGIN
  SELECT f.* INTO v_facts
    FROM public.gift_receipt_facts AS f
   WHERE (f.tenant_id, f.id) = (r.tenant_id, r.facts_id);

  IF NOT FOUND
     OR v_facts.fact_reason = 'void'
     OR r.template_version IS DISTINCT FROM private.receipt_file_template(v_facts.facts_version) THEN
    RETURN false;
  END IF;

  SELECT s.decision, s.facts_id INTO v_source
    FROM private.current_receipt_source(r.tenant_id, v_facts.posted_gift_id) AS s;

  RETURN (v_source.decision = 'current' AND v_source.facts_id = r.facts_id)
      OR (
           v_source.decision = 'unsafe_projection'
           AND NOT EXISTS (
                 SELECT 1
                   FROM public.gift_receipt_facts AS n
                  WHERE n.tenant_id = r.tenant_id
                    AND n.posted_gift_id = v_facts.posted_gift_id
                    AND n.facts_version > v_facts.facts_version
               )
         );
END;
$$;

CREATE OR REPLACE FUNCTION private.receipt_target_admission(p_tenant uuid, p_facts uuid)
RETURNS TABLE(
  posted_gift_id uuid,
  staged_gift_id uuid,
  donor_id uuid,
  facts_version integer,
  is_head boolean,
  head_void boolean,
  decision text,
  is_current boolean,
  file_id uuid,
  template_version integer,
  sha256 text
)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  fact public.gift_receipt_facts%ROWTYPE;
  head public.gift_receipt_facts%ROWTYPE;
  src record;
BEGIN
  SELECT f.* INTO fact
    FROM public.gift_receipt_facts f
   WHERE (f.tenant_id, f.id) = (p_tenant, p_facts);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT f.* INTO head
    FROM public.gift_receipt_facts f
   WHERE (f.tenant_id, f.posted_gift_id) = (p_tenant, fact.posted_gift_id)
   ORDER BY f.facts_version DESC
   LIMIT 1;
  SELECT g.staged_gift_id, s.donor_id
    INTO staged_gift_id, donor_id
    FROM public.posted_gifts g
    LEFT JOIN public.staged_gifts s ON (s.tenant_id, s.id) = (g.tenant_id, g.staged_gift_id)
   WHERE (g.tenant_id, g.id) = (p_tenant, fact.posted_gift_id);
  posted_gift_id := fact.posted_gift_id;
  facts_version := fact.facts_version;
  is_head := head.id = fact.id;
  head_void := head.fact_reason = 'void';
  is_current := false;
  IF is_head THEN
    SELECT s.decision::text AS decision, s.facts_id
      INTO src
      FROM private.current_receipt_source(p_tenant, fact.posted_gift_id) s;
    decision := src.decision;
    is_current := src.decision = 'current' AND src.facts_id = fact.id;
  END IF;
  IF is_current THEN
    SELECT r.id, r.template_version, r.sha256
      INTO file_id, template_version, sha256
      FROM public.gift_receipt_files r
     WHERE (r.tenant_id, r.facts_id) = (p_tenant, fact.id)
       AND r.status = 'ready'
       AND r.sha256 IS NOT NULL
       AND r.template_version = private.receipt_file_template(fact.facts_version)
       AND private.receipt_file_admitted(r)
     ORDER BY r.id
     LIMIT 1;
  END IF;
  RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION private.current_receipt_file_projection(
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

CREATE OR REPLACE FUNCTION public.gift_receipt_file_claim(p_limit integer, p_max_template integer, p_claimed uuid[])
RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rows JSONB;
  v_next RECORD;
  v_row public.gift_receipt_files%ROWTYPE;
  v_ids UUID[] := '{}';
  v_due BIGINT := 0;
  v_oldest_due_seconds BIGINT;
  v_put_off INTEGER := 0;
  v_examined INTEGER := 0;
BEGIN
  IF p_limit IS NULL OR p_limit < 0 OR p_limit > 25 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_limit must be between 0 and 25'
      USING ERRCODE = '22023';
  END IF;

  IF p_max_template IS NULL OR p_max_template < 1 OR p_max_template > 2 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_max_template must be 1 or 2'
      USING ERRCODE = '22023';
  END IF;

  IF p_limit > 0 THEN
    PERFORM private.process_receipt_reissues(p_limit);

    IF COALESCE(pg_catalog.cardinality(p_claimed), 0) = 0 THEN
      INSERT INTO public.gift_receipt_files (tenant_id, facts_id, template_version)
      SELECT f.tenant_id, f.id, private.receipt_file_template(f.facts_version)
        FROM public.gift_receipt_facts AS f
       WHERE f.fact_reason <> 'void'
         AND NOT EXISTS (
               SELECT 1
                 FROM public.gift_receipt_files AS r
                WHERE r.tenant_id = f.tenant_id
                  AND r.facts_id = f.id
                  AND (r.status = 'ready'
                       OR r.template_version = private.receipt_file_template(f.facts_version))
             )
         AND NOT EXISTS (
               SELECT 1
                 FROM public.gift_receipt_facts AS n
                WHERE n.tenant_id = f.tenant_id
                  AND n.posted_gift_id = f.posted_gift_id
                  AND n.facts_version > f.facts_version
             )
       ORDER BY f.created_at, f.id
       LIMIT 200
      ON CONFLICT ON CONSTRAINT gift_receipt_files_facts_template_key DO NOTHING;
    END IF;

    UPDATE public.gift_receipt_files AS r
       SET status = 'pending',
           pending_reason = 'render_failed',
           claim_token = NULL,
           claimed_at = NULL,
           updated_at = pg_catalog.now()
     WHERE r.status = 'rendering'
       AND r.claimed_at < pg_catalog.now() - INTERVAL '10 minutes'
       AND r.attempts >= 3
       AND (
             r.attempts >= 6
             OR NOT EXISTS (
                  SELECT 1
                    FROM storage.objects AS o
                   WHERE o.bucket_id = 'gift-files'
                     AND o.name = r.storage_key
                )
           );
  END IF;

  FOR v_next IN
    SELECT q.id, q.version, q.due, q.oldest_due_seconds
      FROM (
        SELECT r.id,
               r.xmin AS version,
               (r.attempts = 0 AND r.next_attempt_at IS NOT NULL) AS refused,
               COALESCE(r.next_attempt_at, r.created_at) AS claimable_at,
               r.created_at,
               COALESCE(taken.files, 0)
                 + pg_catalog.row_number() OVER (
                     PARTITION BY r.tenant_id
                     ORDER BY (r.attempts = 0 AND r.next_attempt_at IS NOT NULL),
                              COALESCE(r.next_attempt_at, r.created_at),
                              r.created_at,
                              r.id
                   ) AS turn,
               pg_catalog.count(*) OVER () AS due,
               pg_catalog.floor(EXTRACT(EPOCH FROM
                 pg_catalog.statement_timestamp() - pg_catalog.min(r.created_at) OVER ()
               ))::bigint AS oldest_due_seconds
          FROM public.gift_receipt_files AS r
          JOIN public.gift_receipt_facts AS f
            ON f.tenant_id = r.tenant_id
           AND f.id = r.facts_id
          LEFT JOIN (
            SELECT c.tenant_id, pg_catalog.count(*) AS files
              FROM public.gift_receipt_files AS c
             WHERE c.id = ANY (p_claimed)
             GROUP BY c.tenant_id
          ) AS taken
            ON taken.tenant_id = r.tenant_id
         WHERE r.status <> 'ready'
           AND f.fact_reason <> 'void'
           AND r.template_version = private.receipt_file_template(f.facts_version)
           AND r.template_version <= p_max_template
           AND NOT EXISTS (SELECT 1 FROM private.receipt_reissues q
                            WHERE q.tenant_id=f.tenant_id AND q.previous_facts_id=f.id)
           AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= pg_catalog.clock_timestamp())
           AND (
                 r.status = 'pending'
                 OR r.claimed_at < pg_catalog.now() - INTERVAL '10 minutes'
               )
           AND (
                 (
                   r.attempts < 3
                   AND (
                         r.status = 'rendering'
                         OR r.pending_reason IN ('awaiting_render', 'renderer_not_configured')
                       )
                 )
                 OR (
                      r.status = 'rendering'
                      AND r.attempts < 6
                      AND EXISTS (
                            SELECT 1
                              FROM storage.objects AS o
                             WHERE o.bucket_id = 'gift-files'
                               AND o.name = r.storage_key
                          )
                    )
               )
           AND NOT EXISTS (
                 SELECT 1
                   FROM public.gift_receipt_facts AS n
                  WHERE n.tenant_id = f.tenant_id
                    AND n.posted_gift_id = f.posted_gift_id
                    AND n.facts_version > f.facts_version
               )
      ) AS q
     ORDER BY q.turn, q.refused, q.claimable_at, q.created_at, q.id
  LOOP
    v_due := v_next.due;
    v_oldest_due_seconds := v_next.oldest_due_seconds;

    EXIT WHEN pg_catalog.cardinality(v_ids) >= p_limit
           OR v_examined >= p_limit + 64;

    SELECT r.*
      INTO v_row
      FROM public.gift_receipt_files AS r
     WHERE r.id = v_next.id
       AND r.xmin = v_next.version
       FOR UPDATE SKIP LOCKED;

    CONTINUE WHEN NOT FOUND;

    v_examined := v_examined + 1;

    IF private.receipt_file_admitted(v_row) THEN
      v_ids := v_ids || v_row.id;
    ELSE
      UPDATE public.gift_receipt_files AS r
         SET next_attempt_at = pg_catalog.now() + INTERVAL '30 minutes',
             updated_at = pg_catalog.now()
       WHERE r.id = v_row.id;
      v_put_off := v_put_off + 1;
    END IF;
  END LOOP;

  WITH claimed AS (
    UPDATE public.gift_receipt_files AS r
       SET status = 'rendering',
           pending_reason = NULL,
           claim_token = pg_catalog.gen_random_uuid(),
           claimed_at = pg_catalog.now(),
           attempts = r.attempts + 1,
           updated_at = pg_catalog.now(),
           prior_delivery_event_id = CASE
             WHEN r.template_version >= 2 AND r.prior_delivery_checked_at IS NULL
               THEN private.receipt_prior_delivery_event(r.tenant_id, r.facts_id)
             ELSE r.prior_delivery_event_id
           END,
           prior_delivery_checked_at = CASE
             WHEN r.template_version >= 2 AND r.prior_delivery_checked_at IS NULL
               THEN pg_catalog.clock_timestamp()
             ELSE r.prior_delivery_checked_at
           END
     WHERE r.id = ANY (v_ids)
    RETURNING r.id, r.tenant_id, r.facts_id, r.template_version, r.storage_key,
              r.claim_token, r.attempts, r.created_at, r.prior_delivery_event_id
  )
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', c.id,
               'tenant_id', c.tenant_id,
               'template_version', c.template_version,
               'storage_key', c.storage_key,
               'claim_token', c.claim_token,
               'attempt', c.attempts,
               'stored', EXISTS (
                 SELECT 1
                   FROM storage.objects AS o
                  WHERE o.bucket_id = 'gift-files'
                    AND o.name = c.storage_key
               ),
               'facts', pg_catalog.jsonb_build_object(
                 'receipt_number', f.receipt_number,
                 'facts_version', f.facts_version,
                 'fact_reason', f.fact_reason,
                 'donor_legal_name', f.donor_legal_name,
                 'donor_address', f.donor_address,
                 'issuer_legal_name', f.issuer_legal_name,
                 'issuer_country_code', f.issuer_country_code,
                 'issuer_tax_id', f.issuer_tax_id,
                 'currency', f.currency,
                 'gift_date', f.gift_date,
                 'total_amount_cents', f.total_amount_cents,
                 'tax_deductible_amount_cents', f.tax_deductible_amount_cents,
                 'issued_at', f.issued_at
               ),
               'lines', (
                 SELECT COALESCE(
                          pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                              'line_number', (e.line ->> 'line_number')::INTEGER,
                              'amount_cents', (e.line ->> 'amount_cents')::BIGINT,
                              'kind', CASE
                                        WHEN e.line ->> 'missionary_id' IS NOT NULL
                                          OR fd.missionary_id IS NOT NULL THEN 'worker'
                                        WHEN COALESCE((e.line ->> 'is_fee_cover')::BOOLEAN, false) THEN 'fee'
                                        ELSE 'organization'
                                      END,
                              'name', CASE
                                        WHEN e.line ->> 'missionary_id' IS NOT NULL
                                          THEN private.receipt_worker_label(c.tenant_id,(e.line ->> 'missionary_id')::uuid,e.line ->> 'label')
                                        WHEN fd.missionary_id IS NOT NULL
                                          THEN private.worker_published_name(c.tenant_id, fd.missionary_id)
                                        ELSE e.line ->> 'label'
                                      END,
                              'restriction_class', CASE
                                                     WHEN e.line ->> 'missionary_id' IS NOT NULL
                                                       OR fd.missionary_id IS NOT NULL
                                                       OR COALESCE((e.line ->> 'is_fee_cover')::BOOLEAN, false) THEN NULL
                                                     WHEN e.line ? 'restriction_class' THEN e.line ->> 'restriction_class'
                                                     WHEN fd.fund_kind = 'organization' THEN fd.restriction_class
                                                     ELSE NULL
                                                   END
                            )
                            ORDER BY (e.line ->> 'line_number')::INTEGER
                          ),
                          '[]'::JSONB
                        )
                   FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) AS e(line)
                   LEFT JOIN public.funds AS fd
                     ON fd.tenant_id = c.tenant_id
                    AND fd.id = NULLIF(e.line ->> 'fund_id', '')::UUID
               )
             ) || CASE
                    WHEN c.template_version >= 2
                      THEN pg_catalog.jsonb_build_object('replaces_prior', c.prior_delivery_event_id IS NOT NULL)
                    ELSE '{}'::JSONB
                  END
             ORDER BY c.created_at, c.id
           ),
           '[]'::JSONB
         )
    INTO v_rows
    FROM claimed AS c
    JOIN public.gift_receipt_facts AS f
      ON f.tenant_id = c.tenant_id
     AND f.id = c.facts_id;

  RETURN pg_catalog.jsonb_build_object(
    'rows', v_rows,
    'put_off', v_put_off,
    'due', v_due,
    'oldest_due_seconds', v_oldest_due_seconds
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.gift_receipt_file_hold()
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held INTEGER;
BEGIN
  PERFORM private.process_receipt_reissues(10);
  UPDATE public.gift_receipt_files AS r
     SET pending_reason = 'renderer_not_configured',
         updated_at = pg_catalog.now()
   WHERE r.status = 'pending'
     AND r.pending_reason = 'awaiting_render'
     AND private.receipt_file_admitted(r);
  GET DIAGNOSTICS v_held = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object('held', v_held);
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.set_gift_line_deductibility(
  p_tenant_id UUID,
  p_line_id UUID,
  p_answer JSONB,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_answer JSONB;
  v_reason TEXT;
  v_before JSONB;
  v_donation UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.apply_corrections');
  v_answer := private.read_deductibility_answer(p_answer);
  v_reason := private.read_deductibility_reason(p_reason);

  SELECT l.donation_id,
         private.deductibility_answer(
           l.deductibility_policy, l.goods_services_fmv, l.quid_pro_quo, l.in_kind_description)
    INTO v_donation, v_before
    FROM public.donation_intake_lines AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.id = p_line_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'gift_line_not_found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.donation_intake_lines AS l
     SET deductibility_policy = v_answer ->> 'deductibility_policy',
         goods_services_fmv = (v_answer ->> 'goods_services_fmv')::BIGINT,
         quid_pro_quo = v_answer ->> 'quid_pro_quo',
         in_kind_description = v_answer ->> 'in_kind_description'
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.id = p_line_id;

  PERFORM private.log_deductibility(
    v_ctx, 'gift_line_deductibility_set', 'donation_intake_line', p_line_id,
    pg_catalog.jsonb_build_object(
      'donation_id', v_donation, 'before', v_before, 'after', v_answer, 'reason', v_reason));

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_ctx.tenant_id, 'line_id', p_line_id, 'donation_id', v_donation, 'answer', v_answer);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.gift_deductibility_inputs(p_tenant_id UUID, p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_result JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

  SELECT pg_catalog.jsonb_build_object(
           'currency', le.currency,
           'legal_entity_default', le.deductibility_policy,
           'tenant_default', private.tenant_deductibility_default(v_ctx.tenant_id),
           'lines', pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'line_id', l.id,
               'line_number', l.line_number,
               'amount', l.amount,
               'is_fee_cover', l.is_fee_cover,
               'designation_name', COALESCE(
                 f.name, private.worker_public_name_in_tenant(v_ctx.tenant_id, l.missionary_id)),
               'override', private.deductibility_answer(
                 l.deductibility_policy, l.goods_services_fmv, l.quid_pro_quo, l.in_kind_description),
               'fund', CASE WHEN f.id IS NOT NULL THEN
                 pg_catalog.jsonb_build_object(
                   'id', f.id,
                   'answer', private.deductibility_answer(
                     f.deductibility_policy, f.goods_services_fmv, f.quid_pro_quo, f.in_kind_description)
                 )
               END
             )
             ORDER BY l.line_number
           )
         )
    INTO v_result
    FROM public.donation_intake_lines AS l
    JOIN public.legal_entities AS le
      ON le.tenant_id = l.tenant_id
     AND le.id = l.legal_entity_id
    LEFT JOIN public.funds AS f
      ON f.tenant_id = l.tenant_id
     AND f.id = l.fund_id
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.donation_id = p_donation_id
   GROUP BY le.id;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'gift_lines_not_found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_result || pg_catalog.jsonb_build_object('receipt', (
    SELECT pg_catalog.jsonb_build_object(
             'receipt_number', r.receipt_number,
             'version', r.facts_version,
             'issued_at', r.issued_at,
             'total_amount', r.total_amount_cents,
             'deductible_amount', r.tax_deductible_amount_cents,
             'uses_answers', r.uses_answers,
             'is_before_current_answer', r.uses_answers AND r.differs,
             'leaves_out_an_answer', r.uses_answers AND r.leaves_out
           )
      FROM (
        SELECT f.receipt_number, f.facts_version, f.issued_at,
               f.total_amount_cents, f.tax_deductible_amount_cents,
               (
                 SELECT COALESCE(
                          pg_catalog.bool_and(COALESCE(x.line -> 'deductibility' ? 'source', false))
                          AND pg_catalog.sum((x.line ->> 'amount_cents')::BIGINT) = f.total_amount_cents, false)
                   FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) AS x(line)
               ) AS uses_answers,
               (
                 SELECT pg_catalog.bool_or(
                          c.current_answer -> 'answer' IS DISTINCT FROM c.frozen -> 'answer'
                          OR (c.frozen ->> 'source' = 'built_in' AND c.current_answer ->> 'source' <> 'built_in')
                          -- The lines of a fund share one benefit. A line with its
                          -- own answer does not share it.
                          OR (c.shares_fund
                              AND c.frozen #>> '{answer,deductibility_policy}' = 'has_goods_services'
                              AND (c.frozen ->> 'source' = 'line') <> (c.current_answer ->> 'source' = 'line')))
                   FROM (
                     SELECT x.line -> 'deductibility' AS frozen,
                            pg_catalog.count(*) FILTER (WHERE NOT pl.is_fee_cover)
                              OVER (PARTITION BY x.line ->> 'fund_id') > 1 AS shares_fund,
                            CASE
                              WHEN own.answer IS NOT NULL THEN pg_catalog.jsonb_build_object(
                                'source', 'line', 'answer', own.answer)
                              WHEN pl.is_fee_cover THEN '{"source": "fee_cover", "answer": null}'::JSONB
                              ELSE private.deductibility_in_force(
                                g.tenant_id, g.legal_entity_id, (x.line ->> 'fund_id')::UUID)
                            END AS current_answer
                       FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) AS x(line)
                       LEFT JOIN public.posted_gift_lines AS pl
                         ON pl.tenant_id = g.tenant_id
                        AND pl.posted_gift_id = g.id
                        AND pl.line_number = (x.line ->> 'line_number')::INTEGER
                       LEFT JOIN private.gift_line_answers(g.tenant_id, g.staged_gift_id, g.donation_id) AS own
                         ON own.line_number = pl.line_number
                   ) AS c
               ) AS differs,
               EXISTS (
                 SELECT 1
                   FROM private.gift_line_answers(g.tenant_id, g.staged_gift_id, g.donation_id) AS own
                  WHERE own.answer IS NOT NULL
                    AND NOT own.is_confirmed
               ) AS leaves_out
          FROM public.posted_gifts AS g
          JOIN public.gift_receipt_facts AS f
            ON f.tenant_id = g.tenant_id
           AND f.posted_gift_id = g.id
         WHERE g.tenant_id = v_ctx.tenant_id
           AND g.donation_id = p_donation_id
         ORDER BY f.facts_version DESC
         LIMIT 1
      ) AS r
  ));
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.receipt_answer_task();
DROP FUNCTION private.release_answered_receipts(INTEGER);
DROP FUNCTION private.release_receipt_of_answer(UUID, UUID);
DROP FUNCTION private.release_answered_receipt(UUID, UUID, BOOLEAN);
DROP FUNCTION private.answered_receipt_lines(public.gift_receipt_facts, BOOLEAN);
DROP FUNCTION private.receipt_leaves_out_an_answer(UUID, UUID);
DROP FUNCTION private.receipt_file_template(public.gift_receipt_facts);
DROP FUNCTION private.receipt_disclosure(TEXT, TEXT, TEXT, BIGINT, JSONB, BOOLEAN);

ALTER POLICY "mission control attention items staff select" ON public.mission_control_attention_items
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
    AND (issue_type NOT IN ('payment_event_deferred','payment_unmatched','payment_refund_review','payment_dispute',
                            'recurring_request_unconfirmed')
         OR (SELECT authz.assignment_holds('contributions.apply_corrections')))
    AND (issue_type NOT IN ('payment_account_disconnected','payment_account_restricted')
         OR (SELECT authz.assignment_holds('payments.manage_account'))));

NOTIFY pgrst, 'reload schema';
COMMIT;
