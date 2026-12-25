import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  DEDUCTIBILITY_CASES,
  DINNER,
  FULL,
  LAPTOP,
  NOT,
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
  pidOf,
  blockedBy,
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

import {
  RECEIPT_DISCLOSURE_WORDING,
  receiptLineStatementSchema,
  receiptStatementSentences,
} from "../../../../packages/api/src/receipt-files/disclosure-wording";
import type { DeductibilityAnswer } from "../../../../packages/api/src/receipts/deductibility";

const HASH = "d".repeat(64);

const claimedLines = z.array(
  z.object({
    name: z.string(),
    amount_cents: z.number(),
    statement: receiptLineStatementSchema,
  }),
);

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

const benefit = (quid_pro_quo: string, goods_services_fmv: number) =>
  ({
    deductibility_policy: "has_goods_services",
    goods_services_fmv,
    quid_pro_quo,
  }) satisfies DeductibilityAnswer;

const BANQUET = benefit("A dinner", 6000);
const TABLE = benefit("A table", 15_000);

const nothing = (part = "") =>
  `No goods or services were provided in exchange for your contribution${part}.`;

const notDeductible = (part = "") =>
  `Your contribution${part} is not tax-deductible.`;

const gave = (part: string, what: string, value: string) =>
  `In exchange for your contribution${part}, we gave you the following: ${what}. Our good faith estimate of its total fair market value is ${value}.`;

const describedItem = (part = "") =>
  `You gave the following${part}: A used laptop. This receipt does not state its value.`;

const LIMIT = RECEIPT_DISCLOSURE_WORDING.deductibleLimit;

type NamedLine = [fund: string, amount: number];

interface ChangedGift {
  name: string;
  funds?: Record<string, DeductibilityAnswer>;
  fundsLater?: Record<string, DeductibilityAnswer>;
  given: NamedLine[];
  before?: DeductibilityAnswer[];
  posted: NamedLine[];
  after: DeductibilityAnswer[];
  released?: { deductible: number; sentences: string[] };
}

const RAFFLE_RELEASED = {
  deductible: 40_000,
  sentences: [
    nothing(" of $400.00 to Alpha"),
    notDeductible(" of $200.00 to Raffle"),
  ],
};

