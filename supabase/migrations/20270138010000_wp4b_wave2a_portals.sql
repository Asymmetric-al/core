-- WP4b Wave 2A: Missionary Workspace, Donor Portal, Social, and Profile (AL-2677).
-- Expand-only migration: moves portal reads and writes onto caller-token RLS,
-- tenant_guard human commands, and scoped caller-token SECURITY DEFINER
-- readers/commands; aligns missionaries.social_links field policies with
-- manifest.json; and adds user_membership_tenants for cleanup-demo-users.
-- The 15 retired service_role-only functions (missionary_workspace_*,
-- authz.workspace_*, missionary_directory, missionary_own_record*) have zero
-- application callers and are scheduled for contract drop in WP5 once Wave 2A
-- is live.
--
-- Check begins
-- SELECT
--   (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--     WHERE (n.nspname = 'public' AND p.proname IN (
--       'decide_follower_request', 'update_missionary_partner',
--       'record_missionary_partner_activity', 'write_missionary_task',
--       'delete_own_ministry_update', 'missionary_own_workspace_record',
--       'missionary_tenant_directory', 'missionary_posted_effective_lines',
--       'missionary_own_partners', 'missionary_own_donor_activities',
--       'missionary_own_tasks', 'missionary_own_follower_requests',
--       'donor_own_gift_page', 'donor_own_lifetime', 'donor_own_pledges',
--       'donor_own_refund_entry_count', 'donor_own_receipt_file_states',
--       'donor_own_avatar_state', 'donor_own_donations',
--       'donor_own_feed_context', 'update_donor_portal_profile',
--       'feed_post_authors', 'react_to_ministry_update',
--       'update_own_profile', 'staff_resolve_metrics_worker',
--       'staff_donor_recipient_anonymity', 'user_membership_tenants'
--     ))) AS new_public_count,
--   (SELECT count(*) FROM public.field_policies
--     WHERE tenant_id IS NULL AND record_type = 'missionaries' AND field_key = 'social_links'
--       AND surface = 'missionary' AND visible AND editable AND NOT exportable
--       AND sensitivity_category = 'contact') AS social_links_aligned;
-- Check ends
--
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- UPDATE public.field_policies
--    SET sensitivity_category = 'security',
--        visible = FALSE,
--        editable = FALSE,
--        exportable = FALSE
--  WHERE tenant_id IS NULL
--    AND record_type = 'missionaries'
--    AND field_key = 'social_links'
--    AND surface = 'missionary';
--
-- UPDATE public.field_policies
--    SET sensitivity_category = 'security'
--  WHERE tenant_id IS NULL
--    AND record_type = 'missionaries'
--    AND field_key = 'social_links'
--    AND surface IN ('mission_control', 'donor', 'public', 'export');
--
-- DROP FUNCTION IF EXISTS public.user_membership_tenants(uuid);
-- DROP FUNCTION IF EXISTS public.staff_donor_recipient_anonymity(uuid[]);
-- DROP FUNCTION IF EXISTS public.staff_resolve_metrics_worker(uuid);
-- DROP FUNCTION IF EXISTS public.update_own_profile(uuid, jsonb, jsonb);
-- DROP FUNCTION IF EXISTS public.react_to_ministry_update(uuid, uuid, text);
-- DROP FUNCTION IF EXISTS public.feed_post_authors(uuid[]);
-- DROP FUNCTION IF EXISTS public.update_donor_portal_profile(uuid, jsonb, jsonb);
-- DROP FUNCTION IF EXISTS public.donor_own_feed_context();
-- DROP FUNCTION IF EXISTS public.donor_own_donations(integer, integer);
-- DROP FUNCTION IF EXISTS public.donor_own_avatar_state();
-- DROP FUNCTION IF EXISTS public.donor_own_receipt_file_states(uuid[]);
-- DROP FUNCTION IF EXISTS public.donor_own_refund_entry_count(uuid[]);
-- DROP FUNCTION IF EXISTS public.donor_own_pledges(integer);
-- DROP FUNCTION IF EXISTS public.donor_own_lifetime();
-- DROP FUNCTION IF EXISTS public.donor_own_gift_page(text, integer);
-- DROP FUNCTION IF EXISTS public.missionary_own_follower_requests();
-- DROP FUNCTION IF EXISTS public.missionary_own_tasks();
-- DROP FUNCTION IF EXISTS public.missionary_own_donor_activities(uuid[]);
-- DROP FUNCTION IF EXISTS public.missionary_own_partners(uuid[], integer, integer);
-- DROP FUNCTION IF EXISTS public.missionary_posted_effective_lines(date);
-- DROP FUNCTION IF EXISTS public.missionary_tenant_directory(integer, integer);
-- DROP FUNCTION IF EXISTS public.missionary_own_workspace_record();
-- DROP FUNCTION IF EXISTS public.delete_own_ministry_update(uuid, uuid, text, text);
-- DROP FUNCTION IF EXISTS public.write_missionary_task(uuid, text, uuid, jsonb);
-- DROP FUNCTION IF EXISTS public.record_missionary_partner_activity(uuid, uuid, text, text, text, timestamptz);
-- DROP FUNCTION IF EXISTS public.update_missionary_partner(uuid, uuid, jsonb);
-- DROP FUNCTION IF EXISTS public.decide_follower_request(uuid, text, uuid, text, text);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION IF EXISTS tenant_guard.delete_own_ministry_update(uuid, uuid, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.write_missionary_task(uuid, text, uuid, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.record_missionary_partner_activity(uuid, uuid, text, text, text, timestamptz);
-- DROP FUNCTION IF EXISTS tenant_guard.update_missionary_partner(uuid, uuid, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.decide_follower_request(uuid, text, uuid, text, text);
-- RESET ROLE;
-- DROP FUNCTION IF EXISTS private.caller_can_read_post(uuid, uuid, authz.membership_role, uuid, public.posts);
-- DROP FUNCTION IF EXISTS private.require_caller_staff_scope();
-- DROP FUNCTION IF EXISTS private.require_caller_donor_scope();
-- DROP FUNCTION IF EXISTS private.require_caller_missionary_worker();
-- DROP FUNCTION IF EXISTS private.donor_is_anonymous_to_recipient_by_id(uuid, uuid);
-- DROP FUNCTION IF EXISTS private.donor_is_restricted_by_id(uuid, uuid);
--
-- REVOKE DELETE ON public.posts FROM tenant_guard;
-- REVOKE SELECT, INSERT ON public.donor_activities FROM tenant_guard;
-- REVOKE SELECT, INSERT, UPDATE, DELETE ON public.missionary_tasks FROM tenant_guard;
-- REVOKE SELECT, UPDATE, DELETE ON public.follower_requests FROM tenant_guard;
-- REVOKE UPDATE (name, phone, mobile, work_phone, preferred_contact, type, status, frequency, location, website, organization, title, spouse, birthday, anniversary, notes, address, tags, updated_at) ON public.donors FROM tenant_guard;
-- REVOKE SELECT (ministry_assignment_id, phone, mobile, work_phone, preferred_contact, type, status, frequency, location, website, organization, title, spouse, birthday, anniversary, notes, tags, avatar_url) ON public.donors FROM tenant_guard;
--
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.donor_activities;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.missionary_tasks;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.follower_requests;
--
-- COMMIT;
-- SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;

SET LOCAL lock_timeout = '5s';

-- =============================================================================
-- 1. Align missionaries.social_links field policies with manifest.json
-- =============================================================================

UPDATE public.field_policies
   SET sensitivity_category = 'contact',
       visible = TRUE,
       editable = TRUE,
       exportable = FALSE
 WHERE tenant_id IS NULL
   AND record_type = 'missionaries'
   AND field_key = 'social_links'
   AND surface = 'missionary';

UPDATE public.field_policies
   SET sensitivity_category = 'contact'
 WHERE tenant_id IS NULL
   AND record_type = 'missionaries'
   AND field_key = 'social_links'
   AND surface IN ('mission_control', 'donor', 'public', 'export');

-- =============================================================================
-- 2. tenant_guard isolation policies and minimal table/column grants
-- =============================================================================

DROP POLICY IF EXISTS tenant_guard_isolation ON public.follower_requests;
CREATE POLICY tenant_guard_isolation
  ON public.follower_requests
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

DROP POLICY IF EXISTS tenant_guard_isolation ON public.missionary_tasks;
CREATE POLICY tenant_guard_isolation
  ON public.missionary_tasks
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

DROP POLICY IF EXISTS tenant_guard_isolation ON public.donor_activities;
CREATE POLICY tenant_guard_isolation
  ON public.donor_activities
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

GRANT SELECT, UPDATE, DELETE ON public.follower_requests TO tenant_guard;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.missionary_tasks TO tenant_guard;
GRANT SELECT, INSERT ON public.donor_activities TO tenant_guard;
GRANT DELETE ON public.posts TO tenant_guard;

GRANT SELECT (
  ministry_assignment_id,
  name,
  phone,
  mobile,
  work_phone,
  preferred_contact,
  type,
  status,
  frequency,
  location,
  website,
  organization,
  title,
  spouse,
  birthday,
  anniversary,
  notes,
  address,
  tags,
  avatar_url
) ON public.donors TO tenant_guard;

GRANT UPDATE (
  name,
  phone,
  mobile,
  work_phone,
  preferred_contact,
  type,
  status,
  frequency,
  location,
  website,
  organization,
  title,
  spouse,
  birthday,
  anniversary,
  notes,
  address,
  tags,
  updated_at
) ON public.donors TO tenant_guard;

-- =============================================================================
-- 3. Private helpers (postgres-owned, SET search_path = '')
-- =============================================================================

CREATE OR REPLACE FUNCTION private.donor_is_restricted_by_id(
  p_tenant_id UUID,
  p_donor_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_donor public.donors;
BEGIN
  SELECT d.*
    INTO v_donor
    FROM public.donors AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donor_id;
  IF NOT FOUND THEN
    RETURN TRUE;
  END IF;
  RETURN public.donor_is_restricted_party(v_donor);
END;
$$;

REVOKE ALL ON FUNCTION private.donor_is_restricted_by_id(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.donor_is_restricted_by_id(UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.donor_is_anonymous_to_recipient_by_id(
  p_tenant_id UUID,
  p_donor_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT NOT COALESCE(
    (
      SELECT pg_catalog.jsonb_typeof(d.giving_preferences) = 'object'
         AND pg_catalog.jsonb_typeof(d.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
         AND (d.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false'
        FROM public.donors AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.id = p_donor_id
    ),
    FALSE
  );
$$;

REVOKE ALL ON FUNCTION private.donor_is_anonymous_to_recipient_by_id(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.donor_is_anonymous_to_recipient_by_id(UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.require_caller_missionary_worker(
  OUT out_tenant_id UUID,
  OUT out_user_id UUID,
  OUT out_assignment_id UUID,
  OUT out_worker_id UUID
)
RETURNS RECORD
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_role authz.membership_role;
  v_worker_ids UUID[];
BEGIN
  out_user_id := auth.uid();
  IF out_user_id IS NULL THEN
    RAISE EXCEPTION 'missionary workspace requires authentication'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO out_assignment_id, out_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF out_assignment_id IS NULL
     OR out_tenant_id IS NULL
     OR v_role IS DISTINCT FROM 'missionary'::authz.membership_role THEN
    RAISE EXCEPTION 'active missionary assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.tenants AS t
     WHERE t.id = out_tenant_id
       AND t.status = 'active'
  ) THEN
    RAISE EXCEPTION 'tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(worker.id ORDER BY worker.id), '{}'::UUID[])
    INTO v_worker_ids
    FROM public.missionaries AS worker
    JOIN public.account_links AS link
      ON link.tenant_id = worker.tenant_id
     AND link.party_id = worker.party_id
   WHERE worker.tenant_id = out_tenant_id
     AND link.user_id = out_user_id;

  IF pg_catalog.cardinality(v_worker_ids) <> 1 THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
  END IF;

  out_worker_id := v_worker_ids[1];
END;
$$;

REVOKE ALL ON FUNCTION private.require_caller_missionary_worker()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.require_caller_donor_scope(
  OUT out_tenant_id UUID,
  OUT out_user_id UUID,
  OUT out_assignment_id UUID,
  OUT out_donor_id UUID
)
RETURNS RECORD
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_role authz.membership_role;
  v_donor_ids UUID[];
BEGIN
  out_user_id := auth.uid();
  IF out_user_id IS NULL THEN
    RAISE EXCEPTION 'donor portal requires authentication'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO out_assignment_id, out_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF out_assignment_id IS NULL
     OR out_tenant_id IS NULL
     OR v_role IS DISTINCT FROM 'donor'::authz.membership_role THEN
    RAISE EXCEPTION 'active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.tenants AS t
     WHERE t.id = out_tenant_id
       AND t.status = 'active'
  ) THEN
    RAISE EXCEPTION 'tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(d.id ORDER BY d.id), '{}'::UUID[])
    INTO v_donor_ids
    FROM public.account_links AS l
    JOIN public.donors AS d
      ON d.tenant_id = l.tenant_id
     AND d.party_id = l.party_id
   WHERE l.tenant_id = out_tenant_id
     AND l.user_id = out_user_id;

  IF pg_catalog.cardinality(v_donor_ids) > 1 THEN
    RAISE EXCEPTION 'Multiple donor records for this account'
      USING ERRCODE = '21000', HINT = 'multiple_donor_records';
  END IF;

  out_donor_id := CASE WHEN pg_catalog.cardinality(v_donor_ids) = 1 THEN v_donor_ids[1] ELSE NULL END;
END;
$$;

REVOKE ALL ON FUNCTION private.require_caller_donor_scope()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.require_caller_staff_scope(
  OUT out_tenant_id UUID,
  OUT out_user_id UUID,
  OUT out_assignment_id UUID
)
RETURNS RECORD
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_role authz.membership_role;
BEGIN
  out_user_id := auth.uid();
  IF out_user_id IS NULL THEN
    RAISE EXCEPTION 'staff metrics access requires authentication'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO out_assignment_id, out_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF out_assignment_id IS NULL
     OR out_tenant_id IS NULL
     OR v_role IS DISTINCT FROM 'staff'::authz.membership_role THEN
    RAISE EXCEPTION 'active staff assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.tenants AS t
     WHERE t.id = out_tenant_id
       AND t.status = 'active'
  ) THEN
    RAISE EXCEPTION 'tenant is not active'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.require_caller_staff_scope()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.caller_can_read_post(
  p_tenant_id UUID,
  p_user_id UUID,
  p_role authz.membership_role,
  p_assignment_id UUID,
  p_post public.posts
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_post.tenant_id = p_tenant_id
     AND (
       (
         p_post.author_user_id = p_user_id
         AND p_role = 'missionary'::authz.membership_role
       )
       OR (
         p_post.status = ANY (ARRAY['published'::TEXT, 'hidden'::TEXT, 'flagged'::TEXT])
         AND 'updates.review'::TEXT = ANY (authz.assignment_capabilities(p_assignment_id))
       )
       OR (
         p_post.review_state = 'approved'::TEXT
         AND p_post.status = 'published'::TEXT
         AND NOT p_post.worker_withheld
         AND (
           p_post.visibility = 'public'::TEXT
           OR p_role = 'staff'::authz.membership_role
           OR (
             p_post.visibility = 'partners_only'::TEXT
             AND p_role = 'donor'::authz.membership_role
             AND EXISTS (
               SELECT 1
                 FROM public.follows AS follow
                 JOIN public.donors AS donor
                   ON donor.tenant_id = follow.tenant_id
                  AND donor.id = follow.donor_id
                 JOIN public.account_links AS link
                   ON link.tenant_id = donor.tenant_id
                  AND link.party_id = donor.party_id
                WHERE follow.tenant_id = p_tenant_id
                  AND follow.status = 'approved'::TEXT
                  AND follow.ministry_assignment_id = p_post.ministry_assignment_id
                  AND link.user_id = p_user_id
             )
           )
         )
       )
     );
$$;

REVOKE ALL ON FUNCTION private.caller_can_read_post(UUID, UUID, authz.membership_role, UUID, public.posts)
  FROM PUBLIC, anon, authenticated, service_role;

-- =============================================================================
-- 4. Missionary workspace tenant_guard human commands + public INVOKER wrappers
-- =============================================================================

CREATE OR REPLACE FUNCTION tenant_guard.decide_follower_request(
  p_tenant_id UUID,
  p_operation TEXT,
  p_request_id UUID,
  p_status TEXT,
  p_access_level TEXT
)
RETURNS TABLE(
  id UUID,
  donor_id UUID,
  status TEXT,
  access_level TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_avatar_url TEXT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker UUID;
  v_request public.follower_requests;
  v_donor_name TEXT;
  v_donor_avatar_url TEXT;
  v_is_restricted BOOLEAN;
  v_anon_pref BOOLEAN;
  v_visible BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);

  IF p_operation = 'update' AND p_status IN ('approved', 'rejected') THEN
    UPDATE public.follower_requests AS request
       SET status = p_status,
           resolved_at = pg_catalog.now(),
           updated_at = pg_catalog.now(),
           access_level = CASE
             WHEN p_access_level IN ('view', 'comment') THEN p_access_level
             ELSE request.access_level
           END
     WHERE request.id = p_request_id
       AND request.tenant_id = p_tenant_id
       AND request.ministry_assignment_id = v_worker
       AND EXISTS (
         SELECT 1
           FROM public.donors AS donor
          WHERE donor.id = request.donor_id
            AND donor.tenant_id = request.tenant_id
       )
    RETURNING request.* INTO v_request;
  ELSIF p_operation = 'delete' THEN
    DELETE FROM public.follower_requests AS request
     WHERE request.id = p_request_id
       AND request.tenant_id = p_tenant_id
       AND request.ministry_assignment_id = v_worker
       AND EXISTS (
         SELECT 1
           FROM public.donors AS donor
          WHERE donor.id = request.donor_id
            AND donor.tenant_id = request.tenant_id
       )
    RETURNING request.* INTO v_request;
  ELSE
    RAISE EXCEPTION 'invalid follower request operation' USING ERRCODE = '22023';
  END IF;

  IF v_request.id IS NULL THEN
    RETURN;
  END IF;

  SELECT donor.name,
         donor.avatar_url,
         private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id),
         private.donor_is_restricted_by_id(p_tenant_id, donor.id)
    INTO v_donor_name,
         v_donor_avatar_url,
         v_anon_pref,
         v_is_restricted
    FROM public.donors AS donor
   WHERE donor.id = v_request.donor_id
     AND donor.tenant_id = v_request.tenant_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_visible := (v_is_restricted IS FALSE AND NOT v_anon_pref);

  RETURN QUERY
  SELECT v_request.id,
         CASE WHEN v_visible THEN v_request.donor_id ELSE NULL END,
         v_request.status,
         v_request.access_level,
         v_request.created_at,
         v_request.updated_at,
         CASE WHEN v_visible THEN v_donor_name ELSE NULL END,
         CASE WHEN v_visible THEN v_donor_avatar_url ELSE NULL END,
         pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', v_anon_pref),
         v_is_restricted;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.update_missionary_partner(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_patch JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker UUID;
  v_patch JSONB;
  v_donor UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);
  v_patch := COALESCE(p_patch, '{}'::JSONB);

  UPDATE public.donors AS donor
     SET name = CASE WHEN v_patch ? 'name' THEN v_patch->>'name' ELSE donor.name END,
         phone = CASE WHEN v_patch ? 'phone' THEN v_patch->>'phone' ELSE donor.phone END,
         mobile = CASE WHEN v_patch ? 'mobile' THEN v_patch->>'mobile' ELSE donor.mobile END,
         work_phone = CASE WHEN v_patch ? 'work_phone' THEN v_patch->>'work_phone' ELSE donor.work_phone END,
         preferred_contact = CASE WHEN v_patch ? 'preferred_contact' THEN v_patch->>'preferred_contact' ELSE donor.preferred_contact END,
         type = CASE WHEN v_patch ? 'type' THEN v_patch->>'type' ELSE donor.type END,
         status = CASE WHEN v_patch ? 'status' THEN v_patch->>'status' ELSE donor.status END,
         frequency = CASE WHEN v_patch ? 'frequency' THEN v_patch->>'frequency' ELSE donor.frequency END,
         location = CASE WHEN v_patch ? 'location' THEN v_patch->>'location' ELSE donor.location END,
         website = CASE WHEN v_patch ? 'website' THEN v_patch->>'website' ELSE donor.website END,
         organization = CASE WHEN v_patch ? 'organization' THEN v_patch->>'organization' ELSE donor.organization END,
         title = CASE WHEN v_patch ? 'title' THEN v_patch->>'title' ELSE donor.title END,
         spouse = CASE WHEN v_patch ? 'spouse' THEN v_patch->>'spouse' ELSE donor.spouse END,
         birthday = CASE
           WHEN v_patch ? 'birthday' THEN NULLIF(v_patch->>'birthday', '')::DATE
           ELSE donor.birthday
         END,
         anniversary = CASE
           WHEN v_patch ? 'anniversary' THEN NULLIF(v_patch->>'anniversary', '')::DATE
           ELSE donor.anniversary
         END,
         notes = CASE WHEN v_patch ? 'notes' THEN v_patch->>'notes' ELSE donor.notes END,
         address = CASE
           WHEN v_patch ? 'address' THEN
             CASE WHEN pg_catalog.jsonb_typeof(v_patch->'address') = 'null' THEN NULL ELSE v_patch->'address' END
           ELSE donor.address
         END,
         tags = CASE
           WHEN v_patch ? 'tags' THEN
             CASE
               WHEN pg_catalog.jsonb_typeof(v_patch->'tags') = 'null' THEN NULL
               ELSE ARRAY(SELECT pg_catalog.jsonb_array_elements_text(v_patch->'tags'))
             END
           ELSE donor.tags
         END,
         updated_at = pg_catalog.now()
   WHERE donor.id = p_donor_id
     AND donor.tenant_id = p_tenant_id
     AND donor.ministry_assignment_id = v_worker
     AND private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id) IS FALSE
     AND private.donor_is_restricted_by_id(p_tenant_id, donor.id) IS FALSE
  RETURNING donor.id INTO v_donor;

  RETURN v_donor;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.record_missionary_partner_activity(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_type TEXT,
  p_title TEXT,
  p_note TEXT,
  p_date TIMESTAMPTZ
)
RETURNS SETOF public.donor_activities
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);

  RETURN QUERY
  INSERT INTO public.donor_activities AS activity (
    tenant_id, donor_id, type, title, description, date
  )
  SELECT p_tenant_id, donor.id, p_type, p_title, p_note, p_date
    FROM public.donors AS donor
   WHERE donor.id = p_donor_id
     AND donor.tenant_id = p_tenant_id
     AND donor.ministry_assignment_id = v_worker
     AND private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id) IS FALSE
     AND private.donor_is_restricted_by_id(p_tenant_id, donor.id) IS FALSE
  RETURNING activity.*;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.write_missionary_task(
  p_tenant_id UUID,
  p_operation TEXT,
  p_task_id UUID,
  p_patch JSONB
)
RETURNS SETOF public.missionary_tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker UUID;
  v_patch JSONB;
  v_task public.missionary_tasks;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);
  v_patch := COALESCE(p_patch, '{}'::JSONB) - 'ministry_assignment_id';

  IF p_operation = 'create' THEN
    INSERT INTO public.missionary_tasks AS task (
      tenant_id, missionary_id, donor_id, title, description, task_type,
      status, priority, sort_key, due_date, completed_at
    )
    SELECT p_tenant_id,
           v_ctx.actor_id,
           patch.donor_id,
           patch.title,
           patch.description,
           patch.task_type,
           COALESCE(patch.status, 'pending'),
           COALESCE(patch.priority, 'medium'),
           COALESCE(patch.sort_key, 0),
           patch.due_date,
           patch.completed_at
      FROM pg_catalog.jsonb_populate_record(NULL::public.missionary_tasks, v_patch) AS patch
      LEFT JOIN public.donors AS donor
        ON donor.id = patch.donor_id
       AND donor.tenant_id = p_tenant_id
       AND donor.ministry_assignment_id = v_worker
     WHERE donor.id IS NOT NULL OR patch.donor_id IS NULL
    RETURNING task.* INTO v_task;

  ELSIF p_operation = 'update' THEN
    UPDATE public.missionary_tasks AS task
       SET (
         donor_id, title, description, task_type, status,
         priority, sort_key, due_date, completed_at
       ) = (
         SELECT COALESCE(
                  patch.donor_id,
                  (
                    SELECT d.id
                      FROM public.donors AS d
                     WHERE d.tenant_id = p_tenant_id
                       AND d.id = task.donor_id
                       AND d.ministry_assignment_id IS DISTINCT FROM v_worker
                  )
                ),
                patch.title,
                patch.description,
                patch.task_type,
                patch.status,
                patch.priority,
                patch.sort_key,
                patch.due_date,
                patch.completed_at
           FROM pg_catalog.jsonb_populate_record(task, v_patch) AS patch
       ),
       updated_at = pg_catalog.now()
     WHERE task.id = p_task_id
       AND task.tenant_id = p_tenant_id
       AND task.ministry_assignment_id = v_worker
       AND (
         NOT (v_patch ? 'donor_id')
         OR (v_patch->>'donor_id') IS NULL
         OR EXISTS (
           SELECT 1
             FROM public.donors AS donor
            WHERE donor.id = (v_patch->>'donor_id')::UUID
              AND donor.tenant_id = p_tenant_id
              AND donor.ministry_assignment_id = v_worker
         )
       )
    RETURNING task.id,
              task.missionary_id,
              (
                SELECT donor.id
                  FROM public.donors AS donor
                 WHERE donor.id = task.donor_id
                   AND donor.tenant_id = p_tenant_id
                   AND donor.ministry_assignment_id = v_worker
              ),
              task.title,
              task.description,
              task.task_type,
              task.status,
              task.priority,
              task.sort_key,
              task.due_date,
              task.completed_at,
              task.created_at,
              task.updated_at,
              task.tenant_id,
              task.ministry_assignment_id
    INTO v_task;

  ELSIF p_operation = 'delete' THEN
    DELETE FROM public.missionary_tasks AS task
     WHERE task.id = p_task_id
       AND task.tenant_id = p_tenant_id
       AND task.ministry_assignment_id = v_worker
    RETURNING task.* INTO v_task;

  ELSE
    RAISE EXCEPTION 'invalid task operation' USING ERRCODE = '22023';
  END IF;

  IF v_task.id IS NULL THEN
    RETURN;
  END IF;
  RETURN NEXT v_task;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_own_ministry_update(
  p_tenant_id UUID,
  p_post_id UUID,
  p_ip_address TEXT,
  p_user_agent TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker UUID;
  v_post UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);

  DELETE FROM public.posts AS post
   WHERE post.id = p_post_id
     AND post.tenant_id = p_tenant_id
     AND post.ministry_assignment_id = v_worker
     AND post.author_user_id = v_ctx.actor_id
  RETURNING post.id INTO v_post;

  IF v_post IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details, ip_address, user_agent
  )
  VALUES (
    p_tenant_id, v_ctx.actor_id, 'post_deleted', 'post', v_post::TEXT, '{}'::JSONB, p_ip_address, p_user_agent
  );

  RETURN v_post;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.update_missionary_partner(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.record_missionary_partner_activity(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.write_missionary_task(UUID, TEXT, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.delete_own_ministry_update(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION tenant_guard.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
  TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.update_missionary_partner(UUID, UUID, JSONB)
  TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.record_missionary_partner_activity(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.write_missionary_task(UUID, TEXT, UUID, JSONB)
  TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.delete_own_ministry_update(UUID, UUID, TEXT, TEXT)
  TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.update_missionary_partner(UUID, UUID, JSONB)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.record_missionary_partner_activity(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.write_missionary_task(UUID, TEXT, UUID, JSONB)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.delete_own_ministry_update(UUID, UUID, TEXT, TEXT)
  OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.decide_follower_request(
  p_tenant_id UUID,
  p_operation TEXT,
  p_request_id UUID,
  p_status TEXT DEFAULT NULL,
  p_access_level TEXT DEFAULT NULL
)
RETURNS TABLE(
  id UUID,
  donor_id UUID,
  status TEXT,
  access_level TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_avatar_url TEXT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN
)
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT * FROM tenant_guard.decide_follower_request(
    p_tenant_id, p_operation, p_request_id, p_status, p_access_level
  );
$$;

REVOKE ALL ON FUNCTION public.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_follower_request(UUID, TEXT, UUID, TEXT, TEXT)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.update_missionary_partner(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_patch JSONB
)
RETURNS UUID
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.update_missionary_partner(p_tenant_id, p_donor_id, p_patch);
$$;

REVOKE ALL ON FUNCTION public.update_missionary_partner(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_missionary_partner(UUID, UUID, JSONB)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.record_missionary_partner_activity(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_type TEXT,
  p_title TEXT,
  p_note TEXT,
  p_date TIMESTAMPTZ
)
RETURNS SETOF public.donor_activities
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT * FROM tenant_guard.record_missionary_partner_activity(
    p_tenant_id, p_donor_id, p_type, p_title, p_note, p_date
  );
$$;

REVOKE ALL ON FUNCTION public.record_missionary_partner_activity(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_missionary_partner_activity(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.write_missionary_task(
  p_tenant_id UUID,
  p_operation TEXT,
  p_task_id UUID DEFAULT NULL,
  p_patch JSONB DEFAULT '{}'::JSONB
)
RETURNS SETOF public.missionary_tasks
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT * FROM tenant_guard.write_missionary_task(
    p_tenant_id, p_operation, p_task_id, p_patch
  );
$$;

REVOKE ALL ON FUNCTION public.write_missionary_task(UUID, TEXT, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.write_missionary_task(UUID, TEXT, UUID, JSONB)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_own_ministry_update(
  p_tenant_id UUID,
  p_post_id UUID,
  p_ip_address TEXT DEFAULT NULL,
  p_user_agent TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.delete_own_ministry_update(
    p_tenant_id, p_post_id, p_ip_address, p_user_agent
  );
$$;

REVOKE ALL ON FUNCTION public.delete_own_ministry_update(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_own_ministry_update(UUID, UUID, TEXT, TEXT)
  TO authenticated;

-- =============================================================================
-- 5. Caller-token missionary readers (postgres-owned SECURITY DEFINER)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.missionary_own_workspace_record()
RETURNS TABLE(
  id UUID,
  tenant_id UUID,
  bio TEXT,
  mission_field TEXT,
  funding_goal BIGINT,
  current_funding BIGINT,
  tagline TEXT,
  location TEXT,
  phone TEXT,
  cover_url TEXT,
  social_links JSONB,
  timezone TEXT,
  region TEXT,
  worker_public_name TEXT,
  worker_public_profile JSONB,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  SELECT w.id,
         w.tenant_id,
         w.bio,
         w.mission_field,
         w.funding_goal,
         w.current_funding,
         w.tagline,
         w.location,
         w.phone,
         w.cover_url,
         w.social_links,
         w.timezone,
         w.region,
         private.worker_public_name_for(w.tenant_id, w.id),
         public.worker_public_profile(w),
         w.created_at,
         w.updated_at
    FROM public.missionaries AS w
   WHERE w.tenant_id = v_scope.tenant_id
     AND w.id = v_scope.worker_id;
END;
$$;

REVOKE ALL ON FUNCTION public.missionary_own_workspace_record()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_own_workspace_record()
  TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_tenant_directory(
  p_limit INTEGER DEFAULT 20,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE(
  id UUID,
  linked_user_id UUID,
  display_name TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_tenant_id UUID;
  v_role authz.membership_role;
  v_assignment_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'missionary directory requires authentication'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL
     OR v_tenant_id IS NULL
     OR v_role IS DISTINCT FROM 'missionary'::authz.membership_role THEN
    RAISE EXCEPTION 'active missionary assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.tenants AS t
     WHERE t.id = v_tenant_id
       AND t.status = 'active'
  ) THEN
    RAISE EXCEPTION 'tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT m.id,
         link.user_id AS linked_user_id,
         private.worker_public_name_for(m.tenant_id, m.id) AS display_name
    FROM public.missionaries AS m
    LEFT JOIN LATERAL (
      SELECT al.user_id
        FROM public.account_links AS al
       WHERE al.tenant_id = m.tenant_id
         AND al.party_id = m.party_id
       ORDER BY al.created_at, al.user_id
       LIMIT 1
    ) AS link ON TRUE
   WHERE m.tenant_id = v_tenant_id
   ORDER BY m.created_at, m.id
   LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 20), 200))
   OFFSET GREATEST(0, COALESCE(p_offset, 0));
END;
$$;

REVOKE ALL ON FUNCTION public.missionary_tenant_directory(INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_tenant_directory(INTEGER, INTEGER)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_posted_effective_lines(
  p_date_from DATE DEFAULT NULL
)
RETURNS TABLE(
  tenant_id UUID,
  posted_gift_id UUID,
  donation_id UUID,
  fund_id UUID,
  missionary_id UUID,
  legal_entity_id UUID,
  donor_id UUID,
  is_anonymous BOOLEAN,
  gift_date DATE,
  currency TEXT,
  effective_amount_cents BIGINT,
  fee_cover_amount_cents BIGINT,
  recorded_outside_asym BOOLEAN,
  posted_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  SELECT l.tenant_id,
         l.posted_gift_id,
         l.donation_id,
         l.fund_id,
         l.missionary_id,
         l.legal_entity_id,
         CASE WHEN l.is_anonymous IS FALSE THEN l.donor_id ELSE NULL END,
         l.is_anonymous,
         l.gift_date,
         l.currency,
         l.effective_amount_cents,
         l.fee_cover_amount_cents,
         l.recorded_outside_asym,
         l.posted_at
    FROM public.posted_gift_effective_lines_for_tenant(
      v_scope.tenant_id, NULL, NULL, v_scope.worker_id, p_date_from, NULL
    ) AS l;
END;
$$;

REVOKE ALL ON FUNCTION public.missionary_posted_effective_lines(DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_posted_effective_lines(DATE)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_own_partners(
  p_donor_ids UUID[] DEFAULT NULL,
  p_limit INTEGER DEFAULT NULL,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE(
  id UUID,
  tenant_id UUID,
  name TEXT,
  email TEXT,
  phone TEXT,
  mobile TEXT,
  work_phone TEXT,
  preferred_contact TEXT,
  avatar_url TEXT,
  location TEXT,
  type TEXT,
  status TEXT,
  giving_preferences JSONB,
  total_given BIGINT,
  first_gift_date DATE,
  last_gift_date TIMESTAMPTZ,
  last_gift_amount BIGINT,
  gift_count INTEGER,
  frequency TEXT,
  joined_date DATE,
  tags TEXT[],
  score NUMERIC,
  address JSONB,
  website TEXT,
  organization TEXT,
  title TEXT,
  birthday DATE,
  anniversary DATE,
  spouse TEXT,
  notes TEXT,
  has_active_pledge BOOLEAN,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_is_restricted_party BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  IF p_donor_ids IS NULL THEN
    RETURN QUERY
    SELECT d.id,
           d.tenant_id,
           CASE WHEN flags.visible THEN d.name ELSE NULL END,
           CASE WHEN flags.visible THEN d.email ELSE NULL END,
           CASE WHEN flags.visible THEN d.phone ELSE NULL END,
           CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
           CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
           CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
           CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
           CASE WHEN flags.visible THEN d.location ELSE NULL END,
           d.type,
           d.status,
           pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref),
           d.total_given,
           d.first_gift_date,
           d.last_gift_date,
           d.last_gift_amount,
           d.gift_count,
           d.frequency,
           d.joined_date,
           CASE WHEN flags.visible THEN d.tags ELSE NULL END,
           d.score,
           CASE WHEN flags.visible THEN d.address ELSE NULL END,
           CASE WHEN flags.visible THEN d.website ELSE NULL END,
           CASE WHEN flags.visible THEN d.organization ELSE NULL END,
           CASE WHEN flags.visible THEN d.title ELSE NULL END,
           CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
           CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
           CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
           CASE WHEN flags.visible THEN d.notes ELSE NULL END,
           d.has_active_pledge,
           d.created_at,
           d.updated_at,
           flags.is_restricted
      FROM public.donors AS d
      CROSS JOIN LATERAL (
        SELECT public.donor_is_restricted_party(d) AS is_restricted,
               NOT COALESCE(
                 pg_catalog.jsonb_typeof(d.giving_preferences) = 'object'
                 AND pg_catalog.jsonb_typeof(d.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
                 AND (d.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
                 FALSE
               ) AS anon_pref
      ) AS raw_flags
      CROSS JOIN LATERAL (
        SELECT raw_flags.is_restricted,
               raw_flags.anon_pref,
               (raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
      ) AS flags
     WHERE d.tenant_id = v_scope.tenant_id
       AND d.ministry_assignment_id = v_scope.worker_id
     ORDER BY d.created_at DESC NULLS LAST, d.id ASC
     LIMIT CASE
       WHEN p_limit IS NULL THEN NULL
       ELSE GREATEST(0, LEAST(p_limit, 250))
     END
     OFFSET GREATEST(0, COALESCE(p_offset, 0));
    RETURN;
  END IF;

  RETURN QUERY
  SELECT d.id,
         d.tenant_id,
         CASE WHEN flags.visible THEN d.name ELSE NULL END,
         CASE WHEN flags.visible THEN d.email ELSE NULL END,
         CASE WHEN flags.visible THEN d.phone ELSE NULL END,
         CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
         CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
         CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
         CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
         CASE WHEN flags.visible THEN d.location ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.type ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.status ELSE NULL END,
         pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref),
         CASE WHEN flags.own_ministry THEN d.total_given ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.first_gift_date ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.last_gift_date ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.last_gift_amount ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.gift_count ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.frequency ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.joined_date ELSE NULL END,
         CASE WHEN flags.visible THEN d.tags ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.score ELSE NULL END,
         CASE WHEN flags.visible THEN d.address ELSE NULL END,
         CASE WHEN flags.visible THEN d.website ELSE NULL END,
         CASE WHEN flags.visible THEN d.organization ELSE NULL END,
         CASE WHEN flags.visible THEN d.title ELSE NULL END,
         CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
         CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
         CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
         CASE WHEN flags.visible THEN d.notes ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.has_active_pledge ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.created_at ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.updated_at ELSE NULL END,
         flags.is_restricted
    FROM public.donors AS d
    CROSS JOIN LATERAL (
      SELECT (d.ministry_assignment_id = v_scope.worker_id) AS own_ministry,
             public.donor_is_restricted_party(d) AS is_restricted,
             NOT COALESCE(
               pg_catalog.jsonb_typeof(d.giving_preferences) = 'object'
               AND pg_catalog.jsonb_typeof(d.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
               AND (d.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
               FALSE
             ) AS anon_pref
    ) AS raw_flags
    CROSS JOIN LATERAL (
      SELECT raw_flags.own_ministry,
             raw_flags.is_restricted,
             raw_flags.anon_pref,
             (raw_flags.own_ministry AND raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
    ) AS flags
   WHERE d.tenant_id = v_scope.tenant_id
     AND d.id = ANY (p_donor_ids)
     AND (
       d.ministry_assignment_id = v_scope.worker_id
       OR EXISTS (
         SELECT 1
           FROM public.donations AS g
          WHERE g.tenant_id = v_scope.tenant_id
            AND g.missionary_id = v_scope.worker_id
            AND g.donor_id = d.id
       )
       OR EXISTS (
         SELECT 1
           FROM public.donor_pledges AS pl
          WHERE pl.tenant_id = v_scope.tenant_id
            AND pl.missionary_id = v_scope.worker_id
            AND pl.donor_id = d.id
       )
       OR EXISTS (
         SELECT 1
           FROM public.posted_gift_effective_lines_for_tenant(
             v_scope.tenant_id, NULL, NULL, v_scope.worker_id, NULL, NULL
           ) AS pg_line
          WHERE pg_line.donor_id = d.id
       )
     )
   ORDER BY d.created_at DESC NULLS LAST, d.id ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_own_partners(UUID[], INTEGER, INTEGER)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_own_donor_activities(
  p_donor_ids UUID[]
)
RETURNS SETOF public.donor_activities
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  SELECT activity.*
    FROM public.donor_activities AS activity
    JOIN public.donors AS donor
      ON donor.id = activity.donor_id
     AND donor.tenant_id = activity.tenant_id
   WHERE activity.tenant_id = v_scope.tenant_id
     AND activity.donor_id = ANY (COALESCE(p_donor_ids, '{}'::UUID[]))
     AND donor.ministry_assignment_id = v_scope.worker_id
     AND public.donor_is_restricted_party(donor) IS FALSE
     AND pg_catalog.jsonb_typeof(donor.giving_preferences) = 'object'
     AND pg_catalog.jsonb_typeof(donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
     AND (donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false'
   ORDER BY activity.date DESC, activity.id;
END;
$$;

REVOKE ALL ON FUNCTION public.missionary_own_donor_activities(UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_own_donor_activities(UUID[])
  TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_own_tasks()
RETURNS TABLE(
  id UUID,
  tenant_id UUID,
  donor_id UUID,
  title TEXT,
  description TEXT,
  task_type TEXT,
  status TEXT,
  priority TEXT,
  sort_key DOUBLE PRECISION,
  due_date TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_email TEXT,
  donor_avatar_url TEXT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  SELECT task.id,
         task.tenant_id,
         CASE WHEN flags.own_donor THEN donor.id END,
         task.title::TEXT,
         task.description,
         task.task_type::TEXT,
         task.status::TEXT,
         task.priority::TEXT,
         task.sort_key,
         task.due_date,
         task.completed_at,
         task.created_at,
         task.updated_at,
         CASE WHEN flags.visible THEN donor.name END,
         CASE WHEN flags.visible THEN donor.email END,
         CASE WHEN flags.visible THEN donor.avatar_url END,
         CASE
           WHEN flags.own_donor THEN pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref)
         END,
         CASE WHEN flags.own_donor THEN flags.is_restricted END
    FROM public.missionary_tasks AS task
    LEFT JOIN public.donors AS donor
      ON donor.id = task.donor_id
     AND donor.tenant_id = task.tenant_id
    CROSS JOIN LATERAL (
      SELECT (donor.id IS NOT NULL AND donor.ministry_assignment_id = task.ministry_assignment_id) AS own_donor,
             CASE
               WHEN donor.id IS NOT NULL AND donor.ministry_assignment_id = task.ministry_assignment_id
                 THEN public.donor_is_restricted_party(donor)
               ELSE NULL
             END AS is_restricted,
             CASE
               WHEN donor.id IS NOT NULL AND donor.ministry_assignment_id = task.ministry_assignment_id
                 THEN NOT COALESCE(
                   pg_catalog.jsonb_typeof(donor.giving_preferences) = 'object'
                   AND pg_catalog.jsonb_typeof(donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
                   AND (donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
                   FALSE
                 )
               ELSE TRUE
             END AS anon_pref
    ) AS raw_flags
    CROSS JOIN LATERAL (
      SELECT raw_flags.own_donor,
             raw_flags.is_restricted,
             raw_flags.anon_pref,
             (raw_flags.own_donor AND raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
    ) AS flags
   WHERE task.tenant_id = v_scope.tenant_id
     AND task.ministry_assignment_id = v_scope.worker_id
   ORDER BY task.sort_key ASC, task.due_date ASC NULLS LAST, task.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.missionary_own_tasks()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_own_tasks()
  TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_own_follower_requests()
RETURNS TABLE(
  id UUID,
  donor_id UUID,
  status TEXT,
  access_level TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_avatar_url TEXT,
  donor_total_given BIGINT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  WITH posted_named AS (
    SELECT v.donor_id,
           COALESCE(pg_catalog.sum(GREATEST(0::BIGINT, v.effective_amount_cents)), 0)::BIGINT AS posted_cents
      FROM public.posted_gift_effective_lines_for_tenant(v_scope.tenant_id, NULL, NULL, v_scope.worker_id) AS v
     WHERE NOT v.is_anonymous
       AND v.donor_id IS NOT NULL
     GROUP BY v.donor_id
  ),
  legacy_named AS (
    SELECT d.donor_id,
           COALESCE(
             pg_catalog.sum(
               GREATEST(0::BIGINT, d.amount::BIGINT - COALESCE(d.refund_amount, 0)::BIGINT)
             ),
             0
           )::BIGINT AS legacy_cents
      FROM public.donations AS d
     WHERE d.tenant_id = v_scope.tenant_id
       AND d.missionary_id = v_scope.worker_id
       AND d.donor_id IS NOT NULL
       AND d.intake_format <> 'line_based'
       AND d.status IN ('completed', 'succeeded', 'success')
       AND COALESCE(d.is_anonymous, FALSE) = FALSE
     GROUP BY d.donor_id
  )
  SELECT request.id,
         CASE WHEN flags.visible THEN request.donor_id ELSE NULL END,
         request.status,
         request.access_level,
         request.created_at,
         request.updated_at,
         CASE WHEN flags.visible THEN donor.name ELSE NULL END,
         CASE WHEN flags.visible THEN donor.avatar_url ELSE NULL END,
         (COALESCE(lg.legacy_cents, 0::BIGINT) + COALESCE(pt.posted_cents, 0::BIGINT))::BIGINT,
         pg_catalog.jsonb_build_object('defaultAnonymousToRecipient', flags.anon_pref),
         flags.is_restricted
    FROM public.follower_requests AS request
    JOIN public.donors AS donor
      ON donor.id = request.donor_id
     AND donor.tenant_id = request.tenant_id
    CROSS JOIN LATERAL (
      SELECT public.donor_is_restricted_party(donor) AS is_restricted,
             NOT COALESCE(
               pg_catalog.jsonb_typeof(donor.giving_preferences) = 'object'
               AND pg_catalog.jsonb_typeof(donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
               AND (donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
               FALSE
             ) AS anon_pref
    ) AS raw_flags
    CROSS JOIN LATERAL (
      SELECT raw_flags.is_restricted,
             raw_flags.anon_pref,
             (raw_flags.is_restricted IS FALSE AND NOT raw_flags.anon_pref) AS visible
    ) AS flags
    LEFT JOIN legacy_named AS lg
      ON lg.donor_id = donor.id
    LEFT JOIN posted_named AS pt
      ON pt.donor_id = donor.id
   WHERE request.tenant_id = v_scope.tenant_id
     AND request.ministry_assignment_id = v_scope.worker_id
   ORDER BY request.created_at DESC, request.id;
END;
$$;

REVOKE ALL ON FUNCTION public.missionary_own_follower_requests()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_own_follower_requests()
  TO authenticated;

-- =============================================================================
-- 6. Caller-token donor readers & atomic update command (postgres-owned DEFINER)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.donor_own_gift_page(
  p_after TEXT DEFAULT '',
  p_limit INTEGER DEFAULT 100
)
RETURNS TABLE(
  gift_key TEXT,
  donation JSONB,
  posted_lines JSONB,
  intakes_complete BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT p.gift_key,
         CASE
           WHEN p.donation IS NOT NULL THEN
             p.donation - 'stripe_payment_intent_id' - 'stripe_charge_id'
           ELSE NULL
         END,
         p.posted_lines,
         p.intakes_complete
    FROM public.donor_portal_gift_page(
      v_scope.tenant_id, v_scope.donor_id, v_scope.user_id, COALESCE(p_after, ''), COALESCE(p_limit, 100)
    ) AS p;
END;
$$;

REVOKE ALL ON FUNCTION public.donor_own_gift_page(TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_own_gift_page(TEXT, INTEGER)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.donor_own_lifetime()
RETURNS TABLE(
  given_cents BIGINT,
  gift_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL THEN
    RETURN QUERY SELECT 0::BIGINT, 0::BIGINT;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT l.given_cents, l.gift_count
    FROM public.donor_portal_login_lifetime(
      v_scope.tenant_id, v_scope.donor_id, v_scope.user_id
    ) AS l;
END;
$$;

REVOKE ALL ON FUNCTION public.donor_own_lifetime()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_own_lifetime()
  TO authenticated;

CREATE OR REPLACE FUNCTION public.donor_own_pledges(
  p_limit INTEGER DEFAULT 50
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
  v_rows JSONB;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL THEN
    RETURN '[]'::JSONB;
  END IF;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(row_obj ORDER BY created_at DESC, id),
    '[]'::JSONB
  )
    INTO v_rows
    FROM (
      SELECT pl.id,
             pl.created_at,
             pg_catalog.jsonb_build_object(
               'id', pl.id,
               'tenant_id', pl.tenant_id,
               'amount', pl.amount,
               'currency', pl.currency,
               'frequency', pl.frequency,
               'status', pl.status,
               'start_date', pl.start_date,
               'end_date', pl.end_date,
               'next_payment_date', pl.next_payment_date,
               'next_charge_at', pl.next_charge_at,
               'last_charge_at', pl.last_charge_at,
               'total_paid', pl.total_paid,
               'total_expected', pl.total_expected,
               'payments_completed', pl.payments_completed,
               'payments_remaining', pl.payments_remaining,
               'payment_method', pl.payment_method,
               'billing_day_of_month', pl.billing_day_of_month,
               'billing_timezone', pl.billing_timezone,
               'retry_count', pl.retry_count,
               'failed_charge_count', pl.failed_charge_count,
               'paused_at', pl.paused_at,
               'has_stripe_subscription', (pl.stripe_subscription_id IS NOT NULL),
               'fund', CASE
                 WHEN f.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                   'id', f.id,
                   'name', public.donor_fund_label(f)
                 )
                 ELSE NULL
               END,
               'missionary', CASE
                 WHEN m.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                   'id', m.id,
                   'worker_public_name', public.donor_worker_label(m),
                   'worker_public_profile', public.worker_public_profile(m)
                 )
                 ELSE NULL
               END
             ) AS row_obj
        FROM public.donor_pledges AS pl
        LEFT JOIN public.funds AS f
          ON f.tenant_id = pl.tenant_id
         AND f.id = pl.fund_id
        LEFT JOIN public.missionaries AS m
          ON m.tenant_id = pl.tenant_id
         AND m.id = pl.missionary_id
       WHERE pl.tenant_id = v_scope.tenant_id
         AND pl.donor_id = v_scope.donor_id
       ORDER BY pl.created_at DESC, pl.id
       LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 50), 200))
    ) AS sub;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.donor_own_pledges(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_own_pledges(INTEGER)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.donor_own_refund_entry_count(
  p_posted_gift_ids UUID[]
)
RETURNS BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
  v_count BIGINT;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL OR p_posted_gift_ids IS NULL OR pg_catalog.cardinality(p_posted_gift_ids) = 0 THEN
    RETURN 0::BIGINT;
  END IF;

  SELECT pg_catalog.count(*)::BIGINT
    INTO v_count
    FROM public.posted_gift_entries AS e
    JOIN public.posted_gifts AS g
      ON g.tenant_id = e.tenant_id
     AND g.id = e.posted_gift_id
   WHERE e.tenant_id = v_scope.tenant_id
     AND g.donor_id = v_scope.donor_id
     AND e.entry_kind IN ('refund_reversal', 'refund_reinstatement')
     AND e.posted_gift_id = ANY (p_posted_gift_ids);

  RETURN COALESCE(v_count, 0::BIGINT);
END;
$$;

REVOKE ALL ON FUNCTION public.donor_own_refund_entry_count(UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_own_refund_entry_count(UUID[])
  TO authenticated;

CREATE OR REPLACE FUNCTION public.donor_own_receipt_file_states(
  p_posted_gift_ids UUID[]
)
RETURNS TABLE(
  posted_gift_id UUID,
  facts_id UUID,
  facts_version INTEGER,
  template_version INTEGER,
  status TEXT,
  claimed_at TIMESTAMPTZ,
  receipt_file_reissue_pending BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL OR p_posted_gift_ids IS NULL OR pg_catalog.cardinality(p_posted_gift_ids) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH latest_facts AS (
    SELECT DISTINCT ON (f.posted_gift_id)
           f.id AS facts_id,
           f.posted_gift_id,
           f.facts_version,
           f.donor_id
      FROM public.gift_receipt_facts AS f
     WHERE f.tenant_id = v_scope.tenant_id
       AND f.posted_gift_id = ANY (p_posted_gift_ids)
     ORDER BY f.posted_gift_id, f.facts_version DESC
  ),
  latest_files AS (
    SELECT DISTINCT ON (rf.facts_id)
           rf.facts_id,
           rf.template_version,
           rf.status,
           rf.claimed_at,
           public.receipt_file_reissue_pending(rf) AS receipt_file_reissue_pending
      FROM public.gift_receipt_files AS rf
      JOIN latest_facts AS lf
        ON lf.facts_id = rf.facts_id
     WHERE rf.tenant_id = v_scope.tenant_id
       AND lf.donor_id = v_scope.donor_id
     ORDER BY rf.facts_id, rf.template_version DESC
  )
  SELECT lf.posted_gift_id,
         lf.facts_id,
         lf.facts_version,
         rf.template_version,
         rf.status,
         rf.claimed_at,
         rf.receipt_file_reissue_pending
    FROM latest_facts AS lf
    JOIN latest_files AS rf
      ON rf.facts_id = lf.facts_id
   WHERE lf.donor_id = v_scope.donor_id;
END;
$$;

REVOKE ALL ON FUNCTION public.donor_own_receipt_file_states(UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_own_receipt_file_states(UUID[])
  TO authenticated;

CREATE OR REPLACE FUNCTION public.donor_own_avatar_state()
RETURNS TABLE(
  state TEXT,
  asset_id UUID
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_assignment_id UUID;
  v_tenant_id UUID;
  v_role authz.membership_role;
  v_donor_ids UUID[];
  v_donor_id UUID;
  v_asset_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'donor portal requires authentication'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL
     OR v_tenant_id IS NULL
     OR v_role IS DISTINCT FROM 'donor'::authz.membership_role THEN
    RAISE EXCEPTION 'active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.tenants AS t
     WHERE t.id = v_tenant_id
       AND t.status = 'active'
  ) THEN
    RAISE EXCEPTION 'tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(d.id ORDER BY d.id), '{}'::UUID[])
    INTO v_donor_ids
    FROM public.account_links AS l
    JOIN public.donors AS d
      ON d.tenant_id = l.tenant_id
     AND d.party_id = l.party_id
   WHERE l.tenant_id = v_tenant_id
     AND l.user_id = v_user_id;

  IF pg_catalog.cardinality(v_donor_ids) > 1 THEN
    RETURN QUERY SELECT 'none'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  v_donor_id := CASE WHEN pg_catalog.cardinality(v_donor_ids) = 1 THEN v_donor_ids[1] ELSE NULL END;

  SELECT da.asset_id
    INTO v_asset_id
    FROM public.donor_avatar_uploads AS da
   WHERE da.tenant_id = v_tenant_id
     AND da.user_id = v_user_id
     AND (v_donor_id IS NULL OR da.donor_id = v_donor_id)
     AND da.is_current
   ORDER BY da.created_at DESC
   LIMIT 1;

  IF v_asset_id IS NOT NULL THEN
    RETURN QUERY SELECT 'current'::TEXT, v_asset_id;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.donor_avatar_clears AS dc
     WHERE dc.tenant_id = v_tenant_id
       AND dc.user_id = v_user_id
       AND (v_donor_id IS NULL OR dc.donor_id = v_donor_id)
  ) THEN
    RETURN QUERY SELECT 'cleared'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  RETURN QUERY SELECT 'none'::TEXT, NULL::UUID;
END;
$$;

REVOKE ALL ON FUNCTION public.donor_own_avatar_state()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_own_avatar_state()
  TO authenticated;

CREATE OR REPLACE FUNCTION public.donor_own_donations(
  p_limit INTEGER DEFAULT 20,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
  v_profile JSONB;
  v_rows JSONB;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL THEN
    RETURN '[]'::JSONB;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'id', pr.id,
           'email', pr.email,
           'first_name', pr.first_name,
           'last_name', pr.last_name,
           'full_name', pr.full_name,
           'display_name', pr.display_name,
           'avatar_url', pr.avatar_url
         )
    INTO v_profile
    FROM public.profiles AS pr
   WHERE pr.user_id = v_scope.user_id
      OR pr.id = v_scope.user_id
   ORDER BY (pr.user_id IS NOT DISTINCT FROM v_scope.user_id) DESC
   LIMIT 1;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(row_obj ORDER BY created_at DESC, id),
    '[]'::JSONB
  )
    INTO v_rows
    FROM (
      SELECT d.id,
             d.created_at,
             pg_catalog.jsonb_build_object(
               'id', d.id,
               'tenant_id', d.tenant_id,
               'donor_id', d.donor_id,
               'missionary_id', d.missionary_id,
               'fund_id', d.fund_id,
               'amount', d.amount,
               'refund_amount', d.refund_amount,
               'currency', d.currency,
               'status', d.status,
               'donation_type', d.donation_type,
               'payment_method', d.payment_method,
               'is_recurring', d.is_recurring,
               'recurring_interval', d.recurring_interval,
               'gift_date', d.gift_date,
               'processed_at', d.processed_at,
               'completed_at', d.completed_at,
               'failed_at', d.failed_at,
               'refunded_at', d.refunded_at,
               'is_anonymous', d.is_anonymous,
               'intake_format', d.intake_format,
               'created_at', d.created_at,
               'updated_at', d.updated_at,
               'donor', pg_catalog.jsonb_build_object(
                 'id', v_scope.donor_id,
                 'profile', v_profile
               ),
               'missionary', CASE
                 WHEN m.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                   'id', m.id,
                   'tenant_id', m.tenant_id,
                   'worker_public_profile', public.worker_public_profile(m),
                   'mission_field', m.mission_field,
                   'funding_goal', m.funding_goal,
                   'current_funding', m.current_funding,
                   'created_at', m.created_at,
                   'updated_at', m.updated_at,
                   'worker_public_name', public.worker_public_name(m),
                   'profile', CASE
                     WHEN ml.user_id IS NOT NULL THEN pg_catalog.jsonb_build_object('id', ml.user_id)
                     ELSE NULL
                   END
                 )
                 ELSE NULL
               END
             ) AS row_obj
        FROM public.donations AS d
        LEFT JOIN public.missionaries AS m
          ON m.tenant_id = d.tenant_id
         AND m.id = d.missionary_id
        LEFT JOIN LATERAL (
          SELECT al.user_id
            FROM public.account_links AS al
           WHERE al.tenant_id = m.tenant_id
             AND al.party_id = m.party_id
           ORDER BY al.created_at, al.user_id
           LIMIT 1
        ) AS ml ON m.id IS NOT NULL
       WHERE d.tenant_id = v_scope.tenant_id
         AND d.donor_id = v_scope.donor_id
         AND NOT (
           d.intake_format = 'line_based'
           AND EXISTS (
             SELECT 1
               FROM public.staged_gift_holds AS h
              WHERE h.tenant_id = d.tenant_id
                AND h.donation_id = d.id
                AND h.resolved_at IS NULL
                AND h.reason IN ('name_mismatch', 'possible_duplicate')
           )
         )
       ORDER BY d.created_at DESC, d.id
       LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 20), 200))
       OFFSET GREATEST(0, COALESCE(p_offset, 0))
    ) AS sub;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.donor_own_donations(INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_own_donations(INTEGER, INTEGER)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.donor_own_feed_context()
RETURNS TABLE(donor_id UUID)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NOT NULL THEN
    RETURN QUERY SELECT v_scope.donor_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.donor_own_feed_context()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_own_feed_context()
  TO authenticated;

CREATE OR REPLACE FUNCTION public.update_donor_portal_profile(
  p_tenant_id UUID,
  p_profile_patch JSONB DEFAULT '{}'::JSONB,
  p_donor_patch JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_assignment_id UUID;
  v_req_tenant_id UUID;
  v_role authz.membership_role;
  v_tenant_status TEXT;
  v_donor_ids UUID[];
  v_donor_id UUID;
  v_profile_id UUID;
  v_profile_patch JSONB := COALESCE(p_profile_patch, '{}'::JSONB);
  v_donor_patch JSONB := COALESCE(p_donor_patch, '{}'::JSONB);
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF v_user_id IS NULL OR p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'update_donor_portal_profile: authentication and tenant are required'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_req_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL
     OR v_req_tenant_id IS DISTINCT FROM p_tenant_id
     OR v_role IS DISTINCT FROM 'donor'::authz.membership_role THEN
    RAISE EXCEPTION 'update_donor_portal_profile: active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'update_donor_portal_profile: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.id = v_assignment_id
      AND m.tenant_id = p_tenant_id
      AND m.user_id = v_user_id
      AND m.role = 'donor'::authz.membership_role
      AND m.is_active
      AND m.revoked_at IS NULL
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'update_donor_portal_profile: active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(d.id ORDER BY d.id), '{}'::UUID[])
    INTO v_donor_ids
    FROM public.account_links AS l
    JOIN public.donors AS d
      ON d.tenant_id = l.tenant_id
     AND d.party_id = l.party_id
   WHERE l.tenant_id = p_tenant_id
     AND l.user_id = v_user_id;

  IF pg_catalog.cardinality(v_donor_ids) > 1 THEN
    RAISE EXCEPTION 'Multiple donor records for this account'
      USING ERRCODE = '21000', HINT = 'multiple_donor_records';
  END IF;
  IF pg_catalog.cardinality(v_donor_ids) <> 1 THEN
    RAISE EXCEPTION 'Donor profile not found'
      USING ERRCODE = 'P0002';
  END IF;
  v_donor_id := v_donor_ids[1];

  SELECT p.id
    INTO v_profile_id
    FROM public.profiles AS p
   WHERE p.user_id = v_user_id OR p.id = v_user_id
   ORDER BY (p.user_id IS NOT DISTINCT FROM v_user_id) DESC
   LIMIT 1
     FOR UPDATE;

  PERFORM 1
     FROM public.donors AS d
    WHERE d.tenant_id = p_tenant_id
      AND d.id = v_donor_id
      FOR UPDATE;

  IF v_profile_id IS NOT NULL AND v_profile_patch <> '{}'::JSONB THEN
    UPDATE public.profiles AS p
       SET first_name = CASE WHEN v_profile_patch ? 'first_name' THEN v_profile_patch->>'first_name' ELSE p.first_name END,
           last_name = CASE WHEN v_profile_patch ? 'last_name' THEN v_profile_patch->>'last_name' ELSE p.last_name END,
           full_name = CASE WHEN v_profile_patch ? 'full_name' THEN v_profile_patch->>'full_name' ELSE p.full_name END,
           display_name = CASE WHEN v_profile_patch ? 'display_name' THEN v_profile_patch->>'display_name' ELSE p.display_name END,
           phone = CASE WHEN v_profile_patch ? 'phone' THEN v_profile_patch->>'phone' ELSE p.phone END,
           updated_at = v_now
     WHERE p.id = v_profile_id;
  END IF;

  IF v_donor_patch <> '{}'::JSONB THEN
    UPDATE public.donors AS d
       SET name = CASE WHEN v_donor_patch ? 'name' THEN v_donor_patch->>'name' ELSE d.name END,
           phone = CASE WHEN v_donor_patch ? 'phone' THEN v_donor_patch->>'phone' ELSE d.phone END,
           mobile = CASE WHEN v_donor_patch ? 'mobile' THEN v_donor_patch->>'mobile' ELSE d.mobile END,
           preferred_contact = CASE WHEN v_donor_patch ? 'preferred_contact' THEN v_donor_patch->>'preferred_contact' ELSE d.preferred_contact END,
           location = CASE WHEN v_donor_patch ? 'location' THEN v_donor_patch->>'location' ELSE d.location END,
           address = CASE
             WHEN v_donor_patch ? 'address' THEN
               CASE WHEN pg_catalog.jsonb_typeof(v_donor_patch->'address') = 'null' THEN NULL ELSE v_donor_patch->'address' END
             ELSE d.address
           END,
           giving_preferences = CASE
             WHEN v_donor_patch ? 'giving_preferences' THEN
               CASE WHEN pg_catalog.jsonb_typeof(v_donor_patch->'giving_preferences') = 'null' THEN NULL ELSE v_donor_patch->'giving_preferences' END
             ELSE d.giving_preferences
           END,
           receipt_email_frequency = CASE WHEN v_donor_patch ? 'receipt_email_frequency' THEN v_donor_patch->>'receipt_email_frequency' ELSE d.receipt_email_frequency END,
           default_update_frequency = CASE WHEN v_donor_patch ? 'default_update_frequency' THEN v_donor_patch->>'default_update_frequency' ELSE d.default_update_frequency END,
           preferred_language = CASE WHEN v_donor_patch ? 'preferred_language' THEN v_donor_patch->>'preferred_language' ELSE d.preferred_language END,
           do_not_contact = CASE WHEN v_donor_patch ? 'do_not_contact' THEN (v_donor_patch->>'do_not_contact')::BOOLEAN ELSE d.do_not_contact END,
           do_not_email = CASE WHEN v_donor_patch ? 'do_not_email' THEN (v_donor_patch->>'do_not_email')::BOOLEAN ELSE d.do_not_email END,
           updated_at = v_now
     WHERE d.tenant_id = p_tenant_id
       AND d.id = v_donor_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', p_tenant_id,
    'donor_id', v_donor_id,
    'profile_id', v_profile_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_donor_portal_profile(UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_donor_portal_profile(UUID, JSONB, JSONB)
  TO authenticated;

-- =============================================================================
-- 7. Caller-token social & profile readers and atomic commands
-- =============================================================================

CREATE OR REPLACE FUNCTION public.feed_post_authors(
  p_post_ids UUID[]
)
RETURNS TABLE(
  post_id UUID,
  author_id UUID,
  post_author_public_name TEXT,
  post_author_photo TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_assignment_id UUID;
  v_tenant_id UUID;
  v_role authz.membership_role;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'feed_post_authors: authentication required'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL OR v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'feed_post_authors: active assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.tenants AS t
     WHERE t.id = v_tenant_id
       AND t.status = 'active'
  ) THEN
    RAISE EXCEPTION 'feed_post_authors: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  IF p_post_ids IS NULL OR pg_catalog.cardinality(p_post_ids) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT p.id AS post_id,
         CASE WHEN p.worker_withheld THEN NULL ELSE p.author_user_id END AS author_id,
         CASE
           WHEN p.worker_withheld THEN NULL
           ELSE private.worker_public_name_for(p.tenant_id, p.ministry_assignment_id)
         END AS post_author_public_name,
         CASE
           WHEN p.worker_withheld THEN NULL
           ELSE (
             SELECT CASE
                      WHEN r.photo_asset_id IS NOT NULL THEN '/api/media/' || r.photo_asset_id::TEXT
                      ELSE NULL
                    END
               FROM private.approved_worker_profile(p.tenant_id, p.ministry_assignment_id) AS r
              LIMIT 1
           )
         END AS post_author_photo
    FROM public.posts AS p
   WHERE p.tenant_id = v_tenant_id
     AND p.id = ANY (p_post_ids)
     AND COALESCE(private.caller_can_read_post(v_tenant_id, v_user_id, v_role, v_assignment_id, p), FALSE) IS TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.feed_post_authors(UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.feed_post_authors(UUID[])
  TO authenticated;

CREATE OR REPLACE FUNCTION public.react_to_ministry_update(
  p_tenant_id UUID,
  p_post_id UUID,
  p_kind TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_assignment_id UUID;
  v_req_tenant_id UUID;
  v_role authz.membership_role;
  v_tenant_status TEXT;
  v_post public.posts;
  v_changed INTEGER := 0;
  v_count INTEGER := 0;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('like', 'unlike', 'pray', 'unpray', 'fire', 'unfire') THEN
    RAISE EXCEPTION 'Invalid reaction kind' USING ERRCODE = '22023';
  END IF;

  IF v_user_id IS NULL OR p_tenant_id IS NULL OR p_post_id IS NULL THEN
    RAISE EXCEPTION 'react_to_ministry_update: authentication, tenant, and post are required'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_req_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL OR v_req_tenant_id IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'react_to_ministry_update: active assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'react_to_ministry_update: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.id = v_assignment_id
      AND m.tenant_id = p_tenant_id
      AND m.user_id = v_user_id
      AND m.is_active
      AND m.revoked_at IS NULL
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'react_to_ministry_update: active assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.*
    INTO v_post
    FROM public.posts AS p
   WHERE p.id = p_post_id
     AND p.tenant_id = p_tenant_id
     FOR UPDATE;

  IF NOT FOUND OR COALESCE(private.caller_can_read_post(p_tenant_id, v_user_id, v_role, v_assignment_id, v_post), FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_kind = 'like' THEN
    INSERT INTO public.post_likes (post_id, user_id, tenant_id)
    VALUES (p_post_id, v_user_id, p_tenant_id)
    ON CONFLICT (post_id, user_id) DO NOTHING;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    IF v_changed > 0 THEN
      UPDATE public.posts
         SET like_count = COALESCE(like_count, 0) + 1,
             updated_at = pg_catalog.now()
       WHERE id = p_post_id AND tenant_id = p_tenant_id
      RETURNING like_count INTO v_count;
    ELSE
      v_count := COALESCE(v_post.like_count, 0);
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'applied', v_changed > 0,
      'duplicate', v_changed = 0,
      'like_count', v_count
    );

  ELSIF p_kind = 'unlike' THEN
    DELETE FROM public.post_likes
     WHERE post_id = p_post_id AND user_id = v_user_id AND tenant_id = p_tenant_id;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    IF v_changed > 0 THEN
      UPDATE public.posts
         SET like_count = GREATEST(COALESCE(like_count, 0) - 1, 0),
             updated_at = pg_catalog.now()
       WHERE id = p_post_id AND tenant_id = p_tenant_id
      RETURNING like_count INTO v_count;
    ELSE
      v_count := COALESCE(v_post.like_count, 0);
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'applied', v_changed > 0,
      'like_count', v_count
    );

  ELSIF p_kind = 'pray' THEN
    INSERT INTO public.post_prayers (post_id, user_id, tenant_id)
    VALUES (p_post_id, v_user_id, p_tenant_id)
    ON CONFLICT (post_id, user_id) DO NOTHING;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    IF v_changed > 0 THEN
      UPDATE public.posts
         SET prayer_count = COALESCE(prayer_count, 0) + 1,
             updated_at = pg_catalog.now()
       WHERE id = p_post_id AND tenant_id = p_tenant_id
      RETURNING prayer_count INTO v_count;
    ELSE
      v_count := COALESCE(v_post.prayer_count, 0);
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'applied', v_changed > 0,
      'duplicate', v_changed = 0,
      'prayer_count', v_count
    );

  ELSIF p_kind = 'unpray' THEN
    DELETE FROM public.post_prayers
     WHERE post_id = p_post_id AND user_id = v_user_id AND tenant_id = p_tenant_id;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    IF v_changed > 0 THEN
      UPDATE public.posts
         SET prayer_count = GREATEST(COALESCE(prayer_count, 0) - 1, 0),
             updated_at = pg_catalog.now()
       WHERE id = p_post_id AND tenant_id = p_tenant_id
      RETURNING prayer_count INTO v_count;
    ELSE
      v_count := COALESCE(v_post.prayer_count, 0);
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'applied', v_changed > 0,
      'prayer_count', v_count
    );

  ELSIF p_kind = 'fire' THEN
    INSERT INTO public.post_fires (post_id, user_id, tenant_id)
    VALUES (p_post_id, v_user_id, p_tenant_id)
    ON CONFLICT (post_id, user_id) DO NOTHING;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    IF v_changed > 0 THEN
      UPDATE public.posts
         SET fires_count = COALESCE(fires_count, 0) + 1,
             updated_at = pg_catalog.now()
       WHERE id = p_post_id AND tenant_id = p_tenant_id
      RETURNING fires_count INTO v_count;
    ELSE
      v_count := COALESCE(v_post.fires_count, 0);
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'applied', v_changed > 0,
      'duplicate', v_changed = 0,
      'fires_count', v_count
    );

  ELSE
    DELETE FROM public.post_fires
     WHERE post_id = p_post_id AND user_id = v_user_id AND tenant_id = p_tenant_id;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    IF v_changed > 0 THEN
      UPDATE public.posts
         SET fires_count = GREATEST(COALESCE(fires_count, 0) - 1, 0),
             updated_at = pg_catalog.now()
       WHERE id = p_post_id AND tenant_id = p_tenant_id
      RETURNING fires_count INTO v_count;
    ELSE
      v_count := COALESCE(v_post.fires_count, 0);
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'applied', v_changed > 0,
      'fires_count', v_count
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.react_to_ministry_update(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.react_to_ministry_update(UUID, UUID, TEXT)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.update_own_profile(
  p_tenant_id UUID,
  p_profile_patch JSONB DEFAULT '{}'::JSONB,
  p_missionary_patch JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_assignment_id UUID;
  v_req_tenant_id UUID;
  v_role authz.membership_role;
  v_tenant_status TEXT;
  v_profile_patch JSONB := COALESCE(p_profile_patch, '{}'::JSONB);
  v_missionary_patch JSONB := COALESCE(p_missionary_patch, '{}'::JSONB);
  v_avatar_url TEXT;
  v_worker_ids UUID[];
  v_worker_id UUID;
  v_missionary public.missionaries;
  v_profile public.profiles;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF v_user_id IS NULL OR p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'update_own_profile: authentication and tenant are required'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.jsonb_typeof(v_profile_patch) IS DISTINCT FROM 'object'
     OR pg_catalog.jsonb_typeof(v_missionary_patch) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Profile patches must be JSON objects'
      USING ERRCODE = '22023';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_req_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL OR v_req_tenant_id IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'update_own_profile: active assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'update_own_profile: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.id = v_assignment_id
      AND m.tenant_id = p_tenant_id
      AND m.user_id = v_user_id
      AND m.is_active
      AND m.revoked_at IS NULL
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'update_own_profile: active assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_object_keys(v_profile_patch) AS k
     WHERE k NOT IN ('first_name', 'last_name', 'full_name', 'display_name', 'phone', 'avatar_url')
  ) THEN
    RAISE EXCEPTION 'Unsupported profile field'
      USING ERRCODE = '22023';
  END IF;

  IF v_profile_patch ? 'display_name' AND v_role = 'missionary'::authz.membership_role THEN
    RAISE EXCEPTION 'Missionary public display name must be submitted for review'
      USING ERRCODE = '42501';
  END IF;

  IF v_profile_patch ? 'avatar_url' THEN
    IF v_role = 'donor'::authz.membership_role THEN
      RAISE EXCEPTION 'Donor avatars must use set_donor_avatar'
        USING ERRCODE = '42501';
    END IF;
    IF v_role = 'missionary'::authz.membership_role THEN
      RAISE EXCEPTION 'Missionary profile photos must be submitted for review'
        USING ERRCODE = '42501';
    END IF;
    IF pg_catalog.jsonb_typeof(v_profile_patch -> 'avatar_url') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Image URL must be an uploaded avatar in your own profile folder'
        USING ERRCODE = '22023';
    END IF;
    v_avatar_url := v_profile_patch ->> 'avatar_url';
    IF v_avatar_url IS NOT NULL THEN
      IF v_avatar_url ~ '[?#\\]'
         OR v_avatar_url ~* '%2e|%2f|%5c'
         OR v_avatar_url ~ '/\.{1,2}(/|$)'
         OR v_avatar_url !~ (
           '^https?://[^/?#@\\]+/storage/v1/object/public/profiles/avatars/'
           || p_tenant_id::TEXT || '/' || v_user_id::TEXT || '/[^/]+(/[^/]+)*$'
         ) THEN
        RAISE EXCEPTION 'Image URL must be an uploaded avatar in your own profile folder'
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  IF v_missionary_patch <> '{}'::JSONB THEN
    IF v_role IS DISTINCT FROM 'missionary'::authz.membership_role THEN
      RAISE EXCEPTION 'Missionary profile fields require missionary access'
        USING ERRCODE = '42501';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_object_keys(v_missionary_patch) AS k
       WHERE k NOT IN ('phone', 'location', 'mission_field', 'social_links')
    ) THEN
      RAISE EXCEPTION 'Missionary public profile fields must be submitted for review'
        USING ERRCODE = '42501';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('ministry_assignment_key'),
      pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user_id::TEXT)
    );

    SELECT COALESCE(pg_catalog.array_agg(worker.id ORDER BY worker.id), '{}'::UUID[])
      INTO v_worker_ids
      FROM public.missionaries AS worker
      JOIN public.account_links AS link
        ON link.tenant_id = worker.tenant_id
       AND link.party_id = worker.party_id
     WHERE worker.tenant_id = p_tenant_id
       AND link.user_id = v_user_id;

    IF pg_catalog.cardinality(v_worker_ids) <> 1 THEN
      RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
        USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
    END IF;
    v_worker_id := v_worker_ids[1];

    UPDATE public.missionaries AS missionary
       SET phone = CASE WHEN v_missionary_patch ? 'phone' THEN v_missionary_patch->>'phone' ELSE missionary.phone END,
           mission_field = CASE WHEN v_missionary_patch ? 'mission_field' THEN v_missionary_patch->>'mission_field' ELSE missionary.mission_field END,
           location = CASE WHEN v_missionary_patch ? 'location' THEN v_missionary_patch->>'location' ELSE missionary.location END,
           social_links = CASE
             WHEN v_missionary_patch ? 'social_links' THEN
               CASE WHEN pg_catalog.jsonb_typeof(v_missionary_patch->'social_links') = 'null' THEN NULL ELSE v_missionary_patch->'social_links' END
             ELSE missionary.social_links
           END,
           updated_at = v_now
     WHERE missionary.tenant_id = p_tenant_id
       AND missionary.id = v_worker_id
       AND EXISTS (
         SELECT 1
           FROM public.account_links AS link
          WHERE link.tenant_id = missionary.tenant_id
            AND link.party_id = missionary.party_id
            AND link.user_id = v_user_id
       )
    RETURNING missionary.* INTO v_missionary;

    IF v_missionary.id IS NULL THEN
      RAISE EXCEPTION 'The worker record changed during the write; nothing was written.'
        USING ERRCODE = '40001', HINT = 'worker_record_changed';
    END IF;
  END IF;

  SELECT p.*
    INTO v_profile
    FROM public.profiles AS p
   WHERE p.user_id = v_user_id OR p.id = v_user_id
   ORDER BY (p.user_id IS NOT DISTINCT FROM v_user_id) DESC
   LIMIT 1
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_profile_patch <> '{}'::JSONB THEN
    UPDATE public.profiles AS p
       SET first_name = CASE WHEN v_profile_patch ? 'first_name' THEN v_profile_patch->>'first_name' ELSE p.first_name END,
           last_name = CASE WHEN v_profile_patch ? 'last_name' THEN v_profile_patch->>'last_name' ELSE p.last_name END,
           full_name = CASE WHEN v_profile_patch ? 'full_name' THEN v_profile_patch->>'full_name' ELSE p.full_name END,
           display_name = CASE WHEN v_profile_patch ? 'display_name' THEN v_profile_patch->>'display_name' ELSE p.display_name END,
           phone = CASE WHEN v_profile_patch ? 'phone' THEN v_profile_patch->>'phone' ELSE p.phone END,
           avatar_url = CASE WHEN v_profile_patch ? 'avatar_url' THEN v_profile_patch->>'avatar_url' ELSE p.avatar_url END,
           updated_at = v_now
     WHERE p.id = v_profile.id
    RETURNING p.* INTO v_profile;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'profile', pg_catalog.jsonb_build_object(
      'id', v_profile.id,
      'email', v_profile.email,
      'first_name', v_profile.first_name,
      'last_name', v_profile.last_name,
      'full_name', v_profile.full_name,
      'display_name', v_profile.display_name,
      'phone', v_profile.phone,
      'avatar_url', v_profile.avatar_url
    ),
    'missionary', CASE
      WHEN v_missionary.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
        'id', v_missionary.id,
        'phone', v_missionary.phone,
        'location', v_missionary.location,
        'tagline', v_missionary.tagline,
        'bio', v_missionary.bio,
        'cover_url', v_missionary.cover_url,
        'social_links', v_missionary.social_links
      )
      ELSE NULL
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_own_profile(UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_own_profile(UUID, JSONB, JSONB)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.staff_resolve_metrics_worker(
  p_identifier UUID
)
RETURNS TABLE(id UUID, tenant_id UUID)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
  v_party_ids UUID[];
  v_worker_ids UUID[];
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id
    INTO v_scope
    FROM private.require_caller_staff_scope() AS s;

  IF p_identifier IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT m.id, m.tenant_id
    FROM public.missionaries AS m
   WHERE m.tenant_id = v_scope.tenant_id
     AND m.id = p_identifier;

  IF FOUND THEN
    RETURN;
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT al.party_id), '{}'::UUID[])
    INTO v_party_ids
    FROM public.account_links AS al
   WHERE al.tenant_id = v_scope.tenant_id
     AND al.user_id = p_identifier;

  IF pg_catalog.cardinality(v_party_ids) <> 1 THEN
    RETURN;
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(m.id ORDER BY m.id), '{}'::UUID[])
    INTO v_worker_ids
    FROM public.missionaries AS m
   WHERE m.tenant_id = v_scope.tenant_id
     AND m.party_id = v_party_ids[1];

  IF pg_catalog.cardinality(v_worker_ids) <> 1 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT m.id, m.tenant_id
    FROM public.missionaries AS m
   WHERE m.tenant_id = v_scope.tenant_id
     AND m.id = v_worker_ids[1];
END;
$$;

REVOKE ALL ON FUNCTION public.staff_resolve_metrics_worker(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_resolve_metrics_worker(UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.staff_donor_recipient_anonymity(
  p_donor_ids UUID[]
)
RETURNS TABLE(id UUID, is_anonymous_to_recipient BOOLEAN)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id
    INTO v_scope
    FROM private.require_caller_staff_scope() AS s;

  IF p_donor_ids IS NULL OR pg_catalog.cardinality(p_donor_ids) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT d.id,
         (
           public.donor_is_restricted_party(d) IS NOT FALSE
           OR NOT COALESCE(
             pg_catalog.jsonb_typeof(d.giving_preferences) = 'object'
             AND pg_catalog.jsonb_typeof(d.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
             AND (d.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
             FALSE
           )
         ) AS is_anonymous_to_recipient
    FROM public.donors AS d
   WHERE d.tenant_id = v_scope.tenant_id
     AND d.id = ANY (p_donor_ids);
END;
$$;

REVOKE ALL ON FUNCTION public.staff_donor_recipient_anonymity(UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_donor_recipient_anonymity(UUID[])
  TO authenticated;

-- =============================================================================
-- 8. WP5 unblocker helper for cleanup-demo-users (service_role only)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.user_membership_tenants(
  p_user_id UUID
)
RETURNS SETOF UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT DISTINCT m.tenant_id
    FROM authz.memberships AS m
   WHERE m.user_id = p_user_id;
$$;

REVOKE ALL ON FUNCTION public.user_membership_tenants(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.user_membership_tenants(UUID)
  TO service_role;

-- =============================================================================
-- 9. Expand-only contract note
-- =============================================================================
-- The 15 retired service_role-only workspace & missionary directory RPCs
-- (public.missionary_workspace_*, authz.workspace_assignment,
-- authz.workspace_place_for_write, public.missionary_directory,
-- public.missionary_own_record, public.missionary_own_record_write) have zero
-- application callers in apps/ or packages/ and remain in place here so this
-- migration stays strictly expand-only; WP5's contract migration drops them
-- once Wave 2A is live.

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
