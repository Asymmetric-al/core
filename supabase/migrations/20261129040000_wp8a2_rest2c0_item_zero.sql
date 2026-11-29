-- AL-2681 (WP8a part 2 rest, part C, item zero: issue 2857 items 48 and 54):
-- what guest giving needs before it can be switched on anywhere. Guest giving
-- stays switched off in every deployment; parts B and C go out in one
-- release.
--
-- 1. private.worker_published_name(tenant, worker): the one rule for the name
--    a page may show an anonymous visitor for a worker. It is
--    private.worker_public_name_for (W5-R12: the alias, else the normalized
--    Party display name of a standard or sensitive worker; the alias or
--    nothing for any other level) and nothing at all when the worker's Party
--    is marked do_not_publish (D-16 Q8). A worker without a Party, or of
--    another organization, has no name. The organization's public pages read
--    no worker today (they render demonstration data); when they read one,
--    this is the function that decides its name.
-- 2. public.checkout_giving_config(host, targets, surface, source Site)
--    replaced: as 20261128080100 wrote it, and it also answers
--    recipient_name for exactly one asked target it admitted: for a worker,
--    or a fund tied to a worker, that worker's name by 1; for a fund not
--    tied to a worker, nothing (no page of the public site lists a fund to
--    an anonymous visitor). A refusal is unchanged: no row, the same for
--    every reason, and the name is read only for the row it admits.
-- 3. public.take_intake_attempt(host, surface, address, client key, user)
--    replaced: as 20261128080100 wrote it, and a bucket that already holds
--    this attempt (the organization and the client key, inside the window)
--    is not asked for capacity, so a retry is never refused one attempt
--    early by a bucket its attempt is already counted in; a row is stored
--    at the clock's time, not the transaction's.
-- 4. private.intake_rate_attempts.created_at defaults to the clock's time.
-- 5. public.purge_intake_attempts() replaced: as 20261128080100 wrote it,
--    with its cutoff computed once, before it reads a row.
--
-- Locks, held to COMMIT: ACCESS EXCLUSIVE on private.intake_rate_attempts
-- for its new default (no API role reads or writes it; the limit's calls
-- wait). lock_timeout stops a run rather than queue it behind live
-- traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its CREATE FUNCTION private.worker_published_name (42723,
-- function already exists). This file has committed when this read-only
-- check is true:
--   SELECT to_regprocedure('private.worker_published_name(uuid, uuid)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261129040000.
--
-- Down, an operator's last resort, in one transaction:
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.checkout_giving_config(text, jsonb, text, uuid);
--   DROP FUNCTION private.worker_published_name(uuid, uuid);
--   ALTER TABLE private.intake_rate_attempts ALTER COLUMN created_at SET DEFAULT pg_catalog.now();
--   re-run, verbatim, from 20261128080100: the CREATE FUNCTION of
--     public.checkout_giving_config with its ALTER, REVOKE and GRANT, and
--     the bodies of public.take_intake_attempt and
--     public.purge_intake_attempts as CREATE OR REPLACE;
--   SELECT pg_notify('pgrst', 'reload schema');
-- A build of this pull request reads recipient_name as absent and shows the
-- general line.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.worker_published_name(p_tenant_id UUID, p_worker_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  SELECT private.worker_public_name_for(m.tenant_id, m.id)
    FROM public.missionaries AS m
    JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_worker_id
     AND p.do_not_publish IS FALSE;
$fn$;
COMMENT ON FUNCTION private.worker_published_name(UUID, UUID) IS
  'The name a page may show an anonymous visitor for a worker: private.worker_public_name_for, and NULL when the Party is marked do_not_publish, has no Party, or the worker is not of the tenant (AL-2681 part C item 48; W5-R12; D-16 Q8).';
ALTER FUNCTION private.worker_published_name(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_published_name(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;

DROP FUNCTION public.checkout_giving_config(TEXT, JSONB, TEXT, UUID);

CREATE FUNCTION public.checkout_giving_config(
  p_host TEXT,
  p_targets JSONB,
  p_surface TEXT,
  p_source_site UUID
)
RETURNS TABLE (connected_account_id TEXT, way_back_host TEXT, recipient_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH host AS (
    SELECT d.tenant_id
      FROM public.site_domains AS d
      JOIN public.tenants AS t
        ON t.id = d.tenant_id
       AND t.status = 'active'
     WHERE d.host = CASE
             WHEN pg_catalog.octet_length(p_host) <= 300
             THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
           END
       AND d.state = 'active'
       AND (
         (p_surface = 'website'
          AND 'website' = ANY (d.surfaces)
          AND EXISTS (
            SELECT 1
              FROM public.sites AS s
             WHERE s.tenant_id = d.tenant_id
               AND s.id = d.site_id
               AND s.status = 'active'
          ))
         OR (p_surface = 'donor_account'
          AND 'donor_account' = ANY (d.surfaces)
          AND EXISTS (
            SELECT 1
              FROM public.donor_portal_hosts AS h
             WHERE h.tenant_id = d.tenant_id
               AND h.primary_domain = d.host
          ))
       )
  ),
  asked AS (
    SELECT e.value
      FROM pg_catalog.jsonb_array_elements(
             CASE
               WHEN pg_catalog.jsonb_typeof(p_targets) = 'array'
                    AND pg_catalog.jsonb_array_length(p_targets) BETWEEN 1 AND 99
               THEN p_targets
               ELSE '[]'::JSONB
             END
           ) AS e(value)
  ),
  resolved AS (
    SELECT f.legal_entity_id AS entity,
           f.missionary_id AS worker
      FROM asked AS a
      JOIN host ON true
      JOIN public.funds AS f
        ON f.tenant_id = host.tenant_id
       AND f.id::TEXT = pg_catalog.lower(a.value ->> 'fund_id')
       AND f.is_active
       AND NOT f.is_reserved_fee_cover
     WHERE NOT (a.value ? 'missionary_id')
    UNION ALL
    SELECT m.legal_entity_id,
           m.id
      FROM asked AS a
      JOIN host ON true
      JOIN public.missionaries AS m
        ON m.tenant_id = host.tenant_id
       AND m.id::TEXT = pg_catalog.lower(a.value ->> 'missionary_id')
     WHERE NOT (a.value ? 'fund_id')
  ),
  entity AS (
    SELECT pg_catalog.min(r.entity::TEXT)::UUID AS id
      FROM resolved AS r
    HAVING pg_catalog.count(*) > 0
       AND pg_catalog.count(*) = (SELECT pg_catalog.count(*) FROM asked)
       AND pg_catalog.count(DISTINCT r.entity) = 1
  ),
  way_back AS (
    SELECT s.primary_domain
      FROM host
      JOIN public.sites AS s
        ON s.tenant_id = host.tenant_id
       AND s.id = p_source_site
       AND s.status = 'active'
      JOIN public.site_domains AS d
        ON d.tenant_id = s.tenant_id
       AND d.site_id = s.id
       AND d.host = s.primary_domain
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
  )
  SELECT b.provider_account_ref,
         (SELECT w.primary_domain FROM way_back AS w LIMIT 1),
         (SELECT private.worker_published_name(host.tenant_id, r.worker)
            FROM resolved AS r
           WHERE r.worker IS NOT NULL
             AND (SELECT pg_catalog.count(*) FROM asked) = 1
           LIMIT 1)
    FROM entity
    JOIN host ON true
    JOIN public.payment_account_bindings AS b
      ON b.tenant_id = host.tenant_id
     AND b.legal_entity_id = entity.id
     AND b.livemode = false
     AND b.status = 'active';
$fn$;

ALTER FUNCTION public.checkout_giving_config(TEXT, JSONB, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.checkout_giving_config(TEXT, JSONB, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.checkout_giving_config(TEXT, JSONB, TEXT, UUID) TO anon, authenticated;

ALTER TABLE private.intake_rate_attempts
  ALTER COLUMN created_at SET DEFAULT pg_catalog.clock_timestamp();

CREATE OR REPLACE FUNCTION public.take_intake_attempt(
  p_host TEXT,
  p_surface TEXT,
  p_address TEXT,
  p_client_key TEXT,
  p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
  v_site UUID;
  v_address TEXT;
  v_key TEXT;
  v_since TIMESTAMPTZ;
  v_buckets TEXT[];
  v_sorted TEXT[];
  v_limits INTEGER[];
  v_bucket TEXT;
  v_index INTEGER;
  v_unpaid BIGINT;
  v_total BIGINT;
  v_oldest_unpaid TIMESTAMPTZ;
  v_oldest TIMESTAMPTZ;
  v_until TIMESTAMPTZ;
  v_refused_until TIMESTAMPTZ;
  v_refused_bucket TEXT;
BEGIN
  v_address := pg_catalog.btrim(p_address);
  IF (v_address <> '' AND pg_catalog.char_length(v_address) <= 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'rate_limit_address_required'
      USING ERRCODE = '22023',
            DETAIL = 'The limit counts by the client address the host platform sets.';
  END IF;
  IF (p_client_key IS NOT NULL
      AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
      AND p_client_key !~ '[[:cntrl:]]') IS NOT TRUE THEN
    RAISE EXCEPTION 'client_key_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A client key is 1 to 200 characters with no control character.';
  END IF;

  SELECT h.tenant_id, h.site_id
    INTO v_tenant, v_site
    FROM public.resolve_verified_host(p_host) AS h
   WHERE h.state = 'active'
     AND p_surface IN ('website', 'donor_account')
     AND p_surface = ANY (h.surfaces)
     AND (p_surface <> 'website' OR h.site_id IS NOT NULL)
     AND (p_surface <> 'donor_account' OR h.is_home);
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'host_not_admitted'
      USING ERRCODE = '42501',
            DETAIL = 'The host is not an active name serving this surface.';
  END IF;

  v_key := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex');
  v_buckets := ARRAY[
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      CASE WHEN p_surface = 'website'
           THEN 'guest:' || v_site::TEXT
           ELSE 'account:' || v_tenant::TEXT END
      || ':' || v_address, 'UTF8')), 'hex')
  ];
  v_limits := ARRAY[30, 250];
  IF p_user_id IS NOT NULL THEN
    v_buckets := v_buckets || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      'person:' || p_user_id::TEXT, 'UTF8')), 'hex');
    v_limits := v_limits || ARRAY[6, 15];
  END IF;

  v_sorted := ARRAY(SELECT b.digest FROM pg_catalog.unnest(v_buckets) AS b(digest) ORDER BY b.digest);
  FOREACH v_bucket IN ARRAY v_sorted LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('intake_attempt:' || v_bucket, 0));
  END LOOP;

  v_since := pg_catalog.clock_timestamp() - INTERVAL '10 minutes';

  DELETE FROM private.intake_rate_attempts AS a
   WHERE (a.bucket_digest, a.tenant_id, a.key_digest) IN (
           SELECT o.bucket_digest, o.tenant_id, o.key_digest
             FROM private.intake_rate_attempts AS o
            WHERE o.created_at < v_since
              AND o.bucket_digest = ANY (v_buckets)
            LIMIT 200
              FOR UPDATE SKIP LOCKED
         );

  IF EXISTS (
       SELECT 1
         FROM public.donation_intake_requests AS r
        WHERE r.tenant_id = v_tenant
          AND r.key_digest = v_key
     )
     OR NOT EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(v_buckets) AS b(digest)
        WHERE NOT EXISTS (
                SELECT 1
                  FROM private.intake_rate_attempts AS a
                 WHERE a.bucket_digest = b.digest
                   AND a.tenant_id = v_tenant
                   AND a.key_digest = v_key
                   AND a.created_at >= v_since
              )
     ) THEN
    RETURN pg_catalog.jsonb_build_object('admitted', true, 'retry_after_seconds', NULL);
  END IF;

  FOR v_index IN 1 .. pg_catalog.array_length(v_buckets, 1) LOOP
    v_bucket := v_buckets[v_index];
    IF EXISTS (
         SELECT 1
           FROM private.intake_rate_attempts AS a
          WHERE a.bucket_digest = v_bucket
            AND a.tenant_id = v_tenant
            AND a.key_digest = v_key
            AND a.created_at >= v_since
       ) THEN
      CONTINUE;
    END IF;
    SELECT pg_catalog.count(*) FILTER (WHERE NOT x.paid),
           pg_catalog.count(*),
           pg_catalog.min(x.created_at) FILTER (WHERE NOT x.paid),
           pg_catalog.min(x.created_at)
      INTO v_unpaid, v_total, v_oldest_unpaid, v_oldest
      FROM (
        SELECT a.created_at,
               EXISTS (
                 SELECT 1
                   FROM public.donation_intake_requests AS r
                   JOIN public.donations AS d
                     ON d.tenant_id = r.tenant_id
                    AND d.id = r.donation_id
                  WHERE r.tenant_id = a.tenant_id
                    AND r.key_digest = a.key_digest
                    AND d.status = 'completed'
               ) AS paid
          FROM private.intake_rate_attempts AS a
         WHERE a.bucket_digest = v_bucket
           AND a.created_at >= v_since
      ) AS x;

    v_until := NULL;
    IF v_unpaid >= v_limits[v_index * 2 - 1] THEN
      v_until := v_oldest_unpaid + INTERVAL '10 minutes';
    END IF;
    IF v_total >= v_limits[v_index * 2] THEN
      v_until := GREATEST(v_until, v_oldest + INTERVAL '10 minutes');
    END IF;
    IF v_until IS NOT NULL AND (v_refused_until IS NULL OR v_until > v_refused_until) THEN
      v_refused_until := v_until;
      v_refused_bucket := CASE WHEN v_index = 1 THEN 'address' ELSE 'person' END;
    END IF;
  END LOOP;

  IF v_refused_until IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'admitted', false,
      'retry_after_seconds', LEAST(600, GREATEST(1, pg_catalog.ceil(
        EXTRACT(EPOCH FROM v_refused_until - pg_catalog.clock_timestamp()))::INTEGER)),
      'bucket', v_refused_bucket
    );
  END IF;

  INSERT INTO private.intake_rate_attempts (bucket_digest, key_digest, tenant_id, created_at)
  SELECT b.digest, v_key, v_tenant, pg_catalog.clock_timestamp()
    FROM pg_catalog.unnest(v_buckets) AS b(digest)
  ON CONFLICT (bucket_digest, tenant_id, key_digest) DO UPDATE
    SET created_at = EXCLUDED.created_at;

  RETURN pg_catalog.jsonb_build_object('admitted', true, 'retry_after_seconds', NULL);
END;
$$;

CREATE OR REPLACE FUNCTION public.purge_intake_attempts()
RETURNS INTEGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cutoff TIMESTAMPTZ;
  v_removed INTEGER;
BEGIN
  v_cutoff := pg_catalog.clock_timestamp() - INTERVAL '10 minutes';
  DELETE FROM private.intake_rate_attempts AS a
   WHERE (a.bucket_digest, a.tenant_id, a.key_digest) IN (
           SELECT o.bucket_digest, o.tenant_id, o.key_digest
             FROM private.intake_rate_attempts AS o
            WHERE o.created_at < v_cutoff
              FOR UPDATE SKIP LOCKED
         );
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN v_removed;
END;
$$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
