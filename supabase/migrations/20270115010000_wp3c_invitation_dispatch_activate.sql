-- Register the membership/invitation.requested consumer before opening this command.
-- Only routine and schema ACLs/catalogs change at deploy. The runtime locks the tenant,
-- then the issuer's assignment; the existing producer writes the invitation and its dispatch atomically.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.member_invitation_sender_ready(p_tenant uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce(p_tenant = nullif(pg_catalog.current_setting('app.current_tenant_id', true),'')::uuid, false)
    AND EXISTS(SELECT 1 FROM public.tenant_email_settings s
    WHERE s.tenant_id=p_tenant AND s.is_connected AND s.domain_authenticated
      AND nullif(btrim(s.resend_api_key_encrypted),'') IS NOT NULL
      AND nullif(btrim(s.default_from_email),'') IS NOT NULL AND nullif(btrim(s.default_from_name),'') IS NOT NULL)
$$;

CREATE OR REPLACE FUNCTION private.member_invitation_handoff_allowed(p_tenant uuid,p_email text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
  WITH scope AS (SELECT p_tenant AS tenant, public.normalize_email(p_email) AS email,
    public.mail_suppression_key(p_email) AS suppression,public.login_ids_at_address(p_email) AS logins)
  SELECT coalesce(p_tenant = nullif(pg_catalog.current_setting('app.current_tenant_id', true),'')::uuid, false)
    AND s.email IS NOT NULL AND s.suppression IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.email_suppressions e WHERE e.tenant_id=s.tenant AND e.email=s.suppression
      HAVING count(*)>50 OR bool_or(e.suppression_type IN ('bounce','spam','manual')))
    AND NOT EXISTS (
      SELECT a.party_id FROM public.account_links a
      JOIN public.donors d ON d.party_id=a.party_id AND d.tenant_id=a.tenant_id
      WHERE a.tenant_id=s.tenant AND a.user_id=ANY(s.logins)
      GROUP BY a.party_id HAVING count(DISTINCT d.id)>1)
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
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation is invalid or no longer available' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.create_member_invitation(
  p_tenant_id uuid, p_email text, p_role text, p_staff_role text,
  p_is_tenant_admin boolean, p_reason text, p_issuance_key uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor tenant_guard.command_context;
  delivery text;
  answer jsonb;
  invitation public.membership_invitations%ROWTYPE;
BEGIN
  actor := tenant_guard.begin_human_command(p_tenant_id,'people.manage_members');
  PERFORM private.require_fresh_staff_proof(actor.tenant_id,actor.actor_id);
  IF private.lock_tenant(actor.tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE insufficient_privilege;
  END IF;
  SELECT i.delivery_mode INTO delivery FROM public.membership_invitations i
    WHERE i.tenant_id=actor.tenant_id AND i.issuance_key=p_issuance_key;
  IF NOT FOUND THEN
    delivery := CASE WHEN private.member_invitation_sender_ready(actor.tenant_id) THEN 'email' ELSE 'member_handoff' END;
  END IF;
  answer := tenant_guard.prepare_member_invitation(p_tenant_id,p_email,p_role,p_staff_role,
    p_is_tenant_admin,p_reason,p_issuance_key,delivery);
  SELECT i.* INTO STRICT invitation FROM public.membership_invitations i
    WHERE i.tenant_id=actor.tenant_id AND i.id=(answer->>'invitation_id')::uuid;
  RETURN answer || jsonb_build_object('expires_at',invitation.expires_at,'role',invitation.role,
    'staff_role',invitation.staff_role,'is_tenant_admin',invitation.is_tenant_admin);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.create_member_invitation(uuid,text,text,text,boolean,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_member_invitation(uuid,text,text,text,boolean,text,uuid) TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_member_invitation(
  p_tenant_id uuid, p_email text, p_role text, p_staff_role text,
  p_is_tenant_admin boolean, p_reason text, p_issuance_key uuid
) RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
  SELECT tenant_guard.create_member_invitation(p_tenant_id,p_email,p_role,p_staff_role,p_is_tenant_admin,p_reason,p_issuance_key);
$$;
REVOKE ALL ON FUNCTION public.create_member_invitation(uuid,text,text,text,boolean,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.create_member_invitation(uuid,text,text,text,boolean,text,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
