-- LOCK-REVIEWED: issue=AL-2671 The two DO blocks replace functions whose text reads public.donors, public.parties, public.account_links and authz.memberships when they are called. The blocks themselves read and lock no table.
-- AL-2671. Move existing donor logins one organization at a time.
-- Reapplying clears references to shared logins deleted while the move constraints were absent.
-- Recovery. A second run fails at CREATE FUNCTION private.donor_move_site.
-- Follow the missing ledger procedure in docs/ops/release-job.md.
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.donor_move_plan(uuid,boolean,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366801.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.donor_move_site(p_tenant_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM private.core_surface_hosts
                      WHERE surface = 'donor_account' AND account_zone IS NOT NULL) THEN 'zone_unset'
    WHEN NOT EXISTS (SELECT 1 FROM private.donor_account_names n JOIN public.tenants t ON t.id=n.tenant_id
                      WHERE n.tenant_id=p_tenant_id AND n.is_current AND t.status IN ('active','suspended'))
      THEN 'no_address'
  END
$$;

ALTER TABLE private.donor_logins
  ADD COLUMN IF NOT EXISTS move_source uuid,
  ADD COLUMN IF NOT EXISTS move_target uuid,
  ADD COLUMN IF NOT EXISTS move_kind text,
  ADD COLUMN IF NOT EXISTS moved_from uuid,
  ADD COLUMN IF NOT EXISTS known_logins uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS mailbox_passed_on boolean NOT NULL DEFAULT false,
  ADD COLUMN move_applied boolean NOT NULL DEFAULT false,
  ADD COLUMN move_actor text,
  ADD COLUMN move_reason text,
  ADD COLUMN IF NOT EXISTS returning_to_mailbox boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT donor_moved_from_fk FOREIGN KEY (moved_from) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;

UPDATE private.donor_logins d SET move_source=NULL
 WHERE d.move_source IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id=d.move_source);

ALTER TABLE private.donor_logins
  ADD CONSTRAINT donor_move_target CHECK (move_target IS NULL OR user_id IS NULL OR move_target = user_id),
  ADD CONSTRAINT donor_move_kind CHECK (move_kind IN ('single', 'several', 'other_role')),
  ADD CONSTRAINT donor_moved_from_source CHECK (moved_from = move_source),
  ADD CONSTRAINT donor_moved_from_applied CHECK (moved_from IS NULL OR move_applied),
  ADD CONSTRAINT donor_move_source_fk FOREIGN KEY (move_source) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;

