-- Down for 20270212010000_al2681_receipt_file_claim_order.sql. Restores
-- public.gift_receipt_file_claim(integer, integer) to the exact definition,
-- owner, marks and EXECUTE grants left by
-- 20270205010000_al2681_receipt_file_after_reversal.sql. Touches no table
-- rows and takes catalog locks only. Run as the migrating postgres role.
--
-- Order: run this file before
-- rollback_20270205010000_al2681_receipt_file_after_reversal.sql, newest
-- first. That Down drops this function and private.receipt_file_admitted;
-- run after it, this file would recreate a claim whose every call fails on
-- the missing function.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION public.gift_receipt_file_claim(p_limit integer, p_max_template integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rows JSONB;
  v_row public.gift_receipt_files%ROWTYPE;
  v_ids UUID[] := '{}';
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 25 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_limit must be between 1 and 25'
      USING ERRCODE = '22023';
  END IF;

  IF p_max_template IS NULL OR p_max_template < 1 OR p_max_template > 2 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_max_template must be 1 or 2'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.process_receipt_reissues(p_limit);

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

  FOR v_row IN
    SELECT r.*
      FROM public.gift_receipt_files AS r
      JOIN public.gift_receipt_facts AS f
        ON f.tenant_id = r.tenant_id
       AND f.id = r.facts_id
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
     ORDER BY r.next_attempt_at NULLS FIRST, r.created_at, r.id
     LIMIT p_limit + 64
     FOR UPDATE OF r SKIP LOCKED
  LOOP
    EXIT WHEN pg_catalog.cardinality(v_ids) >= p_limit;

    IF private.receipt_file_admitted(v_row) THEN
      v_ids := v_ids || v_row.id;
    ELSE
      UPDATE public.gift_receipt_files AS r
         SET next_attempt_at = pg_catalog.now() + INTERVAL '30 minutes',
             updated_at = pg_catalog.now()
       WHERE r.id = v_row.id;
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

  RETURN pg_catalog.jsonb_build_object('rows', v_rows);
END;
$$;

ALTER FUNCTION public.gift_receipt_file_claim(integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.gift_receipt_file_claim(integer, integer)
  FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_claim(integer, integer) TO service_role;

COMMIT;
