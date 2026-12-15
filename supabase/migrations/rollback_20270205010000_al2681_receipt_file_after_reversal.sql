-- Down for 20270205010000_al2681_receipt_file_after_reversal.sql. Roll the
-- receipt-file worker back to the previous release first: it calls the
-- one-argument claim and renders template 1 only. Restores the previous bodies
-- of private.gift_receipt_files_seed, public.gift_receipt_file_finish and
-- public.gift_receipt_file_hold, and restores
-- public.gift_receipt_file_claim(integer) with one intentional predicate added
-- to picked (AND r.template_version = 1), with their owner and grants, then
-- drops the two-argument claim, the three helpers the migration added and the
-- evidence check gift_receipt_files_prior_delivery_check (still dropped because
-- re-applying the forward migration adds it unconditionally). Keeps the two
-- evidence columns and every file row, template-2 rows included: the restored
-- seed and repair create none. Because picked admits template 1 only, the
-- restored claim never hands out a pending or stale rendering template-2 row,
-- so template-1 work behind it is never blocked, no template-2 row is parked as
-- template_unknown or left rendering without evidence, and re-applying the
-- migration claims pending and recoverable rendering template-2 rows with no
-- hand repair. The restored claim's give-up UPDATE stays unchanged: a stale
-- rendering template-2 row that already exhausted its retry budget (3+ attempts
-- with no stored object, or 6+ attempts) moves to pending/render_failed keeping
-- its frozen check time, which the re-applied check accepts and matches the
-- forward claim's own give-up UPDATE. Run as the migrating postgres role.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION private.gift_receipt_files_seed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '1s'
AS $function$
BEGIN
  BEGIN
    INSERT INTO public.gift_receipt_files (tenant_id, facts_id)
    VALUES (NEW.tenant_id, NEW.id)
    ON CONFLICT ON CONSTRAINT gift_receipt_files_facts_template_key DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'gift_receipt_files_seed skipped facts row % (%): the next claim seeds it', NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;

ALTER FUNCTION private.gift_receipt_files_seed() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_receipt_files_seed()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION public.gift_receipt_file_claim(p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_rows JSONB;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 25 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_limit must be between 1 and 25'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.process_receipt_reissues(p_limit);

  INSERT INTO public.gift_receipt_files (tenant_id, facts_id)
  SELECT f.tenant_id, f.id
    FROM public.gift_receipt_facts AS f
   WHERE NOT EXISTS (
           SELECT 1
             FROM public.gift_receipt_files AS r
            WHERE r.tenant_id = f.tenant_id
              AND r.facts_id = f.id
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

  WITH picked AS (
    SELECT r.id
      FROM public.gift_receipt_files AS r
      JOIN public.gift_receipt_facts AS f
        ON f.tenant_id = r.tenant_id
       AND f.id = r.facts_id
     WHERE r.status <> 'ready'
       AND r.template_version = 1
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
     ORDER BY r.created_at, r.id
     LIMIT p_limit
     FOR UPDATE OF r SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.gift_receipt_files AS r
       SET status = 'rendering',
           pending_reason = NULL,
           claim_token = pg_catalog.gen_random_uuid(),
           claimed_at = pg_catalog.now(),
           attempts = r.attempts + 1,
           updated_at = pg_catalog.now()
      FROM picked
     WHERE r.id = picked.id
    RETURNING r.id, r.tenant_id, r.facts_id, r.template_version, r.storage_key,
              r.claim_token, r.attempts, r.created_at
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
             )
             ORDER BY c.created_at, c.id
           ),
           '[]'::JSONB
         )
    INTO v_rows
    FROM claimed AS c
    JOIN public.gift_receipt_facts AS f
      ON f.tenant_id = c.tenant_id
     AND f.id = c.facts_id;

  RETURN pg_catalog.jsonb_build_object('rows', v_rows);
END;
$function$;

