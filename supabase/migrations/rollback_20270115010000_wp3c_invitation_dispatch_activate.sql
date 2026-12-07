-- Stop new issuance before reverting Members. Keep the existing worker and its queued deliveries until drained.
-- Restore the three PR 1 routines and remove the two activation routines. Existing credentials, dispatches and delivery records survive.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.member_invitation_sender_ready(p_tenant uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM public.tenant_email_settings s
    WHERE s.tenant_id=p_tenant AND s.is_connected AND s.domain_authenticated
      AND nullif(btrim(s.resend_api_key_encrypted),'') IS NOT NULL
      AND nullif(btrim(s.default_from_email),'') IS NOT NULL AND nullif(btrim(s.default_from_name),'') IS NOT NULL)
$$;

CREATE OR REPLACE FUNCTION private.member_invitation_handoff_allowed(p_tenant uuid,p_email text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
  WITH scope AS (SELECT p_tenant AS tenant, public.normalize_email(p_email) AS email,
    public.mail_suppression_key(p_email) AS suppression,public.login_ids_at_address(p_email) AS logins)
  SELECT s.email IS NOT NULL AND s.suppression IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.email_suppressions e WHERE e.tenant_id=s.tenant AND e.email=s.suppression
      HAVING count(*)>50 OR bool_or(e.suppression_type IN ('bounce','spam','manual')))
    AND NOT EXISTS (SELECT 1 FROM public.donors d WHERE d.tenant_id=s.tenant AND d.do_not_contact AND
      (d.email_normalized=s.email OR d.profile_id=ANY(s.logins) OR EXISTS (
        SELECT 1 FROM public.account_links a WHERE a.tenant_id=s.tenant AND a.party_id=d.party_id AND a.user_id=ANY(s.logins))))
    AND NOT EXISTS (SELECT 1 FROM public.membership_invitations i WHERE i.tenant_id=s.tenant AND i.email_normalized=s.email AND i.delivery_mode='email'
      AND ((i.status='issued' AND i.expires_at>statement_timestamp()) OR EXISTS (
        SELECT 1 FROM public.email_send_logs l WHERE l.tenant_id=s.tenant AND l.source_id=i.id AND l.purpose='auth_invitation'
          AND l.status IN ('submitting','unknown'))))
  FROM scope s
$$;

CREATE OR REPLACE FUNCTION private.check_member_invitation_accept_host()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM 1 FROM private.core_surface_hosts h WHERE h.surface=NEW.role::text AND h.host=NEW.issuance_host FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  RETURN NEW;
END;
$$;

DROP FUNCTION public.create_member_invitation(uuid,text,text,text,boolean,text,uuid);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.create_member_invitation(uuid,text,text,text,boolean,text,uuid);
RESET ROLE;
NOTIFY pgrst,'reload schema';
COMMIT;
