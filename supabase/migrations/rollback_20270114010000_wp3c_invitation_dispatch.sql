-- Run before activation, or once activation is paused and all new invitation data
-- has been retired. Refuse a destructive contraction while anyone holds a link.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.workflow_dispatch_requests, public.membership_invitations IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.membership_invitations WHERE issuance_key IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.workflow_dispatch_requests WHERE workflow_name='membership/invitation.requested') THEN
    RAISE EXCEPTION 'Invitation dispatch data exists; keep the expanded schema' USING ERRCODE='55000';
  END IF;
END;
$$;
DROP FUNCTION public.mint_member_invitation(uuid,integer);
DROP FUNCTION tenant_guard.prepare_member_invitation(uuid,text,text,text,boolean,text,uuid,text);
REVOKE EXECUTE ON FUNCTION private.mail_bare_address(text) FROM tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.mint_member_invitation(uuid,uuid,integer);
RESET ROLE;
DROP FUNCTION private.member_invitation_handoff_allowed(uuid,text);
DROP FUNCTION private.member_invitation_sender_ready(uuid);
DROP TRIGGER check_member_invitation_accept_host ON public.membership_invitations;
DROP FUNCTION private.check_member_invitation_accept_host();
DROP POLICY member_invitation_dispatch_insert ON public.workflow_dispatch_requests;
REVOKE INSERT (id,tenant_id,product_area,workflow_name,subject_type,subject_id,idempotency_key)
  ON public.workflow_dispatch_requests FROM tenant_guard;
DELETE FROM public.field_policies WHERE record_type='membership_invitations'
  AND field_key IN ('issuance_key','issuance_host','dispatch_id','recipient_digest','minted_at');
ALTER TABLE public.membership_invitations
  DROP CONSTRAINT invitation_dispatch_shape, DROP CONSTRAINT invitation_dispatch_fk,
  DROP CONSTRAINT membership_invitations_delivery_mode_check,
  DROP COLUMN issuance_key, DROP COLUMN issuance_host, DROP COLUMN dispatch_id, DROP COLUMN recipient_digest, DROP COLUMN minted_at,
  ALTER COLUMN verifier_digest SET NOT NULL,
  ADD CONSTRAINT membership_invitations_verifier_digest_version_check CHECK (verifier_digest_version=1),
  ADD CONSTRAINT membership_invitations_delivery_mode_check CHECK (delivery_mode IN ('email','operator_handoff'));
ALTER TABLE public.workflow_dispatch_requests DROP CONSTRAINT invitation_dispatch_tenant_id_key;
NOTIFY pgrst,'reload schema';
COMMIT;
