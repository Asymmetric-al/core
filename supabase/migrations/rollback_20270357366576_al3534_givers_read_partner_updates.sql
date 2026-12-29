-- Down for the migration of the same name, without rollback_: the policy
-- "posts tenant read" and the two private functions get back the texts that
-- 20270324010000, 20270138010000 and 20261129070000 wrote, and the new functions
-- and grants and the policy of tenant_guard on follows go. Givers without an
-- approved follow stop reading partners-only updates at once.
--
-- What people did while the migration was in place is not undone, so what
-- protects it stays as well:
--   - Rows of public.follows with the status 'removed'. The restored rule admits
--     'approved' only, so a removed person stays out.
--   - Their columns status_before_removal and removal_hidden, with the ten closed
--     rows of field_policies. They say what a person gets back when somebody lets
--     them in again, and which removals only an anonymous gift explains.
--   - The policy "removals are read by function". Without it staff would read
--     from public.follows whom finance staff removed for such a gift.
--   - The three policies "reactions of others are read on public updates only".
--     Without them staff, and the missionary whose update it is, would read who
--     reacted to a partners-only update, also a giver whose gift was anonymous.
-- No earlier release reads a removal, or another person's reaction, from these
-- tables. The migration can run again after this file: it finds all of this and
-- goes on with it.
--
-- Run it after the missionary and staff releases that call the public functions
-- are no longer serving.

BEGIN;
SET LOCAL lock_timeout = '5s';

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
            AND ministry_assignment_id IN (
              SELECT follow.ministry_assignment_id
                FROM public.follows AS follow
               WHERE follow.tenant_id = (SELECT authz.current_tenant_id())
                 AND follow.status = 'approved'
                 AND follow.donor_id IN (SELECT authz.caller_donor_ids())
            )
          )
        )
      )
    )
  );

CREATE OR REPLACE FUNCTION private.caller_can_read_post(
  p_tenant_id UUID,
  p_user_id UUID,
  p_role authz.membership_role,
  p_assignment_id UUID,
  p_post public.posts
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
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
             AND EXISTS (
               SELECT 1
                 FROM public.follows AS follow
                 JOIN public.donors AS donor
                   ON donor.tenant_id = follow.tenant_id
                  AND donor.id = follow.donor_id
                 JOIN public.account_links AS link
                   ON link.tenant_id = donor.tenant_id
                  AND link.party_id = donor.party_id
                WHERE follow.tenant_id = p_tenant_id
                  AND follow.status = 'approved'::TEXT
                  AND follow.ministry_assignment_id = p_post.ministry_assignment_id
                  AND link.user_id = p_user_id
             )
           )
         )
       )
     );
$$;

CREATE OR REPLACE FUNCTION private.approved_update_audience(post public.posts)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT post.tenant_id = (SELECT authz.current_tenant_id())
     AND post.status = 'published' AND post.review_state = 'approved' AND NOT post.worker_withheld
     AND (
       post.visibility = 'public'
       OR (post.author_user_id = (SELECT auth.uid()) AND (SELECT authz.assignment_is('missionary')))
       OR (SELECT authz.assignment_holds('updates.review'))
       OR (
         post.visibility = 'partners_only' AND (SELECT authz.assignment_is('donor'))
         AND EXISTS (
           SELECT 1 FROM public.follows AS follow
           JOIN public.donors AS donor ON donor.tenant_id = follow.tenant_id AND donor.id = follow.donor_id
           JOIN public.account_links AS link ON link.tenant_id = donor.tenant_id AND link.party_id = donor.party_id
           WHERE follow.tenant_id = post.tenant_id AND follow.ministry_assignment_id = post.ministry_assignment_id
             AND follow.status = 'approved' AND link.user_id = (SELECT auth.uid())
         )
       )
     );
$$;

DROP FUNCTION public.staff_update_readers(uuid, text, text, uuid, integer);
DROP FUNCTION public.staff_set_update_reader(uuid, uuid, uuid, boolean);
DROP FUNCTION public.missionary_removed_update_readers(uuid[]);
DROP FUNCTION public.set_partner_update_access(uuid, uuid, boolean);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.staff_set_update_reader(uuid, uuid, uuid, boolean);
DROP FUNCTION tenant_guard.set_partner_update_access(uuid, uuid, boolean);
RESET ROLE;
DROP FUNCTION tenant_guard.write_update_reader(tenant_guard.command_context, uuid, uuid, boolean, boolean);
DROP FUNCTION private.worker_may_know_removal(uuid, uuid, uuid);
DROP FUNCTION private.staff_update_readers(uuid, uuid, boolean, uuid, text, text, uuid, integer);
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.follows FROM tenant_guard;
DROP POLICY tenant_guard_isolation ON public.follows;
DROP FUNCTION authz.caller_partner_assignments();
DROP FUNCTION private.update_partner_assignments(uuid, uuid, uuid);
DROP FUNCTION private.donor_partner_assignments(uuid, uuid, uuid, boolean);

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
