-- EXPAND-EXCEPTION: Repoints one read policy so that it admits more rows of the same organization and drops none. Each REVOKE ALL covers only a function this migration creates, before its one grant. issue=AL-3534
--
-- AL-3534: a person who gave to a missionary reads that missionary's
-- partners-only updates, unless the missionary removed them (ADR-0242,
-- decision 2, path 1, and decision 4).
--
-- 1. private.update_partner_assignments(...), new: the one rule. It returns the
--    ministry assignments whose partners-only updates a signed-in person may
--    read in one organization. The person is the Party their sign-in is linked
--    to, so every sign-in of that Party gets the same answer. Admitted are
--      - an approved follow, as before;
--      - a gift to that missionary of which something is kept. For a posted gift
--        that is private.posted_gift_current_lines: after corrections, voids
--        and refunds, without the fee line. For a gift in the older format it is
--        private.legacy_gift_worker_view: completed, and not refunded in full.
--    A follow with the status 'removed' ends both. An anonymous gift counts,
--    because the rule names nobody to the missionary.
-- 2. The three places that decide who reads an update now ask that rule:
--    the policy "posts tenant read" (through authz.caller_partner_assignments(),
--    new), private.caller_can_read_post (comments, authors, reactions) and
--    private.approved_update_audience (private photos, comment names). Every
--    other condition of the three stays as it is. A partners-only update that
--    names no ministry assignment still opens to no partner.
-- 3. public.set_partner_update_access(...), new: a missionary removes a partner
--    from their partners-only updates, or lets them back in. It works on the
--    partners the missionary sees by name, writes one row of public.follows and
--    one audit entry for each change, and answers NULL for anybody else.
-- 4. public.missionary_removed_update_readers(uuid[]), new: of the partners asked
--    about, those the missionary removed. It says nothing about gifts.
--
-- No row is read or changed here. Locks: ALTER POLICY and CREATE POLICY take
-- ACCESS EXCLUSIVE on posts and follows for a catalog change; lock_timeout stops
-- rather than queue behind traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at the first CREATE FUNCTION (42723). This file has committed when this
-- read-only check is true (false, never an error, before it has):
-- Check begins
--   SELECT
--     pg_catalog.to_regprocedure('private.update_partner_assignments(uuid,uuid,uuid)') IS NOT NULL
--     AND pg_catalog.to_regprocedure('authz.caller_partner_assignments()') IS NOT NULL
--     AND pg_catalog.to_regprocedure('tenant_guard.set_partner_update_access(uuid,uuid,boolean)') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.set_partner_update_access(uuid,uuid,boolean)') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.missionary_removed_update_readers(uuid[])') IS NOT NULL
--     AND EXISTS (
--       SELECT 1
--         FROM pg_catalog.pg_policies AS p
--        WHERE p.schemaname = 'public'
--          AND p.tablename = 'posts'
--          AND p.policyname = 'posts tenant read'
--          AND p.qual LIKE '%authz.caller_partner_assignments()%'
--     ) AS committed;
-- Check ends
-- If it is true, add the ledger row (docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing"). If it is false, nothing was
-- created: run this file again.
--
-- Grants: docs/security/function-execute-grants/al-3534-partner-updates.md.
-- Down: rollback_20270357422000_al3534_givers_read_partner_updates.sql, after the
-- missionary release that calls the two public functions is no longer serving.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.update_partner_assignments(
  p_tenant_id uuid,
  p_user_id uuid,
  p_assignment_id uuid DEFAULT NULL
)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SET search_path = ''
AS $function$
  WITH reader AS MATERIALIZED (
    SELECT donor.id
      FROM public.account_links AS link
      JOIN public.donors AS donor
        ON donor.tenant_id = link.tenant_id
       AND donor.party_id = link.party_id
     WHERE link.tenant_id = p_tenant_id
       AND link.user_id = p_user_id
  ),
  followed AS MATERIALIZED (
    SELECT follow.ministry_assignment_id AS worker_id, follow.status
      FROM reader
      JOIN public.follows AS follow
        ON follow.donor_id = reader.id
     WHERE follow.tenant_id = p_tenant_id
       AND follow.status IN ('approved', 'removed')
       AND (p_assignment_id IS NULL OR follow.ministry_assignment_id = p_assignment_id)
  ),
  posted AS MATERIALIZED (
    SELECT DISTINCT gift.id AS gift_id, target.missionary_id AS worker_id
      FROM reader
      JOIN public.posted_gifts AS gift
        ON gift.donor_id = reader.id
      JOIN private.posted_gift_line_targets AS target
        ON target.tenant_id = gift.tenant_id
       AND target.posted_gift_id = gift.id
     WHERE gift.tenant_id = p_tenant_id
       AND target.missionary_id IS NOT NULL
       AND NOT target.is_fee_cover
       AND (p_assignment_id IS NULL OR target.missionary_id = p_assignment_id)
  ),
  older_gift AS MATERIALIZED (
    SELECT gift.id, gift.missionary_id
      FROM reader
      JOIN public.donations AS gift
        ON gift.donor_id = reader.id
     WHERE gift.tenant_id = p_tenant_id
       AND gift.intake_format = 'legacy_header'
  ),
  older AS MATERIALIZED (
    SELECT gift.id AS gift_id, gift.missionary_id AS worker_id
      FROM older_gift AS gift
     WHERE gift.missionary_id IS NOT NULL
       AND (p_assignment_id IS NULL OR gift.missionary_id = p_assignment_id)
    UNION
    SELECT gift.id, worker.id
      FROM older_gift AS gift
      JOIN public.contribution_adjustments AS adjustment
        ON adjustment.tenant_id = p_tenant_id
       AND adjustment.donation_id = gift.id
       AND adjustment.status = 'applied'
     CROSS JOIN LATERAL (
       SELECT adjustment.effective_values ->> 'missionaryId' AS worker_id
       UNION ALL
       SELECT line.value ->> 'missionaryId'
         FROM pg_catalog.jsonb_array_elements(
           CASE
             WHEN pg_catalog.jsonb_typeof(adjustment.effective_values -> 'designationLines') = 'array'
               THEN adjustment.effective_values -> 'designationLines'
             ELSE '[]'::jsonb
           END
         ) AS line(value)
     ) AS moved
      JOIN public.missionaries AS worker
        ON worker.tenant_id = p_tenant_id
       AND worker.id::text = moved.worker_id
     WHERE p_assignment_id IS NULL OR worker.id = p_assignment_id
  ),
  candidate AS (
    SELECT followed.worker_id FROM followed WHERE followed.status = 'approved'
    UNION
    SELECT posted.worker_id FROM posted
    UNION
    SELECT older.worker_id FROM older
  )
  SELECT candidate.worker_id
    FROM candidate
   WHERE NOT EXISTS (
           SELECT 1
             FROM followed
            WHERE followed.worker_id = candidate.worker_id
              AND followed.status = 'removed'
         )
     AND (
       EXISTS (
         SELECT 1
           FROM followed
          WHERE followed.worker_id = candidate.worker_id
            AND followed.status = 'approved'
       )
       OR EXISTS (
         SELECT 1
           FROM posted
          CROSS JOIN LATERAL (
            SELECT 1
              FROM private.posted_gift_current_lines AS line
             WHERE line.tenant_id = p_tenant_id
               AND line.posted_gift_id = posted.gift_id
               AND line.missionary_id = candidate.worker_id
               AND line.effective_amount_cents > 0
             LIMIT 1
          ) AS kept
          WHERE posted.worker_id = candidate.worker_id
       )
       OR EXISTS (
         SELECT 1
           FROM older
          CROSS JOIN LATERAL private.legacy_gift_worker_view(p_tenant_id, older.gift_id, candidate.worker_id) AS own
          WHERE older.worker_id = candidate.worker_id
            AND own.holds
            AND own.status = 'completed'
            AND own.amount > COALESCE(own.refund_amount, 0::bigint)
       )
     );
$function$;

ALTER FUNCTION private.update_partner_assignments(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.update_partner_assignments(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.update_partner_assignments(uuid, uuid, uuid) IS
  'AL-3534, ADR-0242: the ministry assignments whose partners-only updates a person may read in one organization, by an approved follow or a gift of which something is kept, unless the missionary removed them. The third argument narrows the answer to one assignment.';

CREATE FUNCTION authz.caller_partner_assignments()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT partner.worker_id
    FROM private.update_partner_assignments(authz.current_tenant_id(), auth.uid()) AS partner(worker_id);
$function$;

ALTER FUNCTION authz.caller_partner_assignments() OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.caller_partner_assignments()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.caller_partner_assignments() TO authenticated;

COMMENT ON FUNCTION authz.caller_partner_assignments() IS
  'The ministry assignments whose partners-only updates the signed-in caller may read in the request''s tenant, for the policy "posts tenant read" (AL-3534).';

ALTER POLICY "posts tenant read" ON public.posts
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      (
        author_user_id = (SELECT authz.current_user_id())
        AND (SELECT authz.assignment_is('missionary'::authz.membership_role))
      )
      OR (
        status IN ('published', 'hidden', 'flagged')
        AND (SELECT authz.assignment_holds('updates.review'))
      )
      OR (
        review_state = 'approved'
        AND status = 'published'
        AND NOT worker_withheld
        AND (
          visibility = 'public'
          OR (SELECT authz.staff_read())
          OR (
            visibility = 'partners_only'
            AND (SELECT authz.assignment_is('donor'::authz.membership_role))
            AND ministry_assignment_id IN (SELECT authz.caller_partner_assignments())
          )
        )
      )
    )
  );

CREATE OR REPLACE FUNCTION private.caller_can_read_post(
  p_tenant_id uuid,
  p_user_id uuid,
  p_role authz.membership_role,
  p_assignment_id uuid,
  p_post public.posts
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT p_post.tenant_id = p_tenant_id
     AND (
       (
         p_post.author_user_id = p_user_id
         AND p_role = 'missionary'::authz.membership_role
       )
       OR (
         p_post.status = ANY (ARRAY['published'::TEXT, 'hidden'::TEXT, 'flagged'::TEXT])
         AND 'updates.review'::TEXT = ANY (authz.assignment_capabilities(p_assignment_id))
       )
       OR (
         p_post.review_state = 'approved'::TEXT
         AND p_post.status = 'published'::TEXT
         AND NOT p_post.worker_withheld
         AND (
           p_post.visibility = 'public'::TEXT
           OR p_role = 'staff'::authz.membership_role
           OR (
             p_post.visibility = 'partners_only'::TEXT
             AND p_role = 'donor'::authz.membership_role
             AND p_post.ministry_assignment_id IS NOT NULL
             AND EXISTS (
               SELECT 1
                 FROM private.update_partner_assignments(p_tenant_id, p_user_id, p_post.ministry_assignment_id)
             )
           )
         )
       )
     );
$function$;

CREATE OR REPLACE FUNCTION private.approved_update_audience(post public.posts)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT post.tenant_id = (SELECT authz.current_tenant_id())
     AND post.status = 'published' AND post.review_state = 'approved' AND NOT post.worker_withheld
     AND (
       post.visibility = 'public'
       OR (post.author_user_id = (SELECT auth.uid()) AND (SELECT authz.assignment_is('missionary')))
       OR (SELECT authz.assignment_holds('updates.review'))
       OR (
         post.visibility = 'partners_only' AND (SELECT authz.assignment_is('donor'))
         AND post.ministry_assignment_id IS NOT NULL
         AND EXISTS (
           SELECT 1
             FROM private.update_partner_assignments(post.tenant_id, (SELECT auth.uid()), post.ministry_assignment_id)
         )
       )
     );
$function$;

CREATE POLICY tenant_guard_isolation
  ON public.follows
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.follows TO tenant_guard;

CREATE FUNCTION tenant_guard.set_partner_update_access(
  p_tenant_id uuid,
  p_donor_id uuid,
  p_removed boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker uuid;
  v_changed integer;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);

  IF p_removed IS NULL THEN
    RAISE EXCEPTION 'Say whether the partner is removed or let back in'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.donors AS donor
     WHERE donor.id = p_donor_id
       AND donor.tenant_id = v_ctx.tenant_id
       AND donor.ministry_assignment_id = v_worker
       AND private.donor_is_anonymous_to_recipient_by_id(v_ctx.tenant_id, donor.id) IS FALSE
       AND private.donor_is_restricted_by_id(v_ctx.tenant_id, donor.id) IS FALSE
  ) THEN
    RETURN NULL;
  END IF;

  IF p_removed THEN
    INSERT INTO public.follows AS follow (tenant_id, donor_id, ministry_assignment_id, status)
    VALUES (v_ctx.tenant_id, p_donor_id, v_worker, 'removed')
    ON CONFLICT (donor_id, ministry_assignment_id) DO UPDATE
       SET status = 'removed',
           approved_at = CASE
             WHEN follow.status = 'approved'
               THEN COALESCE(follow.approved_at, follow.created_at, pg_catalog.now())
           END
     WHERE follow.status <> 'removed';
    GET DIAGNOSTICS v_changed = ROW_COUNT;
  ELSE
    WITH approved AS (
      UPDATE public.follows AS follow
         SET status = 'approved'
       WHERE follow.tenant_id = v_ctx.tenant_id
         AND follow.donor_id = p_donor_id
         AND follow.ministry_assignment_id = v_worker
         AND follow.status = 'removed'
         AND follow.approved_at IS NOT NULL
      RETURNING follow.id
    ),
    cleared AS (
      DELETE FROM public.follows AS follow
       WHERE follow.tenant_id = v_ctx.tenant_id
         AND follow.donor_id = p_donor_id
         AND follow.ministry_assignment_id = v_worker
         AND follow.status = 'removed'
         AND follow.approved_at IS NULL
      RETURNING follow.id
    )
    SELECT (SELECT pg_catalog.count(*) FROM approved) + (SELECT pg_catalog.count(*) FROM cleared)
      INTO v_changed;
  END IF;

  IF v_changed > 0 THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      CASE WHEN p_removed THEN 'ministry_update.partner_removed' ELSE 'ministry_update.partner_restored' END,
      'donor',
      p_donor_id::text,
      pg_catalog.jsonb_build_object('assignment_id', v_ctx.assignment_id, 'ministry_assignment_id', v_worker)
    );
  END IF;

  RETURN TRUE;
