-- AL-2683 (WP10, ADR-0239). What an erasure, an account closure and a login lock
-- leave behind, and what each still owes.
--
-- The three commands come in the next three files. This one adds:
--   - private.person_erasures and private.erased_parties: an erasure, and each Party
--     it covered. A Party merged into an erased one holds the same person, so one
--     erasure can cover several;
--   - private.identity_obligations: the work that a database transaction can't do
--     itself. Each row stays open until the database can see that the work is done,
--     or, for a monthly gift of the old kind, until the server reports it;
--   - public.profiles.closed_at, set once, with a guard that then refuses every
--     write to that profile (ADR-0239, decision 5);
--   - the guards that make an erasure final. Nothing may publish an erased worker,
--     link an account to an erased Party or give it its values back. A giving record
--     and a worker record go on counting gifts, so a write to them is not refused:
--     their personal values stay empty.
--
-- The server's follow-up, all for service_role alone:
--   public.claim_identity_obligations   leases work: end a login, ban it, remove the
--                                       stored images under a folder, stop a monthly
--                                       gift of the old kind at the provider
--   public.finish_identity_obligation   closes a lease. For logins and images the
--                                       database checks the result itself
--   public.retry_identity_stops         stops monthly gifts that couldn't be stopped
--                                       when the command ran
--   public.identity_obligation_health   what is open, and since when
--
-- Existing donor commands call private.lock_recurring_cohort with unchanged
-- ownership checks. Only the stop worker can use an outstanding stop obligation
-- after donor removal. Applications and database can ship in either order.
--
-- Locks, until COMMIT: SHARE ROW EXCLUSIVE on parties, donors, missionaries, profiles,
-- account_links, posts, ministry_profile_revisions, site_releases,
-- site_release_heads, party_restricted and authz.memberships, for the triggers,
-- and ACCESS EXCLUSIVE on profiles for a nullable column without a default.
-- Writes to them wait. Nothing is scanned. Each wait is at most five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at the first
-- CREATE TABLE and changes nothing. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed but
-- its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.identity_obligations') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366870.
--
-- Grants: docs/security/function-execute-grants/al-2683-identity-lifecycle.md.
-- Down: rollback_20270357366870_al2683_identity_ledgers.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $$
BEGIN
  IF NOT pg_catalog.has_table_privilege('postgres', 'auth.sessions', 'DELETE') THEN
    RAISE EXCEPTION 'postgres can''t end sessions: it has no DELETE on auth.sessions';
  END IF;
END $$;

CREATE TABLE private.person_erasures (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  party_id uuid NOT NULL,
  request_key uuid NOT NULL,
  actor_id uuid NOT NULL,
  reason text NOT NULL CHECK (pg_catalog.char_length(reason) BETWEEN 1 AND 500),
  -- Positions in already retained, immutable releases, never another copy of a name.
  withdrawn_spans jsonb NOT NULL DEFAULT '[]' CHECK (pg_catalog.jsonb_typeof(withdrawn_spans) = 'array'),
  outcome jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(outcome) = 'object'),
  erased_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  UNIQUE (tenant_id, party_id),
  UNIQUE (tenant_id, request_key),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE private.erased_parties (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  party_id uuid NOT NULL,
  erasure_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, party_id),
  FOREIGN KEY (tenant_id, erasure_id) REFERENCES private.person_erasures (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, party_id) REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX erased_parties_erasure_idx ON private.erased_parties (tenant_id, erasure_id);

CREATE TABLE private.identity_obligations (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN
    ('soft_delete_login', 'ban_login', 'remove_images', 'stop_gift', 'stop_old_gift')),
  cause text NOT NULL CHECK (cause IN ('erasure', 'closure', 'lock')),
  cause_id uuid NOT NULL,
  tenant_id uuid REFERENCES public.tenants (id) ON DELETE RESTRICT,
  user_id uuid REFERENCES auth.users (id) ON DELETE RESTRICT,
  bucket text,
  target text,
  gift_id uuid,
  owed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  next_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease uuid,
  lease_until timestamptz,
  last_error text CHECK (last_error ~ '^[a-z0-9_]{1,64}$'),
  done_at timestamptz,
  CHECK ((lease IS NULL) = (lease_until IS NULL)),
  CHECK (done_at IS NULL OR lease IS NULL),
  CHECK (CASE kind
    WHEN 'remove_images' THEN pg_catalog.num_nulls(user_id, bucket, target) = 0
                              AND target ~ '^[a-z]+/([0-9a-f-]{36}/){2}$' AND gift_id IS NULL
    WHEN 'stop_gift' THEN pg_catalog.num_nulls(tenant_id, gift_id) = 0
                          AND pg_catalog.num_nonnulls(bucket, target) = 0
    WHEN 'stop_old_gift' THEN pg_catalog.num_nulls(tenant_id, gift_id, target) = 0 AND bucket IS NULL
    ELSE user_id IS NOT NULL AND pg_catalog.num_nonnulls(tenant_id, bucket, target, gift_id) = 0
  END)
);
CREATE UNIQUE INDEX identity_obligations_login_key ON private.identity_obligations (user_id, kind)
  WHERE kind IN ('soft_delete_login', 'ban_login');
