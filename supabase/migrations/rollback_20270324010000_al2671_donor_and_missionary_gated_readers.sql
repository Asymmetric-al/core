-- Rollback of 20270324010000_al2671_donor_and_missionary_gated_readers.sql:
-- the five policies return to the texts 20261125050100 (donor_feed_preferences),
-- 20261127040000 (follows) and 20261127070000 (posts) wrote, and the three
-- functions are dropped. No row changes in either direction. Roll the apps back
-- first: the donor portal calls public.donor_own_record() and the missionary
-- workspace calls public.missionary_own_pledge_rows(...).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY "donor_feed_preferences_own_select" ON public.donor_feed_preferences
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('donor'))
    AND donor_id IN (SELECT d.id FROM public.donors AS d WHERE d.tenant_id = (SELECT authz.current_tenant_id()) AND d.party_id IN (SELECT al.party_id FROM public.account_links AS al WHERE al.tenant_id = (SELECT authz.current_tenant_id()) AND al.user_id = (SELECT authz.current_user_id())))
  );

ALTER POLICY "donor_feed_preferences_own_insert" ON public.donor_feed_preferences
  WITH CHECK (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('donor'))
    AND donor_id IN (SELECT d.id FROM public.donors AS d WHERE d.tenant_id = (SELECT authz.current_tenant_id()) AND d.party_id IN (SELECT al.party_id FROM public.account_links AS al WHERE al.tenant_id = (SELECT authz.current_tenant_id()) AND al.user_id = (SELECT authz.current_user_id())))
  );

ALTER POLICY "donor_feed_preferences_own_update" ON public.donor_feed_preferences
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('donor'))
    AND donor_id IN (SELECT d.id FROM public.donors AS d WHERE d.tenant_id = (SELECT authz.current_tenant_id()) AND d.party_id IN (SELECT al.party_id FROM public.account_links AS al WHERE al.tenant_id = (SELECT authz.current_tenant_id()) AND al.user_id = (SELECT authz.current_user_id())))
  )
  WITH CHECK (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('donor'))
    AND donor_id IN (SELECT d.id FROM public.donors AS d WHERE d.tenant_id = (SELECT authz.current_tenant_id()) AND d.party_id IN (SELECT al.party_id FROM public.account_links AS al WHERE al.tenant_id = (SELECT authz.current_tenant_id()) AND al.user_id = (SELECT authz.current_user_id())))
  );

ALTER POLICY "tenant scoped own or staff read" ON public.follows
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      (SELECT authz.staff_read())
      OR (
        (SELECT authz.assignment_is('donor'::authz.membership_role))
        AND donor_id IN (
          SELECT d.id
            FROM public.donors d
           WHERE d.tenant_id = (SELECT authz.current_tenant_id())
             AND d.party_id IN (
               SELECT al.party_id
                 FROM public.account_links al
                WHERE al.tenant_id = (SELECT authz.current_tenant_id())
                  AND al.user_id = (SELECT authz.current_user_id())
             )
        )
      )
    )
  );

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
                 AND follow.donor_id IN (
                   SELECT donor.id
                     FROM public.donors AS donor
                    WHERE donor.tenant_id = (SELECT authz.current_tenant_id())
                      AND donor.party_id IN (
                        SELECT link.party_id
                          FROM public.account_links AS link
                         WHERE link.tenant_id = (SELECT authz.current_tenant_id())
                           AND link.user_id = (SELECT authz.current_user_id())
                      )
                 )
            )
          )
        )
      )
    )
  );

DROP FUNCTION IF EXISTS public.missionary_own_pledge_rows(uuid[], boolean, uuid, integer);
DROP FUNCTION IF EXISTS public.donor_own_record();
DROP FUNCTION IF EXISTS authz.caller_donor_ids();

SELECT pg_notify('pgrst', 'reload schema');
COMMIT;
