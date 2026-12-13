-- EXPAND-EXCEPTION: Drops the fourteen derive/re-derive triggers and four owner-only derive-family functions (private.derive_ministry_assignment_id, private.rederive_ministry_assignment_children, private.repair_ministry_assignment_ids, private.ministry_assignment_key_report) plus temporary GRANT/REVOKE CREATE ON SCHEMA tenant_guard bracketing in-place CREATE OR REPLACE of tenant_guard-owned functions. None of the four functions has any application caller in Release 10 (992a0536e) or develop, and keeping the repair function would overwrite keys that commands now write directly. issue=AL-2678
-- AL-2678 / AL-2671: end worker-key derivation and constrain
-- ministry_assignment_id on donors, posts, follows, follower_requests and
-- missionary_tasks.
--
-- Scope:
--   1. Guard (23502, hint w5_unkeyed_rows, count only): refuse while any row on
--      the five tables still has a derivable worker key that has not been
--      backfilled.
--   2. Drop the ten BEFORE ROW derive triggers, four AFTER ROW re-derive
--      triggers and four owner-only derive-family functions in private.
--   3. Grant INSERT (ministry_assignment_id) on public.donors to tenant_guard.
--   4. Replace tenant_guard.add_partner, tenant_guard.write_missionary_task and
--      public.missionary_workspace_task_write so every live writer writes
--      ministry_assignment_id directly alongside missionary_id (preserving
--      Release 10 compatibility).
--   5. Replace public.post_author_public_name and public.staff_post_authors so
--      both read ministry_assignment_id directly.
--   6. Add composite foreign keys (tenant_id, ministry_assignment_id) to
--      public.missionaries (tenant_id, id) ON DELETE RESTRICT on all five
--      tables (validated in place on the four smaller tables; NOT VALID on
--      public.donors and validated in 20270176020000), add tenant checks on
--      posts and follows, and add unique indexes on (donor_id,
--      ministry_assignment_id) for follows and follower_requests.
--
-- Grants: docs/security/function-execute-grants/al-2678-wp5-worker-keys-expand.md.
--
-- Check begins
--   SELECT
--     (
--       SELECT pg_catalog.count(*)
--         FROM pg_catalog.pg_constraint
--        WHERE conname IN (
--          'donors_assignment_fkey',
--          'posts_assignment_fkey',
--          'follows_assignment_fkey',
--          'follower_requests_assignment_fkey',
--          'missionary_tasks_assignment_fkey'
--        )
--          AND contype = 'f'
--     ) = 5
--     AND (
--       SELECT pg_catalog.count(*)
--         FROM pg_catalog.pg_constraint
--        WHERE conname IN (
--          'posts_assignment_has_tenant',
--          'follows_assignment_has_tenant'
--        )
--          AND contype = 'c'
--     ) = 2
--     AND (
--       SELECT pg_catalog.count(*)
--         FROM pg_catalog.pg_index AS i
--         JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
--        WHERE c.relname IN (
--          'follows_donor_assignment_key',
--          'follower_requests_donor_assignment_key'
--        )
--          AND i.indisunique
--     ) = 2
--     AND (
--       SELECT pg_catalog.count(*)
--         FROM pg_catalog.pg_trigger
--        WHERE NOT tgisinternal
--          AND (
--            tgname LIKE 'zz_wp5_assignment_key_%'
--            OR tgname LIKE 'wp5_assignment_children_%'
--          )
--     ) = 0
--     AND pg_catalog.to_regprocedure('private.derive_ministry_assignment_id()') IS NULL
--     AND pg_catalog.to_regprocedure('private.rederive_ministry_assignment_children()') IS NULL
--     AND pg_catalog.to_regprocedure('private.repair_ministry_assignment_ids()') IS NULL
--     AND pg_catalog.to_regprocedure('private.ministry_assignment_key_report()') IS NULL
--     AND pg_catalog.has_column_privilege('tenant_guard', 'public.donors', 'ministry_assignment_id', 'INSERT')
--     AS committed;
-- Check ends
--
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--
--   DROP INDEX IF EXISTS public.follows_donor_assignment_key;
--   DROP INDEX IF EXISTS public.follower_requests_donor_assignment_key;
--
--   ALTER TABLE public.posts DROP CONSTRAINT IF EXISTS posts_assignment_has_tenant;
--   ALTER TABLE public.follows DROP CONSTRAINT IF EXISTS follows_assignment_has_tenant;
--
--   ALTER TABLE public.donors DROP CONSTRAINT IF EXISTS donors_assignment_fkey;
--   ALTER TABLE public.posts DROP CONSTRAINT IF EXISTS posts_assignment_fkey;
--   ALTER TABLE public.follows DROP CONSTRAINT IF EXISTS follows_assignment_fkey;
--   ALTER TABLE public.follower_requests DROP CONSTRAINT IF EXISTS follower_requests_assignment_fkey;
--   ALTER TABLE public.missionary_tasks DROP CONSTRAINT IF EXISTS missionary_tasks_assignment_fkey;
--
--   CREATE OR REPLACE FUNCTION public.staff_post_authors(p_post_ids uuid[])
--    RETURNS TABLE(post_id uuid, author_public_name text, author_photo text)
--    LANGUAGE sql
--    STABLE
--    CALLED ON NULL INPUT
--    PARALLEL UNSAFE
--    SECURITY DEFINER
--    SET search_path TO ''
--   AS $function$
--     SELECT
--       p.id AS post_id,
--       private.worker_public_name_for(
--         p.tenant_id,
--         COALESCE(
--           p.ministry_assignment_id,
--           private.assignment_for_profile(p.tenant_id, p.missionary_id)
--         )
--       ) AS author_public_name,
--       (
--         SELECT '/api/media/' || r.photo_asset_id::TEXT
--           FROM private.approved_worker_profile(
--             p.tenant_id,
--             COALESCE(
--               p.ministry_assignment_id,
--               private.assignment_for_profile(p.tenant_id, p.missionary_id)
--             )
--           ) AS r
--          WHERE r.photo_asset_id IS NOT NULL
--          LIMIT 1
--       ) AS author_photo
--     FROM public.posts AS p
--     WHERE p.tenant_id = (SELECT authz.current_tenant_id())
--       AND (SELECT authz.staff_read())
--       AND p_post_ids IS NOT NULL
--       AND p.id = ANY (p_post_ids);
--   $function$;
--
--   CREATE OR REPLACE FUNCTION public.post_author_public_name(p_post public.posts)
--    RETURNS text
--    LANGUAGE sql
--    STABLE
--    CALLED ON NULL INPUT
--    PARALLEL UNSAFE
--    SECURITY DEFINER
--    SET search_path TO ''
--   AS $function$
--     SELECT private.worker_public_name_for(
--       p_post.tenant_id,
--       private.assignment_for_profile(p_post.tenant_id, p_post.missionary_id)
--     );
--   $function$;
--
--   COMMENT ON FUNCTION public.post_author_public_name(public.posts) IS
--     'A post author''s public name, a server-only lookup for the service key (AL-2678, AL-2680): the author''s sole worker row in the post''s tenant, by worker_public_name''s rule (including parties.do_not_publish); NULL for an organization post or an author without a sole worker row.';
--
--   CREATE OR REPLACE FUNCTION public.missionary_workspace_task_write(p_tenant_id uuid, p_assignment_id uuid, p_operation text, p_id uuid, p_patch jsonb)
--    RETURNS SETOF public.missionary_tasks
--    LANGUAGE plpgsql
--    VOLATILE
--    CALLED ON NULL INPUT
--    PARALLEL UNSAFE
--    SECURITY INVOKER
--    SET search_path TO ''
--   AS $function$
--   DECLARE
--     v_worker UUID;
--     v_login UUID;
--     -- A key in a patch is ignored, as the released writer does; the key
--     -- trigger derives it.
--     v_patch JSONB := COALESCE(p_patch, '{}'::JSONB) - 'ministry_assignment_id';
--     v_task public.missionary_tasks;
--   BEGIN
--     SELECT placed.worker, placed.login
--       INTO v_worker, v_login
--       FROM authz.workspace_place_for_write(p_tenant_id, p_assignment_id) AS placed;
--
--     IF p_operation = 'create' THEN
--       INSERT INTO public.missionary_tasks AS task (
--         tenant_id, missionary_id, donor_id, title, description, task_type,
--         status, priority, sort_key, due_date, completed_at
--       )
--       SELECT
--         p_tenant_id, v_login, patch.donor_id, patch.title, patch.description, patch.task_type,
--         COALESCE(patch.status, 'pending'), COALESCE(patch.priority, 'medium'),
--         COALESCE(patch.sort_key, 0), patch.due_date, patch.completed_at
--         FROM pg_catalog.jsonb_populate_record(NULL::public.missionary_tasks, v_patch) AS patch
--         LEFT JOIN public.donors AS donor
--           ON donor.id = patch.donor_id
--          AND donor.tenant_id = p_tenant_id
--          AND donor.ministry_assignment_id = v_worker
--        WHERE donor.id IS NOT NULL OR patch.donor_id IS NULL
--       RETURNING task.* INTO v_task;
--
--     ELSIF p_operation = 'update' THEN
--       WITH hidden_donors AS NOT MATERIALIZED (
--         SELECT donor.id
--           FROM public.donors AS donor
--          WHERE donor.tenant_id = p_tenant_id
--            AND donor.ministry_assignment_id IS DISTINCT FROM v_worker
--       )
--       UPDATE public.missionary_tasks AS task
--          SET (
--            donor_id, title, description, task_type, status,
--            priority, sort_key, due_date, completed_at
--          ) = (
--            SELECT
--              COALESCE(patch.donor_id, (SELECT id FROM hidden_donors WHERE id = task.donor_id)),
--              patch.title, patch.description, patch.task_type, patch.status,
--              patch.priority, patch.sort_key, patch.due_date, patch.completed_at
--              FROM pg_catalog.jsonb_populate_record(task, v_patch) AS patch
--          ),
--          updated_at = pg_catalog.now()
--        WHERE task.id = p_id
--          AND task.tenant_id = p_tenant_id
--          AND task.ministry_assignment_id = v_worker
--          AND (
--            NOT (v_patch ? 'donor_id')
--            OR (v_patch->>'donor_id') IS NULL
--            OR EXISTS (
--              SELECT 1
--                FROM public.donors AS donor
--               WHERE donor.id = (v_patch->>'donor_id')::UUID
--                 AND donor.tenant_id = p_tenant_id
--                 AND donor.ministry_assignment_id = v_worker
--            )
--          )
--       RETURNING task.id, task.missionary_id,
--         (
--           SELECT donor.id
--             FROM public.donors AS donor
--            WHERE donor.id = task.donor_id
--              AND donor.tenant_id = p_tenant_id
--              AND donor.ministry_assignment_id = v_worker
--         ),
--         task.title, task.description, task.task_type, task.status, task.priority,
--         task.sort_key, task.due_date, task.completed_at, task.created_at, task.updated_at,
--         task.tenant_id, task.ministry_assignment_id
--       INTO v_task;
--
--     ELSIF p_operation = 'delete' THEN
--       DELETE FROM public.missionary_tasks AS task
--        WHERE task.id = p_id
--          AND task.tenant_id = p_tenant_id
--          AND task.ministry_assignment_id = v_worker
--       RETURNING task.* INTO v_task;
--
--     ELSE
--       RAISE EXCEPTION 'invalid task operation' USING ERRCODE = '22023';
--     END IF;
--
--     IF v_task.id IS NULL THEN
--       RETURN;
--     END IF;
--     RETURN NEXT v_task;
--   END;
--   $function$;
--
--   COMMENT ON FUNCTION public.missionary_workspace_task_write(uuid, uuid, text, uuid, jsonb) IS
--     'Missionary workspace (AL-2678, WP5 rest part C): creates, edits or deletes the resolved worker''s tasks, placed through authz.workspace_place_for_write under the login''s key lock; a created task names the worker''s login, so the key trigger derives the worker''s key; nothing for a task not the worker''s; 55000 when unplaced, also when a re-link committed first.';
--
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
--   SET LOCAL ROLE tenant_guard;
--
--   CREATE OR REPLACE FUNCTION tenant_guard.write_missionary_task(p_tenant_id uuid, p_operation text, p_task_id uuid, p_patch jsonb)
--    RETURNS SETOF public.missionary_tasks
--    LANGUAGE plpgsql
--    VOLATILE
--    CALLED ON NULL INPUT
--    PARALLEL UNSAFE
--    SECURITY DEFINER
--    SET search_path TO ''
--   AS $function$
--   DECLARE
--     v_ctx tenant_guard.command_context;
--     v_worker UUID;
--     v_patch JSONB;
--     v_task public.missionary_tasks;
--   BEGIN
--     v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
--     PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
--     v_worker := tenant_guard.own_ministry(v_ctx);
--     v_patch := COALESCE(p_patch, '{}'::JSONB) - 'ministry_assignment_id';
--
--     IF p_operation = 'create' THEN
--       INSERT INTO public.missionary_tasks AS task (
--         tenant_id, missionary_id, donor_id, title, description, task_type,
--         status, priority, sort_key, due_date, completed_at
--       )
--       SELECT p_tenant_id,
--              v_ctx.actor_id,
--              patch.donor_id,
--              patch.title,
--              patch.description,
--              patch.task_type,
--              COALESCE(patch.status, 'pending'),
--              COALESCE(patch.priority, 'medium'),
--              COALESCE(patch.sort_key, 0),
--              patch.due_date,
--              patch.completed_at
--         FROM pg_catalog.jsonb_populate_record(NULL::public.missionary_tasks, v_patch) AS patch
--         LEFT JOIN public.donors AS donor
--           ON donor.id = patch.donor_id
--          AND donor.tenant_id = p_tenant_id
--          AND donor.ministry_assignment_id = v_worker
--        WHERE donor.id IS NOT NULL OR patch.donor_id IS NULL
--       RETURNING task.* INTO v_task;
--
--     ELSIF p_operation = 'update' THEN
--       UPDATE public.missionary_tasks AS task
--          SET (
--            donor_id, title, description, task_type, status,
--            priority, sort_key, due_date, completed_at
--          ) = (
--            SELECT COALESCE(
--                     patch.donor_id,
--                     (
--                       SELECT d.id
--                         FROM public.donors AS d
--                        WHERE d.tenant_id = p_tenant_id
--                          AND d.id = task.donor_id
--                          AND d.ministry_assignment_id IS DISTINCT FROM v_worker
--                     )
--                   ),
--                   patch.title,
--                   patch.description,
--                   patch.task_type,
--                   patch.status,
--                   patch.priority,
--                   patch.sort_key,
--                   patch.due_date,
--                   patch.completed_at
--              FROM pg_catalog.jsonb_populate_record(task, v_patch) AS patch
--          ),
--          updated_at = pg_catalog.now()
--        WHERE task.id = p_task_id
--          AND task.tenant_id = p_tenant_id
--          AND task.ministry_assignment_id = v_worker
--          AND (
--            NOT (v_patch ? 'donor_id')
--            OR (v_patch->>'donor_id') IS NULL
--            OR EXISTS (
--              SELECT 1
--                FROM public.donors AS donor
--               WHERE donor.id = (v_patch->>'donor_id')::UUID
--                 AND donor.tenant_id = p_tenant_id
--                 AND donor.ministry_assignment_id = v_worker
--            )
--          )
--       RETURNING task.id,
--                 task.missionary_id,
--                 (
--                   SELECT donor.id
--                     FROM public.donors AS donor
--                    WHERE donor.id = task.donor_id
--                      AND donor.tenant_id = p_tenant_id
--                      AND donor.ministry_assignment_id = v_worker
--                 ),
--                 task.title,
--                 task.description,
--                 task.task_type,
--                 task.status,
--                 task.priority,
--                 task.sort_key,
--                 task.due_date,
--                 task.completed_at,
--                 task.created_at,
--                 task.updated_at,
--                 task.tenant_id,
--                 task.ministry_assignment_id
--       INTO v_task;
--
--     ELSIF p_operation = 'delete' THEN
--       DELETE FROM public.missionary_tasks AS task
--        WHERE task.id = p_task_id
--          AND task.tenant_id = p_tenant_id
--          AND task.ministry_assignment_id = v_worker
--       RETURNING task.* INTO v_task;
--
--     ELSE
--       RAISE EXCEPTION 'invalid task operation' USING ERRCODE = '22023';
--     END IF;
--
--     IF v_task.id IS NULL THEN
--       RETURN;
--     END IF;
--     RETURN NEXT v_task;
--   END;
--   $function$;
--
--   CREATE OR REPLACE FUNCTION tenant_guard.add_partner(p_tenant_id uuid, p_idempotency_key uuid, p_name text, p_phone text, p_type text, p_frequency text, p_location text, p_request_id uuid)
--    RETURNS jsonb
--    LANGUAGE plpgsql
--    VOLATILE
--    CALLED ON NULL INPUT
--    PARALLEL UNSAFE
--    SECURITY DEFINER
--    SET search_path TO ''
--   AS $function$
--   DECLARE
--     v_ctx tenant_guard.command_context;
--     v_status TEXT;
--     v_live BOOLEAN;
--     v_capable BOOLEAN;
--     v_link_party UUID;
--     v_workers INTEGER;
--     v_worker_login UUID;
--     v_key TEXT;
--     v_name TEXT;
--     v_phone TEXT;
--     v_location TEXT;
--     v_payload JSONB;
--     v_digest JSONB;
--     v_log_id UUID;
--     v_log_action TEXT;
--     v_log_actor UUID;
--     v_log_payload JSONB;
--     v_log_result JSONB;
--     v_party_id UUID;
--     v_donor_id UUID;
--     v_constraint TEXT;
--   BEGIN
--     v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
--
--     IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
--       RAISE EXCEPTION 'tenant_guard: only a missionary assignment adds a partner'
--         USING ERRCODE = '42501';
--     END IF;
--
--     v_key := p_idempotency_key::TEXT;
--     v_name := private.normalize_safety_text(p_name);
--     v_phone := private.normalize_safety_text(p_phone);
--     v_location := private.normalize_safety_text(p_location);
--
--     IF v_key IS NULL
--        OR COALESCE(pg_catalog.char_length(v_name), 0) NOT BETWEEN 2 AND 200
--        OR COALESCE(pg_catalog.char_length(v_location), 0) NOT BETWEEN 2 AND 200
--        OR COALESCE(pg_catalog.char_length(v_phone), 0) > 50
--        OR p_type IS NULL
--        OR p_type NOT IN ('Individual', 'Organization', 'Church')
--        OR p_frequency IS NULL
--        OR p_frequency NOT IN ('Monthly', 'One-Time', 'Annually', 'Irregular') THEN
--       RAISE EXCEPTION 'tenant_guard: the partner is not valid'
--         USING ERRCODE = '22023';
--     END IF;
--
--     v_payload := pg_catalog.jsonb_build_object(
--       'name', v_name,
--       'phone', v_phone,
--       'type', p_type,
--       'frequency', p_frequency,
--       'location', v_location
--     );
--     v_digest := pg_catalog.jsonb_build_object(
--       'sha256',
--       pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')), 'hex')
--     );
--
--     PERFORM pg_catalog.pg_advisory_xact_lock(
--       pg_catalog.hashtext('add_partner'),
--       pg_catalog.hashtext(v_ctx.tenant_id::TEXT || ':' || v_key)
--     );
--
--     v_status := private.share_lock_tenant(v_ctx.tenant_id);
--
--     IF v_status IS DISTINCT FROM 'active' THEN
--       RAISE EXCEPTION 'tenant_guard: the organization is not active'
--         USING ERRCODE = '42501';
--     END IF;
--
--     SELECT true
--       INTO v_live
--       FROM authz.memberships AS m
--      WHERE m.id = v_ctx.assignment_id
--        AND m.user_id = v_ctx.actor_id
--        AND m.tenant_id = v_ctx.tenant_id
--        AND m.role = 'missionary'
--        AND m.is_active
--        AND m.revoked_at IS NULL
--        FOR SHARE;
--
--     IF v_live IS NOT TRUE THEN
--       RAISE EXCEPTION 'tenant_guard: the selected assignment is no longer a live missionary assignment of the caller in this tenant'
--         USING ERRCODE = '42501';
--     END IF;
--
--     v_capable := 'partners.add' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));
--
--     IF v_capable IS NOT TRUE THEN
--       RAISE EXCEPTION 'tenant_guard: the selected assignment no longer holds partners.add'
--         USING ERRCODE = '42501';
--     END IF;
--
--     PERFORM pg_catalog.pg_advisory_xact_lock(
--       pg_catalog.hashtext('ministry_assignment_key'),
--       pg_catalog.hashtext(v_ctx.tenant_id::TEXT || ':' || v_ctx.actor_id::TEXT)
--     );
--
--     SELECT al.party_id
--       INTO v_link_party
--       FROM public.account_links AS al
--      WHERE al.tenant_id = v_ctx.tenant_id
--        AND al.user_id = v_ctx.actor_id;
--
--     SELECT pg_catalog.count(*)::INTEGER
--       INTO v_workers
--       FROM public.missionaries AS m
--      WHERE m.tenant_id = v_ctx.tenant_id
--        AND m.party_id = v_link_party;
--
--     IF v_link_party IS NULL OR v_workers <> 1 THEN
--       RAISE EXCEPTION 'tenant_guard: the caller has no single worker row in this tenant through their account link'
--         USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
--     END IF;
--
--     SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(link.user_id))[1] END
--       INTO v_worker_login
--       FROM public.account_links AS link
--      WHERE link.tenant_id = v_ctx.tenant_id
--        AND link.party_id = v_link_party;
--
--     -- The workspace's placement (AL-2678, WP5 rest part C, ruling 4): the
--     -- worker row's login is the caller's, and that login holds no other
--     -- worker row here, so the partner's key is the caller's worker.
--     IF v_worker_login IS DISTINCT FROM v_ctx.actor_id
--        OR (
--          SELECT pg_catalog.count(*)
--            FROM public.missionaries AS m
--            JOIN public.account_links AS link
--              ON link.tenant_id = m.tenant_id
--             AND link.party_id = m.party_id
--           WHERE m.tenant_id = v_ctx.tenant_id
--             AND link.user_id = v_worker_login
--        ) <> 1 THEN
--       RAISE EXCEPTION 'tenant_guard: the caller''s sign-in is not the login of their worker row alone'
--         USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
--     END IF;
--
--     SELECT l.id, l.action, l.actor_user_id, l.command_payload, l.result_summary
--       INTO v_log_id, v_log_action, v_log_actor, v_log_payload, v_log_result
--       FROM public.crm_command_logs AS l
--      WHERE l.tenant_id = v_ctx.tenant_id
--        AND l.idempotency_key = v_key;
--
--     IF v_log_id IS NOT NULL THEN
--       IF v_log_action IS DISTINCT FROM 'missionary.partner.create'
--          OR v_log_actor IS DISTINCT FROM v_ctx.actor_id
--          OR v_log_payload IS DISTINCT FROM v_digest THEN
--         RAISE EXCEPTION 'tenant_guard: this submission key was used for another partner'
--           USING ERRCODE = '23505', HINT = 'add_partner_key';
--       END IF;
--
--       RETURN pg_catalog.jsonb_build_object(
--         'donorId', v_log_result ->> 'donorId',
--         'partyId', v_log_result ->> 'partyId',
--         'commandLogId', v_log_id,
--         'duplicate', true
--       );
--     END IF;
--
--     v_party_id := public.donor_party_for_insert(v_ctx.tenant_id, NULL, v_name, NULL);
--
--     BEGIN
--       INSERT INTO public.donors (
--         tenant_id,
--         party_id,
--         missionary_id,
--         name,
--         phone,
--         preferred_contact,
--         type,
--         frequency,
--         location,
--         status,
--         total_given,
--         last_gift_amount,
--         score,
--         giving_preferences
--       )
--       VALUES (
--         v_ctx.tenant_id,
--         v_party_id,
--         v_worker_login,
--         v_name,
--         v_phone,
--         CASE WHEN v_phone IS NOT NULL THEN 'phone' END,
--         p_type,
--         p_frequency,
--         v_location,
--         'Active',
--         0,
--         0,
--         70,
--         '{"defaultAnonymousToRecipient": false}'::jsonb
--       )
--       RETURNING id INTO v_donor_id;
--
--       INSERT INTO public.crm_command_logs (
--         tenant_id,
--         actor_user_id,
--         actor_profile_id,
--         request_id,
--         action,
--         resource_type,
--         resource_id,
--         idempotency_key,
--         status,
--         command_payload,
--         result_summary
--       )
--       VALUES (
--         v_ctx.tenant_id,
--         v_ctx.actor_id,
--         private.caller_profile_id(),
--         p_request_id::TEXT,
--         'missionary.partner.create',
--         'donor',
--         v_donor_id::TEXT,
--         v_key,
--         'succeeded',
--         v_digest,
--         pg_catalog.jsonb_build_object('donorId', v_donor_id, 'partyId', v_party_id)
--       )
--       RETURNING id INTO v_log_id;
--     EXCEPTION
--       WHEN unique_violation THEN
--         GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
--         IF v_constraint = 'idx_crm_command_logs_tenant_idempotency' THEN
--           RAISE EXCEPTION 'tenant_guard: this submission key was used for another partner'
--             USING ERRCODE = '23505', HINT = 'add_partner_key';
--         END IF;
--         RAISE;
--     END;
--
--     RETURN pg_catalog.jsonb_build_object(
--       'donorId', v_donor_id,
--       'partyId', v_party_id,
--       'commandLogId', v_log_id,
--       'duplicate', false
--     );
--   END;
--   $function$;
--
--   COMMENT ON FUNCTION tenant_guard.add_partner(uuid, uuid, text, text, text, text, text, uuid) IS
--     'Human command (AL-2678, WP5 rest; part C): a missionary adds a partner and its Party in the selected organization, owned by the worker row their account link reaches, only when that row''s login is theirs alone there (else 42501, hint worker_record_not_set_up, nothing written), read after the key lock (ministry_assignment_key, organization:caller) so the placement holds to commit; the command log keeps the payload''s SHA-256, a replay answers the stored pair and another payload under the key is 23505 (add_partner_key).';
--
--   RESET ROLE;
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--
--   REVOKE INSERT (ministry_assignment_id) ON TABLE public.donors FROM tenant_guard;
--
--   CREATE OR REPLACE FUNCTION private.derive_ministry_assignment_id()
--    RETURNS trigger
--    LANGUAGE plpgsql
--    VOLATILE
--    CALLED ON NULL INPUT
--    PARALLEL UNSAFE
--    SECURITY DEFINER
--    SET search_path TO ''
--   AS $function$
--   BEGIN
--     IF NEW.tenant_id IS NULL OR NEW.missionary_id IS NULL THEN
--       NEW.ministry_assignment_id := NULL;
--       RETURN NEW;
--     END IF;
--     PERFORM pg_catalog.pg_advisory_xact_lock(
--       pg_catalog.hashtext('ministry_assignment_key'),
--       pg_catalog.hashtext(NEW.tenant_id::text || ':' || NEW.missionary_id::text)
--     );
--     BEGIN
--       NEW.ministry_assignment_id := private.assignment_for_profile(NEW.tenant_id, NEW.missionary_id);
--     EXCEPTION
--       WHEN insufficient_privilege OR undefined_object THEN
--         NEW.ministry_assignment_id := NULL;
--     END;
--     RETURN NEW;
--   END;
--   $function$;
--   ALTER FUNCTION private.derive_ministry_assignment_id() OWNER TO postgres;
--   REVOKE ALL ON FUNCTION private.derive_ministry_assignment_id() FROM PUBLIC, anon, authenticated, service_role;
--   COMMENT ON FUNCTION private.derive_ministry_assignment_id() IS
--     'BEFORE ROW trigger of the five activity tables: takes the advisory lock (ministry_assignment_key, tenant_id:missionary_id), which a write of a worker row of that login also takes, then sets ministry_assignment_id to private.assignment_for_profile(tenant_id, missionary_id), NULL when either is NULL or the lookup is missing or not permitted; never raises for a supplied value (AL-2678, Q-r3-4; issue 2834 item 1; fix round F3 of pull request 2859). Lock order (issue 2835, 28 November): an INSERT takes the key and holds no row first; an UPDATE that moves a row to another login already holds that row when this trigger asks for the key, while a worker''s write holds the worker row, then the keys, then the children''s rows, so a move and a worker write of one login can meet in a cycle that PostgreSQL ends with 40P01 (one fails, nothing is written wrongly, a retry succeeds). A writer that moves an existing child takes the key''s lock for the child''s old and new login, in ascending order of the key, before its UPDATE.';
--
--   CREATE OR REPLACE FUNCTION private.rederive_ministry_assignment_children()
--    RETURNS trigger
--    LANGUAGE plpgsql
--    VOLATILE
--    CALLED ON NULL INPUT
--    PARALLEL UNSAFE
--    SECURITY DEFINER
--    SET search_path TO ''
--   AS $function$
--   DECLARE
--     v_tenants uuid[] := ARRAY[]::uuid[];
--     v_logins uuid[] := ARRAY[]::uuid[];
--     v_id_tenants uuid[] := ARRAY[]::uuid[];
--     v_ids uuid[] := ARRAY[]::uuid[];
--     v_key integer;
--     v_pair record;
--   BEGIN
--     IF TG_TABLE_NAME = 'missionaries' THEN
--       IF TG_OP IN ('UPDATE', 'DELETE') THEN
--         v_id_tenants := v_id_tenants || OLD.tenant_id;
--         v_ids := v_ids || OLD.id;
--         SELECT v_tenants || COALESCE(pg_catalog.array_agg(al.tenant_id), ARRAY[]::uuid[]),
--                v_logins || COALESCE(pg_catalog.array_agg(al.user_id), ARRAY[]::uuid[])
--           INTO v_tenants, v_logins
--           FROM public.account_links AS al
--          WHERE al.tenant_id = OLD.tenant_id
--            AND al.party_id = OLD.party_id;
--       END IF;
--       IF TG_OP IN ('INSERT', 'UPDATE') THEN
--         v_id_tenants := v_id_tenants || NEW.tenant_id;
--         v_ids := v_ids || NEW.id;
--         SELECT v_tenants || COALESCE(pg_catalog.array_agg(al.tenant_id), ARRAY[]::uuid[]),
--                v_logins || COALESCE(pg_catalog.array_agg(al.user_id), ARRAY[]::uuid[])
--           INTO v_tenants, v_logins
--           FROM public.account_links AS al
--          WHERE al.tenant_id = NEW.tenant_id
--            AND al.party_id = NEW.party_id;
--       END IF;
--     ELSE
--       IF TG_OP IN ('UPDATE', 'DELETE') THEN
--         v_tenants := v_tenants || OLD.tenant_id;
--         v_logins := v_logins || OLD.user_id;
--         SELECT v_tenants || COALESCE(pg_catalog.array_agg(al.tenant_id), ARRAY[]::uuid[]),
--                v_logins || COALESCE(pg_catalog.array_agg(al.user_id), ARRAY[]::uuid[])
--           INTO v_tenants, v_logins
--           FROM public.account_links AS al
--          WHERE al.tenant_id = OLD.tenant_id
--            AND al.party_id = OLD.party_id;
--         SELECT v_id_tenants || COALESCE(pg_catalog.array_agg(m.tenant_id), ARRAY[]::uuid[]),
--                v_ids || COALESCE(pg_catalog.array_agg(m.id), ARRAY[]::uuid[])
--           INTO v_id_tenants, v_ids
--           FROM public.missionaries AS m
--          WHERE m.tenant_id = OLD.tenant_id
--            AND m.party_id = OLD.party_id;
--       END IF;
--       IF TG_OP IN ('INSERT', 'UPDATE') THEN
--         v_tenants := v_tenants || NEW.tenant_id;
--         v_logins := v_logins || NEW.user_id;
--         SELECT v_tenants || COALESCE(pg_catalog.array_agg(al.tenant_id), ARRAY[]::uuid[]),
--                v_logins || COALESCE(pg_catalog.array_agg(al.user_id), ARRAY[]::uuid[])
--           INTO v_tenants, v_logins
--           FROM public.account_links AS al
--          WHERE al.tenant_id = NEW.tenant_id
--            AND al.party_id = NEW.party_id;
--         SELECT v_id_tenants || COALESCE(pg_catalog.array_agg(m.tenant_id), ARRAY[]::uuid[]),
--                v_ids || COALESCE(pg_catalog.array_agg(m.id), ARRAY[]::uuid[])
--           INTO v_id_tenants, v_ids
--           FROM public.missionaries AS m
--          WHERE m.tenant_id = NEW.tenant_id
--            AND m.party_id = NEW.party_id;
--       END IF;
--     END IF;
--     FOR v_key IN
--       SELECT DISTINCT pg_catalog.hashtext(k.tenant_id::text || ':' || k.login::text)
--         FROM ROWS FROM (pg_catalog.unnest(v_tenants), pg_catalog.unnest(v_logins)) AS k (tenant_id, login)
--        WHERE k.tenant_id IS NOT NULL AND k.login IS NOT NULL
--        ORDER BY 1
--     LOOP
--       PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ministry_assignment_key'), v_key);
--     END LOOP;
--     FOR v_pair IN
--       SELECT DISTINCT k.tenant_id, k.login
--         FROM ROWS FROM (pg_catalog.unnest(v_tenants), pg_catalog.unnest(v_logins)) AS k (tenant_id, login)
--        WHERE k.tenant_id IS NOT NULL AND k.login IS NOT NULL
--     LOOP
--       UPDATE public.donors AS c
--          SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
--        WHERE c.tenant_id = v_pair.tenant_id
--          AND c.missionary_id = v_pair.login
--          AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
--       UPDATE public.posts AS c
--          SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
--        WHERE c.tenant_id = v_pair.tenant_id
--          AND c.missionary_id = v_pair.login
--          AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
--       UPDATE public.follows AS c
--          SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
--        WHERE c.tenant_id = v_pair.tenant_id
--          AND c.missionary_id = v_pair.login
--          AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
--       UPDATE public.follower_requests AS c
--          SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
--        WHERE c.tenant_id = v_pair.tenant_id
--          AND c.missionary_id = v_pair.login
--          AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
--       UPDATE public.missionary_tasks AS c
--          SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
--        WHERE c.tenant_id = v_pair.tenant_id
--          AND c.missionary_id = v_pair.login
--          AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
--     END LOOP;
--     FOR v_pair IN
--       SELECT DISTINCT k.tenant_id, k.id
--         FROM ROWS FROM (pg_catalog.unnest(v_id_tenants), pg_catalog.unnest(v_ids)) AS k (tenant_id, id)
--        WHERE k.tenant_id IS NOT NULL AND k.id IS NOT NULL
--     LOOP
--       UPDATE public.donors AS c
--          SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
--        WHERE c.tenant_id = v_pair.tenant_id
--          AND c.ministry_assignment_id = v_pair.id
--          AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
--       UPDATE public.posts AS c
--          SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
--        WHERE c.tenant_id = v_pair.tenant_id
--          AND c.ministry_assignment_id = v_pair.id
--          AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
--       UPDATE public.follows AS c
--          SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
--        WHERE c.tenant_id = v_pair.tenant_id
--          AND c.ministry_assignment_id = v_pair.id
--          AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
--       UPDATE public.follower_requests AS c
--          SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
--        WHERE c.tenant_id = v_pair.tenant_id
--          AND c.ministry_assignment_id = v_pair.id
--          AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
--       UPDATE public.missionary_tasks AS c
--          SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
--        WHERE c.tenant_id = v_pair.tenant_id
--          AND c.ministry_assignment_id = v_pair.id
--          AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
--     END LOOP;
--     RETURN NULL;
--   END;
--   $function$;
--   ALTER FUNCTION private.rederive_ministry_assignment_children() OWNER TO postgres;
--   REVOKE ALL ON FUNCTION private.rederive_ministry_assignment_children() FROM PUBLIC, anon, authenticated, service_role;
--   COMMENT ON FUNCTION private.rederive_ministry_assignment_children() IS
--     'AFTER ROW trigger of public.missionaries: takes the advisory lock (ministry_assignment_key, tenant:profile) for the row''s old and new tenant and profile, in ascending order of the key, which a write of their children also takes, then re-derives ministry_assignment_id on the children of the row''s old and new (tenant, profile) and of its old and new id in that tenant, where it differs (AL-2678; fix round F3 of pull request 2859). Lock order (issue 2835, 28 November): the worker row, then the keys, then the rows of the children it re-derives; a child''s INSERT takes only the key, but a child''s UPDATE that moves it to another login holds the child''s row before its trigger asks for the key, so the two can meet in a cycle that PostgreSQL ends with 40P01 (one fails, nothing is written wrongly, a retry succeeds). A writer that moves an existing child takes the key''s lock for the child''s old and new login, in ascending order of the key, before its UPDATE.';
--
--   CREATE OR REPLACE FUNCTION private.repair_ministry_assignment_ids()
--    RETURNS TABLE(table_name text, row_id uuid, tenant_id uuid, old_assignment_id uuid, new_assignment_id uuid)
--    LANGUAGE plpgsql
--    VOLATILE
--    CALLED ON NULL INPUT
--    PARALLEL UNSAFE
--    SECURITY INVOKER
--    SET search_path TO ''
--   AS $function$
--   BEGIN
--     IF NOT EXISTS (
--       SELECT 1 FROM pg_catalog.pg_roles AS r
--        WHERE r.rolname = current_user AND (r.rolsuper OR r.rolbypassrls)
--     ) THEN
--       RAISE EXCEPTION 'repair_ministry_assignment_ids needs a superuser or a role with BYPASSRLS: every table it reads forces row security, so any other caller would change nothing'
--         USING ERRCODE = '42501';
--     END IF;
--
--     RETURN QUERY
--     WITH wrong AS MATERIALIZED (
--       SELECT c.id AS row_id, c.tenant_id AS tenant_id, c.ministry_assignment_id AS old_id,
--              private.assignment_for_profile(c.tenant_id, c.missionary_id) AS new_id
--         FROM public.donors AS c
--        WHERE c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id)
--          FOR UPDATE
--     ), fixed AS (
--       UPDATE public.donors AS c SET ministry_assignment_id = w.new_id
--         FROM wrong AS w WHERE c.id = w.row_id
--       RETURNING c.id, c.ministry_assignment_id AS stored_id
--     )
--     SELECT 'donors'::text, w.row_id, w.tenant_id, w.old_id, f.stored_id
--       FROM wrong AS w JOIN fixed AS f ON f.id = w.row_id
--      WHERE w.old_id IS DISTINCT FROM f.stored_id;
--
--     RETURN QUERY
--     WITH wrong AS MATERIALIZED (
--       SELECT c.id AS row_id, c.tenant_id AS tenant_id, c.ministry_assignment_id AS old_id,
--              private.assignment_for_profile(c.tenant_id, c.missionary_id) AS new_id
--         FROM public.posts AS c
--        WHERE c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id)
--          FOR UPDATE
--     ), fixed AS (
--       UPDATE public.posts AS c SET ministry_assignment_id = w.new_id
--         FROM wrong AS w WHERE c.id = w.row_id
--       RETURNING c.id, c.ministry_assignment_id AS stored_id
--     )
--     SELECT 'posts'::text, w.row_id, w.tenant_id, w.old_id, f.stored_id
--       FROM wrong AS w JOIN fixed AS f ON f.id = w.row_id
--      WHERE w.old_id IS DISTINCT FROM f.stored_id;
--
--     RETURN QUERY
--     WITH wrong AS MATERIALIZED (
--       SELECT c.id AS row_id, c.tenant_id AS tenant_id, c.ministry_assignment_id AS old_id,
--              private.assignment_for_profile(c.tenant_id, c.missionary_id) AS new_id
--         FROM public.follows AS c
--        WHERE c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id)
--          FOR UPDATE
--     ), fixed AS (
--       UPDATE public.follows AS c SET ministry_assignment_id = w.new_id
--         FROM wrong AS w WHERE c.id = w.row_id
--       RETURNING c.id, c.ministry_assignment_id AS stored_id
--     )
--     SELECT 'follows'::text, w.row_id, w.tenant_id, w.old_id, f.stored_id
--       FROM wrong AS w JOIN fixed AS f ON f.id = w.row_id
--      WHERE w.old_id IS DISTINCT FROM f.stored_id;
--
--     RETURN QUERY
--     WITH wrong AS MATERIALIZED (
--       SELECT c.id AS row_id, c.tenant_id AS tenant_id, c.ministry_assignment_id AS old_id,
--              private.assignment_for_profile(c.tenant_id, c.missionary_id) AS new_id
--         FROM public.follower_requests AS c
--        WHERE c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id)
--          FOR UPDATE
--     ), fixed AS (
--       UPDATE public.follower_requests AS c SET ministry_assignment_id = w.new_id
--         FROM wrong AS w WHERE c.id = w.row_id
--       RETURNING c.id, c.ministry_assignment_id AS stored_id
--     )
--     SELECT 'follower_requests'::text, w.row_id, w.tenant_id, w.old_id, f.stored_id
--       FROM wrong AS w JOIN fixed AS f ON f.id = w.row_id
--      WHERE w.old_id IS DISTINCT FROM f.stored_id;
--
--     RETURN QUERY
--     WITH wrong AS MATERIALIZED (
--       SELECT c.id AS row_id, c.tenant_id AS tenant_id, c.ministry_assignment_id AS old_id,
--              private.assignment_for_profile(c.tenant_id, c.missionary_id) AS new_id
--         FROM public.missionary_tasks AS c
--        WHERE c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id)
--          FOR UPDATE
--     ), fixed AS (
--       UPDATE public.missionary_tasks AS c SET ministry_assignment_id = w.new_id
--         FROM wrong AS w WHERE c.id = w.row_id
--       RETURNING c.id, c.ministry_assignment_id AS stored_id
--     )
--     SELECT 'missionary_tasks'::text, w.row_id, w.tenant_id, w.old_id, f.stored_id
--       FROM wrong AS w JOIN fixed AS f ON f.id = w.row_id
--      WHERE w.old_id IS DISTINCT FROM f.stored_id;
--   END;
--   $function$;
--   ALTER FUNCTION private.repair_ministry_assignment_ids() OWNER TO postgres;
--   REVOKE ALL ON FUNCTION private.repair_ministry_assignment_ids() FROM PUBLIC, anon, authenticated, service_role;
--   COMMENT ON FUNCTION private.repair_ministry_assignment_ids() IS
--     'Sets every ministry_assignment_id that differs from private.assignment_for_profile(tenant_id, missionary_id) to it and returns one row per key that changed, with the key it replaced (read under FOR UPDATE) and the key the row holds after the update and its triggers. Owner only; refuses a caller without superuser or BYPASSRLS (AL-2678, Q1 condition 2; issue 2834 item 3).';
--
--   CREATE OR REPLACE FUNCTION private.ministry_assignment_key_report()
--    RETURNS TABLE(table_name text, total bigint, unowned bigint, null_tenant bigint, absent bigint, ambiguous bigint, pending bigint, valid bigint, invalid bigint, "asymmetric" bigint)
--    LANGUAGE plpgsql
--    STABLE
--    CALLED ON NULL INPUT
--    PARALLEL UNSAFE
--    SECURITY INVOKER
--    SET search_path TO ''
--   AS $function$
--   BEGIN
--     IF NOT EXISTS (
--       SELECT 1 FROM pg_catalog.pg_roles AS r
--        WHERE r.rolname = current_user AND (r.rolsuper OR r.rolbypassrls)
--     ) THEN
--       RAISE EXCEPTION 'ministry_assignment_key_report needs a superuser or a role with BYPASSRLS: every table it reads forces row security, so any other caller would count nothing'
--         USING ERRCODE = '42501';
--     END IF;
--
--     RETURN QUERY
--     WITH parents AS (
--       SELECT al.tenant_id AS t, al.user_id AS p, logins.n,
--              CASE WHEN logins.n = 1 THEN m.id END AS sole
--         FROM public.account_links AS al
--         JOIN public.missionaries AS m
--           ON m.tenant_id = al.tenant_id
--          AND m.party_id = al.party_id
--        CROSS JOIN LATERAL (
--          SELECT pg_catalog.count(*) AS n
--            FROM public.account_links AS other
--           WHERE other.tenant_id = al.tenant_id
--             AND other.party_id = al.party_id
--        ) AS logins
--     ), children (name, t, p, a) AS (
--       SELECT 'donors'::text, c.tenant_id, c.missionary_id, c.ministry_assignment_id FROM public.donors AS c
--       UNION ALL SELECT 'posts', c.tenant_id, c.missionary_id, c.ministry_assignment_id FROM public.posts AS c
--       UNION ALL SELECT 'follows', c.tenant_id, c.missionary_id, c.ministry_assignment_id FROM public.follows AS c
--       UNION ALL SELECT 'follower_requests', c.tenant_id, c.missionary_id, c.ministry_assignment_id FROM public.follower_requests AS c
--       UNION ALL SELECT 'missionary_tasks', c.tenant_id, c.missionary_id, c.ministry_assignment_id FROM public.missionary_tasks AS c
--     ), tables (name, position) AS (
--       VALUES ('donors'::text, 1), ('posts', 2), ('follows', 3), ('follower_requests', 4), ('missionary_tasks', 5)
--     ), counted AS (
--       SELECT tb.position,
--              tb.name,
--              pg_catalog.count(c.name) AS total,
--              pg_catalog.count(*) FILTER (WHERE c.name IS NOT NULL AND c.a IS NULL AND c.p IS NULL) AS unowned,
--              pg_catalog.count(*) FILTER (WHERE c.a IS NULL AND c.p IS NOT NULL AND c.t IS NULL) AS null_tenant,
--              pg_catalog.count(*) FILTER (WHERE c.a IS NULL AND c.p IS NOT NULL AND c.t IS NOT NULL AND m.n IS NULL) AS absent,
--              pg_catalog.count(*) FILTER (WHERE c.a IS NULL AND m.n > 1) AS ambiguous,
--              pg_catalog.count(*) FILTER (WHERE c.a IS NULL AND m.n = 1) AS pending,
--              pg_catalog.count(*) FILTER (WHERE c.a IS NOT NULL AND c.a = m.sole) AS valid,
--              pg_catalog.count(*) FILTER (WHERE c.a IS NOT NULL AND c.a IS DISTINCT FROM m.sole) AS invalid,
--              pg_catalog.count(*) FILTER (WHERE c.a IS NOT NULL AND c.p IS NULL) AS "asymmetric"
--         FROM tables AS tb
--         LEFT JOIN children AS c ON c.name = tb.name
--         LEFT JOIN parents AS m ON m.t = c.t AND m.p = c.p
--        GROUP BY tb.position, tb.name
--       UNION ALL
--       SELECT 6, 'missionaries', pg_catalog.count(*), 0, 0, 0,
--              pg_catalog.count(*) FILTER (WHERE s.shared), 0, 0, 0, 0
--         FROM (
--           SELECT (
--                    SELECT pg_catalog.count(*)
--                      FROM public.account_links AS al
--                     WHERE al.tenant_id = m.tenant_id
--                       AND al.party_id = m.party_id
--                  ) > 1 AS shared
--             FROM public.missionaries AS m
--         ) AS s
--     )
--     SELECT k.name, k.total, k.unowned, k.null_tenant, k.absent, k.ambiguous,
--            k.pending, k.valid, k.invalid, k."asymmetric"
--       FROM counted AS k
--      ORDER BY k.position;
--   END;
--   $function$;
--   ALTER FUNCTION private.ministry_assignment_key_report() OWNER TO postgres;
--   REVOKE ALL ON FUNCTION private.ministry_assignment_key_report() FROM PUBLIC, anon, authenticated, service_role;
--   COMMENT ON FUNCTION private.ministry_assignment_key_report() IS
--     'Counts, per activity table, the rows without a key (unowned, null tenant, absent, ambiguous, pending) and with one (valid, invalid; asymmetric within invalid), and the worker rows that share a tenant and profile. Owner only; read-only; refuses a caller without superuser or BYPASSRLS (AL-2678, Q1 condition 1).';
--
--   CREATE TRIGGER zz_wp5_assignment_key_insert
--     BEFORE INSERT ON public.donors
--     FOR EACH ROW EXECUTE FUNCTION private.derive_ministry_assignment_id();
--   CREATE TRIGGER zz_wp5_assignment_key_update
--     BEFORE UPDATE ON public.donors
--     FOR EACH ROW
--     WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.missionary_id IS DISTINCT FROM NEW.missionary_id OR OLD.ministry_assignment_id IS DISTINCT FROM NEW.ministry_assignment_id)
--     EXECUTE FUNCTION private.derive_ministry_assignment_id();
--
--   CREATE TRIGGER zz_wp5_assignment_key_insert
--     BEFORE INSERT ON public.posts
--     FOR EACH ROW EXECUTE FUNCTION private.derive_ministry_assignment_id();
--   CREATE TRIGGER zz_wp5_assignment_key_update
--     BEFORE UPDATE ON public.posts
--     FOR EACH ROW
--     WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.missionary_id IS DISTINCT FROM NEW.missionary_id OR OLD.ministry_assignment_id IS DISTINCT FROM NEW.ministry_assignment_id)
--     EXECUTE FUNCTION private.derive_ministry_assignment_id();
--
--   CREATE TRIGGER zz_wp5_assignment_key_insert
--     BEFORE INSERT ON public.follows
--     FOR EACH ROW EXECUTE FUNCTION private.derive_ministry_assignment_id();
--   CREATE TRIGGER zz_wp5_assignment_key_update
--     BEFORE UPDATE ON public.follows
--     FOR EACH ROW
--     WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.missionary_id IS DISTINCT FROM NEW.missionary_id OR OLD.ministry_assignment_id IS DISTINCT FROM NEW.ministry_assignment_id)
--     EXECUTE FUNCTION private.derive_ministry_assignment_id();
--
--   CREATE TRIGGER zz_wp5_assignment_key_insert
--     BEFORE INSERT ON public.follower_requests
--     FOR EACH ROW EXECUTE FUNCTION private.derive_ministry_assignment_id();
--   CREATE TRIGGER zz_wp5_assignment_key_update
--     BEFORE UPDATE ON public.follower_requests
--     FOR EACH ROW
--     WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.missionary_id IS DISTINCT FROM NEW.missionary_id OR OLD.ministry_assignment_id IS DISTINCT FROM NEW.ministry_assignment_id)
--     EXECUTE FUNCTION private.derive_ministry_assignment_id();
--
--   CREATE TRIGGER zz_wp5_assignment_key_insert
--     BEFORE INSERT ON public.missionary_tasks
--     FOR EACH ROW EXECUTE FUNCTION private.derive_ministry_assignment_id();
--   CREATE TRIGGER zz_wp5_assignment_key_update
--     BEFORE UPDATE ON public.missionary_tasks
--     FOR EACH ROW
--     WHEN (OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.missionary_id IS DISTINCT FROM NEW.missionary_id OR OLD.ministry_assignment_id IS DISTINCT FROM NEW.ministry_assignment_id)
--     EXECUTE FUNCTION private.derive_ministry_assignment_id();
--
--   CREATE TRIGGER wp5_assignment_children_after_insert
--     AFTER INSERT ON public.missionaries
--     FOR EACH ROW EXECUTE FUNCTION private.rederive_ministry_assignment_children();
--   CREATE TRIGGER wp5_assignment_children_after_update
--     AFTER UPDATE ON public.missionaries
--     FOR EACH ROW
--     WHEN (OLD.id IS DISTINCT FROM NEW.id OR OLD.tenant_id IS DISTINCT FROM NEW.tenant_id OR OLD.party_id IS DISTINCT FROM NEW.party_id)
--     EXECUTE FUNCTION private.rederive_ministry_assignment_children();
--   CREATE TRIGGER wp5_assignment_children_after_delete
--     AFTER DELETE ON public.missionaries
--     FOR EACH ROW EXECUTE FUNCTION private.rederive_ministry_assignment_children();
--   CREATE TRIGGER wp5_assignment_children_account_links
--     AFTER INSERT OR DELETE OR UPDATE OF tenant_id, user_id, party_id ON public.account_links
--     FOR EACH ROW EXECUTE FUNCTION private.rederive_ministry_assignment_children();
--
--   COMMIT;
--   SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_donors BIGINT;
  v_posts BIGINT;
  v_follows BIGINT;
  v_follower_requests BIGINT;
  v_missionary_tasks BIGINT;
  v_total BIGINT;
