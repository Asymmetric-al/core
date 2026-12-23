-- EXPAND-EXCEPTION: Adds one column with its checks, trigger, functions and grants. A fund the running release inserts gets its code from the trigger, so nothing it does is refused. The REVOKE CREATE statement removes only this transaction's temporary CREATE grant on the tenant_guard schema, and the REVOKEs on the new functions only clear the default PUBLIC grant before the intended one. issue=AL-696
-- AL-696: every fund has a stable code.
--
-- The fund ID, or the ministry assignment ID, is what Phase 13 calls the
-- Designation. The code is its readable, stable name. public.funds stays the
-- one list of funds.
--
-- 1. public.funds.fund_code: 1 to 64 of a-z 0-9 . _ : - with a letter or digit
--    first, so a spreadsheet never reads it as a formula. Unique inside an
--    organization, and never NULL.
-- 2. private.funds_default_fund_code() gives a new fund the code 'fund-' and
--    the 32 hex digits of its own ID, whoever inserts it. The whole ID is
--    used, so two IDs that start alike still get two codes, and neither the
--    fund's name nor its worker's name can be in it. Existing funds get the
--    same code here.
-- 3. tenant_guard.set_organization_fund_code() lets staff with
--    contributions.manage_settings choose the code of an organization fund,
--    until private.fund_code_is_fixed() is true: the fund has money history,
--    or a correction of a posted gift names it. The second part is needed
--    because private.fund_has_money_history() does not read
--    posted_gift_successors. A code in a record must keep its meaning.
-- 4. private.fund_code_names_worker() refuses a code with the name of a worker
--    whose name is withheld. It reads the names the publish check reads, and
--    compares them without separators, because a code has no spaces.
--    private.party_alias_problem() does not fit: it compares one worker's
--    alias with that worker's own legal name. A code that is taken, that has
--    the form of another fund's first code, or that names such a worker gets
--    one answer, so the refusal does not say that the worker exists.
-- 5. tenant_guard.organization_fund_fixed_codes() lists the organization funds
--    whose code can no longer change, for the Funds page.
--
-- Locks. The only lock on a table people use is ACCESS EXCLUSIVE on
-- public.funds, taken first and NOWAIT, so no live transaction queues behind
-- this file while it waits. When the table is in use, the file sleeps 0.10 to
-- 0.25 seconds and tries again, 40 times at most (about 4 to 10 seconds). Then
-- it stops with 55P03 al696_fund_code_busy, having changed nothing, and can be
-- run again. Once it holds the lock, reads and writes of funds wait until
-- COMMIT: one update, one index and one check over a small table.
-- lock_timeout = '5s' bounds any other lock.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first ALTER TABLE
-- (42701). This file has committed when this read-only check is true: SELECT
-- to_regprocedure('public.set_organization_fund_code(uuid,uuid,text)') IS NOT
-- NULL. Then follow docs/ops/release-job.md, "If the migration committed but
-- its ledger row is missing", with this check and this file's version,
-- 20270313010000.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.funds IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'al696_fund_code_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held public.funds on each of 40 tries; 20270313010000 holds no lock and changed nothing.',
                HINT = 'Run the migration again.';
      END IF;
      RAISE NOTICE 'al696_lock_retry try=%', v_try;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

ALTER TABLE public.funds ADD COLUMN fund_code TEXT;

UPDATE public.funds
   SET fund_code = 'fund-' || pg_catalog.replace(id::TEXT, '-', '');

ALTER TABLE public.funds
  ALTER COLUMN fund_code SET NOT NULL,
  ADD CONSTRAINT funds_fund_code_check
    CHECK (fund_code COLLATE "C" ~ '^[a-z0-9][a-z0-9._:-]{0,63}$'),
  ADD CONSTRAINT funds_tenant_fund_code_key UNIQUE (tenant_id, fund_code);

COMMENT ON COLUMN public.funds.fund_code IS
  'The fund''s readable, stable name, unique in its organization. Starts as fund- and the fund''s own ID; staff may choose another for an organization fund until a gift or monthly sign-up names it. Never shown to donors (AL-696).';

