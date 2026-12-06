-- Append-only financial successors. Apply before readers. The writer is private;
-- enable staff execution only after donor history can display a zero-cent void.
-- Lock timeout is five seconds. CREATE TABLE/INDEX and policies lock the new
-- relation ACCESS EXCLUSIVE; its FKs take SHARE ROW EXCLUSIVE on referenced
-- tables. ALTER CHECK on gift_receipt_facts takes ACCESS EXCLUSIVE, validation
-- ordinarily SHARE UPDATE EXCLUSIVE; its insert trigger uses SHARE ROW EXCLUSIVE.
-- CREATE OR REPLACE VIEW locks the existing view ACCESS EXCLUSIVE and its inputs
-- ACCESS SHARE. Routine DDL and grants lock catalog objects. Classification
-- takes ROW EXCLUSIVE on field_policies. No financial history is rewritten.
-- Recovery probe: SELECT to_regclass('public.posted_gift_successors') IS NOT NULL;
-- Down: remove future callers first and revoke execution of the private writer
-- from tenant_guard. Keep the audit, all versions, the effective projections, current receipt
-- checks and read functions. An older reader cannot reconstruct a successor.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.posted_gift_successors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  posted_gift_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  previous_id uuid,
  command_id uuid NOT NULL,
  command_digest bytea NOT NULL CHECK (octet_length(command_digest) = 32),
  action text NOT NULL CHECK (action IN ('amount_correction','fund_correction','designation_correction','anonymity_correction','imported_void')),
  posted_gift_line_id uuid,
  previous_fund_id uuid,
  fund_id uuid,
  designation text,
  is_anonymous boolean,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  actor_user_id uuid NOT NULL,
  actor_assignment_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, posted_gift_id, command_id),
  UNIQUE (tenant_id, posted_gift_id, revision),
  UNIQUE (tenant_id, posted_gift_id, id),
  FOREIGN KEY (tenant_id, posted_gift_id) REFERENCES public.posted_gifts(tenant_id,id),
  FOREIGN KEY (tenant_id, posted_gift_id, previous_id)
    REFERENCES public.posted_gift_successors(tenant_id,posted_gift_id,id),
  FOREIGN KEY (tenant_id, posted_gift_line_id) REFERENCES public.posted_gift_lines(tenant_id,id),
  FOREIGN KEY (tenant_id, fund_id) REFERENCES public.funds(tenant_id,id),
  FOREIGN KEY (tenant_id, previous_fund_id) REFERENCES public.funds(tenant_id,id),
  CHECK ((action IN ('designation_correction','fund_correction')) = (posted_gift_line_id IS NOT NULL)),
  CHECK ((action = 'fund_correction') = (fund_id IS NOT NULL)),
  CHECK ((action = 'designation_correction') = (designation IS NOT NULL)),
  CHECK ((action = 'anonymity_correction') = (is_anonymous IS NOT NULL))
);
ALTER TABLE public.posted_gift_successors ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.posted_gift_successors FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT (id,tenant_id,posted_gift_id,revision,previous_id,action,posted_gift_line_id,previous_fund_id,
              fund_id,designation,is_anonymous,reason,actor_user_id,actor_assignment_id,created_at)
  ON public.posted_gift_successors TO authenticated;
CREATE POLICY "finance reads posted successors" ON public.posted_gift_successors FOR SELECT TO authenticated
 USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
    AND ((SELECT authz.assignment_is('staff',ARRAY['finance']::authz.staff_role[])) OR (SELECT authz.assignment_is_tenant_admin())));
CREATE TRIGGER posted_gift_successors_no_mutate BEFORE UPDATE OR DELETE ON public.posted_gift_successors
 FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER posted_gift_successors_no_truncate BEFORE TRUNCATE ON public.posted_gift_successors
 FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.posted_gift_successors ENABLE ALWAYS TRIGGER posted_gift_successors_no_mutate;
ALTER TABLE public.posted_gift_successors ENABLE ALWAYS TRIGGER posted_gift_successors_no_truncate;

ALTER TABLE public.gift_receipt_facts
 DROP CONSTRAINT gift_receipt_facts_total_amount_check,
 ADD CONSTRAINT gift_receipt_facts_total_amount_check CHECK
   (total_amount_cents > 0 OR (total_amount_cents = 0 AND fact_reason = 'void')) NOT VALID,
 DROP CONSTRAINT gift_receipt_facts_reason_check,
 ADD CONSTRAINT gift_receipt_facts_reason_check CHECK
   (fact_reason IN ('initial','correction','refund','dispute','void','worker_restricted')) NOT VALID;
ALTER TABLE public.gift_receipt_facts VALIDATE CONSTRAINT gift_receipt_facts_total_amount_check;
ALTER TABLE public.gift_receipt_facts VALIDATE CONSTRAINT gift_receipt_facts_reason_check;

