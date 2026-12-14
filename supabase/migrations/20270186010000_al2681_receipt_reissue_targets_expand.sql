-- AL-2681 / AL-2671: expand private.receipt_reissues so one row can carry mail
-- owed for a facts version, backfill surrogate row identities only, and correct
-- the label worker's lock order (gift advisory lock before queue row lock).
--
-- Valid row shapes (previous_facts_id, successor_facts_id, completed_at, mail_reason):
-- - Pending or stale-completed label request: previous_facts_id NOT NULL,
--   successor_facts_id NULL, completed_at NULL or NOT NULL, mail_reason = 'label'.
-- - Completed predecessor-bearing row: previous_facts_id NOT NULL,
--   successor_facts_id NOT NULL (version > previous), completed_at NOT NULL,
--   mail_reason IN ('label', 'first', 'money', 'source_correction').
-- - Mail-only target (no predecessor): previous_facts_id NULL,
--   successor_facts_id NOT NULL, completed_at NOT NULL,
--   mail_reason IN ('first', 'money', 'source_correction') (never 'label').
-- - Short-lived reopened label request: previous_facts_id NOT NULL,
--   successor_facts_id NOT NULL (version > previous), completed_at NULL,
--   mail_reason IN ('label', 'first', 'money', 'source_correction'): a label
--   request reopened by a publication change that raced the worker; the next
--   pass re-reads the head, queues the head if it needs a reissue, and
--   completes the row without overwriting its successor.
--
-- Expand-only contract:
-- - Keeps existing tenant composite FKs, forced RLS, private ownership, and
--   every table and function revocation intact.
-- - Keeps previous_facts_id unique for non-null values so existing ON CONFLICT
--   upserts continue working unchanged; keeps successor_facts_id unique.
-- - Uses a short lock_timeout and adds all new checks and foreign keys NOT VALID,
--   followed by separate VALIDATE CONSTRAINT statements.
-- - Requires a predecessor whenever mail_reason = 'label'
--   (receipt_reissues_label_requires_predecessor_check) and requires
--   completed_at on mail-only rows without a predecessor
--   (receipt_reissues_mail_only_completed_check).
-- - Avoids adding an index on public.gift_receipt_facts (immutable large table);
--   enforces same-gift fact references, ascending version order, and same-gift
--   receipt primary_delivery_id via preflight verification and a BEFORE INSERT OR
--   UPDATE trigger owned by postgres.
-- - Installs no producer for first, money, or source_correction mail reasons.
--   The label mail path (due_receipt_reissues and
--   register_reissued_receipt_delivery) is defined by previous_facts_id IS NOT NULL;
--   mail_reason records the obligation and selects nothing until the consumer
--   piece, so nothing new is owed, opened, or sent.
-- - Rollback refuses with SQLSTATE 55000 if any row carries expanded state.
--
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- LOCK TABLE private.receipt_reissues IN ACCESS EXCLUSIVE MODE;
-- DO $guard$
-- BEGIN
--   IF EXISTS (
--     SELECT 1
--       FROM private.receipt_reissues
--      WHERE previous_facts_id IS NULL
--         OR mail_reason IS DISTINCT FROM 'label'
--         OR (mail_disposition IS NOT NULL
--             AND mail_disposition NOT IN ('automatic','staff','uncertain','ineligible','opened'))
--         OR next_attempt_at IS NOT NULL
--         OR failure_count IS DISTINCT FROM 0
--         OR reason_code IS NOT NULL
--         OR primary_delivery_id IS NOT NULL
--   ) THEN
--     RAISE EXCEPTION 'Expanded receipt reissue rows are present. Keep the expanded schema.' USING ERRCODE = '55000';
--   END IF;
-- END $guard$;
-- CREATE OR REPLACE FUNCTION private.process_receipt_reissues(p_limit integer) RETURNS void
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
-- DECLARE
--   fact public.gift_receipt_facts%ROWTYPE;
--   task private.receipt_reissues%ROWTYPE;
--   next_id uuid;
-- BEGIN
--   PERFORM private.scan_receipt_reissue_rollout();
--   FOR task IN SELECT q.* FROM private.receipt_reissues q WHERE q.completed_at IS NULL
--        ORDER BY q.posted_gift_id,q.previous_facts_id LIMIT p_limit FOR UPDATE SKIP LOCKED LOOP
--     PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(task.posted_gift_id::text,2681));
--     SELECT f.* INTO STRICT fact FROM public.gift_receipt_facts f
--       WHERE (f.tenant_id,f.posted_gift_id)=(task.tenant_id,task.posted_gift_id) ORDER BY f.facts_version DESC LIMIT 1;
--     IF fact.id<>task.previous_facts_id THEN
--       IF private.receipt_facts_need_reissue(fact) THEN
--         INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id)
--           VALUES(fact.tenant_id,fact.posted_gift_id,fact.id) ON CONFLICT DO NOTHING;
--       END IF;
--       UPDATE private.receipt_reissues SET completed_at=clock_timestamp() WHERE previous_facts_id=task.previous_facts_id;
--       CONTINUE;
--     END IF;
--     INSERT INTO public.gift_receipt_facts(tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version,fact_reason,
--         donor_legal_name,donor_address,issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,
--         total_amount_cents,tax_deductible_amount_cents,issued_at,lines_snapshot)
--     VALUES(fact.tenant_id,fact.posted_gift_id,fact.legal_entity_id,fact.donor_id,fact.receipt_number,fact.facts_version+1,'worker_restricted',
--         fact.donor_legal_name,fact.donor_address,fact.issuer_legal_name,fact.issuer_country_code,fact.issuer_tax_id,fact.currency,fact.gift_date,
--         fact.total_amount_cents,fact.tax_deductible_amount_cents,fact.issued_at,private.publication_safe_receipt_lines(fact.tenant_id,fact.lines_snapshot))
--     RETURNING id INTO next_id;
--     UPDATE private.receipt_reissues SET successor_facts_id=next_id,completed_at=clock_timestamp() WHERE previous_facts_id=task.previous_facts_id;
--   END LOOP;
-- END $$;
-- CREATE OR REPLACE FUNCTION private.due_receipt_reissues(p_limit integer) RETURNS jsonb
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
-- DECLARE task record; decision text; due jsonb:='[]'::jsonb;
-- BEGIN
--   FOR task IN SELECT q.previous_facts_id,q.tenant_id,q.successor_facts_id,g.staged_gift_id,f.donor_id
--       FROM private.receipt_reissues q JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(q.tenant_id,q.posted_gift_id)
--       JOIN public.gift_receipt_facts f ON (f.tenant_id,f.id)=(q.tenant_id,q.successor_facts_id)
--       WHERE (q.mail_disposition IS NULL OR q.mail_disposition='uncertain')
--         AND EXISTS(SELECT 1 FROM public.gift_receipt_files r WHERE (r.tenant_id,r.facts_id)=(f.tenant_id,f.id) AND r.status='ready')
--       ORDER BY (q.mail_disposition IS NOT DISTINCT FROM 'uncertain'),q.requested_at,q.previous_facts_id LIMIT p_limit FOR UPDATE OF q SKIP LOCKED LOOP
--     IF authz.receipt_version_obsolete(task.tenant_id,task.staged_gift_id,task.successor_facts_id::text) THEN
--       decision:='ineligible';
--     ELSE
--       decision:=private.reissue_delivery_disposition(task.tenant_id,task.staged_gift_id,task.donor_id);
--     END IF;
--     IF decision='automatic' THEN
--       due:=due||jsonb_build_object('tenant_id',task.tenant_id,'staged_gift_id',task.staged_gift_id,'facts_id',task.successor_facts_id);
--       UPDATE private.receipt_reissues SET mail_disposition=NULL,requested_at=clock_timestamp() WHERE previous_facts_id=task.previous_facts_id;
--     ELSIF decision='uncertain' THEN
--       UPDATE private.receipt_reissues SET mail_disposition='uncertain',requested_at=clock_timestamp() WHERE previous_facts_id=task.previous_facts_id;
--     ELSE
--       UPDATE private.receipt_reissues SET mail_disposition=COALESCE(decision,'ineligible') WHERE previous_facts_id=task.previous_facts_id;
--     END IF;
--   END LOOP;
--   RETURN due;
-- END $$;
-- CREATE OR REPLACE FUNCTION private.register_reissued_receipt_delivery() RETURNS trigger
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
-- DECLARE target private.receipt_reissues%ROWTYPE;
-- BEGIN
--   IF NEW.status='not_sent' AND NEW.error_code='sender_missing' THEN
--     RAISE EXCEPTION 'Sender is not connected for receipt reissue.' USING ERRCODE='40001';
--   END IF;
--   SELECT q.* INTO target
--     FROM private.receipt_reissues q JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(q.tenant_id,q.posted_gift_id)
--     WHERE q.tenant_id=NEW.tenant_id AND q.successor_facts_id::text=NEW.metadata->>'restriction_reissue'
--       AND g.staged_gift_id=NEW.staged_gift_id FOR UPDATE OF q;
--   IF NOT FOUND OR NEW.idempotency_key IS DISTINCT FROM 'receipt-reissue/'||target.successor_facts_id::text
--       OR (NEW.status IN ('pending','submitting') AND NEW.metadata->>'receipt_facts_id' IS DISTINCT FROM target.successor_facts_id::text)
--       OR authz.receipt_version_obsolete(NEW.tenant_id,NEW.staged_gift_id,target.successor_facts_id::text)
--       OR EXISTS(SELECT 1 FROM public.gift_receipt_facts f WHERE (f.tenant_id,f.posted_gift_id)=(target.tenant_id,target.posted_gift_id)
--          AND f.facts_version>(SELECT a.facts_version FROM public.gift_receipt_facts a WHERE a.id=target.successor_facts_id))
--       OR private.reissue_delivery_disposition(NEW.tenant_id,NEW.staged_gift_id,NEW.recipient_id) IS DISTINCT FROM 'automatic' THEN
--     RAISE EXCEPTION 'Receipt reissue is no longer due.' USING ERRCODE='40001';
--   END IF;
--   UPDATE private.receipt_reissues SET mail_disposition='opened' WHERE previous_facts_id=target.previous_facts_id;
--   RETURN NEW;
-- END $$;
-- DROP TRIGGER IF EXISTS receipt_reissues_validate_refs ON private.receipt_reissues;
-- DROP FUNCTION IF EXISTS private.validate_receipt_reissue_refs();
-- DROP INDEX IF EXISTS private.receipt_reissues_due_unlinked;
-- DROP INDEX IF EXISTS private.receipt_reissues_gift_current;
-- ALTER TABLE private.receipt_reissues
--   DROP CONSTRAINT IF EXISTS receipt_reissues_delivery_requires_successor_check,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_mail_only_completed_check,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_label_requires_predecessor_check,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_distinct_facts_check,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_facts_reference_check,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_next_attempt_at_check,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_reason_code_check,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_failure_count_check,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_mail_reason_check,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_primary_delivery_fk,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_posted_gift_fk,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_primary_delivery_id_key,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_mail_disposition_check;
-- ALTER TABLE private.receipt_reissues
--   ADD CONSTRAINT receipt_reissues_mail_disposition_check
--     CHECK (mail_disposition IN ('automatic','staff','uncertain','ineligible','opened'));
-- ALTER TABLE private.receipt_reissues
--   DROP CONSTRAINT IF EXISTS receipt_reissues_pkey,
--   DROP CONSTRAINT IF EXISTS receipt_reissues_previous_facts_id_key;
-- ALTER TABLE private.receipt_reissues
--   ALTER COLUMN previous_facts_id SET NOT NULL,
--   ADD CONSTRAINT receipt_reissues_pkey PRIMARY KEY (previous_facts_id);
-- ALTER TABLE private.receipt_reissues
--   DROP COLUMN IF EXISTS primary_delivery_id,
--   DROP COLUMN IF EXISTS reason_code,
--   DROP COLUMN IF EXISTS failure_count,
--   DROP COLUMN IF EXISTS next_attempt_at,
--   DROP COLUMN IF EXISTS mail_reason,
--   DROP COLUMN IF EXISTS id;
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.receipt_reissues
  ADD COLUMN IF NOT EXISTS id uuid,
  ADD COLUMN IF NOT EXISTS mail_reason text NOT NULL DEFAULT 'label',
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS failure_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reason_code text,
  ADD COLUMN IF NOT EXISTS primary_delivery_id uuid;

