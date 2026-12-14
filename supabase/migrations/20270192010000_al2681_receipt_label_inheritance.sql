-- EXPAND-EXCEPTION: The revokes restate existing exclusions. PUBLIC, anon, authenticated and service_role lack EXECUTE on private.book_gift_effect and the same transaction restates its tenant_guard grant; PUBLIC, anon, authenticated, service_role and tenant_guard lack EXECUTE on private.process_receipt_reissues. Signatures, owners and grants stay unchanged for the running release. issue=AL-2681
-- AL-2681 / AL-2671: label inheritance in the receipt reissue worker, and stop
-- the old corrections writes.
--
-- private.process_receipt_reissues: when a label row gets its safe successor,
-- it takes over an unsatisfied first or money reason from the current target
-- of its predecessor (the unique row whose successor_facts_id is the label
-- row's previous_facts_id), and that target becomes superseded. Unsatisfied
-- means never opened: no linked primary delivery and a disposition of NULL,
-- held, automatic, uncertain, staff or review. The label row keeps its
-- predecessor and its own disposition, so it stays on today's label mail path
-- (defined by the predecessor). Order: gift advisory lock, then the label row
-- and the predecessor's target with SKIP LOCKED, then the head re-read. When
-- the target is held by another session the label row is left as it is, with
-- no new facts, for the next pass; its reason is never lost and nothing waits.
--
-- private.book_gift_effect: the insert into private.refund_receipt_corrections
-- is gone; the table, its RLS, grants and keys stay as they are, inert. The
-- same log rows (same predicate) are still locked FOR NO KEY UPDATE NOWAIT, so
-- a money write still fails with 55P03 while an opener holds those logs and the
-- cancel that follows still sees every row. The money logic and the cancel
-- with SKIP LOCKED are unchanged.
--
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- CREATE OR REPLACE FUNCTION private.process_receipt_reissues(p_limit integer) RETURNS void
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
-- DECLARE
--   candidate record;
--   fact public.gift_receipt_facts%ROWTYPE;
--   task private.receipt_reissues%ROWTYPE;
--   next_id uuid;
-- BEGIN
--   PERFORM private.scan_receipt_reissue_rollout();
--   FOR candidate IN
--     SELECT q.id, q.posted_gift_id
--       FROM private.receipt_reissues q
--      WHERE q.completed_at IS NULL
--        AND q.previous_facts_id IS NOT NULL
--      ORDER BY q.posted_gift_id, q.previous_facts_id, q.id
--      LIMIT p_limit
--   LOOP
--     PERFORM pg_catalog.pg_advisory_xact_lock(
--       pg_catalog.hashtextextended(candidate.posted_gift_id::text, 2681)
--     );
--     SELECT q.*
--       INTO task
--       FROM private.receipt_reissues q
--      WHERE q.id = candidate.id
--        AND q.completed_at IS NULL
--        AND q.previous_facts_id IS NOT NULL
--        FOR UPDATE SKIP LOCKED;
--     IF NOT FOUND THEN
--       CONTINUE;
--     END IF;
--     SELECT f.*
--       INTO STRICT fact
--       FROM public.gift_receipt_facts f
--      WHERE (f.tenant_id, f.posted_gift_id) = (task.tenant_id, task.posted_gift_id)
--      ORDER BY f.facts_version DESC
--      LIMIT 1;
--     IF fact.id <> task.previous_facts_id THEN
--       IF private.receipt_facts_need_reissue(fact) THEN
--         INSERT INTO private.receipt_reissues(tenant_id, posted_gift_id, previous_facts_id)
--           VALUES (fact.tenant_id, fact.posted_gift_id, fact.id)
--           ON CONFLICT DO NOTHING;
--       END IF;
--       UPDATE private.receipt_reissues
--          SET completed_at = pg_catalog.clock_timestamp()
--        WHERE id = task.id;
--       CONTINUE;
--     END IF;
--     INSERT INTO public.gift_receipt_facts(
--       tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number,
--       facts_version, fact_reason, donor_legal_name, donor_address,
--       issuer_legal_name, issuer_country_code, issuer_tax_id, currency,
--       gift_date, total_amount_cents, tax_deductible_amount_cents,
--       issued_at, lines_snapshot
--     )
--     VALUES (
--       fact.tenant_id, fact.posted_gift_id, fact.legal_entity_id, fact.donor_id, fact.receipt_number,
--       fact.facts_version + 1, 'worker_restricted', fact.donor_legal_name, fact.donor_address,
--       fact.issuer_legal_name, fact.issuer_country_code, fact.issuer_tax_id, fact.currency,
--       fact.gift_date, fact.total_amount_cents, fact.tax_deductible_amount_cents,
--       fact.issued_at, private.publication_safe_receipt_lines(fact.tenant_id, fact.lines_snapshot)
--     )
--     RETURNING id INTO next_id;
--     UPDATE private.receipt_reissues
--        SET successor_facts_id = next_id,
--            completed_at = pg_catalog.clock_timestamp()
--      WHERE id = task.id;
--   END LOOP;
-- END $$;
-- CREATE OR REPLACE FUNCTION private.book_gift_effect(
--   p_tenant uuid,
--   p_gift uuid,
--   p_donation uuid,
--   p_source text,
--   p_amount bigint,
--   p_named jsonb,
--   p_effect text,
--   p_reinstate boolean
-- )
-- RETURNS void
-- LANGUAGE plpgsql
-- VOLATILE
-- PARALLEL UNSAFE
-- SECURITY INVOKER
-- SET search_path TO ''
-- AS $function$
-- DECLARE
--   g public.posted_gifts%ROWTYPE;
--   prior public.gift_receipt_facts%ROWTYPE;
--   next_lines jsonb;
--   next_sum bigint;
--   next_fact uuid := pg_catalog.gen_random_uuid();
--   changes jsonb;
-- BEGIN
--   changes := private.book_gift_effect_entries(
--     p_tenant, p_gift, p_donation, p_source, p_amount, p_named, p_effect, p_reinstate
--   );
--   SELECT pg.* INTO STRICT g
--     FROM public.posted_gifts pg
--    WHERE pg.id = p_gift
--      AND pg.tenant_id = p_tenant
--      AND pg.donation_id = p_donation;
--   IF g.receipt_eligibility <> 'eligible' THEN RETURN; END IF;
--   SELECT f.* INTO prior
--     FROM public.gift_receipt_facts f
--    WHERE f.tenant_id = p_tenant
--      AND f.posted_gift_id = p_gift
--    ORDER BY f.facts_version DESC
--    LIMIT 1;
--   IF prior.id IS NULL THEN
--     RAISE EXCEPTION 'Missing initial receipt' USING ERRCODE = '55000';
--   END IF;
--   SELECT pg_catalog.jsonb_agg(s.item || pg_catalog.jsonb_build_object('amount_cents', s.cents) ORDER BY s.n),
--          sum(s.cents)
--     INTO next_lines, next_sum
--     FROM (
--       SELECT x.item,
--              x.n,
--              (x.item->>'amount_cents')::bigint + COALESCE((changes->>l.id::text)::bigint, 0) AS cents
--         FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY x(item, n)
--         JOIN public.posted_gift_lines l
--           ON l.tenant_id = p_tenant
--          AND l.posted_gift_id = p_gift
--          AND l.line_number = (x.item->>'line_number')::integer
--     ) s;
--   IF next_sum IS DISTINCT FROM prior.total_amount_cents + (CASE WHEN p_reinstate THEN p_amount ELSE -p_amount END) THEN
--     RAISE EXCEPTION 'Unbalanced successor receipt' USING ERRCODE = '23514';
--   END IF;
--   IF p_reinstate AND prior.fact_reason = 'void' THEN
--     IF p_effect = 'refund' THEN
--       UPDATE private.gift_refunds f
--          SET reinstates_void_id = prior.id,
--              reinstatement_fact_id = next_fact
--         FROM public.donations d
--        WHERE d.tenant_id = p_tenant
--          AND d.id = p_donation
--          AND f.tenant_id = d.tenant_id
--          AND f.donation_id = d.id
--          AND f.account = d.provider_account_ref
--          AND f.livemode = d.livemode
--          AND f.refund_id = p_source;
--     ELSE
--       UPDATE public.gift_disputes c
--          SET reinstates_void_id = prior.id,
--              reinstatement_fact_id = next_fact
--        WHERE c.tenant_id = p_tenant
--          AND c.donation_id = p_donation
--          AND c.dispute_id = p_source
--          AND c.status = 'won'
--          AND c.loss_posted;
--     END IF;
--   END IF;
--   PERFORM private.append_posted_gift_successor(
--     prior,
--     next_fact,
--     CASE WHEN next_sum = 0 THEN 'void' ELSE p_effect END,
--     next_sum,
--     GREATEST(
--       0,
--       next_sum - (
--         SELECT initial.total_amount_cents - initial.tax_deductible_amount_cents
--           FROM public.gift_receipt_facts initial
--          WHERE initial.tenant_id = p_tenant
--            AND initial.posted_gift_id = p_gift
--            AND initial.facts_version = 1
--       )
--     ),
--     next_lines
--   );
--   INSERT INTO private.refund_receipt_corrections(tenant_id, delivery_id, facts_id)
--   SELECT l.tenant_id, l.id, next_fact
--     FROM public.email_send_logs l
--    WHERE l.tenant_id = p_tenant
--      AND l.staged_gift_id = g.staged_gift_id
--      AND l.purpose IN ('receipt', 'updated_receipt')
--      AND l.status IN ('sent', 'submitting', 'unknown')
--    ORDER BY l.id FOR NO KEY UPDATE OF l NOWAIT;
--   -- A late acceptance can settle an unknown record as sent. A lost response can
--   -- no longer claim the superseded bytes for another send.
--   UPDATE public.email_send_logs l
--      SET status = CASE WHEN l.status = 'pending' THEN 'not_sent' ELSE 'unknown' END,
--          error_code = 'receipt_superseded'
--    WHERE l.tenant_id = p_tenant
--      AND l.id IN (
--        SELECT candidate.id
--          FROM public.email_send_logs candidate
--         WHERE candidate.tenant_id = p_tenant
--           AND candidate.staged_gift_id = g.staged_gift_id
--           AND candidate.purpose IN ('receipt', 'updated_receipt')
--           AND candidate.status IN ('pending', 'submitting')
--         ORDER BY candidate.id FOR NO KEY UPDATE SKIP LOCKED
--      );
-- END $function$;
-- -- Inherited reasons go back to label so the expand's own Down can run; the
-- -- superseded targets go with the producers' Down.
-- UPDATE private.receipt_reissues
--    SET mail_reason = 'label'
--  WHERE previous_facts_id IS NOT NULL
--    AND mail_reason <> 'label';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.process_receipt_reissues(p_limit integer) RETURNS void
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  candidate record;
  fact public.gift_receipt_facts%ROWTYPE;
  task private.receipt_reissues%ROWTYPE;
  owed private.receipt_reissues%ROWTYPE;
  next_id uuid;
BEGIN
  PERFORM private.scan_receipt_reissue_rollout();
  FOR candidate IN
    SELECT q.id, q.posted_gift_id
      FROM private.receipt_reissues q
     WHERE q.completed_at IS NULL
       AND q.previous_facts_id IS NOT NULL
     ORDER BY q.posted_gift_id, q.previous_facts_id, q.id
     LIMIT p_limit
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(candidate.posted_gift_id::text, 2681)
    );
    SELECT q.*
      INTO task
      FROM private.receipt_reissues q
     WHERE q.id = candidate.id
       AND q.completed_at IS NULL
       AND q.previous_facts_id IS NOT NULL
       FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    SELECT o.*
      INTO owed
      FROM private.receipt_reissues o
     WHERE o.successor_facts_id = task.previous_facts_id
       FOR UPDATE SKIP LOCKED;
    IF NOT FOUND AND EXISTS (
      SELECT 1
        FROM private.receipt_reissues o
       WHERE o.successor_facts_id = task.previous_facts_id
    ) THEN
      CONTINUE;
    END IF;
    SELECT f.*
      INTO STRICT fact
      FROM public.gift_receipt_facts f
     WHERE (f.tenant_id, f.posted_gift_id) = (task.tenant_id, task.posted_gift_id)
     ORDER BY f.facts_version DESC
     LIMIT 1;
    IF fact.id <> task.previous_facts_id THEN
      IF private.receipt_facts_need_reissue(fact) THEN
        INSERT INTO private.receipt_reissues(tenant_id, posted_gift_id, previous_facts_id)
          VALUES (fact.tenant_id, fact.posted_gift_id, fact.id)
          ON CONFLICT DO NOTHING;
      END IF;
      UPDATE private.receipt_reissues
         SET completed_at = pg_catalog.clock_timestamp()
       WHERE id = task.id;
      CONTINUE;
    END IF;
    INSERT INTO public.gift_receipt_facts(
      tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number,
      facts_version, fact_reason, donor_legal_name, donor_address,
      issuer_legal_name, issuer_country_code, issuer_tax_id, currency,
      gift_date, total_amount_cents, tax_deductible_amount_cents,
      issued_at, lines_snapshot
    )
    VALUES (
      fact.tenant_id, fact.posted_gift_id, fact.legal_entity_id, fact.donor_id, fact.receipt_number,
      fact.facts_version + 1, 'worker_restricted', fact.donor_legal_name, fact.donor_address,
      fact.issuer_legal_name, fact.issuer_country_code, fact.issuer_tax_id, fact.currency,
      fact.gift_date, fact.total_amount_cents, fact.tax_deductible_amount_cents,
      fact.issued_at, private.publication_safe_receipt_lines(fact.tenant_id, fact.lines_snapshot)
    )
    RETURNING id INTO next_id;
    IF owed.id IS NOT NULL
       AND owed.mail_reason IN ('first', 'money')
       AND owed.primary_delivery_id IS NULL
       AND (owed.mail_disposition IS NULL
            OR owed.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review')) THEN
      UPDATE private.receipt_reissues
         SET successor_facts_id = next_id,
             completed_at = pg_catalog.clock_timestamp(),
             mail_reason = owed.mail_reason
       WHERE id = task.id;
      UPDATE private.receipt_reissues
         SET mail_disposition = 'superseded'
       WHERE id = owed.id;
    ELSE
      UPDATE private.receipt_reissues
         SET successor_facts_id = next_id,
             completed_at = pg_catalog.clock_timestamp()
       WHERE id = task.id;
    END IF;
  END LOOP;
END $$;

ALTER FUNCTION private.process_receipt_reissues(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.process_receipt_reissues(integer) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION private.book_gift_effect(
  p_tenant uuid,
  p_gift uuid,
  p_donation uuid,
  p_source text,
  p_amount bigint,
  p_named jsonb,
  p_effect text,
  p_reinstate boolean
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
  g public.posted_gifts%ROWTYPE;
  prior public.gift_receipt_facts%ROWTYPE;
  next_lines jsonb;
  next_sum bigint;
  next_fact uuid := pg_catalog.gen_random_uuid();
  changes jsonb;
BEGIN
  changes := private.book_gift_effect_entries(
    p_tenant, p_gift, p_donation, p_source, p_amount, p_named, p_effect, p_reinstate
  );
  SELECT pg.* INTO STRICT g
    FROM public.posted_gifts pg
   WHERE pg.id = p_gift
     AND pg.tenant_id = p_tenant
     AND pg.donation_id = p_donation;
  IF g.receipt_eligibility <> 'eligible' THEN RETURN; END IF;
  SELECT f.* INTO prior
    FROM public.gift_receipt_facts f
   WHERE f.tenant_id = p_tenant
     AND f.posted_gift_id = p_gift
   ORDER BY f.facts_version DESC
   LIMIT 1;
  IF prior.id IS NULL THEN
    RAISE EXCEPTION 'Missing initial receipt' USING ERRCODE = '55000';
  END IF;
  SELECT pg_catalog.jsonb_agg(s.item || pg_catalog.jsonb_build_object('amount_cents', s.cents) ORDER BY s.n),
         sum(s.cents)
    INTO next_lines, next_sum
    FROM (
      SELECT x.item,
             x.n,
             (x.item->>'amount_cents')::bigint + COALESCE((changes->>l.id::text)::bigint, 0) AS cents
        FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY x(item, n)
        JOIN public.posted_gift_lines l
          ON l.tenant_id = p_tenant
         AND l.posted_gift_id = p_gift
         AND l.line_number = (x.item->>'line_number')::integer
    ) s;
  IF next_sum IS DISTINCT FROM prior.total_amount_cents + (CASE WHEN p_reinstate THEN p_amount ELSE -p_amount END) THEN
    RAISE EXCEPTION 'Unbalanced successor receipt' USING ERRCODE = '23514';
  END IF;
  IF p_reinstate AND prior.fact_reason = 'void' THEN
    IF p_effect = 'refund' THEN
      UPDATE private.gift_refunds f
         SET reinstates_void_id = prior.id,
             reinstatement_fact_id = next_fact
        FROM public.donations d
       WHERE d.tenant_id = p_tenant
         AND d.id = p_donation
         AND f.tenant_id = d.tenant_id
         AND f.donation_id = d.id
         AND f.account = d.provider_account_ref
         AND f.livemode = d.livemode
         AND f.refund_id = p_source;
    ELSE
      UPDATE public.gift_disputes c
         SET reinstates_void_id = prior.id,
             reinstatement_fact_id = next_fact
       WHERE c.tenant_id = p_tenant
         AND c.donation_id = p_donation
         AND c.dispute_id = p_source
         AND c.status = 'won'
         AND c.loss_posted;
    END IF;
  END IF;
  PERFORM private.append_posted_gift_successor(
    prior,
    next_fact,
    CASE WHEN next_sum = 0 THEN 'void' ELSE p_effect END,
    next_sum,
    GREATEST(
      0,
      next_sum - (
        SELECT initial.total_amount_cents - initial.tax_deductible_amount_cents
          FROM public.gift_receipt_facts initial
         WHERE initial.tenant_id = p_tenant
           AND initial.posted_gift_id = p_gift
           AND initial.facts_version = 1
      )
    ),
    next_lines
  );
  PERFORM 1
    FROM public.email_send_logs l
   WHERE l.tenant_id = p_tenant
     AND l.staged_gift_id = g.staged_gift_id
     AND l.purpose IN ('receipt', 'updated_receipt')
     AND l.status IN ('sent', 'submitting', 'unknown')
   ORDER BY l.id FOR NO KEY UPDATE OF l NOWAIT;
  -- A late acceptance can settle an unknown record as sent. A lost response can
  -- no longer claim the superseded bytes for another send.
  UPDATE public.email_send_logs l
     SET status = CASE WHEN l.status = 'pending' THEN 'not_sent' ELSE 'unknown' END,
         error_code = 'receipt_superseded'
   WHERE l.tenant_id = p_tenant
     AND l.id IN (
       SELECT candidate.id
         FROM public.email_send_logs candidate
        WHERE candidate.tenant_id = p_tenant
          AND candidate.staged_gift_id = g.staged_gift_id
          AND candidate.purpose IN ('receipt', 'updated_receipt')
          AND candidate.status IN ('pending', 'submitting')
        ORDER BY candidate.id FOR NO KEY UPDATE SKIP LOCKED
     );
END $function$;

ALTER FUNCTION private.book_gift_effect(uuid, uuid, uuid, text, bigint, jsonb, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.book_gift_effect(uuid, uuid, uuid, text, bigint, jsonb, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.book_gift_effect(uuid, uuid, uuid, text, bigint, jsonb, text, boolean)
  TO tenant_guard;

COMMIT;
