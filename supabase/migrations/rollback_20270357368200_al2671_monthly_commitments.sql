-- Rollback of 20270357368200_al2671_monthly_commitments.sql: puts
-- public.crm_relationships_page and public.staff_crm_person_record back as they
-- were before it and drops the reader it added.
--
-- Run it as the migrating postgres role, before or after the release that came
-- with it: that release shows the count without monthly gifts when the key
-- monthlyGiftCount is missing.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure :=
    'public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)'::regprocedure;
  edits CONSTANT text[] := ARRAY[
    $old$           p.start_date,
           'pledge' AS noun, 'Anonymous' AS unnamed
      FROM public.donor_pledges AS p
      LEFT JOIN public.staff_pledge_givers() AS g ON g.pledge_id = p.id
     WHERE p.tenant_id = p_tenant_id
    UNION ALL
    SELECT m.group_id, m.donor_id, m.donor_id IS NULL, m.monthly_cents,
           'monthly', m.currency, m.commitment_status, m.created_at, NULL::DATE,
           'monthly gift', CASE WHEN m.needs_proof THEN 'Unverified donor' ELSE 'Anonymous' END
      FROM public.staff_monthly_gifts() AS m
     WHERE p_tenant_id = authz.current_tenant_id()
$old$,
    $new$           p.start_date
      FROM public.donor_pledges AS p
      LEFT JOIN public.staff_pledge_givers() AS g ON g.pledge_id = p.id
     WHERE p.tenant_id = p_tenant_id
$new$,
    $old$CASE WHEN p.giver_withheld THEN p.unnamed || ' ' || p.noun ELSE COALESCE(d.display_name || ' ' || p.noun, pg_catalog.upper(pg_catalog.left(p.noun, 1)) || pg_catalog.substr(p.noun, 2)) END, COALESCE(p.frequency, 'pledge')$old$,
    $new$CASE WHEN p.giver_withheld THEN 'Anonymous pledge' ELSE COALESCE(d.display_name || ' pledge', 'Pledge') END, COALESCE(p.frequency, 'pledge')$new$,
    $old$CASE WHEN p.giver_withheld THEN p.unnamed ELSE d.display_name END, p.frequency$old$,
    $new$CASE WHEN p.giver_withheld THEN 'Anonymous' ELSE d.display_name END, p.frequency$new$,
    $old$    SELECT pg_catalog.upper(r.currency) AS currency, COALESCE(r.amount, 0) AS amount, f.per_year,
           r.noun = 'monthly gift' AS monthly_gift
      FROM pledge_rows AS r
$old$,
    $new$    SELECT pg_catalog.upper(r.currency) AS currency, r.amount, f.per_year
      FROM relationship_rows AS r
$new$,
    $old$     WHERE (r.noun = 'monthly gift' AND r.status IN ('past_due', 'stop_pending'))
        OR $old$,
    $new$     WHERE r.domain = 'pledges'
       AND $new$,
    $old$        'pledgeCount', (SELECT pg_catalog.count(*) FROM active_pledges),
        'monthlyGiftCount', (SELECT pg_catalog.count(*) FROM active_pledges AS a WHERE a.monthly_gift),
$old$,
    $new$        'pledgeCount', (SELECT pg_catalog.count(*) FROM active_pledges),
$new$
  ];
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  FOR i IN 1..pg_catalog.array_length(edits, 1) BY 2 LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, edits[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    definition := pg_catalog.replace(definition, edits[i], edits[i + 1]);
  END LOOP;
  EXECUTE definition;
END
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.staff_crm_person_record(uuid,integer)'::regprocedure;
  before CONSTANT text := $old$l.fund_id, l.missionary_id, l.cents,
           l.fund_id IS NOT NULL OR l.missionary_id IS NULL, l.missionary_id IS NOT NULL
$old$;
  after CONSTANT text := $new$l.fund_id, l.missionary_id, l.cents, TRUE, TRUE
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

DROP FUNCTION public.staff_monthly_gifts();

NOTIFY pgrst, 'reload schema';

COMMIT;