UPDATE private.receipt_reissues
   SET id = pg_catalog.gen_random_uuid()
 WHERE id IS NULL;

ALTER TABLE private.receipt_reissues
  ALTER COLUMN id SET DEFAULT pg_catalog.gen_random_uuid();

DO $prepare_id_not_null$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_attribute
     WHERE attrelid = 'private.receipt_reissues'::regclass
       AND attname = 'id'
       AND NOT attnotnull
  ) AND NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_id_not_null_check'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_id_not_null_check CHECK (id IS NOT NULL) NOT VALID;
  END IF;
END $prepare_id_not_null$;

DO $validate_id_not_null$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_id_not_null_check'
  ) THEN
    ALTER TABLE private.receipt_reissues
      VALIDATE CONSTRAINT receipt_reissues_id_not_null_check;
    ALTER TABLE private.receipt_reissues
      ALTER COLUMN id SET NOT NULL;
    ALTER TABLE private.receipt_reissues
      DROP CONSTRAINT receipt_reissues_id_not_null_check;
  END IF;
END $validate_id_not_null$;

DO $swap_pk$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_pkey'
       AND pg_catalog.pg_get_constraintdef(oid) = 'PRIMARY KEY (previous_facts_id)'
  ) THEN
    ALTER TABLE private.receipt_reissues
      DROP CONSTRAINT receipt_reissues_pkey;
    ALTER TABLE private.receipt_reissues
      ALTER COLUMN previous_facts_id DROP NOT NULL;
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_pkey PRIMARY KEY (id);
  END IF;
