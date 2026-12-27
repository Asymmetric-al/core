BEGIN;
DO $$
BEGIN
  IF position('private.staff_session_is_current' in pg_get_functiondef('authz.request_assignment()'::regprocedure))=0
      OR to_regprocedure('private.require_fresh_staff_proof(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'The staff database gate must be installed';
  END IF;
END $$;

SELECT gen_random_uuid() AS ta, gen_random_uuid() AS tb, gen_random_uuid() AS actor,
       gen_random_uuid() AS donor, gen_random_uuid() AS missionary,
       gen_random_uuid() AS s1, gen_random_uuid() AS s2, gen_random_uuid() AS member_a,
       gen_random_uuid() AS member_b, gen_random_uuid() AS donation, gen_random_uuid() AS site,
       gen_random_uuid() AS person, gen_random_uuid() AS party \gset
INSERT INTO public.tenants(id,name,slug) VALUES
  (:'ta','Fixture A','fixture-'||:'ta'),(:'tb','Fixture B','fixture-'||:'tb');
INSERT INTO public.donor_portal_hosts(tenant_id) VALUES (:'ta'),(:'tb');
INSERT INTO auth.users(id) VALUES (:'actor'),(:'donor'),(:'missionary');
INSERT INTO authz.memberships(id,user_id,tenant_id,role,staff_role,is_tenant_admin,is_active) VALUES
  (:'member_a',:'actor',:'ta','staff','finance',true,true),(:'member_b',:'actor',:'tb','staff','finance',true,true),
  (gen_random_uuid(),:'donor',:'ta','donor',NULL,false,true),
  (gen_random_uuid(),:'missionary',:'ta','missionary',NULL,false,true);
INSERT INTO auth.sessions(id,user_id,created_at) VALUES (:'s1',:'actor',now()),(:'s2',:'actor',now());
INSERT INTO public.parties(id,tenant_id,display_name) VALUES (:'party',:'ta','Fixture');
INSERT INTO public.donors(id,tenant_id,party_id) VALUES (:'person',:'ta',:'party');
INSERT INTO public.donations(id,tenant_id,intake_format) VALUES (:'donation',:'ta','legacy_header');
INSERT INTO public.sites(id,tenant_id,name) VALUES (:'site',:'ta','Fixture');
INSERT INTO public.site_release_heads(tenant_id,site_id,doc_kind,doc_id,status,withdrawal_cause)
 VALUES (:'ta',:'site','page',gen_random_uuid(),'withdrawn','manual');

CREATE FUNCTION pg_temp.identify(person uuid, session uuid, tenant uuid, membership uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_strip_nulls(jsonb_build_object('sub',person,'session_id',session,'role','authenticated'))::text,true);
  PERFORM set_config('request.headers',jsonb_strip_nulls(jsonb_build_object('x-asym-tenant',tenant,'x-asym-assignment',membership))::text,true);
END $$;
CREATE FUNCTION pg_temp.assert_true(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'Failed: %',label; END IF;
END $$;
CREATE FUNCTION pg_temp.visible(tenant uuid) RETURNS int LANGUAGE sql AS $$
  SELECT (EXISTS(SELECT 1 FROM public.donors WHERE tenant_id=tenant))::int
       + (EXISTS(SELECT 1 FROM public.donations WHERE tenant_id=tenant))::int
       + (EXISTS(SELECT 1 FROM public.site_release_heads WHERE tenant_id=tenant))::int
$$;
CREATE FUNCTION pg_temp.expect_denied(tenant uuid, expected_hint text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE answer text; reported text;
BEGIN
  BEGIN
    IF expected_hint='SESSION_EXPIRED' THEN
      PERFORM public.resolve_command_assignment(tenant);
    ELSE
      PERFORM public.set_account_brand(tenant,'Refused fixture');
    END IF;
    RAISE EXCEPTION 'Staff command was admitted unexpectedly';
  EXCEPTION WHEN insufficient_privilege THEN
    GET STACKED DIAGNOSTICS answer=PG_EXCEPTION_HINT,reported=MESSAGE_TEXT;
    PERFORM pg_temp.assert_true(answer=expected_hint AND reported='Staff verification required.', 'uniform command refusal');
  END;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.identify(uuid,uuid,uuid,uuid), pg_temp.assert_true(boolean,text),
  pg_temp.visible(uuid), pg_temp.expect_denied(uuid,text) TO authenticated;

SELECT pg_temp.identify(:'actor',:'s1',:'ta',:'member_a');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true(pg_temp.visible(:'ta')=3,'active staff reads three areas');
SAVEPOINT active_request;
SELECT pg_temp.assert_true(public.resolve_command_assignment(:'ta')->>'role'='staff','active staff command');
ROLLBACK TO active_request;
SELECT pg_temp.expect_denied(:'ta','FRESH_PROOF_REQUIRED');
RESET ROLE;
SELECT pg_temp.assert_true(NOT EXISTS(SELECT 1 FROM private.staff_sessions WHERE session_id=:'s1'),'direct reads and commands created no activity');

SELECT pg_temp.assert_true(public.record_staff_proof(:'actor',:'s1',:'ta','password'),'record proof on first session');
SELECT last_seen_at AS previous_activity FROM private.staff_sessions WHERE session_id=:'s1' \gset
SET LOCAL ROLE authenticated;
SAVEPOINT proved_request;
SELECT public.set_account_brand(:'ta','Fixture');
ROLLBACK TO proved_request;
SELECT pg_temp.identify(:'actor',:'s1',:'tb',:'member_b');
SELECT pg_temp.expect_denied(:'tb','FRESH_PROOF_REQUIRED');
SELECT pg_temp.identify(:'actor',:'s2',:'ta',:'member_a');
SELECT pg_temp.expect_denied(:'ta','FRESH_PROOF_REQUIRED');
RESET ROLE;
SELECT pg_temp.assert_true(last_seen_at=:'previous_activity'::timestamptz,'proof and command did not touch activity') FROM private.staff_sessions WHERE session_id=:'s1';
UPDATE private.staff_session_proofs SET proved_at=now()-interval '10 minutes 1 second' WHERE session_id=:'s1';
SELECT pg_temp.identify(:'actor',:'s1',:'ta',:'member_a');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_denied(:'ta','FRESH_PROOF_REQUIRED');
RESET ROLE;

CREATE FUNCTION pg_temp.check_expired(tenant uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.expect_denied(tenant,'SESSION_EXPIRED');
  PERFORM pg_temp.assert_true(pg_temp.visible(tenant)=0,'expired staff reads');
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.check_expired(uuid) TO authenticated;
UPDATE auth.sessions SET created_at=now()-interval '12 hours 1 minute' WHERE id=:'s1';
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_expired(:'ta');
RESET ROLE;
UPDATE auth.sessions SET created_at=now()-interval '2 hours' WHERE id=:'s1';
UPDATE private.staff_sessions SET last_seen_at=now()-interval '61 minutes' WHERE session_id=:'s1';
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_expired(:'ta');
RESET ROLE;
UPDATE private.staff_sessions SET last_seen_at=now(),ended_at=now() WHERE session_id=:'s1';
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_expired(:'ta');
RESET ROLE;
DELETE FROM auth.sessions WHERE id=:'s1';
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_expired(:'ta');
RESET ROLE;
UPDATE auth.sessions SET created_at=now()-interval '61 minutes' WHERE id=:'s2';
SELECT pg_temp.identify(:'actor',:'s2',:'ta',:'member_a');
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_expired(:'ta');
SELECT pg_temp.identify(:'actor',NULL,:'ta',:'member_a');
SELECT pg_temp.check_expired(:'ta');
SELECT set_config('request.jwt.claims', jsonb_build_object('sub',:'actor','session_id','invalid')::text,true) IS NOT NULL;
SELECT pg_temp.check_expired(:'ta');
SELECT set_config('request.jwt.claims', jsonb_build_object('sub',:'actor','session_id','')::text,true) IS NOT NULL;
SELECT pg_temp.check_expired(:'ta');
RESET ROLE;

INSERT INTO auth.sessions(id,user_id,created_at) VALUES
  (:'donor',:'donor',now()-interval '13 hours'),(:'missionary',:'missionary',now()-interval '13 hours');
SET LOCAL ROLE authenticated;
SELECT pg_temp.identify(:'donor',:'donor',:'ta');
SELECT pg_temp.assert_true(public.resolve_command_assignment(:'ta')->>'role'='donor','donor-only control');
SELECT pg_temp.assert_true(EXISTS(SELECT 1 FROM public.field_policies),'donor-only row security after 13 hours');
SELECT pg_temp.identify(:'missionary',:'missionary',:'ta');
SELECT pg_temp.assert_true(public.resolve_command_assignment(:'ta')->>'role'='missionary','missionary-only control');
SELECT pg_temp.assert_true(EXISTS(SELECT 1 FROM public.field_policies),'missionary-only row security after 13 hours');
RESET ROLE;
-- The caller selects the donor assignment in A while holding staff authority in B.
INSERT INTO authz.memberships(user_id,tenant_id,role,staff_role,is_active)
VALUES (:'donor',:'tb','staff','finance',true);
SELECT pg_temp.identify(:'donor',:'donor',:'ta');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_denied(:'ta','SESSION_EXPIRED');
RESET ROLE;
-- After the staff membership ends, its recorded session is still subject to the cap.
DELETE FROM authz.memberships WHERE user_id=:'donor' AND tenant_id=:'tb';
INSERT INTO private.staff_sessions(session_id,last_seen_at) VALUES (:'donor',now());
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_denied(:'ta','SESSION_EXPIRED');
RESET ROLE;
SELECT pg_temp.assert_true(NOT EXISTS (
  SELECT FROM public.donor_account_brands WHERE tenant_id IN (:'ta',:'tb') AND display_name='Refused fixture'
),'refused commands wrote no brand');
ROLLBACK;
