-- LOCK-REVIEWED: issue=AL-2586 People import is inactive, so the table of effects is empty while its four indexes are built.
-- EXPAND-EXCEPTION: The REVOKE on the sequence clears default grants of the identity column that this file creates. issue=AL-2586
-- AL-2586 (P30-R01). Somebody prepares an Import reversal. The database groups what the import changed
-- into corrections, the owner of people says for each one whether it is still as the import left it, and
-- this file stores the answer as items with counts. It writes nothing on a person. Confirming, running
-- and stopping come later. Their columns, states and turns are here, so that no later step has to
-- change a table that already holds rows.
--
-- Lock order: request, lease, organization, assignment, import, operation, attempt, then the two
-- switches of the Import reversal. Prepare takes no import slot and waits for none.
--
-- Recovery. A second run stops at CREATE FUNCTION tenant_guard.reversal_target (42723) and changes
-- nothing. This check is true after commit:
-- SELECT to_regclass('public.imports_migration_import_reversals') IS NOT NULL;
-- Down: rollback_20270357366973_al2586_prepare_reversal.sql, only before the first attempt.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- What an effect corrects. Effects with the same person and the same target are one correction. An
-- address that ended belongs to the address that was added for it.
CREATE FUNCTION tenant_guard.reversal_target(p_kind text, p_field_key text, p_item_id uuid, p_parent_id uuid)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_kind IN ('field_filled', 'field_replaced', 'field_cleared') THEN 'f/' || p_field_key
    WHEN p_kind = 'tags_changed' THEN 'tags'
    WHEN p_kind IN ('contact_added', 'contact_made_main') THEN 'c/' || p_item_id::text
    WHEN p_kind = 'address_added' THEN 'a/' || p_item_id::text
    WHEN p_kind = 'address_ended' THEN 'a/' || p_parent_id::text
    WHEN p_kind = 'mailbox_shared' THEN 'm/' || p_field_key
    WHEN p_kind IN ('person_created', 'person_unarchived') THEN 'person'
    ELSE p_kind || '/' || p_item_id::text END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_target(text, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_target(text, text, uuid, uuid) TO tenant_guard;

CREATE INDEX imports_migration_import_effects_target_idx
  ON public.imports_migration_import_effects (tenant_id, environment, import_id, record_id,
    (tenant_guard.reversal_target(kind, field_key, item_id, parent_id)) COLLATE "C", write_order DESC);
-- Whether the import added or restored a person. The index above only gives an order: the row rules of the table keep a function
-- out of an index condition, so a search for one target with it reads everything the import wrote on that person.
CREATE INDEX imports_migration_import_effects_person_idx
  ON public.imports_migration_import_effects (tenant_id, environment, import_id, record_id, write_order DESC)
  WHERE kind IN ('person_created', 'person_unarchived');
CREATE INDEX imports_migration_import_effects_order_idx
  ON public.imports_migration_import_effects (tenant_id, environment, import_id, write_order);
CREATE INDEX imports_migration_import_effects_members_idx
  ON public.imports_migration_import_effects (tenant_id, environment, import_id, parent_id, record_id)
  WHERE kind = 'household_linked';
CREATE INDEX imports_migration_import_effects_household_idx
  ON public.imports_migration_import_effects (tenant_id, environment, import_id, item_id)
  WHERE kind = 'household_created';

CREATE TABLE public.imports_migration_import_reversals (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  reversal_id uuid NOT NULL CHECK (reversal_id <> '00000000-0000-0000-0000-000000000000'),
  state text NOT NULL CHECK (state IN (
    'preparing', 'prepared', 'expired', 'running', 'stopping', 'stopped', 'failed', 'finished', 'finished_left')),
  version bigint NOT NULL CHECK (version > 0),
  source_revision integer NOT NULL CHECK (source_revision > 0),
  through_write bigint NOT NULL CHECK (through_write >= 0),
  prepared_by uuid NOT NULL CHECK (prepared_by <> '00000000-0000-0000-0000-000000000000'),
  prepare_profile uuid NOT NULL CHECK (prepare_profile <> '00000000-0000-0000-0000-000000000000'),
  prepare_assignment uuid NOT NULL CHECK (prepare_assignment <> '00000000-0000-0000-0000-000000000000'),
  requested_at timestamptz NOT NULL,
  prepared_at timestamptz,
  expires_at timestamptz,
  abandoned_at timestamptz,
  abandon_code text CHECK (abandon_code IN (
    'superseded', 'still_writing', 'window_closed', 'authority_lost', 'import_reversal_off', 'evidence_unavailable',
    'repeated_failure')),
  total bigint NOT NULL CHECK (total >= 0),
  effects bigint NOT NULL CHECK (effects >= 0),
  ready bigint NOT NULL CHECK (ready >= 0),
  owner_count bigint NOT NULL CHECK (owner_count >= 0),
  stays bigint NOT NULL CHECK (stays >= 0),
  restores bigint NOT NULL CHECK (restores >= 0),
  empties bigint NOT NULL CHECK (empties >= 0),
  removals bigint NOT NULL CHECK (removals >= 0),
  people bigint NOT NULL CHECK (people >= 0),
  households bigint NOT NULL CHECK (households >= 0),
  trashes bigint NOT NULL CHECK (trashes >= 0),
  revisions bigint NOT NULL CHECK (revisions >= 0),
  confirmed_at timestamptz,
  confirmed_by uuid CHECK (confirmed_by <> '00000000-0000-0000-0000-000000000000'),
  confirm_profile uuid CHECK (confirm_profile <> '00000000-0000-0000-0000-000000000000'),
  confirm_assignment uuid CHECK (confirm_assignment <> '00000000-0000-0000-0000-000000000000'),
  acting_user uuid NOT NULL CHECK (acting_user <> '00000000-0000-0000-0000-000000000000'),
  acting_profile uuid NOT NULL CHECK (acting_profile <> '00000000-0000-0000-0000-000000000000'),
  acting_assignment uuid NOT NULL CHECK (acting_assignment <> '00000000-0000-0000-0000-000000000000'),
  generation integer NOT NULL CHECK (generation > 0),
  next_chunk integer NOT NULL CHECK (next_chunk > 0),
  last_progress_at timestamptz NOT NULL,
  work_rank smallint NOT NULL CHECK (work_rank BETWEEN 0 AND 3),
  work_no bigint NOT NULL CHECK (work_no >= 0),
  examined bigint NOT NULL CHECK (examined >= 0),
  applied bigint NOT NULL CHECK (applied >= 0),
  skipped bigint NOT NULL CHECK (skipped >= 0),
  stopped_by uuid CHECK (stopped_by <> '00000000-0000-0000-0000-000000000000'),
  stop_requested_at timestamptz,
  stopped_at timestamptz,
  failed_at timestamptz,
  cause text CHECK (cause IN (
    'expired', 'window_closed', 'superseded', 'asked', 'authority_lost', 'organization_suspended',
    'import_reversal_off', 'switch_unknown', 'owner_unavailable', 'repeated_failure')),
  finished_at timestamptz,
  notice_accepted_at timestamptz,
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, reversal_id),
  CONSTRAINT imports_migration_import_reversals_work_key UNIQUE (tenant_id, environment, reversal_id),
  FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT,
  CONSTRAINT imports_migration_import_reversals_sums_check CHECK (
    total = ready + owner_count + stays AND effects >= total AND empties <= restores
    AND ready = restores + removals + people + households + trashes + revisions
    AND examined = applied + skipped AND examined <= ready),
  CONSTRAINT imports_migration_import_reversals_abandoned_check CHECK (
    (abandoned_at IS NULL) = (abandon_code IS NULL) AND (abandoned_at IS NULL OR state = 'preparing')
    AND (abandoned_at IS NULL OR abandoned_at >= requested_at)),
  CONSTRAINT imports_migration_import_reversals_prepared_check CHECK (
    (prepared_at IS NULL) = (expires_at IS NULL) AND (prepared_at IS NULL) = (state = 'preparing')
    AND (prepared_at IS NULL OR (prepared_at >= requested_at AND expires_at > prepared_at))),
  CONSTRAINT imports_migration_import_reversals_confirmed_check CHECK (
    (confirmed_at IS NULL) = (confirmed_by IS NULL) AND (confirmed_at IS NULL) = (confirm_profile IS NULL)
    AND (confirmed_at IS NULL) = (confirm_assignment IS NULL)
    AND (confirmed_at IS NULL) = (state IN ('preparing', 'prepared', 'expired'))
    AND (confirmed_at IS NULL) = (generation = 1)
    AND (confirmed_at IS NULL OR (confirmed_at >= prepared_at AND confirmed_at < expires_at))),
  CONSTRAINT imports_migration_import_reversals_work_check CHECK (
    confirmed_at IS NOT NULL
    OR (work_rank = 0 AND work_no = 0 AND examined = 0 AND acting_user = prepared_by
        AND acting_profile = prepare_profile AND acting_assignment = prepare_assignment)),
  CONSTRAINT imports_migration_import_reversals_interruption_check CHECK (
    (stopped_by IS NOT NULL) = (state IN ('stopping', 'stopped'))
    AND (stop_requested_at IS NOT NULL) = (state IN ('stopping', 'stopped'))
    AND (stopped_at IS NOT NULL) = (state = 'stopped')
    AND (failed_at IS NOT NULL) = (state = 'failed')
    AND (cause IS NOT NULL) = (state IN ('expired', 'stopping', 'stopped', 'failed'))
    AND (stopped_at IS NULL OR stopped_at >= stop_requested_at)
    AND (state <> 'expired' OR cause IN ('expired', 'window_closed', 'superseded'))
    AND (state NOT IN ('stopping', 'stopped', 'failed') OR cause NOT IN ('expired', 'window_closed', 'superseded'))),
  CONSTRAINT imports_migration_import_reversals_finished_check CHECK (
    (finished_at IS NOT NULL) = (state IN ('finished', 'finished_left'))
    AND (finished_at IS NULL OR (finished_at >= confirmed_at AND examined = ready))
    AND (finished_at IS NULL OR (state = 'finished') = (owner_count + stays + skipped = 0))
    AND (notice_accepted_at IS NULL OR (finished_at IS NOT NULL AND notice_accepted_at >= finished_at)))
);
-- One attempt that somebody may still confirm, and one confirmed attempt for good.
CREATE UNIQUE INDEX imports_migration_import_reversals_open_idx
  ON public.imports_migration_import_reversals (tenant_id, environment, import_id)
  WHERE state IN ('preparing', 'prepared') AND abandoned_at IS NULL;
CREATE UNIQUE INDEX imports_migration_import_reversals_confirmed_idx
  ON public.imports_migration_import_reversals (tenant_id, environment, import_id)
  WHERE confirmed_at IS NOT NULL;

CREATE TABLE public.imports_migration_reversal_items (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  reversal_id uuid NOT NULL,
  item_no bigint NOT NULL CHECK (item_no > 0),
  page_key uuid NOT NULL CHECK (page_key <> '00000000-0000-0000-0000-000000000000'),
  family text NOT NULL,
  bucket text NOT NULL CHECK (bucket IN ('now', 'owner', 'stays')),
  reason text NOT NULL,
  action text CHECK (action IN (
    'restore', 'remove', 'archive_person', 'archive_household', 'trash', 'private_revision')),
  empties boolean NOT NULL,
  work_rank smallint NOT NULL,
  covered integer NOT NULL CHECK (covered > 0),
  row_number integer CHECK (row_number > 0),
  ordinal smallint CHECK (ordinal > 0),
  external_id uuid CHECK (external_id <> '00000000-0000-0000-0000-000000000000'),
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, reversal_id, item_no),
  CONSTRAINT imports_migration_reversal_items_page_key
    UNIQUE (page_key, tenant_id, environment, import_id, reversal_id),
  FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, environment, import_id, reversal_id)
    REFERENCES public.imports_migration_import_reversals (tenant_id, environment, import_id, reversal_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, environment, import_id, row_number, ordinal)
    REFERENCES public.imports_migration_import_effects (tenant_id, environment, import_id, row_number, ordinal)
    ON DELETE RESTRICT,
  CONSTRAINT imports_migration_reversal_items_locator_check CHECK (
    (row_number IS NULL) = (ordinal IS NULL) AND (row_number IS NULL) <> (external_id IS NULL)
    AND (external_id IS NULL OR covered = 1)
    AND (row_number IS NOT NULL) = (family IN ('people', 'protections'))),
  CONSTRAINT imports_migration_reversal_items_fitting_action_check CHECK (
    (bucket = 'now') = (action IS NOT NULL)
    AND (NOT empties OR coalesce(action = 'restore', false))
    AND work_rank = CASE action WHEN 'archive_person' THEN 2 WHEN 'archive_household' THEN 3
                      ELSE CASE WHEN action IS NULL THEN 0 ELSE 1 END END),
  CONSTRAINT imports_migration_reversal_items_fitting_reason_check CHECK (coalesce(CASE family
    WHEN 'people' THEN CASE bucket
      WHEN 'now' THEN CASE reason
        WHEN 'last_write' THEN action = 'restore'
        WHEN 'unused' THEN action = 'remove'
        WHEN 'untouched' THEN action IN ('archive_person', 'archive_household') END
      WHEN 'stays' THEN reason IN (
        'edited', 'later_import', 'tags_changed', 'detail_changed', 'sent', 'confirmed', 'household_used',
        'member_remains', 'erased', 'merged', 'gift', 'draft_gift', 'pledge', 'recurring_gift', 'note', 'task',
        'file', 'relationship', 'consent', 'restriction_event', 'portal_account', 'staff_assignment',
        'decided_duplicate', 'activity') END
    WHEN 'protections' THEN bucket = 'stays' AND reason IN ('never_removed', 'evidence_kept')
    WHEN 'retired_designations' THEN bucket = 'stays' AND reason = 'kept_for_history'
    WHEN 'gift_batches' THEN bucket = 'owner' AND reason = 'batch'
    WHEN 'giving_history' THEN bucket = 'owner' AND reason = 'history'
    WHEN 'recurring_tail' THEN bucket = 'owner' AND reason = 'recurring'
    WHEN 'records' THEN bucket = 'owner' AND reason = 'correction_run'
    WHEN 'created_fields' THEN bucket = 'owner' AND reason = 'created_by_switch'
    WHEN 'website' THEN CASE bucket
      WHEN 'now' THEN reason IN ('trash', 'private_revision') AND action = reason
      WHEN 'stays' THEN reason IN ('edited', 'referenced', 'scheduled_or_candidate', 'released')
      WHEN 'owner' THEN reason = 'owner_correction' END
    END, false))
);
-- Only the primary key keeps the unpredicated (tenant_id, environment, import_id, reversal_id) prefix:
-- without statistics, PostgreSQL's own foreign-key check otherwise picks any other index with that prefix.
CREATE UNIQUE INDEX imports_migration_reversal_items_effect_key
  ON public.imports_migration_reversal_items (tenant_id, environment, import_id, row_number, ordinal, reversal_id)
  WHERE row_number IS NOT NULL;