BEGIN
  SELECT pg_catalog.count(*) INTO v_donors
    FROM public.donors AS c
   WHERE c.missionary_id IS NOT NULL
     AND c.tenant_id IS NOT NULL
     AND c.ministry_assignment_id IS NULL
     AND private.assignment_for_profile(c.tenant_id, c.missionary_id) IS NOT NULL;

  SELECT pg_catalog.count(*) INTO v_posts
    FROM public.posts AS c
   WHERE c.missionary_id IS NOT NULL
     AND c.tenant_id IS NOT NULL
     AND c.ministry_assignment_id IS NULL
     AND private.assignment_for_profile(c.tenant_id, c.missionary_id) IS NOT NULL;

  SELECT pg_catalog.count(*) INTO v_follows
    FROM public.follows AS c
   WHERE c.missionary_id IS NOT NULL
     AND c.tenant_id IS NOT NULL
     AND c.ministry_assignment_id IS NULL
     AND private.assignment_for_profile(c.tenant_id, c.missionary_id) IS NOT NULL;

  SELECT pg_catalog.count(*) INTO v_follower_requests
    FROM public.follower_requests AS c
   WHERE c.missionary_id IS NOT NULL
     AND c.tenant_id IS NOT NULL
     AND c.ministry_assignment_id IS NULL
     AND private.assignment_for_profile(c.tenant_id, c.missionary_id) IS NOT NULL;

  SELECT pg_catalog.count(*) INTO v_missionary_tasks
    FROM public.missionary_tasks AS c
   WHERE c.missionary_id IS NOT NULL
     AND c.tenant_id IS NOT NULL
     AND c.ministry_assignment_id IS NULL
     AND private.assignment_for_profile(c.tenant_id, c.missionary_id) IS NOT NULL;

  v_total := v_donors + v_posts + v_follows + v_follower_requests + v_missionary_tasks;

  IF v_total > 0 THEN
    RAISE EXCEPTION
      'worker-keys expand refused: % unkeyed row(s) with a derivable worker key remain (donors=%, posts=%, follows=%, follower_requests=%, missionary_tasks=%); run SELECT * FROM private.repair_ministry_assignment_ids() as postgres and retry',
      v_total, v_donors, v_posts, v_follows, v_follower_requests, v_missionary_tasks
      USING ERRCODE = '23502', HINT = 'w5_unkeyed_rows';
  END IF;