CREATE FUNCTION private.donor_move_plan(p_tenant_id uuid, p_back boolean, p_source uuid DEFAULT NULL)
RETURNS TABLE(source_id uuid, kind text, held text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH accounts AS MATERIALIZED (
    SELECT m.user_id, a.party_id, n.id AS donor_id, d.user_id AS bound, d.move_applied, d.moved_from, d.move_kind,
           public.normalize_email(COALESCE(d.mailbox,u.email)) AS box,
           u.email_confirmed_at IS NOT NULL AS confirmed,
           EXISTS (SELECT 1 FROM public.membership_invitations i
                    WHERE i.tenant_id=p_tenant_id AND i.party_id=a.party_id
                      AND i.role='missionary' AND i.accepted_at IS NULL AND i.revoked_at IS NULL
                      AND i.expires_at>now()) AS invited
      FROM authz.memberships m
      JOIN auth.users u ON u.id=m.user_id AND (to_jsonb(u)->>'deleted_at') IS NULL
      LEFT JOIN public.account_links a ON a.tenant_id=m.tenant_id AND a.user_id=m.user_id
      LEFT JOIN public.donors n ON (n.tenant_id,n.party_id)=(a.tenant_id,a.party_id)
      LEFT JOIN private.donor_logins d ON d.user_id=m.user_id AND d.tenant_id=m.tenant_id
     WHERE m.tenant_id=p_tenant_id AND m.role='donor' AND m.is_active AND m.revoked_at IS NULL
       AND (p_source IS NULL OR m.user_id=p_source)
  ), invitations AS MATERIALIZED (
    SELECT i.email_normalized FROM public.membership_invitations i
     WHERE i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now()
       AND (p_source IS NULL OR i.email_normalized IN (SELECT box FROM accounts))
  ), gifts AS MATERIALIZED (
    SELECT g.donor_id,c.actor_user_id
      FROM public.donations g
      LEFT JOIN public.donation_intake_contacts c ON c.tenant_id=g.tenant_id AND c.donation_id=g.id
     WHERE g.tenant_id=p_tenant_id
       AND (g.status IN ('pending','processing') OR (g.status='failed' AND g.intake_format='line_based')
         OR (g.donor_id IS NULL AND g.status IN ('completed','refunded')))
       AND (p_source IS NULL OR g.donor_id IN (SELECT donor_id FROM accounts) OR c.actor_user_id=p_source)
    UNION ALL
    SELECT g.donor_id,c.actor_user_id
      FROM public.recurring_groups g
      LEFT JOIN public.recurring_intake_contacts c ON c.tenant_id=g.tenant_id AND c.group_id=g.id
     WHERE g.tenant_id=p_tenant_id AND (g.commitment_status='pending' OR g.needs_proof)
       AND (p_source IS NULL OR g.donor_id IN (SELECT donor_id FROM accounts) OR c.actor_user_id=p_source)
  ), outstanding AS MATERIALIZED (
    SELECT d.* FROM private.donor_logins d
     WHERE d.tenant_id=p_tenant_id AND d.moved_from IS NULL AND d.move_source IS NOT NULL
       AND (p_source IS NULL OR d.move_source=p_source)
       AND ((p_back AND d.user_id IS NULL)
         OR private.login_confirmed_email(d.move_source) IS DISTINCT FROM d.mailbox
         OR (d.user_id IS NULL AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.user_id=d.move_source)))
  ), links AS MATERIALIZED (
    SELECT l.recipient_user_id,l.recipient_email_normalized FROM public.protected_action_links l
     WHERE l.tenant_id=p_tenant_id AND l.surface='donor_account' AND l.status<>'replaced'
       AND greatest(l.expires_at,l.landing_expires_at)>now()
       AND (l.status<>'redeemed' OR l.kind='sign_in' AND l.landing_expires_at>now())
       AND (p_source IS NULL OR l.recipient_user_id=p_source OR l.recipient_email_normalized IN (SELECT box FROM accounts))
  )
  SELECT x.user_id,
    CASE WHEN p_back THEN x.move_kind
         WHEN x.user_id IN (SELECT m.user_id FROM authz.memberships m WHERE m.role<>'donor'
                            AND (p_source IS NULL OR m.user_id=p_source)) THEN 'other_role'
         WHEN x.user_id IN (SELECT m.user_id FROM authz.memberships m WHERE m.tenant_id<>p_tenant_id
                            AND (p_source IS NULL OR m.user_id=p_source))
           OR x.user_id IN (SELECT a.user_id FROM public.account_links a WHERE a.tenant_id<>p_tenant_id
                            AND (p_source IS NULL OR a.user_id=p_source))
           OR x.user_id IN (SELECT d.move_source FROM private.donor_logins d WHERE d.tenant_id<>p_tenant_id
                            AND (p_source IS NULL OR d.move_source=p_source)) THEN 'several'
         ELSE 'single' END,
    COALESCE((SELECT private.donor_move_site(p_tenant_id)), CASE
      WHEN p_back AND x.moved_from IS NULL THEN 'previous_login_deleted'
      WHEN private.is_platform_operator(x.user_id) OR private.is_platform_operator(x.moved_from) THEN 'operator'
      WHEN x.party_id IN (SELECT w.party_id FROM public.missionaries w WHERE w.tenant_id=p_tenant_id) THEN 'worker_party'
      WHEN x.invited OR (NOT p_back AND x.box IN (SELECT email_normalized FROM invitations)) THEN 'invited'
      WHEN x.box IS NULL OR x.box !~ '^[^@[:space:]]+@[^@[:space:]]+$' OR NOT x.confirmed THEN 'no_mailbox'
      WHEN x.user_id IN (SELECT move_source FROM outstanding) THEN 'unfinished_move'
      WHEN NOT p_back AND EXISTS (SELECT 1 FROM private.donor_logins d
        WHERE d.tenant_id=p_tenant_id AND d.mailbox=x.box
          AND (d.move_source IS NOT NULL OR d.user_id IS NOT NULL)
          AND (d.move_source IS DISTINCT FROM x.user_id OR d.moved_from IS NOT NULL
               OR private.login_has_donor_account(p_tenant_id,d.user_id)
               OR EXISTS (SELECT 1 FROM public.account_links a WHERE a.tenant_id=p_tenant_id AND a.user_id=d.user_id)))
        THEN 'another_login'
      WHEN p_back AND x.moved_from<>x.user_id AND
        (private.login_confirmed_email(x.moved_from) IS DISTINCT FROM x.box OR
         EXISTS (SELECT 1 FROM public.account_links a WHERE a.tenant_id=p_tenant_id AND a.user_id=x.moved_from)
         OR EXISTS (SELECT 1 FROM authz.memberships m WHERE m.tenant_id=p_tenant_id AND m.user_id=x.moved_from AND m.role='donor' AND m.is_active))
        THEN 'another_login'
      WHEN p_back AND x.moved_from=x.user_id AND private.login_by_email(x.box) IS NOT NULL THEN 'another_login'
      WHEN p_back AND EXISTS (SELECT 1 FROM private.donor_logins d WHERE d.user_id=x.user_id
        AND pg_catalog.array_remove(d.known_logins,x.moved_from)<>'{}') THEN 'another_login'
      WHEN EXISTS (SELECT 1 FROM auth.users u WHERE u.id IN (x.user_id,x.moved_from) AND COALESCE(u.email_change,'')<>'')
        OR EXISTS (SELECT 1 FROM private.login_address_changes r WHERE r.user_id IN (x.user_id,x.moved_from)
                    AND r.status IN ('pending','recorded')) THEN 'open_address_change'
      WHEN x.donor_id IN (SELECT donor_id FROM gifts) OR x.user_id IN (SELECT actor_user_id FROM gifts)
        OR x.user_id IN (SELECT s.req_user_id FROM public.recurring_pm_setups s WHERE s.tenant_id=p_tenant_id
                    AND s.status IN ('created','confirmed'))
        OR x.user_id IN (SELECT r.actor_user_id FROM public.signed_in_repeat_checks r WHERE r.tenant_id=p_tenant_id
                    AND r.expires_at>now()) THEN 'open_gift'
      WHEN x.user_id IN (SELECT recipient_user_id FROM links) OR x.box IN (SELECT recipient_email_normalized FROM links)
        OR EXISTS (SELECT 1 FROM public.account_claim_requests r WHERE r.tenant_id=p_tenant_id
                    AND (r.requested_by=x.user_id OR r.donor_id=x.donor_id) AND r.status='pending'
                    AND COALESCE(r.token_expires_at,'infinity')>now())
        OR x.user_id IN (SELECT r.user_id FROM private.recurring_proofs r WHERE r.tenant_id=p_tenant_id
                    AND r.ended_at IS NULL AND r.expires_at>now()) THEN 'unfinished_link'
      WHEN x.user_id IN (SELECT v.user_id FROM public.donor_avatar_uploads v JOIN public.media_assets a
                     ON a.tenant_id=v.tenant_id AND a.id=v.asset_id
                    WHERE v.tenant_id=p_tenant_id AND a.status='uploading') THEN 'open_upload'
    END)
    FROM accounts x
   WHERE CASE WHEN p_back THEN x.move_applied ELSE x.bound IS NULL OR x.invited END
  UNION ALL
  SELECT d.user_id,d.move_kind,'previous_login_deleted'
    FROM private.donor_logins d
    JOIN authz.memberships m ON m.tenant_id=d.tenant_id AND m.user_id=d.user_id
   WHERE p_back AND d.tenant_id=p_tenant_id AND (p_source IS NULL OR d.user_id=p_source)
     AND d.move_source IS NULL AND d.user_id=d.move_target AND NOT d.move_applied
     AND m.role='donor' AND NOT m.is_active
  UNION ALL
  SELECT d.move_source,d.move_kind,'unfinished_move' FROM outstanding d
   WHERE p_back OR NOT EXISTS (SELECT 1 FROM accounts x WHERE x.user_id=d.move_source)
