-- AL-2680 (WP7 part 4b, audit NA-06): anon reads no post, post comment,
-- reaction or location, and no signed-in reader reads a location.
-- Revocations only, plus the field-policy rows that classify the one
-- relation anon keeps (ruling WP7 4b (c), option A).
--
-- What it does, all in one transaction:
--   - revokes every privilege anon holds on public.posts, public.locations,
--     public.post_comments, public.post_fires, public.post_likes and
--     public.post_prayers, on the tables and on their columns;
--   - drops the five policies written for anon: "posts anonymous approved
--     read" and "post_comments|post_fires|post_likes|post_prayers anonymous
--     read";
--   - revokes every privilege authenticated holds on public.locations and
--     drops its one policy, "tanstack browser read": a signed-in member of
--     any organization read every published location of every other one.
--     Row security stays enabled, with no policy. Mission Control reads
--     locations through its server route, with the admin client and a tenant
--     filter;
--   - inserts the 30 baseline rows of public.field_policies (tenant_id null)
--     for public.currency_metadata's six columns over the five surfaces, as
--     docs/security/field-policies/manifest.json classifies them: category
--     public, visible to mission_control and public, nothing editable or
--     exportable;
--   - ends with assertions that raise (no other check runs on a hosted
--     database):
--       - anon holds no privilege on the six tables, and authenticated none
--         on public.locations, directly, through PUBLIC or through a role it
--         is a member of: no table privilege of SELECT,
--         INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER and MAINTAIN
--         (PostgreSQL 17, supabase/config.toml major_version) and no column
--         privilege;
--       - no policy on the six tables reaches anon, and none on
--         public.locations reaches authenticated, directly, through PUBLIC or
--         through a role it is a member of;
--       - the 30 rows stand with exactly those flags, so ON CONFLICT DO
--         NOTHING cannot hide a row already there with other flags.
--     They read the database as it stands at the commit: a grant or a policy
--     made after it is outside them. No sequence and no partition belongs to
--     the six tables (none has a serial or identity column, none is
--     partitioned, inherits or is inherited), so there is none to revoke.
-- currency_metadata keeps its grant and its policy "currency_metadata_read":
-- after this file anon reads one relation, currency_metadata, six columns.
--
-- Observed PostgreSQL 17 locks (guarded by SET LOCAL lock_timeout = '5s'):
--   - ACCESS EXCLUSIVE on public.posts, public.locations, public.post_comments,
--     public.post_fires, public.post_likes and public.post_prayers (the policy
--     changes)
--   - ROW EXCLUSIVE and ACCESS SHARE on public.field_policies (the inserted
--     rows and the assertion)
--
-- Safe to run twice: REVOKE and DROP POLICY IF EXISTS leave a closed table as
-- it is, the insert skips rows already there, and the assertions hold either
-- way.
--
-- This file has committed when this read-only check returns true (false
-- before it, never an error):
-- Check begins
--   SELECT NOT EXISTS (
--            SELECT 1
--              FROM unnest(ARRAY['posts', 'locations', 'post_comments',
--                     'post_fires', 'post_likes', 'post_prayers']) AS t(name)
--             WHERE has_any_column_privilege('anon', 'public.' || t.name, 'SELECT'))
--      AND NOT has_any_column_privilege('authenticated', 'public.locations', 'SELECT')
--      AND (SELECT count(*) FROM public.field_policies
--            WHERE record_type = 'currency_metadata' AND tenant_id IS NULL) = 30 AS committed;
-- Check ends
--
-- Down, as text (no rollback file): run by hand in one transaction; safe to
-- run twice. It restores anon's grants and policies, and authenticated's read
-- of public.locations, as they stood before this file, and deletes the 30
-- rows. With it, restore the five anonymous entries and the locations entry
-- (TO anon, authenticated) of docs/security/tenant-policy-exceptions.json,
-- the browser locations collection and its registry entry in
-- packages/database/collections, and the currency_metadata entries and floor
-- override this change added to the manifest and the census.
--   BEGIN;
--   GRANT SELECT ON TABLE public.locations, public.post_comments,
--     public.post_fires, public.post_likes, public.post_prayers TO anon;
--   GRANT SELECT (id, tenant_id, missionary_id, title, content, media,
--     image_url, post_type, type, visibility, status, like_count,
--     prayer_count, fires_count, comment_count, created_at, updated_at,
--     ministry_assignment_id) ON TABLE public.posts TO anon;
--   GRANT SELECT ON TABLE public.locations TO authenticated;
--   DROP POLICY IF EXISTS "tanstack browser read" ON public.locations;
--   CREATE POLICY "tanstack browser read" ON public.locations
--     FOR SELECT TO anon, authenticated
--     USING (status = 'published');
--   DROP POLICY IF EXISTS "posts anonymous approved read" ON public.posts;
--   CREATE POLICY "posts anonymous approved read" ON public.posts
--     FOR SELECT TO anon
--     USING (review_state = 'approved' AND status = 'published'
--            AND visibility = 'public' AND NOT worker_withheld);
--   DROP POLICY IF EXISTS "post_comments anonymous read" ON public.post_comments;
--   CREATE POLICY "post_comments anonymous read" ON public.post_comments
--     FOR SELECT TO anon
--     USING (EXISTS (SELECT 1 FROM public.posts parent_post
--                     WHERE parent_post.id = post_comments.post_id));
--   DROP POLICY IF EXISTS "post_fires anonymous read" ON public.post_fires;
--   CREATE POLICY "post_fires anonymous read" ON public.post_fires
--     FOR SELECT TO anon
--     USING (EXISTS (SELECT 1 FROM public.posts parent_post
--                     WHERE parent_post.id = post_fires.post_id));
--   DROP POLICY IF EXISTS "post_likes anonymous read" ON public.post_likes;
--   CREATE POLICY "post_likes anonymous read" ON public.post_likes
--     FOR SELECT TO anon
--     USING (EXISTS (SELECT 1 FROM public.posts parent_post
--                     WHERE parent_post.id = post_likes.post_id));
--   DROP POLICY IF EXISTS "post_prayers anonymous read" ON public.post_prayers;
--   CREATE POLICY "post_prayers anonymous read" ON public.post_prayers
--     FOR SELECT TO anon
--     USING (EXISTS (SELECT 1 FROM public.posts parent_post
--                     WHERE parent_post.id = post_prayers.post_id));
--   DELETE FROM public.field_policies
--    WHERE record_type = 'currency_metadata' AND tenant_id IS NULL
--      AND field_key IN ('code', 'exponent', 'stripe_charge_exponent',
--        'stripe_payout_exponent', 'stripe_charge_multiple',
--        'stripe_payout_multiple');
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;

