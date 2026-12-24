-- AL-694 and point 5 of AL-696: one function says whether a target may take a
-- new gift, and a worker marked do not publish takes none.
--
-- 1. private.new_gift_target() answers for one organization and one target, a
--    fund or a worker: its Legal Entity, that entity's currency and its
--    standing. open: takes a new gift. closed: exists, but takes none (a closed
--    or hidden fund, a worker marked do not publish, and that worker's fund).
--    reserved: the fee-cover fund, which only Core puts a line on. No row: the
--    organization has no such target. It has no SET search_path, because that
--    clause stops Postgres from inlining it, and the public list asks it once
--    per fund. Every table in it is schema-qualified, and every caller sets an
--    empty search path.
-- 2. Every place that decided this by a condition of its own asks it now:
--    tenant_guard.begin_line_gift, begin_recurring_gift,
--    check_signed_in_repeat_gift and signed_in_gift,
--    private.giving_config_for (and with it the checkout page, the words of a
--    fund, the Give buttons and Web Studio),
--    public.list_public_organization_funds and
--    public.web_studio_organization_giving_fund. Which open funds are on the
--    public list stays the list's own question: kind organization, listed.
-- 3. The mark. Phase 13 PRD, Blocker 2, and AL-694: the server applies the same
--    rule to a submitted target as the public pages do, before any Stripe call.
--    The pages show no worker marked do not publish. A closed target raises
--    what a target that does not exist raises: target_not_found, with the same
--    detail. The security level decides nothing here: a gift to a restricted or
--    high-risk worker is taken and waits in review, as before.
--
-- A gift begun before stays as it was. Both intake commands look for the key
-- first and answer with the gift it began. signed_in_gift lets a login go on
-- with its own one-time gift to a closed target, as it did for a fund, and now
-- also with its own monthly sign-up: that has its own steps, limit and config,
-- and no step looked for its key. p_held_fund of giving_config_for therefore
-- names a fund or a worker now; a parameter cannot be renamed in place.
-- checkout_giving_config, the guest's page, ignores a key as before: a guest who
-- left the page unpaid was not charged and does not get the form back.
-- Payment, webhook, renewal, posting, refund, correction, and a change of a
-- running monthly gift never ask this function.
--
-- signed_in_gift says organization_inactive after it has looked at the target,
-- no longer before. Otherwise a closed target of a suspended organization would
-- answer differently from one that does not exist.
--
-- Not asked, because they decide something else: what a Web Studio page may
-- name (private.check_publish_worker_safety, private.unavailable_site_funds,
-- the two subject functions), and where staff may put or move money that has
-- arrived (allocation review, corrections, imports, parked payments).
--
-- begin_recurring_gift took FOR SHARE on an open fund in the statement that
-- judged it. It now takes the same lock first and judges in the next
-- statement, so a close that was under way is still seen. A fund that is then
-- refused is held too, until the refusal. No other lock changes. No worker or
-- party is locked: a gift that is accepted while staff set the mark was begun
-- before it.
--
-- Locks of this file: none on a table. lock_timeout is 5s.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at CREATE FUNCTION private.new_gift_target (42723). This file has
-- committed when this read-only check is true:
-- SELECT to_regprocedure('private.new_gift_target(uuid,uuid,uuid)') IS NOT NULL;
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20270357362000.
--
-- Down: rollback_20270357362000_al694_new_gift_targets.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.new_gift_target(p_tenant_id uuid, p_fund_id uuid, p_missionary_id uuid)
RETURNS TABLE (legal_entity_id uuid, currency text, standing text)
LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT t.legal_entity_id,
         e.currency,
         CASE
           WHEN t.reserved THEN 'reserved'
           WHEN t.available AND (t.missionary_id IS NULL OR p.do_not_publish IS FALSE) THEN 'open'
           ELSE 'closed'
         END
    FROM (
      SELECT f.tenant_id,
             f.legal_entity_id,
             f.missionary_id,
             f.is_reserved_fee_cover AS reserved,
             f.is_active IS TRUE AND f.public_visibility <> 'hidden' AS available
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.id = p_fund_id
         AND p_missionary_id IS NULL
      UNION ALL
      SELECT m.tenant_id, m.legal_entity_id, m.id, false, true
        FROM public.missionaries AS m
       WHERE m.tenant_id = p_tenant_id
         AND m.id = p_missionary_id
         AND p_fund_id IS NULL
    ) AS t
    JOIN public.legal_entities AS e
      ON e.tenant_id = t.tenant_id
     AND e.id = t.legal_entity_id
    LEFT JOIN public.missionaries AS w
      ON w.tenant_id = t.tenant_id
     AND w.id = t.missionary_id
    LEFT JOIN public.parties AS p
      ON p.tenant_id = w.tenant_id
     AND p.id = w.party_id;
$$;

ALTER FUNCTION private.new_gift_target(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.new_gift_target(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.new_gift_target(uuid, uuid, uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.giving_config_for(p_tenant_id uuid, p_targets jsonb, p_source_site uuid, p_held_fund uuid, p_return_host text)
 RETURNS TABLE(connected_account_id text, way_back_host text, recipient_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH asked AS (
    SELECT e.value
      FROM pg_catalog.jsonb_array_elements(
             CASE
               WHEN pg_catalog.jsonb_typeof(p_targets) = 'array'
                    AND pg_catalog.jsonb_array_length(p_targets) BETWEEN 1 AND 99
               THEN p_targets
               ELSE '[]'::JSONB
             END
           ) AS e(value)
  ),
  resolved AS (
    SELECT t.legal_entity_id AS entity,
           f.missionary_id AS worker,
           CASE WHEN f.missionary_id IS NULL THEN f.name ELSE NULL END AS fund_name
      FROM asked AS a
      JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id::TEXT = pg_catalog.lower(a.value ->> 'fund_id')
     CROSS JOIN LATERAL private.new_gift_target(p_tenant_id, f.id, NULL) AS t
     WHERE NOT (a.value ? 'missionary_id')
       AND (t.standing = 'open' OR (t.standing = 'closed' AND f.id = p_held_fund))
    UNION ALL
    SELECT t.legal_entity_id,
           m.id,
           NULL::TEXT
      FROM asked AS a
      JOIN public.missionaries AS m
        ON m.tenant_id = p_tenant_id
       AND m.id::TEXT = pg_catalog.lower(a.value ->> 'missionary_id')
     CROSS JOIN LATERAL private.new_gift_target(p_tenant_id, NULL, m.id) AS t
     WHERE NOT (a.value ? 'fund_id')
       AND (t.standing = 'open' OR (t.standing = 'closed' AND m.id = p_held_fund))
  ),
  entity AS (
    SELECT pg_catalog.min(r.entity::TEXT)::UUID AS id
      FROM resolved AS r
    HAVING pg_catalog.count(*) > 0
       AND pg_catalog.count(*) = (SELECT pg_catalog.count(*) FROM asked)
       AND pg_catalog.count(DISTINCT r.entity) = 1
  ),
  way_back AS (
    SELECT d.host
      FROM public.sites AS s
      JOIN public.site_domains AS d
        ON d.tenant_id = s.tenant_id
       AND d.site_id = s.id
       AND (d.host = s.primary_domain OR d.host = p_return_host)
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
     WHERE s.tenant_id = p_tenant_id
       AND s.id = p_source_site
       AND s.status = 'active'
     ORDER BY (d.host = p_return_host) IS TRUE DESC
     LIMIT 1
  )
  SELECT b.provider_account_ref,
         (SELECT w.host FROM way_back AS w LIMIT 1),
         (SELECT CASE
                   WHEN r.worker IS NOT NULL
                   THEN private.worker_published_name(p_tenant_id, r.worker)
                   ELSE r.fund_name
                 END
            FROM resolved AS r
           WHERE (SELECT pg_catalog.count(*) FROM asked) = 1
           LIMIT 1)
    FROM entity
    JOIN public.payment_account_bindings AS b
      ON b.tenant_id = p_tenant_id
     AND b.legal_entity_id = entity.id
     AND b.livemode = false
     AND b.status = 'active';
$function$;

CREATE OR REPLACE FUNCTION public.list_public_organization_funds(p_host text)
 RETURNS TABLE(id uuid, name text, public_note text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH host AS (
    SELECT d.tenant_id
      FROM public.site_domains AS d
      JOIN public.tenants AS t
        ON t.id = d.tenant_id
       AND t.status = 'active'
      JOIN public.sites AS s
        ON s.tenant_id = d.tenant_id
       AND s.id = d.site_id
       AND s.status = 'active'
     WHERE d.host = CASE
             WHEN pg_catalog.octet_length(p_host) <= 300
             THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
           END
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
  )
  SELECT f.id, f.name, f.public_note
    FROM host
    JOIN public.funds AS f
      ON f.tenant_id = host.tenant_id
     AND f.fund_kind = 'organization'
     AND f.public_visibility = 'listed'
   CROSS JOIN LATERAL private.new_gift_target(f.tenant_id, f.id, NULL) AS t
   WHERE t.standing = 'open'
   ORDER BY pg_catalog.lower(f.name) ASC, f.id ASC;
$function$;

CREATE OR REPLACE FUNCTION public.web_studio_organization_giving_fund(p_tenant_id uuid)
 RETURNS TABLE(fund_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT (
    SELECT f.id
      FROM (
        SELECT o.id
          FROM public.funds AS o
         CROSS JOIN LATERAL private.new_gift_target(o.tenant_id, o.id, NULL) AS t
         WHERE o.tenant_id = p_tenant_id
           AND o.fund_kind = 'organization'
           AND o.public_visibility = 'listed'
           AND t.standing = 'open'
         ORDER BY pg_catalog.lower(o.name), o.id
         LIMIT 12
      ) AS f
     CROSS JOIN LATERAL private.giving_config_for(
             p_tenant_id,
             pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('fund_id', f.id)),
             NULL::uuid,
             NULL::uuid,
             NULL::text
           ) AS c
     LIMIT 1
  )
  WHERE p_tenant_id = authz.current_tenant_id()
    AND authz.assignment_holds('web_studio.edit');
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.begin_line_gift(p_tenant_id uuid, p_host text, p_entry_surface text, p_client_key text, p_lines jsonb, p_fee_cover bigint, p_payment_method text, p_is_anonymous boolean, p_source_code text, p_contact jsonb, p_actor jsonb, p_site_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_status TEXT;
  v_host TEXT;
  v_state TEXT;
  v_site UUID;
  v_surfaces TEXT[];
  v_site_status TEXT;
  v_key_digest TEXT;
  v_code TEXT;
  v_email TEXT;
  v_first TEXT;
  v_last TEXT;
  v_address JSONB;
  v_actor_user UUID;
  v_actor_email TEXT;
  v_actor_confirmed BOOLEAN;
  v_request JSONB;
  v_request_digest TEXT;
  v_existing RECORD;
  v_line RECORD;
  v_target RECORD;
  v_entity UUID;
  v_sum BIGINT;
  v_binding RECORD;
  v_fee_fund UUID;
  v_currency TEXT;
  v_source UUID;
  v_unlisted TEXT;
  v_id UUID;
  v_number INTEGER;
  v_operation UUID;
  v_operation_status TEXT;
  v_operation_unknown BOOLEAN;
  v_replay RECORD;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The intake command runs only at READ COMMITTED.';
  END IF;

  v_status := private.share_lock_tenant(p_tenant_id);
  v_host := CASE
              WHEN pg_catalog.octet_length(p_host) <= 300
              THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
            END;
  v_actor_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_actor ->> 'email')), '');
  v_actor_confirmed := CASE WHEN pg_catalog.jsonb_typeof(p_actor -> 'email_confirmed') = 'boolean'
                            THEN (p_actor ->> 'email_confirmed')::BOOLEAN END;
  v_actor_user := CASE WHEN (p_actor ->> 'user_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       THEN (p_actor ->> 'user_id')::UUID END;

  IF p_entry_surface = 'website' THEN
    SELECT l.state, l.surfaces
      INTO v_state, v_surfaces
      FROM private.share_lock_site_domain(p_tenant_id, v_host) AS l;
    IF FOUND THEN
      SELECT d.site_id
        INTO v_site
        FROM public.site_domains AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.host = v_host;
    END IF;
    IF (v_state = 'active'
        AND 'website' = ANY (v_surfaces)
        AND v_site IS NOT NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'A guest gives only on an active claimed name of a Site.';
    END IF;
    SELECT s.status
      INTO v_site_status
      FROM public.sites AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.id = v_site
       FOR SHARE;
    IF (v_site_status = 'active') IS NOT TRUE THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'A guest gives only on an active Site.';
    END IF;
    IF p_actor IS NOT NULL THEN
      RAISE EXCEPTION 'actor_not_admitted'
        USING ERRCODE = '22023',
              DETAIL = 'A gift on a Site''s name is a guest''s; a signed-in gift is given on Core by its designation.';
    END IF;
    IF p_site_id IS NOT NULL THEN
      RAISE EXCEPTION 'source_site_not_admitted'
        USING ERRCODE = '22023',
              DETAIL = 'A Site''s checkout takes its Site from its name; only a hand-off to the home domain names one.';
    END IF;
  ELSIF p_entry_surface = 'donor_account' THEN
    IF (v_actor_user IS NOT NULL AND v_actor_confirmed IS NOT NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'actor_required'
        USING ERRCODE = '22023',
              DETAIL = 'A signed-in gift names the verified signed-in giver.';
    END IF;
    IF private.lock_donor_assignment(p_tenant_id, v_actor_user) IS NOT TRUE THEN
      RAISE EXCEPTION 'donor_assignment_required'
        USING ERRCODE = '42501',
              DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
    END IF;
    v_site := NULL;
    IF p_site_id IS NOT NULL THEN
      SELECT s.id
        INTO v_site
        FROM public.sites AS s
       WHERE s.tenant_id = p_tenant_id
         AND s.id = p_site_id
         AND s.status = 'active'
         FOR SHARE;
    END IF;
  ELSE
    RAISE EXCEPTION 'host_not_admitted'
      USING ERRCODE = '42501',
            DETAIL = 'The entry surface is website or donor_account.';
  END IF;

  IF (v_status = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  IF (p_client_key IS NOT NULL
      AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
      AND p_client_key !~ '[[:cntrl:]]') IS NOT TRUE THEN
    RAISE EXCEPTION 'client_key_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A client key is 1 to 200 characters with no control character.';
  END IF;

  v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    CASE WHEN p_entry_surface = 'website'
         THEN 'guest:' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex')
         ELSE p_client_key
    END, 'UTF8')), 'hex');
  v_code := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_source_code)), '');
  v_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_contact ->> 'email')), '');
  v_first := NULLIF(pg_catalog.btrim(p_contact ->> 'first_name'), '');
  v_last := NULLIF(pg_catalog.btrim(p_contact ->> 'last_name'), '');
  v_address := CASE WHEN pg_catalog.jsonb_typeof(p_contact -> 'address') = 'object'
                    THEN p_contact -> 'address' END;
  v_request := pg_catalog.jsonb_build_object(
    'host', v_host,
    'entry_surface', p_entry_surface,
    'lines', p_lines,
    'fee_cover', p_fee_cover,
    'payment_method', p_payment_method,
    'is_anonymous', p_is_anonymous,
    'source_code', v_code,
    'contact', pg_catalog.jsonb_build_object(
      'email', v_email, 'first_name', v_first, 'last_name', v_last, 'address', v_address
    ),
    'actor', pg_catalog.jsonb_build_object(
      'user_id', v_actor_user, 'email', v_actor_email, 'email_confirmed', v_actor_confirmed
    ),
    'source_site', p_site_id
  );
  v_request_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_request::TEXT, 'UTF8')), 'hex');

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('begin_line_gift:' || p_tenant_id::TEXT || ':' || v_key_digest, 0)
  );

  SELECT r.request_digest, r.donation_id
    INTO v_existing
    FROM public.donation_intake_requests AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.key_digest = v_key_digest;

  IF NOT FOUND THEN
    IF (p_payment_method = 'card') IS NOT TRUE THEN
      RAISE EXCEPTION 'payment_method_refused'
        USING ERRCODE = '22023',
              DETAIL = 'A gift is paid by card.';
    END IF;

    IF p_is_anonymous IS NULL THEN
      RAISE EXCEPTION 'anonymity_required'
        USING ERRCODE = '22023',
              DETAIL = 'The giver chooses whether the gift is anonymous.';
    END IF;

    IF (pg_catalog.jsonb_typeof(p_contact) = 'object'
        AND v_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
        AND pg_catalog.char_length(v_email) <= 254
        AND pg_catalog.char_length(COALESCE(v_first, '')) <= 200
        AND pg_catalog.char_length(COALESCE(v_last, '')) <= 200) IS NOT TRUE THEN
      RAISE EXCEPTION 'contact_required'
        USING ERRCODE = '22023',
              DETAIL = 'A gift names an address to write to.';
    END IF;

    IF (pg_catalog.jsonb_typeof(p_lines) = 'array'
        AND pg_catalog.jsonb_array_length(p_lines) BETWEEN 1 AND 99
        AND p_fee_cover IS NOT NULL
        AND p_fee_cover >= 0
        AND p_fee_cover <= 1000000000000) IS NOT TRUE THEN
      RAISE EXCEPTION 'lines_invalid'
        USING ERRCODE = '22023',
              DETAIL = 'A gift has 1 to 99 donor lines and a fee cover of zero or more cents.';
    END IF;

    PERFORM 1
       FROM public.funds AS f
      WHERE f.tenant_id = p_tenant_id
        AND f.id IN (
          SELECT (l.value ->> 'fund_id')::UUID
            FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
           WHERE pg_catalog.jsonb_typeof(l.value) = 'object'
             AND l.value ? 'fund_id'
             AND NOT (l.value ? 'missionary_id')
             AND (l.value ->> 'fund_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        )
      ORDER BY f.id
        FOR KEY SHARE;

    v_sum := 0;
    v_entity := NULL;
    FOR v_line IN
      SELECT l.value, l.ordinality
        FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ordinality)
    LOOP
      IF (pg_catalog.jsonb_typeof(v_line.value) = 'object'
          AND pg_catalog.jsonb_typeof(v_line.value -> 'amount') = 'number'
          AND (v_line.value ->> 'amount') ~ '^[1-9][0-9]{0,11}$'
          AND ((v_line.value ? 'fund_id') <> (v_line.value ? 'missionary_id'))
          AND (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(v_line.value)) = 2
          AND COALESCE(v_line.value ->> 'fund_id', v_line.value ->> 'missionary_id')
                ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'lines_invalid'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names one fund or worker and a whole number of cents above zero.', v_line.ordinality);
      END IF;

      SELECT t.legal_entity_id, t.currency, t.standing
        INTO v_target
        FROM private.new_gift_target(
               p_tenant_id, (v_line.value ->> 'fund_id')::UUID, (v_line.value ->> 'missionary_id')::UUID
             ) AS t;

      IF v_target.standing = 'reserved' THEN
        RAISE EXCEPTION 'reserved_fund_line'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names the reserved fee-cover fund.', v_line.ordinality);
      END IF;
      IF (v_target.standing = 'open') IS NOT TRUE THEN
        RAISE EXCEPTION 'target_not_found'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
      END IF;
      IF v_entity IS NULL THEN
        v_entity := v_target.legal_entity_id;
        v_currency := v_target.currency;
      ELSIF v_entity <> v_target.legal_entity_id THEN
        RAISE EXCEPTION 'lines_span_entities'
          USING ERRCODE = '22023',
                DETAIL = 'A gift''s lines name targets of one legal entity.';
      END IF;
      v_sum := v_sum + (v_line.value ->> 'amount')::BIGINT;
    END LOOP;

    IF p_fee_cover * 100 > v_sum * 5 + 10000 THEN
      RAISE EXCEPTION 'fee_cover_out_of_range'
        USING ERRCODE = '22023',
              DETAIL = 'A fee cover is at most five percent of the donor''s lines plus 100 cents.';
    END IF;

    SELECT b.id, b.provider_account_ref, b.livemode, b.status
      INTO v_binding
      FROM public.payment_account_bindings AS b
     WHERE b.tenant_id = p_tenant_id
       AND b.legal_entity_id = v_entity
       AND b.livemode = false
       AND b.status IN ('pending', 'active', 'restricted')
       FOR SHARE;

    IF NOT FOUND OR (v_binding.status = 'active') IS NOT TRUE THEN
      RAISE EXCEPTION 'binding_unavailable'
        USING ERRCODE = '55000',
              DETAIL = 'The legal entity has no active test-mode payment account binding.';
    END IF;

    IF p_fee_cover > 0 THEN
      SELECT f.id
        INTO v_fee_fund
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.legal_entity_id = v_entity
         AND f.is_reserved_fee_cover;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'fee_fund_missing'
          USING ERRCODE = '55000',
                DETAIL = 'The legal entity has no reserved fee-cover fund.';
      END IF;
    END IF;

    IF v_currency = 'usd' AND (v_sum + p_fee_cover NOT BETWEEN 50 AND 99999999) THEN
      RAISE EXCEPTION 'amount_out_of_range'
        USING ERRCODE = '22023',
              DETAIL = 'A gift in US dollars is between 50 and 99,999,999 cents, fee cover included.';
    END IF;

    IF private.shown_terms_changed(p_tenant_id, p_lines, p_contact -> 'shown_terms') THEN
      RAISE EXCEPTION 'terms_changed'
        USING ERRCODE = '22023',
              DETAIL = private.checkout_terms_for(p_tenant_id, p_lines)::TEXT;
    END IF;

    IF v_code ~ '^[a-z0-9][a-z0-9_-]{0,63}$' THEN
      SELECT c.id
        INTO v_source
        FROM public.giving_source_codes AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.code = v_code
         AND c.is_active;
      IF NOT FOUND THEN
        v_unlisted := v_code;
      END IF;
    END IF;

    v_id := pg_catalog.gen_random_uuid();

    INSERT INTO public.donation_intake_requests (tenant_id, key_digest, request_digest, donation_id)
    VALUES (p_tenant_id, v_key_digest, v_request_digest, v_id)
    ON CONFLICT (tenant_id, key_digest) DO NOTHING;

    IF FOUND THEN
      INSERT INTO public.donations (
        id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode,
        amount, currency, payment_method, is_anonymous, site_id, entry_surface, source_code_id,
        unlisted_source_code
      )
      VALUES (
        v_id, p_tenant_id, v_entity, v_binding.id, v_binding.provider_account_ref, false,
        v_sum + p_fee_cover, v_currency, p_payment_method, p_is_anonymous, v_site, p_entry_surface,
        v_source, v_unlisted
      );

      v_number := 0;
      FOR v_line IN
        SELECT l.value
          FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ordinality)
         ORDER BY l.ordinality
      LOOP
        v_number := v_number + 1;
        INSERT INTO public.donation_intake_lines (
          tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount,
          purpose_snapshot
        )
        VALUES (
          p_tenant_id, v_id, v_entity, v_number,
          (v_line.value ->> 'fund_id')::UUID, (v_line.value ->> 'missionary_id')::UUID,
          false, (v_line.value ->> 'amount')::BIGINT,
          pg_catalog.jsonb_build_object(
            'shown_digest', p_contact -> 'shown_terms' ->> pg_catalog.lower(v_line.value ->> 'fund_id')
          )
        );
      END LOOP;

      IF p_fee_cover > 0 THEN
        INSERT INTO public.donation_intake_lines (
          tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount
        )
        VALUES (p_tenant_id, v_id, v_entity, v_number + 1, v_fee_fund, NULL, true, p_fee_cover);
      END IF;

      INSERT INTO public.donation_intake_contacts (
        tenant_id, donation_id, legal_entity_id, email, first_name, last_name, address,
        actor_user_id, actor_email, actor_email_confirmed
      )
      VALUES (
        p_tenant_id, v_id, v_entity, v_email, v_first, v_last, v_address,
        v_actor_user, v_actor_email, v_actor_confirmed
      );

      v_operation := tenant_guard.money_enqueue_payment_request(v_id);

      INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
      VALUES (
        p_tenant_id,
        v_actor_user,
        'gift_intake_begun',
        'donation',
        v_id::TEXT,
        pg_catalog.jsonb_build_object(
          'entry_surface', p_entry_surface,
          'site_id', v_site,
          'lines', pg_catalog.jsonb_array_length(p_lines),
          'fee_cover', p_fee_cover,
          'request_digest', v_request_digest,
          'operation_id', v_operation
        )
      );

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'created',
        'donation_id', v_id,
        'operation_id', v_operation,
        'tenant_id', tenant_guard.current_tenant_id(),
        'amount', v_sum + p_fee_cover,
        'currency', v_currency,
        'provider_account', v_binding.provider_account_ref,
        'payment_intent', NULL,
        'gift_state', 'open'
      );
    END IF;

    SELECT r.request_digest, r.donation_id
      INTO v_existing
      FROM public.donation_intake_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.key_digest = v_key_digest;
  END IF;

  IF (v_existing.request_digest = v_request_digest) IS NOT TRUE THEN
    RAISE EXCEPTION 'idempotency_key_reused'
      USING ERRCODE = '23505',
            DETAIL = 'This key began another gift; a new gift needs a new key.';
  END IF;

  SELECT d.id, d.amount, d.currency, d.provider_account_ref, d.stripe_payment_intent_id, d.status
    INTO v_replay
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = v_existing.donation_id;

  SELECT o.id, o.status, o.outcome_unknown
    INTO v_operation, v_operation_status, v_operation_unknown
    FROM public.donation_saga_outbox AS o
   WHERE o.tenant_id = p_tenant_id
     AND o.donation_id = v_existing.donation_id
     AND o.request_kind = 'create_payment';

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'replayed',
    'donation_id', v_replay.id,
    'operation_id', v_operation,
    'tenant_id', tenant_guard.current_tenant_id(),
    'amount', v_replay.amount,
    'currency', v_replay.currency,
    'provider_account', v_replay.provider_account_ref,
    'payment_intent', v_replay.stripe_payment_intent_id,
    'gift_state', CASE
                    WHEN v_replay.status = 'completed'
                      OR EXISTS (
                           SELECT 1
                             FROM public.payment_observations AS p
                            WHERE p.tenant_id = p_tenant_id
                              AND p.donation_id = v_replay.id
                              AND p.effect_kind = 'succeeded'
                         )
                      OR EXISTS (
                           SELECT 1
                             FROM public.payment_event_cases AS c
                            WHERE c.tenant_id = p_tenant_id
                              AND c.donation_id = v_replay.id
                              AND c.kind IN ('paid_after_abandon', 'paid_while_parked')
                         )
                    THEN 'paid'
                    WHEN EXISTS (
                           SELECT 1
                             FROM public.payment_observations AS p
                            WHERE p.tenant_id = p_tenant_id
                              AND p.donation_id = v_replay.id
                              AND p.effect_kind = 'canceled'
                         )
                      OR EXISTS (
                           SELECT 1
                             FROM public.donation_saga_outbox AS c
                            WHERE c.tenant_id = p_tenant_id
                              AND c.donation_id = v_replay.id
                              AND c.request_kind = 'cancel_payment'
                              AND c.status = 'linked'
                         )
                      OR (v_replay.stripe_payment_intent_id IS NULL
                          AND v_operation_status IN ('refused', 'abandoned'))
                      OR (v_replay.stripe_payment_intent_id IS NULL
                          AND v_operation_status = 'dead_letter'
                          AND v_operation_unknown IS FALSE)
                    THEN 'closed'
                    WHEN v_replay.status = 'abandoned'
                      OR v_operation_status IN ('refused', 'dead_letter', 'abandoned')
                    THEN 'unconfirmed'
                    ELSE 'open'
                  END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.begin_recurring_gift(p_tenant_id uuid, p_host text, p_surface text, p_key text, p_lines jsonb, p_fee bigint, p_pm text, p_anon boolean, p_source text, p_contact jsonb, p_actor jsonb, p_site_id uuid, p_cadence text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_host text;
  v_site uuid;
  v_user uuid;
  v_email text;
  v_key text;
  v_digest text;
  v_existing record;
  v_line jsonb;
  v_entity uuid;
  v_target_entity uuid;
  v_binding record;
  v_fee_fund uuid;
  v_code text;
  v_source uuid;
  v_group uuid;
  v_cohort uuid;
  v_leg uuid;
  v_epoch uuid;
  v_op uuid;
  v_total bigint;
  v_anchor date;
  v_params jsonb;
  v_customer text;
  v_items jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_host := lower(regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''));
  v_user := (p_actor->>'user_id')::uuid;
  v_email := lower(btrim(p_contact->>'email'));
  v_code := lower(btrim(p_source));
  v_group := gen_random_uuid();
  v_cohort := gen_random_uuid();
  v_leg := gen_random_uuid();
  v_epoch := gen_random_uuid();
  v_op := gen_random_uuid();
  v_total := p_fee;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE='25001';
  END IF;
  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'organization_inactive' USING ERRCODE='55000';
  END IF;
  IF p_surface = 'website' AND p_actor IS NULL AND p_site_id IS NULL THEN
    PERFORM 1 FROM private.share_lock_site_domain(p_tenant_id,v_host) d
     WHERE d.state='active' AND 'website'=ANY(d.surfaces);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
    END IF;
    SELECT s.id INTO v_site FROM public.site_domains d
      JOIN public.sites s ON s.tenant_id=d.tenant_id AND s.id=d.site_id
     WHERE d.tenant_id=p_tenant_id AND d.host=v_host AND s.status='active' FOR SHARE OF s;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
    END IF;
  ELSIF p_surface='donor_account' AND v_user IS NOT NULL THEN
    IF private.lock_donor_assignment(p_tenant_id,v_user) IS NOT TRUE
       OR NOT EXISTS (
         SELECT FROM public.account_links al
          WHERE al.tenant_id=p_tenant_id AND al.user_id=v_user AND al.party_id IS NOT NULL
       )
       OR private.own_giving_record(p_tenant_id,v_user,p_actor) IS NOT TRUE
       OR v_email IS DISTINCT FROM lower(btrim(p_actor->>'email')) THEN
      RAISE EXCEPTION 'donor_assignment_required' USING ERRCODE='42501';
    END IF;
    IF p_site_id IS NOT NULL THEN
      SELECT s.id INTO v_site FROM public.sites s WHERE s.tenant_id=p_tenant_id
       AND s.id=p_site_id AND s.status='active' FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'source_site_not_admitted' USING ERRCODE='22023';
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
  END IF;

  IF (length(p_key) BETWEEN 1 AND 200 AND p_key !~ '[[:cntrl:]]'
      AND (v_user IS NOT NULL OR p_key NOT LIKE 'login:%')) IS NOT TRUE THEN
    RAISE EXCEPTION 'client_key_invalid' USING ERRCODE='22023';
  END IF;
  v_key := encode(sha256(convert_to(coalesce('login:'||v_user::text||':','')||p_key,'UTF8')),'hex');
  v_digest := encode(sha256(convert_to(jsonb_build_array(v_host,p_surface,v_site,p_lines,p_fee,
    p_pm,p_anon,v_code,p_contact - 'shown_terms',p_actor,p_cadence)::text,'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended('monthly:'||p_tenant_id::text||':'||v_key,0));

  SELECT g.id,g.req_digest,g.commitment_status,g.provider_account_id,g.currency,c.id AS cohort_id,
         c.ctrl_state,l.sub_id,e.giving_tz,e.anchor_date,o.expected_cents,op.id AS op_id,
         -- Collection can precede allocation. Only the invoice returned by
         -- this checkout's create operation can confirm its first payment.
         EXISTS (
           SELECT FROM public.recurring_invoices i
           JOIN public.recurring_invoice_effects fx
             ON fx.tenant_id=i.tenant_id AND fx.inv_row_id=i.id
            AND (fx.provider_account_id,fx.livemode,fx.invoice_id)=(i.provider_account_id,i.livemode,i.invoice_id)
            AND fx.effect_kind='paid' AND fx.amount_cents=i.paid_cents
           WHERE i.tenant_id=g.tenant_id AND i.group_id=g.id AND i.leg_id=l.id
             AND i.provider_account_id=g.provider_account_id AND i.livemode=g.livemode
             AND op.request_kind='create_subscription' AND i.invoice_id=op.res_payload->>'latest_invoice_id'
             AND i.due_cents>0 AND i.paid_cents>0 AND i.pi_id IS NOT NULL
         ) AS first_invoice_paid,
         (op.request_kind='create_subscription' AND op.status='refused' AND NOT op.unknown_out
          AND g.commitment_status='not_started' AND o.status='not_started' AND l.sub_id IS NULL) AS creation_refused,
         op.res_payload->>'latest_invoice_id' AS invoice
    INTO v_existing
    FROM public.recurring_groups g
    JOIN public.recurring_cohorts c ON c.tenant_id=g.tenant_id AND c.group_id=g.id
    JOIN public.recurring_schedule_epochs e ON e.tenant_id=g.tenant_id AND e.cohort_id=c.id AND e.epoch_num=1
    JOIN public.recurring_execution_legs l ON l.tenant_id=g.tenant_id AND l.cohort_id=c.id AND l.leg_index=1 AND l.binding_epoch=1
    JOIN public.recurring_occurrences o ON o.tenant_id=g.tenant_id AND o.leg_id=l.id AND o.occ_num=1
    JOIN public.recurring_provider_ops op ON op.tenant_id=g.tenant_id AND op.cohort_id=c.id AND op.cohort_seq=1
   WHERE g.tenant_id=p_tenant_id AND g.key_digest=v_key;
  IF FOUND THEN
    IF v_existing.req_digest <> v_digest THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE='23505';
    END IF;
    IF v_existing.ctrl_state <> 'managed'
       AND NOT (v_existing.ctrl_state='control_lost' AND v_existing.creation_refused) THEN
      RAISE EXCEPTION 'binding_unavailable' USING ERRCODE='55000';
    END IF;
    RETURN jsonb_build_object('outcome','replayed','group_id',v_existing.id,'cohort_id',v_existing.cohort_id,
      'op_id',v_existing.op_id,'amount_cents',v_existing.expected_cents,'currency',v_existing.currency,
      'giving_tz',v_existing.giving_tz,'anchor_date',v_existing.anchor_date,'provider_account_id',v_existing.provider_account_id,
      'sub_id',v_existing.sub_id,'latest_invoice_id',v_existing.invoice,'status',v_existing.commitment_status,
      'first_invoice_paid',v_existing.first_invoice_paid);
  END IF;

  IF (p_pm='card' AND p_cadence='monthly' AND p_anon IS NOT NULL
      AND jsonb_typeof(p_lines)='array' AND jsonb_array_length(p_lines) BETWEEN 1 AND 20
      AND jsonb_array_length(p_lines)+(p_fee>0)::int<=20 AND p_fee BETWEEN 0 AND 99999999) IS NOT TRUE THEN
    RAISE EXCEPTION 'lines_invalid' USING ERRCODE='22023';
  END IF;
  IF (v_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
      AND length(v_email)<=254 AND length(coalesce(p_contact->>'first_name',''))<=200
      AND length(coalesce(p_contact->>'last_name',''))<=200) IS NOT TRUE THEN
    RAISE EXCEPTION 'contact_required' USING ERRCODE='22023';
  END IF;
  -- Match the close command's shortcut lock order without reordering stored lines.
  FOR v_line IN
    SELECT value FROM pg_catalog.jsonb_array_elements(p_lines)
    ORDER BY (value->>'fund_id')::uuid
  LOOP
    IF (jsonb_typeof(v_line->'amount')='number' AND v_line->>'amount' ~ '^[1-9][0-9]{0,7}$'
        AND (v_line ? 'fund_id') <> (v_line ? 'missionary_id')) IS NOT TRUE THEN
      RAISE EXCEPTION 'lines_invalid' USING ERRCODE='22023';
    END IF;
    -- The lock comes first, so that a close that was under way is seen.
    PERFORM f.id FROM public.funds f
     WHERE f.tenant_id=p_tenant_id AND f.id=(v_line->>'fund_id')::uuid FOR SHARE;
    SELECT t.legal_entity_id INTO v_target_entity
      FROM private.new_gift_target(p_tenant_id,(v_line->>'fund_id')::uuid,(v_line->>'missionary_id')::uuid) t
     WHERE t.standing='open';
    IF v_target_entity IS NULL THEN
      RAISE EXCEPTION 'target_not_found' USING ERRCODE='22023';
    END IF;
    IF v_entity <> v_target_entity THEN
      RAISE EXCEPTION 'lines_span_entities' USING ERRCODE='22023';
    END IF;
    v_entity := v_target_entity;
    v_total := v_total+(v_line->>'amount')::bigint;
  END LOOP;
  IF v_total NOT BETWEEN 50 AND 99999999 OR p_fee*100>(v_total-p_fee)*5+10000 THEN
    RAISE EXCEPTION 'amount_out_of_range' USING ERRCODE='22023';
  END IF;
  SELECT b.id,b.provider_account_ref AS account INTO v_binding FROM public.payment_account_bindings b
    JOIN public.legal_entities e ON e.tenant_id=b.tenant_id AND e.id=b.legal_entity_id
   WHERE b.tenant_id=p_tenant_id AND b.legal_entity_id=v_entity AND NOT b.livemode
     AND b.status='active' AND e.currency='usd' FOR SHARE OF b;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'binding_unavailable' USING ERRCODE='55000';
  END IF;
  IF private.shown_terms_changed(p_tenant_id,p_lines,p_contact->'shown_terms') THEN
    RAISE EXCEPTION 'terms_changed' USING ERRCODE='22023',
      DETAIL=private.checkout_terms_for(p_tenant_id,p_lines)::text;
  END IF;
  IF p_fee>0 THEN
    SELECT f.id INTO STRICT v_fee_fund FROM public.funds f WHERE f.tenant_id=p_tenant_id
      AND f.legal_entity_id=v_entity AND f.is_reserved_fee_cover;
    p_lines := p_lines || jsonb_build_object('fund_id',v_fee_fund,'amount',p_fee);
  END IF;
  IF v_code ~ '^[a-z0-9][a-z0-9_-]{0,63}$' THEN
    SELECT id INTO v_source FROM public.giving_source_codes WHERE tenant_id=p_tenant_id AND code=v_code AND is_active;
  ELSE
    v_code := NULL;
  END IF;

  v_anchor := (clock_timestamp() AT TIME ZONE 'UTC')::date;
  IF p_contact->>'anchor_date' IS DISTINCT FROM to_char(v_anchor,'YYYY-MM-DD') THEN
    RAISE EXCEPTION 'schedule_changed' USING ERRCODE='22023', DETAIL=to_char(v_anchor,'YYYY-MM-DD');
  END IF;

  INSERT INTO public.recurring_groups
    (tenant_id,id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,
     cover_fees,pm_class,is_anonymous,site_id,surface,source_code_id,unlisted_code,
     key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
  VALUES (p_tenant_id,v_group,v_entity,v_binding.id,v_binding.account,false,'usd','monthly',
          p_fee>0,'card',p_anon,v_site,p_surface,v_source,CASE WHEN v_source IS NULL THEN v_code END,
          v_key,v_digest,false,'pending',1);
  INSERT INTO public.recurring_intake_contacts
    (tenant_id,group_id,email,first_name,last_name,address,actor_user_id,actor_email,email_confirmed)
  VALUES (p_tenant_id,v_group,v_email,nullif(btrim(p_contact->>'first_name'),''),
          nullif(btrim(p_contact->>'last_name'),''),nullif(p_contact->'address','null'::jsonb),
          v_user,p_actor->>'email',coalesce((p_actor->>'email_confirmed')::boolean,false));

  WITH "added" AS (
    INSERT INTO public.recurring_lines
      (tenant_id,group_id,legal_entity_id,line_num,fund_id,missionary_id,is_fee_cover,status)
    SELECT p_tenant_id,v_group,v_entity,n,(l->>'fund_id')::uuid,(l->>'missionary_id')::uuid,
           p_fee>0 AND n=jsonb_array_length(p_lines),'active'
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS lines(l,n)
    RETURNING *
  ), "terms" AS (
    INSERT INTO public.recurring_line_terms
      (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,
       amount_cents,effective_date,by_kind,by_user_id,purpose_snapshot)
    SELECT tenant_id,group_id,id,1,1,fund_id,missionary_id,is_fee_cover,
           (p_lines->(line_num-1)->>'amount')::bigint,v_anchor,'intake',v_user,
           pg_catalog.jsonb_build_object('shown_digest',p_contact->'shown_terms'->>fund_id::text) FROM "added"
    RETURNING line_id,amount_cents
  )
  SELECT jsonb_agg(jsonb_build_object('line_id',t.line_id,'amount_cents',t.amount_cents) ORDER BY a.line_num)
    INTO v_items FROM "terms" t JOIN "added" a ON a.id=t.line_id;

  IF v_user IS NOT NULL THEN
    SELECT pc.customer_id INTO v_customer FROM public.account_links al
      JOIN public.donors d ON d.tenant_id=al.tenant_id AND d.party_id=al.party_id
      JOIN public.donor_provider_customers pc ON pc.tenant_id=d.tenant_id AND pc.donor_id=d.id
     WHERE al.tenant_id=p_tenant_id AND al.user_id=v_user AND pc.binding_id=v_binding.id
       AND pc.provider_account_id=v_binding.account AND NOT pc.livemode;
  END IF;
  INSERT INTO public.recurring_cohorts
    (tenant_id,id,group_id,binding_id,provider_account_id,livemode,customer_id,ctrl_state,cohort_rev)
  VALUES (p_tenant_id,v_cohort,v_group,v_binding.id,v_binding.account,false,v_customer,'managed',1);
  INSERT INTO public.recurring_schedule_epochs
    (tenant_id,id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
  VALUES (p_tenant_id,v_epoch,v_cohort,1,'monthly','UTC',v_anchor,extract(day FROM v_anchor),v_anchor);
  INSERT INTO public.recurring_execution_legs
    (tenant_id,id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,is_current)
  VALUES (p_tenant_id,v_leg,v_cohort,1,1,v_binding.account,false,true);
  INSERT INTO public.recurring_occurrences
    (tenant_id,cohort_id,leg_id,epoch_id,term_rev,occ_num,scheduled_date,expected_cents,status)
  VALUES (p_tenant_id,v_cohort,v_leg,v_epoch,1,1,v_anchor,v_total,'scheduled');

  v_params := jsonb_build_object('group_id',v_group,'currency','usd',
    'customer_id',v_customer,'items',v_items,'anchor_date',v_anchor);
  INSERT INTO public.recurring_provider_ops
    (tenant_id,id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,
     idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
  VALUES (p_tenant_id,v_op,v_group,v_cohort,1,v_binding.id,v_binding.account,false,'create_subscription',
          'rec:'||v_group::text||':create_subscription',v_params,
          encode(sha256(convert_to(v_params::text,'UTF8')),'hex'),'queued',0,5,now(),false);
  RETURN jsonb_build_object('outcome','created','group_id',v_group,'cohort_id',v_cohort,
    'op_id',v_op,'amount_cents',v_total,'currency','usd','giving_tz','UTC','anchor_date',v_anchor,
    'provider_account_id',v_binding.account,'sub_id',NULL,'latest_invoice_id',NULL,'status','pending','first_invoice_paid',false);
END;

$function$;

CREATE OR REPLACE FUNCTION tenant_guard.check_signed_in_repeat_gift(p_tenant_id uuid, p_entry_surface text, p_client_key text, p_lines jsonb, p_fee_cover bigint, p_user_id uuid, p_provider jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_now TIMESTAMPTZ;
  v_window TIMESTAMPTZ;
  v_key_digest TEXT;
  v_terms TEXT;
  v_want JSONB;
  v_party UUID;
  v_donor UUID;
  v_donors INTEGER;
  v_gift RECORD;
  v_line RECORD;
  v_target RECORD;
  v_entity UUID;
  v_sum BIGINT;
  v_currency TEXT;
  v_seen INTEGER;
  v_paid_at TIMESTAMPTZ;
  v_processing_at TIMESTAMPTZ;
  v_request_status TEXT;
  v_reading JSONB;
  v_reads JSONB;
  v_uncertain TEXT;
  v_match_state TEXT;
  v_match_at TIMESTAMPTZ;
  v_match_id UUID;
  v_match_amount BIGINT;
  v_match_currency TEXT;
  v_expires TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The repeat check runs only at READ COMMITTED.';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  IF (p_user_id IS NOT NULL
      AND p_entry_surface = 'donor_account'
      AND p_client_key IS NOT NULL
      AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
      AND p_client_key !~ '[[:cntrl:]]'
      AND pg_catalog.jsonb_typeof(p_lines) = 'array'
      AND pg_catalog.jsonb_array_length(p_lines) BETWEEN 1 AND 99
      AND p_fee_cover IS NOT NULL
      AND p_fee_cover >= 0
      AND p_fee_cover <= 1000000000000
      AND (p_provider IS NULL OR pg_catalog.jsonb_typeof(p_provider) = 'object')) IS NOT TRUE THEN
    RAISE EXCEPTION 'repeat_check_input_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A repeat check names a signed-in login, a client key, 1 to 99 lines and a fee cover of 0 to 1,000,000,000,000 cents.';
  END IF;

  IF EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
        WHERE (pg_catalog.jsonb_typeof(l.value) = 'object'
               AND pg_catalog.jsonb_typeof(l.value -> 'amount') = 'number'
               AND (l.value ->> 'amount') ~ '^[1-9][0-9]{0,11}$'
               AND ((l.value ? 'fund_id') <> (l.value ? 'missionary_id'))
               AND COALESCE(l.value ->> 'fund_id', l.value ->> 'missionary_id')
                     ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE
     ) THEN
    RAISE EXCEPTION 'lines_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'Each line names one fund or worker and a whole number of cents above zero.';
  END IF;

  IF private.lock_donor_assignment(p_tenant_id, p_user_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_window := v_now - INTERVAL '15 minutes';
  v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex');
  v_terms := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'entry_surface', p_entry_surface, 'lines', p_lines, 'fee_cover', p_fee_cover
    )::TEXT, 'UTF8')), 'hex');
  v_want := (
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(x.fund, x.worker, x.amount)
                                ORDER BY x.fund NULLS FIRST, x.worker NULLS FIRST, x.amount)
      FROM (
        SELECT pg_catalog.lower(l.value ->> 'fund_id') AS fund,
               pg_catalog.lower(l.value ->> 'missionary_id') AS worker,
               (l.value ->> 'amount')::BIGINT AS amount
          FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
      ) AS x
  );

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('begin_line_gift:' || p_tenant_id::TEXT || ':' || v_key_digest, 0)
  );

  IF EXISTS (
       SELECT 1
         FROM public.donation_intake_requests AS r
        WHERE r.tenant_id = p_tenant_id
          AND r.key_digest = v_key_digest
     ) THEN
    RETURN pg_catalog.jsonb_build_object('state', 'existing');
  END IF;

  v_sum := 0;
  FOR v_line IN
    SELECT l.value, l.ordinality
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ordinality)
  LOOP
    SELECT t.legal_entity_id, t.currency, t.standing
      INTO v_target
      FROM private.new_gift_target(
             p_tenant_id, (v_line.value ->> 'fund_id')::UUID, (v_line.value ->> 'missionary_id')::UUID
           ) AS t;
    IF v_target.standing = 'reserved' THEN
      RAISE EXCEPTION 'reserved_fund_line'
        USING ERRCODE = '22023',
              DETAIL = pg_catalog.format('Line %s names the reserved fee-cover fund.', v_line.ordinality);
    END IF;
    IF (v_target.standing = 'open') IS NOT TRUE THEN
      RAISE EXCEPTION 'target_not_found'
        USING ERRCODE = '22023',
              DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
    END IF;
    IF v_entity IS NULL THEN
      v_entity := v_target.legal_entity_id;
      v_currency := v_target.currency;
    ELSIF v_entity <> v_target.legal_entity_id THEN
      RAISE EXCEPTION 'lines_span_entities'
        USING ERRCODE = '22023',
              DETAIL = 'A gift''s lines name targets of one legal entity.';
    END IF;
    v_sum := v_sum + (v_line.value ->> 'amount')::BIGINT;
  END LOOP;

  IF p_fee_cover * 100 > v_sum * 5 + 10000 THEN
    RAISE EXCEPTION 'fee_cover_out_of_range'
      USING ERRCODE = '22023',
            DETAIL = 'A fee cover is at most five percent of the donor''s lines plus 100 cents.';
  END IF;

  IF v_currency = 'usd' AND (v_sum + p_fee_cover NOT BETWEEN 50 AND 99999999) THEN
    RAISE EXCEPTION 'amount_out_of_range'
      USING ERRCODE = '22023',
            DETAIL = 'A gift in US dollars is between 50 and 99,999,999 cents, fee cover included.';
  END IF;

  SELECT k.party_id
    INTO v_party
    FROM public.account_links AS k
   WHERE k.tenant_id = p_tenant_id
     AND k.user_id = p_user_id;

  IF v_party IS NOT NULL THEN
    SELECT pg_catalog.count(*)::INTEGER, (pg_catalog.array_agg(d.id))[1]
      INTO v_donors, v_donor
      FROM (
        SELECT o.id
          FROM public.donors AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.party_id = v_party
         LIMIT 2
      ) AS d;
    IF v_donors > 1 THEN
      v_uncertain := 'multiple_donors';
      v_donor := NULL;
    ELSIF v_donors = 0 THEN
      v_donor := NULL;
    END IF;
  END IF;

  v_seen := 0;
  v_reads := '[]'::JSONB;

  IF v_uncertain IS NULL THEN
    FOR v_gift IN
      SELECT d.id, d.status, d.amount, d.currency, d.created_at, d.livemode,
             d.stripe_payment_intent_id, d.provider_account_ref
        FROM public.donations AS d
        JOIN public.donation_intake_contacts AS c
          ON c.tenant_id = d.tenant_id
         AND c.donation_id = d.id
       WHERE d.tenant_id = p_tenant_id
         AND d.intake_format = 'line_based'
         AND d.created_at >= v_now - INTERVAL '24 hours'
         AND private.is_own_line_gift(v_donor, p_user_id, d.donor_id, c.actor_user_id)
         AND NOT EXISTS (
               SELECT 1
                 FROM public.payment_observations AS x
                WHERE x.tenant_id = d.tenant_id
                  AND x.donation_id = d.id
                  AND x.effect_kind = 'canceled'
             )
         AND (
               SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
                        pg_catalog.lower(i.fund_id::TEXT), pg_catalog.lower(i.missionary_id::TEXT), i.amount)
                      ORDER BY pg_catalog.lower(i.fund_id::TEXT) NULLS FIRST,
                               pg_catalog.lower(i.missionary_id::TEXT) NULLS FIRST, i.amount)
                 FROM public.donation_intake_lines AS i
                WHERE i.tenant_id = d.tenant_id
                  AND i.donation_id = d.id
                  AND NOT i.is_fee_cover
             ) = v_want
       ORDER BY d.created_at DESC, d.id
       LIMIT 21
    LOOP
      v_seen := v_seen + 1;
      IF v_seen > 20 THEN
        v_uncertain := COALESCE(v_uncertain, 'scan_past_cap');
        EXIT;
      END IF;

      SELECT LEAST(
               (SELECT pg_catalog.min(p.provider_created_at)
                  FROM public.payment_observations AS p
                 WHERE p.tenant_id = p_tenant_id
                   AND p.donation_id = v_gift.id
                   AND p.effect_kind = 'succeeded'),
               (SELECT pg_catalog.min(COALESCE(v.event_created_at, e.created_at))
                  FROM public.payment_event_cases AS e
                  LEFT JOIN public.stripe_connect_events AS v
                    ON v.tenant_id = e.tenant_id
                   AND v.id = e.event_id
                 WHERE e.tenant_id = p_tenant_id
                   AND e.donation_id = v_gift.id
                   AND e.kind IN ('paid_after_abandon', 'paid_while_parked'))
             )
        INTO v_paid_at;

      IF v_gift.status = 'completed' OR v_paid_at IS NOT NULL THEN
        v_paid_at := COALESCE(v_paid_at, v_gift.created_at);
        IF v_paid_at >= v_window AND (v_match_state IS DISTINCT FROM 'paid' OR v_paid_at > v_match_at) THEN
          v_match_state := 'paid';
          v_match_at := v_paid_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        END IF;
        CONTINUE;
      END IF;

      IF v_gift.status = 'processing' THEN
        SELECT pg_catalog.max(p.provider_created_at)
          INTO v_processing_at
          FROM public.payment_observations AS p
         WHERE p.tenant_id = p_tenant_id
           AND p.donation_id = v_gift.id
           AND p.effect_kind = 'processing';
        v_processing_at := COALESCE(v_processing_at, v_gift.created_at);
        IF v_processing_at >= v_window AND v_match_state IS NULL THEN
          v_match_state := 'processing';
          v_match_at := v_processing_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        END IF;
        CONTINUE;
      END IF;

      IF v_gift.stripe_payment_intent_id IS NULL THEN
        SELECT o.status
          INTO v_request_status
          FROM public.donation_saga_outbox AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.donation_id = v_gift.id
           AND o.request_kind = 'create_payment';
        IF v_request_status IN ('sending', 'retry_wait', 'parked', 'dead_letter')
           AND v_gift.created_at >= v_window THEN
          v_uncertain := COALESCE(v_uncertain, 'send_unknown');
        END IF;
        CONTINUE;
      END IF;

      IF v_gift.status NOT IN ('pending', 'failed', 'abandoned') THEN
        CONTINUE;
      END IF;

      v_reading := CASE WHEN p_provider IS NOT NULL THEN p_provider -> v_gift.stripe_payment_intent_id END;
      IF v_reading IS NULL THEN
        v_reads := v_reads || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'payment_intent', v_gift.stripe_payment_intent_id,
          'account', v_gift.provider_account_ref
        ));
        CONTINUE;
      END IF;

      IF pg_catalog.jsonb_typeof(v_reading) <> 'object'
         OR (v_reading ->> 'fault') = 'true'
         OR (v_reading ->> 'id') IS DISTINCT FROM v_gift.stripe_payment_intent_id
         OR (v_reading -> 'livemode') IS DISTINCT FROM 'false'::JSONB
         OR (v_reading ->> 'amount') IS DISTINCT FROM v_gift.amount::TEXT
         OR (v_reading ->> 'currency') IS DISTINCT FROM v_gift.currency THEN
        v_uncertain := COALESCE(v_uncertain, 'provider_unclear');
        CONTINUE;
      END IF;

      IF (v_reading ->> 'status') IN ('succeeded', 'processing') THEN
        IF v_gift.created_at < v_window THEN
          v_uncertain := COALESCE(v_uncertain, 'time_unknown');
        ELSIF (v_reading ->> 'status') = 'succeeded'
              AND (v_match_state IS DISTINCT FROM 'paid' OR v_gift.created_at > v_match_at) THEN
          v_match_state := 'paid';
          v_match_at := v_gift.created_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        ELSIF (v_reading ->> 'status') = 'processing' AND v_match_state IS NULL THEN
          v_match_state := 'processing';
          v_match_at := v_gift.created_at;
          v_match_id := v_gift.id;
          v_match_amount := v_gift.amount;
          v_match_currency := v_gift.currency;
        END IF;
      ELSIF ((v_reading ->> 'status') IN ('requires_payment_method', 'canceled')) IS NOT TRUE THEN
        v_uncertain := COALESCE(v_uncertain, 'provider_unresolved');
      END IF;
    END LOOP;
  END IF;

  IF v_match_state IS NULL AND v_uncertain IS NULL AND pg_catalog.jsonb_array_length(v_reads) > 0 THEN
    IF pg_catalog.jsonb_array_length(v_reads) > 3 THEN
      v_uncertain := 'scan_past_cap';
    ELSE
      RETURN pg_catalog.jsonb_build_object('state', 'needs_provider', 'reads', v_reads);
    END IF;
  END IF;

  IF v_match_state IS NULL AND v_uncertain IS NULL THEN
    DELETE FROM public.signed_in_repeat_checks AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.key_digest = v_key_digest;
    RETURN pg_catalog.jsonb_build_object('state', 'clear');
  END IF;

  v_expires := v_now + INTERVAL '10 minutes';
  INSERT INTO public.signed_in_repeat_checks AS s (
    tenant_id, key_digest, actor_user_id, terms_digest, outcome, prior_donation_id, checked_at, expires_at
  )
  VALUES (
    p_tenant_id, v_key_digest, p_user_id, v_terms,
    CASE WHEN v_match_state IS NOT NULL THEN 'match_found' ELSE 'check_unavailable' END,
    v_match_id, v_now, v_expires
  )
  ON CONFLICT (tenant_id, key_digest) DO UPDATE
    SET actor_user_id = EXCLUDED.actor_user_id,
        terms_digest = EXCLUDED.terms_digest,
        outcome = EXCLUDED.outcome,
        prior_donation_id = EXCLUDED.prior_donation_id,
        checked_at = EXCLUDED.checked_at,
        expires_at = EXCLUDED.expires_at;

  IF v_match_state IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'state', 'paused',
      'outcome', 'match_found',
      'prior_state', v_match_state,
      'prior_amount', v_match_amount,
      'prior_currency', v_match_currency,
      'minutes_ago', GREATEST(0, pg_catalog.floor(pg_catalog.date_part('epoch', v_now - v_match_at) / 60))::INTEGER,
      'expires_at', v_expires
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'state', 'paused',
    'outcome', 'check_unavailable',
    'reason', v_uncertain,
    'expires_at', v_expires
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.signed_in_gift(p_tenant_id uuid, p_anchor jsonb, p_step text, p_request jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uuid TEXT;
  v_fund UUID;
  v_worker UUID;
  v_site UUID;
  v_way TEXT;
  v_user UUID;
  v_confirmed BOOLEAN;
  v_key TEXT;
  v_live BOOLEAN;
  v_held BOOLEAN;
  v_held_monthly BOOLEAN;
  v_active BOOLEAN;
  v_first JSONB;
  v_fee BIGINT;
  v_anonymous BOOLEAN;
  v_config RECORD;
  v_address TEXT;
  v_needs_legal_name BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_uuid := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'A signed-in gift runs only at READ COMMITTED.';
  END IF;

  IF (p_step IN ('guest_way', 'config', 'limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE THEN
    RAISE EXCEPTION 'step_unknown'
      USING ERRCODE = '22023',
            DETAIL = 'The step is guest_way, config, limit, check, begin or checked_begin.';
  END IF;

  v_active := private.share_lock_tenant(p_tenant_id) = 'active';

  v_user := CASE WHEN (p_request #>> '{actor,user_id}') ~* v_uuid THEN (p_request #>> '{actor,user_id}')::UUID END;
  v_confirmed := CASE WHEN pg_catalog.jsonb_typeof(p_request #> '{actor,email_confirmed}') = 'boolean'
                      THEN (p_request #>> '{actor,email_confirmed}')::BOOLEAN END;
  v_key := CASE WHEN v_user IS NOT NULL
                     AND pg_catalog.char_length(p_request ->> 'key') BETWEEN 1 AND 200
                     AND (p_request ->> 'key') !~ '[[:cntrl:]]'
                THEN 'login:' || v_user::TEXT || ':'
                     || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_request ->> 'key', 'UTF8')), 'hex')
           END;

  v_fund := CASE WHEN (p_anchor ->> 'fund_id') ~* v_uuid THEN (p_anchor ->> 'fund_id')::UUID END;
  v_worker := CASE WHEN (p_anchor ->> 'missionary_id') ~* v_uuid THEN (p_anchor ->> 'missionary_id')::UUID END;
  SELECT t.standing = 'open'
    INTO v_live
    FROM private.new_gift_target(p_tenant_id, v_fund, v_worker) AS t
   WHERE t.standing <> 'reserved';
  v_held := false;
  IF v_key IS NOT NULL AND (p_step = 'config' OR v_live IS NOT TRUE) THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.donation_intake_requests AS r
        JOIN public.donation_intake_contacts AS c USING (tenant_id, donation_id)
        JOIN public.donation_intake_lines AS l USING (tenant_id, donation_id)
       WHERE r.tenant_id = p_tenant_id
         AND r.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex')
         AND c.actor_user_id = v_user AND l.line_number = 1
         AND ((v_fund IS NOT NULL AND l.fund_id = v_fund)
              OR (v_worker IS NOT NULL AND l.missionary_id = v_worker))
    ) INTO v_held;
  END IF;
  -- begin_recurring_gift stores its key in another form, with the login in it.
  v_held_monthly := false;
  IF v_live IS FALSE AND v_key IS NOT NULL AND p_step IN ('config', 'limit') THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.recurring_groups AS g
        JOIN public.recurring_lines AS l
          ON l.tenant_id = g.tenant_id
         AND l.group_id = g.id
       WHERE g.tenant_id = p_tenant_id
         AND g.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
               'login:' || v_user::TEXT || ':' || (p_request ->> 'key'), 'UTF8')), 'hex')
         AND l.line_num = 1
         AND ((v_fund IS NOT NULL AND l.fund_id = v_fund)
              OR (v_worker IS NOT NULL AND l.missionary_id = v_worker))
    ) INTO v_held_monthly;
  END IF;
  IF v_live IS NOT TRUE
     AND (v_live IS NULL OR NOT (v_held OR v_held_monthly)
          OR p_step NOT IN ('config','limit','check','begin','checked_begin')) THEN
    RAISE EXCEPTION 'target_not_found'
      USING ERRCODE = '22023',
            DETAIL = 'The designation is not an active fund or worker of an organization.';
  END IF;

  -- Asked after the target, so that a closed target of a suspended organization
  -- answers as one that does not exist.
  IF v_active IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  v_site := CASE WHEN (p_request ->> 'source_site') ~* v_uuid THEN (p_request ->> 'source_site')::UUID END;

  IF p_step = 'guest_way' THEN
    SELECT s.primary_domain
      INTO v_way
      FROM public.sites AS s
      JOIN public.site_domains AS d
        ON d.tenant_id = s.tenant_id
       AND d.site_id = s.id
       AND d.host = s.primary_domain
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
     WHERE s.tenant_id = p_tenant_id
       AND s.status = 'active'
     ORDER BY (s.id IS NOT DISTINCT FROM v_site) DESC, s.is_default DESC, s.id
     LIMIT 1;
    RETURN pg_catalog.jsonb_build_object('way_back_host', v_way);
  END IF;

  IF (v_user IS NOT NULL AND v_confirmed IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'actor_required'
      USING ERRCODE = '22023',
            DETAIL = 'A signed-in gift names the verified signed-in giver.';
  END IF;

  IF private.lock_donor_assignment(p_tenant_id, v_user) IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization and a giving record of the login''s own there.';
  END IF;

  IF p_step = 'begin' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'begin_line_gift:' || p_tenant_id::TEXT || ':' ||
        pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex'), 0)
    );
    v_address := private.login_confirmed_email(v_user);
    IF v_address IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('donor_email_writer'),
        pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_address)
      );
    END IF;
  END IF;

  IF private.own_giving_record(p_tenant_id, v_user, p_request -> 'actor') IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization and a giving record of the login''s own there.';
  END IF;

  IF p_step <> 'limit' THEN
    v_first := CASE WHEN p_step = 'config' THEN p_request #> '{targets,0}' ELSE p_request #> '{lines,0}' END;
    IF (pg_catalog.jsonb_typeof(v_first) = 'object'
        AND pg_catalog.lower(v_first ->> 'fund_id') IS NOT DISTINCT FROM v_fund::TEXT
        AND pg_catalog.lower(v_first ->> 'missionary_id') IS NOT DISTINCT FROM v_worker::TEXT) IS NOT TRUE THEN
      RAISE EXCEPTION 'anchor_not_first_line'
        USING ERRCODE = '22023',
              DETAIL = 'The designation that chose the organization is the gift''s first line.';
    END IF;
  END IF;

  IF p_step = 'config' THEN
    SELECT c.connected_account_id, c.way_back_host, c.recipient_name
      INTO v_config
      FROM private.giving_config_for(
             p_tenant_id, p_request -> 'targets', v_site, CASE WHEN v_live IS NOT TRUE THEN COALESCE(v_fund, v_worker) END,
             p_request ->> 'return_host'
           ) AS c;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    v_needs_legal_name := NOT EXISTS (
      SELECT 1
        FROM public.account_links AS al
       WHERE al.tenant_id = p_tenant_id
         AND al.user_id = v_user
    );
    RETURN pg_catalog.jsonb_build_object(
      'connected_account_id', v_config.connected_account_id,
      'way_back_host', v_config.way_back_host,
      'recipient_name', v_config.recipient_name,
      'needs_legal_name', v_needs_legal_name,
      'fund_terms', CASE WHEN v_live THEN private.checkout_terms_for(p_tenant_id, p_request -> 'targets') ELSE '[]'::jsonb END
    ) || CASE WHEN v_held THEN pg_catalog.jsonb_build_object('verified_held_key', p_request ->> 'key') ELSE '{}'::jsonb END;
  END IF;

  IF p_step = 'limit' THEN
    RETURN private.take_intake_attempt_for(
      p_tenant_id, 'account:' || p_tenant_id::TEXT, p_request ->> 'address', v_key, v_user
    );
  END IF;

  v_fee := CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'fee_cover') = 'number'
                     AND (p_request ->> 'fee_cover') ~ '^[0-9]{1,13}$'
                THEN (p_request ->> 'fee_cover')::BIGINT END;

  IF p_step = 'check' THEN
    RETURN tenant_guard.check_signed_in_repeat_gift(
      p_tenant_id, 'donor_account', v_key, p_request -> 'lines', v_fee, v_user,
      CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'provider') = 'object' THEN p_request -> 'provider' END
    );
  END IF;

  v_anonymous := CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'is_anonymous') = 'boolean'
                      THEN (p_request ->> 'is_anonymous')::BOOLEAN END;

  IF p_step = 'begin' THEN
    RETURN tenant_guard.begin_line_gift(
      p_tenant_id, p_request ->> 'host', 'donor_account', v_key, p_request -> 'lines', v_fee,
      p_request ->> 'payment_method', v_anonymous, p_request ->> 'source_code', p_request -> 'contact',
      p_request -> 'actor', v_site
    );
  END IF;

  RETURN tenant_guard.begin_checked_line_gift(
    p_tenant_id, p_request ->> 'host', 'donor_account', v_key, p_request -> 'lines', v_fee,
    p_request ->> 'payment_method', v_anonymous, p_request ->> 'source_code', p_request -> 'contact',
    p_request -> 'actor', v_site, p_request ->> 'repeat_check'
  );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
