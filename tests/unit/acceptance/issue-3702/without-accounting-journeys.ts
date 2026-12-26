import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { requestReceiptResendArgs } from "../../../../packages/api/src/admin/contribution-operations/session-command-args";
import { addEntity } from "../issue-1041/accounting-doorway-harness";
import { callFieldAccounts } from "../issue-1133/field-accounts-harness";
import { creationArguments } from "../issue-1133/support-assignment-harness";
import { turnOn } from "../issue-2557/harness";
import { confirmedImport, peopleFile } from "../issue-2557/job-scenarios";
import { realWorld } from "../issue-2557/real-world";
import type { JsonObject } from "@asym/database/types";
import {
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "../issue-2681/postgres-result";
import { ledgerKit } from "../issue-2681/void-order-line-names-harness";
import {
  admitHosts,
  asCaller,
  begin,
  begun,
  feeFund,
  giftOf,
  holdsOf,
  pay,
  person,
  reasons,
  requiredFixture,
  role,
  setThreshold,
  staff,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import { inReader, onWriteOf } from "./without-accounting-harness";
import type { Journey } from "./without-accounting-harness";

type Caller = Omit<Staff, "user"> & { user: string };

async function answers(
  db: Client,
  who: Caller,
  sql: string,
  params: unknown[] = [],
) {
  const answer = await asCaller(db, who, sql, params);

  if (!answer.ok) {
    throw new Error(`refused: ${answer.code} ${answer.message}`);
  }

  return readRows(answer.rows);
}

const inOrder = (rows: unknown[]) =>
  rows.map((row) => JSON.stringify(row)).toSorted();

const postedLines = async (db: Client, gift: string) =>
  readRows(
    (
      await db.query(
        "select line_number::int as line, amount::int as amount from public.posted_gift_lines where posted_gift_id=$1 order by line_number",
        [gift],
      )
    ).rows,
  );

const answered = async (
  db: Client,
  who: Caller,
  sql: string,
  params: unknown[] = [],
) => readRow((await answers(db, who, sql, params))[0]).r;

async function giftBeforeAccounting(
  db: Client,
  ready: Parameters<Journey["run"]>[1],
) {
  const kit = ledgerKit(db);
  const world = await kit.world();
  await ready(world.A);

  return { kit, ...world };
}

async function postedGift(
  db: Client,
  ready: Parameters<Journey["run"]>[1],
  options: { missionary?: string } = {},
) {
  const world = await giftBeforeAccounting(db, ready);

  const stage = await world.kit.stage(
    world.A,
    world.admin,
    options.missionary ? { lines: [{ amount: 5000, ...options }] } : {},
  );

  const { posted_gift_id: gift } = await world.kit.approve(stage);

  return { ...world, stage, gift };
}

async function missionaryIn(db: Client, side: Side) {
  const {
    user,
    email,
    worker: record,
  } = await person(db, side, {
    link: true,
    worker: true,
  });

  await db.query(
    `INSERT INTO public.profiles (id, user_id, tenant_id, email, first_name, last_name)
     VALUES ($1, $1, $2, $3, 'Field', 'Worker') ON CONFLICT DO NOTHING`,
    [user, side.tenant, email],
  );

  const assignment = readRowId(
    (
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
         VALUES ($1, $2, 'missionary', true) RETURNING id`,
        [user, side.tenant],
      )
    ).rows[0],
  );

  return {
    who: { user, assignment, tenant: side.tenant },
    record: requiredFixture(record),
  };
}

export async function giveOnce(
  db: Client,
  { A, admin }: { A: Side; admin: Staff },
) {
  const kit = ledgerKit(db);
  const { site } = await admitHosts(db, A);
  await feeFund(db, A);
  const { id, email, last } = await kit.giver(A);

  const { donation_id: donationId, amount } = begun(
    await begin(db, {
      host: site,
      lines: [{ fund: A.fund, amount: 6000 }],
      fee: 200,
      contact: { email, first_name: "Ada", last_name: last },
    }),
  );

  const { pi, outcome } = await pay(db, {
    side: A,
    donationId,
    amount,
    lines: [],
    contact: null,
  });

  const { id: stageId } = readStagedGift(await giftOf(db, donationId));

  const gift = await kit.autoPost({
    side: A,
    who: admin,
    giver: { id, email, last },
    pi,
    donation: donationId,
    stageId,
  });

  const { user } = await kit.login(A, id);

  return {
    outcome,
    receipts: await kit.receipts(gift),
    everywhere: await kit.everywhere(A, gift, donationId, id, user),
  };
}

export const ONE_TIME: Journey = {
  title: "a one-time gift with a covered fee, from checkout to posted",
  plant: onWriteOf("public.posted_gifts"),
  refusal: /outcome: 'held'/u,
  expected: {
    outcome: { effect: "succeeded", outcome: "applied" },
    receipts: [{ lines: [6000, 200] }],
    everywhere: { portalFee: 200, receiptTotal: 6200 },
  },
  run: async (db, ready) =>
    await giveOnce(db, await giftBeforeAccounting(db, ready)),
};

const MONTHLY: Journey = {
  title: "the next payment of a monthly gift",
  plant: onWriteOf("public.recurring_invoices"),
  expected: {
    first: [{ line: 1, amount: 2500 }],
    next: [{ line: 1, amount: 2500 }],
    receipts: [{ total: 2500 }],
    invoices: [
      { reason: "subscription_create", due: 2500, paid: 2500, status: "paid" },
      { reason: "subscription_cycle", due: 2500, paid: 2500, status: "paid" },
    ],
  },
  run: async (db, ready) => {
    const kit = monthlyKit(db);
    const { A, admin } = await kit.world();
    await ready(A);
    const monthly = await kit.signUp(A, [{ fund: A.fund, cents: 2500 }]);
    const first = await kit.post(A, admin, await kit.paid(monthly));
    const next = await kit.post(A, admin, await kit.paid(monthly));

    return {
      first: await postedLines(db, first),
      next: await postedLines(db, next),
      receipts: await kit.receipts(next),
      invoices: await kit.rows(
        "select reason, due_cents::int as due, paid_cents::int as paid, invoice_status as status from public.recurring_invoices where group_id=$1 order by period_start",
        [monthly.group],
      ),
    };
  },
};

const REFUND: Journey = {
  title: "a refund asked for by staff, one from the processor, and a dispute",
  plant: onWriteOf("public.posted_gift_entries"),
  expected: {
    asked: { status: "queued" },
    entries: [
      { line: 1, kind: "dispute_reinstatement", cents: 420 },
      { line: 1, kind: "dispute_reversal", cents: -420 },
      { line: 1, kind: "refund_reversal", cents: -600 },
      { line: 2, kind: "dispute_reinstatement", cents: 273 },
      { line: 2, kind: "dispute_reversal", cents: -273 },
      { line: 2, kind: "refund_reversal", cents: -390 },
      { line: 3, kind: "dispute_reinstatement", cents: 7 },
      { line: 3, kind: "dispute_reversal", cents: -7 },
      { line: 3, kind: "refund_reversal", cents: -10 },
    ].map((row) => JSON.stringify(row)),
    receipts: [
      { reason: "initial", total: 10_000 },
      { reason: "refund", total: 9000 },
      { reason: "dispute", total: 8300 },
      { reason: "dispute", total: 9000 },
    ],
  },
  run: async (db, ready) => {
    const { kit, A, admin, stage, gift } = await postedGift(db, ready);
    await kit.directCorrections(admin);
    await kit.rows(
      "insert into private.staff_refund_activation(tenant_id) values ($1)",
      [A.tenant],
    );

    const asked = await answered(
      db,
      admin,
      "select public.request_gift_refund($1,$2,$3,$4,$5,true) as r",
      [gift, 500, null, randomUUID(), "Donor asked for a refund"],
    );

    const refund = await kit.event(stage, "refund", "succeeded", 1000);
    const lost = await kit.event(stage, "dispute", "lost", 700);
    const won = await kit.event(stage, "dispute", "won", 700, lost.id);

    return {
      asked,
      reduced: [refund.reduced, lost.reduced, won.reduced],
      entries: inOrder(await kit.entries(gift)),
      refundable: await kit.refundable(A, gift),
      receipts: await kit.receipts(gift),
    };
  },
};

const HELD: Journey = {
  title: "the approval of a gift on hold",
  plant: onWriteOf("public.staged_gift_holds"),
  expected: {
    held: ["large_gift"],
    lines: [{ line: 1, amount: 10_000 }],
    receipts: [{ total: 10_000 }],
  },
  run: async (db, ready) => {
    const { kit, A, admin } = await giftBeforeAccounting(db, ready);
    await setThreshold(db, A, 5000);
    const missionary = await worker(db, A, "sensitive");

    const stage = await kit.stage(A, admin, {
      lines: [{ missionary, amount: 10_000 }],
    });

    const held = reasons(await holdsOf(db, stage.stageId));
    await kit.clearHolds(admin, stage.stageId);
    const { posted_gift_id: gift } = await kit.approve(stage);

    return {
      held,
      lines: await postedLines(db, gift),
      receipts: await kit.receipts(gift),
    };
  },
};

const RECEIPT: Journey = {
  title: "a receipt and its second sending",
  plant: onWriteOf("public.gift_receipt_facts"),
  expected: {
    receipts: [{ total: 10_000 }],
    files: [{ receipt_number: 1, total_amount_cents: 10_000 }],
    resend: { outcome: "queued" },
    delivery: [{ state: "queued", receipt_status: "pending" }],
  },
  run: async (db, ready) => {
    const { kit, A, admin, stage, gift } = await postedGift(db, ready);

    const { rows: claimed } = readRow(
      await kit.machine(
        "select public.gift_receipt_file_claim(25,4,'{}'::uuid[]) as r",
        [],
      ),
    );

    const resend = requestReceiptResendArgs({
      tenantId: A.tenant,
      donationId: stage.donation,
      stagedGiftId: stage.stageId,
      resendOf: null,
      requestKey: randomUUID(),
      surface: "contribution_hub",
      expectedFactsVersion: 1,
    });

    return {
      receipts: await kit.receipts(gift),
      labels: await kit.receiptLabels(gift),
      files: Array.isArray(claimed)
        ? readRows(claimed)
            .filter((row) => row.tenant_id === A.tenant)
            .map(({ facts }) => facts)
        : claimed,
      resend: await answered(
        db,
        admin,
        "select public.request_receipt_resend($1,$2,$3,$4,$5,$6,$7::jsonb) as r",
        Object.values(resend),
      ),
      delivery: await answers(
        db,
        admin,
        "select state, receipt_status, facts_version from public.staff_receipt_delivery_states($1)",
        [[stage.donation]],
      ),
    };
  },
};

const YEAR_END: Journey = {
  title: "the year-end statement",
  plant: inReader("public.donor_annual_activity(integer)", "sql"),
  expected: [{ gift_count: "1", gifts: [{ gross: 10_000, source: "posted" }] }],
  run: async (db, ready) => {
    const { kit, A, stage, gift } = await postedGift(db, ready);
    const donor = await kit.login(A, stage.giver.id);

    const [posted] = await kit.rows(
      "select extract(year from gift_date)::int as year from public.posted_gifts where id=$1",
      [gift],
    );

    return await answers(
      db,
      donor,
      "select page_number, gift_count, gifts from public.donor_annual_activity($1)",
      [posted?.year],
    );
  },
};

const DONOR_PORTAL: Journey = {
  title: "the donor's own pages",
  plant: inReader("public.donor_own_gift_page(text,integer)"),
  expected: {
    gifts: [
      { donation: { amount: 10_000, staged_gift: { status: "posted" } } },
    ],
  },
  run: async (db, ready) => {
    const { kit, A, stage, gift } = await postedGift(db, ready);
    const donor = await kit.login(A, stage.giver.id);

    const read = async (sql: string, params: unknown[] = []) =>
      await answers(db, donor, sql, params);

    return {
      gifts: await read("select * from public.donor_own_gift_page('',100)"),
      lifetime: await read("select * from public.donor_own_lifetime()"),
      years: await read("select * from public.donor_own_giving_years()"),
      files: await read(
        "select facts_version, status from public.donor_own_receipt_file_states($1)",
        [[gift]],
      ),
    };
  },
};

const MISSIONARY_PORTAL: Journey = {
  title: "the missionary's own pages",
  plant: inReader("public.missionary_own_partners(uuid[],integer,integer)"),
  expected: {
    partners: [{ total_given: "5000" }],
    gifts: [{ effective_amount_cents: "5000", is_void: false }],
  },
  run: async (db, ready) => {
    const { kit, A, admin } = await giftBeforeAccounting(db, ready);
    const { who, record } = await missionaryIn(db, A);
    const giver = await kit.giver(A);
    await kit.rows(
      "update public.donors set ministry_assignment_id=$2 where id=$1",
      [giver.id, record],
    );

    await kit.approve(
      await kit.stage(A, admin, {
        giver,
        lines: [{ missionary: record, amount: 5000 }],
      }),
    );

    const read = async (sql: string, params: unknown[] = []) =>
      await answers(db, who, sql, params);

    return {
      partners: await read(
        "select total_given, last_gift_amount, first_gift_date::text, has_active_pledge from public.missionary_own_partners()",
      ),
      gifts: await read(
        "select effective_amount_cents, line_number, is_void from public.missionary_posted_lines_page()",
      ),
      monthly: await read("select public.missionary_monthly_support() as r"),
      given: await read(
        "select donor_id from public.missionary_partners_with_gifts($1)",
        [[giver.id]],
      ),
    };
  },
};

const FIELD_ACCOUNT: Journey = {
  title: "a Field Account and its support assignment",
  plant: onWriteOf("private.field_support_assignments"),
  expected: {
    created: { outcome: "applied" },
    listed: { support_assignments: [{ label: "Ana and Bo, Tirana" }] },
    doorway: { outcome: "found", status: "not_started" },
  },
  run: async (db, ready) => {
    const { A } = await giftBeforeAccounting(db, ready);
    const finance = await staff(db, A, "finance");
    await db.query(
      `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope)
       VALUES ($1, $2, 'all_legal_entities')`,
      [A.tenant, finance.assignment],
    );

    const ask = async (name: string, args: JsonObject) => {
      const { data, error } = await callFieldAccounts(db, finance, name, args);

      if (error) {
        throw new Error(`refused: ${error.code} ${error.message}`);
      }

      return data;
    };

    return {
      created: await ask(
        "create_field_support_assignment",
        creationArguments(A),
      ),
      listed: await ask("read_field_support_assignments", {
        p_tenant_id: A.tenant,
        p_before: null,
      }),
      doorway: await ask("read_field_accounts_doorway", {
        p_tenant_id: A.tenant,
        p_legal_entity_id: A.entity,
      }),
    };
  },
};

const CRM: Journey = {
  title: "a person in the CRM who is added and changed",
  plant: onWriteOf("public.donors"),
  expected: {
    note: { note: { body: "Summary" } },
    person: { donor: { name: "Ana Reyes", phone: "555 0199" } },
    people: [
      { name: "Ana Reyes", phone: "555 0199" },
      { name: "Ben Reyes", phone: "555 0100" },
    ],
  },
  run: async (db, ready) => {
    const { A, admin } = await giftBeforeAccounting(db, ready);
    const { who } = await missionaryIn(db, A);

    const add = async (name: string) =>
      readText(
        readRow(
          await answered(
            db,
            who,
            "select public.add_partner($1,$2,$3,$4,'Individual','Monthly','Tirana',$5) as r",
            [A.tenant, randomUUID(), name, "555 0100", randomUUID()],
          ),
        ).donorId,
      );

    const kept = await add("Ana Reyes");
    await add("Ben Reyes");
    await answered(
      db,
      who,
      "select public.update_missionary_partner($1,$2,$3::jsonb) as r",
      [A.tenant, kept, JSON.stringify({ phone: "555 0199" })],
    );

    return {
      note: await answered(
        db,
        admin,
        "select public.create_crm_note($1,$2,'Meeting','Summary','standard',$3,'donor_profile','Ana Reyes',$4) as r",
        [A.tenant, randomUUID(), kept, randomUUID()],
      ),
      person: await answered(
        db,
        admin,
        "select public.staff_crm_person_record($1,100) as r",
        [kept],
      ),
      people: await answers(
        db,
        admin,
        "select name, phone, total_given from public.crm_donors_list($1) order by name",
        [A.tenant],
      ),
    };
  },
};

const IMPORT: Journey = {
  title: "an import of people",
  plant: onWriteOf("public.imports_migration_row_outcomes"),
  refusal: /unexpected_failure/u,
  expected: [
    { row_number: 2, outcome: "added" },
    { row_number: 3, outcome: "added" },
    { row_number: 4, outcome: "added" },
  ],
  run: async (db, ready) => {
    const world = await realWorld(db);
    await ready({ tenant: world.A, entity: await addEntity(db, world.A) });
    await turnOn(world);
    const people = await confirmedImport(world, peopleFile(3), 1);
    await people.start();
    await people.drain();
    await role(db, null);
    const outcomes = await world.outcomes(people.id);

    if (outcomes.length === 0) {
      throw new Error(
        `No row was imported: ${JSON.stringify(await people.view())}`,
      );
    }

    return outcomes;
  },
};

const CARE: Journey = {
  title: "a sealed care case",
  plant: onWriteOf("private.sealed_care_entries"),
  expected: {
    open: {
      entries: [
        { entry_no: 2, content: "A first talk, by phone", corrects_no: 1 },
        { entry_no: 1, content: "A first talk", corrects_no: null },
      ],
    },
    closed: { changed: true },
  },
  run: async (db, ready) => {
    const { A } = await giftBeforeAccounting(db, ready);
    const counselor = await staff(db, A, "member_care");
    const missionary = await worker(db, A, "standard");

    const care = async (sql: string, params: unknown[]) =>
      readRow(
        await answered(db, counselor, `select public.${sql} as r`, params),
      );

    const { id } = await care("start_sealed_care_case($1,$2,$3)", [
      missionary,
      randomUUID(),
      "Support after a loss",
    ]);

    await care("add_sealed_care_entry($1,$2,$3,null)", [
      id,
      randomUUID(),
      "A first talk",
    ]);
    await care("add_sealed_care_entry($1,$2,$3,1)", [
      id,
      randomUUID(),
      "A first talk, by phone",
    ]);

    return {
      open: await care("sealed_care_case($1,null)", [id]),
      closed: await care("set_sealed_care_case_closed($1,true)", [id]),
    };
  },
};

export const JOURNEYS = [
  ONE_TIME,
  MONTHLY,
  REFUND,
  HELD,
  RECEIPT,
  YEAR_END,
  DONOR_PORTAL,
  MISSIONARY_PORTAL,
  FIELD_ACCOUNT,
  CRM,
  IMPORT,
  CARE,
] as const;
