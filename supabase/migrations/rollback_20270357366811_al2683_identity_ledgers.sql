-- Down for 20270357366811_al2683_identity_ledgers.sql (AL-2683).
-- It stops once a person was erased, a profile was closed or any work is on record. Without
-- the guards, what was erased could be published again, and work still owed would be lost.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.profiles, private.person_erasures, private.identity_obligations IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.person_erasures)
     OR EXISTS (SELECT 1 FROM private.identity_obligations)
     OR EXISTS (SELECT 1 FROM public.profiles AS p WHERE p.closed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'A person was erased or an account closed. Keep this migration and fix forward.';
  END IF;
END $$;

DROP FUNCTION public.identity_obligation_health();
DROP FUNCTION public.retry_identity_stops(integer);
DROP FUNCTION public.finish_identity_obligation(uuid, uuid, text);
DROP FUNCTION public.claim_identity_obligations(text[], integer, uuid);
DROP FUNCTION private.stop_persons_gifts(uuid, uuid[], uuid, uuid, text, uuid);
DROP FUNCTION private.is_logins_gift(uuid, uuid, uuid, uuid);
DROP FUNCTION private.stop_persons_gift(uuid, uuid, uuid, uuid);
DROP FUNCTION private.end_login_sessions(uuid);
DROP FUNCTION private.owe_images(uuid, uuid, text, uuid);
DROP FUNCTION private.owe_login(uuid, text, text, uuid);

DROP TRIGGER keep_worker_erased ON public.missionaries;
DROP TRIGGER keep_donor_erased ON public.donors;
DROP TRIGGER refuse_erased_person ON public.site_release_heads;
DROP TRIGGER refuse_erased_person ON public.site_releases;
DROP TRIGGER refuse_erased_person ON public.ministry_profile_revisions;
DROP TRIGGER zzzz_refuse_erased_person ON public.posts;
DROP TRIGGER refuse_erased_person ON private.party_restricted;
DROP TRIGGER refuse_erased_person ON public.account_links;
DROP TRIGGER refuse_erased_person ON public.parties;
DROP TRIGGER refuse_closed_login ON authz.memberships;
DROP TRIGGER refuse_closed_login ON public.account_links;
DROP TRIGGER aaa_keep_closed_profile ON public.profiles;
DROP FUNCTION private.keep_worker_erased();
DROP FUNCTION private.keep_donor_erased();
DROP FUNCTION private.refuse_erased_person();
DROP FUNCTION private.any_worker_is_erased(uuid, uuid[]);
DROP FUNCTION private.party_is_erased(uuid, uuid);
DROP FUNCTION private.refuse_closed_login();
DROP FUNCTION private.keep_closed_profile();

DELETE FROM public.field_policies AS f WHERE f.record_type = 'profiles' AND f.field_key = 'closed_at';
ALTER TABLE public.profiles DROP COLUMN closed_at;
DROP TABLE private.identity_obligations;
DROP TABLE private.erased_parties;
DROP TABLE private.person_erasures;

COMMIT;
