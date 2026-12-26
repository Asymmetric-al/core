-- Rollback of 20270357422300_al2147_guide_invitation.sql. Operator use only; the
-- migration runner never applies it. Run it only after the missionary release
-- that calls these functions is no longer serving. It drops the stored choices:
-- every hidden invitation is shown again.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.set_starting_guide_invitation_hidden(UUID, BOOLEAN);
DROP FUNCTION public.starting_guide_invitation_hidden(UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.set_starting_guide_invitation_hidden(UUID, BOOLEAN);
DROP FUNCTION tenant_guard.starting_guide_invitation_hidden(UUID);
RESET ROLE;
DROP TABLE private.hidden_guide_invitations;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
