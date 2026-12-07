-- AL-2676. Expand first. The new human commands remain owner-only until activation.
-- DDL takes ACCESS EXCLUSIVE on membership_invitations and workflow_dispatch_requests
-- for constraints/indexes and the foreign key. Field policies and grants take catalog locks.
-- At runtime: tenant before assignment, dispatch before invitation; the settings/consent
-- checks read the entered tenant. Acceptance share-locks its mapped host. No legacy invitation is enqueued or rewritten.
-- Before activation, rollback_20270114010000_wp3c_invitation_dispatch.sql removes
-- the dispatch schema and the guard's permission to parse bare mailboxes.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.workflow_dispatch_requests ADD CONSTRAINT invitation_dispatch_tenant_id_key UNIQUE (tenant_id,id);
ALTER TABLE public.membership_invitations
  ADD COLUMN issuance_key uuid,
  ADD COLUMN issuance_host text,
  ADD COLUMN dispatch_id uuid,
  ADD COLUMN recipient_digest bytea,
  ADD COLUMN minted_at timestamptz,
  ALTER COLUMN verifier_digest DROP NOT NULL,
  DROP CONSTRAINT membership_invitations_verifier_digest_version_check,
  DROP CONSTRAINT membership_invitations_delivery_mode_check,
  ADD CONSTRAINT membership_invitations_delivery_mode_check
    CHECK (delivery_mode IN ('email','member_handoff','operator_handoff')),
  ADD CONSTRAINT invitation_dispatch_fk FOREIGN KEY (tenant_id,dispatch_id)
    REFERENCES public.workflow_dispatch_requests(tenant_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT invitation_dispatch_shape CHECK (
    (issuance_key IS NULL AND issuance_host IS NULL AND dispatch_id IS NULL AND recipient_digest IS NULL
      AND minted_at IS NULL AND delivery_mode <> 'member_handoff' AND verifier_digest_version=1 AND verifier_digest IS NOT NULL)
    OR (issuance_key IS NOT NULL AND issuance_host IS NOT NULL AND issuance_host <> '' AND purpose='member_invite'
      AND recipient_digest IS NOT NULL AND octet_length(recipient_digest)=32 AND
      ((delivery_mode='member_handoff' AND dispatch_id IS NULL AND minted_at IS NOT NULL
        AND verifier_digest_version=1 AND verifier_digest IS NOT NULL)
       OR (delivery_mode='email' AND dispatch_id IS NOT NULL AND
        ((minted_at IS NULL AND verifier_digest_version=0 AND verifier_digest IS NULL AND status<>'accepted')
         OR (minted_at IS NOT NULL AND verifier_digest_version=1 AND verifier_digest IS NOT NULL))))));
CREATE UNIQUE INDEX membership_invitation_dispatch_once ON public.membership_invitations(dispatch_id) WHERE dispatch_id IS NOT NULL;
CREATE UNIQUE INDEX membership_invitation_issuance_once ON public.membership_invitations(tenant_id,issuance_key) WHERE issuance_key IS NOT NULL;
CREATE POLICY member_invitation_dispatch_insert ON public.workflow_dispatch_requests
  AS RESTRICTIVE FOR INSERT TO tenant_guard WITH CHECK (
    product_area='identity' AND workflow_name='membership/invitation.requested'
    AND subject_type='membership_invitation' AND idempotency_key='membership/invitation/'||subject_id
    AND status='pending' AND context='{}'::jsonb AND dispatch_attempts=0
  );
GRANT INSERT (id,tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key)
  ON public.workflow_dispatch_requests TO tenant_guard;

INSERT INTO public.field_policies(record_type,field_key,surface,visible,editable,exportable,sensitivity_category)
SELECT 'membership_invitations',f,s,false,false,false,'security'
FROM unnest(ARRAY['issuance_key','issuance_host','dispatch_id','recipient_digest','minted_at']) f
CROSS JOIN unnest(ARRAY['mission_control','donor','missionary','public','export']) s;

-- Return only readiness, never the encrypted credential. Scope comes from the entered command.
CREATE FUNCTION private.member_invitation_sender_ready(p_tenant uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM public.tenant_email_settings s
    WHERE s.tenant_id=p_tenant AND s.is_connected AND s.domain_authenticated
      AND nullif(btrim(s.resend_api_key_encrypted),'') IS NOT NULL
      AND nullif(btrim(s.default_from_email),'') IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION private.member_invitation_sender_ready(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.member_invitation_sender_ready(uuid) TO tenant_guard;

-- Mirror the transactional invitation consent rule for the mail-free path. Any failed
-- read aborts issuance. Nobody receives a replacement for unresolved email delivery.
CREATE FUNCTION private.member_invitation_handoff_allowed(p_tenant uuid,p_email text)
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
          AND l.status IN ('pending','submitting','unknown'))))
  FROM scope s
