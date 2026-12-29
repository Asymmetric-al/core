-- AL-2671 FR-114 (AL-2686 WP13). A donor from a confirmed import can claim
-- their record.
--
-- An import writes a donor's e-mail address with the source 'unproven', and an
-- account claim opens only for a proven address. After an import has started, an
-- administrator can now state for the whole import that its addresses came from
-- the donors. private.import_address_confirmations keeps one row for each import:
-- the statement, who made it, under which assignment and when, and the same for
-- its withdrawal. The reason goes to public.audit_logs.
--
-- The statement is read each time a claim is asked for, gets its token and is
-- redeemed. Nothing is copied to the donors, so a withdrawal and a reversal count
-- at once and a donor stays untouched for the reversal. The donor still proves the
-- mailbox with a one-time link. A withdrawal also closes the open claims of people
-- from this import that it leaves without a proven address, so a later statement
-- does not revive a link that was sent before it. Claims of people from another
-- import stay as they are. The statement counts only for a person whose
-- address has not changed since the import, and never for an address that another
-- person of the organization also uses: somebody recorded in
-- public.crm_shared_mailboxes, or a second donor whose address differs only by a
-- hidden character. A merged record counts for its survivor. The second look uses
-- donors_tenant_email_normalized_uidx: the ICU order of our databases (en-US) puts
-- such an address next to the clean one, so only the neighbours are read. OFFSET 0
-- keeps that read first: without it the planner cleans every address of the
-- organization. It does not see the Hangul fillers U+115F, U+1160 and U+3164 or
-- the blank Braille sign U+2800, which that order does not ignore, nor anything
-- under another collation.
--
-- private.account_claim_donor and private.account_claim_donor_by_id report such an
-- address as 'staff', which the three claim commands already accept; those
-- commands do not change. tenant_guard.import_batch_status gains the key
-- 'addresses'. Signatures, owners, modes, search_path and grants of the replaced
-- functions stay as they were.
--
-- Expand only: the running release ignores the new key and never calls the new
-- command, and until somebody uses the command every answer is as before. No large
-- table is altered, scanned or written. No mail is sent.
--
-- Recovery. This file runs in one transaction. A second run fails because the
-- table exists and changes nothing. This read-only check is true only once this
-- file has committed:
-- Check begins
-- SELECT pg_catalog.to_regclass('private.import_address_confirmations') IS NOT NULL
--    AND NOT EXISTS (
--      SELECT 1
--        FROM pg_catalog.unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r(name)
--       WHERE pg_catalog.has_table_privilege(
--               r.name, pg_catalog.to_regclass('private.import_address_confirmations'),
--               'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
--    )
--    AND 2 = (
--      SELECT pg_catalog.count(*)
--        FROM pg_catalog.pg_proc
--       WHERE oid IN (
--               pg_catalog.to_regprocedure('private.account_claim_donor(uuid,text,uuid)'),
--               pg_catalog.to_regprocedure('private.account_claim_donor_by_id(uuid,uuid,uuid)')
--             )
--         AND pg_catalog.strpos(prosrc, 'private.import_address_confirmed(') > 0
--    ) AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing".
--
-- Grants: docs/security/function-execute-grants/al-2671-fr114-imported-donor-claim.md.
-- Down: the matching rollback_ file of the same name.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.import_address_confirmations (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  batch_id UUID NOT NULL,
  statement TEXT NOT NULL,
  confirmed_by UUID NOT NULL,
  confirmed_assignment_id UUID NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL,
  withdrawn_by UUID,
  withdrawn_assignment_id UUID,
  withdrawn_at TIMESTAMPTZ,
  CONSTRAINT import_address_confirmations_pkey PRIMARY KEY (tenant_id, batch_id),
  CONSTRAINT import_address_confirmations_batch_same_tenant_fk
    FOREIGN KEY (tenant_id, batch_id)
    REFERENCES private.import_batches (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT import_address_confirmations_statement_check
    CHECK (statement IN ('donor_addresses_v1')),
  CONSTRAINT import_address_confirmations_withdrawn_check
    CHECK (pg_catalog.num_nonnulls(withdrawn_by, withdrawn_assignment_id, withdrawn_at) IN (0, 3))
);

ALTER TABLE private.import_address_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.import_address_confirmations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.import_address_confirmations
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE private.import_address_confirmations TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.import_address_confirmations
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

COMMENT ON TABLE private.import_address_confirmations IS
  'One row for each import whose donor addresses an administrator confirmed (AL-2671 FR-114): the statement, who made it, under which assignment and when, and the same for its withdrawal. Written only by tenant_guard.confirm_import_addresses and read through private.import_address_confirmed and tenant_guard.import_batch_status. The reasons are in public.audit_logs.';

COMMENT ON TABLE private.donor_email_provenance IS
  'Where a donor''s address came from (AL-2678): unproven, giver (a new gift''s donor, private.insert_giver_donor) or staff (a staff confirmation), and a revision that moves by one whenever the organization or normalized address changes. Written only by trigger zy_donor_email_provenance and postgres-owned functions; no API role reads or writes it. Only a proven address opens a claim, and a claim binds the revision at its token step. An address from a confirmed import stays unproven here; private.import_address_confirmed decides at the claim (AL-2671 FR-114).';

CREATE FUNCTION private.is_shared_mailbox_name(p_email TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.regexp_replace(
           pg_catalog.split_part(
             pg_catalog.split_part(pg_catalog.lower(p_email), '@', 1), '+', 1
           ),
           '[._-]', '', 'g'
         ) = ANY (ARRAY[
           'accounting', 'accounts', 'admin', 'administration', 'administrator', 'billing',
           'bookkeeper', 'bookkeeping', 'church', 'contact', 'donate', 'donations', 'donotreply',
           'email', 'enquiries', 'finance', 'giving', 'hello', 'help', 'info', 'information',
           'inquiries', 'mail', 'missions', 'na', 'nobody', 'noemail', 'none', 'noreply', 'office',
           'postmaster', 'reception', 'secretary', 'support', 'team', 'test', 'treasurer',
           'treasury', 'unknown', 'webmaster'
         ])
      OR pg_catalog.split_part(pg_catalog.lower(p_email), '@', 2)
         ~ '(^|\.)(example\.(com|net|org)|invalid|localhost)$';
$$;

CREATE FUNCTION private.import_address_confirmed(p_tenant_id UUID, p_donor_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.donors AS d
      JOIN private.donor_email_provenance AS p
        ON p.tenant_id = d.tenant_id AND p.donor_id = d.id
      JOIN public.parties AS y
        ON y.tenant_id = d.tenant_id AND y.id = d.party_id
      JOIN private.import_batches AS b
        ON b.tenant_id = d.tenant_id AND b.id = d.import_batch_id
      JOIN private.import_address_confirmations AS c
        ON c.tenant_id = b.tenant_id AND c.batch_id = b.id
     WHERE d.tenant_id = p_tenant_id
       AND d.id = p_donor_id
       AND p.email_source = 'unproven'
       AND p.email_revision = 1
       AND c.withdrawn_at IS NULL
       AND b.reverse_started_at IS NULL
       AND y.import_archived_at IS NULL
       AND d.status IS NOT DISTINCT FROM 'active'
       AND COALESCE(d.type, 'individual') = 'individual'
       AND private.is_shared_mailbox_name(d.email_normalized) IS FALSE
       AND public.donor_is_restricted_party(d) IS FALSE
       AND NOT EXISTS (
         SELECT 1
           FROM private.crm_people_at_email(d.tenant_id, d.email_normalized) AS known
          WHERE (known.person).id <> d.id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM (
             SELECT o.id, o.email_normalized
               FROM public.donors AS o
              WHERE o.tenant_id = d.tenant_id
                AND o.email_normalized > pg_catalog.left(private.crm_email_key(d.email_normalized), -1)
                AND o.email_normalized < private.crm_email_key(d.email_normalized) || '0'
             OFFSET 0
           ) AS neighbour
          WHERE neighbour.id <> d.id
            AND private.crm_email_key(neighbour.email_normalized) = private.crm_email_key(d.email_normalized)
            AND private.crm_surviving_donor(d.tenant_id, neighbour.id) <> d.id
       )
  );
$$;

CREATE FUNCTION private.donor_is_from_import(p_tenant_id UUID, p_donor_id UUID, p_batch_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.id = p_donor_id
       AND d.import_batch_id = p_batch_id
  );
$$;

REVOKE ALL ON FUNCTION private.is_shared_mailbox_name(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.donor_is_from_import(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.donor_is_from_import(UUID, UUID, UUID) TO tenant_guard;
REVOKE ALL ON FUNCTION private.import_address_confirmed(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

DO $patch$
DECLARE
  v_target CONSTANT regprocedure := 'private.account_claim_donor(uuid,text,uuid)'::regprocedure;
  v_old CONSTANT text := $old$COALESCE(p.email_source, 'unproven'), p.email_revision,$old$;
  v_new CONSTANT text := $new$CASE
           WHEN private.import_address_confirmed(d.tenant_id, d.id) THEN 'staff'
           ELSE COALESCE(p.email_source, 'unproven')
         END,
         p.email_revision,$new$;
  v_body text := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF length(v_body) - length(replace(v_body, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_target;
  END IF;
  EXECUTE replace(v_body, v_old, v_new);
END $patch$;

DO $patch$
DECLARE
  v_target CONSTANT regprocedure := 'private.account_claim_donor_by_id(uuid,uuid,uuid)'::regprocedure;
  v_old CONSTANT text := $old$COALESCE(p.email_source, 'unproven'), p.email_revision,$old$;
  v_new CONSTANT text := $new$CASE
           WHEN private.import_address_confirmed(d.tenant_id, d.id) THEN 'staff'
           ELSE COALESCE(p.email_source, 'unproven')
         END,
         p.email_revision,$new$;
  v_body text := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF length(v_body) - length(replace(v_body, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_target;
  END IF;
  EXECUTE replace(v_body, v_old, v_new);
END $patch$;

DO $patch$
DECLARE
  v_target CONSTANT regprocedure := 'tenant_guard.import_batch_status(uuid,uuid,bigint)'::regprocedure;
  v_old CONSTANT text := $old$    'reversal', v_reversal
$old$;
  v_new CONSTANT text := $new$    'reversal', v_reversal,
    'addresses', (
      SELECT pg_catalog.jsonb_build_object(
               'confirmed_at', c.confirmed_at,
               'withdrawn_at', c.withdrawn_at
             )
        FROM private.import_address_confirmations AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.batch_id = p_batch_id
    )
$new$;
  v_body text := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF length(v_body) - length(replace(v_body, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_target;
  END IF;
  EXECUTE replace(v_body, v_old, v_new);
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.confirm_import_addresses(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_action TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_batch private.import_batches%ROWTYPE;
  v_confirmed BOOLEAN;
  v_reason TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  IF tenant_guard.request_assignment_id() IS NULL
     OR v_ctx.role IS DISTINCT FROM 'staff'
     OR v_ctx.is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: active tenant administrator staff assignment is required'
      USING ERRCODE = '42501';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  v_reason := pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF v_reason = '' THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  IF p_action IS NULL OR p_action NOT IN ('confirm', 'withdraw') THEN
    RAISE EXCEPTION 'Invalid import action' USING ERRCODE = '22023';
  END IF;

  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = v_ctx.tenant_id
     AND b.id = p_batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_action = 'confirm'
     AND (
       v_batch.reverse_started_at IS NOT NULL
       OR (v_batch.state = 'committed' OR v_batch.phase IS NOT DISTINCT FROM 'apply') IS NOT TRUE
     ) THEN
    RAISE EXCEPTION 'The addresses of this import cannot be confirmed in its current state'
      USING ERRCODE = '55000';
  END IF;

  SELECT c.withdrawn_at IS NULL
    INTO v_confirmed
    FROM private.import_address_confirmations AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.batch_id = p_batch_id;

  IF COALESCE(v_confirmed, false) = (p_action = 'confirm') THEN
    RETURN tenant_guard.import_batch_status(v_ctx.tenant_id, p_batch_id, 0);
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF p_action = 'confirm' THEN
    INSERT INTO private.import_address_confirmations AS c (
      tenant_id, batch_id, statement, confirmed_by, confirmed_assignment_id, confirmed_at
    )
    VALUES (
      v_ctx.tenant_id, p_batch_id, 'donor_addresses_v1', v_ctx.actor_id, v_ctx.assignment_id, v_now
    )
    ON CONFLICT (tenant_id, batch_id) DO UPDATE
      SET statement = EXCLUDED.statement,
          confirmed_by = EXCLUDED.confirmed_by,
          confirmed_assignment_id = EXCLUDED.confirmed_assignment_id,
          confirmed_at = EXCLUDED.confirmed_at,
          withdrawn_by = NULL,
          withdrawn_assignment_id = NULL,
          withdrawn_at = NULL;
  ELSE
    UPDATE private.import_address_confirmations AS c
       SET withdrawn_by = v_ctx.actor_id,
           withdrawn_assignment_id = v_ctx.assignment_id,
           withdrawn_at = v_now
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.batch_id = p_batch_id;

    PERFORM r.id
       FROM public.account_claim_requests AS r
      WHERE r.tenant_id = v_ctx.tenant_id
        AND r.status = 'pending'
        AND private.donor_is_from_import(r.tenant_id, r.donor_id, p_batch_id)
      ORDER BY r.id
        FOR UPDATE;

    UPDATE public.account_claim_requests AS r
       SET status = 'expired',
           resolved_at = v_now,
           updated_at = v_now
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.status = 'pending'
       AND private.donor_is_from_import(r.tenant_id, r.donor_id, p_batch_id)
       AND EXISTS (
         SELECT 1
           FROM private.account_claim_donor_by_id(v_ctx.tenant_id, r.donor_id, v_ctx.actor_id) AS d
          WHERE d.email_source = 'unproven'
       );
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    CASE p_action WHEN 'confirm' THEN 'import.addresses_confirmed' ELSE 'import.addresses_withdrawn' END,
    'import_batch',
    p_batch_id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'reason', v_reason,
      'statement', 'donor_addresses_v1'
    )
  );

  RETURN tenant_guard.import_batch_status(v_ctx.tenant_id, p_batch_id, 0);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_import_addresses(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_import_addresses(UUID, UUID, TEXT, TEXT)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.confirm_import_addresses(p_batch_id UUID, p_action TEXT, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  BEGIN
    v_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_tenant_id := NULL;
  END;

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.confirm_import_addresses(v_tenant_id, p_batch_id, p_action, p_reason);
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_import_addresses(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_import_addresses(UUID, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
