-- Down (inside one transaction):
-- DROP FUNCTION public.record_website_recheck(bigint,timestamptz,boolean,boolean,boolean,text,timestamptz);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION tenant_guard.record_website_recheck(uuid,bigint,timestamptz,boolean,boolean,boolean,text,timestamptz);
-- RESET ROLE;
-- DROP FUNCTION private.save_website_recheck(uuid,bigint,timestamptz,boolean,boolean,boolean,text,timestamptz);
-- DROP FUNCTION public.website_recheck_page(bigint);
-- DELETE FROM public.field_policies WHERE record_type='site_domains' AND field_key='website_recheck';
-- ALTER TABLE public.site_domains DROP COLUMN website_recheck;
-- DROP FUNCTION public.issue_operator_handoff(uuid,uuid,text,text,uuid,text,bytea,bytea,bytea);
-- DROP FUNCTION platform.issue_operator_handoff(uuid,uuid,text,text,uuid,text,bytea,bytea,bytea);
-- DROP FUNCTION public.operator_handoff_target(uuid,uuid,text,text);
-- DROP FUNCTION platform.operator_handoff_target(uuid,uuid,text,text);
-- CREATE OR REPLACE FUNCTION private.bound_invitation_admits_link(
--   p_tenant_id UUID,
--   p_invitation_id UUID,
--   p_surface TEXT,
--   p_email TEXT,
--   p_user_id UUID,
--   p_since TIMESTAMPTZ
-- )
-- RETURNS BOOLEAN
-- LANGUAGE sql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
--   SELECT p_invitation_id IS NOT NULL AND EXISTS (
--     SELECT 1
--       FROM public.membership_invitations AS i
--      WHERE i.tenant_id = p_tenant_id
--        AND i.id = p_invitation_id
--        AND i.email_normalized = public.normalize_email(p_email)
--        AND i.delivery_mode = 'email'
--        AND i.role::TEXT = CASE p_surface
--                             WHEN 'staff' THEN 'staff'
--                             WHEN 'missionary' THEN 'missionary'
--                           END
--        AND ((i.status = 'issued' AND i.expires_at > pg_catalog.clock_timestamp())
--             OR (i.status = 'accepted'
--                 AND i.accepted_by = p_user_id
--                 AND i.accepted_at >= p_since)));
-- $$;
-- SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.bound_invitation_admits_link(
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
       AND (i.delivery_mode = 'email' OR (
              i.delivery_mode = 'operator_handoff' AND i.purpose = 'operator_admin_invite'
              AND i.is_tenant_admin AND i.role='staff'))
       AND i.role::TEXT = CASE p_surface
                            WHEN 'staff' THEN 'staff'
                            WHEN 'missionary' THEN 'missionary'
                          END
       AND ((i.status = 'issued' AND i.expires_at > pg_catalog.clock_timestamp())
            OR (i.status = 'accepted'
                AND i.accepted_by = p_user_id
                AND i.accepted_at >= p_since)));
$$;

