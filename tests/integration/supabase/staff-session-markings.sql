-- AL-2671 N6 tie-off, item 6: every reader of the staff session gives the same
-- answers whatever its volatility and parallel marking. One person who is
-- staff (finance, administrator) in A and a donor in B is read in each session
-- state, acting in A and acting in B: those fourteen rows pass on the schema
-- before the marking migration and after it. The last two rows say when a
-- session is judged: at the start of the statement. One statement sets the
-- idle limit one second after its own start, sleeps across it and is still
-- answered as current; the next statement is refused. Neither row depends on
-- how long the runner takes to reach that statement.
BEGIN;
SELECT gen_random_uuid() AS a, gen_random_uuid() AS b, gen_random_uuid() AS person,
       gen_random_uuid() AS session \gset
INSERT INTO public.tenants (id,name,slug) VALUES
  (:'a','Markings A','markings-'||:'a'),(:'b','Markings B','markings-'||:'b');
INSERT INTO auth.users(id) VALUES (:'person');
INSERT INTO authz.memberships(user_id,tenant_id,role,staff_role,is_active,is_tenant_admin) VALUES
  (:'person',:'a','staff','finance',true,true),(:'person',:'b','donor',null,true,false);
INSERT INTO auth.sessions(id,user_id,created_at) VALUES (:'session',:'person',now());
INSERT INTO private.staff_sessions(session_id,last_seen_at) VALUES (:'session',now());

-- authz.caller_assignment runs as the definer that calls it, as in
-- public.tenant_member_directory.
CREATE FUNCTION pg_temp.caller_assignment(tenant uuid, role authz.membership_role)
RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$ SELECT authz.caller_assignment(tenant, role) $$;

CREATE FUNCTION pg_temp.answers(person uuid, session uuid, acting uuid, a uuid, b uuid)
RETURNS text[] LANGUAGE plpgsql AS $$
DECLARE
  label CONSTANT jsonb := jsonb_build_object(a::text,'A',b::text,'B');
  tenants text;
  assignment record;
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',person,'session_id',session,'role','authenticated')::text,true);
  PERFORM set_config('request.headers',jsonb_build_object('x-asym-tenant',acting)::text,true);
  SELECT string_agg(label->>t::text,',' ORDER BY label->>t::text) INTO tenants
    FROM authz.caller_tenant_ids() AS t WHERE label ? t::text;
  SELECT * INTO assignment FROM authz.request_assignment();
  RETURN ARRAY[
    'tenants='||coalesce(tenants,''),
    'assignment='||coalesce(label->>assignment.tenant_id::text,'')||'/'||coalesce(assignment.role::text,''),
    'current='||coalesce(label->>authz.current_tenant_id()::text,''),
    'staff='||(authz.assignment_is('staff') IS TRUE),
    'finance='||(authz.assignment_is('staff',ARRAY['finance']::authz.staff_role[]) IS TRUE),
    'donor='||(authz.assignment_is('donor') IS TRUE),
    'admin='||(authz.assignment_is_tenant_admin() IS TRUE),
    'member='||(authz.has_membership(acting) IS TRUE),
    'staff_member='||(authz.has_staff_membership(acting) IS TRUE),
    'caller_staff='||(pg_temp.caller_assignment(acting,'staff') IS NOT NULL),
    'caller_donor='||(pg_temp.caller_assignment(acting,'donor') IS NOT NULL)
  ];
END $$;

CREATE TEMP TABLE outcomes(label text, expected text[], actual text[]);
GRANT INSERT ON outcomes TO authenticated;

CREATE FUNCTION pg_temp.expect_in_a(current boolean) RETURNS text[] LANGUAGE sql AS $$
  SELECT CASE WHEN current THEN
    ARRAY['tenants=A,B','assignment=A/staff','current=A','staff=true','finance=true','donor=false','admin=true',
          'member=true','staff_member=true','caller_staff=true','caller_donor=false']
  ELSE
    ARRAY['tenants=B','assignment=/','current=','staff=false','finance=false','donor=false','admin=false',
          'member=false','staff_member=false','caller_staff=false','caller_donor=false']
  END;
$$;
CREATE FUNCTION pg_temp.expect_in_b(current boolean) RETURNS text[] LANGUAGE sql AS $$
  SELECT ARRAY[CASE WHEN current THEN 'tenants=A,B' ELSE 'tenants=B' END,'assignment=B/donor','current=B',
               'staff=false','finance=false','donor=true','admin=false',
               'member=true','staff_member=false','caller_staff=false','caller_donor=true'];
$$;

