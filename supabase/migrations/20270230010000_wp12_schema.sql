-- AL-2685 / AL-2671. Monthly card commitments, immutable terms and invoice
-- evidence, tenant-scoped commands and a stop on new legacy pledges.
-- Expand only. No commitment is produced until the command bodies ship.
-- The previous application reads existing pledges. Only postgres may seed them.
-- EXPAND-EXCEPTION: revoke only the temporary CREATE privilege used to install tenant_guard functions. issue=AL-2685
-- Locks: the nullable product reference takes ACCESS EXCLUSIVE without a
-- rewrite. The new triggers take SHARE ROW EXCLUSIVE on donor_pledges and
-- tenants. Foreign keys take SHARE ROW EXCLUSIVE on their parent tables.
-- The field policy inserts take ROW EXCLUSIVE. Wait at most five seconds.
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('public.claim_recurring_op(uuid,integer)') IS NOT NULL
--   AND has_column_privilege('tenant_guard', 'public.payment_provider_accounts', 'recurring_product_id', 'UPDATE')
--   AND NOT has_table_privilege('authenticated', 'public.recurring_groups', 'SELECT');
-- Check ends
-- Expected: true.
--
-- Down: first stop producers and roll back all later monthly commands and
-- application readers. Run rollback_20270230010000_wp12_schema.sql as the
-- migrating role only while no monthly data or product reference exists.
-- After the first live record, keep the expansion and repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.payment_provider_accounts ADD COLUMN recurring_product_id text
  CHECK (recurring_product_id ~ '^prod_[A-Za-z0-9]+$');
GRANT UPDATE (recurring_product_id) ON public.payment_provider_accounts TO tenant_guard;

CREATE FUNCTION private.donor_pledges_stop_new_rows()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'legacy_pledge_creation_stopped' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.donor_pledges_stop_new_rows() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER donor_pledges_stop_new_rows BEFORE INSERT ON public.donor_pledges
  FOR EACH ROW EXECUTE FUNCTION private.donor_pledges_stop_new_rows();

CREATE TABLE public.donor_provider_customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  donor_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  provider_account_id text NOT NULL CHECK (provider_account_id ~ '^acct_[A-Za-z0-9]+$'),
  livemode boolean NOT NULL,
  customer_id text NOT NULL CHECK (customer_id ~ '^cus_[A-Za-z0-9]+$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, donor_id, binding_id),
  UNIQUE (tenant_id, provider_account_id, livemode, customer_id),
  FOREIGN KEY (tenant_id, donor_id) REFERENCES public.donors(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES public.payment_account_bindings(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, provider_account_id, livemode)
    REFERENCES public.payment_provider_accounts(tenant_id, provider_account_id, livemode) ON DELETE RESTRICT
);

CREATE TABLE public.recurring_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  party_id uuid,
  donor_id uuid,
  legal_entity_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  provider_account_id text NOT NULL CHECK (provider_account_id ~ '^acct_[A-Za-z0-9]+$'),
  livemode boolean NOT NULL,
  currency text NOT NULL,
  cadence text NOT NULL CHECK (cadence = 'monthly'),
  cover_fees boolean NOT NULL,
  pm_class text NOT NULL CHECK (pm_class = 'card'),
  is_anonymous boolean NOT NULL,
  site_id uuid,
  surface text NOT NULL CHECK (surface IN ('website', 'donor_account')),
  source_code_id uuid,
  unlisted_code text,
  key_digest text NOT NULL,
  req_digest text NOT NULL,
  needs_proof boolean NOT NULL,
  commitment_status text NOT NULL
    CHECK (commitment_status IN ('pending', 'active', 'past_due', 'stop_pending', 'cancelled', 'not_started')),
  cancel_at timestamptz,
  cancel_kind text CHECK (cancel_kind IN ('donor', 'staff', 'provider', 'system')),
  cancel_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  cancel_reason text,
  ended_at timestamptz,
  ended_reason text
    CHECK (ended_reason IN ('donor_cancelled', 'staff_cancelled', 'provider_cancelled', 'provider_unpaid', 'first_invoice_expired')),
  pred_group_id uuid,
  commitment_revision integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key_digest),
  UNIQUE (tenant_id, id, legal_entity_id, currency),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.parties(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, donor_id) REFERENCES public.donors(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES public.legal_entities(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id, legal_entity_id, provider_account_id, livemode)
    REFERENCES public.payment_account_bindings(tenant_id, id, legal_entity_id, provider_account_ref, livemode) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, provider_account_id, livemode)
    REFERENCES public.payment_provider_accounts(tenant_id, provider_account_id, livemode) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, site_id) REFERENCES public.sites(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, source_code_id) REFERENCES public.giving_source_codes(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, pred_group_id) REFERENCES public.recurring_groups(tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE public.recurring_intake_contacts (
  group_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  email text NOT NULL,
  first_name text,
  last_name text,
  address jsonb,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_email text,
  email_confirmed boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, group_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.recurring_groups(tenant_id, id) ON DELETE RESTRICT
);
CREATE TRIGGER recurring_intake_contacts_sealed BEFORE UPDATE OR DELETE ON public.recurring_intake_contacts
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.recurring_intake_contacts ENABLE ALWAYS TRIGGER recurring_intake_contacts_sealed;

CREATE TABLE public.recurring_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  group_id uuid NOT NULL,
  legal_entity_id uuid NOT NULL,
  line_num integer NOT NULL,
  fund_id uuid,
  missionary_id uuid,
  is_fee_cover boolean NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'ended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, group_id),
  UNIQUE (tenant_id, group_id, line_num),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.recurring_groups(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES public.legal_entities(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, fund_id, legal_entity_id) REFERENCES public.funds(tenant_id, id, legal_entity_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, missionary_id, legal_entity_id) REFERENCES public.missionaries(tenant_id, id, legal_entity_id) ON DELETE RESTRICT,
  CHECK ((fund_id IS NULL) <> (missionary_id IS NULL))
);
CREATE UNIQUE INDEX recurring_lines_fee ON public.recurring_lines
  (tenant_id, group_id) WHERE is_fee_cover;
CREATE TRIGGER recurring_lines_freeze_target AFTER INSERT OR UPDATE OF fund_id, missionary_id ON public.recurring_lines
  FOR EACH ROW EXECUTE FUNCTION private.freeze_giving_target_entity();

CREATE TABLE public.recurring_line_terms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  group_id uuid NOT NULL,
  line_id uuid NOT NULL,
  term_rev integer NOT NULL,
  version_num integer NOT NULL,
  fund_id uuid,
  missionary_id uuid,
  is_fee_cover boolean NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  effective_date date NOT NULL,
  by_kind text NOT NULL CHECK (by_kind IN ('intake', 'donor', 'staff')),
  by_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, group_id, term_rev, line_id),
  UNIQUE (tenant_id, line_id, version_num),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.recurring_groups(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, line_id, group_id) REFERENCES public.recurring_lines(tenant_id, id, group_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, fund_id) REFERENCES public.funds(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, missionary_id) REFERENCES public.missionaries(tenant_id, id) ON DELETE RESTRICT
);
CREATE TRIGGER recurring_line_terms_sealed BEFORE UPDATE OR DELETE ON public.recurring_line_terms
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.recurring_line_terms ENABLE ALWAYS TRIGGER recurring_line_terms_sealed;