END;
$$;

DROP TRIGGER zz_wp5_assignment_key_insert ON public.donors;
DROP TRIGGER zz_wp5_assignment_key_update ON public.donors;
DROP TRIGGER zz_wp5_assignment_key_insert ON public.posts;
DROP TRIGGER zz_wp5_assignment_key_update ON public.posts;
DROP TRIGGER zz_wp5_assignment_key_insert ON public.follows;
DROP TRIGGER zz_wp5_assignment_key_update ON public.follows;
DROP TRIGGER zz_wp5_assignment_key_insert ON public.follower_requests;
DROP TRIGGER zz_wp5_assignment_key_update ON public.follower_requests;
DROP TRIGGER zz_wp5_assignment_key_insert ON public.missionary_tasks;
DROP TRIGGER zz_wp5_assignment_key_update ON public.missionary_tasks;
DROP TRIGGER wp5_assignment_children_after_insert ON public.missionaries;
DROP TRIGGER wp5_assignment_children_after_update ON public.missionaries;
DROP TRIGGER wp5_assignment_children_after_delete ON public.missionaries;
DROP TRIGGER wp5_assignment_children_account_links ON public.account_links;

DROP FUNCTION private.derive_ministry_assignment_id();
DROP FUNCTION private.rederive_ministry_assignment_children();
DROP FUNCTION private.repair_ministry_assignment_ids();
DROP FUNCTION private.ministry_assignment_key_report();