CREATE FUNCTION pg_temp.record_state(state text, current boolean, person uuid, session uuid, a uuid, b uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO outcomes VALUES
    (state||' acting in A', pg_temp.expect_in_a(current), pg_temp.answers(person,session,a,a,b)),
    (state||' acting in B', pg_temp.expect_in_b(current), pg_temp.answers(person,session,b,a,b));
END $$;
CREATE FUNCTION pg_temp.record_in_a(state text, current boolean, person uuid, session uuid, a uuid, b uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO outcomes VALUES
    (state||' acting in A', pg_temp.expect_in_a(current), pg_temp.answers(person,session,a,a,b));
END $$;
CREATE FUNCTION pg_temp.idle_limit_one_second_after_statement_start(session uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
  UPDATE private.staff_sessions
     SET ended_at=NULL, last_seen_at=statement_timestamp()-interval '60 minutes'+interval '1 second'
   WHERE session_id=session
$$;
CREATE FUNCTION pg_temp.record_in_a_after_sleep(state text, current boolean, person uuid, session uuid, a uuid, b uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.idle_limit_one_second_after_statement_start(session);
  PERFORM pg_sleep(2);
  PERFORM pg_temp.record_in_a(state, current, person, session, a, b);
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.caller_assignment(uuid,authz.membership_role),
  pg_temp.answers(uuid,uuid,uuid,uuid,uuid), pg_temp.expect_in_a(boolean),
  pg_temp.expect_in_b(boolean), pg_temp.record_state(text,boolean,uuid,uuid,uuid,uuid),
  pg_temp.record_in_a(text,boolean,uuid,uuid,uuid,uuid),
  pg_temp.idle_limit_one_second_after_statement_start(uuid),
  pg_temp.record_in_a_after_sleep(text,boolean,uuid,uuid,uuid,uuid) TO authenticated;

SET LOCAL ROLE authenticated;
SELECT pg_temp.record_state('fresh',true,:'person',:'session',:'a',:'b');
RESET ROLE;
UPDATE private.staff_sessions SET last_seen_at=now()-interval '59 minutes' WHERE session_id=:'session';
SET LOCAL ROLE authenticated;
SELECT pg_temp.record_state('idle 59 minutes',true,:'person',:'session',:'a',:'b');
RESET ROLE;
UPDATE private.staff_sessions SET last_seen_at=now()-interval '61 minutes' WHERE session_id=:'session';
SET LOCAL ROLE authenticated;
SELECT pg_temp.record_state('idle 61 minutes',false,:'person',:'session',:'a',:'b');
RESET ROLE;
DELETE FROM private.staff_sessions WHERE session_id=:'session';
SET LOCAL ROLE authenticated;
SELECT pg_temp.record_state('no record, provider session new',true,:'person',:'session',:'a',:'b');
RESET ROLE;
INSERT INTO private.staff_sessions(session_id,last_seen_at) VALUES (:'session',now());
UPDATE auth.sessions SET created_at=now()-interval '13 hours' WHERE id=:'session';
SET LOCAL ROLE authenticated;
SELECT pg_temp.record_state('older than 12 hours',false,:'person',:'session',:'a',:'b');
RESET ROLE;
UPDATE auth.sessions SET created_at=now() WHERE id=:'session';
UPDATE auth.sessions SET not_after=now()-interval '1 minute' WHERE id=:'session';
SET LOCAL ROLE authenticated;
SELECT pg_temp.record_state('past the provider end',false,:'person',:'session',:'a',:'b');
RESET ROLE;
UPDATE auth.sessions SET not_after=NULL WHERE id=:'session';
UPDATE private.staff_sessions SET ended_at=now() WHERE session_id=:'session';
SET LOCAL ROLE authenticated;
SELECT pg_temp.record_state('ended',false,:'person',:'session',:'a',:'b');
RESET ROLE;
-- Time passing before the sleeping statement begins, as on a slow runner,
-- changes neither of the last two rows.
SELECT pg_sleep(2.5);
SET LOCAL ROLE authenticated;
SELECT pg_temp.record_in_a_after_sleep('one statement sleeping across the idle limit',true,:'person',:'session',:'a',:'b');
SELECT pg_temp.record_in_a('the next statement after the idle limit',false,:'person',:'session',:'a',:'b');
RESET ROLE;

DO $$
DECLARE unexpected text; recorded int;
BEGIN
  SELECT count(*) INTO recorded FROM outcomes;
  IF recorded <> 16 THEN RAISE EXCEPTION 'expected 16 outcomes, recorded %', recorded; END IF;
  SELECT string_agg(label||' '||actual::text,'; ' ORDER BY label) INTO unexpected
    FROM outcomes WHERE expected IS DISTINCT FROM actual;
  IF unexpected IS NOT NULL THEN RAISE EXCEPTION 'staff session readers answered: %', unexpected; END IF;
END $$;
ROLLBACK;
