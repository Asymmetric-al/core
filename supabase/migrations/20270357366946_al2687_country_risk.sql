-- AL-2687 (WP14; Phase 10 PRD A2, A10 and section D): each organization's own
-- country-risk policy, what it does to its workers, and the record that a
-- worker agreed before staff lower their protection.
--
-- 1. private.platform_country_risk_seed: lists that Core may offer, one version each,
--    never changed. This file adds no list and no country: which countries are
--    dangerous is for an owner to ratify and for an organization to adopt.
--    Nothing here reads another service.
-- 2. private.country_risk_versions and private.country_risk: the policy of one
--    organization. Each adoption writes a new version and changes none. A row
--    is either the organization's own entry (level NULL clears it) or an entry
--    of the seed version it adopted. An own entry wins over an adopted one.
-- 3. private.worker_countries: the country a worker is assessed by. It is
--    locked-room data: read only through read_worker_country, which writes the
--    sensitive-read row, and named in no audit_logs row and in no review.
--    hold_level says that the policy hid this worker for want of an alias, and
--    which level it asked for. It is a fact of its own, not a reading of the
--    open reviews: another country, a safer policy or a kept review leaves it.
--    It ends when the worker is at that level, which needs the alias, or when
--    the do-not-publish ends, which then needs the worker's agreement.
-- 4. private.country_risk_reviews: what a person still has to decide.
--      country_lowered       the country is now safer than the worker's level
--      manual_below_country  staff chose a level that is less safe
--      alias_required        the level needs an alias that the worker lacks
--    The ratchet: a policy raises a worker whose level nobody decided, in the
--    transaction that adopts it, through restrict_worker_publication, so live
--    releases and the approved profile are withdrawn with it. It never lowers
--    anybody and never changes a level that staff decided. A worker who cannot
--    be raised without an alias becomes sensitive and do-not-publish instead.
-- 5. private.worker_lowering_consents and lower_worker_protection: one
--    lowering, by somebody with Security Clearance, with the worker's recorded
--    agreement. The level itself still changes only in lift_worker_restriction.
--    The next file makes that command refuse a lowering without this record.
--
-- Every command that changes a policy or lowers a worker needs Security
-- Clearance held through a role. A requested or emergency grant opens one
-- identity and counts for nothing here.
--
-- Nothing is backfilled and no existing row changes: no worker has a country
-- until staff record one, and read_country_risk counts those who have none.
--
-- Locks: the foreign keys and triggers take SHARE ROW EXCLUSIVE on
-- public.tenants, public.parties, auth.users, authz.memberships and
-- private.erased_parties while the empty tables are created.
--
-- Recovery. The file is one transaction. A second run stops at the first
-- CREATE TABLE (private.platform_country_risk_seed, 42P07) and changes nothing.
-- This file has committed when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regclass('private.worker_lowering_consents') IS NOT NULL AS committed;
-- Check ends
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version in place of the section's own.
--
-- Down: the rollback_ file of the same name, which refuses once a list, a
-- policy, a worker's country or an agreement is on record.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.platform_country_risk_seed (
  seed_version TEXT NOT NULL,
  country_code TEXT NOT NULL,
  default_security_level TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  effective_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (seed_version, country_code),
  CONSTRAINT country_risk_seed_version_check CHECK (seed_version ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  CONSTRAINT country_risk_seed_country_check CHECK (country_code ~ '^[A-Z]{2}$'),
  CONSTRAINT country_risk_seed_level_check
    CHECK (default_security_level IN ('standard', 'sensitive', 'restricted', 'high_risk')),
  CONSTRAINT country_risk_seed_source_check CHECK (pg_catalog.char_length(source_ref) BETWEEN 1 AND 200)
);
COMMENT ON TABLE private.platform_country_risk_seed IS
  'Country-risk lists an organization may choose to adopt, by version (AL-2687, Phase 10 A2). Never changed; a new list is a new version. Applies to nobody by itself.';

CREATE TABLE private.country_risk_versions (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  version INTEGER NOT NULL,
  imported_seed_version TEXT,
  reason TEXT NOT NULL,
  request_id UUID NOT NULL,
  request_digest TEXT NOT NULL,
  adopted_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  adopted_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  workers_raised INTEGER NOT NULL DEFAULT 0,
  workers_held INTEGER NOT NULL DEFAULT 0,
  reviews INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, version),
  CONSTRAINT country_risk_versions_request_key UNIQUE (tenant_id, request_id),
  CONSTRAINT country_risk_versions_version_check CHECK (version >= 1),
  CONSTRAINT country_risk_versions_reason_check CHECK (pg_catalog.char_length(reason) BETWEEN 1 AND 1000)
);
CREATE INDEX country_risk_versions_adopted_by_idx ON private.country_risk_versions (adopted_by);
COMMENT ON TABLE private.country_risk_versions IS
  'Each time an organization changed its country-risk policy: who, why, from which list, and how many workers it raised (AL-2687).';

CREATE TABLE private.country_risk (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  version INTEGER NOT NULL,
  country_code TEXT NOT NULL,
  default_security_level TEXT,
  source_ref TEXT NOT NULL,
  imported_seed_version TEXT,
  effective_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT country_risk_country_version_key UNIQUE (tenant_id, country_code, version),
  CONSTRAINT country_risk_version_fk
    FOREIGN KEY (tenant_id, version)
    REFERENCES private.country_risk_versions (tenant_id, version) ON DELETE RESTRICT,
  CONSTRAINT country_risk_country_check CHECK (country_code ~ '^[A-Z]{2}$'),
  CONSTRAINT country_risk_level_check
    CHECK (default_security_level IN ('standard', 'sensitive', 'restricted', 'high_risk')),
  CONSTRAINT country_risk_cleared_check
    CHECK (default_security_level IS NOT NULL OR imported_seed_version IS NULL),
  CONSTRAINT country_risk_source_check CHECK (pg_catalog.char_length(source_ref) BETWEEN 1 AND 200)
);
CREATE INDEX country_risk_version_idx ON private.country_risk (tenant_id, version);
COMMENT ON TABLE private.country_risk IS
  'An organization''s country-risk entries, append-only (AL-2687, Phase 10 A2). The newest own entry of a country counts; without one, or where it is NULL, the newest adopted entry does.';

CREATE TABLE private.worker_countries (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  party_id UUID NOT NULL,
  country_code TEXT NOT NULL,
  hold_level TEXT,
  set_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  set_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  PRIMARY KEY (tenant_id, party_id),
  CONSTRAINT worker_countries_party_same_tenant_fk
    FOREIGN KEY (tenant_id, party_id)
    REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT worker_countries_country_check CHECK (country_code ~ '^[A-Z]{2}$'),
  CONSTRAINT worker_countries_hold_check CHECK (hold_level IN ('restricted', 'high_risk'))
);
CREATE INDEX worker_countries_country_idx ON private.worker_countries (tenant_id, country_code);
CREATE INDEX worker_countries_set_by_idx ON private.worker_countries (set_by);
COMMENT ON TABLE private.worker_countries IS
  'The country a worker''s protection is assessed by (AL-2687). Locked-room data like party_restricted.real_country, which stays free text.';
COMMENT ON COLUMN private.worker_countries.hold_level IS
  'Set while the country-risk policy hides this worker for want of a public alias: the highest level it asked for since (AL-2687). Only the worker''s agreement, or reaching that level, ends it.';

