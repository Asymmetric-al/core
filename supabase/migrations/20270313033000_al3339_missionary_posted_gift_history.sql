-- AL-3339 ISM-12e. Keep the existing worker reader and its return type
-- available to deployed clients. Only the intake can attest to recurrence.
BEGIN;

CREATE FUNCTION public.missionary_posted_gift_history(p_date_from date DEFAULT NULL)
RETURNS TABLE (
  posted_gift_id uuid,
  donor_id uuid,
  is_anonymous boolean,
  gift_date date,
  currency text,
  effective_amount_cents bigint,
  posted_at timestamptz,
  is_recurring boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT l.posted_gift_id,
         l.donor_id,
         l.is_anonymous,
         l.gift_date,
         l.currency,
         l.effective_amount_cents,
         l.posted_at,
         d.is_recurring IS TRUE
    FROM public.missionary_posted_effective_lines(p_date_from) WITH ORDINALITY AS l
    LEFT JOIN public.donations AS d
      ON d.tenant_id = l.tenant_id
     AND d.id = l.donation_id
     AND d.intake_format = 'line_based'
   WHERE l.tenant_id = (SELECT authz.current_tenant_id())
   ORDER BY l.ordinality;
$function$;

ALTER FUNCTION public.missionary_posted_gift_history(date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_posted_gift_history(date)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_posted_gift_history(date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
