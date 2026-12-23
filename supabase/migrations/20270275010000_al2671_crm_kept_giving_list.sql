-- AL-2671 / FR-41. The CRM people list sorts by lifetime given and by last
-- gift from one kept row a person, and its search totals only the page it
-- returns.
--
-- Before this file both sorts read public.crm_donors_list, which grouped every
-- posted line of the organization for each page of 51 people, and
-- public.search_crm_donors totalled every match before the caller's limit.
--
-- No figure changes. The list shows a person's lifetime given as the frozen
-- old total (donors.total_given) plus the designated cents of every posted
-- gift in every currency, without the covered fee, and the last gift as the
-- later of donors.last_gift_date and the newest gift date with designated
-- cents above zero. private.donor_giving keeps the parts of that figure, one
-- row per currency, but its sort indexes order by designated plus covered fee
-- in one currency and know nothing of the old total: a gift of 100.00 with a
-- covered fee of 3.00 sorts there at 103.00 and shows in the list at 100.00.
-- Its indexes therefore cannot give the list's order, and this file keeps the
-- list's own two figures beside it, from it.
--
-- What is added:
--
-- 1. private.crm_donor_giving: one row a person with the list's lifetime given
--    and last gift, each twice: over every gift (what finance and the tenant
--    administrator see) and over the gifts that are not anonymous (what every
--    other staff role sees). Four indexes, one an order. Owner only, forced
--    row security, no policy, no request-role privilege. The row follows its
--    person: the key to public.donors cascades, as
--    private.donor_email_provenance does, and a person with posted gifts still
--    cannot be deleted (posted_gifts and private.donor_giving restrict it).
-- 2. private.crm_donor_giving_pending: the organizations whose rows are not
--    recorded complete yet. This file lists every organization that has people
--    now; a later organization starts without people, so its rows are complete
--    from its first person on and it is never listed. While an organization is
--    listed the reader answers one row with ready = false and the application
--    keeps the old path.
-- 3. private.crm_donor_giving_figures: the figures of the given people from
--    private.donor_giving and the old totals. Only when the newest gift of a
--    currency has no designated cents left (a refund that kept the covered
--    fee) does it read that person's posted lines, through
--    private.crm_donor_last_designated_on, for the newest gift that has some.
--    That read is its own function so that the plan of the ledger view is made
--    only when it runs, and not for every gift that posts.
-- 4. private.refresh_crm_donor_giving: creates the rows that are missing,
--    locks the rows in person order and writes the figures that changed. It
--    plans each call for the tables as they are: a plan kept from an empty
--    table would read the whole table for every person of a first import.
-- 5. Three triggers call it: after a statement updates private.donor_giving
--    (every money command ends there, and creates its row at zero first),
--    after a statement creates people, once for all of them, and after a
--    person's organization or old totals change.
-- 6. private.record_crm_donor_giving: the owner's check. It runs
--    private.check_donor_giving_coverage, adds the rows still missing, compares
--    every row with its figures and removes the organization from the pending
--    list when both agree, or puts it back when they do not. The donor giving
--    backfill (scripts/db/backfill-donor-giving.mjs) calls it in place of the
--    bare check.
-- 7. public.crm_donor_rows: the people of the caller's organization, or those a
--    search term matches, with their linked login and no giving figure. The
--    application limits first and totals the page after, with
--    public.crm_donor_posted_summaries, as its other sorts do. It carries no
--    SET clause so that the planner can fold it into the caller's query and
--    stop at the page; every name in it is schema-qualified.
-- 8. public.crm_donor_giving_keys: one keyset page of kept rows, for staff of
--    the request's organization only, anonymous giving left out for the roles
--    public.posted_gift_effective_lines_for_staff leaves it out for. A definer,
--    because request roles cannot read the kept rows; it reads no person.
-- 9. public.crm_donors_by_giving: the list page in either order. An invoker:
--    people, filters and linked logins are read under the caller's own row
--    security, as public.crm_donors_list read them.
--
-- public.crm_donors_list and public.search_crm_donors stay as they are for the
-- running release and for organizations still pending.
--
-- Locks: the three triggers take SHARE ROW EXCLUSIVE on private.donor_giving and
-- public.donors, and the pending list's key takes it on public.tenants, until
-- this file commits, behind lock_timeout. No row of any existing table is
-- changed, and people are read only to learn which organizations have any.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first CREATE TABLE (42P07), rolling back. This file has
-- committed when this read-only check returns true (false before it):
-- Check begins
--   SELECT pg_catalog.to_regclass('private.crm_donor_giving') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270275010000.
--
-- Down: rollback_20270275010000_al2671_crm_kept_giving_list.sql drops what
-- this file adds. Run it before the Down of any older giving migration: the
-- kept rows follow private.donor_giving.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.crm_donor_giving (
  tenant_id uuid NOT NULL,
  donor_id uuid NOT NULL,
  given_cents bigint NOT NULL DEFAULT 0,
  named_given_cents bigint NOT NULL DEFAULT 0,
  last_gift_at timestamptz,
  named_last_gift_at timestamptz,
  CONSTRAINT crm_donor_giving_pkey PRIMARY KEY (tenant_id, donor_id),
  CONSTRAINT crm_donor_giving_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT,
  CONSTRAINT crm_donor_giving_donor_fkey
    FOREIGN KEY (tenant_id, donor_id) REFERENCES public.donors(tenant_id, id)
    ON UPDATE CASCADE ON DELETE CASCADE
);
CREATE INDEX crm_donor_giving_given_idx
  ON private.crm_donor_giving (tenant_id, given_cents, donor_id);
