-- Down for 20270357366910_al2683_identity_ledgers.sql (AL-2683).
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
CREATE OR REPLACE FUNCTION private.lock_recurring_cohort(p_tenant uuid, p_donor uuid, p_group uuid, p_stop boolean DEFAULT false)
RETURNS public.recurring_cohorts LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  c public.recurring_cohorts;
  v_binding text;
BEGIN
  -- A gift awaiting proof admits its linked donor's stop and nothing else.
  SELECT b.status INTO STRICT v_binding
    FROM public.payment_account_bindings b
    JOIN public.recurring_groups g ON g.tenant_id=b.tenant_id AND g.binding_id=b.id
    WHERE g.tenant_id=p_tenant AND g.id=p_group AND g.donor_id=p_donor AND (p_stop OR NOT g.needs_proof)
    FOR SHARE OF b;
  SELECT c1.* INTO STRICT c FROM public.recurring_groups g
    JOIN public.recurring_cohorts c1 ON c1.tenant_id=g.tenant_id AND c1.group_id=g.id
      AND c1.binding_id=g.binding_id AND c1.provider_account_id=g.provider_account_id AND c1.livemode=g.livemode
    WHERE g.tenant_id=p_tenant AND g.id=p_group AND g.donor_id=p_donor AND (p_stop OR NOT g.needs_proof)
    FOR UPDATE OF g,c1;
  -- A disconnected account can still charge the donor. Only a stop can
  -- be recorded, and it must never become a sendable provider request.
  IF v_binding='disconnected' AND c.ctrl_state='managed' THEN
    c.ctrl_state := 'control_lost';
  END IF;
  IF c.livemode OR v_binding NOT IN ('active','restricted','disconnected')
     OR (c.ctrl_state<>'managed' AND NOT (p_stop AND c.ctrl_state='control_lost')) THEN
    RAISE EXCEPTION 'Payment account unavailable' USING ERRCODE='55000';
  END IF;
  RETURN c;
END;
$$;

DROP TABLE private.identity_obligations;
DROP TABLE private.erased_parties;
DROP TABLE private.person_erasures;

COMMIT;