const CHANGED_GIFTS: ChangedGift[] = [
  {
    name: "a part in a fund that is not deductible stays so when the rest got nothing in return",
    funds: { Raffle: NOT },
    given: [["Alpha", 60_000]],
    posted: [
      ["Alpha", 40_000],
      ["Raffle", 20_000],
    ],
    after: [FULL],
    released: RAFFLE_RELEASED,
  },
  {
    name: "the same when that fund got its answer after posting",
    fundsLater: { Raffle: NOT },
    given: [["Alpha", 60_000]],
    posted: [
      ["Alpha", 40_000],
      ["Raffle", 20_000],
    ],
    after: [FULL],
    released: RAFFLE_RELEASED,
  },
  {
    name: "the same when the line was answered before posting and is saved again",
    funds: { Raffle: NOT },
    given: [["Alpha", 60_000]],
    before: [FULL],
    posted: [
      ["Alpha", 40_000],
      ["Raffle", 20_000],
    ],
    after: [FULL],
    released: RAFFLE_RELEASED,
  },
  {
    name: "a fund with a benefit of its own keeps it beside the benefit of the line",
    funds: { Gala: TABLE },
    given: [["Alpha", 60_000]],
    posted: [
      ["Alpha", 40_000],
      ["Gala", 20_000],
    ],
    after: [DINNER],
    released: {
      deductible: 41_000,
      sentences: [
        gave(" of $400.00 to Alpha", "A dinner seat", "$40.00"),
        gave(" of $200.00 to Gala", "A table", "$150.00"),
        LIMIT,
      ],
    },
  },
  {
    name: "a fund that says nothing in return keeps it beside a line that is not deductible",
    funds: { Relief: FULL },
    given: [["Alpha", 60_000]],
    posted: [
      ["Alpha", 40_000],
      ["Relief", 20_000],
    ],
    after: [NOT],
    released: {
      deductible: 20_000,
      sentences: [
        nothing(" of $200.00 to Relief"),
        notDeductible(" of $400.00 to Alpha"),
      ],
    },
  },
  {
    name: "a benefit is stated once over two other funds without an answer",
    given: [["Alpha", 60_000]],
    posted: [
      ["Beta", 40_000],
      ["Gamma", 20_000],
    ],
    after: [DINNER],
    released: {
      deductible: 56_000,
      sentences: [gave("", "A dinner seat", "$40.00"), LIMIT],
    },
  },
  ...(
    [
      ["most of the gift moved", 5000, {}],
      ["a small part of the gift moved", 40_000, {}],
      ["it moved to a fund that says nothing in return", 5000, { Well: FULL }],
    ] as const
  ).map(([name, kept, funds]) => ({
    name: `the dinner of the banquet is taken off the whole gift when ${name}`,
    funds,
    given: [["Banquet", 50_000]] satisfies NamedLine[],
    posted: [
      ["Banquet", kept],
      ["Well", 50_000 - kept],
    ] satisfies NamedLine[],
    after: [BANQUET],
    released: {
      deductible: 44_000,
      sentences: [gave("", "A dinner", "$60.00"), LIMIT],
    },
  })),
  {
    name: "two lines merged into one, with one benefit between them",
    given: [
      ["Alpha", 30_000],
      ["Beta", 30_000],
    ],
    posted: [["Gamma", 60_000]],
    after: [FULL, DINNER],
    released: {
      deductible: 56_000,
      sentences: [gave("", "A dinner seat", "$40.00"), LIMIT],
    },
  },
  {
    name: "two lines with other amounts, with one benefit between them",
    given: [
      ["Alpha", 30_000],
      ["Beta", 30_000],
    ],
    posted: [
      ["Alpha", 40_000],
      ["Beta", 20_000],
    ],
    after: [FULL, DINNER],
    released: {
      deductible: 56_000,
      sentences: [gave("", "A dinner seat", "$40.00"), LIMIT],
    },
  },
  {
    name: "two lines merged into one, and nothing in return for either",
    given: [
      ["Alpha", 30_000],
      ["Beta", 30_000],
    ],
    posted: [["Gamma", 60_000]],
    after: [FULL, FULL],
    released: { deductible: 60_000, sentences: [nothing()] },
  },
  {
    name: "a split line takes its own answer, and the untouched line keeps its benefit",
    given: [
      ["Alpha", 30_000],
      ["Beta", 30_000],
    ],
    posted: [
      ["Xray", 10_000],
      ["Yankee", 20_000],
      ["Beta", 30_000],
    ],
    after: [FULL, DINNER],
    released: {
      deductible: 56_000,
      sentences: [
        nothing(" of $100.00 to Xray and $200.00 to Yankee"),
        gave(" of $300.00 to Beta", "A dinner seat", "$40.00"),
        LIMIT,
      ],
    },
  },
  {
    name: "an untouched line stays not deductible beside a split one",
    given: [
      ["Alpha", 30_000],
      ["Beta", 30_000],
    ],
    posted: [
      ["Alpha", 30_000],
      ["Xray", 10_000],
      ["Yankee", 20_000],
    ],
    after: [NOT, FULL],
    released: {
      deductible: 30_000,
      sentences: [
        nothing(" of $100.00 to Xray and $200.00 to Yankee"),
        notDeductible(" of $300.00 to Alpha"),
      ],
    },
  },
  {
    name: "two equal dinners on one merged line are two dinners",
    given: [
      ["Alpha", 30_000],
      ["Beta", 30_000],
    ],
    posted: [["Gamma", 60_000]],
    after: [DINNER, DINNER],
  },
  {
    name: "one merged line cannot be half deductible",
    given: [
      ["Alpha", 30_000],
      ["Beta", 30_000],
    ],
    posted: [["Gamma", 60_000]],
    after: [NOT, FULL],
  },
  {
    name: "no line is left to carry the benefit",
    funds: { Raffle: NOT, Lottery: NOT },
    given: [["Alpha", 60_000]],
    before: [DINNER],
    posted: [
      ["Raffle", 40_000],
      ["Lottery", 20_000],
    ],
    after: [DINNER],
  },
  ...(
    [
      ["not deductible", NOT],
      ["an item", LAPTOP],
    ] as const
  ).map(([name, answer]) => ({
    name: `no line is left to say that the gift is ${name}`,
    funds: { Beta: FULL, Gamma: FULL },
    given: [["Alpha", 60_000]] satisfies NamedLine[],
    before: [answer],
    posted: [
      ["Beta", 40_000],
      ["Gamma", 20_000],
    ] satisfies NamedLine[],
    after: [answer],
  })),
  {
    name: "no line has to say that the gift got nothing in return",
    funds: { Beta: NOT, Gamma: FULL },
    given: [["Alpha", 60_000]],
    before: [FULL],
    posted: [
      ["Beta", 40_000],
      ["Gamma", 20_000],
    ],
    after: [FULL],
    released: {
      deductible: 20_000,
      sentences: [
        nothing(" of $200.00 to Gamma"),
        notDeductible(" of $400.00 to Beta"),
      ],
    },
  },
  {
    name: "one item split into two funds is one item",
    given: [["Alpha", 60_000]],
    posted: [
      ["Beta", 40_000],
      ["Gamma", 20_000],
    ],
    after: [LAPTOP],
    released: { deductible: 0, sentences: [describedItem()] },
  },
  {
    name: "one split item beside an untouched line is one item",
    given: [
      ["Alpha", 30_000],
      ["Beta", 30_000],
    ],
    posted: [
      ["Xray", 10_000],
      ["Yankee", 20_000],
      ["Beta", 30_000],
    ],
    after: [LAPTOP, FULL],
    released: {
      deductible: 30_000,
      sentences: [
        nothing(" of $300.00 to Beta"),
        describedItem(" to Xray and Yankee"),
      ],
    },
  },
  {
    name: "two equal items on one merged line are two items",
    given: [
      ["Alpha", 30_000],
      ["Beta", 30_000],
    ],
    posted: [["Gamma", 60_000]],
    after: [LAPTOP, LAPTOP],
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

function linesOf(value: unknown) {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected an array");
  }

  return readRows(value);
}

describe.skipIf(!ADMIN_URL)(
  "AL-578: a receipt says what the donor received, or waits for the answer",
  () => {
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
                  tax_deductible_amount_cents::int deductible, lines_snapshot lines, md5(f::text) bytes,
                  disclosure, dating_fact_id, dating_fact_revision, dating_fact_source_digest digest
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
          await db.query(
            "select * from private.current_receipt_source($1,$2)",
            [gift.side.tenant, gift.gift],
          )
        ).rows[0],
      ).decision;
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
      id = (kind === "refund" ? "re_" : "dp_") +
        randomUUID().replaceAll("-", ""),
    ) {
      const refundType =
        status === "failed" ? "refund.failed" : "refund.updated";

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

      const taken = await claimEvent(db, event.id);
      await asService("select public.defer_payment_event($1,$2) r", [
        event.id,
        taken.attempt,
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
      action:
        | "amount_correction"
        | "fund_correction"
        | "designation_correction",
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

    async function moveTo(
      who: Staff,
      gift: Posted,
      line: number,
      fund: string,
    ) {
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

    async function waits(gift: Posted) {
      return (await versions(gift)).map((row) => [
        row.fact_reason,
        row.disclosure,
      ]);
    }

    async function files(gift: Posted) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `select f.facts_version version, r.template_version template, r.status
             from public.gift_receipt_files r join public.gift_receipt_facts f on f.id=r.facts_id
            where f.posted_gift_id=$1 order by 1`,
            [gift.gift],
          )
        ).rows,
      ).map((row) => [row.version, row.template, row.status]);
    }

    async function claimed(gift: Posted, highest = 4) {
      for (;;) {
        const batch = await asService(
          "select public.gift_receipt_file_claim(25,$1,'{}'::uuid[]) r",
          [highest],
        );

        const rows = linesOf(batch.rows);

        const mine = rows.find(
          (row) =>
            readRow(row.facts).donor_legal_name === "Ada Giver" &&
            row.tenant_id === gift.side.tenant,
        );

        if (mine || rows.length === 0) {
          return mine;
        }
      }
    }

    async function finished(file: ReturnType<typeof readRow> | undefined) {
      const row = readRow(file);

      await role(db, null);
      await db.query(
        `insert into storage.objects (bucket_id, name, metadata)
       select 'gift-files', $1::text, jsonb_build_object('size', 1000, 'receiptProjection', p.expected_digests[1])
         from public.gift_receipt_files r join public.gift_receipt_facts f on f.id=r.facts_id,
              private.receipt_file_projection_proof(f.tenant_id, f.lines_snapshot) p
        where r.id=$2 and not exists (select 1 from storage.objects where bucket_id='gift-files' and name=$1::text)`,
        [row.storage_key, row.id],
      );

      return await asService(
        "select public.gift_receipt_file_finish($1,$2,$3,1000) r",
        [row.id, row.claim_token, HASH],
      );
    }

    async function issued(gift: Posted) {
      const file = await claimed(gift);
      await finished(file);

      return readRow(file);
    }

    async function mails(gift: Posted) {
      await role(db, null);
      await db.query(
        "update private.receipt_reissues set mail_disposition=null where posted_gift_id=$1 and mail_disposition='held'",
        [gift.gift],
      );

      const due = readRow(
        (await db.query("select private.due_receipt_targets(500) r")).rows[0],
      ).r;

      return linesOf(due)
        .filter((row) => row.posted_gift_id === gift.gift)
        .map((row) => [row.mail_reason, row.facts_version]);
    }

    async function projection(gift: Posted) {
      await role(db, null);

      const row = readRow(
        (
          await db.query(
            "select * from private.current_receipt_file_projection($1,$2)",
            [gift.side.tenant, gift.gift],
          )
        ).rows[0],
      );

      return [row.file_state, row.pending_reason, row.facts_version];
    }

    async function work(gift: Posted) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `select a.status item, a.urgency, a.summary, a.details, t.status task, t.title, t.description,
                  (select jsonb_agg(jsonb_build_array(l.record_type,l.record_id,l.relationship))
                     from public.mission_control_task_links l where l.task_id=t.id) links
             from public.mission_control_attention_items a join public.mission_control_tasks t on t.id=a.task_id
            where a.dedupe_key=$1`,
            [`receipt-answer:${gift.gift}`],
          )
        ).rows,
      );
    }

    const status = async (gift: Posted) =>
      (await work(gift)).map((row) => [row.item, row.task]);

    async function sentences(file: ReturnType<typeof readRow> | undefined) {
      return receiptStatementSentences(
        claimedLines.parse(file?.lines).map((line) => ({
          name: line.name,
          amountCents: line.amount_cents,
          statement: line.statement,
        })),
        dollars,
      );
    }

    async function changedGift(
      side: Side,
      who: Staff,
      item: Pick<ChangedGift, "funds" | "given" | "before" | "posted">,
    ) {
      const funds: Record<string, string> = {};

      const fundId = async (name: string) =>
        (funds[name] ??= await newFund(side, name));

      for (const [name, answer] of Object.entries(item.funds ?? {})) {
        await setFund(who, await fundId(name), answer);
      }

      const given: Line[] = [];

      for (const [name, amount] of item.given) {
        given.push({ amount, fund: await fundId(name) });
      }

      const gift = await paid(side, given);

      for (const [index, answer] of (item.before ?? []).entries()) {
        await setLine(who, gift.donation, index + 1, answer);
      }

      const lines: JsonObject[] = [];

      for (const [name, amount] of item.posted) {
        lines.push({ fund_id: await fundId(name), amount });
      }

      await review(who, gift, lines);

      return { posted: await post(who, gift), fundId };
    }

    describe("what waits", () => {
      it.each([
        ["24,999 cents without an answer", [{ amount: 24_999 }], "stated"],
        ["25,000 cents without an answer", [{ amount: 25_000 }], "waiting"],
        [
          "two lines that reach 25,000 cents together",
          [{ amount: 12_500 }, { amount: 12_500 }],
          "waiting",
        ],
      ])("%s", (_name, lines, disclosure) =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, lines));
          await expect(waits(gift)).resolves.toEqual([["initial", disclosure]]);
        }),
      );

      it.each([
        ["fully deductible", FULL],
        ["not deductible", NOT],
        ["a benefit", DINNER],
        ["a gift in kind", LAPTOP],
      ])(
        "never waits for a large gift that has an answer: %s",
        (_name, answer) =>
          inTx(db, async () => {
            const { A, admin } = await world();
            await setFund(admin, A.fund, answer);
            const gift = await post(admin, await paid(A, [{ amount: 90_000 }]));
            await expect(waits(gift)).resolves.toEqual([["initial", "stated"]]);
            await expect(work(gift)).resolves.toEqual([]);
          }),
      );

      it.each([
        ["leaves less than 250 dollars", 10_001, "stated"],
        ["leaves 250 dollars", 10_000, "waiting"],
      ])(
        "measures what is left after a confirmed line that is not deductible: it %s",
        (_name, taken, disclosure) =>
          inTx(db, async () => {
            const { A, admin } = await world();
            const raffle = await newFund(A, "Raffle");
            await setFund(admin, raffle, NOT);

            const gift = await post(
              admin,
              await paid(A, [
                { amount: 35_000 - taken },
                { amount: taken, fund: raffle },
              ]),
            );

            await expect(waits(gift)).resolves.toEqual([
              ["initial", disclosure],
            ]);
          }),
      );

      it.each([
        [18_999, "stated"],
        [19_000, "waiting"],
      ])(
        "counts what is left after a benefit: 100 dollars less a dinner of 40, and %i cents without an answer",
        (open, disclosure) =>
          inTx(db, async () => {
            const { A, admin } = await world();
            const banquet = await newFund(A, "Banquet");
            await setFund(admin, banquet, DINNER);

            const gift = await post(
              admin,
              await paid(A, [
                { amount: 10_000, fund: banquet },
                { amount: open },
              ]),
            );

            await expect(waits(gift)).resolves.toEqual([
              ["initial", disclosure],
            ]);
          }),
      );

      it("counts a covered fee, and never asks about it", () =>
        inTx(db, async () => {
          const { A, admin, fee } = await world();

          const lines = [
            { amount: 24_900 },
            { amount: 100, fund: fee, fee: true },
          ];

          const open = await post(admin, await paid(A, lines));
          await expect(waits(open)).resolves.toEqual([["initial", "waiting"]]);
          await setFund(admin, A.fund, FULL);
          const answered = await post(admin, await paid(A, lines));
          await expect(waits(answered)).resolves.toEqual([
            ["initial", "stated"],
          ]);
        }));

      it("never makes a receipt of an issuer outside the United States wait", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          await db.query(
            "alter table public.legal_entities drop constraint legal_entities_country_code_check",
          );
          await db.query(
            "update public.legal_entities set country_code='CA' where id=$1",
            [A.entity],
          );
          const gift = await post(admin, await paid(A, [{ amount: 90_000 }]));
          await expect(waits(gift)).resolves.toEqual([]);
          await expect(work(gift)).resolves.toEqual([]);

          const { rows } = await db.query(
            `select private.receipt_disclosure('CA','cad','initial',90000,$1::jsonb,true) abroad,
                    private.receipt_disclosure('US','cad','initial',1000,jsonb_set($1::jsonb,'{0,amount_cents}','1000'),false) other_currency`,
            [
              JSON.stringify([
                {
                  line_number: 1,
                  fund_id: A.fund,
                  amount_cents: 90_000,
                  is_fee_cover: false,
                  deductibility: {
                    source: "built_in",
                    answer: FULL,
                    is_confirmed: false,
                  },
                },
              ]),
            ],
          );

          expect(rows).toEqual([{ abroad: "none", other_currency: "waiting" }]);
        }));
    });

    describe("while it waits", () => {
      it("has no document and no mail, and the gift, its posting and its lines are there", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          await expect(files(gift)).resolves.toEqual([]);
          await expect(claimed(gift)).resolves.toBeUndefined();
          await expect(files(gift)).resolves.toEqual([]);
          await expect(mails(gift)).resolves.toEqual([]);
          await expect(projection(gift)).resolves.toEqual([
            "pending",
            "awaiting_answer",
            1,
          ]);
          await expect(decision(gift)).resolves.toBe("current");
          await expect(receiptOf(admin, gift)).resolves.toMatchObject({
            is_waiting: true,
            states_answers: false,
          });

          const { rows } = await db.query(
            "select sum(amount)::int cents from public.posted_gift_lines where posted_gift_id=$1",
            [gift.gift],
          );

          expect(rows).toEqual([{ cents: 30_000 }]);
        }));

      it("gives Finance one piece of work, without an amount or an answer in it", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const second = await newFund(A);
          await setFund(admin, second, DINNER);

          const gift = await post(
            admin,
            await paid(A, [{ amount: 30_000 }, { amount: 9999, fund: second }]),
          );

          const [item, ...others] = await work(gift);
          expect(others).toEqual([]);
          expect(item).toMatchObject({
            item: "open",
            task: "open",
            urgency: "high",
            details: { contributionId: gift.donation },
            links: [["contribution", gift.donation, "receipt_answer_missing"]],
          });
          expect(
            JSON.stringify(item).replaceAll(gift.donation, "the gift"),
          ).not.toMatch(/dinner|300|399|99\.99|\$|Ada/i);
        }));

      it.each([
        ["admin", 1],
        ["finance", 1],
        ["development", 0],
        ["member_care", 0],
      ] as const)("shows %s staff %i pieces of that work", (kind, count) =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          const reader = await staff(db, A, kind);

          const read = await asCaller(
            db,
            reader,
            "select id from public.mission_control_attention_items where dedupe_key=$1",
            [`receipt-answer:${gift.gift}`],
          );

          expect(read.ok, read.message).toBe(true);
          expect(read.rows).toHaveLength(count);
          await role(db, null);
        }),
      );

      it("shows no other organization that work", () =>
        inTx(db, async () => {
          const { A, B, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          const stranger = await staff(db, B, "admin");

          const read = await asCaller(
            db,
            stranger,
            "select id from public.mission_control_attention_items where dedupe_key=$1",
            [`receipt-answer:${gift.gift}`],
          );

          expect(read.rows).toEqual([]);
          await role(db, null);
        }));
    });

    describe("the answer lets it go", () => {
      it.each([
        ["nothing in return", FULL, 30_000],
        ["a benefit", DINNER, 26_000],
        ["not deductible", NOT, 0],
        ["in kind", LAPTOP, 0],
      ])("%s", (_name, answer, deductible) =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const finance = await staff(db, A, "finance");
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          const [before] = await versions(gift);
          await setLine(finance, gift.donation, 1, answer);

          await expect(waits(gift)).resolves.toEqual([
            ["initial", "waiting"],
            ["correction", "stated"],
          ]);
          await expect(head(gift)).resolves.toMatchObject({
            total: 30_000,
            deductible,
          });
          expect((await versions(gift))[0]).toEqual(before);
          await expect(files(gift)).resolves.toEqual([[2, 4, "pending"]]);
          await expect(status(gift)).resolves.toEqual([
            ["resolved", "completed"],
          ]);
          await expect(receiptOf(finance, gift)).resolves.toMatchObject({
            is_waiting: false,
            states_answers: true,
            is_before_current_answer: false,
          });
          const file = await issued(gift);
          expect(file.follows_a_receipt).toBe(false);
          await expect(mails(gift)).resolves.toEqual([["first", 2]]);
        }),
      );

      it("waits on until the last open line has its answer", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const second = await newFund(A);

          const gift = await post(
            admin,
            await paid(A, [
              { amount: 30_000 },
              { amount: 30_000, fund: second },
            ]),
          );

          await setLine(admin, gift.donation, 1, DINNER);
          await expect(waits(gift)).resolves.toEqual([["initial", "waiting"]]);
          await expect(status(gift)).resolves.toEqual([["open", "open"]]);
          await setLine(admin, gift.donation, 2, FULL);
          await expect(waits(gift)).resolves.toEqual([
            ["initial", "waiting"],
            ["correction", "stated"],
          ]);
          await expect(head(gift)).resolves.toMatchObject({
            deductible: 56_000,
          });
        }));

      it("takes a changed answer until the document exists, and never after", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          await setLine(admin, gift.donation, 1, FULL);
          await setLine(admin, gift.donation, 1, DINNER);
          await expect(head(gift)).resolves.toMatchObject({
            deductible: 26_000,
          });
          await expect(files(gift)).resolves.toEqual([
            [2, 4, "pending"],
            [3, 4, "pending"],
          ]);
          const file = await issued(gift);
          expect(readRow(file.facts).facts_version).toBe(3);
          const issuedVersions = await versions(gift);
          await setLine(admin, gift.donation, 1, NOT);
          await setFund(admin, A.fund, NOT);
          await db.query("select private.release_answered_receipts(200)");
          await expect(versions(gift)).resolves.toEqual(issuedVersions);
          await expect(receiptOf(admin, gift)).resolves.toMatchObject({
            is_before_current_answer: true,
          });
          expect(
            (await files(gift)).filter((entry) => entry[2] === "ready"),
          ).toEqual([[3, 4, "ready"]]);
        }));

      it("waits again when staff take the answer back before the document exists", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          await setLine(admin, gift.donation, 1, FULL);
          await setLine(admin, gift.donation, 1, null);
          await expect(waits(gift)).resolves.toEqual([
            ["initial", "waiting"],
            ["correction", "stated"],
            ["correction", "waiting"],
          ]);
          await expect(claimed(gift)).resolves.toBeUndefined();
          await expect(work(gift)).resolves.toMatchObject([
            { item: "open", task: "open" },
          ]);
          await setLine(admin, gift.donation, 1, DINNER);
          await expect(status(gift)).resolves.toEqual([
            ["resolved", "completed"],
          ]);
        }));

      it.each(["fund", "legal entity", "organization"])(
        "takes the answer staff give to the %s, at the next run of the receipt job, also while files are off",
        (place) =>
          inTx(db, async () => {
            const { A, admin } = await world();
            const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
            await asService("select public.gift_receipt_file_hold() r", []);
            await expect(waits(gift)).resolves.toEqual([
              ["initial", "waiting"],
            ]);

            await (place === "fund"
              ? setFund(admin, A.fund, DINNER)
              : setDefault(
                  admin,
                  place === "organization" ? null : A.entity,
                  "fully_deductible",
                ));

            await asService("select public.gift_receipt_file_hold() r", []);
            await expect(waits(gift)).resolves.toEqual([
              ["initial", "waiting"],
              ["correction", "stated"],
            ]);
            await expect(status(gift)).resolves.toEqual([
              ["resolved", "completed"],
            ]);
          }),
      );

      it("never takes another organization's answer", () =>
        inTx(db, async () => {
          const { A, B, admin } = await world();
          const stranger = await staff(db, B, "admin");
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          await setFund(stranger, B.fund, FULL);
          await setDefault(stranger, B.entity, "fully_deductible");
          await setDefault(stranger, null, "fully_deductible");
          await asService("select public.gift_receipt_file_hold() r", []);
          await expect(waits(gift)).resolves.toEqual([["initial", "waiting"]]);
        }));

      it("speaks for the whole gift when staff split the line before posting", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const second = await newFund(A);
          const third = await newFund(A, "Third fund");
          const gift = await paid(A, [{ amount: 60_000 }]);
          await setLine(admin, gift.donation, 1, NOT);
          await review(admin, gift, [
            { fund_id: second, amount: 40_000 },
            { fund_id: third, amount: 20_000 },
          ]);
          const posted = await post(admin, gift);
          await expect(waits(posted)).resolves.toEqual([
            ["initial", "waiting"],
          ]);
          await setLine(admin, gift.donation, 1, FULL);
          await expect(head(posted)).resolves.toMatchObject({
            deductible: 60_000,
          });
          await expect(waits(posted)).resolves.toEqual([
            ["initial", "waiting"],
            ["correction", "stated"],
          ]);
          await expect(receiptOf(admin, posted)).resolves.toMatchObject({
            leaves_out_an_answer: false,
            is_before_current_answer: false,
          });
        }));
    });

    describe("a gift whose lines were changed before posting", () => {
      it.each(CHANGED_GIFTS)("$name", (item) =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const { posted, fundId } = await changedGift(A, admin, item);
          await expect(waits(posted)).resolves.toEqual([
            ["initial", "waiting"],
          ]);

          for (const [name, answer] of Object.entries(item.fundsLater ?? {})) {
            await setFund(admin, await fundId(name), answer);
          }

          for (const [index, answer] of item.after.entries()) {
            await setLine(admin, posted.donation, index + 1, answer);
          }

          const { released } = item;
          const file = await claimed(posted);
          await expect(waits(posted)).resolves.toEqual([
            ["initial", "waiting"],
            ...(released ? [["correction", "stated"]] : []),
          ]);
          expect(file ? await sentences(file) : null).toEqual(
            released?.sentences ?? null,
          );
          expect(
            (await versions(posted))
              .filter((version) => version.disclosure === "stated")
              .map((version) => version.deductible),
          ).toEqual(released ? [released.deductible] : []);
          await expect(receiptOf(admin, posted)).resolves.toMatchObject({
            is_waiting: !released,
            leaves_out_an_answer: !released,
          });
          expect(
            released
              ? readRow(await receiptOf(admin, posted)).is_before_current_answer
              : false,
          ).toBe(false);
        }),
      );

      const SPLIT = {
        given: [["Banquet", 50_000]],
        posted: [
          ["Banquet", 5000],
          ["Well", 45_000],
        ],
      } satisfies Pick<ChangedGift, "given" | "posted">;

      it("keeps one benefit through a refund and a correction", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const { posted, fundId } = await changedGift(A, admin, SPLIT);
          await setLine(admin, posted.donation, 1, BANQUET);
          await issued(posted);
          await signed(posted, "refund", 10_000, "succeeded");
          await expect(head(posted)).resolves.toMatchObject({
            reason: "refund",
            total: 40_000,
            deductible: 34_000,
          });
          await expect(sentences(await issued(posted))).resolves.toEqual([
            gave("", "A dinner", "$60.00"),
            LIMIT,
          ]);
          await moveTo(admin, posted, 2, await fundId("Xray"));
          await expect(head(posted)).resolves.toMatchObject({
            reason: "correction",
            total: 40_000,
            deductible: 34_000,
          });
          await expect(sentences(await issued(posted))).resolves.toEqual([
            gave("", "A dinner", "$60.00"),
            LIMIT,
          ]);
          await expect(decision(posted)).resolves.toBe("current");
        }));

      it("names one split item once after a refund too", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const { posted } = await changedGift(A, admin, SPLIT);
          await setLine(admin, posted.donation, 1, LAPTOP);
          await issued(posted);
          await signed(posted, "refund", 10_000, "succeeded");
          await expect(head(posted)).resolves.toMatchObject({
            reason: "refund",
            deductible: 0,
          });
          await expect(sentences(await issued(posted))).resolves.toEqual([
            describedItem(),
          ]);
        }));

      it("names two items the donor gave twice, also with the same description", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const second = await newFund(A);

          const gift = await paid(A, [
            { amount: 30_000, fund: await newFund(A, "Alpha") },
            { amount: 30_000, fund: second },
          ]);

          await setLine(admin, gift.donation, 1, LAPTOP);
          await setLine(admin, gift.donation, 2, LAPTOP);
          const posted = await post(admin, gift);
          await expect(sentences(await claimed(posted))).resolves.toEqual([
            describedItem(" to Alpha"),
            describedItem(" to Second fund"),
          ]);
        }));

      it("takes the last of two answers, and says after the document that a later one differs", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const { posted } = await changedGift(A, admin, SPLIT);
          await setLine(admin, posted.donation, 1, BANQUET);
          await setLine(admin, posted.donation, 1, DINNER);
          await expect(head(posted)).resolves.toMatchObject({
            deductible: 46_000,
          });
          await expect(sentences(await issued(posted))).resolves.toEqual([
            gave("", "A dinner seat", "$40.00"),
            LIMIT,
          ]);
          await expect(receiptOf(admin, posted)).resolves.toMatchObject({
            is_before_current_answer: false,
          });
          await setLine(admin, posted.donation, 1, FULL);
          await expect(head(posted)).resolves.toMatchObject({
            deductible: 46_000,
          });
          await expect(receiptOf(admin, posted)).resolves.toMatchObject({
            is_before_current_answer: true,
          });
        }));

      it("is released when staff put everything the donor received on one line", () =>
        inTx(db, async () => {
          const { A, admin } = await world();

          const { posted } = await changedGift(A, admin, {
            given: [
              ["Alpha", 30_000],
              ["Beta", 30_000],
            ],
            before: [DINNER, DINNER],
            posted: [["Gamma", 60_000]],
          });

          await setLine(
            admin,
            posted.donation,
            1,
            benefit("Two dinner seats", 8000),
          );
          await expect(waits(posted)).resolves.toEqual([
            ["initial", "waiting"],
          ]);
          await setLine(admin, posted.donation, 2, FULL);
          await expect(head(posted)).resolves.toMatchObject({
            deductible: 52_000,
          });
          await expect(sentences(await claimed(posted))).resolves.toEqual([
            gave("", "Two dinner seats", "$80.00"),
            LIMIT,
          ]);
        }));

      it("keeps a receipt that never waited as it was when the line is answered after posting", () =>
        inTx(db, async () => {
          const { A, admin } = await world();

          const { posted } = await changedGift(A, admin, {
            funds: { Raffle: NOT, Lottery: NOT },
            given: [["Alpha", 60_000]],
            posted: [
              ["Raffle", 40_000],
              ["Lottery", 20_000],
            ],
          });

          await setLine(admin, posted.donation, 1, DINNER);
          await expect(waits(posted)).resolves.toEqual([["initial", "stated"]]);
          await expect(head(posted)).resolves.toMatchObject({ deductible: 0 });
        }));

      const SMALL = {
        given: [["Banquet", 20_000]],
        before: [BANQUET],
      } satisfies Pick<ChangedGift, "given" | "before">;

      it.each([
        ["its own fund and another", "Banquet"],
        ["two other funds", "Well"],
      ])(
        "waits also under 250 dollars when a known benefit has no line, split into %s",
        (_name, first) =>
          inTx(db, async () => {
            const { A, admin } = await world();

            const { posted } = await changedGift(A, admin, {
              ...SMALL,
              posted: [
                [first, 10_000],
                ["Xray", 10_000],
              ],
            });

            await asService("select public.gift_receipt_file_hold() r", []);
            await expect(waits(posted)).resolves.toEqual([
              ["initial", "waiting"],
            ]);
            await expect(status(posted)).resolves.toEqual([["open", "open"]]);
            await setLine(admin, posted.donation, 1, BANQUET);
            await expect(waits(posted)).resolves.toEqual([
              ["initial", "waiting"],
              ["correction", "stated"],
            ]);
            await expect(head(posted)).resolves.toMatchObject({
              deductible: 14_000,
            });
            await expect(sentences(await claimed(posted))).resolves.toEqual([
              gave("", "A dinner", "$60.00"),
              LIMIT,
            ]);
          }),
      );

      it("does not wait under 250 dollars when the changed line got nothing in return", () =>
        inTx(db, async () => {
          const { A, admin } = await world();

          const { posted } = await changedGift(A, admin, {
            given: SMALL.given,
            before: [FULL],
            posted: [
              ["Well", 10_000],
              ["Xray", 10_000],
            ],
          });

          await expect(waits(posted)).resolves.toEqual([["initial", "stated"]]);
        }));

      it("does not wait under 250 dollars without any answer, also after a refund", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 20_000 }]));
          await signed(gift, "refund", 5000, "succeeded");
          await expect(waits(gift)).resolves.toEqual([
            ["initial", "stated"],
            ["refund", "stated"],
          ]);
        }));

      it("still waits when a refund leaves less than 250 dollars of a gift with a known benefit", () =>
        inTx(db, async () => {
          const { A, admin } = await world();

          const { posted } = await changedGift(A, admin, {
            ...SPLIT,
            before: [BANQUET],
          });

          await signed(posted, "refund", 30_000, "succeeded");
          await expect(waits(posted)).resolves.toEqual([
            ["initial", "waiting"],
            ["refund", "waiting"],
          ]);
        }));

      it("waits again under 250 dollars when a new answer leaves the benefit without a line", () =>
        inTx(db, async () => {
          const { A, admin } = await world();

          const { posted } = await changedGift(A, admin, {
            given: [
              ["Alpha", 10_000],
              ["Beta", 10_000],
            ],
            before: [FULL, DINNER],
            posted: [["Gamma", 20_000]],
          });

          await setLine(admin, posted.donation, 1, FULL);
          await setLine(admin, posted.donation, 1, NOT);
          await expect(waits(posted)).resolves.toEqual([
            ["initial", "waiting"],
            ["correction", "stated"],
            ["correction", "waiting"],
          ]);
        }));
    });

    describe("the receipt job", () => {
      it("looks at a waiting gift only when an answer is there", () =>
        inTx(db, async () => {
          const { A, B, admin } = await world();
          const stranger = await staff(db, B, "admin");
          const second = await newFund(A);

          for (const side of [A, A, B]) {
            const who = side === A ? admin : stranger;
            await command(
              who,
              "select public.set_contribution_approval_policy('one_approver','{}','{}','Reviewed test policy',true) r",
              [],
            );
            await post(who, await paid(side, [{ amount: 30_000 }]));
          }

          const answered = await post(
            admin,
            await paid(A, [{ amount: 30_000, fund: second }]),
          );

          const looks = async () => {
            const before = await calls();
            await asService("select public.gift_receipt_file_hold() r", []);

            return (await calls()) - before;
          };

          const calls = async () => {
            await role(db, null);

            return readInteger(
              readRow(
                (
                  await db.query(
                    "select coalesce(sum(calls),0)::int n from pg_stat_xact_user_functions where funcname='deductibility_in_force'",
                  )
                ).rows[0],
              ).n,
            );
          };

          await role(db, null);
          await db.query("set local track_functions='all'");
          await expect(looks()).resolves.toBe(0);
          await setFund(admin, second, FULL);
          await expect(looks()).resolves.toBeGreaterThan(0);
          await expect(waits(answered)).resolves.toEqual([
            ["initial", "waiting"],
            ["correction", "stated"],
          ]);
          await expect(looks()).resolves.toBe(0);
        }));
    });

    describe("the statement the worker gets", () => {
      it("is what the version keeps, not what the fund says now", () =>
        inTx(db, async () => {
          const { A, admin, fee } = await world();
          const second = await newFund(A);
          await setFund(admin, A.fund, DINNER);

          const gift = await paid(A, [
            { amount: 10_000 },
            { amount: 5000, fund: second },
            { amount: 300, fund: fee, fee: true },
          ]);

          await setLine(admin, gift.donation, 2, LAPTOP);
          const posted = await post(admin, gift);
          await setFund(admin, A.fund, FULL);
          const file = await issued(posted);
          expect(file.template_version).toBe(3);
          expect(linesOf(file.lines).map((line) => line.statement)).toEqual([
            {
              source: "fund",
              holder: `fund:${A.fund}`,
              policy: "has_goods_services",
              value_cents: 4000,
              received: "A dinner seat",
              item: null,
              is_confirmed: true,
            },
            {
              source: "line",
              holder: "line:2",
              policy: "in_kind",
              value_cents: null,
              received: null,
              item: "A used laptop",
              is_confirmed: true,
            },
            expect.objectContaining({ source: "fee_cover" }),
          ]);
        }));

      it("is not handed to a release that knows only the first two layouts", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 10_000 }]));
          await expect(claimed(gift, 2)).resolves.toBeUndefined();
          await expect(files(gift)).resolves.toEqual([[1, 3, "pending"]]);
          await expect(claimed(gift)).resolves.toMatchObject({
            template_version: 3,
          });
        }));

      it.each(DEDUCTIBILITY_CASES)(
        "adds up with the shared rule: $name",
        (item) =>
          inTx(db, async () => {
            const { A, admin, fee } = await world();
            const funds = { first: A.fund, second: await newFund(A) };

            if (item.funds?.first) {
              await setFund(admin, funds.first, item.funds.first);
            }

            if (item.funds?.second) {
              await setFund(admin, funds.second, item.funds.second);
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
            const [version] = await versions(posted);
            const file = await claimed(posted);
            expect(
              linesOf(file?.lines).map((line) => {
                const statement = readRow(line.statement);

                return [
                  statement.policy,
                  statement.value_cents,
                  statement.is_confirmed,
                ];
              }),
            ).toEqual(
              linesOf(version?.lines).map((line) => {
                const kept = readRow(line.deductibility);

                return [
                  kept.deductibility_policy ?? null,
                  kept.goods_services_fmv,
                  kept.is_confirmed,
                ];
              }),
            );
          }),
      );
    });

    describe("later versions", () => {
      it("keeps the statement after a refund", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          await setFund(admin, A.fund, DINNER);
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          await issued(gift);
          await signed(gift, "refund", 10_000, "succeeded");
          await expect(waits(gift)).resolves.toEqual([
            ["initial", "stated"],
            ["refund", "stated"],
          ]);
          const file = await issued(gift);
          expect(file).toMatchObject({
            template_version: 4,
            follows_a_receipt: true,
          });
          expect(readRow(linesOf(file.lines)[0]?.statement).value_cents).toBe(
            4000,
          );
        }));

      it("still waits after a refund that leaves 250 dollars, and not when less is left", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 40_000 }]));
          await signed(gift, "refund", 15_000, "succeeded");
          await expect(status(gift)).resolves.toEqual([["open", "open"]]);
          await signed(gift, "refund", 1, "succeeded");
          await expect(waits(gift)).resolves.toEqual([
            ["initial", "waiting"],
            ["refund", "waiting"],
            ["refund", "stated"],
          ]);
          await expect(status(gift)).resolves.toEqual([
            ["resolved", "completed"],
          ]);
        }));

      it("stops waiting at a lost dispute, and waits again when it is won", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          const dispute = await signed(gift, "dispute", 30_000, "lost");
          await expect(status(gift)).resolves.toEqual([
            ["resolved", "completed"],
          ]);
          await setLine(admin, gift.donation, 1, DINNER);
          await expect(waits(gift)).resolves.toEqual([
            ["initial", "waiting"],
            ["void", "none"],
          ]);
          await signed(gift, "dispute", 30_000, "won", dispute);
          await asService("select public.gift_receipt_file_hold() r", []);
          await expect(head(gift)).resolves.toMatchObject({
            total: 30_000,
            deductible: 26_000,
          });
          await expect(status(gift)).resolves.toEqual([
            ["resolved", "completed"],
          ]);
          await expect(claimed(gift)).resolves.toMatchObject({
            template_version: 4,
            follows_a_receipt: false,
          });
        }));

      it("waits when a correction raises an unanswered gift to 250 dollars, and calls the next one a corrected receipt", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 20_000 }]));
          await issued(gift);
          await correct(admin, gift, "amount_correction", {
            amountCents: 30_000,
          });
          await expect(waits(gift)).resolves.toEqual([
            ["initial", "stated"],
            ["correction", "waiting"],
          ]);
          await expect(projection(gift)).resolves.toEqual([
            "pending",
            "awaiting_answer",
            2,
          ]);
          await setLine(admin, gift.donation, 1, FULL);
          await expect(claimed(gift)).resolves.toMatchObject({
            template_version: 4,
            follows_a_receipt: true,
          });
        }));

      it("waits after a correction into a fund without an answer, and takes the answer that fund gets", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const second = await newFund(A);
          await setFund(admin, A.fund, FULL);
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          await issued(gift);
          await moveTo(admin, gift, 1, second);
          await expect(status(gift)).resolves.toEqual([["open", "open"]]);
          await setFund(admin, second, DINNER);
          await asService("select public.gift_receipt_file_hold() r", []);
          await expect(head(gift)).resolves.toMatchObject({
            deductible: 26_000,
          });
        }));

      it("takes the answer on the line after a correction into a fund without an answer", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const second = await newFund(A);
          await setFund(admin, A.fund, FULL);
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          await moveTo(admin, gift, 1, second);
          await expect(receiptOf(admin, gift)).resolves.toMatchObject({
            is_waiting: true,
            leaves_out_an_answer: false,
          });
          await setLine(admin, gift.donation, 1, DINNER);
          await expect(head(gift)).resolves.toMatchObject({
            deductible: 26_000,
          });
          await expect(receiptOf(admin, gift)).resolves.toMatchObject({
            is_waiting: false,
          });
        }));

      it("keeps the wait and the statement when a worker becomes restricted", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const missionary = await worker(db, A, "standard");

          const gift = await post(
            admin,
            await paid(A, [{ amount: 30_000, missionary }]),
          );

          await db.query(
            "update public.parties set security_level='restricted', public_alias='Partner' where id=(select party_id from public.missionaries where id=$1)",
            [missionary],
          );
          await db.query("select private.process_receipt_reissues(200)");
          await expect(waits(gift)).resolves.toEqual([
            ["initial", "waiting"],
            ["worker_restricted", "waiting"],
          ]);
          await setLine(admin, gift.donation, 1, DINNER);
          await expect(claimed(gift)).resolves.toMatchObject({
            template_version: 4,
            lines: [{ statement: { received: "A dinner seat" } }],
          });
        }));

      it("keeps a gift from before this change as it was", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 20_000 }]));
          await rewrite(
            "update public.gift_receipt_facts set disclosure='older' where posted_gift_id=$1",
            [gift.gift],
          );
          await correct(admin, gift, "amount_correction", {
            amountCents: 90_000,
          });
          await expect(waits(gift)).resolves.toEqual([
            ["initial", "older"],
            ["correction", "older"],
          ]);
          expect((await files(gift)).at(-1)).toEqual([2, 2, "pending"]);
          await expect(work(gift)).resolves.toEqual([]);
        }));

      it("never changes an issued version or its pinned date", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));

          for (const change of [
            "disclosure='stated'",
            "dating_fact_id=null, dating_fact_revision=null, dating_fact_source_digest=null",
          ]) {
            await expect(
              attempt(
                db,
                `update public.gift_receipt_facts set ${change} where posted_gift_id=$1`,
                [gift.gift],
              ),
            ).resolves.toMatchObject({ ok: false });
          }
        }));
    });

    describe("the pinned gift date", () => {
      it("is the current dating fact of each version", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          await setFund(admin, A.fund, FULL);
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));

          const { rows } = await db.query(
            "select id, revision, source_digest digest from public.contribution_dating_facts where posted_gift_id=$1",
            [gift.gift],
          );

          const dated = readRow(rows[0]);
          const [first] = await versions(gift);
          expect(rows).toHaveLength(1);
          expect(first).toMatchObject({
            dating_fact_id: dated.id,
            dating_fact_revision: 1,
            digest: dated.digest,
          });
        }));

      it("is not recorded without a dating fact, and the receipt does not wait for one", () =>
        inTx(db, async () => {
          const { A, admin } = await world();
          await setFund(admin, A.fund, FULL);
          await db.query(
            "alter table public.posted_gifts disable trigger posted_gifts_record_dating_fact",
          );
          const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
          const [first] = await versions(gift);
          expect(first).toMatchObject({
            disclosure: "stated",
            dating_fact_id: null,
            dating_fact_revision: null,
            digest: null,
          });
          await expect(files(gift)).resolves.toEqual([[1, 3, "pending"]]);
        }));
    });

    it("tells Finance that a fund's answer was cleared after posting", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        await setFund(admin, A.fund, FULL);
        const gift = await post(admin, await paid(A, [{ amount: 30_000 }]));
        await issued(gift);
        await expect(receiptOf(admin, gift)).resolves.toMatchObject({
          is_before_current_answer: false,
        });
        await setFund(admin, A.fund, null);
        await expect(receiptOf(admin, gift)).resolves.toMatchObject({
          is_before_current_answer: true,
          is_waiting: false,
        });
      }));

    it.each(["anon", "authenticated", "service_role"])(
      "gives %s none of the new functions",
      (name) =>
        inTx(db, async () => {
          const { rows } = await db.query(
            `select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
            where n.nspname='private' and p.proname ~ '^(receipt_disclosure|receipt_leaves_out|answered_receipt_lines|release_.*answer|receipt_answer_task|receipt_file_template)'
              and has_function_privilege($1,p.oid,'execute')`,
            [name],
          );

          expect(rows).toEqual([]);
        }),
    );

    it("lets nobody who is signed in or not read the new columns directly", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `select r.role, a.attname from pg_attribute a, unnest(array['anon','authenticated']) r(role)
            where a.attrelid='public.gift_receipt_facts'::regclass
              and a.attname ~ '^(disclosure|dating_fact)' and has_column_privilege(r.role,a.attrelid,a.attnum,'select')`,
        );

        expect(rows).toEqual([]);
      }));

    describe("at the same time", () => {
      const spare = new Client({ connectionString: ADMIN_URL });
      let isSpareOpen = false;

      async function watcher() {
        if (!isSpareOpen) {
          await spare.connect();
          isSpareOpen = true;
        }

        return spare;
      }

      afterAll(async () => {
        if (isSpareOpen) {
          await spare.end();
        }
      });

      async function twoAtOnce(
        run: (
          right: Client,
          given: { side: Side; admin: Staff; other: Staff },
        ) => Promise<void>,
      ) {
        const right = new Client({ connectionString: ADMIN_URL });
        await right.connect();
        await db.query("begin");
        const { A, B, admin } = await world();

        try {
          const other = await staff(db, A, "finance");
          await run(right, { side: A, admin, other });
        } finally {
          await right.query("rollback").catch(() => undefined);
          await right.end();
          await db.query("rollback").catch(() => undefined);
          await removeTwoTenants(db, { A, B });
        }
      }

      async function lineIds(gift: Posted) {
        await role(db, null);

        return (
          await db.query(
            "select id from public.donation_intake_lines where donation_id=$1 order by line_number",
            [gift.donation],
          )
        ).rows.map((row) => readRowId(row));
      }

      const ANSWER_SQL =
        "select public.set_gift_line_deductibility($1,$2,$3::jsonb,'Reviewed') r";

      it("two people answer the two open lines, and one document comes out with both answers", () =>
        twoAtOnce(async (right, { side, admin, other }) => {
          const second = await newFund(side);

          const gift = await post(
            admin,
            await paid(side, [
              { amount: 30_000 },
              { amount: 30_000, fund: second },
            ]),
          );

          const [one, two] = await lineIds(gift);
          await db.query("commit");
          await db.query("begin");
          await right.query("begin");

          const first = await asCaller(db, admin, ANSWER_SQL, [
            side.tenant,
            one,
            JSON.stringify(DINNER),
          ]);

          expect(first.ok, first.message).toBe(true);
          const pid = await pidOf(right);

          const later = asCaller(right, other, ANSWER_SQL, [
            side.tenant,
            two,
            JSON.stringify(FULL),
          ]);

          await expect(blockedBy(await watcher(), pid)).resolves.toBe(true);
          await role(db, null);
          await db.query("commit");
          const answered = await later;
          expect(answered.ok, answered.message).toBe(true);
          await role(right, null);
          await right.query("commit");
          await db.query("begin");
          await expect(waits(gift)).resolves.toEqual([
            ["initial", "waiting"],
            ["correction", "stated"],
          ]);
          await expect(head(gift)).resolves.toMatchObject({
            deductible: 56_000,
          });
          await expect(files(gift)).resolves.toEqual([[2, 4, "pending"]]);
        }));

      it("an answer that comes while the worker finishes the file changes nothing, and a repeated finish gives the same file", () =>
        twoAtOnce(async (right, { side, admin, other }) => {
          const gift = await post(
            admin,
            await paid(side, [{ amount: 30_000 }]),
          );

          await setLine(admin, gift.donation, 1, FULL);
          const [one] = await lineIds(gift);
          await db.query("commit");
          await db.query("begin");
          const file = await claimed(gift);
          await db.query("commit");
          await db.query("begin");
          await finished(file);
          await right.query("begin");
          const pid = await pidOf(right);

          const later = asCaller(right, other, ANSWER_SQL, [
            side.tenant,
            one,
            JSON.stringify(DINNER),
          ]);

          await expect(blockedBy(await watcher(), pid)).resolves.toBe(true);
          await db.query("commit");
          const answered = await later;
          expect(answered.ok, answered.message).toBe(true);
          await role(right, null);
          await right.query("commit");
          await db.query("begin");
          await finished(file);
          await expect(files(gift)).resolves.toEqual([[2, 4, "ready"]]);
          await expect(head(gift)).resolves.toMatchObject({
            deductible: 30_000,
          });
          await expect(receiptOf(other, gift)).resolves.toMatchObject({
            is_before_current_answer: true,
          });
        }));

      it("an answer that comes after the claim and before the finish replaces the file, so one document is offered", () =>
        twoAtOnce(async (_right, { side, admin }) => {
          const gift = await post(
            admin,
            await paid(side, [{ amount: 30_000 }]),
          );

          await setLine(admin, gift.donation, 1, FULL);
          const file = readRow(await claimed(gift));
          await setLine(admin, gift.donation, 1, DINNER);
          await role(db, "service_role");
          await attempt(
            db,
            "select public.gift_receipt_file_finish($1,$2,$3,1000) r",
            [file.id, file.claim_token, HASH],
          );
          await role(db, null);
          await issued(gift);
          await expect(projection(gift)).resolves.toEqual(["ready", null, 3]);
          await expect(mails(gift)).resolves.toEqual([["first", 3]]);
          await expect(head(gift)).resolves.toMatchObject({
            deductible: 26_000,
          });
          await db.query("commit");
        }));
    });
  },
);