END;
$function$;

COMMENT ON FUNCTION tenant_guard.set_partner_update_access(uuid, uuid, boolean) IS
  'AL-3534: a missionary removes a partner they see by name from their partners-only updates, or lets them back in. NULL when the partner is not theirs to see.';
REVOKE ALL ON FUNCTION tenant_guard.set_partner_update_access(uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_partner_update_access(uuid, uuid, boolean) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.set_partner_update_access(uuid, uuid, boolean) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_partner_update_access(
  p_tenant_id uuid,
  p_donor_id uuid,
  p_removed boolean
)
RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT tenant_guard.set_partner_update_access(p_tenant_id, p_donor_id, p_removed);
$function$;

ALTER FUNCTION public.set_partner_update_access(uuid, uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_partner_update_access(uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.set_partner_update_access(uuid, uuid, boolean) TO authenticated;

CREATE FUNCTION public.missionary_removed_update_readers(p_donor_ids uuid[])
RETURNS TABLE (donor_id uuid)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
ROWS 100
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF pg_catalog.cardinality(p_donor_ids) > 250 THEN
    RAISE EXCEPTION 'Ask about at most 250 partners at a time.'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT donor.id
    FROM public.follows AS follow
    JOIN public.donors AS donor
      ON donor.tenant_id = follow.tenant_id
     AND donor.id = follow.donor_id
   WHERE follow.tenant_id = v_tenant_id
     AND follow.ministry_assignment_id = v_worker_id
     AND follow.status = 'removed'
     AND follow.donor_id = ANY (p_donor_ids)
     AND private.donor_named_to_worker(donor, v_worker_id);
END;
$function$;

ALTER FUNCTION public.missionary_removed_update_readers(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_removed_update_readers(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_removed_update_readers(uuid[]) TO authenticated;

COMMENT ON FUNCTION public.missionary_removed_update_readers(uuid[]) IS
  'AL-3534: of the partners asked about, those the calling missionary removed from their partners-only updates and sees by name.';

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
