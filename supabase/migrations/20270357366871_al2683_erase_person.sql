-- AL-2683 (WP10, ADR-0239 and its amendment of 29 December 2026). An organization
-- erases a person.
--
-- tenant_guard.erase_person is the tenant administrator's command. It needs
-- people.erase, a reason, a request key and the fresh password proof that the other
-- commands on people need. In one transaction it:
--   1. records a stop on each live monthly gift of the person. The provider's ids
--      stay, and a stop that can't be recorded yet is owed (20270357366870);
--   2. withdraws a worker's pages, profile and updates, while the names that find
--      them are still there;
--   3. empties the Party and the changeable records about it;
--   4. removes this organization's account link and ends the memberships here.
--      A membership is ended, not deleted: agents, support access, published programs
--      and case history keep a RESTRICT key to it, and those rows are history. An
--      ended row admits nobody, and its agents stop;
--   5. ends a login that serves this organization alone: the profile is emptied and
--      closed, its sessions end, and its deletion at the auth server is owed. An email
--      address that was only reserved goes at once. Any other login stays as it is;
--   6. owes the removal of the person's stored images under this organization's folder;
--   7. stamps the Party as erased, which makes all of it final, and writes the audit
--      row and the outcome.
-- It is refused when it would leave the organization without an administrator.
--
-- It changes no posted gift, receipt fact, journal entry or sealed intake row, and
-- deletes no picture of the media library other than a donor's own photo, which
-- takes the library's ordinary way out.
--
-- A new function only. The running release doesn't call it, so apps and database can
-- ship in either order.
--
-- Locks: none on a table. Each wait is at most five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at the first
-- CREATE FUNCTION and changes nothing. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed but
-- its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.erase_person(uuid,uuid,uuid,text)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366871.
--
-- Grants: docs/security/function-execute-grants/al-2683-identity-lifecycle.md.
-- Down: rollback_20270357366871_al2683_erase_person.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Empties a profile and closes it. The caller holds the row.
CREATE FUNCTION private.close_profile(p_user_id uuid)
RETURNS void
LANGUAGE sql SET search_path = ''
AS $$
  UPDATE public.profiles AS p
     SET email = NULL, first_name = NULL, last_name = NULL, full_name = NULL, display_name = NULL,
         phone = NULL, avatar_url = NULL, closed_at = pg_catalog.now(), updated_at = pg_catalog.now()
   WHERE p.user_id = p_user_id AND p.closed_at IS NULL;
$$;

-- Ends a person's memberships, in one organization or in every one. Refused while one
-- of them is the last administrator's. The caller holds the agent lock of each
-- organization, which every other command that ends an administrator takes as well.
CREATE FUNCTION private.end_memberships(p_tenant_id uuid, p_user_ids uuid[])
RETURNS uuid[]
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_ended uuid[];
BEGIN
  PERFORM 1 FROM authz.memberships AS m
    WHERE m.is_active AND (p_tenant_id IS NULL OR m.tenant_id = p_tenant_id)
      AND (m.user_id = ANY (p_user_ids)
           OR (m.is_tenant_admin AND m.tenant_id IN (
                 SELECT own.tenant_id FROM authz.memberships AS own
                  WHERE own.user_id = ANY (p_user_ids) AND own.is_active AND own.is_tenant_admin)))
    ORDER BY m.id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM authz.memberships AS own
     WHERE own.user_id = ANY (p_user_ids) AND own.is_active AND own.is_tenant_admin
       AND (p_tenant_id IS NULL OR own.tenant_id = p_tenant_id)
       AND NOT EXISTS (
         SELECT 1 FROM authz.memberships AS other
          WHERE other.tenant_id = own.tenant_id AND other.is_active AND other.is_tenant_admin
            AND other.user_id <> ALL (p_user_ids))) THEN
    RAISE EXCEPTION 'This is the organization''s last administrator; make someone else an administrator first'
      USING ERRCODE = '42501', HINT = 'last_administrator';
  END IF;
  WITH ended AS (
    UPDATE authz.memberships AS m SET is_active = false, updated_at = pg_catalog.now()
     WHERE m.user_id = ANY (p_user_ids) AND m.is_active
       AND (p_tenant_id IS NULL OR m.tenant_id = p_tenant_id)
    RETURNING m.id
  )
  SELECT COALESCE(pg_catalog.array_agg(ended.id ORDER BY ended.id), '{}') INTO v_ended FROM ended;
  RETURN v_ended;