END $swap_pk$;

ALTER TABLE private.receipt_reissues
  ALTER COLUMN previous_facts_id DROP NOT NULL;

DO $add_keys_and_constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_previous_facts_id_key'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_previous_facts_id_key UNIQUE (previous_facts_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_primary_delivery_id_key'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_primary_delivery_id_key UNIQUE (primary_delivery_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_mail_disposition_check'
       AND pg_catalog.pg_get_constraintdef(oid) LIKE '%''held''%'
  ) THEN
    ALTER TABLE private.receipt_reissues
      DROP CONSTRAINT IF EXISTS receipt_reissues_mail_disposition_check;
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_mail_disposition_check
      CHECK (mail_disposition IN (
        'automatic','staff','uncertain','ineligible','opened',
        'held','superseded','not_due','satisfied','review'
      )) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_mail_reason_check'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_mail_reason_check
      CHECK (mail_reason IN ('first','money','label','source_correction')) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_failure_count_check'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_failure_count_check
      CHECK (failure_count BETWEEN 0 AND 10) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_reason_code_check'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_reason_code_check
      CHECK (reason_code IS NULL OR reason_code COLLATE "C" ~ '^[a-z][a-z0-9_]{1,63}$') NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_next_attempt_at_check'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_next_attempt_at_check
      CHECK (next_attempt_at IS NULL OR pg_catalog.isfinite(next_attempt_at)) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_facts_reference_check'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_facts_reference_check
      CHECK (previous_facts_id IS NOT NULL OR successor_facts_id IS NOT NULL) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_distinct_facts_check'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_distinct_facts_check
      CHECK (
        previous_facts_id IS NULL
        OR successor_facts_id IS NULL
        OR previous_facts_id <> successor_facts_id
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_label_requires_predecessor_check'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_label_requires_predecessor_check
      CHECK (mail_reason <> 'label' OR previous_facts_id IS NOT NULL) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_mail_only_completed_check'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_mail_only_completed_check
      CHECK (previous_facts_id IS NOT NULL OR completed_at IS NOT NULL) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_delivery_requires_successor_check'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_delivery_requires_successor_check
      CHECK (primary_delivery_id IS NULL OR successor_facts_id IS NOT NULL) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_posted_gift_fk'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_posted_gift_fk
      FOREIGN KEY (tenant_id, posted_gift_id)
      REFERENCES public.posted_gifts(tenant_id, id) ON DELETE RESTRICT NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.receipt_reissues'::regclass
       AND conname = 'receipt_reissues_primary_delivery_fk'
  ) THEN
    ALTER TABLE private.receipt_reissues
      ADD CONSTRAINT receipt_reissues_primary_delivery_fk
      FOREIGN KEY (tenant_id, primary_delivery_id)
      REFERENCES public.email_send_logs(tenant_id, id) ON DELETE RESTRICT NOT VALID;
  END IF;
