-- Rollback of 20270331010000_al2671_parties_own_row_narrowing.sql: the policy
-- returns to the text 20261127040000 wrote. No row changes in either
-- direction.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER POLICY "parties staff or own read" ON public.parties
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      (SELECT authz.staff_read())
      OR id IN (
        SELECT al.party_id
          FROM public.account_links al
         WHERE al.tenant_id = (SELECT authz.current_tenant_id())
           AND al.user_id = (SELECT authz.current_user_id())
      )
    )
  );

COMMIT;
