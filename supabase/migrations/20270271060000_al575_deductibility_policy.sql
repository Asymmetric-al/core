-- EXPAND-EXCEPTION: Adds nullable columns, checks, functions and grants, and replaces private.donation_intake_lines_sealed() in place with the same signature, owner and grants; it still refuses every change the running release could make. The two REVOKE CREATE statements remove only this transaction's temporary CREATE grant on the tenant_guard schema, and the REVOKEs on the new functions only clear the default PUBLIC grant before the intended one. issue=AL-575
-- AL-575: the source answer to "what did the donor receive in return".
--
-- Phase 7 PRD A16 and B8. These are the facts that people may still change.
-- What a receipt states is frozen elsewhere, by #578. Nothing here reads or
-- writes a receipt or a posted gift.
--
-- 1. public.funds and public.donation_intake_lines get the same four columns:
--    deductibility_policy  fully_deductible, has_goods_services,
--                          non_deductible or in_kind; NULL means that nobody
--                          has answered at this level;
--    goods_services_fmv    the good-faith value of the goods or services, in
--                          whole minor units of the gift's currency;
--    quid_pro_quo          what the donor received, in a few words;
--    in_kind_description   the donated goods, described and never valued.
--    On a fund they answer for each gift to it. On a gift line they are
--    staff's answer for that line, which comes before the fund's.
-- 2. public.legal_entities.deductibility_policy is an issuer's default, and
--    the deductibility_policy key of public.tenants.org_settings is the
--    organization's. A default is fully_deductible or non_deductible: a value
--    or a description belongs to a fund or a line.
-- 3. private.donation_intake_lines_sealed() lets an update through when only
--    the four new columns differ. Every other change is still 23514.
-- 4. Three commands, each with a reason, a crm_command_logs row and an
--    audit_logs row: set_fund_deductibility, set_deductibility_default and
--    set_gift_line_deductibility. Two readers: deductibility_defaults and
--    gift_deductibility_inputs. A fund's answer, the defaults and their
--    reader need contributions.manage_settings, like every other fund command;
--    only administrators hold it. A gift's reader and the answer for one line
--    need contributions.apply_corrections, which Finance holds too.
--    The precedence itself is one pure function,
--    packages/api/src/receipts/deductibility.ts.
--
-- Nothing is backfilled. A fund or gift from before this file has no answer,
-- which the resolver counts as fully deductible and reports as unconfirmed.
--
-- Locks. This file never waits for a table while it holds another, so no live
-- giving command, which locks the tenant's row first and a fund later, is ever
-- the victim of a deadlock with it. It takes ACCESS EXCLUSIVE on
-- public.tenants, public.legal_entities, public.funds and
-- public.donation_intake_lines in one step, tenants first and each NOWAIT.
-- When one is in use, it lets go of all four, sleeps 0.10 to 0.25 seconds and
-- tries again, 40 times at most (about 4 to 10 seconds). Then it stops with
-- 55P03 al575_deductibility_busy, having changed nothing, and can be run
-- again. Once it holds them, reads and writes of the four tables wait until
-- COMMIT, which is short: each ADD COLUMN is nullable with no default, so
-- nothing is rewritten; the check on donation_intake_lines is NOT VALID, so
-- its rows, all NULL there, are not scanned; and the checks on the other three
-- scan those small tables once. lock_timeout = '5s' bounds any other lock.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first ALTER TABLE
-- (42701). This file has committed when this read-only check is true: SELECT
-- to_regprocedure('public.set_gift_line_deductibility(uuid,uuid,jsonb,text)')
-- IS NOT NULL. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270271060000.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.tenants IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.legal_entities IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.funds IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donation_intake_lines IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'al575_deductibility_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table 20270271060000 needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Run the migration again.';
      END IF;
      RAISE NOTICE 'al575_lock_retry try=%', v_try;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

ALTER TABLE public.funds
  ADD COLUMN deductibility_policy TEXT,
  ADD COLUMN goods_services_fmv BIGINT,
  ADD COLUMN quid_pro_quo TEXT,
  ADD COLUMN in_kind_description TEXT;

ALTER TABLE public.donation_intake_lines
  ADD COLUMN deductibility_policy TEXT,
  ADD COLUMN goods_services_fmv BIGINT,
  ADD COLUMN quid_pro_quo TEXT,
  ADD COLUMN in_kind_description TEXT;

ALTER TABLE public.legal_entities ADD COLUMN deductibility_policy TEXT;

