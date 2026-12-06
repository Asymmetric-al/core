-- AL-2681 (WP8b part 3, P4a): the receipt as one stored file.
--
-- public.gift_receipt_files holds one row per frozen receipt-facts row and
-- template version. An AFTER INSERT trigger on public.gift_receipt_facts adds
-- a pending row for every facts row, whoever writes it (the approval, the
-- automatic post, a later version). The renderer job claims rows through four
-- service-only functions and stores each PDF once, in the private bucket
-- gift-files, at the key the row derives from its own ids:
--   public.gift_receipt_file_claim(integer)
--   public.gift_receipt_file_finish(uuid, uuid, text, bigint)
--   public.gift_receipt_file_fail(uuid, uuid, text)
--   public.gift_receipt_file_hold()
-- None takes a storage key or an organization from its caller. The bucket
-- is named gift-files, not "receipt...": the document cutover census
-- (20261021064500) counts bucket names matching pdf|template|artifact|receipt,
-- and these files are not cutover documents.
--
-- The trigger's one insert is ON CONFLICT DO NOTHING. An error it raises is
-- caught and logged as a WARNING, so an error never fails the posting. A wait
-- is not an error: the trigger runs with lock_timeout = '1s', so each wait for
-- a lock (a table lock on the new table, a row it checks) ends within a second
-- in an error that is caught, and the posting goes on without a file row. A
-- statement timeout or a cancel that fires during that second is not caught
-- and fails the posting, as it would during any other wait. A facts row left
-- without a file row, or written while triggers are off, is seeded by the next
-- claim.
--
-- Locks, taken first in writer order and held to COMMIT:
--   SHARE ROW EXCLUSIVE on public.tenants and public.gift_receipt_facts (the
--     new foreign keys and the trigger need them; a posting waits for the
--     length of this file, reads go on);
--   ROW EXCLUSIVE on storage.buckets.
-- lock_timeout = '5s' stops the run rather than queue behind live traffic.
--
-- Between this migration and the deploy, the build before never reads the
-- new table: postings add one pending row each and the screens are as they
-- were. The new job ships with the deploy.
--
-- The bound. A file is rendered at most three times. A file that failed
-- (render_failed, template_unknown) is never chosen again on its own, whether
-- or not an object is stored at its key. An interrupted upload, a rendering
-- claim that lapsed with an object stored at its key, is recovered from the
-- stored bytes, also after the third attempt, up to six attempts in all. A
-- lapsed claim past its sixth attempt, or past its third with nothing stored,
-- is parked as render_failed, and its stored object is left as it is.
--
-- The size. finish marks a file ready only when the object stored at its key
-- records a size (metadata.size) equal to the size of the bytes the job read
-- back. An object that records no size is refused (object_mismatch); finish
-- does not rely on the store recording one.
--
-- Operator words. A parked file reads pending with the reason render_failed
-- and is not tried again on its own. After the cause is fixed, this makes it
-- pending again (the next run, within 30 minutes, tries it up to three more
-- times, and a file whose object is stored is finished from the stored bytes):
--   UPDATE public.gift_receipt_files
--      SET pending_reason = 'awaiting_render', attempts = 0, updated_at = now()
--    WHERE id = '<file id>' AND status = 'pending' AND pending_reason = 'render_failed';
-- The reason template_unknown is reset the same way, once a build that knows
-- the row's template_version is deployed.
--
-- Recovery. A run lost between COMMIT and its ledger row stops on replay at
-- CREATE TABLE public.gift_receipt_files (42P07). This file has committed
-- when this read-only check returns true:
--   SELECT to_regclass('public.gift_receipt_files') IS NOT NULL
--      AND to_regprocedure('public.gift_receipt_file_claim(integer)') IS NOT NULL AS committed;
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with version 20261228010000.
--
-- Down (operator last resort; refuses with 55000 while any file is stored or
-- any row is ready). Two steps, in this order.
-- Step 1, SQL. It removes the trigger, the functions and the table, and ends
-- with the empty bucket gift-files still in place:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DO $$ BEGIN
--     IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'gift-files')
--        OR EXISTS (SELECT 1 FROM public.gift_receipt_files WHERE status = 'ready') THEN
--       RAISE EXCEPTION 'Down of 20261228010000 refused: stored receipt files exist' USING ERRCODE = '55000';
--     END IF;
--   END $$;
--   DROP TRIGGER gift_receipt_files_seed ON public.gift_receipt_facts;
--   DROP FUNCTION public.gift_receipt_file_claim(integer),
--                 public.gift_receipt_file_finish(uuid, uuid, text, bigint),
--                 public.gift_receipt_file_fail(uuid, uuid, text),
--                 public.gift_receipt_file_hold();
--   DROP TABLE public.gift_receipt_files;
--   DROP FUNCTION private.gift_receipt_files_seed(), private.gift_receipt_files_ready_frozen();
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Step 2, the Storage API. Storage refuses a direct DELETE on storage.buckets
-- (its statement trigger protect_buckets_delete raises 42501), so the empty
-- bucket is deleted through the Storage API: in the dashboard (Storage,
-- gift-files, Delete bucket), or with the service key,
-- DELETE /storage/v1/bucket/gift-files. Storage refuses to delete a bucket
-- that holds an object, and step 1 refused while one existed.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.tenants IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.gift_receipt_facts IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE public.gift_receipt_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  facts_id UUID NOT NULL,
  template_version INTEGER NOT NULL DEFAULT 1
    CONSTRAINT gift_receipt_files_template_version_check CHECK (template_version > 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CONSTRAINT gift_receipt_files_status_check
      CHECK (status IN ('pending', 'rendering', 'ready')),
  pending_reason TEXT DEFAULT 'awaiting_render'
    CONSTRAINT gift_receipt_files_pending_reason_check
      CHECK (pending_reason IN ('awaiting_render', 'renderer_not_configured', 'render_failed', 'template_unknown')),
  storage_key TEXT GENERATED ALWAYS AS (tenant_id::TEXT || '/' || id::TEXT || '.pdf') STORED,
  sha256 TEXT
    CONSTRAINT gift_receipt_files_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size BIGINT
    CONSTRAINT gift_receipt_files_byte_size_check CHECK (byte_size > 0),
  claim_token UUID,
  claimed_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0
    CONSTRAINT gift_receipt_files_attempts_check CHECK (attempts >= 0),
  rendered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT gift_receipt_files_facts_template_key UNIQUE (tenant_id, facts_id, template_version),
  CONSTRAINT gift_receipt_files_facts_fk
    FOREIGN KEY (tenant_id, facts_id)
    REFERENCES public.gift_receipt_facts (tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT gift_receipt_files_state_check CHECK (
    (status = 'pending'
      AND pending_reason IS NOT NULL
      AND claim_token IS NULL AND claimed_at IS NULL
      AND sha256 IS NULL AND byte_size IS NULL AND rendered_at IS NULL)
    OR (status = 'rendering'
      AND pending_reason IS NULL
      AND claim_token IS NOT NULL AND claimed_at IS NOT NULL
      AND sha256 IS NULL AND byte_size IS NULL AND rendered_at IS NULL)
    OR (status = 'ready'
      AND pending_reason IS NULL
      AND claim_token IS NULL AND claimed_at IS NULL
      AND sha256 IS NOT NULL AND byte_size IS NOT NULL AND rendered_at IS NOT NULL)
  )
);

CREATE INDEX gift_receipt_files_open_idx
  ON public.gift_receipt_files (status, claimed_at)
  WHERE status <> 'ready';

COMMENT ON TABLE public.gift_receipt_files IS
  'AL-2681 WP8b P4a: one stored receipt PDF per frozen facts row and template version. Service-only; written by the gift_receipt_file_* functions.';

ALTER TABLE public.gift_receipt_files
  ENABLE ROW LEVEL SECURITY,
  FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.gift_receipt_files
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON TABLE public.gift_receipt_files TO service_role;

-- A ready row keeps the hash of the bytes that are stored, for good.
CREATE FUNCTION private.gift_receipt_files_ready_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.status = 'ready' THEN
    RAISE EXCEPTION 'gift_receipt_file_ready_frozen'
      USING ERRCODE = '55000',
            DETAIL = 'A ready receipt file row is never changed.';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.gift_receipt_files_ready_frozen() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_receipt_files_ready_frozen()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER gift_receipt_files_ready_frozen
  BEFORE UPDATE ON public.gift_receipt_files
  FOR EACH ROW
  EXECUTE FUNCTION private.gift_receipt_files_ready_frozen();

-- One pending row per new facts row. An error is caught; each lock wait ends
-- within a second (see the header).
CREATE FUNCTION private.gift_receipt_files_seed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '1s'
AS $$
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
$$;

ALTER FUNCTION private.gift_receipt_files_seed() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_receipt_files_seed()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER gift_receipt_files_seed
  AFTER INSERT ON public.gift_receipt_facts
  FOR EACH ROW
  EXECUTE FUNCTION private.gift_receipt_files_seed();

INSERT INTO public.gift_receipt_files (tenant_id, facts_id)
SELECT f.tenant_id, f.id
  FROM public.gift_receipt_facts AS f
ON CONFLICT ON CONSTRAINT gift_receipt_files_facts_template_key DO NOTHING;

-- Claim up to p_limit files to render, current facts versions only. Returns
-- the frozen inputs, with two reads outside the frozen facts, made once, when
-- the file is made: every worker line, and every older line for a worker's
-- fund, is named by private.worker_published_name (the alias only for a
-- restricted worker, nothing for a do-not-publish worker, and the template
-- prints "Project" for nothing), never by the frozen label or the fund's name;
-- and an older organization line with no class takes its fund's class.
CREATE FUNCTION public.gift_receipt_file_claim(p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rows JSONB;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 25 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_limit must be between 1 and 25'
      USING ERRCODE = '22023';
  END IF;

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
                                          THEN private.worker_published_name(
                                                 c.tenant_id,
                                                 NULLIF(e.line ->> 'missionary_id', '')::UUID
                                               )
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
$$;

-- Mark a claimed file ready. This checks the row, its claim token, and that an
-- object is stored at the row's own key and records the size the job read
-- back (an object that records no size is refused). It does not read the
-- bytes: the hash is the job's, of the bytes it read back from the store.
CREATE FUNCTION public.gift_receipt_file_finish(
  p_file_id UUID,
  p_claim_token UUID,
  p_sha256 TEXT,
  p_byte_size BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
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
$$;

-- Give a claim back after a failed attempt.
CREATE FUNCTION public.gift_receipt_file_fail(
  p_file_id UUID,
  p_claim_token UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.gift_receipt_files%ROWTYPE;
  v_reason TEXT;
BEGIN
  IF p_file_id IS NULL OR p_claim_token IS NULL
     OR p_reason IS NULL OR p_reason NOT IN ('render_failed', 'template_unknown') THEN
    RAISE EXCEPTION 'gift_receipt_file_fail: invalid input'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
    FROM public.gift_receipt_files AS r
   WHERE r.id = p_file_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF v_row.status <> 'rendering' OR v_row.claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale_claim');
  END IF;

  v_reason := CASE
                WHEN p_reason = 'template_unknown' THEN 'template_unknown'
                WHEN v_row.attempts >= 3 THEN 'render_failed'
                ELSE 'awaiting_render'
              END;

  UPDATE public.gift_receipt_files AS r
     SET status = 'pending',
         pending_reason = v_reason,
         claim_token = NULL,
         claimed_at = NULL,
         updated_at = pg_catalog.now()
   WHERE r.id = v_row.id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'pending', 'reason', v_reason);
END;
$$;

-- With rendering off (the switch unset, or no production renderer), waiting
-- rows say so and nothing is claimed.
CREATE FUNCTION public.gift_receipt_file_hold()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held INTEGER;
BEGIN
  UPDATE public.gift_receipt_files AS r
     SET pending_reason = 'renderer_not_configured',
         updated_at = pg_catalog.now()
   WHERE r.status = 'pending'
     AND r.pending_reason = 'awaiting_render';
  GET DIAGNOSTICS v_held = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object('held', v_held);
END;
$$;

ALTER FUNCTION public.gift_receipt_file_claim(INTEGER) OWNER TO postgres;
ALTER FUNCTION public.gift_receipt_file_finish(UUID, UUID, TEXT, BIGINT) OWNER TO postgres;
ALTER FUNCTION public.gift_receipt_file_fail(UUID, UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.gift_receipt_file_hold() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.gift_receipt_file_claim(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.gift_receipt_file_finish(UUID, UUID, TEXT, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.gift_receipt_file_fail(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.gift_receipt_file_hold()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT EXECUTE ON FUNCTION public.gift_receipt_file_claim(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_finish(UUID, UUID, TEXT, BIGINT) TO service_role;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_fail(UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_hold() TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'gift-files',
  'gift-files',
  false,
  2097152,
  ARRAY['application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET
  name = EXCLUDED.name,
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types,
  updated_at = pg_catalog.now();

DO $$
DECLARE
  v_problem TEXT;
BEGIN
  SELECT pg_catalog.string_agg(policyname, ', ')
    INTO v_problem
    FROM pg_catalog.pg_policies
   WHERE schemaname = 'storage'
     AND tablename = 'objects'
     AND (
       COALESCE(qual, '') ILIKE '%gift-files%'
       OR COALESCE(with_check, '') ILIKE '%gift-files%'
       OR (
         permissive = 'PERMISSIVE'
         AND roles && ARRAY['public', 'anon', 'authenticated']::NAME[]
         AND (
           (
             cmd IN ('SELECT', 'UPDATE', 'DELETE', 'ALL')
             AND (
               qual IS NULL
               OR qual !~* '^\(*\s*bucket_id\s*=\s*''[^'']+''(::text)?(\s|\)|$)'
               OR qual ~* '\yOR\y'
             )
           )
           OR (
             cmd IN ('INSERT', 'UPDATE', 'ALL')
             AND (
               COALESCE(with_check, qual) IS NULL
               OR COALESCE(with_check, qual) !~* '^\(*\s*bucket_id\s*=\s*''[^'']+''(::text)?(\s|\)|$)'
               OR COALESCE(with_check, qual) ~* '\yOR\y'
             )
           )
         )
       )
     );

  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'AL-2681: gift-files bucket must have zero effective storage.objects policies, found: %', v_problem;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM storage.buckets
     WHERE id = 'gift-files'
       AND public = false
  ) THEN
    RAISE EXCEPTION 'AL-2681: gift-files bucket must exist and be private';
  END IF;
END
$$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
