-- N5 part 2, PR 3 (AL-2671): a signed-in gift is never posted to a donor
-- that another login owns at settlement.
--
-- 1. tenant_guard.money_apply_payment_event: the intake admits a signed-in
--    gift only when private.own_giving_record (20261223060000) finds that
--    settlement will reach the gift's donor through the login, or through
--    the login's own confirmed address on a donor no other login owns.
--    Settlement asked nothing again: a signed-in giver with no Party was
--    matched by address alone (v_via 'email_match'), so a donor that staff
--    linked to another login between the intake and the settlement got the
--    gift. Now, for a gift with an actor, an address match whose donor is by
--    then another login's (its donor row's profile, an account link to its
--    Party, or a worker row on its Party, each naming another user: the
--    owner test of private.own_giving_record) is not used. The staged gift
--    gets no donor, its donor match waits for review (needs_review), the
--    donation names no donor, and the audit row says 'another_login'. Auto
--    post refuses a staged gift with no donor (staged_gift_donor_required),
--    so the gift waits for staff, who relink it; nothing else about the
--    gift changes. Guest gifts, and every signed-in gift whose donor is
--    found through the login or whose address donor no other login owns,
--    settle exactly as before. Two exact text replacements, made as
--    postgres (the function's owner; it is SECURITY INVOKER), each required
--    to match once.
--
-- Earlier migrations that replace a function this file replaces:
-- tenant_guard.money_apply_payment_event is created by 20261126170400 and
-- replaced by 20261127030300, 20261127050000, 20261127060000, 20261129020100,
-- 20261201000100 and 20261206020000, whose definition this file edits.
--
-- Between this migration and the deploy, the build before it settles
-- through the same function: the change applies to every settlement from the
-- migration on, whichever build began the gift.
--
-- Locks: each replacement takes its function's object lock. lock_timeout
-- = '5s' stops a run rather than let it queue behind live traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first replacement, whose text is no longer there, rolling
-- back and changing nothing. This file has committed when this read-only
-- check is true:
--   SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--     'tenant_guard.money_apply_payment_event(uuid)'::regprocedure), 'another_login') > 0
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261223080000.
--
-- The way back (no rollback file ships; run by hand, only after the build
-- that relies on it is rolled back): as postgres, re-run verbatim the
-- CREATE OR REPLACE of tenant_guard.money_apply_payment_event from
-- 20261206020000, then SELECT pg_notify('pgrst', 'reload schema'). Staged
-- gifts settled with no donor in the meantime stay waiting for staff.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.money_apply_payment_event(uuid)';
  v_old CONSTANT text := $old$          IF v_donor_id IS NOT NULL THEN
            v_via := 'email_match';$old$;
  v_new CONSTANT text := $new$          IF v_donor_id IS NOT NULL
             AND v_contact.actor_user_id IS NOT NULL
             AND EXISTS (
                   SELECT 1
                     FROM public.donors AS d
                    WHERE d.tenant_id = v_intake.tenant_id
                      AND d.id = v_donor_id
                      AND ((d.profile_id IS NOT NULL AND d.profile_id <> v_contact.actor_user_id)
                           OR EXISTS (
                                SELECT 1
                                  FROM public.account_links AS al
                                 WHERE al.tenant_id = d.tenant_id
                                   AND al.party_id = d.party_id
                                   AND al.user_id <> v_contact.actor_user_id
                              )
                           OR EXISTS (
                                SELECT 1
                                  FROM public.missionaries AS m
                                 WHERE m.tenant_id = d.tenant_id
                                   AND m.party_id = d.party_id
                                   AND m.profile_id IS NOT NULL
                                   AND m.profile_id <> v_contact.actor_user_id
                              ))
                 ) THEN
            v_donor_id := NULL;
            v_donor_name := NULL;
            v_via := 'another_login';
          ELSIF v_donor_id IS NOT NULL THEN
            v_via := 'email_match';$new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND NOT p.prosecdef
     AND p.proowner = 'postgres'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr3: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.money_apply_payment_event(uuid)';
  v_old CONSTANT text := $old$        v_attribution_held := pg_catalog.jsonb_path_exists($old$;
  v_new CONSTANT text := $new$        v_attribution_held := v_donor_id IS NULL OR pg_catalog.jsonb_path_exists($new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND NOT p.prosecdef
     AND p.proowner = 'postgres'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr3: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

COMMIT;
