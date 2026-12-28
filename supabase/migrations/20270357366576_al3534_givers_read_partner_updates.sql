-- EXPAND-EXCEPTION: Repoints one read policy so that it admits more rows of the same organization and drops none. Each REVOKE ALL covers only a function this migration creates, before its one grant. Each DROP POLICY meets a policy of this file only after its rollback, which leaves it, and the next statement writes it again. issue=AL-3534
--
-- AL-3534: a person who gave to a missionary reads that missionary's
-- partners-only updates, unless the missionary removed them (ADR-0242,
-- decision 2, path 1, and decision 4).
--
-- 1. private.donor_partner_assignments(...) and private.update_partner_assignments(...),
--    new: the one rule. The first answers for one record: the ministry
--    assignments the person has a tie to, which is
--      - an approved follow, as before; or
--      - a gift to that missionary of which something is kept. For a posted gift
--        that is private.posted_gift_current_lines: after corrections, voids
--        and refunds, without the fee line. For a gift in the older format it is
--        private.legacy_gift_worker_view: completed, and not refunded in full.
--        An open dispute changes nothing: the bank holds the money, but no entry
--        takes it off the gift. A dispute that was lost does, by its reversal.
--    The second answers for a sign-in: the ties of the Party it is linked to, so
--    every sign-in of that Party gets the same answer, without the assignments
--    the person was removed from. An anonymous gift counts, because the rule
--    names nobody to the missionary.
-- 2. The three places that decide who reads an update now ask that rule:
--    the policy "posts tenant read" (through authz.caller_partner_assignments(),
--    new), private.caller_can_read_post (comments, authors, reactions) and
--    private.approved_update_audience (private photos, comment names). Every
--    other condition of the three stays as it is. A partners-only update that
--    names no ministry assignment still opens to no partner.
-- 3. public.set_partner_update_access(...), new: a missionary removes a partner
--    from their partners-only updates, or lets them back in. It works on the
--    partners the missionary sees by name and answers NULL for anybody else.
-- 4. public.missionary_removed_update_readers(uuid[]), new: of the partners asked
--    about, those who are removed. It says nothing about gifts, also not by
--    showing a removal that only an anonymous gift explains.
-- 5. public.staff_update_readers(...) and public.staff_set_update_reader(...),
--    new, for staff who review updates (updates.review): who may read one
--    missionary's partners-only updates, website givers included, and the same
--    removal and return. Both ask private.staff_update_readers, which shows
--    no restricted record to anybody, and lets a staff member who may not know
--    an anonymous giver learn nothing from an anonymous gift.
-- 6. public.follows.status_before_removal, new: the status a follow had before a
--    removal, so that letting a person back in brings back a pending request as
--    well. public.follows.removal_hidden, new: true for a removal that finance
--    staff or an administrator made and that only an anonymous gift explains.
--    The missionary and other staff are told of it only once a follow or a gift
--    they may know about explains it as well. A removal they could already see
--    stays visible to them, also when the gift is corrected to anonymous
--    afterwards. Both commands write through
--    tenant_guard.write_update_reader: one row of public.follows and one audit
--    entry for each change, none for a repeat. Each command first takes a lock
--    for this person and missionary, so that it decides about the removal it
--    then ends, and nobody puts another one in its place in between.
-- 7. The policy "removals are read by function", new and restrictive: nobody
--    signed in reads a removal from public.follows itself. No code of Core reads
--    that table from a client.
-- 8. The policy "reactions of others are read on public updates only", new and
--    restrictive, on post_likes, post_prayers and post_fires: on any other update
--    a signed-in person reads their own reaction and nobody else's. A giver may
--    now react to a partners-only update, so whoever else read that row would
--    learn that the person gave, also from an anonymous gift. The counts on the
--    update stay. No code of Core reads another person's reaction.
--
-- On its first run no existing row is read or changed, and none is a removal yet.
-- field_policies gets the ten rows of the two new columns, which no surface shows.
-- The rollback leaves the columns, those rows and the policies of 7 and 8 where
-- they are, so a run after it finds them: it keeps the columns with what they
-- hold, and writes the policies again. Locks: ALTER
-- POLICY, CREATE POLICY and ADD COLUMN (its default is a constant, so no row is
-- rewritten) take ACCESS EXCLUSIVE on posts, follows and the three reaction
-- tables for a catalog change;
-- lock_timeout stops rather than queue behind traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at the first CREATE FUNCTION (42723) and changes nothing. This file has
-- committed, and was not rolled back since, when this
-- read-only check is true (false, never an error, before it has):
-- Check begins
--   SELECT
--     pg_catalog.to_regprocedure('private.update_partner_assignments(uuid,uuid,uuid)') IS NOT NULL
--     AND pg_catalog.to_regprocedure('authz.caller_partner_assignments()') IS NOT NULL
--     AND pg_catalog.to_regprocedure('tenant_guard.set_partner_update_access(uuid,uuid,boolean)') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.set_partner_update_access(uuid,uuid,boolean)') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.missionary_removed_update_readers(uuid[])') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.staff_set_update_reader(uuid,uuid,uuid,boolean)') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.staff_update_readers(uuid,text,text,uuid,integer)') IS NOT NULL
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
-- Down: rollback_20270357366576_al3534_givers_read_partner_updates.sql, after the
-- missionary and staff releases that call the public functions are no longer
-- serving.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.follows
  ADD COLUMN IF NOT EXISTS status_before_removal text,
  ADD COLUMN IF NOT EXISTS removal_hidden boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.follows.status_before_removal IS
  'AL-3534: the status a follow had when the person was removed from the partners-only updates. It comes back when they are let in again. NULL when there was no follow, or no removal.';

