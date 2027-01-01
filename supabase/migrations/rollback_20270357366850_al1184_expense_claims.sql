-- Rollback of 20270357366850_al1184_expense_claims.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the
-- newest applied and after the application that calls these functions is
-- rolled back. It refuses once a person has saved an expense, and for a role
-- that row security would keep from seeing one.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $order$
BEGIN
  IF pg_catalog.to_regclass('private.expense_decisions') IS NOT NULL
     OR COALESCE((SELECT pg_catalog.strpos(p.prosrc, 'previous_submission') > 0
                     FROM pg_catalog.pg_proc AS p
                    WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.read_own_expenses(uuid,uuid,boolean)')), FALSE)
     OR pg_catalog.to_regprocedure('private.own_expense_is_readable(uuid,uuid,uuid,bigint)') IS NOT NULL
     OR pg_catalog.to_regclass('private.reimbursement_packages') IS NOT NULL
     OR COALESCE((SELECT pg_catalog.strpos(p.prosrc, 'private.field_command_reused(') > 0
                     FROM pg_catalog.pg_proc AS p
                    WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)')), FALSE)
     OR pg_catalog.to_regprocedure('authz.caller_support_assignment_ids()') IS NOT NULL
     OR pg_catalog.to_regclass('private.expense_card_findings') IS NOT NULL THEN
    RAISE EXCEPTION 'later_expense_migrations_applied'
      USING ERRCODE = '55000', HINT = 'Undo 20270357366857, 20270357366856, 20270357366855, 20270357366854, 20270357366853, 20270357366852 and 20270357366851 first.';
  END IF;
END;
$order$;

SET LOCAL row_security = off;

LOCK TABLE private.expense_claims IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.expense_claims) THEN
    RAISE EXCEPTION 'The expense tables hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;
SET LOCAL row_security = on;

DO $patch$
DECLARE
  v_old CONSTANT TEXT := $old$      ('missionary_support', 'field_accounts.view_own'),
      ('missionary_support', 'expenses.submit_own')
  )$old$;
  v_new CONSTANT TEXT := $new$      ('missionary_support', 'field_accounts.view_own')
  )$new$;
  v_definition TEXT;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);

  IF pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
     <> pg_catalog.length(v_old) THEN
    RAISE EXCEPTION 'Unexpected definition of authz.assignment_capabilities(uuid)';
  END IF;

  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END;
$patch$;

DO $patch$
DECLARE
  v_old CONSTANT TEXT := $old$               JOIN public.account_links AS reviewer
                 ON reviewer.tenant_id = m.tenant_id
                AND reviewer.user_id = ANY (ARRAY(
                  SELECT pg_catalog.unnest(private.person_logins(own.user_id))
                    FROM authz.memberships AS own
                   WHERE own.tenant_id = p_tenant_id
                     AND own.id = p_assignment_id
                ))
$old$;
  v_new CONSTANT TEXT := $new$               JOIN public.account_links AS reviewer
                 ON reviewer.tenant_id = m.tenant_id
                AND reviewer.user_id = ANY (private.person_logins(m.user_id))
$new$;
  v_definition TEXT;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef('private.expense_reviewer_problem(uuid,uuid,uuid)'::REGPROCEDURE);

  IF pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
     <> pg_catalog.length(v_old) THEN
    RAISE EXCEPTION 'Unexpected definition of private.expense_reviewer_problem(uuid,uuid,uuid)';
  END IF;

  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END;
$patch$;

DROP FUNCTION public.read_submitted_expenses(UUID, UUID);
DROP FUNCTION public.close_expense_draft(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION public.submit_expense_claim(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION public.save_expense_claim(UUID, UUID, BIGINT, UUID, DATE, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID);
DROP FUNCTION public.read_own_expenses(UUID, UUID, BOOLEAN);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_submitted_expenses(UUID, UUID);
DROP FUNCTION tenant_guard.close_expense_draft(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.submit_expense_claim(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.save_expense_claim(UUID, UUID, BIGINT, UUID, DATE, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID);
DROP FUNCTION tenant_guard.read_own_expenses(UUID, UUID, BOOLEAN);
RESET ROLE;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  v_old CONSTANT TEXT := $old$            FROM pg_catalog.unnest(private.person_logins(m.user_id)) AS login(user_id)
            JOIN public.account_links AS al
              ON al.tenant_id = m.tenant_id
             AND al.user_id = login.user_id
            JOIN public.parties AS record
              ON record.tenant_id = al.tenant_id
             AND record.id = al.party_id
$old$;
  v_new CONSTANT TEXT := $new$            FROM public.account_links AS al
            JOIN public.parties AS record
              ON record.tenant_id = al.tenant_id
             AND record.id = al.party_id
           WHERE al.tenant_id = m.tenant_id
             AND al.user_id = ANY (private.person_logins(m.user_id))
$new$;
  v_definition TEXT;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef('tenant_guard.read_expense_program(uuid,uuid)'::REGPROCEDURE);

  IF pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
     <> pg_catalog.length(v_old) THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.read_expense_program(uuid,uuid)';
  END IF;

  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END;
$patch$;

DO $patch$
DECLARE
  v_old CONSTANT TEXT := $old$  PERFORM private.share_lock_tenant(v_ctx.tenant_id);
  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND m.id IN (v_ctx.assignment_id, p_reviewer_id)
    ORDER BY m.id
      FOR SHARE;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.manage_program');
  IF p_state = 'on' THEN
$old$;
  v_new CONSTANT TEXT := $new$  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.manage_program');
  IF p_state = 'on' THEN
$new$;
  v_definition TEXT;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef('tenant_guard.save_expense_program(uuid,uuid,bigint,text,date,uuid,text,text,uuid,uuid)'::REGPROCEDURE);

  IF pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
     <> pg_catalog.length(v_old) THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.save_expense_program';
  END IF;

  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END;
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
DROP FUNCTION private.expense_decision(UUID, UUID, BIGINT);
DROP FUNCTION private.expense_claim_end(UUID, UUID);
DROP FUNCTION private.expense_claimant_assignments(UUID, UUID);
DROP TABLE private.expense_draft_closures;
DROP TABLE private.expense_submissions;
DROP TABLE private.expense_claim_items;
DROP TABLE private.expense_claim_versions;
DROP TABLE private.expense_claims;
DROP FUNCTION private.check_expense_claim_items();

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
