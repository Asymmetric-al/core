-- Down for 20270230010000_wp12_schema.sql. Only before first use and
-- after reverting its consumers and later command bodies, newest first.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.payment_provider_accounts,
  public.donor_provider_customers,
  public.recurring_groups,
  public.recurring_intake_contacts,
  public.recurring_lines,
  public.recurring_line_terms,
  public.recurring_cohorts,
  public.recurring_schedule_epochs,
  public.recurring_execution_legs,
  public.recurring_item_bindings,
  public.recurring_occurrences,
  public.recurring_invoices,
  public.recurring_invoice_effects,
  public.recurring_invoice_cases,
  public.recurring_provider_ops,
  public.recurring_pm_setups IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.payment_provider_accounts WHERE recurring_product_id IS NOT NULL)
    OR EXISTS (SELECT FROM public.donor_provider_customers)
    OR EXISTS (SELECT FROM public.recurring_groups)
    OR EXISTS (SELECT FROM public.recurring_intake_contacts)
    OR EXISTS (SELECT FROM public.recurring_lines)
    OR EXISTS (SELECT FROM public.recurring_line_terms)
    OR EXISTS (SELECT FROM public.recurring_cohorts)
    OR EXISTS (SELECT FROM public.recurring_schedule_epochs)
    OR EXISTS (SELECT FROM public.recurring_execution_legs)
    OR EXISTS (SELECT FROM public.recurring_item_bindings)
    OR EXISTS (SELECT FROM public.recurring_occurrences)
    OR EXISTS (SELECT FROM public.recurring_invoices)
    OR EXISTS (SELECT FROM public.recurring_invoice_effects)
    OR EXISTS (SELECT FROM public.recurring_invoice_cases)
    OR EXISTS (SELECT FROM public.recurring_provider_ops)
    OR EXISTS (SELECT FROM public.recurring_pm_setups) THEN
    RAISE EXCEPTION 'Monthly data exists. Keep the expansion and repair forward.';
  END IF;
END;
$empty$;

DROP FUNCTION public.begin_recurring_gift(text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text);
DROP FUNCTION public.signed_in_recurring_gift_for_fund(uuid, jsonb);
DROP FUNCTION public.signed_in_recurring_gift_for_worker(uuid, jsonb);
DROP FUNCTION public.claim_recurring_op(uuid, integer);
DROP FUNCTION public.record_recurring_op_result(uuid, integer, jsonb);
DROP FUNCTION public.recurring_due_work(integer);
DROP FUNCTION public.apply_invoice(uuid, integer, jsonb);
DROP FUNCTION public.apply_subscription_state(uuid, integer);
DROP FUNCTION public.adopt_recurring_invoice_case(uuid, uuid, jsonb, text);
DROP FUNCTION public.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text);
DROP FUNCTION public.prepare_recurring_pm_setup(uuid, uuid, integer);
DROP FUNCTION public.attach_recurring_setup(uuid, uuid, text);
DROP FUNCTION public.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text);
DROP FUNCTION public.cancel_recurring(uuid, uuid, integer, text);
DROP FUNCTION public.cancel_recurring_staff(uuid, uuid, text, integer, text);
DROP FUNCTION public.donor_recurring_commitments(uuid, integer);
DROP FUNCTION public.staff_recurring_commitments(uuid, uuid, text, integer);
DROP FUNCTION public.missionary_recurring_support(uuid, uuid[], integer);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.begin_recurring_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text);
DROP FUNCTION tenant_guard.signed_in_recurring_gift(uuid, jsonb, jsonb);
DROP FUNCTION tenant_guard.claim_recurring_op(uuid, uuid, integer);
DROP FUNCTION tenant_guard.record_recurring_op_result(uuid, uuid, integer, jsonb);
DROP FUNCTION tenant_guard.apply_invoice(uuid, uuid, integer, jsonb);
DROP FUNCTION tenant_guard.apply_subscription_state(uuid, uuid, integer);
DROP FUNCTION tenant_guard.adopt_recurring_invoice_case(uuid, uuid, jsonb, text);
DROP FUNCTION tenant_guard.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text);
DROP FUNCTION tenant_guard.prepare_recurring_pm_setup(uuid, uuid, integer);
DROP FUNCTION tenant_guard.attach_recurring_setup(uuid, uuid, text);
DROP FUNCTION tenant_guard.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text);
DROP FUNCTION tenant_guard.cancel_recurring(uuid, uuid, integer, text);
DROP FUNCTION tenant_guard.cancel_recurring_staff(uuid, uuid, text, integer, text);
DROP FUNCTION tenant_guard.donor_recurring_commitments(uuid, integer);
DROP FUNCTION tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer);
DROP FUNCTION tenant_guard.missionary_recurring_support(uuid, uuid[], integer);
RESET ROLE;

DROP TRIGGER require_settled_recurring_gifts ON public.tenants;
DROP FUNCTION private.require_settled_recurring_gifts();
DROP TRIGGER donor_pledges_stop_new_rows ON public.donor_pledges;
DROP FUNCTION private.donor_pledges_stop_new_rows();
DELETE FROM public.field_policies WHERE tenant_id IS NULL AND (
  (record_type = 'payment_provider_accounts' AND field_key = 'recurring_product_id')
  OR record_type IN (
    'donor_provider_customers',
    'recurring_groups',
    'recurring_intake_contacts',
    'recurring_lines',
    'recurring_line_terms',
    'recurring_cohorts',
    'recurring_schedule_epochs',
    'recurring_execution_legs',
    'recurring_item_bindings',
    'recurring_occurrences',
    'recurring_invoices',
    'recurring_invoice_effects',
    'recurring_invoice_cases',
    'recurring_provider_ops',
    'recurring_pm_setups'
  )
);
DROP TABLE public.recurring_pm_setups;
DROP TABLE public.recurring_provider_ops;
DROP TABLE public.recurring_invoice_cases;
DROP TABLE public.recurring_invoice_effects;
DROP TABLE public.recurring_invoices;
DROP TABLE public.recurring_occurrences;
DROP TABLE public.recurring_item_bindings;
DROP TABLE public.recurring_execution_legs;
DROP TABLE public.recurring_schedule_epochs;
DROP TABLE public.recurring_cohorts;
DROP TABLE public.recurring_line_terms;
DROP TABLE public.recurring_lines;
DROP TABLE public.recurring_intake_contacts;
DROP TABLE public.recurring_groups;
DROP TABLE public.donor_provider_customers;
ALTER TABLE public.payment_provider_accounts DROP COLUMN recurring_product_id;
NOTIFY pgrst, 'reload schema';
COMMIT;