CREATE UNIQUE INDEX identity_obligations_images_key ON private.identity_obligations (bucket, target)
  WHERE kind = 'remove_images';
CREATE UNIQUE INDEX identity_obligations_gift_key ON private.identity_obligations (gift_id, kind)
  WHERE gift_id IS NOT NULL;
CREATE INDEX identity_obligations_open_idx ON private.identity_obligations (next_at, id)
  WHERE done_at IS NULL;
CREATE INDEX identity_obligations_tenant_idx ON private.identity_obligations (tenant_id)
  WHERE tenant_id IS NOT NULL;
CREATE INDEX identity_obligations_user_idx ON private.identity_obligations (user_id)
  WHERE user_id IS NOT NULL;

DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['person_erasures', 'erased_parties', 'identity_obligations'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE private.%I OWNER TO postgres', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON TABLE private.%I FROM PUBLIC, anon, authenticated, service_role, tenant_guard', v_table);
  END LOOP;
END $$;

COMMENT ON TABLE private.identity_obligations IS
  'What an erasure, closure or login lock still owes outside the database. Open while done_at is null.';

ALTER TABLE public.profiles ADD COLUMN closed_at timestamptz;
COMMENT ON COLUMN public.profiles.closed_at IS
  'When the login was closed for good. Set once; the profile then takes no write (ADR-0239).';

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'profiles', 'closed_at', surfaces.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

-- A closed login -------------------------------------------------------------------

CREATE FUNCTION private.keep_closed_profile()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF OLD.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'profile_is_closed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER aaa_keep_closed_profile BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.keep_closed_profile();

-- The closing command holds the profile row, so a grant that started before it waits
-- here and then reads the stamp.
CREATE FUNCTION private.refuse_closed_login()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_closed timestamptz;
BEGIN
  SELECT p.closed_at INTO v_closed FROM public.profiles AS p WHERE p.user_id = NEW.user_id FOR KEY SHARE;
  IF v_closed IS NOT NULL THEN
    RAISE EXCEPTION 'login_is_closed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER refuse_closed_login BEFORE INSERT OR UPDATE OF user_id ON public.account_links
  FOR EACH ROW EXECUTE FUNCTION private.refuse_closed_login();
CREATE TRIGGER refuse_closed_login BEFORE INSERT OR UPDATE OF user_id, is_active ON authz.memberships
  FOR EACH ROW WHEN (NEW.is_active) EXECUTE FUNCTION private.refuse_closed_login();

-- An erased person -----------------------------------------------------------------

CREATE FUNCTION private.party_is_erased(p_tenant_id uuid, p_party_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM private.erased_parties AS e
                  WHERE e.tenant_id = p_tenant_id AND e.party_id = p_party_id);
$$;

CREATE FUNCTION private.any_worker_is_erased(p_tenant_id uuid, p_worker_ids uuid[])
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.missionaries AS m
                   JOIN private.erased_parties AS e ON e.tenant_id = m.tenant_id AND e.party_id = m.party_id
                  WHERE m.tenant_id = p_tenant_id AND m.id = ANY (p_worker_ids));
$$;

