-- AL-3339 / ISM-29. A monthly gift matched to a donor only by its email address keeps
-- needs_proof, and until now nothing cleared it (20270311020000). This adds the one-time
-- mailbox proof (target architecture, "A gift attributed by an email match"; ADR-0215). The
-- linked donor asks for a link. It goes only to the mailbox the gift was matched by, works
-- once, for 30 minutes, signed in as the login that asked, and clears needs_proof on that
-- gift alone. Stopping such a gift still needs no proof. No application calls these
-- commands yet.
--
-- The mailbox is worked out from the sealed intake contact as the reducer did it: the
-- giver's confirmed sign-in address, else the entered one. On the request, on issue and on
-- redemption the gift must still await proof; the login must be the gift's donor through
-- its account link and a live donor assignment, and not a platform operator; the donor must
-- not be archived and its address must still be that mailbox, at the same revision; the
-- login's confirmed address must be that mailbox, held by no other login; and an intake
-- actor must be that login. The organization must be active, also when the link is issued. A
-- failure answers only a refusal. The caller never names an address.
--
-- Adds:
-- 1. private.recurring_proofs: one row for each request. It holds digests of the mailbox
--    and of the token, never the address or the token. The token digest is cleared when the
--    row ends. Row security is forced; only tenant_guard reads or writes it.
-- 2. private.recurring_proof_target(uuid, uuid, uuid): the checks above.
-- 3. request_recurring_proof(uuid, uuid): the signed-in donor asks. At most 3 requests for a
--    gift in an hour, and 10 for a login in one organization in 24 hours.
-- 4. issue_recurring_proof_link(uuid, uuid, text, bytea, bytea, bytea, uuid), service_role:
--    gives the newest pending request its token and a protected link of kind
--    monthly_gift_proof, and replaces the earlier one for that mailbox in the organization,
--    also when it was for another gift.
-- 5. redeem_recurring_proof(uuid, text, text, bytea): spends the opened link and clears
--    needs_proof in one transaction. It attaches no provider customer and resolves no hold.
--
-- Replaces, for the new mail purpose auth_monthly_gift_proof (a login recipient, from an
-- auth request, with no gift):
-- 1. email_send_logs_purpose_check and email_send_logs_gateway_record_check, from
--    20261226020000, and communication_events_reason_check, from 20270268110000. They are
--    added NOT VALID; 20270357369100 validates them. Every row they allowed, they allow.
-- 2. private.record_mail_communication(), from 20270276070000 and 20270277040000. Its CASE
--    raises for a purpose it does not know, so without this no proof mail could be opened.
--    The mail is recorded as account_access, operational, like auth_recovery.
-- 3. tenant_guard.mail_gateway_anchors and public.mail_link_source_id(text, text), from
--    20261229010000, and private.require_mail_source(uuid, uuid, jsonb), from there and
--    20270121010000: they admit a link of the new kind while its proof is still issued to
--    that login.
-- The two functions with later changes are patched from the definition in the database, so
-- those changes stay. Owners, attributes and grants do not change.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on tenant_guard.mail_gateway_anchors, then on
-- public.email_send_logs, then on public.communication_events. Live mail takes the three in
-- that order: the anchored gateway reads the view (20261229010000), then writes the record,
-- whose trigger writes the history (20270312030000). Before them, SHARE ROW EXCLUSIVE on
-- public.tenants, auth.users and public.recurring_groups for the new foreign keys. Nothing is
-- scanned. Wait at most five seconds for each.
--
-- The running release calls none of the new commands, and every mail record it writes passes
-- the new checks.
--
-- Recovery. This file runs in one transaction. A second run fails at its first check
-- ("Unexpected definition of ...") and changes nothing. The check is true only once this
-- file has committed. Then follow docs/ops/release-job.md, "If the migration committed but
-- its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.redeem_recurring_proof(uuid,text,text,bytea)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357369000.
--
-- Grants: docs/security/function-execute-grants/al-3339-ism-29-monthly-gift-proof.md.
-- Down: rollback_20270357369000_al3339_monthly_gift_proof.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $check$
DECLARE
  v_expected record;
