-- AL-1185 (Phase 21, D10, D19): compare the amounts on the two most recent
-- submissions of one expense. A saved draft can be newer than either of them.
-- Only the claimant sees the draft. Staff still see whether it changed.
-- A correction can move between support assignments. Check access to each
-- submission before showing its contents or the reviewer's decision.
-- p_entry_only is TRUE for the entry check, FALSE for the legacy list and
-- explicitly NULL for the list that understands hidden submission details.
-- The menu follows the same filter as the list its client can display.
--
-- Replace the two readers from 20270357366850_al1184_expense_claims.sql.
-- Owners, grants, the public wrappers and the decision lookup stay in place.
--
-- Recovery. A second run installs the same readers until 20270357366857
-- adds card limits. After that this file refuses to replace either reader.
-- This read-only check returns true once the transaction has committed.
-- Check begins
-- SELECT pg_catalog.count(*) = 2
--    AND pg_catalog.bool_and(pg_catalog.strpos(prosrc, 'previous_submission') > 0)
--    AND pg_catalog.bool_or(pg_catalog.strpos(prosrc, 'sent_details_hidden') > 0)
--    AND pg_catalog.bool_or(pg_catalog.strpos(prosrc, 'x-asym-expense-list') > 0)
--   FROM pg_catalog.pg_proc
--  WHERE oid IN ('tenant_guard.read_own_expenses(uuid,uuid,boolean)'::regprocedure,
--                'tenant_guard.read_submitted_expenses(uuid,uuid)'::regprocedure);
-- Check ends
-- Grants: docs/security/function-execute-grants/al-1185-expense-corrections.md.
-- Down: rollback_20270357366852_al1185_expense_corrections.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $order$
BEGIN
  IF pg_catalog.to_regclass('private.expense_card_findings') IS NOT NULL THEN
    RAISE EXCEPTION 'later_expense_migrations_applied'
      USING ERRCODE = '55000', HINT = 'Undo 20270357366857 before replacing the expense readers.';
  END IF;
