\set ON_ERROR_STOP on
-- Run as the owner of the disposable local scanner database, after migrations
-- and seed. This exercises real grants, policies, the note command and authz
-- memberships, not Supabase Auth/PostgREST or application authorization. Every
-- fixture rolls back.
--
-- What is in force, and where it was last decided. pg_policy and pg_proc have
-- the live text; the policies of 20260818000000_crm_notes.sql were replaced:
-- - A read takes its tenant from the request's x-asym-tenant header, never from
--   the token's tenant claim, and only while the caller has one live membership
--   there: the one x-asym-assignment names, when it names one. The caller must
--   be staff, and a tenant administrator for a restricted note
--   (20261119135300_request_tenant_policies.sql).
-- - A staff membership counts only on a current sign-in session, the token's
--   session_id (20261205010100_n6_staff_database_gate.sql).
-- - Signed-in users hold no INSERT on crm_notes. Staff write a note through
--   public.create_crm_note (20270134010000_wp4b_pr1_mc_reads.sql), which writes
--   as tenant_guard under the policy tenant_guard_isolation.
BEGIN;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';

\set tenant_a 'f2177000-0000-4000-8000-000000000001'
\set tenant_b 'f2177000-0000-4000-8000-000000000002'
\set staff_a 'f2177000-0000-4000-8000-000000000011'
\set staff_b 'f2177000-0000-4000-8000-000000000012'
\set admin_a 'f2177000-0000-4000-8000-000000000013'
\set donor_a 'f2177000-0000-4000-8000-000000000014'
\set staff_a_membership 'f2177000-0000-4000-8000-000000000041'
\set staff_b_membership 'f2177000-0000-4000-8000-000000000042'
\set admin_a_membership 'f2177000-0000-4000-8000-000000000043'
\set donor_a_membership 'f2177000-0000-4000-8000-000000000044'
\set staff_a_session 'f2177000-0000-4000-8000-000000000051'
\set staff_b_session 'f2177000-0000-4000-8000-000000000052'
\set admin_a_session 'f2177000-0000-4000-8000-000000000053'
\set donor_a_session 'f2177000-0000-4000-8000-000000000054'

INSERT INTO public.tenants (id, name, slug) VALUES
  (:'tenant_a', 'Scanner tenant A', 'oss-scanner-2177-a'),
  (:'tenant_b', 'Scanner tenant B', 'oss-scanner-2177-b');

-- The actual auth.users trigger creates the four profiles as donors. Privileged
-- fixture setup then assigns staff; it never supplies a platform operator.
INSERT INTO auth.users (id, email, raw_app_meta_data) VALUES
  (:'staff_a', 'scanner-a@example.invalid', jsonb_build_object('tenant_id', :'tenant_a')),
  (:'staff_b', 'scanner-b@example.invalid', jsonb_build_object('tenant_id', :'tenant_b')),
  (:'admin_a', 'scanner-admin-a@example.invalid', jsonb_build_object('tenant_id', :'tenant_a')),
  (:'donor_a', 'scanner-donor-a@example.invalid', jsonb_build_object('tenant_id', :'tenant_a'));
UPDATE public.profiles SET role = 'staff'
WHERE user_id IN (:'staff_a', :'staff_b', :'admin_a');
DELETE FROM authz.memberships
WHERE user_id IN (:'staff_a', :'staff_b', :'admin_a', :'donor_a');
INSERT INTO authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) VALUES
  (:'staff_a_membership', :'staff_a', :'tenant_a', 'staff', 'member_care', false, true),
  (:'staff_b_membership', :'staff_b', :'tenant_b', 'staff', 'member_care', false, true),
  (:'admin_a_membership', :'admin_a', :'tenant_a', 'staff', 'member_care', true, true),
  (:'donor_a_membership', :'donor_a', :'tenant_a', 'donor', NULL, false, true);
INSERT INTO auth.sessions (id, user_id, created_at) VALUES
  (:'staff_a_session', :'staff_a', now()),
  (:'staff_b_session', :'staff_b', now()),
  (:'admin_a_session', :'admin_a', now()),
  (:'donor_a_session', :'donor_a', now());
INSERT INTO public.crm_notes (tenant_id, id, title, body, visibility) VALUES
  (:'tenant_a', 'f2177000-0000-4000-8000-000000000021', 'A standard', 'Synthetic A note', 'standard'),
  (:'tenant_b', 'f2177000-0000-4000-8000-000000000022', 'B standard', 'Synthetic B note', 'standard'),
  (:'tenant_a', 'f2177000-0000-4000-8000-000000000023', 'A restricted', 'Synthetic restricted note', 'restricted');

