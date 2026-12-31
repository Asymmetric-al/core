-- AL-1668 (REQ26-D06-R02), with the paging and count rule of AL-1667 (REQ26-D03-R13).
-- The Unassigned view of Support searched the 2,000 conversations changed last and left
-- out those with a reminder, so older or snoozed work that nobody has could not be found.
--
-- public.unassigned_support_conversations answers one page of the conversations that no
-- person has and that are not resolved, and how many there are: in all, and how many of
-- them are open, pending and snoozed. A conversation with a team and no person is one of
-- them. The page and the counts come from one statement, and every condition applies
-- before either:
--   - p_status, p_inbox_id: only that status or inbox. Null means any.
--   - p_label_slugs: at least one of these labels. Null means any.
--   - p_term: found in the subject, the address, the name and, for a recorded request,
--     how to reach the person (request_callback, from 20270357366805), read as one line,
--     with the search rule of authz.search_term (no accents, no wildcards). A blank subject
--     is searched as it is shown, "(no subject)". Null means any.
--   - p_after_updated_at and p_after_id: the last conversation of the page before. They do
--     not change the counts. Conversations changed at the same moment follow by id.
--   - p_limit: at most 101, also when it is null: a page of 100 and one more to tell
--     whether another page follows.
-- With the page come the teams and labels its conversations name, and no others.
--
-- It reads with the caller's rights, so row security decides what exists: the staff of the
-- organization the request is for, and nobody else. It writes nothing, and as a STABLE
-- function it cannot. A conversation handed to Member Care is no longer in these tables,
-- so it is neither listed nor counted.
--
-- The counts need every conversation that fits, so the partial index holds only those that
-- nobody has and that are not resolved. Without it each call also reads the resolved ones
-- that never had a person. With 45,000 of them beside a queue of 7,500, a call then took
-- about twice as long on the local stack and about ten times as long on the image CI uses.
-- public.support_conversations is not one of the large tables. Writes to it wait while the
-- index is built, until this file has committed.
--
-- The running release does not call the function. No table, policy or row changes.
--
-- Recovery. This file runs in one transaction. A second run fails at CREATE INDEX
-- (42P07) and changes nothing. This read-only check returns true after commit:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.unassigned_support_conversations(uuid,text,text,text[],text,timestamptz,text,integer)') IS NOT NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its ledger row is
-- missing", with this check and version 20270357366807.
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX support_conversations_unassigned_idx
  ON public.support_conversations (tenant_id, updated_at DESC, id)
  WHERE assignee_agent_id IS NULL AND status <> 'resolved';

CREATE FUNCTION public.unassigned_support_conversations(
  p_tenant_id uuid, p_status text, p_inbox_id text, p_label_slugs text[], p_term text,
  p_after_updated_at timestamptz, p_after_id text, p_limit integer)
RETURNS TABLE (
  total bigint,
  open_total bigint,
  pending_total bigint,
  snoozed_total bigint,
  conversations public.support_conversations[],
  teams public.support_teams[],
  labels public.support_labels[],
  conversation_labels public.support_conversation_labels[])
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(p_term) AS s
  ), matched AS MATERIALIZED (
    SELECT c.id, c.updated_at, c.status
      FROM public.support_conversations AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.assignee_agent_id IS NULL
       AND c.status <> 'resolved'
       AND (p_status IS NULL OR c.status = p_status)
       AND (p_inbox_id IS NULL OR c.inbox_id = p_inbox_id)
       AND (p_label_slugs IS NULL OR EXISTS (
             SELECT FROM public.support_conversation_labels AS cl
               JOIN public.support_labels AS l ON l.tenant_id = cl.tenant_id AND l.id = cl.label_id
              WHERE cl.tenant_id = p_tenant_id
                AND cl.conversation_id = c.id
                AND l.slug = ANY (p_label_slugs)))
       AND (p_term IS NULL OR (
             SELECT authz.search_matches(
                      pg_catalog.concat_ws(' ',
                        CASE WHEN c.subject ~ '\S' THEN c.subject ELSE '(no subject)' END,
                        c.external_contact_email, c.external_contact_name, c.request_callback),
                      term.plain, term.pattern)
               FROM term))
  ), page AS MATERIALIZED (
    SELECT c AS conversation
      FROM (
        SELECT m.id
          FROM matched AS m
         WHERE p_after_id IS NULL
            OR m.updated_at < p_after_updated_at
            OR (m.updated_at = p_after_updated_at AND m.id > p_after_id)
         ORDER BY m.updated_at DESC, m.id
         LIMIT LEAST(p_limit, 101)
      ) AS asked
      JOIN public.support_conversations AS c ON c.tenant_id = p_tenant_id AND c.id = asked.id
  ), tagged AS MATERIALIZED (
    SELECT cl AS tag
      FROM public.support_conversation_labels AS cl
     WHERE cl.tenant_id = p_tenant_id
       AND cl.conversation_id IN (SELECT (p.conversation).id FROM page AS p)
  )
  SELECT pg_catalog.count(*),
         pg_catalog.count(*) FILTER (WHERE m.status = 'open'),
         pg_catalog.count(*) FILTER (WHERE m.status = 'pending'),
         pg_catalog.count(*) FILTER (WHERE m.status = 'snoozed'),
         ARRAY(SELECT p.conversation FROM page AS p
                ORDER BY (p.conversation).updated_at DESC, (p.conversation).id),
         ARRAY(SELECT t FROM public.support_teams AS t
                WHERE t.tenant_id = p_tenant_id
                  AND t.id IN (SELECT (p.conversation).team_id FROM page AS p)
                ORDER BY t.id),
         ARRAY(SELECT l FROM public.support_labels AS l
                WHERE l.tenant_id = p_tenant_id
                  AND l.id IN (SELECT (g.tag).label_id FROM tagged AS g)
                ORDER BY l.id),
         ARRAY(SELECT g.tag FROM tagged AS g
                ORDER BY (g.tag).created_at, (g.tag).conversation_id, (g.tag).label_id)
    FROM matched AS m
$$;

REVOKE ALL ON FUNCTION public.unassigned_support_conversations(uuid, text, text, text[], text, timestamptz, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.unassigned_support_conversations(uuid, text, text, text[], text, timestamptz, text, integer)
  TO authenticated;

COMMENT ON FUNCTION public.unassigned_support_conversations(uuid, text, text, text[], text, timestamptz, text, integer) IS
  'AL-1668: one page of the unfinished Support conversations that no person has, and how many there are in all and by status, for the staff of the organization the request is for. Every condition applies before the page and the counts.';

NOTIFY pgrst, 'reload schema';

COMMIT;
