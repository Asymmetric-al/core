-- Rollback of 20270271020000_al573_gift_dating_facts.sql (AL-573).
-- New gifts are no longer given a dating fact. Posting itself goes on as
-- before. public.contribution_dating_facts, its rows, its guards, its grants
-- and its field_policies rows stay: the rows are permanent records of gifts
-- already posted, and a gift without a row reads as not recorded. Because the
-- table stays, the forward file cannot be applied again as it stands; restore
-- recording with a new migration that creates the trigger and its functions.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER posted_gifts_record_dating_fact ON public.posted_gifts;
DROP FUNCTION private.posted_gifts_record_dating_fact();
DROP FUNCTION private.provider_gift_method(JSONB);

COMMIT;
