-- AL-2683, slice 3: the outbox of the outside journal. A restored backup brings
-- back what somebody had already ended. The journal keeps such decisions in a
-- store outside the database, so that they can be applied again after a restore
-- (docs/ops/scale-observability-reliability.md, "The outside journal").
--
-- 1. private.outside_journal_kinds: one row per kind of decision while the
--    journal is on, with the id of the journal and the generation of the store
--    that this database answers for. Off by default: without a row nothing is
--    recorded.
-- 2. private.outside_journal_records: the outbox. One row per decision, written
--    in the same transaction. It holds ids and the time of the decision, no
--    name, address or amount. The script that copies it to the store
--    (scripts/ops/outside-journal.mts) gives each row its position, so a
--    decision that was rolled back leaves no gap. There is no foreign key on
--    purpose: after a restore the table can name an organization or a gift that
--    began after the backup. So the column is organization_id: a tenant_id
--    promises a key to public.tenants, and the catalog gate holds it to that.
--    A row stays for good, also when the store has let its copy expire: the
--    script counts the rows to know that this database holds every decision. A
--    later purge of an organization leaves its rows here, ids and a time.
-- 3. The first two kinds: public.tenants becomes closed; a donor stops a monthly
--    gift (public.recurring_groups becomes stop_pending with cancel_kind donor).
--    Triggers record them. platform.set_tenant_status, cancel_recurring and
--    private.queue_recurring_change are not changed.
-- 4. private.outside_journal_apply applies one decision of the store again:
--    held, applied, unsent, missing (began after the backup), waiting (the
--    restored gift can't be stopped yet) or left_out. It looks at the
--    organization or the gift itself, not at an earlier record. A stop goes
--    through private.queue_recurring_change, so the provider is asked again with
--    the idempotency key of the first request. unsent is a stop that holds here
--    but can't be sent, because the provider account is disconnected: somebody
--    has to end the subscription there, and every run names it until that is
--    done. left_out is for a decision that was itself the damage, such as an
--    organization closed by mistake: its row keeps the position and does nothing
--    else, so the decision can be made for good later and is then recorded as a
--    new one.
-- 5. The trigger require_settled_recurring_gifts refuses to close an
--    organization with open monthly gifts. In a restored database old rows look
--    open although all was settled when the organization closed. It now lets a
--    closing pass that the journal already holds. In normal use the record
--    comes after the closing, so nothing changes there.
--
-- Only postgres, the owner, reaches any of this. No application role gets a right.
--
-- Expand only: the tables are empty and no existing row changes. The triggers
-- take a brief SHARE ROW EXCLUSIVE lock on public.tenants and
-- public.recurring_groups.
-- Recovery. This file runs in one transaction. A second run fails at its first
-- CREATE TABLE (42P07). This file has committed when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regclass('private.outside_journal_records') IS NOT NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and version 20270357366542.
-- Grants: docs/security/function-execute-grants/al-2683-outside-journal.md.
-- Down: rollback_20270357366542_al2683_outside_journal.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.outside_journal_kinds (
  kind text PRIMARY KEY
    CONSTRAINT outside_journal_kinds_kind_check CHECK (kind IN ('organization_closed', 'monthly_gift_stopped')),
  journal_id uuid NOT NULL,
  generation integer NOT NULL
    CONSTRAINT outside_journal_kinds_generation_check CHECK (generation >= 0)
);
COMMENT ON TABLE private.outside_journal_kinds IS
  'One row per kind of decision while the outside journal is on. generation: the generation of the store whose decisions of this kind are all applied here. After a restore the store holds a higher one until the replay is complete; 0 means a backup from before the journal whose replay is not complete. journal_id: the one journal this database belongs to (AL-2683).';

CREATE TABLE private.outside_journal_records (
  record_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL
    CONSTRAINT outside_journal_records_kind_check CHECK (kind IN ('organization_closed', 'monthly_gift_stopped')),
  subject_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  "position" bigint
    CONSTRAINT outside_journal_records_position_check CHECK ("position" >= 1),
  left_out boolean NOT NULL DEFAULT false,
  CONSTRAINT outside_journal_records_position_key UNIQUE ("position"),
  CONSTRAINT outside_journal_records_left_out_check CHECK (NOT left_out OR "position" IS NOT NULL)
);
CREATE INDEX outside_journal_records_subject_idx
  ON private.outside_journal_records (kind, subject_id);
CREATE INDEX outside_journal_records_waiting_idx
  ON private.outside_journal_records (recorded_at) WHERE "position" IS NULL;
COMMENT ON TABLE private.outside_journal_records IS
  'Decisions that a restore must not undo. subject_id: the organization or the monthly gift. position: the place in the outside store, null until the writer gave one. left_out: a replay was told not to apply it, because it was itself the damage. No foreign key on purpose (AL-2683).';

ALTER TABLE private.outside_journal_kinds ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.outside_journal_kinds FORCE ROW LEVEL SECURITY;
ALTER TABLE private.outside_journal_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.outside_journal_records FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.outside_journal_kinds, private.outside_journal_records
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- DEFINER, because a donor's stop runs as tenant_guard, which may not touch the
-- outbox. The trigger's argument is the kind.
CREATE FUNCTION private.outside_journal_record()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_kind text := TG_ARGV[0];
  v_organization uuid;
  v_decided_at timestamptz;
BEGIN
  IF v_kind = 'organization_closed' THEN
    v_organization := NEW.id;
  ELSE
    v_organization := NEW.tenant_id;
    v_decided_at := NEW.cancel_at;
  END IF;

  INSERT INTO private.outside_journal_records (kind, subject_id, organization_id, recorded_at)
  SELECT k.kind, NEW.id, v_organization, COALESCE(v_decided_at, pg_catalog.clock_timestamp())
    FROM private.outside_journal_kinds AS k
   WHERE k.kind = v_kind
     -- A replay writes the record before it applies the decision.
     AND NOT EXISTS (
       SELECT 1 FROM private.outside_journal_records AS r
        WHERE (r.kind, r.subject_id) = (k.kind, NEW.id) AND NOT r.left_out
     );
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.outside_journal_record() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER outside_journal_organization_closed
  AFTER UPDATE OF status ON public.tenants
  FOR EACH ROW WHEN (NEW.status = 'closed' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION private.outside_journal_record('organization_closed');

CREATE TRIGGER outside_journal_monthly_gift_stopped
  AFTER UPDATE OF commitment_status ON public.recurring_groups
  FOR EACH ROW WHEN (NEW.commitment_status = 'stop_pending' AND NEW.cancel_kind = 'donor'
    AND OLD.commitment_status IS DISTINCT FROM NEW.commitment_status)
  EXECUTE FUNCTION private.outside_journal_record('monthly_gift_stopped');

CREATE FUNCTION private.outside_journal_holds_closing(p_tenant_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.outside_journal_records AS r
     WHERE r.kind = 'organization_closed' AND r.subject_id = p_tenant_id AND NOT r.left_out
  )
$$;
REVOKE ALL ON FUNCTION private.outside_journal_holds_closing(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The condition runs with the rights of the role that changes the status. That is
-- postgres: platform.set_tenant_status is the only command for it. service_role can
-- hold UPDATE on this table from the platform's default privileges, but not EXECUTE
-- here, so a direct status change by it now ends in "permission denied".
CREATE OR REPLACE TRIGGER require_settled_recurring_gifts
  BEFORE UPDATE OF status ON public.tenants
  FOR EACH ROW WHEN (NEW.status = 'closed' AND OLD.status IS DISTINCT FROM NEW.status
    AND NOT private.outside_journal_holds_closing(NEW.id))
  EXECUTE FUNCTION private.require_settled_recurring_gifts();

-- Applies one decision of the store to this database and says how it ended.
-- Every answer except waiting leaves the record here, at its position.
CREATE FUNCTION private.outside_journal_apply(
  p_position bigint, p_kind text, p_tenant_id uuid, p_subject_id uuid, p_recorded_at timestamptz,
  p_leave_out boolean
)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_status text;
  v_left_out boolean;
  v_request jsonb;
  g public.recurring_groups;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('organization_closed', 'monthly_gift_stopped') THEN
    RAISE EXCEPTION 'outside_journal_kind' USING ERRCODE = '22023',
      DETAIL = 'This database does not know this kind of decision.';
  END IF;

  SELECT r.left_out INTO v_left_out
    FROM private.outside_journal_records AS r
   WHERE r."position" = p_position AND (r.kind, r.subject_id) = (p_kind, p_subject_id);
  IF v_left_out THEN
    RETURN 'left_out';
  END IF;

  -- A closing in the journal comes after every stop in that organization, so
  -- the record is written first: the closing below then passes.
  BEGIN
    IF v_left_out IS NULL THEN
      UPDATE private.outside_journal_records
         SET "position" = p_position, recorded_at = p_recorded_at
       WHERE record_id = (
         SELECT min(r.record_id) FROM private.outside_journal_records AS r
          WHERE (r.kind, r.subject_id) = (p_kind, p_subject_id) AND r."position" IS NULL
       );
      IF NOT FOUND THEN
        INSERT INTO private.outside_journal_records (kind, subject_id, organization_id, recorded_at, "position")
        VALUES (p_kind, p_subject_id, p_tenant_id, p_recorded_at, p_position);
      END IF;
    END IF;

    SELECT t.status INTO v_status FROM public.tenants AS t WHERE t.id = p_tenant_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN 'missing';
    END IF;

    IF p_kind = 'monthly_gift_stopped' THEN
      SELECT * INTO g FROM public.recurring_groups AS x
       WHERE x.tenant_id = p_tenant_id AND x.id = p_subject_id
         FOR UPDATE;
      IF NOT FOUND THEN
        RETURN 'missing';
      END IF;
    END IF;

    -- A closed organization collects nothing, and nobody there can act on a gift.
    IF v_status = 'closed' OR g.commitment_status IN ('stop_pending', 'cancelled', 'not_started') THEN
      -- A stop whose request can't be sent or has failed is named in every run until it
      -- is sent again or the subscription has ended, so a lost list can be made again.
      -- Staff see the same states as a failed stop.
      RETURN CASE WHEN v_status <> 'closed' AND g.commitment_status = 'stop_pending' AND EXISTS (
        SELECT 1 FROM public.recurring_provider_ops AS o
         WHERE o.tenant_id = p_tenant_id AND o.group_id = g.id
           AND o.request_kind = 'cancel_subscription'
           AND o.status IN ('dead_letter', 'refused', 'abandoned', 'parked'))
        THEN 'unsent' ELSE 'held' END;
    END IF;

    IF p_leave_out THEN
      UPDATE private.outside_journal_records SET left_out = true WHERE "position" = p_position;
      RETURN 'left_out';
    END IF;

    IF p_kind = 'organization_closed' THEN
      UPDATE public.tenants SET status = 'closed', updated_at = pg_catalog.now() WHERE id = p_tenant_id;
      INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
      VALUES (p_tenant_id, NULL, 'tenant_status_changed', 'tenant', p_tenant_id::text,
        pg_catalog.jsonb_build_object('operator_user_id', NULL, 'tenant_id', p_tenant_id,
          'previous_status', v_status, 'new_status', 'closed',
          'reason', 'Closed again from the outside journal after a restore',
          'closed_at', p_recorded_at));
      RETURN 'applied';
    END IF;

    IF g.commitment_status = 'pending' THEN
      RAISE EXCEPTION 'recurring_cancel_unsendable' USING ERRCODE = '55000';
    END IF;
    v_request := private.queue_recurring_change(p_tenant_id, NULL, g.donor_id, g.id, g.commitment_revision,
      'outside-journal', 'cancel_subscription', '{}'::jsonb);
    -- Without a user the request gets no key digest. require_settled_recurring_gifts
    -- asks for one before it lets an organization close over a parked stop.
    UPDATE public.recurring_provider_ops
       SET key_digest = pg_catalog.encode(pg_catalog.sha256(
             pg_catalog.convert_to('outside-journal:' || p_position::text, 'UTF8')), 'hex')
     WHERE tenant_id = p_tenant_id AND id = (v_request ->> 'op_id')::uuid AND key_digest IS NULL;
    UPDATE public.recurring_groups SET cancel_at = p_recorded_at
     WHERE tenant_id = p_tenant_id AND id = g.id;
    RETURN CASE v_request ->> 'outcome' WHEN 'parked' THEN 'unsent' ELSE 'applied' END;
  -- The gift has no provider subscription yet, or its account can't take a stop.
  -- The second name stands for its whole class, a lock timeout (55P03) included.
  EXCEPTION WHEN no_data_found OR object_not_in_prerequisite_state THEN
    IF SQLSTATE NOT IN ('P0002', '55000') THEN
      RAISE;
    END IF;
    RETURN 'waiting';
  END;
END;
$$;
REVOKE ALL ON FUNCTION private.outside_journal_apply(bigint, text, uuid, uuid, timestamptz, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