DO $$
BEGIN
  IF (SELECT count(*) FROM public.profiles WHERE user_id IN (
    'f2177000-0000-4000-8000-000000000011',
    'f2177000-0000-4000-8000-000000000012',
    'f2177000-0000-4000-8000-000000000013'
  ) AND role = 'staff') <> 3 THEN
    RAISE EXCEPTION 'Fixture error: actual auth trigger did not create the three staff profiles';
  END IF;
  IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
          WHERE oid = 'public.crm_notes'::regclass) THEN
    RAISE EXCEPTION 'crm_notes must have forced RLS enabled';
  END IF;
END $$;

-- The request as PostgREST hands it to the database: the token's claims and the
-- headers. NULL leaves a value out.
CREATE FUNCTION pg_temp.request(person uuid, session uuid, claimed_tenant uuid, tenant uuid, assignment uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', person, 'session_id', session, 'role', current_user,
    'app_metadata', jsonb_build_object('tenant_id', claimed_tenant)))::text, true);
  PERFORM set_config('request.headers', jsonb_strip_nulls(jsonb_build_object(
    'x-asym-tenant', tenant, 'x-asym-assignment', assignment))::text, true);
END $$;

CREATE FUNCTION pg_temp.expect(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Failed: %', label; END IF;
  RAISE NOTICE 'PASS: %', label;
END $$;

-- Every note the caller can read, in the whole table: a leak from any tenant
-- fails, not only one from the fixtures.
CREATE FUNCTION pg_temp.expect_notes(expected text[], label text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE seen text[];
BEGIN
  IF current_user NOT IN ('authenticated', 'tenant_guard') OR EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'RLS proof must run as authenticated or tenant_guard without bypass privileges';
  END IF;
  seen := ARRAY(SELECT title FROM public.crm_notes ORDER BY title COLLATE "C");
  IF seen IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'Failed: %: expected %, read %', label, expected, seen;
  END IF;
  RAISE NOTICE 'PASS: %', label;
END $$;

-- Whether a write was admitted. Each request is its own transaction in the
-- product; here they share one, so the tenant an earlier command entered is
-- cleared first. Left in place, it would refuse a later cross-tenant write by
-- itself and hide a missing check.
CREATE FUNCTION pg_temp.create_note(tenant uuid, note_title text, note_visibility text)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.current_tenant_id', '', true);
  PERFORM public.create_crm_note(tenant, gen_random_uuid(), note_title, 'Synthetic write',
    note_visibility, NULL, NULL, NULL, gen_random_uuid());
  RETURN true;
EXCEPTION WHEN insufficient_privilege THEN RETURN false;
END $$;
-- A direct insert, signed by the caller when signed in. An insert policy may ask
-- for the caller's own author profile, as the one removed by 20270134010000 did:
-- it would refuse an unsigned row from everyone, which proves nothing. The
-- lookup stays outside the block that counts a missing privilege as a refusal.
CREATE FUNCTION pg_temp.insert_note(tenant uuid, note_title text, note_visibility text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE author uuid;
BEGIN
  IF current_user = 'authenticated' THEN
    author := (SELECT id FROM authz.caller_profile_ids() AS id LIMIT 1);
    IF author IS NULL THEN
      RAISE EXCEPTION 'Fixture error: the signed-in caller has no author profile';
    END IF;
  END IF;
  BEGIN
    INSERT INTO public.crm_notes (tenant_id, title, body, visibility, author_profile_id)
    VALUES (tenant, note_title, 'Synthetic write', note_visibility, author);
    RETURN true;
  EXCEPTION WHEN insufficient_privilege THEN RETURN false;
  END;
END $$;

GRANT EXECUTE ON FUNCTION pg_temp.request(uuid,uuid,uuid,uuid,uuid), pg_temp.expect(boolean,text),
  pg_temp.expect_notes(text[],text), pg_temp.create_note(uuid,text,text), pg_temp.insert_note(uuid,text,text)
  TO anon, authenticated, tenant_guard;

-- The checks return nothing to print; their PASS lines are notices.
\o /dev/null

SET LOCAL ROLE authenticated;

SELECT pg_temp.request(:'staff_a', :'staff_a_session', :'tenant_a', :'tenant_a', :'staff_a_membership');
SELECT pg_temp.expect_notes(ARRAY['A standard'], 'Tenant A staff read their own standard note, no restricted note and nothing of tenant B');
SELECT pg_temp.expect(pg_temp.create_note(:'tenant_a', 'A created', 'standard'), 'Tenant A staff create a standard note in their own tenant');
SELECT pg_temp.expect_notes(ARRAY['A created', 'A standard'], 'Tenant A staff read the note they created');
SELECT pg_temp.expect(NOT pg_temp.create_note(:'tenant_b', 'Forbidden', 'standard'), 'Tenant A staff cannot create a tenant B note');
SELECT pg_temp.expect(NOT pg_temp.create_note(:'tenant_a', 'Forbidden', 'restricted'), 'Tenant A staff cannot create a restricted note');
SELECT pg_temp.expect(NOT pg_temp.insert_note(:'tenant_b', 'Forbidden', 'standard'), 'Tenant A staff cannot insert a tenant B note');
SELECT pg_temp.expect(NOT pg_temp.insert_note(:'tenant_a', 'Forbidden', 'restricted'), 'Tenant A staff cannot insert a restricted note');
SELECT pg_temp.expect(NOT pg_temp.insert_note(:'tenant_a', 'Forbidden', 'standard'), 'Tenant A staff cannot insert past the command in their own tenant');
SELECT pg_temp.expect(NOT has_any_column_privilege('authenticated', 'public.crm_notes', 'INSERT'), 'Signed-in users hold no INSERT on crm_notes');

-- Neither a changed tenant claim nor a changed header is a membership.
SELECT pg_temp.request(:'staff_a', :'staff_a_session', :'tenant_b', :'tenant_a', :'staff_a_membership');
SELECT pg_temp.expect_notes(ARRAY['A created', 'A standard'], 'Tenant A staff claiming tenant B still read tenant A only');
SELECT pg_temp.expect(NOT pg_temp.create_note(:'tenant_b', 'Forbidden', 'standard'), 'Tenant A staff claiming tenant B cannot create a note there');
SELECT pg_temp.request(:'staff_a', :'staff_a_session', :'tenant_a', :'tenant_b', :'staff_a_membership');
SELECT pg_temp.expect_notes(ARRAY[]::text[], 'Tenant A staff naming tenant B read nothing');
SELECT pg_temp.expect(NOT pg_temp.create_note(:'tenant_b', 'Forbidden', 'standard'), 'Tenant A staff naming tenant B cannot create a note there');
SELECT pg_temp.request(:'staff_a', :'staff_a_session', :'tenant_b', :'tenant_b', NULL);
SELECT pg_temp.expect_notes(ARRAY[]::text[], 'Tenant A staff claiming and naming tenant B read nothing');
SELECT pg_temp.expect(NOT pg_temp.create_note(:'tenant_b', 'Forbidden', 'standard'), 'Tenant A staff claiming and naming tenant B cannot create a note there');
SELECT pg_temp.request(:'staff_a', :'staff_a_session', :'tenant_b', :'tenant_b', :'staff_b_membership');
SELECT pg_temp.expect_notes(ARRAY[]::text[], 'Tenant A staff naming a tenant B assignment of someone else read nothing');
SELECT pg_temp.expect(NOT pg_temp.create_note(:'tenant_b', 'Forbidden', 'standard'), 'Tenant A staff naming a tenant B assignment of someone else cannot create a note there');
SELECT pg_temp.request(:'staff_a', :'staff_a_session', :'tenant_a', NULL, NULL);
SELECT pg_temp.expect_notes(ARRAY[]::text[], 'Tenant A staff naming no tenant read nothing');

-- Staff authority needs the caller's own current sign-in session.
SELECT pg_temp.request(:'staff_a', NULL, :'tenant_a', :'tenant_a', :'staff_a_membership');
SELECT pg_temp.expect_notes(ARRAY[]::text[], 'Tenant A staff without a session read nothing');
SELECT pg_temp.expect(NOT pg_temp.create_note(:'tenant_a', 'Forbidden', 'standard'), 'Tenant A staff without a session cannot create a note');
SELECT pg_temp.request(:'staff_a', :'staff_b_session', :'tenant_a', :'tenant_a', :'staff_a_membership');
SELECT pg_temp.expect_notes(ARRAY[]::text[], 'Tenant A staff on the session of someone else read nothing');

-- The restricted note exists and opens to the administrator flag alone, so the
-- refusals above are about the flag.
SELECT pg_temp.request(:'admin_a', :'admin_a_session', :'tenant_a', :'tenant_a', :'admin_a_membership');
SELECT pg_temp.expect(pg_temp.create_note(:'tenant_a', 'A restricted created', 'restricted'), 'The tenant A administrator creates a restricted note');
SELECT pg_temp.expect_notes(ARRAY['A created', 'A restricted', 'A restricted created', 'A standard'], 'The tenant A administrator reads every tenant A note and nothing of tenant B');
SELECT pg_temp.expect(NOT pg_temp.create_note(:'tenant_b', 'Forbidden', 'standard'), 'The tenant A administrator cannot create a tenant B note');

SELECT pg_temp.request(:'donor_a', :'donor_a_session', :'tenant_a', :'tenant_a', :'donor_a_membership');
SELECT pg_temp.expect_notes(ARRAY[]::text[], 'A tenant A donor reads no note');
SELECT pg_temp.expect(NOT pg_temp.create_note(:'tenant_a', 'Forbidden', 'standard'), 'A tenant A donor cannot create a note');

SELECT pg_temp.request(:'staff_b', :'staff_b_session', :'tenant_b', :'tenant_b', :'staff_b_membership');
SELECT pg_temp.expect_notes(ARRAY['B standard'], 'Tenant B staff read their own note and nothing of tenant A');
SELECT pg_temp.expect(pg_temp.create_note(:'tenant_b', 'B created', 'standard'), 'Tenant B staff create a note in their own tenant');
SELECT pg_temp.expect_notes(ARRAY['B created', 'B standard'], 'Tenant B staff read the note they created');
SELECT pg_temp.expect(NOT pg_temp.create_note(:'tenant_a', 'Forbidden', 'standard'), 'Tenant B staff cannot create a tenant A note');
SELECT pg_temp.expect(NOT pg_temp.insert_note(:'tenant_a', 'Forbidden', 'standard'), 'Tenant B staff cannot insert a tenant A note');
RESET ROLE;

-- The policy the command writes under, on its own: whatever a command passes,
-- the row must be in the tenant it entered.
SET LOCAL ROLE tenant_guard;
SELECT set_config('app.current_tenant_id', :'tenant_a', true);
SELECT pg_temp.expect(pg_temp.insert_note(:'tenant_a', 'A guarded', 'standard'), 'The command role writes in the tenant it entered');
SELECT pg_temp.expect(NOT pg_temp.insert_note(:'tenant_b', 'Forbidden', 'standard'), 'The command role cannot write outside the tenant it entered');
SELECT pg_temp.expect_notes(ARRAY['A created', 'A guarded', 'A restricted', 'A restricted created', 'A standard'], 'The command role reads only the tenant it entered');
RESET ROLE;

-- An anonymous caller, even with the headers of a real assignment.
SET LOCAL ROLE anon;
SELECT pg_temp.request(NULL, NULL, :'tenant_a', :'tenant_a', :'staff_a_membership');
DO $$
DECLARE n integer;
BEGIN
  IF current_user <> 'anon' THEN RAISE EXCEPTION 'Anonymous proof must run as anon'; END IF;
  SELECT count(*) INTO n FROM public.crm_notes;
  RAISE EXCEPTION 'Anonymous actor may select CRM notes (% rows)', n;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'PASS: An anonymous caller cannot read notes';
END $$;
SELECT pg_temp.expect(NOT pg_temp.create_note(:'tenant_a', 'Forbidden', 'standard'), 'An anonymous caller cannot create a note');
SELECT pg_temp.expect(NOT pg_temp.insert_note(:'tenant_a', 'Forbidden', 'standard'), 'An anonymous caller cannot insert a note');
SELECT pg_temp.expect(NOT has_any_column_privilege('anon', 'public.crm_notes', 'INSERT'), 'Anonymous callers hold no INSERT on crm_notes');
RESET ROLE;

-- What the table holds in the end, read by its owner: every admitted write in
-- its own tenant, and nothing from a refused one.
SELECT pg_temp.expect(
  ARRAY(SELECT CASE tenant_id WHEN :'tenant_a' THEN 'A: ' ELSE 'B: ' END || title
          FROM public.crm_notes WHERE tenant_id IN (:'tenant_a', :'tenant_b')
         ORDER BY tenant_id, title COLLATE "C")
  = ARRAY['A: A created', 'A: A guarded', 'A: A restricted', 'A: A restricted created', 'A: A standard', 'B: B created', 'B: B standard'],
  'Only the admitted writes were stored, each in its own tenant');
ROLLBACK;
\o
\echo 'PASS: real local PostgreSQL CRM note RLS checks complete; every fixture rolled back'