END $add_keys_and_constraints$;

ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_mail_disposition_check;
ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_mail_reason_check;
ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_failure_count_check;
ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_reason_code_check;
ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_next_attempt_at_check;
ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_facts_reference_check;
ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_distinct_facts_check;
ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_label_requires_predecessor_check;
ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_mail_only_completed_check;
ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_delivery_requires_successor_check;
ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_posted_gift_fk;
ALTER TABLE private.receipt_reissues VALIDATE CONSTRAINT receipt_reissues_primary_delivery_fk;

DO $verify_refs$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM private.receipt_reissues q
      LEFT JOIN public.gift_receipt_facts prev
        ON (prev.tenant_id, prev.id) = (q.tenant_id, q.previous_facts_id)
      LEFT JOIN public.gift_receipt_facts succ
        ON (succ.tenant_id, succ.id) = (q.tenant_id, q.successor_facts_id)
      LEFT JOIN public.posted_gifts g
        ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
      LEFT JOIN public.email_send_logs l
        ON (l.tenant_id, l.id) = (q.tenant_id, q.primary_delivery_id)
     WHERE (q.mail_reason = 'label' AND q.previous_facts_id IS NULL)
        OR (q.previous_facts_id IS NULL AND q.completed_at IS NULL)
        OR (q.previous_facts_id IS NOT NULL AND prev.posted_gift_id IS DISTINCT FROM q.posted_gift_id)
        OR (q.successor_facts_id IS NOT NULL AND succ.posted_gift_id IS DISTINCT FROM q.posted_gift_id)
        OR (q.previous_facts_id IS NOT NULL AND q.successor_facts_id IS NOT NULL AND succ.facts_version <= prev.facts_version)
        OR (q.primary_delivery_id IS NOT NULL AND (
             l.purpose IS DISTINCT FROM 'receipt'
             OR g.staged_gift_id IS NULL
             OR l.staged_gift_id IS NULL
             OR l.staged_gift_id <> g.staged_gift_id
           ))
  ) THEN
    RAISE EXCEPTION 'Existing private.receipt_reissues rows violate same-gift fact or delivery references.' USING ERRCODE = '23514';
  END IF;
