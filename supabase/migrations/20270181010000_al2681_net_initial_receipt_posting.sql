-- EXPAND-EXCEPTION: Drops the two duplicate stage AFTER triggers (staged_gifts_finish_disputes and staged_gifts_finish_preposted_refunds) on public.staged_gifts in the same transaction that switches tenant_guard.auto_post_staged_gift and tenant_guard.approve_and_post_staged_gift to invoke private.finalize_preposted_gift_effects directly, preventing double booking of pre-post financial effects while preserving private.post_preposted_dispute_loss(), private.finish_preposted_refunds(), and unchanged function signatures and grants for the running release. The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. issue=AL-2681
-- AL-2681: switch auto_post_staged_gift and approve_and_post_staged_gift to
-- finalize pre-post disputes and refunds before allocating receipt numbers or
-- inserting initial gift_receipt_facts, write one net initial v1 receipt
-- snapshot, refuse zero-net first issuance, and retire both duplicate stage
-- AFTER triggers atomically without rewriting historical rows.
--
-- Locks:
--   Metadata locks only on the two replaced tenant_guard functions and two
--   dropped triggers on public.staged_gifts; zero historical row rewrites.
--   lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery probe:
--   SELECT pg_catalog.pg_get_functiondef('tenant_guard.auto_post_staged_gift(uuid,uuid)'::regprocedure) LIKE '%finalize_preposted_gift_effects%'
--      AND pg_catalog.pg_get_functiondef('tenant_guard.approve_and_post_staged_gift(uuid,uuid,timestamptz,uuid,text)'::regprocedure) LIKE '%finalize_preposted_gift_effects%'
--      AND NOT EXISTS (
--        SELECT 1
--          FROM pg_catalog.pg_trigger
--         WHERE tgrelid = 'public.staged_gifts'::regclass
--           AND NOT tgisinternal
--           AND tgname IN ('staged_gifts_finish_disputes', 'staged_gifts_finish_preposted_refunds')
--      ) AS committed;
--
-- Down begins
-- SET LOCAL lock_timeout = '5s';
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;
--
-- CREATE OR REPLACE FUNCTION tenant_guard.auto_post_staged_gift(p_tenant_id uuid, p_staged_gift_id uuid)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  VOLATILE
--  PARALLEL UNSAFE
--  SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_tenant_status TEXT;
--   v_policy RECORD;
--   v_donation_id UUID;
--   v_donation RECORD;
--   v_gift RECORD;
--   v_entity RECORD;
--   v_donor RECORD;
--   v_donor_name TEXT;
--   v_workers UUID[];
--   v_restricted UUID[];
--   v_large TEXT;
--   v_holds JSONB;
--   v_recorded JSONB;
--   v_line_total BIGINT;
--   v_fee_total BIGINT;
--   v_lines_snapshot JSONB;
--   v_eligibility TEXT;
--   v_ineligibility TEXT;
--   v_gift_date DATE;
--   v_now TIMESTAMPTZ;
--   v_posted_gift_id UUID;
--   v_receipt_fact_id UUID;
--   v_receipt_number BIGINT;
--   v_seen INTEGER;
--   v_failed_sqlstate TEXT;
--   v_failed_runs INTEGER;
--   v_count_only BOOLEAN;
--   v_lock_timeout TEXT;
--   v_deadline TIMESTAMPTZ;
--   v_answer JSONB;
-- BEGIN
--   PERFORM tenant_guard.enter(p_tenant_id);
--
--   IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
--     RAISE EXCEPTION 'read_committed_required'
--       USING ERRCODE = '25001',
--             DETAIL = 'Automatic posting runs only at READ COMMITTED.';
--   END IF;
--
--   SELECT g.donation_id
--     INTO v_donation_id
--     FROM public.staged_gifts AS g
--    WHERE g.tenant_id = p_tenant_id
--      AND g.id = p_staged_gift_id;
--
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'not_found'
--       USING ERRCODE = '42501';
--   END IF;
--
--   v_seen := private.auto_post_failed_runs(p_tenant_id, p_staged_gift_id);
--
--   BEGIN
--     v_tenant_status := private.share_lock_tenant(p_tenant_id);
--
--     IF (v_tenant_status = 'active') IS NOT TRUE THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'refused',
--         'refusal', 'organization_inactive',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--     END IF;
--
--     SELECT cp.auto_posting_enabled,
--            cp.auto_posting_version,
--            cp.large_gift_threshold_cents
--       INTO v_policy
--       FROM public.contribution_approval_policies AS cp
--      WHERE cp.tenant_id = p_tenant_id
--        FOR SHARE;
--
--     IF NOT FOUND OR v_policy.auto_posting_enabled IS NOT TRUE THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'auto_posting_off',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--     END IF;
--
--     SELECT d.id,
--            d.status,
--            d.legal_entity_id,
--            d.payment_account_binding_id,
--            d.provider_account_ref,
--            d.livemode,
--            d.stripe_payment_intent_id,
--            d.is_anonymous,
--            d.gift_date,
--            d.created_at,
--            d.refund_amount,
--            d.site_id,
--            d.entry_surface,
--            d.source_code_id
--       INTO v_donation
--       FROM public.donations AS d
--      WHERE d.tenant_id = p_tenant_id
--        AND d.id = v_donation_id
--        FOR NO KEY UPDATE;
--
--     IF NOT FOUND THEN
--       RAISE EXCEPTION 'not_found'
--         USING ERRCODE = '42501';
--     END IF;
--
--     SELECT g.id,
--            g.donor_id,
--            g.legal_entity_id,
--            g.amount,
--            g.currency,
--            g.status
--       INTO v_gift
--       FROM public.staged_gifts AS g
--      WHERE g.tenant_id = p_tenant_id
--        AND g.id = p_staged_gift_id
--        FOR UPDATE;
--
--     IF NOT FOUND THEN
--       RAISE EXCEPTION 'not_found'
--         USING ERRCODE = '42501';
--     END IF;
--
--     IF v_gift.status = 'posted'
--        OR EXISTS (
--          SELECT 1
--            FROM public.posted_gifts AS pg
--           WHERE pg.tenant_id = p_tenant_id
--             AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
--        ) THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'already_posted',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--     END IF;
--
--     IF v_gift.status IN ('refunded', 'voided', 'failed')
--        OR v_donation.status = 'refunded'
--        OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT private.preposted_refund_matches(p_tenant_id,v_donation_id)) THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'refused',
--         'refusal', 'staged_gift_refunded_or_closed',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--     END IF;
--
--     IF v_donation.status IS DISTINCT FROM 'completed' THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'waiting',
--         'waiting_on', 'payment_not_final',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--     END IF;
--
--     IF v_gift.donor_id IS NULL THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'refused',
--         'refusal', 'staged_gift_donor_required',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--     END IF;
--
--     IF EXISTS (
--       SELECT 1
--         FROM public.staged_gift_holds AS h
--        WHERE h.tenant_id = p_tenant_id
--          AND h.staged_gift_id = p_staged_gift_id
--     ) THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'held',
--         'recorded', '[]'::JSONB,
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--     END IF;
--
--     v_answer := private.auto_post_refund_or_deferred(p_tenant_id, p_staged_gift_id, v_donation_id);
--     IF v_answer IS NOT NULL THEN
--       RETURN v_answer;
--     END IF;
--
--     SELECT pg_catalog.sum(a.amount),
--            COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
--       INTO v_line_total, v_fee_total
--       FROM public.staged_gift_allocations AS a
--      WHERE a.tenant_id = p_tenant_id
--        AND a.staged_gift_id = p_staged_gift_id;
--
--     IF v_line_total IS NULL OR v_line_total <> v_gift.amount THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'refused',
--         'refusal', 'staged_gift_allocations_unbalanced',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--     END IF;
--
--     SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
--       INTO v_workers
--       FROM (
--         SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
--           FROM public.staged_gift_allocations AS a
--          WHERE a.tenant_id = p_tenant_id
--            AND a.staged_gift_id = p_staged_gift_id
--       ) AS w
--      WHERE w.missionary_id IS NOT NULL;
--
--     PERFORM 1
--        FROM public.parties AS p
--       WHERE p.tenant_id = p_tenant_id
--         AND p.id IN (
--           SELECT m.party_id
--             FROM public.missionaries AS m
--            WHERE m.tenant_id = p_tenant_id
--              AND m.id = ANY (v_workers)
--         )
--       ORDER BY p.id
--         FOR SHARE OF p;
--
--     SELECT COALESCE(pg_catalog.array_agg(w.missionary_id ORDER BY w.missionary_id), ARRAY[]::UUID[])
--       INTO v_restricted
--       FROM pg_catalog.unnest(v_workers) AS w(missionary_id)
--       LEFT JOIN public.missionaries AS m
--         ON m.tenant_id = p_tenant_id
--        AND m.id = w.missionary_id
--       LEFT JOIN public.parties AS p
--         ON p.tenant_id = m.tenant_id
--        AND p.id = m.party_id
--      WHERE (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;
--
--     v_holds := '[]'::JSONB;
--     IF pg_catalog.cardinality(v_restricted) > 0 THEN
--       v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
--         'reason', 'restricted_worker',
--         'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
--     END IF;
--
--     v_large := private.money_large_gift_hold(v_gift.amount, v_gift.currency, v_policy.large_gift_threshold_cents);
--     IF v_large IS NOT NULL THEN
--       v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
--         'reason', v_large,
--         'details', pg_catalog.jsonb_build_object(
--           'amount', v_gift.amount,
--           'currency', v_gift.currency,
--           'threshold_cents', v_policy.large_gift_threshold_cents)));
--     END IF;
--
--     SELECT dn.name, dn.address
--       INTO v_donor
--       FROM public.donors AS dn
--      WHERE dn.tenant_id = p_tenant_id
--        AND dn.id = v_gift.donor_id;
--
--     IF NOT FOUND THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'refused',
--         'refusal', 'donor_not_found',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--     END IF;
--
--     v_donor_name := NULLIF(
--       pg_catalog.btrim(
--         COALESCE(v_donor.name, ''),
--         E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
--       ),
--       ''
--     );
--
--     IF COALESCE(v_donation.is_anonymous, false) IS NOT TRUE AND v_donor_name IS NULL THEN
--       v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
--         'reason', 'donor_legal_name_missing',
--         'details', pg_catalog.jsonb_build_object('donor_id', v_gift.donor_id)));
--     END IF;
--
--     v_now := pg_catalog.clock_timestamp();
--
--     IF pg_catalog.jsonb_array_length(v_holds) > 0 THEN
--       INSERT INTO public.staged_gift_holds (
--         tenant_id,
--         staged_gift_id,
--         donation_id,
--         legal_entity_id,
--         reason,
--         details
--       )
--       SELECT p_tenant_id,
--              p_staged_gift_id,
--              v_donation.id,
--              v_gift.legal_entity_id,
--              h.value ->> 'reason',
--              h.value -> 'details'
--         FROM pg_catalog.jsonb_array_elements(v_holds) AS h;
--
--       UPDATE public.staged_gifts AS g
--          SET review_reason = 'held',
--              updated_at = v_now
--        WHERE g.tenant_id = p_tenant_id
--          AND g.id = p_staged_gift_id;
--
--       SELECT pg_catalog.jsonb_agg(h.value -> 'reason')
--         INTO v_recorded
--         FROM pg_catalog.jsonb_array_elements(v_holds) AS h;
--
--       INSERT INTO public.audit_logs (
--         tenant_id,
--         user_id,
--         action,
--         resource_type,
--         resource_id,
--         details
--       )
--       VALUES (
--         p_tenant_id,
--         NULL,
--         'staged_gift_held',
--         'staged_gift',
--         p_staged_gift_id::TEXT,
--         pg_catalog.jsonb_build_object(
--           'held_by_mode', 'auto',
--           'auto_posting_policy_version', v_policy.auto_posting_version,
--           'reasons', v_recorded
--         )
--       );
--
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'held',
--         'recorded', v_recorded,
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--     END IF;
--
--     SELECT le.legal_name, le.country_code, le.tax_id
--       INTO v_entity
--       FROM public.legal_entities AS le
--      WHERE le.tenant_id = p_tenant_id
--        AND le.id = v_gift.legal_entity_id;
--
--     IF NOT FOUND THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'refused',
--         'refusal', 'legal_entity_not_found',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--     END IF;
--
--     IF v_entity.country_code IS DISTINCT FROM 'US' THEN
--       v_eligibility := 'issuer_not_supported';
--       v_ineligibility := 'issuer_not_supported';
--     ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
--       v_eligibility := 'issuer_tax_id_missing';
--       v_ineligibility := 'issuer_tax_id_missing';
--     ELSIF v_donor_name IS NULL THEN
--       v_eligibility := 'donor_legal_name_missing';
--       v_ineligibility := 'donor_legal_name_missing';
--     ELSE
--       v_eligibility := 'eligible';
--       v_ineligibility := NULL;
--     END IF;
--
--     v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);
--
--     INSERT INTO public.posted_gifts (
--       tenant_id,
--       donation_id,
--       staged_gift_id,
--       source_occurrence_key,
--       posting_kind,
--       donor_id,
--       legal_entity_id,
--       payment_account_binding_id,
--       is_anonymous,
--       amount,
--       fee_cover_amount_cents,
--       currency,
--       gift_date,
--       site_id,
--       entry_surface,
--       source_code_id,
--       recorded_outside_asym,
--       import_batch_id,
--       receipt_eligibility,
--       receipt_ineligibility_reason,
--       posted_by_mode,
--       posted_by_user_id,
--       posted_by_assignment_id,
--       auto_posting_policy_version,
--       posted_at
--     )
--     VALUES (
--       p_tenant_id,
--       v_donation.id,
--       p_staged_gift_id,
--       'donation:' || v_donation.id::TEXT,
--       'online_intake',
--       v_gift.donor_id,
--       v_gift.legal_entity_id,
--       v_donation.payment_account_binding_id,
--       COALESCE(v_donation.is_anonymous, false),
--       v_gift.amount,
--       v_fee_total,
--       v_gift.currency,
--       v_gift_date,
--       v_donation.site_id,
--       v_donation.entry_surface,
--       v_donation.source_code_id,
--       false,
--       NULL,
--       v_eligibility,
--       v_ineligibility,
--       'auto',
--       NULL,
--       NULL,
--       v_policy.auto_posting_version,
--       v_now
--     )
--     RETURNING id INTO v_posted_gift_id;
--
--     INSERT INTO public.posted_gift_lines (
--       tenant_id,
--       posted_gift_id,
--       legal_entity_id,
--       currency,
--       line_number,
--       fund_id,
--       missionary_id,
--       is_fee_cover,
--       amount
--     )
--     SELECT p_tenant_id,
--            v_posted_gift_id,
--            v_gift.legal_entity_id,
--            v_gift.currency,
--            a.line_number,
--            a.fund_id,
--            a.missionary_id,
--            a.is_fee_cover,
--            a.amount
--       FROM public.staged_gift_allocations AS a
--      WHERE a.tenant_id = p_tenant_id
--        AND a.staged_gift_id = p_staged_gift_id
--      ORDER BY a.line_number;
--
--     v_receipt_fact_id := NULL;
--     v_receipt_number := NULL;
--
--     IF v_eligibility = 'eligible' THEN
--       v_lines_snapshot := private.receipt_fact_lines(p_tenant_id, p_staged_gift_id);
--
--       INSERT INTO public.legal_entity_receipt_sequences (
--         tenant_id,
--         legal_entity_id,
--         next_number,
--         updated_at
--       )
--       VALUES (
--         p_tenant_id,
--         v_gift.legal_entity_id,
--         2,
--         v_now
--       )
--       ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
--         SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
--             updated_at = v_now
--       RETURNING next_number - 1 INTO v_receipt_number;
--
--       INSERT INTO public.gift_receipt_facts (
--         tenant_id,
--         posted_gift_id,
--         legal_entity_id,
--         donor_id,
--         receipt_number,
--         facts_version,
--         fact_reason,
--         donor_legal_name,
--         donor_address,
--         issuer_legal_name,
--         issuer_country_code,
--         issuer_tax_id,
--         currency,
--         gift_date,
--         total_amount_cents,
--         tax_deductible_amount_cents,
--         lines_snapshot,
--         issued_at
--       )
--       VALUES (
--         p_tenant_id,
--         v_posted_gift_id,
--         v_gift.legal_entity_id,
--         v_gift.donor_id,
--         v_receipt_number,
--         1,
--         'initial',
--         v_donor_name,
--         v_donor.address,
--         v_entity.legal_name,
--         v_entity.country_code,
--         v_entity.tax_id,
--         v_gift.currency,
--         v_gift_date,
--         v_gift.amount,
--         v_gift.amount,
--         v_lines_snapshot,
--         v_now
--       )
--       RETURNING id INTO v_receipt_fact_id;
--     END IF;
--
--     UPDATE public.staged_gifts AS g
--        SET status = 'posted',
--            posted_at = v_now,
--            updated_at = v_now
--      WHERE g.tenant_id = p_tenant_id
--        AND g.id = p_staged_gift_id;
--
--     INSERT INTO public.audit_logs (
--       tenant_id,
--       user_id,
--       action,
--       resource_type,
--       resource_id,
--       details
--     )
--     VALUES (
--       p_tenant_id,
--       NULL,
--       'staged_gift_posted',
--       'posted_gift',
--       v_posted_gift_id::TEXT,
--       pg_catalog.jsonb_build_object(
--         'posted_by_mode', 'auto',
--         'auto_posting_policy_version', v_policy.auto_posting_version,
--         'staged_gift_id', p_staged_gift_id,
--         'receipt_eligibility', v_eligibility,
--         'receipt_fact_id', v_receipt_fact_id,
--         'receipt_number', v_receipt_number
--       )
--     );
--
--     RETURN pg_catalog.jsonb_build_object(
--       'outcome', 'posted',
--       'tenant_id', tenant_guard.current_tenant_id(),
--       'staged_gift_id', p_staged_gift_id,
--       'posted_gift_id', v_posted_gift_id,
--       'auto_posting_policy_version', v_policy.auto_posting_version,
--       'receipt_eligibility', v_eligibility,
--       'receipt_fact_id', v_receipt_fact_id,
--       'receipt_number', v_receipt_number
--     );
--   EXCEPTION
--     WHEN query_canceled OR OTHERS THEN
--       GET STACKED DIAGNOSTICS v_failed_sqlstate = RETURNED_SQLSTATE;
--   END;
--
--   v_lock_timeout := pg_catalog.current_setting('lock_timeout');
--   v_deadline := pg_catalog.clock_timestamp() + LEAST(
--     INTERVAL '3 seconds', NULLIF(v_lock_timeout::INTERVAL, INTERVAL '0')
--   );
--
--   <<recover>>
--   BEGIN
--     PERFORM private.limit_auto_post_lock_wait(v_deadline);
--     v_tenant_status := private.share_lock_tenant(p_tenant_id);
--
--     IF (v_tenant_status = 'active') IS NOT TRUE THEN
--       v_answer := pg_catalog.jsonb_build_object(
--         'outcome', 'refused',
--         'refusal', 'organization_inactive',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--       EXIT recover;
--     END IF;
--
--     PERFORM private.limit_auto_post_lock_wait(v_deadline);
--     SELECT cp.auto_posting_enabled,
--            cp.auto_posting_version,
--            cp.large_gift_threshold_cents
--       INTO v_policy
--       FROM public.contribution_approval_policies AS cp
--      WHERE cp.tenant_id = p_tenant_id
--        FOR SHARE;
--
--     IF NOT FOUND OR v_policy.auto_posting_enabled IS NOT TRUE THEN
--       v_answer := pg_catalog.jsonb_build_object(
--         'outcome', 'auto_posting_off',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--       EXIT recover;
--     END IF;
--
--     v_count_only := v_failed_sqlstate IN ('40001', '40P01', '55P03', '57014') AND v_seen < 2;
--     IF NOT v_count_only THEN
--       PERFORM private.limit_auto_post_lock_wait(v_deadline);
--       PERFORM 1
--          FROM public.donations AS d
--         WHERE d.tenant_id = p_tenant_id
--           AND d.id = v_donation_id
--           FOR NO KEY UPDATE;
--     END IF;
--
--     PERFORM private.limit_auto_post_lock_wait(v_deadline);
--     SELECT g.id,
--            g.legal_entity_id,
--            g.status
--       INTO v_gift
--       FROM public.staged_gifts AS g
--      WHERE g.tenant_id = p_tenant_id
--        AND g.id = p_staged_gift_id
--        FOR UPDATE;
--
--     PERFORM private.limit_auto_post_lock_wait(v_deadline);
--     IF v_gift.status = 'posted'
--        OR EXISTS (
--          SELECT 1
--            FROM public.posted_gifts AS pg
--           WHERE pg.tenant_id = p_tenant_id
--             AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation_id)
--        ) THEN
--       v_answer := pg_catalog.jsonb_build_object(
--         'outcome', 'already_posted',
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--       EXIT recover;
--     END IF;
--
--     SELECT d.status, d.refund_amount INTO v_donation FROM public.donations AS d
--      WHERE d.tenant_id = p_tenant_id AND d.id = v_donation_id;
--     IF v_gift.status IN ('refunded', 'voided', 'failed') OR v_donation.status = 'refunded'
--        OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT private.preposted_refund_matches(p_tenant_id,v_donation_id)) THEN
--       v_answer := pg_catalog.jsonb_build_object(
--         'outcome', 'refused', 'refusal', 'staged_gift_refunded_or_closed',
--         'tenant_id', p_tenant_id, 'staged_gift_id', p_staged_gift_id);
--       EXIT recover;
--     END IF;
--
--     PERFORM private.limit_auto_post_lock_wait(v_deadline);
--     IF EXISTS (
--       SELECT 1
--         FROM public.staged_gift_holds AS h
--        WHERE h.tenant_id = p_tenant_id
--          AND h.staged_gift_id = p_staged_gift_id
--     ) THEN
--       v_answer := pg_catalog.jsonb_build_object(
--         'outcome', 'held',
--         'recorded', '[]'::JSONB,
--         'failed_sqlstate', v_failed_sqlstate,
--         'failed_runs', private.auto_post_failed_runs(p_tenant_id, p_staged_gift_id),
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--       EXIT recover;
--     END IF;
--
--     v_answer := private.auto_post_refund_or_deferred(p_tenant_id, p_staged_gift_id, v_donation_id);
--     IF v_answer IS NOT NULL THEN
--       EXIT recover;
--     END IF;
--
--     PERFORM private.limit_auto_post_lock_wait(v_deadline);
--     v_failed_runs := private.count_auto_post_failure(
--       p_tenant_id, p_staged_gift_id, v_seen, v_failed_sqlstate);
--
--     IF v_count_only THEN
--       v_answer := pg_catalog.jsonb_build_object(
--         'outcome', 'failed',
--         'failed_sqlstate', v_failed_sqlstate,
--         'failed_runs', v_failed_runs,
--         'tenant_id', tenant_guard.current_tenant_id(),
--         'staged_gift_id', p_staged_gift_id
--       );
--       EXIT recover;
--     END IF;
--
--     PERFORM private.limit_auto_post_lock_wait(v_deadline);
--     INSERT INTO public.staged_gift_holds (
--       tenant_id,
--       staged_gift_id,
--       donation_id,
--       legal_entity_id,
--       reason,
--       details
--     )
--     VALUES (
--       p_tenant_id,
--       p_staged_gift_id,
--       v_donation_id,
--       v_gift.legal_entity_id,
--       'auto_post_failed',
--       pg_catalog.jsonb_build_object(
--         'sqlstate', v_failed_sqlstate,
--         'failed_runs', v_failed_runs
--       )
--     );
--
--     v_now := pg_catalog.clock_timestamp();
--
--     PERFORM private.limit_auto_post_lock_wait(v_deadline);
--     UPDATE public.staged_gifts AS g
--        SET review_reason = 'held',
--            updated_at = v_now
--      WHERE g.tenant_id = p_tenant_id
--        AND g.id = p_staged_gift_id;
--
--     PERFORM private.limit_auto_post_lock_wait(v_deadline);
--     INSERT INTO public.audit_logs (
--       tenant_id,
--       user_id,
--       action,
--       resource_type,
--       resource_id,
--       details
--     )
--     VALUES (
--       p_tenant_id,
--       NULL,
--       'staged_gift_held',
--       'staged_gift',
--       p_staged_gift_id::TEXT,
--       pg_catalog.jsonb_build_object(
--         'held_by_mode', 'auto',
--         'auto_posting_policy_version', v_policy.auto_posting_version,
--         'reasons', pg_catalog.jsonb_build_array('auto_post_failed'),
--         'failed_sqlstate', v_failed_sqlstate,
--         'failed_runs', v_failed_runs
--       )
--     );
--
--     v_answer := pg_catalog.jsonb_build_object(
--       'outcome', 'held',
--       'recorded', pg_catalog.jsonb_build_array('auto_post_failed'),
--       'failed_sqlstate', v_failed_sqlstate,
--       'failed_runs', v_failed_runs,
--       'tenant_id', tenant_guard.current_tenant_id(),
--       'staged_gift_id', p_staged_gift_id
--     );
--   END recover;
--
--   PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, true);
--   RETURN v_answer;
-- END;
-- $function$;
--
-- CREATE OR REPLACE FUNCTION tenant_guard.approve_and_post_staged_gift(p_tenant_id uuid, p_staged_gift_id uuid, p_expected_updated_at timestamp with time zone, p_idempotency_key uuid, p_reason text)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  VOLATILE
--  PARALLEL UNSAFE
--  SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_ctx tenant_guard.command_context;
--   v_tenant_status TEXT;
--   v_assignment RECORD;
--   v_assignment_found BOOLEAN;
--   v_capability_held BOOLEAN;
--   v_reason TEXT;
--   v_key TEXT;
--   v_payload JSONB;
--   v_digest TEXT;
--   v_reason_digest TEXT;
--   v_donation_id UUID;
--   v_donation RECORD;
--   v_gift RECORD;
--   v_gift_found BOOLEAN;
--   v_log RECORD;
--   v_entity RECORD;
--   v_donor RECORD;
--   v_line_count BIGINT;
--   v_line_total BIGINT;
--   v_fee_total BIGINT;
--   v_lines_snapshot JSONB;
--   v_eligibility TEXT;
--   v_ineligibility TEXT;
--   v_gift_date DATE;
--   v_now TIMESTAMPTZ;
--   v_profile_id UUID;
--   v_posted_gift_id UUID;
--   v_receipt_fact_id UUID;
--   v_receipt_number BIGINT;
--   v_workers UUID[];
-- BEGIN
--   v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');
--
--   IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
--     RAISE EXCEPTION 'read_committed_required'
--       USING ERRCODE = '25001';
--   END IF;
--
--   v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
--
--   SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
--     INTO v_assignment
--     FROM authz.memberships AS m
--    WHERE m.tenant_id = v_ctx.tenant_id
--      AND m.id = v_ctx.assignment_id
--      FOR SHARE;
--   v_assignment_found := FOUND;
--
--   v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));
--
--   IF (v_tenant_status = 'active') IS NOT TRUE
--      OR (
--        v_assignment_found
--        AND v_assignment.user_id = v_ctx.actor_id
--        AND v_assignment.tenant_id = v_ctx.tenant_id
--        AND v_assignment.is_active
--        AND v_assignment.revoked_at IS NULL
--      ) IS NOT TRUE
--      OR v_capability_held IS NOT TRUE THEN
--     RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
--       USING ERRCODE = '42501';
--   END IF;
--
--   v_reason := pg_catalog.btrim(
--     COALESCE(p_reason, ''),
--     E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
--   );
--   IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
--     RAISE EXCEPTION 'staged_gift_approve_reason_invalid'
--       USING ERRCODE = '22023';
--   END IF;
--
--   IF p_staged_gift_id IS NULL
--      OR p_expected_updated_at IS NULL
--      OR p_idempotency_key IS NULL THEN
--     RAISE EXCEPTION 'staged_gift_approve_input_invalid'
--       USING ERRCODE = '22023';
--   END IF;
--
--   v_key := p_idempotency_key::TEXT;
--   v_payload := pg_catalog.jsonb_build_object(
--     'staged_gift_id', p_staged_gift_id,
--     'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
--     'reason', v_reason
--   );
--   v_digest := pg_catalog.encode(
--     pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
--     'hex'
--   );
--   v_reason_digest := pg_catalog.encode(
--     pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
--     'hex'
--   );
--
--   SELECT g.donation_id
--     INTO v_donation_id
--     FROM public.staged_gifts AS g
--    WHERE g.tenant_id = v_ctx.tenant_id
--      AND g.id = p_staged_gift_id;
--
--   IF NOT FOUND THEN
--     IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
--       RAISE EXCEPTION 'legacy_staged_gift_refused'
--         USING ERRCODE = '23514';
--     END IF;
--     RAISE EXCEPTION 'staged_gift_not_found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   SELECT d.id,
--          d.status,
--          d.amount,
--          d.currency,
--          d.legal_entity_id,
--          d.payment_account_binding_id,
--          d.provider_account_ref,
--          d.livemode,
--          d.stripe_payment_intent_id,
--          d.is_anonymous,
--          d.gift_date,
--          d.created_at,
--          d.refund_amount,
--          d.site_id,
--          d.entry_surface,
--          d.source_code_id
--     INTO v_donation
--     FROM public.donations AS d
--    WHERE d.tenant_id = v_ctx.tenant_id
--      AND d.id = v_donation_id
--      FOR NO KEY UPDATE;
--
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'staged_gift_not_found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   SELECT g.id,
--          g.donation_id,
--          g.donor_id,
--          g.legal_entity_id,
--          g.amount,
--          g.currency,
--          g.status,
--          g.updated_at
--     INTO v_gift
--     FROM public.staged_gifts AS g
--    WHERE g.tenant_id = v_ctx.tenant_id
--      AND g.id = p_staged_gift_id
--      FOR UPDATE;
--   v_gift_found := FOUND;
--
--   IF NOT v_gift_found THEN
--     RAISE EXCEPTION 'staged_gift_not_found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   SELECT l.id, l.action, l.actor_user_id, l.resource_id, l.command_payload, l.result_summary
--     INTO v_log
--     FROM public.crm_command_logs AS l
--    WHERE l.tenant_id = v_ctx.tenant_id
--      AND l.idempotency_key = v_key;
--
--   IF FOUND THEN
--     IF v_log.action IS DISTINCT FROM 'contributions.staged_gift.approve_and_post'
--        OR v_log.actor_user_id IS DISTINCT FROM v_ctx.actor_id
--        OR v_log.resource_id IS DISTINCT FROM p_staged_gift_id::TEXT
--        OR v_log.command_payload IS DISTINCT FROM pg_catalog.jsonb_build_object('sha256', v_digest) THEN
--       RAISE EXCEPTION 'approve_idempotency_key_conflict'
--         USING ERRCODE = '23505';
--     END IF;
--
--     RETURN pg_catalog.jsonb_build_object(
--       'tenant_id', tenant_guard.current_tenant_id(),
--       'staged_gift_id', p_staged_gift_id,
--       'posted_gift_id', (v_log.result_summary ->> 'posted_gift_id')::UUID,
--       'receipt_eligibility', v_log.result_summary ->> 'receipt_eligibility',
--       'receipt_fact_id', NULLIF(v_log.result_summary ->> 'receipt_fact_id', '')::UUID,
--       'receipt_number', NULLIF(v_log.result_summary ->> 'receipt_number', '')::BIGINT,
--       'duplicate', true
--     );
--   END IF;
--
--   IF v_gift.status = 'posted'
--      OR EXISTS (
--        SELECT 1
--          FROM public.posted_gifts AS pg
--         WHERE pg.tenant_id = v_ctx.tenant_id
--           AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
--      ) THEN
--     RAISE EXCEPTION 'staged_gift_already_posted'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF v_gift.status IN ('refunded', 'voided', 'failed')
--      OR v_donation.status = 'refunded'
--      OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT (
--        v_donation.refund_amount<v_gift.amount AND v_donation.refund_amount=(
--          SELECT COALESCE(sum(f.amount),0) FROM private.gift_refunds f WHERE f.tenant_id=v_ctx.tenant_id
--           AND f.donation_id=v_donation.id AND f.state='confirmed' AND NOT f.posted))) THEN
--     RAISE EXCEPTION 'staged_gift_refunded_or_closed'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF v_donation.status IS DISTINCT FROM 'completed' THEN
--     RAISE EXCEPTION 'staged_gift_unpaid'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
--     RAISE EXCEPTION 'staged_gift_stale_revision'
--       USING ERRCODE = '40001';
--   END IF;
--
--   IF v_gift.donor_id IS NULL THEN
--     RAISE EXCEPTION 'staged_gift_donor_required'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF EXISTS (
--     SELECT 1
--       FROM public.staged_gift_holds AS h
--      WHERE h.tenant_id = v_ctx.tenant_id
--        AND h.staged_gift_id = p_staged_gift_id
--        AND h.resolved_at IS NULL
--   ) THEN
--     RAISE EXCEPTION 'staged_gift_held'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF EXISTS (
--     SELECT 1
--       FROM public.contribution_refund_attempts AS r
--      WHERE r.tenant_id = v_ctx.tenant_id
--        AND r.donation_id = v_donation.id
--        AND (
--          r.state = 'claimed'
--          OR (
--            r.state = 'finalized'
--            AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
--          )
--        )
--   ) THEN
--     RAISE EXCEPTION 'staged_gift_refund_reserved'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF EXISTS (
--     SELECT 1
--       FROM public.contribution_refund_attempts AS r
--      WHERE r.tenant_id = v_ctx.tenant_id
--        AND r.donation_id = v_donation.id
--        AND r.state = 'finalized'
--        AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
--        AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=r.tenant_id
--          AND f.donation_id=r.donation_id AND f.account=v_donation.provider_account_ref AND f.livemode=v_donation.livemode
--          AND f.refund_id=r.provider_reference_id AND f.amount=r.requested_amount AND f.state='confirmed'
--          AND f.currency=v_gift.currency AND NOT f.posted AND r.provider_outcome->>'status' IN ('succeeded','local_update_failed'))
--   ) THEN
--     RAISE EXCEPTION 'staged_gift_refunded_or_closed'
--       USING ERRCODE = '23514';
--   END IF;
--
--   IF (
--     v_donation.stripe_payment_intent_id IS NOT NULL
--     AND EXISTS (
--       SELECT 1
--         FROM public.stripe_connect_events AS e
--        WHERE e.tenant_id = v_ctx.tenant_id
--          AND e.processing_status NOT IN ('processed', 'ignored')
--          AND e.provider_account_id = v_donation.provider_account_ref
--          AND e.livemode = v_donation.livemode
--          AND (
--            e.event_type LIKE 'charge.refund%'
--            OR e.event_type LIKE 'refund.%'
--            OR e.event_type LIKE 'charge.dispute.%'
--          )
--          AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = v_donation.stripe_payment_intent_id
--     )
--   ) OR EXISTS (
--     SELECT 1
--       FROM public.mission_control_task_links AS l
--       JOIN public.mission_control_tasks AS t
--         ON t.id = l.task_id
--        AND t.tenant_id = v_ctx.tenant_id
--      WHERE l.tenant_id = v_ctx.tenant_id
--        AND l.record_type = 'donation'
--        AND l.record_id = v_donation.id::TEXT
--        AND t.issue_type = 'payment_event_deferred'
--        AND t.status NOT IN ('resolved', 'closed', 'completed')
--   ) THEN
--     RAISE EXCEPTION 'staged_gift_deferred_event'
--       USING ERRCODE = '23514';
--   END IF;
--
--   SELECT pg_catalog.count(*),
--          COALESCE(pg_catalog.sum(a.amount), 0),
--          COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
--     INTO v_line_count, v_line_total, v_fee_total
--     FROM public.staged_gift_allocations AS a
--    WHERE a.tenant_id = v_ctx.tenant_id
--      AND a.staged_gift_id = p_staged_gift_id;
--
--   IF v_line_count < 1 OR v_line_total <> v_gift.amount THEN
--     RAISE EXCEPTION 'staged_gift_allocations_unbalanced'
--       USING ERRCODE = '23514';
--   END IF;
--
--   SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
--     INTO v_workers
--     FROM (
--       SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
--         FROM public.staged_gift_allocations AS a
--        WHERE a.tenant_id = v_ctx.tenant_id
--          AND a.staged_gift_id = p_staged_gift_id
--     ) AS w
--    WHERE w.missionary_id IS NOT NULL;
--
--   PERFORM 1
--      FROM public.parties AS p
--     WHERE p.tenant_id = v_ctx.tenant_id
--       AND p.id IN (
--         SELECT m.party_id
--           FROM public.missionaries AS m
--          WHERE m.tenant_id = v_ctx.tenant_id
--            AND m.id = ANY (v_workers)
--       )
--     ORDER BY p.id
--       FOR SHARE OF p;
--
--   SELECT le.legal_name, le.country_code, le.tax_id
--     INTO v_entity
--     FROM public.legal_entities AS le
--    WHERE le.tenant_id = v_ctx.tenant_id
--      AND le.id = v_gift.legal_entity_id;
--
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'legal_entity_not_found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   SELECT dn.name, dn.address
--     INTO v_donor
--     FROM public.donors AS dn
--    WHERE dn.tenant_id = v_ctx.tenant_id
--      AND dn.id = v_gift.donor_id;
--
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'donor_not_found'
--       USING ERRCODE = 'P0002';
--   END IF;
--
--   IF v_entity.country_code IS DISTINCT FROM 'US' THEN
--     v_eligibility := 'issuer_not_supported';
--     v_ineligibility := 'issuer_not_supported';
--   ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
--     v_eligibility := 'issuer_tax_id_missing';
--     v_ineligibility := 'issuer_tax_id_missing';
--   ELSIF v_donor.name IS NULL OR pg_catalog.btrim(v_donor.name) = '' THEN
--     v_eligibility := 'donor_legal_name_missing';
--     v_ineligibility := 'donor_legal_name_missing';
--   ELSE
--     v_eligibility := 'eligible';
--     v_ineligibility := NULL;
--   END IF;
--
--   v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);
--   v_now := pg_catalog.clock_timestamp();
--   v_profile_id := private.caller_profile_id();
--
--   INSERT INTO public.posted_gifts (
--     tenant_id,
--     donation_id,
--     staged_gift_id,
--     source_occurrence_key,
--     posting_kind,
--     donor_id,
--     legal_entity_id,
--     payment_account_binding_id,
--     is_anonymous,
--     amount,
--     fee_cover_amount_cents,
--     currency,
--     gift_date,
--     site_id,
--     entry_surface,
--     source_code_id,
--     recorded_outside_asym,
--     import_batch_id,
--     receipt_eligibility,
--     receipt_ineligibility_reason,
--     posted_by_mode,
--     posted_by_user_id,
--     posted_by_assignment_id,
--     auto_posting_policy_version,
--     posted_at
--   )
--   VALUES (
--     v_ctx.tenant_id,
--     v_donation.id,
--     p_staged_gift_id,
--     'donation:' || v_donation.id::TEXT,
--     'online_intake',
--     v_gift.donor_id,
--     v_gift.legal_entity_id,
--     v_donation.payment_account_binding_id,
--     COALESCE(v_donation.is_anonymous, false),
--     v_gift.amount,
--     v_fee_total,
--     v_gift.currency,
--     v_gift_date,
--     v_donation.site_id,
--     v_donation.entry_surface,
--     v_donation.source_code_id,
--     false,
--     NULL,
--     v_eligibility,
--     v_ineligibility,
--     'human',
--     v_ctx.actor_id,
--     v_ctx.assignment_id,
--     NULL,
--     v_now
--   )
--   RETURNING id INTO v_posted_gift_id;
--
--   INSERT INTO public.posted_gift_lines (
--     tenant_id,
--     posted_gift_id,
--     legal_entity_id,
--     currency,
--     line_number,
--     fund_id,
--     missionary_id,
--     is_fee_cover,
--     amount
--   )
--   SELECT v_ctx.tenant_id,
--          v_posted_gift_id,
--          v_gift.legal_entity_id,
--          v_gift.currency,
--          a.line_number,
--          a.fund_id,
--          a.missionary_id,
--          a.is_fee_cover,
--          a.amount
--     FROM public.staged_gift_allocations AS a
--    WHERE a.tenant_id = v_ctx.tenant_id
--      AND a.staged_gift_id = p_staged_gift_id
--    ORDER BY a.line_number;
--
--   v_receipt_fact_id := NULL;
--   v_receipt_number := NULL;
--
--   IF v_eligibility = 'eligible' THEN
--     v_lines_snapshot := private.receipt_fact_lines(v_ctx.tenant_id, p_staged_gift_id);
--
--     INSERT INTO public.legal_entity_receipt_sequences (
--       tenant_id,
--       legal_entity_id,
--       next_number,
--       updated_at
--     )
--     VALUES (
--       v_ctx.tenant_id,
--       v_gift.legal_entity_id,
--       2,
--       v_now
--     )
--     ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
--       SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
--           updated_at = v_now
--     RETURNING next_number - 1 INTO v_receipt_number;
--
--     INSERT INTO public.gift_receipt_facts (
--       tenant_id,
--       posted_gift_id,
--       legal_entity_id,
--       donor_id,
--       receipt_number,
--       facts_version,
--       fact_reason,
--       donor_legal_name,
--       donor_address,
--       issuer_legal_name,
--       issuer_country_code,
--       issuer_tax_id,
--       currency,
--       gift_date,
--       total_amount_cents,
--       tax_deductible_amount_cents,
--       lines_snapshot,
--       issued_at
--     )
--     VALUES (
--       v_ctx.tenant_id,
--       v_posted_gift_id,
--       v_gift.legal_entity_id,
--       v_gift.donor_id,
--       v_receipt_number,
--       1,
--       'initial',
--       pg_catalog.btrim(v_donor.name),
--       v_donor.address,
--       v_entity.legal_name,
--       v_entity.country_code,
--       v_entity.tax_id,
--       v_gift.currency,
--       v_gift_date,
--       v_gift.amount,
--       v_gift.amount,
--       v_lines_snapshot,
--       v_now
--     )
--     RETURNING id INTO v_receipt_fact_id;
--   END IF;
--
--   UPDATE public.staged_gifts AS g
--      SET status = 'posted',
--          posted_at = v_now,
--          posted_by_profile_id = v_profile_id,
--          reviewed_at = COALESCE(g.reviewed_at, v_now),
--          reviewed_by_profile_id = COALESCE(g.reviewed_by_profile_id, v_profile_id),
--          updated_at = v_now
--    WHERE g.tenant_id = v_ctx.tenant_id
--      AND g.id = p_staged_gift_id;
--
--   INSERT INTO public.crm_command_logs (
--     tenant_id,
--     actor_user_id,
--     actor_profile_id,
--     action,
--     resource_type,
--     resource_id,
--     idempotency_key,
--     status,
--     command_payload,
--     result_summary
--   )
--   VALUES (
--     v_ctx.tenant_id,
--     v_ctx.actor_id,
--     v_profile_id,
--     'contributions.staged_gift.approve_and_post',
--     'staged_gift',
--     p_staged_gift_id::TEXT,
--     v_key,
--     'succeeded',
--     pg_catalog.jsonb_build_object('sha256', v_digest),
--     pg_catalog.jsonb_build_object(
--       'posted_gift_id', v_posted_gift_id,
--       'receipt_eligibility', v_eligibility,
--       'receipt_fact_id', v_receipt_fact_id,
--       'receipt_number', v_receipt_number
--     )
--   );
--
--   INSERT INTO public.audit_logs (
--     tenant_id,
--     user_id,
--     action,
--     resource_type,
--     resource_id,
--     details
--   )
--   VALUES (
--     v_ctx.tenant_id,
--     v_ctx.actor_id,
--     'staged_gift_posted',
--     'posted_gift',
--     v_posted_gift_id::TEXT,
--     pg_catalog.jsonb_build_object(
--       'assignment_id', v_ctx.assignment_id,
--       'staged_gift_id', p_staged_gift_id,
--       'receipt_eligibility', v_eligibility,
--       'receipt_fact_id', v_receipt_fact_id,
--       'receipt_number', v_receipt_number,
--       'reason_sha256', v_reason_digest
--     )
--   );
--
--   RETURN pg_catalog.jsonb_build_object(
--     'tenant_id', tenant_guard.current_tenant_id(),
--     'staged_gift_id', p_staged_gift_id,
--     'posted_gift_id', v_posted_gift_id,
--     'receipt_eligibility', v_eligibility,
--     'receipt_fact_id', v_receipt_fact_id,
--     'receipt_number', v_receipt_number,
--     'duplicate', false
--   );
-- END;
-- $function$;
--
-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--
-- CREATE OR REPLACE TRIGGER staged_gifts_finish_disputes
--   AFTER UPDATE OF status ON public.staged_gifts
--   FOR EACH ROW
--   WHEN (NEW.intake_format = 'line_based' AND NEW.status = 'posted' AND OLD.status IS DISTINCT FROM NEW.status)
--   EXECUTE FUNCTION private.post_preposted_dispute_loss();
--
-- CREATE OR REPLACE TRIGGER staged_gifts_finish_preposted_refunds
--   AFTER UPDATE OF status ON public.staged_gifts
--   FOR EACH ROW
--   WHEN (NEW.intake_format = 'line_based' AND NEW.status = 'posted' AND OLD.status IS DISTINCT FROM NEW.status)
--   EXECUTE FUNCTION private.finish_preposted_refunds();
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.auto_post_staged_gift(p_tenant_id uuid, p_staged_gift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_status TEXT;
  v_policy RECORD;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_donor_name TEXT;
  v_workers UUID[];
  v_restricted UUID[];
  v_large TEXT;
  v_holds JSONB;
  v_recorded JSONB;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_net_by_line JSONB;
  v_net_total BIGINT;
  v_net_line_count BIGINT;
  v_snapshot_total BIGINT;
  v_snapshot_count BIGINT;
  v_snapshot_matched BOOLEAN;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
  v_seen INTEGER;
  v_failed_sqlstate TEXT;
  v_failed_message TEXT;
  v_failed_runs INTEGER;
  v_count_only BOOLEAN;
  v_lock_timeout TEXT;
  v_deadline TIMESTAMPTZ;
  v_answer JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Automatic posting runs only at READ COMMITTED.';
  END IF;

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501';
  END IF;

  v_seen := private.auto_post_failed_runs(p_tenant_id, p_staged_gift_id);

  BEGIN
    v_tenant_status := private.share_lock_tenant(p_tenant_id);

    IF (v_tenant_status = 'active') IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'organization_inactive',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT cp.auto_posting_enabled,
           cp.auto_posting_version,
           cp.large_gift_threshold_cents
      INTO v_policy
      FROM public.contribution_approval_policies AS cp
     WHERE cp.tenant_id = p_tenant_id
       FOR SHARE;

    IF NOT FOUND OR v_policy.auto_posting_enabled IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'auto_posting_off',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT d.id,
           d.status,
           d.legal_entity_id,
           d.payment_account_binding_id,
           d.provider_account_ref,
           d.livemode,
           d.stripe_payment_intent_id,
           d.is_anonymous,
           d.gift_date,
           d.created_at,
           d.refund_amount,
           d.site_id,
           d.entry_surface,
           d.source_code_id
      INTO v_donation
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.id = v_donation_id
       FOR NO KEY UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found'
        USING ERRCODE = '42501';
    END IF;

    SELECT g.id,
           g.donor_id,
           g.legal_entity_id,
           g.amount,
           g.currency,
           g.status
      INTO v_gift
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id
       FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found'
        USING ERRCODE = '42501';
    END IF;

    IF v_gift.status = 'posted'
       OR EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = p_tenant_id
            AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
       ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'already_posted',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_gift.status IN ('refunded', 'voided', 'failed')
       OR v_donation.status = 'refunded'
       OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT private.preposted_refund_matches(p_tenant_id,v_donation_id)) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_refunded_or_closed',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_donation.status IS DISTINCT FROM 'completed' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'payment_not_final',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_gift.donor_id IS NULL THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_donor_required',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.staged_gift_holds AS h
       WHERE h.tenant_id = p_tenant_id
         AND h.staged_gift_id = p_staged_gift_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', '[]'::JSONB,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    v_answer := private.auto_post_refund_or_deferred(p_tenant_id, p_staged_gift_id, v_donation_id);
    IF v_answer IS NOT NULL THEN
      RETURN v_answer;
    END IF;

    SELECT pg_catalog.sum(a.amount),
           COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
      INTO v_line_total, v_fee_total
      FROM public.staged_gift_allocations AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id;

    IF v_line_total IS NULL OR v_line_total <> v_gift.amount THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_allocations_unbalanced',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
      INTO v_workers
      FROM (
        SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.staged_gift_id = p_staged_gift_id
      ) AS w
     WHERE w.missionary_id IS NOT NULL;

    PERFORM 1
       FROM public.parties AS p
      WHERE p.tenant_id = p_tenant_id
        AND p.id IN (
          SELECT m.party_id
            FROM public.missionaries AS m
           WHERE m.tenant_id = p_tenant_id
             AND m.id = ANY (v_workers)
        )
      ORDER BY p.id
        FOR SHARE OF p;

    SELECT COALESCE(pg_catalog.array_agg(w.missionary_id ORDER BY w.missionary_id), ARRAY[]::UUID[])
      INTO v_restricted
      FROM pg_catalog.unnest(v_workers) AS w(missionary_id)
      LEFT JOIN public.missionaries AS m
        ON m.tenant_id = p_tenant_id
       AND m.id = w.missionary_id
      LEFT JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id
       AND p.id = m.party_id
     WHERE (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;

    v_holds := '[]'::JSONB;
    IF pg_catalog.cardinality(v_restricted) > 0 THEN
      v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', 'restricted_worker',
        'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
    END IF;

    v_large := private.money_large_gift_hold(v_gift.amount, v_gift.currency, v_policy.large_gift_threshold_cents);
    IF v_large IS NOT NULL THEN
      v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', v_large,
        'details', pg_catalog.jsonb_build_object(
          'amount', v_gift.amount,
          'currency', v_gift.currency,
          'threshold_cents', v_policy.large_gift_threshold_cents)));
    END IF;

    SELECT dn.name, dn.address
      INTO v_donor
      FROM public.donors AS dn
     WHERE dn.tenant_id = p_tenant_id
       AND dn.id = v_gift.donor_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'donor_not_found',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    v_donor_name := NULLIF(
      pg_catalog.btrim(
        COALESCE(v_donor.name, ''),
        E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
      ),
      ''
    );

    IF COALESCE(v_donation.is_anonymous, false) IS NOT TRUE AND v_donor_name IS NULL THEN
      v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', 'donor_legal_name_missing',
        'details', pg_catalog.jsonb_build_object('donor_id', v_gift.donor_id)));
    END IF;

    v_now := pg_catalog.clock_timestamp();

    IF pg_catalog.jsonb_array_length(v_holds) > 0 THEN
      INSERT INTO public.staged_gift_holds (
        tenant_id,
        staged_gift_id,
        donation_id,
        legal_entity_id,
        reason,
        details
      )
      SELECT p_tenant_id,
             p_staged_gift_id,
             v_donation.id,
             v_gift.legal_entity_id,
             h.value ->> 'reason',
             h.value -> 'details'
        FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

      UPDATE public.staged_gifts AS g
         SET review_reason = 'held',
             updated_at = v_now
       WHERE g.tenant_id = p_tenant_id
         AND g.id = p_staged_gift_id;

      SELECT pg_catalog.jsonb_agg(h.value -> 'reason')
        INTO v_recorded
        FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

      INSERT INTO public.audit_logs (
        tenant_id,
        user_id,
        action,
        resource_type,
        resource_id,
        details
      )
      VALUES (
        p_tenant_id,
        NULL,
        'staged_gift_held',
        'staged_gift',
        p_staged_gift_id::TEXT,
        pg_catalog.jsonb_build_object(
          'held_by_mode', 'auto',
          'auto_posting_policy_version', v_policy.auto_posting_version,
          'reasons', v_recorded
        )
      );

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', v_recorded,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT le.legal_name, le.country_code, le.tax_id
      INTO v_entity
      FROM public.legal_entities AS le
     WHERE le.tenant_id = p_tenant_id
       AND le.id = v_gift.legal_entity_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'legal_entity_not_found',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_entity.country_code IS DISTINCT FROM 'US' THEN
      v_eligibility := 'issuer_not_supported';
      v_ineligibility := 'issuer_not_supported';
    ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
      v_eligibility := 'issuer_tax_id_missing';
      v_ineligibility := 'issuer_tax_id_missing';
    ELSIF v_donor_name IS NULL THEN
      v_eligibility := 'donor_legal_name_missing';
      v_ineligibility := 'donor_legal_name_missing';
    ELSE
      v_eligibility := 'eligible';
      v_ineligibility := NULL;
    END IF;

    v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);

    INSERT INTO public.posted_gifts (
      tenant_id,
      donation_id,
      staged_gift_id,
      source_occurrence_key,
      posting_kind,
      donor_id,
      legal_entity_id,
      payment_account_binding_id,
      is_anonymous,
      amount,
      fee_cover_amount_cents,
      currency,
      gift_date,
      site_id,
      entry_surface,
      source_code_id,
      recorded_outside_asym,
      import_batch_id,
      receipt_eligibility,
      receipt_ineligibility_reason,
      posted_by_mode,
      posted_by_user_id,
      posted_by_assignment_id,
      auto_posting_policy_version,
      posted_at
    )
    VALUES (
      p_tenant_id,
      v_donation.id,
      p_staged_gift_id,
      'donation:' || v_donation.id::TEXT,
      'online_intake',
      v_gift.donor_id,
      v_gift.legal_entity_id,
      v_donation.payment_account_binding_id,
      COALESCE(v_donation.is_anonymous, false),
      v_gift.amount,
      v_fee_total,
      v_gift.currency,
      v_gift_date,
      v_donation.site_id,
      v_donation.entry_surface,
      v_donation.source_code_id,
      false,
      NULL,
      v_eligibility,
      v_ineligibility,
      'auto',
      NULL,
      NULL,
      v_policy.auto_posting_version,
      v_now
    )
    RETURNING id INTO v_posted_gift_id;

    INSERT INTO public.posted_gift_lines (
      tenant_id,
      posted_gift_id,
      legal_entity_id,
      currency,
      line_number,
      fund_id,
      missionary_id,
      is_fee_cover,
      amount
    )
    SELECT p_tenant_id,
           v_posted_gift_id,
           v_gift.legal_entity_id,
           v_gift.currency,
           a.line_number,
           a.fund_id,
           a.missionary_id,
           a.is_fee_cover,
           a.amount
      FROM public.staged_gift_allocations AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id
     ORDER BY a.line_number;

    SELECT pg_catalog.jsonb_object_agg(f.line_number::TEXT, f.net_amount_cents),
           COALESCE(pg_catalog.sum(f.net_amount_cents), 0),
           pg_catalog.count(*)
      INTO v_net_by_line, v_net_total, v_net_line_count
      FROM private.finalize_preposted_gift_effects(p_tenant_id, v_posted_gift_id) AS f;

    IF v_net_line_count < 1 OR v_net_total IS NULL OR v_net_total <= 0 THEN
      RAISE EXCEPTION 'Pre-posted reversals exhaust gift balance.'
        USING ERRCODE = '23514';
    END IF;

    v_receipt_fact_id := NULL;
    v_receipt_number := NULL;

    IF v_eligibility = 'eligible' THEN
      SELECT pg_catalog.jsonb_agg(
               x.item || pg_catalog.jsonb_build_object(
                 'amount_cents',
                 (v_net_by_line ->> (x.item ->> 'line_number'))::BIGINT
               )
               ORDER BY x.n
             ),
             pg_catalog.sum((v_net_by_line ->> (x.item ->> 'line_number'))::BIGINT),
             pg_catalog.count(*),
             pg_catalog.bool_and(v_net_by_line ? (x.item ->> 'line_number'))
        INTO v_lines_snapshot, v_snapshot_total, v_snapshot_count, v_snapshot_matched
        FROM pg_catalog.jsonb_array_elements(
               private.receipt_fact_lines(p_tenant_id, p_staged_gift_id)
             ) WITH ORDINALITY AS x(item, n);

      IF v_lines_snapshot IS NULL
         OR v_snapshot_matched IS NOT TRUE
         OR v_snapshot_count IS DISTINCT FROM v_net_line_count
         OR v_snapshot_total IS DISTINCT FROM v_net_total
         OR v_snapshot_total <= 0 THEN
        RAISE EXCEPTION 'Unbalanced initial receipt snapshot.'
          USING ERRCODE = '23514';
      END IF;

      INSERT INTO public.legal_entity_receipt_sequences (
        tenant_id,
        legal_entity_id,
        next_number,
        updated_at
      )
      VALUES (
        p_tenant_id,
        v_gift.legal_entity_id,
        2,
        v_now
      )
      ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
        SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
            updated_at = v_now
      RETURNING next_number - 1 INTO v_receipt_number;

      INSERT INTO public.gift_receipt_facts (
        tenant_id,
        posted_gift_id,
        legal_entity_id,
        donor_id,
        receipt_number,
        facts_version,
        fact_reason,
        donor_legal_name,
        donor_address,
        issuer_legal_name,
        issuer_country_code,
        issuer_tax_id,
        currency,
        gift_date,
        total_amount_cents,
        tax_deductible_amount_cents,
        lines_snapshot,
        issued_at
      )
      VALUES (
        p_tenant_id,
        v_posted_gift_id,
        v_gift.legal_entity_id,
        v_gift.donor_id,
        v_receipt_number,
        1,
        'initial',
        v_donor_name,
        v_donor.address,
        v_entity.legal_name,
        v_entity.country_code,
        v_entity.tax_id,
        v_gift.currency,
        v_gift_date,
        v_net_total,
        v_net_total,
        v_lines_snapshot,
        v_now
      )
      RETURNING id INTO v_receipt_fact_id;
    END IF;

    UPDATE public.staged_gifts AS g
       SET status = 'posted',
           posted_at = v_now,
           updated_at = v_now
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      p_tenant_id,
      NULL,
      'staged_gift_posted',
      'posted_gift',
      v_posted_gift_id::TEXT,
      pg_catalog.jsonb_build_object(
        'posted_by_mode', 'auto',
        'auto_posting_policy_version', v_policy.auto_posting_version,
        'staged_gift_id', p_staged_gift_id,
        'receipt_eligibility', v_eligibility,
        'receipt_fact_id', v_receipt_fact_id,
        'receipt_number', v_receipt_number
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'posted',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id,
      'posted_gift_id', v_posted_gift_id,
      'auto_posting_policy_version', v_policy.auto_posting_version,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
    );
  EXCEPTION
    WHEN query_canceled OR OTHERS THEN
      GET STACKED DIAGNOSTICS
        v_failed_sqlstate = RETURNED_SQLSTATE,
        v_failed_message = MESSAGE_TEXT;
  END;

  IF v_failed_sqlstate = '23514' THEN
    IF v_failed_message IN (
      'Pre-posted reversals exhaust gift balance.',
      'staged_gift_refunded_or_closed',
      'Unmatched pre-posted refund amount.'
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_refunded_or_closed',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    ELSIF v_failed_message = 'staged_gift_refund_reserved' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'refund_reserved',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    ELSIF v_failed_message = 'Posting waits for the open dispute.' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'dispute_reserved',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    ELSIF v_failed_message = 'staged_gift_deferred_event' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'deferred_event',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;
  END IF;

  v_lock_timeout := pg_catalog.current_setting('lock_timeout');
  v_deadline := pg_catalog.clock_timestamp() + LEAST(
    INTERVAL '3 seconds', NULLIF(v_lock_timeout::INTERVAL, INTERVAL '0')
  );

  <<recover>>
  BEGIN
    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    v_tenant_status := private.share_lock_tenant(p_tenant_id);

    IF (v_tenant_status = 'active') IS NOT TRUE THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'organization_inactive',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    SELECT cp.auto_posting_enabled,
           cp.auto_posting_version,
           cp.large_gift_threshold_cents
      INTO v_policy
      FROM public.contribution_approval_policies AS cp
     WHERE cp.tenant_id = p_tenant_id
       FOR SHARE;

    IF NOT FOUND OR v_policy.auto_posting_enabled IS NOT TRUE THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'auto_posting_off',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    v_count_only := v_failed_sqlstate IN ('40001', '40P01', '55P03', '57014') AND v_seen < 2;
    IF NOT v_count_only THEN
      PERFORM private.limit_auto_post_lock_wait(v_deadline);
      PERFORM 1
         FROM public.donations AS d
        WHERE d.tenant_id = p_tenant_id
          AND d.id = v_donation_id
          FOR NO KEY UPDATE;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    SELECT g.id,
           g.legal_entity_id,
           g.status
      INTO v_gift
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id
       FOR UPDATE;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    IF v_gift.status = 'posted'
       OR EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = p_tenant_id
            AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation_id)
       ) THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'already_posted',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    SELECT d.status, d.refund_amount INTO v_donation FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id AND d.id = v_donation_id;
    IF v_gift.status IN ('refunded', 'voided', 'failed') OR v_donation.status = 'refunded'
       OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT private.preposted_refund_matches(p_tenant_id,v_donation_id)) THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'refused', 'refusal', 'staged_gift_refunded_or_closed',
        'tenant_id', p_tenant_id, 'staged_gift_id', p_staged_gift_id);
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    IF EXISTS (
      SELECT 1
        FROM public.staged_gift_holds AS h
       WHERE h.tenant_id = p_tenant_id
         AND h.staged_gift_id = p_staged_gift_id
    ) THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', '[]'::JSONB,
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', private.auto_post_failed_runs(p_tenant_id, p_staged_gift_id),
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    v_answer := private.auto_post_refund_or_deferred(p_tenant_id, p_staged_gift_id, v_donation_id);
    IF v_answer IS NOT NULL THEN
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    v_failed_runs := private.count_auto_post_failure(
      p_tenant_id, p_staged_gift_id, v_seen, v_failed_sqlstate);

    IF v_count_only THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'failed',
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    INSERT INTO public.staged_gift_holds (
      tenant_id,
      staged_gift_id,
      donation_id,
      legal_entity_id,
      reason,
      details
    )
    VALUES (
      p_tenant_id,
      p_staged_gift_id,
      v_donation_id,
      v_gift.legal_entity_id,
      'auto_post_failed',
      pg_catalog.jsonb_build_object(
        'sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs
      )
    );

    v_now := pg_catalog.clock_timestamp();

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    UPDATE public.staged_gifts AS g
       SET review_reason = 'held',
           updated_at = v_now
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      p_tenant_id,
      NULL,
      'staged_gift_held',
      'staged_gift',
      p_staged_gift_id::TEXT,
      pg_catalog.jsonb_build_object(
        'held_by_mode', 'auto',
        'auto_posting_policy_version', v_policy.auto_posting_version,
        'reasons', pg_catalog.jsonb_build_array('auto_post_failed'),
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs
      )
    );

    v_answer := pg_catalog.jsonb_build_object(
      'outcome', 'held',
      'recorded', pg_catalog.jsonb_build_array('auto_post_failed'),
      'failed_sqlstate', v_failed_sqlstate,
      'failed_runs', v_failed_runs,
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END recover;

  PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, true);
  RETURN v_answer;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.approve_and_post_staged_gift(p_tenant_id uuid, p_staged_gift_id uuid, p_expected_updated_at timestamp with time zone, p_idempotency_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_reason TEXT;
  v_key TEXT;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_log RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_line_count BIGINT;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_net_by_line JSONB;
  v_net_total BIGINT;
  v_net_line_count BIGINT;
  v_snapshot_total BIGINT;
  v_snapshot_count BIGINT;
  v_snapshot_matched BOOLEAN;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
  v_workers UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_approve_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_expected_updated_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'staged_gift_approve_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
    'reason', v_reason
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
    'hex'
  );

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT d.id,
         d.status,
         d.amount,
         d.currency,
         d.legal_entity_id,
         d.payment_account_binding_id,
         d.provider_account_ref,
         d.livemode,
         d.stripe_payment_intent_id,
         d.is_anonymous,
         d.gift_date,
         d.created_at,
         d.refund_amount,
         d.site_id,
         d.entry_surface,
         d.source_code_id
    INTO v_donation
    FROM public.donations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT g.id,
         g.donation_id,
         g.donor_id,
         g.legal_entity_id,
         g.amount,
         g.currency,
         g.status,
         g.updated_at
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT l.id, l.action, l.actor_user_id, l.resource_id, l.command_payload, l.result_summary
    INTO v_log
    FROM public.crm_command_logs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.idempotency_key = v_key;

  IF FOUND THEN
    IF v_log.action IS DISTINCT FROM 'contributions.staged_gift.approve_and_post'
       OR v_log.actor_user_id IS DISTINCT FROM v_ctx.actor_id
       OR v_log.resource_id IS DISTINCT FROM p_staged_gift_id::TEXT
       OR v_log.command_payload IS DISTINCT FROM pg_catalog.jsonb_build_object('sha256', v_digest) THEN
      RAISE EXCEPTION 'approve_idempotency_key_conflict'
        USING ERRCODE = '23505';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id,
      'posted_gift_id', (v_log.result_summary ->> 'posted_gift_id')::UUID,
      'receipt_eligibility', v_log.result_summary ->> 'receipt_eligibility',
      'receipt_fact_id', NULLIF(v_log.result_summary ->> 'receipt_fact_id', '')::UUID,
      'receipt_number', NULLIF(v_log.result_summary ->> 'receipt_number', '')::BIGINT,
      'duplicate', true
    );
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status IN ('refunded', 'voided', 'failed')
     OR v_donation.status = 'refunded'
     OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT (
       v_donation.refund_amount<v_gift.amount AND v_donation.refund_amount=(
         SELECT COALESCE(sum(f.amount),0) FROM private.gift_refunds f WHERE f.tenant_id=v_ctx.tenant_id
          AND f.donation_id=v_donation.id AND f.state='confirmed' AND NOT f.posted))) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF v_donation.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'staged_gift_unpaid'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  IF v_gift.donor_id IS NULL THEN
    RAISE EXCEPTION 'staged_gift_donor_required'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.staged_gift_holds AS h
     WHERE h.tenant_id = v_ctx.tenant_id
       AND h.staged_gift_id = p_staged_gift_id
       AND h.resolved_at IS NULL
  ) THEN
    RAISE EXCEPTION 'staged_gift_held'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND (
         r.state = 'claimed'
         OR (
           r.state = 'finalized'
           AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
         )
       )
  ) THEN
    RAISE EXCEPTION 'staged_gift_refund_reserved'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND r.state = 'finalized'
       AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
       AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=r.tenant_id
         AND f.donation_id=r.donation_id AND f.account=v_donation.provider_account_ref AND f.livemode=v_donation.livemode
         AND f.refund_id=r.provider_reference_id AND f.amount=r.requested_amount AND f.state='confirmed'
         AND f.currency=v_gift.currency AND NOT f.posted AND r.provider_outcome->>'status' IN ('succeeded','local_update_failed'))
  ) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF (
    v_donation.stripe_payment_intent_id IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.processing_status NOT IN ('processed', 'ignored')
         AND e.provider_account_id = v_donation.provider_account_ref
         AND e.livemode = v_donation.livemode
         AND (
           e.event_type LIKE 'charge.refund%'
           OR e.event_type LIKE 'refund.%'
           OR e.event_type LIKE 'charge.dispute.%'
         )
         AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = v_donation.stripe_payment_intent_id
    )
  ) OR EXISTS (
    SELECT 1
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t
        ON t.id = l.task_id
       AND t.tenant_id = v_ctx.tenant_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = v_donation.id::TEXT
       AND t.issue_type = 'payment_event_deferred'
       AND t.status NOT IN ('resolved', 'closed', 'completed')
  ) THEN
    RAISE EXCEPTION 'staged_gift_deferred_event'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*),
         COALESCE(pg_catalog.sum(a.amount), 0),
         COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
    INTO v_line_count, v_line_total, v_fee_total
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id;

  IF v_line_count < 1 OR v_line_total <> v_gift.amount THEN
    RAISE EXCEPTION 'staged_gift_allocations_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
    INTO v_workers
    FROM (
      SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.staged_gift_id = p_staged_gift_id
    ) AS w
   WHERE w.missionary_id IS NOT NULL;

  PERFORM 1
     FROM public.parties AS p
    WHERE p.tenant_id = v_ctx.tenant_id
      AND p.id IN (
        SELECT m.party_id
          FROM public.missionaries AS m
         WHERE m.tenant_id = v_ctx.tenant_id
           AND m.id = ANY (v_workers)
      )
    ORDER BY p.id
      FOR SHARE OF p;

  SELECT le.legal_name, le.country_code, le.tax_id
    INTO v_entity
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = v_gift.legal_entity_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT dn.name, dn.address
    INTO v_donor
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = v_gift.donor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_entity.country_code IS DISTINCT FROM 'US' THEN
    v_eligibility := 'issuer_not_supported';
    v_ineligibility := 'issuer_not_supported';
  ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
    v_eligibility := 'issuer_tax_id_missing';
    v_ineligibility := 'issuer_tax_id_missing';
  ELSIF v_donor.name IS NULL OR pg_catalog.btrim(v_donor.name) = '' THEN
    v_eligibility := 'donor_legal_name_missing';
    v_ineligibility := 'donor_legal_name_missing';
  ELSE
    v_eligibility := 'eligible';
    v_ineligibility := NULL;
  END IF;

  v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  INSERT INTO public.posted_gifts (
    tenant_id,
    donation_id,
    staged_gift_id,
    source_occurrence_key,
    posting_kind,
    donor_id,
    legal_entity_id,
    payment_account_binding_id,
    is_anonymous,
    amount,
    fee_cover_amount_cents,
    currency,
    gift_date,
    site_id,
    entry_surface,
    source_code_id,
    recorded_outside_asym,
    import_batch_id,
    receipt_eligibility,
    receipt_ineligibility_reason,
    posted_by_mode,
    posted_by_user_id,
    posted_by_assignment_id,
    auto_posting_policy_version,
    posted_at
  )
  VALUES (
    v_ctx.tenant_id,
    v_donation.id,
    p_staged_gift_id,
    'donation:' || v_donation.id::TEXT,
    'online_intake',
    v_gift.donor_id,
    v_gift.legal_entity_id,
    v_donation.payment_account_binding_id,
    COALESCE(v_donation.is_anonymous, false),
    v_gift.amount,
    v_fee_total,
    v_gift.currency,
    v_gift_date,
    v_donation.site_id,
    v_donation.entry_surface,
    v_donation.source_code_id,
    false,
    NULL,
    v_eligibility,
    v_ineligibility,
    'human',
    v_ctx.actor_id,
    v_ctx.assignment_id,
    NULL,
    v_now
  )
  RETURNING id INTO v_posted_gift_id;

  INSERT INTO public.posted_gift_lines (
    tenant_id,
    posted_gift_id,
    legal_entity_id,
    currency,
    line_number,
    fund_id,
    missionary_id,
    is_fee_cover,
    amount
  )
  SELECT v_ctx.tenant_id,
         v_posted_gift_id,
         v_gift.legal_entity_id,
         v_gift.currency,
         a.line_number,
         a.fund_id,
         a.missionary_id,
         a.is_fee_cover,
         a.amount
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id
   ORDER BY a.line_number;

  SELECT pg_catalog.jsonb_object_agg(f.line_number::TEXT, f.net_amount_cents),
         COALESCE(pg_catalog.sum(f.net_amount_cents), 0),
         pg_catalog.count(*)
    INTO v_net_by_line, v_net_total, v_net_line_count
    FROM private.finalize_preposted_gift_effects(v_ctx.tenant_id, v_posted_gift_id) AS f;

  IF v_net_line_count < 1 OR v_net_total IS NULL OR v_net_total <= 0 THEN
    RAISE EXCEPTION 'Pre-posted reversals exhaust gift balance.'
      USING ERRCODE = '23514';
  END IF;

  v_receipt_fact_id := NULL;
  v_receipt_number := NULL;

  IF v_eligibility = 'eligible' THEN
    SELECT pg_catalog.jsonb_agg(
             x.item || pg_catalog.jsonb_build_object(
               'amount_cents',
               (v_net_by_line ->> (x.item ->> 'line_number'))::BIGINT
             )
             ORDER BY x.n
           ),
           pg_catalog.sum((v_net_by_line ->> (x.item ->> 'line_number'))::BIGINT),
           pg_catalog.count(*),
           pg_catalog.bool_and(v_net_by_line ? (x.item ->> 'line_number'))
      INTO v_lines_snapshot, v_snapshot_total, v_snapshot_count, v_snapshot_matched
      FROM pg_catalog.jsonb_array_elements(
             private.receipt_fact_lines(v_ctx.tenant_id, p_staged_gift_id)
           ) WITH ORDINALITY AS x(item, n);

    IF v_lines_snapshot IS NULL
       OR v_snapshot_matched IS NOT TRUE
       OR v_snapshot_count IS DISTINCT FROM v_net_line_count
       OR v_snapshot_total IS DISTINCT FROM v_net_total
       OR v_snapshot_total <= 0 THEN
      RAISE EXCEPTION 'Unbalanced initial receipt snapshot.'
        USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.legal_entity_receipt_sequences (
      tenant_id,
      legal_entity_id,
      next_number,
      updated_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_gift.legal_entity_id,
      2,
      v_now
    )
    ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
      SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
          updated_at = v_now
    RETURNING next_number - 1 INTO v_receipt_number;

    INSERT INTO public.gift_receipt_facts (
      tenant_id,
      posted_gift_id,
      legal_entity_id,
      donor_id,
      receipt_number,
      facts_version,
      fact_reason,
      donor_legal_name,
      donor_address,
      issuer_legal_name,
      issuer_country_code,
      issuer_tax_id,
      currency,
      gift_date,
      total_amount_cents,
      tax_deductible_amount_cents,
      lines_snapshot,
      issued_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_posted_gift_id,
      v_gift.legal_entity_id,
      v_gift.donor_id,
      v_receipt_number,
      1,
      'initial',
      pg_catalog.btrim(v_donor.name),
      v_donor.address,
      v_entity.legal_name,
      v_entity.country_code,
      v_entity.tax_id,
      v_gift.currency,
      v_gift_date,
      v_net_total,
      v_net_total,
      v_lines_snapshot,
      v_now
    )
    RETURNING id INTO v_receipt_fact_id;
  END IF;

  UPDATE public.staged_gifts AS g
     SET status = 'posted',
         posted_at = v_now,
         posted_by_profile_id = v_profile_id,
         reviewed_at = COALESCE(g.reviewed_at, v_now),
         reviewed_by_profile_id = COALESCE(g.reviewed_by_profile_id, v_profile_id),
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    idempotency_key,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.staged_gift.approve_and_post',
    'staged_gift',
    p_staged_gift_id::TEXT,
    v_key,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'posted_gift_id', v_posted_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
    )
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'staged_gift_posted',
    'posted_gift',
    v_posted_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'staged_gift_id', p_staged_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'posted_gift_id', v_posted_gift_id,
    'receipt_eligibility', v_eligibility,
    'receipt_fact_id', v_receipt_fact_id,
    'receipt_number', v_receipt_number,
    'duplicate', false
  );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP TRIGGER staged_gifts_finish_disputes ON public.staged_gifts;
DROP TRIGGER staged_gifts_finish_preposted_refunds ON public.staged_gifts;

COMMIT;