CREATE FUNCTION private.refuse_erased_person()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_refused boolean;
  v_release public.site_releases;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'parties' THEN
      -- A gift can still give a Party the kind that it has on record.
      v_refused := private.party_is_erased(OLD.tenant_id, OLD.id)
        AND pg_catalog.to_jsonb(NEW) - ARRAY['updated_at', 'party_kind', 'party_kind_source']
            IS DISTINCT FROM pg_catalog.to_jsonb(OLD) - ARRAY['updated_at', 'party_kind', 'party_kind_source'];
    WHEN 'account_links', 'party_restricted' THEN
      PERFORM 1 FROM public.parties AS p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.party_id FOR KEY SHARE;
      v_refused := private.party_is_erased(NEW.tenant_id, NEW.party_id);
    WHEN 'posts', 'ministry_profile_revisions' THEN
      -- A count of likes or prayers still moves on a withdrawn update.
      IF NEW.ministry_assignment_id IS NOT NULL
         AND (TG_OP = 'INSERT' OR NEW.review_state <> 'withdrawn'
              OR NEW.ministry_assignment_id IS DISTINCT FROM OLD.ministry_assignment_id) THEN
        PERFORM 1 FROM public.missionaries AS m
          WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.ministry_assignment_id FOR KEY SHARE;
        v_refused := private.any_worker_is_erased(NEW.tenant_id, ARRAY[NEW.ministry_assignment_id]);
      END IF;
    WHEN 'site_releases' THEN
      v_release := NEW;
    WHEN 'site_release_heads' THEN
      IF NEW.release_id IS NULL THEN RETURN NEW; END IF;
      SELECT * INTO STRICT v_release FROM public.site_releases AS r
       WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.release_id;
  END CASE;

  IF v_release.id IS NOT NULL THEN
    v_refused := private.any_worker_is_erased(
      v_release.tenant_id, v_release.referenced_worker_ids || v_release.ministry_assignment_id)
      OR EXISTS (
        SELECT 1 FROM private.site_release_withdrawals AS w
          JOIN private.erased_parties AS e ON e.tenant_id = w.tenant_id AND e.party_id = w.party_id
         WHERE w.tenant_id = v_release.tenant_id AND w.release_id = v_release.id)
      OR EXISTS (
        -- A draft can be published under a different id or with edits. Recheck the
        -- words that caused a withdrawal, including on an old release becoming live.
        WITH spans AS MATERIALIZED (
          SELECT pos.release_id, pos.line_key, pos.at_char, pos.width
            FROM private.person_erasures AS e
           CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(e.withdrawn_spans)
             AS pos(release_id uuid, line_key text, at_char integer, width integer)
           WHERE e.tenant_id = v_release.tenant_id AND e.withdrawn_spans <> '[]'::jsonb
        ), names AS MATERIALIZED (
          SELECT DISTINCT pg_catalog.substr(old_entry.line, s.at_char, s.width) AS word
            FROM spans AS s
            JOIN public.site_releases AS r ON r.tenant_id = v_release.tenant_id AND r.id = s.release_id
           CROSS JOIN LATERAL private.extract_screened_entries(r.doc_kind, r.path, r.body) AS old_entry
           WHERE pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(old_entry.line, 'UTF8')), 'hex') = s.line_key
        )
        SELECT 1 FROM names AS n
          JOIN private.extract_screened_entries(v_release.doc_kind, v_release.path, v_release.body) AS fresh
            ON pg_catalog.strpos(fresh.line, n.word) > 0);
  END IF;
  IF v_refused THEN
    RAISE EXCEPTION 'erased_person_is_final' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER refuse_erased_person BEFORE UPDATE ON public.parties
  FOR EACH ROW EXECUTE FUNCTION private.refuse_erased_person();
CREATE TRIGGER refuse_erased_person BEFORE INSERT OR UPDATE OF tenant_id, party_id ON public.account_links
  FOR EACH ROW EXECUTE FUNCTION private.refuse_erased_person();
CREATE TRIGGER refuse_erased_person BEFORE INSERT OR UPDATE ON private.party_restricted
  FOR EACH ROW EXECUTE FUNCTION private.refuse_erased_person();
-- After zzz_wp7_posts_review_on_write, which decides the review state.
CREATE TRIGGER zzzz_refuse_erased_person BEFORE INSERT OR UPDATE ON public.posts
  FOR EACH ROW EXECUTE FUNCTION private.refuse_erased_person();
CREATE TRIGGER refuse_erased_person BEFORE INSERT OR UPDATE ON public.ministry_profile_revisions
  FOR EACH ROW EXECUTE FUNCTION private.refuse_erased_person();
CREATE TRIGGER refuse_erased_person BEFORE INSERT ON public.site_releases
  FOR EACH ROW EXECUTE FUNCTION private.refuse_erased_person();
CREATE TRIGGER refuse_erased_person BEFORE INSERT OR UPDATE OF status, release_id ON public.site_release_heads
  FOR EACH ROW WHEN (NEW.status = 'live') EXECUTE FUNCTION private.refuse_erased_person();

