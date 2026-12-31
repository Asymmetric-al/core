-- AL-513. File duplicate pairs for review within one organization.
-- Locks. The new mailbox column is nullable with no default and needs no rewrite.
-- The new confidence check is a superset. Swap it as metadata only
-- and validate in the next migration after releasing ACCESS EXCLUSIVE.
-- Recovery. A second run stops at CREATE FUNCTION private.crm_similar_names.
-- This file committed if true:
--   SELECT EXISTS (SELECT FROM pg_catalog.pg_proc
--     WHERE oid = pg_catalog.to_regprocedure('public.scan_crm_duplicates(uuid,integer)'));
-- Down: rollback_20270357366735_al513_duplicate_scan.sql before any high pair or mailbox separation is recorded.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.crm_similar_names(p_a text, p_b text)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER
SET search_path = ''
AS $$
  WITH names AS MATERIALIZED (
    SELECT private.crm_folded_text(p_a) AS a, private.crm_folded_text(p_b) AS b
  ), words AS (
    SELECT pg_catalog.split_part(a, ' ', 1) AS first_a, pg_catalog.split_part(b, ' ', 1) AS first_b,
           pg_catalog.split_part(a, ' ', -1) AS last_a, pg_catalog.split_part(b, ' ', -1) AS last_b
      FROM names WHERE a LIKE '% %' AND b LIKE '% %'
  )
  SELECT EXISTS (
    SELECT FROM words
     WHERE last_a = last_b
       AND (first_a = first_b OR (
         pg_catalog.left(first_a, 1) = pg_catalog.left(first_b, 1)
         AND (first_a ~ '^[[:alpha:]][.]?$' OR first_b ~ '^[[:alpha:]][.]?$')
       ))
  );
$$;