CREATE FUNCTION private.serialize_receipt_fact_version() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  prior public.gift_receipt_facts%ROWTYPE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW.posted_gift_id::text, 2681));
  SELECT f.* INTO prior FROM public.gift_receipt_facts f
   WHERE f.tenant_id=NEW.tenant_id AND f.posted_gift_id=NEW.posted_gift_id
   ORDER BY f.facts_version DESC LIMIT 1;
  IF NEW.facts_version=1 AND prior.id IS NOT NULL THEN
    RETURN NEW; -- Existing initial inserts retain their unique/ON CONFLICT behavior.
  END IF;
  IF prior.fact_reason='void' OR (NEW.fact_reason='void' AND NEW.total_amount_cents<>0) THEN
    RAISE EXCEPTION 'Invalid void receipt revision.' USING ERRCODE='23514';
  END IF;
  IF NEW.fact_reason='worker_restricted' AND (
      prior.id IS NULL OR (NEW.donor_id,NEW.total_amount_cents,NEW.tax_deductible_amount_cents) IS DISTINCT FROM
        (prior.donor_id,prior.total_amount_cents,prior.tax_deductible_amount_cents)
      OR (SELECT jsonb_agg(l - 'label' ORDER BY n) FROM jsonb_array_elements(NEW.lines_snapshot) WITH ORDINALITY a(l,n))
          IS DISTINCT FROM (SELECT jsonb_agg(l - 'label' ORDER BY n) FROM jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY a(l,n))
  ) THEN
    RAISE EXCEPTION 'A restricted reissue preserves the gift and its money.' USING ERRCODE='23514';
  END IF;
  IF NEW.facts_version <> coalesce(prior.facts_version,0)+1 THEN
    RAISE EXCEPTION 'Receipt version changed.' USING ERRCODE='40001';
  END IF;
  IF prior.id IS NOT NULL AND (NEW.receipt_number<>prior.receipt_number OR NEW.fact_reason='initial') THEN
    RAISE EXCEPTION 'Invalid successor receipt.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.serialize_receipt_fact_version() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE TRIGGER gift_receipt_facts_serialize_version BEFORE INSERT ON public.gift_receipt_facts
 FOR EACH ROW EXECUTE FUNCTION private.serialize_receipt_fact_version();

CREATE FUNCTION private.safe_receipt_designation(p_tenant uuid,p_worker uuid,p_label text) RETURNS text
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
  SELECT CASE WHEN p.security_level IN ('standard','sensitive') AND NOT p.do_not_publish THEN p_label
              ELSE private.worker_public_name_for(m.tenant_id,m.id) END
    FROM public.missionaries m JOIN public.parties p ON p.tenant_id=m.tenant_id AND p.id=m.party_id
   WHERE m.tenant_id=p_tenant AND m.id=p_worker
$$;
REVOKE ALL ON FUNCTION private.safe_receipt_designation(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

CREATE FUNCTION private.posted_receipt_claim_current(p_tenant uuid,p_facts uuid) RETURNS boolean
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.gift_receipt_facts f
     WHERE f.tenant_id=p_tenant AND f.id=p_facts AND f.fact_reason<>'void'
       AND NOT EXISTS (SELECT 1 FROM public.gift_receipt_facts newer
         WHERE newer.tenant_id=f.tenant_id AND newer.posted_gift_id=f.posted_gift_id AND newer.facts_version>f.facts_version)
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) l
         WHERE l->>'missionary_id' IS NOT NULL AND (l->>'label' IS NULL OR (l->>'label') IS DISTINCT FROM
           private.safe_receipt_designation(f.tenant_id,(l->>'missionary_id')::uuid,l->>'label')))
  )