-- The command stamps the Party and then touches these rows, so the values that it
-- empties are the ones that stay empty.
CREATE FUNCTION private.keep_donor_erased()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF private.party_is_erased(OLD.tenant_id, OLD.party_id) THEN
    NEW.name := NULL;
    NEW.email := NULL;
    NEW.phone := NULL;
    NEW.mobile := NULL;
    NEW.work_phone := NULL;
    NEW.preferred_contact := NULL;
    NEW.avatar_url := NULL;
    NEW.location := NULL;
    NEW.address := NULL;
    NEW.work_address := NULL;
    NEW.website := NULL;
    NEW.organization := NULL;
    NEW.title := NULL;
    NEW.birthday := NULL;
    NEW.anniversary := NULL;
    NEW.spouse := NULL;
    NEW.notes := NULL;
    NEW.score := NULL;
    NEW.tags := '{}';
    NEW.giving_preferences := '{}';
    NEW.do_not_contact := true;
    NEW.do_not_email := true;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_donor_erased BEFORE UPDATE ON public.donors
  FOR EACH ROW EXECUTE FUNCTION private.keep_donor_erased();

CREATE FUNCTION private.keep_worker_erased()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF private.party_is_erased(OLD.tenant_id, OLD.party_id) THEN
    NEW.bio := NULL;
    NEW.tagline := NULL;
    NEW.location := NULL;
    NEW.mission_field := NULL;
    NEW.phone := NULL;
    NEW.cover_url := NULL;
    NEW.social_links := NULL;
    NEW.birth_date := NULL;
    NEW.health_signals := '{}';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_worker_erased BEFORE UPDATE ON public.missionaries
  FOR EACH ROW EXECUTE FUNCTION private.keep_worker_erased();

-- What is still owed ---------------------------------------------------------------

CREATE FUNCTION private.owe_login(p_user_id uuid, p_kind text, p_cause text, p_cause_id uuid)
RETURNS uuid
LANGUAGE sql SET search_path = ''
AS $$
  INSERT INTO private.identity_obligations AS o (kind, cause, cause_id, user_id)
  VALUES (p_kind, p_cause, p_cause_id, p_user_id)
  ON CONFLICT (user_id, kind) WHERE kind IN ('soft_delete_login', 'ban_login') DO UPDATE
    SET cause = EXCLUDED.cause, cause_id = EXCLUDED.cause_id, done_at = NULL, next_at = EXCLUDED.next_at
  RETURNING o.id;
$$;

-- The folders are the ones that the storage policies of 20261027100000 and
-- 20261028100000 let a person write to. NULL means every organization's folder.
CREATE FUNCTION private.owe_images(p_user_id uuid, p_tenant_id uuid, p_cause text, p_cause_id uuid)
RETURNS void
LANGUAGE sql SET search_path = ''
AS $$
  INSERT INTO private.identity_obligations AS o (kind, cause, cause_id, tenant_id, user_id, bucket, target)
  SELECT DISTINCT 'remove_images', p_cause, p_cause_id, t.id, p_user_id, s.bucket_id,
         f.part[1] || '/' || f.part[2] || '/' || f.part[3] || '/'
    FROM storage.objects AS s
   CROSS JOIN LATERAL (SELECT pg_catalog.string_to_array(s.name, '/') AS part) AS f
    LEFT JOIN public.tenants AS t ON t.id::text = f.part[2]
   WHERE ((s.bucket_id = 'profiles' AND f.part[1] IN ('avatars', 'covers'))
          OR (s.bucket_id = 'document-uploads' AND f.part[1] = 'editor'))
     AND f.part[3] = p_user_id::text
     AND pg_catalog.pg_input_is_valid(f.part[2], 'uuid')
     AND (p_tenant_id IS NULL OR f.part[2] = p_tenant_id::text)
  ON CONFLICT (bucket, target) WHERE kind = 'remove_images' DO UPDATE
    SET cause = EXCLUDED.cause, cause_id = EXCLUDED.cause_id, done_at = NULL,
        owed_at = EXCLUDED.owed_at, next_at = EXCLUDED.next_at;
$$;

CREATE FUNCTION private.end_login_sessions(p_user_id uuid)
RETURNS void
LANGUAGE sql SET search_path = ''
AS $$
  DELETE FROM auth.sessions AS s WHERE s.user_id = p_user_id;
$$;

DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc AS p
       WHERE p.oid = 'private.lock_recurring_cohort(uuid,uuid,uuid,boolean)'::regprocedure)
     IS DISTINCT FROM 'f04c91f471dc0c6ac63062ecc56412f3' THEN
    RAISE EXCEPTION 'Review the installed cohort lock before adding identity stops.';
  END IF;
END $check$;

CREATE OR REPLACE FUNCTION private.lock_recurring_cohort(p_tenant uuid, p_donor uuid, p_group uuid, p_stop boolean DEFAULT false)
RETURNS public.recurring_cohorts LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  c public.recurring_cohorts;
  v_binding text;
  v_owed_stop boolean := false;
BEGIN
  -- A first invoice can activate a subscription after its login is gone.
  -- Only the owner running a recorded identity stop can act without a donor.
  -- The authenticated donor and staff commands run as tenant_guard.
  IF p_stop AND p_donor IS NULL AND CURRENT_USER = 'postgres' THEN
    SELECT EXISTS (
      SELECT 1 FROM private.identity_obligations AS pending
       WHERE pending.tenant_id = p_tenant AND pending.gift_id = p_group
         AND pending.kind = 'stop_gift' AND pending.done_at IS NULL
    ) INTO v_owed_stop;
  END IF;

  -- A gift awaiting proof admits its linked donor's stop and nothing else.
  SELECT b.status INTO STRICT v_binding
    FROM public.payment_account_bindings b
    JOIN public.recurring_groups g ON g.tenant_id=b.tenant_id AND g.binding_id=b.id
    WHERE g.tenant_id=p_tenant AND g.id=p_group AND (g.donor_id=p_donor OR (v_owed_stop AND g.donor_id IS NULL))
      AND (p_stop OR NOT g.needs_proof)
    FOR SHARE OF b;
  SELECT c1.* INTO STRICT c FROM public.recurring_groups g
    JOIN public.recurring_cohorts c1 ON c1.tenant_id=g.tenant_id AND c1.group_id=g.id
      AND c1.binding_id=g.binding_id AND c1.provider_account_id=g.provider_account_id AND c1.livemode=g.livemode
    WHERE g.tenant_id=p_tenant AND g.id=p_group AND (g.donor_id=p_donor OR (v_owed_stop AND g.donor_id IS NULL))
      AND (p_stop OR NOT g.needs_proof)
    FOR UPDATE OF g,c1;
  -- A disconnected account can still charge the donor. Only a stop can
  -- be recorded, and it must never become a sendable provider request.
  IF v_binding='disconnected' AND c.ctrl_state='managed' THEN
    c.ctrl_state := 'control_lost';
  END IF;
  IF c.livemode OR v_binding NOT IN ('active','restricted','disconnected')
     OR (c.ctrl_state<>'managed' AND NOT (p_stop AND c.ctrl_state='control_lost')) THEN
    RAISE EXCEPTION 'Payment account unavailable' USING ERRCODE='55000';
  END IF;
  RETURN c;
END;
$$;

-- One monthly gift. True once its stop is on record, where the provider lane
-- finishes it. False while it can't be recorded: the first payment isn't through,
-- or the payment account can't be used.
CREATE FUNCTION private.stop_persons_gift(
  p_tenant_id uuid, p_group_id uuid, p_user_id uuid, p_actor_id uuid
) RETURNS boolean
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_group public.recurring_groups;
BEGIN
  SELECT * INTO v_group FROM public.recurring_groups AS g WHERE g.tenant_id = p_tenant_id AND g.id = p_group_id;
  IF v_group.commitment_status IN ('cancelled', 'not_started') THEN RETURN true; END IF;
  IF v_group.commitment_status = 'pending' THEN RETURN false; END IF;

  BEGIN
    -- The lane's own lock order: payment account, gift, then the rest.
    PERFORM private.lock_recurring_cohort(p_tenant_id, v_group.donor_id, p_group_id, true);
    SELECT * INTO v_group FROM public.recurring_groups AS g WHERE g.tenant_id = p_tenant_id AND g.id = p_group_id;
    IF v_group.commitment_status IN ('cancelled', 'not_started') THEN RETURN true; END IF;
    PERFORM private.queue_recurring_change(
      p_tenant_id, p_user_id, v_group.donor_id, p_group_id, v_group.commitment_revision,
      'identity-stop:' || p_group_id::text, 'cancel_subscription', '{}'::jsonb);
  EXCEPTION
    WHEN no_data_found OR too_many_rows OR object_not_in_prerequisite_state THEN
      -- A stop that is on record already stays on record, whatever its provider lane says.
      RETURN v_group.commitment_status = 'stop_pending';
  END;

  IF p_actor_id IS NOT NULL AND v_group.commitment_status <> 'stop_pending' THEN
    UPDATE public.recurring_groups AS g
       SET cancel_kind = 'staff', cancel_user_id = p_actor_id, cancel_reason = 'The organization erased the person.'
     WHERE g.tenant_id = p_tenant_id AND g.id = p_group_id;
  END IF;
  RETURN true;