GRANT INSERT (ministry_assignment_id) ON TABLE public.donors TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.add_partner(
  p_tenant_id uuid,
  p_idempotency_key uuid,
  p_name text,
  p_phone text,
  p_type text,
  p_frequency text,
  p_location text,
  p_request_id uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 CALLED ON NULL INPUT
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_status TEXT;
  v_live BOOLEAN;
  v_capable BOOLEAN;
  v_link_party UUID;
  v_workers INTEGER;
  v_worker_login UUID;
  v_key TEXT;
  v_name TEXT;
  v_phone TEXT;
  v_location TEXT;
  v_payload JSONB;
  v_digest JSONB;
  v_log_id UUID;
  v_log_action TEXT;
  v_log_actor UUID;
  v_log_payload JSONB;
  v_log_result JSONB;
  v_party_id UUID;
  v_donor_id UUID;
  v_constraint TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'tenant_guard: only a missionary assignment adds a partner'
      USING ERRCODE = '42501';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_name := private.normalize_safety_text(p_name);
  v_phone := private.normalize_safety_text(p_phone);
  v_location := private.normalize_safety_text(p_location);

  IF v_key IS NULL
     OR COALESCE(pg_catalog.char_length(v_name), 0) NOT BETWEEN 2 AND 200
     OR COALESCE(pg_catalog.char_length(v_location), 0) NOT BETWEEN 2 AND 200
     OR COALESCE(pg_catalog.char_length(v_phone), 0) > 50
     OR p_type IS NULL
     OR p_type NOT IN ('Individual', 'Organization', 'Church')
     OR p_frequency IS NULL
     OR p_frequency NOT IN ('Monthly', 'One-Time', 'Annually', 'Irregular') THEN
    RAISE EXCEPTION 'tenant_guard: the partner is not valid'
      USING ERRCODE = '22023';
  END IF;

  v_payload := pg_catalog.jsonb_build_object(
    'name', v_name,
    'phone', v_phone,
    'type', p_type,
    'frequency', p_frequency,
    'location', v_location
  );
  v_digest := pg_catalog.jsonb_build_object(
    'sha256',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')), 'hex')
  );

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('add_partner'),
    pg_catalog.hashtext(v_ctx.tenant_id::TEXT || ':' || v_key)
  );

  v_status := private.share_lock_tenant(v_ctx.tenant_id);

  IF v_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: the organization is not active'
      USING ERRCODE = '42501';
  END IF;

  SELECT true
    INTO v_live
    FROM authz.memberships AS m
   WHERE m.id = v_ctx.assignment_id
     AND m.user_id = v_ctx.actor_id
     AND m.tenant_id = v_ctx.tenant_id
     AND m.role = 'missionary'
     AND m.is_active
     AND m.revoked_at IS NULL
     FOR SHARE;

  IF v_live IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment is no longer a live missionary assignment of the caller in this tenant'
      USING ERRCODE = '42501';
  END IF;

  v_capable := 'partners.add' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF v_capable IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment no longer holds partners.add'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('ministry_assignment_key'),
    pg_catalog.hashtext(v_ctx.tenant_id::TEXT || ':' || v_ctx.actor_id::TEXT)
  );

  SELECT al.party_id
    INTO v_link_party
    FROM public.account_links AS al
   WHERE al.tenant_id = v_ctx.tenant_id
     AND al.user_id = v_ctx.actor_id;

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_workers
    FROM public.missionaries AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.party_id = v_link_party;

  IF v_link_party IS NULL OR v_workers <> 1 THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no single worker row in this tenant through their account link'
      USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
  END IF;

  SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(link.user_id))[1] END
    INTO v_worker_login
    FROM public.account_links AS link
   WHERE link.tenant_id = v_ctx.tenant_id
     AND link.party_id = v_link_party;

  -- The workspace's placement (AL-2678, WP5 rest part C, ruling 4): the
  -- worker row's login is the caller's, and that login holds no other
  -- worker row here, so the partner's key is the caller's worker.
  IF v_worker_login IS DISTINCT FROM v_ctx.actor_id
     OR (
       SELECT pg_catalog.count(*)
         FROM public.missionaries AS m
         JOIN public.account_links AS link
           ON link.tenant_id = m.tenant_id
          AND link.party_id = m.party_id
        WHERE m.tenant_id = v_ctx.tenant_id
          AND link.user_id = v_worker_login
     ) <> 1 THEN
    RAISE EXCEPTION 'tenant_guard: the caller''s sign-in is not the login of their worker row alone'
      USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
  END IF;

  SELECT l.id, l.action, l.actor_user_id, l.command_payload, l.result_summary
    INTO v_log_id, v_log_action, v_log_actor, v_log_payload, v_log_result
    FROM public.crm_command_logs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.idempotency_key = v_key;

  IF v_log_id IS NOT NULL THEN
    IF v_log_action IS DISTINCT FROM 'missionary.partner.create'
       OR v_log_actor IS DISTINCT FROM v_ctx.actor_id
       OR v_log_payload IS DISTINCT FROM v_digest THEN
      RAISE EXCEPTION 'tenant_guard: this submission key was used for another partner'
        USING ERRCODE = '23505', HINT = 'add_partner_key';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'donorId', v_log_result ->> 'donorId',
      'partyId', v_log_result ->> 'partyId',
      'commandLogId', v_log_id,
      'duplicate', true
    );
  END IF;

  v_party_id := public.donor_party_for_insert(v_ctx.tenant_id, NULL, v_name, NULL);

  BEGIN
    INSERT INTO public.donors (
      tenant_id,
      party_id,
      missionary_id,
      ministry_assignment_id,
      name,
      phone,
      preferred_contact,
      type,
      frequency,
      location,
      status,
      total_given,
      last_gift_amount,
      score,
      giving_preferences
    )
    VALUES (
      v_ctx.tenant_id,
      v_party_id,
      v_worker_login,
      (
        SELECT m.id
          FROM public.missionaries AS m
         WHERE m.tenant_id = v_ctx.tenant_id
           AND m.party_id = v_link_party
      ),
      v_name,
      v_phone,
      CASE WHEN v_phone IS NOT NULL THEN 'phone' END,
      p_type,
      p_frequency,
      v_location,
      'Active',
      0,
      0,
      70,
      '{"defaultAnonymousToRecipient": false}'::jsonb
    )
    RETURNING id INTO v_donor_id;

    INSERT INTO public.crm_command_logs (
      tenant_id,
      actor_user_id,
      actor_profile_id,
      request_id,
      action,
      resource_type,
      resource_id,
      idempotency_key,
      status,
      command_payload,
      result_summary
    )
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      private.caller_profile_id(),
      p_request_id::TEXT,
      'missionary.partner.create',
      'donor',
      v_donor_id::TEXT,
      v_key,
      'succeeded',
      v_digest,
      pg_catalog.jsonb_build_object('donorId', v_donor_id, 'partyId', v_party_id)
    )
    RETURNING id INTO v_log_id;
  EXCEPTION
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'idx_crm_command_logs_tenant_idempotency' THEN
        RAISE EXCEPTION 'tenant_guard: this submission key was used for another partner'
          USING ERRCODE = '23505', HINT = 'add_partner_key';
      END IF;
      RAISE;
  END;

  RETURN pg_catalog.jsonb_build_object(
    'donorId', v_donor_id,
    'partyId', v_party_id,
    'commandLogId', v_log_id,
    'duplicate', false
  );
