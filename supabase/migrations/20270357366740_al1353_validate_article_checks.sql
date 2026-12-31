-- AL-1353. Validate after the short lock for replacing the checks has been released.
-- Recovery. Validation is atomic. A second run succeeds and changes nothing.
-- Check begins
-- SELECT pg_catalog.count(*) = 4 AS committed
--   FROM pg_catalog.pg_constraint
--  WHERE convalidated AND (
--    (conrelid = 'public.publish_intents'::regclass AND conname IN ('publish_intents_article_kind_check', 'publish_intents_article_ref_check'))
--    OR (conrelid = 'public.site_releases'::regclass AND conname IN ('site_releases_article_kind_check', 'site_releases_article_ref_check'))
--  );
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.publish_intents VALIDATE CONSTRAINT publish_intents_article_kind_check;
ALTER TABLE public.publish_intents VALIDATE CONSTRAINT publish_intents_article_ref_check;
ALTER TABLE public.site_releases VALIDATE CONSTRAINT site_releases_article_kind_check;
ALTER TABLE public.site_releases VALIDATE CONSTRAINT site_releases_article_ref_check;

COMMIT;
