-- Rollback of 20270323010000_al2671_narrow_unused_direct_table_reads.sql: the
-- three policies return to the text 20261127040000 wrote, posted_gifts and
-- donor_pledges to a table grant of SELECT, and gift_receipt_facts to its
-- earlier column list. No row changes in either direction.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY "donations owner or staff select" ON public.donations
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
      OR (
        (SELECT authz.assignment_is('missionary'::authz.membership_role))
        AND missionary_id IN (SELECT authz.caller_missionary_ids())
      )
    )
  );

ALTER POLICY "donor activities owner or staff select" ON public.donor_activities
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

ALTER POLICY "donor pledges owner or staff select" ON public.donor_pledges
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
      OR (
        (SELECT authz.assignment_is('missionary'::authz.membership_role))
        AND missionary_id IN (SELECT authz.caller_missionary_ids())
      )
    )
  );

-- The REVOKE clears the column grants the table grant replaces.
REVOKE SELECT ON public.posted_gifts FROM authenticated;
GRANT SELECT ON public.posted_gifts TO authenticated;

REVOKE SELECT ON public.donor_pledges FROM authenticated;
GRANT SELECT ON public.donor_pledges TO authenticated;

GRANT SELECT (donor_id, donor_legal_name, donor_address)
  ON public.gift_receipt_facts TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