CREATE TABLE public.recurring_cohorts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  group_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  provider_account_id text NOT NULL CHECK (provider_account_id ~ '^acct_[A-Za-z0-9]+$'),
  livemode boolean NOT NULL,
  customer_id text CHECK (customer_id ~ '^cus_[A-Za-z0-9]+$'),
  default_pm_id text CHECK (default_pm_id ~ '^pm_[A-Za-z0-9]+$'),
  pm_brand text,
  pm_last4 text,
  pm_exp_month integer,
  pm_exp_year integer,
  ctrl_state text NOT NULL CHECK (ctrl_state IN ('managed', 'control_lost', 'quarantined')),
  cohort_rev integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, group_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.recurring_groups(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES public.payment_account_bindings(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, provider_account_id, livemode)
    REFERENCES public.payment_provider_accounts(tenant_id, provider_account_id, livemode) ON DELETE RESTRICT
);

CREATE TABLE public.recurring_schedule_epochs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  cohort_id uuid NOT NULL,
  epoch_num integer NOT NULL,
  cadence text NOT NULL CHECK (cadence = 'monthly'),
  giving_tz text NOT NULL,
  anchor_date date NOT NULL,
  anchor_day integer NOT NULL CHECK (anchor_day BETWEEN 1 AND 31),
  effective_date date NOT NULL,
  final_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, cohort_id, epoch_num),
  FOREIGN KEY (tenant_id, cohort_id) REFERENCES public.recurring_cohorts(tenant_id, id) ON DELETE RESTRICT
);
CREATE TRIGGER recurring_schedule_epochs_sealed BEFORE UPDATE OR DELETE ON public.recurring_schedule_epochs
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.recurring_schedule_epochs ENABLE ALWAYS TRIGGER recurring_schedule_epochs_sealed;

CREATE TABLE public.recurring_execution_legs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  cohort_id uuid NOT NULL,
  leg_index integer NOT NULL,
  binding_epoch integer NOT NULL,
  provider_account_id text NOT NULL CHECK (provider_account_id ~ '^acct_[A-Za-z0-9]+$'),
  livemode boolean NOT NULL,
  sub_id text CHECK (sub_id ~ '^sub_[A-Za-z0-9]+$'),
  p_status text
    CHECK (p_status IN ('incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused')),
  last_event_at timestamptz,
  period_start timestamptz,
  period_end timestamptz,
  is_current boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, cohort_id, leg_index, binding_epoch),
  FOREIGN KEY (tenant_id, cohort_id) REFERENCES public.recurring_cohorts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, provider_account_id, livemode)
    REFERENCES public.payment_provider_accounts(tenant_id, provider_account_id, livemode) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX recurring_execution_legs_subscription ON public.recurring_execution_legs
  (provider_account_id, livemode, sub_id) WHERE sub_id IS NOT NULL;
