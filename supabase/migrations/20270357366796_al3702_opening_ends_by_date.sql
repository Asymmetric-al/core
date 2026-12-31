-- EXPAND-EXCEPTION: private.native_package_lines is dropped and created again in the same transaction with one more column at its end, because PostgreSQL can't add a column to the result of a function. Only other functions of the database call it. The REVOKE clears the default PUBLIC grant of the new function, and tenant_guard gets its EXECUTE again in the same transaction. issue=AL-3702
-- AL-3702 (native fund accounting, task 7.1): a restriction of the opening that its date
-- alone ends.
--
-- 1. A line of an opening package may say date_alone: true when the restriction is over as
--    soon as its last day has passed, false when the money must also be spent on its
--    purpose. Until now a line with a last day was always read as purpose and date, so money
--    that only the time restricted could not be released without an expense. The accepted
--    text says that time alone ends such a restriction.
-- 2. private.native_restriction_ends(...) answers date for such a line. A release then rests
--    on the day, as it does for a decision on donor terms.
-- 3. A line with a last day that doesn't say what the day does can be saved, and gets the
--    finding date_effect_missing. An opening that was approved without the answer keeps the
--    strict reading, purpose and date, which never releases too much.
-- 4. restriction_ended is now for a line that the date alone ends. Where the money must also
--    be spent on its purpose, a day before the opening ends nothing.
--
-- Functions that change in one place are read, changed where the text is as expected, and
-- written back. A text that differs stops the file.
--
-- Locks. No table lock. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- The application before this change keeps saving openings. It can't read the new finding, so
-- for an unfinished opening with a last day the page says that the balances couldn't load
-- until the new application is live. No books have started: private.native_books_can_start
-- still answers no.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind
-- and can run again as it is. After a run that committed, a second run stops at the first
-- text that is no longer as expected and changes nothing. Whether the file has committed:
-- SELECT pg_get_function_result('private.native_package_lines(jsonb)'::regprocedure) LIKE '%date_alone%';
-- Down: rollback_20270357366796_al3702_opening_ends_by_date.sql, which refuses while an entry exists. Roll the application back first.

BEGIN;
SET LOCAL lock_timeout = '5s';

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
  file_id UUID,
  date_alone BOOLEAN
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
         (l.line ->> 'file_id')::UUID,
         (l.line ->> 'date_alone')::BOOLEAN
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

DO $change$
DECLARE
  change RECORD;
  v_text TEXT;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    (1, 'private.native_package_problem(jsonb)',
$old$                'purpose', 'ends_on', 'perpetual', 'gift_id', 'gift_reference', 'file_id'
$old$,
$new$                'purpose', 'ends_on', 'date_alone', 'perpetual', 'gift_id', 'gift_reference',
                'file_id'
$new$),
    (2, 'private.native_package_problem(jsonb)',
$old$                          WHEN f.name = 'perpetual' THEN
$old$,
$new$                          WHEN f.name IN ('perpetual', 'date_alone') THEN
$new$),
    (3, 'private.native_package_findings(uuid,uuid,jsonb,jsonb)',
$old$             WHEN c.ends_on < c.opening_date THEN 'restriction_ended'
$old$,
$new$             WHEN c.ends_on IS NOT NULL AND c.date_alone IS NULL THEN 'date_effect_missing'
             WHEN c.date_alone AND c.ends_on IS NULL THEN 'duration_missing'
             WHEN c.date_alone AND c.ends_on < c.opening_date THEN 'restriction_ended'
$new$),
    (4, 'private.native_restriction_ends(uuid,uuid,bigint)',
$old$              WHEN l.ends_on IS NOT NULL THEN 'purpose_and_date'
$old$,
$new$              WHEN l.ends_on IS NOT NULL AND l.date_alone THEN 'date'
              WHEN l.ends_on IS NOT NULL THEN 'purpose_and_date'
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

COMMIT;