BEGIN
  FOR v_expected IN
    SELECT e.signature, e.digest
      FROM (VALUES
        ('private.record_mail_communication()', 'a13c24d530533099415f0020d83d9cb8'),
        ('private.require_mail_source(uuid,uuid,jsonb)', '2f2a0a2d880d9b7b8556ec64050855a5'),
        ('public.mail_link_source_id(text,text)', '352a46c3dba37aa253cf356121532d8b')
      ) AS e(signature, digest)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_expected.signature))
       IS DISTINCT FROM v_expected.digest THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_expected.signature;
    END IF;
  END LOOP;
END
$check$;

CREATE TABLE private.recurring_proofs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  group_id uuid NOT NULL,
  donor_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  mailbox_sha256 bytea NOT NULL CHECK (pg_catalog.octet_length(mailbox_sha256) = 32),
  email_revision bigint,
  token_sha256 bytea UNIQUE CHECK (token_sha256 IS NULL OR pg_catalog.octet_length(token_sha256) = 32),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'issued', 'proven', 'ended')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expires_at timestamptz,
  ended_at timestamptz,
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.recurring_groups(tenant_id, id) ON DELETE CASCADE,
  CHECK ((status = 'issued') = (token_sha256 IS NOT NULL)),
  CHECK ((status IN ('pending', 'issued')) = (ended_at IS NULL)),
  CHECK (expires_at IS NULL OR (expires_at > created_at AND expires_at <= created_at + INTERVAL '1 hour'))
);
CREATE INDEX recurring_proofs_group ON private.recurring_proofs (tenant_id, group_id, created_at);
CREATE INDEX recurring_proofs_user ON private.recurring_proofs (tenant_id, user_id, created_at);
CREATE INDEX idx_recurring_proofs_user_id ON private.recurring_proofs (user_id);
ALTER TABLE private.recurring_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.recurring_proofs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.recurring_proofs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON private.recurring_proofs TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.recurring_proofs FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE FUNCTION private.recurring_proof_target(p_tenant_id uuid, p_group_id uuid, p_user_id uuid)
RETURNS TABLE(donor_id uuid, mailbox text, email_revision bigint)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_donor uuid;
  v_party uuid;
  v_norm text;
  k record;
BEGIN
  IF p_tenant_id IS NULL OR p_group_id IS NULL OR p_user_id IS NULL
     OR p_tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid THEN
    RETURN;
  END IF;

  SELECT g.donor_id INTO v_donor
    FROM public.recurring_groups AS g
   WHERE g.tenant_id = p_tenant_id AND g.id = p_group_id AND g.needs_proof
     FOR SHARE;
  IF v_donor IS NULL THEN
    RETURN;
  END IF;

  SELECT c.email, c.actor_user_id, c.actor_email, c.email_confirmed INTO k
    FROM public.recurring_intake_contacts AS c
   WHERE c.tenant_id = p_tenant_id AND c.group_id = p_group_id;
  IF NOT FOUND OR (k.actor_user_id IS NOT NULL AND k.actor_user_id IS DISTINCT FROM p_user_id) THEN
    RETURN;
  END IF;
  v_norm := NULLIF(public.normalize_email(CASE
    WHEN k.actor_user_id IS NOT NULL AND k.email_confirmed THEN k.actor_email
    ELSE k.email END), '');

  SELECT d.party_id INTO v_party
    FROM public.donors AS d
   WHERE d.tenant_id = p_tenant_id AND d.id = v_donor
     AND d.party_id IS NOT NULL
     AND d.status IS DISTINCT FROM 'archived'
     AND d.email_normalized = v_norm
     FOR SHARE;

  IF v_norm IS NULL OR v_party IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.account_links AS al
          WHERE al.tenant_id = p_tenant_id AND al.user_id = p_user_id AND al.party_id = v_party FOR SHARE)
     OR NOT EXISTS (SELECT 1 FROM authz.memberships AS m
          WHERE m.tenant_id = p_tenant_id AND m.user_id = p_user_id AND m.role = 'donor'
            AND m.is_active AND m.revoked_at IS NULL)
     OR private.login_confirmed_email(p_user_id) IS DISTINCT FROM v_norm
     OR private.login_by_email(v_norm) IS DISTINCT FROM p_user_id
     OR private.is_platform_operator(p_user_id) THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT v_donor, v_norm, p.email_revision
      FROM (SELECT 1) AS one
      LEFT JOIN private.donor_email_provenance AS p
        ON p.tenant_id = p_tenant_id AND p.donor_id = v_donor;
