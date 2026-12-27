import { randomUUID } from "node:crypto";
import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { expect } from "vitest";
import {
  asCaller,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  pay,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest2a-harness";
import type { Line, Side, Staff } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readRow,
  readRowId,
  readStagedGift,
  readText,
} from "./postgres-result";

export function receiptFixture(db: Client) {
  async function world() {
    const { A, B } = await seedTwoTenants(db);
    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=any($1::uuid[])",
      [[A.entity, B.entity]],
    );
    const admin = await staff(db, A, "admin");

    const policy = await asCaller(
      db,
      admin,
      "select public.set_contribution_approval_policy('one_approver','{}','{}','Reviewed test policy',true) r",
    );

    expect(policy.ok, policy.message).toBe(true);

    return { A, B, admin, fee: await feeFund(db, A) };
  }

  async function newFund(side: Side, name = "Second fund") {
    await role(db, null);

    return readRowId(
      (
        await db.query(
          "insert into public.funds(tenant_id,legal_entity_id,name,public_visibility) values ($1,$2,$3,'direct_link_only') returning id",
          [side.tenant, side.entity, name],
        )
      ).rows[0],
    );
  }

  async function command(who: Staff, sql: string, args: unknown[]) {
    const done = await asCaller(db, who, sql, args);
    expect(done.ok, done.message).toBe(true);
    await role(db, null);

    return readCommand(done.rows[0]);
  }

  const setFund = (who: Staff, fund: string, answer: unknown) =>
    command(
      who,
      "select public.set_fund_deductibility($1,$2,$3::jsonb,'Reviewed') r",
      [who.tenant, fund, answer === null ? null : JSON.stringify(answer)],
    );

  const setDefault = (who: Staff, entity: string | null, policy: string) =>
    command(
      who,
      "select public.set_deductibility_default($1,$2,$3,'Reviewed') r",
      [who.tenant, entity, policy],
    );

  async function setLine(
    who: Staff,
    donation: string,
    line: number,
    answer: unknown,
  ) {
    await role(db, null);

    const id = readRowId(
      (
        await db.query(
          "select id from public.donation_intake_lines where donation_id=$1 and line_number=$2",
          [donation, line],
        )
      ).rows[0],
    );

    await command(
      who,
      "select public.set_gift_line_deductibility($1,$2,$3::jsonb,'Reviewed') r",
      [who.tenant, id, answer === null ? null : JSON.stringify(answer)],
    );
  }

  async function paid(side: Side, lines: Line[]) {
    const email = `${randomUUID()}@example.test`;
    await existingDonor(db, side, { name: "Ada Giver", email });

    const intake = await giftIntake(db, side, {
      lines,
      contact: { email, first: "Ada", last: "Giver" },
    });

    const { pi } = await pay(db, intake);

    const stage = readStagedGift(await giftOf(db, intake.donationId));

    return { side, pi, donation: intake.donationId, stage: stage.id };
  }

  type Paid = Awaited<ReturnType<typeof paid>>;

  async function revisionOf(stage: string) {
    await role(db, null);

    return readText(
      readRow(
        (
          await db.query(
            "select updated_at::text rev from public.staged_gifts where id=$1",
            [stage],
          )
        ).rows[0],
      ).rev,
    );
  }

  async function review(who: Staff, gift: Paid, lines: JsonObject[]) {
    await command(
      who,
      "select public.review_staged_gift_allocations($1,$2,$3::jsonb,$4,'Reviewed lines') r",
      [
        who.tenant,
        gift.stage,
        JSON.stringify(lines),
        await revisionOf(gift.stage),
      ],
    );
  }

  async function post(who: Staff, gift: Paid) {
    const posted = await command(
      who,
      "select public.approve_and_post_staged_gift($1,$2,$3,$4,'Post receipt fixture') r",
      [who.tenant, gift.stage, await revisionOf(gift.stage), randomUUID()],
    );

    return { ...gift, gift: readText(posted.posted_gift_id) };
  }

  return {
    world,
    newFund,
    command,
    setFund,
    setDefault,
    setLine,
    paid,
    review,
    post,
  };
}