ALTER TABLE public.funds
  ADD CONSTRAINT funds_deductibility_policy_check CHECK (
    deductibility_policy IN ('fully_deductible', 'has_goods_services', 'non_deductible', 'in_kind')
  ),
  ADD CONSTRAINT funds_deductibility_details_check CHECK (
    CASE deductibility_policy
      WHEN 'has_goods_services' THEN
        goods_services_fmv IS NOT NULL
        AND goods_services_fmv BETWEEN 1 AND 99999999
        AND quid_pro_quo IS NOT NULL
        AND pg_catalog.char_length(pg_catalog.btrim(quid_pro_quo)) BETWEEN 1 AND 200
        AND in_kind_description IS NULL
      WHEN 'in_kind' THEN
        in_kind_description IS NOT NULL
        AND pg_catalog.char_length(pg_catalog.btrim(in_kind_description)) BETWEEN 1 AND 200
        AND goods_services_fmv IS NULL
        AND quid_pro_quo IS NULL
      ELSE num_nonnulls(goods_services_fmv, quid_pro_quo, in_kind_description) = 0
    END
  );

ALTER TABLE public.donation_intake_lines
  ADD CONSTRAINT donation_intake_lines_deductibility_policy_check CHECK (
    deductibility_policy IN ('fully_deductible', 'has_goods_services', 'non_deductible', 'in_kind')
  ) NOT VALID,
  ADD CONSTRAINT donation_intake_lines_deductibility_details_check CHECK (
    CASE deductibility_policy
      WHEN 'has_goods_services' THEN
        goods_services_fmv IS NOT NULL
        AND goods_services_fmv BETWEEN 1 AND 99999999
        AND quid_pro_quo IS NOT NULL
        AND pg_catalog.char_length(pg_catalog.btrim(quid_pro_quo)) BETWEEN 1 AND 200
        AND in_kind_description IS NULL
      WHEN 'in_kind' THEN
        in_kind_description IS NOT NULL
        AND pg_catalog.char_length(pg_catalog.btrim(in_kind_description)) BETWEEN 1 AND 200
        AND goods_services_fmv IS NULL
        AND quid_pro_quo IS NULL
      ELSE num_nonnulls(goods_services_fmv, quid_pro_quo, in_kind_description) = 0
    END
  ) NOT VALID;

ALTER TABLE public.legal_entities
  ADD CONSTRAINT legal_entities_deductibility_policy_check CHECK (
    deductibility_policy IN ('fully_deductible', 'non_deductible')
  );

ALTER TABLE public.tenants
  ADD CONSTRAINT tenants_deductibility_policy_check CHECK (
    (org_settings ->> 'deductibility_policy') IN ('fully_deductible', 'non_deductible')
  );

COMMENT ON COLUMN public.funds.deductibility_policy IS
  'What the donor receives for a gift to this fund, as its tax effect; NULL until staff answer (AL-575).';
COMMENT ON COLUMN public.funds.goods_services_fmv IS
  'has_goods_services only: the good-faith value of what the donor receives, in whole minor units (AL-575).';
COMMENT ON COLUMN public.funds.quid_pro_quo IS
  'has_goods_services only: what the donor receives, in a few words (AL-575).';
COMMENT ON COLUMN public.funds.in_kind_description IS
  'in_kind only: the donated goods, described and never valued (AL-575).';
COMMENT ON COLUMN public.donation_intake_lines.deductibility_policy IS
  'Staff''s own answer for this gift line, before the fund''s; NULL when there is none. The source fact, never what a receipt froze (AL-575).';
COMMENT ON COLUMN public.donation_intake_lines.goods_services_fmv IS
  'has_goods_services only: the good-faith value of what the donor received, in whole minor units (AL-575).';
COMMENT ON COLUMN public.donation_intake_lines.quid_pro_quo IS
  'has_goods_services only: what the donor received, in a few words (AL-575).';
COMMENT ON COLUMN public.donation_intake_lines.in_kind_description IS
  'in_kind only: the donated goods, described and never valued (AL-575).';
COMMENT ON COLUMN public.legal_entities.deductibility_policy IS
  'The issuer''s default for a gift line that neither staff nor its fund answers; NULL until staff set it (AL-575).';

GRANT SELECT (deductibility_policy, goods_services_fmv, quid_pro_quo, in_kind_description),
      UPDATE (deductibility_policy, goods_services_fmv, quid_pro_quo, in_kind_description)
  ON public.funds TO tenant_guard;
