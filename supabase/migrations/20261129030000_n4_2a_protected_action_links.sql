-- AL-2671 (N4, pull request 2a; brief stage5/n4.md PR 2 invariants 1 to 4, 6,
-- 9 and 11; issue 2877 item 9): protected-action link records on the
-- organization's verified name, the login's link epoch, and Core's limits on
-- link issuance.
--
-- public.protected_action_links holds one row per link. A link is bound to
-- its organization, the verified name it was issued on (host and the name's
-- generation, read from the stored site_domains row, never from the request),
-- the surface, the kind, the recipient login and address, and the login's
-- epoch at issuance. It stores a random selector, a versioned digest of the
-- verifier (the verifier itself lives only in the link's fragment), and the
-- provider credential sealed under a key only the verifier opens. After the
-- verifier is redeemed the credential is sealed again under the landing
-- session's random id, whose digest alone is stored; the cookie holds the id.
-- So the table and every server secret together open no credential. A newer
-- link of a kind for a recipient replaces the older; a change of the login's
-- epoch ends every link and landing issued before it; the name's generation
-- moving ends every link issued on the older one.
--
-- private.login_link_epochs counts each login's epoch. A recovery landing
-- advances it when its password is saved, and so do Core's password changes;
-- public.login_recovery_unused answers whether a recovery session that began
-- at a moment has been used by any save since (issue 2877 item 9).
--
-- private.link_issuance_windows limits issuance: 3 links per account and 10
-- per client address in a fifteen-minute window, keys stored as digests.
--
-- The tenant_guard commands enter the link's organization; their public
-- wrappers, executable by service_role alone, take no organization: issuance
-- reads it from the verified name's stored row by its generation (service_role
-- reads two columns of public.site_domains, generation and tenant_id; the
-- command checks the name is ready or active and serves the surface), every
-- later call from the link's own row by its selector or landing digest.
--
-- Locks: none on an existing object. lock_timeout stops a run rather than
-- queue it.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at its first CREATE (private.login_link_epochs, 42P07), rolling back.
-- This file has committed when this read-only check is true: SELECT
-- to_regprocedure('public.take_link_issuance(text,text)') IS NOT NULL. Then
-- follow docs/ops/release-job.md, "If the migration committed but its ledger
-- row is missing", with this check and this file's version, 20261129030000.
--
-- Down (only after the build that calls them is rolled back; in one
-- transaction): DELETE FROM public.field_policies WHERE record_type =
-- 'protected_action_links'; DROP FUNCTION public.take_link_issuance(text,
-- text), public.login_recovery_unused(uuid, timestamptz),
-- public.advance_login_link_epoch(uuid),
-- public.consume_protected_landing(bytea, bigint, text, uuid),
-- tenant_guard.consume_protected_landing(uuid, bytea, bigint, text, uuid),
-- public.open_protected_landing(bytea, bigint, text),
-- tenant_guard.open_protected_landing(uuid, bytea, bigint, text),
-- public.read_protected_landing(bytea, bigint),
-- tenant_guard.read_protected_landing(uuid, bytea, bigint),
-- public.seal_protected_landing(bytea, bigint, bytea),
-- tenant_guard.seal_protected_landing(uuid, bytea, bigint, bytea),
-- public.redeem_protected_link(text, bytea, bigint, bytea),
-- tenant_guard.redeem_protected_link(uuid, text, bytea, bigint, bytea),
-- public.issue_protected_link(bigint, text, text, uuid, text, text, bytea,
-- bytea, integer), tenant_guard.issue_protected_link(uuid, bigint, text, text,
-- uuid, text, text, bytea, bytea, integer),
-- private.advance_login_link_epoch(uuid), private.login_link_epoch(uuid);
-- REVOKE SELECT (generation, tenant_id) ON public.site_domains FROM
-- service_role;
-- DROP TABLE public.protected_action_links, private.link_issuance_windows,
-- private.login_link_epochs; then NOTIFY pgrst, 'reload schema'. Links the
-- dropped build issued die with it.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.login_link_epochs (
  user_id UUID NOT NULL
    CONSTRAINT login_link_epochs_pkey PRIMARY KEY
    REFERENCES auth.users (id) ON DELETE CASCADE,
  epoch BIGINT NOT NULL
    CONSTRAINT login_link_epochs_epoch_check CHECK (epoch >= 0),
  advanced_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE private.login_link_epochs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.login_link_epochs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.login_link_epochs FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE private.link_issuance_windows (
  kind TEXT NOT NULL
    CONSTRAINT link_issuance_windows_kind_check CHECK (kind IN ('account', 'address')),
  key_digest TEXT NOT NULL
    CONSTRAINT link_issuance_windows_digest_check CHECK (key_digest ~ '^[0-9a-f]{64}$'),
  window_start TIMESTAMPTZ NOT NULL,
  hits INTEGER NOT NULL
    CONSTRAINT link_issuance_windows_hits_check CHECK (hits >= 0),
  CONSTRAINT link_issuance_windows_pkey PRIMARY KEY (kind, key_digest, window_start)
);

CREATE INDEX link_issuance_windows_window_idx ON private.link_issuance_windows (window_start);

ALTER TABLE private.link_issuance_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.link_issuance_windows FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.link_issuance_windows FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.protected_action_links (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  kind TEXT NOT NULL,
  surface TEXT NOT NULL,
  host TEXT COLLATE "C" NOT NULL,
  name_generation BIGINT NOT NULL,
  recipient_user_id UUID REFERENCES auth.users (id) ON DELETE CASCADE,
  recipient_email_normalized TEXT NOT NULL,
  recipient_epoch BIGINT NOT NULL,
  selector TEXT COLLATE "C" NOT NULL,
  verifier_digest_version SMALLINT NOT NULL,
  verifier_digest BYTEA NOT NULL,
  seal_version SMALLINT,
  sealed_credential BYTEA,
  landing_digest BYTEA,
  landing_expires_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL,
  redeemed_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ,
  landed_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT protected_action_links_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT protected_action_links_id_key UNIQUE (id),
  CONSTRAINT protected_action_links_kind_check CHECK (kind ~ '^[a-z][a-z_]{2,39}$'),
  CONSTRAINT protected_action_links_surface_check
    CHECK (surface IN ('donor_account', 'staff', 'missionary')),
  CONSTRAINT protected_action_links_selector_check CHECK (selector ~ '^[A-Za-z0-9_-]{43}$'),
  CONSTRAINT protected_action_links_digest_check
    CHECK (verifier_digest_version = 1 AND pg_catalog.octet_length(verifier_digest) = 32),
  CONSTRAINT protected_action_links_seal_check
    CHECK ((sealed_credential IS NULL) = (seal_version IS NULL) AND (seal_version IS NULL OR seal_version IN (1, 2))),
  CONSTRAINT protected_action_links_landing_check
    CHECK ((landing_digest IS NULL) = (landing_expires_at IS NULL)
           AND (landing_digest IS NULL OR pg_catalog.octet_length(landing_digest) = 32)),
  CONSTRAINT protected_action_links_status_check
    CHECK (status IN ('issued', 'redeemed', 'opened', 'landed', 'replaced')),
  CONSTRAINT protected_action_links_recipient_check
    CHECK (recipient_email_normalized <> '' AND pg_catalog.char_length(recipient_email_normalized) <= 320),
  CONSTRAINT protected_action_links_expiry_check
    CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '1 hour')
);

