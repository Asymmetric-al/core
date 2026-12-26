-- EXPAND-EXCEPTION: Each REVOKE ALL covers only a table or function this migration creates, before its one grant. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2147
--
-- AL-2147 (Phase 28, P28-C18): a missionary hides the Home invitation to the
-- starting guide, and brings it back (AC28-C41-02, C41-03, C45-05, R39-01).
--
-- 1. private.hidden_guide_invitations, new: one row while a person hides the
--    invitation in one organization, and no row otherwise. It holds the two keys
--    and nothing else: no date, no release and no count, because it is a
--    presentation choice and not evidence of use. It does not refer to the
--    guide, so a new version, Disable and a new offer leave it as it is.
-- 2. tenant_guard.starting_guide_invitation_hidden(uuid) and
--    tenant_guard.set_starting_guide_invitation_hidden(uuid, boolean), new, each
--    with a public wrapper: a missionary reads and changes their own choice in
--    the organization of the request. Neither takes a person. No staff reader
--    exists and no audit entry is written.
--
-- No row is read or changed here. Locks: the two foreign keys take SHARE ROW
-- EXCLUSIVE on tenants and auth.users for a catalog change; lock_timeout stops
-- rather than queue behind traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at the CREATE TABLE (42P07). This file has committed when this read-only
-- check is true (false, never an error, before it has):
-- Check begins
--   SELECT pg_catalog.to_regclass('private.hidden_guide_invitations') IS NOT NULL AS committed;
-- Check ends
-- If it is true, add the ledger row (docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing"). If it is false, nothing was
-- created: run this file again.
--
-- Grants: docs/security/function-execute-grants/al-2147-guide-invitation.md.
-- Down: rollback_20270357422300_al2147_guide_invitation.sql, after the missionary
-- release that calls the two public functions is no longer serving.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.hidden_guide_invitations (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  CONSTRAINT hidden_guide_invitations_pkey PRIMARY KEY (user_id, tenant_id)
);

CREATE INDEX hidden_guide_invitations_tenant_idx
  ON private.hidden_guide_invitations (tenant_id);

ALTER TABLE private.hidden_guide_invitations OWNER TO postgres;
ALTER TABLE private.hidden_guide_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.hidden_guide_invitations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.hidden_guide_invitations
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, DELETE ON TABLE private.hidden_guide_invitations TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.hidden_guide_invitations
  FOR ALL TO tenant_guard
  USING (
    tenant_id = (SELECT tenant_guard.current_tenant_id())
    AND user_id = (SELECT tenant_guard.caller_id())
  )
  WITH CHECK (
    tenant_id = (SELECT tenant_guard.current_tenant_id())
    AND user_id = (SELECT tenant_guard.caller_id())
  );

COMMENT ON TABLE private.hidden_guide_invitations IS
  'One row while a missionary hides the Home invitation to the starting guide in one organization (AL-2147). A presentation choice: no date, no release, no staff reader.';

CREATE FUNCTION tenant_guard.starting_guide_invitation_hidden(
  p_tenant_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'tenant_guard: the starting guide is read by a missionary of this organization'
      USING ERRCODE = '42501';
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM private.hidden_guide_invitations AS choice
     WHERE choice.tenant_id = v_ctx.tenant_id
       AND choice.user_id = v_ctx.actor_id
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.starting_guide_invitation_hidden(UUID) IS
  'AL-2147: whether the calling missionary hides the Home invitation to the starting guide in this organization.';
REVOKE ALL ON FUNCTION tenant_guard.starting_guide_invitation_hidden(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.starting_guide_invitation_hidden(UUID) TO authenticated;

CREATE FUNCTION tenant_guard.set_starting_guide_invitation_hidden(
  p_tenant_id UUID,
  p_hidden BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, NULL);

  IF p_hidden IS NULL THEN
    RAISE EXCEPTION 'Say whether the invitation is hidden or shown'
      USING ERRCODE = '22023';
  END IF;

  IF p_hidden THEN
    INSERT INTO private.hidden_guide_invitations (tenant_id, user_id)
    VALUES (v_ctx.tenant_id, v_ctx.actor_id)
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM private.hidden_guide_invitations AS choice
     WHERE choice.tenant_id = v_ctx.tenant_id
       AND choice.user_id = v_ctx.actor_id;
  END IF;

  RETURN p_hidden;
END;
$$;

COMMENT ON FUNCTION tenant_guard.set_starting_guide_invitation_hidden(UUID, BOOLEAN) IS
  'AL-2147: the calling missionary hides the Home invitation to the starting guide in this organization, or brings it back.';
REVOKE ALL ON FUNCTION tenant_guard.set_starting_guide_invitation_hidden(UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_starting_guide_invitation_hidden(UUID, BOOLEAN) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.starting_guide_invitation_hidden(UUID) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.set_starting_guide_invitation_hidden(UUID, BOOLEAN) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.starting_guide_invitation_hidden(p_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.starting_guide_invitation_hidden(p_tenant_id);
$$;

ALTER FUNCTION public.starting_guide_invitation_hidden(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.starting_guide_invitation_hidden(UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.starting_guide_invitation_hidden(UUID) TO authenticated;

CREATE FUNCTION public.set_starting_guide_invitation_hidden(p_tenant_id UUID, p_hidden BOOLEAN)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_starting_guide_invitation_hidden(p_tenant_id, p_hidden);
$$;

ALTER FUNCTION public.set_starting_guide_invitation_hidden(UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_starting_guide_invitation_hidden(UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.set_starting_guide_invitation_hidden(UUID, BOOLEAN) TO authenticated;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