$$;
REVOKE ALL ON FUNCTION private.member_invitation_handoff_allowed(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.member_invitation_handoff_allowed(uuid,text) TO tenant_guard;

-- Check the stored mapping again on the actual membership write, including a
-- handoff consumed after its surface moved. Legacy invitations remain untouched.
CREATE FUNCTION private.check_member_invitation_accept_host()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM 1 FROM private.core_surface_hosts h WHERE h.surface=NEW.role::text AND h.host=NEW.issuance_host FOR SHARE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.check_member_invitation_accept_host() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER check_member_invitation_accept_host BEFORE UPDATE OF status ON public.membership_invitations
  FOR EACH ROW WHEN (NEW.issuance_key IS NOT NULL AND NEW.status='accepted' AND OLD.status<>'accepted')
  EXECUTE FUNCTION private.check_member_invitation_accept_host();

GRANT EXECUTE ON FUNCTION private.mail_bare_address(text) TO tenant_guard;

CREATE FUNCTION tenant_guard.prepare_member_invitation(p_tenant_id uuid,p_email text,p_role text,p_staff_role text,
  p_is_tenant_admin boolean,p_reason text,p_issuance_key uuid,p_delivery text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  actor tenant_guard.command_context;
  prior public.membership_invitations%ROWTYPE;
  mailbox text;
  reason_text text;
  host text;
  invitation uuid;
  dispatch uuid;
  selector_text text;
  verifier text;
  minted timestamptz;
  result jsonb;
BEGIN
  actor := tenant_guard.begin_human_command(p_tenant_id,'people.manage_members');
  PERFORM private.require_fresh_staff_proof(actor.tenant_id,actor.actor_id);
  IF private.lock_tenant(actor.tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE insufficient_privilege;
  END IF;
  PERFORM tenant_guard.lock_live_assignment(actor,'people.manage_members');
  mailbox := public.normalize_email(p_email);
  reason_text := regexp_replace(p_reason,'^[[:space:]]+|[[:space:]]+$','','g');
  IF (p_issuance_key IS NOT NULL AND p_delivery IN ('email','member_handoff')
      AND private.mail_bare_address(mailbox)=mailbox AND length(mailbox)<=320
      AND length(reason_text) BETWEEN 1 AND 500
      AND ((p_role='staff' AND p_staff_role IN ('finance','mobilizer','development','hr','member_care'))
        OR (p_role='missionary' AND p_staff_role IS NULL AND NOT coalesce(p_is_tenant_admin,false)))) IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid member invitation' USING ERRCODE='22023';
  END IF;
  SELECT i.* INTO prior FROM public.membership_invitations i
    WHERE i.tenant_id=actor.tenant_id AND i.issuance_key=p_issuance_key;
  IF FOUND THEN
    IF prior.invited_by IS DISTINCT FROM actor.actor_id OR prior.email_normalized<>mailbox OR prior.role::text<>p_role
      OR prior.staff_role::text IS DISTINCT FROM p_staff_role OR prior.is_tenant_admin<>coalesce(p_is_tenant_admin,false)
      OR prior.reason<>reason_text OR prior.delivery_mode<>p_delivery THEN
      RAISE EXCEPTION 'Invitation request key already used' USING ERRCODE='23505';
    END IF;
    RETURN jsonb_strip_nulls(jsonb_build_object('outcome',CASE WHEN prior.dispatch_id IS NULL THEN 'already_issued' ELSE 'queued' END,
      'tenant_id',actor.tenant_id,'invitation_id',prior.id,'dispatch_id',prior.dispatch_id));
  END IF;
  host := private.protected_link_host(actor.tenant_id,0,p_role);
  IF host IS NULL OR (p_delivery='email') IS DISTINCT FROM private.member_invitation_sender_ready(actor.tenant_id) THEN
    RAISE EXCEPTION 'Invitation delivery unavailable' USING ERRCODE='55000';
  END IF;
  invitation := gen_random_uuid();
  selector_text := translate(rtrim(encode(substr(sha256(uuid_send(gen_random_uuid())||uuid_send(gen_random_uuid())),1,24),'base64'),'='),'+/','-_');
  IF p_delivery='email' THEN
    dispatch := gen_random_uuid();
    INSERT INTO public.workflow_dispatch_requests(id,tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key)
      VALUES(dispatch,actor.tenant_id,'identity','membership/invitation.requested','membership_invitation',invitation::text,
        'membership/invitation/'||invitation::text);
  ELSE
    IF NOT private.member_invitation_handoff_allowed(actor.tenant_id,mailbox) THEN
      RAISE EXCEPTION 'Invitation delivery unavailable' USING ERRCODE='55000';
    END IF;
    verifier := translate(rtrim(encode(sha256(uuid_send(gen_random_uuid())||uuid_send(gen_random_uuid())||uuid_send(gen_random_uuid())),'base64'),'='),'+/','-_');
    minted := clock_timestamp();
  END IF;
  INSERT INTO public.membership_invitations(id,tenant_id,email,role,staff_role,is_tenant_admin,purpose,delivery_mode,
    selector,verifier_digest_version,verifier_digest,invited_by,reason,expires_at,issuance_key,issuance_host,dispatch_id,recipient_digest,minted_at)
    VALUES(invitation,actor.tenant_id,mailbox,p_role::authz.membership_role,p_staff_role::authz.staff_role,coalesce(p_is_tenant_admin,false),
      'member_invite',p_delivery,selector_text,CASE WHEN minted IS NULL THEN 0 ELSE 1 END,
      sha256(convert_to('asym-membership-invitation:v1:'||selector_text||':'||verifier,'UTF8')),actor.actor_id,reason_text,
      clock_timestamp()+interval '7 days',p_issuance_key,host,dispatch,sha256(convert_to(mailbox,'UTF8')),minted);
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
    VALUES(actor.tenant_id,actor.actor_id,'membership_invitation_issued','membership_invitation',invitation::text,
      jsonb_build_object('reason',reason_text,'assignment_id',actor.assignment_id,'delivery_mode',p_delivery,'role',p_role,
        'staff_role',p_staff_role,'is_tenant_admin',coalesce(p_is_tenant_admin,false)));
  result := jsonb_build_object('tenant_id',actor.tenant_id,'invitation_id',invitation);
  IF dispatch IS NOT NULL THEN RETURN result||jsonb_build_object('outcome','queued','dispatch_id',dispatch); END IF;
  RETURN result||jsonb_build_object('outcome','handoff','host',host,'surface',p_role,'selector',selector_text,'verifier',verifier);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.prepare_member_invitation(uuid,text,text,text,boolean,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;

GRANT EXECUTE ON FUNCTION tenant_guard.prepare_member_invitation(uuid,text,text,text,boolean,text,uuid,text) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.mint_member_invitation(p_tenant_id uuid,p_dispatch_id uuid,p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  work public.workflow_dispatch_requests%ROWTYPE;
  invite public.membership_invitations%ROWTYPE;
  answer jsonb;
  verifier text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN RAISE insufficient_privilege; END IF;
  SELECT r.* INTO work FROM public.workflow_dispatch_requests r WHERE r.tenant_id=p_tenant_id AND r.id=p_dispatch_id FOR UPDATE;
  IF NOT FOUND OR work.product_area<>'identity' OR work.workflow_name<>'membership/invitation.requested'
      OR work.subject_type<>'membership_invitation' THEN RAISE insufficient_privilege; END IF;
  SELECT i.* INTO invite FROM public.membership_invitations i WHERE i.tenant_id=p_tenant_id AND i.dispatch_id=work.id FOR UPDATE;
  IF NOT FOUND OR work.subject_id<>invite.id::text OR invite.delivery_mode<>'email' OR invite.purpose<>'member_invite'
      OR invite.status<>'issued' OR invite.invited_by IS NULL OR invite.expires_at<=clock_timestamp()
      OR invite.recipient_digest IS DISTINCT FROM sha256(convert_to(invite.email_normalized,'UTF8'))
      OR invite.issuance_host IS DISTINCT FROM private.protected_link_host(p_tenant_id,0,invite.role::text) THEN
    RAISE insufficient_privilege;
  END IF;
  IF p_attempt IS DISTINCT FROM work.dispatch_attempts OR work.dispatch_attempts<1
      OR (work.status='dispatched' OR (work.status='processing' AND work.lease_expires_at>clock_timestamp())) IS NOT TRUE THEN
    RAISE EXCEPTION 'Stale invitation dispatch attempt' USING ERRCODE='55000';
  END IF;
  answer := jsonb_build_object('tenant_id',p_tenant_id,'invitation_id',invite.id,'submission_id',work.id);
  IF invite.minted_at IS NOT NULL THEN RETURN answer||jsonb_build_object('outcome','already_minted'); END IF;
  verifier := translate(rtrim(encode(sha256(uuid_send(gen_random_uuid())||uuid_send(gen_random_uuid())||uuid_send(gen_random_uuid())),'base64'),'='),'+/','-_');
  UPDATE public.membership_invitations SET minted_at=clock_timestamp(),updated_at=clock_timestamp(),verifier_digest_version=1,
    verifier_digest=sha256(convert_to('asym-membership-invitation:v1:'||invite.selector||':'||verifier,'UTF8'))
    WHERE tenant_id=p_tenant_id AND id=invite.id;
  RETURN answer||jsonb_build_object('outcome','minted','email',invite.email_normalized,'host',invite.issuance_host,'surface',invite.role,
    'inviter_user_id',invite.invited_by,'selector',invite.selector,'verifier',verifier,'expires_at',invite.expires_at);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.mint_member_invitation(uuid,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.mint_member_invitation(uuid,uuid,integer) TO service_role;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.mint_member_invitation(p_dispatch_id uuid,p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  tenant uuid;
BEGIN
  SELECT r.tenant_id INTO tenant FROM public.workflow_dispatch_requests r WHERE r.id=p_dispatch_id;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  RETURN tenant_guard.mint_member_invitation(tenant,p_dispatch_id,p_attempt);
END;
$$;
REVOKE ALL ON FUNCTION public.mint_member_invitation(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.mint_member_invitation(uuid,integer) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
