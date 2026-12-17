-- AL-2685 / AL-2671. Start one monthly card commitment per checkout key.
-- Expand only. One-time checkout and the existing command grants stay intact.
-- EXPAND-EXCEPTION: revoke only the temporary CREATE privilege used to install tenant_guard functions. issue=AL-2685
-- Locks: replacement changes the two function definitions in the catalog.
-- No business table is locked during installation.
--
-- Read-only check:
-- Check begins
-- SELECT count(*) = 2 FROM pg_proc WHERE pronamespace='tenant_guard'::regnamespace
--   AND proname IN ('begin_recurring_gift','signed_in_recurring_gift')
--   AND prosecdef AND prosrc NOT LIKE '%not built yet%';
-- Check ends
-- Expected: true.
--
-- Down: roll back checkout first, then run rollback_20270235010000_wp12_intake.sql
-- as the migrating role before any subscriptions exist. After that, repair forward.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.begin_recurring_gift(p_tenant_id uuid, p_host text, p_surface text, p_key text, p_lines jsonb, p_fee bigint, p_pm text, p_anon boolean, p_source text, p_contact jsonb, p_actor jsonb, p_site_id uuid, p_cadence text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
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
    p_pm,p_anon,v_code,p_contact,p_actor,p_cadence)::text,'UTF8')),'hex');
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
    IF v_line ? 'fund_id' THEN
      SELECT f.legal_entity_id INTO v_target_entity FROM public.funds f
       WHERE f.tenant_id=p_tenant_id AND f.id=(v_line->>'fund_id')::uuid
         AND f.is_active AND f.public_visibility<>'hidden' AND NOT f.is_reserved_fee_cover FOR SHARE;
    ELSE
      SELECT m.legal_entity_id INTO v_target_entity FROM public.missionaries m
       WHERE m.tenant_id=p_tenant_id AND m.id=(v_line->>'missionary_id')::uuid;
    END IF;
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
       amount_cents,effective_date,by_kind,by_user_id)
    SELECT tenant_id,group_id,id,1,1,fund_id,missionary_id,is_fee_cover,
           (p_lines->(line_num-1)->>'amount')::bigint,v_anchor,'intake',v_user FROM "added"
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

$$;
CREATE OR REPLACE FUNCTION tenant_guard.signed_in_recurring_gift(p_tenant_id uuid, p_anchor jsonb, p_req jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF (p_req #> '{lines,0}') - 'amount' IS DISTINCT FROM p_anchor THEN
    RAISE EXCEPTION 'anchor_not_first_line' USING ERRCODE='22023';
  END IF;
  RETURN tenant_guard.begin_recurring_gift(
    p_tenant_id,p_req->>'host','donor_account',p_req->>'key',p_req->'lines',
    (p_req->>'fee_cover')::bigint,p_req->>'payment_method',(p_req->>'is_anonymous')::boolean,
    p_req->>'source_code',p_req->'contact',p_req->'actor',(p_req->>'source_site')::uuid,p_req->>'cadence');
END;

$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
