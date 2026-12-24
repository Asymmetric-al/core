-- Rollback of 20270357340500_al2899_sealed_care_cases.sql.
-- Refuses while a sealed case or a use of emergency access is on record: these
-- are confidential records that nothing else holds.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.sealed_care_cases, private.sealed_care_emergencies
  IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.sealed_care_cases)
     OR EXISTS (SELECT 1 FROM private.sealed_care_emergencies) THEN
    RAISE EXCEPTION 'Sealed Member Care records exist: this migration cannot be rolled back'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.sealed_care_cases(UUID);
DROP FUNCTION public.sealed_care_case(UUID, INTEGER);
DROP FUNCTION public.sealed_care_case_log(UUID, TIMESTAMPTZ, UUID);
DROP FUNCTION public.sealed_care_people(UUID);
DROP FUNCTION public.sealed_care_reviews();
DROP FUNCTION public.start_sealed_care_case(UUID, UUID, TEXT);
DROP FUNCTION public.add_sealed_care_entry(UUID, UUID, TEXT, INTEGER);
DROP FUNCTION public.set_sealed_care_participant(UUID, UUID, TEXT);
DROP FUNCTION public.set_sealed_care_case_closed(UUID, BOOLEAN);
DROP FUNCTION public.start_sealed_care_emergency(UUID, UUID, TEXT);
DROP FUNCTION public.end_sealed_care_emergency(UUID);
DROP FUNCTION public.take_over_sealed_care_case(UUID);
DROP FUNCTION public.review_sealed_care_emergency(UUID, TEXT, BOOLEAN);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.sealed_care_cases(UUID, UUID);
DROP FUNCTION tenant_guard.sealed_care_case(UUID, UUID, INTEGER);
DROP FUNCTION tenant_guard.sealed_care_case_log(UUID, UUID, TIMESTAMPTZ, UUID);
DROP FUNCTION tenant_guard.sealed_care_people(UUID, UUID);
DROP FUNCTION tenant_guard.sealed_care_reviews(UUID);
DROP FUNCTION tenant_guard.start_sealed_care_case(UUID, UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.add_sealed_care_entry(UUID, UUID, UUID, TEXT, INTEGER);
DROP FUNCTION tenant_guard.set_sealed_care_participant(UUID, UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.set_sealed_care_case_closed(UUID, UUID, BOOLEAN);
DROP FUNCTION tenant_guard.start_sealed_care_emergency(UUID, UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.end_sealed_care_emergency(UUID, UUID);
DROP FUNCTION tenant_guard.take_over_sealed_care_case(UUID, UUID);
DROP FUNCTION tenant_guard.review_sealed_care_emergency(UUID, UUID, TEXT, BOOLEAN);
RESET ROLE;

DROP FUNCTION tenant_guard.lock_sealed_care_case(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.sealed_care_use_to_take_over(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.sealed_care_awaits_review(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.sealed_care_review_audience(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.sealed_care_standing(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.sealed_care_open_emergency(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.sealed_care_has_live_participant(UUID, UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.sealed_care_person_is_live(UUID, UUID, UUID);
DROP FUNCTION private.care_worker_is_user(UUID, UUID, UUID);

DROP TABLE private.sealed_care_log;
DROP TABLE private.sealed_care_emergency_reviews;
DROP TABLE private.sealed_care_emergencies;
DROP TABLE private.sealed_care_entries;
DROP TABLE private.sealed_care_participants;
DROP TABLE private.sealed_care_cases;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