END;
$function$;

COMMENT ON FUNCTION tenant_guard.add_partner(uuid, uuid, text, text, text, text, text, uuid) IS
  'Human command (AL-2678, WP5): a missionary adds a partner and its Party in the selected organization, writing ministry_assignment_id directly alongside missionary_id for the sole worker row their account link reaches when that row''s login is theirs alone there (else 42501, hint worker_record_not_set_up, nothing written), read after the advisory lock (ministry_assignment_key, organization:caller); the command log keeps the payload''s SHA-256, a replay answers the stored pair and another payload under the key is 23505 (add_partner_key).';

CREATE OR REPLACE FUNCTION tenant_guard.write_missionary_task(
  p_tenant_id uuid,
  p_operation text,
  p_task_id uuid,
  p_patch jsonb
)
 RETURNS SETOF public.missionary_tasks
 LANGUAGE plpgsql
 VOLATILE
 CALLED ON NULL INPUT
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      tenant_id, missionary_id, ministry_assignment_id, donor_id, title, description, task_type,
      status, priority, sort_key, due_date, completed_at
    )
    SELECT p_tenant_id,
           v_ctx.actor_id,
           v_worker,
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
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.missionary_workspace_task_write(
  p_tenant_id uuid,
  p_assignment_id uuid,
  p_operation text,
  p_id uuid,
  p_patch jsonb
)
 RETURNS SETOF public.missionary_tasks
 LANGUAGE plpgsql
 VOLATILE
 CALLED ON NULL INPUT
 PARALLEL UNSAFE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  v_worker UUID;
  v_login UUID;
  -- A key in a patch is ignored; the command writes the resolved worker key
  -- directly alongside missionary_id for Release 10 compatibility.
  v_patch JSONB := COALESCE(p_patch, '{}'::JSONB) - 'ministry_assignment_id';
  v_task public.missionary_tasks;