CREATE UNIQUE INDEX protected_action_links_selector_uidx
  ON public.protected_action_links (selector);
CREATE UNIQUE INDEX protected_action_links_landing_uidx
  ON public.protected_action_links (landing_digest) WHERE landing_digest IS NOT NULL;
CREATE UNIQUE INDEX protected_action_links_one_live_uidx
  ON public.protected_action_links (tenant_id, kind, recipient_email_normalized)
  WHERE status IN ('issued', 'redeemed', 'opened');

ALTER TABLE public.protected_action_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.protected_action_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.protected_action_links FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.protected_action_links TO tenant_guard;
GRANT SELECT (selector, landing_digest, tenant_id) ON public.protected_action_links TO service_role;
CREATE POLICY protected_action_links_guard ON public.protected_action_links
  FOR ALL TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

CREATE FUNCTION private.login_link_epoch(p_user_id UUID)
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((SELECT e.epoch FROM private.login_link_epochs AS e WHERE e.user_id = p_user_id), 0);
$$;

ALTER FUNCTION private.login_link_epoch(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.login_link_epoch(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.login_link_epoch(UUID) TO tenant_guard;

CREATE FUNCTION private.advance_login_link_epoch(p_user_id UUID)
RETURNS BIGINT
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  INSERT INTO private.login_link_epochs AS e (user_id, epoch, advanced_at)
  VALUES (p_user_id, 1, pg_catalog.clock_timestamp())
  ON CONFLICT (user_id) DO UPDATE
    SET epoch = e.epoch + 1, advanced_at = pg_catalog.clock_timestamp()
  RETURNING e.epoch;
$$;

ALTER FUNCTION private.advance_login_link_epoch(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.advance_login_link_epoch(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.advance_login_link_epoch(UUID) TO tenant_guard;

CREATE FUNCTION public.advance_login_link_epoch(p_user_id UUID)
RETURNS BIGINT
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.advance_login_link_epoch(p_user_id);
$$;

ALTER FUNCTION public.advance_login_link_epoch(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.advance_login_link_epoch(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.advance_login_link_epoch(UUID) TO service_role;

CREATE FUNCTION public.login_recovery_unused(p_user_id UUID, p_started_at TIMESTAMPTZ)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_user_id IS NOT NULL AND p_started_at IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM private.login_link_epochs AS e
     WHERE e.user_id = p_user_id AND e.advanced_at >= p_started_at
  );
$$;

ALTER FUNCTION public.login_recovery_unused(UUID, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.login_recovery_unused(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.login_recovery_unused(UUID, TIMESTAMPTZ) TO service_role;

CREATE FUNCTION public.take_link_issuance(p_account TEXT, p_address TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account TEXT;
  v_address TEXT;
  v_window TIMESTAMPTZ;
  v_account_digest TEXT;
  v_address_digest TEXT;
  v_account_hits INTEGER;
  v_address_hits INTEGER;
BEGIN
  v_account := pg_catalog.btrim(p_account);
  v_address := pg_catalog.btrim(p_address);
  IF (v_account <> '' AND pg_catalog.char_length(v_account) <= 320) IS NOT TRUE
     OR (v_address <> '' AND pg_catalog.char_length(v_address) <= 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'link_issuance_key_required'
      USING ERRCODE = '22023',
            DETAIL = 'The limit counts by the account address and the client address.';
  END IF;

  v_window := pg_catalog.date_bin(
    INTERVAL '15 minutes',
    pg_catalog.now(),
    TIMESTAMPTZ '2000-01-01 00:00:00+00'
  );
  v_account_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_account, 'UTF8')), 'hex');
  v_address_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_address, 'UTF8')), 'hex');

  DELETE FROM private.link_issuance_windows AS w
   WHERE (w.kind, w.key_digest, w.window_start) IN (
           SELECT o.kind, o.key_digest, o.window_start
             FROM private.link_issuance_windows AS o
            WHERE o.window_start < v_window
            LIMIT 200
              FOR UPDATE SKIP LOCKED
         );

  WITH reserved AS (
    INSERT INTO private.link_issuance_windows AS w (kind, key_digest, window_start, hits)
    VALUES
      ('account', v_account_digest, v_window, 1),
      ('address', v_address_digest, v_window, 1)
    ON CONFLICT (kind, key_digest, window_start) DO UPDATE
      SET hits = w.hits + 1
    RETURNING w.kind, w.hits
  )
  SELECT pg_catalog.max(r.hits) FILTER (WHERE r.kind = 'account'),
         pg_catalog.max(r.hits) FILTER (WHERE r.kind = 'address')
    INTO v_account_hits, v_address_hits
    FROM reserved AS r;

  RETURN v_account_hits <= 3 AND v_address_hits <= 10;
END;
$$;

ALTER FUNCTION public.take_link_issuance(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.take_link_issuance(TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.take_link_issuance(TEXT, TEXT) TO service_role;

GRANT SELECT (generation, tenant_id) ON public.site_domains TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.issue_protected_link(
  p_tenant_id UUID,
  p_name_generation BIGINT,
  p_surface TEXT,
  p_kind TEXT,
  p_recipient_user_id UUID,
  p_recipient_email TEXT,
  p_selector TEXT,
  p_verifier_digest BYTEA,
  p_sealed_credential BYTEA,
  p_lifetime_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_host TEXT;
  v_email TEXT;
  v_epoch BIGINT;
  v_expires TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT d.host INTO v_host
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.generation = p_name_generation
     AND d.state IN ('ready', 'active')
     AND p_surface = ANY (d.surfaces);
  v_email := public.normalize_email(p_recipient_email);
  IF v_host IS NULL
     OR v_email IS NULL
     OR p_recipient_user_id IS NULL
     OR p_sealed_credential IS NULL
     OR p_lifetime_seconds IS NULL
     OR p_lifetime_seconds NOT BETWEEN 60 AND 3600 THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;

  v_epoch := private.login_link_epoch(p_recipient_user_id);
  v_expires := pg_catalog.now() + pg_catalog.make_interval(secs => p_lifetime_seconds);

  UPDATE public.protected_action_links AS l
     SET status = 'replaced',
         ended_at = pg_catalog.now(),
         sealed_credential = NULL,
         seal_version = NULL
   WHERE l.tenant_id = p_tenant_id
     AND l.kind = p_kind
     AND l.recipient_email_normalized = v_email
     AND l.status IN ('issued', 'redeemed', 'opened');

  INSERT INTO public.protected_action_links (
    tenant_id, kind, surface, host, name_generation, recipient_user_id,
    recipient_email_normalized, recipient_epoch, selector,
    verifier_digest_version, verifier_digest, seal_version, sealed_credential,
    expires_at, status
  ) VALUES (
    p_tenant_id, p_kind, p_surface, v_host, p_name_generation, p_recipient_user_id,
    v_email, v_epoch, p_selector,
    1, p_verifier_digest, 1, p_sealed_credential,
    v_expires, 'issued'
  );

  RETURN pg_catalog.jsonb_build_object('issued', true, 'host', v_host, 'expires_at', v_expires);
END;
$$;

CREATE FUNCTION tenant_guard.redeem_protected_link(
  p_tenant_id UUID,
  p_selector TEXT,
  p_verifier_digest BYTEA,
  p_name_generation BIGINT,
  p_landing_digest BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_live BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  IF v_link.id IS NULL
     OR p_verifier_digest IS NULL
     OR pg_catalog.sha256(v_link.verifier_digest) <> pg_catalog.sha256(p_verifier_digest)
     OR v_link.name_generation IS DISTINCT FROM p_name_generation THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  v_live := EXISTS (
              SELECT 1 FROM public.site_domains AS d
               WHERE d.tenant_id = p_tenant_id
                 AND d.generation = v_link.name_generation
                 AND d.state IN ('ready', 'active'))
            AND private.login_link_epoch(v_link.recipient_user_id) = v_link.recipient_epoch;

  IF v_link.status IN ('redeemed', 'opened') THEN
    IF v_live
       AND v_link.landing_expires_at > pg_catalog.now()
       AND p_landing_digest IS NOT NULL
       AND v_link.landing_digest = p_landing_digest THEN
      RETURN pg_catalog.jsonb_build_object(
        'status', 'resumed',
        'kind', v_link.kind,
        'surface', v_link.surface,
        'landing_seconds', pg_catalog.floor(pg_catalog.date_part('epoch', v_link.landing_expires_at - pg_catalog.now()))::INTEGER
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object('status', 'replayed');
  END IF;
  IF v_link.status = 'landed' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'replayed');
  END IF;

  IF v_link.status <> 'issued'
     OR NOT v_live
     OR v_link.expires_at <= pg_catalog.now()
     OR p_landing_digest IS NULL
     OR pg_catalog.octet_length(p_landing_digest) <> 32 THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  UPDATE public.protected_action_links AS l
     SET status = 'redeemed',
         redeemed_at = pg_catalog.now(),
         sealed_credential = NULL,
         seal_version = NULL,
         landing_digest = p_landing_digest,
         landing_expires_at = LEAST(v_link.expires_at, pg_catalog.now() + INTERVAL '15 minutes')
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'redeemed',
    'kind', v_link.kind,
    'surface', v_link.surface,
    'sealed_credential', pg_catalog.encode(v_link.sealed_credential, 'base64'),
    'landing_seconds', pg_catalog.floor(pg_catalog.date_part('epoch',
      LEAST(v_link.expires_at, pg_catalog.now() + INTERVAL '15 minutes') - pg_catalog.now()))::INTEGER
  );
END;
$$;

CREATE FUNCTION tenant_guard.seal_protected_landing(
  p_tenant_id UUID,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_sealed_credential BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.landing_digest = p_landing_digest
   FOR UPDATE;
  IF v_link.id IS NULL
     OR v_link.status <> 'redeemed'
     OR v_link.sealed_credential IS NOT NULL
     OR p_sealed_credential IS NULL
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at <= pg_catalog.now() THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  UPDATE public.protected_action_links AS l
     SET seal_version = 2, sealed_credential = p_sealed_credential
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  RETURN pg_catalog.jsonb_build_object('status', 'sealed');
END;
$$;

CREATE FUNCTION tenant_guard.read_protected_landing(
  p_tenant_id UUID,
  p_landing_digest BYTEA,
  p_name_generation BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.landing_digest = p_landing_digest;
  IF v_link.id IS NULL
     OR v_link.status NOT IN ('redeemed', 'opened')
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at <= pg_catalog.now()
     OR NOT EXISTS (
          SELECT 1 FROM public.site_domains AS d
           WHERE d.tenant_id = p_tenant_id
             AND d.generation = v_link.name_generation
             AND d.state IN ('ready', 'active'))
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'status', 'live', 'state', v_link.status, 'kind', v_link.kind, 'surface', v_link.surface
  );
END;
$$;

CREATE FUNCTION tenant_guard.open_protected_landing(
  p_tenant_id UUID,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.landing_digest = p_landing_digest
   FOR UPDATE;
  IF v_link.id IS NULL
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.status NOT IN ('redeemed', 'opened')
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at <= pg_catalog.now()
     OR NOT EXISTS (
          SELECT 1 FROM public.site_domains AS d
           WHERE d.tenant_id = p_tenant_id
             AND d.generation = v_link.name_generation
             AND d.state IN ('ready', 'active'))
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  IF v_link.status = 'opened' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'open', 'recipient_user_id', v_link.recipient_user_id);
  END IF;
  IF v_link.seal_version IS DISTINCT FROM 2 THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  UPDATE public.protected_action_links AS l
     SET status = 'opened',
         opened_at = pg_catalog.now(),
         sealed_credential = NULL,
         seal_version = NULL
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  RETURN pg_catalog.jsonb_build_object(
    'status', 'opened',
    'recipient_user_id', v_link.recipient_user_id,
    'sealed_credential', pg_catalog.encode(v_link.sealed_credential, 'base64')
  );
END;
$$;

CREATE FUNCTION tenant_guard.consume_protected_landing(
  p_tenant_id UUID,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT,
  p_recipient_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.landing_digest = p_landing_digest
   FOR UPDATE;
  IF v_link.id IS NULL
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.status <> 'opened'
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at <= pg_catalog.now()
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  UPDATE public.protected_action_links AS l
     SET status = 'landed', landed_at = pg_catalog.now(), ended_at = pg_catalog.now()
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  PERFORM private.advance_login_link_epoch(v_link.recipient_user_id);
  RETURN pg_catalog.jsonb_build_object('status', 'landed');
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.issue_protected_link(UUID, BIGINT, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_protected_link(UUID, BIGINT, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.redeem_protected_link(UUID, TEXT, BYTEA, BIGINT, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.redeem_protected_link(UUID, TEXT, BYTEA, BIGINT, BYTEA) TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.seal_protected_landing(UUID, BYTEA, BIGINT, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.seal_protected_landing(UUID, BYTEA, BIGINT, BYTEA) TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.read_protected_landing(UUID, BYTEA, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_protected_landing(UUID, BYTEA, BIGINT) TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.open_protected_landing(UUID, BYTEA, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.open_protected_landing(UUID, BYTEA, BIGINT, TEXT) TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.consume_protected_landing(UUID, BYTEA, BIGINT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.consume_protected_landing(UUID, BYTEA, BIGINT, TEXT, UUID) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.issue_protected_link(
  p_name_generation BIGINT,
  p_surface TEXT,
  p_kind TEXT,
  p_recipient_user_id UUID,
  p_recipient_email TEXT,
  p_selector TEXT,
  p_verifier_digest BYTEA,
  p_sealed_credential BYTEA,
  p_lifetime_seconds INTEGER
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
  SELECT d.tenant_id INTO v_tenant FROM public.site_domains AS d WHERE d.generation = p_name_generation;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  RETURN tenant_guard.issue_protected_link(
    v_tenant, p_name_generation, p_surface, p_kind, p_recipient_user_id, p_recipient_email,
    p_selector, p_verifier_digest, p_sealed_credential, p_lifetime_seconds
  );
END;
$$;

CREATE FUNCTION public.redeem_protected_link(
  p_selector TEXT,
  p_verifier_digest BYTEA,
  p_name_generation BIGINT,
  p_landing_digest BYTEA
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
  SELECT l.tenant_id INTO v_tenant FROM public.protected_action_links AS l WHERE l.selector = p_selector;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN tenant_guard.redeem_protected_link(v_tenant, p_selector, p_verifier_digest, p_name_generation, p_landing_digest);
END;
$$;

CREATE FUNCTION public.seal_protected_landing(
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_sealed_credential BYTEA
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
  SELECT l.tenant_id INTO v_tenant FROM public.protected_action_links AS l WHERE l.landing_digest = p_landing_digest;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN tenant_guard.seal_protected_landing(v_tenant, p_landing_digest, p_name_generation, p_sealed_credential);
END;
$$;

CREATE FUNCTION public.read_protected_landing(p_landing_digest BYTEA, p_name_generation BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT l.tenant_id INTO v_tenant FROM public.protected_action_links AS l WHERE l.landing_digest = p_landing_digest;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN tenant_guard.read_protected_landing(v_tenant, p_landing_digest, p_name_generation);
END;
$$;

CREATE FUNCTION public.open_protected_landing(p_landing_digest BYTEA, p_name_generation BIGINT, p_kind TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT l.tenant_id INTO v_tenant FROM public.protected_action_links AS l WHERE l.landing_digest = p_landing_digest;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN tenant_guard.open_protected_landing(v_tenant, p_landing_digest, p_name_generation, p_kind);
END;
$$;

CREATE FUNCTION public.consume_protected_landing(
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT,
  p_recipient_user_id UUID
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
  SELECT l.tenant_id INTO v_tenant FROM public.protected_action_links AS l WHERE l.landing_digest = p_landing_digest;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN tenant_guard.consume_protected_landing(v_tenant, p_landing_digest, p_name_generation, p_kind, p_recipient_user_id);
END;
$$;

ALTER FUNCTION public.issue_protected_link(BIGINT, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_protected_link(BIGINT, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_protected_link(BIGINT, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  TO service_role;
ALTER FUNCTION public.redeem_protected_link(TEXT, BYTEA, BIGINT, BYTEA) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_protected_link(TEXT, BYTEA, BIGINT, BYTEA) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_protected_link(TEXT, BYTEA, BIGINT, BYTEA) TO service_role;
ALTER FUNCTION public.seal_protected_landing(BYTEA, BIGINT, BYTEA) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.seal_protected_landing(BYTEA, BIGINT, BYTEA) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.seal_protected_landing(BYTEA, BIGINT, BYTEA) TO service_role;
ALTER FUNCTION public.read_protected_landing(BYTEA, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_protected_landing(BYTEA, BIGINT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_protected_landing(BYTEA, BIGINT) TO service_role;
ALTER FUNCTION public.open_protected_landing(BYTEA, BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.open_protected_landing(BYTEA, BIGINT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.open_protected_landing(BYTEA, BIGINT, TEXT) TO service_role;
ALTER FUNCTION public.consume_protected_landing(BYTEA, BIGINT, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.consume_protected_landing(BYTEA, BIGINT, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.consume_protected_landing(BYTEA, BIGINT, TEXT, UUID) TO service_role;

INSERT INTO public.field_policies (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'protected_action_links', f.field_key, s.surface, false, false, false, f.category::public.field_sensitivity_category
FROM (
  VALUES
    ('id', 'internal'), ('tenant_id', 'internal'), ('kind', 'internal'), ('surface', 'internal'),
    ('host', 'internal'), ('name_generation', 'internal'), ('recipient_user_id', 'internal'),
    ('recipient_email_normalized', 'contact'), ('recipient_epoch', 'security'), ('selector', 'security'),
    ('verifier_digest_version', 'security'), ('verifier_digest', 'security'), ('seal_version', 'security'),
    ('sealed_credential', 'security'), ('landing_digest', 'security'), ('landing_expires_at', 'internal'),
    ('expires_at', 'internal'), ('status', 'care'), ('redeemed_at', 'internal'), ('opened_at', 'internal'),
    ('landed_at', 'internal'), ('ended_at', 'internal'), ('created_at', 'internal')
) AS f(field_key, category)
CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s(surface);

COMMIT;

NOTIFY pgrst, 'reload schema';