CREATE UNIQUE INDEX recurring_execution_legs_current ON public.recurring_execution_legs
  (tenant_id, cohort_id, leg_index) WHERE is_current;

CREATE TABLE public.recurring_item_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  leg_id uuid NOT NULL,
  line_id uuid NOT NULL,
  item_id text NOT NULL CHECK (item_id ~ '^si_[A-Za-z0-9]+$'),
  price_id text CHECK (price_id ~ '^price_[A-Za-z0-9]+$'),
  active_cents bigint NOT NULL CHECK (active_cents > 0),
  is_current boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, leg_id, item_id),
  FOREIGN KEY (tenant_id, leg_id) REFERENCES public.recurring_execution_legs(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, line_id) REFERENCES public.recurring_lines(tenant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX recurring_item_bindings_current ON public.recurring_item_bindings
  (tenant_id, leg_id, line_id) WHERE is_current;

CREATE TABLE public.recurring_occurrences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  cohort_id uuid NOT NULL,
  leg_id uuid NOT NULL,
  epoch_id uuid NOT NULL,
  term_rev integer NOT NULL,
  occ_num integer NOT NULL,
  scheduled_date date NOT NULL,
  period_start timestamptz,
  period_end timestamptz,
  expected_cents bigint NOT NULL CHECK (expected_cents > 0),
  status text NOT NULL
    CHECK (status IN ('scheduled', 'invoiced', 'paid', 'failed', 'skipped', 'suppressed', 'not_started', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, leg_id, occ_num),
  FOREIGN KEY (tenant_id, cohort_id) REFERENCES public.recurring_cohorts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, leg_id) REFERENCES public.recurring_execution_legs(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, epoch_id) REFERENCES public.recurring_schedule_epochs(tenant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX recurring_occurrences_period ON public.recurring_occurrences
  (tenant_id, leg_id, period_start, period_end) WHERE period_start IS NOT NULL AND period_end IS NOT NULL;

CREATE TABLE public.recurring_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  group_id uuid NOT NULL,
  leg_id uuid NOT NULL,
  occurrence_id uuid,
  term_rev integer,
  provider_account_id text NOT NULL CHECK (provider_account_id ~ '^acct_[A-Za-z0-9]+$'),
  livemode boolean NOT NULL,
  invoice_id text NOT NULL CHECK (invoice_id ~ '^in_[A-Za-z0-9]+$'),
  pi_id text CHECK (pi_id ~ '^pi_[A-Za-z0-9]+$'),
  reason text,
  period_start timestamptz,
  period_end timestamptz,
  due_cents bigint NOT NULL CHECK (due_cents >= 0),
  paid_cents bigint NOT NULL CHECK (paid_cents >= 0),
  currency text NOT NULL,
  invoice_status text NOT NULL
    CHECK (invoice_status IN ('draft', 'open', 'paid', 'payment_failed', 'void', 'zero_due', 'reconciliation_needed')),
  donation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (provider_account_id, livemode, invoice_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.recurring_groups(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, leg_id) REFERENCES public.recurring_execution_legs(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, occurrence_id) REFERENCES public.recurring_occurrences(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, provider_account_id, livemode)
    REFERENCES public.payment_provider_accounts(tenant_id, provider_account_id, livemode) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, donation_id) REFERENCES public.donations(tenant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX recurring_invoices_payment ON public.recurring_invoices
  (provider_account_id, livemode, pi_id) WHERE pi_id IS NOT NULL;
CREATE UNIQUE INDEX recurring_invoices_gift ON public.recurring_invoices
  (tenant_id, donation_id) WHERE donation_id IS NOT NULL;

CREATE TABLE public.recurring_invoice_effects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  inv_row_id uuid NOT NULL,
  event_id uuid NOT NULL,
  provider_account_id text NOT NULL CHECK (provider_account_id ~ '^acct_[A-Za-z0-9]+$'),
  livemode boolean NOT NULL,
  invoice_id text NOT NULL CHECK (invoice_id ~ '^in_[A-Za-z0-9]+$'),
  effect_kind text NOT NULL
    CHECK (effect_kind IN ('created', 'finalized', 'paid', 'payment_failed', 'voided', 'zero_due')),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  provider_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (event_id),
  FOREIGN KEY (tenant_id, inv_row_id) REFERENCES public.recurring_invoices(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, event_id) REFERENCES public.stripe_connect_events(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, provider_account_id, livemode)
    REFERENCES public.payment_provider_accounts(tenant_id, provider_account_id, livemode) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX recurring_invoice_effects_terminal ON public.recurring_invoice_effects
  (provider_account_id, livemode, invoice_id, effect_kind) WHERE effect_kind IN ('paid', 'voided', 'zero_due');
CREATE TRIGGER recurring_invoice_effects_sealed BEFORE UPDATE OR DELETE ON public.recurring_invoice_effects
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.recurring_invoice_effects ENABLE ALWAYS TRIGGER recurring_invoice_effects_sealed;

CREATE TABLE public.recurring_invoice_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  inv_row_id uuid NOT NULL,
  event_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('amount_mismatch', 'retry_fired_anyway', 'unexpected_period')),
  expected_cents bigint CHECK (expected_cents >= 0),
  paid_cents bigint NOT NULL CHECK (paid_cents >= 0),
  currency text NOT NULL,
  resolved_at timestamptz,
  res_outcome text CHECK (res_outcome IN ('adopted', 'dismissed')),
  res_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  res_assignment_id uuid,
  res_reason text,
  adopted_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, inv_row_id) REFERENCES public.recurring_invoices(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, event_id) REFERENCES public.stripe_connect_events(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, res_assignment_id) REFERENCES authz.memberships(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, adopted_id) REFERENCES public.donations(tenant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX recurring_invoice_cases_open ON public.recurring_invoice_cases
  (tenant_id, inv_row_id, kind) WHERE resolved_at IS NULL;

CREATE TABLE public.recurring_provider_ops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  group_id uuid NOT NULL,
  cohort_id uuid NOT NULL,
  cohort_seq bigint NOT NULL,
  binding_id uuid NOT NULL,
  provider_account_id text NOT NULL CHECK (provider_account_id ~ '^acct_[A-Za-z0-9]+$'),
  livemode boolean NOT NULL,
  request_kind text NOT NULL
    CHECK (request_kind IN ('create_subscription', 'update_item_amount', 'set_payment_method', 'cancel_subscription', 'disable_invoice_auto_advance')),
  idem_key text NOT NULL,
  key_digest text,
  req_params jsonb NOT NULL,
  req_digest text NOT NULL,
  status text NOT NULL
    CHECK (status IN ('queued', 'sending', 'retry_wait', 'linked', 'refused', 'parked', 'dead_letter', 'abandoned')),
  attempts integer NOT NULL,
  max_attempts integer NOT NULL,
  next_at timestamptz NOT NULL,
  sent_at timestamptz,
  send_deadline timestamptz,
  lease_at timestamptz,
  parked_at timestamptz,
  park_reason text CHECK (park_reason IN ('outcome_unknown', 'binding_disconnected', 'dead_letter')),
  unknown_out boolean NOT NULL,
  obj_id text CHECK (obj_id ~ '^(sub|in|si|pm|cus|prod|price|seti)_[A-Za-z0-9]+$'),
  res_payload jsonb,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idem_key),
  UNIQUE (tenant_id, cohort_id, cohort_seq),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.recurring_groups(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, cohort_id, group_id) REFERENCES public.recurring_cohorts(tenant_id, id, group_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES public.payment_account_bindings(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, provider_account_id, livemode)
    REFERENCES public.payment_provider_accounts(tenant_id, provider_account_id, livemode) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX recurring_provider_ops_request ON public.recurring_provider_ops
  (tenant_id, cohort_id, key_digest) WHERE key_digest IS NOT NULL;
CREATE UNIQUE INDEX recurring_provider_ops_sending ON public.recurring_provider_ops
  (tenant_id, cohort_id) WHERE status = 'sending' AND request_kind <> 'disable_invoice_auto_advance';

CREATE TABLE public.recurring_pm_setups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  cohort_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  provider_account_id text NOT NULL CHECK (provider_account_id ~ '^acct_[A-Za-z0-9]+$'),
  livemode boolean NOT NULL,
  customer_id text NOT NULL CHECK (customer_id ~ '^cus_[A-Za-z0-9]+$'),
  setup_intent_id text CHECK (setup_intent_id ~ '^seti_[A-Za-z0-9]+$'),
  req_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('created', 'confirmed', 'applied', 'expired', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, cohort_id) REFERENCES public.recurring_cohorts(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, binding_id) REFERENCES public.payment_account_bindings(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, provider_account_id, livemode)
    REFERENCES public.payment_provider_accounts(tenant_id, provider_account_id, livemode) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX recurring_pm_setups_intent ON public.recurring_pm_setups
  (provider_account_id, livemode, setup_intent_id) WHERE setup_intent_id IS NOT NULL;

DO $policies$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY[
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
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', relation);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role, tenant_guard', relation);
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO tenant_guard', relation);
    IF relation NOT IN ('recurring_intake_contacts', 'recurring_line_terms', 'recurring_schedule_epochs', 'recurring_invoice_effects') THEN
      EXECUTE format('GRANT UPDATE ON public.%I TO tenant_guard', relation);
    END IF;
    EXECUTE format('CREATE POLICY tenant_guard_isolation ON public.%I FOR ALL TO tenant_guard
      USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
      WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()))', relation);
  END LOOP;
END;
$policies$;

GRANT SELECT (id, tenant_id, status, next_at, lease_at, send_deadline, request_kind, unknown_out)
  ON public.recurring_provider_ops TO service_role;
GRANT SELECT (id, tenant_id, commitment_status, created_at) ON public.recurring_groups TO service_role;
GRANT SELECT (tenant_id, resolved_at) ON public.recurring_invoice_cases TO service_role;

-- platform.set_tenant_status already holds this tenant FOR UPDATE and runs
-- as postgres. Check the new obligations before the status change commits.
CREATE FUNCTION private.require_settled_recurring_gifts()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  -- Cancellation alone does not close an invoice. Retire only unsent or
  -- known failed suppression work for the exact invoice that can no longer retry.
  UPDATE public.recurring_provider_ops o
     SET status='abandoned',parked_at=NULL,park_reason=NULL,updated_at=clock_timestamp()
    FROM public.recurring_invoices i
    JOIN public.recurring_execution_legs l ON l.tenant_id=i.tenant_id AND l.id=i.leg_id
      AND l.provider_account_id=i.provider_account_id AND l.livemode=i.livemode
    JOIN public.recurring_cohorts c ON c.tenant_id=l.tenant_id AND c.id=l.cohort_id
      AND c.group_id=i.group_id AND c.provider_account_id=i.provider_account_id AND c.livemode=i.livemode
   WHERE o.tenant_id=NEW.id AND o.request_kind='disable_invoice_auto_advance'
     AND o.status IN ('queued','retry_wait','parked','dead_letter') AND NOT o.unknown_out AND o.lease_at IS NULL
     AND o.tenant_id=i.tenant_id AND o.group_id=i.group_id AND o.cohort_id=c.id AND o.binding_id=c.binding_id
     AND o.provider_account_id=i.provider_account_id AND o.livemode=i.livemode AND o.req_params->>'invoice_id'=i.invoice_id
     AND (i.invoice_status='void' OR (i.invoice_status='paid' AND i.paid_cents>=i.due_cents) OR (i.invoice_status='zero_due' AND i.due_cents=0));

  IF EXISTS (SELECT FROM public.recurring_groups g
              WHERE g.tenant_id = NEW.id AND g.commitment_status IN ('pending','active','past_due','stop_pending'))
     -- An unpaid subscription can outlive the local commitment. Check every
     -- linked leg, including a previous binding and an unknown provider state.
     OR EXISTS (SELECT FROM public.recurring_execution_legs l
                 WHERE l.tenant_id = NEW.id AND l.sub_id IS NOT NULL
                   AND (l.p_status IN ('canceled','incomplete_expired')) IS NOT TRUE)
     OR EXISTS (SELECT FROM public.recurring_provider_ops o
                 WHERE o.tenant_id = NEW.id AND
                   (o.unknown_out OR o.status IN ('queued','sending','retry_wait','parked','dead_letter')))
     OR EXISTS (SELECT FROM public.recurring_invoice_cases c
                 WHERE c.tenant_id = NEW.id AND c.resolved_at IS NULL)
     OR EXISTS (SELECT FROM public.recurring_invoices i
                 WHERE i.tenant_id = NEW.id AND
                   (i.invoice_status = 'reconciliation_needed'
                    OR (i.invoice_status IN ('draft','open','payment_failed') AND i.due_cents > i.paid_cents))) THEN
    RAISE EXCEPTION 'tenant_has_active_obligations' USING ERRCODE = '40001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.require_settled_recurring_gifts() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER require_settled_recurring_gifts BEFORE UPDATE OF status ON public.tenants
  FOR EACH ROW WHEN (NEW.status = 'closed' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION private.require_settled_recurring_gifts();

INSERT INTO public.field_policies (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT record_type, field_key, surface, surface = ANY(string_to_array(allowed, ' ')), false, false,
       category::public.field_sensitivity_category
FROM (VALUES
  ('payment_provider_accounts', 'financial', '', 'recurring_product_id'),
  ('donor_provider_customers', 'internal', '', 'id tenant_id donor_id binding_id livemode created_at updated_at'),
  ('donor_provider_customers', 'financial', '', 'provider_account_id customer_id'),
  ('recurring_groups', 'internal', 'mission_control', 'id tenant_id party_id donor_id binding_id livemode surface source_code_id cancel_kind pred_group_id created_at updated_at'),
  ('recurring_groups', 'financial', 'mission_control', 'legal_entity_id cancel_reason ended_reason'),
  ('recurring_groups', 'financial', '', 'provider_account_id pm_class'),
  ('recurring_groups', 'financial', 'mission_control donor missionary', 'currency cadence'),
  ('recurring_groups', 'financial', 'mission_control donor', 'cover_fees is_anonymous cancel_at'),
  ('recurring_groups', 'public', 'mission_control', 'site_id'),
  ('recurring_groups', 'internal', '', 'unlisted_code'),
  ('recurring_groups', 'security', '', 'key_digest req_digest cancel_user_id'),
  ('recurring_groups', 'security', 'mission_control', 'needs_proof'),
  ('recurring_groups', 'financial', 'mission_control missionary', 'commitment_status'),
  ('recurring_groups', 'financial', 'mission_control', 'commitment_revision'),
  ('recurring_groups', 'internal', 'mission_control', 'ended_at'),
  ('recurring_intake_contacts', 'internal', '', 'group_id tenant_id actor_user_id created_at'),
  ('recurring_intake_contacts', 'contact', '', 'email first_name last_name actor_email'),
  ('recurring_intake_contacts', 'security', '', 'address email_confirmed'),
  ('recurring_lines', 'internal', 'mission_control', 'id tenant_id group_id line_num fund_id missionary_id created_at updated_at'),
  ('recurring_lines', 'financial', 'mission_control', 'legal_entity_id'),
  ('recurring_lines', 'financial', 'mission_control donor', 'is_fee_cover'),
  ('recurring_lines', 'care', 'mission_control', 'status'),
  ('recurring_line_terms', 'internal', 'mission_control', 'id tenant_id group_id line_id term_rev version_num fund_id missionary_id by_kind created_at'),
  ('recurring_line_terms', 'financial', 'mission_control donor', 'is_fee_cover'),
  ('recurring_line_terms', 'financial', 'mission_control donor missionary', 'amount_cents'),
  ('recurring_line_terms', 'financial', 'mission_control donor', 'effective_date'),
  ('recurring_line_terms', 'security', '', 'by_user_id'),
  ('recurring_cohorts', 'internal', 'mission_control', 'id tenant_id group_id binding_id livemode cohort_rev created_at updated_at'),
  ('recurring_cohorts', 'financial', '', 'provider_account_id customer_id default_pm_id'),
  ('recurring_cohorts', 'financial', 'donor', 'pm_brand pm_last4 pm_exp_month pm_exp_year'),
  ('recurring_cohorts', 'financial', 'mission_control donor', 'ctrl_state'),
  ('recurring_schedule_epochs', 'internal', 'mission_control', 'id tenant_id cohort_id epoch_num final_date created_at'),
  ('recurring_schedule_epochs', 'financial', 'mission_control donor', 'cadence'),
  ('recurring_schedule_epochs', 'financial', 'mission_control donor', 'giving_tz anchor_date anchor_day effective_date'),
  ('recurring_execution_legs', 'internal', 'mission_control', 'id tenant_id cohort_id leg_index binding_epoch livemode p_status last_event_at period_start period_end is_current created_at updated_at'),
  ('recurring_execution_legs', 'financial', '', 'provider_account_id sub_id'),
  ('recurring_item_bindings', 'internal', '', 'id tenant_id leg_id line_id item_id is_current created_at updated_at'),
  ('recurring_item_bindings', 'financial', '', 'price_id active_cents'),
  ('recurring_occurrences', 'internal', 'mission_control', 'id tenant_id cohort_id leg_id epoch_id term_rev occ_num period_start period_end created_at updated_at'),
  ('recurring_occurrences', 'financial', 'mission_control donor missionary', 'scheduled_date'),
  ('recurring_occurrences', 'financial', 'mission_control donor', 'expected_cents'),
  ('recurring_occurrences', 'care', 'mission_control', 'status'),
  ('recurring_invoices', 'internal', 'mission_control', 'id tenant_id group_id leg_id occurrence_id term_rev livemode period_start period_end donation_id created_at updated_at'),
  ('recurring_invoices', 'financial', '', 'provider_account_id invoice_id pi_id'),
  ('recurring_invoices', 'care', 'mission_control', 'reason'),
  ('recurring_invoices', 'financial', 'mission_control donor', 'due_cents paid_cents'),
  ('recurring_invoices', 'financial', 'mission_control donor missionary', 'currency'),
  ('recurring_invoices', 'financial', 'mission_control missionary', 'invoice_status'),
  ('recurring_invoice_effects', 'internal', '', 'id tenant_id inv_row_id event_id livemode effect_kind provider_at created_at'),
  ('recurring_invoice_effects', 'financial', '', 'provider_account_id invoice_id amount_cents'),
  ('recurring_invoice_cases', 'internal', 'mission_control', 'id tenant_id inv_row_id event_id kind res_outcome adopted_id created_at updated_at'),
  ('recurring_invoice_cases', 'financial', 'mission_control', 'expected_cents paid_cents currency res_reason'),
  ('recurring_invoice_cases', 'security', 'mission_control', 'resolved_at'),
  ('recurring_invoice_cases', 'security', '', 'res_user_id res_assignment_id'),
  ('recurring_provider_ops', 'internal', '', 'id tenant_id group_id cohort_id cohort_seq binding_id livemode request_kind attempts max_attempts next_at sent_at send_deadline lease_at parked_at unknown_out created_at updated_at'),
  ('recurring_provider_ops', 'financial', '', 'provider_account_id park_reason obj_id'),
  ('recurring_provider_ops', 'security', '', 'idem_key key_digest req_params req_digest res_payload last_error'),
  ('recurring_provider_ops', 'care', '', 'status'),
  ('recurring_pm_setups', 'internal', '', 'id tenant_id cohort_id binding_id livemode created_at updated_at'),
  ('recurring_pm_setups', 'financial', '', 'provider_account_id customer_id setup_intent_id'),
  ('recurring_pm_setups', 'security', '', 'req_user_id'),
  ('recurring_pm_setups', 'care', '', 'status')
) AS fields(record_type, category, allowed, keys)
CROSS JOIN unnest(string_to_array(keys, ' ')) AS field_key
CROSS JOIN unnest(ARRAY['mission_control','donor','missionary','public','export']) AS surface;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.begin_recurring_gift(p_tenant_id uuid, p_host text, p_surface text, p_key text, p_lines jsonb, p_fee bigint, p_pm text, p_anon boolean, p_source text, p_contact jsonb, p_actor jsonb, p_site_id uuid, p_cadence text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.begin_recurring_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.begin_recurring_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text) TO service_role;

CREATE FUNCTION tenant_guard.signed_in_recurring_gift(p_tenant_id uuid, p_anchor jsonb, p_req jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.signed_in_recurring_gift(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.signed_in_recurring_gift(uuid, jsonb, jsonb) TO service_role;

CREATE FUNCTION tenant_guard.claim_recurring_op(p_tenant_id uuid, p_op uuid, p_lease integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.claim_recurring_op(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.claim_recurring_op(uuid, uuid, integer) TO service_role;

CREATE FUNCTION tenant_guard.record_recurring_op_result(p_tenant_id uuid, p_op uuid, p_attempt integer, p_res jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.record_recurring_op_result(uuid, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_recurring_op_result(uuid, uuid, integer, jsonb) TO service_role;

CREATE FUNCTION tenant_guard.apply_invoice(p_tenant_id uuid, p_event uuid, p_attempt integer, p_payments jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.apply_invoice(uuid, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.apply_invoice(uuid, uuid, integer, jsonb) TO service_role;

CREATE FUNCTION tenant_guard.apply_subscription_state(p_tenant_id uuid, p_event uuid, p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.apply_subscription_state(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.apply_subscription_state(uuid, uuid, integer) TO service_role;

CREATE FUNCTION tenant_guard.adopt_recurring_invoice_case(p_tenant uuid, p_case uuid, p_lines jsonb, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.use_provider_actions');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.adopt_recurring_invoice_case(uuid, uuid, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.adopt_recurring_invoice_case(uuid, uuid, jsonb, text) TO authenticated;

CREATE FUNCTION tenant_guard.change_recurring_amount(p_tenant uuid, p_group uuid, p_line uuid, p_cents bigint, p_fee bigint, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.prepare_recurring_pm_setup(p_tenant uuid, p_group uuid, p_rev integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.prepare_recurring_pm_setup(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.prepare_recurring_pm_setup(uuid, uuid, integer) TO authenticated;

CREATE FUNCTION tenant_guard.attach_recurring_setup(p_tenant uuid, p_setup uuid, p_setup_intent_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.attach_recurring_setup(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.attach_recurring_setup(uuid, uuid, text) TO authenticated;

CREATE FUNCTION tenant_guard.set_recurring_pm(p_tenant uuid, p_group uuid, p_setup uuid, p_pm_id text, p_card jsonb, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.cancel_recurring(p_tenant uuid, p_group uuid, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.cancel_recurring(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.cancel_recurring(uuid, uuid, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.cancel_recurring_staff(p_tenant uuid, p_group uuid, p_reason text, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.apply_corrections');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.cancel_recurring_staff(uuid, uuid, text, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.cancel_recurring_staff(uuid, uuid, text, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.donor_recurring_commitments(p_tenant uuid, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.donor_recurring_commitments(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.donor_recurring_commitments(uuid, integer) TO authenticated;

CREATE FUNCTION tenant_guard.staff_recurring_commitments(p_tenant uuid, p_donor uuid DEFAULT NULL, p_status text DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer) TO authenticated;

CREATE FUNCTION tenant_guard.missionary_recurring_support(p_tenant uuid, p_donor_ids uuid[] DEFAULT NULL, p_limit integer DEFAULT 100)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'partners.add');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.missionary_recurring_support(uuid, uuid[], integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.missionary_recurring_support(uuid, uuid[], integer) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.begin_recurring_gift(p_host text, p_surface text, p_key text, p_lines jsonb, p_fee bigint, p_pm text, p_anon boolean, p_source text, p_contact jsonb, p_actor jsonb, p_site_id uuid, p_cadence text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.resolve_verified_host(p_host) AS t WHERE t.state = 'active';
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.begin_recurring_gift(v_tenant, p_host, p_surface, p_key, p_lines, p_fee, p_pm, p_anon, p_source, p_contact, p_actor, p_site_id, p_cadence);
END;
$$;
REVOKE ALL ON FUNCTION public.begin_recurring_gift(text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.begin_recurring_gift(text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text) TO service_role;

CREATE FUNCTION public.signed_in_recurring_gift_for_fund(p_fund_id uuid, p_req jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.funds AS t WHERE t.id = p_fund_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.signed_in_recurring_gift(v_tenant, pg_catalog.jsonb_build_object('fund_id', p_fund_id), p_req);
END;
$$;
REVOKE ALL ON FUNCTION public.signed_in_recurring_gift_for_fund(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.signed_in_recurring_gift_for_fund(uuid, jsonb) TO service_role;

CREATE FUNCTION public.signed_in_recurring_gift_for_worker(p_missionary_id uuid, p_req jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.missionaries AS t WHERE t.id = p_missionary_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.signed_in_recurring_gift(v_tenant, pg_catalog.jsonb_build_object('missionary_id', p_missionary_id), p_req);
END;
$$;
REVOKE ALL ON FUNCTION public.signed_in_recurring_gift_for_worker(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.signed_in_recurring_gift_for_worker(uuid, jsonb) TO service_role;

CREATE FUNCTION public.claim_recurring_op(p_op uuid, p_lease integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.recurring_provider_ops AS t WHERE t.id = p_op;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.claim_recurring_op(v_tenant, p_op, p_lease);
END;
$$;
REVOKE ALL ON FUNCTION public.claim_recurring_op(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_recurring_op(uuid, integer) TO service_role;

CREATE FUNCTION public.record_recurring_op_result(p_op uuid, p_attempt integer, p_res jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.recurring_provider_ops AS t WHERE t.id = p_op;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.record_recurring_op_result(v_tenant, p_op, p_attempt, p_res);
END;
$$;
REVOKE ALL ON FUNCTION public.record_recurring_op_result(uuid, integer, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_recurring_op_result(uuid, integer, jsonb) TO service_role;

CREATE FUNCTION public.recurring_due_work(p_limit integer)
RETURNS TABLE(kind text, id uuid, tenant_id uuid, detail jsonb) LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;
REVOKE ALL ON FUNCTION public.recurring_due_work(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.recurring_due_work(integer) TO service_role;

CREATE FUNCTION public.apply_invoice(p_event uuid, p_attempt integer, p_payments jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.stripe_connect_events AS t WHERE t.id = p_event;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.apply_invoice(v_tenant, p_event, p_attempt, p_payments);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_invoice(uuid, integer, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_invoice(uuid, integer, jsonb) TO service_role;

CREATE FUNCTION public.apply_subscription_state(p_event uuid, p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.stripe_connect_events AS t WHERE t.id = p_event;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.apply_subscription_state(v_tenant, p_event, p_attempt);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_subscription_state(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_subscription_state(uuid, integer) TO service_role;

CREATE FUNCTION public.adopt_recurring_invoice_case(p_tenant uuid, p_case uuid, p_lines jsonb, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.adopt_recurring_invoice_case(p_tenant, p_case, p_lines, p_reason);
END;
$$;
REVOKE ALL ON FUNCTION public.adopt_recurring_invoice_case(uuid, uuid, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.adopt_recurring_invoice_case(uuid, uuid, jsonb, text) TO authenticated;

CREATE FUNCTION public.change_recurring_amount(p_tenant uuid, p_group uuid, p_line uuid, p_cents bigint, p_fee bigint, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.change_recurring_amount(p_tenant, p_group, p_line, p_cents, p_fee, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION public.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text) TO authenticated;

CREATE FUNCTION public.prepare_recurring_pm_setup(p_tenant uuid, p_group uuid, p_rev integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.prepare_recurring_pm_setup(p_tenant, p_group, p_rev);
END;
$$;
REVOKE ALL ON FUNCTION public.prepare_recurring_pm_setup(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.prepare_recurring_pm_setup(uuid, uuid, integer) TO authenticated;

CREATE FUNCTION public.attach_recurring_setup(p_tenant uuid, p_setup uuid, p_setup_intent_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.attach_recurring_setup(p_tenant, p_setup, p_setup_intent_id);
END;
$$;
REVOKE ALL ON FUNCTION public.attach_recurring_setup(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.attach_recurring_setup(uuid, uuid, text) TO authenticated;

CREATE FUNCTION public.set_recurring_pm(p_tenant uuid, p_group uuid, p_setup uuid, p_pm_id text, p_card jsonb, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.set_recurring_pm(p_tenant, p_group, p_setup, p_pm_id, p_card, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION public.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text) TO authenticated;

CREATE FUNCTION public.cancel_recurring(p_tenant uuid, p_group uuid, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.cancel_recurring(p_tenant, p_group, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_recurring(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_recurring(uuid, uuid, integer, text) TO authenticated;

CREATE FUNCTION public.cancel_recurring_staff(p_tenant uuid, p_group uuid, p_reason text, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.cancel_recurring_staff(p_tenant, p_group, p_reason, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_recurring_staff(uuid, uuid, text, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_recurring_staff(uuid, uuid, text, integer, text) TO authenticated;

CREATE FUNCTION public.donor_recurring_commitments(p_tenant uuid, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.donor_recurring_commitments(p_tenant, p_limit);
END;
$$;
REVOKE ALL ON FUNCTION public.donor_recurring_commitments(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_recurring_commitments(uuid, integer) TO authenticated;

CREATE FUNCTION public.staff_recurring_commitments(p_tenant uuid, p_donor uuid DEFAULT NULL, p_status text DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.staff_recurring_commitments(p_tenant, p_donor, p_status, p_limit);
END;
$$;
REVOKE ALL ON FUNCTION public.staff_recurring_commitments(uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_recurring_commitments(uuid, uuid, text, integer) TO authenticated;

CREATE FUNCTION public.missionary_recurring_support(p_tenant uuid, p_donor_ids uuid[] DEFAULT NULL, p_limit integer DEFAULT 100)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.missionary_recurring_support(p_tenant, p_donor_ids, p_limit);
END;
$$;
REVOKE ALL ON FUNCTION public.missionary_recurring_support(uuid, uuid[], integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_recurring_support(uuid, uuid[], integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