END $$;

-- With p_user_id, the gifts of a login that closes. Two people can share one giving
-- record; then only a gift that this person set up is theirs to stop. They may have set
-- it up before their donor account got a login of its own.
CREATE FUNCTION private.is_logins_gift(p_tenant_id uuid, p_donor_id uuid, p_group_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT NOT EXISTS (
           SELECT 1 FROM public.donors AS d
             JOIN public.account_links AS other ON other.tenant_id = d.tenant_id AND other.party_id = d.party_id
            WHERE d.tenant_id = p_tenant_id AND d.id = p_donor_id
              AND other.user_id <> ALL (private.person_logins(p_user_id)))
      OR EXISTS (
           SELECT 1 FROM public.recurring_intake_contacts AS c
            WHERE c.tenant_id = p_tenant_id AND c.group_id = p_group_id
              AND c.actor_user_id = ANY (private.person_logins(p_user_id)));
$$;

CREATE FUNCTION private.stop_persons_gifts(
  p_tenant_id uuid, p_donor_ids uuid[], p_user_id uuid, p_actor_id uuid, p_cause text, p_cause_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_group uuid;
  v_pledge record;
  v_stopping integer := 0;
  v_owed integer := 0;
BEGIN
  FOR v_group IN
    SELECT g.id FROM public.recurring_groups AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.commitment_status IN ('pending', 'active', 'past_due', 'stop_pending')
       AND ((g.donor_id = ANY (p_donor_ids)
             AND (p_user_id IS NULL OR private.is_logins_gift(p_tenant_id, g.donor_id, g.id, p_user_id)))
            OR (p_user_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM public.recurring_intake_contacts AS c
               WHERE c.tenant_id = g.tenant_id AND c.group_id = g.id AND c.actor_user_id = p_user_id)))
     ORDER BY g.id
  LOOP
    IF private.stop_persons_gift(p_tenant_id, v_group, p_user_id, p_actor_id) THEN
      v_stopping := v_stopping + 1;
    ELSE
      v_owed := v_owed + 1;
      INSERT INTO private.identity_obligations (kind, cause, cause_id, tenant_id, user_id, gift_id)
      VALUES ('stop_gift', p_cause, p_cause_id, p_tenant_id, COALESCE(p_actor_id, p_user_id), v_group)
      ON CONFLICT (gift_id, kind) WHERE gift_id IS NOT NULL DO UPDATE
        SET done_at = NULL, next_at = EXCLUDED.next_at;
    END IF;
  END LOOP;

  -- A gift of the old kind is charged from its own row. One that the provider charges
  -- by a subscription also needs that subscription ended there.
  FOR v_pledge IN
    UPDATE public.donor_pledges AS d
       SET status = 'cancelled', next_charge_at = NULL, next_payment_date = NULL, updated_at = pg_catalog.now()
     WHERE d.tenant_id = p_tenant_id AND d.donor_id = ANY (p_donor_ids)
       AND d.status IN ('active', 'past_due', 'paused')
       AND (p_user_id IS NULL OR private.is_logins_gift(p_tenant_id, d.donor_id, NULL, p_user_id))
    RETURNING d.id, NULLIF(pg_catalog.btrim(d.stripe_subscription_id), '') AS subscription
  LOOP
    IF v_pledge.subscription IS NULL THEN
      v_stopping := v_stopping + 1;
    ELSE
      v_owed := v_owed + 1;
      INSERT INTO private.identity_obligations (kind, cause, cause_id, tenant_id, gift_id, target)
      VALUES ('stop_old_gift', p_cause, p_cause_id, p_tenant_id, v_pledge.id, v_pledge.subscription)
      ON CONFLICT (gift_id, kind) WHERE gift_id IS NOT NULL DO UPDATE
        SET done_at = NULL, next_at = EXCLUDED.next_at;
    END IF;
  END LOOP;
  RETURN pg_catalog.jsonb_build_object('gifts_stopping', v_stopping, 'gifts_to_stop', v_owed);
END $$;

-- The server's follow-up -----------------------------------------------------------

CREATE FUNCTION public.claim_identity_obligations(p_kinds text[], p_limit integer, p_id uuid DEFAULT NULL)
RETURNS TABLE (
  obligation_id uuid, kind text, tenant_id uuid, user_id uuid, bucket text, target text,
  created_before timestamptz, lease uuid, attempt integer
)
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  WITH due AS (
    SELECT o.id FROM private.identity_obligations AS o
     WHERE o.done_at IS NULL AND o.kind <> 'stop_gift'
       AND (p_kinds IS NULL OR o.kind = ANY (p_kinds))
       AND (p_id IS NULL OR o.id = p_id)
       AND (o.next_at <= pg_catalog.clock_timestamp() OR p_id IS NOT NULL)
       AND (o.lease_until IS NULL OR o.lease_until <= pg_catalog.clock_timestamp())
     ORDER BY o.next_at, o.id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 1), 1), 100)
       FOR UPDATE SKIP LOCKED
  )
  UPDATE private.identity_obligations AS o
     SET lease = pg_catalog.gen_random_uuid(),
         lease_until = pg_catalog.clock_timestamp() + interval '5 minutes',
         attempts = o.attempts + 1
    FROM due WHERE o.id = due.id
  RETURNING o.id, o.kind, o.tenant_id, o.user_id, o.bucket, o.target, o.owed_at, o.lease, o.attempts;