GRANT UPDATE (deductibility_policy, goods_services_fmv, quid_pro_quo, in_kind_description)
  ON public.donation_intake_lines TO tenant_guard;
GRANT UPDATE (deductibility_policy) ON public.legal_entities TO tenant_guard;

INSERT INTO public.field_policies (
  record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category
)
VALUES
  ('funds', 'deductibility_policy', 'mission_control', NULL, TRUE, TRUE, FALSE, 'financial'),
  ('funds', 'deductibility_policy', 'donor', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'deductibility_policy', 'missionary', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'deductibility_policy', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'deductibility_policy', 'export', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'goods_services_fmv', 'mission_control', NULL, TRUE, TRUE, FALSE, 'financial'),
  ('funds', 'goods_services_fmv', 'donor', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'goods_services_fmv', 'missionary', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'goods_services_fmv', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'goods_services_fmv', 'export', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'quid_pro_quo', 'mission_control', NULL, TRUE, TRUE, FALSE, 'financial'),
  ('funds', 'quid_pro_quo', 'donor', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'quid_pro_quo', 'missionary', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'quid_pro_quo', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'quid_pro_quo', 'export', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'in_kind_description', 'mission_control', NULL, TRUE, TRUE, FALSE, 'financial'),
  ('funds', 'in_kind_description', 'donor', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'in_kind_description', 'missionary', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'in_kind_description', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('funds', 'in_kind_description', 'export', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('legal_entities', 'deductibility_policy', 'mission_control', NULL, TRUE, TRUE, FALSE, 'financial'),
  ('legal_entities', 'deductibility_policy', 'donor', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('legal_entities', 'deductibility_policy', 'missionary', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('legal_entities', 'deductibility_policy', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('legal_entities', 'deductibility_policy', 'export', NULL, FALSE, FALSE, FALSE, 'financial');

CREATE OR REPLACE FUNCTION private.donation_intake_lines_sealed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_open TEXT[] := ARRAY['deductibility_policy', 'goods_services_fmv', 'quid_pro_quo', 'in_kind_description'];
BEGIN
  IF TG_OP = 'UPDATE'
     AND pg_catalog.to_jsonb(NEW) - v_open = pg_catalog.to_jsonb(OLD) - v_open THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'donation_intake_lines_sealed'
    USING ERRCODE = '23514',
          DETAIL = 'An intake line is never deleted, and only what the donor received may change.';
END;
$$;

CREATE FUNCTION private.deductibility_answer(
  p_policy TEXT,
  p_goods_services_fmv BIGINT,
  p_quid_pro_quo TEXT,
  p_in_kind_description TEXT
)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN p_policy IS NOT NULL THEN
    pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'deductibility_policy', p_policy,
      'goods_services_fmv', p_goods_services_fmv,
      'quid_pro_quo', p_quid_pro_quo,
      'in_kind_description', p_in_kind_description
    ))
  END;
$$;

CREATE FUNCTION private.read_deductibility_answer(p_answer JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_policy TEXT;
  v_keys TEXT[];
  v_text_key TEXT;
  v_text TEXT;
  v_fmv BIGINT;
BEGIN
  IF p_answer IS NULL THEN
    RETURN NULL;
  END IF;

  IF pg_catalog.jsonb_typeof(p_answer) = 'object' THEN
    v_policy := p_answer ->> 'deductibility_policy';
    v_keys := CASE v_policy
      WHEN 'fully_deductible' THEN ARRAY['deductibility_policy']
      WHEN 'non_deductible' THEN ARRAY['deductibility_policy']
      WHEN 'has_goods_services' THEN ARRAY['deductibility_policy', 'goods_services_fmv', 'quid_pro_quo']
      WHEN 'in_kind' THEN ARRAY['deductibility_policy', 'in_kind_description']
    END;
  END IF;

  IF v_keys IS NULL OR NOT (p_answer ?& v_keys) OR p_answer - v_keys <> '{}'::JSONB THEN
    RAISE EXCEPTION 'deductibility_answer_invalid' USING ERRCODE = '22023';
  END IF;

  v_text_key := CASE v_policy
    WHEN 'has_goods_services' THEN 'quid_pro_quo'
    WHEN 'in_kind' THEN 'in_kind_description'
  END;

  IF v_text_key IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(p_answer -> v_text_key) = 'string' THEN
      v_text := private.normalize_fund_text(p_answer ->> v_text_key);
    END IF;
    IF (pg_catalog.char_length(v_text) BETWEEN 1 AND 200) IS NOT TRUE THEN
      RAISE EXCEPTION 'deductibility_answer_invalid' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_policy = 'has_goods_services' THEN
    IF pg_catalog.jsonb_typeof(p_answer -> 'goods_services_fmv') = 'number'
       AND (p_answer ->> 'goods_services_fmv') ~ '^[1-9][0-9]{0,7}$' THEN
      v_fmv := (p_answer ->> 'goods_services_fmv')::BIGINT;
    ELSE
      RAISE EXCEPTION 'deductibility_answer_invalid' USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN private.deductibility_answer(
    v_policy,
    v_fmv,
    CASE WHEN v_policy = 'has_goods_services' THEN v_text END,
    CASE WHEN v_policy = 'in_kind' THEN v_text END
  );
END;
$$;

CREATE FUNCTION private.read_deductibility_reason(p_reason TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_reason TEXT := private.normalize_fund_text(p_reason);
BEGIN
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'deductibility_reason_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A reason of 3 to 500 characters is required.';
  END IF;
  RETURN v_reason;
END;
$$;

-- tenant_guard holds no privilege on public.tenants, so these two reach the
-- one key of the tenant the command entered.
CREATE FUNCTION private.tenant_deductibility_default(p_tenant_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT t.org_settings ->> 'deductibility_policy'
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     AND p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', true);
$$;

CREATE FUNCTION private.set_tenant_deductibility_default(p_tenant_id UUID, p_policy TEXT)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_previous TEXT;
BEGIN
  SELECT t.org_settings ->> 'deductibility_policy'
    INTO v_previous
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     AND p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', true)
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  UPDATE public.tenants AS t
     SET org_settings = CASE
           WHEN p_policy IS NULL THEN COALESCE(t.org_settings, '{}'::JSONB) - 'deductibility_policy'
           ELSE COALESCE(t.org_settings, '{}'::JSONB)
                || pg_catalog.jsonb_build_object('deductibility_policy', p_policy)
         END,
         updated_at = pg_catalog.clock_timestamp()
   WHERE t.id = p_tenant_id;

  RETURN v_previous;
END;
$$;

CREATE FUNCTION private.log_deductibility(
  p_ctx tenant_guard.command_context,
  p_action TEXT,
  p_resource_type TEXT,
  p_resource_id UUID,
  p_details JSONB
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.crm_command_logs (
    tenant_id, actor_user_id, actor_profile_id, action, resource_type, resource_id,
    status, command_payload, result_summary
  )
  VALUES (
    p_ctx.tenant_id,
    p_ctx.actor_id,
    private.caller_profile_id(),
    'contributions.' || p_action,
    p_resource_type,
    p_resource_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(p_details::TEXT, 'UTF8')), 'hex')),
    pg_catalog.jsonb_build_object('before', p_details -> 'before', 'after', p_details -> 'after')
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_ctx.tenant_id,
    p_ctx.actor_id,
    p_action,
    p_resource_type,
    p_resource_id::TEXT,
    p_details || pg_catalog.jsonb_build_object('assignment_id', p_ctx.assignment_id)
  );
END;
$$;

ALTER FUNCTION private.deductibility_answer(TEXT, BIGINT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION private.read_deductibility_answer(JSONB) OWNER TO postgres;
ALTER FUNCTION private.read_deductibility_reason(TEXT) OWNER TO postgres;
ALTER FUNCTION private.tenant_deductibility_default(UUID) OWNER TO postgres;
ALTER FUNCTION private.set_tenant_deductibility_default(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION private.log_deductibility(tenant_guard.command_context, TEXT, TEXT, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.deductibility_answer(TEXT, BIGINT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.read_deductibility_answer(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.read_deductibility_reason(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.tenant_deductibility_default(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.set_tenant_deductibility_default(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.log_deductibility(tenant_guard.command_context, TEXT, TEXT, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.deductibility_answer(TEXT, BIGINT, TEXT, TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.read_deductibility_answer(JSONB) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.read_deductibility_reason(TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.tenant_deductibility_default(UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.set_tenant_deductibility_default(UUID, TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.log_deductibility(tenant_guard.command_context, TEXT, TEXT, UUID, JSONB) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_fund_deductibility(
  p_tenant_id UUID,
  p_fund_id UUID,
  p_answer JSONB,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_answer JSONB;
  v_reason TEXT;
  v_before JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.manage_settings');
  v_answer := private.read_deductibility_answer(p_answer);
  v_reason := private.read_deductibility_reason(p_reason);

  SELECT private.deductibility_answer(
           f.deductibility_policy, f.goods_services_fmv, f.quid_pro_quo, f.in_kind_description)
    INTO v_before
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id
     AND f.system_purpose IS NULL
     AND NOT f.is_reserved_fee_cover
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fund_not_found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.funds AS f
     SET deductibility_policy = v_answer ->> 'deductibility_policy',
         goods_services_fmv = (v_answer ->> 'goods_services_fmv')::BIGINT,
         quid_pro_quo = v_answer ->> 'quid_pro_quo',
         in_kind_description = v_answer ->> 'in_kind_description',
         updated_at = pg_catalog.clock_timestamp()
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id;

  PERFORM private.log_deductibility(
    v_ctx, 'fund_deductibility_set', 'fund', p_fund_id,
    pg_catalog.jsonb_build_object('before', v_before, 'after', v_answer, 'reason', v_reason));

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_ctx.tenant_id, 'fund_id', p_fund_id, 'answer', v_answer);
END;
$$;

CREATE FUNCTION tenant_guard.set_deductibility_default(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_policy TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_before TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');
  v_reason := private.read_deductibility_reason(p_reason);
  IF p_policy NOT IN ('fully_deductible', 'non_deductible') THEN
    RAISE EXCEPTION 'deductibility_answer_invalid' USING ERRCODE = '22023';
  END IF;

  -- The organization's row is locked for the change before the authority check
  -- takes its shared lock on the same row, so two such changes queue instead
  -- of deadlocking. A refused authority check undoes the change.
  IF p_legal_entity_id IS NULL THEN
    v_before := private.set_tenant_deductibility_default(v_ctx.tenant_id, p_policy);
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.manage_settings');

  IF p_legal_entity_id IS NOT NULL THEN
    SELECT le.deductibility_policy
      INTO v_before
      FROM public.legal_entities AS le
     WHERE le.tenant_id = v_ctx.tenant_id
       AND le.id = p_legal_entity_id
       FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'legal_entity_not_found' USING ERRCODE = 'P0002';
    END IF;

    UPDATE public.legal_entities AS le
       SET deductibility_policy = p_policy
     WHERE le.tenant_id = v_ctx.tenant_id
       AND le.id = p_legal_entity_id;
  END IF;

  PERFORM private.log_deductibility(
    v_ctx,
    'deductibility_default_set',
    CASE WHEN p_legal_entity_id IS NULL THEN 'tenant' ELSE 'legal_entity' END,
    COALESCE(p_legal_entity_id, v_ctx.tenant_id),
    pg_catalog.jsonb_build_object('before', v_before, 'after', p_policy, 'reason', v_reason));

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'deductibility_policy', p_policy);
END;
$$;

CREATE FUNCTION tenant_guard.deductibility_defaults(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');

  RETURN pg_catalog.jsonb_build_object(
    'tenant_default', private.tenant_deductibility_default(v_ctx.tenant_id),
    'legal_entities', (
      SELECT COALESCE(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'id', le.id,
                   'name', le.legal_name,
                   'currency', le.currency,
                   'deductibility_policy', le.deductibility_policy
                 )
                 ORDER BY le.created_at, le.id
               ),
               '[]'::JSONB
             )
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id
    )
  );
END;
$$;

CREATE FUNCTION tenant_guard.set_gift_line_deductibility(
  p_tenant_id UUID,
  p_line_id UUID,
  p_answer JSONB,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_answer JSONB;
  v_reason TEXT;
  v_before JSONB;
  v_donation UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.apply_corrections');
  v_answer := private.read_deductibility_answer(p_answer);
  v_reason := private.read_deductibility_reason(p_reason);

  SELECT l.donation_id,
         private.deductibility_answer(
           l.deductibility_policy, l.goods_services_fmv, l.quid_pro_quo, l.in_kind_description)
    INTO v_donation, v_before
    FROM public.donation_intake_lines AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.id = p_line_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'gift_line_not_found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.donation_intake_lines AS l
     SET deductibility_policy = v_answer ->> 'deductibility_policy',
         goods_services_fmv = (v_answer ->> 'goods_services_fmv')::BIGINT,
         quid_pro_quo = v_answer ->> 'quid_pro_quo',
         in_kind_description = v_answer ->> 'in_kind_description'
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.id = p_line_id;

  PERFORM private.log_deductibility(
    v_ctx, 'gift_line_deductibility_set', 'donation_intake_line', p_line_id,
    pg_catalog.jsonb_build_object(
      'donation_id', v_donation, 'before', v_before, 'after', v_answer, 'reason', v_reason));

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_ctx.tenant_id, 'line_id', p_line_id, 'donation_id', v_donation, 'answer', v_answer);
END;
$$;

CREATE FUNCTION tenant_guard.gift_deductibility_inputs(p_tenant_id UUID, p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_result JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

  SELECT pg_catalog.jsonb_build_object(
           'currency', le.currency,
           'legal_entity_default', le.deductibility_policy,
           'tenant_default', private.tenant_deductibility_default(v_ctx.tenant_id),
           'lines', pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'line_id', l.id,
               'line_number', l.line_number,
               'amount', l.amount,
               'is_fee_cover', l.is_fee_cover,
               'designation_name', COALESCE(
                 f.name, private.worker_public_name_in_tenant(v_ctx.tenant_id, l.missionary_id)),
               'override', private.deductibility_answer(
                 l.deductibility_policy, l.goods_services_fmv, l.quid_pro_quo, l.in_kind_description),
               'fund', CASE WHEN f.id IS NOT NULL THEN
                 pg_catalog.jsonb_build_object(
                   'id', f.id,
                   'answer', private.deductibility_answer(
                     f.deductibility_policy, f.goods_services_fmv, f.quid_pro_quo, f.in_kind_description)
                 )
               END
             )
             ORDER BY l.line_number
           )
         )
    INTO v_result
    FROM public.donation_intake_lines AS l
    JOIN public.legal_entities AS le
      ON le.tenant_id = l.tenant_id
     AND le.id = l.legal_entity_id
    LEFT JOIN public.funds AS f
      ON f.tenant_id = l.tenant_id
     AND f.id = l.fund_id
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.donation_id = p_donation_id
   GROUP BY le.id;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'gift_lines_not_found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.set_fund_deductibility(UUID, UUID, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.set_deductibility_default(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.deductibility_defaults(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.set_gift_line_deductibility(UUID, UUID, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.gift_deductibility_inputs(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_fund_deductibility(UUID, UUID, JSONB, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.set_deductibility_default(UUID, UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.deductibility_defaults(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.set_gift_line_deductibility(UUID, UUID, JSONB, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.gift_deductibility_inputs(UUID, UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_fund_deductibility(
  p_tenant_id UUID, p_fund_id UUID, p_answer JSONB, p_reason TEXT
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.set_fund_deductibility(p_tenant_id, p_fund_id, p_answer, p_reason);
$$;

CREATE FUNCTION public.set_deductibility_default(
  p_tenant_id UUID, p_legal_entity_id UUID, p_policy TEXT, p_reason TEXT
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.set_deductibility_default(p_tenant_id, p_legal_entity_id, p_policy, p_reason);
$$;

CREATE FUNCTION public.deductibility_defaults(p_tenant_id UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.deductibility_defaults(p_tenant_id);
$$;

CREATE FUNCTION public.set_gift_line_deductibility(
  p_tenant_id UUID, p_line_id UUID, p_answer JSONB, p_reason TEXT
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.set_gift_line_deductibility(p_tenant_id, p_line_id, p_answer, p_reason);
$$;

CREATE FUNCTION public.gift_deductibility_inputs(p_tenant_id UUID, p_donation_id UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.gift_deductibility_inputs(p_tenant_id, p_donation_id);
$$;

ALTER FUNCTION public.set_fund_deductibility(UUID, UUID, JSONB, TEXT) OWNER TO postgres;
ALTER FUNCTION public.set_deductibility_default(UUID, UUID, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.deductibility_defaults(UUID) OWNER TO postgres;
ALTER FUNCTION public.set_gift_line_deductibility(UUID, UUID, JSONB, TEXT) OWNER TO postgres;
ALTER FUNCTION public.gift_deductibility_inputs(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_fund_deductibility(UUID, UUID, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_deductibility_default(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.deductibility_defaults(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_gift_line_deductibility(UUID, UUID, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.gift_deductibility_inputs(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_fund_deductibility(UUID, UUID, JSONB, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_deductibility_default(UUID, UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.deductibility_defaults(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_gift_line_deductibility(UUID, UUID, JSONB, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.gift_deductibility_inputs(UUID, UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
