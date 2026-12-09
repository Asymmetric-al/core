-- AL-2671 (N4, pull request 2c; issue 2877 items 42 to 45; ruling D3; brief
-- stage5/n4.md PR 2 item 7): an invitation's link is bound to its own
-- invitation, the issuance lease's extension reads the clock after its lock,
-- a registration link ends once its login is confirmed, a confirmation needs
-- a sealed landing, and a login may change its own sign-in address through
-- two links of one request.
--
-- Item 42. public.issue_invitation_link records the invitation a link was
-- issued for (public.protected_action_links.invitation_id, the same
-- organization's invitation by its selector, its address and its role), and
-- cuts the link's expiry to that invitation's. The press, the read, the
-- opening, the seal, the stash and the confirmation admit an invitation link
-- only while that one invitation is live, or after it was accepted by the
-- link's recipient since the link was issued
-- (private.bound_invitation_admits_link). The older issuance,
-- tenant_guard.issue_protected_link, no longer issues invitation links: one it
-- issued would name no invitation and be refused.
--
-- Item 43. public.extend_link_issuance_lease locks the lease's row, then reads
-- clock_timestamp(), so a lease that expired while the lock was waited for is
-- not extended.
--
-- Item 44. A registration link is refused at the press, the redemption and the
-- seal, and at the read and the opening of a landing not yet stashed, once its
-- login no longer awaits confirmation. A stashed landing (seal version 3) is
-- still read, opened and pressed again: the provider confirmed the login when
-- the landing step redeemed its token.
--
-- Item 45. tenant_guard.confirm_protected_landing refuses a landing with no
-- seal.
--
-- Change of e-mail (ruling D3). public.issue_address_change advances the
-- login's link epoch, so every earlier link of the login ends (rule 3), and
-- issues two links on the login's own surface name: one of kind
-- address_change_current to the login's address and one of kind
-- address_change_new to the new address, both for that login, with one
-- request in private.login_address_changes naming both addresses. It issues
-- only for a member the surface admits (private.address_change_admits: an
-- active membership whose role is the surface's, staff, missionary or donor,
-- in an active organization, and no platform operator), and never to the
-- login's own address. When the login's epoch is no longer the one its
-- request read before the password check (p_expected_epoch, compared under
-- the epoch lock), it issues nothing, advances nothing and answers
-- {issued: false}: a password change or a recovery that completed in between
-- has ended that request before its links exist (rule 3).
-- public.login_link_epoch reads that epoch, for service_role alone. The new
-- address's link is issued ended (status 'replaced', with no seal, so nothing
-- can press it and the request never completes) when the caller says it is not
-- to be mailed (a hard-suppressed address) or another login's live request
-- names that address; the answer says only whether to mail it (deliver_new),
-- and the current address's link is issued alike in every case (rule 4).
-- Only a live request holds an address: a link that has expired, whose epoch
-- has ended, whose name is gone or whose login the surface no longer admits
-- holds nothing. Under the issue's row locks it retires (status 'replaced')
-- such stale address_change_new links of other logins for the new address,
-- every live-status address_change_current link of another login for the
-- caller's own address (that address is now the caller's), and the login's
-- own earlier address-change links, so the live index names only live
-- requests and no leftover row fails or skips an issue.
-- The request records the address its current link was sent to, and the
-- 'ready' answer names it (old_email): the notice of a change goes there.
-- public.admit_link_recipient answers the same admission for the
-- address-change kinds, so the request route refuses a person the surface does
-- not admit before it issues anything.
-- public.record_address_change takes a pressed landing of either link, in
-- either order, from the login it was issued for, while the request's epoch is
-- the login's: it lands that link and records its side. The second side's
-- record marks the request used ('recorded') in the same statement and answers
-- 'ready' with that request's new address; a landing of a request already
-- 'recorded' answers 'ready' again, so a provider failure after the record is
-- finished by pressing again. When the new address already has a login, the
-- second record ends the request as 'declined' instead and nothing changes
-- (rule 4). public.finish_address_change marks a 'recorded' request 'applied'
-- (and advances the epoch) or 'declined'. Only the landing that holds the
-- request's link calls them, and no call here sets an address: the provider
-- does, from one function (rule 2).
--
-- Lock order, for every command that takes a login's link rows and its epoch
-- lock (the advisory lock of private.advance_login_link_epoch): the link rows
-- first, then the epoch lock; the login's request rows in
-- private.login_address_changes and its epoch row are touched only under that
-- lock. issue_address_change takes its login's issue lock (an advisory lock
-- no other command takes), then every link row it may retire, in id order,
-- then the epoch lock, under which it compares and advances the epoch; record_address_change, finish_address_change
-- and consume_protected_landing lock their one link before the epoch lock. No
-- command takes the epoch lock and then waits for a link row, so no pair of
-- them can end in 40P01.
--
-- 20261129080000's calls keep their signatures for the build that runs during
-- the release; the ones replaced here gain checks and lose none, except that
-- tenant_guard.issue_protected_link stops issuing invitation links and the
-- press answers the recipient's login with a sealable or resumed link.
--
-- Locks: ADD COLUMN and the foreign key take ACCESS EXCLUSIVE on
-- public.protected_action_links and SHARE ROW EXCLUSIVE on
-- public.membership_invitations; CREATE TABLE references public.tenants,
-- auth.users and public.protected_action_links; CREATE OR REPLACE takes each
-- replaced function's object lock; the schema grant on tenant_guard rewrites
-- its catalog row; the INSERT into public.field_policies takes ROW EXCLUSIVE
-- on it. lock_timeout = '5s' stops a run rather than let it queue behind them.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at its first statement (ADD COLUMN invitation_id, 42701), rolling back.
-- This file has committed when this read-only check is true:
-- SELECT to_regprocedure('public.finish_address_change(text,text,bytea,bigint,text,uuid,uuid,boolean)')
-- IS NOT NULL. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20261130030000.
--
-- Down (only after the build that calls them is rolled back; in one
-- transaction): DROP FUNCTION public.finish_address_change(text, text, bytea,
-- bigint, text, uuid, uuid, boolean), public.record_address_change(text, text,
-- bytea, bigint, text, uuid), public.issue_address_change(bigint, text, uuid,
-- text, text, text, bytea, bytea, text, bytea, bytea, integer, boolean,
-- bigint), public.login_link_epoch(uuid),
-- public.issue_invitation_link(bigint, text, uuid, text, text, text, bytea,
-- bytea, integer),
-- private.finish_address_change_request(uuid, uuid, uuid, boolean,
-- timestamptz), private.record_address_change_side(uuid, text, uuid, bigint,
-- timestamptz), private.open_address_change(uuid, uuid, text, text, bigint,
-- uuid, uuid), private.address_change_admits(uuid, uuid, text),
-- private.bound_invitation_admits_link(uuid, uuid, text, text, uuid,
-- timestamptz);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION tenant_guard.finish_address_change(uuid, text, text, bytea,
-- bigint, text, uuid, uuid, boolean), tenant_guard.record_address_change(uuid,
-- text, text, bytea, bigint, text, uuid), tenant_guard.issue_address_change(uuid,
-- bigint, text, uuid, text, text, text, bytea, bytea, text, bytea, bytea,
-- integer, boolean, bigint), tenant_guard.issue_invitation_link(uuid, bigint, text, uuid,
-- text, text, text, bytea, bytea, integer);
-- RESET ROLE; DROP TABLE private.login_address_changes; DELETE the
-- address-change links (kinds 'address_change_current' and
-- 'address_change_new') and the invitation links; then CREATE OR REPLACE
-- public.extend_link_issuance_lease, tenant_guard.issue_protected_link,
-- tenant_guard.admit_link_recipient,
-- tenant_guard.press_protected_link, tenant_guard.redeem_protected_link,
-- tenant_guard.seal_protected_landing, tenant_guard.read_protected_landing,
-- tenant_guard.open_protected_landing,
-- tenant_guard.stash_protected_landing_session and
-- tenant_guard.confirm_protected_landing with their text in
-- 20261129080000_n4_2b_doorway_hardening_and_producers.sql (as tenant_guard for
-- the guard's, under SET LOCAL ROLE tenant_guard with GRANT CREATE ON SCHEMA
-- tenant_guard TO tenant_guard before and REVOKE after); DELETE the
-- field_policies rows of protected_action_links.invitation_id; ALTER TABLE
-- public.protected_action_links DROP COLUMN invitation_id; then NOTIFY pgrst,
-- 'reload schema'.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.protected_action_links
  ADD COLUMN invitation_id UUID,
  ADD CONSTRAINT protected_action_links_invitation_fkey
    FOREIGN KEY (tenant_id, invitation_id)
    REFERENCES public.membership_invitations (tenant_id, id) ON DELETE CASCADE;