CREATE TABLE private.country_risk_reviews (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  party_id UUID NOT NULL,
  kind TEXT NOT NULL,
  country_level TEXT NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  closed_at TIMESTAMPTZ,
  closed_by UUID REFERENCES auth.users (id) ON DELETE RESTRICT,
  closure TEXT,
  note TEXT,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT country_risk_reviews_party_same_tenant_fk
    FOREIGN KEY (tenant_id, party_id)
    REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT country_risk_reviews_kind_check
    CHECK (kind IN ('country_lowered', 'manual_below_country', 'alias_required')),
  CONSTRAINT country_risk_reviews_level_check
    CHECK (country_level IN ('standard', 'sensitive', 'restricted', 'high_risk')),
  CONSTRAINT country_risk_reviews_closure_check
    CHECK (closure IN ('kept', 'lowered', 'superseded', 'erased')),
  CONSTRAINT country_risk_reviews_closed_check CHECK (
    (closed_at IS NULL) = (closure IS NULL)
    AND (closed_at IS NOT NULL OR closed_by IS NULL)
    AND (closure = 'kept') IS NOT DISTINCT FROM (CASE WHEN closure IS NOT NULL THEN note IS NOT NULL END)
  ),
  CONSTRAINT country_risk_reviews_note_check CHECK (pg_catalog.char_length(note) BETWEEN 1 AND 1000)
);
CREATE UNIQUE INDEX country_risk_reviews_one_open_key
  ON private.country_risk_reviews (tenant_id, party_id, kind) WHERE closed_at IS NULL;
CREATE INDEX country_risk_reviews_open_idx
  ON private.country_risk_reviews (tenant_id, opened_at, id) WHERE closed_at IS NULL;
CREATE INDEX country_risk_reviews_party_idx ON private.country_risk_reviews (tenant_id, party_id);
CREATE INDEX country_risk_reviews_closed_by_idx ON private.country_risk_reviews (closed_by);
COMMENT ON TABLE private.country_risk_reviews IS
  'What the country-risk policy left for a person to decide about one worker (AL-2687). Never names the country.';

CREATE TABLE private.worker_lowering_consents (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  party_id UUID NOT NULL,
  from_level TEXT NOT NULL,
  to_level TEXT NOT NULL,
  clears_do_not_publish BOOLEAN NOT NULL,
  consented_on DATE NOT NULL,
  evidence TEXT NOT NULL,
  reason TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  recorded_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  membership_id UUID NOT NULL,
  transaction_id XID8 NOT NULL DEFAULT pg_catalog.pg_current_xact_id(),
  used_at TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT worker_lowering_consents_party_same_tenant_fk
    FOREIGN KEY (tenant_id, party_id)
    REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT worker_lowering_consents_membership_same_tenant_fk
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT worker_lowering_consents_levels_check CHECK (
    from_level IN ('standard', 'sensitive', 'restricted', 'high_risk')
    AND to_level IN ('standard', 'sensitive', 'restricted', 'high_risk')
  ),
  CONSTRAINT worker_lowering_consents_evidence_check
    CHECK (pg_catalog.char_length(evidence) BETWEEN 1 AND 1000),
  CONSTRAINT worker_lowering_consents_reason_check
    CHECK (pg_catalog.char_length(reason) BETWEEN 1 AND 1000)
);
CREATE INDEX worker_lowering_consents_party_idx
  ON private.worker_lowering_consents (tenant_id, party_id, recorded_at DESC);
CREATE INDEX worker_lowering_consents_recorded_by_idx
  ON private.worker_lowering_consents (recorded_by);
CREATE INDEX worker_lowering_consents_membership_idx
  ON private.worker_lowering_consents (tenant_id, membership_id);
COMMENT ON TABLE private.worker_lowering_consents IS
  'That a worker agreed to less protection, as staff with Security Clearance recorded it, one row for each lowering (AL-2687, Phase 10 A10). Not proof from the worker.';

CREATE TRIGGER country_risk_seed_no_mutate
  BEFORE UPDATE OR DELETE ON private.platform_country_risk_seed
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER country_risk_seed_no_truncate
  BEFORE TRUNCATE ON private.platform_country_risk_seed
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER country_risk_no_mutate
  BEFORE UPDATE OR DELETE ON private.country_risk
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER country_risk_no_truncate
  BEFORE TRUNCATE ON private.country_risk
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER import_person_touch_party_id
  AFTER INSERT OR DELETE OR UPDATE OF party_id ON private.worker_countries
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'party_id', 'refuse');
CREATE TRIGGER import_person_touch_party_id
  AFTER INSERT OR DELETE OR UPDATE OF party_id ON private.country_risk_reviews
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'party_id', 'refuse');
CREATE TRIGGER import_person_touch_party_id
  AFTER INSERT OR DELETE OR UPDATE OF party_id ON private.worker_lowering_consents
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'party_id', 'refuse');

ALTER TABLE private.platform_country_risk_seed OWNER TO postgres;
ALTER TABLE private.platform_country_risk_seed ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.platform_country_risk_seed FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.platform_country_risk_seed
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_reads_seed ON private.platform_country_risk_seed
  FOR SELECT TO tenant_guard USING (true);
GRANT SELECT ON TABLE private.platform_country_risk_seed TO tenant_guard;

ALTER TABLE private.country_risk_versions OWNER TO postgres;
ALTER TABLE private.country_risk_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.country_risk_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.country_risk_versions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.country_risk_versions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.country_risk_versions TO tenant_guard;
GRANT UPDATE (workers_raised, workers_held, reviews)
  ON TABLE private.country_risk_versions TO tenant_guard;

ALTER TABLE private.country_risk OWNER TO postgres;
ALTER TABLE private.country_risk ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.country_risk FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.country_risk
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.country_risk
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.country_risk TO tenant_guard;

ALTER TABLE private.worker_countries OWNER TO postgres;
ALTER TABLE private.worker_countries ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.worker_countries FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.worker_countries
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.worker_countries
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.worker_countries TO tenant_guard;
GRANT UPDATE (country_code, hold_level, set_at, set_by) ON TABLE private.worker_countries TO tenant_guard;

ALTER TABLE private.country_risk_reviews OWNER TO postgres;
ALTER TABLE private.country_risk_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.country_risk_reviews FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.country_risk_reviews
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.country_risk_reviews
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.country_risk_reviews TO tenant_guard;
GRANT UPDATE (country_level, closed_at, closed_by, closure, note)
  ON TABLE private.country_risk_reviews TO tenant_guard;

ALTER TABLE private.worker_lowering_consents OWNER TO postgres;
ALTER TABLE private.worker_lowering_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.worker_lowering_consents FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.worker_lowering_consents
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.worker_lowering_consents
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.worker_lowering_consents TO tenant_guard;
GRANT UPDATE (used_at) ON TABLE private.worker_lowering_consents TO tenant_guard;

CREATE FUNCTION private.security_level_rank(p_level TEXT)
RETURNS INTEGER
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.array_position(ARRAY['standard', 'sensitive', 'restricted', 'high_risk'], p_level);
$$;
COMMENT ON FUNCTION private.security_level_rank(TEXT) IS
  'The order of the security levels, 1 to 4; NULL for any other word (AL-2687).';