CREATE FUNCTION platform.operator_handoff_target(p_tenant_id uuid,p_target_id uuid,p_kind text,p_email text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid := platform.require_operator();
  mailbox text := public.normalize_email(p_email);
  login uuid;
  surface text;
  invitation_selector text;
  expires timestamptz;
BEGIN
  PERFORM 1 FROM public.tenants WHERE id=p_tenant_id AND status='active' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM authz.platform_operators WHERE user_id=actor FOR SHARE;
  PERFORM platform.require_operator();
  login := private.login_by_email(mailbox);
  IF p_kind='invitation' THEN
    SELECT i.selector, i.expires_at, i.role::text INTO invitation_selector, expires, surface
      FROM platform.tenant_provisioning p JOIN public.membership_invitations i
        ON i.tenant_id=p.tenant_id
     WHERE p.tenant_id=p_tenant_id AND p.core_completed_at IS NOT NULL
       AND i.id=p_target_id AND i.status='issued' AND i.revoked_at IS NULL AND i.accepted_at IS NULL
       AND i.expires_at>clock_timestamp()+interval '1 minute'
       AND i.email_normalized=mailbox AND i.is_tenant_admin AND i.purpose='operator_admin_invite'
       AND i.delivery_mode='operator_handoff' AND i.role='staff'
       AND NOT EXISTS (SELECT 1 FROM authz.memberships m WHERE m.tenant_id=p.tenant_id
           AND m.is_tenant_admin AND m.is_active AND m.revoked_at IS NULL)
     FOR UPDATE OF i;
  ELSIF p_kind='recovery' THEN
    SELECT CASE WHEN m.role='donor' THEN 'donor_account' ELSE m.role::text END INTO surface
      FROM authz.memberships m
     WHERE m.tenant_id=p_tenant_id AND m.id=p_target_id AND m.user_id=login
       AND m.is_active AND m.revoked_at IS NULL AND private.recovery_recipient_eligible(p_tenant_id,login)
       AND NOT EXISTS (SELECT 1 FROM public.tenant_email_settings s WHERE s.tenant_id=m.tenant_id
         AND s.is_connected AND s.domain_authenticated AND nullif(btrim(s.resend_api_key_encrypted),'') IS NOT NULL
         AND nullif(btrim(s.default_from_email),'') IS NOT NULL)
     FOR SHARE OF m;
  END IF;
  IF surface IS NULL OR private.protected_link_host(p_tenant_id,0,surface) IS NULL THEN
    RAISE insufficient_privilege;
  END IF;
  RETURN jsonb_build_object('email',mailbox,'user_id',login,'surface',surface,
    'invitation_selector',invitation_selector,'expires_at',expires);
END;
$$;
REVOKE ALL ON FUNCTION platform.operator_handoff_target(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION platform.operator_handoff_target(uuid,uuid,text,text) TO authenticated;

CREATE FUNCTION public.operator_handoff_target(p_tenant_id uuid,p_target_id uuid,p_kind text,p_email text) RETURNS jsonb
LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
  SELECT platform.operator_handoff_target(p_tenant_id,p_target_id,p_kind,p_email);
$$;
REVOKE ALL ON FUNCTION public.operator_handoff_target(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.operator_handoff_target(uuid,uuid,text,text) TO authenticated;

CREATE FUNCTION platform.issue_operator_handoff(p_tenant_id uuid,p_target_id uuid,p_kind text,p_email text,p_user_id uuid,p_selector text,p_digest bytea,p_sealed bytea,p_invite_digest bytea) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid := platform.require_operator();
  target jsonb;
  host_name text;
  expires timestamptz;
BEGIN
  target := platform.operator_handoff_target(p_tenant_id,p_target_id,p_kind,p_email);
  IF p_user_id IS NULL OR (target->>'user_id')::uuid IS DISTINCT FROM p_user_id
     OR p_sealed IS NULL OR octet_length(p_sealed) NOT BETWEEN 1 AND 8192
     OR (p_kind='invitation' AND octet_length(p_invite_digest) IS DISTINCT FROM 32) THEN
    RAISE insufficient_privilege;
  END IF;
  host_name := private.protected_link_host(p_tenant_id,0,target->>'surface');
  expires := least(now()+interval '15 minutes',(target->>'expires_at')::timestamptz);
  IF p_kind='invitation' THEN
    UPDATE public.membership_invitations SET verifier_digest=p_invite_digest, updated_at=clock_timestamp()
     WHERE tenant_id=p_tenant_id AND id=p_target_id;
  END IF;
  UPDATE public.protected_action_links SET status='replaced', ended_at=now(),sealed_credential=NULL,seal_version=NULL
   WHERE tenant_id=p_tenant_id AND kind=p_kind AND recipient_email_normalized=target->>'email'
     AND status IN ('issued','redeemed','opened');
  INSERT INTO public.protected_action_links(tenant_id,kind,surface,host,name_generation,recipient_user_id,
    recipient_email_normalized,recipient_epoch,selector,verifier_digest_version,verifier_digest,seal_version,
    sealed_credential,expires_at,status,invitation_id)
  VALUES(p_tenant_id,p_kind,target->>'surface',host_name,0,p_user_id,target->>'email',
    private.login_link_epoch(p_user_id),p_selector,1,p_digest,1,p_sealed,expires,'issued',
    CASE WHEN p_kind='invitation' THEN p_target_id END);
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES(p_tenant_id,actor,'operator_handoff_issued',CASE WHEN p_kind='invitation' THEN 'membership_invitation' ELSE 'membership' END,
    p_target_id::text,jsonb_build_object('kind',p_kind,'expires_at',expires));
  RETURN jsonb_build_object('host',host_name,'expires_at',expires);
END;
$$;
REVOKE ALL ON FUNCTION platform.issue_operator_handoff(uuid,uuid,text,text,uuid,text,bytea,bytea,bytea) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION platform.issue_operator_handoff(uuid,uuid,text,text,uuid,text,bytea,bytea,bytea) TO authenticated;

CREATE FUNCTION public.issue_operator_handoff(p_tenant_id uuid,p_target_id uuid,p_kind text,p_email text,p_user_id uuid,p_selector text,p_digest bytea,p_sealed bytea,p_invite_digest bytea) RETURNS jsonb
LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
  SELECT platform.issue_operator_handoff(p_tenant_id,p_target_id,p_kind,p_email,p_user_id,p_selector,p_digest,p_sealed,p_invite_digest);
$$;
REVOKE ALL ON FUNCTION public.issue_operator_handoff(uuid,uuid,text,text,uuid,text,bytea,bytea,bytea) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.issue_operator_handoff(uuid,uuid,text,text,uuid,text,bytea,bytea,bytea) TO authenticated;

ALTER TABLE public.site_domains ADD COLUMN website_recheck jsonb;
INSERT INTO public.field_policies(record_type,field_key,surface,visible,editable,exportable,sensitivity_category)
SELECT 'site_domains','website_recheck',s,s='mission_control',false,false,'internal'
  FROM unnest(ARRAY['mission_control','donor','missionary','public','export']) s;

CREATE FUNCTION public.website_recheck_page(p_after bigint)
RETURNS TABLE(generation text, host text, record_name text, digest text, observed_at timestamptz)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
  SELECT d.generation::text,d.host,a.challenge_record_name,encode(a.challenge_sha256,'hex'),statement_timestamp()
    FROM public.site_domains d JOIN public.tenants t ON t.id=d.tenant_id AND t.status='active'
    LEFT JOIN public.site_domain_verification_attempts a ON a.tenant_id=d.tenant_id AND a.id=d.claim_attempt_id
   WHERE d.generation>p_after AND d.attached_at IS NOT NULL AND d.surfaces=ARRAY['website'] AND d.expected_project='donor'
     AND NOT private.is_reserved_domain_host(d.host)
     AND NOT EXISTS (SELECT 1 FROM private.core_surface_hosts h WHERE h.host=d.host)
   ORDER BY d.generation LIMIT 20;
$$;
REVOKE ALL ON FUNCTION public.website_recheck_page(bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.website_recheck_page(bigint) TO service_role;

CREATE FUNCTION private.save_website_recheck(p_tenant_id uuid,p_generation bigint,p_observed_at timestamptz,p_control boolean,p_https boolean,p_refusals boolean,p_registration text,p_expires_at timestamptz) RETURNS boolean
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF (p_registration IN ('unknown','ok','warning','critical') AND (p_registration='unknown')=(p_expires_at IS NULL)
    AND p_control IS NOT NULL AND p_https IS NOT NULL AND p_refusals IS NOT NULL
    AND p_observed_at<=clock_timestamp()) IS NOT TRUE THEN
    RAISE invalid_parameter_value;
  END IF;
  UPDATE public.site_domains d SET website_recheck=jsonb_build_object('observed_at',p_observed_at,
    'status',CASE WHEN p_control AND p_https AND p_refusals THEN 'healthy' ELSE 'degraded' END,
    'control',p_control,'https',p_https,'refusals',p_refusals,'registration',p_registration,'expires_at',p_expires_at)
   WHERE d.tenant_id=p_tenant_id AND d.tenant_id=nullif(current_setting('app.current_tenant_id',true),'')::uuid AND d.generation=p_generation
     AND d.attached_at IS NOT NULL AND d.surfaces=ARRAY['website'] AND d.expected_project='donor'
     AND NOT private.is_reserved_domain_host(d.host)
     AND NOT EXISTS (SELECT 1 FROM private.core_surface_hosts h WHERE h.host=d.host)
     AND EXISTS (SELECT 1 FROM public.tenants t WHERE t.id=d.tenant_id AND t.status='active')
     AND (d.website_recheck IS NULL OR (d.website_recheck->>'observed_at')::timestamptz<p_observed_at);
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION private.save_website_recheck(uuid,bigint,timestamptz,boolean,boolean,boolean,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.save_website_recheck(uuid,bigint,timestamptz,boolean,boolean,boolean,text,timestamptz) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.record_website_recheck(p_tenant_id uuid,p_generation bigint,p_observed_at timestamptz,p_control boolean,p_https boolean,p_refusals boolean,p_registration text,p_expires_at timestamptz) RETURNS boolean
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RETURN private.save_website_recheck(p_tenant_id,p_generation,p_observed_at,p_control,p_https,p_refusals,p_registration,p_expires_at);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.record_website_recheck(uuid,bigint,timestamptz,boolean,boolean,boolean,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_website_recheck(uuid,bigint,timestamptz,boolean,boolean,boolean,text,timestamptz) TO service_role;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.record_website_recheck(p_generation bigint,p_observed_at timestamptz,p_control boolean,p_https boolean,p_refusals boolean,p_registration text,p_expires_at timestamptz) RETURNS boolean
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  tenant uuid;
BEGIN
  SELECT d.tenant_id INTO tenant FROM public.site_domains d WHERE d.generation=p_generation;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN tenant_guard.record_website_recheck(tenant,p_generation,p_observed_at,p_control,p_https,p_refusals,p_registration,p_expires_at);
END;
$$;
REVOKE ALL ON FUNCTION public.record_website_recheck(bigint,timestamptz,boolean,boolean,boolean,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_website_recheck(bigint,timestamptz,boolean,boolean,boolean,text,timestamptz) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