CREATE FUNCTION private.funds_default_fund_code()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW.fund_code IS NULL THEN
    NEW.fund_code := 'fund-' || pg_catalog.replace(NEW.id::TEXT, '-', '');
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.funds_default_fund_code() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.funds_default_fund_code()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER funds_default_fund_code
  BEFORE INSERT ON public.funds
  FOR EACH ROW
  EXECUTE FUNCTION private.funds_default_fund_code();

GRANT SELECT (fund_code), UPDATE (fund_code) ON public.funds TO tenant_guard;

INSERT INTO public.field_policies (
  record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category
)
VALUES
  ('funds', 'fund_code', 'mission_control', NULL, TRUE, TRUE, FALSE, 'internal'),
  ('funds', 'fund_code', 'donor', NULL, FALSE, FALSE, FALSE, 'internal'),
  ('funds', 'fund_code', 'missionary', NULL, FALSE, FALSE, FALSE, 'internal'),
  ('funds', 'fund_code', 'public', NULL, FALSE, FALSE, FALSE, 'internal'),
  ('funds', 'fund_code', 'export', NULL, FALSE, FALSE, FALSE, 'internal');

CREATE FUNCTION private.fund_code_is_fixed(p_tenant_id UUID, p_fund_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  RETURN private.fund_has_money_history(p_tenant_id, p_fund_id)
      OR EXISTS (
           SELECT 1
             FROM public.posted_gift_successors AS s
            WHERE s.tenant_id = p_tenant_id
              AND s.fund_id = p_fund_id
         );
END;
$$;

CREATE FUNCTION private.fund_code_names_worker(p_tenant_id UUID, p_fund_code TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_words TEXT := private.fold_name_for_screening(p_fund_code);
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM pg_catalog.unnest(private.withheld_folded_names_for_parties(p_tenant_id, NULL)) AS withheld(name)
     WHERE pg_catalog.strpos(
             pg_catalog.replace(v_words, ' ', ''),
             pg_catalog.translate(withheld.name, ' -', '')
           ) > 0
  ) OR EXISTS (
    -- The publish check leaves out a name of one word, and a legal name in
    -- another order. Both are refused here when every word is in the code:
    -- as a word of its own, or, from four characters on, joined to other text.
    -- An alias may be used, unless the worker is not to be published at all.
    SELECT 1
      FROM public.parties AS p
     CROSS JOIN LATERAL (
       SELECT r.legal_name
         FROM private.party_restricted AS r
        WHERE r.tenant_id = p.tenant_id
          AND r.party_id = p.id
       UNION ALL
       SELECT p.display_name
        WHERE p.do_not_publish
           OR private.fold_name_for_screening(p.display_name)
                IS DISTINCT FROM private.fold_name_for_screening(p.public_alias)
       UNION ALL
       SELECT p.public_alias
        WHERE p.do_not_publish
     ) AS kept (name)
     CROSS JOIN LATERAL (SELECT private.fold_name_for_screening(kept.name) AS name) AS withheld
     WHERE p.tenant_id = p_tenant_id
       AND (p.do_not_publish OR p.security_level IN ('restricted', 'high_risk'))
       AND withheld.name <> ''
       AND NOT EXISTS (
         SELECT 1
           FROM pg_catalog.unnest(pg_catalog.string_to_array(withheld.name, ' ')) AS part(word)
          WHERE NOT (
            part.word = ANY (pg_catalog.string_to_array(v_words, ' '))
            OR (pg_catalog.length(part.word) >= 4
                AND pg_catalog.strpos(pg_catalog.replace(v_words, ' ', ''), part.word) > 0)
          )
       )
  );
END;
$$;

ALTER FUNCTION private.fund_code_is_fixed(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.fund_code_names_worker(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.fund_code_is_fixed(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.fund_code_names_worker(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.fund_code_is_fixed(UUID, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.fund_code_names_worker(UUID, TEXT) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_organization_fund_code(
  p_tenant_id UUID,
  p_fund_id UUID,
  p_fund_code TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_fund RECORD;
  v_own_default TEXT;
  v_unavailable BOOLEAN;
  v_before JSONB;
  v_after JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.manage_settings');

  IF (p_fund_code COLLATE "C" ~ '^[a-z0-9][a-z0-9._:-]{0,63}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'A fund code is 1 to 64 lowercase letters, numbers, dots, underscores, colons or hyphens, and starts with a letter or number.'
      USING ERRCODE = '22023',
            HINT = 'fund_code_invalid';
  END IF;

  SELECT f.id, f.fund_kind, f.is_reserved_fee_cover, f.fund_code
    INTO v_fund
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fund_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_fund.fund_kind IS DISTINCT FROM 'organization' OR v_fund.is_reserved_fee_cover THEN
    RAISE EXCEPTION 'fund_not_organization' USING ERRCODE = '23514';
  END IF;

  IF v_fund.fund_code = p_fund_code THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', v_ctx.tenant_id, 'id', v_fund.id, 'fund_code', p_fund_code, 'changed', false);
  END IF;

  IF private.fund_code_is_fixed(v_ctx.tenant_id, v_fund.id) THEN
    RAISE EXCEPTION 'A gift or monthly sign-up already names this fund, so its code can no longer change.'
      USING ERRCODE = '23514',
            HINT = 'fund_code_fixed';
  END IF;

  -- A code in the form of a default belongs to the fund with that ID, also when
  -- that fund does not exist yet.
  v_own_default := 'fund-' || pg_catalog.replace(v_fund.id::TEXT, '-', '');
  v_unavailable := p_fund_code <> v_own_default
    AND (p_fund_code ~ '^fund-[0-9a-f]{32}$'
         OR private.fund_code_names_worker(v_ctx.tenant_id, p_fund_code));

  IF NOT v_unavailable THEN
    BEGIN
      UPDATE public.funds AS f
         SET fund_code = p_fund_code,
             updated_at = pg_catalog.clock_timestamp()
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.id = v_fund.id;
    EXCEPTION WHEN unique_violation THEN
      v_unavailable := true;
    END;
  END IF;

  -- One answer for a taken code, a reserved form and a withheld name: a
  -- separate one would tell staff who typed a name that such a worker exists.
  IF v_unavailable THEN
    RAISE EXCEPTION 'This code is not available. Choose another one.'
      USING ERRCODE = '23514',
            HINT = 'fund_code_unavailable';
  END IF;

  v_before := pg_catalog.jsonb_build_object('fund_code', v_fund.fund_code);
  v_after := pg_catalog.jsonb_build_object('fund_code', p_fund_code);

  INSERT INTO public.crm_command_logs (
    tenant_id, actor_user_id, actor_profile_id, action, resource_type, resource_id,
    status, command_payload, result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    private.caller_profile_id(),
    'contributions.organization_fund.set_code',
    'fund',
    v_fund.id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(
        pg_catalog.jsonb_build_object('fund_id', v_fund.id, 'fund_code', p_fund_code)::TEXT, 'UTF8')), 'hex')),
    pg_catalog.jsonb_build_object('before', v_before, 'after', v_after)
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'organization_fund_code_changed',
    'fund',
    v_fund.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', v_fund.id,
      'before', v_before,
      'after', v_after
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_ctx.tenant_id, 'id', v_fund.id, 'fund_code', p_fund_code, 'changed', true);
END;
$$;

CREATE FUNCTION tenant_guard.organization_fund_fixed_codes(p_tenant_id UUID)
RETURNS UUID[]
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');

  RETURN ARRAY(
    SELECT f.id
      FROM public.funds AS f
     WHERE f.tenant_id = v_ctx.tenant_id
       AND f.fund_kind = 'organization'
       AND private.fund_code_is_fixed(v_ctx.tenant_id, f.id)
     ORDER BY f.id
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.set_organization_fund_code(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.organization_fund_fixed_codes(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_organization_fund_code(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.organization_fund_fixed_codes(UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_organization_fund_code(p_tenant_id UUID, p_fund_id UUID, p_fund_code TEXT)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.set_organization_fund_code(p_tenant_id, p_fund_id, p_fund_code);
$$;

CREATE FUNCTION public.organization_fund_fixed_codes(p_tenant_id UUID)
RETURNS UUID[] LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.organization_fund_fixed_codes(p_tenant_id);
$$;

ALTER FUNCTION public.set_organization_fund_code(UUID, UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.organization_fund_fixed_codes(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_organization_fund_code(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.organization_fund_fixed_codes(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_organization_fund_code(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.organization_fund_fixed_codes(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
