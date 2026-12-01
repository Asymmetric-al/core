-- AL-2676, N5 pull request 1 (with WP3a-1b-2; OpenSpec adopt-tenant-owned-domains
-- task 7.1; ADR-0196; ADR-0193): domain onboarding verification attempts,
-- additive proof evidence, owner-managed reserved hosts, owner-managed
-- per-tenant onboarding opt-in, and the claim_attempt_id link on public.site_domains.
--   public.site_domain_verification_attempts   tenant-private 7-day TXT challenges
--                                              (zero global lock before proof);
--   public.site_domain_proof_evidence          append-only ordered evidence rows
--                                              bound to (tenant_id, host, generation);
--   private.reserved_domain_hosts              owner-written operations/reserved hosts;
--   private.domain_onboarding_enabled_tenants  owner-written per-organization onboarding
--                                              gate (closed for every tenant by default);
--   public.site_domains.claim_attempt_id       nullable link to the winning attempt
--                                              (seed .localhost fixtures stay NULL).
-- Only postgres owns and writes site_domains and its identity sequence; existing
-- SELECT grants stay unchanged and no write grant is added to any API or guard role.
--
-- Locks (complete list, all held to COMMIT, never waiting while holding any):
--   - public.tenants (SHARE ROW EXCLUSIVE: FKs from site_domain_verification_attempts,
--     site_domain_proof_evidence, and private.domain_onboarding_enabled_tenants)
--   - auth.users (SHARE ROW EXCLUSIVE: FKs from site_domain_verification_attempts
--     and site_domain_proof_evidence)
--   - public.sites (SHARE ROW EXCLUSIVE: FK from site_domain_verification_attempts)
--   - public.field_policies (EXCLUSIVE: blocks concurrent writers/row locks while
--     inserting baseline field-policy rows; allows live ACCESS SHARE reads)
--   - public.site_domains (ACCESS EXCLUSIVE: adds nullable claim_attempt_id,
--     UNIQUE (tenant_id, host, generation), FK to attempts, and partial unique
--     index; acquired last in the NOWAIT step so host reads never queue behind a
--     migration waiting on another lock)
-- All locks are taken together NOWAIT inside one subtransaction. When any lock is
-- held elsewhere, all locks are released immediately, the migration sleeps 0.10 to
-- 0.25 seconds, and retries up to 40 times before stopping with 55P03
-- n5_1_domain_onboarding_tables_busy, holding nothing and changing nothing. The
-- release job prints that error under its Supabase migrations step and stops
-- before Payload migrations, gates, heads, or deployment; a fresh dispatch runs
-- the file again. SET LOCAL lock_timeout = '5s' bounds anything else.
--
-- Recovery: nothing here is written to run twice; a second run stops on the
-- first CREATE TABLE (42P07) and rolls back cleanly. This file has committed
-- when this read-only check is true:
--   SELECT to_regclass('public.site_domain_verification_attempts') IS NOT NULL
--      AND to_regclass('public.site_domain_proof_evidence') IS NOT NULL
--      AND to_regclass('private.reserved_domain_hosts') IS NOT NULL
--      AND to_regclass('private.domain_onboarding_enabled_tenants') IS NOT NULL
--      AND EXISTS (
--        SELECT 1 FROM information_schema.columns
--         WHERE table_schema = 'public' AND table_name = 'site_domains'
--           AND column_name = 'claim_attempt_id'
--      );
--
-- Down (operator last resort, covering both 20261201040000 and 20261201040100 in
-- one transaction, only after the prior app build is restored, only while
-- 20261201040100 or 20261201040000 is the newest applied migration, and only when
-- no release and no preview rebuild is running; run by command line, never pasted):
--   psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261201040000_n5_1_domain_onboarding.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.tenants IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE auth.users IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.sites IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.field_policies IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.site_domains IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'n5_1_domain_onboarding_tables_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table this migration needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Start the release again: the migration runs again from the start.';
      END IF;
      RAISE NOTICE 'n5_1_domain_onboarding_tables_lock_retry %', v_try;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