$$;

-- 'done', 'open' (it runs again later) or 'lease_lost'. A login counts as ended, and
-- images as removed, only when the database can see it, whatever the server reports.
CREATE FUNCTION public.finish_identity_obligation(p_id uuid, p_lease uuid, p_error text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  o private.identity_obligations;
  v_login jsonb;
  v_done boolean;
BEGIN
  SELECT * INTO o FROM private.identity_obligations AS x
   WHERE x.id = p_id AND x.lease = p_lease AND x.done_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'lease_lost'; END IF;

  CASE o.kind
    WHEN 'soft_delete_login', 'ban_login' THEN
      SELECT pg_catalog.to_jsonb(u) INTO v_login FROM auth.users AS u WHERE u.id = o.user_id;
      v_done := CASE o.kind
        WHEN 'soft_delete_login' THEN v_login ->> 'deleted_at' IS NOT NULL
        ELSE v_login ->> 'deleted_at' IS NOT NULL
             OR (v_login ->> 'banned_until')::timestamptz > pg_catalog.now() + interval '10 years'
      END IS TRUE;
      IF v_done THEN PERFORM private.end_login_sessions(o.user_id); END IF;
    WHEN 'remove_images' THEN
      v_done := NOT EXISTS (
        SELECT 1 FROM storage.objects AS s
         WHERE s.bucket_id = o.bucket AND pg_catalog.starts_with(s.name, o.target)
           AND COALESCE(s.created_at, '-infinity') <= o.owed_at);
    WHEN 'stop_old_gift' THEN
      v_done := p_error IS NULL;
  END CASE;

  UPDATE private.identity_obligations AS x
     SET lease = NULL, lease_until = NULL,
         done_at = CASE WHEN v_done THEN pg_catalog.clock_timestamp() END,
         last_error = CASE WHEN v_done THEN NULL
                           WHEN p_error ~ '^[a-z0-9_]{1,64}$' THEN p_error
                           WHEN p_error IS NULL THEN 'not_done_yet'
                           ELSE 'unnamed_error' END,
         next_at = CASE WHEN v_done THEN x.next_at
                        ELSE pg_catalog.clock_timestamp()
                             + LEAST(interval '1 minute' * (2 ^ LEAST(x.attempts, 12)), interval '1 day') END
   WHERE x.id = o.id;
  RETURN CASE WHEN v_done THEN 'done' ELSE 'open' END;
END $$;

CREATE FUNCTION public.retry_identity_stops(p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  o record;
  v_done boolean;
  v_stopped integer := 0;
  v_open integer := 0;
BEGIN
  -- A checkout that was under way during the erasure can leave a gift behind it.
  INSERT INTO private.identity_obligations (kind, cause, cause_id, tenant_id, user_id, gift_id)
  SELECT 'stop_gift', 'erasure', e.erasure_id, g.tenant_id, x.actor_id, g.id
    FROM private.erased_parties AS e
    JOIN private.person_erasures AS x ON x.id = e.erasure_id
    JOIN public.donors AS d ON d.tenant_id = e.tenant_id AND d.party_id = e.party_id
    JOIN public.recurring_groups AS g ON g.tenant_id = d.tenant_id AND g.donor_id = d.id
   WHERE g.commitment_status IN ('pending', 'active', 'past_due')
  ON CONFLICT (gift_id, kind) WHERE gift_id IS NOT NULL DO UPDATE
    SET done_at = NULL WHERE identity_obligations.done_at IS NOT NULL;

  -- A checkout can also commit after the closing login's scan. An intake
  -- actor identifies the login before there is a donor. Never infer it from email.
  INSERT INTO private.identity_obligations (kind, cause, cause_id, tenant_id, user_id, gift_id)
  SELECT 'stop_gift', 'closure', p.user_id, g.tenant_id, p.user_id, g.id
    FROM public.profiles AS p
    JOIN public.recurring_intake_contacts AS c ON c.actor_user_id = p.user_id
    JOIN public.recurring_groups AS g ON g.tenant_id = c.tenant_id AND g.id = c.group_id
   WHERE p.closed_at IS NOT NULL AND g.commitment_status IN ('pending', 'active', 'past_due')
  ON CONFLICT (gift_id, kind) WHERE gift_id IS NOT NULL DO UPDATE
    SET done_at = NULL WHERE identity_obligations.done_at IS NOT NULL;

  FOR o IN
    SELECT x.id, x.tenant_id, x.gift_id, x.user_id, x.cause FROM private.identity_obligations AS x
     WHERE x.kind = 'stop_gift' AND x.done_at IS NULL AND x.next_at <= pg_catalog.clock_timestamp()
     ORDER BY x.next_at, x.id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 1), 1), 100)
       FOR UPDATE SKIP LOCKED
  LOOP
    v_done := private.stop_persons_gift(
      o.tenant_id, o.gift_id,
      CASE WHEN o.cause = 'closure' THEN o.user_id END,
      CASE WHEN o.cause = 'erasure' THEN o.user_id END);
    UPDATE private.identity_obligations AS x
       SET attempts = x.attempts + 1,
           done_at = CASE WHEN v_done THEN pg_catalog.clock_timestamp() END,
           last_error = CASE WHEN NOT v_done THEN 'gift_cannot_stop_yet' END,
           next_at = CASE WHEN v_done THEN x.next_at
                          ELSE pg_catalog.clock_timestamp()
                               + LEAST(interval '5 minutes' * (2 ^ LEAST(x.attempts, 8)), interval '6 hours') END
     WHERE x.id = o.id;
    v_stopped := v_stopped + v_done::integer;
    v_open := v_open + (NOT v_done)::integer;
  END LOOP;
  RETURN pg_catalog.jsonb_build_object('stopped', v_stopped, 'open', v_open);