CREATE INDEX crm_donor_giving_named_given_idx
  ON private.crm_donor_giving (tenant_id, named_given_cents, donor_id);
CREATE INDEX crm_donor_giving_last_gift_idx
  ON private.crm_donor_giving (tenant_id, (COALESCE(last_gift_at, '-infinity'::timestamptz)), donor_id);
CREATE INDEX crm_donor_giving_named_last_gift_idx
  ON private.crm_donor_giving (tenant_id, (COALESCE(named_last_gift_at, '-infinity'::timestamptz)), donor_id);
ALTER TABLE private.crm_donor_giving OWNER TO postgres;
ALTER TABLE private.crm_donor_giving ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.crm_donor_giving FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.crm_donor_giving
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TABLE private.crm_donor_giving_pending (
  tenant_id uuid NOT NULL,
  CONSTRAINT crm_donor_giving_pending_pkey PRIMARY KEY (tenant_id),
  CONSTRAINT crm_donor_giving_pending_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT
);
ALTER TABLE private.crm_donor_giving_pending OWNER TO postgres;
ALTER TABLE private.crm_donor_giving_pending ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.crm_donor_giving_pending FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.crm_donor_giving_pending
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.crm_donor_last_designated_on(
  p_tenant_id uuid,
  p_donor_id uuid,
  p_currency text,
  p_named_only boolean
)
RETURNS date
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT pg_catalog.max(v.gift_date)
    FROM private.posted_gift_current_lines AS v
   WHERE v.tenant_id = p_tenant_id
     AND v.donor_id = p_donor_id
     AND v.currency = p_currency
     AND v.effective_amount_cents > 0
     AND NOT (p_named_only AND v.is_anonymous)