CREATE TABLE public.site_domain_verification_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  host text COLLATE "C" NOT NULL CHECK (
    octet_length(host) <= 240 AND
    host ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
  ),
  site_id uuid,
  surfaces text[] NOT NULL CHECK (
    array_ndims(surfaces) = 1 AND
    cardinality(surfaces) >= 1 AND
    surfaces <@ ARRAY['website','donor_account','staff','missionary']::text[] AND
    cardinality(array_positions(surfaces,'website')) <= 1 AND
    cardinality(array_positions(surfaces,'donor_account')) <= 1 AND
    cardinality(array_positions(surfaces,'staff')) <= 1 AND
    cardinality(array_positions(surfaces,'missionary')) <= 1
  ),
  expected_project text NOT NULL DEFAULT 'donor' CHECK (expected_project IN ('donor','admin','missionary')),
  challenge_record_name text COLLATE "C" NOT NULL CHECK (challenge_record_name = '_asym-verify.' || host),
  challenge_token text CHECK (challenge_token IS NULL OR challenge_token ~ '^asym-verify=[0-9a-f]{64}$'),
  challenge_sha256 bytea NOT NULL CHECK (octet_length(challenge_sha256) = 32),
  attempt_status text NOT NULL DEFAULT 'pending' CHECK (attempt_status IN ('pending', 'claimed', 'cancelled', 'superseded', 'expired')),
  started_by_kind text NOT NULL CHECK (started_by_kind IN ('human', 'operator')),
  started_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  started_assignment_id uuid,
  last_checked_by_kind text CHECK (last_checked_by_kind IS NULL OR last_checked_by_kind IN ('human', 'operator')),
  last_checked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  last_checked_assignment_id uuid,
  last_checked_at timestamptz,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT site_domain_attempts_website_site CHECK ((site_id IS NOT NULL) = ('website' = ANY (surfaces))),
  CONSTRAINT site_domain_attempts_pending_token CHECK (attempt_status <> 'pending' OR challenge_token IS NOT NULL),
  CONSTRAINT site_domain_attempts_claimed_time CHECK ((attempt_status = 'claimed') = (consumed_at IS NOT NULL)),
  CONSTRAINT site_domain_attempts_cancelled_time CHECK ((attempt_status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT site_domain_attempts_expiry_after_create CHECK (expires_at > created_at),
  CONSTRAINT site_domain_attempts_starter_assignment CHECK ((started_by_kind = 'human') = (started_assignment_id IS NOT NULL)),
  CONSTRAINT site_domain_attempts_checker_assignment CHECK (
    (last_checked_by_kind IS NULL AND last_checked_assignment_id IS NULL)
    OR (last_checked_by_kind = 'human' AND last_checked_assignment_id IS NOT NULL)
    OR (last_checked_by_kind = 'operator' AND last_checked_assignment_id IS NULL)
  ),
  UNIQUE (tenant_id, id),
  UNIQUE (challenge_sha256),
  FOREIGN KEY (tenant_id, site_id) REFERENCES public.sites(tenant_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX site_domain_attempts_one_pending_per_tenant_host
  ON public.site_domain_verification_attempts (tenant_id, environment, host)
  WHERE attempt_status = 'pending';

CREATE INDEX site_domain_attempts_tenant_created_idx
  ON public.site_domain_verification_attempts (tenant_id, created_at DESC);

ALTER TABLE public.site_domains
  ADD CONSTRAINT site_domains_tenant_host_generation_key UNIQUE (tenant_id, host, generation),
  ADD COLUMN claim_attempt_id uuid;

ALTER TABLE public.site_domains
  ADD CONSTRAINT site_domains_claim_attempt_fk
  FOREIGN KEY (tenant_id, claim_attempt_id)
  REFERENCES public.site_domain_verification_attempts (tenant_id, id)
  ON DELETE RESTRICT;

CREATE UNIQUE INDEX site_domains_claim_attempt_unique
  ON public.site_domains (claim_attempt_id)
  WHERE claim_attempt_id IS NOT NULL;

CREATE TABLE public.site_domain_proof_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  host text COLLATE "C" NOT NULL,
  generation bigint NOT NULL,
  proof_step text NOT NULL CHECK (proof_step IN ('control', 'attachment', 'routing', 'https', 'sign_in_ready', 'activation')),
  passed boolean NOT NULL DEFAULT true,
  observed_at timestamptz NOT NULL,
  observed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(evidence) = 'object'),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  FOREIGN KEY (tenant_id, host, generation)
    REFERENCES public.site_domains (tenant_id, host, generation)
    ON DELETE RESTRICT
);

CREATE INDEX site_domain_proof_evidence_tenant_host_gen_idx
  ON public.site_domain_proof_evidence (tenant_id, host, generation, observed_at DESC);

CREATE TABLE private.reserved_domain_hosts (
  host text COLLATE "C" PRIMARY KEY CHECK (
    octet_length(host) <= 253 AND
    host ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$'
  ),
  reason text NOT NULL CHECK (pg_catalog.btrim(reason) <> ''),
  block_descendants boolean NOT NULL DEFAULT true,
  seeded boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE private.reserved_domain_hosts OWNER TO postgres;
ALTER TABLE private.reserved_domain_hosts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reserved_domain_hosts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.reserved_domain_hosts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

INSERT INTO private.reserved_domain_hosts (host, reason, block_descendants, seeded) VALUES
  ('asymmetric.al', 'Platform owned domain and operations host suffix', true, true),
  ('asymmetrical.org', 'Platform owned domain suffix', true, true),
  ('vercel.app', 'Hosting provider default domain suffix', true, true),
  ('supabase.co', 'Database provider domain suffix', true, true),
  ('localhost', 'Loopback reserved TLD (RFC 6761)', true, true),
  ('example', 'Documentation reserved TLD (RFC 6761)', true, true),
  ('invalid', 'Always-invalid reserved TLD (RFC 6761)', true, true),
  ('test', 'Testing reserved TLD (RFC 6761)', true, true),
  ('local', 'Multicast DNS reserved TLD (RFC 6762)', true, true),
  ('internal', 'Private-use reserved TLD (ICANN)', true, true),
  ('arpa', 'Infrastructure reserved TLD (RFC 3172)', true, true),
  ('co.uk', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.uk', 'Multi-label public suffix (ADR 0196)', false, true),
  ('ac.uk', 'Multi-label public suffix (ADR 0196)', false, true),
  ('gov.uk', 'Multi-label public suffix (ADR 0196)', false, true),
  ('net.uk', 'Multi-label public suffix (ADR 0196)', false, true),
  ('me.uk', 'Multi-label public suffix (ADR 0196)', false, true),
  ('com.au', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.au', 'Multi-label public suffix (ADR 0196)', false, true),
  ('net.au', 'Multi-label public suffix (ADR 0196)', false, true),
  ('edu.au', 'Multi-label public suffix (ADR 0196)', false, true),
  ('gov.au', 'Multi-label public suffix (ADR 0196)', false, true),
  ('co.nz', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.nz', 'Multi-label public suffix (ADR 0196)', false, true),
  ('net.nz', 'Multi-label public suffix (ADR 0196)', false, true),
  ('com.br', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.br', 'Multi-label public suffix (ADR 0196)', false, true),
  ('net.br', 'Multi-label public suffix (ADR 0196)', false, true),
  ('co.jp', 'Multi-label public suffix (ADR 0196)', false, true),
  ('or.jp', 'Multi-label public suffix (ADR 0196)', false, true),
  ('ne.jp', 'Multi-label public suffix (ADR 0196)', false, true),
  ('co.za', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.za', 'Multi-label public suffix (ADR 0196)', false, true),
  ('co.in', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.in', 'Multi-label public suffix (ADR 0196)', false, true),
  ('net.in', 'Multi-label public suffix (ADR 0196)', false, true),
  ('com.sg', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.sg', 'Multi-label public suffix (ADR 0196)', false, true),
  ('com.mx', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.mx', 'Multi-label public suffix (ADR 0196)', false, true),
  ('co.ke', 'Multi-label public suffix (ADR 0196)', false, true),
  ('or.ke', 'Multi-label public suffix (ADR 0196)', false, true),
  ('co.th', 'Multi-label public suffix (ADR 0196)', false, true),
  ('or.th', 'Multi-label public suffix (ADR 0196)', false, true),
  ('com.my', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.my', 'Multi-label public suffix (ADR 0196)', false, true),
  ('com.tr', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.tr', 'Multi-label public suffix (ADR 0196)', false, true),
  ('com.hk', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.hk', 'Multi-label public suffix (ADR 0196)', false, true),
  ('com.tw', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.tw', 'Multi-label public suffix (ADR 0196)', false, true),
  ('co.id', 'Multi-label public suffix (ADR 0196)', false, true),
  ('or.id', 'Multi-label public suffix (ADR 0196)', false, true),
  ('com.ph', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.ph', 'Multi-label public suffix (ADR 0196)', false, true),
  ('co.kr', 'Multi-label public suffix (ADR 0196)', false, true),
  ('or.kr', 'Multi-label public suffix (ADR 0196)', false, true),
  ('com.ng', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.ng', 'Multi-label public suffix (ADR 0196)', false, true),
  ('com.cn', 'Multi-label public suffix (ADR 0196)', false, true),
  ('org.cn', 'Multi-label public suffix (ADR 0196)', false, true),
  ('github.io', 'Multi-label public suffix (ADR 0196)', false, true),
  ('pages.dev', 'Multi-label public suffix (ADR 0196)', false, true),
  ('netlify.app', 'Multi-label public suffix (ADR 0196)', false, true),
  ('herokuapp.com', 'Multi-label public suffix (ADR 0196)', false, true),
  ('appspot.com', 'Multi-label public suffix (ADR 0196)', false, true),
  ('cloudfront.net', 'Multi-label public suffix (ADR 0196)', false, true),
  ('azurewebsites.net', 'Multi-label public suffix (ADR 0196)', false, true),
  ('workers.dev', 'Multi-label public suffix (ADR 0196)', false, true),
  ('web.app', 'Multi-label public suffix (ADR 0196)', false, true),
  ('firebaseapp.com', 'Multi-label public suffix (ADR 0196)', false, true),
  ('fly.dev', 'Multi-label public suffix (ADR 0196)', false, true),
  ('onrender.com', 'Multi-label public suffix (ADR 0196)', false, true);

CREATE TABLE private.domain_onboarding_enabled_tenants (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (pg_catalog.btrim(reason) <> ''),
  enabled_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE private.domain_onboarding_enabled_tenants OWNER TO postgres;
ALTER TABLE private.domain_onboarding_enabled_tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.domain_onboarding_enabled_tenants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.domain_onboarding_enabled_tenants
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

ALTER TABLE public.site_domain_verification_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_domain_verification_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.site_domain_proof_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_domain_proof_evidence FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.site_domain_verification_attempts, public.site_domain_proof_evidence
  FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.site_domain_verification_attempts, public.site_domain_proof_evidence TO tenant_guard;
GRANT SELECT (id, tenant_id) ON public.site_domain_verification_attempts TO service_role;
GRANT INSERT (
  tenant_id, environment, host, site_id, surfaces, expected_project,
  challenge_record_name, challenge_token, challenge_sha256, attempt_status,
  started_by_kind, started_by, started_assignment_id,
  last_checked_by_kind, last_checked_by, last_checked_assignment_id, last_checked_at,
  expires_at
) ON public.site_domain_verification_attempts TO tenant_guard;
GRANT UPDATE (
  attempt_status, challenge_token,
  last_checked_by_kind, last_checked_by, last_checked_assignment_id, last_checked_at,
  consumed_at, cancelled_at, updated_at
) ON public.site_domain_verification_attempts TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON public.site_domain_verification_attempts
  FOR ALL TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

CREATE POLICY tenant_guard_isolation ON public.site_domain_proof_evidence
  FOR ALL TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

INSERT INTO public.field_policies (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT fields.record_type, key, surface,
       surface = 'mission_control',
       false, false, fields.category::public.field_sensitivity_category
FROM (VALUES
  ('site_domains', 'internal', ARRAY['claim_attempt_id']),
  ('site_domain_verification_attempts', 'internal', ARRAY[
    'id', 'tenant_id', 'environment', 'host', 'expected_project', 'attempt_status',
    'started_by_kind', 'started_by', 'started_assignment_id',
    'last_checked_by_kind', 'last_checked_by', 'last_checked_assignment_id', 'last_checked_at',
    'expires_at', 'created_at', 'updated_at'
  ]),
  ('site_domain_verification_attempts', 'public', ARRAY['site_id', 'surfaces']),
  ('site_domain_verification_attempts', 'security', ARRAY[
    'challenge_record_name', 'challenge_token', 'challenge_sha256', 'consumed_at', 'cancelled_at'
  ]),
  ('site_domain_proof_evidence', 'internal', ARRAY['id', 'tenant_id', 'host', 'proof_step', 'passed', 'created_at']),
  ('site_domain_proof_evidence', 'public', ARRAY['generation']),
  ('site_domain_proof_evidence', 'security', ARRAY['observed_at', 'observed_by', 'evidence'])
) AS fields(record_type, category, keys)
CROSS JOIN LATERAL unnest(fields.keys) AS key
CROSS JOIN unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surface;

NOTIFY pgrst, 'reload schema';
COMMIT;