END;
$order$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_own_expenses(
  p_tenant_id UUID,
  p_before UUID,
  p_entry_only BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_now TIMESTAMPTZ;
  v_choices JSONB;
  v_assignment_revision TEXT;
  v_before TIMESTAMPTZ;
  v_expenses JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.submit_own');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.submit_own');
  PERFORM 1
     FROM authz.assignment_support_grants AS g
    WHERE g.tenant_id = v_ctx.tenant_id
      AND g.membership_id = v_ctx.assignment_id
      AND g.withdrawn_at IS NULL
    ORDER BY g.id
      FOR SHARE;
  v_now := pg_catalog.clock_timestamp();

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'support_assignment_id', s.id,
               'label', s.label,
               'legal_entity_id', s.legal_entity_id,
               'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
               'currency', program.currency,
               'today', program.today
             )
             ORDER BY s.label, s.id
           ),
           '[]'::JSONB
         )
    INTO v_choices
    FROM private.expense_claimant_assignments(v_ctx.tenant_id, v_ctx.assignment_id) AS mine
    JOIN private.field_support_assignments AS s
      ON s.tenant_id = v_ctx.tenant_id
     AND s.id = mine.support_assignment_id
    JOIN public.legal_entities AS le
      ON le.tenant_id = s.tenant_id
     AND le.id = s.legal_entity_id
    CROSS JOIN LATERAL (
      SELECT (v_now AT TIME ZONE private.expense_program_time_zone(s.tenant_id, s.legal_entity_id))::DATE AS today
    ) AS clock
    JOIN LATERAL (
      SELECT v.currency, clock.today
        FROM private.expense_program_versions AS v
       WHERE v.tenant_id = s.tenant_id
         AND v.legal_entity_id = s.legal_entity_id
         AND v.version = private.expense_program_version_on(s.tenant_id, s.legal_entity_id, clock.today)
         AND v.state = 'on'
    ) AS program ON TRUE;

  IF p_before IS NOT NULL THEN
    -- Continuing a list also keeps its earlier pages on screen. The claimant
    -- must still be able to read the expense at the end of the last page.
    SELECT c.recorded_at
      INTO v_before
      FROM private.expense_claims AS c
      JOIN public.account_links AS own
        ON own.tenant_id = c.tenant_id
       AND own.party_id = c.claimant_party_id
       AND own.user_id = v_ctx.actor_id
      JOIN LATERAL (
        SELECT newest.version
          FROM private.expense_claim_versions AS newest
         WHERE newest.tenant_id = c.tenant_id
           AND newest.legal_entity_id = c.legal_entity_id
           AND newest.claim_id = c.id
         ORDER BY newest.version DESC
         LIMIT 1
      ) AS v ON TRUE
      JOIN private.expense_claim_items AS i
        ON i.tenant_id = c.tenant_id
       AND i.legal_entity_id = c.legal_entity_id
       AND i.claim_id = c.id
       AND i.version = v.version
       AND i.item = 1
      JOIN private.expense_claimant_assignments(v_ctx.tenant_id, v_ctx.assignment_id) AS mine
        ON mine.party_id = c.claimant_party_id
       AND mine.legal_entity_id = i.legal_entity_id
       AND mine.support_assignment_id = i.support_assignment_id
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.id = p_before
       AND private.expense_claim_end(c.tenant_id, c.id) IS DISTINCT FROM 'put_away';

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  WITH allowed AS (
    SELECT mine.support_assignment_id, mine.legal_entity_id, mine.party_id
      FROM private.expense_claimant_assignments(v_ctx.tenant_id, v_ctx.assignment_id) AS mine
  )
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'claim_id', page.claim_id,
               'version', page.version,
               'support_assignment_id', page.support_assignment_id,
               'label', page.label,
               'legal_entity_id', page.legal_entity_id,
               'legal_entity_name', page.legal_entity_name,
               'incurred_on', page.incurred_on,
               'merchant', page.merchant,
               'business_purpose', page.business_purpose,
               'currency', page.currency,
               'amount_minor', page.amount_minor,
               'day_is_covered', page.day_is_covered,
               'sent_version', page.sent_version,
               'sent_details_hidden', page.sent_visible IS FALSE,
               'sent_at', CASE WHEN page.sent_visible THEN page.sent_at END,
               'sent_amount_minor', submitted.amount_minor,
               'sent_currency', submitted.currency,
               'previous_submission', previous.submission,
               'decision', CASE WHEN submitted.version IS NOT NULL THEN
                 private.expense_decision(v_ctx.tenant_id, page.claim_id, submitted.version)
               END
             )
             ORDER BY page.recorded_at DESC, page.claim_id DESC
           ),
           '[]'::JSONB
         ),
         CASE WHEN p_entry_only IS NULL THEN (
           SELECT pg_catalog.md5(COALESCE(pg_catalog.string_agg(
                    a.support_assignment_id::TEXT || ':' || a.legal_entity_id::TEXT || ':' || a.party_id::TEXT,
                    ',' ORDER BY a.support_assignment_id, a.legal_entity_id, a.party_id
                  ), ''))
             FROM allowed AS a
         ) END
    INTO v_expenses, v_assignment_revision
    FROM (
      SELECT c.id AS claim_id, c.legal_entity_id, c.claimant_party_id, c.recorded_at,
             v.version, i.support_assignment_id, s.label,
             COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name) AS legal_entity_name,
             v.incurred_on, v.merchant, v.business_purpose, v.currency, v.amount_minor,
             EXISTS (
               SELECT 1
                 FROM private.expense_program_versions AS policy
                WHERE policy.tenant_id = c.tenant_id
                  AND policy.legal_entity_id = c.legal_entity_id
                  AND policy.version = private.expense_program_version_on(c.tenant_id, c.legal_entity_id, v.incurred_on)
                  AND policy.state = 'on'
             ) AS day_is_covered,
             sent.version AS sent_version, sent.recorded_at AS sent_at, sent.visible AS sent_visible
        FROM public.account_links AS own
        JOIN private.expense_claims AS c
          ON c.tenant_id = own.tenant_id
         AND c.claimant_party_id = own.party_id
        JOIN public.legal_entities AS le
          ON le.tenant_id = c.tenant_id
         AND le.id = c.legal_entity_id
        JOIN LATERAL (
          SELECT newest.*
            FROM private.expense_claim_versions AS newest
           WHERE newest.tenant_id = c.tenant_id
             AND newest.legal_entity_id = c.legal_entity_id
             AND newest.claim_id = c.id
           ORDER BY newest.version DESC
           LIMIT 1
        ) AS v ON TRUE
        JOIN private.expense_claim_items AS i
          ON i.tenant_id = v.tenant_id
         AND i.legal_entity_id = v.legal_entity_id
         AND i.claim_id = v.claim_id
         AND i.version = v.version
         AND i.item = 1
        JOIN allowed AS mine
          ON mine.party_id = c.claimant_party_id
         AND mine.legal_entity_id = i.legal_entity_id
         AND mine.support_assignment_id = i.support_assignment_id
        JOIN private.field_support_assignments AS s
          ON s.tenant_id = i.tenant_id
         AND s.legal_entity_id = i.legal_entity_id
         AND s.id = i.support_assignment_id
        LEFT JOIN LATERAL (
          -- Decide access to the actual last submission. Filtering inside the
          -- lookup could make an older, still visible submission take its place.
          SELECT latest.version, latest.recorded_at,
                 EXISTS (
                   SELECT 1
                     FROM private.expense_claim_items AS item
                     JOIN allowed AS access
                       ON access.party_id = c.claimant_party_id
                      AND access.legal_entity_id = item.legal_entity_id
                      AND access.support_assignment_id = item.support_assignment_id
                    WHERE item.tenant_id = latest.tenant_id
                      AND item.legal_entity_id = latest.legal_entity_id
                      AND item.claim_id = latest.claim_id
                      AND item.version = latest.version
                      AND item.item = 1
                 ) AS visible
            FROM private.expense_submissions AS latest
           WHERE latest.tenant_id = c.tenant_id
             AND latest.legal_entity_id = c.legal_entity_id
             AND latest.claim_id = c.id
           ORDER BY latest.version DESC
           LIMIT 1
        ) AS sent ON TRUE
       WHERE own.tenant_id = v_ctx.tenant_id
         AND own.user_id = v_ctx.actor_id
         -- Legacy readers treat a null sent_at as permission to put a draft
         -- away. Omit hidden submissions before counting the page and lookahead.
         AND (sent.version IS NULL OR sent.visible OR p_entry_only IS NULL
              OR (p_entry_only AND NULLIF(pg_catalog.current_setting('request.headers', TRUE), '')::JSONB
                    ->> 'x-asym-expense-list' = 'history'))
         AND private.expense_claim_end(c.tenant_id, c.id) IS DISTINCT FROM 'put_away'
         AND (p_before IS NULL OR (c.recorded_at, c.id) < (v_before, p_before))
       ORDER BY c.recorded_at DESC, c.id DESC
       LIMIT CASE WHEN p_entry_only THEN 1 ELSE 51 END
    ) AS page
    LEFT JOIN private.expense_claim_versions AS submitted
      ON page.sent_visible
     AND submitted.tenant_id = v_ctx.tenant_id
     AND submitted.legal_entity_id = page.legal_entity_id
     AND submitted.claim_id = page.claim_id
     AND submitted.version = page.sent_version
    LEFT JOIN LATERAL (
      -- Compare only the immediate predecessor of a visible submission.
      SELECT pg_catalog.jsonb_build_object(
               'version', earlier.version,
               'amount_minor', details.amount_minor,
               'currency', details.currency
             ) AS submission
        FROM (
          SELECT s.tenant_id, s.legal_entity_id, s.claim_id, s.version
            FROM private.expense_submissions AS s
           WHERE s.tenant_id = submitted.tenant_id
             AND s.legal_entity_id = submitted.legal_entity_id
             AND s.claim_id = submitted.claim_id
             AND s.version < submitted.version
           ORDER BY s.version DESC
           LIMIT 1
        ) AS earlier
        JOIN private.expense_claim_items AS i
          USING (tenant_id, legal_entity_id, claim_id, version)
        JOIN private.expense_claim_versions AS details
          USING (tenant_id, legal_entity_id, claim_id, version)
        JOIN allowed AS mine
          ON mine.party_id = page.claimant_party_id
         AND mine.legal_entity_id = i.legal_entity_id
         AND mine.support_assignment_id = i.support_assignment_id
       WHERE i.item = 1
    ) AS previous ON TRUE;

  IF v_choices = '[]' AND v_expenses = '[]' AND p_before IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF p_entry_only THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'offered');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'choices', v_choices,
    'expenses', CASE
      WHEN pg_catalog.jsonb_array_length(v_expenses) > 50 THEN v_expenses - 50
      ELSE v_expenses
    END,
    'has_more', pg_catalog.jsonb_array_length(v_expenses) > 50,
    'observed_at', v_now
  ) || CASE WHEN p_entry_only IS NULL
       THEN pg_catalog.jsonb_build_object('assignment_revision', v_assignment_revision)
       ELSE '{}'::JSONB END;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_submitted_expenses(p_tenant_id UUID, p_before UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
  v_before TIMESTAMPTZ;
  v_expenses JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.review');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.review');
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  IF p_before IS NOT NULL THEN
    SELECT s.recorded_at
      INTO v_before
      FROM private.expense_submissions AS s
     WHERE s.tenant_id = v_ctx.tenant_id
       AND s.legal_entity_id = ANY (v_allowed)
       AND s.id = p_before;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'submission_id', page.id,
               'claim_id', page.claim_id,
               'version', page.version,
               'claimant', CASE
                 WHEN pa.security_level IN ('standard', 'sensitive')
                   THEN COALESCE(NULLIF(pg_catalog.btrim(pa.display_name), ''), 'Name not set')
                 ELSE COALESCE(NULLIF(pg_catalog.btrim(pa.public_alias), ''), 'Name withheld')
               END,
               'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
               'label', support.label,
               'incurred_on', v.incurred_on,
               'merchant', v.merchant,
               'business_purpose', v.business_purpose,
               'currency', v.currency,
               'amount_minor', v.amount_minor,
               'relationship', v.relationship,
               'sent_at', page.recorded_at,
               'replaces_earlier', previous.submission IS NOT NULL,
               'previous_submission', previous.submission,
               'changed_since', EXISTS (
                 SELECT 1
                   FROM private.expense_claim_versions AS later
                  WHERE later.tenant_id = page.tenant_id
                    AND later.claim_id = page.claim_id
                    AND later.version > page.version
               ),
               'reviewer', pg_catalog.jsonb_build_object(
                 'is_you', page.reviewer_assignment_id = v_ctx.assignment_id,
                 'name', CASE
                   WHEN rp.security_level NOT IN ('standard', 'sensitive')
                     THEN COALESCE(NULLIF(pg_catalog.btrim(rp.public_alias), ''), 'Name withheld')
                   ELSE COALESCE(
                     NULLIF(private.profile_display_name(rm.user_id), rm.user_id::TEXT), 'Name not set')
                 END,
                 'problem', CASE
                   WHEN EXISTS (
                     SELECT 1
                       FROM public.account_links AS own
                      WHERE own.tenant_id = rm.tenant_id
                        AND own.user_id = ANY (private.person_logins(rm.user_id))
                        AND own.party_id = c.claimant_party_id
                   ) THEN 'own_expense'
                   ELSE private.expense_reviewer_problem(page.tenant_id, page.legal_entity_id, page.reviewer_assignment_id)
                 END
               ),
               'decision', private.expense_decision(page.tenant_id, page.claim_id, page.version)
             )
             ORDER BY page.recorded_at DESC, page.id DESC
           ),
           '[]'::JSONB
         )
    INTO v_expenses
    FROM (
      SELECT s.*
        FROM private.expense_submissions AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.legal_entity_id = ANY (v_allowed)
         AND NOT EXISTS (
           SELECT 1
             FROM private.expense_submissions AS later
            WHERE later.tenant_id = s.tenant_id
              AND later.claim_id = s.claim_id
              AND later.version > s.version
         )
         AND (p_before IS NULL OR (s.recorded_at, s.id) < (v_before, p_before))
       ORDER BY s.recorded_at DESC, s.id DESC
       LIMIT 51
    ) AS page
    JOIN private.expense_claims AS c
      ON c.tenant_id = page.tenant_id
     AND c.id = page.claim_id
    JOIN public.parties AS pa
      ON pa.tenant_id = c.tenant_id
     AND pa.id = c.claimant_party_id
    JOIN public.legal_entities AS le
      ON le.tenant_id = page.tenant_id
     AND le.id = page.legal_entity_id
    JOIN private.expense_claim_versions AS v
      ON v.tenant_id = page.tenant_id
     AND v.claim_id = page.claim_id
     AND v.version = page.version
    LEFT JOIN LATERAL (
      SELECT pg_catalog.jsonb_build_object(
               'version', earlier.version,
               'amount_minor', details.amount_minor,
               'currency', details.currency
             ) AS submission
        FROM private.expense_submissions AS earlier
        JOIN private.expense_claim_versions AS details
          USING (tenant_id, legal_entity_id, claim_id, version)
       WHERE earlier.tenant_id = page.tenant_id
         AND earlier.legal_entity_id = page.legal_entity_id
         AND earlier.claim_id = page.claim_id
         AND earlier.version < page.version
       ORDER BY earlier.version DESC
       LIMIT 1
    ) AS previous ON TRUE
    JOIN private.expense_claim_items AS i
      ON i.tenant_id = v.tenant_id
     AND i.claim_id = v.claim_id
     AND i.version = v.version
     AND i.item = 1
    JOIN private.field_support_assignments AS support
      ON support.tenant_id = i.tenant_id
     AND support.id = i.support_assignment_id
    JOIN authz.memberships AS rm
      ON rm.tenant_id = page.tenant_id
     AND rm.id = page.reviewer_assignment_id
    LEFT JOIN LATERAL (
      SELECT record.security_level, record.public_alias
        FROM pg_catalog.unnest(private.person_logins(rm.user_id)) AS login(user_id)
        JOIN public.account_links AS al
          ON al.tenant_id = rm.tenant_id
         AND al.user_id = login.user_id
        JOIN public.parties AS record
          ON record.tenant_id = al.tenant_id
         AND record.id = al.party_id
       ORDER BY (record.security_level IN ('standard', 'sensitive')) IS TRUE, record.public_alias
       LIMIT 1
    ) AS rp ON TRUE;

  IF v_expenses = '[]' AND p_before IS NULL AND NOT EXISTS (
    SELECT 1
      FROM private.expense_program_versions AS v
     WHERE v.tenant_id = v_ctx.tenant_id
       AND v.legal_entity_id = ANY (v_allowed)
       AND v.state = 'on'
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'expenses', CASE
      WHEN pg_catalog.jsonb_array_length(v_expenses) > 50 THEN v_expenses - 50
      ELSE v_expenses
    END,
    'has_more', pg_catalog.jsonb_array_length(v_expenses) > 50,
    'observed_at', pg_catalog.clock_timestamp()
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
