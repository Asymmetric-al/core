-- AL-1353. Stop article creation before rollback. Existing article history
-- prevents rollback rather than being deleted or relabelled.
-- SHARE ROW EXCLUSIVE keeps writers out while visitors read during the history
-- search. Upgrade both locks to ACCESS EXCLUSIVE in the same transaction to
-- replace the checks and function. Validate after commit while publishing resumes.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.publish_intents, public.site_releases IN SHARE ROW EXCLUSIVE MODE;

DO $check$
BEGIN
  IF EXISTS (SELECT 1 FROM public.publish_intents WHERE subject_kind = 'article')
     OR EXISTS (SELECT 1 FROM public.site_releases WHERE subject_kind = 'article') THEN
    RAISE EXCEPTION 'Article history exists. Keep the article schema and roll forward.';
  END IF;
END
$check$;

LOCK TABLE public.publish_intents, public.site_releases IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.publish_intents
  DROP CONSTRAINT publish_intents_article_kind_check,
  DROP CONSTRAINT publish_intents_article_ref_check,
  ADD CONSTRAINT publish_intents_subject_kind_check CHECK (
    subject_kind IS NULL OR (subject_kind IN ('standard', 'missionary', 'project'))
  ) NOT VALID,
  ADD CONSTRAINT publish_intents_subject_ref_check CHECK (
    subject_kind IS NULL
    OR (subject_kind = 'standard' AND ministry_assignment_id IS NULL AND fund_id IS NULL)
    OR (subject_kind = 'missionary' AND ministry_assignment_id IS NOT NULL AND fund_id IS NULL)
    OR (subject_kind = 'project' AND fund_id IS NOT NULL AND ministry_assignment_id IS NULL)
  ) NOT VALID;

ALTER TABLE public.site_releases
  DROP CONSTRAINT site_releases_article_kind_check,
  DROP CONSTRAINT site_releases_article_ref_check,
  ADD CONSTRAINT site_releases_subject_kind_check CHECK (
    subject_kind IS NULL OR (subject_kind IN ('standard', 'missionary', 'project'))
  ) NOT VALID,
  ADD CONSTRAINT site_releases_subject_ref_check CHECK (
    subject_kind IS NULL
    OR (subject_kind = 'standard' AND ministry_assignment_id IS NULL AND fund_id IS NULL)
    OR (subject_kind = 'missionary' AND ministry_assignment_id IS NOT NULL AND fund_id IS NULL)
    OR (subject_kind = 'project' AND fund_id IS NOT NULL AND ministry_assignment_id IS NULL)
  ) NOT VALID;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := (
    SELECT p.oid::regprocedure FROM pg_catalog.pg_proc AS p
     WHERE p.pronamespace = 'tenant_guard'::regnamespace AND p.proname = 'request_site_publish'
  );
  definition CONSTANT text := pg_catalog.pg_get_functiondef(target);
  original CONSTANT text := $original$
    IF p_subject_kind IS NULL OR p_subject_kind NOT IN ('standard', 'article', 'missionary', 'project') THEN
      RAISE EXCEPTION 'Unknown page family' USING ERRCODE = '22023';
    END IF;
    IF (p_subject_kind = 'missionary' AND (p_ministry_assignment_id IS NULL OR p_fund_id IS NOT NULL))
       OR (p_subject_kind = 'project' AND (p_fund_id IS NULL OR p_ministry_assignment_id IS NOT NULL))
       OR (p_subject_kind IN ('standard', 'article') AND (p_ministry_assignment_id IS NOT NULL OR p_fund_id IS NOT NULL)) THEN
      RAISE EXCEPTION 'Page subject does not match its family' USING ERRCODE = '22023';
    END IF;
    IF (p_subject_kind = 'article') <> (p_page_body->>'family' IS NOT DISTINCT FROM 'article')
       OR (p_subject_kind <> 'article' AND EXISTS (
         SELECT 1 FROM public.site_releases AS r
          WHERE r.tenant_id = v_ctx.tenant_id AND r.site_id = p_site_id
            AND r.doc_kind = 'page' AND r.doc_id = p_page_doc_id AND r.subject_kind = 'article'
       )) THEN
      RAISE EXCEPTION 'This is an article. Reload the page, then publish again.' USING ERRCODE = '22023';
    END IF;
    IF p_subject_kind = 'article' AND (
      v_path = '/'
      OR (p_page_body->>'articleDate' COLLATE "C") !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR NOT COALESCE(pg_catalog.pg_input_is_valid(p_page_body->>'articleDate', 'date'), false)
    ) THEN
      RAISE EXCEPTION 'An article needs a date and cannot be the home page' USING ERRCODE = '22023';
    END IF;
$original$;
  replacement CONSTANT text := $replacement$
    IF p_subject_kind IS NULL OR p_subject_kind NOT IN ('standard', 'missionary', 'project') THEN
      RAISE EXCEPTION 'Unknown page family' USING ERRCODE = '22023';
    END IF;
    IF (p_subject_kind = 'missionary' AND (p_ministry_assignment_id IS NULL OR p_fund_id IS NOT NULL))
       OR (p_subject_kind = 'project' AND (p_fund_id IS NULL OR p_ministry_assignment_id IS NOT NULL))
       OR (p_subject_kind = 'standard' AND (p_ministry_assignment_id IS NOT NULL OR p_fund_id IS NOT NULL)) THEN
      RAISE EXCEPTION 'Page subject does not match its family' USING ERRCODE = '22023';
    END IF;
$replacement$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, original)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, original, replacement);
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.publish_intents VALIDATE CONSTRAINT publish_intents_subject_kind_check;
ALTER TABLE public.publish_intents VALIDATE CONSTRAINT publish_intents_subject_ref_check;
ALTER TABLE public.site_releases VALIDATE CONSTRAINT site_releases_subject_kind_check;
ALTER TABLE public.site_releases VALIDATE CONSTRAINT site_releases_subject_ref_check;

COMMIT;