CREATE UNIQUE INDEX imports_migration_reversal_items_external_key
  ON public.imports_migration_reversal_items (tenant_id, environment, import_id, reversal_id, family, external_id)
  WHERE external_id IS NOT NULL;
CREATE INDEX imports_migration_reversal_items_work_idx
  ON public.imports_migration_reversal_items
  (tenant_id, environment, import_id, reversal_id, work_rank, item_no)
  WHERE bucket = 'now';

CREATE TABLE public.imports_migration_reversal_outcomes (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  reversal_id uuid NOT NULL,
  item_no bigint NOT NULL,
  generation integer NOT NULL CHECK (generation > 1),
  chunk integer NOT NULL CHECK (chunk > 0),
  actor_id uuid NOT NULL CHECK (actor_id <> '00000000-0000-0000-0000-000000000000'),
  happened_at timestamptz NOT NULL,
  code text NOT NULL CHECK (code IN (
    'restored', 'removed', 'person_archived', 'household_archived', 'trashed', 'revised',
    'edited', 'later_import', 'tags_changed', 'detail_changed', 'sent', 'confirmed', 'household_used',
    'member_remains', 'erased', 'merged', 'gift', 'draft_gift', 'pledge', 'recurring_gift', 'note', 'task',
    'file', 'relationship', 'consent', 'restriction_event', 'portal_account', 'staff_assignment',
    'decided_duplicate', 'activity', 'referenced', 'scheduled_or_candidate', 'released')),
  receipt_id uuid CHECK (receipt_id <> '00000000-0000-0000-0000-000000000000'),
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, reversal_id, item_no),
  FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, environment, import_id, reversal_id, item_no)
    REFERENCES public.imports_migration_reversal_items (tenant_id, environment, import_id, reversal_id, item_no)
    ON DELETE RESTRICT,
  CONSTRAINT imports_migration_reversal_outcomes_receipt_check CHECK (
    (receipt_id IS NOT NULL) = (code IN (
      'restored', 'removed', 'person_archived', 'household_archived', 'trashed', 'revised')))
);
-- Only the primary key leads with (tenant_id, environment, import_id, reversal_id), so item_no lookups
-- never tie with chunk_idx when table statistics are absent.
CREATE INDEX imports_migration_reversal_outcomes_chunk_idx
  ON public.imports_migration_reversal_outcomes
  (generation, chunk, tenant_id, environment, import_id, reversal_id);
CREATE UNIQUE INDEX imports_migration_reversal_outcomes_receipt_idx
  ON public.imports_migration_reversal_outcomes (tenant_id, environment, receipt_id) WHERE receipt_id IS NOT NULL;

CREATE TABLE public.imports_migration_reversal_steps (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  reversal_id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  step text NOT NULL CHECK (step IN (
    'prepare', 'joined', 'prepared', 'abandoned', 'expired', 'confirm', 'queued', 'start', 'pause', 'stop',
    'stopped', 'resume', 'failed', 'finish')),
  actor_id uuid NOT NULL CHECK (actor_id <> '00000000-0000-0000-0000-000000000000'),
  at timestamptz NOT NULL,
  generation integer NOT NULL CHECK (generation > 0),
  version bigint NOT NULL CHECK (version > 0),
  cause text CHECK (cause IN (
    'expired', 'window_closed', 'superseded', 'still_writing', 'asked', 'authority_lost', 'organization_suspended',
    'import_reversal_off', 'switch_unknown', 'owner_unavailable', 'evidence_unavailable', 'repeated_failure')),
  operation_id uuid CHECK (operation_id <> '00000000-0000-0000-0000-000000000000'),
  expected_version bigint CHECK (expected_version > 0),
  expected_import_revision integer CHECK (expected_import_revision > 0),
  result text NOT NULL CHECK (result IN (
    'preparing', 'prepared', 'abandoned', 'expired', 'queued', 'running', 'paused', 'stopping', 'stopped',
    'failed', 'finished', 'finished_left')),
  requested_reversal_id uuid CHECK (requested_reversal_id <> '00000000-0000-0000-0000-000000000000'),
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, reversal_id, seq),
  FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, environment, import_id, reversal_id)
    REFERENCES public.imports_migration_import_reversals (tenant_id, environment, import_id, reversal_id) ON DELETE RESTRICT,
  CONSTRAINT imports_migration_reversal_steps_operation_check CHECK (
    (operation_id IS NOT NULL OR step NOT IN ('prepare', 'joined', 'confirm', 'resume'))
    AND (operation_id IS NULL OR step IN ('prepare', 'joined', 'confirm', 'stop', 'stopped', 'resume'))
    AND (operation_id IS NULL) = (expected_import_revision IS NULL)
    AND (operation_id IS NOT NULL OR (expected_version IS NULL AND requested_reversal_id IS NULL))
    AND (step NOT IN ('prepare', 'joined') OR (expected_version IS NULL AND requested_reversal_id IS NULL))
    AND (cause IS NOT NULL OR step NOT IN ('abandoned', 'expired', 'pause', 'failed'))
    AND (cause IS NULL OR step IN ('abandoned', 'expired', 'pause', 'stop', 'stopped', 'failed')))
);
CREATE UNIQUE INDEX imports_migration_reversal_steps_operation_idx
  ON public.imports_migration_reversal_steps (tenant_id, environment, operation_id)
  WHERE operation_id IS NOT NULL;
CREATE INDEX imports_migration_reversal_steps_time_idx
  ON public.imports_migration_reversal_steps (tenant_id, environment, import_id, at, seq);

CREATE TABLE public.imports_migration_job_turns (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  job_id uuid NOT NULL CHECK (job_id <> '00000000-0000-0000-0000-000000000000'),
  turn_no integer NOT NULL CHECK (turn_no > 0),
  kind text NOT NULL CHECK (kind = 'import_reversal'),
  generation integer NOT NULL CHECK (generation >= 2),
  first_chunk integer NOT NULL CHECK (first_chunk > 0),
  actor_profile uuid NOT NULL CHECK (actor_profile <> '00000000-0000-0000-0000-000000000000'),
  confirmed_user uuid NOT NULL CHECK (confirmed_user <> '00000000-0000-0000-0000-000000000000'),
  queued_at timestamptz NOT NULL,
  started_at timestamptz,
  released_at timestamptz,
  release_code text CHECK (release_code IN ('paused', 'stopped', 'failed', 'finished', 'finished_left')),
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, job_id, turn_no),
  CONSTRAINT imports_migration_job_turns_job_key UNIQUE (tenant_id, environment, job_id, turn_no),
  FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT,
  CONSTRAINT imports_migration_job_turns_times_check CHECK (
    (released_at IS NULL) = (release_code IS NULL)
    AND (started_at IS NULL OR started_at >= queued_at)
    AND (released_at IS NULL OR released_at >= coalesce(started_at, queued_at)))
);
CREATE UNIQUE INDEX imports_migration_job_turns_first_idx
  ON public.imports_migration_job_turns (tenant_id, environment, import_id) WHERE turn_no = 1;
CREATE UNIQUE INDEX imports_migration_job_turns_open_idx
  ON public.imports_migration_job_turns (tenant_id, environment, import_id) WHERE released_at IS NULL;
CREATE UNIQUE INDEX imports_migration_job_turns_active_idx
  ON public.imports_migration_job_turns (tenant_id, environment) WHERE started_at IS NOT NULL AND released_at IS NULL;
CREATE INDEX imports_migration_job_turns_queue_idx
  ON public.imports_migration_job_turns (tenant_id, environment, queued_at, job_id) WHERE released_at IS NULL;

COMMENT ON TABLE public.imports_migration_import_reversals IS
  'Each attempt to take back what an import changed, its counts and how far it got (AL-2586). Holds no value. tenant_guard grants: SELECT, INSERT, UPDATE on public.imports_migration_import_reversals';
ALTER TABLE public.imports_migration_import_reversals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_import_reversals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_import_reversals FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.imports_migration_import_reversals TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_import_reversals
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_import_reversals_no_mutate
  BEFORE DELETE ON public.imports_migration_import_reversals
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_import_reversals ENABLE ALWAYS TRIGGER imports_migration_import_reversals_no_mutate;
CREATE TRIGGER imports_migration_import_reversals_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_import_reversals
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_import_reversals ENABLE ALWAYS TRIGGER imports_migration_import_reversals_no_truncate;

COMMENT ON TABLE public.imports_migration_reversal_items IS
  'The corrections of one attempt in the order of preparation, by IDs and codes only (AL-2586). tenant_guard grants: SELECT, INSERT on public.imports_migration_reversal_items';
ALTER TABLE public.imports_migration_reversal_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_reversal_items FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_reversal_items FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_reversal_items TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_reversal_items
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_reversal_items_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_reversal_items
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_reversal_items ENABLE ALWAYS TRIGGER imports_migration_reversal_items_no_mutate;
CREATE TRIGGER imports_migration_reversal_items_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_reversal_items
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_reversal_items ENABLE ALWAYS TRIGGER imports_migration_reversal_items_no_truncate;

COMMENT ON TABLE public.imports_migration_reversal_outcomes IS
  'What became of each correction that was to be made (AL-2586). Nothing writes it before an Import reversal can run. tenant_guard grants: SELECT, INSERT on public.imports_migration_reversal_outcomes';
ALTER TABLE public.imports_migration_reversal_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_reversal_outcomes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_reversal_outcomes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_reversal_outcomes TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_reversal_outcomes
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_reversal_outcomes_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_reversal_outcomes
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_reversal_outcomes ENABLE ALWAYS TRIGGER imports_migration_reversal_outcomes_no_mutate;
CREATE TRIGGER imports_migration_reversal_outcomes_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_reversal_outcomes
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_reversal_outcomes ENABLE ALWAYS TRIGGER imports_migration_reversal_outcomes_no_truncate;

COMMENT ON TABLE public.imports_migration_reversal_steps IS
  'Who asked for what and how an attempt moved on, kept as its history (AL-2586). tenant_guard grants: SELECT, INSERT on public.imports_migration_reversal_steps';
ALTER TABLE public.imports_migration_reversal_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_reversal_steps FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_reversal_steps FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.imports_migration_reversal_steps_seq_seq FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_reversal_steps TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_reversal_steps
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_reversal_steps_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_reversal_steps
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_reversal_steps ENABLE ALWAYS TRIGGER imports_migration_reversal_steps_no_mutate;
CREATE TRIGGER imports_migration_reversal_steps_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_reversal_steps
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_reversal_steps ENABLE ALWAYS TRIGGER imports_migration_reversal_steps_no_truncate;

COMMENT ON TABLE public.imports_migration_job_turns IS
  'When a job of an import waits for, holds and gives back the one place of its ministry (AL-2586). Nothing writes it before an Import reversal can run. tenant_guard grants: SELECT, INSERT, UPDATE on public.imports_migration_job_turns';
