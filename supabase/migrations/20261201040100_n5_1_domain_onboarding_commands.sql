-- AL-2676, N5 pull request 1 (with WP3a-1b-2; OpenSpec adopt-tenant-owned-domains
-- task 7.1; ADR-0196; ADR-0193; ruling-n2 err 7; rulings R1-R4):
-- domain onboarding commands across all three lanes:
--   Human commands (tenant_guard, authenticated, sites.manage):
--     start_domain_verification, cancel_domain_verification,
--     touch_domain_verification_check, read_tenant_domain_onboarding, activate_domain,
--     designate_home (replaced as owner to require per-tenant onboarding opt-in)
--   Platform commands (platform, authenticated, AAL2 platform_operators):
--     start_first_domain_verification, touch_operator_domain_verification_check,
--     record_domain_attachment, designate_first_home, read_operator_domain_onboarding
--   Worker entry points (tenant_guard, service_role, anchored on attempt ID / generation):
--     claim_verified_domain, record_domain_check
--   Owner-only private helpers (private, postgres DEFINER/INVOKER, EXECUTE tenant_guard only):
--     validate_domain_host, is_reserved_domain_host, is_domain_onboarding_enabled,
--     claim_site_domain, record_site_domain_check, activate_site_domain
--
-- Lock order across every command:
--   tenants -> domain_onboarding_enabled_tenants -> memberships / platform_operators ->
--   donor_portal_hosts -> (host advisory lock) site_domains -> sites -> site_domain_verification_attempts.
--
-- Locks, all held to COMMIT: ACCESS EXCLUSIVE object locks on new/replaced functions only;
-- no existing table is altered or scanned. SET LOCAL lock_timeout = '5s'.
--
-- Recovery: a second run stops on the first CREATE FUNCTION (42723) and rolls back.
-- Committed when to_regprocedure('public.activate_domain(uuid,text)') IS NOT NULL
-- AND to_regprocedure('public.claim_verified_domain(uuid,timestamptz,jsonb)') IS NOT NULL
-- AND to_regprocedure('public.designate_first_home(uuid,text,text)') IS NOT NULL
-- AND to_regprocedure('private.is_domain_onboarding_enabled(uuid)') IS NOT NULL.
--
-- Down (operator last resort; refuses with 55000 while onboarding rows exist), in one transaction:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   LOCK TABLE public.site_domains, public.site_domain_verification_attempts, public.site_domain_proof_evidence IN SHARE ROW EXCLUSIVE MODE;
--   DO $$ BEGIN
--     IF (to_regclass('public.site_domain_proof_evidence') IS NOT NULL AND EXISTS (SELECT 1 FROM public.site_domain_proof_evidence))
--        OR (to_regclass('public.site_domain_verification_attempts') IS NOT NULL AND EXISTS (SELECT 1 FROM public.site_domain_verification_attempts))
--        OR EXISTS (SELECT 1 FROM public.site_domains WHERE claim_attempt_id IS NOT NULL) THEN
--       RAISE EXCEPTION 'Down of 20261201040100 refused: domain onboarding rows would be orphaned; inspect public.site_domain_proof_evidence, public.site_domain_verification_attempts, and public.site_domains where claim_attempt_id is not null' USING ERRCODE = '55000';
--     END IF;
--   END $$;
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
--   SET LOCAL ROLE tenant_guard;
--   CREATE OR REPLACE FUNCTION tenant_guard.designate_home(p_tenant_id uuid, p_host text)
--   RETURNS jsonb
--   LANGUAGE plpgsql
--   VOLATILE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $restore_designate_home$
--   DECLARE
--     v_ctx tenant_guard.command_context;
--     v_request_tenant_id uuid;
--     v_tenant_status text;
--     v_assignment record;
--     v_assignment_found boolean;
--     v_home public.donor_portal_hosts;
--     v_home_found boolean;
--     v_domain record;
--     v_domain_found boolean;
--   BEGIN
--     v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');
--     BEGIN
--       v_request_tenant_id := authz.request_tenant_id();
--     EXCEPTION WHEN invalid_text_representation THEN
--       v_request_tenant_id := NULL;
--     END;
--     IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
--       RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant' USING ERRCODE = '42501';
--     END IF;
--     v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
--     SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
--       INTO v_assignment
--       FROM authz.memberships AS m
--      WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_ctx.assignment_id
--        FOR SHARE;
--     v_assignment_found := FOUND;
--     SELECT * INTO v_home FROM public.donor_portal_hosts WHERE tenant_id = v_ctx.tenant_id FOR UPDATE;
--     v_home_found := FOUND;
--     SELECT * INTO v_domain FROM private.share_lock_site_domain(v_ctx.tenant_id, p_host);
--     v_domain_found := FOUND;
--     IF v_tenant_status IS DISTINCT FROM 'active'
--        OR v_assignment_found IS NOT TRUE
--        OR v_assignment.user_id IS DISTINCT FROM v_ctx.actor_id
--        OR v_assignment.tenant_id IS DISTINCT FROM v_ctx.tenant_id
--        OR v_assignment.is_active IS NOT TRUE
--        OR v_assignment.revoked_at IS NOT NULL
--        OR ('sites.manage' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
--       RAISE EXCEPTION 'tenant_guard: Site management is not active for this assignment' USING ERRCODE = '42501';
--     END IF;
--     IF p_host IS NULL THEN
--       RAISE EXCEPTION 'designate_home: a host is required' USING ERRCODE = '22004';
--     END IF;
--     IF v_home_found IS NOT TRUE THEN
--       RAISE EXCEPTION 'designate_home: this organization has no home record' USING ERRCODE = 'P0002';
--     END IF;
--     IF v_domain_found IS NOT TRUE THEN
--       RAISE EXCEPTION 'designate_home: this organization has no claimed name %', p_host USING ERRCODE = 'P0002';
--     END IF;
--     IF v_domain.state NOT IN ('ready', 'active')
--        OR NOT (v_domain.surfaces @> ARRAY['donor_account', 'staff', 'missionary']::text[]) THEN
--       RAISE EXCEPTION 'designate_home: the home name must be ready and serve the donor account, staff and missionary surfaces' USING ERRCODE = '23514';
--     END IF;
--     IF v_home.primary_domain IS NOT NULL THEN
--       RAISE EXCEPTION 'designate_home: home is already designated' USING ERRCODE = '55000';
--     END IF;
--     UPDATE public.donor_portal_hosts SET primary_domain = v_domain.host WHERE id = v_home.id RETURNING * INTO STRICT v_home;
--     INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
--     VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'home_designated', 'donor_portal_host', v_home.id::text,
--       pg_catalog.jsonb_build_object('assignment_id', v_ctx.assignment_id,
--         'from', pg_catalog.jsonb_build_object('primary_domain', NULL),
--         'to', pg_catalog.jsonb_build_object('primary_domain', v_home.primary_domain)));
--     RETURN to_jsonb(v_home);
--   END;
--   $restore_designate_home$;
--   RESET ROLE;
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--   DROP FUNCTION
--     public.start_domain_verification(uuid, text, uuid, text[], text),
--     public.cancel_domain_verification(uuid, uuid),
--     public.touch_domain_verification_check(uuid, uuid),
--     public.read_tenant_domain_onboarding(uuid),
--     public.activate_domain(uuid, text),
--     public.start_first_domain_verification(uuid, text, uuid, text[], text, text),
--     public.touch_operator_domain_verification_check(uuid, uuid),
--     public.record_domain_attachment(uuid, text, text),
--     public.designate_first_home(uuid, text, text),
--     public.read_operator_domain_onboarding(uuid),
--     public.claim_verified_domain(uuid, timestamptz, jsonb),
--     public.record_domain_check(bigint, timestamptz, text, uuid, uuid, jsonb),
--     tenant_guard.start_domain_verification(uuid, text, uuid, text[], text),
--     tenant_guard.cancel_domain_verification(uuid, uuid),
--     tenant_guard.touch_domain_verification_check(uuid, uuid),
--     tenant_guard.read_tenant_domain_onboarding(uuid),
--     tenant_guard.activate_domain(uuid, text),
--     tenant_guard.claim_verified_domain(uuid, uuid, timestamptz, jsonb),
--     tenant_guard.record_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb),
--     platform.start_first_domain_verification(uuid, text, uuid, text[], text, text),
--     platform.touch_operator_domain_verification_check(uuid, uuid),
--     platform.record_domain_attachment(uuid, text, text),
--     platform.designate_first_home(uuid, text, text),
--     platform.read_operator_domain_onboarding(uuid),
--     private.activate_site_domain(uuid, text, uuid, uuid),
--     private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb),
--     private.claim_site_domain(uuid, uuid, timestamptz, jsonb),
--     private.is_domain_onboarding_enabled(uuid),
--     private.is_reserved_domain_host(text),
--     private.validate_domain_host(text);
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.validate_domain_host(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_host text;
  v_label text;
  v_puny text;
  v_len integer;
  v_pos integer;
  v_delim integer;
  v_out integer[];
  v_n bigint;
  v_i bigint;
  v_oldi bigint;
  v_w bigint;
  v_k bigint;
  v_t bigint;
  v_bias bigint;
  v_in integer;
  v_ch integer;
  v_digit bigint;
  v_out_len integer;
  v_non_ascii integer;
  v_adapt_delta bigint;
  v_adapt_k bigint;
  v_reencoded text;
  v_b integer;
  v_h integer;
  v_total integer;
  v_m bigint;
  v_delta bigint;
  v_q bigint;
BEGIN
  IF p_raw IS NULL OR p_raw = '' THEN
    RAISE EXCEPTION 'domain: a canonical host is required' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.right(p_raw, 1) = '.' THEN
    v_host := pg_catalog.left(p_raw, pg_catalog.length(p_raw) - 1);
  ELSE
    v_host := p_raw;
  END IF;
  IF pg_catalog.octet_length(v_host) < 1
     OR pg_catalog.octet_length(v_host) > 253
     OR v_host COLLATE "C" !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$' THEN
    RAISE EXCEPTION 'domain: host must be a canonical lower-case ASCII DNS name' USING ERRCODE = '22023';
  END IF;

  FOREACH v_label IN ARRAY pg_catalog.string_to_array(v_host, '.') LOOP
    IF pg_catalog.left(v_label, 4) = 'xn--' THEN
      v_puny := pg_catalog.substr(v_label, 5);
      v_len := pg_catalog.length(v_puny);
      IF v_len < 1 THEN
        RAISE EXCEPTION 'domain: host contains invalid IDNA A-label' USING ERRCODE = '22023';
      END IF;
      v_delim := 0;
      FOR v_pos IN 1..v_len LOOP
        IF pg_catalog.substr(v_puny, v_pos, 1) = '-' THEN
          v_delim := v_pos;
        END IF;
      END LOOP;
      IF v_delim = 1 OR v_delim = v_len THEN
        RAISE EXCEPTION 'domain: host contains invalid IDNA A-label' USING ERRCODE = '22023';
      END IF;

      v_out := ARRAY[]::integer[];
      IF v_delim > 1 THEN
        FOR v_pos IN 1..(v_delim - 1) LOOP
          v_ch := pg_catalog.ascii(pg_catalog.substr(v_puny, v_pos, 1));
          IF v_ch >= 128 THEN
            RAISE EXCEPTION 'domain: host contains invalid IDNA A-label' USING ERRCODE = '22023';
          END IF;
          v_out := v_out || v_ch;
        END LOOP;
      END IF;

      v_n := 128;
      v_i := 0;
      v_bias := 72;
      v_in := v_delim + 1;
      v_non_ascii := 0;

      WHILE v_in <= v_len LOOP
        v_oldi := v_i;
        v_w := 1;
        v_k := 36;
        LOOP
          IF v_in > v_len THEN
            RAISE EXCEPTION 'domain: host contains invalid IDNA A-label' USING ERRCODE = '22023';
          END IF;
          v_ch := pg_catalog.ascii(pg_catalog.substr(v_puny, v_in, 1));
          v_in := v_in + 1;
          IF v_ch BETWEEN 97 AND 122 THEN
            v_digit := v_ch - 97;
          ELSIF v_ch BETWEEN 48 AND 57 THEN
            v_digit := v_ch - 48 + 26;
          ELSE
            RAISE EXCEPTION 'domain: host contains invalid IDNA A-label' USING ERRCODE = '22023';
          END IF;
          IF v_digit > (2147483647 - v_i) / v_w THEN
            RAISE EXCEPTION 'domain: host contains invalid IDNA A-label' USING ERRCODE = '22023';
          END IF;
          v_i := v_i + v_digit * v_w;
          v_t := CASE
            WHEN v_k <= v_bias THEN 1
            WHEN v_k >= v_bias + 26 THEN 26
            ELSE v_k - v_bias
          END;
          EXIT WHEN v_digit < v_t;
          IF v_w > 2147483647 / (36 - v_t) THEN
            RAISE EXCEPTION 'domain: host contains invalid IDNA A-label' USING ERRCODE = '22023';
          END IF;
          v_w := v_w * (36 - v_t);
          v_k := v_k + 36;
        END LOOP;

        v_out_len := COALESCE(pg_catalog.array_length(v_out, 1), 0) + 1;
        v_adapt_delta := CASE WHEN v_oldi = 0 THEN (v_i - v_oldi) / 700 ELSE (v_i - v_oldi) / 2 END;
        v_adapt_delta := v_adapt_delta + v_adapt_delta / v_out_len;
        v_adapt_k := 0;
        WHILE v_adapt_delta > 455 LOOP
          v_adapt_delta := v_adapt_delta / 35;
          v_adapt_k := v_adapt_k + 36;
        END LOOP;
        v_bias := v_adapt_k + (36 * v_adapt_delta) / (v_adapt_delta + 38);

        IF v_i / v_out_len > 1114111 - v_n THEN
          RAISE EXCEPTION 'domain: host contains invalid IDNA A-label' USING ERRCODE = '22023';
        END IF;
        v_n := v_n + (v_i / v_out_len);
        v_i := v_i % v_out_len;

        IF v_n < 128
           OR (v_n BETWEEN 128 AND 159)
           OR v_n = 160
           OR v_n = 173
           OR (v_n BETWEEN 55296 AND 57343)
           OR (v_n BETWEEN 64976 AND 65007)
           OR (v_n % 65536 IN (65534, 65535))
           OR v_n > 1114111 THEN
          RAISE EXCEPTION 'domain: host contains invalid IDNA A-label' USING ERRCODE = '22023';
        END IF;

        IF v_i = 0 THEN
          v_out := ARRAY[v_n::integer] || v_out;
        ELSIF v_i = v_out_len - 1 THEN
          v_out := v_out || v_n::integer;
        ELSE
          v_out := v_out[1:v_i::integer] || v_n::integer || v_out[(v_i::integer + 1):(v_out_len - 1)];
        END IF;
        v_i := v_i + 1;
        v_non_ascii := v_non_ascii + 1;
      END LOOP;

      v_total := COALESCE(pg_catalog.array_length(v_out, 1), 0);
      IF v_non_ascii < 1
         OR v_total < 1
         OR v_out[1] = 45
         OR v_out[v_total] = 45
         OR (v_total >= 4 AND v_out[3] = 45 AND v_out[4] = 45) THEN
        RAISE EXCEPTION 'domain: host contains invalid IDNA A-label' USING ERRCODE = '22023';
      END IF;

      v_reencoded := '';
      v_b := 0;
      FOR v_pos IN 1..v_total LOOP
        IF v_out[v_pos] < 128 THEN
          v_reencoded := v_reencoded || pg_catalog.chr(v_out[v_pos]);
          v_b := v_b + 1;
        END IF;
      END LOOP;
      v_h := v_b;
      IF v_b > 0 THEN
        v_reencoded := v_reencoded || '-';
      END IF;

      v_n := 128;
      v_delta := 0;
      v_bias := 72;
      WHILE v_h < v_total LOOP
        v_m := 1114112;
        FOR v_pos IN 1..v_total LOOP
          IF v_out[v_pos] >= v_n AND v_out[v_pos] < v_m THEN
            v_m := v_out[v_pos];
          END IF;
        END LOOP;
        v_delta := v_delta + (v_m - v_n) * (v_h + 1);
        v_n := v_m;
        FOR v_pos IN 1..v_total LOOP
          IF v_out[v_pos] < v_n THEN
            v_delta := v_delta + 1;
          ELSIF v_out[v_pos] = v_n THEN
            v_q := v_delta;
            v_k := 36;
            LOOP
              v_t := CASE
                WHEN v_k <= v_bias THEN 1
                WHEN v_k >= v_bias + 26 THEN 26
                ELSE v_k - v_bias
              END;
              EXIT WHEN v_q < v_t;
              v_digit := v_t + ((v_q - v_t) % (36 - v_t));
              v_reencoded := v_reencoded || pg_catalog.chr(
                CASE WHEN v_digit < 26 THEN (97 + v_digit)::integer ELSE (48 + v_digit - 26)::integer END
              );
              v_q := (v_q - v_t) / (36 - v_t);
              v_k := v_k + 36;
            END LOOP;
            v_reencoded := v_reencoded || pg_catalog.chr(
              CASE WHEN v_q < 26 THEN (97 + v_q)::integer ELSE (48 + v_q - 26)::integer END
            );
            v_adapt_delta := CASE WHEN v_h = v_b THEN v_delta / 700 ELSE v_delta / 2 END;
            v_adapt_delta := v_adapt_delta + v_adapt_delta / (v_h + 1);
            v_adapt_k := 0;
            WHILE v_adapt_delta > 455 LOOP
              v_adapt_delta := v_adapt_delta / 35;
              v_adapt_k := v_adapt_k + 36;
            END LOOP;
            v_bias := v_adapt_k + (36 * v_adapt_delta) / (v_adapt_delta + 38);
            v_delta := 0;
            v_h := v_h + 1;
          END IF;
        END LOOP;
        v_delta := v_delta + 1;
        v_n := v_n + 1;
      END LOOP;

      IF v_reencoded <> v_puny THEN
        RAISE EXCEPTION 'domain: host contains invalid IDNA A-label' USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;

  RETURN v_host;
END;
$$;
ALTER FUNCTION private.validate_domain_host(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.validate_domain_host(text) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.validate_domain_host(text) TO tenant_guard;

CREATE FUNCTION private.is_reserved_domain_host(p_host text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_host IS NULL
     OR EXISTS (
          SELECT 1
            FROM private.reserved_domain_hosts AS r
           WHERE p_host COLLATE "C" = r.host COLLATE "C"
              OR (
                r.block_descendants IS TRUE
                AND pg_catalog.right(p_host, pg_catalog.length(r.host) + 1) COLLATE "C" = ('.' || r.host) COLLATE "C"
              )
        );
$$;
ALTER FUNCTION private.is_reserved_domain_host(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_reserved_domain_host(text) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.is_reserved_domain_host(text) TO tenant_guard;

CREATE FUNCTION private.is_domain_onboarding_enabled(p_tenant_id uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL THEN
    RETURN false;
  END IF;
  PERFORM 1
     FROM private.domain_onboarding_enabled_tenants AS e
    WHERE e.tenant_id = p_tenant_id
      FOR SHARE;
  RETURN FOUND;
END;
$$;
ALTER FUNCTION private.is_domain_onboarding_enabled(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_domain_onboarding_enabled(uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.is_domain_onboarding_enabled(uuid) TO tenant_guard;

CREATE FUNCTION private.claim_site_domain(
  p_tenant_id uuid,
  p_attempt_id uuid,
  p_observed_at timestamptz,
  p_evidence jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_peek record;
  v_actor_kind text;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_tenant_status text;
  v_onboarding_enabled boolean := false;
  v_assignment record;
  v_assignment_found boolean := false;
  v_operator_found boolean := false;
  v_existing_host text;
  v_site_found boolean := false;
  v_attempt public.site_domain_verification_attempts;
  v_host text;
  v_now timestamptz := pg_catalog.now();
  v_control_at timestamptz;
  v_domain public.site_domains;
  v_evidence jsonb := COALESCE(p_evidence, '{}'::jsonb);
BEGIN
  IF p_tenant_id IS NULL OR p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'claim_site_domain: tenant and attempt are required' USING ERRCODE = '22004';
  END IF;
  IF pg_catalog.jsonb_typeof(v_evidence) <> 'object' THEN
    RAISE EXCEPTION 'claim_site_domain: evidence must be a JSON object' USING ERRCODE = '22023';
  END IF;

  SELECT a.host,
         a.site_id,
         COALESCE(a.last_checked_by_kind, a.started_by_kind) AS actor_kind,
         COALESCE(a.last_checked_by, a.started_by) AS actor_id,
         COALESCE(a.last_checked_assignment_id, a.started_assignment_id) AS assignment_id
    INTO v_peek
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.id = p_attempt_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'claimed', false,
      'code', 'UNKNOWN_ATTEMPT',
      'tenant_id', p_tenant_id
    );
  END IF;

  v_actor_kind := v_peek.actor_kind;
  v_actor_id := v_peek.actor_id;
  v_assignment_id := v_peek.assignment_id;

  -- Lock order: tenants -> domain_onboarding_enabled_tenants -> memberships / platform_operators -> host -> site_domains -> sites -> attempts.
  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(p_tenant_id);

  IF v_actor_kind = 'human' AND v_assignment_id IS NOT NULL THEN
    SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
      INTO v_assignment
      FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.id = v_assignment_id
       FOR SHARE;
    v_assignment_found := FOUND;
  ELSIF v_actor_kind = 'operator' AND v_actor_id IS NOT NULL THEN
    PERFORM 1
       FROM authz.platform_operators AS o
      WHERE o.user_id = v_actor_id
        FOR SHARE;
    v_operator_found := FOUND;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('site_domains:host:' || v_peek.host, 0)
  );

  SELECT d.host
    INTO v_existing_host
    FROM public.site_domains AS d
   WHERE d.host = v_peek.host
     FOR UPDATE;

  IF v_peek.site_id IS NOT NULL THEN
    PERFORM 1
       FROM public.sites AS s
      WHERE s.tenant_id = p_tenant_id
        AND s.id = v_peek.site_id
        FOR SHARE;
    v_site_found := FOUND;
  END IF;

  SELECT *
    INTO v_attempt
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.id = p_attempt_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'claimed', false,
      'code', 'UNKNOWN_ATTEMPT',
      'tenant_id', p_tenant_id
    );
  END IF;

  IF COALESCE(v_attempt.last_checked_by_kind, v_attempt.started_by_kind) IS DISTINCT FROM v_actor_kind
     OR COALESCE(v_attempt.last_checked_by, v_attempt.started_by) IS DISTINCT FROM v_actor_id
     OR COALESCE(v_attempt.last_checked_assignment_id, v_attempt.started_assignment_id) IS DISTINCT FROM v_assignment_id THEN
    RAISE EXCEPTION 'claim_site_domain: attempt actor changed concurrently' USING ERRCODE = '40001';
  END IF;

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'claim_site_domain: organization is not active' USING ERRCODE = '42501';
  END IF;

  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'claim_site_domain: domain onboarding is not enabled for this organization' USING ERRCODE = '42501';
  END IF;

  IF v_actor_kind = 'human' THEN
    IF v_actor_id IS NULL
       OR v_assignment_found IS NOT TRUE
       OR v_assignment.user_id IS DISTINCT FROM v_actor_id
       OR v_assignment.tenant_id IS DISTINCT FROM p_tenant_id
       OR v_assignment.is_active IS NOT TRUE
       OR v_assignment.revoked_at IS NOT NULL
       OR ('sites.manage' = ANY (authz.assignment_capabilities(v_assignment_id))) IS NOT TRUE THEN
      RAISE EXCEPTION 'claim_site_domain: starter or checker no longer holds sites.manage' USING ERRCODE = '42501';
    END IF;
  ELSIF v_actor_kind = 'operator' THEN
    IF v_actor_id IS NULL OR v_operator_found IS NOT TRUE THEN
      RAISE EXCEPTION 'claim_site_domain: operator is no longer authorized' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'claim_site_domain: invalid actor kind' USING ERRCODE = '42501';
  END IF;

  IF v_attempt.attempt_status <> 'pending'
     OR v_attempt.consumed_at IS NOT NULL
     OR v_attempt.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'claim_site_domain: verification attempt is no longer pending' USING ERRCODE = '55000';
  END IF;

  IF v_attempt.expires_at <= v_now THEN
    RAISE EXCEPTION 'claim_site_domain: verification attempt has expired' USING ERRCODE = '55000';
  END IF;

  v_host := private.validate_domain_host(v_attempt.host);
  IF private.is_reserved_domain_host(v_host) THEN
    RAISE EXCEPTION 'claim_site_domain: host is reserved and cannot be claimed' USING ERRCODE = '22023';
  END IF;

  IF v_existing_host IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'claimed', false,
      'code', 'DOMAIN_UNAVAILABLE',
      'tenant_id', p_tenant_id
    );
  END IF;

  IF v_attempt.site_id IS NOT NULL AND v_site_found IS NOT TRUE THEN
    RAISE EXCEPTION 'claim_site_domain: bound Site not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_observed_at IS NOT NULL AND p_observed_at > v_now THEN
    RAISE EXCEPTION 'claim_site_domain: observation time cannot be in the future' USING ERRCODE = '23514';
  END IF;
  v_control_at := COALESCE(p_observed_at, v_now);
  IF v_control_at < v_attempt.created_at THEN
    RAISE EXCEPTION 'claim_site_domain: control proof cannot pre-date verification attempt' USING ERRCODE = '23514';
  END IF;

  UPDATE public.site_domain_verification_attempts
     SET attempt_status = 'claimed',
         consumed_at = v_now,
         challenge_token = NULL,
         last_checked_at = v_now,
         updated_at = v_now
   WHERE tenant_id = p_tenant_id
     AND id = v_attempt.id
     AND attempt_status = 'pending'
     AND consumed_at IS NULL;

  INSERT INTO public.site_domains (
    host, tenant_id, site_id, surfaces, expected_project, control_proved_at, claim_attempt_id
  )
  VALUES (
    v_host,
    p_tenant_id,
    v_attempt.site_id,
    v_attempt.surfaces,
    v_attempt.expected_project,
    v_control_at,
    v_attempt.id
  )
  RETURNING * INTO STRICT v_domain;

  INSERT INTO public.site_domain_proof_evidence (
    tenant_id, host, generation, proof_step, observed_at, observed_by, evidence
  )
  VALUES (
    p_tenant_id,
    v_domain.host,
    v_domain.generation,
    'control',
    v_control_at,
    v_actor_id,
    v_evidence
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    v_actor_id,
    'site_domain_claimed',
    'site_domain',
    v_domain.host,
    pg_catalog.jsonb_build_object(
      'generation', v_domain.generation,
      'claim_attempt_id', v_attempt.id,
      'site_id', v_domain.site_id,
      'surfaces', v_domain.surfaces,
      'expected_project', v_domain.expected_project,
      'actor_kind', v_actor_kind,
      'assignment_id', v_assignment_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'claimed', true,
    'tenant_id', p_tenant_id,
    'domain', pg_catalog.to_jsonb(v_domain)
  );
END;
$$;
ALTER FUNCTION private.claim_site_domain(uuid, uuid, timestamptz, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.claim_site_domain(uuid, uuid, timestamptz, jsonb) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.claim_site_domain(uuid, uuid, timestamptz, jsonb) TO tenant_guard;

CREATE FUNCTION private.record_site_domain_check(
  p_tenant_id uuid,
  p_generation bigint,
  p_observed_at timestamptz,
  p_observed_by_kind text,
  p_observed_by uuid,
  p_observed_assignment_id uuid,
  p_observations jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status text;
  v_onboarding_enabled boolean := false;
  v_assignment record;
  v_assignment_found boolean := false;
  v_operator_found boolean := false;
  v_domain public.site_domains;
  v_attempt public.site_domain_verification_attempts;
  v_attempt_found boolean := false;
  v_now timestamptz := pg_catalog.now();
  v_observed_at timestamptz;
  v_last_observed timestamptz;
  v_item jsonb;
  v_step text;
  v_passed boolean;
  v_evidence jsonb;
  v_summary jsonb := '[]'::jsonb;
BEGIN
  IF p_tenant_id IS NULL OR p_generation IS NULL THEN
    RAISE EXCEPTION 'record_site_domain_check: tenant and generation are required' USING ERRCODE = '22004';
  END IF;
  IF p_observed_by_kind NOT IN ('human', 'operator') OR p_observed_by IS NULL THEN
    RAISE EXCEPTION 'record_site_domain_check: valid actor is required' USING ERRCODE = '22023';
  END IF;
  IF p_observations IS NULL
     OR pg_catalog.jsonb_typeof(p_observations) <> 'array'
     OR pg_catalog.jsonb_array_length(p_observations) < 1
     OR pg_catalog.jsonb_array_length(p_observations) > 8 THEN
    RAISE EXCEPTION 'record_site_domain_check: observations must be a non-empty JSON array' USING ERRCODE = '22023';
  END IF;
  IF p_observed_at IS NOT NULL AND p_observed_at > v_now THEN
    RAISE EXCEPTION 'record_site_domain_check: observation time cannot be in the future' USING ERRCODE = '23514';
  END IF;
  v_observed_at := COALESCE(p_observed_at, v_now);

  -- Lock order: tenants -> domain_onboarding_enabled_tenants -> memberships / platform_operators -> site_domains -> attempts.
  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(p_tenant_id);

  IF p_observed_by_kind = 'human' AND p_observed_assignment_id IS NOT NULL THEN
    SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
      INTO v_assignment
      FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_observed_assignment_id
       FOR SHARE;
    v_assignment_found := FOUND;
  ELSIF p_observed_by_kind = 'operator' THEN
    PERFORM 1
       FROM authz.platform_operators AS o
      WHERE o.user_id = p_observed_by
        FOR SHARE;
    v_operator_found := FOUND;
  END IF;

  SELECT *
    INTO v_domain
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.generation = p_generation
     FOR UPDATE;

  IF v_domain.claim_attempt_id IS NOT NULL THEN
    SELECT *
      INTO v_attempt
      FROM public.site_domain_verification_attempts AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.id = v_domain.claim_attempt_id
       FOR SHARE;
    v_attempt_found := FOUND;
  END IF;

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'record_site_domain_check: organization is not active' USING ERRCODE = '42501';
  END IF;

  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'record_site_domain_check: domain onboarding is not enabled for this organization' USING ERRCODE = '42501';
  END IF;

  IF p_observed_by_kind = 'human' THEN
    IF v_assignment_found IS NOT TRUE
       OR v_assignment.user_id IS DISTINCT FROM p_observed_by
       OR v_assignment.tenant_id IS DISTINCT FROM p_tenant_id
       OR v_assignment.is_active IS NOT TRUE
       OR v_assignment.revoked_at IS NOT NULL
       OR ('sites.manage' = ANY (authz.assignment_capabilities(p_observed_assignment_id))) IS NOT TRUE THEN
      RAISE EXCEPTION 'record_site_domain_check: actor does not hold sites.manage' USING ERRCODE = '42501';
    END IF;
  ELSIF v_operator_found IS NOT TRUE THEN
    RAISE EXCEPTION 'record_site_domain_check: operator is not authorized' USING ERRCODE = '42501';
  END IF;

  IF v_domain.host IS NULL THEN
    RAISE EXCEPTION 'record_site_domain_check: claimed domain not found' USING ERRCODE = 'P0002';
  END IF;

  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_observations) LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'record_site_domain_check: each observation must be a JSON object' USING ERRCODE = '22023';
    END IF;
    v_step := v_item ->> 'proof_step';
    IF v_step IS NULL OR v_step NOT IN ('control', 'routing', 'https', 'sign_in_ready') THEN
      RAISE EXCEPTION 'record_site_domain_check: invalid proof step' USING ERRCODE = '22023';
    END IF;
    IF pg_catalog.jsonb_typeof(v_item -> 'passed') <> 'boolean' THEN
      RAISE EXCEPTION 'record_site_domain_check: observation passed flag must be boolean' USING ERRCODE = '22023';
    END IF;
    v_passed := (v_item ->> 'passed')::boolean;
    v_evidence := COALESCE(v_item -> 'evidence', '{}'::jsonb);
    IF pg_catalog.jsonb_typeof(v_evidence) <> 'object' THEN
      RAISE EXCEPTION 'record_site_domain_check: observation evidence must be a JSON object' USING ERRCODE = '22023';
    END IF;

    SELECT pg_catalog.max(e.observed_at)
      INTO v_last_observed
      FROM public.site_domain_proof_evidence AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.host = v_domain.host
       AND e.generation = v_domain.generation
       AND e.proof_step = v_step;
    IF v_last_observed IS NOT NULL AND v_observed_at < v_last_observed THEN
      RAISE EXCEPTION 'record_site_domain_check: cannot back-date proof evidence' USING ERRCODE = '23514';
    END IF;

    IF v_step = 'control' THEN
      IF v_passed IS TRUE THEN
        IF v_attempt_found IS NOT TRUE OR v_attempt.expires_at <= v_now THEN
          RAISE EXCEPTION 'record_site_domain_check: control verification attempt has expired; start a new verification' USING ERRCODE = '23514';
        END IF;
        IF v_observed_at < v_attempt.created_at THEN
          RAISE EXCEPTION 'record_site_domain_check: control proof cannot pre-date verification attempt' USING ERRCODE = '23514';
        END IF;
      END IF;
    ELSIF v_step = 'routing' THEN
      IF v_passed IS TRUE THEN
        IF v_domain.attached_at IS NULL OR v_observed_at < v_domain.attached_at THEN
          RAISE EXCEPTION 'record_site_domain_check: routing requires prior attachment without back-dating' USING ERRCODE = '23514';
        END IF;
        IF v_domain.routing_proved_at IS NOT NULL AND v_observed_at < v_domain.routing_proved_at THEN
          RAISE EXCEPTION 'record_site_domain_check: cannot back-date routing proof' USING ERRCODE = '23514';
        END IF;
        UPDATE public.site_domains
           SET routing_proved_at = COALESCE(routing_proved_at, v_observed_at)
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      ELSIF v_domain.activation_proved_at IS NULL THEN
        UPDATE public.site_domains
           SET routing_proved_at = NULL,
               https_proved_at = NULL,
               sign_in_ready_at = NULL
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      END IF;
    ELSIF v_step = 'https' THEN
      IF v_passed IS TRUE THEN
        IF v_domain.routing_proved_at IS NULL OR v_observed_at < v_domain.routing_proved_at THEN
          RAISE EXCEPTION 'record_site_domain_check: https requires prior routing proof without back-dating' USING ERRCODE = '23514';
        END IF;
        IF v_domain.https_proved_at IS NOT NULL AND v_observed_at < v_domain.https_proved_at THEN
          RAISE EXCEPTION 'record_site_domain_check: cannot back-date https proof' USING ERRCODE = '23514';
        END IF;
        UPDATE public.site_domains
           SET https_proved_at = COALESCE(https_proved_at, v_observed_at)
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      ELSIF v_domain.activation_proved_at IS NULL THEN
        UPDATE public.site_domains
           SET https_proved_at = NULL,
               sign_in_ready_at = NULL
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      END IF;
    ELSIF v_step = 'sign_in_ready' THEN
      IF v_passed IS TRUE THEN
        IF v_domain.https_proved_at IS NULL OR v_observed_at < v_domain.https_proved_at THEN
          RAISE EXCEPTION 'record_site_domain_check: sign-in ready requires prior https proof without back-dating' USING ERRCODE = '23514';
        END IF;
        IF v_domain.sign_in_ready_at IS NOT NULL AND v_observed_at < v_domain.sign_in_ready_at THEN
          RAISE EXCEPTION 'record_site_domain_check: cannot back-date sign-in ready proof' USING ERRCODE = '23514';
        END IF;
        UPDATE public.site_domains
           SET sign_in_ready_at = COALESCE(sign_in_ready_at, v_observed_at)
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      ELSIF v_domain.activation_proved_at IS NULL THEN
        UPDATE public.site_domains
           SET sign_in_ready_at = NULL
         WHERE tenant_id = p_tenant_id
           AND generation = p_generation
        RETURNING * INTO STRICT v_domain;
      END IF;
    END IF;

    INSERT INTO public.site_domain_proof_evidence (
      tenant_id, host, generation, proof_step, passed, observed_at, observed_by, evidence
    )
    VALUES (
      p_tenant_id,
      v_domain.host,
      v_domain.generation,
      v_step,
      v_passed,
      v_observed_at,
      p_observed_by,
      v_evidence
    );

    v_summary := v_summary || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('proof_step', v_step, 'passed', v_passed)
    );
  END LOOP;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    p_observed_by,
    'site_domain_proof_recorded',
    'site_domain',
    v_domain.host,
    pg_catalog.jsonb_build_object(
      'generation', v_domain.generation,
      'observations', v_summary,
      'observed_at', v_observed_at,
      'actor_kind', p_observed_by_kind,
      'assignment_id', p_observed_assignment_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'recorded', true,
    'tenant_id', p_tenant_id,
    'domain', pg_catalog.to_jsonb(v_domain)
  );
END;
$$;
ALTER FUNCTION private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb) TO tenant_guard;

CREATE FUNCTION private.activate_site_domain(
  p_tenant_id uuid,
  p_host text,
  p_actor_id uuid,
  p_assignment_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_host text;
  v_now timestamptz;
  v_fresh_after timestamptz;
  v_domain public.site_domains;
  v_attempt public.site_domain_verification_attempts;
  v_attempt_found boolean := false;
  v_site public.sites;
  v_control_at timestamptz;
  v_control_passed boolean;
  v_routing_at timestamptz;
  v_routing_passed boolean;
  v_https_at timestamptz;
  v_https_passed boolean;
  v_sign_in_ready_at timestamptz;
  v_sign_in_ready_passed boolean;
  v_mail_ready boolean := false;
  v_bound_primary boolean := false;
  v_evidence jsonb;
BEGIN
  IF p_tenant_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'activate_site_domain: tenant and actor are required' USING ERRCODE = '22004';
  END IF;
  v_host := private.validate_domain_host(p_host);

  -- Caller (tenant_guard.activate_domain) already holds tenants, domain_onboarding_enabled_tenants, and memberships FOR SHARE.
  -- Continue strict lock order: donor_portal_hosts -> site_domains -> sites.
  PERFORM 1
     FROM public.donor_portal_hosts AS h
    WHERE h.tenant_id = p_tenant_id
      FOR SHARE;

  SELECT *
    INTO v_domain
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.host = v_host
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'activate_site_domain: claimed domain not found' USING ERRCODE = 'P0002';
  END IF;

  IF 'website' = ANY (v_domain.surfaces) THEN
    SELECT *
      INTO v_site
      FROM public.sites AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.id = v_domain.site_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'activate_site_domain: bound Site not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF v_domain.claim_attempt_id IS NOT NULL THEN
    SELECT *
      INTO v_attempt
      FROM public.site_domain_verification_attempts AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.id = v_domain.claim_attempt_id
       FOR SHARE;
    v_attempt_found := FOUND;
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_fresh_after := v_now - INTERVAL '10 minutes';

  IF v_domain.activation_proved_at IS NOT NULL THEN
    RAISE EXCEPTION 'activate_site_domain: domain is already active' USING ERRCODE = '55000';
  END IF;

  IF v_domain.claim_attempt_id IS NULL
     OR v_attempt_found IS NOT TRUE
     OR v_attempt.expires_at <= v_now THEN
    RAISE EXCEPTION 'activate_site_domain: verification attempt has expired after 7 days; start a new verification before activation'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.max(latest.observed_at) FILTER (WHERE latest.proof_step = 'control'),
         pg_catalog.bool_and(latest.passed) FILTER (WHERE latest.proof_step = 'control'),
         pg_catalog.max(latest.observed_at) FILTER (WHERE latest.proof_step = 'routing'),
         pg_catalog.bool_and(latest.passed) FILTER (WHERE latest.proof_step = 'routing'),
         pg_catalog.max(latest.observed_at) FILTER (WHERE latest.proof_step = 'https'),
         pg_catalog.bool_and(latest.passed) FILTER (WHERE latest.proof_step = 'https'),
         pg_catalog.max(latest.observed_at) FILTER (WHERE latest.proof_step = 'sign_in_ready'),
         pg_catalog.bool_and(latest.passed) FILTER (WHERE latest.proof_step = 'sign_in_ready')
    INTO v_control_at, v_control_passed,
         v_routing_at, v_routing_passed,
         v_https_at, v_https_passed,
         v_sign_in_ready_at, v_sign_in_ready_passed
    FROM (
      SELECT DISTINCT ON (e.proof_step)
             e.proof_step,
             e.observed_at,
             e.passed
        FROM public.site_domain_proof_evidence AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.host = v_domain.host
         AND e.generation = v_domain.generation
         AND e.proof_step IN ('control', 'routing', 'https', 'sign_in_ready')
       ORDER BY e.proof_step, e.observed_at DESC, e.created_at DESC, e.ctid DESC
    ) AS latest;

  IF v_domain.control_proved_at IS NULL
     OR v_domain.attached_at IS NULL
     OR v_domain.routing_proved_at IS NULL
     OR v_domain.https_proved_at IS NULL
     OR v_domain.sign_in_ready_at IS NULL
     OR v_control_at IS NULL
     OR v_control_passed IS NOT TRUE
     OR v_routing_at IS NULL
     OR v_routing_passed IS NOT TRUE
     OR v_https_at IS NULL
     OR v_https_passed IS NOT TRUE
     OR v_sign_in_ready_at IS NULL
     OR v_sign_in_ready_passed IS NOT TRUE THEN
    RAISE EXCEPTION 'activate_site_domain: activation requires passing control, routing, https and sign-in ready proof evidence'
      USING ERRCODE = '23514';
  END IF;

  IF v_control_at > v_now
     OR v_routing_at > v_now
     OR v_https_at > v_now
     OR v_sign_in_ready_at > v_now
     OR v_domain.sign_in_ready_at > v_now THEN
    RAISE EXCEPTION 'activate_site_domain: proof evidence cannot be dated in the future'
      USING ERRCODE = '23514';
  END IF;

  IF v_control_at < v_fresh_after
     OR v_routing_at < v_fresh_after
     OR v_https_at < v_fresh_after
     OR v_sign_in_ready_at < v_fresh_after THEN
    RAISE EXCEPTION 'activate_site_domain: control, routing, https and sign-in ready proofs must be refreshed within 10 minutes before activation'
      USING ERRCODE = '23514';
  END IF;

  IF v_routing_at < v_domain.attached_at
     OR v_https_at < v_routing_at
     OR v_sign_in_ready_at < v_https_at
     OR v_now < v_domain.sign_in_ready_at THEN
    RAISE EXCEPTION 'activate_site_domain: proof evidence ordering is invalid for activation'
      USING ERRCODE = '23514';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.tenant_email_settings AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.is_connected IS TRUE
       AND e.domain_authenticated IS TRUE
       AND e.resend_api_key_encrypted IS NOT NULL
       AND pg_catalog.btrim(COALESCE(e.default_from_email, '')) <> ''
  )
    INTO v_mail_ready;
  IF v_mail_ready IS NOT TRUE THEN
    RAISE EXCEPTION 'activate_site_domain: tenant mail sender is not ready' USING ERRCODE = '55000';
  END IF;

  UPDATE public.site_domains
     SET activation_proved_at = v_now,
         activation_proved_by = p_actor_id
   WHERE tenant_id = p_tenant_id
     AND host = v_host
  RETURNING * INTO STRICT v_domain;

  IF 'website' = ANY (v_domain.surfaces) AND v_site.primary_domain IS NULL THEN
    UPDATE public.sites
       SET primary_domain = v_domain.host
     WHERE tenant_id = p_tenant_id
       AND id = v_site.id;
    v_bound_primary := true;
  END IF;

  v_evidence := pg_catalog.jsonb_build_object(
    'source', 'database_verified',
    'freshness_window_seconds', 600,
    'control_observed_at', v_control_at,
    'routing_observed_at', v_routing_at,
    'https_observed_at', v_https_at,
    'sign_in_ready_observed_at', v_sign_in_ready_at,
    'mail_ready', true
  );

  INSERT INTO public.site_domain_proof_evidence (
    tenant_id, host, generation, proof_step, observed_at, observed_by, evidence
  )
  VALUES (
    p_tenant_id,
    v_domain.host,
    v_domain.generation,
    'activation',
    v_now,
    p_actor_id,
    v_evidence
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    p_actor_id,
    'site_domain_activated',
    'site_domain',
    v_domain.host,
    pg_catalog.jsonb_build_object(
      'assignment_id', p_assignment_id,
      'generation', v_domain.generation,
      'site_id', v_domain.site_id,
      'bound_site_primary', v_bound_primary
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'domain', pg_catalog.to_jsonb(v_domain),
    'bound_site_primary', v_bound_primary
  );
END;
$$;
ALTER FUNCTION private.activate_site_domain(uuid, text, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.activate_site_domain(uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.activate_site_domain(uuid, text, uuid, uuid) TO tenant_guard;

-- =============================================================================
-- Human entry points (tenant_guard, authenticated, sites.manage)
-- =============================================================================

CREATE FUNCTION tenant_guard.start_domain_verification(
  p_tenant_id uuid,
  p_host text,
  p_site_id uuid,
  p_surfaces text[],
  p_environment text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id uuid;
  v_host text;
  v_tenant_status text;
  v_onboarding_enabled boolean;
  v_assignment record;
  v_assignment_found boolean;
  v_site_found boolean;
  v_existing public.site_domain_verification_attempts;
  v_existing_found boolean;
  v_attempt public.site_domain_verification_attempts;
  v_challenge_token text;
  v_challenge_sha256 bytea;
  v_now timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  v_host := private.validate_domain_host(p_host);
  IF pg_catalog.octet_length(v_host) > 240 THEN
    RAISE EXCEPTION 'start_domain_verification: host must be at most 240 characters for TXT verification'
      USING ERRCODE = '22023';
  END IF;
  IF private.is_reserved_domain_host(v_host) THEN
    RAISE EXCEPTION 'start_domain_verification: host is reserved and cannot be verified'
      USING ERRCODE = '22023';
  END IF;
  IF p_environment NOT IN ('production', 'preview') THEN
    RAISE EXCEPTION 'start_domain_verification: invalid environment' USING ERRCODE = '22023';
  END IF;
  IF p_surfaces IS NULL
     OR pg_catalog.array_ndims(p_surfaces) <> 1
     OR pg_catalog.cardinality(p_surfaces) < 1
     OR NOT (p_surfaces <@ ARRAY['website','donor_account','staff','missionary']::text[])
     OR ((p_site_id IS NOT NULL) <> ('website' = ANY (p_surfaces))) THEN
    RAISE EXCEPTION 'start_domain_verification: invalid surfaces or Site binding' USING ERRCODE = '22023';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
  v_onboarding_enabled := private.is_domain_onboarding_enabled(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_site_found := false;
  IF p_site_id IS NOT NULL THEN
    PERFORM 1
       FROM public.sites AS s
      WHERE s.tenant_id = v_ctx.tenant_id
        AND s.id = p_site_id
        FOR SHARE;
    v_site_found := FOUND;
  END IF;

  SELECT *
    INTO v_existing
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.environment = p_environment
     AND a.host = v_host
     AND a.attempt_status = 'pending'
     FOR UPDATE;
  v_existing_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active'
     OR v_assignment_found IS NOT TRUE
     OR v_assignment.user_id IS DISTINCT FROM v_ctx.actor_id
     OR v_assignment.tenant_id IS DISTINCT FROM v_ctx.tenant_id
     OR v_assignment.is_active IS NOT TRUE
     OR v_assignment.revoked_at IS NOT NULL
     OR ('sites.manage' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: Site management is not active for this assignment'
      USING ERRCODE = '42501';
  END IF;

  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'start_domain_verification: domain onboarding is not enabled for this organization'
      USING ERRCODE = '42501';
  END IF;

  IF p_site_id IS NOT NULL AND v_site_found IS NOT TRUE THEN
    RAISE EXCEPTION 'start_domain_verification: Site not found' USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.now();

  IF v_existing_found IS TRUE THEN
    IF v_existing.expires_at > v_now
       AND v_existing.site_id IS NOT DISTINCT FROM p_site_id
       AND v_existing.surfaces @> p_surfaces
       AND p_surfaces @> v_existing.surfaces THEN
      UPDATE public.site_domain_verification_attempts
         SET last_checked_by_kind = 'human',
             last_checked_by = v_ctx.actor_id,
             last_checked_assignment_id = v_ctx.assignment_id,
             updated_at = v_now
       WHERE id = v_existing.id
      RETURNING * INTO STRICT v_attempt;
      RETURN pg_catalog.jsonb_build_object(
        'resumed', true,
        'attempt', pg_catalog.to_jsonb(v_attempt)
      );
    END IF;

    UPDATE public.site_domain_verification_attempts
       SET attempt_status = CASE WHEN v_existing.expires_at <= v_now THEN 'expired' ELSE 'superseded' END,
           challenge_token = NULL,
           updated_at = v_now
     WHERE id = v_existing.id;
  END IF;

  v_challenge_token := 'asym-verify=' || pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.gen_random_uuid()::text || ':' ||
        pg_catalog.gen_random_uuid()::text || ':' ||
        pg_catalog.gen_random_uuid()::text || ':' ||
        v_ctx.tenant_id::text || ':' ||
        v_host,
        'UTF8'
      )
    ),
    'hex'
  );
  v_challenge_sha256 := pg_catalog.sha256(
    pg_catalog.convert_to(v_challenge_token, 'UTF8')
  );

  INSERT INTO public.site_domain_verification_attempts (
    tenant_id, environment, host, site_id, surfaces, expected_project,
    challenge_record_name, challenge_token, challenge_sha256,
    started_by_kind, started_by, started_assignment_id,
    expires_at
  )
  VALUES (
    v_ctx.tenant_id,
    p_environment,
    v_host,
    p_site_id,
    p_surfaces,
    'donor',
    '_asym-verify.' || v_host,
    v_challenge_token,
    v_challenge_sha256,
    'human',
    v_ctx.actor_id,
    v_ctx.assignment_id,
    v_now + interval '7 days'
  )
  RETURNING * INTO STRICT v_attempt;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'domain_verification_started',
    'site_domain_verification_attempt',
    v_attempt.id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'host', v_attempt.host,
      'environment', v_attempt.environment,
      'site_id', v_attempt.site_id,
      'surfaces', v_attempt.surfaces,
      'expires_at', v_attempt.expires_at
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'resumed', false,
    'attempt', pg_catalog.to_jsonb(v_attempt)
  );
END;
$$;

CREATE FUNCTION tenant_guard.cancel_domain_verification(
  p_tenant_id uuid,
  p_attempt_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id uuid;
  v_tenant_status text;
  v_onboarding_enabled boolean;
  v_assignment record;
  v_assignment_found boolean;
  v_attempt public.site_domain_verification_attempts;
  v_found boolean;
  v_now timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');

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
  v_onboarding_enabled := private.is_domain_onboarding_enabled(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  SELECT *
    INTO v_attempt
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.id = p_attempt_id
     FOR UPDATE;
  v_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active'
     OR v_assignment_found IS NOT TRUE
     OR v_assignment.user_id IS DISTINCT FROM v_ctx.actor_id
     OR v_assignment.tenant_id IS DISTINCT FROM v_ctx.tenant_id
     OR v_assignment.is_active IS NOT TRUE
     OR v_assignment.revoked_at IS NOT NULL
     OR ('sites.manage' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: Site management is not active for this assignment'
      USING ERRCODE = '42501';
  END IF;

  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'cancel_domain_verification: domain onboarding is not enabled for this organization'
      USING ERRCODE = '42501';
  END IF;

  IF v_found IS NOT TRUE THEN
    RAISE EXCEPTION 'cancel_domain_verification: attempt not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_attempt.attempt_status <> 'pending' THEN
    RAISE EXCEPTION 'cancel_domain_verification: attempt is no longer pending' USING ERRCODE = '55000';
  END IF;

  v_now := pg_catalog.now();
  UPDATE public.site_domain_verification_attempts
     SET attempt_status = 'cancelled',
         cancelled_at = v_now,
         challenge_token = NULL,
         updated_at = v_now
   WHERE id = v_attempt.id
  RETURNING * INTO STRICT v_attempt;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'domain_verification_cancelled',
    'site_domain_verification_attempt',
    v_attempt.id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'host', v_attempt.host
    )
  );

  RETURN pg_catalog.to_jsonb(v_attempt);
END;
$$;

CREATE FUNCTION tenant_guard.touch_domain_verification_check(
  p_tenant_id uuid,
  p_attempt_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id uuid;
  v_tenant_status text;
  v_onboarding_enabled boolean;
  v_assignment record;
  v_assignment_found boolean;
  v_attempt public.site_domain_verification_attempts;
  v_found boolean;
  v_now timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');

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
  v_onboarding_enabled := private.is_domain_onboarding_enabled(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  SELECT *
    INTO v_attempt
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.id = p_attempt_id
     FOR UPDATE;
  v_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active'
     OR v_assignment_found IS NOT TRUE
     OR v_assignment.user_id IS DISTINCT FROM v_ctx.actor_id
     OR v_assignment.tenant_id IS DISTINCT FROM v_ctx.tenant_id
     OR v_assignment.is_active IS NOT TRUE
     OR v_assignment.revoked_at IS NOT NULL
     OR ('sites.manage' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: Site management is not active for this assignment'
      USING ERRCODE = '42501';
  END IF;

  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'touch_domain_verification_check: domain onboarding is not enabled for this organization'
      USING ERRCODE = '42501';
  END IF;

  IF v_found IS NOT TRUE THEN
    RAISE EXCEPTION 'touch_domain_verification_check: attempt not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_attempt.attempt_status <> 'pending' THEN
    RAISE EXCEPTION 'touch_domain_verification_check: attempt is no longer pending' USING ERRCODE = '55000';
  END IF;

  v_now := pg_catalog.now();
  IF v_attempt.expires_at <= v_now THEN
    RAISE EXCEPTION 'touch_domain_verification_check: attempt has expired' USING ERRCODE = '55000';
  END IF;

  UPDATE public.site_domain_verification_attempts
     SET last_checked_by_kind = 'human',
         last_checked_by = v_ctx.actor_id,
         last_checked_assignment_id = v_ctx.assignment_id,
         last_checked_at = v_now,
         updated_at = v_now
   WHERE id = v_attempt.id
  RETURNING * INTO STRICT v_attempt;

  RETURN pg_catalog.to_jsonb(v_attempt);
END;
$$;

CREATE FUNCTION tenant_guard.read_tenant_domain_onboarding(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id uuid;
  v_onboarding_enabled boolean;
  v_home_primary text;
  v_domains jsonb;
  v_attempts jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(v_ctx.tenant_id);

  SELECT h.primary_domain
    INTO v_home_primary
    FROM public.donor_portal_hosts AS h
   WHERE h.tenant_id = v_ctx.tenant_id;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'host', d.host,
               'generation', d.generation,
               'site_id', d.site_id,
               'surfaces', d.surfaces,
               'expected_project', d.expected_project,
               'state', d.state,
               'is_home', (v_home_primary IS NOT NULL AND d.host = v_home_primary),
               'control_proved_at', d.control_proved_at,
               'attached_at', d.attached_at,
               'attached_by', d.attached_by,
               'routing_proved_at', d.routing_proved_at,
               'https_proved_at', d.https_proved_at,
               'sign_in_ready_at', d.sign_in_ready_at,
               'activation_proved_at', d.activation_proved_at,
               'claim_attempt_id', d.claim_attempt_id,
               'claim_challenge_record_name', ca.challenge_record_name,
               'claim_challenge_sha256', CASE
                 WHEN ca.challenge_sha256 IS NOT NULL THEN pg_catalog.encode(ca.challenge_sha256, 'hex')
                 ELSE NULL
               END
             )
             ORDER BY (v_home_primary IS NOT NULL AND d.host = v_home_primary) DESC, d.host
           ),
           '[]'::jsonb
         )
    INTO v_domains
    FROM public.site_domains AS d
    LEFT JOIN public.site_domain_verification_attempts AS ca
      ON ca.tenant_id = d.tenant_id
     AND ca.id = d.claim_attempt_id
   WHERE d.tenant_id = v_ctx.tenant_id;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', a.id,
               'environment', a.environment,
               'host', a.host,
               'site_id', a.site_id,
               'surfaces', a.surfaces,
               'expected_project', a.expected_project,
               'challenge_record_name', a.challenge_record_name,
               'challenge_token', CASE
                 WHEN a.attempt_status = 'pending' AND a.expires_at > pg_catalog.now() THEN a.challenge_token
                 ELSE NULL
               END,
               'attempt_status', CASE
                 WHEN a.attempt_status = 'pending' AND a.expires_at <= pg_catalog.now() THEN 'expired'
                 ELSE a.attempt_status
               END,
               'last_checked_at', a.last_checked_at,
               'expires_at', a.expires_at,
               'created_at', a.created_at
             )
             ORDER BY a.created_at DESC
           ),
           '[]'::jsonb
         )
    INTO v_attempts
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND (
       a.attempt_status = 'pending'
       OR (
         a.attempt_status = 'expired'
         AND NOT EXISTS (
           SELECT 1
             FROM public.site_domain_verification_attempts AS live
            WHERE live.tenant_id = a.tenant_id
              AND live.environment = a.environment
              AND live.host = a.host
              AND live.attempt_status = 'pending'
              AND live.expires_at > pg_catalog.now()
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public.site_domains AS d
            WHERE d.tenant_id = a.tenant_id
              AND d.host = a.host
         )
       )
     );

  RETURN pg_catalog.jsonb_build_object(
    'onboarding_enabled', v_onboarding_enabled,
    'home_primary_domain', v_home_primary,
    'domains', v_domains,
    'attempts', v_attempts
  );
END;
$$;

CREATE FUNCTION tenant_guard.activate_domain(
  p_tenant_id uuid,
  p_host text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id uuid;
  v_tenant_status text;
  v_onboarding_enabled boolean;
  v_assignment record;
  v_assignment_found boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');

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
  v_onboarding_enabled := private.is_domain_onboarding_enabled(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active'
     OR v_assignment_found IS NOT TRUE
     OR v_assignment.user_id IS DISTINCT FROM v_ctx.actor_id
     OR v_assignment.tenant_id IS DISTINCT FROM v_ctx.tenant_id
     OR v_assignment.is_active IS NOT TRUE
     OR v_assignment.revoked_at IS NOT NULL
     OR ('sites.manage' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: Site management is not active for this assignment'
      USING ERRCODE = '42501';
  END IF;

  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'activate_domain: domain onboarding is not enabled for this organization'
      USING ERRCODE = '42501';
  END IF;

  RETURN private.activate_site_domain(
    v_ctx.tenant_id,
    p_host,
    v_ctx.actor_id,
    v_ctx.assignment_id
  );
END;
$$;

-- =============================================================================
-- Worker entry points (tenant_guard, service_role only)
-- =============================================================================

CREATE FUNCTION tenant_guard.claim_verified_domain(
  p_tenant_id uuid,
  p_attempt_id uuid,
  p_observed_at timestamptz,
  p_evidence jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_found_attempt uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT a.id
    INTO v_found_attempt
    FROM public.site_domain_verification_attempts AS a
   WHERE a.id = p_attempt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: attempt does not belong to entered tenant' USING ERRCODE = '42501';
  END IF;

  RETURN private.claim_site_domain(p_tenant_id, p_attempt_id, p_observed_at, p_evidence);
END;
$$;

CREATE FUNCTION tenant_guard.record_domain_check(
  p_tenant_id uuid,
  p_generation bigint,
  p_observed_at timestamptz,
  p_observed_by_kind text,
  p_observed_by uuid,
  p_observed_assignment_id uuid,
  p_observations jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_host text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT d.host
    INTO v_host
    FROM public.site_domains AS d
   WHERE d.generation = p_generation;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: generation does not belong to entered tenant' USING ERRCODE = '42501';
  END IF;

  RETURN private.record_site_domain_check(
    p_tenant_id,
    p_generation,
    p_observed_at,
    p_observed_by_kind,
    p_observed_by,
    p_observed_assignment_id,
    p_observations
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.start_domain_verification(uuid, text, uuid, text[], text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.cancel_domain_verification(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.touch_domain_verification_check(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.read_tenant_domain_onboarding(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.activate_domain(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.claim_verified_domain(uuid, uuid, timestamptz, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.record_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION tenant_guard.start_domain_verification(uuid, text, uuid, text[], text) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.cancel_domain_verification(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.touch_domain_verification_check(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.read_tenant_domain_onboarding(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.activate_domain(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.claim_verified_domain(uuid, uuid, timestamptz, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb) TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.start_domain_verification(uuid, text, uuid, text[], text) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.cancel_domain_verification(uuid, uuid) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.touch_domain_verification_check(uuid, uuid) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.read_tenant_domain_onboarding(uuid) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.activate_domain(uuid, text) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.claim_verified_domain(uuid, uuid, timestamptz, jsonb) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.record_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb) OWNER TO tenant_guard;

SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.designate_home(p_tenant_id uuid, p_host text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id uuid;
  v_tenant_status text;
  v_onboarding_enabled boolean;
  v_assignment record;
  v_assignment_found boolean;
  v_home public.donor_portal_hosts;
  v_home_found boolean;
  v_domain record;
  v_domain_found boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'sites.manage');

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
  v_onboarding_enabled := private.is_domain_onboarding_enabled(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  SELECT * INTO v_home
    FROM public.donor_portal_hosts
   WHERE tenant_id = v_ctx.tenant_id
     FOR UPDATE;
  v_home_found := FOUND;
  SELECT * INTO v_domain FROM private.share_lock_site_domain(v_ctx.tenant_id, p_host);
  v_domain_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active'
     OR v_assignment_found IS NOT TRUE
     OR v_assignment.user_id IS DISTINCT FROM v_ctx.actor_id
     OR v_assignment.tenant_id IS DISTINCT FROM v_ctx.tenant_id
     OR v_assignment.is_active IS NOT TRUE
     OR v_assignment.revoked_at IS NOT NULL
     OR ('sites.manage' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: Site management is not active for this assignment'
      USING ERRCODE = '42501';
  END IF;

  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'designate_home: domain onboarding is not enabled for this organization'
      USING ERRCODE = '42501';
  END IF;

  IF p_host IS NULL THEN
    RAISE EXCEPTION 'designate_home: a host is required' USING ERRCODE = '22004';
  END IF;
  IF v_home_found IS NOT TRUE THEN
    RAISE EXCEPTION 'designate_home: this organization has no home record' USING ERRCODE = 'P0002';
  END IF;
  IF v_domain_found IS NOT TRUE THEN
    RAISE EXCEPTION 'designate_home: this organization has no claimed name %', p_host USING ERRCODE = 'P0002';
  END IF;
  IF v_domain.state NOT IN ('ready', 'active')
     OR NOT (v_domain.surfaces @> ARRAY['donor_account', 'staff', 'missionary']::text[]) THEN
    RAISE EXCEPTION 'designate_home: the home name must be ready and serve the donor account, staff and missionary surfaces'
      USING ERRCODE = '23514';
  END IF;
  IF v_home.primary_domain IS NOT NULL THEN
    RAISE EXCEPTION 'designate_home: home is already designated' USING ERRCODE = '55000';
  END IF;

  UPDATE public.donor_portal_hosts
     SET primary_domain = v_domain.host
   WHERE id = v_home.id
  RETURNING * INTO STRICT v_home;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'home_designated',
    'donor_portal_host',
    v_home.id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'from', pg_catalog.jsonb_build_object('primary_domain', NULL),
      'to', pg_catalog.jsonb_build_object('primary_domain', v_home.primary_domain)
    )
  );
  RETURN pg_catalog.to_jsonb(v_home);
END;
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- =============================================================================
-- Platform commands (platform, postgres DEFINER, authenticated, AAL2 operator)
-- =============================================================================

CREATE FUNCTION platform.start_first_domain_verification(
  p_tenant_id uuid,
  p_host text,
  p_site_id uuid,
  p_surfaces text[],
  p_environment text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text;
  v_host text;
  v_tenant_status text;
  v_onboarding_enabled boolean;
  v_home public.donor_portal_hosts;
  v_home_found boolean;
  v_site_found boolean := false;
  v_existing public.site_domain_verification_attempts;
  v_existing_found boolean;
  v_attempt public.site_domain_verification_attempts;
  v_challenge_token text;
  v_challenge_sha256 bytea;
  v_now timestamptz;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id is required' USING ERRCODE = '22004';
  END IF;
  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'platform: a non-blank reason is required' USING ERRCODE = '22023';
  END IF;
  v_host := private.validate_domain_host(p_host);
  IF pg_catalog.octet_length(v_host) > 240 THEN
    RAISE EXCEPTION 'platform: host must be at most 240 characters for TXT verification'
      USING ERRCODE = '22023';
  END IF;
  IF private.is_reserved_domain_host(v_host) THEN
    RAISE EXCEPTION 'platform: host is reserved and cannot be verified' USING ERRCODE = '22023';
  END IF;
  IF p_environment NOT IN ('production', 'preview') THEN
    RAISE EXCEPTION 'platform: invalid environment' USING ERRCODE = '22023';
  END IF;
  IF p_surfaces IS NULL
     OR pg_catalog.array_ndims(p_surfaces) <> 1
     OR pg_catalog.cardinality(p_surfaces) < 1
     OR NOT (p_surfaces <@ ARRAY['website','donor_account','staff','missionary']::text[])
     OR ((p_site_id IS NOT NULL) <> ('website' = ANY (p_surfaces))) THEN
    RAISE EXCEPTION 'platform: invalid surfaces or Site binding' USING ERRCODE = '22023';
  END IF;

  -- Lock order: tenants -> domain_onboarding_enabled_tenants -> platform_operators -> donor_portal_hosts -> sites -> attempts.
  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(p_tenant_id);

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  SELECT *
    INTO v_home
    FROM public.donor_portal_hosts AS h
   WHERE h.tenant_id = p_tenant_id
     FOR SHARE;
  v_home_found := FOUND;

  IF p_site_id IS NOT NULL THEN
    PERFORM 1
       FROM public.sites AS s
      WHERE s.tenant_id = p_tenant_id
        AND s.id = p_site_id
        FOR SHARE;
    v_site_found := FOUND;
  END IF;

  SELECT *
    INTO v_existing
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.environment = p_environment
     AND a.host = v_host
     AND a.attempt_status = 'pending'
     FOR UPDATE;
  v_existing_found := FOUND;

  IF v_tenant_status IS NULL THEN
    RAISE EXCEPTION 'platform: organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'platform: organization is not active' USING ERRCODE = '42501';
  END IF;
  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: domain onboarding is not enabled for this organization' USING ERRCODE = '42501';
  END IF;
  IF v_home_found IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: organization has no home record' USING ERRCODE = 'P0002';
  END IF;
  IF v_home.primary_domain IS NOT NULL THEN
    RAISE EXCEPTION 'platform: organization already has a designated home domain' USING ERRCODE = '55000';
  END IF;
  IF p_site_id IS NOT NULL AND v_site_found IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: Site not found in organization' USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.now();
  IF v_existing_found IS TRUE THEN
    IF v_existing.expires_at > v_now AND v_existing.started_by_kind <> 'operator' THEN
      RAISE EXCEPTION 'platform: an active organization-started verification attempt already exists for this host'
        USING ERRCODE = '55000';
    END IF;
    IF v_existing.expires_at > v_now
       AND v_existing.started_by_kind = 'operator'
       AND v_existing.site_id IS NOT DISTINCT FROM p_site_id
       AND v_existing.surfaces @> p_surfaces
       AND p_surfaces @> v_existing.surfaces THEN
      UPDATE public.site_domain_verification_attempts
         SET last_checked_by_kind = 'operator',
             last_checked_by = v_operator,
             last_checked_assignment_id = NULL,
             updated_at = v_now
       WHERE id = v_existing.id
      RETURNING * INTO STRICT v_attempt;
      RETURN pg_catalog.jsonb_build_object(
        'resumed', true,
        'attempt', pg_catalog.jsonb_build_object(
          'id', v_attempt.id,
          'environment', v_attempt.environment,
          'host', v_attempt.host,
          'site_id', v_attempt.site_id,
          'surfaces', v_attempt.surfaces,
          'expected_project', v_attempt.expected_project,
          'challenge_record_name', v_attempt.challenge_record_name,
          'challenge_token', CASE
            WHEN v_attempt.started_by_kind = 'operator'
                 AND v_home.primary_domain IS NULL
                 AND v_attempt.attempt_status = 'pending'
                 AND v_attempt.expires_at > v_now
            THEN v_attempt.challenge_token
            ELSE NULL
          END,
          'attempt_status', v_attempt.attempt_status,
          'last_checked_at', v_attempt.last_checked_at,
          'expires_at', v_attempt.expires_at,
          'created_at', v_attempt.created_at
        )
      );
    END IF;
    UPDATE public.site_domain_verification_attempts
       SET attempt_status = CASE WHEN v_existing.expires_at <= v_now THEN 'expired' ELSE 'superseded' END,
           challenge_token = NULL,
           updated_at = v_now
     WHERE id = v_existing.id;
  END IF;

  v_challenge_token := 'asym-verify=' || pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.gen_random_uuid()::text || ':' ||
        pg_catalog.gen_random_uuid()::text || ':' ||
        pg_catalog.gen_random_uuid()::text || ':' ||
        p_tenant_id::text || ':' ||
        v_host,
        'UTF8'
      )
    ),
    'hex'
  );
  v_challenge_sha256 := pg_catalog.sha256(
    pg_catalog.convert_to(v_challenge_token, 'UTF8')
  );

  INSERT INTO public.site_domain_verification_attempts (
    tenant_id, environment, host, site_id, surfaces, expected_project,
    challenge_record_name, challenge_token, challenge_sha256,
    started_by_kind, started_by, started_assignment_id,
    expires_at
  )
  VALUES (
    p_tenant_id,
    p_environment,
    v_host,
    p_site_id,
    p_surfaces,
    'donor',
    '_asym-verify.' || v_host,
    v_challenge_token,
    v_challenge_sha256,
    'operator',
    v_operator,
    NULL,
    v_now + interval '7 days'
  )
  RETURNING * INTO STRICT v_attempt;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    v_operator,
    'operator_first_domain_verification_started',
    'site_domain_verification_attempt',
    v_attempt.id::text,
    pg_catalog.jsonb_build_object(
      'operator_id', v_operator,
      'reason', v_reason,
      'host', v_attempt.host,
      'environment', v_attempt.environment,
      'site_id', v_attempt.site_id,
      'surfaces', v_attempt.surfaces,
      'expires_at', v_attempt.expires_at
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'resumed', false,
    'attempt', pg_catalog.jsonb_build_object(
      'id', v_attempt.id,
      'environment', v_attempt.environment,
      'host', v_attempt.host,
      'site_id', v_attempt.site_id,
      'surfaces', v_attempt.surfaces,
      'expected_project', v_attempt.expected_project,
      'challenge_record_name', v_attempt.challenge_record_name,
      'challenge_token', CASE
        WHEN v_attempt.started_by_kind = 'operator'
             AND v_home.primary_domain IS NULL
             AND v_attempt.attempt_status = 'pending'
             AND v_attempt.expires_at > v_now
        THEN v_attempt.challenge_token
        ELSE NULL
      END,
      'attempt_status', v_attempt.attempt_status,
      'last_checked_at', v_attempt.last_checked_at,
      'expires_at', v_attempt.expires_at,
      'created_at', v_attempt.created_at
    )
  );
END;
$$;

CREATE FUNCTION platform.touch_operator_domain_verification_check(
  p_tenant_id uuid,
  p_attempt_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_tenant_status text;
  v_onboarding_enabled boolean;
  v_home_primary text;
  v_attempt public.site_domain_verification_attempts;
  v_found boolean;
  v_now timestamptz;
BEGIN
  IF p_tenant_id IS NULL OR p_attempt_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id and attempt_id are required' USING ERRCODE = '22004';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(p_tenant_id);

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  SELECT h.primary_domain
    INTO v_home_primary
    FROM public.donor_portal_hosts AS h
   WHERE h.tenant_id = p_tenant_id
     FOR SHARE;

  SELECT *
    INTO v_attempt
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.id = p_attempt_id
     FOR UPDATE;
  v_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'platform: organization is not active' USING ERRCODE = '42501';
  END IF;
  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: domain onboarding is not enabled for this organization' USING ERRCODE = '42501';
  END IF;
  IF v_found IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: verification attempt not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_attempt.attempt_status <> 'pending' THEN
    RAISE EXCEPTION 'platform: verification attempt is no longer pending' USING ERRCODE = '55000';
  END IF;

  v_now := pg_catalog.now();
  IF v_attempt.expires_at <= v_now THEN
    RAISE EXCEPTION 'platform: verification attempt has expired' USING ERRCODE = '55000';
  END IF;

  UPDATE public.site_domain_verification_attempts
     SET last_checked_by_kind = 'operator',
         last_checked_by = v_operator,
         last_checked_assignment_id = NULL,
         last_checked_at = v_now,
         updated_at = v_now
   WHERE id = v_attempt.id
  RETURNING * INTO STRICT v_attempt;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_attempt.id,
    'environment', v_attempt.environment,
    'host', v_attempt.host,
    'site_id', v_attempt.site_id,
    'surfaces', v_attempt.surfaces,
    'expected_project', v_attempt.expected_project,
    'challenge_record_name', v_attempt.challenge_record_name,
    'challenge_token', CASE
      WHEN v_attempt.started_by_kind = 'operator'
           AND v_home_primary IS NULL
           AND v_attempt.attempt_status = 'pending'
           AND v_attempt.expires_at > v_now
      THEN v_attempt.challenge_token
      ELSE NULL
    END,
    'attempt_status', v_attempt.attempt_status,
    'last_checked_at', v_attempt.last_checked_at,
    'expires_at', v_attempt.expires_at,
    'created_at', v_attempt.created_at
  );
END;
$$;

CREATE FUNCTION platform.record_domain_attachment(
  p_tenant_id uuid,
  p_host text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text;
  v_host text;
  v_tenant_status text;
  v_onboarding_enabled boolean;
  v_domain public.site_domains;
  v_found boolean;
  v_attached_at timestamptz;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id is required' USING ERRCODE = '22004';
  END IF;
  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'platform: a non-blank reason is required' USING ERRCODE = '22023';
  END IF;
  v_host := private.validate_domain_host(p_host);

  -- Lock order: tenants -> domain_onboarding_enabled_tenants -> platform_operators -> site_domains.
  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(p_tenant_id);

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  SELECT *
    INTO v_domain
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.host = v_host
     FOR UPDATE;
  v_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'platform: organization is not active' USING ERRCODE = '42501';
  END IF;
  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: domain onboarding is not enabled for this organization' USING ERRCODE = '42501';
  END IF;
  IF v_found IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: claimed domain not found for organization' USING ERRCODE = 'P0002';
  END IF;
  IF v_domain.control_proved_at IS NULL THEN
    RAISE EXCEPTION 'platform: domain control must be proved before attachment' USING ERRCODE = '23514';
  END IF;
  IF v_domain.attached_at IS NOT NULL THEN
    RAISE EXCEPTION 'platform: domain attachment is already recorded' USING ERRCODE = '55000';
  END IF;

  v_attached_at := GREATEST(pg_catalog.now(), v_domain.control_proved_at);
  UPDATE public.site_domains
     SET attached_at = v_attached_at,
         attached_by = v_operator
   WHERE tenant_id = p_tenant_id
     AND host = v_host
  RETURNING * INTO STRICT v_domain;

  INSERT INTO public.site_domain_proof_evidence (
    tenant_id, host, generation, proof_step, observed_at, observed_by, evidence
  )
  VALUES (
    p_tenant_id,
    v_domain.host,
    v_domain.generation,
    'attachment',
    v_attached_at,
    v_operator,
    pg_catalog.jsonb_build_object('mode', 'manual', 'reason', v_reason)
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    v_operator,
    'site_domain_attached',
    'site_domain',
    v_domain.host,
    pg_catalog.jsonb_build_object(
      'operator_id', v_operator,
      'reason', v_reason,
      'generation', v_domain.generation,
      'mode', 'manual'
    )
  );

  RETURN pg_catalog.to_jsonb(v_domain);
END;
$$;

CREATE FUNCTION platform.designate_first_home(
  p_tenant_id uuid,
  p_host text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text;
  v_host text;
  v_tenant_status text;
  v_onboarding_enabled boolean;
  v_home public.donor_portal_hosts;
  v_home_found boolean;
  v_domain public.site_domains;
  v_domain_found boolean;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id is required' USING ERRCODE = '22004';
  END IF;
  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'platform: a non-blank reason is required' USING ERRCODE = '22023';
  END IF;
  v_host := private.validate_domain_host(p_host);

  -- Lock order: tenants -> domain_onboarding_enabled_tenants -> platform_operators -> donor_portal_hosts -> site_domains.
  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(p_tenant_id);

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  SELECT *
    INTO v_home
    FROM public.donor_portal_hosts AS h
   WHERE h.tenant_id = p_tenant_id
     FOR UPDATE;
  v_home_found := FOUND;

  SELECT *
    INTO v_domain
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.host = v_host
     FOR SHARE;
  v_domain_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'platform: organization is not active' USING ERRCODE = '42501';
  END IF;
  IF v_onboarding_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: domain onboarding is not enabled for this organization' USING ERRCODE = '42501';
  END IF;
  IF v_home_found IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: organization has no home record' USING ERRCODE = 'P0002';
  END IF;
  IF v_home.primary_domain IS NOT NULL THEN
    RAISE EXCEPTION 'platform: home is already designated' USING ERRCODE = '55000';
  END IF;
  IF v_domain_found IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: claimed domain not found for organization' USING ERRCODE = 'P0002';
  END IF;
  IF v_domain.state NOT IN ('ready', 'active')
     OR NOT (v_domain.surfaces @> ARRAY['donor_account', 'staff', 'missionary']::text[]) THEN
    RAISE EXCEPTION 'platform: first home must be ready and serve donor_account, staff and missionary'
      USING ERRCODE = '23514';
  END IF;

  UPDATE public.donor_portal_hosts
     SET primary_domain = v_domain.host
   WHERE id = v_home.id
  RETURNING * INTO STRICT v_home;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    v_operator,
    'first_home_designated',
    'donor_portal_host',
    v_home.id::text,
    pg_catalog.jsonb_build_object(
      'operator_id', v_operator,
      'reason', v_reason,
      'from', pg_catalog.jsonb_build_object('primary_domain', NULL),
      'to', pg_catalog.jsonb_build_object('primary_domain', v_home.primary_domain)
    )
  );

  RETURN pg_catalog.to_jsonb(v_home);
END;
$$;

CREATE FUNCTION platform.read_operator_domain_onboarding(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_tenant_status text;
  v_onboarding_enabled boolean;
  v_home_primary text;
  v_sites jsonb;
  v_domains jsonb;
  v_attempts jsonb;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id is required' USING ERRCODE = '22004';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;

  v_onboarding_enabled := private.is_domain_onboarding_enabled(p_tenant_id);

  PERFORM 1
     FROM authz.platform_operators AS o
    WHERE o.user_id = v_operator
      FOR SHARE;
  PERFORM platform.require_operator();

  IF v_tenant_status IS NULL THEN
    RAISE EXCEPTION 'platform: organization not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT h.primary_domain
    INTO v_home_primary
    FROM public.donor_portal_hosts AS h
   WHERE h.tenant_id = p_tenant_id;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', s.id,
               'name', s.name,
               'is_default', s.is_default,
               'status', s.status,
               'primary_domain', s.primary_domain
             )
             ORDER BY s.is_default DESC, s.name, s.id
           ),
           '[]'::jsonb
         )
    INTO v_sites
    FROM public.sites AS s
   WHERE s.tenant_id = p_tenant_id;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'host', d.host,
               'generation', d.generation,
               'site_id', d.site_id,
               'surfaces', d.surfaces,
               'expected_project', d.expected_project,
               'state', d.state,
               'is_home', (v_home_primary IS NOT NULL AND d.host = v_home_primary),
               'control_proved_at', d.control_proved_at,
               'attached_at', d.attached_at,
               'attached_by', d.attached_by,
               'routing_proved_at', d.routing_proved_at,
               'https_proved_at', d.https_proved_at,
               'sign_in_ready_at', d.sign_in_ready_at,
               'activation_proved_at', d.activation_proved_at,
               'claim_attempt_id', d.claim_attempt_id
             )
             ORDER BY (v_home_primary IS NOT NULL AND d.host = v_home_primary) DESC, d.host
           ),
           '[]'::jsonb
         )
    INTO v_domains
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', a.id,
               'environment', a.environment,
               'host', a.host,
               'site_id', a.site_id,
               'surfaces', a.surfaces,
               'expected_project', a.expected_project,
               'challenge_record_name', a.challenge_record_name,
               'challenge_token', CASE
                 WHEN a.started_by_kind = 'operator'
                      AND v_home_primary IS NULL
                      AND a.attempt_status = 'pending'
                      AND a.expires_at > pg_catalog.now()
                 THEN a.challenge_token
                 ELSE NULL
               END,
               'attempt_status', CASE
                 WHEN a.attempt_status = 'pending' AND a.expires_at <= pg_catalog.now() THEN 'expired'
                 ELSE a.attempt_status
               END,
               'last_checked_at', a.last_checked_at,
               'expires_at', a.expires_at,
               'created_at', a.created_at
             )
             ORDER BY a.created_at DESC
           ),
           '[]'::jsonb
         )
    INTO v_attempts
    FROM public.site_domain_verification_attempts AS a
   WHERE a.tenant_id = p_tenant_id
     AND (
       a.attempt_status = 'pending'
       OR (
         a.attempt_status = 'expired'
         AND NOT EXISTS (
           SELECT 1
             FROM public.site_domain_verification_attempts AS live
            WHERE live.tenant_id = a.tenant_id
              AND live.environment = a.environment
              AND live.host = a.host
              AND live.attempt_status = 'pending'
              AND live.expires_at > pg_catalog.now()
         )
         AND NOT EXISTS (
           SELECT 1
             FROM public.site_domains AS d
            WHERE d.tenant_id = a.tenant_id
              AND d.host = a.host
         )
       )
     );

  RETURN pg_catalog.jsonb_build_object(
    'onboarding_enabled', v_onboarding_enabled,
    'tenant_status', v_tenant_status,
    'home_primary_domain', v_home_primary,
    'sites', v_sites,
    'domains', v_domains,
    'attempts', v_attempts
  );
END;
$$;

ALTER FUNCTION platform.start_first_domain_verification(uuid, text, uuid, text[], text, text) OWNER TO postgres;
ALTER FUNCTION platform.touch_operator_domain_verification_check(uuid, uuid) OWNER TO postgres;
ALTER FUNCTION platform.record_domain_attachment(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION platform.designate_first_home(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION platform.read_operator_domain_onboarding(uuid) OWNER TO postgres;

REVOKE ALL ON FUNCTION platform.start_first_domain_verification(uuid, text, uuid, text[], text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION platform.touch_operator_domain_verification_check(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION platform.record_domain_attachment(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION platform.designate_first_home(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION platform.read_operator_domain_onboarding(uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION platform.start_first_domain_verification(uuid, text, uuid, text[], text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION platform.touch_operator_domain_verification_check(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION platform.record_domain_attachment(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION platform.designate_first_home(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION platform.read_operator_domain_onboarding(uuid) TO authenticated;

-- =============================================================================
-- Public SECURITY INVOKER wrappers
-- =============================================================================

CREATE FUNCTION public.start_domain_verification(
  p_tenant_id uuid,
  p_host text,
  p_site_id uuid,
  p_surfaces text[],
  p_environment text
)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$ SELECT tenant_guard.start_domain_verification(p_tenant_id, p_host, p_site_id, p_surfaces, p_environment); $$;

CREATE FUNCTION public.cancel_domain_verification(p_tenant_id uuid, p_attempt_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$ SELECT tenant_guard.cancel_domain_verification(p_tenant_id, p_attempt_id); $$;

CREATE FUNCTION public.touch_domain_verification_check(p_tenant_id uuid, p_attempt_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$ SELECT tenant_guard.touch_domain_verification_check(p_tenant_id, p_attempt_id); $$;

CREATE FUNCTION public.read_tenant_domain_onboarding(p_tenant_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$ SELECT tenant_guard.read_tenant_domain_onboarding(p_tenant_id); $$;

CREATE FUNCTION public.activate_domain(
  p_tenant_id uuid,
  p_host text
)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$ SELECT tenant_guard.activate_domain(p_tenant_id, p_host); $$;

CREATE FUNCTION public.start_first_domain_verification(
  p_tenant_id uuid,
  p_host text,
  p_site_id uuid,
  p_surfaces text[],
  p_environment text,
  p_reason text
)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$ SELECT platform.start_first_domain_verification(p_tenant_id, p_host, p_site_id, p_surfaces, p_environment, p_reason); $$;

CREATE FUNCTION public.touch_operator_domain_verification_check(p_tenant_id uuid, p_attempt_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$ SELECT platform.touch_operator_domain_verification_check(p_tenant_id, p_attempt_id); $$;

CREATE FUNCTION public.record_domain_attachment(p_tenant_id uuid, p_host text, p_reason text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$ SELECT platform.record_domain_attachment(p_tenant_id, p_host, p_reason); $$;

CREATE FUNCTION public.designate_first_home(p_tenant_id uuid, p_host text, p_reason text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$ SELECT platform.designate_first_home(p_tenant_id, p_host, p_reason); $$;

CREATE FUNCTION public.read_operator_domain_onboarding(p_tenant_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$ SELECT platform.read_operator_domain_onboarding(p_tenant_id); $$;

CREATE FUNCTION public.claim_verified_domain(
  p_attempt_id uuid,
  p_observed_at timestamptz,
  p_evidence jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT a.tenant_id INTO v_tenant FROM public.site_domain_verification_attempts AS a WHERE a.id = p_attempt_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('claimed', false, 'code', 'UNKNOWN_ATTEMPT');
  END IF;
  RETURN tenant_guard.claim_verified_domain(v_tenant, p_attempt_id, p_observed_at, p_evidence);
END;
$$;

CREATE FUNCTION public.record_domain_check(
  p_generation bigint,
  p_observed_at timestamptz,
  p_observed_by_kind text,
  p_observed_by uuid,
  p_observed_assignment_id uuid,
  p_observations jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT d.tenant_id INTO v_tenant FROM public.site_domains AS d WHERE d.generation = p_generation;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('recorded', false, 'code', 'UNKNOWN_GENERATION');
  END IF;
  RETURN tenant_guard.record_domain_check(
    v_tenant, p_generation, p_observed_at,
    p_observed_by_kind, p_observed_by, p_observed_assignment_id, p_observations
  );
END;
$$;

ALTER FUNCTION public.start_domain_verification(uuid, text, uuid, text[], text) OWNER TO postgres;
ALTER FUNCTION public.cancel_domain_verification(uuid, uuid) OWNER TO postgres;
ALTER FUNCTION public.touch_domain_verification_check(uuid, uuid) OWNER TO postgres;
ALTER FUNCTION public.read_tenant_domain_onboarding(uuid) OWNER TO postgres;
ALTER FUNCTION public.activate_domain(uuid, text) OWNER TO postgres;
ALTER FUNCTION public.start_first_domain_verification(uuid, text, uuid, text[], text, text) OWNER TO postgres;
ALTER FUNCTION public.touch_operator_domain_verification_check(uuid, uuid) OWNER TO postgres;
ALTER FUNCTION public.record_domain_attachment(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION public.designate_first_home(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION public.read_operator_domain_onboarding(uuid) OWNER TO postgres;
ALTER FUNCTION public.claim_verified_domain(uuid, timestamptz, jsonb) OWNER TO postgres;
ALTER FUNCTION public.record_domain_check(bigint, timestamptz, text, uuid, uuid, jsonb) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.start_domain_verification(uuid, text, uuid, text[], text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.cancel_domain_verification(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.touch_domain_verification_check(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.read_tenant_domain_onboarding(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.activate_domain(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.start_first_domain_verification(uuid, text, uuid, text[], text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.touch_operator_domain_verification_check(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_domain_attachment(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.designate_first_home(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.read_operator_domain_onboarding(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.claim_verified_domain(uuid, timestamptz, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_domain_check(bigint, timestamptz, text, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.start_domain_verification(uuid, text, uuid, text[], text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_domain_verification(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.touch_domain_verification_check(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_tenant_domain_onboarding(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.activate_domain(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_first_domain_verification(uuid, text, uuid, text[], text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.touch_operator_domain_verification_check(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_domain_attachment(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.designate_first_home(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_operator_domain_onboarding(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_verified_domain(uuid, timestamptz, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_domain_check(bigint, timestamptz, text, uuid, uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
