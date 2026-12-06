-- N5 part 2, PR 2 (AL-2671): a signed-in gift on Core takes its organization
-- from the designation and needs a live donor assignment there.
--
-- Until now a signed-in gift came from the organization's home name: the
-- host chose the organization, and nothing checked that the signed-in person
-- held a donor assignment in it. An organization's name can no longer be the
-- home of signed-in pages; a signed-in gift is given on Core's donor name,
-- which has no row in public.site_domains.
--
-- 1. private.lock_donor_assignment(tenant, user): true when the user holds a
--    live donor assignment (authz.memberships, role donor, active, not
--    revoked) in the tenant, holding every such row FOR SHARE to COMMIT, so
--    a revocation that commits first is seen and one that comes later waits.
-- 1a. private.own_giving_record(tenant, user, actor): true when settlement
--    will find the gift's donor through the login and never through an
--    address typed into the form: the login's account link, its one worker
--    row or its donor row in the tenant (the order settlement follows in
--    tenant_guard.money_apply_payment_event), or else the login's own
--    address, confirmed by Auth and named as confirmed by the actor, when
--    no donor of the tenant with that address is owned by another login
--    (its donor row, an account link to its Party, or a worker row on it).
--    Read only; owned by postgres; only tenant_guard may execute it.
-- 2. private.take_intake_attempt_for(tenant, scope, address, key, user): the
--    intake limiter's body, moved out of public.take_intake_attempt
--    unchanged; the scope is the address bucket's prefix ('guest:<Site>' or
--    'account:<organization>'), so every stored bucket digest still matches.
-- 3. private.giving_config_for(tenant, targets, source Site): the config
--    read's body, moved out of public.checkout_giving_config unchanged.
--    These three are SECURITY DEFINER, owned by postgres, with an empty
--    search path; only tenant_guard may execute them.
-- 4. tenant_guard.signed_in_gift(tenant, anchor, step, request): the one
--    guard command of a signed-in gift. It enters the tenant, requires READ
--    COMMITTED, refuses an unknown step (22023 step_unknown), holds the
--    organization FOR SHARE (55000 organization_inactive), and rechecks that
--    the anchor is an active, non-hidden fund that is not the reserved
--    fee-cover fund, or a worker, of the tenant (22023 target_not_found).
--    A fund of the tenant that has closed or been hidden passes only for
--    limit, check, begin and checked_begin, and only when the login's own
--    key (below) already began a gift whose first line is that fund, so its
--    exact replay gets the stored gift; anything else on it, that key sent
--    with another closed or hidden fund included, answers as an absent
--    designation,
--    before any assignment is read. Step guest_way then answers the organization's website for the guest
--    link: the given source Site when it is an active Site of the tenant
--    with an active name serving website, else its default such Site, else
--    its first other such Site, else null. Every other step needs a verified actor (22023 actor_required),
--    private.lock_donor_assignment and private.own_giving_record (both
--    42501 donor_assignment_required: a login with no giving record of its
--    own there is refused before anything is written), and
--    the anchor must be the first line or target (22023
--    anchor_not_first_line). Then config answers the config read; limit
--    takes an attempt in the organization's account bucket and the person's;
--    check, begin and checked_begin call tenant_guard.check_signed_in_
--    repeat_gift, begin_line_gift and begin_checked_line_gift with the
--    donor_account surface. Nothing is written, no earlier gift is read and
--    no payment can begin before both locks are held. A key is one giver's:
--    those four steps get 'login:<user>:' and the key's SHA-256 in hex in
--    place of the client's key (a key that is not 1 to 200 characters
--    without a control character goes on as null and is refused 22023
--    client_key_invalid), so the same key sent by another login is another
--    key in the request lookup, the limiter's exemption, the advisory lock
--    and the repeat check's row. A guest's key is 'guest:' and its SHA-256
--    (7), so no text either sends is the other's key.
-- 5. public.signed_in_gift_for_fund(fund, step, request) and
--    public.signed_in_gift_for_worker(worker, step, request): SECURITY
--    INVOKER worker wrappers with an empty search path and no tenant
--    argument. Each reads the tenant from its one designation relation once
--    and passes it to tenant_guard.signed_in_gift; an unknown designation is
--    22023 target_not_found. Owned by postgres; only service_role executes.
-- 6. The guard commands move from the home record to the assignment:
--    begin_line_gift's donor_account branch requires the verified actor and
--    private.lock_donor_assignment instead of the home name, and an actor on
--    a website is refused (22023 actor_not_admitted); check_signed_in_repeat_
--    gift takes only donor_account and locks the assignment before it reads
--    any gift; begin_checked_line_gift takes only donor_account and holds the
--    organization and the assignment before it reads any pause or gift.
--    Owners, signatures and grants stay; each change must match its text
--    exactly once or the run stops.
-- 7. The host paths carry guests only: public.begin_line_gift refuses any
--    surface but website (42501 host_not_admitted) before it reads the host;
--    public.take_intake_attempt and public.checkout_giving_config admit the
--    website surface only. The host wrappers public.check_signed_in_repeat_
--    gift and public.begin_checked_line_gift are dropped. A guest's key is
--    'guest:' and the SHA-256 in hex of the client's key: public.take_
--    intake_attempt passes that text to the limiter in place of a valid key,
--    and tenant_guard.begin_line_gift digests that text for a website gift
--    (its key check is unchanged and comes first). So a guest's key and a
--    signed-in key (4) are never the same key in the request lookup, the
--    limiter's exemption or the advisory lock. A guest's retry of an
--    attempt begun before this file has another digest and answers as an
--    unused key.
-- 8. public.record_domain_check (20261201040100) waits at most 5 seconds for
--    each lock it takes (SET lock_timeout = '5s' on the function, its body
--    unchanged). The service's record bound is 60 seconds, so a record held
--    behind another check's lock is refused with 55P03 and rolls back
--    whole, nothing written, well before the service stops waiting; the
--    service answers 503 CHECK_RECORD_UNAVAILABLE. Owner and grant stay.
--
-- Locks: CREATE OR REPLACE takes each replaced function's object lock; DROP
-- FUNCTION takes the two dropped wrappers'; the schema grant on tenant_guard
-- rewrites its catalog row. lock_timeout = '5s' stops a run rather than let
-- it queue behind live traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first statement, CREATE FUNCTION
-- private.lock_donor_assignment (42723, function already exists), rolling
-- back and changing nothing. This file has committed when this read-only
-- check is true (false, never an error, before it has):
--   SELECT to_regprocedure('public.signed_in_gift_for_fund(uuid,text,jsonb)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261219010000.
--
-- The way back (no rollback file ships; run by hand, only after the build
-- that calls these functions is rolled back, and before real data):
--   1. DROP the two wrappers, tenant_guard.signed_in_gift (as tenant_guard)
--      and the four private helpers.
--   2. Re-run, verbatim, as CREATE OR REPLACE: public.take_intake_attempt
--      from 20261129040000; public.checkout_giving_config from
--      20261203010100; public.begin_line_gift from 20261127050100 (its only
--      CREATE); and the three guard commands as tenant_guard, under GRANT
--      CREATE ON SCHEMA tenant_guard TO tenant_guard and SET LOCAL ROLE
--      tenant_guard, then RESET ROLE and REVOKE CREATE ON SCHEMA tenant_guard
--      FROM tenant_guard: tenant_guard.begin_line_gift and tenant_guard.
--      check_signed_in_repeat_gift from 20261203010100, tenant_guard.begin_
--      checked_line_gift from 20261201000200. Re-create the two host wrappers
--      from 20261201000200 (their only CREATE), with that file's OWNER TO
--      postgres, its REVOKE ALL FROM PUBLIC, anon, authenticated,
--      service_role and its GRANT EXECUTE TO service_role.
--   3. ALTER FUNCTION public.record_domain_check(bigint, timestamptz, text,
--      uuid, uuid, jsonb) RESET lock_timeout.
--   4. SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.lock_donor_assignment(p_tenant_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = p_tenant_id
      AND m.user_id = p_user_id
      AND m.role = 'donor'
      AND m.is_active
      AND m.revoked_at IS NULL
    ORDER BY m.id
      FOR SHARE;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION private.own_giving_record(p_tenant_id UUID, p_user_id UUID, p_actor JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email TEXT;
BEGIN
  IF EXISTS (
       SELECT 1
         FROM public.account_links AS al
        WHERE al.tenant_id = p_tenant_id
          AND al.user_id = p_user_id
          AND al.party_id IS NOT NULL
     )
     OR (
       SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(m.party_id))[1] END
         FROM public.missionaries AS m
        WHERE m.tenant_id = p_tenant_id
          AND m.profile_id = p_user_id
     ) IS NOT NULL
     OR EXISTS (
       SELECT 1
         FROM public.donors AS d
        WHERE d.tenant_id = p_tenant_id
          AND d.profile_id = p_user_id
          AND d.party_id IS NOT NULL
     ) THEN
    RETURN true;
  END IF;

  v_email := private.login_confirmed_email(p_user_id);
  IF (v_email IS NOT NULL
      AND pg_catalog.jsonb_typeof(p_actor -> 'email_confirmed') = 'boolean'
      AND (p_actor ->> 'email_confirmed')::BOOLEAN
      AND public.normalize_email(p_actor ->> 'email') = v_email) IS NOT TRUE THEN
    RETURN false;
  END IF;

  RETURN NOT EXISTS (
    SELECT 1
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.email_normalized = v_email
       AND ((d.profile_id IS NOT NULL AND d.profile_id <> p_user_id)
            OR EXISTS (
                 SELECT 1
                   FROM public.account_links AS al
                  WHERE al.tenant_id = p_tenant_id
                    AND al.party_id = d.party_id
                    AND al.user_id <> p_user_id
               )
            OR EXISTS (
                 SELECT 1
                   FROM public.missionaries AS m
                  WHERE m.tenant_id = p_tenant_id
                    AND m.party_id = d.party_id
                    AND m.profile_id IS NOT NULL
                    AND m.profile_id <> p_user_id
               ))
  );
END;
$$;

CREATE FUNCTION private.take_intake_attempt_for(
  p_tenant_id UUID,
  p_scope TEXT,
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
  IF p_tenant_id IS NULL OR (p_scope ~ '^(guest|account):[0-9a-f-]{36}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'rate_limit_scope_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'The limit counts in a Site''s guest bucket or an organization''s account bucket.';
  END IF;

  v_key := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex');
  v_buckets := ARRAY[
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      p_scope || ':' || v_address, 'UTF8')), 'hex')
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
        WHERE r.tenant_id = p_tenant_id
          AND r.key_digest = v_key
     )
     OR NOT EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(v_buckets) AS b(digest)
        WHERE NOT EXISTS (
                SELECT 1
                  FROM private.intake_rate_attempts AS a
                 WHERE a.bucket_digest = b.digest
                   AND a.tenant_id = p_tenant_id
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
            AND a.tenant_id = p_tenant_id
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
  SELECT b.digest, v_key, p_tenant_id, pg_catalog.clock_timestamp()
    FROM pg_catalog.unnest(v_buckets) AS b(digest)
  ON CONFLICT (bucket_digest, tenant_id, key_digest) DO UPDATE
    SET created_at = EXCLUDED.created_at;

  RETURN pg_catalog.jsonb_build_object('admitted', true, 'retry_after_seconds', NULL);
END;
$$;

CREATE FUNCTION private.giving_config_for(p_tenant_id UUID, p_targets JSONB, p_source_site UUID)
RETURNS TABLE(connected_account_id TEXT, way_back_host TEXT, recipient_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH asked AS (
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
           f.missionary_id AS worker,
           CASE WHEN f.missionary_id IS NULL THEN f.name ELSE NULL END AS fund_name
      FROM asked AS a
      JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id::TEXT = pg_catalog.lower(a.value ->> 'fund_id')
       AND f.is_active IS TRUE
       AND f.public_visibility <> 'hidden'
       AND NOT f.is_reserved_fee_cover
     WHERE NOT (a.value ? 'missionary_id')
    UNION ALL
    SELECT m.legal_entity_id,
           m.id,
           NULL::TEXT
      FROM asked AS a
      JOIN public.missionaries AS m
        ON m.tenant_id = p_tenant_id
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
      FROM public.sites AS s
      JOIN public.site_domains AS d
        ON d.tenant_id = s.tenant_id
       AND d.site_id = s.id
       AND d.host = s.primary_domain
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
     WHERE s.tenant_id = p_tenant_id
       AND s.id = p_source_site
       AND s.status = 'active'
  )
  SELECT b.provider_account_ref,
         (SELECT w.primary_domain FROM way_back AS w LIMIT 1),
         (SELECT CASE
                   WHEN r.worker IS NOT NULL
                   THEN private.worker_published_name(p_tenant_id, r.worker)
                   ELSE r.fund_name
                 END
            FROM resolved AS r
           WHERE (SELECT pg_catalog.count(*) FROM asked) = 1
           LIMIT 1)
    FROM entity
    JOIN public.payment_account_bindings AS b
      ON b.tenant_id = p_tenant_id
     AND b.legal_entity_id = entity.id
     AND b.livemode = false
     AND b.status = 'active';
$$;

REVOKE ALL ON FUNCTION
  private.lock_donor_assignment(UUID, UUID),
  private.own_giving_record(UUID, UUID, JSONB),
  private.take_intake_attempt_for(UUID, TEXT, TEXT, TEXT, UUID),
  private.giving_config_for(UUID, JSONB, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  private.lock_donor_assignment(UUID, UUID),
  private.own_giving_record(UUID, UUID, JSONB),
  private.take_intake_attempt_for(UUID, TEXT, TEXT, TEXT, UUID),
  private.giving_config_for(UUID, JSONB, UUID)
  TO tenant_guard;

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
     AND p_surface = 'website'
     AND 'website' = ANY (h.surfaces)
     AND h.site_id IS NOT NULL;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'host_not_admitted'
      USING ERRCODE = '42501',
            DETAIL = 'A name takes a guest''s attempt only: an active name serving website with a Site.';
  END IF;

  RETURN private.take_intake_attempt_for(
    v_tenant, 'guest:' || v_site::TEXT, p_address,
    'guest:' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex'),
    p_user_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.checkout_giving_config(
  p_host TEXT,
  p_targets JSONB,
  p_surface TEXT,
  p_source_site UUID
)
RETURNS TABLE(connected_account_id TEXT, way_back_host TEXT, recipient_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.connected_account_id, c.way_back_host, c.recipient_name
    FROM public.site_domains AS d
    JOIN public.tenants AS t
      ON t.id = d.tenant_id
     AND t.status = 'active'
    JOIN public.sites AS s
      ON s.tenant_id = d.tenant_id
     AND s.id = d.site_id
     AND s.status = 'active'
   CROSS JOIN LATERAL private.giving_config_for(d.tenant_id, p_targets, p_source_site) AS c
   WHERE d.host = CASE
           WHEN pg_catalog.octet_length(p_host) <= 300
           THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
         END
     AND d.state = 'active'
     AND p_surface = 'website'
     AND 'website' = ANY (d.surfaces);
$$;

CREATE OR REPLACE FUNCTION public.begin_line_gift(
  p_host TEXT,
  p_entry_surface TEXT,
  p_client_key TEXT,
  p_lines JSONB,
  p_fee_cover BIGINT,
  p_payment_method TEXT,
  p_is_anonymous BOOLEAN,
  p_source_code TEXT,
  p_contact JSONB,
  p_actor JSONB,
  p_site_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  IF p_entry_surface IS DISTINCT FROM 'website' THEN
    RAISE EXCEPTION 'host_not_admitted'
      USING ERRCODE = '42501',
            DETAIL = 'A name carries a guest''s gift only; a signed-in gift is given on Core by its designation.';
  END IF;

  SELECT h.tenant_id INTO v_tenant FROM public.resolve_verified_host(p_host) AS h WHERE h.state = 'active';

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'host_not_admitted'
      USING ERRCODE = '42501',
            DETAIL = 'The host is not an active claimed name.';
  END IF;

  RETURN tenant_guard.begin_line_gift(
    v_tenant, p_host, p_entry_surface, p_client_key, p_lines, p_fee_cover,
    p_payment_method, p_is_anonymous, p_source_code, p_contact, p_actor, p_site_id
  );
END;
$$;

DROP FUNCTION public.check_signed_in_repeat_gift(TEXT, TEXT, TEXT, JSONB, BIGINT, UUID, JSONB);
DROP FUNCTION public.begin_checked_line_gift(TEXT, TEXT, TEXT, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, JSONB, JSONB, UUID, TEXT);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.begin_line_gift(uuid,text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid)';
  v_old CONSTANT text := $old$    IF p_actor IS NOT NULL THEN
      PERFORM 1
         FROM public.donor_portal_hosts AS h
        WHERE h.tenant_id = p_tenant_id
          AND h.primary_domain = v_host
          FOR SHARE;
      IF (FOUND AND 'donor_account' = ANY (v_surfaces)) IS NOT TRUE THEN
        RAISE EXCEPTION 'actor_not_admitted'
          USING ERRCODE = '22023',
                DETAIL = 'A signed-in giver gives in place only where the Site''s name is also the organization''s home domain.';
      END IF;
      IF (v_actor_user IS NOT NULL AND v_actor_confirmed IS NOT NULL) IS NOT TRUE THEN
        RAISE EXCEPTION 'actor_required'
          USING ERRCODE = '22023',
                DETAIL = 'A signed-in gift names the verified signed-in giver.';
      END IF;
    END IF;$old$;
  v_new CONSTANT text := $new$    IF p_actor IS NOT NULL THEN
      RAISE EXCEPTION 'actor_not_admitted'
        USING ERRCODE = '22023',
              DETAIL = 'A gift on a Site''s name is a guest''s; a signed-in gift is given on Core by its designation.';
    END IF;$new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr2: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.begin_line_gift(uuid,text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid)';
  v_old CONSTANT text := $old$  ELSIF p_entry_surface = 'donor_account' THEN
    PERFORM 1
       FROM public.donor_portal_hosts AS h
      WHERE h.tenant_id = p_tenant_id
        AND h.primary_domain = v_host
        FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'A signed-in gift comes only from the organization''s home name.';
    END IF;
    SELECT l.state, l.surfaces
      INTO v_state, v_surfaces
      FROM private.share_lock_site_domain(p_tenant_id, v_host) AS l;
    IF (v_state = 'active' AND 'donor_account' = ANY (v_surfaces)) IS NOT TRUE THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'The home name is not an active claimed name serving the account area.';
    END IF;
    IF (v_actor_user IS NOT NULL AND v_actor_confirmed IS NOT NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'actor_required'
        USING ERRCODE = '22023',
              DETAIL = 'An account-area gift names the verified signed-in giver.';
    END IF;$old$;
  v_new CONSTANT text := $new$  ELSIF p_entry_surface = 'donor_account' THEN
    IF (v_actor_user IS NOT NULL AND v_actor_confirmed IS NOT NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'actor_required'
        USING ERRCODE = '22023',
              DETAIL = 'A signed-in gift names the verified signed-in giver.';
    END IF;
    IF private.lock_donor_assignment(p_tenant_id, v_actor_user) IS NOT TRUE THEN
      RAISE EXCEPTION 'donor_assignment_required'
        USING ERRCODE = '42501',
              DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
    END IF;$new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr2: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.begin_line_gift(uuid,text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid)';
  v_old CONSTANT text := $old$  v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex');$old$;
  v_new CONSTANT text := $new$  v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    CASE WHEN p_entry_surface = 'website'
         THEN 'guest:' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex')
         ELSE p_client_key
    END, 'UTF8')), 'hex');$new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr2: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.check_signed_in_repeat_gift(uuid,text,text,jsonb,bigint,uuid,jsonb)';
  v_old CONSTANT text := $old$      AND p_entry_surface IN ('website', 'donor_account')$old$;
  v_new CONSTANT text := $new$      AND p_entry_surface = 'donor_account'$new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr2: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.check_signed_in_repeat_gift(uuid,text,text,jsonb,bigint,uuid,jsonb)';
  v_old CONSTANT text := $old$            DETAIL = 'Each line names one fund or worker and a whole number of cents above zero.';
  END IF;
$old$;
  v_new CONSTANT text := $new$            DETAIL = 'Each line names one fund or worker and a whole number of cents above zero.';
  END IF;

  IF private.lock_donor_assignment(p_tenant_id, p_user_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
  END IF;
$new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr2: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.begin_checked_line_gift(uuid,text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid,text)';
  v_old CONSTANT text := $old$            DETAIL = 'A checked gift names the verified signed-in giver and a client key.';
  END IF;
$old$;
  v_new CONSTANT text := $new$            DETAIL = 'A checked gift names the verified signed-in giver and a client key.';
  END IF;

  IF p_entry_surface IS DISTINCT FROM 'donor_account' THEN
    RAISE EXCEPTION 'actor_not_admitted'
      USING ERRCODE = '22023',
            DETAIL = 'A checked gift is a signed-in gift on Core.';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  IF private.lock_donor_assignment(p_tenant_id, v_user) IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
  END IF;
$new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr2: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

CREATE FUNCTION tenant_guard.signed_in_gift(
  p_tenant_id UUID,
  p_anchor JSONB,
  p_step TEXT,
  p_request JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uuid TEXT;
  v_fund UUID;
  v_worker UUID;
  v_site UUID;
  v_way TEXT;
  v_user UUID;
  v_confirmed BOOLEAN;
  v_key TEXT;
  v_live BOOLEAN;
  v_first JSONB;
  v_fee BIGINT;
  v_anonymous BOOLEAN;
  v_config RECORD;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_uuid := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'A signed-in gift runs only at READ COMMITTED.';
  END IF;

  IF (p_step IN ('guest_way', 'config', 'limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE THEN
    RAISE EXCEPTION 'step_unknown'
      USING ERRCODE = '22023',
            DETAIL = 'The step is guest_way, config, limit, check, begin or checked_begin.';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  v_user := CASE WHEN (p_request #>> '{actor,user_id}') ~* v_uuid THEN (p_request #>> '{actor,user_id}')::UUID END;
  v_confirmed := CASE WHEN pg_catalog.jsonb_typeof(p_request #> '{actor,email_confirmed}') = 'boolean'
                      THEN (p_request #>> '{actor,email_confirmed}')::BOOLEAN END;
  v_key := CASE WHEN v_user IS NOT NULL
                     AND pg_catalog.char_length(p_request ->> 'key') BETWEEN 1 AND 200
                     AND (p_request ->> 'key') !~ '[[:cntrl:]]'
                THEN 'login:' || v_user::TEXT || ':'
                     || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_request ->> 'key', 'UTF8')), 'hex')
           END;

  v_fund := CASE WHEN (p_anchor ->> 'fund_id') ~* v_uuid THEN (p_anchor ->> 'fund_id')::UUID END;
  v_worker := CASE WHEN (p_anchor ->> 'missionary_id') ~* v_uuid THEN (p_anchor ->> 'missionary_id')::UUID END;
  v_live := NULL;
  IF v_fund IS NOT NULL AND v_worker IS NULL THEN
    SELECT (f.is_active IS TRUE AND f.public_visibility <> 'hidden')
      INTO v_live
      FROM public.funds AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.id = v_fund
       AND NOT f.is_reserved_fee_cover;
  ELSIF v_worker IS NOT NULL AND v_fund IS NULL THEN
    SELECT true
      INTO v_live
      FROM public.missionaries AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.id = v_worker;
  END IF;
  IF v_live IS NOT TRUE
     AND (v_live IS NULL
          OR (p_step IN ('limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE
          OR v_key IS NULL
          OR NOT EXISTS (
               SELECT 1
                 FROM public.donation_intake_requests AS r
                WHERE r.tenant_id = p_tenant_id
                  AND r.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex')
                  AND EXISTS (
                        SELECT 1
                          FROM public.donation_intake_lines AS l
                         WHERE l.tenant_id = r.tenant_id
                           AND l.donation_id = r.donation_id
                           AND l.line_number = 1
                           AND l.fund_id = v_fund
                      )
             )) THEN
    RAISE EXCEPTION 'target_not_found'
      USING ERRCODE = '22023',
            DETAIL = 'The designation is not an active fund or worker of an organization.';
  END IF;

  v_site := CASE WHEN (p_request ->> 'source_site') ~* v_uuid THEN (p_request ->> 'source_site')::UUID END;

  IF p_step = 'guest_way' THEN
    SELECT s.primary_domain
      INTO v_way
      FROM public.sites AS s
      JOIN public.site_domains AS d
        ON d.tenant_id = s.tenant_id
       AND d.site_id = s.id
       AND d.host = s.primary_domain
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
     WHERE s.tenant_id = p_tenant_id
       AND s.status = 'active'
     ORDER BY (s.id IS NOT DISTINCT FROM v_site) DESC, s.is_default DESC, s.id
     LIMIT 1;
    RETURN pg_catalog.jsonb_build_object('way_back_host', v_way);
  END IF;

  IF (v_user IS NOT NULL AND v_confirmed IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'actor_required'
      USING ERRCODE = '22023',
            DETAIL = 'A signed-in gift names the verified signed-in giver.';
  END IF;

  IF private.lock_donor_assignment(p_tenant_id, v_user) IS NOT TRUE
     OR private.own_giving_record(p_tenant_id, v_user, p_request -> 'actor') IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization and a giving record of the login''s own there.';
  END IF;

  IF p_step <> 'limit' THEN
    v_first := CASE WHEN p_step = 'config' THEN p_request #> '{targets,0}' ELSE p_request #> '{lines,0}' END;
    IF (pg_catalog.jsonb_typeof(v_first) = 'object'
        AND pg_catalog.lower(v_first ->> 'fund_id') IS NOT DISTINCT FROM v_fund::TEXT
        AND pg_catalog.lower(v_first ->> 'missionary_id') IS NOT DISTINCT FROM v_worker::TEXT) IS NOT TRUE THEN
      RAISE EXCEPTION 'anchor_not_first_line'
        USING ERRCODE = '22023',
              DETAIL = 'The designation that chose the organization is the gift''s first line.';
    END IF;
  END IF;

  IF p_step = 'config' THEN
    SELECT c.connected_account_id, c.way_back_host, c.recipient_name
      INTO v_config
      FROM private.giving_config_for(p_tenant_id, p_request -> 'targets', v_site) AS c;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'connected_account_id', v_config.connected_account_id,
      'way_back_host', v_config.way_back_host,
      'recipient_name', v_config.recipient_name
    );
  END IF;

  IF p_step = 'limit' THEN
    RETURN private.take_intake_attempt_for(
      p_tenant_id, 'account:' || p_tenant_id::TEXT, p_request ->> 'address', v_key, v_user
    );
  END IF;

  v_fee := CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'fee_cover') = 'number'
                     AND (p_request ->> 'fee_cover') ~ '^[0-9]{1,13}$'
                THEN (p_request ->> 'fee_cover')::BIGINT END;

  IF p_step = 'check' THEN
    RETURN tenant_guard.check_signed_in_repeat_gift(
      p_tenant_id, 'donor_account', v_key, p_request -> 'lines', v_fee, v_user,
      CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'provider') = 'object' THEN p_request -> 'provider' END
    );
  END IF;

  v_anonymous := CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'is_anonymous') = 'boolean'
                      THEN (p_request ->> 'is_anonymous')::BOOLEAN END;

  IF p_step = 'begin' THEN
    RETURN tenant_guard.begin_line_gift(
      p_tenant_id, p_request ->> 'host', 'donor_account', v_key, p_request -> 'lines', v_fee,
      p_request ->> 'payment_method', v_anonymous, p_request ->> 'source_code', p_request -> 'contact',
      p_request -> 'actor', v_site
    );
  END IF;

  RETURN tenant_guard.begin_checked_line_gift(
    p_tenant_id, p_request ->> 'host', 'donor_account', v_key, p_request -> 'lines', v_fee,
    p_request ->> 'payment_method', v_anonymous, p_request ->> 'source_code', p_request -> 'contact',
    p_request -> 'actor', v_site, p_request ->> 'repeat_check'
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.signed_in_gift(UUID, JSONB, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.signed_in_gift(UUID, JSONB, TEXT, JSONB) TO service_role;

RESET ROLE;

CREATE FUNCTION public.signed_in_gift_for_fund(p_fund_id UUID, p_step TEXT, p_request JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_org UUID;
BEGIN
  SELECT f.tenant_id INTO v_org FROM public.funds AS f WHERE f.id = p_fund_id;

  IF v_org IS NULL THEN
    RAISE EXCEPTION 'target_not_found'
      USING ERRCODE = '22023',
            DETAIL = 'The designation is not an active fund or worker of an organization.';
  END IF;

  RETURN tenant_guard.signed_in_gift(
    v_org, pg_catalog.jsonb_build_object('fund_id', p_fund_id), p_step, p_request
  );
END;
$$;

CREATE FUNCTION public.signed_in_gift_for_worker(p_missionary_id UUID, p_step TEXT, p_request JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_org UUID;
BEGIN
  SELECT m.tenant_id INTO v_org FROM public.missionaries AS m WHERE m.id = p_missionary_id;

  IF v_org IS NULL THEN
    RAISE EXCEPTION 'target_not_found'
      USING ERRCODE = '22023',
            DETAIL = 'The designation is not an active fund or worker of an organization.';
  END IF;

  RETURN tenant_guard.signed_in_gift(
    v_org, pg_catalog.jsonb_build_object('missionary_id', p_missionary_id), p_step, p_request
  );
END;
$$;

ALTER FUNCTION public.signed_in_gift_for_fund(UUID, TEXT, JSONB) OWNER TO postgres;
ALTER FUNCTION public.signed_in_gift_for_worker(UUID, TEXT, JSONB) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.signed_in_gift_for_fund(UUID, TEXT, JSONB),
  public.signed_in_gift_for_worker(UUID, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.signed_in_gift_for_fund(UUID, TEXT, JSONB),
  public.signed_in_gift_for_worker(UUID, TEXT, JSONB)
  TO service_role;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

ALTER FUNCTION public.record_domain_check(BIGINT, TIMESTAMPTZ, TEXT, UUID, UUID, JSONB)
  SET lock_timeout = '5s';

COMMIT;