$$;
ALTER FUNCTION private.crm_donor_last_designated_on(uuid, uuid, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_donor_last_designated_on(uuid, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.crm_donor_giving_figures(p_tenant_id uuid, p_donor_ids uuid[])
RETURNS TABLE (
  donor_id uuid,
  given_cents bigint,
  named_given_cents bigint,
  last_gift_at timestamptz,
  named_last_gift_at timestamptz
)
LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT d.id,
         COALESCE(d.total_given, 0) + g.cents,
         COALESCE(d.total_given, 0) + g.named_cents,
         GREATEST(d.last_gift_date, g.last_on::timestamp AT TIME ZONE 'UTC'),
         GREATEST(d.last_gift_date, g.named_last_on::timestamp AT TIME ZONE 'UTC')
    FROM public.donors AS d
   CROSS JOIN LATERAL (
     SELECT COALESCE(pg_catalog.sum(k.designated_cents), 0)::bigint AS cents,
            COALESCE(pg_catalog.sum(k.named_designated_cents), 0)::bigint AS named_cents,
            pg_catalog.max(CASE
              WHEN k.last_designated_cents > 0 THEN k.last_gift_date
              WHEN k.designated_cents > 0
                THEN private.crm_donor_last_designated_on(k.tenant_id, k.donor_id, k.currency, false)
            END) AS last_on,
            pg_catalog.max(CASE
              WHEN k.named_last_designated_cents > 0 THEN k.named_last_gift_date
              WHEN k.named_designated_cents > 0
                THEN private.crm_donor_last_designated_on(k.tenant_id, k.donor_id, k.currency, true)
            END) AS named_last_on
       FROM private.donor_giving AS k
      WHERE k.tenant_id = d.tenant_id
        AND k.donor_id = d.id
   ) AS g
   WHERE d.tenant_id = p_tenant_id
     AND d.id = ANY (p_donor_ids)
$$;
ALTER FUNCTION private.crm_donor_giving_figures(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_donor_giving_figures(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.refresh_crm_donor_giving(p_tenant_id uuid, p_donor_ids uuid[])
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan AS $$
BEGIN
  INSERT INTO private.crm_donor_giving (tenant_id, donor_id)
  SELECT d.tenant_id, d.id
    FROM public.donors AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = ANY (p_donor_ids)
   ORDER BY d.id
  ON CONFLICT (tenant_id, donor_id) DO NOTHING;

  PERFORM 1
     FROM private.crm_donor_giving AS k
    WHERE k.tenant_id = p_tenant_id
      AND k.donor_id = ANY (p_donor_ids)
    ORDER BY k.donor_id
      FOR UPDATE;

  UPDATE private.crm_donor_giving AS k SET
    given_cents = f.given_cents,
    named_given_cents = f.named_given_cents,
    last_gift_at = f.last_gift_at,
    named_last_gift_at = f.named_last_gift_at
    FROM private.crm_donor_giving_figures(p_tenant_id, p_donor_ids) AS f
   WHERE k.tenant_id = p_tenant_id
     AND k.donor_id = f.donor_id
     AND (k.given_cents, k.named_given_cents, k.last_gift_at, k.named_last_gift_at)
         IS DISTINCT FROM (f.given_cents, f.named_given_cents, f.last_gift_at, f.named_last_gift_at);
END $$;
ALTER FUNCTION private.refresh_crm_donor_giving(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.refresh_crm_donor_giving(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.crm_donor_giving_after_donor_giving()
RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_changed record;
BEGIN
  FOR v_changed IN
    SELECT n.tenant_id, pg_catalog.array_agg(DISTINCT n.donor_id) AS donor_ids
      FROM new_rows AS n
     GROUP BY n.tenant_id
     ORDER BY n.tenant_id
  LOOP
    PERFORM private.refresh_crm_donor_giving(v_changed.tenant_id, v_changed.donor_ids);
  END LOOP;

  RETURN NULL;
END $$;
ALTER FUNCTION private.crm_donor_giving_after_donor_giving() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_donor_giving_after_donor_giving()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.crm_donor_giving_after_donors()
RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_changed record;
BEGIN
  FOR v_changed IN
    SELECT n.tenant_id, pg_catalog.array_agg(n.id) AS donor_ids
      FROM new_rows AS n
     GROUP BY n.tenant_id
     ORDER BY n.tenant_id
  LOOP
    PERFORM private.refresh_crm_donor_giving(v_changed.tenant_id, v_changed.donor_ids);
  END LOOP;

  RETURN NULL;
END $$;
ALTER FUNCTION private.crm_donor_giving_after_donors() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_donor_giving_after_donors()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.crm_donor_giving_after_donor_update()
RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.refresh_crm_donor_giving(NEW.tenant_id, ARRAY[NEW.id]);

  RETURN NULL;
END $$;
ALTER FUNCTION private.crm_donor_giving_after_donor_update() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_donor_giving_after_donor_update()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER donor_giving_crm_giving
  AFTER UPDATE ON private.donor_giving
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.crm_donor_giving_after_donor_giving();

CREATE TRIGGER donors_crm_giving
  AFTER INSERT ON public.donors
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.crm_donor_giving_after_donors();

CREATE TRIGGER donors_crm_giving_update
  AFTER UPDATE OF tenant_id, total_given, last_gift_date ON public.donors
  FOR EACH ROW
  WHEN ((OLD.tenant_id, OLD.total_given, OLD.last_gift_date)
        IS DISTINCT FROM (NEW.tenant_id, NEW.total_given, NEW.last_gift_date))
  EXECUTE FUNCTION private.crm_donor_giving_after_donor_update();

INSERT INTO private.crm_donor_giving_pending (tenant_id)
SELECT t.id
  FROM public.tenants AS t
 WHERE EXISTS (SELECT 1 FROM public.donors AS d WHERE d.tenant_id = t.id);

CREATE FUNCTION private.record_crm_donor_giving(p_tenant_id uuid)
RETURNS TABLE (
  complete boolean,
  expected_keys bigint,
  stored_keys bigint,
  missing_keys bigint,
  extra_keys bigint,
  unready_keys bigint,
  mismatched_keys bigint
)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_differing bigint;
BEGIN
  SELECT c.* INTO STRICT complete, expected_keys, stored_keys, missing_keys, extra_keys, unready_keys, mismatched_keys
    FROM private.check_donor_giving_coverage(p_tenant_id) AS c;

  PERFORM private.refresh_crm_donor_giving(p_tenant_id, ARRAY(
    SELECT d.id
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND NOT EXISTS (
         SELECT 1 FROM private.crm_donor_giving AS k
          WHERE k.tenant_id = d.tenant_id AND k.donor_id = d.id)));

  SELECT pg_catalog.count(*) INTO v_differing
    FROM private.crm_donor_giving_figures(p_tenant_id, ARRAY(
           SELECT d.id FROM public.donors AS d WHERE d.tenant_id = p_tenant_id)) AS f
    LEFT JOIN private.crm_donor_giving AS k
      ON k.tenant_id = p_tenant_id AND k.donor_id = f.donor_id
   WHERE k.donor_id IS NULL
      OR (k.given_cents, k.named_given_cents, k.last_gift_at, k.named_last_gift_at)
         IS DISTINCT FROM (f.given_cents, f.named_given_cents, f.last_gift_at, f.named_last_gift_at);

  mismatched_keys := mismatched_keys + v_differing;
  complete := complete AND v_differing = 0;

  IF complete THEN
    DELETE FROM private.crm_donor_giving_pending AS p WHERE p.tenant_id = p_tenant_id;
  ELSE
    INSERT INTO private.crm_donor_giving_pending (tenant_id) VALUES (p_tenant_id)
    ON CONFLICT (tenant_id) DO NOTHING;
  END IF;

  RETURN NEXT;
END $$;
ALTER FUNCTION private.record_crm_donor_giving(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.record_crm_donor_giving(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.crm_donor_rows(p_tenant_id uuid, p_term text DEFAULT NULL)
RETURNS TABLE (
  tenant_id uuid,
  id uuid,
  profile_id uuid,
  ministry_assignment_id uuid,
  name text,
  email text,
  phone text,
  avatar_url text,
  location text,
  type text,
  status text,
  total_given bigint,
  last_gift_date timestamptz,
  tags text[],
  organization text,
  title text,
  notes text,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT d.tenant_id,
         d.id,
         (SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(al.user_id))[1] END
            FROM public.account_links AS al
           WHERE al.tenant_id = d.tenant_id
             AND al.party_id = d.party_id),
         d.ministry_assignment_id,
         d.name,
         d.email,
         d.phone,
         d.avatar_url,
         d.location,
         d.type,
         d.status,
         d.total_given,
         d.last_gift_date,
         d.tags,
         d.organization,
         d.title,
         d.notes,
         d.created_at,
         d.updated_at
    FROM public.donors AS d
   CROSS JOIN (
     SELECT '%'
            || pg_catalog.replace(
                 pg_catalog.replace(
                   pg_catalog.replace(pg_catalog.lower(p_term), '\', '\\'),
                   '%',
                   '\%'
                 ),
                 '_',
                 '\_'
               )
            || '%' AS p
     OFFSET 0
   ) AS pattern
   WHERE d.tenant_id = p_tenant_id
     AND d.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.assignment_is('staff'))
     AND (
       p_term IS NULL
       OR pg_catalog.lower(d.name) LIKE pattern.p ESCAPE '\'
       OR pg_catalog.lower(d.email) LIKE pattern.p ESCAPE '\'
       OR pg_catalog.lower(d.organization) LIKE pattern.p ESCAPE '\'
       OR pg_catalog.lower(d.phone) LIKE pattern.p ESCAPE '\'
     )
$$;
ALTER FUNCTION public.crm_donor_rows(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_donor_rows(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_donor_rows(uuid, text) TO authenticated;

CREATE FUNCTION public.crm_donor_giving_keys(
  p_tenant_id uuid,
  p_sort text,
  p_descending boolean,
  p_limit integer,
  p_after_value text DEFAULT NULL,
  p_after_id uuid DEFAULT NULL
)
RETURNS TABLE (ready boolean, donor_id uuid, given_cents bigint, last_gift_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_audience text := 'named_';
  v_key text;
  v_after text;
BEGIN
  IF p_tenant_id IS NULL
     OR p_tenant_id IS DISTINCT FROM authz.current_tenant_id()
     OR NOT COALESCE(authz.assignment_is('staff'), false) THEN
    RETURN;
  END IF;

  IF p_sort IS NULL OR p_sort NOT IN ('total_given', 'last_gift_date')
     OR p_descending IS NULL
     OR p_limit IS NULL OR p_limit < 1 OR p_limit > 10000 THEN
    RAISE EXCEPTION 'Name a giving sort, a direction and a page of 1 to 10000 people.' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (SELECT 1 FROM private.crm_donor_giving_pending AS p WHERE p.tenant_id = p_tenant_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::bigint, NULL::timestamptz;
    RETURN;
  END IF;

  IF COALESCE(authz.assignment_is('staff', ARRAY['finance']::authz.staff_role[]), false)
     OR COALESCE(authz.assignment_is_tenant_admin(), false) THEN
    v_audience := '';
  END IF;

  IF p_sort = 'total_given' THEN
    v_key := pg_catalog.format('k.%sgiven_cents', v_audience);
    v_after := 'COALESCE($2, ''0'')::bigint';
  ELSE
    v_key := pg_catalog.format('COALESCE(k.%slast_gift_at, ''-infinity''::timestamptz)', v_audience);
    v_after := 'COALESCE($2, ''-infinity'')::timestamptz';
  END IF;

  RETURN QUERY EXECUTE pg_catalog.format(
    'SELECT true, k.donor_id, k.%1$sgiven_cents, k.%1$slast_gift_at
       FROM private.crm_donor_giving AS k
      WHERE k.tenant_id = $1 %2$s
      ORDER BY %3$s %4$s, k.donor_id %4$s
      LIMIT $4',
    v_audience,
    CASE WHEN p_after_id IS NOT NULL THEN
      pg_catalog.format('AND (%s, k.donor_id) %s (%s, $3)', v_key, CASE WHEN p_descending THEN '<' ELSE '>' END, v_after)
    END,
    v_key,
    CASE WHEN p_descending THEN 'DESC' ELSE 'ASC' END)
    USING p_tenant_id, p_after_value, p_after_id, p_limit;
END $$;
ALTER FUNCTION public.crm_donor_giving_keys(uuid, text, boolean, integer, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_donor_giving_keys(uuid, text, boolean, integer, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_donor_giving_keys(uuid, text, boolean, integer, text, uuid) TO authenticated;

CREATE FUNCTION public.crm_donors_by_giving(
  p_tenant_id uuid,
  p_sort text,
  p_descending boolean,
  p_limit integer,
  p_after_value text DEFAULT NULL,
  p_after_id uuid DEFAULT NULL,
  p_term text DEFAULT NULL,
  p_types text[] DEFAULT NULL,
  p_statuses text[] DEFAULT NULL,
  p_tags text[] DEFAULT NULL,
  p_has_portal boolean DEFAULT NULL
)
RETURNS TABLE (
  ready boolean,
  tenant_id uuid,
  id uuid,
  profile_id uuid,
  ministry_assignment_id uuid,
  name text,
  email text,
  phone text,
  avatar_url text,
  location text,
  type text,
  status text,
  total_given bigint,
  last_gift_date timestamptz,
  tags text[],
  organization text,
  title text,
  notes text,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_left integer := p_limit;
  v_batch integer := p_limit;
  v_after_value text := p_after_value;
  v_after_id uuid := p_after_id;
  v_ready boolean;
  v_ids uuid[];
  v_given bigint[];
  v_last timestamptz[];
  v_count integer;
  v_found integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 101 THEN
    RAISE EXCEPTION 'A page holds 1 to 101 people.' USING ERRCODE = '22023';
  END IF;

  LOOP
    SELECT pg_catalog.bool_and(k.ready),
           pg_catalog.array_agg(k.donor_id ORDER BY k.n),
           pg_catalog.array_agg(k.given_cents ORDER BY k.n),
           pg_catalog.array_agg(k.last_gift_at ORDER BY k.n),
           pg_catalog.count(*)
      INTO v_ready, v_ids, v_given, v_last, v_count
      FROM public.crm_donor_giving_keys(p_tenant_id, p_sort, p_descending, v_batch, v_after_value, v_after_id)
           WITH ORDINALITY AS k(ready, donor_id, given_cents, last_gift_at, n);

    IF NOT v_ready THEN
      ready := false;
      tenant_id := p_tenant_id;
      RETURN NEXT;
      RETURN;
    END IF;

    EXIT WHEN v_count = 0;

    RETURN QUERY
    SELECT true, d.tenant_id, d.id, d.profile_id, d.ministry_assignment_id, d.name, d.email, d.phone,
           d.avatar_url, d.location, d.type, d.status, k.given_cents, k.last_gift_at, d.tags,
           d.organization, d.title, d.notes, d.created_at, d.updated_at
      FROM ROWS FROM (pg_catalog.unnest(v_ids), pg_catalog.unnest(v_given), pg_catalog.unnest(v_last))
           WITH ORDINALITY AS k(donor_id, given_cents, last_gift_at, n)
      JOIN public.crm_donor_rows(p_tenant_id, p_term) AS d ON d.id = k.donor_id
     WHERE (p_types IS NULL OR d.type = ANY (p_types))
       AND (p_statuses IS NULL OR d.status = ANY (p_statuses))
       AND (p_tags IS NULL OR d.tags && p_tags)
       AND (p_has_portal IS NULL OR (d.profile_id IS NOT NULL) = p_has_portal)
     ORDER BY k.n
     LIMIT v_left;

    GET DIAGNOSTICS v_found = ROW_COUNT;
    v_left := v_left - v_found;

    EXIT WHEN v_left = 0 OR v_count < v_batch;

    v_after_id := v_ids[v_count];
    v_after_value := CASE p_sort WHEN 'total_given' THEN v_given[v_count]::text ELSE v_last[v_count]::text END;
    v_batch := LEAST(v_batch * 4, 10000);
  END LOOP;
END $$;
ALTER FUNCTION public.crm_donors_by_giving(uuid, text, boolean, integer, text, uuid, text, text[], text[], text[], boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_donors_by_giving(uuid, text, boolean, integer, text, uuid, text, text[], text[], text[], boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_donors_by_giving(uuid, text, boolean, integer, text, uuid, text, text[], text[], text[], boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