CREATE INDEX protected_action_links_invitation_idx
  ON public.protected_action_links (tenant_id, invitation_id)
  WHERE invitation_id IS NOT NULL;

CREATE TABLE private.login_address_changes (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid()
    CONSTRAINT login_address_changes_pkey PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  current_email_normalized TEXT NOT NULL
    CONSTRAINT login_address_changes_current_email_check
      CHECK (current_email_normalized <> '' AND pg_catalog.char_length(current_email_normalized) <= 320),
  new_email_normalized TEXT NOT NULL
    CONSTRAINT login_address_changes_email_check
      CHECK (new_email_normalized <> '' AND pg_catalog.char_length(new_email_normalized) <= 320),
  recipient_epoch BIGINT NOT NULL,
  current_link_id UUID NOT NULL
    CONSTRAINT login_address_changes_current_link_key UNIQUE
    REFERENCES public.protected_action_links (id) ON DELETE CASCADE,
  new_link_id UUID NOT NULL
    CONSTRAINT login_address_changes_new_link_key UNIQUE
    REFERENCES public.protected_action_links (id) ON DELETE CASCADE,
  current_recorded_at TIMESTAMPTZ,
  new_recorded_at TIMESTAMPTZ,
  status TEXT NOT NULL
    CONSTRAINT login_address_changes_status_check
      CHECK (status IN ('pending', 'recorded', 'applied', 'declined', 'ended')),
  recorded_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT login_address_changes_record_check
    CHECK (status NOT IN ('recorded', 'applied')
           OR (current_recorded_at IS NOT NULL AND new_recorded_at IS NOT NULL AND recorded_at IS NOT NULL))
);

CREATE INDEX login_address_changes_user_idx
  ON private.login_address_changes (user_id) WHERE status IN ('pending', 'recorded');

ALTER TABLE private.login_address_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.login_address_changes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.login_address_changes FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.bound_invitation_admits_link(
  p_tenant_id UUID,
  p_invitation_id UUID,
  p_surface TEXT,
  p_email TEXT,
  p_user_id UUID,
  p_since TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_invitation_id IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.membership_invitations AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.id = p_invitation_id
       AND i.email_normalized = public.normalize_email(p_email)
       AND i.delivery_mode = 'email'
       AND i.role::TEXT = CASE p_surface
                            WHEN 'staff' THEN 'staff'
                            WHEN 'missionary' THEN 'missionary'
                          END
       AND ((i.status = 'issued' AND i.expires_at > pg_catalog.clock_timestamp())
            OR (i.status = 'accepted'
                AND i.accepted_by = p_user_id
                AND i.accepted_at >= p_since)));
