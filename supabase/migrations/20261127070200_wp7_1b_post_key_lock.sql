-- WP7 pull request 1b, "Review leftovers" (AL-2680; issue 2850, item 6 of
-- the list of 28 November). A post whose assignment key changes reads its
-- new worker's restriction under a share lock on that worker's Party, so a
-- move of the key and a restriction of the worker it moves to serialize, and
-- the moved post ends withheld whichever of the two commits first.
--
-- private.posts_review_on_write(), the BEFORE ROW trigger function of
-- public.posts (zzz_wp7_posts_review_on_write): its text from 20261127070000
-- with one change. On an UPDATE whose (tenant_id, ministry_assignment_id)
-- differs from the old row's and names a worker, it reads that worker's
-- Party FOR SHARE, as an INSERT already does, and sets worker_withheld from
-- it. Every other UPDATE (a reaction, an edit, a review decision, a
-- restriction's own write) reads the Party with no lock, as before, so no
-- such write waits on a Party. Owner, grants, trigger and answers are
-- unchanged.
--
-- Why: an invited worker's acceptance (pull request 2869) sets the worker's
-- login, and the re-derivation of that login's children moves the keys of
-- its posts. Without the lock a restriction committing while a move is in
-- flight leaves the moved post served: the move read the Party before the
-- restriction committed, and the restriction's update of the worker's posts
-- did not see the moved row.
--
-- The lock: FOR SHARE on the destination Party's row, taken inside the
-- post's UPDATE after the post's row lock and after WP5's advisory lock
-- ('ministry_assignment_key', organization:login), held to COMMIT. A
-- restriction or a lift holds that Party FOR UPDATE and then writes the
-- worker's posts. A move that comes first makes the restriction wait, and
-- the restriction's own update of the worker's posts, under a snapshot taken
-- after the move committed, withholds the moved post. A restriction that
-- comes first makes the move wait, and the move then reads the restricted
-- Party.
--
-- Lock order of each statement that reaches this trigger with a changed key:
-- - acceptance of an invitation naming a Party (tenant_guard.accept_
--   membership_invitation, private.accept_worker_invitation, 2869): the
--   organization's row FOR NO KEY UPDATE, the writer's lock, the caller's
--   membership rows, the invitation row, the Party FOR UPDATE, its worker
--   row, the login's key, the posts' rows, then this share lock on the same
--   Party, which it already holds: it never waits here;
-- - private.repair_ministry_assignment_ids() (owner only): the rows of
--   donors it corrects FOR UPDATE and writes them, then the rows of posts it
--   corrects FOR UPDATE, then for each post it moves its key and this lock;
-- - an owner's write of a worker row (public.missionaries): that row, the
--   keys of its old and new login in ascending order, the rows of the donors
--   it re-derives, then the rows of the posts, then for each moved post this
--   lock;
-- - an owner's UPDATE of public.posts that changes missionary_id or
--   tenant_id: each row in the statement's order, its key, this lock, so a
--   statement that moves several posts holds the rows it has written while
--   it waits on a later post's Party.
-- Against them, the commands that hold the Party first (tenant_guard):
-- restrict_worker_publication and lift_worker_restriction take the
-- organization's row FOR SHARE, the caller's membership row FOR SHARE, the
-- Party FOR UPDATE, then update public.parties, whose AFTER UPDATE trigger
-- (private.parties_withhold_posts) writes the worker's posts;
-- set_worker_identity takes the same rows, the Party FOR UPDATE and its
-- private.party_restricted row FOR UPDATE, and writes the posts only when it
-- sets a fresh worker's first level; the confirm of a level takes the same
-- rows and the Party. An owner's UPDATE of public.parties takes the Party,
-- then the posts through the same trigger. An acceptance and these commands
-- meet first on the organization's row, so they never wait on each other.
--
-- The cycles this lock makes possible, each between an owner-run statement
-- and a request or between two owner-run statements; none between two
-- requests:
-- - an acceptance and an owner's write of that worker's row (one worker,
--   one post suffice): the acceptance holds the Party FOR UPDATE and waits
--   for the worker row; the owner's write holds the worker row and, moving a
--   post onto that worker, waits here for the Party;
-- - an acceptance and the repair: the repair holds a post's row and waits
--   here for the Party (or, as before this file, for the login's key) while
--   the acceptance holds the Party and the key and waits for that post's
--   row;
-- - the repair, an owner's worker write or an owner's UPDATE of several
--   posts that moves one post off a Party's worker and another onto it, and
--   a restriction, a lift, a first set_worker_identity or an owner's UPDATE
--   of that Party: the statement holds the first post's row and waits here
--   for the Party; the other holds the Party and its trigger waits for that
--   post's row.
-- In each, PostgreSQL aborts one of the two with 40P01 (the one whose
-- deadlock check runs first once the cycle closes); nothing is written
-- wrongly and the other commits. What a person reads: an acceptance answers
-- 503, "This organization is busy right now. Try again." (pull request
-- 2869); the worker routes answer 503, "Mission Control is busy. Try again."
-- (RETRY); an owner runs the statement again. The six reaction functions
-- (public.atomic_like_post and the five others), an edit, a review decision
-- and parties_withhold_posts change counts, words or the withheld flag,
-- never the key, so they take no Party lock and never wait here.
--
-- Locks at migration time: the object lock on the replaced function only; no
-- table lock. lock_timeout stops a run rather than queue it.
--
-- What the running build does: nothing changes for it. No request of the
-- running build moves a post's key.
--
-- Recovery. The one statement is CREATE OR REPLACE and runs again unchanged;
-- a second run commits the same text. This file has committed when this
-- read-only check returns true (false before it, never an error):
-- Check begins
--   SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef('private.posts_review_on_write()'::pg_catalog.regprocedure), 'OLD.ministry_assignment_id') > 0 AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261127070200.
--
-- Down (one transaction; after the build that ships 2869 is rolled back):
-- the function's text from 20261127070000.
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   CREATE OR REPLACE FUNCTION private.posts_review_on_write()
--   \lines 294-354 of 20261127070000_wp7_1_review.sql
--   COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.posts_review_on_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_withheld BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_withheld := false;
    IF NEW.ministry_assignment_id IS NOT NULL THEN
      SELECT party.security_level IN ('restricted', 'high_risk') OR party.do_not_publish
        INTO v_withheld
        FROM public.missionaries AS worker
        JOIN public.parties AS party
          ON party.tenant_id = worker.tenant_id
         AND party.id = worker.party_id
       WHERE worker.tenant_id = NEW.tenant_id
         AND worker.id = NEW.ministry_assignment_id
         FOR SHARE OF party;
    END IF;
    NEW.worker_withheld := COALESCE(v_withheld, false);
    IF NEW.author_user_id IS NULL THEN
      SELECT profile.user_id
        INTO NEW.author_user_id
        FROM public.profiles AS profile
       WHERE profile.id = NEW.missionary_id;
    END IF;
    NEW.content_version := 1;
  ELSE
    NEW.author_user_id := OLD.author_user_id;
    NEW.content_version := OLD.content_version;
    IF NEW.ministry_assignment_id IS NOT NULL
       AND (NEW.tenant_id, NEW.ministry_assignment_id)
           IS DISTINCT FROM (OLD.tenant_id, OLD.ministry_assignment_id) THEN
      v_withheld := false;
      SELECT party.security_level IN ('restricted', 'high_risk') OR party.do_not_publish
        INTO v_withheld
        FROM public.missionaries AS worker
        JOIN public.parties AS party
          ON party.tenant_id = worker.tenant_id
         AND party.id = worker.party_id
       WHERE worker.tenant_id = NEW.tenant_id
         AND worker.id = NEW.ministry_assignment_id
         FOR SHARE OF party;
      NEW.worker_withheld := COALESCE(v_withheld, false);
    ELSE
      NEW.worker_withheld := private.ministry_assignment_withheld(NEW.tenant_id, NEW.ministry_assignment_id);
    END IF;
    IF NEW.title IS NOT DISTINCT FROM OLD.title
       AND NEW.content IS NOT DISTINCT FROM OLD.content
       AND NEW.media IS NOT DISTINCT FROM OLD.media
       AND NEW.image_url IS NOT DISTINCT FROM OLD.image_url
       AND NEW.visibility IS NOT DISTINCT FROM OLD.visibility
       AND NEW.post_type IS NOT DISTINCT FROM OLD.post_type
       AND NEW.type IS NOT DISTINCT FROM OLD.type
       AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
      RETURN NEW;
    END IF;
    NEW.content_version := OLD.content_version + 1;
  END IF;
  IF NEW.ministry_assignment_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.review_state = 'approved')
     AND private.ministry_update_mode(NEW.tenant_id, NEW.ministry_assignment_id) = 'automatic' THEN
    NEW.review_state := 'approved';
    NEW.reviewed_at := pg_catalog.now();
    NEW.review_reason := 'automatic';
  ELSE
    NEW.review_state := 'submitted';
    NEW.reviewed_at := NULL;
    NEW.review_reason := NULL;
  END IF;
  NEW.reviewed_by := NULL;
  NEW.reviewed_by_assignment_id := NULL;
  RETURN NEW;
END;
$$;

COMMIT;
