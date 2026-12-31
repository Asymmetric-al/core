import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { insertRow } from "../issue-2675/no-super-admin-fixture";
import {
  graph,
  worker,
  legacy,
  tenant,
  id,
  giver,
  list,
  literal,
  today,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-608 current promises", () => {
  const { db, read, setup } = graph();
  const staff = ["finance", "administrator", "care"] as const;

  async function fixture(sql: string, params: string[] = []) {
    await db.query("set local session_replication_role=replica");
    await db.query(sql, params);
    await db.query("set local session_replication_role=origin");
  }

  async function monthly() {
    await fixture(
      "update recurring_groups set donor_id=$1,party_id=$1,needs_proof=false where id=$2",
      [giver, id.recurring],
    );
    await fixture(
      "update recurring_execution_legs set p_status='active' where id=$1",
      [id.recurringLeg],
    );
  }

  async function compare(
    expected: boolean,
    control: string | null = "managed",
    subscription = true,
    status = "active",
    pause: string | null = null,
    due = true,
  ) {
    const summary = await read(
      `select donor_id,commitment_status from public.staff_monthly_gifts() where group_id='${id.recurring}'`,
      "finance",
    );

    expect(summary).toEqual(
      ["pending", "not_started"].includes(status)
        ? []
        : [{ donor_id: giver, commitment_status: status }],
    );

    const details = await read(
      `select c->>'status' status,c->>'ctrl_state' control,(c->>'has_subscription')::boolean subscription,
      c#>>'{pause,state}' pause,(c->>'next_date') is not null due
      from jsonb_array_elements(public.staff_recurring_commitments('${tenant}','${giver}')) c where c->>'group_id'='${id.recurring}'`,
      "finance",
    );

    expect(details).toMatchObject(
      control === null ? [] : [{ status, control, subscription }],
    );

    expect(details[0]?.pause ?? null).toBe(pause);
    expect(due || details[0]?.due === false).toBe(true);

    for (const endpoint of [giver, id.workerRecord]) {
      const edges = await read(
        list(endpoint, { types: ["supports"] }),
        "finance",
      );

      expect(edges.filter((row) => row.from_party_id === giver)).toHaveLength(
        expected ? 1 : 0,
      );
    }
  }

  it(
    "matches the monthly reader for each status and only counts active commitments",
    () =>
      setup(async () => {
        expect.hasAssertions();
        await monthly();

        for (const status of [
          "active",
          "past_due",
          "stop_pending",
          "cancelled",
          "pending",
          "not_started",
        ]) {
          await fixture(
            "update recurring_groups set commitment_status=$1 where id=$2",
            [status, id.recurring],
          );

          await compare(status === "active", "managed", true, status);

          for (const who of staff) {
            const shown = await read(
              `select donor_id,commitment_status from public.staff_monthly_gifts() where group_id='${id.recurring}'`,
              who,
            );

            expect(shown).toEqual(
              ["pending", "not_started"].includes(status)
                ? []
                : [{ donor_id: giver, commitment_status: status }],
            );
            await expect(read(list(giver), who)).resolves.toMatchObject(
              shown
                .filter((s) => s.commitment_status === "active")
                .map((s) => ({
                  from_party_id: s.donor_id,
                  to_party_id: id.workerRecord,
                })),
            );
          }
        }
      }),
    30_000,
  );

  it("requires managed control, a current subscription and a connected account", () =>
    setup(async () => {
      expect.hasAssertions();
      await monthly();
      await compare(true);
      await fixture("update recurring_cohorts set livemode=true where id=$1", [
        id.recurringCohort,
      ]);
      await compare(false, "control_lost");
      await fixture("update recurring_cohorts set livemode=false where id=$1", [
        id.recurringCohort,
      ]);

      for (const state of ["control_lost", "quarantined", "managed"]) {
        await fixture(
          "update recurring_cohorts set ctrl_state=$1 where id=$2",
          [state, id.recurringCohort],
        );
        await compare(state === "managed", state);
      }

      await fixture(
        "update recurring_execution_legs set sub_id=null where id=$1",
        [id.recurringLeg],
      );
      await compare(false, "managed", false);
      await fixture(
        "update recurring_execution_legs set sub_id='sub_al3552' where id=$1",
        [id.recurringLeg],
      );
      await fixture(
        "update payment_account_bindings set status='disconnected' where id=$1",
        [id.binding],
      );
      await compare(false, "control_lost");
    }));

  it("excludes paused and unconfirmed schedules", () =>
    setup(async () => {
      expect.hasAssertions();
      await monthly();
      await fixture(
        "update recurring_execution_legs set p_status='paused' where id=$1",
        [id.recurringLeg],
      );
      await expect(read(list(giver))).resolves.toEqual([]);
      await db.query("set local session_replication_role=replica");
      await insertRow(db, "recurring_pause_events", {
        tenant_id: literal(tenant),
        group_id: literal(id.recurring),
        cohort_id: literal(id.recurringCohort),
        event_num: "1",
        kind: "'opened'",
        starts_on: today,
        by_kind: "'system'",
      });
      await db.query("set local session_replication_role=origin");
      await expect(read(list(giver))).resolves.toEqual([]);
    }));

  it(
    "honors the monthly reader for anonymous, self-withheld and unproven givers",
    () =>
      setup(async () => {
        expect.hasAssertions();
        await monthly();

        for (const change of [
          `update recurring_groups set is_anonymous=true where id='${id.recurring}'`,
          `update recurring_groups set is_anonymous=false where id='${id.recurring}'; update donors set giving_preferences='{"defaultAnonymousToRecipient":true}' where id='${giver}'`,
          `update recurring_groups set needs_proof=true where id='${id.recurring}'`,
        ]) {
          await fixture(change);

          for (const who of staff) {
            const visible = await read(
              `select donor_id from public.staff_monthly_gifts() where group_id='${id.recurring}' and donor_id is not null`,
              who,
            );

            expect(visible).toHaveLength(
              who === "care" || change.includes("needs_proof") ? 0 : 1,
            );
            await expect(read(list(giver), who)).resolves.toMatchObject(
              visible.map((s) => ({
                from_party_id: s.donor_id,
                to_party_id: id.workerRecord,
              })),
            );
          }
        }
      }),
    30_000,
  );

  async function pledge() {
    await fixture(
      `update donor_pledges set donor_id=$1,status='active',next_payment_date=${today}+2,end_date=null where id=$2`,
      [giver, id.pledge],
    );
  }

  it("ignores older pledges even with a future payment and counts the settled gift alone", () =>
    setup(async () => {
      await pledge();

      for (const who of staff) {
        await expect(read(list(giver), who)).resolves.toEqual([]);
      }

      await legacy(db, giver, id.workerRecord);
      await expect(read(list(giver))).resolves.toMatchObject([
        {
          from_party_id: giver,
          to_party_id: id.workerRecord,
          policy_id: "supports_policy_v1",
        },
      ]);
      await fixture("update donor_pledges set status='cancelled' where id=$1", [
        id.pledge,
      ]);
      await expect(read(list(giver))).resolves.toHaveLength(1);
    }));

  it(
    "matches the latest cohort after restarts, even when the latest lacks a schedule or current leg",
    () =>
      setup(async () => {
        expect.hasAssertions();
        await monthly();
        const newer = randomUUID();
        await fixture(
          "update recurring_cohorts set created_at=now()-interval '1 day' where id=$1",
          [id.recurringCohort],
        );
        await fixture(
          `insert into recurring_cohorts(tenant_id,id,group_id,binding_id,provider_account_id,livemode,ctrl_state,cohort_rev,created_at)
      values ($1,$2,$3,$4,'acct_al3552',false,'managed',2,now())`,
          [tenant, newer, id.recurring, id.binding],
        );
        await compare(false, null);
        await fixture(
          `insert into recurring_execution_legs(tenant_id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,sub_id,p_status,is_current)
      values ($1,$2,1,1,'acct_al3552',false,'sub_restarted','active',true)`,
          [tenant, newer],
        );
        await compare(false, null);
        await fixture(
          `insert into recurring_schedule_epochs(tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
      values ($1,$2,1,'monthly','UTC',${today},15,${today})`,
          [tenant, newer],
        );
        await fixture(
          "update recurring_cohorts set ctrl_state='control_lost' where id=$1",
          [id.recurringCohort],
        );
        await compare(true);
        await fixture(
          "update recurring_execution_legs set is_current=false where cohort_id=$1",
          [id.recurringCohort],
        );
        await compare(true);
        await fixture(
          "update recurring_execution_legs set is_current=(cohort_id=$1) where cohort_id in ($1,$2)",
          [id.recurringCohort, newer],
        );
        await fixture(
          "update recurring_cohorts set ctrl_state=case when id=$1 then 'managed' else 'control_lost' end where group_id=$2",
          [id.recurringCohort, id.recurring],
        );
        await compare(false, "control_lost", false);
      }),
    30_000,
  );

  it("requires a schedule in the only cohort", () =>
    setup(async () => {
      expect.hasAssertions();
      await monthly();
      await fixture(
        "update recurring_cohorts set group_id=gen_random_uuid() where id=$1",
        [id.recurringCohort],
      );
      await fixture(
        `insert into recurring_cohorts(tenant_id,group_id,binding_id,provider_account_id,livemode,ctrl_state,cohort_rev)
      values ($1,$2,$3,'acct_al3552',false,'managed',1)`,
        [tenant, id.recurring, id.binding],
      );
      await compare(false, null);
    }));

  it("excludes a promise whose final date is today despite its active status", () =>
    setup(async () => {
      expect.hasAssertions();
      await monthly();
      await fixture(
        `insert into recurring_schedule_epochs(tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date,final_date)
      values ($2,$1,2,'monthly','UTC',${today},15,${today},${today})`,
        [id.recurringCohort, tenant],
      );
      await compare(false, "managed", true, "active", null, false);
    }));

  it("requires all current legs to have subscriptions although one sets has_subscription", () =>
    setup(async () => {
      expect.hasAssertions();
      await monthly();
      await fixture(
        `insert into recurring_execution_legs(tenant_id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,sub_id,p_status,is_current)
      values ($1,$2,2,1,'acct_al3552',false,null,'incomplete',true)`,
        [tenant, id.recurringCohort],
      );
      await compare(false);
    }));

  it("keeps a requested pause running", () =>
    setup(async () => {
      expect.hasAssertions();
      await monthly();
      await fixture(
        `insert into recurring_provider_ops(tenant_id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
      values ($1,$2,$3,99,$4,'acct_al3552',false,'pause_collection','idem_pause',jsonb_build_object('first_date',(${today}+10)::text),'rd_req','queued',0,5,now(),false)`,
        [tenant, id.recurring, id.recurringCohort, id.binding],
      );
      await compare(true, "managed", true, "active", "requested");
    }));

  it("excludes an unconfirmed pause and keeps a failed pause running", () =>
    setup(async () => {
      expect.hasAssertions();
      await monthly();
      await fixture(
        `insert into recurring_provider_ops(tenant_id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
      values ($1,$2,$3,99,$4,'acct_al3552',false,'pause_collection','idem_uncertain',jsonb_build_object('first_date',(${today}+10)::text),'rd_unc','queued',1,5,now(),true)`,
        [tenant, id.recurring, id.recurringCohort, id.binding],
      );
      await compare(false, "managed", true, "active", "uncertain", false);
      await fixture(
        "update recurring_provider_ops set status='refused',unknown_out=false,updated_at=now() where cohort_id=$1 and cohort_seq=99",
        [id.recurringCohort],
      );
      await compare(true, "managed", true, "active", "failed");
    }));

  it("counts only active, non-fee monthly lines to the worker's fund from either side", () =>
    setup(async () => {
      expect.hasAssertions();
      await monthly();
      await fixture(
        "update funds set missionary_id=$1,fund_kind='missionary' where id=$2",
        [worker, id.fund],
      );
      await fixture(
        "update recurring_lines set fund_id=$1,missionary_id=null where id=$2",
        [id.fund, id.recurringLine],
      );

      for (const change of [
        "status='active'",
        "status='ended'",
        "status='active',is_fee_cover=true",
      ]) {
        await fixture(`update recurring_lines set ${change} where id=$1`, [
          id.recurringLine,
        ]);

        for (const endpoint of [worker, giver]) {
          await expect(read(list(endpoint))).resolves.toHaveLength(
            change === "status='active'" ? 1 : 0,
          );
        }
      }
    }));
});