END $verify_refs$;

CREATE OR REPLACE FUNCTION private.validate_receipt_reissue_refs() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  prev_gift uuid;
  prev_version integer;
  succ_gift uuid;
  succ_version integer;
  gift_staged_id uuid;
  delivery_staged_id uuid;
  delivery_purpose text;
BEGIN
  IF TG_OP = 'UPDATE'
     AND (OLD.tenant_id, OLD.posted_gift_id, OLD.previous_facts_id, OLD.successor_facts_id, OLD.primary_delivery_id)
         IS NOT DISTINCT FROM
         (NEW.tenant_id, NEW.posted_gift_id, NEW.previous_facts_id, NEW.successor_facts_id, NEW.primary_delivery_id) THEN
    RETURN NEW;
  END IF;

  IF NEW.previous_facts_id IS NOT NULL THEN
    SELECT f.posted_gift_id, f.facts_version
      INTO prev_gift, prev_version
      FROM public.gift_receipt_facts f
     WHERE (f.tenant_id, f.id) = (NEW.tenant_id, NEW.previous_facts_id);

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Receipt reissue previous facts must exist in the same tenant.' USING ERRCODE = '23503';
    END IF;

    IF prev_gift IS DISTINCT FROM NEW.posted_gift_id THEN
      RAISE EXCEPTION 'Receipt reissue previous facts must belong to the same posted gift.' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.successor_facts_id IS NOT NULL THEN
    SELECT f.posted_gift_id, f.facts_version
      INTO succ_gift, succ_version
      FROM public.gift_receipt_facts f
     WHERE (f.tenant_id, f.id) = (NEW.tenant_id, NEW.successor_facts_id);

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Receipt reissue successor facts must exist in the same tenant.' USING ERRCODE = '23503';
    END IF;

    IF succ_gift IS DISTINCT FROM NEW.posted_gift_id THEN
      RAISE EXCEPTION 'Receipt reissue successor facts must belong to the same posted gift.' USING ERRCODE = '23514';
    END IF;

    IF prev_version IS NOT NULL AND succ_version <= prev_version THEN
      RAISE EXCEPTION 'Receipt reissue successor facts version must exceed previous facts version.' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.primary_delivery_id IS NOT NULL THEN
    SELECT g.staged_gift_id
      INTO gift_staged_id
      FROM public.posted_gifts g
     WHERE (g.tenant_id, g.id) = (NEW.tenant_id, NEW.posted_gift_id);

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Receipt reissue posted gift must exist in the same tenant.' USING ERRCODE = '23503';
    END IF;

    SELECT l.staged_gift_id, l.purpose
      INTO delivery_staged_id, delivery_purpose
      FROM public.email_send_logs l
     WHERE (l.tenant_id, l.id) = (NEW.tenant_id, NEW.primary_delivery_id);

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Receipt reissue primary delivery must exist in the same tenant.' USING ERRCODE = '23503';
    END IF;

    IF delivery_purpose IS DISTINCT FROM 'receipt'
       OR gift_staged_id IS NULL
       OR delivery_staged_id IS NULL
       OR delivery_staged_id <> gift_staged_id THEN
      RAISE EXCEPTION 'Receipt reissue primary delivery must be a receipt delivery for the same posted gift.' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END $$;

