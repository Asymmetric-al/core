-- AL-1144 (Phase 21, P21-12), first part: finance says which missionaries and
-- funds feed which support assignment.
--
-- 1. private.field_support_sources: one appended row per giving target and
--    version (D6, ADR-0095: a separately versioned mapping that never changes
--    the account key). The newest version of a target counts, so a target
--    feeds at most one support assignment. A row without a support assignment
--    says that gifts to the target count nowhere from then on. The first
--    version of a target reaches back to the start, because it answers whose
--    gifts these were all along. Every later one begins when it is saved, so
--    it moves nothing that was given before.
--    The foreign keys keep target, support assignment and row in one Legal
--    Entity and refuse the reserved fee-cover fund.
--    The exact target counts. A gift to a fund looks for that fund's own row,
--    also when the fund names a missionary: funds.missionary_id can change.
--    private.accounting_mapping_versions (AL-1055) answers another question:
--    in which fund the books record a missionary's gifts.
--    private.import_person_touch marks a linked missionary as used, as on
--    every other table that names a worker, so that undoing their import
--    keeps them. It only marks ('latch') and refuses nothing.
-- 2. private.field_support_target_link(...): the row in force for one target
--    at one time, or none.
-- 3. tenant_guard.read_field_support_sources
--    (field_accounts.view_assignments) and
--    tenant_guard.set_field_support_source
--    (field_accounts.manage_assignments), with their public wrappers. Both
--    answer only for the Legal Entities the caller's assignment holds. The
--    reader names a protected missionary, and a fund of theirs, only by the
--    public name, as the fund mapping of AL-1055 does. The audit log, which
--    every staff member can read, gets IDs and never a name.
-- 4. Two indexes on public.funds, for the pages of the reader.
--
-- No row holds an amount, no gift is read, and nothing is linked by a guess
-- from a name. Field Accounts stay not started.
--
-- Expand only: nothing is backfilled and no existing row changes. No row of
-- the new table is ever changed or removed.
--
-- Locks. The command takes the locks of
-- tenant_guard.create_field_support_assignment in the same order, then one
-- advisory lock per target, field_support_source:<target id>, in the order of
-- the ids. effective_from is read after them. This file itself takes SHARE ROW
-- EXCLUSIVE on public.tenants, public.funds, public.missionaries and
-- private.field_support_assignments while the empty table is created and the
-- two indexes are built. lock_timeout = '5s' stops rather than queue behind
-- traffic.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('private.field_support_sources') IS NOT NULL;
-- Down: rollback_20270357365535_al1144_support_sources.sql, which refuses
-- while the table holds a row.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_support_sources (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  target_kind TEXT NOT NULL
    CONSTRAINT field_support_sources_kind_check CHECK (target_kind IN ('fund', 'missionary')),
  fund_id UUID,
  fund_is_fee_cover BOOLEAN NOT NULL DEFAULT false
    CONSTRAINT field_support_sources_fee_cover_check CHECK (NOT fund_is_fee_cover),
  missionary_id UUID,
  version BIGINT NOT NULL
    CONSTRAINT field_support_sources_version_check CHECK (version >= 1),
  support_assignment_id UUID,
  effective_from TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  command_line INTEGER NOT NULL
    CONSTRAINT field_support_sources_command_line_check CHECK (command_line >= 1),
  CONSTRAINT field_support_sources_target_check CHECK (
    (target_kind = 'fund') = (fund_id IS NOT NULL)
    AND (target_kind = 'missionary') = (missionary_id IS NOT NULL)
  ),
  CONSTRAINT field_support_sources_start_check CHECK (
    CASE WHEN version = 1
      THEN effective_from = '-infinity' AND support_assignment_id IS NOT NULL
      ELSE effective_from = recorded_at
    END
  ),
  CONSTRAINT field_support_sources_command_key UNIQUE (tenant_id, command_id, command_line),
  CONSTRAINT field_support_sources_fund_fk
    FOREIGN KEY (tenant_id, fund_id, legal_entity_id, fund_is_fee_cover)
    REFERENCES public.funds (tenant_id, id, legal_entity_id, is_reserved_fee_cover)
    ON DELETE RESTRICT,
  CONSTRAINT field_support_sources_missionary_fk
    FOREIGN KEY (tenant_id, missionary_id, legal_entity_id)
    REFERENCES public.missionaries (tenant_id, id, legal_entity_id) ON DELETE RESTRICT,
  CONSTRAINT field_support_sources_support_assignment_fk
    FOREIGN KEY (tenant_id, legal_entity_id, support_assignment_id)
    REFERENCES private.field_support_assignments (tenant_id, legal_entity_id, id)
    ON DELETE RESTRICT
);

