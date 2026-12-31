-- AL-2671: a confirmation belongs to what the person read.
--
-- The contribution contract asks that staff read the consequence for the donor
-- before they confirm. A second refund, a new fund name or a restricted worker
-- name can change that consequence without a new gift revision, and it can do so
-- between the reading and the click.
--
-- 1. public.apply_reviewed_gift_item, public.request_reviewed_gift_change and
--    public.decide_reviewed_gift_change take the version that
--    public.preview_posted_gift_change answered. In one transaction they hold
--    the gift, compute the effect again with that same function, compare the
--    versions and then call the command in force: apply_posted_gift_item,
--    request_contribution_change or decide_contribution_change_request. Another
--    version is a conflict (40001) and nothing is written. So is a change that
--    was possible when the person read its effect and no longer is.
-- 2. Without a version they refuse (22023) and ask for a reload. A command or a
--    request that was already carried out answers as before under its key, and a
--    refused request needs no version, because it changes nothing for the donor.
-- 3. private.hold_reviewed_gift takes the locks of the commands in their order
--    before the comparison: the workers and the payment account, the donation,
--    the gift, and the funds that are named to the donor.
--
-- The running release keeps working: it calls the three commands in force, and
-- they do not change. Everything here is added.
--
-- No table, column, index, trigger, policy or row changes.
--
-- Recovery. This file can run twice. Everything commits together. If it
-- committed but its ledger row is missing, run it again. It has committed when
-- this read-only check is true: SELECT pg_catalog.to_regprocedure(
-- 'public.decide_reviewed_gift_change(uuid,text,text,boolean,text)') IS NOT NULL.
--
-- Down: rollback_20270357366757_al2671_reviewed_corrections.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.hold_reviewed_gift(p_tenant_id uuid, p_gift_id uuid, p_action text, p_proposal jsonb)
 RETURNS void
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_target text := pg_catalog.lower(p_proposal ->> 'fundId');
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  IF p_action IN ('amount_correction', 'fund_correction', 'designation_correction') THEN
    PERFORM p.id
       FROM public.parties AS p
       JOIN public.missionaries AS m
         ON m.tenant_id = p.tenant_id
        AND m.party_id = p.id
      WHERE p.tenant_id = p_tenant_id
        AND m.id IN (
          SELECT t.missionary_id
            FROM private.posted_gift_line_targets AS t
           WHERE t.tenant_id = p_tenant_id
             AND t.posted_gift_id = p_gift_id
          UNION ALL
          SELECT f.missionary_id
            FROM public.funds AS f
           WHERE f.tenant_id = p_tenant_id
             AND f.id::text = v_target
        )
      ORDER BY p.id
        FOR SHARE OF p;
  ELSIF p_action = 'refund' THEN
    PERFORM b.id
       FROM public.posted_gifts AS g
       JOIN public.donations AS d
         ON d.tenant_id = g.tenant_id
        AND d.id = g.donation_id
       JOIN public.payment_account_bindings AS b
         ON b.tenant_id = d.tenant_id
        AND b.id = d.payment_account_binding_id
      WHERE g.tenant_id = p_tenant_id
        AND g.id = p_gift_id
        FOR SHARE OF b;
  END IF;

  PERFORM d.id
     FROM public.donations AS d
     JOIN public.posted_gifts AS g
       ON g.tenant_id = d.tenant_id
      AND g.donation_id = d.id
    WHERE g.tenant_id = p_tenant_id
      AND g.id = p_gift_id
      FOR NO KEY UPDATE OF d;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_gift_id::text, 2681));

  IF p_action IN ('amount_correction', 'fund_correction', 'designation_correction') THEN
    PERFORM f.id
       FROM public.funds AS f
      WHERE f.tenant_id = p_tenant_id
        AND (f.id::text = v_target OR f.id IN (
          SELECT t.fund_id
            FROM private.posted_gift_line_targets AS t
           WHERE t.tenant_id = p_tenant_id
             AND t.posted_gift_id = p_gift_id
        ))
      ORDER BY f.id
        FOR SHARE OF f;
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION private.hold_reviewed_gift(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.hold_reviewed_gift(uuid, uuid, text, jsonb) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.require_reviewed_effect(p_tenant_id uuid, p_gift_id uuid, p_revision integer, p_action text, p_proposal jsonb, p_request_id uuid, p_reviewed_version text)
 RETURNS void
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  shown jsonb;
BEGIN
  IF p_reviewed_version IS NULL THEN
    RAISE EXCEPTION 'Reload this page to see what the donor will see, then confirm again.' USING ERRCODE = '22023';
  END IF;
  PERFORM private.hold_reviewed_gift(p_tenant_id, p_gift_id, p_action, p_proposal);
  -- The person read an effect of this change, so a refusal here means that it
  -- changed since. The next preview gives the reason.
  BEGIN
    shown := tenant_guard.preview_posted_gift_change(
      p_tenant_id, p_gift_id, p_revision,
      CASE WHEN p_request_id IS NULL THEN p_action END,
      CASE WHEN p_request_id IS NULL THEN p_proposal END,
      p_request_id
    );
  EXCEPTION WHEN SQLSTATE '22023' THEN
    shown := NULL;
  END;
  IF shown ->> 'version' IS DISTINCT FROM p_reviewed_version THEN
    RAISE EXCEPTION 'What the donor will see has changed. Read it again, then confirm.' USING ERRCODE = '40001';
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION private.require_reviewed_effect(uuid, uuid, integer, text, jsonb, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.require_reviewed_effect(uuid, uuid, integer, text, jsonb, uuid, text) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.apply_reviewed_gift_item(p_tenant_id uuid, p_gift_id uuid, p_command uuid, p_action text, p_proposal jsonb, p_revision integer, p_reason text, p_confirmed boolean, p_reviewed_version text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  ctx tenant_guard.command_context;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.gifts.manage');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Select an assignment' USING ERRCODE = '42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(ctx, 'admin.gifts.manage');
  PERFORM private.confirm_contribution_change(p_reason, p_confirmed);
  IF p_command IS NULL THEN
    RAISE EXCEPTION 'Invalid posted action' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(ctx.tenant_id::text || p_command::text, 26817));
  IF NOT EXISTS (
    SELECT 1
      FROM private.posted_item_commands AS c
     WHERE c.tenant_id = ctx.tenant_id
       AND c.command_id = p_command
  ) THEN
    PERFORM private.require_reviewed_effect(ctx.tenant_id, p_gift_id, p_revision, p_action, p_proposal, NULL, p_reviewed_version);
  END IF;
  RETURN tenant_guard.apply_posted_gift_item(ctx.tenant_id, p_gift_id, p_command, p_action, p_proposal, p_revision, p_reason, p_confirmed);
END
$function$;
REVOKE ALL ON FUNCTION tenant_guard.apply_reviewed_gift_item(uuid, uuid, uuid, text, jsonb, integer, text, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.apply_reviewed_gift_item(uuid, uuid, uuid, text, jsonb, integer, text, boolean, text) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.request_reviewed_gift_change(p_tenant_id uuid, p_gift_id uuid, p_command uuid, p_action text, p_proposal jsonb, p_revision integer, p_reason text, p_confirmed boolean, p_reviewed_version text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  ctx tenant_guard.command_context;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.request_corrections');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE = '42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(ctx, 'contributions.request_corrections');
  PERFORM private.confirm_contribution_change(p_reason, p_confirmed);
  IF p_command IS NULL OR pg_catalog.jsonb_typeof(p_proposal) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid change request.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(ctx.tenant_id::text || p_command::text, 26817));
  IF NOT EXISTS (
    SELECT 1
      FROM public.contribution_correction_requests AS r
     WHERE r.tenant_id = ctx.tenant_id
       AND r.requester_assignment_id = ctx.assignment_id
       AND r.request_command_id = p_command
  ) THEN
    PERFORM private.require_reviewed_effect(ctx.tenant_id, p_gift_id, p_revision, p_action, p_proposal, NULL, p_reviewed_version);
  END IF;
  RETURN tenant_guard.request_contribution_change(
    ctx.tenant_id, p_gift_id, p_action,
    p_proposal || pg_catalog.jsonb_build_object('reviewedRevision', p_revision),
    p_reason, p_confirmed, p_command, false
  );
END
$function$;
REVOKE ALL ON FUNCTION tenant_guard.request_reviewed_gift_change(uuid, uuid, uuid, text, jsonb, integer, text, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_reviewed_gift_change(uuid, uuid, uuid, text, jsonb, integer, text, boolean, text) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.decide_reviewed_gift_change(p_tenant_id uuid, p_request_id uuid, p_decision text, p_reason text, p_confirmed boolean, p_reviewed_version text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  ctx tenant_guard.command_context;
  asker tenant_guard.command_context;
  asked record;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.approve_corrections');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE = '42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(ctx, 'contributions.approve_corrections');
  PERFORM private.confirm_contribution_change(p_reason, p_confirmed);
  IF p_decision = 'approve' THEN
    SELECT r.status, r.action_type, r.payload, r.posted_gift_id, r.expected_revision,
           r.requested_by_profile_id, r.requester_assignment_id
      INTO asked
      FROM public.contribution_correction_requests AS r
     WHERE r.tenant_id = ctx.tenant_id
       AND r.id = p_request_id
       AND r.posted_gift_id IS NOT NULL
       FOR UPDATE;
    IF FOUND AND asked.status = 'decision_pending' AND asked.requested_by_profile_id IS DISTINCT FROM ctx.actor_id THEN
      -- The command in force locks the assignment of the person who asked
      -- before it locks the gift.
      asker := ctx;
      asker.actor_id := asked.requested_by_profile_id;
      asker.assignment_id := asked.requester_assignment_id;
      PERFORM tenant_guard.lock_live_assignment(asker, 'contributions.request_corrections');
      IF asked.action_type = 'refund' THEN
        PERFORM tenant_guard.lock_live_assignment(asker, 'contributions.run_refunds');
      END IF;
      PERFORM private.require_reviewed_effect(
        ctx.tenant_id, asked.posted_gift_id, asked.expected_revision::integer,
        asked.action_type, asked.payload, p_request_id, p_reviewed_version
      );
    END IF;
  END IF;
  RETURN tenant_guard.decide_contribution_change_request(ctx.tenant_id, p_request_id, p_decision, p_reason, p_confirmed);
END
$function$;
REVOKE ALL ON FUNCTION tenant_guard.decide_reviewed_gift_change(uuid, uuid, text, text, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.decide_reviewed_gift_change(uuid, uuid, text, text, boolean, text) TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.apply_reviewed_gift_item(p_gift_id uuid, p_command uuid, p_action text, p_proposal jsonb, p_revision integer, p_reason text, p_confirmed boolean, p_reviewed_version text)
 RETURNS jsonb
 LANGUAGE sql
 VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.apply_reviewed_gift_item(authz.request_tenant_id(), p_gift_id, p_command, p_action, p_proposal, p_revision, p_reason, p_confirmed, p_reviewed_version)
$function$;
REVOKE ALL ON FUNCTION public.apply_reviewed_gift_item(uuid, uuid, text, jsonb, integer, text, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_reviewed_gift_item(uuid, uuid, text, jsonb, integer, text, boolean, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.request_reviewed_gift_change(p_gift_id uuid, p_command uuid, p_action text, p_proposal jsonb, p_revision integer, p_reason text, p_confirmed boolean, p_reviewed_version text)
 RETURNS jsonb
 LANGUAGE sql
 VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.request_reviewed_gift_change(authz.request_tenant_id(), p_gift_id, p_command, p_action, p_proposal, p_revision, p_reason, p_confirmed, p_reviewed_version)
$function$;
REVOKE ALL ON FUNCTION public.request_reviewed_gift_change(uuid, uuid, text, jsonb, integer, text, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_reviewed_gift_change(uuid, uuid, text, jsonb, integer, text, boolean, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.decide_reviewed_gift_change(p_request_id uuid, p_decision text, p_reason text, p_confirmed boolean, p_reviewed_version text)
 RETURNS jsonb
 LANGUAGE sql
 VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.decide_reviewed_gift_change(authz.request_tenant_id(), p_request_id, p_decision, p_reason, p_confirmed, p_reviewed_version)
$function$;
REVOKE ALL ON FUNCTION public.decide_reviewed_gift_change(uuid, text, text, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_reviewed_gift_change(uuid, text, text, boolean, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