$$;

ALTER FUNCTION private.bound_invitation_admits_link(UUID, UUID, TEXT, TEXT, UUID, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bound_invitation_admits_link(UUID, UUID, TEXT, TEXT, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bound_invitation_admits_link(UUID, UUID, TEXT, TEXT, UUID, TIMESTAMPTZ) TO tenant_guard;

CREATE FUNCTION private.address_change_admits(p_tenant_id UUID, p_user_id UUID, p_surface TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.recovery_recipient_eligible(p_tenant_id, p_user_id)
     AND EXISTS (
           SELECT 1 FROM public.tenants AS t
            WHERE t.id = p_tenant_id AND t.status = 'active')
     AND EXISTS (
           SELECT 1 FROM authz.memberships AS m
            WHERE m.tenant_id = p_tenant_id
              AND m.user_id = p_user_id
              AND m.is_active
              AND m.revoked_at IS NULL
              AND m.role::TEXT = CASE p_surface
                                   WHEN 'staff' THEN 'staff'
                                   WHEN 'missionary' THEN 'missionary'
                                   WHEN 'donor_account' THEN 'donor'
                                 END);
$$;

ALTER FUNCTION private.address_change_admits(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.address_change_admits(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.address_change_admits(UUID, UUID, TEXT) TO tenant_guard;

CREATE FUNCTION private.open_address_change(
  p_tenant_id UUID,
  p_user_id UUID,
  p_current_email TEXT,
  p_new_email TEXT,
  p_epoch BIGINT,
  p_current_link_id UUID,
  p_new_link_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id UUID;
BEGIN
  UPDATE private.login_address_changes AS c
     SET status = 'ended', finished_at = pg_catalog.clock_timestamp()
   WHERE c.user_id = p_user_id AND c.status IN ('pending', 'recorded');
  INSERT INTO private.login_address_changes (
    tenant_id, user_id, current_email_normalized, new_email_normalized, recipient_epoch,
    current_link_id, new_link_id, status
  ) VALUES (
    p_tenant_id, p_user_id, p_current_email, p_new_email, p_epoch,
    p_current_link_id, p_new_link_id, 'pending'
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

ALTER FUNCTION private.open_address_change(UUID, UUID, TEXT, TEXT, BIGINT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.open_address_change(UUID, UUID, TEXT, TEXT, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.open_address_change(UUID, UUID, TEXT, TEXT, BIGINT, UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.record_address_change_side(
  p_link_id UUID,
  p_kind TEXT,
  p_user_id UUID,
  p_epoch BIGINT,
  p_now TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_change private.login_address_changes;
BEGIN
  SELECT c.* INTO v_change
    FROM private.login_address_changes AS c
   WHERE (p_kind = 'address_change_current' AND c.current_link_id = p_link_id)
      OR (p_kind = 'address_change_new' AND c.new_link_id = p_link_id)
   FOR UPDATE;
  IF v_change.id IS NULL
     OR v_change.user_id IS DISTINCT FROM p_user_id
     OR v_change.recipient_epoch IS DISTINCT FROM p_epoch THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  IF v_change.status = 'recorded' THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'ready', 'request_id', v_change.id, 'new_email', v_change.new_email_normalized,
      'old_email', v_change.current_email_normalized);
  END IF;
  IF v_change.status <> 'pending' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  UPDATE private.login_address_changes AS c
     SET current_recorded_at = CASE WHEN p_kind = 'address_change_current'
                                    THEN COALESCE(c.current_recorded_at, p_now)
                                    ELSE c.current_recorded_at END,
         new_recorded_at = CASE WHEN p_kind = 'address_change_new'
                                THEN COALESCE(c.new_recorded_at, p_now)
                                ELSE c.new_recorded_at END
   WHERE c.id = v_change.id
  RETURNING c.* INTO v_change;

  IF v_change.current_recorded_at IS NULL OR v_change.new_recorded_at IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'waiting');
  END IF;

  IF EXISTS (
       SELECT 1 FROM auth.users AS u
        WHERE u.email = v_change.new_email_normalized AND u.id <> v_change.user_id) THEN
    UPDATE private.login_address_changes AS c
       SET status = 'declined', recorded_at = p_now, finished_at = p_now
     WHERE c.id = v_change.id;
    RETURN pg_catalog.jsonb_build_object('status', 'declined');
  END IF;

  UPDATE private.login_address_changes AS c
     SET status = 'recorded', recorded_at = p_now
   WHERE c.id = v_change.id;
  RETURN pg_catalog.jsonb_build_object(
    'status', 'ready', 'request_id', v_change.id, 'new_email', v_change.new_email_normalized,
    'old_email', v_change.current_email_normalized);
END;
$$;

ALTER FUNCTION private.record_address_change_side(UUID, TEXT, UUID, BIGINT, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.record_address_change_side(UUID, TEXT, UUID, BIGINT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.record_address_change_side(UUID, TEXT, UUID, BIGINT, TIMESTAMPTZ) TO tenant_guard;

CREATE FUNCTION private.finish_address_change_request(
  p_link_id UUID,
  p_request_id UUID,
  p_user_id UUID,
  p_applied BOOLEAN,
  p_now TIMESTAMPTZ
)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_change private.login_address_changes;
BEGIN
  SELECT c.* INTO v_change
    FROM private.login_address_changes AS c
   WHERE c.id = p_request_id
     AND (c.current_link_id = p_link_id OR c.new_link_id = p_link_id)
   FOR UPDATE;
  IF v_change.id IS NULL OR v_change.user_id IS DISTINCT FROM p_user_id OR p_applied IS NULL THEN
    RETURN 'refused';
  END IF;
  IF v_change.status = 'applied' AND p_applied THEN
    RETURN 'already';
  END IF;
  IF v_change.status <> 'recorded' THEN
    RETURN 'refused';
  END IF;
  UPDATE private.login_address_changes AS c
     SET status = CASE WHEN p_applied THEN 'applied' ELSE 'declined' END,
         finished_at = p_now
   WHERE c.id = v_change.id;
  RETURN CASE WHEN p_applied THEN 'applied' ELSE 'declined' END;
END;
$$;

ALTER FUNCTION private.finish_address_change_request(UUID, UUID, UUID, BOOLEAN, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.finish_address_change_request(UUID, UUID, UUID, BOOLEAN, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.finish_address_change_request(UUID, UUID, UUID, BOOLEAN, TIMESTAMPTZ) TO tenant_guard;

CREATE OR REPLACE FUNCTION public.extend_link_issuance_lease(p_account TEXT, p_token UUID, p_seconds INTEGER)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_digest TEXT;
  v_lease private.link_issuance_leases;
  v_now TIMESTAMPTZ;
BEGIN
  IF p_seconds IS NULL OR p_seconds NOT BETWEEN 1 AND 300 THEN
    RETURN false;
  END IF;
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(public.normalize_email(p_account), 'UTF8')), 'hex');
  SELECT l.* INTO v_lease
    FROM private.link_issuance_leases AS l
   WHERE l.account_digest = v_digest
   FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_lease.account_digest IS NULL
     OR v_lease.token IS DISTINCT FROM p_token
     OR v_lease.expires_at <= v_now THEN
    RETURN false;
  END IF;
  UPDATE private.link_issuance_leases AS l
     SET expires_at = v_now + pg_catalog.make_interval(secs => p_seconds)
   WHERE l.account_digest = v_digest AND l.token = p_token;
  RETURN true;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.issue_protected_link(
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
  v_recipient UUID;
  v_epoch BIGINT;
  v_expires TIMESTAMPTZ;
  v_allowed BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_host := private.protected_link_host(p_tenant_id, p_name_generation, p_surface);
  v_email := public.normalize_email(p_recipient_email);
  v_recipient := p_recipient_user_id;
  IF v_host IS NULL
     OR v_email IS NULL
     OR v_recipient IS NULL
     OR p_sealed_credential IS NULL
     OR p_lifetime_seconds IS NULL
     OR p_lifetime_seconds NOT BETWEEN 60 AND 3600
     OR private.login_by_email(v_email) IS DISTINCT FROM v_recipient THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  v_expires := pg_catalog.now() + pg_catalog.make_interval(secs => p_lifetime_seconds);
  v_allowed := CASE p_kind
    WHEN 'recovery' THEN private.recovery_recipient_eligible(p_tenant_id, v_recipient)
    WHEN 'registration' THEN p_surface = 'donor_account'
                             AND private.login_awaits_confirmation(v_recipient)
    ELSE false
  END;
  IF v_allowed IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;

  v_epoch := private.login_link_epoch(v_recipient);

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
    p_tenant_id, p_kind, p_surface, v_host, p_name_generation, v_recipient,
    v_email, v_epoch, p_selector,
    1, p_verifier_digest, 1, p_sealed_credential,
    v_expires, 'issued'
  );

  RETURN pg_catalog.jsonb_build_object('issued', true, 'host', v_host, 'expires_at', v_expires);
END;
$$;

CREATE FUNCTION tenant_guard.issue_invitation_link(
  p_tenant_id UUID,
  p_name_generation BIGINT,
  p_surface TEXT,
  p_recipient_user_id UUID,
  p_recipient_email TEXT,
  p_invitation_selector TEXT,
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
  v_recipient UUID;
  v_epoch BIGINT;
  v_expires TIMESTAMPTZ;
  v_invitation_id UUID;
  v_invitation_expires TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_host := private.protected_link_host(p_tenant_id, p_name_generation, p_surface);
  v_email := public.normalize_email(p_recipient_email);
  v_recipient := p_recipient_user_id;
  IF v_recipient IS NULL AND v_email IS NOT NULL THEN
    v_recipient := private.login_by_email(v_email);
  END IF;
  IF v_host IS NULL
     OR p_surface NOT IN ('staff', 'missionary')
     OR v_email IS NULL
     OR v_recipient IS NULL
     OR p_invitation_selector IS NULL
     OR p_sealed_credential IS NULL
     OR p_lifetime_seconds IS NULL
     OR p_lifetime_seconds NOT BETWEEN 60 AND 604800
     OR private.login_by_email(v_email) IS DISTINCT FROM v_recipient THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;

  SELECT i.id, i.expires_at INTO v_invitation_id, v_invitation_expires
    FROM public.membership_invitations AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.selector = p_invitation_selector
     AND i.email_normalized = v_email
     AND i.status = 'issued'
     AND i.delivery_mode = 'email'
     AND i.expires_at > pg_catalog.now()
     AND i.role::TEXT = p_surface;
  v_expires := LEAST(pg_catalog.now() + pg_catalog.make_interval(secs => p_lifetime_seconds),
                     v_invitation_expires);
  IF v_invitation_id IS NULL OR v_expires < pg_catalog.now() + INTERVAL '60 seconds' THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;

  v_epoch := private.login_link_epoch(v_recipient);

  UPDATE public.protected_action_links AS l
     SET status = 'replaced',
         ended_at = pg_catalog.now(),
         sealed_credential = NULL,
         seal_version = NULL
   WHERE l.tenant_id = p_tenant_id
     AND l.kind = 'invitation'
     AND l.recipient_email_normalized = v_email
     AND l.status IN ('issued', 'redeemed', 'opened');

  INSERT INTO public.protected_action_links (
    tenant_id, kind, surface, host, name_generation, recipient_user_id,
    recipient_email_normalized, recipient_epoch, selector,
    verifier_digest_version, verifier_digest, seal_version, sealed_credential,
    expires_at, status, invitation_id
  ) VALUES (
    p_tenant_id, 'invitation', p_surface, v_host, p_name_generation, v_recipient,
    v_email, v_epoch, p_selector,
    1, p_verifier_digest, 1, p_sealed_credential,
    v_expires, 'issued', v_invitation_id
  );

  RETURN pg_catalog.jsonb_build_object('issued', true, 'host', v_host, 'expires_at', v_expires);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.admit_link_recipient(
  p_tenant_id UUID,
  p_name_generation BIGINT,
  p_surface TEXT,
  p_kind TEXT,
  p_email TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user UUID;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF private.protected_link_host(p_tenant_id, p_name_generation, p_surface) IS NULL THEN
    RETURN false;
  END IF;
  v_user := private.login_by_email(p_email);
  IF p_kind = 'recovery' THEN
    RETURN private.recovery_recipient_eligible(p_tenant_id, v_user);
  END IF;
  IF p_kind = 'registration' THEN
    RETURN p_surface = 'donor_account'
       AND public.normalize_email(p_email) IS NOT NULL
       AND (v_user IS NULL OR private.login_awaits_confirmation(v_user));
  END IF;
  IF p_kind = 'invitation' THEN
    RETURN p_surface IN ('staff', 'missionary')
       AND private.live_invitation_expiry(p_tenant_id, p_surface, p_email) IS NOT NULL;
  END IF;
  IF p_kind IN ('address_change_current', 'address_change_new') THEN
    RETURN COALESCE(private.address_change_admits(p_tenant_id, v_user, p_surface), false);
  END IF;
  RETURN false;
END;
$$;

CREATE FUNCTION tenant_guard.issue_address_change(
  p_tenant_id UUID,
  p_name_generation BIGINT,
  p_surface TEXT,
  p_user_id UUID,
  p_current_email TEXT,
  p_new_email TEXT,
  p_current_selector TEXT,
  p_current_verifier_digest BYTEA,
  p_current_sealed BYTEA,
  p_new_selector TEXT,
  p_new_verifier_digest BYTEA,
  p_new_sealed BYTEA,
  p_lifetime_seconds INTEGER,
  p_deliver_new BOOLEAN,
  p_expected_epoch BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_host TEXT;
  v_current TEXT;
  v_new TEXT;
  v_epoch BIGINT;
  v_now TIMESTAMPTZ;
  v_expires TIMESTAMPTZ;
  v_current_link UUID;
  v_new_link UUID;
  v_deliver BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_host := private.protected_link_host(p_tenant_id, p_name_generation, p_surface);
  v_current := public.normalize_email(p_current_email);
  v_new := public.normalize_email(p_new_email);
  IF v_host IS NULL
     OR p_user_id IS NULL
     OR v_current IS NULL
     OR v_new IS NULL
     OR v_new = v_current
     OR pg_catalog.char_length(v_new) > 320
     OR p_current_sealed IS NULL
     OR p_new_sealed IS NULL
     OR p_current_selector IS NOT DISTINCT FROM p_new_selector
     OR p_lifetime_seconds IS NULL
     OR p_lifetime_seconds NOT BETWEEN 60 AND 3600
     OR p_deliver_new IS NULL
     OR p_expected_epoch IS NULL
     OR private.login_by_email(v_current) IS DISTINCT FROM p_user_id
     OR NOT private.address_change_admits(p_tenant_id, p_user_id, p_surface) THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('asym-address-change-issue:' || p_user_id::TEXT, 0));
  PERFORM 1
     FROM public.protected_action_links AS l
    WHERE l.tenant_id = p_tenant_id
      AND l.status IN ('issued', 'redeemed', 'opened')
      AND ((l.kind IN ('address_change_current', 'address_change_new') AND l.recipient_user_id = p_user_id)
           OR (l.kind = 'address_change_current' AND l.recipient_email_normalized = v_current)
           OR (l.kind = 'address_change_new' AND l.recipient_email_normalized = v_new))
    ORDER BY l.id
      FOR UPDATE;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('asym-login-link-epoch:' || p_user_id::TEXT, 0));
  IF private.login_link_epoch(p_user_id) IS DISTINCT FROM p_expected_epoch THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  v_epoch := private.advance_login_link_epoch(p_user_id);
  v_now := pg_catalog.clock_timestamp();

  UPDATE public.protected_action_links AS l
     SET status = 'replaced',
         ended_at = v_now,
         sealed_credential = NULL,
         seal_version = NULL
   WHERE l.tenant_id = p_tenant_id
     AND l.status IN ('issued', 'redeemed', 'opened')
     AND ((l.kind IN ('address_change_current', 'address_change_new') AND l.recipient_user_id = p_user_id)
          OR (l.kind = 'address_change_current' AND l.recipient_email_normalized = v_current)
          OR (l.kind = 'address_change_new'
              AND l.recipient_email_normalized = v_new
              AND (l.recipient_user_id IS NULL
                   OR private.login_link_epoch(l.recipient_user_id) IS DISTINCT FROM l.recipient_epoch
                   OR COALESCE(CASE WHEN l.status = 'issued' THEN l.expires_at ELSE l.landing_expires_at END,
                               '-infinity'::TIMESTAMPTZ) < v_now + INTERVAL '1 second'
                   OR private.protected_link_host(p_tenant_id, l.name_generation, l.surface) IS NULL
                   OR NOT private.address_change_admits(p_tenant_id, l.recipient_user_id, l.surface))));

  v_expires := pg_catalog.now() + pg_catalog.make_interval(secs => p_lifetime_seconds);

  INSERT INTO public.protected_action_links (
    tenant_id, kind, surface, host, name_generation, recipient_user_id,
    recipient_email_normalized, recipient_epoch, selector,
    verifier_digest_version, verifier_digest, seal_version, sealed_credential,
    expires_at, status
  ) VALUES (
    p_tenant_id, 'address_change_current', p_surface, v_host, p_name_generation, p_user_id,
    v_current, v_epoch, p_current_selector,
    1, p_current_verifier_digest, 1, p_current_sealed,
    v_expires, 'issued'
  )
  RETURNING id INTO v_current_link;

  v_deliver := p_deliver_new;
  IF v_deliver THEN
    INSERT INTO public.protected_action_links (
      tenant_id, kind, surface, host, name_generation, recipient_user_id,
      recipient_email_normalized, recipient_epoch, selector,
      verifier_digest_version, verifier_digest, seal_version, sealed_credential,
      expires_at, status
    ) VALUES (
      p_tenant_id, 'address_change_new', p_surface, v_host, p_name_generation, p_user_id,
      v_new, v_epoch, p_new_selector,
      1, p_new_verifier_digest, 1, p_new_sealed,
      v_expires, 'issued'
    )
    ON CONFLICT (tenant_id, kind, recipient_email_normalized)
      WHERE status IN ('issued', 'redeemed', 'opened')
      DO NOTHING
    RETURNING id INTO v_new_link;
    v_deliver := v_new_link IS NOT NULL;
  END IF;
  IF NOT v_deliver THEN
    INSERT INTO public.protected_action_links (
      tenant_id, kind, surface, host, name_generation, recipient_user_id,
      recipient_email_normalized, recipient_epoch, selector,
      verifier_digest_version, verifier_digest, expires_at, status, ended_at
    ) VALUES (
      p_tenant_id, 'address_change_new', p_surface, v_host, p_name_generation, p_user_id,
      v_new, v_epoch, p_new_selector,
      1, p_new_verifier_digest, v_expires, 'replaced', v_now
    )
    RETURNING id INTO v_new_link;
  END IF;

  PERFORM private.open_address_change(
    p_tenant_id, p_user_id, v_current, v_new, v_epoch, v_current_link, v_new_link);

  RETURN pg_catalog.jsonb_build_object(
    'issued', true, 'host', v_host, 'expires_at', v_expires, 'deliver_new', v_deliver);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.press_protected_link(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_verifier_digest BYTEA,
  p_name_generation BIGINT,
  p_existing_landing_digest BYTEA,
  p_new_landing_digest BYTEA,
  p_landing_sealed BYTEA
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
  v_now TIMESTAMPTZ;
  v_landing_expires TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR NOT private.digests_equal(v_link.verifier_digest, p_verifier_digest)
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.surface IS DISTINCT FROM p_surface THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  v_live := private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NOT NULL
            AND private.login_link_epoch(v_link.recipient_user_id) = v_link.recipient_epoch
            AND (v_link.kind <> 'recovery'
                 OR private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
            AND (v_link.kind NOT IN ('address_change_current', 'address_change_new')
                 OR private.address_change_admits(p_tenant_id, v_link.recipient_user_id, v_link.surface))
            AND (v_link.kind <> 'invitation'
                 OR private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
                      v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at))
            AND (v_link.kind <> 'registration'
                 OR private.login_awaits_confirmation(v_link.recipient_user_id)
                 OR (v_link.status IN ('redeemed', 'opened') AND v_link.seal_version = 3));

  IF v_link.status IN ('redeemed', 'opened') THEN
    IF NOT v_live OR v_link.landing_expires_at < v_now + INTERVAL '1 second' THEN
      RETURN pg_catalog.jsonb_build_object('status', 'refused');
    END IF;
    IF private.digests_equal(v_link.landing_digest, p_existing_landing_digest) THEN
      RETURN pg_catalog.jsonb_build_object(
        'status', 'resumed',
        'kind', v_link.kind,
        'surface', v_link.surface,
        'recipient_user_id', v_link.recipient_user_id,
        'landing_seconds', pg_catalog.floor(pg_catalog.date_part('epoch', v_link.landing_expires_at - v_now))::INTEGER
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object('status', 'replayed');
  END IF;
  IF v_link.status = 'landed' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'replayed');
  END IF;

  IF v_link.status <> 'issued'
     OR NOT v_live
     OR v_link.expires_at < v_now + INTERVAL '1 second'
     OR v_link.seal_version IS DISTINCT FROM 1
     OR p_new_landing_digest IS NULL
     OR pg_catalog.octet_length(p_new_landing_digest) <> 32
     OR p_new_landing_digest IS NOT DISTINCT FROM p_existing_landing_digest THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  IF p_landing_sealed IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'sealable',
      'kind', v_link.kind,
      'surface', v_link.surface,
      'recipient_user_id', v_link.recipient_user_id,
      'sealed_credential', pg_catalog.encode(v_link.sealed_credential, 'base64')
    );
  END IF;

  v_landing_expires := LEAST(v_link.expires_at, v_now + INTERVAL '15 minutes');
  UPDATE public.protected_action_links AS l
     SET status = 'redeemed',
         redeemed_at = v_now,
         seal_version = 2,
         sealed_credential = p_landing_sealed,
         landing_digest = p_new_landing_digest,
         landing_expires_at = v_landing_expires
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'redeemed',
    'kind', v_link.kind,
    'surface', v_link.surface,
    'landing_seconds', pg_catalog.floor(pg_catalog.date_part('epoch', v_landing_expires - v_now))::INTEGER
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.redeem_protected_link(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_verifier_digest BYTEA,
  p_name_generation BIGINT,
  p_existing_landing_digest BYTEA,
  p_new_landing_digest BYTEA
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
  v_now TIMESTAMPTZ;
  v_landing_expires TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR NOT private.digests_equal(v_link.verifier_digest, p_verifier_digest)
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IN ('address_change_current', 'address_change_new') THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  v_live := private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NOT NULL
            AND private.login_link_epoch(v_link.recipient_user_id) = v_link.recipient_epoch
            AND (v_link.kind <> 'recovery'
                 OR private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
            AND (v_link.kind <> 'invitation'
                 OR private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
                      v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at))
            AND (v_link.kind <> 'registration'
                 OR private.login_awaits_confirmation(v_link.recipient_user_id)
                 OR (v_link.status IN ('redeemed', 'opened') AND v_link.seal_version = 3));

  IF v_link.status IN ('redeemed', 'opened') THEN
    IF NOT v_live OR v_link.landing_expires_at < v_now + INTERVAL '1 second' THEN
      RETURN pg_catalog.jsonb_build_object('status', 'refused');
    END IF;
    IF private.digests_equal(v_link.landing_digest, p_existing_landing_digest) THEN
      RETURN pg_catalog.jsonb_build_object(
        'status', 'resumed',
        'kind', v_link.kind,
        'surface', v_link.surface,
        'landing_seconds', pg_catalog.floor(pg_catalog.date_part('epoch', v_link.landing_expires_at - v_now))::INTEGER
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object('status', 'replayed');
  END IF;
  IF v_link.status = 'landed' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'replayed');
  END IF;

  IF v_link.status <> 'issued'
     OR NOT v_live
     OR v_link.expires_at < v_now + INTERVAL '1 second'
     OR p_new_landing_digest IS NULL
     OR pg_catalog.octet_length(p_new_landing_digest) <> 32
     OR p_new_landing_digest IS NOT DISTINCT FROM p_existing_landing_digest THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  v_landing_expires := LEAST(v_link.expires_at, v_now + INTERVAL '15 minutes');
  UPDATE public.protected_action_links AS l
     SET status = 'redeemed',
         redeemed_at = v_now,
         sealed_credential = NULL,
         seal_version = NULL,
         landing_digest = p_new_landing_digest,
         landing_expires_at = v_landing_expires
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'redeemed',
    'kind', v_link.kind,
    'surface', v_link.surface,
    'sealed_credential', pg_catalog.encode(v_link.sealed_credential, 'base64'),
    'landing_seconds', pg_catalog.floor(pg_catalog.date_part('epoch', v_landing_expires - v_now))::INTEGER
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.seal_protected_landing(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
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
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.status <> 'redeemed'
     OR v_link.sealed_credential IS NOT NULL
     OR p_sealed_credential IS NULL
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at))
     OR (v_link.kind = 'registration'
         AND NOT private.login_awaits_confirmation(v_link.recipient_user_id)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  UPDATE public.protected_action_links AS l
     SET seal_version = 2, sealed_credential = p_sealed_credential
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  RETURN pg_catalog.jsonb_build_object('status', 'sealed');
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_protected_landing(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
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
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.status NOT IN ('redeemed', 'opened', 'landed')
     OR (v_link.status = 'landed'
         AND v_link.kind NOT IN ('address_change_current', 'address_change_new'))
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind IN ('address_change_current', 'address_change_new')
         AND NOT private.address_change_admits(p_tenant_id, v_link.recipient_user_id, v_link.surface))
     OR (v_link.kind = 'invitation'
         AND NOT private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at))
     OR (v_link.kind = 'registration'
         AND v_link.status = 'redeemed'
         AND v_link.seal_version IS DISTINCT FROM 3
         AND NOT private.login_awaits_confirmation(v_link.recipient_user_id)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'status', 'live', 'state', v_link.status, 'kind', v_link.kind, 'surface', v_link.surface
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.open_protected_landing(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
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
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.status NOT IN ('redeemed', 'opened')
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at))
     OR (v_link.kind = 'registration'
         AND v_link.status = 'redeemed'
         AND v_link.seal_version IS DISTINCT FROM 3
         AND NOT private.login_awaits_confirmation(v_link.recipient_user_id)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  IF v_link.status = 'opened' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'open', 'recipient_user_id', v_link.recipient_user_id);
  END IF;
  IF v_link.seal_version = 3 THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'session',
      'recipient_user_id', v_link.recipient_user_id,
      'sealed_credential', pg_catalog.encode(v_link.sealed_credential, 'base64')
    );
  END IF;
  IF v_link.seal_version IS DISTINCT FROM 2 THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'status', 'sealed',
    'recipient_user_id', v_link.recipient_user_id,
    'awaits_confirmation', private.login_awaits_confirmation(v_link.recipient_user_id),
    'sealed_credential', pg_catalog.encode(v_link.sealed_credential, 'base64')
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.stash_protected_landing_session(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT,
  p_recipient_user_id UUID,
  p_sealed_session BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.status <> 'redeemed'
     OR v_link.seal_version IS DISTINCT FROM 2
     OR p_sealed_session IS NULL
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  UPDATE public.protected_action_links AS l
     SET seal_version = 3, sealed_credential = p_sealed_session
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  RETURN pg_catalog.jsonb_build_object('status', 'stashed');
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.confirm_protected_landing(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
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
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.status <> 'redeemed'
     OR v_link.seal_version IS NULL
     OR v_link.seal_version NOT IN (2, 3)
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  UPDATE public.protected_action_links AS l
     SET status = 'opened',
         opened_at = v_now,
         sealed_credential = NULL,
         seal_version = NULL
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  RETURN pg_catalog.jsonb_build_object('status', 'opened');
END;
$$;

CREATE FUNCTION tenant_guard.record_address_change(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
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
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  IF v_link.id IS NOT NULL AND v_link.recipient_user_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('asym-login-link-epoch:' || v_link.recipient_user_id::TEXT, 0));
  END IF;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.kind NOT IN ('address_change_current', 'address_change_new')
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR NOT (v_link.status = 'landed' OR (v_link.status = 'redeemed' AND v_link.seal_version = 2))
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR NOT private.address_change_admits(p_tenant_id, v_link.recipient_user_id, v_link.surface)
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  IF v_link.status = 'redeemed' THEN
    UPDATE public.protected_action_links AS l
       SET status = 'landed',
           opened_at = v_now,
           landed_at = v_now,
           ended_at = v_now,
           sealed_credential = NULL,
           seal_version = NULL
     WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  END IF;
  RETURN private.record_address_change_side(
    v_link.id, v_link.kind, v_link.recipient_user_id, v_link.recipient_epoch, v_now);
END;
$$;

CREATE FUNCTION tenant_guard.finish_address_change(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT,
  p_recipient_user_id UUID,
  p_request_id UUID,
  p_applied BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_now TIMESTAMPTZ;
  v_outcome TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  IF v_link.id IS NOT NULL AND v_link.recipient_user_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('asym-login-link-epoch:' || v_link.recipient_user_id::TEXT, 0));
  END IF;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.kind NOT IN ('address_change_current', 'address_change_new')
     OR v_link.status <> 'landed'
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  v_outcome := private.finish_address_change_request(
    v_link.id, p_request_id, v_link.recipient_user_id, p_applied, v_now);
  IF v_outcome = 'applied' THEN
    PERFORM private.advance_login_link_epoch(v_link.recipient_user_id);
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'status', CASE v_outcome WHEN 'already' THEN 'applied' ELSE v_outcome END);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.issue_invitation_link(UUID, BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_invitation_link(UUID, BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.issue_address_change(UUID, BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, TEXT, BYTEA, BYTEA, INTEGER, BOOLEAN, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_address_change(UUID, BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, TEXT, BYTEA, BYTEA, INTEGER, BOOLEAN, BIGINT)
  TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.record_address_change(UUID, TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_address_change(UUID, TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID)
  TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.finish_address_change(UUID, TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.finish_address_change(UUID, TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID, UUID, BOOLEAN)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.issue_invitation_link(
  p_name_generation BIGINT,
  p_surface TEXT,
  p_recipient_user_id UUID,
  p_recipient_email TEXT,
  p_invitation_selector TEXT,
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
  RETURN tenant_guard.issue_invitation_link(
    v_tenant, p_name_generation, p_surface, p_recipient_user_id, p_recipient_email,
    p_invitation_selector, p_selector, p_verifier_digest, p_sealed_credential, p_lifetime_seconds
  );
END;
$$;

CREATE FUNCTION public.issue_address_change(
  p_name_generation BIGINT,
  p_surface TEXT,
  p_user_id UUID,
  p_current_email TEXT,
  p_new_email TEXT,
  p_current_selector TEXT,
  p_current_verifier_digest BYTEA,
  p_current_sealed BYTEA,
  p_new_selector TEXT,
  p_new_verifier_digest BYTEA,
  p_new_sealed BYTEA,
  p_lifetime_seconds INTEGER,
  p_deliver_new BOOLEAN,
  p_expected_epoch BIGINT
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
  RETURN tenant_guard.issue_address_change(
    v_tenant, p_name_generation, p_surface, p_user_id, p_current_email, p_new_email,
    p_current_selector, p_current_verifier_digest, p_current_sealed,
    p_new_selector, p_new_verifier_digest, p_new_sealed, p_lifetime_seconds, p_deliver_new,
    p_expected_epoch
  );
END;
$$;

CREATE FUNCTION public.record_address_change(
  p_selector TEXT,
  p_surface TEXT,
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
  SELECT l.tenant_id INTO v_tenant FROM public.protected_action_links AS l WHERE l.selector = p_selector;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN tenant_guard.record_address_change(
    v_tenant, p_selector, p_surface, p_landing_digest, p_name_generation, p_kind, p_recipient_user_id
  );
END;
$$;

CREATE FUNCTION public.finish_address_change(
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT,
  p_recipient_user_id UUID,
  p_request_id UUID,
  p_applied BOOLEAN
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
  RETURN tenant_guard.finish_address_change(
    v_tenant, p_selector, p_surface, p_landing_digest, p_name_generation, p_kind,
    p_recipient_user_id, p_request_id, p_applied
  );
END;
$$;

CREATE FUNCTION public.login_link_epoch(p_user_id UUID)
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.login_link_epoch(p_user_id);
$$;

ALTER FUNCTION public.issue_invitation_link(BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_invitation_link(BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_invitation_link(BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  TO service_role;
ALTER FUNCTION public.issue_address_change(BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, TEXT, BYTEA, BYTEA, INTEGER, BOOLEAN, BIGINT)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_address_change(BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, TEXT, BYTEA, BYTEA, INTEGER, BOOLEAN, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_address_change(BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, TEXT, BYTEA, BYTEA, INTEGER, BOOLEAN, BIGINT)
  TO service_role;
ALTER FUNCTION public.record_address_change(TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_address_change(TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_address_change(TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID) TO service_role;
ALTER FUNCTION public.finish_address_change(TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID, UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finish_address_change(TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_address_change(TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID, UUID, BOOLEAN)
  TO service_role;
ALTER FUNCTION public.login_link_epoch(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.login_link_epoch(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.login_link_epoch(UUID) TO service_role;

INSERT INTO public.field_policies (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'protected_action_links', 'invitation_id', s.surface, false, false, false, 'internal'::public.field_sensitivity_category
FROM pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s(surface);

COMMIT;

NOTIFY pgrst, 'reload schema';