COMMENT ON COLUMN public.follows.removal_hidden IS
  'AL-3534: true for a removal that only an anonymous gift explained when it was made. The missionary, and staff who may not see who gave anonymously, are not told of it. It stays false when a gift is corrected to anonymous after the removal, which they could see already.';

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'follows', fields.field_key, surfaces.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['status_before_removal', 'removal_hidden']) AS fields (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT (record_type, field_key, surface, tenant_id) DO NOTHING;

DROP POLICY IF EXISTS "removals are read by function" ON public.follows;
CREATE POLICY "removals are read by function"
  ON public.follows
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND status <> 'removed'
  );

DROP POLICY IF EXISTS "reactions of others are read on public updates only" ON public.post_likes;
CREATE POLICY "reactions of others are read on public updates only"
  ON public.post_likes
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      user_id = (SELECT authz.current_user_id())
      OR EXISTS (
        SELECT 1
          FROM public.posts AS reacted
         WHERE reacted.id = post_likes.post_id
           AND reacted.visibility = 'public'
      )
    )
  );

DROP POLICY IF EXISTS "reactions of others are read on public updates only" ON public.post_prayers;
CREATE POLICY "reactions of others are read on public updates only"
  ON public.post_prayers
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      user_id = (SELECT authz.current_user_id())
      OR EXISTS (
        SELECT 1
          FROM public.posts AS reacted
         WHERE reacted.id = post_prayers.post_id
           AND reacted.visibility = 'public'
      )
    )
  );

DROP POLICY IF EXISTS "reactions of others are read on public updates only" ON public.post_fires;
CREATE POLICY "reactions of others are read on public updates only"
  ON public.post_fires
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      user_id = (SELECT authz.current_user_id())
      OR EXISTS (
        SELECT 1
          FROM public.posts AS reacted
         WHERE reacted.id = post_fires.post_id
           AND reacted.visibility = 'public'
      )
    )
  );

CREATE FUNCTION private.donor_partner_assignments(
  p_tenant_id uuid,
  p_donor_id uuid,
  p_assignment_id uuid,
  p_with_anonymous_gifts boolean
)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SET search_path = ''
AS $function$
  WITH followed AS MATERIALIZED (
    SELECT follow.ministry_assignment_id AS worker_id
      FROM public.follows AS follow
     WHERE follow.donor_id = p_donor_id
       AND follow.tenant_id = p_tenant_id
       AND 'approved' IN (follow.status, follow.status_before_removal)
       AND (p_assignment_id IS NULL OR follow.ministry_assignment_id = p_assignment_id)
  ),
  posted AS MATERIALIZED (
    SELECT DISTINCT gift.id AS gift_id, target.missionary_id AS worker_id
      FROM public.posted_gifts AS gift
      JOIN private.posted_gift_line_targets AS target
        ON target.tenant_id = gift.tenant_id
       AND target.posted_gift_id = gift.id
     WHERE gift.donor_id = p_donor_id
       AND gift.tenant_id = p_tenant_id
       AND target.missionary_id IS NOT NULL
       AND NOT target.is_fee_cover
       AND (p_assignment_id IS NULL OR target.missionary_id = p_assignment_id)
  ),
  older_gift AS MATERIALIZED (
    SELECT gift.id, gift.missionary_id
      FROM public.donations AS gift
     WHERE gift.donor_id = p_donor_id
       AND gift.tenant_id = p_tenant_id
       AND gift.intake_format = 'legacy_header'
       AND (p_with_anonymous_gifts
            OR NOT private.contribution_is_anonymous(p_tenant_id, gift.id, gift.is_anonymous))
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
    SELECT followed.worker_id FROM followed
    UNION
    SELECT posted.worker_id FROM posted
    UNION
    SELECT older.worker_id FROM older
  )
  SELECT candidate.worker_id
    FROM candidate
   WHERE EXISTS (
           SELECT 1
             FROM followed
            WHERE followed.worker_id = candidate.worker_id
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
               AND (p_with_anonymous_gifts OR line.is_anonymous IS FALSE)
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
       );
