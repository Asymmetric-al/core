import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
 ADMIN_URL, IN_MIGRATE_JOB, CORE_DONOR_NAME, actorOf, attempt, giver, inTx, role, world
} from "../issue-2671/n5-2-signed-in-checkout-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migration database", () => expect(ADMIN_URL).not.toBe(""));

describe.skipIf(!ADMIN_URL)("starting a monthly gift", () => {
 const db = new pg.Client({connectionString:ADMIN_URL});
 beforeAll(async()=>{await db.connect()});
 afterAll(async()=>{await db.end()});

 async function service(sql:string,args:unknown[]){
 await role(db,null);
 await db.query("SELECT set_config('app.current_tenant_id','',true)");
 await role(db,"service_role");
 const result=await attempt(db,sql,args);
 await role(db,null);
 return result;
 }

 it("freezes two destinations and fee cover into one pending group, one occurrence and one send",()=>inTx(db,async()=>{
 const {A,B,siteA,workerA}=await world(db);
 const key=randomUUID();
 const begin=(worker=workerA,cents=2000)=>service(
 "SELECT public.begin_recurring_gift($1,'website',$2,$3,180,'card',false,'appeal',$4,NULL,NULL,'monthly') AS r",
 [siteA.host,key,JSON.stringify([{fund_id:A.fund,amount:3000},{missionary_id:worker,amount:cents}]),JSON.stringify({email:"guest@example.test",first_name:"Guest"})]);
 expect(await begin(B.fund)).toMatchObject({code:"22023"});
 const first=await begin();
 expect(first).toMatchObject({ok:true});
 const replay=await begin();
 expect(replay).toMatchObject({ok:true});
 expect(await begin(workerA,2100)).toMatchObject({code:"23505"});
 const result=await db.query(`
 SELECT g.id,g.status,g.site_id,g.donor_id,g.provider_account_id,g.livemode,
 o.expected_cents::int,o.occ_num,op.id AS op_id,op.idem_key,op.request_kind,op.status AS op_state,
 (SELECT count(*)::int FROM public.recurring_line_terms t WHERE t.tenant_id=g.tenant_id AND t.group_id=g.id AND t.term_rev=1) AS terms
 FROM public.recurring_groups g JOIN public.recurring_provider_ops op ON op.tenant_id=g.tenant_id AND op.group_id=g.id
 JOIN public.recurring_occurrences o ON o.tenant_id=g.tenant_id AND o.cohort_id=op.cohort_id
 WHERE g.tenant_id=$1`,[A.tenant]);
 expect(result.rows).toHaveLength(1);
 const row=result.rows[0];
 expect(row).toMatchObject({status:"pending",site_id:siteA.siteId,donor_id:null,provider_account_id:A.account,livemode:false,expected_cents:5180,occ_num:1,request_kind:"create_subscription",op_state:"queued",terms:3,idem_key:"rec:"+row.id+":create_subscription"});
 }));

 it("requires the giver's assignment in the first target's organization and binds their identity to the key",()=>inTx(db,async()=>{
 const {A,B,workerA}=await world(db);
 const key=randomUUID();
 const begin=(who:Awaited<ReturnType<typeof giver>>)=>service("SELECT public.signed_in_recurring_gift_for_worker($1,$2) AS r",[workerA,JSON.stringify({host:CORE_DONOR_NAME,key,actor:actorOf(who),lines:[{missionary_id:workerA,amount:2500}],contact:{email:who.email,first_name:"Example",last_name:"Donor"},fee_cover:0,payment_method:"card",is_anonymous:false,cadence:"monthly"})]);
 expect(await begin(await giver(db,[B]))).toMatchObject({code:"42501"});
 const who=await giver(db,[A]);
 expect(await begin(who)).toMatchObject({ok:true});
 expect(await begin(who)).toMatchObject({ok:true});
 expect(await begin(await giver(db,[A]))).toMatchObject({ok:true});
 const contacts=await db.query("SELECT actor_user_id FROM public.recurring_intake_contacts WHERE tenant_id=$1",[A.tenant]);
 expect(contacts.rows).toHaveLength(2);
 expect(contacts.rows).toContainEqual({actor_user_id:who.user});
 }));
});