ALTER TABLE private.field_support_sources OWNER TO postgres;
ALTER TABLE private.field_support_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_support_sources FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_support_sources
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_support_sources TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.field_support_sources
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER field_support_sources_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_support_sources
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_support_sources
  ENABLE ALWAYS TRIGGER field_support_sources_no_mutate;

CREATE TRIGGER field_support_sources_no_truncate
  BEFORE TRUNCATE ON private.field_support_sources
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_support_sources
  ENABLE ALWAYS TRIGGER field_support_sources_no_truncate;

CREATE TRIGGER import_person_touch_missionary_id
  AFTER INSERT ON private.field_support_sources
  FOR EACH ROW
  WHEN (NEW.missionary_id IS NOT NULL)
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'latch');

COMMENT ON TABLE private.field_support_sources IS
  'Which support assignment gifts to one fund or one missionary count for, one appended row per target and version. The newest version counts from its effective_from on; without a support assignment they count nowhere. It holds no money (AL-1144).';

CREATE UNIQUE INDEX field_support_sources_fund_version_key
  ON private.field_support_sources (tenant_id, fund_id, version) WHERE fund_id IS NOT NULL;
CREATE UNIQUE INDEX field_support_sources_missionary_version_key
  ON private.field_support_sources (tenant_id, missionary_id, version) WHERE missionary_id IS NOT NULL;
CREATE INDEX field_support_sources_support_assignment_idx
  ON private.field_support_sources (tenant_id, support_assignment_id) WHERE support_assignment_id IS NOT NULL;

CREATE INDEX funds_tenant_entity_missionary_idx
  ON public.funds (tenant_id, legal_entity_id, missionary_id, id) WHERE missionary_id IS NOT NULL;
CREATE INDEX funds_tenant_entity_name_idx
  ON public.funds (tenant_id, legal_entity_id, pg_catalog."left"(pg_catalog.lower(name), 200), id)
  WHERE missionary_id IS NULL;

CREATE FUNCTION private.field_support_target_link(
  p_tenant_id UUID,
  p_target_kind TEXT,
  p_target_id UUID,
  p_at TIMESTAMPTZ
)
RETURNS SETOF private.field_support_sources
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT s.*
    FROM private.field_support_sources AS s
   WHERE s.tenant_id = p_tenant_id
     AND ((p_target_kind = 'fund' AND s.fund_id = p_target_id)
          OR (p_target_kind = 'missionary' AND s.missionary_id = p_target_id))
     AND s.effective_from <= p_at
   ORDER BY s.version DESC
   LIMIT 1;
$$;