ALTER TABLE public.imports_migration_job_turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_job_turns FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_job_turns FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.imports_migration_job_turns TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_job_turns
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_job_turns_no_mutate
  BEFORE DELETE ON public.imports_migration_job_turns
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_job_turns ENABLE ALWAYS TRIGGER imports_migration_job_turns_no_mutate;
CREATE TRIGGER imports_migration_job_turns_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_job_turns
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_job_turns ENABLE ALWAYS TRIGGER imports_migration_job_turns_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT f.name, k.field_key, s.surface, false, false, false,
       (CASE WHEN k.field_key IN ('state', 'generation') THEN 'public' WHEN k.field_key IN ('failed_at', 'action') THEN 'financial'
             WHEN k.field_key = 'reason' THEN 'care' ELSE 'internal' END)::public.field_sensitivity_category
  FROM (VALUES
    ('imports_migration_import_reversals', ARRAY['tenant_id', 'environment', 'import_id', 'reversal_id', 'state',
      'version', 'source_revision', 'through_write', 'prepared_by', 'prepare_profile', 'prepare_assignment',
      'requested_at', 'prepared_at', 'expires_at', 'abandoned_at', 'abandon_code', 'total', 'effects', 'ready',
      'owner_count', 'stays', 'restores', 'empties', 'removals', 'people', 'households', 'trashes', 'revisions',
      'confirmed_at', 'confirmed_by', 'confirm_profile', 'confirm_assignment', 'acting_user', 'acting_profile',
      'acting_assignment', 'generation', 'next_chunk', 'last_progress_at', 'work_rank', 'work_no', 'examined',
      'applied', 'skipped', 'stopped_by', 'stop_requested_at', 'stopped_at', 'failed_at', 'cause', 'finished_at',
      'notice_accepted_at', 'retention_class']),
    ('imports_migration_reversal_items', ARRAY['tenant_id', 'environment', 'import_id', 'reversal_id', 'item_no',
      'page_key', 'family', 'bucket', 'reason', 'action', 'empties', 'work_rank', 'covered', 'row_number', 'ordinal',
      'external_id', 'retention_class']),
    ('imports_migration_reversal_outcomes', ARRAY['tenant_id', 'environment', 'import_id', 'reversal_id', 'item_no',
      'generation', 'chunk', 'actor_id', 'happened_at', 'code', 'receipt_id', 'retention_class']),
    ('imports_migration_reversal_steps', ARRAY['tenant_id', 'environment', 'import_id', 'reversal_id', 'seq', 'step',
      'actor_id', 'at', 'generation', 'version', 'cause', 'operation_id', 'expected_version',
      'expected_import_revision', 'result', 'requested_reversal_id', 'retention_class']),
    ('imports_migration_job_turns', ARRAY['tenant_id', 'environment', 'import_id', 'job_id', 'turn_no', 'kind',
      'generation', 'first_chunk', 'actor_profile', 'confirmed_user', 'queued_at', 'started_at', 'released_at',
      'release_code', 'retention_class'])
  ) AS f(name, keys)
 CROSS JOIN LATERAL pg_catalog.unnest(f.keys) AS k(field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control','donor','missionary','public','export']) AS s(surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

-- Holds the graph of an attempt. Each change raises the version by one and touches only what that step
-- may touch. Counts are taken from the stored items and outcomes, never from the writer.
CREATE FUNCTION private.guard_import_reversal()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_counts text[] := ARRAY['total', 'effects', 'ready', 'owner_count', 'stays', 'restores', 'empties', 'removals',
                           'people', 'households', 'trashes', 'revisions'];
  v_work text[] := ARRAY['work_rank', 'work_no', 'examined', 'applied', 'skipped'];
  v_progress text[] := ARRAY['next_chunk', 'last_progress_at'];
  v_changed text[];
  v_allowed text[];
  v_move text;
  v_deadline timestamptz;
  v_new record;
  v_fits boolean := true;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF (NEW.state = 'preparing' AND NEW.version = 1 AND NEW.generation = 1 AND NEW.next_chunk = 1
        AND NEW.total = 0 AND NEW.effects = 0 AND NEW.empties = 0 AND NEW.abandoned_at IS NULL
        AND NEW.last_progress_at = NEW.requested_at) IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: an attempt starts empty and preparing' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  SELECT coalesce(pg_catalog.array_agg(n.key), ARRAY[]::text[]) INTO v_changed
    FROM pg_catalog.jsonb_each(pg_catalog.to_jsonb(NEW)) AS n
    JOIN pg_catalog.jsonb_each(pg_catalog.to_jsonb(OLD)) AS o ON o.key = n.key
   WHERE n.value <> o.value;

  v_move := CASE WHEN NEW.state = 'preparing' AND NEW.abandoned_at IS NOT NULL THEN OLD.state || '>abandoned'
                 ELSE OLD.state || '>' || NEW.state END;
  v_allowed := CASE
    WHEN OLD.abandoned_at IS NOT NULL THEN NULL
    WHEN v_move = 'preparing>preparing' THEN v_counts || v_progress
    WHEN v_move = 'preparing>prepared' THEN v_counts || v_progress || ARRAY['state', 'prepared_at', 'expires_at']
    WHEN v_move = 'preparing>abandoned' THEN ARRAY['abandoned_at', 'abandon_code']
    WHEN v_move = 'prepared>expired' THEN ARRAY['state', 'cause']
    WHEN v_move = 'prepared>running' THEN v_progress || ARRAY[
      'state', 'confirmed_at', 'confirmed_by', 'confirm_profile', 'confirm_assignment',
      'acting_user', 'acting_profile', 'acting_assignment', 'generation']
    WHEN v_move = 'running>running' THEN v_work || v_progress
    WHEN v_move = 'running>stopping' THEN ARRAY['state', 'stopped_by', 'stop_requested_at', 'cause']
    WHEN v_move = 'running>failed' THEN ARRAY['state', 'failed_at', 'cause']
    WHEN v_move IN ('running>finished', 'running>finished_left') THEN v_work || v_progress || ARRAY['state', 'finished_at']
    WHEN v_move = 'stopping>stopped' THEN ARRAY['state', 'stopped_at']
    WHEN v_move IN ('stopped>running', 'failed>running') THEN v_progress || ARRAY[
      'state', 'acting_user', 'acting_profile', 'acting_assignment', 'generation',
      'stopped_by', 'stop_requested_at', 'stopped_at', 'failed_at', 'cause']
    WHEN v_move IN ('finished>finished', 'finished_left>finished_left') AND OLD.notice_accepted_at IS NULL
      THEN ARRAY['notice_accepted_at'] END;

  IF v_allowed IS NULL OR NEW.version <> OLD.version + 1 OR NEW.last_progress_at < OLD.last_progress_at
     OR (v_changed <@ (v_allowed || ARRAY['version'])) IS NOT TRUE OR pg_catalog.cardinality(v_changed) < 2 THEN
    RAISE EXCEPTION 'imports: the attempt cannot change like this' USING ERRCODE = '23514';
  END IF;

  IF v_move IN ('preparing>preparing', 'preparing>prepared') THEN
    SELECT pg_catalog.count(*) AS total, coalesce(pg_catalog.sum(i.covered), 0) AS effects,
           coalesce(pg_catalog.max(i.item_no), OLD.total) AS last,
           pg_catalog.count(*) FILTER (WHERE i.bucket = 'now') AS ready,
           pg_catalog.count(*) FILTER (WHERE i.bucket = 'owner') AS owner_count,
           pg_catalog.count(*) FILTER (WHERE i.bucket = 'stays') AS stays,
           pg_catalog.count(*) FILTER (WHERE i.action = 'restore') AS restores,
           pg_catalog.count(*) FILTER (WHERE i.empties) AS empties,
           pg_catalog.count(*) FILTER (WHERE i.action = 'remove') AS removals,
           pg_catalog.count(*) FILTER (WHERE i.action = 'archive_person') AS people,
           pg_catalog.count(*) FILTER (WHERE i.action = 'archive_household') AS households,
           pg_catalog.count(*) FILTER (WHERE i.action = 'trash') AS trashes,
           pg_catalog.count(*) FILTER (WHERE i.action = 'private_revision') AS revisions
      INTO v_new
      FROM public.imports_migration_reversal_items AS i
     WHERE i.tenant_id = NEW.tenant_id AND i.environment = NEW.environment AND i.import_id = NEW.import_id
       AND i.reversal_id = NEW.reversal_id AND i.item_no > OLD.total;
    v_fits := NEW.next_chunk = OLD.next_chunk + 1 AND v_new.last = NEW.total
      AND (v_move = 'preparing>prepared' OR v_new.total > 0)
      AND (NEW.total - OLD.total, NEW.effects - OLD.effects, NEW.ready - OLD.ready, NEW.owner_count - OLD.owner_count,
           NEW.stays - OLD.stays, NEW.restores - OLD.restores, NEW.empties - OLD.empties, NEW.removals - OLD.removals,
           NEW.people - OLD.people, NEW.households - OLD.households, NEW.trashes - OLD.trashes,
           NEW.revisions - OLD.revisions)
        = (v_new.total, v_new.effects, v_new.ready, v_new.owner_count, v_new.stays, v_new.restores, v_new.empties,
           v_new.removals, v_new.people, v_new.households, v_new.trashes, v_new.revisions);
    IF v_fits AND v_move = 'preparing>prepared' THEN
      SELECT p.reversal_deadline INTO v_deadline
        FROM public.imports_migration_imports AS p
       WHERE p.tenant_id = NEW.tenant_id AND p.environment = NEW.environment AND p.id = NEW.import_id;
      v_fits := NEW.expires_at = LEAST(NEW.prepared_at + interval '24 hours', v_deadline) AND v_deadline IS NOT NULL;
    END IF;
  ELSIF v_move = 'prepared>running' THEN
    v_fits := NEW.generation = 2 AND NEW.next_chunk = 1 AND NEW.acting_user = NEW.confirmed_by
      AND NEW.acting_profile = NEW.confirm_profile AND NEW.acting_assignment = NEW.confirm_assignment;
  ELSIF v_move IN ('stopped>running', 'failed>running') THEN
    v_fits := NEW.generation = OLD.generation + 1 AND NEW.next_chunk = 1;
  ELSIF v_move IN ('running>running', 'running>finished', 'running>finished_left') THEN
    IF v_changed && (v_work || ARRAY['next_chunk']) OR v_move = 'running>running' THEN
      SELECT pg_catalog.count(*) AS examined, pg_catalog.count(o.receipt_id) AS applied INTO v_new
        FROM public.imports_migration_reversal_outcomes AS o
       WHERE o.tenant_id = NEW.tenant_id AND o.environment = NEW.environment AND o.import_id = NEW.import_id
         AND o.reversal_id = NEW.reversal_id AND o.generation = OLD.generation AND o.chunk = OLD.next_chunk;
      v_fits := NEW.next_chunk = OLD.next_chunk + 1 AND v_new.examined > 0
        AND NEW.examined - OLD.examined = v_new.examined AND NEW.applied - OLD.applied = v_new.applied
        AND (NEW.work_rank, NEW.work_no) >= (OLD.work_rank, OLD.work_no);
    END IF;
  END IF;

  IF v_fits IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: the attempt does not fit its stored work' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.guard_import_reversal() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER imports_migration_import_reversals_guard
  BEFORE INSERT OR UPDATE ON public.imports_migration_import_reversals
  FOR EACH ROW EXECUTE FUNCTION private.guard_import_reversal();
ALTER TABLE public.imports_migration_import_reversals ENABLE ALWAYS TRIGGER imports_migration_import_reversals_guard;
CREATE TRIGGER imports_migration_import_reversals_forward_only
  AFTER UPDATE ON public.imports_migration_import_reversals
  FOR EACH ROW EXECUTE FUNCTION private.imports_migration_forward_only(
    'state',
    '{"states": ["preparing", "prepared", "expired", "running", "stopping", "stopped", "failed", "finished", "finished_left"], "forward": ["preparing>prepared", "prepared>expired", "prepared>running", "running>stopping", "running>failed", "running>finished", "running>finished_left", "stopping>stopped"], "exceptions": ["stopped>running", "failed>running"], "terminal": ["expired", "finished", "finished_left"]}'
  );
ALTER TABLE public.imports_migration_import_reversals
  ENABLE ALWAYS TRIGGER imports_migration_import_reversals_forward_only;

-- An outcome belongs to a correction that was to be made, and to the chunk that runs now. The item is read
-- by its primary key without filtering by bucket, so the plan never falls back to the work index without stats.
CREATE FUNCTION private.guard_reversal_outcome()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_item record;
  v_fits boolean;
BEGIN
  SELECT i.bucket, i.action, i.family
    INTO v_item
    FROM public.imports_migration_reversal_items AS i
   WHERE i.tenant_id = NEW.tenant_id AND i.environment = NEW.environment AND i.import_id = NEW.import_id
     AND i.reversal_id = NEW.reversal_id AND i.item_no BETWEEN NEW.item_no AND NEW.item_no
   ORDER BY i.item_no LIMIT 1;

  v_fits := FOUND AND v_item.bucket = 'now' AND CASE NEW.code
      WHEN 'restored' THEN v_item.action = 'restore'
      WHEN 'removed' THEN v_item.action = 'remove'
      WHEN 'person_archived' THEN v_item.action = 'archive_person'
      WHEN 'household_archived' THEN v_item.action = 'archive_household'
      WHEN 'trashed' THEN v_item.action = 'trash'
      WHEN 'revised' THEN v_item.action = 'private_revision'
      WHEN 'edited' THEN true
      WHEN 'referenced' THEN v_item.family = 'website'
      WHEN 'scheduled_or_candidate' THEN v_item.family = 'website'
      WHEN 'released' THEN v_item.family = 'website'
      ELSE v_item.family = 'people' END
    AND EXISTS (
      SELECT FROM public.imports_migration_import_reversals AS a
       WHERE a.tenant_id = NEW.tenant_id AND a.environment = NEW.environment AND a.import_id = NEW.import_id
         AND a.reversal_id = NEW.reversal_id AND a.state = 'running' AND a.generation = NEW.generation
         AND a.next_chunk = NEW.chunk AND a.acting_user = NEW.actor_id);

  IF v_fits IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: the outcome does not fit its correction' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.guard_reversal_outcome() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER imports_migration_reversal_outcomes_guard
  BEFORE INSERT ON public.imports_migration_reversal_outcomes
  FOR EACH ROW EXECUTE FUNCTION private.guard_reversal_outcome();
ALTER TABLE public.imports_migration_reversal_outcomes ENABLE ALWAYS TRIGGER imports_migration_reversal_outcomes_guard;

-- A turn waits, runs and is given back. Who waits again gets the next number.
CREATE FUNCTION private.guard_job_turn()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_changed text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF (NEW.started_at IS NULL AND NEW.released_at IS NULL AND NEW.turn_no = 1 + coalesce((
          SELECT pg_catalog.max(t.turn_no) FROM public.imports_migration_job_turns AS t
           WHERE t.tenant_id = NEW.tenant_id AND t.environment = NEW.environment AND t.import_id = NEW.import_id
             AND t.job_id = NEW.job_id), 0)) IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: a turn starts by waiting, under the next number' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  SELECT coalesce(pg_catalog.array_agg(n.key ORDER BY n.key), ARRAY[]::text[]) INTO v_changed
    FROM pg_catalog.jsonb_each(pg_catalog.to_jsonb(NEW)) AS n
    JOIN pg_catalog.jsonb_each(pg_catalog.to_jsonb(OLD)) AS o ON o.key = n.key
   WHERE n.value <> o.value;

  IF (OLD.released_at IS NULL AND (
        (v_changed = ARRAY['started_at'] AND OLD.started_at IS NULL)
        OR (v_changed @> ARRAY['release_code', 'released_at'] AND pg_catalog.cardinality(v_changed) = 2
            AND NEW.released_at IS NOT NULL))) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a turn cannot change like this' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.guard_job_turn() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER imports_migration_job_turns_guard
  BEFORE INSERT OR UPDATE ON public.imports_migration_job_turns
  FOR EACH ROW EXECUTE FUNCTION private.guard_job_turn();
ALTER TABLE public.imports_migration_job_turns ENABLE ALWAYS TRIGGER imports_migration_job_turns_guard;

-- PostgreSQL itself looks up the effect of every new correction, for the foreign key. Without statistics it takes
-- any index and reads the whole import for each line. One ANALYZE ends that, also when it is old afterwards, but
-- only with the statistics about the columns of an import together (20270357366972). Those of a handful of rows
-- mislead it, too: the number of imports is then stored as a share of the rows, below zero, and grows with the
-- table. tenant_guard may not analyse a table, its owner may.
CREATE FUNCTION private.analyze_import_effects_once()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_stats AS s
                  WHERE s.schemaname = 'public' AND s.tablename = 'imports_migration_import_effects'
                    AND s.attname = 'import_id' AND s.n_distinct > 0)
     OR NOT EXISTS (SELECT FROM pg_catalog.pg_stats_ext AS x
                     WHERE x.schemaname = 'public' AND x.tablename = 'imports_migration_import_effects'
                       AND x.dependencies IS NOT NULL) THEN
    ANALYZE (SKIP_LOCKED) public.imports_migration_import_effects
      (tenant_id, environment, import_id, row_number, ordinal, kind, record_id, field_key, item_id, parent_id, write_order);
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION private.analyze_import_effects_once() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.analyze_import_effects_once() TO tenant_guard;