END $$;

-- One way, and before any name goes: the withdrawal finds pages by the worker's names.
CREATE FUNCTION private.withdraw_erased_workers(p_tenant_id uuid, p_party_ids uuid[], p_worker_ids uuid[])
RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  UPDATE public.parties AS p SET do_not_publish = true, updated_at = pg_catalog.now()
   WHERE p.tenant_id = p_tenant_id AND p.id = ANY (p_party_ids) AND NOT p.do_not_publish;
  PERFORM private.withdraw_site_releases_for_parties(p_tenant_id, p_party_ids, true);
  UPDATE public.ministry_profile_revisions AS r
     SET review_state = 'withdrawn', safety_withdrawn = true, story = NULL, tagline = NULL, display_name = NULL
   WHERE r.tenant_id = p_tenant_id AND r.ministry_assignment_id = ANY (p_worker_ids);
  UPDATE public.posts AS t SET review_state = 'withdrawn', updated_at = pg_catalog.now()
   WHERE t.tenant_id = p_tenant_id AND t.ministry_assignment_id = ANY (p_worker_ids)
     AND t.review_state <> 'withdrawn';
END $$;

-- A donor's own photo leaves as it does when the donor replaces it: the library's purge
-- removes the file later. A NULL list means every donor; a NULL login, every login.
CREATE FUNCTION private.retire_donor_photos(p_tenant_id uuid, p_donor_ids uuid[], p_user_id uuid)
RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_photos uuid[];
BEGIN
  WITH retired AS (
    UPDATE public.donor_avatar_uploads AS u SET is_current = false, detached_at = COALESCE(u.detached_at, v_now)
     WHERE u.tenant_id = p_tenant_id
       AND (p_donor_ids IS NULL OR u.donor_id = ANY (p_donor_ids))
       AND (p_user_id IS NULL OR u.user_id = p_user_id)
    RETURNING u.asset_id
  )
  SELECT COALESCE(pg_catalog.array_agg(retired.asset_id), '{}') INTO v_photos FROM retired;
  UPDATE public.donors AS d SET avatar_url = NULL, updated_at = v_now
   WHERE d.tenant_id = p_tenant_id
     AND d.avatar_url IN (SELECT '/api/media/' || photo.id::text FROM pg_catalog.unnest(v_photos) AS photo (id));
  UPDATE public.media_assets AS a
     SET status = 'deleted', deleted_at = COALESCE(a.deleted_at, v_now),
         purge_after = COALESCE(a.purge_after, v_now + interval '35 days'), updated_at = v_now
   WHERE a.tenant_id = p_tenant_id AND a.status = 'ready' AND a.id = ANY (v_photos)
     AND NOT private.media_asset_has_live_use(a.tenant_id, a.id);
END $$;