$$;

CREATE FUNCTION private.finish_donor_reservations(p_tenant_id uuid, p_back boolean)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  UPDATE private.donor_logins SET returning_to_mailbox=false,move_actor=NULL,move_reason=NULL
   WHERE tenant_id=p_tenant_id AND returning_to_mailbox;
  DELETE FROM private.donor_logins d WHERE d.tenant_id=p_tenant_id AND d.user_id IS NULL
    AND (p_back OR (d.move_source IS NULL AND d.move_kind IS NOT NULL) OR (d.move_source IS NOT NULL AND
         (private.login_confirmed_email(d.move_source) IS DISTINCT FROM d.mailbox OR NOT EXISTS (
           SELECT 1 FROM authz.memberships m WHERE m.tenant_id=p_tenant_id AND m.user_id=d.move_source
             AND m.role='donor' AND m.is_active))));
  UPDATE private.donor_logins d SET move_source=NULL,move_target=NULL,move_kind=NULL
   WHERE d.tenant_id=p_tenant_id AND d.move_source IS NOT NULL AND d.moved_from IS NULL AND d.user_id IS NOT NULL
     AND private.login_confirmed_email(d.move_source) IS DISTINCT FROM d.mailbox
     AND NOT private.login_has_donor_account(p_tenant_id,d.user_id)
     AND NOT EXISTS (SELECT 1 FROM public.account_links a WHERE a.tenant_id=p_tenant_id AND a.user_id=d.user_id);
END $$;

REVOKE ALL ON FUNCTION private.finish_donor_reservations(uuid,boolean), private.donor_move_site(uuid), private.donor_move_plan(uuid,boolean,uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.lock_donor_move(p_tenant_id uuid, p_user_id uuid, p_back boolean)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_kind text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF p_user_id IS NULL OR p_back IS NULL OR current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'invalid_move';
  END IF;
  IF pg_catalog.pg_trigger_depth()>0 THEN
    IF NOT pg_catalog.pg_try_advisory_xact_lock_shared(pg_catalog.hashtextextended('tenant_status:' || p_tenant_id::text,0))
       OR NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('donor_party_writer'),
              pg_catalog.hashtext(p_tenant_id::text || ':' || p_user_id::text))
       OR NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('asym-address-change-issue:' || p_user_id::text,0)) THEN
      RAISE EXCEPTION 'move_busy' USING ERRCODE='55P03';
    END IF;
    PERFORM 1 FROM public.tenants WHERE id=p_tenant_id FOR SHARE NOWAIT;
    PERFORM 1 FROM private.core_surface_hosts WHERE surface='donor_account' FOR SHARE NOWAIT;
    PERFORM 1 FROM private.donor_account_names WHERE tenant_id=p_tenant_id AND is_current FOR SHARE NOWAIT;
    PERFORM 1 FROM authz.memberships WHERE user_id=p_user_id ORDER BY id FOR UPDATE NOWAIT;
    PERFORM 1 FROM auth.users WHERE id=p_user_id FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.account_links WHERE tenant_id=p_tenant_id AND user_id=p_user_id FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.protected_action_links WHERE tenant_id=p_tenant_id
       AND recipient_email_normalized=private.login_confirmed_email(p_user_id) AND surface='donor_account' FOR UPDATE NOWAIT;
  ELSE
    PERFORM private.share_lock_tenant(p_tenant_id);
    PERFORM 1 FROM private.core_surface_hosts WHERE surface='donor_account' FOR SHARE;
    PERFORM 1 FROM private.donor_account_names WHERE tenant_id=p_tenant_id AND is_current FOR SHARE;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('donor_party_writer'),
            pg_catalog.hashtext(p_tenant_id::text || ':' || p_user_id::text));
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('asym-address-change-issue:' || p_user_id::text,0));
    PERFORM 1 FROM authz.memberships WHERE user_id=p_user_id ORDER BY id FOR UPDATE;
    PERFORM 1 FROM auth.users WHERE id=p_user_id FOR UPDATE;
    PERFORM 1 FROM public.account_links WHERE tenant_id=p_tenant_id AND user_id=p_user_id FOR UPDATE;
    PERFORM 1 FROM public.protected_action_links WHERE tenant_id=p_tenant_id
       AND recipient_email_normalized=private.login_confirmed_email(p_user_id) AND surface='donor_account' FOR UPDATE;
  END IF;
  SELECT kind INTO STRICT v_kind FROM private.donor_move_plan(p_tenant_id,p_back,p_user_id)
   WHERE source_id=p_user_id AND held IS NULL;
  RETURN v_kind;
END $$;

CREATE FUNCTION private.prepare_donor_move(p_tenant_id uuid, p_user_id uuid, p_back boolean,
                                           p_actor text, p_reason text)