END $$;

CREATE FUNCTION public.identity_obligation_health()
RETURNS TABLE (kind text, open_count bigint, oldest_owed_at timestamptz, most_attempts integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT o.kind, pg_catalog.count(*), pg_catalog.min(o.owed_at), pg_catalog.max(o.attempts)
    FROM private.identity_obligations AS o
   WHERE o.done_at IS NULL
   GROUP BY o.kind;
$$;

DO $$
DECLARE
  v_signature text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'private.keep_closed_profile()', 'private.refuse_closed_login()',
    'private.party_is_erased(uuid,uuid)', 'private.any_worker_is_erased(uuid,uuid[])',
    'private.refuse_erased_person()', 'private.keep_donor_erased()', 'private.keep_worker_erased()',
    'private.owe_login(uuid,text,text,uuid)', 'private.owe_images(uuid,uuid,text,uuid)',
    'private.end_login_sessions(uuid)', 'private.stop_persons_gift(uuid,uuid,uuid,uuid)',
    'private.is_logins_gift(uuid,uuid,uuid,uuid)',
    'private.stop_persons_gifts(uuid,uuid[],uuid,uuid,text,uuid)',
    'public.claim_identity_obligations(text[],integer,uuid)', 'public.finish_identity_obligation(uuid,uuid,text)',
    'public.retry_identity_stops(integer)', 'public.identity_obligation_health()'] LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO postgres', v_signature);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, tenant_guard', v_signature);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION
  public.claim_identity_obligations(text[], integer, uuid), public.finish_identity_obligation(uuid, uuid, text),
  public.retry_identity_stops(integer), public.identity_obligation_health() TO service_role;

COMMIT;