ALTER FUNCTION private.field_support_target_link(UUID, TEXT, UUID, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_support_target_link(UUID, TEXT, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_support_target_link(UUID, TEXT, UUID, TIMESTAMPTZ)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_field_support_sources(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_list TEXT,
  p_support_assignment_id UUID,
  p_search TEXT,
  p_after_kind TEXT,
  p_after_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_search TEXT;
  v_only UUID[];
  v_after_at TIMESTAMPTZ;
  v_after_missionary UUID;
  v_after_name TEXT;
  v_place INTEGER;
  v_sources JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.view_assignments');
  v_search := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_search)), '');
  v_place := 1;

  IF (p_list IN ('assignment', 'uncounted', 'all')) IS NOT TRUE
     OR (p_list = 'assignment') <> (p_support_assignment_id IS NOT NULL)
     OR (p_after_kind IS NULL) <> (p_after_id IS NULL)
     OR p_after_kind NOT IN ('missionary', 'fund')
     OR pg_catalog.char_length(p_search) > 200 THEN
    RAISE EXCEPTION 'field_support_sources_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF p_list = 'assignment' THEN
    IF NOT EXISTS (
      SELECT 1
        FROM private.field_support_assignments AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.legal_entity_id = p_legal_entity_id
         AND a.id = p_support_assignment_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    v_only := ARRAY(
      SELECT DISTINCT COALESCE(s.fund_id, s.missionary_id)
        FROM private.field_support_sources AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.support_assignment_id = p_support_assignment_id
    );
  END IF;

  IF p_after_kind = 'missionary' THEN
    SELECT p.created_at
      INTO v_after_at
      FROM public.missionaries AS m
      JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id AND p.id = m.party_id
     WHERE m.tenant_id = v_ctx.tenant_id
       AND m.legal_entity_id = p_legal_entity_id
       AND m.id = p_after_id;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  ELSIF p_after_kind = 'fund' THEN
    SELECT f.missionary_id, pg_catalog."left"(pg_catalog.lower(f.name), 200)
      INTO v_after_missionary, v_after_name
      FROM public.funds AS f
     WHERE f.tenant_id = v_ctx.tenant_id
       AND f.legal_entity_id = p_legal_entity_id
       AND f.id = p_after_id
       AND NOT f.is_reserved_fee_cover;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
    v_place := CASE WHEN v_after_missionary IS NULL THEN 3 ELSE 2 END;
  END IF;

  -- Missionaries, newest person record first; then the funds that name one; then every other
  -- fund by name. A protected missionary's name decides no place in the list.
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'kind', page.kind,
               'id', page.id,
               'name', page.name,
               'is_open', page.is_open,
               'missionary_name', CASE WHEN page.place = 2 THEN COALESCE(page.missionary_name, page.name) END,
               'version', COALESCE(page.version, 0),
               'counts_for', (
                 SELECT pg_catalog.jsonb_build_object('support_assignment_id', a.id, 'label', a.label)
                   FROM private.field_support_assignments AS a
                  WHERE a.tenant_id = v_ctx.tenant_id
                    AND a.legal_entity_id = p_legal_entity_id
                    AND a.id = page.support_assignment_id
               ),
               'funds', CASE WHEN page.place = 1 THEN (
                 SELECT COALESCE(pg_catalog.jsonb_agg(
                          pg_catalog.jsonb_build_object(
                            'id', f.id,
                            'name', CASE WHEN page.is_protected THEN page.name ELSE f.name END,
                            'is_open', f.is_active IS TRUE,
                            'version', COALESCE(l.version, 0),
                            'counts_for', (
                              SELECT pg_catalog.jsonb_build_object(
                                       'support_assignment_id', a.id, 'label', a.label)
                                FROM private.field_support_assignments AS a
                               WHERE a.tenant_id = v_ctx.tenant_id
                                 AND a.legal_entity_id = p_legal_entity_id
                                 AND a.id = l.support_assignment_id
                            )
                          )
                          ORDER BY f.id), '[]'::JSONB)
                   FROM public.funds AS f
                   LEFT JOIN LATERAL (
                     SELECT s.version, s.support_assignment_id
                       FROM private.field_support_sources AS s
                      WHERE s.tenant_id = f.tenant_id
                        AND s.fund_id = f.id
                      ORDER BY s.version DESC
                      LIMIT 1
                   ) AS l ON TRUE
                  WHERE f.tenant_id = v_ctx.tenant_id
                    AND f.legal_entity_id = p_legal_entity_id
                    AND f.missionary_id = page.id
               ) ELSE '[]'::JSONB END
             )
             ORDER BY page.place, page.position
           ),
           '[]'::JSONB
         )
    INTO v_sources
    FROM (
      SELECT target.*
        FROM (
          (SELECT 1 AS place,
                  pg_catalog.row_number() OVER (ORDER BY p.created_at DESC, m.id DESC) AS position,
                  'missionary' AS kind, m.id, n.name, NULL::TEXT AS missionary_name,
                  p.import_archived_at IS NULL AS is_open,
                  (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE AS is_protected,
                  l.version, l.support_assignment_id
             FROM public.missionaries AS m
              JOIN public.parties AS p
                ON p.tenant_id = m.tenant_id AND p.id = m.party_id
             CROSS JOIN LATERAL (
               SELECT CASE WHEN p.security_level IN ('standard', 'sensitive')
                       THEN COALESCE(NULLIF(pg_catalog.btrim(p.display_name), ''), 'Name not set')
                       ELSE COALESCE(
                         private.worker_public_name_in_tenant(v_ctx.tenant_id, m.id), 'Name withheld')
                  END AS name
             ) AS n
              LEFT JOIN LATERAL (
                SELECT s.version, s.support_assignment_id
                  FROM private.field_support_sources AS s
                 WHERE s.tenant_id = m.tenant_id
                   AND s.missionary_id = m.id
                 ORDER BY s.version DESC
                 LIMIT 1
              ) AS l ON TRUE
             WHERE m.tenant_id = v_ctx.tenant_id
               AND m.legal_entity_id = p_legal_entity_id
               AND v_place = 1
               AND (p_after_id IS NULL
                    OR (p.created_at, m.id) < (v_after_at, p_after_id))
               AND (p.import_archived_at IS NULL OR l.support_assignment_id IS NOT NULL)
               AND (v_only IS NULL OR m.id = ANY (v_only))
               AND CASE p_list
                     WHEN 'assignment' THEN l.support_assignment_id = p_support_assignment_id
                     WHEN 'uncounted' THEN l.support_assignment_id IS NULL
                     ELSE TRUE
                   END
               AND (v_search IS NULL OR pg_catalog.strpos(pg_catalog.lower(n.name), v_search) > 0)
             ORDER BY p.created_at DESC, m.id DESC
             LIMIT 51)
          UNION ALL
          (SELECT 2 AS place,
                  pg_catalog.row_number() OVER (ORDER BY f.missionary_id, f.id) AS position,
                  'fund' AS kind, f.id, n.name,
                  CASE WHEN p.security_level IN ('standard', 'sensitive')
                    THEN COALESCE(NULLIF(pg_catalog.btrim(p.display_name), ''), 'Name not set')
                  END AS missionary_name,
                  f.is_active IS TRUE AS is_open,
                  (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE AS is_protected,
                  l.version, l.support_assignment_id
             FROM public.funds AS f
              JOIN public.missionaries AS m
                ON m.tenant_id = f.tenant_id AND m.id = f.missionary_id
              JOIN public.parties AS p
                ON p.tenant_id = m.tenant_id AND p.id = m.party_id
             CROSS JOIN LATERAL (
               SELECT CASE WHEN p.security_level IN ('standard', 'sensitive')
                       THEN COALESCE(NULLIF(pg_catalog.btrim(f.name), ''), 'Name not set')
                       ELSE COALESCE(
                         private.worker_public_name_in_tenant(v_ctx.tenant_id, m.id), 'Name withheld')
                  END AS name
             ) AS n
              LEFT JOIN LATERAL (
                SELECT s.version, s.support_assignment_id
                  FROM private.field_support_sources AS s
                 WHERE s.tenant_id = f.tenant_id
                   AND s.fund_id = f.id
                 ORDER BY s.version DESC
                 LIMIT 1
              ) AS l ON TRUE
             WHERE f.tenant_id = v_ctx.tenant_id
               AND f.legal_entity_id = p_legal_entity_id
               AND v_place <= 2
               AND (v_after_missionary IS NULL
                    OR (f.missionary_id, f.id) > (v_after_missionary, p_after_id))
               AND f.missionary_id IS NOT NULL
               AND (v_only IS NULL OR f.id = ANY (v_only))
               AND CASE p_list
                     WHEN 'assignment' THEN l.support_assignment_id = p_support_assignment_id
                     WHEN 'uncounted' THEN l.support_assignment_id IS NULL
                     ELSE TRUE
                   END
               AND (v_search IS NULL OR pg_catalog.strpos(pg_catalog.lower(n.name), v_search) > 0)
             ORDER BY f.missionary_id, f.id
             LIMIT 51)
          UNION ALL
          (SELECT 3 AS place,
                  pg_catalog.row_number() OVER (ORDER BY pg_catalog."left"(pg_catalog.lower(f.name), 200), f.id) AS position,
                  'fund' AS kind, f.id, n.name, NULL::TEXT AS missionary_name,
                  f.is_active IS TRUE AS is_open,
                  false AS is_protected,
                  l.version, l.support_assignment_id
             FROM public.funds AS f
             CROSS JOIN LATERAL (
               SELECT f.name AS name
             ) AS n
              LEFT JOIN LATERAL (
                SELECT s.version, s.support_assignment_id
                  FROM private.field_support_sources AS s
                 WHERE s.tenant_id = f.tenant_id
                   AND s.fund_id = f.id
                 ORDER BY s.version DESC
                 LIMIT 1
              ) AS l ON TRUE
             WHERE f.tenant_id = v_ctx.tenant_id
               AND f.legal_entity_id = p_legal_entity_id
               AND (v_after_name IS NULL OR v_place < 3
                    OR (pg_catalog."left"(pg_catalog.lower(f.name), 200), f.id) > (v_after_name, p_after_id))
               AND f.missionary_id IS NULL
               AND NOT f.is_reserved_fee_cover
               AND (v_only IS NULL OR f.id = ANY (v_only))
               AND CASE p_list
                     WHEN 'assignment' THEN l.support_assignment_id = p_support_assignment_id
                     WHEN 'uncounted' THEN l.support_assignment_id IS NULL
                     ELSE TRUE
                   END
               AND (v_search IS NULL OR pg_catalog.strpos(pg_catalog.lower(n.name), v_search) > 0)
             ORDER BY pg_catalog."left"(pg_catalog.lower(f.name), 200), f.id
             LIMIT 51)
        ) AS target
       ORDER BY target.place, target.position
       LIMIT 51
    ) AS page;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'sources', CASE
      WHEN pg_catalog.jsonb_array_length(v_sources) > 50 THEN v_sources - 50
      ELSE v_sources
    END,
    'has_more', pg_catalog.jsonb_array_length(v_sources) > 50,
    'observed_at', pg_catalog.statement_timestamp()
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_field_support_sources(UUID, UUID, TEXT, UUID, TEXT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_support_sources(UUID, UUID, TEXT, UUID, TEXT, TEXT, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.set_field_support_source(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_support_assignment_id UUID,
  p_sources JSONB,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_well_formed BOOLEAN;
  v_count INTEGER;
  v_replayed BOOLEAN;
  v_exact BOOLEAN;
  v_source RECORD;
  v_stale BOOLEAN;
  v_unchanged BOOLEAN;
  v_constraint TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_assignments');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_well_formed := p_command_id IS NOT NULL
    AND p_correlation_id IS NOT NULL
    AND pg_catalog.jsonb_typeof(p_sources) IS NOT DISTINCT FROM 'array';

  IF v_well_formed THEN
    v_count := pg_catalog.jsonb_array_length(p_sources);
    v_well_formed := v_count BETWEEN 1 AND 200;
  END IF;

  IF v_well_formed THEN
    SELECT pg_catalog.bool_and(
             CASE WHEN pg_catalog.jsonb_typeof(c.entry) = 'object'
               THEN c.entry - 'kind' - 'id' - 'version' = '{}'::JSONB
                    AND c.entry ->> 'kind' IN ('fund', 'missionary')
                    AND pg_catalog.jsonb_typeof(c.entry -> 'id') = 'string'
                    AND pg_catalog.pg_input_is_valid(c.entry ->> 'id', 'uuid')
                    AND pg_catalog.jsonb_typeof(c.entry -> 'version') = 'number'
                    AND c.entry ->> 'version' ~ '^[0-9]{1,15}$'
             END IS TRUE)
      INTO v_well_formed
      FROM pg_catalog.jsonb_array_elements(p_sources) AS c(entry);
  END IF;

  IF v_well_formed THEN
    SELECT pg_catalog.count(DISTINCT c.id) = v_count
      INTO v_well_formed
      FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT);
  END IF;

  IF NOT v_well_formed THEN
    RAISE EXCEPTION 'field_support_source_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.manage_assignments');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'field_accounts:' || v_ctx.tenant_id::TEXT || ':' || COALESCE(p_legal_entity_id::TEXT, ''), 0)
  );

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE
     OR (p_support_assignment_id IS NOT NULL AND NOT EXISTS (
       SELECT 1
         FROM private.field_support_assignments AS a
        WHERE a.tenant_id = v_ctx.tenant_id
          AND a.legal_entity_id = p_legal_entity_id
          AND a.id = p_support_assignment_id
     ))
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT)
        WHERE CASE c.kind
                WHEN 'fund' THEN NOT EXISTS (
                  SELECT 1 FROM public.funds AS f
                   WHERE f.tenant_id = v_ctx.tenant_id
                     AND f.legal_entity_id = p_legal_entity_id
                     AND f.id = c.id
                     AND NOT f.is_reserved_fee_cover)
                ELSE NOT EXISTS (
                  SELECT 1 FROM public.missionaries AS m
                   WHERE m.tenant_id = v_ctx.tenant_id
                     AND m.legal_entity_id = p_legal_entity_id
                     AND m.id = c.id)
              END
     ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  FOR v_source IN
    SELECT c.id
      FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT)
     ORDER BY c.id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('field_support_source:' || v_source.id::TEXT, 0));
  END LOOP;

  SELECT pg_catalog.count(*) > 0,
         pg_catalog.count(*) = v_count AND pg_catalog.bool_and((
           s.recorded_by = v_ctx.actor_id
           AND s.legal_entity_id = p_legal_entity_id
           AND s.support_assignment_id IS NOT DISTINCT FROM p_support_assignment_id
           AND EXISTS (
             SELECT 1
               FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT)
              WHERE c.kind = s.target_kind
                AND c.id = COALESCE(s.fund_id, s.missionary_id)
                AND c.version = s.version - 1)
         ) IS TRUE)
    INTO v_replayed, v_exact
    FROM private.field_support_sources AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.command_id = p_command_id;

  IF v_replayed AND NOT v_exact THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  ELSIF v_replayed THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'legal_entity_id', p_legal_entity_id,
      'support_assignment_id', p_support_assignment_id,
      'changed', v_count
    );
  END IF;

  SELECT pg_catalog.bool_or(c.version <> COALESCE(l.version, 0)),
         pg_catalog.bool_or(l.support_assignment_id IS NOT DISTINCT FROM p_support_assignment_id)
    INTO v_stale, v_unchanged
    FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT)
    LEFT JOIN LATERAL private.field_support_target_link(
      v_ctx.tenant_id, c.kind, c.id, 'infinity') AS l ON TRUE;

  IF v_stale THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF v_unchanged THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'nothing_changed');
  END IF;

  SELECT GREATEST(
           pg_catalog.clock_timestamp(),
           pg_catalog.max(l.recorded_at) + INTERVAL '1 microsecond')
    INTO v_now
    FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT)
    CROSS JOIN LATERAL private.field_support_target_link(
      v_ctx.tenant_id, c.kind, c.id, 'infinity') AS l;

  BEGIN
    INSERT INTO private.field_support_sources (
      tenant_id, legal_entity_id, target_kind, fund_id, missionary_id, version,
      support_assignment_id, effective_from, recorded_at, recorded_by,
      recorded_by_assignment_id, command_id, command_line
    )
    SELECT v_ctx.tenant_id, p_legal_entity_id, c.kind,
           CASE WHEN c.kind = 'fund' THEN c.id END,
           CASE WHEN c.kind = 'missionary' THEN c.id END,
           c.version + 1, p_support_assignment_id,
           CASE WHEN c.version = 0 THEN '-infinity'::TIMESTAMPTZ ELSE v_now END,
           v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id,
           pg_catalog.row_number() OVER (ORDER BY c.id)
      FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT);
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint <> 'field_support_sources_command_key' THEN
      RAISE;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  SELECT v_ctx.tenant_id, v_ctx.actor_id, 'field_support_source_set',
         s.target_kind, COALESCE(s.fund_id, s.missionary_id)::TEXT,
         pg_catalog.jsonb_build_object(
           'assignment_id', v_ctx.assignment_id,
           'legal_entity_id', p_legal_entity_id,
           'support_assignment_id', s.support_assignment_id,
           'version', s.version,
           'command_id', p_command_id,
           'correlation_id', p_correlation_id
         )
    FROM private.field_support_sources AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.command_id = p_command_id
   ORDER BY s.command_line;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'legal_entity_id', p_legal_entity_id,
    'support_assignment_id', p_support_assignment_id,
    'changed', v_count
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.set_field_support_source(UUID, UUID, UUID, JSONB, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_field_support_source(UUID, UUID, UUID, JSONB, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_support_sources(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_list TEXT,
  p_support_assignment_id UUID,
  p_search TEXT,
  p_after_kind TEXT,
  p_after_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_field_support_sources(
    p_tenant_id, p_legal_entity_id, p_list, p_support_assignment_id, p_search, p_after_kind, p_after_id
  );
$$;

ALTER FUNCTION public.read_field_support_sources(UUID, UUID, TEXT, UUID, TEXT, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_support_sources(UUID, UUID, TEXT, UUID, TEXT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_support_sources(UUID, UUID, TEXT, UUID, TEXT, TEXT, UUID)
  TO authenticated;

CREATE FUNCTION public.set_field_support_source(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_support_assignment_id UUID,
  p_sources JSONB,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_field_support_source(
    p_tenant_id, p_legal_entity_id, p_support_assignment_id, p_sources, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.set_field_support_source(UUID, UUID, UUID, JSONB, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_field_support_source(UUID, UUID, UUID, JSONB, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_field_support_source(UUID, UUID, UUID, JSONB, UUID, UUID)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
