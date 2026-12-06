-- AL-2681: the operator-notification enqueue moves under the tenant guard as a
-- worker entry point anchored on the stored finding.
--
-- 1. public.eve_notification_records.finding_id names the finding a record
--    was enqueued for, tied by the composite key (tenant_id, finding_id) to
--    public.eve_engineering_findings (tenant_id, id), which gets that unique
--    key; a deleted finding sets finding_id NULL and leaves the record. Rows
--    from before this file keep finding_id NULL.
-- 2. Two guard commands anchored on the finding, each owned by tenant_guard,
--    SECURITY DEFINER with an empty search path; each enters the finding's
--    organization, re-reads the finding under the guard's policy and refuses
--    a finding that is absent or of another organization alike (42501):
--      tenant_guard.ensure_eve_notification_channels(tenant, finding) writes
--        the organization's two channel settings where they are missing, with
--        the defaults inside the command (both disabled and paused; email
--        'medium', 'platform-owners', 21600 seconds; Discord 'high',
--        'discord:ops-primary', 3600 seconds; three attempts, a 60-second
--        retry base) and the finding's policy version. A default row delivers
--        nothing until an operator enables it in Mission Control, whose
--        update writes the governance version. A row that exists is left as
--        it is.
--      tenant_guard.enqueue_eve_notification_record(tenant, finding, channel,
--        destination class, recipient, envelope, dedupe key, idempotency key,
--        delivery seconds) inserts one pending record in the finding's
--        organization, due now, its delivery deadline the given whole seconds
--        (1 to 86400, 22023 invalid_eve_notification_deadline otherwise)
--        after the database's clock_timestamp(), its retention 180 days on the
--        same clock, as the notification_record category keeps; an email
--        record's recipient must be an enabled, not opted-out recipient of
--        that organization (42501 otherwise). A record whose dedupe key the
--        organization already holds is answered created false with its id.
--    Each answers with the organization it entered as tenant_id.
-- 3. The public wrappers of the same names take the finding and no
--    organization, read its organization once, write nothing and forward; a
--    finding that does not exist is answered unknown_anchor. Only
--    service_role executes the four functions.
-- 4. service_role loses INSERT, UPDATE and DELETE on eve_notification_records.
--    It keeps SELECT, for the four readers that remain, all in
--    packages/api/src/eve/notifications/store.ts or the database: the Mission
--    Control view (loadEveNotificationAdminView); the check of a record's
--    stored organization before a completion or deferral
--    (requireStoredOrganization); and the lane's wrappers and lists, which
--    read a record's organization or list due and expired records. Every write of a record
--    now goes through a guard command.
-- 5. tenant_guard gets the column grants the commands use and a
--    tenant_guard_isolation policy on eve_engineering_findings and
--    eve_notification_recipient_configs.
--
-- The organization is the finding's, and the monitor stores a finding only
-- for the organization that EVE_GITHUB_TENANT_ID names. What the database
-- cannot know is that variable itself: a finding stored under an earlier
-- value still enqueues in its own organization.
--
-- The build before this one inserts records directly. Between this migration
-- and the deploy of the build that calls the new functions, its monitor run
-- fails at its first enqueue (42501 on the insert) and is recorded failed;
-- the findings it stored before that stay. The monitor enqueues each time it
-- observes a finding (packages/eve-runtime/src/monitors/sweep.ts, the upsert
-- then the enqueue), so a finding still observed at the first run after the
-- deploy is enqueued then; a finding no longer observed by then gets no
-- notification for that window.
--
-- Locks, inside the one transaction: ACCESS EXCLUSIVE on
-- eve_engineering_findings (the unique key and the policy), on
-- eve_notification_records (the column, the key, the index) and on
-- eve_notification_recipient_configs (the policy). lock_timeout = '5s' stops
-- a run rather than let it queue behind live traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first ALTER TABLE, the unique key that already exists
-- (42P07), rolling back and changing nothing. This file has committed when
-- this read-only check is true (false, never an error, before it has):
--   SELECT to_regprocedure('public.enqueue_eve_notification_record(uuid,text,text,uuid,jsonb,text,text,integer)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261223020000.
--
-- Down, an operator's last resort, only after the build that calls these
-- functions is rolled back. Records written meanwhile stay. As written:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.ensure_eve_notification_channels(uuid);
--   DROP FUNCTION public.enqueue_eve_notification_record(uuid, text, text, uuid, jsonb, text, text, integer);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.ensure_eve_notification_channels(uuid, uuid);
--   DROP FUNCTION tenant_guard.enqueue_eve_notification_record(uuid, uuid, text, text, uuid, jsonb, text, text, integer);
--   RESET ROLE;
--   DROP POLICY tenant_guard_isolation ON public.eve_engineering_findings;
--   DROP POLICY tenant_guard_isolation ON public.eve_notification_recipient_configs;
--   REVOKE ALL ON TABLE public.eve_engineering_findings,
--     public.eve_notification_recipient_configs FROM tenant_guard;
--   REVOKE INSERT ON TABLE public.eve_notification_channel_configs FROM tenant_guard;
--   REVOKE INSERT ON TABLE public.eve_notification_records FROM tenant_guard;
--   GRANT INSERT, UPDATE, DELETE ON TABLE public.eve_notification_records TO service_role;
--   ALTER TABLE public.eve_notification_records DROP COLUMN finding_id;
--   ALTER TABLE public.eve_engineering_findings
--     DROP CONSTRAINT eve_engineering_findings_tenant_id_id_key;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
--   After the Down, eve_engineering_findings and
--   eve_notification_recipient_configs return to
--   docs/security/rls-deny-by-default-exceptions.json.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.eve_engineering_findings
  ADD CONSTRAINT eve_engineering_findings_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE public.eve_notification_records
  ADD COLUMN finding_id UUID,
  ADD CONSTRAINT eve_notification_records_finding_fkey
    FOREIGN KEY (tenant_id, finding_id)
    REFERENCES public.eve_engineering_findings (tenant_id, id)
    ON DELETE SET NULL (finding_id);

CREATE INDEX eve_notification_records_finding_idx
  ON public.eve_notification_records (tenant_id, finding_id)
  WHERE finding_id IS NOT NULL;

REVOKE INSERT, UPDATE, DELETE ON TABLE public.eve_notification_records FROM service_role;

GRANT SELECT (id, tenant_id, policy_version)
  ON TABLE public.eve_engineering_findings TO tenant_guard;
GRANT SELECT (tenant_id, profile_id, enabled, opted_out)
  ON TABLE public.eve_notification_recipient_configs TO tenant_guard;
GRANT INSERT (
  tenant_id, channel, enabled, paused, minimum_severity, rich_detail_enabled,
  destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds,
  policy_version
) ON TABLE public.eve_notification_channel_configs TO tenant_guard;
GRANT INSERT (
  id, tenant_id, finding_id, channel, destination_class, recipient_profile_id,
  safe_envelope, dedupe_key, idempotency_key, status, attempt_count,
  next_attempt_at, delivery_expires_at, retention_category,
  retention_expires_at
) ON TABLE public.eve_notification_records TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON public.eve_engineering_findings
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON public.eve_notification_recipient_configs
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.ensure_eve_notification_channels(
  p_tenant_id UUID,
  p_finding_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_policy_version BIGINT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT f.policy_version INTO v_policy_version
    FROM public.eve_engineering_findings AS f
   WHERE f.id = p_finding_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ensure_eve_notification_channels: finding not found'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.eve_notification_channel_configs (
    tenant_id, channel, enabled, paused, minimum_severity, rich_detail_enabled,
    destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds,
    policy_version
  ) VALUES
    (tenant_guard.current_tenant_id(), 'email', FALSE, TRUE, 'medium', FALSE,
     'platform-owners', 21600, 3, 60, v_policy_version),
    (tenant_guard.current_tenant_id(), 'discord', FALSE, TRUE, 'high', FALSE,
     'discord:ops-primary', 3600, 3, 60, v_policy_version)
  ON CONFLICT (tenant_id, channel) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'finding_id', p_finding_id
  );
