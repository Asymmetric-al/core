-- Validation changes no data or rules. Keep the validated checks until
-- rollback_20270357480340_al1353_articles.sql replaces them together.
BEGIN;
SET LOCAL lock_timeout = '5s';
COMMIT;