-- The changeable records about the person, outside the Party, donor and worker rows.
CREATE FUNCTION private.empty_records_about(
  p_tenant_id uuid, p_party_ids uuid[], p_donor_ids uuid[], p_worker_ids uuid[], p_user_ids uuid[], p_emails text[]
) RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_ids text[] := (p_party_ids || p_donor_ids || p_worker_ids)::text[];
BEGIN
  DELETE FROM private.party_restricted AS r WHERE r.tenant_id = p_tenant_id AND r.party_id = ANY (p_party_ids);
  DELETE FROM private.worker_pseudonym_confirmations AS c
   WHERE c.tenant_id = p_tenant_id AND c.party_id = ANY (p_party_ids);
  DELETE FROM public.crm_shared_mailboxes AS b WHERE b.tenant_id = p_tenant_id AND b.party_id = ANY (p_party_ids);
  UPDATE public.crm_person_receipts AS r SET erased_at = v_now, party_id = NULL, values_digest = NULL
   WHERE r.tenant_id = p_tenant_id AND r.party_id = ANY (p_party_ids) AND r.erased_at IS NULL;
  PERFORM private.erase_crm_audit_values(p_tenant_id, about.resource_type, about.resource_id)
     FROM (SELECT DISTINCT e.resource_type, e.resource_id FROM public.crm_audit_events AS e
            WHERE e.tenant_id = p_tenant_id
              AND (e.resource_id = ANY (p_party_ids || p_donor_ids || p_worker_ids)
                   OR e.resource_id IN (
                     SELECT n.id FROM public.crm_notes AS n
                      WHERE n.tenant_id = p_tenant_id AND n.linked_record_id = ANY (v_ids)
                     UNION ALL
                     SELECT r.id FROM public.crm_relationships AS r
                      WHERE r.tenant_id = p_tenant_id
                        AND (r.from_party_id = ANY (p_party_ids) OR r.to_party_id = ANY (p_party_ids))))) AS about;

  UPDATE public.household_members AS m SET ended_at = v_now, updated_at = v_now
   WHERE m.tenant_id = p_tenant_id AND m.member_party_id = ANY (p_party_ids) AND m.ended_at IS NULL
     AND m.started_at < v_now;
  UPDATE public.households AS h SET head_party_id = NULL, updated_at = v_now
   WHERE h.tenant_id = p_tenant_id AND h.head_party_id = ANY (p_party_ids);
  UPDATE public.org_contacts AS c SET ended_at = v_now, updated_at = v_now
   WHERE c.tenant_id = p_tenant_id AND c.contact_party_id = ANY (p_party_ids) AND c.ended_at IS NULL
     AND c.started_at < v_now;
  UPDATE public.crm_relationships AS r SET ended_at = GREATEST(r.started_at, v_now), updated_at = v_now
   WHERE r.tenant_id = p_tenant_id AND r.ended_at IS NULL
     AND (r.from_party_id = ANY (p_party_ids) OR r.to_party_id = ANY (p_party_ids));

  UPDATE public.crm_notes AS n
     SET title = 'Erased', body = 'Erased', linked_record_label = NULL, updated_at = v_now
   WHERE n.tenant_id = p_tenant_id AND n.linked_record_id = ANY (v_ids);
  UPDATE public.donor_activities AS a
     SET title = 'Erased', description = NULL, note = NULL, updated_at = v_now
   WHERE a.tenant_id = p_tenant_id AND a.donor_id = ANY (p_donor_ids);
  UPDATE public.missionary_tasks AS t SET title = 'Erased', description = NULL, updated_at = v_now
   WHERE t.tenant_id = p_tenant_id
     AND (t.donor_id = ANY (p_donor_ids) OR t.ministry_assignment_id = ANY (p_worker_ids));
  UPDATE public.donor_merge_candidates AS c
     SET signals = '[]'::jsonb,
         status = CASE WHEN c.status = 'open' THEN 'resolved_rejected' ELSE c.status END,
         resolved_at = COALESCE(c.resolved_at, v_now)
   WHERE c.tenant_id = p_tenant_id
     AND (c.existing_donor_id = ANY (p_donor_ids) OR c.incoming_donor_id = ANY (p_donor_ids));
  DELETE FROM public.follows AS f WHERE f.donor_id = ANY (p_donor_ids);
  DELETE FROM public.follower_requests AS f WHERE f.tenant_id = p_tenant_id AND f.donor_id = ANY (p_donor_ids);
  DELETE FROM public.donor_feed_preferences AS f WHERE f.donor_id = ANY (p_donor_ids);
  DELETE FROM public.notification_queue AS q
   WHERE q.tenant_id = p_tenant_id
     AND (q.recipient_donor_id = ANY (p_donor_ids) OR q.donor_id = ANY (p_donor_ids));
  UPDATE public.contribution_notification_events AS e SET recipient_email = NULL
   WHERE e.tenant_id = p_tenant_id AND e.recipient_donor_id = ANY (p_donor_ids);

  -- Requests and links that name the person by address. Each stops working.
  DELETE FROM public.account_claim_requests AS c
   WHERE c.tenant_id = p_tenant_id
     AND (c.donor_id = ANY (p_donor_ids) OR c.requested_by = ANY (p_user_ids) OR c.email_normalized = ANY (p_emails));
  DELETE FROM public.legacy_account_invitations AS i
   WHERE i.tenant_id = p_tenant_id
     AND (i.donor_id = ANY (p_donor_ids) OR i.email_normalized = ANY (p_emails));
  DELETE FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id
     AND (l.recipient_user_id = ANY (p_user_ids) OR l.recipient_email_normalized = ANY (p_emails));
  UPDATE public.membership_invitations AS i
     SET status = CASE WHEN i.status = 'issued' THEN 'revoked' ELSE i.status END,
         revoked_at = CASE WHEN i.status = 'issued' THEN v_now ELSE i.revoked_at END,
         revocation_reason = CASE WHEN i.status = 'issued' THEN 'The person was erased' ELSE i.revocation_reason END,
         email = 'erased-' || i.id::text || '@erased.invalid', updated_at = v_now
   WHERE i.tenant_id = p_tenant_id
     AND (i.party_id = ANY (p_party_ids) OR i.accepted_by = ANY (p_user_ids) OR i.email_normalized = ANY (p_emails));