$function$;

ALTER FUNCTION private.donor_partner_assignments(uuid, uuid, uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_partner_assignments(uuid, uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.donor_partner_assignments(uuid, uuid, uuid, boolean) IS
  'AL-3534, ADR-0242: the ministry assignments a person follows with approval, or gave to with something kept. It leaves removals to its callers. The third argument narrows the answer to one assignment, the fourth leaves anonymous gifts out when it is false.';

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
  SELECT partner.worker_id
    FROM public.account_links AS link
    JOIN public.donors AS donor
      ON donor.tenant_id = link.tenant_id
     AND donor.party_id = link.party_id
   CROSS JOIN LATERAL private.donor_partner_assignments(p_tenant_id, donor.id, p_assignment_id, TRUE) AS partner(worker_id)
   WHERE link.tenant_id = p_tenant_id
     AND link.user_id = p_user_id
     AND NOT EXISTS (
       SELECT 1
         FROM public.follows AS removal
        WHERE removal.donor_id = donor.id
          AND removal.ministry_assignment_id = partner.worker_id
          AND removal.status = 'removed'
     );
$function$;

ALTER FUNCTION private.update_partner_assignments(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.update_partner_assignments(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.update_partner_assignments(uuid, uuid, uuid) IS
  'AL-3534, ADR-0242: the ministry assignments whose partners-only updates a signed-in person may read in one organization: those of private.donor_partner_assignments, without the ones the person was removed from. The third argument narrows the answer to one assignment.';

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

CREATE FUNCTION tenant_guard.write_update_reader(
  p_ctx tenant_guard.command_context,
  p_worker_id uuid,
  p_donor_id uuid,
  p_removed boolean,
  p_hidden boolean
)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_changed integer;
BEGIN
  IF p_removed THEN
    INSERT INTO public.follows AS follow
      (tenant_id, donor_id, ministry_assignment_id, status, removal_hidden)
    VALUES (p_ctx.tenant_id, p_donor_id, p_worker_id, 'removed', p_hidden)
    ON CONFLICT (donor_id, ministry_assignment_id) DO UPDATE
       SET status = 'removed',
           status_before_removal =
             CASE WHEN follow.status = 'removed' THEN follow.status_before_removal ELSE follow.status END,
           removal_hidden = p_hidden
     WHERE follow.status <> 'removed'
        OR (follow.removal_hidden AND NOT p_hidden);
    GET DIAGNOSTICS v_changed = ROW_COUNT;
  ELSE
    WITH earlier AS (
      UPDATE public.follows AS follow
         SET status = follow.status_before_removal,
             status_before_removal = NULL,
             removal_hidden = false
       WHERE follow.tenant_id = p_ctx.tenant_id
         AND follow.donor_id = p_donor_id
         AND follow.ministry_assignment_id = p_worker_id
         AND follow.status = 'removed'
         AND follow.status_before_removal IS NOT NULL
      RETURNING follow.id
    ),
    none AS (
      DELETE FROM public.follows AS follow
       WHERE follow.tenant_id = p_ctx.tenant_id
         AND follow.donor_id = p_donor_id
         AND follow.ministry_assignment_id = p_worker_id
         AND follow.status = 'removed'
         AND follow.status_before_removal IS NULL
      RETURNING follow.id
    )
    SELECT (SELECT pg_catalog.count(*) FROM earlier) + (SELECT pg_catalog.count(*) FROM none)
      INTO v_changed;
  END IF;

  IF v_changed > 0 THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      p_ctx.tenant_id,
      p_ctx.actor_id,
      CASE WHEN p_removed THEN 'ministry_update.partner_removed' ELSE 'ministry_update.partner_restored' END,
      'donor',
      p_donor_id::text,
      pg_catalog.jsonb_build_object('assignment_id', p_ctx.assignment_id, 'ministry_assignment_id', p_worker_id)
    );
  END IF;
END;
$function$;

COMMENT ON FUNCTION tenant_guard.write_update_reader(tenant_guard.command_context, uuid, uuid, boolean, boolean) IS
  'AL-3534: writes one removal from a missionary''s partners-only updates, or ends it, with its audit entry. A repeat writes nothing, except that a hidden removal stops being hidden when somebody removes the person without having to hide it. The two commands that call it decide who may do it to whom, and hold the lock of this person and missionary from that decision on.';
ALTER FUNCTION tenant_guard.write_update_reader(tenant_guard.command_context, uuid, uuid, boolean, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.write_update_reader(tenant_guard.command_context, uuid, uuid, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.write_update_reader(tenant_guard.command_context, uuid, uuid, boolean, boolean) TO tenant_guard;

CREATE FUNCTION private.worker_may_know_removal(
  p_tenant_id uuid,
  p_worker_id uuid,
  p_donor_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.follows AS follow
     WHERE follow.tenant_id = p_tenant_id
       AND follow.donor_id = p_donor_id
       AND follow.ministry_assignment_id = p_worker_id
       AND follow.status = 'removed'
       AND (
         NOT follow.removal_hidden
         OR EXISTS (
           SELECT 1
             FROM private.donor_partner_assignments(p_tenant_id, p_donor_id, p_worker_id, FALSE)
         )
       )
  );
$function$;

ALTER FUNCTION private.worker_may_know_removal(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_may_know_removal(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.worker_may_know_removal(uuid, uuid, uuid) TO tenant_guard;

COMMENT ON FUNCTION private.worker_may_know_removal(uuid, uuid, uuid) IS
  'AL-3534: whether a person is removed from a missionary''s partners-only updates and the missionary may be told so. False when only an anonymous gift explains the removal.';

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
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);

  IF p_removed IS NULL THEN
    RAISE EXCEPTION 'Say whether the partner is removed or let back in'
      USING ERRCODE = '22023';
  END IF;

  -- What is decided below about a removal still holds when it is written.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'update_reader:' || v_ctx.tenant_id::text || ':' || v_worker::text || ':' || p_donor_id::text, 0));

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

  -- To a missionary who may not know of a removal, the person is not removed, so
  -- letting them in is a repeat.
  IF p_removed OR private.worker_may_know_removal(v_ctx.tenant_id, v_worker, p_donor_id) THEN
    PERFORM tenant_guard.write_update_reader(v_ctx, v_worker, p_donor_id, p_removed, FALSE);
  END IF;

  RETURN TRUE;
END;
$function$;

COMMENT ON FUNCTION tenant_guard.set_partner_update_access(uuid, uuid, boolean) IS
  'AL-3534: a missionary removes a partner they see by name from their partners-only updates, or lets them back in. NULL when the partner is not theirs to see.';
REVOKE ALL ON FUNCTION tenant_guard.set_partner_update_access(uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_partner_update_access(uuid, uuid, boolean) TO authenticated;

CREATE FUNCTION private.staff_update_readers(
  p_tenant_id uuid,
  p_worker_id uuid,
  p_sees_anonymous boolean,
  p_donor_id uuid,
  p_search text,
  p_after_name text,
  p_after_id uuid,
  p_limit integer
)
RETURNS TABLE (donor_id uuid, name text, state text, has_sign_in boolean)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
ROWS 25
SET search_path = ''
AS $function$
  WITH own_fund AS MATERIALIZED (
    SELECT fund.id
      FROM public.funds AS fund
     WHERE fund.tenant_id = p_tenant_id
       AND fund.missionary_id = p_worker_id
  ),
  posted AS MATERIALIZED (
    SELECT line.posted_gift_id AS id
      FROM public.posted_gift_lines AS line
     WHERE line.tenant_id = p_tenant_id
       AND line.missionary_id = p_worker_id
    UNION
    SELECT line.posted_gift_id
      FROM own_fund
      JOIN public.posted_gift_lines AS line
        ON line.tenant_id = p_tenant_id
       AND line.fund_id = own_fund.id
    UNION
    SELECT moved.posted_gift_id
      FROM own_fund
      JOIN public.posted_gift_successors AS moved
        ON moved.tenant_id = p_tenant_id
       AND moved.action = 'fund_correction'
       AND moved.fund_id = own_fund.id
  ),
  person AS (
    SELECT follow.donor_id AS id
      FROM public.follows AS follow
     WHERE follow.tenant_id = p_tenant_id
       AND follow.ministry_assignment_id = p_worker_id
       AND follow.status IN ('approved', 'removed')
    UNION
    SELECT gift.donor_id
      FROM posted
      JOIN public.posted_gifts AS gift
        ON gift.tenant_id = p_tenant_id
       AND gift.id = posted.id
    UNION
    SELECT gift.donor_id
      FROM public.donations AS gift
     WHERE gift.tenant_id = p_tenant_id
       AND gift.missionary_id = p_worker_id
       AND gift.intake_format = 'legacy_header'
    UNION
    SELECT gift.donor_id
      FROM public.contribution_adjustments AS adjustment
      JOIN public.donations AS gift
        ON gift.tenant_id = p_tenant_id
       AND gift.id = adjustment.donation_id
     WHERE adjustment.tenant_id = p_tenant_id
       AND adjustment.status = 'applied'
       AND pg_catalog.strpos(adjustment.effective_values::text, p_worker_id::text) > 0
  ),
  named AS (
    SELECT donor.id,
           COALESCE(donor.name, '') AS name,
           pg_catalog.lower(COALESCE(donor.name, '')) AS sort_name,
           donor.party_id
      FROM person
      JOIN public.donors AS donor
        ON donor.tenant_id = p_tenant_id
       AND donor.id = person.id
      LEFT JOIN authz.search_term(NULLIF(pg_catalog.btrim(p_search), '')) AS term
        ON TRUE
     WHERE public.donor_is_restricted_party(donor) IS FALSE
       AND (p_donor_id IS NULL OR donor.id = p_donor_id)
       AND (term.plain IS NULL OR authz.search_matches(donor.name, term.plain, term.pattern))
       AND (p_after_id IS NULL
            OR (pg_catalog.lower(COALESCE(donor.name, '')), donor.id) > (pg_catalog.lower(p_after_name), p_after_id))
     ORDER BY sort_name, donor.id
    OFFSET 0
  )
  SELECT named.id,
         named.name,
         CASE WHEN removal.hidden IS NULL THEN 'reads' ELSE 'removed' END,
         EXISTS (
           SELECT 1
             FROM public.account_links AS link
            WHERE link.tenant_id = p_tenant_id
              AND link.party_id = named.party_id
         )
    FROM named
   CROSS JOIN LATERAL (
     SELECT (
       SELECT follow.removal_hidden
         FROM public.follows AS follow
        WHERE follow.tenant_id = p_tenant_id
          AND follow.donor_id = named.id
          AND follow.ministry_assignment_id = p_worker_id
          AND follow.status = 'removed'
     ) AS hidden
   ) AS removal
   WHERE (p_sees_anonymous AND removal.hidden IS NOT NULL)
      OR removal.hidden IS FALSE
      OR EXISTS (
           SELECT 1
             FROM private.donor_partner_assignments(p_tenant_id, named.id, p_worker_id, p_sees_anonymous)
         )
   ORDER BY named.sort_name, named.id
   LIMIT p_limit;
$function$;

ALTER FUNCTION private.staff_update_readers(uuid, uuid, boolean, uuid, text, text, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staff_update_readers(uuid, uuid, boolean, uuid, text, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.staff_update_readers(uuid, uuid, boolean, uuid, text, text, uuid, integer) TO tenant_guard;

COMMENT ON FUNCTION private.staff_update_readers(uuid, uuid, boolean, uuid, text, text, uuid, integer) IS
  'AL-3534: what a staff member may know about who reads one missionary''s partners-only updates, by name: each person who can read them, and each who was removed. No restricted record. When p_sees_anonymous is false, no answer depends on an anonymous gift, and a removal that only such a gift explains is left out.';

CREATE FUNCTION tenant_guard.staff_set_update_reader(
  p_tenant_id uuid,
  p_worker_id uuid,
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
  v_others_see boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'updates.review');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'updates.review');

  IF p_removed IS NULL THEN
    RAISE EXCEPTION 'Say whether the person is removed or let back in'
      USING ERRCODE = '22023';
  END IF;

  IF p_donor_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- The same lock as in tenant_guard.set_partner_update_access.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'update_reader:' || v_ctx.tenant_id::text || ':' || p_worker_id::text || ':' || p_donor_id::text, 0));

  v_others_see := EXISTS (
    SELECT 1
      FROM private.staff_update_readers(v_ctx.tenant_id, p_worker_id, FALSE, p_donor_id, NULL, NULL, NULL, 1)
  );

  -- Finance staff and administrators: the rule of private.staff_sees_anonymous_giver.
  IF NOT v_others_see AND NOT (
    (v_ctx.staff_role IS NOT DISTINCT FROM 'finance' OR v_ctx.is_tenant_admin IS TRUE)
    AND EXISTS (
      SELECT 1
        FROM private.staff_update_readers(v_ctx.tenant_id, p_worker_id, TRUE, p_donor_id, NULL, NULL, NULL, 1)
    )
  ) THEN
    RETURN NULL;
  END IF;

  PERFORM tenant_guard.write_update_reader(v_ctx, p_worker_id, p_donor_id, p_removed, NOT v_others_see);

  RETURN TRUE;
END;
$function$;

COMMENT ON FUNCTION tenant_guard.staff_set_update_reader(uuid, uuid, uuid, boolean) IS
  'AL-3534: a staff member who reviews updates removes a person from one missionary''s partners-only updates, or lets them back in. It works on the people public.staff_update_readers shows that staff member, and answers NULL for anybody else.';
REVOKE ALL ON FUNCTION tenant_guard.staff_set_update_reader(uuid, uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.staff_set_update_reader(uuid, uuid, uuid, boolean) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.set_partner_update_access(uuid, uuid, boolean) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.staff_set_update_reader(uuid, uuid, uuid, boolean) OWNER TO tenant_guard;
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
     AND private.donor_named_to_worker(donor, v_worker_id)
     AND private.worker_may_know_removal(v_tenant_id, v_worker_id, donor.id);
END;
$function$;

ALTER FUNCTION public.missionary_removed_update_readers(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_removed_update_readers(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_removed_update_readers(uuid[]) TO authenticated;

COMMENT ON FUNCTION public.missionary_removed_update_readers(uuid[]) IS
  'AL-3534: of the partners asked about, those the calling missionary sees by name who were removed from their partners-only updates. A removal that only an anonymous gift explains is left out.';

CREATE FUNCTION public.staff_set_update_reader(
  p_tenant_id uuid,
  p_worker_id uuid,
  p_donor_id uuid,
  p_removed boolean
)
RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT tenant_guard.staff_set_update_reader(p_tenant_id, p_worker_id, p_donor_id, p_removed);
$function$;

ALTER FUNCTION public.staff_set_update_reader(uuid, uuid, uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_set_update_reader(uuid, uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_set_update_reader(uuid, uuid, uuid, boolean) TO authenticated;

CREATE FUNCTION public.staff_update_readers(
  p_worker_id uuid,
  p_search text DEFAULT NULL,
  p_after_name text DEFAULT NULL,
  p_after_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 25
)
RETURNS TABLE (donor_id uuid, name text, state text, has_sign_in boolean)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
ROWS 25
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
BEGIN
  SELECT s.out_tenant_id INTO v_tenant_id FROM private.require_caller_staff_scope() AS s;

  IF authz.assignment_holds('updates.review') IS NOT TRUE THEN
    RAISE EXCEPTION 'Forbidden: requires updates.review'
      USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
     OR (p_after_name IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'Ask for 1 to 100 people and a whole page cursor or none.'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT reader.donor_id, reader.name, reader.state, reader.has_sign_in
    FROM private.staff_update_readers(
           v_tenant_id,
           p_worker_id,
           private.staff_sees_anonymous_giver(),
           NULL,
           p_search,
           p_after_name,
           p_after_id,
           p_limit
         ) AS reader;
END;
$function$;

ALTER FUNCTION public.staff_update_readers(uuid, text, text, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_update_readers(uuid, text, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_update_readers(uuid, text, text, uuid, integer) TO authenticated;

COMMENT ON FUNCTION public.staff_update_readers(uuid, text, text, uuid, integer) IS
  'AL-3534: the people who may read one missionary''s partners-only updates and those removed from them, by name, for staff who review updates. It never says that somebody gave.';

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