$$;
REVOKE ALL ON FUNCTION private.posted_receipt_claim_current(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

CREATE VIEW private.posted_gift_revision_state AS
 SELECT g.tenant_id, g.id AS posted_gift_id, last_change.id AS successor_id, facts.id AS current_facts_id,
        greatest(coalesce(last_change.revision,0), coalesce(facts.facts_version,1)-1) AS revision,
        coalesce(visibility.is_anonymous,g.is_anonymous) AS is_anonymous,
        coalesce(last_change.action='imported_void',false) OR coalesce(facts.fact_reason='void',false) AS is_void
   FROM public.posted_gifts g
   LEFT JOIN LATERAL (SELECT s.id,s.revision,s.action FROM public.posted_gift_successors s
     WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id ORDER BY s.revision DESC LIMIT 1) last_change ON true
   LEFT JOIN LATERAL (SELECT s.is_anonymous FROM public.posted_gift_successors s
     WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id AND s.action='anonymity_correction'
     ORDER BY s.revision DESC LIMIT 1) visibility ON true
   LEFT JOIN LATERAL (SELECT f.id,f.facts_version,f.fact_reason FROM public.gift_receipt_facts f
     WHERE f.tenant_id=g.tenant_id AND f.posted_gift_id=g.id ORDER BY f.facts_version DESC LIMIT 1) facts ON true;
REVOKE ALL ON private.posted_gift_revision_state FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

CREATE VIEW private.posted_gift_line_targets AS
 SELECT l.tenant_id,l.posted_gift_id,l.id,l.line_number,l.amount,l.is_fee_cover,
        coalesce(transfer.fund_id,l.fund_id) AS fund_id,
        coalesce(CASE WHEN transfer.fund_id IS NULL THEN l.missionary_id END,f.missionary_id) AS missionary_id,
        CASE WHEN label.revision > coalesce(transfer.revision,0) THEN label.designation END AS designation
   FROM public.posted_gift_lines l
   LEFT JOIN LATERAL (SELECT s.fund_id,s.revision FROM public.posted_gift_successors s
     WHERE s.tenant_id=l.tenant_id AND s.posted_gift_id=l.posted_gift_id
       AND s.posted_gift_line_id=l.id AND s.action='fund_correction'
     ORDER BY s.revision DESC LIMIT 1) transfer ON true
   LEFT JOIN LATERAL (SELECT s.designation,s.revision FROM public.posted_gift_successors s
     WHERE s.tenant_id=l.tenant_id AND s.posted_gift_id=l.posted_gift_id
       AND s.posted_gift_line_id=l.id AND s.action='designation_correction'
     ORDER BY s.revision DESC LIMIT 1) label ON true
   LEFT JOIN public.funds f ON f.tenant_id=l.tenant_id AND f.id=coalesce(transfer.fund_id,l.fund_id);
REVOKE ALL ON private.posted_gift_line_targets FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

CREATE VIEW private.posted_gift_current_lines AS
WITH line_entries AS (
  SELECT e.tenant_id,
         e.posted_gift_id,
         e.posted_gift_line_id,
         COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS line_delta_cents
    FROM public.posted_gift_entries AS e
   WHERE e.posted_gift_line_id IS NOT NULL
   GROUP BY e.tenant_id, e.posted_gift_id, e.posted_gift_line_id
),
gift_entries AS (
  SELECT e.tenant_id,
         e.posted_gift_id,
         COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS gift_delta_cents
    FROM public.posted_gift_entries AS e
   WHERE e.posted_gift_line_id IS NULL
   GROUP BY e.tenant_id, e.posted_gift_id
),
non_fee_lines AS (
  SELECT g.tenant_id,
         g.id AS posted_gift_id,
         l.id AS posted_gift_line_id,
         l.line_number,
         l.designation,
         l.fund_id,
         l.missionary_id,
         g.legal_entity_id,
         g.donor_id,
         g.gift_date,
         g.currency,
         g.recorded_outside_asym,
         GREATEST(0::BIGINT, l.amount + COALESCE(le.line_delta_cents, 0::BIGINT))::BIGINT AS line_after_direct_cents,
         COALESCE(ge.gift_delta_cents, 0::BIGINT) AS gift_delta_cents
    FROM public.posted_gifts AS g
    JOIN private.posted_gift_line_targets AS l
      ON l.tenant_id = g.tenant_id
     AND l.posted_gift_id = g.id
    LEFT JOIN line_entries AS le
      ON le.tenant_id = l.tenant_id
     AND le.posted_gift_id = l.posted_gift_id
     AND le.posted_gift_line_id = l.id
    LEFT JOIN gift_entries AS ge
      ON ge.tenant_id = g.tenant_id
     AND ge.posted_gift_id = g.id
   WHERE NOT l.is_fee_cover
),
weighted AS (
  SELECT n.*,
         pg_catalog.sum(n.line_after_direct_cents) OVER (PARTITION BY n.tenant_id, n.posted_gift_id)::BIGINT AS gift_base_cents,
         GREATEST(
           0::BIGINT,
           pg_catalog.sum(n.line_after_direct_cents) OVER (PARTITION BY n.tenant_id, n.posted_gift_id)::BIGINT + n.gift_delta_cents
         )::BIGINT AS gift_target_cents
    FROM non_fee_lines AS n
),
allocated AS (
  SELECT w.*,
         CASE
           WHEN w.gift_delta_cents = 0 THEN w.line_after_direct_cents
           WHEN w.gift_base_cents <= 0 THEN 0::BIGINT
           ELSE pg_catalog.floor(
             (w.gift_target_cents::NUMERIC * w.line_after_direct_cents::NUMERIC) / w.gift_base_cents::NUMERIC
           )::BIGINT
         END AS base_share_cents,
         CASE
           WHEN w.gift_delta_cents = 0 OR w.gift_base_cents <= 0 THEN 0::NUMERIC
           ELSE pg_catalog.mod(
             w.gift_target_cents::NUMERIC * w.line_after_direct_cents::NUMERIC,
             w.gift_base_cents::NUMERIC
           )
         END AS share_remainder
    FROM weighted AS w
),
ranked AS (
  SELECT a.*,
         (a.gift_target_cents - pg_catalog.sum(a.base_share_cents) OVER (PARTITION BY a.tenant_id, a.posted_gift_id))::BIGINT AS leftover_cents,
         pg_catalog.row_number() OVER (
           PARTITION BY a.tenant_id, a.posted_gift_id
           ORDER BY a.share_remainder DESC, a.line_after_direct_cents DESC, a.line_number ASC
         ) AS share_rank
    FROM allocated AS a
)
SELECT r.tenant_id,
       r.posted_gift_id,
       r.fund_id,
       r.missionary_id,
       r.legal_entity_id,
       r.donor_id,
       r.gift_date,
       r.currency,
       CASE
         WHEN state.is_void THEN 0::bigint
         WHEN r.gift_delta_cents = 0 THEN r.line_after_direct_cents
         WHEN r.gift_base_cents <= 0 THEN 0::BIGINT
         WHEN r.share_rank <= r.leftover_cents THEN (r.base_share_cents + 1::BIGINT)::BIGINT
         ELSE r.base_share_cents
       END AS effective_amount_cents,
       r.recorded_outside_asym,
       r.posted_gift_line_id,
       r.line_number,
       CASE WHEN r.missionary_id IS NULL THEN r.designation
            WHEN r.designation IS NOT NULL THEN private.safe_receipt_designation(r.tenant_id,r.missionary_id,r.designation) END AS designation,
       state.is_anonymous,
       state.is_void,
       state.successor_id,
       state.revision
  FROM ranked AS r
  JOIN private.posted_gift_revision_state AS state
    ON state.tenant_id=r.tenant_id AND state.posted_gift_id=r.posted_gift_id;

REVOKE ALL ON private.posted_gift_current_lines FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

CREATE OR REPLACE VIEW public.posted_gift_effective_lines AS
 SELECT tenant_id,posted_gift_id,fund_id,missionary_id,legal_entity_id,donor_id,gift_date,currency,
        effective_amount_cents,recorded_outside_asym
 FROM private.posted_gift_current_lines;

CREATE OR REPLACE FUNCTION public.posted_gift_effective_lines_for_staff(
  p_donor_id UUID DEFAULT NULL,
  p_fund_id UUID DEFAULT NULL,
  p_missionary_id UUID DEFAULT NULL,
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL
)
RETURNS TABLE (
  tenant_id UUID,
  posted_gift_id UUID,
  fund_id UUID,
  missionary_id UUID,
  legal_entity_id UUID,
  donor_id UUID,
  gift_date DATE,
  currency TEXT,
  effective_amount_cents BIGINT,
  recorded_outside_asym BOOLEAN
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT v.tenant_id,
         v.posted_gift_id,
         v.fund_id,
         v.missionary_id,
         v.legal_entity_id,
         visible.donor_id,
         v.gift_date,
         v.currency,
         v.effective_amount_cents,
         v.recorded_outside_asym
    FROM private.posted_gift_current_lines AS v
    CROSS JOIN LATERAL (
      SELECT CASE WHEN v.is_anonymous IS FALSE
                    OR (SELECT authz.assignment_is('staff', ARRAY['finance']::authz.staff_role[]))
                    OR (SELECT authz.assignment_is_tenant_admin())
                  THEN v.donor_id END AS donor_id
    ) AS visible
   WHERE v.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.staff_read())
     AND (p_donor_id IS NULL OR visible.donor_id = p_donor_id)
     AND (p_fund_id IS NULL OR v.fund_id = p_fund_id)
     AND (p_missionary_id IS NULL OR v.missionary_id = p_missionary_id)
     AND (p_date_from IS NULL OR v.gift_date >= p_date_from)
     AND (p_date_to IS NULL OR v.gift_date <= p_date_to)
   ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST;
$fn$;

CREATE OR REPLACE FUNCTION public.posted_gift_anonymity_for_staff(
  p_posted_gift_ids UUID[]
)
RETURNS TABLE (
  posted_gift_id UUID,
  is_anonymous BOOLEAN
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT g.posted_gift_id,
         g.is_anonymous
    FROM private.posted_gift_revision_state AS g
   WHERE g.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.staff_read())
     AND g.posted_gift_id = ANY(COALESCE(p_posted_gift_ids, ARRAY[]::UUID[]));
$fn$;

CREATE OR REPLACE FUNCTION public.posted_gift_effective_lines_for_tenant(
  p_tenant_id UUID,
  p_donor_id UUID DEFAULT NULL,
  p_fund_id UUID DEFAULT NULL,
  p_missionary_id UUID DEFAULT NULL,
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL
)
RETURNS TABLE (
  tenant_id UUID,
  posted_gift_id UUID,
  donation_id UUID,
  fund_id UUID,
  missionary_id UUID,
  legal_entity_id UUID,
  donor_id UUID,
  is_anonymous BOOLEAN,
  gift_date DATE,
  currency TEXT,
  effective_amount_cents BIGINT,
  fee_cover_amount_cents BIGINT,
  recorded_outside_asym BOOLEAN,
  posted_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT v.tenant_id,
         v.posted_gift_id,
         g.donation_id,
         v.fund_id,
         v.missionary_id,
         v.legal_entity_id,
         CASE WHEN p_missionary_id IS NULL OR NOT v.is_anonymous THEN v.donor_id END,
         v.is_anonymous,
         v.gift_date,
         v.currency,
         v.effective_amount_cents,
         g.fee_cover_amount_cents,
         v.recorded_outside_asym,
         g.posted_at
    FROM private.posted_gift_current_lines AS v
    JOIN public.posted_gifts AS g
      ON g.tenant_id = v.tenant_id
     AND g.id = v.posted_gift_id
   WHERE v.tenant_id = p_tenant_id
     AND (p_donor_id IS NULL OR (v.donor_id = p_donor_id AND (p_missionary_id IS NULL OR NOT v.is_anonymous)))
     AND (p_fund_id IS NULL OR v.fund_id = p_fund_id)
     AND (p_missionary_id IS NULL OR v.missionary_id = p_missionary_id)
     AND (p_date_from IS NULL OR v.gift_date >= p_date_from)
     AND (p_date_to IS NULL OR v.gift_date <= p_date_to)
   ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST;
$fn$;

CREATE OR REPLACE FUNCTION public.line_based_gift_lines(
  p_tenant_id UUID,
  p_donation_ids UUID[]
)
RETURNS TABLE (
  donation_id UUID,
  line_number INTEGER,
  fund_id UUID,
  fund_name TEXT,
  missionary_id UUID,
  worker_public_name TEXT,
  is_fee_cover BOOLEAN,
  amount BIGINT
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH requested AS (
    SELECT DISTINCT id AS donation_id
      FROM pg_catalog.unnest(COALESCE(p_donation_ids, ARRAY[]::UUID[])) AS u(id)
  ),
  posted_hits AS (
    SELECT g.donation_id, g.id AS posted_gift_id
      FROM public.posted_gifts AS g
      JOIN requested AS r
        ON r.donation_id = g.donation_id
     WHERE g.tenant_id = p_tenant_id
  ),
  staged_hits AS (
    SELECT sg.donation_id, sg.id AS staged_gift_id
      FROM public.staged_gifts AS sg
      JOIN requested AS r
        ON r.donation_id = sg.donation_id
     WHERE sg.tenant_id = p_tenant_id
       AND NOT EXISTS (
         SELECT 1
           FROM posted_hits AS ph
          WHERE ph.donation_id = sg.donation_id
       )
       AND EXISTS (
         SELECT 1
           FROM public.staged_gift_allocations AS sa
          WHERE sa.tenant_id = p_tenant_id
            AND sa.staged_gift_id = sg.id
       )
  ),
  combined AS (
    SELECT ph.donation_id,
           pl.line_number,
           pl.fund_id,
           coalesce(effective.designation,f.name) AS fund_name,
           pl.missionary_id,
           CASE
             WHEN pl.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, pl.missionary_id)
           END AS worker_public_name,
           pl.is_fee_cover,
           coalesce(effective.effective_amount_cents,pl.amount) AS amount
      FROM posted_hits AS ph
      JOIN private.posted_gift_line_targets AS pl
        ON pl.tenant_id = p_tenant_id
       AND pl.posted_gift_id = ph.posted_gift_id
      LEFT JOIN private.posted_gift_current_lines AS effective
        ON effective.tenant_id=pl.tenant_id AND effective.posted_gift_id=pl.posted_gift_id AND effective.posted_gift_line_id=pl.id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = pl.fund_id

    UNION ALL

    SELECT sh.donation_id,
           COALESCE(
             sa.line_number,
             pg_catalog.row_number() OVER (
               PARTITION BY sh.donation_id
               ORDER BY sa.line_number NULLS LAST, sa.created_at, sa.id
             )::INTEGER
           ) AS line_number,
           sa.fund_id,
           f.name AS fund_name,
           sa.missionary_id,
           CASE
             WHEN sa.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, sa.missionary_id)
           END AS worker_public_name,
           COALESCE(sa.is_fee_cover, f.system_purpose = 'fee_cover', FALSE) AS is_fee_cover,
           sa.amount
      FROM staged_hits AS sh
      JOIN public.staged_gift_allocations AS sa
        ON sa.tenant_id = p_tenant_id
       AND sa.staged_gift_id = sh.staged_gift_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = sa.fund_id

    UNION ALL

    SELECT l.donation_id,
           l.line_number,
           l.fund_id,
           f.name AS fund_name,
           l.missionary_id,
           CASE
             WHEN l.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, l.missionary_id)
           END AS worker_public_name,
           l.is_fee_cover,
           l.amount
      FROM public.donation_intake_lines AS l
      JOIN requested AS r
        ON r.donation_id = l.donation_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = l.tenant_id
       AND f.id = l.fund_id
     WHERE l.tenant_id = p_tenant_id
       AND NOT EXISTS (
         SELECT 1
           FROM posted_hits AS ph
          WHERE ph.donation_id = l.donation_id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM staged_hits AS sh
          WHERE sh.donation_id = l.donation_id
       )
  )
  SELECT c.donation_id,
         c.line_number,
         c.fund_id,
         c.fund_name,
         c.missionary_id,
         c.worker_public_name,
         c.is_fee_cover,
         c.amount
    FROM combined AS c
   ORDER BY c.donation_id, c.line_number;