END $$;

CREATE FUNCTION private.erase_person(
  p_tenant_id uuid, p_actor_id uuid, p_assignment_id uuid, p_party_id uuid, p_request_key uuid, p_reason text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_reason text := pg_catalog.btrim(
    p_reason,
    E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF');
  v_id uuid := pg_catalog.gen_random_uuid();
  v_before private.person_erasures;
  v_spans jsonb := '[]';
  v_party public.parties;
  v_parties uuid[];
  v_donors uuid[];
  v_workers uuid[];
  v_linked uuid[];
  v_own_logins uuid[];
  v_login_obligations uuid[] := '{}';
  v_pending integer;
  v_emails text[];
  v_memberships uuid[];
  v_households uuid[];
  v_user uuid;
  v_outcome jsonb;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF p_party_id IS NULL OR p_request_key IS NULL THEN
    RAISE EXCEPTION 'A person and a request key are required' USING ERRCODE = '22023';
  END IF;
  IF (pg_catalog.char_length(v_reason) BETWEEN 1 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'A reason of 1 to 500 characters is required' USING ERRCODE = '22023';
  END IF;

  -- One erasure at a time here, and no change of an administrator beside it. The
  -- caller's own row is locked with the others, so a right that ended is seen.
  PERFORM private.hold_agent_work_for_members(p_tenant_id);
  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: the organization is not active' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM authz.memberships AS m
    WHERE m.tenant_id = p_tenant_id AND m.is_active AND (m.is_tenant_admin OR m.id = p_assignment_id)
    ORDER BY m.id FOR UPDATE;
  IF ('people.erase' = ANY (authz.assignment_capabilities(p_assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_before FROM private.person_erasures AS e
   WHERE e.tenant_id = p_tenant_id AND e.request_key = p_request_key;
  IF FOUND THEN
    IF v_before.party_id <> p_party_id OR v_before.reason <> v_reason THEN
      RAISE EXCEPTION 'request_key_reused' USING ERRCODE = '40001';
    END IF;
    RETURN v_before.outcome;
  END IF;

  SELECT * INTO v_party FROM public.parties AS p WHERE p.tenant_id = p_tenant_id AND p.id = p_party_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'person_not_found' USING ERRCODE = 'P0002';
  END IF;
  SELECT x.* INTO v_before FROM private.erased_parties AS e
    JOIN private.person_erasures AS x ON x.id = e.erasure_id
   WHERE e.tenant_id = p_tenant_id AND e.party_id = p_party_id;
  IF FOUND THEN
    RETURN v_before.outcome || pg_catalog.jsonb_build_object('outcome', 'already_erased');
  END IF;
  IF v_party.party_kind IN ('household', 'org') THEN
    RAISE EXCEPTION 'party_is_not_a_person' USING ERRCODE = '22023';
  END IF;
  IF v_party.merged_into_party_id IS NOT NULL THEN
    RAISE EXCEPTION 'person_was_merged' USING ERRCODE = '22023', DETAIL = v_party.merged_into_party_id::text;
  END IF;

  -- The records that were merged into this one are the same person.
  WITH RECURSIVE same(id) AS (
    SELECT p_party_id
    UNION
    SELECT p.id FROM public.parties AS p JOIN same ON p.merged_into_party_id = same.id
     WHERE p.tenant_id = p_tenant_id
  )
  SELECT pg_catalog.array_agg(same.id ORDER BY same.id) INTO v_parties FROM same;
  SELECT COALESCE(pg_catalog.array_agg(d.id ORDER BY d.id), '{}') INTO v_donors
    FROM public.donors AS d WHERE d.tenant_id = p_tenant_id AND d.party_id = ANY (v_parties);

  v_outcome := private.stop_persons_gifts(p_tenant_id, v_donors, NULL, p_actor_id, 'erasure', v_id);

  PERFORM 1 FROM public.parties AS p WHERE p.tenant_id = p_tenant_id AND p.id = ANY (v_parties)
    ORDER BY p.id FOR UPDATE;
  -- Staff can record a kind until the lock is held, so the first check isn't enough.
  -- This refusal also undoes the gift stops recorded above.
  IF EXISTS (SELECT 1 FROM public.parties AS p
              WHERE p.tenant_id = p_tenant_id AND p.id = ANY (v_parties)
                AND p.party_kind IN ('household', 'org')) THEN
    RAISE EXCEPTION 'party_is_not_a_person' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.donors AS d WHERE d.tenant_id = p_tenant_id AND d.id = ANY (v_donors)
    ORDER BY d.id FOR NO KEY UPDATE;
  -- Gift stops precede the Party locks. Retry from the start if a merge or
  -- a donor claim changed the set that the stop command had to cover.
  IF v_parties IS DISTINCT FROM ARRAY(
    WITH RECURSIVE same(id) AS (
      SELECT p.id FROM public.parties AS p
       WHERE p.tenant_id = p_tenant_id AND p.id = p_party_id AND p.merged_into_party_id IS NULL
      UNION
      SELECT p.id FROM public.parties AS p JOIN same ON p.merged_into_party_id = same.id
       WHERE p.tenant_id = p_tenant_id
    )
    SELECT same.id FROM same ORDER BY same.id
  ) OR v_donors IS DISTINCT FROM ARRAY(
    SELECT d.id FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id AND d.party_id = ANY (v_parties) ORDER BY d.id
  ) THEN
    RAISE EXCEPTION 'donors_changed' USING ERRCODE = '40001';
  END IF;
  WITH held AS (
    SELECT m.id FROM public.missionaries AS m WHERE m.tenant_id = p_tenant_id AND m.party_id = ANY (v_parties)
     ORDER BY m.id FOR UPDATE
  )
  SELECT COALESCE(pg_catalog.array_agg(held.id), '{}') INTO v_workers FROM held;

  v_linked := ARRAY(
    SELECT a.user_id FROM public.account_links AS a
     WHERE a.tenant_id = p_tenant_id AND a.party_id = ANY (v_parties)
     ORDER BY a.user_id FOR UPDATE);
  IF EXISTS (SELECT 1 FROM authz.memberships AS m WHERE m.tenant_id = p_tenant_id AND m.is_active
                AND m.user_id = ANY (v_linked) AND private.is_platform_operator(m.user_id)) THEN
    RAISE EXCEPTION 'This person''s role cannot be changed here' USING ERRCODE = '42501';
  END IF;

  -- The person's addresses, without one that somebody else here uses as well.
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT mine.email), '{}') INTO v_emails
    FROM (SELECT d.email_normalized AS email FROM public.donors AS d
           WHERE d.tenant_id = p_tenant_id AND d.id = ANY (v_donors)
          UNION ALL
          SELECT b.email_normalized FROM public.crm_shared_mailboxes AS b
           WHERE b.tenant_id = p_tenant_id AND b.party_id = ANY (v_parties)
          UNION ALL
          SELECT public.normalize_email(private.login_mailbox(u.id)) FROM pg_catalog.unnest(v_linked) AS u (id)) AS mine
   WHERE mine.email IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.donors AS other
                      WHERE other.tenant_id = p_tenant_id AND other.email_normalized = mine.email
                        AND other.id <> ALL (v_donors))
     AND NOT EXISTS (SELECT 1 FROM public.crm_shared_mailboxes AS other
                      WHERE other.tenant_id = p_tenant_id AND other.email_normalized = mine.email
                        AND other.party_id <> ALL (v_parties));

  -- A login that serves this organization alone, linked or still waiting for its link.
  SELECT COALESCE(pg_catalog.array_agg(l.user_id ORDER BY l.user_id), '{}') INTO v_own_logins
    FROM private.donor_logins AS l
   WHERE l.tenant_id = p_tenant_id AND l.user_id IS NOT NULL
     AND (l.user_id = ANY (v_linked)
          OR (l.mailbox = ANY (v_emails) AND NOT EXISTS (
                SELECT 1 FROM public.account_links AS a WHERE a.user_id = l.user_id)));

  IF pg_catalog.cardinality(v_workers) > 0 THEN
    PERFORM private.withdraw_erased_workers(p_tenant_id, v_parties, v_workers);

    -- Before the names and account links go, mark where this person's names
    -- occurred in withdrawn releases. Keep references, never the words themselves.
    WITH withheld AS MATERIALIZED (
      SELECT pat FROM pg_catalog.unnest(private.withheld_folded_names_for_parties(p_tenant_id, v_parties)) AS wn(pat)
       WHERE pat <> ''
    ), matches AS (
      SELECT DISTINCT r.id AS release_id,
             pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(entry.line, 'UTF8')), 'hex') AS line_key,
             pg_catalog.strpos(entry.line, wn.pat) AS at_char, pg_catalog.char_length(wn.pat) AS width
        FROM private.site_release_withdrawals AS w
        JOIN public.site_releases AS r ON r.tenant_id = w.tenant_id AND r.id = w.release_id
       CROSS JOIN LATERAL private.extract_screened_entries(r.doc_kind, r.path, r.body) AS entry
        JOIN withheld AS wn ON pg_catalog.strpos(entry.line, wn.pat) > 0
       WHERE w.tenant_id = p_tenant_id AND w.party_id = ANY (v_parties)
    )
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m)), '[]') INTO v_spans FROM matches AS m;
  END IF;

  FOR v_user IN SELECT DISTINCT u.id FROM (
      SELECT pg_catalog.unnest(v_linked || v_own_logins)
      UNION
      SELECT l.moved_from FROM private.donor_logins AS l
       WHERE l.tenant_id = p_tenant_id AND l.user_id = ANY (v_linked) AND l.moved_from IS NOT NULL) AS u (id)
  LOOP
    PERFORM private.owe_images(v_user, p_tenant_id, 'erasure', v_id);
    -- The address of a picture that goes, and nothing else, of a login that stays.
    UPDATE public.profiles AS p SET avatar_url = NULL, updated_at = pg_catalog.now()
     WHERE p.user_id = v_user AND p.closed_at IS NULL
       AND pg_catalog.strpos(p.avatar_url, '/profiles/avatars/' || p_tenant_id::text || '/' || v_user::text || '/') > 0;
  END LOOP;

  PERFORM private.retire_donor_photos(p_tenant_id, v_donors, NULL);
  PERFORM private.empty_records_about(
    p_tenant_id, v_parties, v_donors, v_workers, v_linked || v_own_logins, v_emails);

  -- A household's name can hold the person's. One that is now empty loses its name;
  -- the others go back to the administrator, who knows what the name should be.
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT m.household_id), '{}') INTO v_households
    FROM public.household_members AS m WHERE m.tenant_id = p_tenant_id AND m.member_party_id = ANY (v_parties);
  UPDATE public.parties AS p SET display_name = 'Erased household', updated_at = pg_catalog.now()
   WHERE p.tenant_id = p_tenant_id AND p.id = ANY (v_households)
     AND NOT EXISTS (SELECT 1 FROM public.household_members AS m
                      WHERE m.tenant_id = p_tenant_id AND m.household_id = p.id
                        AND m.member_party_id <> ALL (v_parties));
  SELECT COALESCE(pg_catalog.array_agg(p.id ORDER BY p.id), '{}') INTO v_households
    FROM public.parties AS p
   WHERE p.tenant_id = p_tenant_id AND p.id = ANY (v_households) AND p.display_name <> 'Erased household';

  DELETE FROM public.account_links AS a WHERE a.tenant_id = p_tenant_id AND a.party_id = ANY (v_parties);
  v_memberships := private.end_memberships(p_tenant_id, v_linked || v_own_logins);

  -- A signed-in checkout holds its donor membership FOR SHARE. Once those
  -- memberships have ended, every such checkout is visible. It can still lack
  -- a donor, and its first invoice may find a different Party after erasure.
  -- Keep the gift ID, without retaining a second link to the shared login.
  INSERT INTO private.identity_obligations (kind, cause, cause_id, tenant_id, user_id, gift_id)
  SELECT 'stop_gift', 'erasure', v_id, p_tenant_id, p_actor_id, g.id
    FROM public.recurring_intake_contacts AS c
    JOIN public.recurring_groups AS g ON g.tenant_id = c.tenant_id AND g.id = c.group_id
   WHERE c.tenant_id = p_tenant_id AND c.actor_user_id = ANY (v_linked || v_own_logins)
     AND g.commitment_status = 'pending' AND g.donor_id IS NULL
   ORDER BY g.id
  ON CONFLICT (gift_id, kind) WHERE gift_id IS NOT NULL DO NOTHING;
  GET DIAGNOSTICS v_pending = ROW_COUNT;
  v_outcome := v_outcome || pg_catalog.jsonb_build_object(
    'gifts_to_stop', (v_outcome ->> 'gifts_to_stop')::integer + v_pending);

  -- A restricted worker's Party must keep a public name of some kind.
  UPDATE public.parties AS p
     SET display_name = 'Erased person', tags = '{}', do_not_publish = true, updated_at = pg_catalog.now(),
         public_alias = CASE WHEN p.security_level IN ('restricted', 'high_risk') THEN 'Former worker' END
   WHERE p.tenant_id = p_tenant_id AND p.id = ANY (v_parties);

  INSERT INTO private.person_erasures (id, tenant_id, party_id, request_key, actor_id, reason, withdrawn_spans, outcome)
  VALUES (v_id, p_tenant_id, p_party_id, p_request_key, p_actor_id, v_reason, v_spans, '{}');
  INSERT INTO private.erased_parties (tenant_id, party_id, erasure_id)
  SELECT p_tenant_id, party.id, v_id FROM pg_catalog.unnest(v_parties) AS party (id);
  UPDATE public.donors AS d SET updated_at = pg_catalog.now()
   WHERE d.tenant_id = p_tenant_id AND d.id = ANY (v_donors);
  UPDATE public.missionaries AS m SET updated_at = pg_catalog.now()
   WHERE m.tenant_id = p_tenant_id AND m.id = ANY (v_workers);

  DELETE FROM private.donor_logins AS l
   WHERE l.tenant_id = p_tenant_id AND l.user_id IS NULL AND l.mailbox = ANY (v_emails);
  FOREACH v_user IN ARRAY v_own_logins LOOP
    PERFORM 1 FROM public.profiles AS p WHERE p.user_id = v_user FOR UPDATE;
    PERFORM private.close_profile(v_user);
    PERFORM private.end_login_sessions(v_user);
    v_login_obligations := pg_catalog.array_append(
      v_login_obligations, private.owe_login(v_user, 'soft_delete_login', 'erasure', v_id));
  END LOOP;

  v_outcome := v_outcome || pg_catalog.jsonb_build_object(
    'outcome', 'erased',
    'erasure_id', v_id,
    'tenant_id', p_tenant_id,
    'party_id', p_party_id,
    'memberships_ended', pg_catalog.cardinality(v_memberships),
    'logins_ended', pg_catalog.cardinality(v_own_logins),
    'login_obligation_ids', v_login_obligations,
    'household_names_to_check', pg_catalog.to_jsonb(v_households));
  UPDATE private.person_erasures AS e SET outcome = v_outcome WHERE e.id = v_id;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant_id, p_actor_id, 'person_erased', 'party', p_party_id::text,
          v_outcome || pg_catalog.jsonb_build_object(
            'reason', v_reason, 'assignment_id', p_assignment_id,
            'merged_party_ids', pg_catalog.array_remove(v_parties, p_party_id),
            'membership_ids', v_memberships));
  RETURN v_outcome;
