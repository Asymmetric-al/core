import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  DEDUCTIBILITY_CASES,
  DINNER,
  FULL,
  LAPTOP,
  NOT,
  expectedFacts,
} from "../../packages/api/receipts/deductibility-cases";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  pay,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  worker,
} from "./wp8a-rest2a-harness";
import type { Line, Side, Staff } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

const MUG = {
  deductibility_policy: "has_goods_services",
  goods_services_fmv: 1500,
  quid_pro_quo: "A mug",
};

const NOBODY = { source: "built_in", is_confirmed: false, answer: FULL };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

function linesOf(value: unknown) {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected an array of receipt lines");
  }

  return readRows(value);
}

describe.skipIf(!ADMIN_URL)("AL-578: what a receipt states and why", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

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

  type Posted = Awaited<ReturnType<typeof post>>;

  async function versions(gift: Posted) {
    await role(db, null);

    return readRows(
      (
        await db.query(
          `select id, fact_reason, facts_version, total_amount_cents::int total,
                  tax_deductible_amount_cents::int deductible, lines_snapshot lines, md5(f::text) bytes
             from public.gift_receipt_facts f where posted_gift_id=$1 order by facts_version`,
          [gift.gift],
        )
      ).rows,
    );
  }

  async function head(gift: Posted) {
    const row = readRow((await versions(gift)).at(-1));

    return {
      reason: row.fact_reason,
      total: row.total,
      deductible: row.deductible,
      facts: linesOf(row.lines).map((line) => line.deductibility),
    };
  }

  async function rewrite(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("set constraints all immediate");
    await db.query(
      "alter table public.gift_receipt_facts disable trigger gift_receipt_facts_no_mutate",
    );
    await db.query(sql, args);
    await db.query(
      "alter table public.gift_receipt_facts enable always trigger gift_receipt_facts_no_mutate",
    );
  }

  async function decision(gift: Posted) {
    await role(db, null);

    return readRow(
      (
        await db.query("select * from private.current_receipt_source($1,$2)", [
          gift.side.tenant,
          gift.gift,
        ])
      ).rows[0],
    ).decision;
  }

  async function stated(gift: Posted) {
    const { reason, total, deductible } = await head(gift);

    return [reason, total, deductible, await decision(gift)];
  }

  async function workedOut(lines: unknown, total: number) {
    return readRow(
      (
        await db.query(
          "select lines, deductible_cents::int deductible from private.receipt_deductibility($1::jsonb,$2)",
          [JSON.stringify(lines), total],
        )
      ).rows[0],
    );
  }

  async function asService(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const answer = await attempt(db, sql, args);
    await role(db, null);
    expect(answer.ok, answer.message).toBe(true);

    return readCommand(answer.rows[0]);
  }

  async function signed(
    gift: Paid,
    kind: "dispute" | "refund",
    amount: number,
    status: string,
    id = (kind === "refund" ? "re_" : "dp_") + randomUUID().replaceAll("-", ""),
  ) {
    const refundType = status === "failed" ? "refund.failed" : "refund.updated";

    const event = await storeEvent(db, gift.side, {
      type: kind === "dispute" ? "charge.dispute.updated" : refundType,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            object: kind,
            id,
            amount,
            status,
            currency: "usd",
            livemode: false,
            payment_intent: gift.pi,
          },
        },
      }),
    });

    const claimed = await claimEvent(db, event.id);
    await asService("select public.defer_payment_event($1,$2) r", [
      event.id,
      claimed.attempt,
    ]);

    const claim = await asService(
      `select public.claim_deferred_${kind}($1) r`,
      [event.id],
    );

    await expect(
      asService(`select public.reduce_deferred_${kind}($1,$2) r`, [
        event.id,
        claim.attempt,
      ]),
    ).resolves.toMatchObject({ outcome: "applied" });

    return id;
  }

  async function correct(
    who: Staff,
    gift: Posted,
    action: "amount_correction" | "fund_correction" | "designation_correction",
    proposal: JsonObject,
  ) {
    await role(db, null);

    const revision = readInteger(
      readRow(
        (
          await db.query(
            "select revision::int from private.posted_gift_revision_state where posted_gift_id=$1",
            [gift.gift],
          )
        ).rows[0],
      ).revision,
    );

    await expect(
      command(
        who,
        "select public.correct_posted_gift($1,$2,$3,$4,$5,'Reviewed correction',true) r",
        [gift.gift, revision, randomUUID(), action, proposal],
      ),
    ).resolves.toMatchObject({ status: "applied" });
  }

  async function postedLine(gift: Posted, line: number) {
    await role(db, null);

    return readRowId(
      (
        await db.query(
          "select id from public.posted_gift_lines where posted_gift_id=$1 and line_number=$2",
          [gift.gift, line],
        )
      ).rows[0],
    );
  }

  async function moveTo(who: Staff, gift: Posted, line: number, fund: string) {
    await correct(who, gift, "fund_correction", {
      lineId: await postedLine(gift, line),
      fundId: fund,
    });
  }

  async function receiptOf(who: Staff, gift: Paid) {
    const read = await command(
      who,
      "select public.gift_deductibility_inputs($1,$2) r",
      [who.tenant, gift.donation],
    );

    return read.receipt;
  }

  describe("one rule with the resolver", () => {
    it.each(DEDUCTIBILITY_CASES)("$name", (item) =>
      inTx(db, async () => {
        const { A, admin, fee } = await world();

        const funds = {
          first: A.fund,
          second: await newFund(A),
        };

        for (const [name, answer] of [
          ["first", item.funds?.first],
          ["second", item.funds?.second],
        ] as const) {
          if (answer) {
            await setFund(admin, funds[name], answer);
          }
        }

        if (item.legalEntity) {
          await setDefault(admin, A.entity, item.legalEntity);
        }

        if (item.organization) {
          await setDefault(admin, null, item.organization);
        }

        const gift = await paid(
          A,
          item.lines.map((line) => ({
            amount: line.amount,
            fund: line.fee ? fee : funds[line.fund ?? "first"],
            fee: line.fee ?? false,
          })),
        );

        for (const [index, line] of item.lines.entries()) {
          if (line.own) {
            await setLine(admin, gift.donation, index + 1, line.own);
          }
        }

        const posted = await post(admin, gift);
        const first = readRow((await versions(posted))[0]);

        const issued = await workedOut(first.lines, readInteger(first.total));
        expect(first.lines).toEqual(issued.lines);
        expect(first.deductible).toBe(issued.deductible);
        await expect(decision(posted)).resolves.toBe("current");

        const amounts = item.lines.map(
          (line, index) => item.left?.[index] ?? line.amount,
        );

        const answer = await workedOut(
          linesOf(first.lines).map((line, index) => ({
            ...line,
            amount_cents: amounts[index],
            deductibility: {
              ...readRow(line.deductibility),
              is_shared: item.lines[index]?.shared ?? false,
            },
          })),
          amounts.reduce((sum, amount) => sum + amount, 0),
        );

        expect(answer.deductible).toBe(item.total);
        expect(
          linesOf(answer.lines).map((line) => line.deductibility),
        ).toMatchObject(expectedFacts(item));
      }),
    );

    it("gives no amount for a line without a usable answer or for lines that do not add up", () =>
      inTx(db, async () => {
        const line = (deductibility: unknown, amount: unknown = 500) => ({
          line_number: 1,
          fund_id: null,
          amount_cents: amount,
          deductibility,
        });

        const own = (answer: unknown) => ({ source: "line", answer });

        const read = async (value: unknown, total = 500) =>
          readRows(
            (
              await db.query(
                "select deductible_cents::int cents from private.receipt_deductibility($1::jsonb,$2)",
                [JSON.stringify([value]), total],
              )
            ).rows,
          );

        await expect(read(line(own(FULL)))).resolves.toEqual([{ cents: 500 }]);
        await expect(read(line(own(FULL)), 501)).resolves.toEqual([
          { cents: null },
        ]);

        for (const odd of [
          line(undefined),
          line(null),
          line("fully_deductible"),
          line({ source: "line" }),
          line({ answer: FULL }),
          line({ source: "other", answer: FULL }),
          line(own({ deductibility_policy: "religious" })),
          line(own({ ...DINNER, goods_services_fmv: "many" })),
          line(own({ ...DINNER, goods_services_fmv: 1.5 })),
          line(own(FULL), "500x"),
          line(own(FULL), null),
          "a line",
        ]) {
          await expect(read(odd), JSON.stringify(odd)).resolves.toEqual([
            { cents: null },
          ]);
        }
      }));
  });

  describe("the first version", () => {
    it("states $60 for $100 with a $40 benefit and keeps the whole answer, posted by a person", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        await setFund(admin, A.fund, DINNER);
        const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
        await expect(stated(gift)).resolves.toEqual([
          "initial",
          10_000,
          6000,
          "current",
        ]);
        expect((await head(gift)).facts).toEqual([
          {
            source: "fund",
            answer: DINNER,
            deductibility_policy: "has_goods_services",
            deductible_amount: 6000,
            goods_services_fmv: 4000,
            quid_pro_quo: "A dinner seat",
            in_kind_description: null,
            is_deductible: true,
            is_confirmed: true,
          },
        ]);
      }));

    it("states the same when the automatic worker posts it", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        await setFund(admin, A.fund, DINNER);
        await asCaller(
          db,
          admin,
          "select public.set_auto_posting_enabled($1,true,'Clean online gifts post themselves') r",
          [A.tenant],
        );
        const gift = await paid(A, [{ amount: 10_000 }]);
        await asService("select public.auto_post_staged_gift($1::uuid) r", [
          gift.stage,
        ]);

        const posted = readRow(
          (
            await db.query(
              "select id, posted_by_mode mode from public.posted_gifts where staged_gift_id=$1",
              [gift.stage],
            )
          ).rows[0],
        );

        expect(posted.mode).toBe("auto");
        await expect(
          stated({ ...gift, gift: readRowId(posted) }),
        ).resolves.toEqual(["initial", 10_000, 6000, "current"]);
      }));

    it("freezes that nobody answered, and never counts another organization's answer", () =>
      inTx(db, async () => {
        const { A, B, admin } = await world();
        const stranger = await staff(db, B, "admin");
        await setFund(stranger, B.fund, NOT);
        await setDefault(stranger, B.entity, "non_deductible");
        await setDefault(stranger, null, "non_deductible");
        const gift = await post(admin, await paid(A, [{ amount: 5037 }]));
        await expect(stated(gift)).resolves.toEqual([
          "initial",
          5037,
          5037,
          "current",
        ]);
        expect((await head(gift)).facts).toMatchObject([NOBODY]);
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          A.tenant,
        ]);

        const crossed = await db.query(
          "select private.deductibility_in_force($1,$2,$3) r",
          [A.tenant, B.entity, B.fund],
        );

        expect(crossed.rows).toEqual([{ r: NOBODY }]);
      }));

    it("keeps a line's own answer when staff only put the lines in another order before posting", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        await setFund(admin, A.fund, NOT);
        await setFund(admin, second, FULL);

        const gift = await paid(A, [
          { amount: 6000 },
          { amount: 4000, fund: second },
        ]);

        await setLine(admin, gift.donation, 1, DINNER);
        await review(admin, gift, [
          { fund_id: second, amount: 4000, line_number: 1 },
          { fund_id: A.fund, amount: 6000, line_number: 2 },
        ]);
        const posted = await post(admin, gift);
        await expect(stated(posted)).resolves.toEqual([
          "initial",
          10_000,
          6000,
          "current",
        ]);
        expect((await head(posted)).facts).toMatchObject([
          { source: "fund", answer: FULL, is_confirmed: true },
          { source: "line", answer: DINNER, is_confirmed: true },
        ]);
      }));

    it("keeps a line's own answer, and the other line confirmed, when staff changed only the other line before posting", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        const third = await newFund(A, "Third fund");
        await setFund(admin, third, FULL);

        const gift = await paid(A, [
          { amount: 6000 },
          { amount: 4000, fund: second },
        ]);

        await setLine(admin, gift.donation, 1, DINNER);
        await review(admin, gift, [
          { fund_id: A.fund, amount: 6000, line_number: 1 },
          { fund_id: third, amount: 4000, line_number: 2 },
        ]);
        const posted = await post(admin, gift);
        await expect(stated(posted)).resolves.toEqual([
          "initial",
          10_000,
          6000,
          "current",
        ]);
        expect((await head(posted)).facts).toMatchObject([
          { source: "line", is_confirmed: true },
          { source: "fund", is_confirmed: true },
        ]);
      }));
  });

  describe("a line's own answer when staff changed the lines before posting", () => {
    it.each([
      ["with its line number", { line_number: 1 }],
      ["without a line number", {}],
    ])("keeps it when the line goes to another fund, %s", (_name, number) =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        const gift = await paid(A, [{ amount: 10_000 }]);
        await setLine(admin, gift.donation, 1, NOT);
        await review(admin, gift, [
          { fund_id: second, amount: 10_000, ...number },
        ]);
        const posted = await post(admin, gift);
        await expect(stated(posted)).resolves.toEqual([
          "initial",
          10_000,
          0,
          "current",
        ]);
        expect((await head(posted)).facts).toMatchObject([
          { source: "line", answer: NOT, is_confirmed: true },
        ]);
        await expect(receiptOf(admin, posted)).resolves.toMatchObject({
          is_before_current_answer: false,
          leaves_out_an_answer: false,
        });
      }),
    );

    it("takes an answer given after the line went to another fund", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        const gift = await paid(A, [{ amount: 10_000 }]);
        await review(admin, gift, [{ fund_id: second, amount: 10_000 }]);
        await setLine(admin, gift.donation, 1, DINNER);
        const posted = await post(admin, gift);
        await expect(stated(posted)).resolves.toEqual([
          "initial",
          10_000,
          6000,
          "current",
        ]);
        expect((await head(posted)).facts).toMatchObject([
          { source: "line", answer: DINNER, is_confirmed: true },
        ]);
      }));

    it("never gives the answer to another line that took its number", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        const third = await newFund(A, "Third fund");

        const gift = await paid(A, [
          { amount: 6000 },
          { amount: 4000, fund: second },
        ]);

        await setLine(admin, gift.donation, 1, NOT);
        await review(admin, gift, [
          { fund_id: third, amount: 4000, line_number: 1 },
          { fund_id: A.fund, amount: 6000, line_number: 2 },
        ]);
        const posted = await post(admin, gift);
        await expect(stated(posted)).resolves.toEqual([
          "initial",
          10_000,
          4000,
          "current",
        ]);
        expect((await head(posted)).facts).toMatchObject([
          NOBODY,
          { source: "line", answer: NOT, is_confirmed: true },
        ]);
      }));

    it("marks the lines as not confirmed when staff swapped their amounts", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        await setFund(admin, second, FULL);

        const gift = await paid(A, [
          { amount: 6000 },
          { amount: 4000, fund: second },
        ]);

        await setLine(admin, gift.donation, 1, DINNER);
        await review(admin, gift, [
          { fund_id: A.fund, amount: 4000, line_number: 1 },
          { fund_id: second, amount: 6000, line_number: 2 },
        ]);
        const posted = await post(admin, gift);
        await expect(stated(posted)).resolves.toEqual([
          "initial",
          10_000,
          6000,
          "current",
        ]);
        expect((await head(posted)).facts).toMatchObject([
          { source: "line", answer: DINNER, is_confirmed: false },
          { source: "fund", answer: FULL, is_confirmed: false },
        ]);
        await expect(receiptOf(admin, posted)).resolves.toMatchObject({
          leaves_out_an_answer: true,
        });
      }));

    it.each([
      {
        name: "sent in another order",
        given: [6000, 4000],
        sent: [
          { fund: "first", amount: 4000 },
          { fund: "first", amount: 6000 },
        ],
        deductible: 4000,
      },
      {
        name: "with the answered line sent to another fund",
        given: [6000, 4000],
        sent: [
          { fund: "second", amount: 6000 },
          { fund: "first", amount: 4000 },
        ],
        deductible: 4000,
      },
      {
        name: "with the answered line numbered as the other one",
        given: [6000, 4000],
        sent: [
          { fund: "first", amount: 4000, line_number: 1 },
          { fund: "first", amount: 6000, line_number: 2 },
        ],
        deductible: 4000,
      },
    ])(
      "keeps it with its own amount when the gift has two lines for one fund, $name",
      ({ given, sent, deductible }) =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const second = await newFund(A);
          await setFund(admin, A.fund, FULL);
          await setFund(admin, second, FULL);

          const gift = await paid(
            A,
            given.map((amount) => ({ amount })),
          );

          await setLine(admin, gift.donation, 1, NOT);
          await review(
            admin,
            gift,
            sent.map(({ fund, ...line }) => ({
              fund_id: fund === "first" ? A.fund : second,
              ...line,
            })),
          );
          const posted = await post(admin, gift);
          await expect(stated(posted)).resolves.toEqual([
            "initial",
            10_000,
            deductible,
            "current",
          ]);

          const facts = linesOf((await versions(posted))[0]?.lines);

          expect(
            facts.find((line) => line.amount_cents === 6000)?.deductibility,
          ).toMatchObject({ source: "line", answer: NOT, is_confirmed: true });
          await expect(receiptOf(admin, posted)).resolves.toMatchObject({
            is_before_current_answer: false,
            leaves_out_an_answer: false,
          });
        }),
    );

    it("finds it by its amount when the line joins another line of its new fund", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);

        const gift = await paid(A, [
          { amount: 3000 },
          { amount: 6000, fund: second },
        ]);

        await setLine(admin, gift.donation, 1, NOT);
        await review(admin, gift, [
          { fund_id: second, amount: 3000 },
          { fund_id: second, amount: 6000 },
        ]);
        const posted = await post(admin, gift);
        await expect(stated(posted)).resolves.toEqual([
          "initial",
          9000,
          6000,
          "current",
        ]);
        await expect(receiptOf(admin, posted)).resolves.toMatchObject({
          leaves_out_an_answer: false,
        });
      }));

    it("stays away from the other line of the fund when it is given after a reorder and that line is corrected", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        await setFund(admin, second, FULL);
        const gift = await paid(A, [{ amount: 10_000 }, { amount: 2500 }]);
        await review(admin, gift, [
          { fund_id: A.fund, amount: 2500 },
          { fund_id: A.fund, amount: 10_000 },
        ]);
        const posted = await post(admin, gift);
        await setLine(admin, posted.donation, 1, NOT);
        await moveTo(admin, posted, 1, second);
        await expect(stated(posted)).resolves.toEqual([
          "correction",
          12_500,
          12_500,
          "current",
        ]);
        expect((await head(posted)).facts).toMatchObject([
          { source: "fund", answer: FULL },
          NOBODY,
        ]);
        await expect(receiptOf(admin, posted)).resolves.toMatchObject({
          is_before_current_answer: true,
        });
      }));

    it("says so when only a part of the answered line kept its fund", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        const gift = await paid(A, [{ amount: 10_000 }]);
        await setLine(admin, gift.donation, 1, NOT);
        await review(admin, gift, [
          { fund_id: A.fund, amount: 1000 },
          { fund_id: second, amount: 9000 },
        ]);
        const posted = await post(admin, gift);
        await expect(stated(posted)).resolves.toEqual([
          "initial",
          10_000,
          9000,
          "current",
        ]);
        await expect(receiptOf(admin, posted)).resolves.toMatchObject({
          is_before_current_answer: false,
          leaves_out_an_answer: true,
        });
      }));

    it("finds no line after a merge into another fund, says so, and leaves an untouched line confirmed", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        const third = await newFund(A, "Third fund");
        const merged = await newFund(A, "Merged fund");
        await setFund(admin, third, FULL);
        await setFund(admin, merged, FULL);

        const gift = await paid(A, [
          { amount: 5000 },
          { amount: 3000, fund: second },
          { amount: 2000, fund: third },
        ]);

        await setLine(admin, gift.donation, 1, NOT);
        await review(admin, gift, [
          { fund_id: merged, amount: 8000 },
          { fund_id: third, amount: 2000, line_number: 3 },
        ]);
        const posted = await post(admin, gift);
        await expect(stated(posted)).resolves.toEqual([
          "initial",
          10_000,
          10_000,
          "current",
        ]);

        const facts = linesOf((await versions(posted))[0]?.lines);

        expect(
          facts.find((line) => line.amount_cents === 8000)?.deductibility,
        ).toMatchObject({ source: "fund", is_confirmed: false });
        expect(
          facts.find((line) => line.amount_cents === 2000)?.deductibility,
        ).toMatchObject({ source: "fund", is_confirmed: true });
        await expect(receiptOf(admin, posted)).resolves.toMatchObject({
          is_before_current_answer: false,
          leaves_out_an_answer: true,
        });
      }));

    it("does not guess after a split into two other funds, and says so", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        const third = await newFund(A, "Third fund");
        await setFund(admin, second, FULL);
        await setFund(admin, third, FULL);
        const gift = await paid(A, [{ amount: 10_000 }]);
        await setLine(admin, gift.donation, 1, NOT);
        await review(admin, gift, [
          { fund_id: second, amount: 6000 },
          { fund_id: third, amount: 4000 },
        ]);
        const posted = await post(admin, gift);
        expect((await head(posted)).facts).toMatchObject([
          { source: "fund", is_confirmed: false },
          { source: "fund", is_confirmed: false },
        ]);
        await expect(receiptOf(admin, posted)).resolves.toMatchObject({
          leaves_out_an_answer: true,
        });
        await setLine(admin, gift.donation, 1, null);
        await expect(receiptOf(admin, posted)).resolves.toMatchObject({
          leaves_out_an_answer: false,
        });
      }));
  });

  describe("every later version", () => {
    it.each([
      ["60 dollars when all of it is deductible", FULL, 10_000, 6000],
      ["20 dollars when there is also a 40 dollar benefit", DINNER, 6000, 2000],
    ])(
      "states, after a refund of 40 dollars on 100, %s",
      (_name, answer, before, after) =>
        inTx(db, async () => {
          const { A, admin } = await world();
          await setFund(admin, A.fund, answer);
          const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
          await expect(stated(gift)).resolves.toEqual([
            "initial",
            10_000,
            before,
            "current",
          ]);
          await signed(gift, "refund", 4000, "succeeded");
          await expect(stated(gift)).resolves.toEqual([
            "refund",
            6000,
            after,
            "current",
          ]);
        }),
    );

    it("does not move the deductible amount when the line that is not deductible is refunded", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const raffle = await newFund(A, "Raffle");
        await setFund(admin, A.fund, FULL);
        await setFund(admin, raffle, NOT);

        const gift = await post(
          admin,
          await paid(A, [{ amount: 7500 }, { amount: 2500, fund: raffle }]),
        );

        await expect(stated(gift)).resolves.toEqual([
          "initial",
          10_000,
          7500,
          "current",
        ]);
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          A.tenant,
        ]);
        await db.query(
          "select private.book_gift_effect($1,$2,$3,$4,2500,$5::jsonb,'refund',false)",
          [
            A.tenant,
            gift.gift,
            gift.donation,
            `re_${randomUUID().replaceAll("-", "")}`,
            JSON.stringify({ [await postedLine(gift, 2)]: 2500 }),
          ],
        );
        await expect(head(gift)).resolves.toMatchObject({
          total: 7500,
          deductible: 7500,
        });
      }));

    it("is right again when a correction raises a gift whose deductible amount was refunded to 0", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        await setFund(admin, A.fund, DINNER);
        const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
        await signed(gift, "refund", 7000, "succeeded");
        await expect(stated(gift)).resolves.toEqual([
          "refund",
          3000,
          0,
          "current",
        ]);
        await correct(admin, gift, "amount_correction", { amountCents: 9000 });
        await expect(stated(gift)).resolves.toEqual([
          "correction",
          9000,
          5000,
          "current",
        ]);
      }));

    it("states 0 for a lost dispute, and the amount again when it is won", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        await setFund(admin, A.fund, DINNER);
        const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
        const dispute = await signed(gift, "dispute", 10_000, "lost");
        await expect(stated(gift)).resolves.toEqual([
          "void",
          0,
          0,
          "withdrawn",
        ]);
        await signed(gift, "dispute", 10_000, "won", dispute);
        await expect(stated(gift)).resolves.toEqual([
          "dispute",
          10_000,
          6000,
          "current",
        ]);
      }));

    it("takes the new fund's answer at a fund correction", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        await setFund(admin, A.fund, DINNER);
        await setFund(admin, second, MUG);
        const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
        await moveTo(admin, gift, 1, second);
        await expect(stated(gift)).resolves.toEqual([
          "correction",
          10_000,
          8500,
          "current",
        ]);
        expect((await head(gift)).facts).toMatchObject([
          { source: "fund", answer: MUG, is_confirmed: true },
        ]);
        await moveTo(admin, gift, 1, await newFund(A, "Unanswered"));
        await expect(stated(gift)).resolves.toEqual([
          "correction",
          10_000,
          10_000,
          "current",
        ]);
        expect((await head(gift)).facts).toMatchObject([NOBODY]);
      }));

    it("keeps staff's own answer for the line at a fund correction", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        await setFund(admin, second, NOT);
        const gift = await paid(A, [{ amount: 10_000 }]);
        await setLine(admin, gift.donation, 1, DINNER);
        const posted = await post(admin, gift);
        await moveTo(admin, posted, 1, second);
        await expect(stated(posted)).resolves.toEqual([
          "correction",
          10_000,
          6000,
          "current",
        ]);
        expect((await head(posted)).facts).toMatchObject([
          { source: "line", answer: DINNER },
        ]);
      }));

    it.each([
      ["with an answer", MUG],
      ["without an answer", null],
    ])(
      "takes the line's own answer, given after posting, at a correction into a fund %s",
      (_name, answer) =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const second = await newFund(A);
          await setFund(admin, second, answer);
          const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
          await setLine(admin, gift.donation, 1, NOT);
          await moveTo(admin, gift, 1, second);
          await expect(stated(gift)).resolves.toEqual([
            "correction",
            10_000,
            0,
            "current",
          ]);
          expect((await head(gift)).facts).toMatchObject([
            { source: "line", answer: NOT, is_confirmed: true },
          ]);
          await expect(receiptOf(admin, gift)).resolves.toMatchObject({
            is_before_current_answer: false,
          });
        }),
    );

    it("takes the own answer of the one line that moved in a split gift, before the answer its new fund already has there", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        await setFund(admin, A.fund, FULL);

        const gift = await post(
          admin,
          await paid(A, [{ amount: 5000 }, { amount: 10_000, fund: second }]),
        );

        await setLine(admin, gift.donation, 2, DINNER);
        await moveTo(admin, gift, 2, A.fund);
        await expect(stated(gift)).resolves.toEqual([
          "correction",
          15_000,
          11_000,
          "current",
        ]);
        expect((await head(gift)).facts).toMatchObject([
          { source: "fund", answer: FULL },
          { source: "line", answer: DINNER, is_confirmed: true },
        ]);
      }));

    it("uses one answer for a fund on one receipt, the one already frozen there", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        await setFund(admin, A.fund, DINNER);

        const gift = await post(
          admin,
          await paid(A, [{ amount: 5000 }, { amount: 5000, fund: second }]),
        );

        await setFund(admin, A.fund, MUG);
        await moveTo(admin, gift, 2, A.fund);
        await expect(stated(gift)).resolves.toEqual([
          "correction",
          10_000,
          6000,
          "current",
        ]);
      }));

    it("keeps the answers when only a name changes, for a designation and for a restricted worker", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const missionary = await worker(db, A, "standard");
        await setDefault(admin, null, "non_deductible");
        const gift = await paid(A, [{ amount: 10_000, missionary }]);
        await setLine(admin, gift.donation, 1, DINNER);
        const posted = await post(admin, gift);
        await correct(admin, posted, "designation_correction", {
          designation: "Field work",
        });
        await expect(stated(posted)).resolves.toEqual([
          "correction",
          10_000,
          6000,
          "current",
        ]);
        await db.query(
          "update public.parties set security_level='restricted', public_alias='Partner' where id=(select party_id from public.missionaries where id=$1)",
          [missionary],
        );
        await db.query("select private.process_receipt_reissues(200)");
        await expect(stated(posted)).resolves.toEqual([
          "worker_restricted",
          10_000,
          6000,
          "current",
        ]);

        const [before, after] = (await versions(posted)).slice(-2);

        const unnamed = (row: unknown) =>
          linesOf(readRow(row).lines).map(({ label: _label, ...line }) => line);

        expect(unnamed(after)).toEqual(unnamed(before));
      }));

    it("leaves issued versions the same when an answer changes later, and the next refund uses the frozen answer", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        await setFund(admin, A.fund, DINNER);
        const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
        await signed(gift, "refund", 1000, "succeeded");
        const issued = await versions(gift);
        await setFund(admin, A.fund, NOT);
        await setLine(admin, gift.donation, 1, LAPTOP);
        await setDefault(admin, null, "non_deductible");
        await expect(versions(gift)).resolves.toEqual(issued);
        await signed(gift, "refund", 1000, "succeeded");
        await expect(stated(gift)).resolves.toEqual([
          "refund",
          8000,
          4000,
          "current",
        ]);
        expect((await versions(gift)).slice(0, 2)).toEqual(issued);

        for (const sql of [
          "update public.gift_receipt_facts set tax_deductible_amount_cents=1 where posted_gift_id=$1",
          "delete from public.gift_receipt_facts where posted_gift_id=$1",
        ]) {
          await expect(attempt(db, sql, [gift.gift])).resolves.toMatchObject({
            ok: false,
          });
        }
      }));

    it("calls a wrong amount inconsistent, on the first version and on a later one", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        await setFund(admin, A.fund, DINNER);
        const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
        await signed(gift, "refund", 1000, "succeeded");

        for (const version of [1, 2]) {
          await db.query("savepoint wrong_amount");
          await rewrite(
            "update public.gift_receipt_facts set tax_deductible_amount_cents=5999 where posted_gift_id=$1 and facts_version=$2",
            [gift.gift, version],
          );
          await expect(decision(gift)).resolves.toBe("inconsistent");
          await db.query("rollback to wrong_amount");
        }

        await expect(decision(gift)).resolves.toBe("current");
      }));
  });

  it("treats a gift posted before the answers were kept exactly as before", () =>
    inTx(db, async () => {
      const { A, admin } = await world();
      const second = await newFund(A);
      const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
      await rewrite(
        `update public.gift_receipt_facts
            set tax_deductible_amount_cents=6000, lines_snapshot=jsonb_build_array((lines_snapshot->0)-'deductibility')
          where posted_gift_id=$1`,
        [gift.gift],
      );
      await setFund(admin, A.fund, NOT);
      await setFund(admin, second, NOT);
      await expect(stated(gift)).resolves.toEqual([
        "initial",
        10_000,
        6000,
        "current",
      ]);
      await expect(receiptOf(admin, gift)).resolves.toMatchObject({
        uses_answers: false,
        is_before_current_answer: false,
      });
      await signed(gift, "refund", 1000, "succeeded");
      await expect(stated(gift)).resolves.toEqual([
        "refund",
        9000,
        5000,
        "current",
      ]);
      await moveTo(admin, gift, 1, second);
      await expect(stated(gift)).resolves.toEqual([
        "correction",
        9000,
        5000,
        "current",
      ]);
      expect((await head(gift)).facts).toEqual([undefined]);
    }));

  it("makes one next version of two corrections at the same time", async () => {
    const right = new Client({ connectionString: ADMIN_URL });
    await right.connect();
    await db.query("begin");
    const { A, B, admin } = await world();

    try {
      const other = await staff(db, A, "admin");
      await setFund(admin, A.fund, DINNER);
      const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
      await db.query("commit");

      const change = async (
        client: Client,
        who: Staff,
        amountCents: number,
      ) => {
        await client.query("begin");

        const result = await asCaller(
          client,
          who,
          "select public.correct_posted_gift($1,0,$2,'amount_correction',$3,'Reviewed amount',true) r",
          [gift.gift, randomUUID(), { amountCents }],
        );

        await client.query("commit");

        return { ok: result.ok, code: result.code };
      };

      const results = await Promise.all([
        change(db, admin, 9000),
        change(right, other, 9000),
      ]);

      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.find((result) => !result.ok)?.code).toBe("40001");
      await expect(versions(gift)).resolves.toHaveLength(2);
      await db.query("begin");
      await expect(stated(gift)).resolves.toEqual([
        "correction",
        9000,
        5000,
        "current",
      ]);
      await db.query("rollback");
    } finally {
      await right.end();
      await removeTwoTenants(db, { A, B });
    }
  });

  describe("who reads it", () => {
    it.each(["finance", "development", "member_care", "admin"] as const)(
      "gives %s staff the receipt's amounts and not its line snapshot",
      (kind) =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
          const reader = await staff(db, A, kind);

          const read = (column: string) =>
            asCaller(
              db,
              reader,
              `select ${column} from public.gift_receipt_facts where posted_gift_id=$1`,
              [gift.gift],
            );

          await expect(
            read("tax_deductible_amount_cents::int cents"),
          ).resolves.toMatchObject({ ok: true, rows: [{ cents: 10_000 }] });
          await expect(read("lines_snapshot")).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
          await role(db, null);
        }),
    );

    it("tells Finance what the current receipt states and whether the answer changed since", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const finance = await staff(db, A, "finance");
        const gift = await paid(A, [{ amount: 10_000 }]);
        await expect(receiptOf(finance, gift)).resolves.toBeNull();
        const posted = await post(admin, gift);

        await expect(receiptOf(finance, posted)).resolves.toMatchObject({
          receipt_number: 1,
          version: 1,
          total_amount: 10_000,
          deductible_amount: 10_000,
          uses_answers: true,
          is_before_current_answer: false,
        });

        for (const [answer, isBefore] of [
          [FULL, true],
          [DINNER, true],
          [null, false],
        ] as const) {
          await setFund(admin, A.fund, answer);
          await expect(receiptOf(finance, posted)).resolves.toMatchObject({
            deductible_amount: 10_000,
            is_before_current_answer: isBefore,
          });
        }

        await setLine(finance, posted.donation, 1, DINNER);
        await expect(receiptOf(finance, posted)).resolves.toMatchObject({
          is_before_current_answer: true,
        });
      }));

    it("sees that a benefit shared by the lines of a fund now belongs to one line", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        await setFund(admin, A.fund, DINNER);

        const gift = await post(
          admin,
          await paid(A, [{ amount: 5000 }, { amount: 5000 }]),
        );

        await expect(receiptOf(admin, gift)).resolves.toMatchObject({
          deductible_amount: 6000,
          is_before_current_answer: false,
        });
        await setLine(admin, gift.donation, 2, DINNER);
        await expect(receiptOf(admin, gift)).resolves.toMatchObject({
          is_before_current_answer: true,
        });
      }));

    it("does not call the same answer from another place a difference", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        await setFund(admin, A.fund, FULL);
        const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
        await setLine(admin, gift.donation, 1, FULL);
        await expect(receiptOf(admin, gift)).resolves.toMatchObject({
          is_before_current_answer: false,
        });
      }));

    it("does not call the same benefit a difference when the gift has one line for the fund", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const second = await newFund(A);
        await setFund(admin, A.fund, DINNER);

        const gift = await post(
          admin,
          await paid(A, [{ amount: 10_000 }, { amount: 5000, fund: second }]),
        );

        await setLine(admin, gift.donation, 1, DINNER);
        await expect(receiptOf(admin, gift)).resolves.toMatchObject({
          is_before_current_answer: false,
        });
      }));

    it("keeps the line snapshot out of every export", async () => {
      const rows = await db.query(
        `select surface::text, visible, exportable from public.field_policies
          where record_type::text='gift_receipt_facts' and field_key='lines_snapshot' and tenant_id is null
            and surface::text in ('mission_control','export') order by 1`,
      );

      expect(rows.rows).toEqual([
        { surface: "export", visible: false, exportable: false },
        { surface: "mission_control", visible: true, exportable: false },
      ]);
    });

    it("compares a corrected line with the answer of the fund it is in now", () =>
      inTx(db, async () => {
        const { A, admin, fee } = await world();
        const second = await newFund(A);
        await setFund(admin, A.fund, DINNER);
        await setFund(admin, second, MUG);

        const gift = await post(
          admin,
          await paid(A, [
            { amount: 10_000 },
            { amount: 300, fund: fee, fee: true },
          ]),
        );

        await moveTo(admin, gift, 1, second);
        await expect(receiptOf(admin, gift)).resolves.toMatchObject({
          version: 2,
          deductible_amount: 8800,
          is_before_current_answer: false,
        });
        await setFund(admin, A.fund, NOT);
        await expect(receiptOf(admin, gift)).resolves.toMatchObject({
          is_before_current_answer: false,
        });
        await setFund(admin, second, NOT);
        await expect(receiptOf(admin, gift)).resolves.toMatchObject({
          is_before_current_answer: true,
        });
      }));
  });
});