ALTER FUNCTION private.validate_receipt_reissue_refs() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.validate_receipt_reissue_refs() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE TRIGGER receipt_reissues_validate_refs
  BEFORE INSERT OR UPDATE ON private.receipt_reissues
  FOR EACH ROW
  EXECUTE FUNCTION private.validate_receipt_reissue_refs();

CREATE INDEX IF NOT EXISTS receipt_reissues_due_unlinked
  ON private.receipt_reissues (next_attempt_at NULLS FIRST, id)
  WHERE successor_facts_id IS NOT NULL
    AND primary_delivery_id IS NULL
    AND (mail_disposition IS NULL OR mail_disposition IN ('automatic', 'uncertain'));

CREATE INDEX IF NOT EXISTS receipt_reissues_gift_current
  ON private.receipt_reissues (tenant_id, posted_gift_id, id)
  WHERE mail_disposition IS NULL
     OR mail_disposition NOT IN ('superseded', 'not_due', 'satisfied', 'ineligible');

CREATE OR REPLACE FUNCTION private.process_receipt_reissues(p_limit integer) RETURNS void
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  candidate record;
  fact public.gift_receipt_facts%ROWTYPE;
  task private.receipt_reissues%ROWTYPE;
  next_id uuid;
BEGIN
  PERFORM private.scan_receipt_reissue_rollout();
  FOR candidate IN
    SELECT q.id, q.posted_gift_id
      FROM private.receipt_reissues q
     WHERE q.completed_at IS NULL
       AND q.previous_facts_id IS NOT NULL
     ORDER BY q.posted_gift_id, q.previous_facts_id, q.id
     LIMIT p_limit
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(candidate.posted_gift_id::text, 2681)
    );
    SELECT q.*
      INTO task
      FROM private.receipt_reissues q
     WHERE q.id = candidate.id
       AND q.completed_at IS NULL
       AND q.previous_facts_id IS NOT NULL
       FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    SELECT f.*
      INTO STRICT fact
      FROM public.gift_receipt_facts f
     WHERE (f.tenant_id, f.posted_gift_id) = (task.tenant_id, task.posted_gift_id)
     ORDER BY f.facts_version DESC
     LIMIT 1;
    IF fact.id <> task.previous_facts_id THEN
      IF private.receipt_facts_need_reissue(fact) THEN
        INSERT INTO private.receipt_reissues(tenant_id, posted_gift_id, previous_facts_id)
          VALUES (fact.tenant_id, fact.posted_gift_id, fact.id)
          ON CONFLICT DO NOTHING;
      END IF;
      UPDATE private.receipt_reissues
         SET completed_at = pg_catalog.clock_timestamp()
       WHERE id = task.id;
      CONTINUE;
    END IF;
    INSERT INTO public.gift_receipt_facts(
      tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number,
      facts_version, fact_reason, donor_legal_name, donor_address,
      issuer_legal_name, issuer_country_code, issuer_tax_id, currency,
      gift_date, total_amount_cents, tax_deductible_amount_cents,
      issued_at, lines_snapshot
    )
    VALUES (
      fact.tenant_id, fact.posted_gift_id, fact.legal_entity_id, fact.donor_id, fact.receipt_number,
      fact.facts_version + 1, 'worker_restricted', fact.donor_legal_name, fact.donor_address,
      fact.issuer_legal_name, fact.issuer_country_code, fact.issuer_tax_id, fact.currency,
      fact.gift_date, fact.total_amount_cents, fact.tax_deductible_amount_cents,
      fact.issued_at, private.publication_safe_receipt_lines(fact.tenant_id, fact.lines_snapshot)
    )
    RETURNING id INTO next_id;
    UPDATE private.receipt_reissues
       SET successor_facts_id = next_id,
           completed_at = pg_catalog.clock_timestamp()
     WHERE id = task.id;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION private.due_receipt_reissues(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  task record;
  decision text;
  due jsonb := '[]'::jsonb;
BEGIN
  FOR task IN
    SELECT q.id, q.tenant_id, q.successor_facts_id, g.staged_gift_id, f.donor_id
      FROM private.receipt_reissues q
      JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
      JOIN public.gift_receipt_facts f ON (f.tenant_id, f.id) = (q.tenant_id, q.successor_facts_id)
     WHERE q.previous_facts_id IS NOT NULL
       AND (q.mail_disposition IS NULL OR q.mail_disposition = 'uncertain')
       AND EXISTS (
         SELECT 1
           FROM public.gift_receipt_files r
          WHERE (r.tenant_id, r.facts_id) = (f.tenant_id, f.id)
            AND r.status = 'ready'
       )
     ORDER BY (q.mail_disposition IS NOT DISTINCT FROM 'uncertain'), q.requested_at, q.previous_facts_id, q.id
     LIMIT p_limit
     FOR UPDATE OF q SKIP LOCKED
  LOOP
    IF authz.receipt_version_obsolete(task.tenant_id, task.staged_gift_id, task.successor_facts_id::text) THEN
      decision := 'ineligible';
    ELSE
      decision := private.reissue_delivery_disposition(task.tenant_id, task.staged_gift_id, task.donor_id);
    END IF;
    IF decision = 'automatic' THEN
      due := due || pg_catalog.jsonb_build_object(
        'tenant_id', task.tenant_id,
        'staged_gift_id', task.staged_gift_id,
        'facts_id', task.successor_facts_id
      );
      UPDATE private.receipt_reissues
         SET mail_disposition = NULL,
             requested_at = pg_catalog.clock_timestamp()
       WHERE id = task.id;
    ELSIF decision = 'uncertain' THEN
      UPDATE private.receipt_reissues
         SET mail_disposition = 'uncertain',
             requested_at = pg_catalog.clock_timestamp()
       WHERE id = task.id;
    ELSE
      UPDATE private.receipt_reissues
         SET mail_disposition = COALESCE(decision, 'ineligible')
       WHERE id = task.id;
    END IF;
  END LOOP;
  RETURN due;
END $$;

CREATE OR REPLACE FUNCTION private.register_reissued_receipt_delivery() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  target private.receipt_reissues%ROWTYPE;
BEGIN
  IF NEW.status = 'not_sent' AND NEW.error_code = 'sender_missing' THEN
    RAISE EXCEPTION 'Sender is not connected for receipt reissue.' USING ERRCODE = '40001';
  END IF;
  SELECT q.*
    INTO target
    FROM private.receipt_reissues q
    JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
   WHERE q.tenant_id = NEW.tenant_id
     AND q.successor_facts_id::text = NEW.metadata->>'restriction_reissue'
     AND g.staged_gift_id = NEW.staged_gift_id
     FOR UPDATE OF q;
  IF NOT FOUND
     OR target.previous_facts_id IS NULL
     OR NEW.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text
     OR (NEW.status IN ('pending', 'submitting') AND NEW.metadata->>'receipt_facts_id' IS DISTINCT FROM target.successor_facts_id::text)
     OR authz.receipt_version_obsolete(NEW.tenant_id, NEW.staged_gift_id, target.successor_facts_id::text)
     OR EXISTS (
       SELECT 1
         FROM public.gift_receipt_facts f
        WHERE (f.tenant_id, f.posted_gift_id) = (target.tenant_id, target.posted_gift_id)
          AND f.facts_version > (
            SELECT a.facts_version
              FROM public.gift_receipt_facts a
             WHERE a.id = target.successor_facts_id
          )
     )
     OR private.reissue_delivery_disposition(NEW.tenant_id, NEW.staged_gift_id, NEW.recipient_id) IS DISTINCT FROM 'automatic' THEN
    RAISE EXCEPTION 'Receipt reissue is no longer due.' USING ERRCODE = '40001';
  END IF;
  UPDATE private.receipt_reissues
     SET mail_disposition = 'opened'
   WHERE id = target.id;
  RETURN NEW;
END $$;

COMMIT;