REVOKE ALL ON FUNCTION private.crm_similar_names(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.crm_similar_names(text, text) TO tenant_guard;

CREATE TABLE private.crm_duplicate_scans (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE RESTRICT,
  id uuid NOT NULL UNIQUE DEFAULT pg_catalog.gen_random_uuid(),
  last_finished_at timestamptz,
  last_offered_at timestamptz,
  UNIQUE (tenant_id, id)
);
ALTER TABLE private.crm_duplicate_scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.crm_duplicate_scans FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.crm_duplicate_scans FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT (tenant_id, last_finished_at), UPDATE (last_finished_at) ON private.crm_duplicate_scans TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.crm_duplicate_scans FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

-- The invoker wrapper can resolve an anchor without USAGE on private.
CREATE VIEW public.crm_duplicate_scan_anchors WITH (security_barrier = true) AS
  SELECT id, tenant_id FROM private.crm_duplicate_scans;
REVOKE ALL ON public.crm_duplicate_scan_anchors FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.crm_duplicate_scan_anchors TO service_role;

CREATE FUNCTION public.crm_duplicate_scans_due(p_limit integer)
RETURNS TABLE(scan_id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Invalid scan count' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.crm_duplicate_scans (tenant_id)
    SELECT t.id FROM public.tenants AS t
     WHERE t.status = 'active' AND EXISTS (SELECT FROM public.donors AS d WHERE d.tenant_id = t.id)
     ORDER BY t.id
    ON CONFLICT DO NOTHING;

  RETURN QUERY
    WITH offered AS (
      SELECT s.id, s.last_offered_at, s.last_finished_at
        FROM private.crm_duplicate_scans AS s
        JOIN public.tenants AS t ON t.id = s.tenant_id
       WHERE t.status = 'active'
         AND EXISTS (SELECT FROM public.donors AS d WHERE d.tenant_id = t.id)
         AND (s.last_finished_at IS NULL OR s.last_finished_at < pg_catalog.statement_timestamp() - interval '20 hours')
       ORDER BY s.last_offered_at NULLS FIRST, s.last_finished_at NULLS FIRST, s.id
       LIMIT p_limit FOR UPDATE OF s SKIP LOCKED
    ), stamped AS (
      UPDATE private.crm_duplicate_scans AS s SET last_offered_at = pg_catalog.statement_timestamp()
        FROM offered AS o WHERE s.id = o.id
      RETURNING o.id, o.last_offered_at, o.last_finished_at
    )
    SELECT id FROM stamped ORDER BY last_offered_at NULLS FIRST, last_finished_at NULLS FIRST, id;
END;
$$;
REVOKE ALL ON FUNCTION public.crm_duplicate_scans_due(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.crm_duplicate_scans_due(integer) TO service_role;

-- tenant_guard already holds SELECT on public.org_profiles (tenant_id, id, legal_name)
-- from 20270357366706_al570_organization_commands.sql, and EXECUTE on
-- private.crm_folded_text(text) from 20270357366663_al2560_columns_step.sql.
GRANT SELECT (tenant_id, merged_donor_id, surviving_donor_id) ON public.donor_merge_redirects TO tenant_guard;
GRANT SELECT (tenant_id, existing_donor_id, incoming_donor_id, status, confidence),
      INSERT (tenant_id, existing_donor_id, incoming_donor_id, confidence, signals)
  ON public.donor_merge_candidates TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.donor_merge_redirects FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation ON public.donor_merge_candidates FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

-- The address lock held by create_person covers this snapshot. Later changes
-- to the holder cannot change who was reviewed when the marker was written.
-- Retained pre-AL-513 markers keep NULL separate_from because crm_shared_mailboxes
-- is immutable; crm_duplicate_decisions preserves their separation decisions.
ALTER TABLE public.crm_shared_mailboxes ADD COLUMN separate_from uuid[];
INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'crm_shared_mailboxes', 'separate_from', s.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['mission_control','donor','missionary','public','export']) AS s(surface);

CREATE FUNCTION private.crm_record_separation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.separate_from := COALESCE(ARRAY(
    SELECT DISTINCT (p.person).party_id
      FROM private.crm_people_at_email(NEW.tenant_id, NEW.email_normalized) AS p
     WHERE (p.person).tenant_id = NEW.tenant_id AND (p.person).party_id <> NEW.party_id
     ORDER BY 1), ARRAY[]::uuid[]);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.crm_record_separation() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER crm_record_separation BEFORE INSERT ON public.crm_shared_mailboxes
  FOR EACH ROW EXECUTE FUNCTION private.crm_record_separation();

CREATE FUNCTION private.crm_duplicate_decisions(p_tenant_id uuid)
RETURNS TABLE(a uuid, b uuid)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  -- Follow both sorts of merge, including a party with no donor in the
  -- middle of a chain. Work back from the remaining parties once per tenant.
  WITH RECURSIVE moves AS (
    SELECT id AS source, merged_into_party_id AS destination
      FROM public.parties
     WHERE tenant_id = p_tenant_id AND merged_into_party_id IS NOT NULL
    UNION
    SELECT src.party_id, dst.party_id
      FROM public.donor_merge_redirects AS m
      CROSS JOIN LATERAL (
        SELECT party_id FROM public.donors WHERE tenant_id = p_tenant_id AND id = m.merged_donor_id LIMIT 1
      ) AS src
      CROSS JOIN LATERAL (
        SELECT party_id FROM public.donors WHERE tenant_id = p_tenant_id AND id = m.surviving_donor_id LIMIT 1
      ) AS dst
     WHERE m.tenant_id = p_tenant_id
  ), survivors AS (
    SELECT m.* FROM moves AS m
     WHERE NOT EXISTS (SELECT FROM moves AS next WHERE next.source = m.destination)
    UNION
    SELECT m.source, s.destination FROM moves AS m JOIN survivors AS s ON s.source = m.destination
  ), redirects AS MATERIALIZED (
    SELECT src.id AS source, dst.id AS destination FROM survivors AS s
      CROSS JOIN LATERAL (
        SELECT id FROM public.donors WHERE tenant_id = p_tenant_id AND party_id = s.source LIMIT 1
      ) AS src
      CROSS JOIN LATERAL (
        SELECT id FROM public.donors WHERE tenant_id = p_tenant_id AND party_id = s.destination LIMIT 1
      ) AS dst
  ), mailbox_markers AS MATERIALIZED (
    SELECT l.id, m.email_normalized AS email, m.separate_from
      FROM public.crm_shared_mailboxes AS m
      CROSS JOIN LATERAL (
        SELECT id FROM public.donors WHERE tenant_id = p_tenant_id AND party_id = m.party_id LIMIT 1
      ) AS l
     WHERE m.tenant_id = p_tenant_id
  ), legacy_markers AS MATERIALIZED (
    SELECT id, email FROM mailbox_markers WHERE separate_from IS NULL
  ), legacy_holders AS MATERIALIZED (
    SELECT d.id, private.crm_email_key(d.email_normalized) AS email
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.email_normalized IS NOT NULL
       AND EXISTS (SELECT FROM legacy_markers)
  ), decisions AS MATERIALIZED (
    SELECT existing_donor_id AS x, incoming_donor_id AS y, status = 'resolved_rejected' AS follow
      FROM public.donor_merge_candidates
     WHERE tenant_id = p_tenant_id AND incoming_donor_id IS NOT NULL
    UNION ALL
    SELECT m.id, r.id, true
      FROM mailbox_markers AS m
      CROSS JOIN LATERAL pg_catalog.unnest(m.separate_from) AS earlier(party_id)
      CROSS JOIN LATERAL (
        SELECT id FROM public.donors WHERE tenant_id = p_tenant_id AND party_id = earlier.party_id LIMIT 1
      ) AS r
     WHERE m.separate_from IS NOT NULL
    UNION ALL
    SELECT m.id, h.id, true
      FROM legacy_markers AS m
      JOIN legacy_holders AS h ON h.email = m.email AND h.id <> m.id
    UNION ALL
    SELECT l.id, r.id, true
      FROM legacy_markers AS l
      JOIN legacy_markers AS r ON r.email = l.email AND l.id < r.id
  ), pairs AS (
    SELECT x, y FROM decisions
    UNION ALL
    SELECT COALESCE(l.destination, d.x), COALESCE(r.destination, d.y)
      FROM decisions AS d
      LEFT JOIN redirects AS l ON l.source = d.x
      LEFT JOIN redirects AS r ON r.source = d.y
     WHERE d.follow AND (l.source IS NOT NULL OR r.source IS NOT NULL)
  )
  SELECT LEAST(x,y), GREATEST(x,y) FROM pairs;
$$;
REVOKE ALL ON FUNCTION private.crm_duplicate_decisions(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.crm_duplicate_decisions(uuid) TO tenant_guard;

-- Keep each person's matching keys together through the visibility checks.
-- Each bounded group then has everything it needs to compare its members.
CREATE TYPE private.crm_scan_key AS (kind text, value text, zip text, marked boolean);
CREATE TYPE private.crm_scan_member AS (
  id uuid, party_id uuid, party_kind text, allow_similar boolean, names text[], marked boolean
);
REVOKE ALL ON TYPE private.crm_scan_key, private.crm_scan_member FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON TYPE private.crm_scan_key, private.crm_scan_member TO tenant_guard;

-- Only the columns the guard may read go into the name projection. A bounded
-- group of distinct people is the unit of comparison, even for a switchboard.
CREATE FUNCTION private.crm_duplicate_pairs(p_tenant_id uuid, p_limit integer)
RETURNS TABLE(a uuid, b uuid, confidence text, signals jsonb, crowded integer)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  WITH contacts AS MATERIALIZED (
    SELECT d.id, d.email_normalized,
           ARRAY[d.phone,d.mobile,d.work_phone] AS phones,
           private.crm_folded_text(d.address ->> 'street') AS street,
           private.crm_folded_text(d.address ->> 'zip') AS zip
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
  ), markers AS MATERIALIZED (
    -- Immediately after an import the planner can still expect one mailbox.
    -- Look up its donor by the unique key instead of rescanning all contacts.
    SELECT c.id, m.email_normalized AS email
      FROM public.crm_shared_mailboxes AS m
      CROSS JOIN LATERAL (
        SELECT id FROM public.donors WHERE tenant_id = p_tenant_id AND party_id = m.party_id LIMIT 1
      ) AS c
     WHERE m.tenant_id = p_tenant_id
  ), holders AS MATERIALIZED (
    SELECT c.id, private.crm_email_key(c.email_normalized) AS email
      FROM contacts AS c WHERE c.email_normalized IS NOT NULL AND EXISTS (SELECT FROM markers)
  ), phones AS MATERIALIZED (
    SELECT c.id, pg_catalog.regexp_replace(private.crm_phone_text(n.value), '[^0-9]', '', 'g') AS digits
      FROM contacts AS c CROSS JOIN LATERAL pg_catalog.unnest(c.phones) AS n(value)
     WHERE n.value IS NOT NULL
  ), keys AS (
    -- Match normalizePhone. Extension digits stay in the key, so a number
    -- with an extension does not match the same number without it.
    SELECT id, 'phone' AS kind,
           CASE WHEN pg_catalog.length(digits) = 10 THEN '1' || digits ELSE digits END AS value,
           NULL AS zip, false AS marked FROM phones WHERE pg_catalog.length(digits) >= 7
    UNION ALL
    SELECT id, 'address', street, zip, false FROM contacts WHERE street IS NOT NULL AND zip IS NOT NULL
    UNION ALL
    SELECT h.id, 'mailbox', h.email, NULL, false
      FROM holders AS h
      CROSS JOIN LATERAL (
        SELECT FROM public.crm_shared_mailboxes
         WHERE tenant_id = p_tenant_id AND email_normalized = h.email LIMIT 1
      ) AS shared_mailbox
    UNION ALL
    SELECT id, 'mailbox', email, NULL, true FROM markers
  ), shared AS (
    SELECT id, kind, value, zip, pg_catalog.bool_or(marked) AS marked,
           pg_catalog.count(*) OVER (PARTITION BY kind, value, zip) AS usage
      FROM keys GROUP BY id, kind, value, zip
  ), implicated AS (
    SELECT id, pg_catalog.array_agg(ROW(kind,value,zip,marked)::private.crm_scan_key) AS contacts
      FROM shared WHERE usage > 1 GROUP BY id
  ), visible AS MATERIALIZED (
    -- With many small tenants the planner can expect just one visible donor.
    -- Keep the unique lookups inside each key owner's row so it cannot rescan
    -- the whole set of shared keys for each donor in a large tenant.
    SELECT i.id, i.contacts, v.*
      FROM implicated AS i
      CROSS JOIN LATERAL (
        SELECT d.party_id, p.party_kind, d.name, p.display_name, o.legal_name
          FROM public.donors AS d
          JOIN public.parties AS p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
          LEFT JOIN public.org_profiles AS o ON o.tenant_id = d.tenant_id AND o.id = d.party_id
         WHERE d.tenant_id = p_tenant_id AND d.id = i.id
           AND p.merged_into_party_id IS NULL AND p.lifecycle_status <> 'archived'
           AND private.crm_person_state(p_tenant_id, d.party_id) = 'present'
           AND NOT private.donor_is_restricted_by_id(p_tenant_id, d.id)
         LIMIT 1
      ) AS v
  ), people AS MATERIALIZED (
    SELECT v.id, v.contacts, v.party_id, v.party_kind, COALESCE(v.party_kind = 'person', true) AS allow_similar,
           pg_catalog.array_remove(ARRAY[
             COALESCE(private.crm_folded_text(v.name), private.crm_folded_text(v.display_name)),
             CASE WHEN v.party_kind = 'org' THEN private.crm_folded_text(v.legal_name) END
           ], NULL) AS names
      FROM visible AS v
  ), groups AS MATERIALIZED (
    SELECT k.kind, pg_catalog.array_agg(ROW(p.id,p.party_id,p.party_kind,p.allow_similar,p.names,k.marked)
                                       ::private.crm_scan_member) AS members
      FROM people AS p CROSS JOIN LATERAL pg_catalog.unnest(p.contacts) AS k
     WHERE pg_catalog.cardinality(p.names) > 0
     GROUP BY k.kind,k.value,k.zip HAVING pg_catalog.count(*) > 1
  ), evidence AS (
    SELECT l.id AS a,r.id AS b,g.kind,l.names && r.names AS same_name
      FROM groups AS g
      CROSS JOIN LATERAL pg_catalog.unnest(g.members) AS l
      CROSS JOIN LATERAL pg_catalog.unnest(g.members) AS r
     WHERE pg_catalog.cardinality(g.members) <= 50 AND l.id < r.id
       AND l.party_id <> r.party_id
       AND (l.party_kind IS NULL OR r.party_kind IS NULL OR l.party_kind = r.party_kind)
       AND (g.kind <> 'mailbox' OR l.marked OR r.marked)
       AND (l.names && r.names OR (l.allow_similar AND r.allow_similar
            AND pg_catalog.left(l.names[1],1) = pg_catalog.left(r.names[1],1)
            AND pg_catalog.split_part(l.names[1],' ',-1) = pg_catalog.split_part(r.names[1],' ',-1)
            AND (pg_catalog.split_part(l.names[1],' ',1) = pg_catalog.split_part(r.names[1],' ',1)
              OR pg_catalog.length(pg_catalog.split_part(l.names[1],' ',1)) <= 2
              OR pg_catalog.length(pg_catalog.split_part(r.names[1],' ',1)) <= 2)
            AND private.crm_similar_names(l.names[1],r.names[1])))
    UNION ALL
    SELECT d.a,d.b,'decided',false FROM private.crm_duplicate_decisions(p_tenant_id) AS d
  ), scored AS MATERIALIZED (
    SELECT a,b,pg_catalog.bool_or(kind='mailbox') AS mailbox,
           pg_catalog.bool_or(kind='phone') AS phone,pg_catalog.bool_or(kind='address') AS address,
           pg_catalog.bool_or(same_name) AS same_name
      FROM evidence GROUP BY a,b
    HAVING NOT pg_catalog.bool_or(kind='decided')
       AND pg_catalog.bool_or(same_name OR kind <> 'mailbox')
  ), best AS (
    SELECT s.a, s.b,
           CASE WHEN s.same_name AND s.mailbox THEN 'high'
                WHEN s.same_name AND s.phone THEN 'possible' ELSE 'low' END AS confidence,
           pg_catalog.to_jsonb(pg_catalog.array_remove(ARRAY[
             'people_search',
             CASE WHEN s.mailbox THEN 'same_mailbox' END,
             CASE WHEN s.phone THEN 'same_phone' END,
             CASE WHEN s.address THEN 'same_address' END,
             CASE WHEN s.same_name THEN 'same_name' ELSE 'similar_name' END], NULL)) AS signals
      FROM scored AS s
     ORDER BY (s.same_name AND s.mailbox) DESC, (s.same_name AND s.phone) DESC, s.a, s.b
     LIMIT p_limit + 1
  )
  SELECT b.a,b.b,b.confidence,b.signals,c.crowded FROM (
    SELECT pg_catalog.count(*)::integer AS crowded FROM groups WHERE pg_catalog.cardinality(members) > 50
  ) AS c LEFT JOIN best AS b ON true;
$$;
REVOKE ALL ON FUNCTION private.crm_duplicate_pairs(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.crm_duplicate_pairs(uuid, integer) TO tenant_guard;

CREATE FUNCTION private.file_crm_duplicate_pairs(p_tenant_id uuid, p_pairs jsonb)
RETURNS TABLE(filed jsonb, skipped boolean)
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  IF tenant_guard.current_tenant_id() IS DISTINCT FROM p_tenant_id OR p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Organization required' USING ERRCODE = '42501';
  END IF;

  -- Claims and imports take the same unordered pair lock. Never queue
  -- behind a writer or behind a reversal holding one of the donor rows.
  WITH locked AS MATERIALIZED (
    SELECT p.*, CASE WHEN pg_catalog.pg_try_advisory_xact_lock(
         pg_catalog.hashtext('donor_merge_candidate'),
         pg_catalog.hashtext(p_tenant_id::text || ':' || p.a::text || ':' || p.b::text))
      THEN 2 = (SELECT pg_catalog.count(*) FROM (
         SELECT FROM public.donors AS d
          WHERE d.tenant_id = p_tenant_id AND d.id IN (p.a, p.b)
          ORDER BY d.id FOR KEY SHARE SKIP LOCKED
      ) AS available)
      ELSE false END AS ready
      FROM pg_catalog.jsonb_to_recordset(p_pairs) AS p(a uuid,b uuid,confidence text,signals jsonb)
     ORDER BY p.a, p.b
  )
  SELECT pg_catalog.jsonb_agg(l) FILTER (WHERE l.ready), pg_catalog.count(*) FILTER (WHERE NOT l.ready) > 0
    INTO v_rows, skipped FROM locked AS l;

  -- Read the queue and the visibility of both donors again in a fresh snapshot.
  WITH added AS (
    INSERT INTO public.donor_merge_candidates (tenant_id, existing_donor_id, incoming_donor_id, confidence, signals)
    SELECT p_tenant_id, p.a, p.b, p.confidence, p.signals
      FROM pg_catalog.jsonb_to_recordset(v_rows) AS p(a uuid,b uuid,confidence text,signals jsonb)
     WHERE NOT EXISTS (SELECT FROM private.crm_duplicate_decisions(p_tenant_id) AS d WHERE d.a = p.a AND d.b = p.b)
       AND 2 = (SELECT pg_catalog.count(*) FROM public.donors AS d
                  JOIN public.parties AS party ON party.tenant_id = d.tenant_id AND party.id = d.party_id
                 WHERE d.tenant_id = p_tenant_id AND d.id IN (p.a,p.b)
                   AND party.merged_into_party_id IS NULL AND party.lifecycle_status <> 'archived'
                   AND private.crm_person_state(p_tenant_id, d.party_id) = 'present'
                   AND NOT private.donor_is_restricted_by_id(p_tenant_id, d.id))
    RETURNING confidence
  )
  SELECT pg_catalog.jsonb_build_object(
      'high', pg_catalog.count(*) FILTER (WHERE confidence = 'high'),
      'possible', pg_catalog.count(*) FILTER (WHERE confidence = 'possible'),
      'low', pg_catalog.count(*) FILTER (WHERE confidence = 'low'))
    INTO filed FROM added;
  RETURN NEXT;

END;
$$;
REVOKE ALL ON FUNCTION private.file_crm_duplicate_pairs(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.file_crm_duplicate_pairs(uuid, jsonb) TO tenant_guard;

CREATE FUNCTION private.scan_crm_duplicates(p_tenant_id uuid, p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_rows jsonb;
  v_skipped boolean;
  v_more boolean;
  v_crowded integer;
  v_filed jsonb;
BEGIN
  IF tenant_guard.current_tenant_id() IS DISTINCT FROM p_tenant_id OR p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Organization required' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Invalid batch size' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Scan requires read committed' USING ERRCODE = '25001';
  END IF;
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('crm_duplicate_scan:' || p_tenant_id::text, 0)) THEN
    RETURN '{"busy":true}'::jsonb;
  END IF;

  SELECT pg_catalog.jsonb_agg(q) FILTER (WHERE q.a IS NOT NULL AND q.place <= p_limit),
         pg_catalog.count(q.a) > p_limit, pg_catalog.max(q.crowded)
    INTO v_rows, v_more, v_crowded
    FROM (
      SELECT p.*, pg_catalog.row_number() OVER (
        ORDER BY CASE p.confidence WHEN 'high' THEN 1 WHEN 'possible' THEN 2 ELSE 3 END, p.a, p.b) AS place
        FROM private.crm_duplicate_pairs(p_tenant_id, p_limit) AS p
    ) AS q;

  SELECT result.filed, result.skipped INTO v_filed, v_skipped
    FROM private.file_crm_duplicate_pairs(p_tenant_id, v_rows) AS result;
  v_more := v_more OR v_skipped;

  IF v_more THEN
    -- A staff search can start before the next nightly visit. Its wake event
    -- must find the remaining batches even if the last visit was recent.
    UPDATE private.crm_duplicate_scans SET last_finished_at = NULL
     WHERE tenant_id = p_tenant_id AND last_finished_at IS NOT NULL;
  ELSE
    INSERT INTO private.crm_duplicate_scans (tenant_id, last_finished_at)
    VALUES (p_tenant_id, pg_catalog.clock_timestamp())
    ON CONFLICT (tenant_id) DO UPDATE SET last_finished_at = EXCLUDED.last_finished_at;
  END IF;
  RETURN pg_catalog.jsonb_build_object('filed',v_filed,'more',v_more,'crowded',v_crowded);
END;
$$;
REVOKE ALL ON FUNCTION private.scan_crm_duplicates(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.scan_crm_duplicates(uuid, integer) TO tenant_guard;

CREATE FUNCTION tenant_guard.scan_crm_duplicates(p_tenant_id uuid, p_scan_id uuid, p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF NOT EXISTS (SELECT FROM private.crm_duplicate_scans AS s
                  WHERE s.tenant_id = p_tenant_id AND s.id = p_scan_id) THEN
    RAISE EXCEPTION 'Unknown scan' USING ERRCODE = '42501';
  END IF;
  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Inactive organization' USING ERRCODE = '42501';
  END IF;
  BEGIN
    PERFORM FROM private.crm_duplicate_scans AS s
     WHERE s.tenant_id = p_tenant_id AND s.id = p_scan_id FOR NO KEY UPDATE NOWAIT;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Unknown scan' USING ERRCODE = '42501';
    END IF;
  EXCEPTION WHEN lock_not_available THEN
    RETURN '{"busy":true}'::jsonb;
  END;
  RETURN private.scan_crm_duplicates(p_tenant_id, p_limit);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.scan_crm_duplicates(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.scan_crm_duplicates(uuid, uuid, integer) TO service_role;

CREATE FUNCTION tenant_guard.scan_crm_duplicates_now(p_tenant_id uuid, p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');
  RETURN private.scan_crm_duplicates(p_tenant_id, p_limit);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.scan_crm_duplicates_now(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.scan_crm_duplicates_now(uuid, integer) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.scan_crm_duplicates(uuid, uuid, integer) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.scan_crm_duplicates_now(uuid, integer) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- PostgREST applies the statement timeout from the public function it calls
-- so each search can run longer than the role default.
CREATE FUNCTION public.scan_crm_duplicates(p_scan_id uuid, p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT s.tenant_id INTO v_tenant FROM public.crm_duplicate_scan_anchors AS s WHERE s.id = p_scan_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'Unknown scan' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.scan_crm_duplicates(v_tenant, p_scan_id, p_limit);
END;
$$;
REVOKE ALL ON FUNCTION public.scan_crm_duplicates(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.scan_crm_duplicates(uuid, integer) TO service_role;

CREATE FUNCTION public.scan_crm_duplicates_now(p_tenant_id uuid, p_limit integer)
RETURNS jsonb
LANGUAGE sql SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '30s'
AS $$
  SELECT tenant_guard.scan_crm_duplicates_now(p_tenant_id, p_limit);
$$;
REVOKE ALL ON FUNCTION public.scan_crm_duplicates_now(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.scan_crm_duplicates_now(uuid, integer) TO authenticated;

-- Open search suggestions do not prevent an import reversal. A staff
-- decision counts as use on both sides even though the donor IDs stay put.
CREATE OR REPLACE TRIGGER import_person_touch_existing_donor_id
  AFTER INSERT OR UPDATE OF existing_donor_id ON public.donor_merge_candidates
  FOR EACH ROW WHEN (NEW.signals ->> 0 IS DISTINCT FROM 'people_search' OR NEW.status <> 'open')
  EXECUTE FUNCTION private.import_person_touch('donor', 'existing_donor_id', 'latch');
CREATE TRIGGER import_person_delete_existing_donor_id
  AFTER DELETE ON public.donor_merge_candidates
  FOR EACH ROW WHEN (OLD.signals ->> 0 IS DISTINCT FROM 'people_search' OR OLD.status <> 'open')
  EXECUTE FUNCTION private.import_person_touch('donor', 'existing_donor_id', 'latch');
CREATE TRIGGER import_person_decide_existing_donor_id
  AFTER UPDATE OF status ON public.donor_merge_candidates
  FOR EACH ROW WHEN (OLD.signals ->> 0 = 'people_search' AND OLD.status = 'open' AND NEW.status <> 'open')
  EXECUTE FUNCTION private.import_person_touch('donor', 'existing_donor_id', 'self');

CREATE OR REPLACE TRIGGER import_person_touch_incoming_donor_id
  AFTER INSERT OR UPDATE OF incoming_donor_id ON public.donor_merge_candidates
  FOR EACH ROW WHEN (NEW.signals ->> 0 IS DISTINCT FROM 'people_search' OR NEW.status <> 'open')
  EXECUTE FUNCTION private.import_person_touch('donor', 'incoming_donor_id', 'latch');
CREATE TRIGGER import_person_delete_incoming_donor_id
  AFTER DELETE ON public.donor_merge_candidates
  FOR EACH ROW WHEN (OLD.signals ->> 0 IS DISTINCT FROM 'people_search' OR OLD.status <> 'open')
  EXECUTE FUNCTION private.import_person_touch('donor', 'incoming_donor_id', 'latch');
CREATE TRIGGER import_person_decide_incoming_donor_id
  AFTER UPDATE OF status ON public.donor_merge_candidates
  FOR EACH ROW WHEN (OLD.signals ->> 0 = 'people_search' AND OLD.status = 'open' AND NEW.status <> 'open')
  EXECUTE FUNCTION private.import_person_touch('donor', 'incoming_donor_id', 'self');

ALTER TABLE public.donor_merge_candidates
  DROP CONSTRAINT donor_merge_candidates_confidence_check,
  ADD CONSTRAINT donor_merge_candidates_confidence_check CHECK (confidence IN ('high','possible','low')) NOT VALID;
COMMIT;
