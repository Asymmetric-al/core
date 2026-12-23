BEGIN;
GRANT USAGE ON SCHEMA storage TO authenticated;
GRANT SELECT, INSERT ON storage.objects TO authenticated;
SELECT gen_random_uuid() AS a, gen_random_uuid() AS b, gen_random_uuid() AS staff,
       gen_random_uuid() AS donor, gen_random_uuid() AS session, gen_random_uuid() AS donor_session \gset
INSERT INTO public.tenants (id,name,slug) VALUES
  (:'a','Fixture A','read-'||:'a'),(:'b','Fixture B','read-'||:'b');
INSERT INTO auth.users(id) VALUES (:'staff'),(:'donor');
INSERT INTO authz.memberships(user_id,tenant_id,role,staff_role,is_active,is_tenant_admin) VALUES
  (:'staff',:'a','staff','finance',true,true),(:'staff',:'b','donor',null,true,false),
  (:'donor',:'b','donor',null,true,false);
INSERT INTO auth.sessions(id,user_id,created_at) VALUES
  (:'session',:'staff',now()),(:'donor_session',:'donor',now()-interval '13 hours');
INSERT INTO private.staff_sessions(session_id,last_seen_at) VALUES (:'session',now());
INSERT INTO storage.objects(bucket_id,name,owner) VALUES
  ('profiles','avatars/'||:'a'||'/'||:'staff'||'/existing',:'staff'),
  ('profiles','avatars/'||:'b'||'/'||:'staff'||'/existing',:'staff'),
  ('profiles','avatars/'||:'b'||'/'||:'donor'||'/existing',:'donor');

CREATE FUNCTION pg_temp.read_authority(person uuid, session uuid, tenant uuid, label text)
RETURNS TABLE(directory boolean, invitations boolean, storage_read boolean, storage_write boolean)
LANGUAGE plpgsql AS $$
DECLARE folder text := 'avatars/'||tenant::text||'/'||person::text||'/';
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',person,'session_id',session,'role','authenticated')::text,true);
  PERFORM set_config('request.headers',jsonb_build_object('x-asym-tenant',tenant)::text,true);
  BEGIN
    SELECT EXISTS(SELECT FROM public.tenant_member_directory(tenant)) INTO directory;
  EXCEPTION WHEN insufficient_privilege THEN directory := false;
  END;
  BEGIN
    PERFORM * FROM public.tenant_membership_invitations(tenant);
    invitations := true;
  EXCEPTION WHEN insufficient_privilege THEN invitations := false;
  END;
  SELECT EXISTS(SELECT FROM storage.objects WHERE name=folder||'existing') INTO storage_read;
  BEGIN
    INSERT INTO storage.objects(bucket_id,name,owner) VALUES ('profiles',folder||label,person);
    storage_write := true;
  EXCEPTION WHEN insufficient_privilege THEN storage_write := false;
  END;
  RETURN NEXT;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.read_authority(uuid,uuid,uuid,text) TO authenticated;
CREATE TEMP TABLE outcomes(label text, expected boolean[], actual boolean[]);
GRANT INSERT ON outcomes TO authenticated;
SET LOCAL ROLE authenticated;
INSERT INTO outcomes SELECT 'current staff',ARRAY[true,true,true,true],ARRAY[directory,invitations,storage_read,storage_write]
  FROM pg_temp.read_authority(:'staff',:'session',:'a','current');
RESET ROLE;
UPDATE auth.sessions SET created_at=now()-interval '13 hours' WHERE id=:'session';
SET LOCAL ROLE authenticated;
INSERT INTO outcomes SELECT 'expired staff',ARRAY[false,false,false,false],ARRAY[directory,invitations,storage_read,storage_write]
  FROM pg_temp.read_authority(:'staff',:'session',:'a','expired');
INSERT INTO outcomes SELECT 'staff in A acting as a donor in B',ARRAY[false,false,true,true],ARRAY[directory,invitations,storage_read,storage_write]
  FROM pg_temp.read_authority(:'staff',:'session',:'b','donor-in-b');
INSERT INTO outcomes SELECT 'donor only',ARRAY[false,false,true,true],ARRAY[directory,invitations,storage_read,storage_write]
  FROM pg_temp.read_authority(:'donor',:'donor_session',:'b','donor');
RESET ROLE;
UPDATE auth.sessions SET created_at=now()-interval '2 hours' WHERE id=:'session';
UPDATE private.staff_sessions SET last_seen_at=now()-interval '61 minutes' WHERE session_id=:'session';
SET LOCAL ROLE authenticated;
INSERT INTO outcomes SELECT 'idle staff',ARRAY[false,false,false,false],ARRAY[directory,invitations,storage_read,storage_write]
  FROM pg_temp.read_authority(:'staff',:'session',:'a','idle');
RESET ROLE;
DO $$
DECLARE unexpected text;
BEGIN
  SELECT string_agg(label||' '||actual::text,', ' ORDER BY label) INTO unexpected FROM outcomes WHERE expected IS DISTINCT FROM actual;
  IF unexpected IS NOT NULL THEN RAISE EXCEPTION 'Directory/invitations/Storage read/write: %', unexpected; END IF;
END $$;
ROLLBACK;
