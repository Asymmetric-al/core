-- AL-2671 (FR-59, FR-87). Each donor account gets a login of its own at the
-- auth server: one per organization and email address. Such a login has a
-- generated address on donor-login.invalid that receives no mail. The donor's
-- email address, the mailbox, is kept here and nowhere at the auth server.
--
-- private.donor_logins holds the mailbox, the generated address and the login.
-- No role holds a grant on it. These read and write it:
--   private.login_mailbox(uuid)              login to mailbox
--   private.login_by_email(uuid, text)       organization and mailbox to login
--   public.login_address_at(uuid, text)      the address to give the auth server
--   private.reserve_donor_login(uuid, text)  the login to use, or a new address
--   public.own_login_mailbox()               the caller's own mailbox
--   private.login_has_donor_account(uuid, uuid), private.login_on_surface(uuid,
--   text, text), private.login_belongs(uuid, uuid) and
--   private.login_address_taken(uuid, uuid, text), for the lookups and the
--   commands below. login_address_taken answers true for every address on
--   donor-login.invalid, so nobody can change to one.
--
-- The server asks for a login through public.reserve_donor_login(text, uuid,
-- text), which takes no organization from its caller. It reads it from a stored
-- row: the Site a registration starts from, or the sign-in link that was just
-- proven. tenant_guard.reserve_donor_login enters that organization, reads the
-- same row again under its own policies and refuses when they differ. The Site
-- must be active; the link must be proven and carry the same mailbox. Only then
-- it calls private.reserve_donor_login, which the guard alone may execute.
--
-- A login has a donor account at an organization when it holds a live donor
-- membership there, or is linked to a party that has a donor record. A worker's
-- link alone is none: accepting an invitation writes one too.
--
-- The zone turns it on: while no row of private.core_surface_hosts has an
-- account_zone, nothing is reserved, the table stays empty and every function
-- answers as before. With a zone, a login that several organizations share
-- keeps serving each organization where it has a donor account; where it has
-- none, a donor gets a separate login. Until the email address has a login
-- there, registration and claim links still accept the shared one, so that the
-- running release keeps opening donor accounts.
--
-- Triggers keep these rules:
--   auth.users: a login gets an address on the generated domain only when that
--     address was reserved, and is then bound to its row in the same
--     transaction. Binding also needs the zone. It takes a share lock on the
--     zone's row, before it writes private.donor_logins, and keeps it until
--     COMMIT, so the release cannot take the zone away meanwhile
--     (writeCoreSurfaceHosts locks that row before it counts the bound logins).
--     The address of a bound login cannot be changed, and no change can be left
--     waiting on it.
--   public.account_links, authz.memberships, authz.platform_operators: a donor
--     login belongs to its own organization, as a donor and nothing else.
--
-- Replaces, with the same signature, owner, security and grants:
--   private.login_confirmed_email, private.login_current_email and
--   public.login_ids_at_address, which now answer with the mailbox;
--   tenant_guard.start_account_claim and redeem_account_claim, from
--   20270108010000 with one branch more: a login that does not serve the
--   organization, by the rule of bind_sign_in below, opens and links nothing
--   and is recorded as 'other_login_serves_mailbox'.
-- Patches one expression each, from the definition in the database, and stops
-- when that text is not there exactly once:
--   tenant_guard.admit_link_recipient, issue_protected_link and
--   issue_address_change (the organization's login on the donor surface);
--   tenant_guard.admit_recovery_recipient and issue_account_claim_link,
--   private.recurring_proof_target and public.organization_account_membership
--   (the organization's login);
--   private.login_by_email(text) (a generated address is nobody's mailbox);
--   tenant_guard.bind_sign_in (no login of another organization, and no shared
--   login beside the organization's own);
--   public.donor_account_addresses (each organization's login, its mailbox);
--   private.record_address_change_side (who else has the address);
--   private.finish_address_change_request (a donor login's mailbox changes
--   here, not at the auth server);
--   public.tenant_member_directory(uuid) and public.handle_new_user (the
--   member list and the profile's copy show the mailbox).
--
-- The running release calls none of the new functions and writes no such login,
-- so while no zone is written, apps and database can ship in either order. The
-- zone is written once the apps that create donor logins are live
-- (docs/ops/environments.md, 5.10).
--
-- Locks, until COMMIT: SHARE ROW EXCLUSIVE on auth.users, public.tenants,
-- public.account_links, authz.memberships and authz.platform_operators. Reads
-- go on; a sign-in that writes its login waits. Nothing is scanned and no row
-- is written. Each wait is at most five seconds.
--
-- Recovery. This file runs in one transaction. A second run fails at CREATE
-- TABLE (42P07) and changes nothing. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed
-- but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.donor_logins') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366799.
--
-- Grants: docs/security/function-execute-grants/al-2671-donor-logins.md.
-- Down: rollback_20270357366799_al2671_donor_logins.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.donor_logins (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  mailbox text NOT NULL
    CONSTRAINT donor_logins_mailbox_check
    CHECK (mailbox = public.normalize_email(mailbox)
           AND mailbox !~ '@donor-login\.invalid$'),
  login_address text COLLATE "C" NOT NULL
    CONSTRAINT donor_logins_login_address_key UNIQUE
    CONSTRAINT donor_logins_login_address_check
    CHECK (login_address ~ '^[0-9a-f]{32}@donor-login\.invalid$'),
  user_id uuid
    CONSTRAINT donor_logins_user_id_key UNIQUE
    REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, mailbox)
);
CREATE INDEX donor_logins_mailbox_idx ON private.donor_logins (mailbox);

ALTER TABLE private.donor_logins ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.donor_logins FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.donor_logins
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON TABLE private.donor_logins IS
  'The separate login of each donor account: one per organization and mailbox. login_address is what the auth server knows; mailbox is where the donor reads mail.';
COMMENT ON COLUMN private.donor_logins.user_id IS
  'Null from the reservation until the auth server has created the login.';

CREATE FUNCTION private.login_mailbox(p_user_id uuid)
RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(
           (SELECT d.mailbox FROM private.donor_logins AS d WHERE d.user_id = u.id),
           u.email::text)
    FROM auth.users AS u
   WHERE u.id = p_user_id;
$$;

CREATE OR REPLACE FUNCTION private.login_confirmed_email(p_user_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.normalize_email(private.login_mailbox(u.id))
    FROM auth.users AS u
   WHERE u.id = p_user_id
     AND u.email_confirmed_at IS NOT NULL
     AND (pg_catalog.to_jsonb(u) ->> 'deleted_at') IS NULL;
$$;

CREATE OR REPLACE FUNCTION private.login_current_email(p_user_id uuid)
RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.address
    FROM (SELECT private.login_mailbox(p_user_id) AS address) AS m
   WHERE pg_catalog.strpos(m.address, '@') > 0
$$;

CREATE OR REPLACE FUNCTION public.login_ids_at_address(p_email text)
RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.array_agg(l.id ORDER BY l.id), ARRAY[]::UUID[])
    FROM (SELECT u.id
            FROM auth.users AS u
           WHERE public.normalize_email(u.email) = public.normalize_email(p_email)
             AND NOT EXISTS (SELECT 1 FROM private.donor_logins AS d WHERE d.user_id = u.id)
          UNION
          SELECT d.user_id
            FROM private.donor_logins AS d
           WHERE d.mailbox = public.normalize_email(p_email)
             AND d.user_id IS NOT NULL) AS l;
$$;

CREATE FUNCTION private.login_has_donor_account(p_tenant_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.account_links AS a
                   JOIN public.donors AS n
                     ON n.tenant_id = a.tenant_id AND n.party_id = a.party_id
                  WHERE a.tenant_id = p_tenant_id AND a.user_id = p_user_id)
      OR EXISTS (SELECT 1 FROM authz.memberships AS m
                  WHERE m.tenant_id = p_tenant_id AND m.user_id = p_user_id
                    AND m.role = 'donor' AND m.is_active AND m.revoked_at IS NULL);
$$;

CREATE FUNCTION private.login_by_email(p_tenant_id uuid, p_email text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT c.id
    FROM (SELECT d.user_id AS id, true AS separate
            FROM private.donor_logins AS d
           WHERE d.tenant_id = p_tenant_id
             AND d.mailbox = public.normalize_email(p_email)
          UNION ALL
          SELECT private.login_by_email(p_email), false) AS c
   CROSS JOIN LATERAL (
          SELECT private.login_has_donor_account(p_tenant_id, c.id) AS has_account) AS h
   WHERE c.id IS NOT NULL
     AND (h.has_account OR c.separate OR NOT EXISTS (
           SELECT 1 FROM private.core_surface_hosts AS s
            WHERE s.surface = 'donor_account' AND s.account_zone IS NOT NULL))
   ORDER BY h.has_account DESC, c.separate DESC
   LIMIT 1;
$$;

CREATE FUNCTION private.login_on_surface(p_tenant_id uuid, p_surface text, p_email text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE WHEN p_surface = 'donor_account'
              THEN private.login_by_email(p_tenant_id, p_email)
              ELSE private.login_by_email(p_email) END;
$$;

CREATE FUNCTION private.login_belongs(p_tenant_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM private.donor_logins AS d
     WHERE (d.user_id = p_user_id AND d.tenant_id IS DISTINCT FROM p_tenant_id)
        OR (d.tenant_id = p_tenant_id AND d.user_id <> p_user_id
            AND d.mailbox = private.login_confirmed_email(p_user_id)
            AND private.login_by_email(p_tenant_id, d.mailbox) IS DISTINCT FROM p_user_id));
$$;

CREATE FUNCTION private.login_address_taken(p_tenant_id uuid, p_user_id uuid, p_email text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN public.normalize_email(p_email) ~ '@donor-login\.invalid$' THEN true
    WHEN EXISTS (SELECT 1 FROM private.donor_logins AS d WHERE d.user_id = p_user_id)
    THEN private.is_platform_operator(private.login_by_email(p_email))
      OR EXISTS (SELECT 1 FROM private.donor_logins AS d
                  WHERE d.tenant_id = p_tenant_id
                    AND d.mailbox = public.normalize_email(p_email)
                    AND d.user_id <> p_user_id)
      OR COALESCE(private.login_by_email(p_tenant_id, p_email) <> p_user_id, false)
    ELSE EXISTS (SELECT 1 FROM auth.users AS u
                  WHERE u.email = p_email AND u.id <> p_user_id)
      OR EXISTS (SELECT 1 FROM private.donor_logins AS d
                  WHERE d.mailbox = public.normalize_email(p_email)
                    AND private.login_has_donor_account(d.tenant_id, p_user_id))
  END;
$$;

CREATE FUNCTION public.login_address_at(p_tenant_id uuid, p_mailbox text)
RETURNS text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT u.email::text FROM auth.users AS u
      WHERE u.id = private.login_by_email(p_tenant_id, p_mailbox)),
    pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') || '@donor-login.invalid');
$$;

CREATE FUNCTION public.own_login_mailbox()
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT private.login_current_email((SELECT auth.uid()));
$$;

CREATE FUNCTION private.reserve_donor_login(p_tenant_id uuid, p_mailbox text)
RETURNS TABLE (login_address text, user_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_mailbox text := public.normalize_email(p_mailbox);
  v_user uuid;
BEGIN
  IF (NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'reserve_donor_login: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  IF v_mailbox IS NULL
     OR v_mailbox ~ '@donor-login\.invalid$'
     OR private.is_platform_operator(private.login_by_email(v_mailbox))
     OR NOT EXISTS (SELECT 1 FROM public.tenants AS t
                     WHERE t.id = p_tenant_id AND t.status IN ('active', 'suspended'))
     OR NOT EXISTS (SELECT 1 FROM private.core_surface_hosts AS s
                     WHERE s.surface = 'donor_account' AND s.account_zone IS NOT NULL) THEN
    RETURN;
  END IF;

  v_user := private.login_by_email(p_tenant_id, v_mailbox);
  IF v_user IS NULL THEN
    INSERT INTO private.donor_logins AS d (tenant_id, mailbox, login_address)
    VALUES (p_tenant_id, v_mailbox,
            pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '') || '@donor-login.invalid')
    ON CONFLICT ON CONSTRAINT donor_logins_pkey DO NOTHING;

    RETURN QUERY SELECT d.login_address, d.user_id
                   FROM private.donor_logins AS d
                  WHERE d.tenant_id = p_tenant_id AND d.mailbox = v_mailbox;
  ELSE
    RETURN QUERY SELECT u.email::text, u.id FROM auth.users AS u WHERE u.id = v_user;
  END IF;
END;
$$;

CREATE FUNCTION private.keep_donor_login_address()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_address text;
  v_tenant uuid;
BEGIN
  SELECT d.login_address INTO v_address
    FROM private.donor_logins AS d WHERE d.user_id = NEW.id;
  IF FOUND THEN
    IF NEW.email IS DISTINCT FROM v_address OR COALESCE(NEW.email_change, '') <> '' THEN
      RAISE EXCEPTION 'donor_login_address_is_fixed' USING ERRCODE = '42501';
    END IF;
    RETURN NULL;
  END IF;

  IF pg_catalog.lower(NEW.email) ~ '@donor-login\.invalid$' THEN
    PERFORM 1 FROM private.core_surface_hosts AS h
      WHERE h.surface = 'donor_account' AND h.account_zone IS NOT NULL
        FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'donor_login_needs_an_account_zone' USING ERRCODE = '42501';
    END IF;
    UPDATE private.donor_logins AS d
       SET user_id = NEW.id
     WHERE d.login_address = NEW.email AND d.user_id IS NULL
    RETURNING d.tenant_id INTO v_tenant;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'donor_login_not_reserved' USING ERRCODE = '42501';
    END IF;
    IF private.is_platform_operator(NEW.id)
       OR EXISTS (SELECT 1 FROM public.account_links AS a
                   WHERE a.user_id = NEW.id AND a.tenant_id <> v_tenant)
       OR EXISTS (SELECT 1 FROM authz.memberships AS m
                   WHERE m.user_id = NEW.id AND (m.tenant_id <> v_tenant OR m.role <> 'donor')) THEN
      RAISE EXCEPTION 'donor_login_has_other_use' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;
CREATE TRIGGER keep_donor_login_address
  AFTER INSERT OR UPDATE OF email, email_change ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.keep_donor_login_address();

CREATE FUNCTION private.keep_donor_login_home()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row jsonb := pg_catalog.to_jsonb(NEW);
BEGIN
  IF EXISTS (
       SELECT 1 FROM private.donor_logins AS d
        WHERE d.user_id = NEW.user_id
          AND (d.tenant_id IS DISTINCT FROM (v_row ->> 'tenant_id')::uuid
               OR v_row ->> 'role' <> 'donor')) THEN
    RAISE EXCEPTION 'donor_login_has_one_donor_account' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER keep_donor_login_home
  AFTER INSERT OR UPDATE OF user_id, tenant_id ON public.account_links
  FOR EACH ROW EXECUTE FUNCTION private.keep_donor_login_home();
CREATE TRIGGER keep_donor_login_home
  AFTER INSERT OR UPDATE OF user_id, tenant_id, role ON authz.memberships
  FOR EACH ROW EXECUTE FUNCTION private.keep_donor_login_home();
CREATE TRIGGER keep_donor_login_home
  AFTER INSERT OR UPDATE OF user_id ON authz.platform_operators
  FOR EACH ROW EXECUTE FUNCTION private.keep_donor_login_home();

REVOKE ALL ON FUNCTION
  private.login_mailbox(uuid), private.login_has_donor_account(uuid, uuid),
  private.login_by_email(uuid, text), private.login_on_surface(uuid, text, text),
  private.login_belongs(uuid, uuid), private.login_address_taken(uuid, uuid, text),
  private.keep_donor_login_address(), private.keep_donor_login_home(),
  private.reserve_donor_login(uuid, text),
  public.login_address_at(uuid, text), public.own_login_mailbox()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION
  private.login_by_email(uuid, text), private.login_on_surface(uuid, text, text),
  private.login_belongs(uuid, uuid), private.reserve_donor_login(uuid, text)
  TO tenant_guard;
GRANT EXECUTE ON FUNCTION public.login_address_at(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.own_login_mailbox() TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.reserve_donor_login(
  p_tenant_id uuid, p_mailbox text, p_site_id uuid, p_link_selector text)
RETURNS TABLE (login_address text, user_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_open boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF p_link_selector IS NULL THEN
    SELECT s.status = 'active' INTO v_open
      FROM public.sites AS s
     WHERE s.tenant_id = p_tenant_id AND s.id = p_site_id;
  ELSIF p_site_id IS NULL THEN
    SELECT l.kind = 'sign_in' AND l.surface = 'donor_account' AND l.status = 'redeemed'
           AND l.landing_expires_at > pg_catalog.clock_timestamp()
           AND l.recipient_email_normalized = public.normalize_email(p_mailbox)
      INTO v_open
      FROM public.protected_action_links AS l
     WHERE l.tenant_id = p_tenant_id AND l.selector = p_link_selector COLLATE "C"
       FOR NO KEY UPDATE;
  END IF;
  IF NOT FOUND OR pg_catalog.num_nonnulls(p_site_id, p_link_selector) <> 1 THEN
    RAISE EXCEPTION 'donor_login_anchor_not_found' USING ERRCODE = '42501';
  END IF;

  IF v_open THEN
    RETURN QUERY SELECT r.login_address, r.user_id
                   FROM private.reserve_donor_login(p_tenant_id, p_mailbox) AS r;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.reserve_donor_login(uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reserve_donor_login(uuid, text, uuid, text)
  TO service_role;

DO $patch$
DECLARE
  p record;
  v_body text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('tenant_guard.admit_link_recipient(uuid,bigint,text,text,text)',
     $q$v_user := private.login_by_email(p_email);$q$,
     $q$v_user := private.login_on_surface(p_tenant_id, p_surface, p_email);$q$),
    ('tenant_guard.issue_protected_link(uuid,bigint,text,text,uuid,text,text,bytea,bytea,integer)',
     $q$private.login_by_email(v_email) IS DISTINCT FROM v_recipient$q$,
     $q$COALESCE(
          private.login_on_surface(p_tenant_id, p_surface, v_email),
          CASE WHEN p_kind = 'registration' THEN private.login_by_email(v_email) END
        ) IS DISTINCT FROM v_recipient$q$),
    ('tenant_guard.issue_address_change(uuid,bigint,text,uuid,text,text,text,bytea,bytea,text,bytea,bytea,integer,boolean,bigint)',
     $q$private.login_by_email(v_current) IS DISTINCT FROM p_user_id$q$,
     $q$private.login_on_surface(p_tenant_id, p_surface, v_current) IS DISTINCT FROM p_user_id$q$),
    ('tenant_guard.admit_recovery_recipient(uuid,bigint,text)',
     $q$v_user := private.login_by_email(p_email);$q$,
     $q$v_user := private.login_by_email(p_tenant_id, p_email);$q$),
    ('tenant_guard.issue_account_claim_link(uuid,uuid,text,bytea,bytea,bytea)',
     $q$private.login_by_email(v_email) IS DISTINCT FROM p_user_id$q$,
     $q$COALESCE(
          private.login_by_email(p_tenant_id, v_email), private.login_by_email(v_email)
        ) IS DISTINCT FROM p_user_id$q$),
    ('tenant_guard.bind_sign_in(uuid,text,bytea,uuid)',
     $q$     AND NOT private.is_platform_operator(p_user_id);$q$,
     $q$     AND NOT private.is_platform_operator(p_user_id)
     AND private.login_belongs(p_tenant_id, p_user_id);$q$)
  ) AS v(target, old_text, new_text) LOOP
    v_body := pg_catalog.pg_get_functiondef(p.target::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, p.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_body, p.old_text, p.new_text);
  END LOOP;
END $patch$;

CREATE OR REPLACE FUNCTION tenant_guard.start_account_claim(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user UUID;
  v_request_tenant_id UUID;
  v_email TEXT;
  v_donor RECORD;
  v_outcome TEXT;
  v_claim UUID;
  v_superseded INTEGER := 0;
  v_membership_busy BOOLEAN := false;
BEGIN
  v_user := tenant_guard.caller_id();
  IF v_user IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'received');
  END IF;

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('status', 'received');
  END IF;
  PERFORM tenant_guard.enter(p_tenant_id);

  BEGIN
    PERFORM 1
       FROM authz.memberships AS m
      WHERE m.tenant_id = p_tenant_id
        AND m.user_id = v_user
      ORDER BY m.id
        FOR SHARE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    v_membership_busy := true;
  END;

  v_email := private.login_confirmed_email(v_user);
  IF v_membership_busy THEN
    v_outcome := 'claim_already_open';
  ELSIF v_email IS NULL THEN
    v_outcome := 'email_not_confirmed';
  ELSIF NOT private.login_belongs(p_tenant_id, v_user) THEN
    v_outcome := 'other_login_serves_mailbox';
  ELSIF private.is_platform_operator(v_user) THEN
    v_outcome := 'platform_operator';
  ELSIF EXISTS (
    SELECT 1 FROM public.account_links AS al
     WHERE al.tenant_id = p_tenant_id AND al.user_id = v_user
  ) THEN
    v_outcome := 'caller_already_linked';
  ELSIF NOT pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtext('donor_party_writer'),
    pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user::TEXT)
  ) THEN
    v_outcome := 'claim_already_open';
  ELSE
    BEGIN
      PERFORM 1
         FROM public.account_claim_requests AS c
        WHERE c.tenant_id = p_tenant_id
          AND c.requested_by = v_user
          AND c.status = 'pending'
          AND c.token_redeemed_at IS NULL
        ORDER BY c.id
          FOR UPDATE NOWAIT;
      UPDATE public.account_claim_requests AS c
         SET status = 'expired',
             resolved_at = pg_catalog.now(),
             updated_at = pg_catalog.now()
       WHERE c.tenant_id = p_tenant_id
         AND c.requested_by = v_user
         AND c.status = 'pending'
         AND c.token_redeemed_at IS NULL;
      GET DIAGNOSTICS v_superseded = ROW_COUNT;
    EXCEPTION WHEN lock_not_available THEN
      v_outcome := 'claim_already_open';
    END;

    IF v_outcome IS NULL THEN
      SELECT * INTO v_donor FROM private.account_claim_donor(p_tenant_id, v_email, v_user);
      IF NOT FOUND THEN
        v_outcome := 'no_matching_donor';
      ELSIF v_donor.linked THEN
        v_outcome := 'donor_already_linked';
      ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
        v_outcome := 'email_unproven';
      ELSE
        BEGIN
          PERFORM 1
             FROM public.parties AS p
            WHERE p.tenant_id = p_tenant_id
              AND p.id = v_donor.party_id
              FOR UPDATE NOWAIT;
          SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_donor.donor_id, v_user);
          IF NOT FOUND OR v_donor.email_normalized IS DISTINCT FROM v_email THEN
            v_outcome := 'no_matching_donor';
          ELSIF v_donor.linked THEN
            v_outcome := 'donor_already_linked';
          ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
            v_outcome := 'email_unproven';
          ELSE
            INSERT INTO public.account_claim_requests (
              tenant_id, donor_id, email, requested_by, status, match_type, match_confidence
            )
            VALUES (p_tenant_id, v_donor.donor_id, v_email, v_user, 'pending', 'confirmed_email', 'exact')
            RETURNING id INTO v_claim;
            v_outcome := 'claim_opened';
          END IF;
        EXCEPTION WHEN unique_violation OR lock_not_available THEN
          v_claim := NULL;
          v_outcome := 'claim_already_open';
        END;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id, v_user, 'account_claim_started', 'account_claim', v_claim::TEXT,
    pg_catalog.jsonb_build_object('outcome', v_outcome, 'superseded', v_superseded)
  );

  RETURN pg_catalog.jsonb_build_object('status', 'received');
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.redeem_account_claim(p_tenant_id uuid, p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user UUID;
  v_request_tenant_id UUID;
  v_found RECORD;
  v_known BOOLEAN;
  v_target_party UUID;
  v_target_email TEXT;
  v_claim RECORD;
  v_donor RECORD;
  v_email TEXT;
  v_reason TEXT;
  v_link UUID;
  v_other_party UUID;
BEGIN
  IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The claim''s redemption runs only at READ COMMITTED.';
  END IF;

  v_user := tenant_guard.caller_id();
  IF v_user IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  IF p_token IS NULL OR (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  PERFORM tenant_guard.enter(p_tenant_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('donor_party_writer'),
    pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user::TEXT)
  );

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = p_tenant_id
      AND m.user_id = v_user
    ORDER BY m.id
      FOR UPDATE;

  SELECT c.id, c.donor_id
    INTO v_found
    FROM public.account_claim_requests AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.token_sha256 = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
  v_known := FOUND;

  IF v_known THEN
    SELECT d.party_id, d.email_normalized
      INTO v_target_party, v_target_email
      FROM private.account_claim_donor_by_id(p_tenant_id, v_found.donor_id, v_user) AS d;
    IF v_target_email IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('donor_email_writer'),
        pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_target_email)
      );
    END IF;
    PERFORM 1
       FROM public.parties AS p
      WHERE p.tenant_id = p_tenant_id
        AND p.id = v_target_party
        FOR UPDATE;
    SELECT c.id, c.donor_id, c.email_normalized, c.requested_by, c.status, c.token_expires_at,
           c.token_redeemed_at, c.donor_email_at_issue, c.donor_email_revision_at_issue
      INTO v_claim
      FROM public.account_claim_requests AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.id = v_found.id
     FOR UPDATE;
  END IF;

  IF NOT v_known THEN
    v_reason := 'unknown_token';
  ELSIF v_claim.token_redeemed_at IS NOT NULL THEN
    v_reason := 'already_redeemed';
  ELSIF v_claim.token_expires_at <= pg_catalog.clock_timestamp() THEN
    v_reason := 'expired';
  ELSIF v_claim.requested_by IS DISTINCT FROM v_user THEN
    v_reason := 'wrong_user';
  ELSIF v_claim.status <> 'pending' THEN
    v_reason := 'not_pending';
  ELSIF private.is_platform_operator(v_user) THEN
    v_reason := 'platform_operator';
  ELSE
    v_email := private.login_confirmed_email(v_user);
    IF v_email IS NULL THEN
      v_reason := 'login_not_confirmed';
    ELSIF NOT private.login_belongs(p_tenant_id, v_user) THEN
      v_reason := 'other_login_serves_mailbox';
    ELSIF v_email IS DISTINCT FROM v_claim.email_normalized THEN
      v_reason := 'login_email_changed';
    ELSE
      SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_claim.donor_id, v_user);
      IF NOT FOUND
         OR v_claim.donor_email_at_issue IS NULL
         OR v_claim.donor_email_revision_at_issue IS NULL
         OR v_donor.email_normalized IS DISTINCT FROM v_claim.donor_email_at_issue
         OR v_donor.email_revision IS DISTINCT FROM v_claim.donor_email_revision_at_issue THEN
        v_reason := 'contact_changed';
      ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
        v_reason := 'email_unproven';
      ELSIF v_donor.linked THEN
        v_reason := 'donor_already_linked';
      ELSIF private.account_claim_other_giver(p_tenant_id, v_donor.donor_id, v_donor.email_normalized, v_user) THEN
        v_reason := 'other_giver';
      ELSE
        v_other_party := private.login_party(p_tenant_id, v_user);
        IF v_other_party IS NOT NULL AND v_other_party IS DISTINCT FROM v_donor.party_id THEN
          PERFORM private.record_claim_merge_candidate(p_tenant_id, v_donor.donor_id, v_other_party);
        END IF;
        IF EXISTS (
          SELECT 1 FROM public.account_links AS al
           WHERE al.tenant_id = p_tenant_id AND al.user_id = v_user
        ) THEN
          v_reason := 'caller_already_linked';
        ELSIF v_other_party IS NOT NULL AND v_other_party IS DISTINCT FROM v_donor.party_id THEN
          v_reason := 'caller_has_other_party';
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_reason IS NULL THEN
    INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
    VALUES (p_tenant_id, v_user, v_donor.party_id, 'account_claim')
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_link;
    IF v_link IS NULL THEN
      v_reason := 'caller_already_linked';
    END IF;
  END IF;

  IF v_reason IS NOT NULL THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      p_tenant_id, v_user, 'account_claim_refused', 'account_claim', v_found.id::TEXT,
      pg_catalog.jsonb_build_object('reason', v_reason)
    );
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  UPDATE public.account_claim_requests AS c
     SET status = 'verified',
         token_redeemed_at = pg_catalog.now(),
         resolved_at = pg_catalog.now(),
         updated_at = pg_catalog.now()
   WHERE c.tenant_id = p_tenant_id
     AND c.id = v_claim.id;

  UPDATE authz.memberships AS m
     SET is_active = true,
         granted_by = v_user,
         updated_at = pg_catalog.now()
   WHERE m.user_id = v_user
     AND m.tenant_id = p_tenant_id
     AND m.role = 'donor'
     AND m.staff_role IS NULL;
  IF NOT FOUND THEN
    INSERT INTO authz.memberships (user_id, tenant_id, role, is_active, granted_by)
    VALUES (v_user, p_tenant_id, 'donor', true, v_user);
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id, v_user, 'account_claim_redeemed', 'account_claim', v_claim.id::TEXT,
    pg_catalog.jsonb_build_object('donor_id', v_claim.donor_id, 'party_id', v_donor.party_id)
  );

  RETURN pg_catalog.jsonb_build_object('status', 'linked');
END;
$function$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.reserve_donor_login(p_mailbox text, p_site_id uuid, p_link_selector text)
RETURNS TABLE (login_address text, user_id uuid)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_site_tenant uuid;
  v_link_tenant uuid;
BEGIN
  IF p_link_selector IS NULL THEN
    SELECT s.tenant_id INTO v_site_tenant FROM public.sites AS s WHERE s.id = p_site_id;
    IF v_site_tenant IS NOT NULL THEN
      RETURN QUERY SELECT r.login_address, r.user_id
        FROM tenant_guard.reserve_donor_login(v_site_tenant, p_mailbox, p_site_id, NULL) AS r;
    END IF;
  ELSIF p_site_id IS NULL THEN
    SELECT l.tenant_id INTO v_link_tenant FROM public.protected_action_links AS l
     WHERE l.selector = p_link_selector;
    IF v_link_tenant IS NOT NULL THEN
      RETURN QUERY SELECT r.login_address, r.user_id
        FROM tenant_guard.reserve_donor_login(v_link_tenant, p_mailbox, NULL, p_link_selector) AS r;
    END IF;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_donor_login(text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_donor_login(text, uuid, text) TO service_role;

DO $patch$
DECLARE
  p record;
  v_body text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('private.login_by_email(text)',
     $q$     AND u.is_sso_user IS NOT TRUE;$q$,
     $q$     AND NOT u.is_sso_user
     AND NOT EXISTS (SELECT 1 FROM private.donor_logins AS d WHERE d.user_id = u.id);$q$),
    ('private.recurring_proof_target(uuid,uuid,uuid)',
     $q$private.login_by_email(v_norm) IS DISTINCT FROM p_user_id$q$,
     $q$private.login_by_email(p_tenant_id, v_norm) IS DISTINCT FROM p_user_id$q$),
    ('public.organization_account_membership(uuid,text)',
     $q$private.login_by_email(public.normalize_email(p_email))$q$,
     $q$private.login_by_email(p_tenant_id, p_email)$q$),
    ('public.donor_account_addresses(text)',
     $q$u.email::text, a.host$q$,
     $q$private.login_mailbox(u.id), a.host$q$),
    ('public.donor_account_addresses(text)',
     $q$m.user_id = private.login_by_email(p_email)$q$,
     $q$m.user_id IN (SELECT private.login_by_email(p_email)
                       UNION ALL
                       SELECT d.user_id FROM private.donor_logins AS d
                        WHERE d.mailbox = public.normalize_email(p_email))
     AND m.user_id = private.login_by_email(m.tenant_id, p_email)$q$),
    ('private.record_address_change_side(uuid,text,uuid,bigint,timestamptz)',
     $q$  IF EXISTS (
       SELECT 1 FROM auth.users AS u
        WHERE u.email = v_change.new_email_normalized AND u.id <> v_change.user_id) THEN$q$,
     $q$  IF private.login_address_taken(
       v_change.tenant_id, v_change.user_id, v_change.new_email_normalized) THEN$q$),
    ('private.finish_address_change_request(uuid,uuid,uuid,boolean,timestamptz)',
     $q$    RETURN 'refused';
  END IF;
  UPDATE private.login_address_changes AS c$q$,
     $q$    RETURN 'refused';
  END IF;
  IF p_applied AND EXISTS (
       SELECT 1 FROM private.donor_logins AS d WHERE d.user_id = p_user_id) THEN
    BEGIN
      DELETE FROM private.donor_logins AS d
       WHERE d.tenant_id = v_change.tenant_id
         AND d.mailbox = v_change.new_email_normalized
         AND d.user_id IS NULL;
      UPDATE private.donor_logins AS d
         SET mailbox = v_change.new_email_normalized
       WHERE d.user_id = p_user_id
         AND d.tenant_id = v_change.tenant_id
         AND d.mailbox = v_change.current_email_normalized
         AND NOT private.login_address_taken(
               v_change.tenant_id, p_user_id, v_change.new_email_normalized);
      p_applied := FOUND;
    EXCEPTION WHEN unique_violation THEN
      p_applied := false;
    END;
  END IF;
  UPDATE private.login_address_changes AS c$q$),
    ('public.tenant_member_directory(uuid)',
     $q$      u.email::text,$q$,
     $q$      COALESCE((SELECT d.mailbox FROM private.donor_logins AS d
                 WHERE d.user_id = m.user_id), u.email::text),$q$),
    ('public.handle_new_user()',
     $q$    new.email,
$q$,
     $q$    COALESCE((SELECT d.mailbox FROM private.donor_logins AS d
               WHERE d.login_address = new.email), new.email),
$q$)
  ) AS v(target, old_text, new_text) LOOP
    v_body := pg_catalog.pg_get_functiondef(p.target::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, p.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_body, p.old_text, p.new_text);
  END LOOP;
END $patch$;

NOTIFY pgrst, 'reload schema';
COMMIT;