BEGIN
  SELECT placed.worker, placed.login
    INTO v_worker, v_login
    FROM authz.workspace_place_for_write(p_tenant_id, p_assignment_id) AS placed;

  IF p_operation = 'create' THEN
    INSERT INTO public.missionary_tasks AS task (
      tenant_id, missionary_id, ministry_assignment_id, donor_id, title, description, task_type,
      status, priority, sort_key, due_date, completed_at
    )
    SELECT
      p_tenant_id, v_login, v_worker, patch.donor_id, patch.title, patch.description, patch.task_type,
      COALESCE(patch.status, 'pending'), COALESCE(patch.priority, 'medium'),
      COALESCE(patch.sort_key, 0), patch.due_date, patch.completed_at
      FROM pg_catalog.jsonb_populate_record(NULL::public.missionary_tasks, v_patch) AS patch
      LEFT JOIN public.donors AS donor
        ON donor.id = patch.donor_id
       AND donor.tenant_id = p_tenant_id
       AND donor.ministry_assignment_id = v_worker
     WHERE donor.id IS NOT NULL OR patch.donor_id IS NULL
    RETURNING task.* INTO v_task;

  ELSIF p_operation = 'update' THEN
    WITH hidden_donors AS NOT MATERIALIZED (
      SELECT donor.id
        FROM public.donors AS donor
       WHERE donor.tenant_id = p_tenant_id
         AND donor.ministry_assignment_id IS DISTINCT FROM v_worker
    )
    UPDATE public.missionary_tasks AS task
       SET (
         donor_id, title, description, task_type, status,
         priority, sort_key, due_date, completed_at
       ) = (
         SELECT
           COALESCE(patch.donor_id, (SELECT id FROM hidden_donors WHERE id = task.donor_id)),
           patch.title, patch.description, patch.task_type, patch.status,
           patch.priority, patch.sort_key, patch.due_date, patch.completed_at
           FROM pg_catalog.jsonb_populate_record(task, v_patch) AS patch
       ),
       updated_at = pg_catalog.now()
     WHERE task.id = p_id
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
    RETURNING task.id, task.missionary_id,
      (
        SELECT donor.id
          FROM public.donors AS donor
         WHERE donor.id = task.donor_id
           AND donor.tenant_id = p_tenant_id
           AND donor.ministry_assignment_id = v_worker
      ),
      task.title, task.description, task.task_type, task.status, task.priority,
      task.sort_key, task.due_date, task.completed_at, task.created_at, task.updated_at,
      task.tenant_id, task.ministry_assignment_id
    INTO v_task;

  ELSIF p_operation = 'delete' THEN
    DELETE FROM public.missionary_tasks AS task
     WHERE task.id = p_id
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
$function$;

