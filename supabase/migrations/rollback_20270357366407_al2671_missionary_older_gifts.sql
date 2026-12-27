-- Down for 20270357366407_al2671_missionary_older_gifts.sql.
-- Restores the two functions as they were before that file. No row was written.
-- Both releases of the application work with either text, so it can run before or
-- after an application rollback. A missionary with thousands of older gifts then
-- waits seconds for them again.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.donor_named_to_worker(
  p_donor public.donors,
  p_worker_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_worker_id IS NOT NULL
     AND p_donor.id IS NOT NULL
     AND p_donor.ministry_assignment_id IS NOT DISTINCT FROM p_worker_id
     AND public.donor_is_restricted_party(p_donor) IS FALSE
     AND COALESCE(
           pg_catalog.jsonb_typeof(p_donor.giving_preferences) = 'object'
           AND pg_catalog.jsonb_typeof(p_donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
           AND (p_donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
           FALSE
         );
$$;

CREATE OR REPLACE FUNCTION public.missionary_own_legacy_gifts()
RETURNS TABLE(
  id UUID,
  tenant_id UUID,
  donor_id UUID,
  amount BIGINT,
  refund_amount BIGINT,
  fund_id UUID,
  missionary_id UUID,
  currency TEXT,
  status TEXT,
  donation_type TEXT,
  is_recurring BOOLEAN,
  gift_date DATE,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  SELECT gift.id,
         gift.tenant_id,
         CASE
           WHEN gift.missionary_id = v_scope.worker_id
                AND gift.is_anonymous IS NOT TRUE
                AND private.donor_named_to_worker(donor, v_scope.worker_id)
             THEN gift.donor_id
         END,
         own.amount,
         own.refund_amount,
         own.fund_id,
         CASE WHEN gift.missionary_id = v_scope.worker_id THEN gift.missionary_id END,
         own.currency,
         own.status,
         gift.donation_type,
         gift.is_recurring,
         gift.gift_date,
         gift.created_at
    FROM public.donations AS gift
    CROSS JOIN LATERAL private.legacy_gift_worker_view(gift.tenant_id, gift.id, v_scope.worker_id) AS own
    LEFT JOIN public.donors AS donor
      ON donor.tenant_id = gift.tenant_id
     AND donor.id = gift.donor_id
   WHERE gift.tenant_id = v_scope.tenant_id
     AND gift.intake_format = 'legacy_header'
     AND gift.id IN (
       SELECT stored.id
         FROM public.donations AS stored
        WHERE stored.tenant_id = v_scope.tenant_id
          AND stored.missionary_id = v_scope.worker_id
          AND stored.intake_format = 'legacy_header'
       UNION
       SELECT adj.donation_id
         FROM public.contribution_adjustments AS adj
        WHERE adj.tenant_id = v_scope.tenant_id
          AND adj.status = 'applied'
          AND (
            adj.effective_values -> 'missionaryId' = pg_catalog.to_jsonb(v_scope.worker_id::TEXT)
            OR adj.effective_values -> 'designationLines' @> pg_catalog.jsonb_build_array(
              pg_catalog.jsonb_build_object('missionaryId', v_scope.worker_id::TEXT)
            )
          )
     )
     AND own.holds;
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