ALTER FUNCTION public.gift_receipt_file_claim(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.gift_receipt_file_claim(integer)
  FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_claim(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.gift_receipt_file_finish(p_file_id uuid, p_claim_token uuid, p_sha256 text, p_byte_size bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_row public.gift_receipt_files%ROWTYPE;
  v_object_size TEXT;
  v_object_found BOOLEAN;
BEGIN
  IF p_file_id IS NULL OR p_claim_token IS NULL
     OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
     OR p_byte_size IS NULL OR p_byte_size < 1 THEN
    RAISE EXCEPTION 'gift_receipt_file_finish: invalid input'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
    FROM public.gift_receipt_files AS r
   WHERE r.id = p_file_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF EXISTS (SELECT 1 FROM private.receipt_reissues q
             WHERE q.tenant_id=v_row.tenant_id AND q.previous_facts_id=v_row.facts_id)
     OR EXISTS (SELECT 1 FROM public.gift_receipt_facts f JOIN public.gift_receipt_facts n
                 ON (n.tenant_id,n.posted_gift_id)=(f.tenant_id,f.posted_gift_id) AND n.facts_version>f.facts_version
                WHERE f.id=v_row.facts_id AND f.tenant_id=v_row.tenant_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome','stale_claim');
  END IF;
  IF v_row.status = 'ready' THEN
    IF v_row.sha256 = p_sha256 AND v_row.byte_size = p_byte_size THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'already_ready');
    END IF;
    RAISE EXCEPTION 'gift_receipt_file_hash_conflict'
      USING ERRCODE = '23514',
            DETAIL = 'A ready receipt file keeps the hash of the bytes first stored.';
  END IF;

  IF v_row.status <> 'rendering' OR v_row.claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale_claim');
  END IF;

  SELECT true, o.metadata ->> 'size'
    INTO v_object_found, v_object_size
    FROM storage.objects AS o
   WHERE o.bucket_id = 'gift-files'
     AND o.name = v_row.storage_key;

  IF v_object_found IS NOT TRUE
     OR v_object_size IS NULL
     OR v_object_size <> p_byte_size::TEXT THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'object_mismatch');
  END IF;

  UPDATE public.gift_receipt_files AS r
     SET status = 'ready',
         pending_reason = NULL,
         claim_token = NULL,
         claimed_at = NULL,
         sha256 = p_sha256,
         byte_size = p_byte_size,
         rendered_at = pg_catalog.now(),
         updated_at = pg_catalog.now()
   WHERE r.id = v_row.id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'ready');
END;
$function$;

ALTER FUNCTION public.gift_receipt_file_finish(uuid, uuid, text, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.gift_receipt_file_finish(uuid, uuid, text, bigint)
  FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_finish(uuid, uuid, text, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.gift_receipt_file_hold()
 RETURNS jsonb
 LANGUAGE plpgsql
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
     AND NOT EXISTS (
       SELECT 1 FROM private.receipt_reissues q
        WHERE q.previous_facts_id = r.facts_id
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.gift_receipt_facts cur
       JOIN public.gift_receipt_facts newer
         ON (newer.tenant_id, newer.posted_gift_id) = (cur.tenant_id, cur.posted_gift_id)
        AND newer.facts_version > cur.facts_version
        WHERE (cur.tenant_id, cur.id) = (r.tenant_id, r.facts_id)
     );
  GET DIAGNOSTICS v_held = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object('held', v_held);
END;
$function$;

ALTER FUNCTION public.gift_receipt_file_hold() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.gift_receipt_file_hold()
  FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_hold() TO service_role;

ALTER TABLE public.gift_receipt_files
  DROP CONSTRAINT gift_receipt_files_prior_delivery_check;

DROP FUNCTION public.gift_receipt_file_claim(integer, integer);
DROP FUNCTION private.receipt_file_admitted(public.gift_receipt_files);
DROP FUNCTION private.receipt_file_template(integer);
DROP FUNCTION private.receipt_prior_delivery_event(uuid, uuid);

COMMIT;
