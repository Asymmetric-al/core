-- AL-1390. An answer concerns one picture on one public website. No
-- evidence is inferred from a page that is already live.
-- Recovery. A second run after commit fails at CREATE TABLE. If the ledger write was lost, check
-- the table and both commands before repair.
-- Check begins
-- SELECT to_regclass('private.cms_media_site_uses') IS NOT NULL
--   AND (SELECT count(*) FROM pg_proc WHERE proname IN ('record_cms_picture_use','read_cms_picture_uses')) = 4;
-- Check ends
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.cms_media_site_uses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  site_id uuid NOT NULL,
  locale text NOT NULL CHECK (locale = 'en'),
  asset_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  -- Zero includes the site's live uses from before answers were required.
  continuous_from_revision integer NOT NULL CHECK (continuous_from_revision BETWEEN 0 AND revision),
  source text CHECK (source IN ('own','licensed','given','unsure')),
  last_day date CHECK (last_day BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  safety text CHECK (safety IN ('yes','no','unsure')),
  action text NOT NULL CHECK (action IN ('save','confirm','withdraw')),
  withdrawal_reason text CHECK (withdrawal_reason IN ('rights','safety','other')),
  actor_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  question_version integer NOT NULL DEFAULT 1 CHECK (question_version = 1),
  CHECK (CASE WHEN action = 'withdraw' THEN withdrawal_reason IS NOT NULL
           AND source IS NULL AND last_day IS NULL AND safety IS NULL
         ELSE withdrawal_reason IS NULL AND source IS NOT NULL AND safety IS NOT NULL END),
  UNIQUE (tenant_id,site_id,locale,asset_id,revision),
  FOREIGN KEY (tenant_id,site_id) REFERENCES public.sites(tenant_id,id),
  FOREIGN KEY (tenant_id,asset_id) REFERENCES public.media_assets(tenant_id,id)
);
CREATE INDEX cms_media_site_uses_asset ON private.cms_media_site_uses(tenant_id,asset_id);
ALTER TABLE private.cms_media_site_uses ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.cms_media_site_uses FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.cms_media_site_uses FROM PUBLIC,anon,authenticated,service_role,tenant_guard,cms_runtime;

CREATE FUNCTION private.keep_picture_evidence() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Picture evidence is append only' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION private.keep_picture_evidence() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER keep_picture_answers BEFORE UPDATE OR DELETE ON private.cms_media_site_uses
  FOR EACH ROW EXECUTE FUNCTION private.keep_picture_evidence();

-- A missing or inaccessible target has no result. An unanswered one does.
-- The warning after a safety withdrawal lasts until a publisher confirms that nobody needs protection.
CREATE FUNCTION private.cms_picture_decision(p_tenant_id uuid,p_site_id uuid,p_locale text,p_asset_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'siteId',s.id, 'website',s.name, 'assetId',a.id, 'revision',coalesce(q.revision,0),
    'source',q.source, 'lastDay',to_char(q.last_day,'YYYY-MM-DD'), 'safety',q.safety,
    'continuousFromRevision',q.continuous_from_revision,
    'safetyWithdrawal',EXISTS (
      SELECT FROM private.cms_media_site_uses w
       WHERE w.tenant_id = p_tenant_id AND w.site_id = p_site_id
         AND w.locale = p_locale AND w.asset_id = p_asset_id AND w.withdrawal_reason = 'safety'
         AND NOT EXISTS (
           SELECT FROM private.cms_media_site_uses c
            WHERE c.tenant_id = w.tenant_id AND c.site_id = w.site_id
              AND c.locale = w.locale AND c.asset_id = w.asset_id
              AND c.revision > w.revision AND c.action = 'confirm' AND c.safety = 'no')),
    'reason',d.reason, 'state',CASE
      WHEN d.reason = 'confirmed' THEN 'allowed'
      WHEN d.reason IN ('not_ready','withdrawn','consent','expired') THEN 'blocked'
      ELSE 'needs_review' END)
    FROM public.sites s
    JOIN public.media_assets a ON a.tenant_id = s.tenant_id AND a.id = p_asset_id
    LEFT JOIN LATERAL (
      SELECT u.* FROM private.cms_media_site_uses u
       WHERE u.tenant_id = p_tenant_id AND u.site_id = p_site_id
         AND u.locale = p_locale AND u.asset_id = p_asset_id
       ORDER BY u.revision DESC LIMIT 1
    ) q ON true
    CROSS JOIN LATERAL (SELECT CASE
      WHEN a.status <> 'ready' THEN 'not_ready'
      WHEN q.revision IS NULL THEN 'unanswered'
      WHEN q.action = 'withdraw' THEN 'withdrawn'
      WHEN q.safety = 'yes' THEN 'consent'
      WHEN q.last_day < (clock_timestamp() AT TIME ZONE 'UTC')::date THEN 'expired'
      WHEN q.safety IS DISTINCT FROM 'no' THEN 'safety'
      WHEN q.source NOT IN ('own','licensed','given') THEN 'source'
      WHEN q.action <> 'confirm' THEN 'confirmation'
      ELSE 'confirmed' END AS reason) d
   WHERE s.tenant_id = p_tenant_id AND s.id = p_site_id AND s.status = 'active'
     AND p_locale = 'en' AND a.care_purpose IS NULL
     AND NOT EXISTS (SELECT FROM public.ministry_media_uploads m WHERE m.tenant_id = a.tenant_id AND m.asset_id = a.id)
     AND NOT EXISTS (SELECT FROM public.donor_avatar_uploads v WHERE v.tenant_id = a.tenant_id AND v.asset_id = a.id);