END;
$$;
REVOKE ALL ON FUNCTION private.recurring_proof_target(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.recurring_proof_target(uuid, uuid, uuid) TO tenant_guard;

-- Live mail reads this view before it writes the mail record, so replace the view first.
CREATE OR REPLACE VIEW tenant_guard.mail_gateway_anchors (tenant_id, id, kind, purpose) AS
  SELECT g.tenant_id, g.id, 'staged_gift'::text, 'receipt'::text FROM public.staged_gifts AS g
  UNION ALL SELECT s.tenant_id,s.id,'receipt_snapshot','updated_receipt' FROM public.contribution_receipt_snapshots AS s
  UNION ALL SELECT e.tenant_id,e.id,'operation_audit_event','correction_notice' FROM public.contribution_operation_audit_events AS e
  UNION ALL SELECT r.tenant_id,r.id,'correction_request','approval_notice' FROM public.contribution_correction_requests AS r
  UNION ALL SELECT n.tenant_id,n.id,'operator_notification','operator_notification' FROM public.eve_notification_records AS n
  UNION ALL SELECT r.tenant_id,r.id,'test_request','test_send' FROM private.mail_test_requests AS r
  UNION ALL SELECT i.tenant_id,i.id,'auth_request','auth_invitation' FROM public.membership_invitations AS i
  UNION ALL SELECT l.tenant_id,l.id,'auth_request','auth_' || l.kind FROM public.protected_action_links AS l
    WHERE l.kind IN ('registration','recovery','account_claim','monthly_gift_proof','address_change_current','address_change_new')
  UNION ALL SELECT c.tenant_id,c.id,'address_change','auth_address_changed' FROM private.login_address_changes AS c
  UNION ALL SELECT m.tenant_id,m.id,'membership',side.purpose FROM authz.memberships AS m
    CROSS JOIN (VALUES ('auth_address_change_current'),('auth_address_change_new')) AS side(purpose);

ALTER TABLE public.email_send_logs
  DROP CONSTRAINT email_send_logs_purpose_check,
  DROP CONSTRAINT email_send_logs_gateway_record_check;

ALTER TABLE public.email_send_logs
  ADD CONSTRAINT email_send_logs_purpose_check
    CHECK (purpose IS NULL OR purpose IN (
      'receipt', 'updated_receipt', 'correction_notice', 'approval_notice',
      'test_send', 'operator_notification',
      'auth_recovery', 'auth_registration', 'auth_invitation',
      'auth_address_change_current', 'auth_address_change_new',
      'auth_address_changed', 'auth_account_claim', 'auth_monthly_gift_proof'
    )) NOT VALID,
  ADD CONSTRAINT email_send_logs_gateway_record_check
    CHECK (
      purpose IS NULL
      OR (
        source_kind IN (
          'staged_gift', 'receipt_snapshot', 'operation_audit_event',
          'correction_request', 'test_request', 'operator_notification',
          'auth_request', 'address_change'
        )
        AND source_id IS NOT NULL
        AND recipient_kind IN ('donor', 'profile', 'typed', 'login')
        AND recipient_id IS NOT NULL
        AND (recipient_kind = 'typed') = (purpose IN (
          'test_send', 'auth_invitation', 'auth_address_change_new'
        ))
        AND (recipient_kind = 'login') = (purpose IN (
          'auth_recovery', 'auth_registration',
          'auth_address_change_current', 'auth_address_changed',
          'auth_account_claim', 'auth_monthly_gift_proof'
        ))
        AND (purpose = 'test_send') = (source_kind = 'test_request')
        AND (purpose = 'operator_notification') = (source_kind = 'operator_notification')
        AND (purpose <> 'operator_notification' OR recipient_kind = 'profile')
        AND (purpose IN (
          'auth_recovery', 'auth_registration', 'auth_invitation',
          'auth_address_change_current', 'auth_address_change_new',
          'auth_account_claim', 'auth_monthly_gift_proof'
        )) = (source_kind = 'auth_request')
        AND (purpose = 'auth_address_changed') = (source_kind = 'address_change')
        AND (purpose NOT IN (
          'auth_recovery', 'auth_registration', 'auth_invitation',
          'auth_address_change_current', 'auth_address_change_new',
          'auth_address_changed', 'auth_account_claim', 'auth_monthly_gift_proof'
        ) OR staged_gift_id IS NULL)
        AND pg_catalog.jsonb_typeof(consent) = 'object'
        AND request_digest ~ '^[0-9a-f]{64}$'
        AND (purpose NOT IN ('receipt', 'updated_receipt') OR staged_gift_id IS NOT NULL)
        AND pg_catalog.strpos(metadata::TEXT, '@') = 0
        AND pg_catalog.strpos(consent::TEXT, '@') = 0
      )
    ) NOT VALID;

ALTER TABLE public.communication_events
  DROP CONSTRAINT communication_events_reason_check;

ALTER TABLE public.communication_events
  ADD CONSTRAINT communication_events_reason_check
    CHECK (reason IN (
      'receipt', 'updated_receipt', 'correction_notice', 'approval_notice', 'operator_notification',
      'auth_recovery', 'auth_registration', 'auth_invitation', 'auth_address_change_current',
      'auth_address_change_new', 'auth_address_changed', 'auth_account_claim',
      'auth_monthly_gift_proof'
    )) NOT VALID;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.record_mail_communication()'::regprocedure);
  before_text constant text := $old$    WHEN 'auth_recovery', 'auth_address_change_current', 'auth_address_change_new', 'auth_address_changed' THEN
      v_kind := 'account_access';$old$;
  after_text constant text := $new$    WHEN 'auth_recovery', 'auth_monthly_gift_proof', 'auth_address_change_current', 'auth_address_change_new', 'auth_address_changed' THEN
      v_kind := 'account_access';$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.record_mail_communication()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

-- Keep the effective receipt follow-up locks installed by 20270121010000.
DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.require_mail_source(uuid,uuid,jsonb)'::regprocedure);
  before_text constant text := $old$  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose IN ('auth_recovery','auth_registration','auth_account_claim','auth_address_change_current','auth_address_change_new') THEN$old$;
  after_text constant text := $new$  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose='auth_monthly_gift_proof' THEN
    PERFORM 1 FROM public.protected_action_links l
      WHERE l.tenant_id=p_tenant_id AND l.id=p_id AND l.kind='monthly_gift_proof'
        AND l.recipient_user_id=v_recipient AND p_request->>'recipient_kind'='login'
        AND l.status='issued' AND l.expires_at>pg_catalog.clock_timestamp() FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
    PERFORM 1 FROM private.recurring_proofs proof
      WHERE proof.tenant_id=p_tenant_id AND proof.id=p_id AND proof.user_id=v_recipient
        AND proof.status='issued' AND proof.expires_at>pg_catalog.clock_timestamp() FOR SHARE;
  ELSIF v_kind='auth_request' AND v_meta->>'anchor_kind' IS NULL AND v_purpose IN ('auth_recovery','auth_registration','auth_account_claim','auth_address_change_current','auth_address_change_new') THEN$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.require_mail_source(uuid,uuid,jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE OR REPLACE FUNCTION public.mail_link_source_id(p_kind text,p_selector text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT i.id FROM public.membership_invitations i WHERE p_kind='invitation' AND i.selector=p_selector
  UNION ALL SELECT l.id FROM public.protected_action_links l WHERE l.kind=p_kind AND l.selector=p_selector
    AND p_kind IN ('registration','recovery','account_claim','monthly_gift_proof','address_change_current','address_change_new')
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.request_recurring_proof(p_tenant uuid, p_group uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_now timestamptz;
  v_donor uuid;
  v_target record;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  -- Different gifts share this login's quota. Count in a new snapshot after waiting.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('recurring-proof-request:' || p_tenant::text || ':' || v_ctx.actor_id::text, 0));
  PERFORM 1 FROM public.recurring_groups AS g
    WHERE g.tenant_id = p_tenant AND g.id = p_group AND g.donor_id = v_donor FOR UPDATE;
  IF v_donor IS NULL OR NOT FOUND THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE='P0002';
  END IF;

  SELECT * INTO v_target FROM private.recurring_proof_target(p_tenant, p_group, v_ctx.actor_id);
  v_now := pg_catalog.clock_timestamp();
  IF v_target.donor_id IS DISTINCT FROM v_donor
     OR (SELECT pg_catalog.count(*) FROM private.recurring_proofs AS r
          WHERE r.tenant_id = p_tenant AND r.group_id = p_group
            AND r.created_at > v_now - INTERVAL '1 hour') >= 3
     OR (SELECT pg_catalog.count(*) FROM private.recurring_proofs AS r
          WHERE r.tenant_id = p_tenant AND r.user_id = v_ctx.actor_id
            AND r.created_at > v_now - INTERVAL '24 hours') >= 10 THEN
    RETURN pg_catalog.jsonb_build_object('requested', false);
  END IF;

  UPDATE private.recurring_proofs AS r
     SET status = 'ended', token_sha256 = NULL, ended_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = p_tenant AND r.group_id = p_group AND r.user_id = v_ctx.actor_id
     AND r.status = 'pending';

  INSERT INTO private.recurring_proofs (tenant_id, group_id, donor_id, user_id, mailbox_sha256, email_revision)
  VALUES (p_tenant, p_group, v_donor, v_ctx.actor_id,
          pg_catalog.sha256(pg_catalog.convert_to(v_target.mailbox, 'UTF8')), v_target.email_revision);

  RETURN pg_catalog.jsonb_build_object('requested', true);
END;
$$;
COMMENT ON FUNCTION tenant_guard.request_recurring_proof(uuid, uuid) IS
  'Donor command (AL-3339; ISM-29): records the signed-in linked donor''s request to prove a monthly gift attributed by an email match, when its attribution mailbox is still the donor''s and the login''s own; at most 3 a gift an hour and 10 per login per tenant in 24 hours. Answers {requested}; never an address or a reason.';
REVOKE ALL ON FUNCTION tenant_guard.request_recurring_proof(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_recurring_proof(uuid, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.issue_recurring_proof_link(
  p_tenant_id uuid,
  p_user_id uuid,
  p_group_id uuid,
  p_selector text,
  p_verifier_digest bytea,
  p_sealed_credential bytea,
  p_token_sha256 bytea
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_host text;
  v_norm text;
  v_proof record;
  v_target record;
  v_expires timestamptz;
  v_replaced_id uuid;
  v_refused jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_refused := pg_catalog.jsonb_build_object('issued', false, 'tenant_id', tenant_guard.current_tenant_id());
  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    RETURN v_refused;
  END IF;
  v_host := private.protected_link_host(p_tenant_id, 0, 'donor_account');
  IF v_host IS NULL OR p_user_id IS NULL OR p_group_id IS NULL OR p_selector IS NULL
     OR p_verifier_digest IS NULL OR p_sealed_credential IS NULL OR p_token_sha256 IS NULL
     OR pg_catalog.octet_length(p_token_sha256) <> 32 THEN
    RETURN v_refused;
  END IF;

  IF pg_catalog.current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  v_norm := private.login_confirmed_email(p_user_id);
  IF v_norm IS NULL THEN
    RETURN v_refused;
  END IF;
  -- Serialize replacement on the same mailbox as the one-live-link index.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('donor_email_writer'),
    pg_catalog.hashtext(p_tenant_id::text || ':' || v_norm));
  PERFORM 1 FROM public.recurring_groups AS g
    WHERE g.tenant_id = p_tenant_id AND g.id = p_group_id FOR UPDATE;
  SELECT r.id, r.donor_id, r.mailbox_sha256, r.email_revision INTO v_proof
    FROM private.recurring_proofs AS r
   WHERE r.tenant_id = p_tenant_id AND r.group_id = p_group_id AND r.user_id = p_user_id
     AND r.status = 'pending'
     AND r.created_at > pg_catalog.clock_timestamp() - INTERVAL '10 minutes'
   ORDER BY r.created_at DESC, r.id DESC
   LIMIT 1
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN v_refused;
  END IF;

  SELECT * INTO v_target FROM private.recurring_proof_target(p_tenant_id, p_group_id, p_user_id);
  IF v_target.mailbox IS DISTINCT FROM v_norm
     OR v_target.donor_id IS DISTINCT FROM v_proof.donor_id
     OR pg_catalog.sha256(pg_catalog.convert_to(v_target.mailbox, 'UTF8')) IS DISTINCT FROM v_proof.mailbox_sha256
     OR v_target.email_revision IS DISTINCT FROM v_proof.email_revision THEN
    UPDATE private.recurring_proofs AS r
       SET status = 'ended', ended_at = pg_catalog.clock_timestamp()
     WHERE r.tenant_id = p_tenant_id AND r.id = v_proof.id;
    RETURN v_refused;
  END IF;

  -- protected_action_links_one_live_uidx permits at most one live link for this tenant, kind and mailbox.
  UPDATE public.protected_action_links AS l
     SET status = 'replaced', ended_at = pg_catalog.clock_timestamp(), sealed_credential = NULL, seal_version = NULL
   WHERE l.tenant_id = p_tenant_id AND l.kind = 'monthly_gift_proof'
     AND l.recipient_email_normalized = v_target.mailbox
     AND l.status IN ('issued', 'redeemed', 'opened')
   RETURNING l.id INTO v_replaced_id;

  UPDATE private.recurring_proofs AS r
     SET status = 'ended', token_sha256 = NULL, ended_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = p_tenant_id AND r.status = 'issued'
     AND (r.id = v_replaced_id OR (r.group_id = p_group_id AND r.user_id = p_user_id));

  v_expires := pg_catalog.clock_timestamp() + INTERVAL '30 minutes';
  UPDATE private.recurring_proofs AS r
     SET status = 'issued', token_sha256 = p_token_sha256, expires_at = v_expires
   WHERE r.tenant_id = p_tenant_id AND r.id = v_proof.id;

  INSERT INTO public.protected_action_links (
    id, tenant_id, kind, surface, host, name_generation, recipient_user_id,
    recipient_email_normalized, recipient_epoch, selector,
    verifier_digest_version, verifier_digest, seal_version, sealed_credential,
    created_at, expires_at, status
  ) VALUES (
    v_proof.id, p_tenant_id, 'monthly_gift_proof', 'donor_account', v_host, 0, p_user_id,
    v_target.mailbox, private.login_link_epoch(p_user_id), p_selector,
    1, p_verifier_digest, 1, p_sealed_credential,
    v_expires - INTERVAL '30 minutes', v_expires, 'issued'
  );

  RETURN pg_catalog.jsonb_build_object(
    'issued', true,
    'tenant_id', tenant_guard.current_tenant_id(),
    'host', v_host,
    'expires_at', v_expires,
    'email', v_target.mailbox
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.issue_recurring_proof_link(uuid, uuid, uuid, text, bytea, bytea, bytea) IS
  'Worker entry point (AL-3339; ISM-29): gives the login''s newest pending proof request for a monthly gift its token and a protected link (kind monthly_gift_proof, Core''s donor name, the attribution mailbox, 30 minutes), replacing the previous monthly proof for that mailbox in this tenant, when every proof check still holds. Answers {issued, tenant_id, host, expires_at, email}; the address is the attribution mailbox.';
REVOKE ALL ON FUNCTION tenant_guard.issue_recurring_proof_link(uuid, uuid, uuid, text, bytea, bytea, bytea)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_recurring_proof_link(uuid, uuid, uuid, text, bytea, bytea, bytea)
  TO service_role;

CREATE FUNCTION tenant_guard.redeem_recurring_proof(p_tenant_id uuid, p_token text, p_selector text, p_landing_digest bytea)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_user uuid;
  v_donor uuid;
  v_link record;
  v_found record;
  v_proof record;
  v_target record;
  v_norm text;
  v_refused jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001', DETAIL = 'A monthly gift''s proof is redeemed only at READ COMMITTED.';
  END IF;
  v_user := v_ctx.actor_id;
  v_refused := pg_catalog.jsonb_build_object('status', 'refused');
  IF p_token IS NULL OR p_selector IS NULL OR p_landing_digest IS NULL THEN
    RETURN v_refused;
  END IF;

  v_donor := private.recurring_donor(p_tenant_id, v_user, v_ctx.assignment_id);
  SELECT r.id, r.group_id INTO v_found
    FROM private.recurring_proofs AS r
   WHERE r.tenant_id = p_tenant_id AND r.user_id = v_user AND r.donor_id = v_donor
     AND r.token_sha256 = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
  IF NOT FOUND THEN
    RETURN v_refused;
  END IF;

  SELECT public.normalize_email(CASE
           WHEN c.actor_user_id IS NOT NULL AND c.email_confirmed THEN c.actor_email
           ELSE c.email END) INTO v_norm
    FROM public.recurring_intake_contacts AS c
   WHERE c.tenant_id = p_tenant_id AND c.group_id = v_found.group_id;
  IF v_norm IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('donor_email_writer'),
      pg_catalog.hashtext(p_tenant_id::text || ':' || v_norm));
  END IF;
  PERFORM 1 FROM public.recurring_groups AS g
    WHERE g.tenant_id = p_tenant_id AND g.id = v_found.group_id FOR UPDATE;

  -- Match the gateway's link-before-proof order, and the doorway's link-before-epoch order.
  SELECT l.recipient_email_normalized, l.expires_at INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.id = v_found.id AND l.selector = p_selector
     AND l.kind = 'monthly_gift_proof' AND l.recipient_user_id = v_user
     AND l.status = 'redeemed' AND l.seal_version = 2
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN v_refused;
  END IF;
  SELECT r.id, r.group_id, r.donor_id, r.user_id, r.mailbox_sha256, r.email_revision, r.status, r.expires_at
    INTO v_proof
    FROM private.recurring_proofs AS r
   WHERE r.tenant_id = p_tenant_id AND r.id = v_found.id AND r.group_id = v_found.group_id
     AND r.token_sha256 = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'))
     FOR UPDATE;

  IF v_proof.status IS DISTINCT FROM 'issued' THEN
    RETURN v_refused;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('asym-login-link-epoch:' || v_user::text, 0));
  SELECT * INTO v_target FROM private.recurring_proof_target(p_tenant_id, v_proof.group_id, v_user);
  IF v_proof.user_id IS DISTINCT FROM v_user OR v_proof.donor_id IS DISTINCT FROM v_donor
     OR v_proof.expires_at <= pg_catalog.clock_timestamp()
     OR v_link.expires_at <= pg_catalog.clock_timestamp()
     OR v_link.recipient_email_normalized IS DISTINCT FROM v_target.mailbox
     OR v_target.donor_id IS DISTINCT FROM v_proof.donor_id
     OR pg_catalog.sha256(pg_catalog.convert_to(v_target.mailbox, 'UTF8')) IS DISTINCT FROM v_proof.mailbox_sha256
     OR v_target.email_revision IS DISTINCT FROM v_proof.email_revision THEN
    UPDATE private.recurring_proofs AS r
       SET status = 'ended', token_sha256 = NULL, ended_at = pg_catalog.clock_timestamp()
     WHERE r.tenant_id = p_tenant_id AND r.id = v_proof.id;
    RETURN v_refused;
  END IF;

  -- Recheck the landing digest, recipient, host, generation, epoch and clock after all waits.
  IF (tenant_guard.confirm_protected_landing(
        p_tenant_id, p_selector, 'donor_account', p_landing_digest, 0, 'monthly_gift_proof', v_user
      )->>'status') IS DISTINCT FROM 'opened' THEN
    RETURN v_refused;
  END IF;
  IF (tenant_guard.consume_protected_landing(
        p_tenant_id, p_selector, 'donor_account', p_landing_digest, 0, 'monthly_gift_proof', v_user
      )->>'status') IS DISTINCT FROM 'landed' THEN
    RAISE EXCEPTION 'Landing refused' USING ERRCODE='42501';
  END IF;

  UPDATE public.recurring_groups AS g
     SET needs_proof = false, updated_at = pg_catalog.clock_timestamp()
   WHERE g.tenant_id = p_tenant_id AND g.id = v_proof.group_id
     AND g.donor_id = v_proof.donor_id AND g.needs_proof;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gift refused' USING ERRCODE='42501';
  END IF;
  UPDATE private.recurring_proofs AS r
     SET status = 'proven', token_sha256 = NULL, ended_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = p_tenant_id AND r.id = v_proof.id;
  UPDATE public.protected_action_links AS l
     SET status = 'replaced', ended_at = pg_catalog.now(), sealed_credential = NULL, seal_version = NULL
   WHERE l.tenant_id = p_tenant_id AND l.kind = 'monthly_gift_proof' AND l.id <> v_proof.id
     AND l.status IN ('issued', 'redeemed', 'opened')
     AND l.id IN (SELECT r.id FROM private.recurring_proofs AS r
                   WHERE r.tenant_id = p_tenant_id AND r.group_id = v_proof.group_id);
  UPDATE private.recurring_proofs AS r
     SET status = 'ended', token_sha256 = NULL, ended_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = p_tenant_id AND r.group_id = v_proof.group_id AND r.status IN ('pending', 'issued');

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant_id, v_user, 'recurring_gift_proven', 'recurring_group', v_proof.group_id::text,
          pg_catalog.jsonb_build_object('via', 'mailbox_link'));

  RETURN pg_catalog.jsonb_build_object('status', 'proven');
END;
$$;
COMMENT ON FUNCTION tenant_guard.redeem_recurring_proof(uuid, text, text, bytea) IS
  'Donor command (AL-3339; ISM-29): redeems a monthly gift''s proof link once, as the login it was issued to, rechecking every proof check under the gift''s lock, and clears that gift''s needs_proof. Answers {status: proven | refused}.';
REVOKE ALL ON FUNCTION tenant_guard.redeem_recurring_proof(uuid, text, text, bytea) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.redeem_recurring_proof(uuid, text, text, bytea) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.request_recurring_proof(p_tenant uuid, p_group uuid)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$ SELECT tenant_guard.request_recurring_proof(p_tenant, p_group); $$;
REVOKE ALL ON FUNCTION public.request_recurring_proof(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_recurring_proof(uuid, uuid) TO authenticated;

CREATE FUNCTION public.issue_recurring_proof_link(
  p_group_id uuid, p_user_id uuid, p_selector text, p_verifier_digest bytea,
  p_sealed_credential bytea, p_token_sha256 bytea, p_expected_tenant_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT g.tenant_id INTO v_tenant FROM public.recurring_groups AS g
   WHERE g.tenant_id = p_expected_tenant_id AND g.id = p_group_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  RETURN tenant_guard.issue_recurring_proof_link(
    v_tenant, p_user_id, p_group_id, p_selector, p_verifier_digest, p_sealed_credential, p_token_sha256);
END;
$$;
REVOKE ALL ON FUNCTION public.issue_recurring_proof_link(uuid, uuid, text, bytea, bytea, bytea, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_recurring_proof_link(uuid, uuid, text, bytea, bytea, bytea, uuid)
  TO service_role;

CREATE FUNCTION public.redeem_recurring_proof(p_tenant_id uuid, p_token text, p_selector text, p_landing_digest bytea)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$ SELECT tenant_guard.redeem_recurring_proof(p_tenant_id, p_token, p_selector, p_landing_digest); $$;
REVOKE ALL ON FUNCTION public.redeem_recurring_proof(uuid, text, text, bytea) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_recurring_proof(uuid, text, text, bytea) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