END;
$$;

CREATE FUNCTION tenant_guard.enqueue_eve_notification_record(
  p_tenant_id UUID,
  p_finding_id UUID,
  p_channel TEXT,
  p_destination_class TEXT,
  p_recipient_profile_id UUID,
  p_envelope JSONB,
  p_dedupe_key TEXT,
  p_idempotency_key TEXT,
  p_delivery_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id UUID;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_delivery_seconds IS NULL OR p_delivery_seconds NOT BETWEEN 1 AND 86400 THEN
    RAISE EXCEPTION 'invalid_eve_notification_deadline' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
    FROM public.eve_engineering_findings AS f
   WHERE f.id = p_finding_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'enqueue_eve_notification_record: finding not found'
      USING ERRCODE = '42501';
  END IF;

  IF p_channel = 'email' AND NOT EXISTS (
    SELECT 1
      FROM public.eve_notification_recipient_configs AS rc
     WHERE rc.profile_id = p_recipient_profile_id
       AND rc.enabled
       AND NOT rc.opted_out
  ) THEN
    RAISE EXCEPTION 'enqueue_eve_notification_record: recipient not found'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.eve_notification_records (
    id, tenant_id, finding_id, channel, destination_class, recipient_profile_id,
    safe_envelope, dedupe_key, idempotency_key, status, attempt_count,
    next_attempt_at, delivery_expires_at, retention_category,
    retention_expires_at
  ) VALUES (
    pg_catalog.gen_random_uuid(), tenant_guard.current_tenant_id(),
    p_finding_id, p_channel, p_destination_class, p_recipient_profile_id,
    p_envelope, p_dedupe_key, p_idempotency_key, 'pending', 0,
    pg_catalog.clock_timestamp(),
    pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => p_delivery_seconds),
    'notification_record',
    pg_catalog.clock_timestamp() + INTERVAL '180 days'
  )
  ON CONFLICT (tenant_id, dedupe_key) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'finding_id', p_finding_id,
      'notification_id', v_id,
      'created', TRUE
    );
  END IF;

  SELECT r.id INTO v_id
    FROM public.eve_notification_records AS r
   WHERE r.dedupe_key = p_dedupe_key;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'finding_id', p_finding_id,
    'notification_id', v_id,
    'created', FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.ensure_eve_notification_channels(UUID, UUID),
  tenant_guard.enqueue_eve_notification_record(UUID, UUID, TEXT, TEXT, UUID, JSONB, TEXT, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.ensure_eve_notification_channels(UUID, UUID),
  tenant_guard.enqueue_eve_notification_record(UUID, UUID, TEXT, TEXT, UUID, JSONB, TEXT, TEXT, INTEGER)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.ensure_eve_notification_channels(p_finding_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT f.tenant_id INTO v_tenant FROM public.eve_engineering_findings AS f WHERE f.id = p_finding_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'finding_id', p_finding_id);
  END IF;

  RETURN tenant_guard.ensure_eve_notification_channels(v_tenant, p_finding_id);
END;
$$;

CREATE FUNCTION public.enqueue_eve_notification_record(
  p_finding_id UUID,
  p_channel TEXT,
  p_destination_class TEXT,
  p_recipient_profile_id UUID,
  p_envelope JSONB,
  p_dedupe_key TEXT,
  p_idempotency_key TEXT,
  p_delivery_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT f.tenant_id INTO v_tenant FROM public.eve_engineering_findings AS f WHERE f.id = p_finding_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'finding_id', p_finding_id);
  END IF;

  RETURN tenant_guard.enqueue_eve_notification_record(
    v_tenant, p_finding_id, p_channel, p_destination_class,
    p_recipient_profile_id, p_envelope, p_dedupe_key, p_idempotency_key,
    p_delivery_seconds
  );
END;
$$;

REVOKE ALL ON FUNCTION
  public.ensure_eve_notification_channels(UUID),
  public.enqueue_eve_notification_record(UUID, TEXT, TEXT, UUID, JSONB, TEXT, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.ensure_eve_notification_channels(UUID),
  public.enqueue_eve_notification_record(UUID, TEXT, TEXT, UUID, JSONB, TEXT, TEXT, INTEGER)
  TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
