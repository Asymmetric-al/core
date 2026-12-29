import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";

import { expect } from "vitest";
import type pg from "pg";

import {
  asCaller,
  attempt,
  claimEvent,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  outcomeOf,
  pay,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
} from "./wp8a-rest2a-harness";
import type { Line, Side, Staff } from "./wp8a-rest2a-harness";
import {
  readInteger,
  readCommand,
  readBoolean,
  readRow,
  readStagedGift,
  readText,
} from "./postgres-result";

export type Giver = {
  id: string;
  email: string;
  last: string;
  first?: string;
};

export type Stage = {
  side: Side;
  who: Staff;
  giver: Giver;
  pi: string;
  donation: string;
  stageId: string;
};

export function postingKit(db: pg.Client, eventTime?: () => number) {
  function resultOf(answer: { rows: unknown[] }) {
    expect(answer.rows).toHaveLength(1);

    return readCommand(answer.rows[0]);
  }

  async function machine(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const result = await attempt(db, sql, args);
    await role(db, null);
    expect(result.ok, result.message).toBe(true);

    return resultOf(result);
  }

  async function world() {
    const fx = await seedTwoTenants(db);

    for (const side of [fx.A, fx.B]) {
      await db.query(
        "update public.legal_entities set tax_id='99-0011223' where id=$1",
        [side.entity],
      );
    }

    return {
      ...fx,
      admin: await staff(db, fx.A, "admin"),
      other: await staff(db, fx.A, "admin"),
      adminB: await staff(db, fx.B, "admin"),
    };
  }

  async function giver(side: Side): Promise<Giver> {
    const last = `Giver${randomUUID().slice(0, 8)}`;
    const email = `${randomUUID()}@example.test`;
    const id = await existingDonor(db, side, { name: `Ada ${last}`, email });

    return { id, email, last };
  }

  async function split(side: Side, first = 6000): Promise<Line[]> {
    return [
      { amount: first },
      { amount: 3900 },
      { amount: 100, fund: await feeFund(db, side), fee: true },
    ];
  }

  async function stage(
    side: Side,
    who: Staff,
    options: { lines?: Line[]; giver?: Giver; anonymous?: boolean } = {},
  ): Promise<Stage> {
    const person = options.giver ?? (await giver(side));

    const intake = await giftIntake(db, side, {
      lines: options.lines ?? (await split(side)),
      contact: {
        email: person.email,
        first: person.first ?? "Ada",
        last: person.last,
      },
      anonymous: options.anonymous,
    });

    const { pi } = await pay(db, intake, undefined, eventTime?.());
    const row = readStagedGift(await giftOf(db, intake.donationId));
    expect(row.donor_id).toBe(person.id);

    return {
      side,
      who,
      giver: person,
      pi,
      donation: intake.donationId,
      stageId: row.id,
    };
  }

  async function revisionOfStage(s: Stage) {
    return readText(
      readRow(
        (
          await db.query(
            "select updated_at::text rev from public.staged_gifts where id=$1",
            [s.stageId],
          )
        ).rows[0],
      ).rev,
    );
  }

  async function approve(
    s: Stage,
    key = randomUUID(),
    q = db,
    expected?: string,
  ) {
    const rev = expected ?? (await revisionOfStage(s));

    const r = await asCaller(
      q,
      s.who,
      "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
      [s.side.tenant, s.stageId, rev, key, "Post giving fixture"],
    );

    expect(r.ok, r.message).toBe(true);

    const result = resultOf(r);

    return {
      ...result,
      posted_gift_id: readText(result.posted_gift_id),
      duplicate: readBoolean(result.duplicate),
    };
  }

  async function autoPost(s: Stage) {
    const lane = (enabled: boolean) =>
      asCaller(
        db,
        s.who,
        "select public.set_auto_posting_enabled($1,$2,$3) r",
        [s.side.tenant, enabled, "Configure posting lane"],
      );

    outcomeOf(await lane(true));

    const r = await machine("select public.auto_post_staged_gift($1) r", [
      s.stageId,
    ]);

    expect(r).toMatchObject({ outcome: "posted" });
    outcomeOf(await lane(false));

    return readText(r.posted_gift_id);
  }

  async function event(
    s: Stage,
    kind: "refund" | "dispute",
    status: string,
    amount: number,
    id = (kind === "refund" ? "re_" : "dp_") + randomUUID().replaceAll("-", ""),
    currency = "usd",
  ) {
    const refundType = status === "failed" ? "refund.failed" : "refund.updated";
    const type = kind === "dispute" ? "charge.dispute.updated" : refundType;

    const e = await storeEvent(db, s.side, {
      type,
      created: eventTime?.(),
      payload: (base) => ({
        ...base,
        data: {
          object: {
            object: kind,
            id,
            status,
            amount,
            currency,
            livemode: false,
            payment_intent: s.pi,
          },
        },
      }),
    });

    const c = await claimEvent(db, e.id);
    await machine("select public.defer_payment_event($1,$2) r", [
      e.id,
      c.attempt,
    ]);

    const job = await machine(`select public.claim_deferred_${kind}($1) r`, [
      e.id,
    ]);

    const reduced = await machine(
      `select public.reduce_deferred_${kind}($1,$2) r`,
      [e.id, job.attempt],
    );

    return { id, reduced };
  }

  async function revision(tenant: string, gift: string) {
    return readInteger(
      readRow(
        (
          await db.query(
            "select revision from private.posted_gift_revision_state where tenant_id=$1 and posted_gift_id=$2",
            [tenant, gift],
          )
        ).rows[0],
      ).revision,
    );
  }

  async function directCorrections(who: Staff) {
    outcomeOf(
      await asCaller(
        db,
        who,
        "select public.set_contribution_approval_policy('one_approver','{}','{}','Reviewed test policy',true) r",
      ),
    );
  }

  async function correct(
    who: Staff,
    gift: string,
    action: string,
    proposal: JsonObject,
    key = randomUUID(),
  ) {
    const r = await asCaller(
      db,
      who,
      "select public.correct_posted_gift($1,$2,$3,$4,$5,'Reviewed correction',true) r",
      [gift, await revision(who.tenant, gift), key, action, proposal],
    );

    expect(r.ok, r.message).toBe(true);
    const applied = resultOf(r);
    expect(applied.status).toBe("applied");

    return applied;
  }

  return {
    resultOf,
    machine,
    world,
    giver,
    split,
    stage,
    revisionOfStage,
    approve,
    autoPost,
    event,
    revision,
    directCorrections,
    correct,
  };
}