$fn$;

CREATE OR REPLACE FUNCTION public.crm_donor_posted_summaries(
  p_tenant_id UUID,
  p_donor_ids UUID[]
)
RETURNS TABLE (
  donor_id UUID,
  posted_cents BIGINT,
  last_posted_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH target_gifts AS (
    SELECT g.tenant_id,
           g.id AS posted_gift_id,
           g.donor_id,
           g.gift_date
      FROM public.posted_gifts AS g
      JOIN private.posted_gift_revision_state AS state ON state.tenant_id=g.tenant_id AND state.posted_gift_id=g.id
     WHERE g.tenant_id = p_tenant_id
       AND g.tenant_id = (SELECT authz.current_tenant_id())
       AND (SELECT authz.assignment_is('staff'))
       AND (state.is_anonymous IS FALSE
            OR (SELECT authz.assignment_is('staff', ARRAY['finance']::authz.staff_role[]))
            OR (SELECT authz.assignment_is_tenant_admin()))
       AND g.donor_id = ANY(COALESCE(p_donor_ids, ARRAY[]::UUID[]))
  ),
  line_entries AS (
    SELECT e.posted_gift_id,
           e.posted_gift_line_id,
           COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS line_delta_cents
      FROM target_gifts AS tg
      JOIN public.posted_gift_entries AS e
        ON e.tenant_id = tg.tenant_id
       AND e.posted_gift_id = tg.posted_gift_id
     WHERE e.posted_gift_line_id IS NOT NULL
     GROUP BY e.posted_gift_id, e.posted_gift_line_id
  ),
  gift_entries AS (
    SELECT e.posted_gift_id,
           COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS gift_delta_cents
      FROM target_gifts AS tg
      JOIN public.posted_gift_entries AS e
        ON e.tenant_id = tg.tenant_id
       AND e.posted_gift_id = tg.posted_gift_id
     WHERE e.posted_gift_line_id IS NULL
     GROUP BY e.posted_gift_id
  ),
  gift_bases AS (
    SELECT tg.posted_gift_id,
           tg.donor_id,
           tg.gift_date,
           COALESCE(
             pg_catalog.sum(GREATEST(0::BIGINT, l.amount + COALESCE(le.line_delta_cents, 0::BIGINT))),
             0::BIGINT
           )::BIGINT AS gift_base_cents,
           COALESCE(ge.gift_delta_cents, 0::BIGINT) AS gift_delta_cents
      FROM target_gifts AS tg
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = tg.tenant_id
       AND l.posted_gift_id = tg.posted_gift_id
      LEFT JOIN line_entries AS le
        ON le.posted_gift_id = l.posted_gift_id
       AND le.posted_gift_line_id = l.id
      LEFT JOIN gift_entries AS ge
        ON ge.posted_gift_id = tg.posted_gift_id
     WHERE NOT l.is_fee_cover
     GROUP BY tg.posted_gift_id, tg.donor_id, tg.gift_date, ge.gift_delta_cents
  ),
  gift_effective AS (
    SELECT gb.donor_id,
           gb.gift_date,
           CASE
             WHEN gb.gift_base_cents <= 0 THEN 0::BIGINT
             ELSE GREATEST(0::BIGINT, gb.gift_base_cents + gb.gift_delta_cents)::BIGINT
           END AS gift_effective_cents
      FROM gift_bases AS gb
  )
  SELECT ge.donor_id,
         COALESCE(pg_catalog.sum(ge.gift_effective_cents), 0)::BIGINT AS posted_cents,
         pg_catalog.max(ge.gift_date::TIMESTAMP AT TIME ZONE 'UTC') FILTER (WHERE ge.gift_effective_cents > 0) AS last_posted_at
    FROM gift_effective AS ge
   GROUP BY ge.donor_id;
$fn$;

CREATE OR REPLACE FUNCTION public.check_correction_receipt_claim_current(
  p_tenant_id UUID,
  p_donation_id UUID,
  p_adjustment_id UUID,
  p_snapshot_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_locked UUID;
  v_own_created_at TIMESTAMPTZ;
  v_snap_exists BOOLEAN := false;
  v_has_newer BOOLEAN := false;
BEGIN
  SELECT d.id
    INTO v_locked
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donation_id
   FOR UPDATE;

  IF v_locked IS NULL OR EXISTS (
    SELECT 1 FROM public.posted_gifts g
    JOIN private.posted_gift_revision_state state ON state.tenant_id=g.tenant_id AND state.posted_gift_id=g.id
    WHERE g.tenant_id=p_tenant_id AND g.donation_id=p_donation_id AND (
      state.revision>0 OR (state.current_facts_id IS NOT NULL AND
        NOT private.posted_receipt_claim_current(g.tenant_id,state.current_facts_id)))
  ) THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.contribution_receipt_snapshots AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.donation_id = p_donation_id
       AND s.id = p_snapshot_id
       AND s.kind = 'email'
       AND (p_adjustment_id IS NULL OR s.adjustment_id = p_adjustment_id)
  ) INTO v_snap_exists;

  IF NOT v_snap_exists THEN
    RETURN false;
  END IF;

  IF p_adjustment_id IS NULL THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.contribution_adjustments AS a
       WHERE a.tenant_id = p_tenant_id
         AND a.donation_id = p_donation_id
         AND a.status = 'applied'
    ) INTO v_has_newer;
    RETURN NOT v_has_newer;
  END IF;

  SELECT a.created_at
    INTO v_own_created_at
    FROM public.contribution_adjustments AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.donation_id = p_donation_id
     AND a.id = p_adjustment_id
     AND a.status = 'applied';

  IF v_own_created_at IS NULL THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.contribution_adjustments AS other
     WHERE other.tenant_id = p_tenant_id
       AND other.donation_id = p_donation_id
       AND other.status = 'applied'
       AND other.id <> p_adjustment_id
       AND (
         other.created_at > v_own_created_at
         OR (other.created_at = v_own_created_at AND other.id > p_adjustment_id)
       )
  ) INTO v_has_newer;

  RETURN NOT v_has_newer;