RETURNS TABLE(target_id uuid, address text, action text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_kind text := private.lock_donor_move(p_tenant_id,p_user_id,p_back);
  v_box text := private.login_confirmed_email(p_user_id);
  v private.donor_logins;
BEGIN
  IF p_back THEN
    UPDATE private.donor_logins SET returning_to_mailbox=(moved_from=p_user_id),
           move_actor=CASE WHEN moved_from=p_user_id THEN p_actor END,
           move_reason=CASE WHEN moved_from=p_user_id THEN p_reason END
     WHERE tenant_id=p_tenant_id AND user_id=p_user_id AND moved_from IS NOT NULL RETURNING * INTO STRICT v;
    RETURN QUERY SELECT v.moved_from,v.mailbox,CASE WHEN v.returning_to_mailbox THEN 'change' ELSE 'transfer' END;
    RETURN;
  END IF;
  INSERT INTO private.donor_logins AS current_login
    (tenant_id,mailbox,login_address,move_source,move_target,move_kind,move_actor,move_reason)
    VALUES (p_tenant_id,v_box,replace(gen_random_uuid()::text,'-','') || '@donor-login.invalid',p_user_id,
            CASE WHEN v_kind='single' THEN p_user_id ELSE gen_random_uuid() END,v_kind,
            CASE WHEN v_kind='single' THEN p_actor END, CASE WHEN v_kind='single' THEN p_reason END)
    ON CONFLICT (tenant_id,mailbox) DO UPDATE SET
      move_source=p_user_id, move_kind=v_kind,
      move_actor=CASE WHEN current_login.user_id IS NULL THEN excluded.move_actor END,
      move_reason=CASE WHEN current_login.user_id IS NULL THEN excluded.move_reason END,
      login_address=CASE WHEN current_login.move_source IS NULL THEN excluded.login_address ELSE current_login.login_address END,
      move_target=CASE WHEN current_login.user_id IS NOT NULL THEN current_login.user_id
                       WHEN current_login.move_target<>p_user_id AND v_kind<>'single' THEN current_login.move_target
                       ELSE excluded.move_target END
     WHERE current_login.moved_from IS NULL AND (current_login.move_source=p_user_id OR
           (current_login.move_source IS NULL AND current_login.user_id IS NULL))
    RETURNING * INTO STRICT v;
  RETURN QUERY SELECT v.move_target,v.login_address,CASE WHEN v.move_target=p_user_id THEN 'change'
                  WHEN v.user_id IS NULL THEN 'create' ELSE 'transfer' END;
END $$;

CREATE FUNCTION private.record_donor_move(p_tenant_id uuid, p_from uuid, p_to uuid, p_kind text,
                                          p_back boolean, p_actor text, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF NULLIF(btrim(p_actor),'') IS NULL OR NULLIF(btrim(p_reason),'') IS NULL
     OR length(p_actor)>500 OR length(p_reason)>500
     OR p_actor ~ '[[:cntrl:]]' OR p_reason ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'invalid_attribution' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
    VALUES (p_tenant_id,NULL,CASE WHEN p_back THEN 'donor_account_moved_back' ELSE 'donor_account_moved' END,
            'donor',(SELECT n.id::text FROM public.account_links a
                     JOIN public.donors n ON (n.tenant_id,n.party_id)=(a.tenant_id,a.party_id)
                     WHERE a.tenant_id=p_tenant_id AND a.user_id=p_to),
            jsonb_build_object('actor',p_actor,'reason',p_reason,'case',p_kind,
                               'from_login_id',p_from,'to_login_id',p_to));
END $$;

CREATE FUNCTION private.change_moving_login() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v private.donor_logins;
  v_back boolean;
BEGIN
  SELECT * INTO v FROM private.donor_logins
   WHERE move_target=OLD.id AND move_source=OLD.id
     AND (login_address=NEW.email OR (returning_to_mailbox AND mailbox=NEW.email))
   FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RETURN NEW; END IF;
  v_back := v.returning_to_mailbox;
  IF private.lock_donor_move(v.tenant_id,OLD.id,v_back)<>'single'
     OR v.mailbox IS DISTINCT FROM private.login_confirmed_email(OLD.id)
     OR COALESCE(NEW.email_change,'')<>'' THEN
    RAISE EXCEPTION 'move_changed';
  END IF;
  PERFORM private.record_donor_move(v.tenant_id,OLD.id,OLD.id,v.move_kind,v_back,v.move_actor,v.move_reason);
  IF v_back THEN
    DELETE FROM private.donor_logins WHERE user_id=OLD.id AND moved_from=OLD.id;
  ELSE
    UPDATE private.donor_logins SET moved_from=OLD.id,move_applied=true,move_actor=NULL,move_reason=NULL
     WHERE move_target=OLD.id AND move_source=OLD.id;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER change_moving_login BEFORE UPDATE OF email ON auth.users
  FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email) EXECUTE FUNCTION private.change_moving_login();

CREATE OR REPLACE FUNCTION private.withdraw_site_releases_on_account_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
  v_row record;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.tenant_id = OLD.tenant_id
     AND NEW.party_id IS NOT DISTINCT FROM OLD.party_id
     AND (NEW.user_id IS NOT DISTINCT FROM OLD.user_id OR EXISTS (
       SELECT 1 FROM private.donor_logins d
        WHERE d.tenant_id=NEW.tenant_id
          AND (d.move_target,d.move_source) IN ((NEW.user_id,OLD.user_id),(OLD.user_id,NEW.user_id))
          AND d.user_id=d.move_target
          AND d.mailbox=private.login_confirmed_email(d.move_source)
     )) THEN
    RETURN NULL;
  END IF;
  FOR v_row IN
    SELECT linked.tenant_id, pg_catalog.array_agg(linked.party_id ORDER BY linked.party_id) AS party_ids
      FROM (
        SELECT NEW.tenant_id, NEW.party_id
        UNION
        SELECT a.tenant_id, a.party_id
          FROM public.account_links a
          JOIN public.missionaries w ON (w.tenant_id, w.party_id) = (a.tenant_id, a.party_id)
         WHERE a.user_id = ANY (private.person_logins(NEW.user_id))
      ) linked(tenant_id, party_id)
     GROUP BY linked.tenant_id
     ORDER BY linked.tenant_id
  LOOP
    PERFORM private.withdraw_site_releases_for_parties(v_row.tenant_id, v_row.party_ids, FALSE);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE FUNCTION private.transfer_donor_rights(p_tenant_id uuid, p_from uuid, p_to uuid, p_back boolean,
                                             p_actor text, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_kind text := private.lock_donor_move(p_tenant_id,p_from,p_back);
  v private.donor_logins;
  v_prayers uuid[];
  v_likes uuid[];
  v_fires uuid[];
BEGIN
  SELECT * INTO STRICT v FROM private.donor_logins
   WHERE tenant_id=p_tenant_id AND user_id=move_target
     AND move_source=CASE WHEN p_back THEN p_to ELSE p_from END
     AND move_target=CASE WHEN p_back THEN p_from ELSE p_to END
     AND moved_from IS NOT DISTINCT FROM CASE WHEN p_back THEN p_to END
   FOR UPDATE;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('donor_party_writer'),
          pg_catalog.hashtext(p_tenant_id::text || ':' || p_to::text));
  PERFORM 1 FROM auth.users WHERE id=p_to FOR UPDATE;
  IF p_to=p_from OR private.login_confirmed_email(v.move_source) IS DISTINCT FROM v.mailbox
     OR EXISTS (SELECT 1 FROM authz.memberships WHERE tenant_id=p_tenant_id
                 AND user_id=p_to AND role='donor' AND is_active) THEN
    RAISE EXCEPTION 'move_changed';
  END IF;
  UPDATE public.account_links SET user_id=p_to WHERE tenant_id=p_tenant_id AND user_id=p_from;
  UPDATE authz.memberships SET is_active=false,updated_at=now()
   WHERE tenant_id=p_tenant_id AND user_id=p_from AND role='donor' AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'move_changed'; END IF;
  INSERT INTO authz.memberships(tenant_id,user_id,role)
    VALUES (p_tenant_id,p_to,'donor')
    ON CONFLICT (user_id,tenant_id,role,staff_role) DO UPDATE SET is_active=true, updated_at=now();
  IF NOT p_back THEN
    UPDATE public.profiles dest SET first_name=src.first_name,last_name=src.last_name,
           full_name=src.full_name,display_name=src.display_name,phone=src.phone,avatar_url=src.avatar_url
      FROM public.profiles src WHERE src.id=p_from AND dest.id=p_to
       AND COALESCE(dest.first_name,dest.last_name,dest.display_name,dest.phone,dest.avatar_url) IS NULL
       AND NULLIF(dest.full_name,'') IS NULL;
  END IF;
  UPDATE public.donor_avatar_uploads SET user_id=p_to WHERE tenant_id=p_tenant_id AND user_id=p_from;
  UPDATE public.donor_avatar_clears SET user_id=p_to WHERE tenant_id=p_tenant_id AND user_id=p_from;
  UPDATE public.post_comments SET user_id=p_to WHERE tenant_id=p_tenant_id AND user_id=p_from;
  WITH prayers AS (
    DELETE FROM public.post_prayers a USING public.post_prayers b
     WHERE a.tenant_id=p_tenant_id AND a.user_id=p_from AND b.tenant_id=a.tenant_id
       AND b.user_id=p_to AND b.post_id=a.post_id
    RETURNING a.post_id
  ), likes AS (
    DELETE FROM public.post_likes a USING public.post_likes b
     WHERE a.tenant_id=p_tenant_id AND a.user_id=p_from AND b.tenant_id=a.tenant_id
       AND b.user_id=p_to AND b.post_id=a.post_id
    RETURNING a.post_id
  ), fires AS (
    DELETE FROM public.post_fires a USING public.post_fires b
     WHERE a.tenant_id=p_tenant_id AND a.user_id=p_from AND b.tenant_id=a.tenant_id
       AND b.user_id=p_to AND b.post_id=a.post_id
    RETURNING a.post_id
  )
  SELECT ARRAY(SELECT post_id FROM prayers), ARRAY(SELECT post_id FROM likes), ARRAY(SELECT post_id FROM fires)
    INTO v_prayers,v_likes,v_fires;
  UPDATE public.post_prayers SET user_id=p_to WHERE tenant_id=p_tenant_id AND user_id=p_from;
  UPDATE public.post_likes SET user_id=p_to WHERE tenant_id=p_tenant_id AND user_id=p_from;
  UPDATE public.post_fires SET user_id=p_to WHERE tenant_id=p_tenant_id AND user_id=p_from;
  PERFORM 1 FROM public.posts
   WHERE tenant_id=p_tenant_id AND id=ANY(v_prayers || v_likes || v_fires)
   FOR NO KEY UPDATE NOWAIT;
  UPDATE public.posts SET prayer_count=GREATEST(COALESCE(prayer_count,0)-1,0)
   WHERE tenant_id=p_tenant_id AND id=ANY(v_prayers);
  UPDATE public.posts SET like_count=GREATEST(COALESCE(like_count,0)-1,0)
   WHERE tenant_id=p_tenant_id AND id=ANY(v_likes);
  UPDATE public.posts SET fires_count=GREATEST(COALESCE(fires_count,0)-1,0)
   WHERE tenant_id=p_tenant_id AND id=ANY(v_fires);
  UPDATE private.donor_logins SET move_kind=v_kind,move_applied=NOT p_back,moved_from=CASE WHEN NOT p_back THEN p_from END
   WHERE tenant_id=p_tenant_id AND user_id=v.user_id;
  PERFORM private.record_donor_move(p_tenant_id,p_from,p_to,v_kind,p_back,p_actor,p_reason);
END $$;

CREATE FUNCTION private.move_donor_account(p_tenant_id uuid,p_from uuid,p_to uuid,p_actor text,p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF NOT EXISTS (SELECT 1 FROM private.donor_logins WHERE tenant_id=p_tenant_id
                  AND user_id=p_to AND moved_from=p_from) THEN
    PERFORM private.transfer_donor_rights(p_tenant_id,p_from,p_to,false,p_actor,p_reason);
  END IF;
  RETURN 'moved';
END $$;

CREATE FUNCTION private.move_donor_account_back(p_tenant_id uuid,p_user_id uuid,p_actor text,p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_source uuid;
  v_applied boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT moved_from,move_applied INTO v_source,v_applied FROM private.donor_logins
   WHERE tenant_id=p_tenant_id AND user_id=p_user_id;
  IF v_source IS NOT NULL THEN
    PERFORM private.transfer_donor_rights(p_tenant_id,p_user_id,v_source,true,p_actor,p_reason);
  ELSIF v_applied OR NOT EXISTS (
    SELECT 1 FROM authz.memberships a
     WHERE a.tenant_id=p_tenant_id AND a.role='donor' AND a.is_active AND a.user_id=COALESCE(
       (SELECT move_source FROM private.donor_logins WHERE tenant_id=p_tenant_id AND user_id=p_user_id),p_user_id)
       AND private.login_by_email(p_tenant_id,private.login_confirmed_email(a.user_id))=a.user_id
  ) THEN
    RAISE EXCEPTION 'move_changed';
  END IF;
  RETURN 'back';
END $$;

-- One person can have several logins: the original that staff keep working with, and
-- a separate one for the donor account of each organization. A move connects them
-- through moved_from. A donor account that was separate from the start has no such
-- mark, so the same confirmed mailbox connects them too, as it did while one
-- mailbox had one login. A mailbox can change, so the change stores the connection
-- in known_logins first. When a staff login leaves an address that a donor account
-- still uses, mailbox_passed_on stops that address from connecting anybody new:
-- the organization can give it to someone else. Rules that find a person's record through a login ask for
-- all of them, so a protected name stays protected, staff stay staff in CRM and
-- nobody can approve their own access or claims.
-- plpgsql keeps the plan: lists call this once per person. As in login_by_email, a
-- single sign-on login has no part in this. The auth server's index on the address
-- needs that condition written as NOT is_sso_user.
CREATE FUNCTION private.person_logins(p_user_id uuid) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN ARRAY(
    WITH RECURSIVE known(user_id) AS (
      SELECT p_user_id
      UNION
      SELECT other.user_id
        FROM known
       CROSS JOIN LATERAL (
         SELECT d.moved_from FROM private.donor_logins d WHERE d.user_id = known.user_id
         UNION ALL
         SELECT d.user_id FROM private.donor_logins d WHERE d.moved_from = known.user_id
         UNION ALL
         SELECT pg_catalog.unnest(d.known_logins) FROM private.donor_logins d WHERE d.user_id = known.user_id
         UNION ALL
         SELECT d.user_id FROM private.donor_logins d
          WHERE d.known_logins <> '{}' AND d.known_logins @> ARRAY[known.user_id]
         UNION ALL
         SELECT same.id
           FROM (SELECT COALESCE(d.mailbox, public.normalize_email(u.email)) AS mailbox
                   FROM auth.users u
                   LEFT JOIN private.donor_logins d ON d.user_id = u.id
                  WHERE u.id = known.user_id AND u.email_confirmed_at IS NOT NULL
                    AND d.mailbox_passed_on IS NOT TRUE AND u.is_sso_user IS NOT TRUE
                    AND (pg_catalog.to_jsonb(u) ->> 'deleted_at') IS NULL) mine
          CROSS JOIN LATERAL (
            SELECT d.user_id FROM private.donor_logins d
             WHERE d.mailbox = mine.mailbox AND NOT d.mailbox_passed_on
            UNION ALL
            SELECT u.id FROM auth.users u WHERE u.email = mine.mailbox AND NOT u.is_sso_user
          ) near(user_id)
           JOIN auth.users same ON same.id = near.user_id AND same.id <> known.user_id
            AND same.email_confirmed_at IS NOT NULL
            AND (pg_catalog.to_jsonb(same) ->> 'deleted_at') IS NULL
       ) other(user_id)
       WHERE other.user_id IS NOT NULL
    )
    SELECT user_id FROM known);
END $$;
ALTER FUNCTION private.person_logins(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.person_logins(uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.person_logins(uuid) TO tenant_guard;
CREATE INDEX donor_logins_moved_from_idx ON private.donor_logins (moved_from) WHERE moved_from IS NOT NULL;
CREATE INDEX donor_logins_known_logins_idx ON private.donor_logins USING gin (known_logins)
  WHERE known_logins <> '{}';

CREATE FUNCTION private.keep_known_logins() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'donor_logins' THEN
    NEW.known_logins := pg_catalog.array_remove(private.person_logins(OLD.user_id), OLD.user_id);
    NEW.mailbox_passed_on := false;
  ELSE
    UPDATE private.donor_logins d
       SET known_logins = pg_catalog.array_remove(d.known_logins, OLD.id) || OLD.id,
           mailbox_passed_on = COALESCE(NEW.email,'') !~ '@donor-login[.]invalid$'
      FROM auth.users u
     WHERE d.mailbox = public.normalize_email(OLD.email) AND NOT d.mailbox_passed_on
       AND d.mailbox IS DISTINCT FROM public.normalize_email(NEW.email)
       AND u.id = d.user_id AND u.id <> OLD.id AND u.email_confirmed_at IS NOT NULL;
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION private.keep_known_logins() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.keep_known_logins() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER keep_known_logins BEFORE UPDATE OF mailbox ON private.donor_logins
  FOR EACH ROW WHEN (OLD.user_id IS NOT NULL AND OLD.mailbox IS DISTINCT FROM NEW.mailbox)
  EXECUTE FUNCTION private.keep_known_logins();
CREATE TRIGGER keep_known_logins AFTER UPDATE OF email ON auth.users
  FOR EACH ROW WHEN (OLD.email_confirmed_at IS NOT NULL AND NOT OLD.is_sso_user
                     AND OLD.email IS DISTINCT FROM NEW.email)
  EXECUTE FUNCTION private.keep_known_logins();

DO $patch$
DECLARE
  p record;
  v_body text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('private.crm_relationship_problem(uuid,uuid,uuid,uuid,text,boolean)',
     $q$      JOIN authz.memberships m ON (m.tenant_id, m.user_id) = (l.tenant_id, l.user_id)$q$,
     $q$      JOIN authz.memberships m ON m.tenant_id = l.tenant_id
        AND m.user_id = ANY (private.person_logins(l.user_id))$q$),
    ('public.crm_derived_roles(uuid,uuid)',
     $q$      JOIN authz.memberships m ON m.tenant_id = a.tenant_id AND m.user_id = a.user_id$q$,
     $q$      JOIN authz.memberships m ON m.tenant_id = a.tenant_id
        AND m.user_id = ANY (private.person_logins(a.user_id))$q$),
    ('private.crm_note_author_names(uuid,uuid[])',
     $q$         AND a.user_id = COALESCE(p.user_id, w.profile_id)$q$,
     $q$         AND a.user_id = ANY (private.person_logins(COALESCE(p.user_id, w.profile_id)))$q$),
    ('tenant_guard.import_person_name(uuid,uuid)',
     $q$                   AND l.user_id = p_user_id$q$,
     $q$                   AND l.user_id = ANY (private.person_logins(p_user_id))$q$),
    ('private.expense_reviewer_problem(uuid,uuid,uuid)',
     $q$                AND reviewer.user_id = m.user_id$q$,
     $q$                AND reviewer.user_id = ANY (private.person_logins(m.user_id))$q$),
    ('authz.post_comment_author_names(uuid)',
     $q$           WHERE al.user_id = cm.user_id
        ) AS linked$q$,
     $q$           WHERE al.user_id = ANY (private.person_logins(cm.user_id))
        ) AS linked$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$       WHERE l.tenant_id = a.tenant_id AND l.user_id = a.user_id$q$,
     $q$       WHERE l.tenant_id = a.tenant_id AND l.user_id = ANY (private.person_logins(a.user_id))$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$   ORDER BY a.id
   LIMIT 1;$q$,
     $q$   ORDER BY a.id, w.id
   LIMIT 1;$q$),
    ('private.hold_support_reply_author(uuid,uuid)',
     $q$    WHERE l.tenant_id = p_tenant_id AND l.user_id = p_user_id$q$,
     $q$    WHERE l.tenant_id = p_tenant_id AND l.user_id = ANY (private.person_logins(p_user_id))$q$),
    ('private.care_worker_is_user(uuid,uuid,uuid)',
     $q$           AND al.user_id = p_user_id$q$,
     $q$           AND al.user_id = ANY (private.person_logins(p_user_id))$q$),
    ('private.outside_journal_handover_state()',
     $q$                           WHERE (a.tenant_id, a.party_id, a.user_id) = (worker.tenant_id, worker.party_id, p.user_id))$q$,
     $q$                           WHERE (a.tenant_id, a.party_id) = (worker.tenant_id, worker.party_id)
                             AND a.user_id = ANY (private.person_logins(p.user_id)))$q$),
    ('private.outside_journal_handover_state()',
     $q$                           WHERE (a.tenant_id, a.party_id, a.user_id) = (worker.tenant_id, worker.party_id, e.user_id))$q$,
     $q$                           WHERE (a.tenant_id, a.party_id) = (worker.tenant_id, worker.party_id)
                             AND a.user_id = ANY (private.person_logins(e.user_id)))$q$),
    ('private.worker_known_names(uuid,uuid[])',
     $q$      ON prof.user_id = al.user_id
    CROSS JOIN LATERAL ($q$,
     $q$      ON prof.user_id = ANY (private.person_logins(al.user_id))
    CROSS JOIN LATERAL ($q$),
    ('private.withdraw_site_releases_on_profile_name()',
     $q$           AND al.user_id = NEW.user_id
$q$,
     $q$           AND al.user_id = ANY (private.person_logins(NEW.user_id))
           AND (al.user_id = NEW.user_id OR EXISTS (
             SELECT 1 FROM public.missionaries AS w
              WHERE w.tenant_id = al.tenant_id AND w.party_id = al.party_id))
$q$),
    ('private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)',
     $q$           SELECT al.user_id
             FROM public.account_links AS al
            WHERE$q$,
     $q$           SELECT pg_catalog.unnest(private.person_logins(al.user_id))
             FROM public.account_links AS al
            WHERE$q$),
    ('private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)',
     $q$       AND al.user_id = v_actor
$q$,
     $q$       AND al.user_id = ANY (private.person_logins(v_actor))
$q$),
    ('private.support_person_name(uuid,uuid)',
     $q$       WHERE l.tenant_id = p_tenant_id AND l.user_id = p_user_id
       ORDER BY k.id LIMIT 1) AS worker_id$q$,
     $q$       WHERE l.tenant_id = p_tenant_id AND l.user_id = ANY (private.person_logins(p_user_id))
       ORDER BY k.id LIMIT 1) AS worker_id$q$),
    ('private.support_staff(uuid,uuid)',
     $q$              WHERE l.tenant_id = p_tenant_id AND l.user_id = live.id
$q$,
     $q$              WHERE l.tenant_id = p_tenant_id AND l.user_id = ANY (private.person_logins(live.id))
$q$),
    ('public.donor_is_restricted_party(public.donors)',
     $q$  WITH own_party AS (
    SELECT pt.tenant_id, pt.id
      FROM public.parties AS pt
     WHERE pt.tenant_id = p_donor.tenant_id
       AND pt.id = p_donor.party_id
  ),
  logins AS (
    SELECT al.user_id
      FROM own_party AS op
      JOIN public.account_links AS al
        ON al.tenant_id = op.tenant_id AND al.party_id = op.id
  ),
  linked AS (
    SELECT op.tenant_id, op.id AS party_id
      FROM own_party AS op
    UNION
    SELECT al.tenant_id, al.party_id
      FROM logins AS l
      JOIN public.account_links AS al ON al.user_id = l.user_id
  )
  SELECT NOT EXISTS (SELECT 1 FROM own_party)
      OR EXISTS (
           SELECT 1
             FROM linked AS lk
             JOIN public.parties AS pt
               ON pt.tenant_id = lk.tenant_id AND pt.id = lk.party_id
            WHERE (pt.security_level IN ('standard', 'sensitive')) IS NOT TRUE
         );$q$,
     $q$  SELECT NOT EXISTS (
           SELECT 1
             FROM public.parties AS own_party
            WHERE own_party.tenant_id = p_donor.tenant_id
              AND own_party.id = p_donor.party_id
              AND own_party.security_level IN ('standard', 'sensitive')
         )
      OR EXISTS (
           SELECT 1
             FROM public.account_links AS mine
            CROSS JOIN LATERAL pg_catalog.unnest(private.person_logins(mine.user_id)) AS login (user_id)
             JOIN public.account_links AS al ON al.user_id = login.user_id
             JOIN public.parties AS pt
               ON pt.tenant_id = al.tenant_id AND pt.id = al.party_id
            WHERE mine.tenant_id = p_donor.tenant_id
              AND mine.party_id = p_donor.party_id
              AND (pt.security_level IN ('standard', 'sensitive')) IS NOT TRUE
         );$q$)
  ) AS v(target, old_text, new_text) LOOP
    v_body := pg_catalog.pg_get_functiondef(p.target::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, p.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_body, p.old_text, p.new_text);
  END LOOP;