ALTER FUNCTION private.security_level_rank(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.security_level_rank(TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.security_level_rank(TEXT) TO tenant_guard;

CREATE FUNCTION private.current_country_risk(p_tenant_id UUID)
RETURNS TABLE (
  country_code TEXT, level TEXT, own_level TEXT, adopted_level TEXT,
  version INTEGER, source_ref TEXT, effective_at TIMESTAMPTZ
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH newest AS (
    SELECT DISTINCT ON (r.country_code, r.imported_seed_version IS NULL)
           r.*, r.imported_seed_version IS NULL AS own
      FROM private.country_risk AS r
     WHERE r.tenant_id = p_tenant_id
     ORDER BY r.country_code, r.imported_seed_version IS NULL, r.version DESC
  )
  SELECT DISTINCT ON (n.country_code)
         n.country_code, n.default_security_level,
         pg_catalog.max(n.default_security_level) FILTER (WHERE n.own) OVER (PARTITION BY n.country_code),
         pg_catalog.max(n.default_security_level) FILTER (WHERE NOT n.own) OVER (PARTITION BY n.country_code),
         n.version, n.source_ref, n.effective_at
    FROM newest AS n
   WHERE n.default_security_level IS NOT NULL
   ORDER BY n.country_code, n.own DESC;
$$;
COMMENT ON FUNCTION private.current_country_risk(UUID) IS
  'The entry of each country that counts now: the organization''s own, else the one it adopted (AL-2687, Phase 10 B).';
ALTER FUNCTION private.current_country_risk(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.current_country_risk(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.current_country_risk(UUID) TO tenant_guard;

-- A person's decision answers the reviews it settles, whichever command made it.
CREATE FUNCTION private.settle_country_risk_reviews()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE private.country_risk_reviews AS v
     SET closed_at = pg_catalog.clock_timestamp(), closed_by = auth.uid(), closure = 'superseded'
   WHERE v.tenant_id = NEW.tenant_id
     AND v.party_id = NEW.id
     AND v.closed_at IS NULL
     AND CASE v.kind
           WHEN 'country_lowered' THEN NEW.security_level_source = 'manual'
           ELSE private.security_level_rank(NEW.security_level) >= private.security_level_rank(v.country_level)
         END;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.settle_country_risk_reviews() IS
  'Closes the country-risk reviews of a worker that a new level or a person''s decision answers (AL-2687).';
ALTER FUNCTION private.settle_country_risk_reviews() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.settle_country_risk_reviews()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER parties_settle_country_risk_reviews
  AFTER UPDATE OF security_level, security_level_source ON public.parties
  FOR EACH ROW
  WHEN (
    NEW.security_level IS DISTINCT FROM OLD.security_level
    OR NEW.security_level_source IS DISTINCT FROM OLD.security_level_source
  )
  EXECUTE FUNCTION private.settle_country_risk_reviews();

-- lift_worker_restriction is the only command that clears do_not_publish, and
-- it refuses a held worker without the worker's agreement.
CREATE FUNCTION private.end_worker_country_hold()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE private.worker_countries AS c
     SET hold_level = NULL
   WHERE c.tenant_id = NEW.tenant_id
     AND c.party_id = NEW.id
     AND c.hold_level IS NOT NULL
     AND (
       NOT NEW.do_not_publish
       OR private.security_level_rank(NEW.security_level) >= private.security_level_rank(c.hold_level)
     );
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.end_worker_country_hold() IS
  'Ends a country hold once the worker has the level it asked for, which needs an alias, or may be published again (AL-2687).';
ALTER FUNCTION private.end_worker_country_hold() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.end_worker_country_hold()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER parties_end_worker_country_hold
  AFTER UPDATE OF security_level, do_not_publish ON public.parties
  FOR EACH ROW
  WHEN (
    NEW.security_level IS DISTINCT FROM OLD.security_level
    OR (OLD.do_not_publish AND NOT NEW.do_not_publish)
  )
  EXECUTE FUNCTION private.end_worker_country_hold();

CREATE FUNCTION private.erase_worker_country_risk()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  DELETE FROM private.worker_countries AS c WHERE c.tenant_id = NEW.tenant_id AND c.party_id = NEW.party_id;
  UPDATE private.country_risk_reviews AS v
     SET closed_at = pg_catalog.clock_timestamp(), closed_by = auth.uid(), closure = 'erased'
   WHERE v.tenant_id = NEW.tenant_id AND v.party_id = NEW.party_id AND v.closed_at IS NULL;
  UPDATE private.country_risk_reviews AS v SET note = 'Erased'
   WHERE v.tenant_id = NEW.tenant_id AND v.party_id = NEW.party_id AND v.note IS NOT NULL;
  UPDATE private.worker_lowering_consents AS c SET evidence = 'Erased', reason = 'Erased'
   WHERE c.tenant_id = NEW.tenant_id AND c.party_id = NEW.party_id;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.erase_worker_country_risk() IS
  'Removes an erased worker''s country and the words staff wrote about them, and keeps that a decision was made (AL-2687).';
ALTER FUNCTION private.erase_worker_country_risk() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.erase_worker_country_risk()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER erase_worker_country_risk
  AFTER INSERT ON private.erased_parties
  FOR EACH ROW EXECUTE FUNCTION private.erase_worker_country_risk();

-- The commands lock the Party first and an erasure locks it FOR UPDATE, so
-- this reads the marker after that wait.
CREATE FUNCTION private.guard_erased_worker_country_risk()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF private.party_is_erased(NEW.tenant_id, NEW.party_id) THEN
    RAISE EXCEPTION 'No worker with that id in this organization' USING ERRCODE = 'P0002';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION private.guard_erased_worker_country_risk() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_erased_worker_country_risk()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER refuse_erased_worker
  BEFORE INSERT OR UPDATE ON private.worker_countries
  FOR EACH ROW EXECUTE FUNCTION private.guard_erased_worker_country_risk();
CREATE TRIGGER refuse_erased_worker
  BEFORE INSERT ON private.worker_lowering_consents
  FOR EACH ROW EXECUTE FUNCTION private.guard_erased_worker_country_risk();

CREATE FUNCTION tenant_guard.lock_country_risk(p_ctx tenant_guard.command_context)
RETURNS VOID
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('country_risk:' || p_ctx.tenant_id::TEXT, 0)
  );
$$;
COMMENT ON FUNCTION tenant_guard.lock_country_risk(tenant_guard.command_context) IS
  'One change of the policy, of a worker''s country or of a lowering at a time in an organization (AL-2687).';
ALTER FUNCTION tenant_guard.lock_country_risk(tenant_guard.command_context) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.lock_country_risk(tenant_guard.command_context)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lock_country_risk(tenant_guard.command_context) TO tenant_guard;

CREATE FUNCTION tenant_guard.lock_country_risk_workers(p_tenant_id UUID, p_party_ids UUID[])
RETURNS VOID
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_gifts UUID[];
BEGIN
  SELECT COALESCE(pg_catalog.array_agg(held.id), '{}') INTO v_gifts
    FROM (
      SELECT s.id
        FROM public.staged_gifts AS s
       WHERE s.tenant_id = p_tenant_id
         AND s.id IN (
           SELECT g.id
             FROM pg_catalog.unnest(p_party_ids) AS party (id)
            CROSS JOIN LATERAL private.open_gifts_for_worker_party(p_tenant_id, party.id) AS g (id)
         )
       ORDER BY s.id
         FOR UPDATE OF s
    ) AS held;
  PERFORM p.id
     FROM public.parties AS p
    WHERE p.tenant_id = p_tenant_id
      AND (p.id = ANY (p_party_ids) OR p.id IN (
        SELECT m.party_id
          FROM public.staged_gift_allocations AS a
          LEFT JOIN public.funds AS f ON f.tenant_id = a.tenant_id AND f.id = a.fund_id
          JOIN public.missionaries AS m
            ON m.tenant_id = a.tenant_id AND m.id = COALESCE(a.missionary_id, f.missionary_id)
         WHERE a.tenant_id = p_tenant_id AND a.staged_gift_id = ANY (v_gifts)
      ))
    ORDER BY p.id
      FOR UPDATE OF p;
END;
$$;
COMMENT ON FUNCTION tenant_guard.lock_country_risk_workers(UUID, UUID[]) IS
  'Locks the open gifts of these workers, then the workers and everybody who shares those gifts, in the order of restrict_worker_publication (AL-2687).';
ALTER FUNCTION tenant_guard.lock_country_risk_workers(UUID, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.lock_country_risk_workers(UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lock_country_risk_workers(UUID, UUID[]) TO tenant_guard;

CREATE FUNCTION tenant_guard.apply_country_risk(
  p_tenant_id UUID,
  p_party_ids UUID[],
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_worker RECORD;
  v_kind TEXT;
  v_constraint TEXT;
  v_raised INTEGER := 0;
  v_held INTEGER := 0;
  v_reviews INTEGER := 0;
BEGIN
  PERFORM tenant_guard.lock_country_risk_workers(p_tenant_id, p_party_ids);

  FOR v_worker IN
    SELECT p.id, p.security_level AS level, p.security_level_source AS source,
           private.security_level_rank(p.security_level) AS place,
           COALESCE(r.level, 'standard') AS country_level,
           private.security_level_rank(COALESCE(r.level, 'standard')) AS country_place,
           c.hold_level IS NOT NULL AS held
      FROM private.worker_countries AS c
      JOIN public.parties AS p ON p.tenant_id = c.tenant_id AND p.id = c.party_id
      LEFT JOIN private.current_country_risk(p_tenant_id) AS r ON r.country_code = c.country_code
     WHERE c.tenant_id = p_tenant_id AND c.party_id = ANY (p_party_ids)
     ORDER BY p.id
  LOOP
    v_kind := NULL;

    IF v_worker.country_place > v_worker.place THEN
      IF v_worker.source = 'manual' THEN
        v_kind := CASE WHEN v_worker.held THEN 'alias_required' ELSE 'manual_below_country' END;
      ELSE
        BEGIN
          PERFORM tenant_guard.restrict_worker_publication(
            p_tenant_id, v_worker.id, v_worker.country_level, NULL, NULL, p_reason
          );
          v_raised := v_raised + 1;
        EXCEPTION WHEN check_violation THEN
          -- The alias rule raises without a constraint name. Anything else is a fault.
          GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
          IF v_constraint <> '' OR v_worker.country_level NOT IN ('restricted', 'high_risk') THEN
            RAISE;
          END IF;
          v_kind := 'alias_required';
        END;
        IF v_kind = 'alias_required' AND NOT v_worker.held THEN
          PERFORM tenant_guard.restrict_worker_publication(
            p_tenant_id, v_worker.id,
            CASE WHEN v_worker.level = 'standard' THEN 'sensitive' ELSE v_worker.level END,
            NULL, true, p_reason
          );
          v_held := v_held + 1;
        END IF;
        UPDATE public.parties AS p
           SET security_level_source = 'country_default'
         WHERE p.tenant_id = p_tenant_id AND p.id = v_worker.id
           AND p.security_level_source <> 'country_default';
      END IF;
    ELSIF v_worker.held
          OR (v_worker.source = 'country_default' AND v_worker.country_place < v_worker.place) THEN
      v_kind := 'country_lowered';
    END IF;

    IF v_kind = 'alias_required' THEN
      UPDATE private.worker_countries AS c
         SET hold_level = v_worker.country_level
       WHERE c.tenant_id = p_tenant_id AND c.party_id = v_worker.id
         AND (c.hold_level IS NULL
              OR private.security_level_rank(c.hold_level) < v_worker.country_place);
    END IF;

    UPDATE private.country_risk_reviews AS v
       SET closed_at = pg_catalog.clock_timestamp(), closed_by = tenant_guard.caller_id(), closure = 'superseded'
     WHERE v.tenant_id = p_tenant_id AND v.party_id = v_worker.id
       AND v.closed_at IS NULL AND v.kind IS DISTINCT FROM v_kind;
    IF v_kind IS NOT NULL THEN
      INSERT INTO private.country_risk_reviews AS v (tenant_id, party_id, kind, country_level)
      VALUES (p_tenant_id, v_worker.id, v_kind, v_worker.country_level)
      ON CONFLICT (tenant_id, party_id, kind) WHERE closed_at IS NULL
        DO UPDATE SET country_level = EXCLUDED.country_level;
      IF v_kind <> 'alias_required' THEN
        v_reviews := v_reviews + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'workers_raised', v_raised, 'workers_held', v_held, 'reviews', v_reviews
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.apply_country_risk(UUID, UUID[], TEXT) IS
  'Holds these workers against the policy that counts now (AL-2687, Phase 10 A2). Raises a level nobody decided, hides a worker who lacks the alias, and leaves every other difference as a review. Never lowers, and never ends a country hold.';
ALTER FUNCTION tenant_guard.apply_country_risk(UUID, UUID[], TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.apply_country_risk(UUID, UUID[], TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.apply_country_risk(UUID, UUID[], TEXT) TO tenant_guard;

CREATE FUNCTION tenant_guard.adopt_country_risk(
  p_ctx tenant_guard.command_context,
  p_rows JSONB,
  p_seed_version TEXT,
  p_expected_version INTEGER,
  p_request_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_reason TEXT;
  v_digest TEXT;
  v_seen RECORD;
  v_version INTEGER;
  v_before JSONB;
  v_changed UUID[];
  v_effect JSONB;
BEGIN
  PERFORM private.require_fresh_staff_proof(p_ctx.tenant_id, p_ctx.actor_id);
  PERFORM tenant_guard.lock_live_assignment(p_ctx, 'safety.restrict_publication');
  PERFORM tenant_guard.require_security_clearance(p_ctx);

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  IF p_request_id IS NULL OR p_expected_version IS NULL THEN
    RAISE EXCEPTION 'A request id and the version that was read are required' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_country_risk(p_ctx);
  -- A role switch may have committed while this command waited for the policy lock.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('security_clearance_roles:' || p_ctx.tenant_id::TEXT, 0)
  );
  PERFORM tenant_guard.require_security_clearance(p_ctx);

  v_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'rows', p_rows, 'seed', p_seed_version, 'expected', p_expected_version, 'reason', v_reason
    )::TEXT, 'UTF8')), 'hex');
  SELECT v.version, v.request_digest, v.workers_raised, v.workers_held, v.reviews INTO v_seen
    FROM private.country_risk_versions AS v
   WHERE v.tenant_id = p_ctx.tenant_id AND v.request_id = p_request_id;
  IF FOUND THEN
    IF v_seen.request_digest <> v_digest THEN
      RAISE EXCEPTION 'This request id was used for something else'
        USING ERRCODE = '55000', HINT = 'COUNTRY_RISK_REQUEST_REUSED';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'version', v_seen.version, 'workers_raised', v_seen.workers_raised,
      'workers_held', v_seen.workers_held, 'reviews', v_seen.reviews, 'replayed', true
    );
  END IF;

  SELECT COALESCE(pg_catalog.max(v.version), 0) INTO v_version
    FROM private.country_risk_versions AS v WHERE v.tenant_id = p_ctx.tenant_id;
  IF v_version <> p_expected_version THEN
    RAISE EXCEPTION 'The policy changed since it was read'
      USING ERRCODE = '55000', HINT = 'COUNTRY_RISK_CHANGED';
  END IF;
  v_version := v_version + 1;

  SELECT COALESCE(pg_catalog.jsonb_object_agg(r.country_code, r.level), '{}') INTO v_before
    FROM private.current_country_risk(p_ctx.tenant_id) AS r;

  INSERT INTO private.country_risk_versions
    (tenant_id, version, imported_seed_version, reason, request_id, request_digest, adopted_by)
  VALUES (p_ctx.tenant_id, v_version, p_seed_version, v_reason, p_request_id, v_digest, p_ctx.actor_id);
  INSERT INTO private.country_risk
    (tenant_id, version, country_code, default_security_level, source_ref, imported_seed_version)
  SELECT p_ctx.tenant_id, v_version, e.country_code, e.level, e.source_ref, p_seed_version
    FROM pg_catalog.jsonb_to_recordset(p_rows) AS e (country_code TEXT, level TEXT, source_ref TEXT);

  SELECT COALESCE(pg_catalog.array_agg(c.party_id ORDER BY c.party_id), '{}') INTO v_changed
    FROM private.worker_countries AS c
    LEFT JOIN private.current_country_risk(p_ctx.tenant_id) AS r ON r.country_code = c.country_code
   WHERE c.tenant_id = p_ctx.tenant_id
     AND r.level IS DISTINCT FROM v_before ->> c.country_code;

  v_effect := tenant_guard.apply_country_risk(
    p_ctx.tenant_id, v_changed, 'Country risk policy, version ' || v_version
  );
  UPDATE private.country_risk_versions AS v
     SET workers_raised = (v_effect ->> 'workers_raised')::INTEGER,
         workers_held = (v_effect ->> 'workers_held')::INTEGER,
         reviews = (v_effect ->> 'reviews')::INTEGER
   WHERE v.tenant_id = p_ctx.tenant_id AND v.version = v_version;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_ctx.tenant_id, p_ctx.actor_id, 'country_risk_adopted', 'country_risk', v_version::TEXT,
    v_effect || pg_catalog.jsonb_build_object(
      'assignment_id', p_ctx.assignment_id, 'seed_version', p_seed_version,
      'countries', pg_catalog.jsonb_array_length(p_rows)
    )
  );

  RETURN v_effect || pg_catalog.jsonb_build_object('version', v_version, 'replayed', false);
END;
$$;
COMMENT ON FUNCTION tenant_guard.adopt_country_risk(tenant_guard.command_context, JSONB, TEXT, INTEGER, UUID, TEXT) IS
  'Writes the next version of an organization''s country-risk policy and applies it, for set_country_risk and adopt_country_risk_seed (AL-2687). Checks the caller, the version that was read and the request id.';
ALTER FUNCTION tenant_guard.adopt_country_risk(tenant_guard.command_context, JSONB, TEXT, INTEGER, UUID, TEXT)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.adopt_country_risk(tenant_guard.command_context, JSONB, TEXT, INTEGER, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.adopt_country_risk(tenant_guard.command_context, JSONB, TEXT, INTEGER, UUID, TEXT)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_country_risk(
  p_tenant_id UUID,
  p_changes JSONB,
  p_source_ref TEXT,
  p_expected_version INTEGER,
  p_request_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_source TEXT;
  v_rows JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');
  PERFORM tenant_guard.require_security_clearance(v_ctx);

  v_source := private.normalize_safety_text(p_source_ref);
  IF v_source IS NULL OR pg_catalog.char_length(v_source) > 200 THEN
    RAISE EXCEPTION 'Say where these levels come from' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_typeof(p_changes) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Give a list of countries' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_array_length(p_changes) NOT BETWEEN 1 AND 300
     OR EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_array_elements(p_changes) AS e (entry)
        WHERE (
          pg_catalog.jsonb_typeof(e.entry) = 'object'
          AND e.entry ?& ARRAY['country_code', 'level']
          AND e.entry - ARRAY['country_code', 'level'] = '{}'::JSONB
          AND e.entry ->> 'country_code' ~ '^[A-Z]{2}$'
          AND (e.entry -> 'level' = 'null'::JSONB
               OR private.security_level_rank(e.entry ->> 'level') IS NOT NULL)
        ) IS NOT TRUE
     ) THEN
    RAISE EXCEPTION 'Each entry is a two-letter country code and a level, or null to clear it'
      USING ERRCODE = '22023';
  END IF;
  SELECT pg_catalog.jsonb_agg(
           e.entry || pg_catalog.jsonb_build_object('source_ref', v_source) ORDER BY e.entry ->> 'country_code'
         )
    INTO v_rows
    FROM pg_catalog.jsonb_array_elements(p_changes) AS e (entry);
  IF (SELECT pg_catalog.count(DISTINCT e.entry ->> 'country_code')
        FROM pg_catalog.jsonb_array_elements(v_rows) AS e (entry)) <> pg_catalog.jsonb_array_length(v_rows) THEN
    RAISE EXCEPTION 'A country is in the list twice' USING ERRCODE = '22023';
  END IF;

  RETURN tenant_guard.adopt_country_risk(v_ctx, v_rows, NULL, p_expected_version, p_request_id, p_reason);
END;
$$;
COMMENT ON FUNCTION tenant_guard.set_country_risk(UUID, JSONB, TEXT, INTEGER, UUID, TEXT) IS
  'Human command (AL-2687): the organization''s own level for some countries; null clears one. Needs safety.restrict_publication, Security Clearance, a fresh staff proof, a reason and the version that was read. May raise workers; lowers nobody.';
REVOKE ALL ON FUNCTION tenant_guard.set_country_risk(UUID, JSONB, TEXT, INTEGER, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_country_risk(UUID, JSONB, TEXT, INTEGER, UUID, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.adopt_country_risk_seed(
  p_tenant_id UUID,
  p_seed_version TEXT,
  p_expected_version INTEGER,
  p_request_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_rows JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');
  PERFORM tenant_guard.require_security_clearance(v_ctx);

  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'country_code', s.country_code, 'level', s.default_security_level, 'source_ref', s.source_ref
         ) ORDER BY s.country_code)
    INTO v_rows
    FROM private.platform_country_risk_seed AS s
   WHERE s.seed_version = p_seed_version;
  IF v_rows IS NULL THEN
    RAISE EXCEPTION 'No country list with that version' USING ERRCODE = 'P0002';
  END IF;

  RETURN tenant_guard.adopt_country_risk(
    v_ctx, v_rows, p_seed_version, p_expected_version, p_request_id, p_reason
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.adopt_country_risk_seed(UUID, TEXT, INTEGER, UUID, TEXT) IS
  'Human command (AL-2687): copies one exact version of a list Core offers into the organization''s policy. The organization''s own entries still win. Needs what set_country_risk needs.';
REVOKE ALL ON FUNCTION tenant_guard.adopt_country_risk_seed(UUID, TEXT, INTEGER, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.adopt_country_risk_seed(UUID, TEXT, INTEGER, UUID, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.read_country_risk(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('security_clearance_roles:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM tenant_guard.require_security_clearance(v_ctx);

  RETURN pg_catalog.jsonb_build_object(
    'version', (
      SELECT COALESCE(pg_catalog.max(v.version), 0)
        FROM private.country_risk_versions AS v WHERE v.tenant_id = v_ctx.tenant_id
    ),
    'countries', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) ORDER BY r.country_code), '[]')
        FROM private.current_country_risk(v_ctx.tenant_id) AS r
    ),
    'seeds', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(offer) ORDER BY offer.effective_at DESC, offer.seed_version), '[]')
        FROM (
          SELECT s.seed_version, pg_catalog.min(s.source_ref) AS source_ref,
                 pg_catalog.max(s.effective_at) AS effective_at, pg_catalog.count(*) AS countries
            FROM private.platform_country_risk_seed AS s
           GROUP BY s.seed_version
        ) AS offer
    ),
    'workers_without_country', (
      SELECT pg_catalog.count(DISTINCT p.id)
        FROM public.parties AS p
        JOIN public.missionaries AS m ON m.tenant_id = p.tenant_id AND m.party_id = p.id
       WHERE p.tenant_id = v_ctx.tenant_id AND p.import_archived_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM private.worker_countries AS c
            WHERE c.tenant_id = p.tenant_id AND c.party_id = p.id
         )
    ),
    'workers_in_unlisted_countries', (
      SELECT pg_catalog.count(*)
        FROM private.worker_countries AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND NOT EXISTS (
           SELECT 1 FROM private.current_country_risk(v_ctx.tenant_id) AS r
            WHERE r.country_code = c.country_code
         )
    ),
    'reviews', pg_catalog.jsonb_build_object(
      'count', (
        SELECT pg_catalog.count(*) FROM private.country_risk_reviews AS v
         WHERE v.tenant_id = v_ctx.tenant_id AND v.closed_at IS NULL
      ),
      'open', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(q) ORDER BY q.opened_at, q.id), '[]')
          FROM (
            SELECT v.id, v.party_id, v.kind, v.country_level, p.security_level AS worker_level,
                   p.do_not_publish, v.opened_at
              FROM private.country_risk_reviews AS v
              JOIN public.parties AS p ON p.tenant_id = v.tenant_id AND p.id = v.party_id
             WHERE v.tenant_id = v_ctx.tenant_id AND v.closed_at IS NULL
             ORDER BY v.opened_at, v.id
             LIMIT 200
          ) AS q
      )
    )
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_country_risk(UUID) IS
  'The organization''s country-risk policy, the lists it may adopt, how many workers it does not reach, and the open reviews, the oldest 200 with their true count (AL-2687). For Security Clearance. Names no worker''s country.';
