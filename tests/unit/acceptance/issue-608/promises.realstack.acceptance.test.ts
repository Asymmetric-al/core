import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { insertRow } from "../issue-2675/no-super-admin-fixture";
import { graph, tenant, id, giver, list, literal, today } from "./harness";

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

  it(
    "matches the monthly reader for each status and only counts active commitments",
    () =>
      setup(async () => {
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
      await monthly();
      await expect(read(list(giver))).resolves.toHaveLength(1);

      for (const state of ["control_lost", "quarantined", "managed"]) {
        await fixture(
          "update recurring_cohorts set ctrl_state=$1 where id=$2",
          [state, id.recurringCohort],
        );
        await expect(read(list(giver))).resolves.toHaveLength(
          state === "managed" ? 1 : 0,
        );
      }

      await fixture(
        "update recurring_execution_legs set sub_id=null where id=$1",
        [id.recurringLeg],
      );
      await expect(read(list(giver))).resolves.toEqual([]);
      await fixture(
        "update recurring_execution_legs set sub_id='sub_al3552' where id=$1",
        [id.recurringLeg],
      );
      await fixture(
        "update payment_account_bindings set status='disconnected' where id=$1",
        [id.binding],
      );
      await expect(read(list(giver))).resolves.toEqual([]);
    }));

  it("excludes paused and unconfirmed schedules", () =>
    setup(async () => {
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

  it("counts an active older pledge without gifts until overdue, cancelled or ended", () =>
    setup(async () => {
      await pledge();
      await expect(read(list(giver))).resolves.toMatchObject([
        { from_party_id: giver, to_party_id: id.workerRecord },
      ]);

      for (const change of [
        `next_payment_date=${today}-1`,
        "next_payment_date=null",
        `end_date=${today}-1`,
        "status='cancelled'",
        "status='paused'",
      ]) {
        await pledge();
        await fixture(`update donor_pledges set ${change} where id=$1`, [
          id.pledge,
        ]);
        await expect(read(list(giver))).resolves.toEqual([]);
      }
    }));

  it("withholds a pledge with only anonymous gifts from member care", () =>
    setup(async () => {
      await pledge();
      await db.query("set local session_replication_role=replica");
      await insertRow(db, "donations", {
        tenant_id: literal(tenant),
        id: literal(randomUUID()),
        donor_id: literal(giver),
        pledge_id: literal(id.pledge),
        amount: "100",
        status: "'completed'",
        currency: "'usd'",
        intake_format: "'line_based'",
        gift_date: today,
        legal_entity_id: literal(id.entity),
        payment_account_binding_id: literal(id.binding),
        provider_account_ref: "'acct_al3552'",
        livemode: "false",
        entry_surface: "'donor_account'",
        payment_method: "'card'",
        is_anonymous: "true",
      });
      await db.query("set local session_replication_role=origin");

      for (const who of staff) {
        await expect(read(list(giver), who)).resolves.toHaveLength(
          who === "care" ? 0 : 1,
        );
      }
    }));
});
