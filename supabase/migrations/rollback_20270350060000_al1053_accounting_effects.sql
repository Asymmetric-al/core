-- Rollback of 20270350060000_al1053_accounting_effects.sql. Operator use only;
-- the migration runner never applies it. Run it only while that migration is
-- the newest applied. It refuses while any gift was admitted to the books.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents) THEN
    RAISE EXCEPTION 'accounting_posting_intents holds rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION tenant_guard.admit_posted_gift_to_accounting(UUID, UUID, UUID, INTEGER, UUID);
DROP TABLE private.accounting_coverage_units;
DROP TABLE private.accounting_effect_lines;
DROP TABLE private.accounting_posting_intents;
DROP FUNCTION private.accounting_posting_intent_complete();
DROP FUNCTION private.accounting_posting_intent_closed();
DROP FUNCTION private.accounting_source_evidence(UUID, UUID, TEXT);
DROP FUNCTION private.accounting_gift_content(JSONB, JSONB);
DROP FUNCTION private.accounting_gift_kind(UUID, UUID);
DROP FUNCTION private.accounting_books_position(UUID, UUID, TEXT, DATE);
DROP FUNCTION private.accounting_gift_line_terms(UUID, UUID);

COMMIT;
