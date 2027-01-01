-- Rollback of 20270357366806_al3702_opening_ends_by_date.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied and
-- after the application that asks what a last day does is rolled back. It refuses while an
-- entry exists, because a release may rest on the day alone. What the lines of a package say
-- stays saved, and is read again when the migration comes back.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.database_identity()') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366840 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold entries; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DO $change$
DECLARE
  change RECORD;
  v_text TEXT;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    (1, 'private.native_restriction_ends(uuid,uuid,bigint)',
$old$              WHEN l.ends_on IS NOT NULL AND l.date_alone THEN 'date'
              WHEN l.ends_on IS NOT NULL THEN 'purpose_and_date'
$old$,
$new$              WHEN l.ends_on IS NOT NULL THEN 'purpose_and_date'
$new$),
    (2, 'private.native_package_findings(uuid,uuid,jsonb,jsonb)',
$old$             WHEN c.ends_on IS NOT NULL AND c.date_alone IS NULL THEN 'date_effect_missing'
             WHEN c.date_alone AND c.ends_on IS NULL THEN 'duration_missing'
             WHEN c.date_alone AND c.ends_on < c.opening_date THEN 'restriction_ended'
$old$,
$new$             WHEN c.ends_on < c.opening_date THEN 'restriction_ended'
$new$),
    (3, 'private.native_package_problem(jsonb)',
$old$                          WHEN f.name IN ('perpetual', 'date_alone') THEN
$old$,
$new$                          WHEN f.name = 'perpetual' THEN
$new$),
    (4, 'private.native_package_problem(jsonb)',
$old$                'purpose', 'ends_on', 'date_alone', 'perpetual', 'gift_id', 'gift_reference',
                'file_id'
$old$,
$new$                'purpose', 'ends_on', 'perpetual', 'gift_id', 'gift_reference', 'file_id'
$new$)
  ) AS c(place, target, old_text, new_text)
   ORDER BY c.place
  LOOP
    v_text := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    IF pg_catalog.length(v_text)
         - pg_catalog.length(pg_catalog.replace(v_text, change.old_text, ''))
       <> pg_catalog.length(change.old_text) THEN
      RAISE EXCEPTION 'Unexpected text of % at change %', change.target, change.place;
    END IF;

    EXECUTE pg_catalog.replace(v_text, change.old_text, change.new_text);
  END LOOP;
END;
$change$;

DROP FUNCTION private.native_package_lines(JSONB);
CREATE FUNCTION private.native_package_lines(p_answers JSONB)
RETURNS TABLE (
  line INTEGER,
  account TEXT,
  account_role TEXT,
  account_name TEXT,
  fund_id UUID,
  balance BIGINT,
  closing_balance BIGINT,
  source TEXT,
  reason TEXT,
  purpose TEXT,
  ends_on DATE,
  perpetual BOOLEAN,
  gift_id UUID,
  gift_reference TEXT,
  file_id UUID
)
LANGUAGE sql
STABLE
SECURITY INVOKER
ROWS 100
SET search_path = ''
SET jit = off
AS $$
  SELECT l.place::INTEGER, l.line ->> 'account', c.account ->> 'account_role',
         c.account ->> 'name', (l.line ->> 'fund_id')::UUID, (l.line ->> 'balance')::BIGINT,
         (l.line ->> 'closing_balance')::BIGINT, l.line ->> 'source', l.line ->> 'reason',
         l.line ->> 'purpose', (l.line ->> 'ends_on')::DATE, (l.line ->> 'perpetual')::BOOLEAN,
         (l.line ->> 'gift_id')::UUID, l.line ->> 'gift_reference',
         (l.line ->> 'file_id')::UUID
    FROM pg_catalog.jsonb_array_elements(p_answers #> '{package,lines}')
           WITH ORDINALITY AS l(line, place)
    LEFT JOIN pg_catalog.jsonb_array_elements(p_answers -> 'chart') AS c(account)
      ON c.account ->> 'number' = l.line ->> 'account';
$$;

ALTER FUNCTION private.native_package_lines(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_package_lines(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_package_lines(JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_package_lines(JSONB) IS
  'The lines of an opening package as rows, each with the role and name of its account in the prepared chart (AL-3702).';

COMMIT;