END;
$fn$;

CREATE FUNCTION private.append_posted_gift_successor(
  p_gift uuid, p_revision integer, p_command uuid, p_action text,
  p_proposal jsonb, p_reason text, p_confirmed boolean
) RETURNS uuid
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  ctx tenant_guard.command_context;
  gift public.posted_gifts%ROWTYPE;
  state private.posted_gift_revision_state%ROWTYPE;
  prior public.gift_receipt_facts%ROWTYPE;
  replay public.posted_gift_successors%ROWTYPE;
  line private.posted_gift_current_lines%ROWTYPE;
  target public.funds%ROWTYPE;
  successor uuid;
  digest bytea;
  reason text;
  designated bigint;
  delta bigint := 0;
  label text;
  anonymous boolean;
  next_lines jsonb;
  next_total bigint;
BEGIN
  IF authz.request_tenant_id() IS NULL OR authz.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Select a staff assignment.' USING ERRCODE='42501';
  END IF;
  ctx := tenant_guard.begin_human_command(authz.request_tenant_id(),'contributions.apply_corrections');
  PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.apply_corrections');
  reason := private.confirm_contribution_change(p_reason,p_confirmed);
  SELECT g.* INTO gift FROM public.posted_gifts g WHERE g.tenant_id=ctx.tenant_id AND g.id=p_gift;
  IF NOT FOUND THEN RAISE EXCEPTION 'Posted gift not found.' USING ERRCODE='P0002'; END IF;
  IF p_command IS NULL OR p_revision IS NULL OR p_revision < 0 OR jsonb_typeof(p_proposal) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid correction request.' USING ERRCODE='22023';
  END IF;
  IF gift.donation_id IS NOT NULL THEN
    PERFORM 1 FROM public.donations d WHERE d.tenant_id=ctx.tenant_id AND d.id=gift.donation_id FOR NO KEY UPDATE;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_gift::text,2681));
  IF p_action='designation_correction' AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string' THEN
    label := pg_catalog.btrim(p_proposal->>'designation', E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF');
    p_proposal := pg_catalog.jsonb_set(p_proposal,'{designation}',pg_catalog.to_jsonb(label));
  END IF;
  digest := sha256(convert_to(jsonb_build_array(p_revision,p_action,p_proposal,reason,ctx.actor_id,ctx.assignment_id)::text,'UTF8'));
  SELECT s.* INTO replay FROM public.posted_gift_successors s
   WHERE s.tenant_id=ctx.tenant_id AND s.posted_gift_id=p_gift AND s.command_id=p_command;
  IF FOUND THEN
    IF replay.command_digest<>digest THEN
      RAISE EXCEPTION 'Command already used for a different correction.' USING ERRCODE='23505';
    END IF;
    RETURN replay.id;
  END IF;
  SELECT s.* INTO STRICT state FROM private.posted_gift_revision_state s WHERE s.tenant_id=ctx.tenant_id AND s.posted_gift_id=p_gift;
  IF p_revision<>state.revision THEN RAISE EXCEPTION 'Gift revision changed.' USING ERRCODE='40001'; END IF;
  IF state.is_void THEN RAISE EXCEPTION 'Gift already voided.' USING ERRCODE='55000'; END IF;
  SELECT f.* INTO prior FROM public.gift_receipt_facts f WHERE f.tenant_id=ctx.tenant_id AND f.posted_gift_id=p_gift
   ORDER BY f.facts_version DESC LIMIT 1;
  IF gift.receipt_eligibility='eligible' AND prior.id IS NULL THEN
    RAISE EXCEPTION 'Initial receipt facts missing.' USING ERRCODE='55000';
  END IF;
  SELECT sum(v.effective_amount_cents) INTO STRICT designated FROM private.posted_gift_current_lines v
   WHERE v.tenant_id=ctx.tenant_id AND v.posted_gift_id=p_gift;
  IF designated IS NULL THEN RAISE EXCEPTION 'Missing allocation.' USING ERRCODE='55000'; END IF;

  IF p_action IN ('fund_correction','designation_correction') THEN
    BEGIN
      SELECT v.* INTO STRICT line FROM private.posted_gift_current_lines v
       WHERE v.tenant_id=ctx.tenant_id AND v.posted_gift_id=p_gift
         AND (NOT p_proposal ? 'lineId' OR v.posted_gift_line_id=(p_proposal->>'lineId')::uuid);
    EXCEPTION WHEN no_data_found OR too_many_rows OR invalid_text_representation THEN
      RAISE EXCEPTION 'Select one allocation of this gift.' USING ERRCODE='22023';
    END;
  END IF;
  CASE p_action
    WHEN 'amount_correction' THEN
      IF (p_proposal - 'amountCents'='{}'::jsonb AND jsonb_typeof(p_proposal->'amountCents')='number'
          AND (p_proposal->>'amountCents') ~ '^[1-9][0-9]{0,14}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid corrected amount.' USING ERRCODE='22023';
      END IF;
      next_total := (p_proposal->>'amountCents')::bigint;
      IF next_total<=gift.fee_cover_amount_cents OR designated=0 THEN
        RAISE EXCEPTION 'A correction needs positive designated money.' USING ERRCODE='22023';
      END IF;
      delta := next_total-gift.fee_cover_amount_cents-designated;
    WHEN 'fund_correction' THEN
      IF (p_proposal - ARRAY['fundId','lineId']='{}'::jsonb AND jsonb_typeof(p_proposal->'fundId')='string') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid fund transfer.' USING ERRCODE='22023';
      END IF;
      SELECT f.* INTO target FROM public.funds f WHERE f.tenant_id=ctx.tenant_id AND f.id=(p_proposal->>'fundId')::uuid
       AND f.legal_entity_id=gift.legal_entity_id AND f.currency=gift.currency AND f.is_active AND NOT f.is_reserved_fee_cover FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Fund not available.' USING ERRCODE='P0002'; END IF;
      IF line.effective_amount_cents=0 OR target.id IS NOT DISTINCT FROM line.fund_id THEN
        RAISE EXCEPTION 'Choose a different fund for a positive allocation.' USING ERRCODE='22023';
      END IF;
    WHEN 'designation_correction' THEN
      IF (p_proposal - ARRAY['designation','lineId']='{}'::jsonb AND jsonb_typeof(p_proposal->'designation')='string'
          AND length(label) BETWEEN 1 AND 200) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid designation.' USING ERRCODE='22023';
      END IF;
    WHEN 'anonymity_correction' THEN
      IF (p_proposal - 'anonymous'='{}'::jsonb AND jsonb_typeof(p_proposal->'anonymous')='boolean') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid anonymity choice.' USING ERRCODE='22023';
      END IF;
      anonymous := (p_proposal->>'anonymous')::boolean;
    WHEN 'imported_void' THEN
      IF gift.posting_kind<>'import' OR p_proposal<>'{}'::jsonb THEN
        RAISE EXCEPTION 'An imported gift is required.' USING ERRCODE='22023';
      END IF;
      delta := -designated;
    ELSE RAISE EXCEPTION 'Unknown correction.' USING ERRCODE='22023';
  END CASE;

  INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,command_digest,
    action,posted_gift_line_id,previous_fund_id,fund_id,designation,is_anonymous,reason,actor_user_id,actor_assignment_id)
  VALUES (ctx.tenant_id,p_gift,state.revision+1,state.successor_id,p_command,digest,p_action,line.posted_gift_line_id,
    CASE WHEN target.id IS NOT NULL THEN line.fund_id END,target.id,label,anonymous,reason,ctx.actor_id,ctx.assignment_id)
  RETURNING id INTO successor;
  IF target.id IS NOT NULL THEN
    INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,
      amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
    VALUES (ctx.tenant_id,p_gift,line.posted_gift_line_id,gift.legal_entity_id,gift.currency,'correction_delta',
      -line.effective_amount_cents,successor::text||':from',ctx.actor_id,ctx.assignment_id,reason),
      (ctx.tenant_id,p_gift,line.posted_gift_line_id,gift.legal_entity_id,gift.currency,'correction_delta',
       line.effective_amount_cents,successor::text||':to',ctx.actor_id,ctx.assignment_id,reason);
  ELSIF delta<>0 THEN
    INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,
      amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
    VALUES (ctx.tenant_id,p_gift,gift.legal_entity_id,gift.currency,'correction_delta',
      delta,successor::text,ctx.actor_id,ctx.assignment_id,reason);
  END IF;

  IF prior.id IS NOT NULL THEN
    SELECT jsonb_agg(
      (CASE WHEN v.posted_gift_line_id=line.posted_gift_line_id AND target.id IS NOT NULL THEN
        (snapshot - 'restriction_class') || jsonb_build_object('fund_id',target.id,'missionary_id',v.missionary_id,
          'label',CASE WHEN v.missionary_id IS NULL THEN target.name ELSE private.worker_public_name_for(ctx.tenant_id,v.missionary_id) END)
          || CASE WHEN target.fund_kind='organization' THEN jsonb_build_object('restriction_class',target.restriction_class) ELSE '{}'::jsonb END
       WHEN v.posted_gift_line_id=line.posted_gift_line_id AND label IS NOT NULL THEN
         snapshot || jsonb_build_object('label',v.designation)
       ELSE snapshot END) || jsonb_build_object('amount_cents',CASE WHEN p_action='imported_void' THEN 0
         ELSE coalesce(v.effective_amount_cents,(snapshot->>'amount_cents')::bigint) END)
       ORDER BY n)
      INTO next_lines FROM jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY item(snapshot,n)
      LEFT JOIN private.posted_gift_current_lines v ON v.tenant_id=ctx.tenant_id AND v.posted_gift_id=p_gift
       AND v.line_number=(snapshot->>'line_number')::integer;
    SELECT sum((item->>'amount_cents')::bigint) INTO next_total FROM jsonb_array_elements(next_lines) item;
    INSERT INTO public.gift_receipt_facts(tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version,
      fact_reason,donor_legal_name,donor_address,issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,
      total_amount_cents,tax_deductible_amount_cents,lines_snapshot)
    VALUES (ctx.tenant_id,p_gift,gift.legal_entity_id,prior.donor_id,prior.receipt_number,prior.facts_version+1,
      CASE WHEN p_action='imported_void' THEN 'void' ELSE 'correction' END,prior.donor_legal_name,prior.donor_address,
      prior.issuer_legal_name,prior.issuer_country_code,prior.issuer_tax_id,prior.currency,prior.gift_date,
      next_total,greatest(0::bigint,next_total-(prior.total_amount_cents-prior.tax_deductible_amount_cents)),next_lines);
  END IF;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES(ctx.tenant_id,ctx.actor_id,'posted_gift_corrected','posted_gift',p_gift::text,
    jsonb_build_object('successor_id',successor,'action',p_action,'revision',state.revision+1));
  RETURN successor;
END $$;
REVOKE ALL ON FUNCTION private.append_posted_gift_successor(uuid,integer,uuid,text,jsonb,text,boolean)
 FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

INSERT INTO public.field_policies(record_type,field_key,surface,visible,editable,exportable,sensitivity_category)
SELECT 'posted_gift_successors',key,surface,show AND surface='mission_control',false,false,category::public.field_sensitivity_category
FROM (VALUES
    ('id','internal',true),
    ('tenant_id','internal',true),
    ('posted_gift_id','internal',true),
    ('revision','internal',true),
    ('previous_id','internal',true),
    ('command_id','security',false),
    ('command_digest','security',false),
    ('action','financial',true),
    ('posted_gift_line_id','internal',true),
    ('previous_fund_id','internal',true),
    ('fund_id','internal',true),
    ('designation','financial',true),
    ('is_anonymous','financial',true),
    ('reason','care',true),
    ('actor_user_id','internal',true),
    ('actor_assignment_id','internal',true),
    ('created_at','internal',true)) fields(key,category,show)
CROSS JOIN unnest(ARRAY['mission_control','donor','missionary','public','export']::text[]) surface;

COMMIT;
SELECT pg_catalog.pg_notify('pgrst','reload schema');