COMMENT ON FUNCTION public.missionary_workspace_task_write(uuid, uuid, text, uuid, jsonb) IS
  'Missionary workspace (AL-2678, WP5): creates, edits or deletes the resolved worker''s tasks, placed through authz.workspace_place_for_write under the login''s key lock; a created task writes ministry_assignment_id directly alongside missionary_id; nothing for a task not the worker''s; 55000 when unplaced, also when a re-link committed first.';

CREATE OR REPLACE FUNCTION public.post_author_public_name(p_post public.posts)
 RETURNS text
 LANGUAGE sql
 STABLE
 CALLED ON NULL INPUT
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT private.worker_public_name_for(
    p_post.tenant_id,
    p_post.ministry_assignment_id
  );
$function$;

COMMENT ON FUNCTION public.post_author_public_name(public.posts) IS
  'A post author''s public name, a server-only lookup for the service key (AL-2678, AL-2680): the worker row named by p_post.ministry_assignment_id in the post''s tenant, by worker_public_name''s rule (including parties.do_not_publish); NULL for an organization post or when ministry_assignment_id is NULL.';

CREATE OR REPLACE FUNCTION public.staff_post_authors(p_post_ids uuid[])
 RETURNS TABLE(post_id uuid, author_public_name text, author_photo text)
 LANGUAGE sql
 STABLE
 CALLED ON NULL INPUT
 PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT
    p.id AS post_id,
    private.worker_public_name_for(
      p.tenant_id,
      p.ministry_assignment_id
    ) AS author_public_name,
    (
      SELECT '/api/media/' || r.photo_asset_id::TEXT
        FROM private.approved_worker_profile(
          p.tenant_id,
          p.ministry_assignment_id
        ) AS r
       WHERE r.photo_asset_id IS NOT NULL
       LIMIT 1
    ) AS author_photo
  FROM public.posts AS p
  WHERE p.tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
    AND p_post_ids IS NOT NULL
    AND p.id = ANY (p_post_ids);