END $patch$;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  p record;
  v_body text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('tenant_guard.read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)',
     $q$                   AND a.user_id = s.created_by$q$,
     $q$                   AND a.user_id = ANY (private.person_logins(s.created_by))$q$),
    ('tenant_guard.read_expense_program(uuid,uuid)',
     $q$        LEFT JOIN public.account_links AS al
          ON al.tenant_id = m.tenant_id
         AND al.user_id = m.user_id
        LEFT JOIN public.parties AS pa
          ON pa.tenant_id = al.tenant_id
         AND pa.id = al.party_id$q$,
     $q$        LEFT JOIN LATERAL (
          SELECT record.security_level, record.public_alias
            FROM public.account_links AS al
            JOIN public.parties AS record
              ON record.tenant_id = al.tenant_id
             AND record.id = al.party_id
           WHERE al.tenant_id = m.tenant_id
             AND al.user_id = ANY (private.person_logins(m.user_id))
           ORDER BY (record.security_level IN ('standard', 'sensitive')) IS TRUE, record.public_alias
           LIMIT 1
        ) AS pa ON TRUE$q$),
    ('tenant_guard.save_field_support_person(uuid,jsonb,uuid,uuid)',
     $q$           AND own.user_id = v_ctx.actor_id$q$,
     $q$           AND own.user_id = ANY (private.person_logins(v_ctx.actor_id))$q$)
  ) AS v(target, old_text, new_text) LOOP
    v_body := pg_catalog.pg_get_functiondef(p.target::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, p.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_body, p.old_text, p.new_text);
  END LOOP;
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