END $$;

DO $$
DECLARE
  v_signature text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'private.close_profile(uuid)', 'private.end_memberships(uuid,uuid[])',
    'private.withdraw_erased_workers(uuid,uuid[],uuid[])',
    'private.retire_donor_photos(uuid,uuid[],uuid)',
    'private.empty_records_about(uuid,uuid[],uuid[],uuid[],uuid[],text[])',
    'private.erase_person(uuid,uuid,uuid,uuid,uuid,text)'] LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO postgres', v_signature);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, tenant_guard', v_signature);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION private.erase_person(uuid, uuid, uuid, uuid, uuid, text) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.erase_person(p_tenant_id uuid, p_party_id uuid, p_request_key uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.erase');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  RETURN private.erase_person(
    v_ctx.tenant_id, v_ctx.actor_id, v_ctx.assignment_id, p_party_id, p_request_key, p_reason);
END $$;
REVOKE ALL ON FUNCTION tenant_guard.erase_person(uuid, uuid, uuid, text) FROM PUBLIC, anon, service_role;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- A separate activation migration must open both doors after recovery qualification.
CREATE FUNCTION public.erase_person(p_tenant_id uuid, p_party_id uuid, p_request_key uuid, p_reason text)
RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.erase_person(p_tenant_id, p_party_id, p_request_key, p_reason);
$$;
ALTER FUNCTION public.erase_person(uuid, uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.erase_person(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMIT;