BEGIN;

SET LOCAL lock_timeout = '5s';

REVOKE ALL ON TABLE
  public.posts,
  public.locations,
  public.post_comments,
  public.post_fires,
  public.post_likes,
  public.post_prayers
FROM anon;

DROP POLICY IF EXISTS "posts anonymous approved read" ON public.posts;
DROP POLICY IF EXISTS "post_comments anonymous read" ON public.post_comments;
DROP POLICY IF EXISTS "post_fires anonymous read" ON public.post_fires;
DROP POLICY IF EXISTS "post_likes anonymous read" ON public.post_likes;
DROP POLICY IF EXISTS "post_prayers anonymous read" ON public.post_prayers;

REVOKE ALL ON TABLE public.locations FROM authenticated;

DROP POLICY IF EXISTS "tanstack browser read" ON public.locations;

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  tenant_id,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT
  'currency_metadata',
  fields.field_key,
  surfaces.surface,
  NULL,
  surfaces.surface IN ('mission_control', 'public'),
  false,
  false,
  'public'::public.field_sensitivity_category
FROM (
  VALUES
    ('code'),
    ('exponent'),
    ('stripe_charge_exponent'),
    ('stripe_payout_exponent'),
    ('stripe_charge_multiple'),
    ('stripe_payout_multiple')
) AS fields(field_key)
CROSS JOIN unnest(
  ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']
) AS surfaces(surface)
ON CONFLICT DO NOTHING;

DO $assert$
DECLARE
  closed constant text[] := ARRAY[
    'posts', 'locations', 'post_comments', 'post_fires', 'post_likes',
    'post_prayers'
  ];
  table_privileges constant text[] := ARRAY[
    'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES',
    'TRIGGER', 'MAINTAIN'
  ];
  shut record;
  held text;
  matching integer;
  baseline integer;
BEGIN
  FOR shut IN
    SELECT 'anon'::text AS role, closed AS tables
    UNION ALL
    SELECT 'authenticated', ARRAY['locations']
  LOOP
    SELECT string_agg(c.relname || ' ' || p.privilege, ', '
                      ORDER BY c.relname, p.privilege)
      INTO held
      FROM pg_class c
     CROSS JOIN unnest(table_privileges) AS p(privilege)
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relname = ANY (shut.tables)
       AND has_table_privilege(shut.role, c.oid, p.privilege);
    IF held IS NOT NULL THEN
      RAISE EXCEPTION 'AL-2680 4b: % still holds a privilege on %', shut.role, held
        USING ERRCODE = '23514';
    END IF;

    SELECT string_agg(c.relname || '.' || a.attname, ', '
                      ORDER BY c.relname, a.attnum)
      INTO held
      FROM pg_class c
      JOIN pg_attribute a
        ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relname = ANY (shut.tables)
       AND has_column_privilege(shut.role, c.oid, a.attnum,
             'SELECT, INSERT, UPDATE, REFERENCES');
    IF held IS NOT NULL THEN
      RAISE EXCEPTION 'AL-2680 4b: % still holds a privilege on %', shut.role, held
        USING ERRCODE = '23514';
    END IF;

    SELECT string_agg(c.relname || ' "' || pol.polname || '"', ', '
                      ORDER BY c.relname, pol.polname)
      INTO held
      FROM pg_policy pol
      JOIN pg_class c ON c.oid = pol.polrelid
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relname = ANY (shut.tables)
       AND EXISTS (
         SELECT 1
           FROM unnest(pol.polroles) AS r(role_oid)
          WHERE r.role_oid = 0
             OR pg_has_role(shut.role, r.role_oid, 'MEMBER')
       );
    IF held IS NOT NULL THEN
      RAISE EXCEPTION 'AL-2680 4b: a policy still reaches %: %', shut.role, held
        USING ERRCODE = '23514';
    END IF;
  END LOOP;

  SELECT count(*) FILTER (
           WHERE visible = (surface IN ('mission_control', 'public'))
             AND NOT editable
             AND NOT exportable
             AND sensitivity_category = 'public'
             AND field_key IN ('code', 'exponent', 'stripe_charge_exponent',
               'stripe_payout_exponent', 'stripe_charge_multiple',
               'stripe_payout_multiple')
             AND surface IN ('mission_control', 'donor', 'missionary',
               'public', 'export')),
         count(*)
    INTO matching, baseline
    FROM public.field_policies
   WHERE record_type = 'currency_metadata' AND tenant_id IS NULL;
  IF matching <> 30 OR baseline <> 30 THEN
    RAISE EXCEPTION 'AL-2680 4b: currency_metadata has % baseline field_policies rows, % of them as classified; expected 30 and 30',
      baseline, matching
      USING ERRCODE = '23514';
  END IF;
END
$assert$;

NOTIFY pgrst, 'reload schema';

COMMIT;