REVOKE ALL ON FUNCTION private.lock_donor_move(uuid,uuid,boolean),
  private.record_donor_move(uuid,uuid,uuid,text,boolean,text,text),
  private.prepare_donor_move(uuid,uuid,boolean,text,text), private.change_moving_login(),
  private.transfer_donor_rights(uuid,uuid,uuid,boolean,text,text),
  private.move_donor_account(uuid,uuid,uuid,text,text), private.move_donor_account_back(uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;


ALTER FUNCTION private.finish_donor_reservations(uuid,boolean) OWNER TO postgres;
ALTER FUNCTION private.donor_move_site(uuid) OWNER TO postgres;
ALTER FUNCTION private.donor_move_plan(uuid,boolean,uuid) OWNER TO postgres;
ALTER FUNCTION private.lock_donor_move(uuid,uuid,boolean) OWNER TO postgres;
ALTER FUNCTION private.prepare_donor_move(uuid,uuid,boolean,text,text) OWNER TO postgres;
ALTER FUNCTION private.record_donor_move(uuid,uuid,uuid,text,boolean,text,text) OWNER TO postgres;
ALTER FUNCTION private.change_moving_login() OWNER TO postgres;
ALTER FUNCTION private.transfer_donor_rights(uuid,uuid,uuid,boolean,text,text) OWNER TO postgres;
ALTER FUNCTION private.move_donor_account(uuid,uuid,uuid,text,text) OWNER TO postgres;
ALTER FUNCTION private.move_donor_account_back(uuid,uuid,text,text) OWNER TO postgres;

COMMIT;