-- The Import reversal is on unless this ministry or everybody was switched off. Whoever acts on the
-- answer holds both switch locks first, in the order of the command that moves a switch.
CREATE FUNCTION tenant_guard.reversal_is_on(p_tenant_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT coalesce((
           SELECT s.is_on
             FROM public.imports_migration_switch_changes AS s
            WHERE s.tenant_id = p_tenant_id AND s.environment = private.imports_environment()
              AND s.target = 'import_reversal'
            ORDER BY s.revision DESC LIMIT 1), true)
     AND coalesce((private.imports_reversal_everywhere() ->> 'is_on')::boolean, false);
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_is_on(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_is_on(uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.hold_reversal_switches(p_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('imports_switch:every_ministry', 0));
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('imports_switch:' || p_tenant_id::text, 0));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.hold_reversal_switches(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_reversal_switches(uuid) TO tenant_guard;

-- Something may still write for this import: its own rows, a review of held rows or the filing of duplicates.
CREATE FUNCTION tenant_guard.import_still_writes(p_import public.imports_migration_imports)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT p_import.finished_at IS NULL
      OR EXISTS (
           SELECT FROM public.imports_migration_held_rows AS h
            WHERE h.tenant_id = p_import.tenant_id AND h.environment = p_import.environment
              AND h.import_id = p_import.id AND h.state = 'held'
              AND h.review_request_id IS NOT NULL AND h.review_code IS NULL)
      OR tenant_guard.import_still_files_duplicates(p_import.tenant_id, p_import.id);
$function$;
REVOKE ALL ON FUNCTION tenant_guard.import_still_writes(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_still_writes(public.imports_migration_imports) TO tenant_guard;

-- Every row that wrote says how many effects it stored, and exactly those are there. A write whose
-- answer never came has no such number, so nobody can say what this import changed.
CREATE FUNCTION tenant_guard.reversal_evidence_fits(p_import public.imports_migration_imports)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH said AS (
    SELECT o.row_number, 'import'::text AS written_in, o.captured_effects
      FROM public.imports_migration_row_outcomes AS o
     WHERE o.tenant_id = p_import.tenant_id AND o.environment = p_import.environment AND o.import_id = p_import.id
    UNION ALL
    SELECT r.row_number, 'held_review'::text, r.captured_effects
      FROM public.imports_migration_held_reviews AS r
     WHERE r.tenant_id = p_import.tenant_id AND r.environment = p_import.environment AND r.import_id = p_import.id
       AND r.decision = 'bring_in'
  ), stored AS (
    SELECT e.row_number, e.written_in, pg_catalog.count(*) AS effects,
           pg_catalog.count(*) FILTER (WHERE e.kind IN (
             'field_filled', 'field_replaced', 'field_cleared', 'tags_changed', 'contact_made_main',
             'address_ended')) AS earlier
      FROM public.imports_migration_import_effects AS e
     WHERE e.tenant_id = p_import.tenant_id AND e.environment = p_import.environment AND e.import_id = p_import.id
     GROUP BY e.row_number, e.written_in
  ), compared AS (
    SELECT pg_catalog.count(*) FILTER (WHERE s.captured_effects IS DISTINCT FROM coalesce(e.effects, 0)) AS wrong,
           coalesce(pg_catalog.sum(e.earlier), 0) AS earlier
      FROM said AS s
      FULL JOIN stored AS e ON e.row_number = s.row_number AND e.written_in = s.written_in
  )
  SELECT p_import.no_result_count + p_import.partly_saved_count = 0
     AND p_import.importing_stopped IS DISTINCT FROM 'write_not_confirmed'
     AND c.wrong = 0
     AND c.earlier = (
       SELECT pg_catalog.count(*)
         FROM public.imports_migration_reversal_prior_values AS p
        WHERE p.tenant_id = p_import.tenant_id AND p.environment = p_import.environment AND p.import_id = p_import.id)
    FROM compared AS c;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_evidence_fits(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_evidence_fits(public.imports_migration_imports) TO tenant_guard;

-- Why an attempt that nobody confirmed no longer counts at this moment, or null. Only still_writing can go away
-- again: a prepared page counts once more when what the import still had to do has changed nothing.
CREATE FUNCTION tenant_guard.reversal_closed(p_attempt public.imports_migration_import_reversals, p_import public.imports_migration_imports, p_now timestamptz)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET enable_sort TO 'off'
 SET jit TO 'off'
AS $function$
  SELECT CASE
    WHEN p_now >= p_import.reversal_deadline THEN 'window_closed'
    WHEN p_now >= p_attempt.expires_at THEN 'expired'
    WHEN p_import.reversal_deadline IS NULL
         OR EXISTS (
           SELECT FROM public.imports_migration_import_steps AS s
            WHERE s.tenant_id = p_import.tenant_id AND s.environment = p_import.environment
              AND s.import_id = p_import.id AND s.revision > p_attempt.source_revision AND s.step = 'import_resumed')
         OR (
           SELECT e.write_order
             FROM public.imports_migration_import_effects AS e
            WHERE e.tenant_id = p_import.tenant_id AND e.environment = p_import.environment
              AND e.import_id = p_import.id
            ORDER BY e.write_order DESC LIMIT 1) > p_attempt.through_write THEN 'superseded'
    WHEN tenant_guard.import_still_writes(p_import) THEN 'still_writing' END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_closed(public.imports_migration_import_reversals, public.imports_migration_imports, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_closed(public.imports_migration_import_reversals, public.imports_migration_imports, timestamptz)
  TO tenant_guard;

-- What a code means for a target. No bucket: the code does not fit.
CREATE FUNCTION tenant_guard.reversal_decision(p_target text, p_code text, OUT family text, OUT bucket text, OUT action text, OUT work_rank smallint)
 RETURNS record
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN p_target = 'kept' THEN 'protections' ELSE 'people' END,
         d.bucket,
         CASE WHEN d.bucket = 'now' THEN d.action END,
         CASE WHEN d.bucket = 'now' THEN d.work_rank ELSE 0 END::smallint
    FROM (
      SELECT t.action, t.work_rank,
             CASE
               WHEN p_code = t.passes THEN 'now'
               WHEN p_target = 'kept' THEN CASE WHEN p_code IN ('never_removed', 'evidence_kept') THEN 'stays' END
               WHEN p_code IN ('erased', 'merged', 'edited', 'later_import') THEN 'stays'
               WHEN CASE p_code
                      WHEN 'tags_changed' THEN p_target = 'tags'
                      WHEN 'detail_changed' THEN p_target IN ('contact', 'address', 'mailbox', 'list', 'link')
                      WHEN 'sent' THEN p_target IN ('contact', 'address', 'mailbox', 'list', 'link', 'person', 'household')
                      WHEN 'confirmed' THEN p_target = 'list'
                      WHEN 'household_used' THEN p_target IN ('household', 'link')
                      WHEN 'member_remains' THEN p_target = 'household'
                      ELSE p_target IN ('person', 'household') AND p_code IN (
                        'gift', 'draft_gift', 'pledge', 'recurring_gift', 'note', 'task', 'file', 'relationship',
                        'consent', 'restriction_event', 'portal_account', 'staff_assignment', 'decided_duplicate',
                        'activity') END THEN 'stays' END AS bucket
        FROM (VALUES
          ('field', 'last_write', 'restore', 1), ('tags', 'last_write', 'restore', 1),
          ('contact', 'unused', 'remove', 1), ('address', 'unused', 'remove', 1), ('list', 'unused', 'remove', 1),
          ('mailbox', 'unused', 'remove', 1), ('link', 'unused', 'remove', 1),
          ('person', 'untouched', 'archive_person', 2), ('household', 'untouched', 'archive_household', 3),
          ('kept', NULL, NULL, 0)
        ) AS t (target, passes, action, work_rank)
       WHERE t.target = p_target) AS d;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_decision(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_decision(text, text) TO tenant_guard;

-- The next corrections behind the last stored item, by person and target. All indexes of the effects
-- start with the import, and without statistics each looks as cheap as the next. Only one has this
-- order, so sorting is switched off here.
--
-- What the import wrote later on somebody whom it created is part of that person and no correction of its
-- own, because nobody blanks single values on such a person. A list is a correction of its own there too: a
-- gift can keep the person, and then nobody should stay on a list that only the import put them on. Somebody
-- whom it restored had these fields before, so there each write is a correction of its own.
CREATE FUNCTION tenant_guard.reversal_keys(p_attempt public.imports_migration_import_reversals, p_size integer, OUT records uuid[], OUT targets text[])
 RETURNS record
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET enable_sort TO 'off'
 SET jit TO 'off'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_record uuid := '00000000-0000-0000-0000-000000000000';
  v_target text := '';
BEGIN
  IF p_attempt.total > 0 THEN
    SELECT e.record_id, tenant_guard.reversal_target(e.kind, e.field_key, e.item_id, e.parent_id)
      INTO STRICT v_record, v_target
      FROM public.imports_migration_reversal_items AS i
      JOIN public.imports_migration_import_effects AS e
        ON e.tenant_id = i.tenant_id AND e.environment = i.environment AND e.import_id = i.import_id
       AND e.row_number = i.row_number AND e.ordinal = i.ordinal
     WHERE i.tenant_id = p_attempt.tenant_id AND i.environment = p_attempt.environment
       AND i.import_id = p_attempt.import_id AND i.reversal_id = p_attempt.reversal_id
       AND i.item_no = p_attempt.total;
  END IF;

  SELECT coalesce(pg_catalog.array_agg(k.record_id ORDER BY k.place), ARRAY[]::uuid[]),
         coalesce(pg_catalog.array_agg(k.target_key ORDER BY k.place), ARRAY[]::text[])
    INTO records, targets
    FROM (
      SELECT u.record_id, u.target_key, pg_catalog.row_number() OVER () AS place
        FROM (
          SELECT DISTINCT e.record_id,
                 tenant_guard.reversal_target(e.kind, e.field_key, e.item_id, e.parent_id) COLLATE "C" AS target_key
            FROM public.imports_migration_import_effects AS e
           WHERE e.tenant_id = p_attempt.tenant_id AND e.environment = p_attempt.environment
             AND e.import_id = p_attempt.import_id AND e.write_order <= p_attempt.through_write
             AND e.record_id >= v_record
             AND (e.record_id, tenant_guard.reversal_target(e.kind, e.field_key, e.item_id, e.parent_id) COLLATE "C")
               > (v_record, v_target COLLATE "C")
             AND (e.kind IN ('person_created', 'household_created', 'household_linked', 'list_joined',
                             'restriction_added', 'evidence_kept')
               OR NOT EXISTS (
                 SELECT FROM public.imports_migration_import_effects AS c
                  WHERE c.tenant_id = p_attempt.tenant_id AND c.environment = p_attempt.environment
                    AND c.import_id = p_attempt.import_id AND c.record_id BETWEEN e.record_id AND e.record_id
                    AND c.kind = 'person_created' AND c.write_order <= p_attempt.through_write
                  ORDER BY c.record_id, c.write_order DESC
                 OFFSET 0))
           ORDER BY e.record_id, target_key
           LIMIT p_size + 1) AS u) AS k;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_keys(public.imports_migration_import_reversals, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_keys(public.imports_migration_import_reversals, integer)
  TO tenant_guard;

-- The corrections with these keys, each from all its effects. Repeated writes on one field are read
-- newest first and only as far as nobody else wrote in between, so that the value put back is the one
-- that stood before this import's unbroken last writes. What the import wrote later on a person whom it
-- created is covered by that person, apart from a list. A member of a household counts as created also when
-- the import restored that person, because both are archived again. No answer of this function holds a value,
-- and "earlier" only says at which row and ordinal the values of a correction are stored.
CREATE FUNCTION tenant_guard.reversal_units(p_attempt public.imports_migration_import_reversals, p_records uuid[], p_targets text[])
 RETURNS TABLE (place bigint, row_number integer, ordinal smallint, covered integer, before_state text, broken boolean, unit jsonb, earlier jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET enable_sort TO 'off'
 SET enable_nestloop TO 'off'
 SET jit TO 'off'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH asked AS MATERIALIZED (
    SELECT a.place, a.record_id, a.target_key
      FROM ROWS FROM (pg_catalog.unnest(p_records), pg_catalog.unnest(p_targets))
             WITH ORDINALITY AS a (record_id, target_key, place)
  ), stored AS MATERIALIZED (
    SELECT e.*, pg_catalog.bool_or(e.kind = 'person_created') OVER (PARTITION BY e.record_id)
             AND e.kind NOT IN ('person_created', 'household_created', 'household_linked', 'list_joined',
                                'restriction_added', 'evidence_kept') AS belongs
      FROM (SELECT DISTINCT a.record_id FROM asked AS a) AS r
     CROSS JOIN LATERAL (
        SELECT e.row_number, e.ordinal, e.write_order, e.kind, e.record_id, e.field_key, e.item_id, e.parent_id,
               e.write_id,
               tenant_guard.reversal_target(e.kind, e.field_key, e.item_id, e.parent_id) COLLATE "C" AS target_key
          FROM public.imports_migration_import_effects AS e
         WHERE e.tenant_id = p_attempt.tenant_id AND e.environment = p_attempt.environment
           AND e.import_id = p_attempt.import_id AND e.record_id = r.record_id
           AND e.write_order <= p_attempt.through_write
         ORDER BY target_key, e.write_order DESC
        OFFSET 0) AS e
  ), written AS MATERIALIZED (
    SELECT s.row_number, s.ordinal, s.write_order, s.record_id, s.field_key, s.item_id, s.parent_id, s.write_id,
           CASE WHEN s.belongs THEN 'belongs_to_person' ELSE s.kind END AS kind,
           CASE WHEN s.belongs THEN 'person' ELSE s.target_key END AS target_key
      FROM stored AS s
  ), effects AS MATERIALIZED (
    SELECT a.place, w.row_number, w.ordinal, w.write_order, w.kind, w.record_id, w.field_key, w.item_id, w.parent_id,
           w.write_id, p.before_state, p.before_write_id,
           w.kind IN ('field_filled', 'field_replaced', 'field_cleared', 'tags_changed') AS restores,
           pg_catalog.row_number() OVER newest_first AS newest,
           pg_catalog.lead(w.write_id) OVER newest_first AS older_write
      FROM written AS w
      JOIN asked AS a ON a.record_id = w.record_id AND a.target_key = w.target_key
      LEFT JOIN LATERAL (
        SELECT p.before_state, p.before_write_id
          FROM public.imports_migration_reversal_prior_values AS p
         WHERE p.tenant_id = p_attempt.tenant_id AND p.environment = p_attempt.environment
           AND p.import_id = p_attempt.import_id AND p.row_number = w.row_number AND p.ordinal = w.ordinal
         LIMIT 1) AS p ON true
    WINDOW newest_first AS (PARTITION BY a.place ORDER BY w.kind = 'belongs_to_person', w.write_order DESC)
  ), grouped AS MATERIALIZED (
    SELECT e.place, pg_catalog.count(*)::integer AS covered,
           pg_catalog.min(e.newest) FILTER (
             WHERE e.older_write IS NULL OR e.before_write_id IS DISTINCT FROM e.older_write) AS reach,
           pg_catalog.min(e.newest) FILTER (WHERE e.kind IN ('contact_added', 'address_added')) AS addition,
           pg_catalog.count(*) FILTER (WHERE e.kind IN ('contact_added', 'address_added')) AS additions,
           pg_catalog.min(e.newest) FILTER (WHERE e.kind = 'contact_made_main') AS main,
           pg_catalog.count(*) FILTER (WHERE e.before_state IS NULL
             AND (e.restores OR e.kind IN ('contact_made_main', 'address_ended'))) AS without_earlier,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'item_id', e.item_id, 'write_id', e.write_id, 'before', pg_catalog.jsonb_build_object(
               'state', e.before_state, 'write_id', e.before_write_id)) ORDER BY e.newest DESC)
             FILTER (WHERE e.kind = 'address_ended') AS ended,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(e.row_number, e.ordinal) ORDER BY e.newest DESC)
             FILTER (WHERE e.kind = 'address_ended') AS ended_at
      FROM effects AS e
     GROUP BY e.place
  ), units AS MATERIALIZED (
    SELECT g.place, g.covered, g.ended, l.row_number, l.ordinal, l.kind, l.record_id, l.field_key, l.parent_id,
           l.restores, coalesce(a.item_id, l.item_id) AS item_id, coalesce(a.write_id, l.write_id) AS write_id,
           r.before_state, r.before_write_id, m.write_id AS main_write, m.before_state AS main_state,
           m.before_write_id AS main_before, g.ended_at,
           CASE WHEN r.place IS NOT NULL THEN pg_catalog.jsonb_build_array(r.row_number, r.ordinal) END AS before_at,
           CASE WHEN m.place IS NOT NULL THEN pg_catalog.jsonb_build_array(m.row_number, m.ordinal) END AS main_at,
           l.kind = 'tags_changed' AND g.reach < g.covered AS tags_changed,
           g.without_earlier > 0
             OR (l.kind IN ('contact_added', 'contact_made_main', 'address_added', 'address_ended')
                 AND g.additions <> 1) AS broken,
           CASE
             WHEN l.restores THEN CASE WHEN l.kind = 'tags_changed' THEN 'tags' ELSE 'field' END
             WHEN l.kind IN ('contact_added', 'contact_made_main') THEN 'contact'
             WHEN l.kind IN ('address_added', 'address_ended') THEN 'address'
             WHEN l.kind = 'list_joined' THEN 'list'
             WHEN l.kind = 'mailbox_shared' THEN 'mailbox'
             WHEN l.kind = 'household_linked' THEN 'link'
             WHEN l.kind IN ('person_created', 'person_unarchived') THEN 'person'
             WHEN l.kind = 'household_created' THEN 'household'
             ELSE 'kept' END AS target
      FROM grouped AS g
      JOIN effects AS l ON l.place = g.place AND l.newest = 1
      LEFT JOIN effects AS r ON r.place = g.place AND r.newest = g.reach AND r.restores
      LEFT JOIN effects AS a ON a.place = g.place AND a.newest = g.addition
      LEFT JOIN effects AS m ON m.place = g.place AND m.newest = g.main
  )
  SELECT u.place, u.row_number, u.ordinal, u.covered,
         CASE WHEN u.restores AND NOT u.tags_changed THEN u.before_state END, u.broken,
         pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
           'row_number', u.row_number, 'ordinal', u.ordinal, 'target', u.target, 'kind', u.kind,
           'record_id', u.record_id, 'field_key', u.field_key, 'item_id', u.item_id,
           'parent_id', CASE WHEN u.target <> 'address' THEN u.parent_id END,
           'write_id', u.write_id, 'covered', u.covered,
           'before', CASE WHEN u.restores AND NOT u.tags_changed THEN pg_catalog.jsonb_build_object(
             'state', u.before_state, 'write_id', u.before_write_id) END,
           'main', CASE WHEN u.main_write IS NOT NULL THEN pg_catalog.jsonb_build_object(
             'write_id', u.main_write, 'before', pg_catalog.jsonb_build_object(
               'state', u.main_state, 'write_id', u.main_before)) END,
           'ended', u.ended, 'members', h.members,
           'code', CASE
             WHEN u.kind = 'restriction_added' THEN 'never_removed'
             WHEN u.kind = 'evidence_kept' THEN 'evidence_kept'
             WHEN u.tags_changed THEN 'tags_changed'
             WHEN h.foreign_member THEN 'member_remains' END)),
         pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
           'before', CASE WHEN NOT u.tags_changed THEN u.before_at END, 'main', u.main_at, 'ended', u.ended_at))
    FROM units AS u
    LEFT JOIN LATERAL (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_id', k.record_id, 'link_id', k.item_id, 'created', k.created) ORDER BY k.write_order),
               '[]'::jsonb) AS members,
             coalesce(pg_catalog.bool_or(NOT k.created), true) AS foreign_member
        FROM (
          SELECT k.record_id, k.item_id, k.write_order, EXISTS (
                   SELECT FROM (
                     SELECT
                       FROM public.imports_migration_import_effects AS c
                      WHERE c.tenant_id = p_attempt.tenant_id AND c.environment = p_attempt.environment
                        AND c.import_id = p_attempt.import_id AND c.record_id BETWEEN k.record_id AND k.record_id
                        AND c.kind IN ('person_created', 'person_unarchived')
                        AND c.write_order <= p_attempt.through_write
                      ORDER BY c.record_id, c.write_order DESC
                     OFFSET 0) AS c) AS created
            FROM (
              SELECT k.record_id, k.item_id, k.write_order
                FROM public.imports_migration_import_effects AS k
               WHERE u.target = 'household'
                 AND k.tenant_id = p_attempt.tenant_id AND k.environment = p_attempt.environment
                 AND k.import_id = p_attempt.import_id AND k.kind = 'household_linked'
                 AND k.parent_id BETWEEN u.item_id AND u.item_id AND k.write_order <= p_attempt.through_write
               ORDER BY k.parent_id
              OFFSET 0) AS k) AS k) AS h ON u.target = 'household'
   ORDER BY u.place;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_units(public.imports_migration_import_reversals, uuid[], text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_units(public.imports_migration_import_reversals, uuid[], text[])
  TO tenant_guard;

-- The next page of an attempt that is being prepared.
CREATE FUNCTION tenant_guard.reversal_page(p_attempt public.imports_migration_import_reversals, p_size integer, OUT units jsonb, OUT decided jsonb, OUT covered bigint, OUT has_next boolean, OUT fits boolean)
 RETURNS record
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_keys record;
  v_size integer;
BEGIN
  v_keys := tenant_guard.reversal_keys(p_attempt, p_size);
  v_size := LEAST(pg_catalog.cardinality(v_keys.records), p_size);
  has_next := pg_catalog.cardinality(v_keys.records) > p_size;

  SELECT coalesce(pg_catalog.jsonb_agg(u.unit ORDER BY u.place), '[]'::jsonb),
         coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(u.row_number, u.ordinal, u.covered, u.before_state)
                    ORDER BY u.place), '[]'::jsonb),
         coalesce(pg_catalog.sum(u.covered), 0), pg_catalog.count(*) = v_size AND NOT coalesce(pg_catalog.bool_or(u.broken), false)
    INTO units, decided, covered, fits
    FROM tenant_guard.reversal_units(p_attempt, v_keys.records[1:v_size], v_keys.targets[1:v_size]) AS u;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_page(public.imports_migration_import_reversals, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_page(public.imports_migration_import_reversals, integer)
  TO tenant_guard;

-- One line of the history. It takes everything but the command from the attempt as it is now.
CREATE FUNCTION tenant_guard.store_reversal_step(p_attempt public.imports_migration_import_reversals, p_step text, p_result text, p_actor_id uuid, p_cause text DEFAULT NULL, p_operation_id uuid DEFAULT NULL, p_expected_import_revision integer DEFAULT NULL)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  INSERT INTO public.imports_migration_reversal_steps (
    tenant_id, environment, import_id, reversal_id, step, actor_id, at, generation, version, cause, operation_id,
    expected_import_revision, result, retention_class
  ) VALUES (
    p_attempt.tenant_id, p_attempt.environment, p_attempt.import_id, p_attempt.reversal_id, p_step, p_actor_id,
    pg_catalog.clock_timestamp(), p_attempt.generation, p_attempt.version, p_cause, p_operation_id,
    p_expected_import_revision, p_result, 'run_evidence');
$function$;
REVOKE ALL ON FUNCTION tenant_guard.store_reversal_step(public.imports_migration_import_reversals, text, text, uuid, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.store_reversal_step(public.imports_migration_import_reversals, text, text, uuid, text, uuid, integer)
  TO tenant_guard;

-- Ends an attempt that nobody confirmed. One that was still being prepared never looks prepared.
CREATE FUNCTION tenant_guard.seal_reversal(p_attempt public.imports_migration_import_reversals, p_code text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_attempt public.imports_migration_import_reversals%ROWTYPE;
BEGIN
  UPDATE public.imports_migration_import_reversals AS a
     SET version = a.version + 1,
         state = CASE WHEN a.state = 'prepared' THEN 'expired' ELSE a.state END,
         cause = CASE WHEN a.state = 'prepared' THEN p_code END,
         abandoned_at = CASE WHEN a.state = 'preparing' THEN pg_catalog.clock_timestamp() END,
         abandon_code = CASE WHEN a.state = 'preparing' THEN p_code END
   WHERE a.tenant_id = p_attempt.tenant_id AND a.environment = p_attempt.environment
     AND a.import_id = p_attempt.import_id AND a.reversal_id = p_attempt.reversal_id
  RETURNING a.* INTO STRICT v_attempt;

  PERFORM tenant_guard.store_reversal_step(
    v_attempt, CASE WHEN v_attempt.state = 'expired' THEN 'expired' ELSE 'abandoned' END,
    CASE WHEN v_attempt.state = 'expired' THEN 'expired' ELSE 'abandoned' END, v_attempt.acting_user, p_code);
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.seal_reversal(public.imports_migration_import_reversals, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.seal_reversal(public.imports_migration_import_reversals, text) TO tenant_guard;

-- Locks the work of one request and says whether it may go on. The refusal is a code that ends the
-- attempt, "replayed" when this chunk is stored, or "gone" when the request no longer belongs to it.
CREATE FUNCTION tenant_guard.hold_reversal(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_needs_lease boolean, p_giving_up boolean DEFAULT false, OUT outcome text, OUT refusal text, OUT parent public.imports_migration_imports, OUT attempt public.imports_migration_import_reversals, OUT lease public.workflow_chunk_leases, OUT chunk integer)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_dispatch public.workflow_dispatch_requests%ROWTYPE;
  v_generation integer;
  v_proved boolean;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT d.* INTO v_dispatch
    FROM public.workflow_dispatch_requests AS d
   WHERE d.id = p_dispatch_request_id AND d.tenant_id = p_tenant_id
     FOR NO KEY UPDATE OF d;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant' USING ERRCODE = '42501';
  END IF;

  outcome := 'not_found';
  IF (v_dispatch.product_area = 'imports-migration' AND v_dispatch.workflow_name = 'workflows/chunk.requested'
      AND v_dispatch.subject_type = 'import_reversal'
      AND v_dispatch.subject_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      AND v_dispatch.context ->> 'planRevision' ~ '^[1-9][0-9]{0,8}$'
      AND v_dispatch.context ->> 'chunk' ~ '^[1-9][0-9]{0,8}$') IS NOT TRUE THEN
    RETURN;
  END IF;
  v_generation := (v_dispatch.context ->> 'planRevision')::integer;
  chunk := (v_dispatch.context ->> 'chunk')::integer;
  IF v_dispatch.idempotency_key IS DISTINCT FROM
     'workflow-chunk/import_reversal/' || v_dispatch.subject_id || '/' || v_generation::text || '/' || chunk::text THEN
    RETURN;
  END IF;

  SELECT l.* INTO lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id AND l.subject_type = v_dispatch.subject_type
     AND l.subject_id = v_dispatch.subject_id AND l.plan_revision = v_generation AND l.chunk_key = chunk
     FOR UPDATE OF l;
  IF p_needs_lease IS NOT FALSE AND (lease.dispatch_request_id = p_dispatch_request_id
       AND lease.fencing_token = p_fencing_token
       AND (lease.status = 'completed' OR lease.lease_expires_at > pg_catalog.clock_timestamp())) IS NOT TRUE THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  SELECT a.* INTO attempt
    FROM public.imports_migration_import_reversals AS a
   WHERE a.tenant_id = p_tenant_id AND a.environment = private.imports_environment()
     AND a.reversal_id = v_dispatch.subject_id::uuid;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_proved := tenant_guard.prove_live_assignment(
    p_tenant_id, attempt.acting_user, attempt.acting_assignment, 'imports.reverse');

  SELECT i.* INTO STRICT parent
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id AND i.environment = attempt.environment AND i.id = attempt.import_id
     FOR UPDATE OF i;
  SELECT a.* INTO STRICT attempt
    FROM public.imports_migration_import_reversals AS a
   WHERE a.tenant_id = p_tenant_id AND a.environment = attempt.environment AND a.import_id = attempt.import_id
     AND a.reversal_id = attempt.reversal_id
     FOR UPDATE OF a;

  outcome := 'found';
  IF attempt.generation <> v_generation OR v_dispatch.context IS DISTINCT FROM pg_catalog.jsonb_build_object(
       'planRevision', v_generation, 'chunk', chunk, 'actorId', attempt.acting_profile) THEN
    refusal := 'gone';
  ELSIF chunk < attempt.next_chunk THEN
    refusal := 'replayed';
  ELSIF attempt.state <> 'preparing' OR attempt.abandoned_at IS NOT NULL OR chunk > attempt.next_chunk
        OR (v_dispatch.status = 'dead_letter' AND p_giving_up IS NOT TRUE) THEN
    refusal := 'gone';
  ELSIF v_proved IS NOT TRUE
        OR private.eve_actor_profile_id(attempt.acting_user) IS DISTINCT FROM attempt.acting_profile THEN
    refusal := 'authority_lost';
  ELSE
    PERFORM tenant_guard.hold_reversal_switches(p_tenant_id);
    IF tenant_guard.reversal_is_on(p_tenant_id) THEN
      refusal := tenant_guard.reversal_closed(attempt, parent, pg_catalog.clock_timestamp());
    ELSE
      refusal := 'import_reversal_off';
    END IF;
  END IF;

  IF p_needs_lease IS NOT FALSE AND lease.status <> 'completed'
     AND lease.lease_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.hold_reversal(uuid, uuid, bigint, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_reversal(uuid, uuid, bigint, boolean, boolean) TO tenant_guard;

CREATE FUNCTION tenant_guard.reversal_job(p_attempt public.imports_migration_import_reversals, p_import public.imports_migration_imports, p_chunk integer, p_refusal text)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'outcome', 'found', 'tenant_id', p_attempt.tenant_id, 'import_id', p_attempt.import_id,
    'reversal_id', p_attempt.reversal_id, 'kind', p_import.kind, 'profile_id', p_import.profile_id,
    'profile_version', p_import.profile_version, 'state', p_attempt.state,
    'acting_profile_id', p_attempt.acting_profile, 'generation', p_attempt.generation, 'chunk', p_chunk,
    'refusal', p_refusal);
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_job(public.imports_migration_import_reversals, public.imports_migration_imports, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_job(public.imports_migration_import_reversals, public.imports_migration_imports, integer, text)
  TO tenant_guard;

-- An attempt ends in the transaction that completes its chunk, so that no request comes after it.
CREATE FUNCTION tenant_guard.end_reversal_chunk(p_attempt public.imports_migration_import_reversals, p_dispatch_request_id uuid, p_fencing_token bigint, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_code text := coalesce(p_attempt.abandon_code, p_code);
BEGIN
  IF p_attempt.abandoned_at IS NULL THEN
    PERFORM tenant_guard.seal_reversal(p_attempt, v_code);
  END IF;
  PERFORM tenant_guard.complete_workflow_chunk(
    p_attempt.tenant_id, p_dispatch_request_id, p_fencing_token,
    pg_catalog.jsonb_build_object('code', v_code), false);
  RETURN pg_catalog.jsonb_build_object('outcome', 'abandoned', 'tenant_id', p_attempt.tenant_id, 'code', v_code);
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.end_reversal_chunk(public.imports_migration_import_reversals, uuid, bigint, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.end_reversal_chunk(public.imports_migration_import_reversals, uuid, bigint, text)
  TO tenant_guard;

-- Proves the assignment of somebody who reads, by the first of these rights that they hold.
CREATE FUNCTION tenant_guard.reversal_reader(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_rights text[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_right text;
BEGIN
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;

  SELECT r.name INTO v_right
    FROM pg_catalog.unnest(p_rights) WITH ORDINALITY AS r (name, place)
   WHERE r.name = ANY (authz.assignment_capabilities(p_membership_id))
   ORDER BY r.place LIMIT 1;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, coalesce(v_right, p_rights[1]));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_reader(uuid, uuid, uuid, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_reader(uuid, uuid, uuid, text[]) TO tenant_guard;

CREATE FUNCTION tenant_guard.reversal_time(p_time timestamptz)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.to_char(p_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
$function$;
REVOKE ALL ON FUNCTION tenant_guard.reversal_time(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reversal_time(timestamptz) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.prepare_import_reversal(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_reversal_steps%ROWTYPE;
  v_attempt public.imports_migration_import_reversals%ROWTYPE;
  v_profile uuid;
  v_writing boolean;
  v_code text;
  v_now timestamptz;
  v_request uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.reverse');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_profile := private.eve_actor_profile_id(v_ctx.actor_id);
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'imports: no current profile' USING ERRCODE = '42501';
  END IF;

  IF p_operation_id IS NULL OR p_operation_id = '00000000-0000-0000-0000-000000000000'
     OR (p_expected_revision > 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: an operation and the revision of the import are required' USING ERRCODE = '22023';
  END IF;

  SELECT i.* INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.environment = private.imports_environment() AND i.id = p_import_id
     FOR UPDATE OF i;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'import_reversal_op/' || v_import.tenant_id::text || '/' || v_import.environment || '/' || p_operation_id::text, 0));
  SELECT s.* INTO v_step
    FROM public.imports_migration_reversal_steps AS s
   WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment AND s.operation_id = p_operation_id;
  IF FOUND THEN
    IF (v_step.import_id = v_import.id AND v_step.step IN ('prepare', 'joined') AND v_step.actor_id = v_ctx.actor_id
        AND v_step.expected_import_revision = p_expected_revision) IS NOT TRUE THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'tenant_id', v_import.tenant_id, 'reversal_id', v_step.reversal_id,
      'version', v_step.version, 'state', v_step.result);
  END IF;

  v_writing := tenant_guard.import_still_writes(v_import);
  v_now := pg_catalog.clock_timestamp();
  v_code := CASE
    WHEN v_import.revision <> p_expected_revision THEN 'changed_elsewhere'
    WHEN EXISTS (
      SELECT FROM public.imports_migration_import_reversals AS a
       WHERE a.tenant_id = v_import.tenant_id AND a.environment = v_import.environment
         AND a.import_id = v_import.id AND a.confirmed_at IS NOT NULL) THEN 'already_confirmed'
    WHEN v_import.kind <> 'people_import' OR v_import.confirmed_at IS NULL
      OR v_import.profile_id IS DISTINCT FROM 'staff-import'
      OR (v_import.reversal_deadline IS NULL AND NOT v_writing) THEN 'not_eligible'
    WHEN v_now >= v_import.reversal_deadline THEN 'window_closed'
    WHEN v_writing THEN 'still_writing' END;
  IF v_code IS NULL AND NOT tenant_guard.reversal_evidence_fits(v_import) THEN
    v_code := 'evidence_unavailable';
  END IF;
  IF v_code IS NULL THEN
    PERFORM tenant_guard.hold_reversal_switches(v_import.tenant_id);
    IF NOT tenant_guard.reversal_is_on(v_import.tenant_id) THEN
      v_code := 'import_reversal_off';
    END IF;
  END IF;
  IF v_code IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_code, 'tenant_id', v_import.tenant_id);
  END IF;

  SELECT a.* INTO v_attempt
    FROM public.imports_migration_import_reversals AS a
   WHERE a.tenant_id = v_import.tenant_id AND a.environment = v_import.environment AND a.import_id = v_import.id
     AND a.state IN ('preparing', 'prepared') AND a.abandoned_at IS NULL
     FOR UPDATE OF a;
  IF FOUND THEN
    v_code := tenant_guard.reversal_closed(v_attempt, v_import, pg_catalog.clock_timestamp());
    IF v_code IS NULL THEN
      PERFORM tenant_guard.store_reversal_step(
        v_attempt, 'joined', v_attempt.state, v_ctx.actor_id, NULL, p_operation_id, p_expected_revision);
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'joined', 'tenant_id', v_import.tenant_id, 'reversal_id', v_attempt.reversal_id,
        'version', v_attempt.version, 'state', v_attempt.state);
    END IF;
    PERFORM tenant_guard.seal_reversal(v_attempt, v_code);
  END IF;

  PERFORM private.analyze_import_effects_once();
  v_now := pg_catalog.clock_timestamp();
  INSERT INTO public.imports_migration_import_reversals (
    tenant_id, environment, import_id, reversal_id, state, version, source_revision, through_write,
    prepared_by, prepare_profile, prepare_assignment, requested_at,
    total, effects, ready, owner_count, stays, restores, empties, removals, people, households, trashes, revisions,
    acting_user, acting_profile, acting_assignment, generation, next_chunk, last_progress_at,
    work_rank, work_no, examined, applied, skipped, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, pg_catalog.gen_random_uuid(), 'preparing', 1,
         v_import.revision, coalesce(pg_catalog.max(e.write_order), 0),
         v_ctx.actor_id, v_profile, v_ctx.assignment_id, v_now,
         0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
         v_ctx.actor_id, v_profile, v_ctx.assignment_id, 1, 1, v_now, 0, 0, 0, 0, 0, 'run_evidence'
    FROM public.imports_migration_import_effects AS e
   WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment AND e.import_id = v_import.id
  RETURNING * INTO STRICT v_attempt;
  PERFORM tenant_guard.store_reversal_step(
    v_attempt, 'prepare', v_attempt.state, v_ctx.actor_id, NULL, p_operation_id, p_expected_revision);

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  ) VALUES (
    v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_reversal',
    v_attempt.reversal_id::text, 'workflow-chunk/import_reversal/' || v_attempt.reversal_id::text || '/1/1',
    pg_catalog.jsonb_build_object('planRevision', 1, 'chunk', 1, 'actorId', v_profile)
  ) RETURNING id INTO v_request;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'preparing', 'tenant_id', v_import.tenant_id, 'reversal_id', v_attempt.reversal_id,
    'version', v_attempt.version, 'request_id', v_request);
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.prepare_import_reversal(uuid, uuid, uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.prepare_import_reversal(uuid, uuid, uuid, uuid, uuid, integer) TO service_role;

CREATE FUNCTION tenant_guard.read_import_reversals(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.reversal_reader(
    p_tenant_id, p_membership_id, p_actor_user_id, ARRAY['imports.reverse', 'imports.prepare', 'imports.view']);

  IF (pg_catalog.cardinality(p_import_ids) BETWEEN 1 AND 100
      AND pg_catalog.array_position(p_import_ids, NULL) IS NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: 1 to 100 imports can be read at a time' USING ERRCODE = '22023';
  END IF;

  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN pg_catalog.jsonb_build_object('outcome', 'not_found')
           ELSE pg_catalog.jsonb_build_object('outcome', 'found', 'tenant_id', p_tenant_id, 'reversals',
             coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'import_id', i.id, 'reversal_id', a.reversal_id, 'state', a.state, 'version', a.version,
               'source_revision', a.source_revision, 'deadline', tenant_guard.reversal_time(i.reversal_deadline),
               'requested_at', tenant_guard.reversal_time(a.requested_at),
               'prepared_at', tenant_guard.reversal_time(a.prepared_at),
               'expires_at', tenant_guard.reversal_time(a.expires_at),
               'abandon_code', a.abandon_code, 'closed', c.closed, 'prepared_by', a.prepared_by,
               'counts', CASE WHEN a.state <> 'preparing' AND c.closed IS NULL THEN pg_catalog.jsonb_build_object(
                 'total', a.total, 'effects', a.effects, 'ready', a.ready, 'owner', a.owner_count, 'stays', a.stays,
                 'restores', a.restores, 'empties', a.empties, 'removals', a.removals, 'people', a.people,
                 'households', a.households, 'trashes', a.trashes, 'revisions', a.revisions) END,
               'steps', (
                 SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                          'seq', s.seq, 'step', s.step, 'at', tenant_guard.reversal_time(s.at),
                          'actor_id', s.actor_id, 'cause', s.cause) ORDER BY s.seq), '[]'::jsonb)
                   FROM public.imports_migration_reversal_steps AS s
                  WHERE s.tenant_id = a.tenant_id AND s.environment = a.environment AND s.import_id = a.import_id
                    AND s.reversal_id = a.reversal_id AND s.step <> 'joined')) ORDER BY i.place)
               FILTER (WHERE a.reversal_id IS NOT NULL), '[]'::jsonb)) END
    INTO v_answer
    FROM (
      SELECT i.*, asked.place, i AS line
        FROM (
          SELECT n.id, pg_catalog.min(n.place) AS place
            FROM pg_catalog.unnest(p_import_ids) WITH ORDINALITY AS n (id, place)
           GROUP BY n.id) AS asked
        JOIN public.imports_migration_imports AS i
          ON i.tenant_id = p_tenant_id AND i.environment = private.imports_environment() AND i.id = asked.id
    ) AS i
    LEFT JOIN LATERAL (
      SELECT a.*, a AS line
        FROM public.imports_migration_import_reversals AS a
       WHERE a.tenant_id = i.tenant_id AND a.environment = i.environment AND a.import_id = i.id
       ORDER BY a.requested_at DESC, a.reversal_id LIMIT 1) AS a ON true
    LEFT JOIN LATERAL (
      SELECT CASE
        WHEN a.state = 'expired' THEN a.cause
        WHEN a.state IN ('preparing', 'prepared') AND a.abandoned_at IS NULL THEN coalesce(
          tenant_guard.reversal_closed(a.line, i.line, pg_catalog.clock_timestamp()),
          CASE WHEN NOT tenant_guard.reversal_is_on(p_tenant_id) THEN 'import_reversal_off' END) END AS closed
    ) AS c ON true;

  RETURN v_answer;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.read_import_reversals(uuid, uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_reversals(uuid, uuid, uuid, uuid[]) TO service_role;

CREATE FUNCTION tenant_guard.read_reversal_items(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_reversal_id uuid, p_version bigint, p_bucket text, p_family text, p_reason text, p_after_page_key uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET enable_sort TO 'off'
 SET jit TO 'off'
AS $function$
DECLARE
  v_import public.imports_migration_imports%ROWTYPE;
  v_attempt public.imports_migration_import_reversals%ROWTYPE;
  v_after bigint;
  v_items public.imports_migration_reversal_items[];
  v_records uuid[];
  v_targets text[];
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.reversal_reader(
    p_tenant_id, p_membership_id, p_actor_user_id, ARRAY['imports.reverse', 'imports.prepare']);

  IF (p_limit BETWEEN 1 AND 1000) IS NOT TRUE OR p_bucket NOT IN ('now', 'owner', 'stays')
     OR p_family NOT IN ('people', 'gift_batches', 'website', 'giving_history', 'recurring_tail', 'records',
                         'created_fields', 'retired_designations', 'protections')
     OR p_reason !~ '^[a-z][a-z_]{0,39}$' THEN
    RAISE EXCEPTION 'imports: this page of corrections cannot be asked for' USING ERRCODE = '22023';
  END IF;

  SELECT i.* INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id AND i.environment = private.imports_environment() AND i.id = p_import_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  SELECT a.* INTO v_attempt
    FROM public.imports_migration_import_reversals AS a
   WHERE a.tenant_id = v_import.tenant_id AND a.environment = v_import.environment
     AND a.import_id = v_import.id AND a.reversal_id = p_reversal_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF v_attempt.version IS DISTINCT FROM p_version OR v_attempt.state IN ('preparing', 'expired')
     OR (v_attempt.state = 'prepared'
         AND (tenant_guard.reversal_closed(v_attempt, v_import, pg_catalog.clock_timestamp()) IS NOT NULL
              OR NOT tenant_guard.reversal_is_on(p_tenant_id))) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere', 'tenant_id', p_tenant_id);
  END IF;

  IF p_after_page_key IS NOT NULL THEN
    SELECT i.item_no INTO v_after
      FROM public.imports_migration_reversal_items AS i
     WHERE i.tenant_id = v_attempt.tenant_id AND i.environment = v_attempt.environment
       AND i.import_id = v_attempt.import_id AND i.reversal_id = v_attempt.reversal_id
       AND i.page_key = p_after_page_key;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'imports: this place is not in the list of corrections' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_items := ARRAY(
    SELECT i
      FROM public.imports_migration_reversal_items AS i
     WHERE i.tenant_id = v_attempt.tenant_id AND i.environment = v_attempt.environment
       AND i.import_id = v_attempt.import_id AND i.reversal_id = v_attempt.reversal_id
       AND i.item_no > coalesce(v_after, 0)
       AND (p_bucket IS NULL OR i.bucket = p_bucket) AND (p_family IS NULL OR i.family = p_family)
       AND (p_reason IS NULL OR i.reason = p_reason)
     ORDER BY i.item_no LIMIT p_limit + 1);

  SELECT pg_catalog.array_agg(e.record_id ORDER BY i.item_no),
         pg_catalog.array_agg(tenant_guard.reversal_target(e.kind, e.field_key, e.item_id, e.parent_id) ORDER BY i.item_no)
    INTO v_records, v_targets
    FROM pg_catalog.unnest(v_items[1:p_limit]) AS i
   CROSS JOIN LATERAL (
     SELECT e.record_id, e.kind, e.field_key, e.item_id, e.parent_id
       FROM public.imports_migration_import_effects AS e
      WHERE e.tenant_id = i.tenant_id AND e.environment = i.environment AND e.import_id = i.import_id
        AND e.row_number BETWEEN i.row_number AND i.row_number AND e.ordinal = i.ordinal
      ORDER BY e.row_number LIMIT 1) AS e;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found', 'tenant_id', p_tenant_id, 'version', v_attempt.version,
    'next', CASE WHEN pg_catalog.cardinality(v_items) > p_limit THEN v_items[p_limit].page_key END,
    'items', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'page_key', i.page_key, 'item_no', i.item_no, 'bucket', i.bucket, 'family', i.family,
               'reason', i.reason, 'action', i.action, 'empties', i.empties, 'covered', i.covered,
               'target', u.unit -> 'target', 'kind', u.unit -> 'kind', 'record_id', u.unit -> 'record_id',
               'field_key', u.unit -> 'field_key',
               'item_id', coalesce(u.unit -> 'item_id', pg_catalog.to_jsonb(i.external_id)),
               'parent_id', u.unit -> 'parent_id', 'row_number', i.row_number, 'before_state', u.before_state)
               ORDER BY i.item_no), '[]'::jsonb)
        FROM pg_catalog.unnest(v_items[1:p_limit]) AS i
        LEFT JOIN tenant_guard.reversal_units(v_attempt, v_records, v_targets) AS u
          ON u.row_number = i.row_number AND u.ordinal = i.ordinal));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.read_reversal_items(uuid, uuid, uuid, uuid, uuid, bigint, text, text, text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.read_reversal_items(uuid, uuid, uuid, uuid, uuid, bigint, text, text, text, uuid, integer)
  TO service_role;

CREATE FUNCTION tenant_guard.read_reversal_job(p_tenant_id uuid, p_dispatch_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_work record;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_work := tenant_guard.hold_reversal(p_tenant_id, p_dispatch_request_id, NULL, false);
  IF v_work.outcome <> 'found' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  RETURN tenant_guard.reversal_job(v_work.attempt, v_work.parent, v_work.chunk, v_work.refusal);
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.read_reversal_job(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.read_reversal_job(uuid, uuid) TO service_role;

CREATE FUNCTION tenant_guard.read_reversal_page(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_work record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_page record;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_work := tenant_guard.hold_reversal(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  IF v_work.outcome <> 'found' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  IF v_work.refusal IS NULL THEN
    v_lease := v_work.lease;
    IF (v_lease.chunk_size BETWEEN 1 AND 1000) IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: a page holds 1 to 1000 corrections' USING ERRCODE = '22023';
    END IF;
    v_page := tenant_guard.reversal_page(v_work.attempt, v_lease.chunk_size);
    IF v_page.fits THEN
      RETURN tenant_guard.reversal_job(v_work.attempt, v_work.parent, v_work.chunk, NULL)
        || pg_catalog.jsonb_build_object('units', v_page.units, 'has_next', v_page.has_next);
    END IF;
  END IF;
  RETURN tenant_guard.reversal_job(
      v_work.attempt, v_work.parent, v_work.chunk, coalesce(v_work.refusal, 'evidence_unavailable'))
    || pg_catalog.jsonb_build_object('units', '[]'::jsonb, 'has_next', false);
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.read_reversal_page(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.read_reversal_page(uuid, uuid, bigint) TO service_role;

CREATE FUNCTION tenant_guard.record_reversal_page(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_decisions jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_work record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_attempt public.imports_migration_import_reversals%ROWTYPE;
  v_page record;
  v_new record;
  v_done jsonb;
  v_now timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_work := tenant_guard.hold_reversal(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  IF v_work.outcome <> 'found' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  v_lease := v_work.lease;
  v_import := v_work.parent;
  v_attempt := v_work.attempt;

  IF v_lease.status = 'completed' THEN
    v_done := tenant_guard.complete_workflow_chunk(
      p_tenant_id, p_dispatch_request_id, p_fencing_token, '{}'::jsonb, false);
    IF v_done -> 'result' ? 'code' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'abandoned', 'tenant_id', p_tenant_id, 'code', v_done -> 'result' -> 'code');
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'replayed', 'tenant_id', p_tenant_id,
      'state', CASE WHEN v_done ->> 'next_request' IS NULL THEN 'prepared' ELSE 'preparing' END,
      'processed', v_done -> 'result' -> 'processed', 'has_next', v_done ->> 'next_request' IS NOT NULL,
      'request_id', v_done -> 'next_request' -> 'id');
  END IF;

  IF v_work.refusal IN ('gone', 'replayed') AND v_attempt.abandoned_at IS NULL THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;
  IF v_work.refusal IS NOT NULL THEN
    RETURN tenant_guard.end_reversal_chunk(v_attempt, p_dispatch_request_id, p_fencing_token, v_work.refusal);
  END IF;

  IF (v_lease.chunk_size BETWEEN 1 AND 1000) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a page holds 1 to 1000 corrections' USING ERRCODE = '22023';
  END IF;
  v_page := tenant_guard.reversal_page(v_attempt, v_lease.chunk_size);
  IF NOT v_page.fits THEN
    RETURN tenant_guard.end_reversal_chunk(v_attempt, p_dispatch_request_id, p_fencing_token, 'evidence_unavailable');
  END IF;

  IF (pg_catalog.jsonb_typeof(p_decisions) = 'array') IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: the decisions of a page are a list' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_array_elements(v_page.units) WITH ORDINALITY AS u (unit, place)
      FULL JOIN pg_catalog.jsonb_array_elements(p_decisions) WITH ORDINALITY AS d (item, place) ON d.place = u.place
      LEFT JOIN LATERAL tenant_guard.reversal_decision(u.unit ->> 'target', d.item ->> 'code') AS r ON true
     WHERE CASE WHEN pg_catalog.jsonb_typeof(d.item) = 'object'
             THEN d.item - ARRAY['row_number', 'ordinal', 'code'] = '{}'::jsonb
                  AND d.item -> 'row_number' = u.unit -> 'row_number' AND d.item -> 'ordinal' = u.unit -> 'ordinal'
                  AND pg_catalog.jsonb_typeof(d.item -> 'code') = 'string'
                  AND coalesce(u.unit -> 'code', d.item -> 'code') = d.item -> 'code' AND r.bucket IS NOT NULL
             ELSE false END IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: the decisions do not fit the page' USING ERRCODE = '22023';
  END IF;

  IF NOT v_page.has_next THEN
    -- Nothing was left out, and every row still says as many effects as are stored.
    IF NOT tenant_guard.reversal_evidence_fits(v_import) OR v_attempt.effects + v_page.covered <> (
         SELECT pg_catalog.count(*)
           FROM public.imports_migration_import_effects AS e
          WHERE e.tenant_id = v_attempt.tenant_id AND e.environment = v_attempt.environment
            AND e.import_id = v_attempt.import_id AND e.write_order <= v_attempt.through_write) THEN
      RETURN tenant_guard.end_reversal_chunk(v_attempt, p_dispatch_request_id, p_fencing_token, 'evidence_unavailable');
    END IF;
    v_now := pg_catalog.clock_timestamp();
    IF v_now >= v_import.reversal_deadline THEN
      RETURN tenant_guard.end_reversal_chunk(v_attempt, p_dispatch_request_id, p_fencing_token, 'window_closed');
    END IF;
  END IF;

  WITH stored AS (
    INSERT INTO public.imports_migration_reversal_items (
      tenant_id, environment, import_id, reversal_id, item_no, page_key, family, bucket, reason, action, empties,
      work_rank, covered, row_number, ordinal, retention_class
    )
    SELECT v_attempt.tenant_id, v_attempt.environment, v_attempt.import_id, v_attempt.reversal_id,
           v_attempt.total + u.place, pg_catalog.gen_random_uuid(), r.family, r.bucket, d.item ->> 'code', r.action,
           r.action IS NOT DISTINCT FROM 'restore' AND u.line ->> 3 <> 'value', r.work_rank, (u.line ->> 2)::integer,
           (u.line ->> 0)::integer, (u.line ->> 1)::smallint, 'run_evidence'
      FROM pg_catalog.jsonb_array_elements(v_page.decided) WITH ORDINALITY AS u (line, place)
      JOIN pg_catalog.jsonb_array_elements(v_page.units) WITH ORDINALITY AS n (unit, place) ON n.place = u.place
      JOIN pg_catalog.jsonb_array_elements(p_decisions) WITH ORDINALITY AS d (item, place) ON d.place = u.place
     CROSS JOIN LATERAL tenant_guard.reversal_decision(n.unit ->> 'target', d.item ->> 'code') AS r
    RETURNING bucket, action, empties, covered
  )
  SELECT pg_catalog.count(*) AS total, coalesce(pg_catalog.sum(s.covered), 0) AS effects,
         pg_catalog.count(*) FILTER (WHERE s.bucket = 'now') AS ready,
         pg_catalog.count(*) FILTER (WHERE s.bucket = 'owner') AS owner_count,
         pg_catalog.count(*) FILTER (WHERE s.bucket = 'stays') AS stays,
         pg_catalog.count(*) FILTER (WHERE s.action = 'restore') AS restores,
         pg_catalog.count(*) FILTER (WHERE s.empties) AS empties,
         pg_catalog.count(*) FILTER (WHERE s.action = 'remove') AS removals,
         pg_catalog.count(*) FILTER (WHERE s.action = 'archive_person') AS people,
         pg_catalog.count(*) FILTER (WHERE s.action = 'archive_household') AS households
    INTO v_new
    FROM stored AS s;

  UPDATE public.imports_migration_import_reversals AS a
     SET version = a.version + 1, next_chunk = a.next_chunk + 1, last_progress_at = pg_catalog.clock_timestamp(),
         state = CASE WHEN v_page.has_next THEN a.state ELSE 'prepared' END,
         prepared_at = CASE WHEN NOT v_page.has_next THEN v_now END,
         expires_at = CASE WHEN NOT v_page.has_next
                        THEN LEAST(v_now + interval '24 hours', v_import.reversal_deadline) END,
         total = a.total + v_new.total, effects = a.effects + v_new.effects, ready = a.ready + v_new.ready,
         owner_count = a.owner_count + v_new.owner_count, stays = a.stays + v_new.stays,
         restores = a.restores + v_new.restores, empties = a.empties + v_new.empties,
         removals = a.removals + v_new.removals, people = a.people + v_new.people,
         households = a.households + v_new.households
   WHERE a.tenant_id = v_attempt.tenant_id AND a.environment = v_attempt.environment
     AND a.import_id = v_attempt.import_id AND a.reversal_id = v_attempt.reversal_id
  RETURNING a.* INTO STRICT v_attempt;
  IF v_attempt.state = 'prepared' THEN
    PERFORM tenant_guard.store_reversal_step(v_attempt, 'prepared', 'prepared', v_attempt.acting_user);
  END IF;

  v_done := tenant_guard.complete_workflow_chunk(
    p_tenant_id, p_dispatch_request_id, p_fencing_token,
    pg_catalog.jsonb_build_object('processed', v_new.total), v_page.has_next);
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'tenant_id', p_tenant_id, 'state', v_attempt.state, 'processed', v_new.total,
    'has_next', v_page.has_next, 'request_id', v_done -> 'next_request' -> 'id');
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.record_reversal_page(uuid, uuid, bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.record_reversal_page(uuid, uuid, bigint, jsonb) TO service_role;

CREATE FUNCTION tenant_guard.interrupt_reversal(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_work record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_attempt public.imports_migration_import_reversals%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF (p_code IN ('superseded', 'still_writing', 'window_closed', 'authority_lost', 'import_reversal_off',
                 'evidence_unavailable')) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: this code does not end the preparation' USING ERRCODE = '22023';
  END IF;

  v_work := tenant_guard.hold_reversal(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  IF v_work.outcome <> 'found' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  v_lease := v_work.lease;
  v_attempt := v_work.attempt;

  IF v_lease.status = 'completed' AND v_lease.result ? 'code' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'abandoned', 'tenant_id', p_tenant_id, 'code', v_lease.result -> 'code');
  END IF;
  IF v_lease.status = 'completed' OR (v_work.refusal IN ('gone', 'replayed') AND v_attempt.abandoned_at IS NULL) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unchanged', 'tenant_id', p_tenant_id);
  END IF;
  RETURN tenant_guard.end_reversal_chunk(
    v_attempt, p_dispatch_request_id, p_fencing_token, coalesce(v_work.refusal, p_code));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.interrupt_reversal(uuid, uuid, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.interrupt_reversal(uuid, uuid, bigint, text) TO service_role;

CREATE FUNCTION tenant_guard.give_up_reversal(p_tenant_id uuid, p_dispatch_request_id uuid, p_held_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_unchanged jsonb;
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_work record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_attempt public.imports_migration_import_reversals%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_unchanged := pg_catalog.jsonb_build_object('outcome', 'unchanged', 'tenant_id', p_tenant_id);
  SELECT r.* INTO v_request FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id AND r.tenant_id = p_tenant_id
     AND r.product_area = 'imports-migration' AND r.workflow_name = 'workflows/chunk.requested'
     AND r.subject_type = 'import_reversal'
     FOR NO KEY UPDATE OF r;
  IF NOT FOUND OR v_request.status = 'processing' THEN
    RETURN v_unchanged;
  END IF;

  v_work := tenant_guard.hold_reversal(p_tenant_id, p_dispatch_request_id, NULL, false, true);
  v_lease := v_work.lease;
  v_attempt := v_work.attempt;
  IF v_work.outcome <> 'found' OR v_work.refusal IN ('gone', 'replayed') OR v_lease.status = 'completed'
     OR (v_lease.dispatch_request_id IS NOT NULL AND v_lease.dispatch_request_id <> p_dispatch_request_id)
     OR (p_held_token IS NOT NULL AND p_held_token IS DISTINCT FROM v_lease.fencing_token)
     OR (p_held_token IS NULL AND v_lease.dispatch_request_id IS NOT NULL
         AND (v_request.status <> 'dead_letter' OR v_lease.lease_expires_at > pg_catalog.clock_timestamp())) THEN
    RETURN v_unchanged;
  END IF;

  IF v_request.status IN ('pending', 'failed') THEN
    PERFORM tenant_guard.record_workflow_dispatch_outcome(
      p_tenant_id, p_dispatch_request_id, true, v_request.event_ids, NULL, NULL, NULL);
  END IF;
  PERFORM tenant_guard.claim_workflow_chunk(
    p_tenant_id, p_dispatch_request_id, NULL, p_held_token => p_held_token, p_stop => true);

  PERFORM tenant_guard.seal_reversal(v_attempt, 'repeated_failure');
  RETURN pg_catalog.jsonb_build_object('outcome', 'given_up', 'tenant_id', p_tenant_id,
    'failure', pg_catalog.jsonb_build_object(
      'import_id', v_attempt.import_id, 'reversal_id', v_attempt.reversal_id, 'code', 'repeated_failure'));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.give_up_reversal(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.give_up_reversal(uuid, uuid, bigint) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- What the server calls. A person's organization comes from their assignment, a job's from its request.
CREATE FUNCTION public.prepare_import_reversal(p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'imports: the assignment is not known' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.prepare_import_reversal(
    v_tenant, p_membership_id, p_actor_user_id, p_operation_id, p_import_id, p_expected_revision);
END;
$function$;
REVOKE ALL ON FUNCTION public.prepare_import_reversal(uuid, uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_import_reversal(uuid, uuid, uuid, uuid, integer) TO service_role;

CREATE FUNCTION public.read_import_reversals(p_membership_id uuid, p_actor_user_id uuid, p_import_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'imports: the assignment is not known' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.read_import_reversals(v_tenant, p_membership_id, p_actor_user_id, p_import_ids);
END;
$function$;
REVOKE ALL ON FUNCTION public.read_import_reversals(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_import_reversals(uuid, uuid, uuid[]) TO service_role;

CREATE FUNCTION public.read_reversal_items(p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_reversal_id uuid, p_version bigint, p_bucket text, p_family text, p_reason text, p_after_page_key uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'imports: the assignment is not known' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.read_reversal_items(
    v_tenant, p_membership_id, p_actor_user_id, p_import_id, p_reversal_id, p_version, p_bucket, p_family, p_reason, p_after_page_key, p_limit);
END;
$function$;
REVOKE ALL ON FUNCTION public.read_reversal_items(uuid, uuid, uuid, uuid, bigint, text, text, text, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_reversal_items(uuid, uuid, uuid, uuid, bigint, text, text, text, uuid, integer)
  TO service_role;

CREATE FUNCTION public.read_reversal_job(p_expected_tenant_id uuid, p_dispatch_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN tenant_guard.read_reversal_job(v_tenant, p_dispatch_request_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.read_reversal_job(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_reversal_job(uuid, uuid) TO service_role;

CREATE FUNCTION public.read_reversal_page(p_expected_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN tenant_guard.read_reversal_page(v_tenant, p_dispatch_request_id, p_fencing_token);
END;
$function$;
REVOKE ALL ON FUNCTION public.read_reversal_page(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_reversal_page(uuid, uuid, bigint) TO service_role;

CREATE FUNCTION public.record_reversal_page(p_expected_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_decisions jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN tenant_guard.record_reversal_page(v_tenant, p_dispatch_request_id, p_fencing_token, p_decisions);
END;
$function$;
REVOKE ALL ON FUNCTION public.record_reversal_page(uuid, uuid, bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_reversal_page(uuid, uuid, bigint, jsonb) TO service_role;

CREATE FUNCTION public.interrupt_reversal(p_expected_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN tenant_guard.interrupt_reversal(v_tenant, p_dispatch_request_id, p_fencing_token, p_code);
END;
$function$;
REVOKE ALL ON FUNCTION public.interrupt_reversal(uuid, uuid, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.interrupt_reversal(uuid, uuid, bigint, text) TO service_role;

CREATE FUNCTION public.give_up_reversal(p_expected_tenant_id uuid, p_dispatch_request_id uuid, p_held_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN tenant_guard.give_up_reversal(v_tenant, p_dispatch_request_id, p_held_token);
END;
$function$;
REVOKE ALL ON FUNCTION public.give_up_reversal(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.give_up_reversal(uuid, uuid, bigint) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
