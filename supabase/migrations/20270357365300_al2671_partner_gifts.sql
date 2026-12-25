-- LOCK-REVIEWED: issue=AL-2671 One new function. Its body reads public.posted_gifts and public.donations when it is called; this file reads and locks no table.
-- AL-2671 (foundation review, final check A-4).
--
-- public.missionary_partner_gifts(uuid), new: the newest 250 gifts of one
-- partner to the calling missionary, for the Giving tab. Amounts are what is
-- left after refunds and corrections, and a gift with nothing left is not
-- listed, as on Home. An anonymous gift is never in the answer, and a partner
-- who may not be named gets the answer of a partner without gifts. Posted gifts
-- are read through private.posted_gift_current_lines and older ones through
-- private.legacy_gift_worker_view, the readers that own those rules. Which
-- older gifts carry the partner's name is the rule of
-- public.missionary_own_legacy_gifts, and the two change together. That
-- function reads every older gift of the missionary, so it is not called for
-- one partner.
--
-- The running release does not call the new function.
--
-- Locks: catalog only. No row is read or written.
--
-- Recovery. This file runs in one transaction. A second run stops at CREATE
-- FUNCTION (42723) and changes nothing. It has committed when this read-only
-- check is true:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.missionary_partner_gifts(uuid)') IS NOT NULL AS committed;
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2671-partner-gifts.md.
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.missionary_partner_gifts(p_donor_id uuid)
RETURNS TABLE (
  gift_id uuid,
  gift_date date,
  currency text,
  amount_cents bigint,
  is_recurring boolean
)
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

  IF NOT EXISTS (
    SELECT 1
      FROM public.donors AS donor
     WHERE donor.tenant_id = v_tenant_id
       AND donor.id = p_donor_id
       AND private.donor_named_to_worker(donor, v_worker_id)
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH posted AS (
    SELECT gift.id, gift.gift_date, gift.currency, gift.donation_id, kept.cents
      FROM public.posted_gifts AS gift
     CROSS JOIN LATERAL (
       SELECT pg_catalog.sum(GREATEST(0::bigint, line.effective_amount_cents))::bigint AS cents
         FROM private.posted_gift_current_lines AS line
        WHERE line.tenant_id = v_tenant_id
          AND line.posted_gift_id = gift.id
          AND line.missionary_id = v_worker_id
          AND line.is_anonymous IS FALSE
     ) AS kept
     WHERE gift.tenant_id = v_tenant_id
       AND gift.donor_id = p_donor_id
       AND kept.cents > 0
     ORDER BY gift.gift_date DESC, gift.id DESC
     LIMIT 250
  ),
  older AS (
    SELECT gift.id, gift.gift_date, own.currency,
           own.amount - COALESCE(own.refund_amount, 0::bigint) AS cents,
           gift.recurring
      FROM (
        SELECT stored.id, stored.gift_date, stored.is_recurring IS TRUE AS recurring
          FROM public.donations AS stored
         WHERE stored.tenant_id = v_tenant_id
           AND stored.donor_id = p_donor_id
           AND stored.missionary_id = v_worker_id
           AND stored.intake_format = 'legacy_header'
           AND stored.is_anonymous IS NOT TRUE
         ORDER BY stored.gift_date DESC, stored.id DESC
        OFFSET 0
      ) AS gift
     CROSS JOIN LATERAL private.legacy_gift_worker_view(v_tenant_id, gift.id, v_worker_id) AS own
     WHERE own.holds
       AND own.status = 'completed'
       AND own.amount > COALESCE(own.refund_amount, 0::bigint)
     ORDER BY gift.gift_date DESC, gift.id DESC
     LIMIT 250
  ),
  gifts AS (
    SELECT p.id, p.gift_date, p.currency, p.cents,
           (intake.is_recurring AND intake.intake_format = 'line_based') IS TRUE AS recurring
      FROM posted AS p
      LEFT JOIN public.donations AS intake
        ON intake.tenant_id = v_tenant_id
       AND intake.id = p.donation_id
    UNION ALL
    SELECT o.id, o.gift_date, o.currency, o.cents, o.recurring
      FROM older AS o
  )
  SELECT g.id, g.gift_date, g.currency, g.cents, g.recurring
    FROM gifts AS g
   ORDER BY g.gift_date DESC, g.id DESC
   LIMIT 250;
END;
$function$;

ALTER FUNCTION public.missionary_partner_gifts(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_partner_gifts(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_partner_gifts(uuid) TO authenticated;

COMMENT ON FUNCTION public.missionary_partner_gifts(uuid) IS
  'AL-2671: the newest 250 gifts of one partner that the calling missionary may see under that partner''s name, after refunds and corrections.';

NOTIFY pgrst, 'reload schema';

COMMIT;