$$;

CREATE FUNCTION private.append_cms_picture_use(
  p_ctx tenant_guard.command_context,p_site_id uuid,p_asset_id uuid,p_expected_revision integer,
  p_source text,p_last_day date,p_safety text,p_action text,p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  prior private.cms_media_site_uses%ROWTYPE;
  v_revision integer;
  v_continuous_from integer;
  decision jsonb;
BEGIN
  IF p_ctx.tenant_id IS DISTINCT FROM authz.current_tenant_id() THEN
    RAISE EXCEPTION 'Picture unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.sites WHERE tenant_id=p_ctx.tenant_id AND id=p_site_id AND status='active' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Picture unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('site_publish:' || p_site_id::text,0));
  PERFORM 1 FROM public.media_assets WHERE tenant_id=p_ctx.tenant_id AND id=p_asset_id FOR SHARE;
  decision := private.cms_picture_decision(p_ctx.tenant_id,p_site_id,'en',p_asset_id);
  IF decision IS NULL OR decision->>'reason' = 'not_ready' THEN
    RAISE EXCEPTION 'Picture unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO prior FROM private.cms_media_site_uses
   WHERE tenant_id=p_ctx.tenant_id AND site_id=p_site_id AND locale='en' AND asset_id=p_asset_id
   ORDER BY revision DESC LIMIT 1;
  v_revision := coalesce(prior.revision,0);
  IF p_expected_revision = v_revision-1 AND prior.actor_id=p_ctx.actor_id AND prior.assignment_id=p_ctx.assignment_id
     AND (prior.source,prior.last_day,prior.safety,prior.action,prior.withdrawal_reason)
         IS NOT DISTINCT FROM (p_source,p_last_day,p_safety,p_action,p_reason) THEN
    RETURN decision;
  END IF;
  IF p_expected_revision IS DISTINCT FROM v_revision THEN
    RAISE EXCEPTION 'The answers changed' USING ERRCODE = '40001', HINT = 'picture_changed';
  END IF;
  -- Reopening and saving an unchanged form does not revoke a publisher's answer.
  IF p_action = 'save' AND prior.action IN ('save','confirm')
     AND (prior.source,prior.last_day,prior.safety,prior.withdrawal_reason)
         IS NOT DISTINCT FROM (p_source,p_last_day,p_safety,p_reason) THEN
    RETURN decision;
  END IF;

  -- Only an uninterrupted renewal inherits the earlier releases. In particular,
  -- the prior decision checks expiry at the time of renewal, even between reads.
  -- One exception: a live use from before answers were required comes back with the
  -- first confirmation, if nothing else was ever missing before it.
  v_continuous_from := CASE
    WHEN decision->>'reason' = 'confirmed' AND p_action = 'confirm'
      THEN prior.continuous_from_revision
    WHEN decision->>'reason' = 'unanswered'
      OR (decision->>'reason' = 'confirmation' AND prior.continuous_from_revision = 0)
      THEN 0
    ELSE v_revision + 1 END;
  INSERT INTO private.cms_media_site_uses
    (tenant_id,site_id,locale,asset_id,revision,continuous_from_revision,source,last_day,safety,action,withdrawal_reason,actor_id,assignment_id)
  VALUES (p_ctx.tenant_id,p_site_id,'en',p_asset_id,v_revision+1,v_continuous_from,p_source,p_last_day,p_safety,p_action,p_reason,
          p_ctx.actor_id,p_ctx.assignment_id);
  RETURN private.cms_picture_decision(p_ctx.tenant_id,p_site_id,'en',p_asset_id);
END $$;

REVOKE ALL ON FUNCTION private.cms_picture_decision(uuid,uuid,text,uuid),
  private.append_cms_picture_use(tenant_guard.command_context,uuid,uuid,integer,text,date,text,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.cms_picture_decision(uuid,uuid,text,uuid),
  private.append_cms_picture_use(tenant_guard.command_context,uuid,uuid,integer,text,date,text,text,text)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_cms_picture_uses(p_tenant_id uuid,p_site_id uuid,p_asset_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c tenant_guard.command_context;
BEGIN
  c := tenant_guard.begin_human_command(p_tenant_id,'web_studio.edit');
  IF cardinality(p_asset_ids)>100 OR (p_site_id IS NULL AND cardinality(p_asset_ids)<>1) THEN
    RAISE EXCEPTION 'Choose fewer pictures' USING ERRCODE = '22023';
  END IF;
  RETURN (WITH answers AS MATERIALIZED (
    SELECT private.cms_picture_decision(c.tenant_id,s.id,'en',a.id) - 'continuousFromRevision' AS answer
      FROM public.sites s CROSS JOIN pg_catalog.unnest(p_asset_ids) a(id)
     WHERE s.tenant_id=c.tenant_id AND s.status='active' AND (p_site_id IS NULL OR s.id=p_site_id)
  ) SELECT coalesce(jsonb_agg(answer ORDER BY answer->>'website',answer->>'siteId'),'[]'::jsonb)
      FROM answers WHERE answer IS NOT NULL);
END $$;

CREATE FUNCTION tenant_guard.record_cms_picture_use(
  p_tenant_id uuid,p_site_id uuid,p_asset_id uuid,p_expected_revision integer,
  p_source text,p_last_day date,p_safety text,p_action text,p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '5s' AS $$
DECLARE c tenant_guard.command_context;
BEGIN
  c := tenant_guard.begin_human_command(p_tenant_id,'web_studio.edit');
  PERFORM tenant_guard.lock_live_assignment(c,'web_studio.edit');
  IF p_action IS DISTINCT FROM 'save' THEN
    PERFORM tenant_guard.lock_live_assignment(c,'web_studio.publish');
  END IF;
  RETURN private.append_cms_picture_use(c,p_site_id,p_asset_id,p_expected_revision,p_source,p_last_day,p_safety,p_action,p_reason)
    - 'continuousFromRevision';
END $$;

REVOKE ALL ON FUNCTION tenant_guard.read_cms_picture_uses(uuid,uuid,uuid[]),
  tenant_guard.record_cms_picture_use(uuid,uuid,uuid,integer,text,date,text,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_cms_picture_uses(uuid,uuid,uuid[]),
  tenant_guard.record_cms_picture_use(uuid,uuid,uuid,integer,text,date,text,text,text)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_cms_picture_uses(p_tenant_id uuid,p_site_id uuid,p_asset_ids uuid[])
RETURNS jsonb LANGUAGE sql SET search_path = '' AS $$
  SELECT tenant_guard.read_cms_picture_uses(p_tenant_id,p_site_id,p_asset_ids);
$$;
CREATE FUNCTION public.record_cms_picture_use(
  p_tenant_id uuid,p_site_id uuid,p_asset_id uuid,p_expected_revision integer,
  p_source text,p_last_day date,p_safety text,p_action text,p_reason text
) RETURNS jsonb LANGUAGE sql SET search_path = '' AS $$
  SELECT tenant_guard.record_cms_picture_use(p_tenant_id,p_site_id,p_asset_id,p_expected_revision,p_source,p_last_day,p_safety,p_action,p_reason);
$$;

REVOKE ALL ON FUNCTION public.read_cms_picture_uses(uuid,uuid,uuid[]),
  public.record_cms_picture_use(uuid,uuid,uuid,integer,text,date,text,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.read_cms_picture_uses(uuid,uuid,uuid[]),
  public.record_cms_picture_use(uuid,uuid,uuid,integer,text,date,text,text,text)
  TO authenticated;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