$function$;

ALTER TABLE public.posts
  ADD CONSTRAINT posts_assignment_fkey
  FOREIGN KEY (tenant_id, ministry_assignment_id)
  REFERENCES public.missionaries (tenant_id, id)
  ON DELETE RESTRICT;

ALTER TABLE public.follows
  ADD CONSTRAINT follows_assignment_fkey
  FOREIGN KEY (tenant_id, ministry_assignment_id)
  REFERENCES public.missionaries (tenant_id, id)
  ON DELETE RESTRICT;

ALTER TABLE public.follower_requests
  ADD CONSTRAINT follower_requests_assignment_fkey
  FOREIGN KEY (tenant_id, ministry_assignment_id)
  REFERENCES public.missionaries (tenant_id, id)
  ON DELETE RESTRICT;

ALTER TABLE public.missionary_tasks
  ADD CONSTRAINT missionary_tasks_assignment_fkey
  FOREIGN KEY (tenant_id, ministry_assignment_id)
  REFERENCES public.missionaries (tenant_id, id)
  ON DELETE RESTRICT;

ALTER TABLE public.donors
  ADD CONSTRAINT donors_assignment_fkey
  FOREIGN KEY (tenant_id, ministry_assignment_id)
  REFERENCES public.missionaries (tenant_id, id)
  ON DELETE RESTRICT
  NOT VALID;

ALTER TABLE public.posts
  ADD CONSTRAINT posts_assignment_has_tenant
  CHECK (ministry_assignment_id IS NULL OR tenant_id IS NOT NULL);

ALTER TABLE public.follows
  ADD CONSTRAINT follows_assignment_has_tenant
  CHECK (ministry_assignment_id IS NULL OR tenant_id IS NOT NULL);

CREATE UNIQUE INDEX follows_donor_assignment_key
  ON public.follows (donor_id, ministry_assignment_id);

CREATE UNIQUE INDEX follower_requests_donor_assignment_key
  ON public.follower_requests (donor_id, ministry_assignment_id);

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