REVOKE ALL ON FUNCTION tenant_guard.read_country_risk(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_country_risk(UUID) TO authenticated;

CREATE FUNCTION tenant_guard.set_worker_country(
  p_tenant_id UUID,
  p_party_id UUID,
  p_country_code TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_effect JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'safety.restrict_publication');

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  IF (p_country_code ~ '^[A-Z]{2}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'A two-letter country code is required' USING ERRCODE = '22023';
  END IF;
  PERFORM tenant_guard.lock_country_risk(v_ctx);
  IF NOT EXISTS (
    SELECT 1 FROM public.missionaries AS m WHERE m.tenant_id = v_ctx.tenant_id AND m.party_id = p_party_id
  ) THEN
    RAISE EXCEPTION 'No worker with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  PERFORM tenant_guard.lock_country_risk_workers(v_ctx.tenant_id, ARRAY[p_party_id]);

  INSERT INTO private.worker_countries AS c (tenant_id, party_id, country_code, set_by)
  VALUES (v_ctx.tenant_id, p_party_id, p_country_code, v_ctx.actor_id)
  ON CONFLICT (tenant_id, party_id) DO UPDATE
    SET country_code = EXCLUDED.country_code, set_at = EXCLUDED.set_at, set_by = EXCLUDED.set_by;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'worker_country_set', 'party', p_party_id::TEXT,
    pg_catalog.jsonb_build_object('assignment_id', v_ctx.assignment_id)
  );
  v_effect := tenant_guard.apply_country_risk(v_ctx.tenant_id, ARRAY[p_party_id], 'Country risk policy');

  RETURN (
    SELECT pg_catalog.jsonb_build_object(
             'party_id', p.id,
             'security_level', p.security_level,
             'security_level_source', p.security_level_source,
             'do_not_publish', p.do_not_publish,
             'raised', (v_effect ->> 'workers_raised')::INTEGER > 0,
             'needs_alias', EXISTS (
               SELECT 1 FROM private.country_risk_reviews AS v
                WHERE v.tenant_id = p.tenant_id AND v.party_id = p.id
                  AND v.kind = 'alias_required' AND v.closed_at IS NULL
             )
           )
      FROM public.parties AS p
     WHERE p.tenant_id = v_ctx.tenant_id AND p.id = p_party_id
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.set_worker_country(UUID, UUID, TEXT, TEXT) IS
  'Human command (AL-2687): records the country a worker is assessed by and applies the policy to them at once. May raise; never lowers. Needs safety.restrict_publication and a reason; does not show the country that was there.';
REVOKE ALL ON FUNCTION tenant_guard.set_worker_country(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_worker_country(UUID, UUID, TEXT, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.read_worker_country(
  p_tenant_id UUID,
  p_party_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_country TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('security_clearance_roles:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM tenant_guard.require_security_clearance(v_ctx);

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  SELECT c.country_code INTO v_country
    FROM private.worker_countries AS c
   WHERE c.tenant_id = v_ctx.tenant_id AND c.party_id = p_party_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No country for that worker' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO private.sensitive_read_audit (
    tenant_id, sensitivity_category, actor_user_id, membership_id, record_ref, action, access_basis, reason, origin
  )
  VALUES (
    v_ctx.tenant_id, 'security', v_ctx.actor_id, v_ctx.assignment_id, p_party_id,
    'view', 'clearance', v_reason, 'read_worker_country'
  );
  RETURN pg_catalog.jsonb_build_object('party_id', p_party_id, 'country_code', v_country);
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_worker_country(UUID, UUID, TEXT) IS
  'Human command (AL-2687): the country a worker is assessed by, to Security Clearance with a reason, and one sensitive-read row in the same call. An access grant does not open it.';
REVOKE ALL ON FUNCTION tenant_guard.read_worker_country(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_worker_country(UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.worker_has_country_hold(
  p_tenant_id UUID,
  p_party_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'safety.restrict_publication');
  IF NOT EXISTS (
    SELECT 1 FROM public.missionaries AS m WHERE m.tenant_id = v_ctx.tenant_id AND m.party_id = p_party_id
  ) THEN
    RAISE EXCEPTION 'No worker with that id in this organization' USING ERRCODE = 'P0002';
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM private.worker_countries AS c
     WHERE c.tenant_id = v_ctx.tenant_id AND c.party_id = p_party_id AND c.hold_level IS NOT NULL
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.worker_has_country_hold(UUID, UUID) IS
  'Whether ending this worker''s do-not-publish needs their agreement, because the country-risk policy set it (AL-2687). For safety.restrict_publication, without Security Clearance: yes or no, and neither the country nor its level.';
REVOKE ALL ON FUNCTION tenant_guard.worker_has_country_hold(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.worker_has_country_hold(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.create_worker_in_country(
  p_tenant_id UUID,
  p_display_name TEXT,
  p_legal_name TEXT,
  p_country_code TEXT,
  p_real_country TEXT,
  p_precise_location TEXT,
  p_security_level TEXT,
  p_public_alias TEXT,
  p_legal_entity_id UUID,
  p_reason TEXT,
  p_alias_is_pseudonym BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_country_level TEXT;
  v_by_country BOOLEAN;
  v_created JSONB;
  v_party_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'safety.restrict_publication');
  IF (p_country_code ~ '^[A-Z]{2}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'A two-letter country code is required' USING ERRCODE = '22023';
  END IF;
  IF p_security_level IS NOT NULL AND private.security_level_rank(p_security_level) IS NULL THEN
    RAISE EXCEPTION 'Unknown security level' USING ERRCODE = '22023';
  END IF;
  PERFORM tenant_guard.lock_country_risk(v_ctx);

  SELECT r.level INTO v_country_level
    FROM private.current_country_risk(v_ctx.tenant_id) AS r WHERE r.country_code = p_country_code;
  v_by_country := COALESCE(
    private.security_level_rank(v_country_level) > private.security_level_rank(COALESCE(p_security_level, 'standard')),
    false
  );
  v_created := tenant_guard.create_worker(
    v_ctx.tenant_id, p_display_name, p_legal_name, p_real_country, p_precise_location,
    CASE WHEN v_by_country THEN v_country_level ELSE p_security_level END,
    p_public_alias, p_legal_entity_id, p_reason, p_alias_is_pseudonym
  );
  v_party_id := (v_created ->> 'party_id')::UUID;
  IF v_by_country THEN
    UPDATE public.parties AS p SET security_level_source = 'country_default'
     WHERE p.tenant_id = v_ctx.tenant_id AND p.id = v_party_id;
    v_created := v_created || '{"security_level_source": "country_default"}'::JSONB;
  END IF;
  INSERT INTO private.worker_countries (tenant_id, party_id, country_code, set_by)
  VALUES (v_ctx.tenant_id, v_party_id, p_country_code, v_ctx.actor_id);
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'worker_country_set', 'party', v_party_id::TEXT,
    pg_catalog.jsonb_build_object('assignment_id', v_ctx.assignment_id)
  );
  RETURN v_created;
END;
$$;
COMMENT ON FUNCTION tenant_guard.create_worker_in_country(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, BOOLEAN) IS
  'Human command (AL-2687): create_worker with the country the worker is assessed by. The stricter of the chosen and the country''s level counts from the first moment; without the alias that level needs, nobody is created.';
REVOKE ALL ON FUNCTION tenant_guard.create_worker_in_country(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_worker_in_country(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, BOOLEAN)
  TO authenticated;

CREATE FUNCTION tenant_guard.lower_worker_protection(
  p_tenant_id UUID,
  p_party_id UUID,
  p_expected_level TEXT,
  p_security_level TEXT,
  p_clear_do_not_publish BOOLEAN,
  p_consented_on DATE,
  p_consent_evidence TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_evidence TEXT;
  v_level TEXT;
  v_found BOOLEAN;
  v_held BOOLEAN;
  v_consent_id UUID;
  v_result JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'safety.restrict_publication');
  PERFORM tenant_guard.require_security_clearance(v_ctx);

  v_reason := private.normalize_safety_text(p_reason);
  v_evidence := private.normalize_safety_text(p_consent_evidence);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  -- The latest date anywhere, so that no organization's today is refused.
  IF v_evidence IS NULL OR pg_catalog.char_length(v_evidence) > 1000 OR p_consented_on IS NULL
     OR p_consented_on > (pg_catalog.clock_timestamp() AT TIME ZONE 'Pacific/Kiritimati')::DATE THEN
    RAISE EXCEPTION 'Say when the worker agreed and where that is recorded' USING ERRCODE = '22023';
  END IF;
  IF private.security_level_rank(p_security_level) IS NULL OR p_clear_do_not_publish IS NULL THEN
    RAISE EXCEPTION 'Choose a level' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_country_risk(v_ctx);
  SELECT p.security_level INTO v_level
    FROM public.parties AS p
   WHERE p.tenant_id = v_ctx.tenant_id AND p.id = p_party_id
     AND EXISTS (SELECT 1 FROM public.missionaries AS m WHERE m.tenant_id = p.tenant_id AND m.party_id = p.id)
     FOR UPDATE OF p;
  v_found := FOUND;
  -- A role switch may have committed while this command waited for the policy or worker lock.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('security_clearance_roles:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM tenant_guard.require_security_clearance(v_ctx);
  IF NOT v_found THEN
    RAISE EXCEPTION 'No worker with that id in this organization' USING ERRCODE = 'P0002';
  END IF;
  IF v_level IS DISTINCT FROM p_expected_level THEN
    RAISE EXCEPTION 'The level changed since it was read' USING ERRCODE = '55000', HINT = 'WORKER_LEVEL_CHANGED';
  END IF;
  v_held := EXISTS (
    SELECT 1 FROM private.worker_countries AS c
     WHERE c.tenant_id = v_ctx.tenant_id AND c.party_id = p_party_id AND c.hold_level IS NOT NULL
  );
  IF private.security_level_rank(p_security_level) > private.security_level_rank(v_level)
     OR (p_security_level = v_level AND NOT (v_held AND p_clear_do_not_publish)) THEN
    RAISE EXCEPTION 'Choose a level below the one the worker has' USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.worker_lowering_consents (
    tenant_id, party_id, from_level, to_level, clears_do_not_publish, consented_on, evidence, reason,
    recorded_by, membership_id
  )
  VALUES (
    v_ctx.tenant_id, p_party_id, v_level, p_security_level, p_clear_do_not_publish, p_consented_on, v_evidence, v_reason,
    v_ctx.actor_id, v_ctx.assignment_id
  )
  RETURNING id INTO v_consent_id;
  v_result := tenant_guard.lift_worker_restriction(
    v_ctx.tenant_id, p_party_id, p_security_level, p_clear_do_not_publish, v_reason
  );
  UPDATE private.worker_lowering_consents AS c SET used_at = pg_catalog.clock_timestamp()
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = v_consent_id;
  UPDATE private.country_risk_reviews AS v
     SET closed_at = pg_catalog.clock_timestamp(), closed_by = v_ctx.actor_id, closure = 'lowered'
   WHERE v.tenant_id = v_ctx.tenant_id AND v.party_id = p_party_id AND v.closed_at IS NULL
     -- A hold that stays in force keeps its question.
     AND (v.kind <> 'alias_required' OR p_clear_do_not_publish);
  RETURN v_result || pg_catalog.jsonb_build_object('consent_id', v_consent_id);
END;
$$;
COMMENT ON FUNCTION tenant_guard.lower_worker_protection(UUID, UUID, TEXT, TEXT, BOOLEAN, DATE, TEXT, TEXT) IS
  'Human command (AL-2687, Phase 10 A10): lowers one worker, or ends a country hold, with the worker''s agreement as staff recorded it. Needs safety.restrict_publication, Security Clearance through a role, a fresh staff proof and the level that was read. Restores no page and no profile.';
REVOKE ALL ON FUNCTION tenant_guard.lower_worker_protection(UUID, UUID, TEXT, TEXT, BOOLEAN, DATE, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lower_worker_protection(UUID, UUID, TEXT, TEXT, BOOLEAN, DATE, TEXT, TEXT)
  TO authenticated;

CREATE FUNCTION tenant_guard.keep_country_risk_review(
  p_tenant_id UUID,
  p_review_id UUID,
  p_note TEXT
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_note TEXT;
  v_review RECORD;
  v_found BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);
  PERFORM tenant_guard.require_security_clearance(v_ctx);

  v_note := private.normalize_safety_text(p_note);
  IF v_note IS NULL OR pg_catalog.char_length(v_note) > 1000 THEN
    RAISE EXCEPTION 'A note is required' USING ERRCODE = '22023';
  END IF;
  PERFORM tenant_guard.lock_country_risk(v_ctx);
  SELECT v.party_id, v.kind, v.closed_at INTO v_review
    FROM private.country_risk_reviews AS v
   WHERE v.tenant_id = v_ctx.tenant_id AND v.id = p_review_id
     FOR UPDATE;
  v_found := FOUND;
  -- A role switch may have committed while this command waited for the policy or review lock.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('security_clearance_roles:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM tenant_guard.require_security_clearance(v_ctx);
  IF NOT v_found THEN
    RAISE EXCEPTION 'No review with that id' USING ERRCODE = 'P0002';
  END IF;
  IF v_review.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'This review is already closed' USING ERRCODE = '55000', HINT = 'COUNTRY_RISK_REVIEW_CLOSED';
  END IF;
  IF v_review.kind = 'alias_required' THEN
    RAISE EXCEPTION 'This worker needs a public alias first' USING ERRCODE = '55000', HINT = 'COUNTRY_RISK_ALIAS_REQUIRED';
  END IF;

  UPDATE private.country_risk_reviews AS v
     SET closed_at = pg_catalog.clock_timestamp(), closed_by = v_ctx.actor_id, closure = 'kept', note = v_note
   WHERE v.tenant_id = v_ctx.tenant_id AND v.id = p_review_id;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'country_risk_review_kept', 'party', v_review.party_id::TEXT,
    pg_catalog.jsonb_build_object('assignment_id', v_ctx.assignment_id, 'review_id', p_review_id, 'kind', v_review.kind)
  );
  RETURN pg_catalog.jsonb_build_object('changed', true);
END;
$$;
COMMENT ON FUNCTION tenant_guard.keep_country_risk_review(UUID, UUID, TEXT) IS
  'Human command (AL-2687): Security Clearance keeps a worker''s level as it is, with a note. Changes no level and ends no country hold. A missing alias cannot be kept.';
REVOKE ALL ON FUNCTION tenant_guard.keep_country_risk_review(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.keep_country_risk_review(UUID, UUID, TEXT) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_country_risk(
  p_changes JSONB,
  p_source_ref TEXT,
  p_expected_version INTEGER,
  p_request_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.set_country_risk(authz.current_tenant_id(), p_changes, p_source_ref, p_expected_version, p_request_id, p_reason);
$$;
COMMENT ON FUNCTION public.set_country_risk(JSONB, TEXT, INTEGER, UUID, TEXT) IS
  'Wrapper of tenant_guard.set_country_risk for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.set_country_risk(JSONB, TEXT, INTEGER, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_country_risk(JSONB, TEXT, INTEGER, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_country_risk(JSONB, TEXT, INTEGER, UUID, TEXT) TO authenticated;

CREATE FUNCTION public.adopt_country_risk_seed(
  p_seed_version TEXT,
  p_expected_version INTEGER,
  p_request_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.adopt_country_risk_seed(authz.current_tenant_id(), p_seed_version, p_expected_version, p_request_id, p_reason);
$$;
COMMENT ON FUNCTION public.adopt_country_risk_seed(TEXT, INTEGER, UUID, TEXT) IS
  'Wrapper of tenant_guard.adopt_country_risk_seed for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.adopt_country_risk_seed(TEXT, INTEGER, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.adopt_country_risk_seed(TEXT, INTEGER, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.adopt_country_risk_seed(TEXT, INTEGER, UUID, TEXT) TO authenticated;

CREATE FUNCTION public.read_country_risk()
RETURNS JSONB
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.read_country_risk(authz.current_tenant_id());
$$;
COMMENT ON FUNCTION public.read_country_risk() IS
  'Wrapper of tenant_guard.read_country_risk for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.read_country_risk() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_country_risk() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_country_risk() TO authenticated;

CREATE FUNCTION public.set_worker_country(
  p_party_id UUID,
  p_country_code TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.set_worker_country(authz.current_tenant_id(), p_party_id, p_country_code, p_reason);
$$;
COMMENT ON FUNCTION public.set_worker_country(UUID, TEXT, TEXT) IS
  'Wrapper of tenant_guard.set_worker_country for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.set_worker_country(UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_worker_country(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_worker_country(UUID, TEXT, TEXT) TO authenticated;

CREATE FUNCTION public.read_worker_country(
  p_party_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.read_worker_country(authz.current_tenant_id(), p_party_id, p_reason);
$$;
COMMENT ON FUNCTION public.read_worker_country(UUID, TEXT) IS
  'Wrapper of tenant_guard.read_worker_country for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.read_worker_country(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_worker_country(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_worker_country(UUID, TEXT) TO authenticated;

CREATE FUNCTION public.worker_has_country_hold(
  p_party_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.worker_has_country_hold(authz.current_tenant_id(), p_party_id);
$$;
COMMENT ON FUNCTION public.worker_has_country_hold(UUID) IS
  'Wrapper of tenant_guard.worker_has_country_hold for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.worker_has_country_hold(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.worker_has_country_hold(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.worker_has_country_hold(UUID) TO authenticated;

CREATE FUNCTION public.create_worker_in_country(
  p_display_name TEXT,
  p_legal_name TEXT,
  p_country_code TEXT,
  p_real_country TEXT,
  p_precise_location TEXT,
  p_security_level TEXT,
  p_public_alias TEXT,
  p_legal_entity_id UUID,
  p_reason TEXT,
  p_alias_is_pseudonym BOOLEAN
)
RETURNS JSONB
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.create_worker_in_country(authz.current_tenant_id(), p_display_name, p_legal_name, p_country_code, p_real_country, p_precise_location, p_security_level, p_public_alias, p_legal_entity_id, p_reason, p_alias_is_pseudonym);
$$;
COMMENT ON FUNCTION public.create_worker_in_country(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, BOOLEAN) IS
  'Wrapper of tenant_guard.create_worker_in_country for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.create_worker_in_country(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_worker_in_country(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_worker_in_country(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, BOOLEAN) TO authenticated;

CREATE FUNCTION public.lower_worker_protection(
  p_party_id UUID,
  p_expected_level TEXT,
  p_security_level TEXT,
  p_clear_do_not_publish BOOLEAN,
  p_consented_on DATE,
  p_consent_evidence TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.lower_worker_protection(authz.current_tenant_id(), p_party_id, p_expected_level, p_security_level, p_clear_do_not_publish, p_consented_on, p_consent_evidence, p_reason);
$$;
COMMENT ON FUNCTION public.lower_worker_protection(UUID, TEXT, TEXT, BOOLEAN, DATE, TEXT, TEXT) IS
  'Wrapper of tenant_guard.lower_worker_protection for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.lower_worker_protection(UUID, TEXT, TEXT, BOOLEAN, DATE, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.lower_worker_protection(UUID, TEXT, TEXT, BOOLEAN, DATE, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lower_worker_protection(UUID, TEXT, TEXT, BOOLEAN, DATE, TEXT, TEXT) TO authenticated;

CREATE FUNCTION public.keep_country_risk_review(
  p_review_id UUID,
  p_note TEXT
)
RETURNS JSONB
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.keep_country_risk_review(authz.current_tenant_id(), p_review_id, p_note);
$$;
COMMENT ON FUNCTION public.keep_country_risk_review(UUID, TEXT) IS
  'Wrapper of tenant_guard.keep_country_risk_review for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.keep_country_risk_review(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.keep_country_risk_review(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.keep_country_risk_review(UUID, TEXT) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
