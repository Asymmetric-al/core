import { createHash, randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { expect } from "vitest";

import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import {
  callerOf,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import {
  START,
  confirm,
  startedOrg,
} from "../issue-1041/accounting-policy-harness";
import type { Org as OneEntityOrg } from "../issue-1041/accounting-policy-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  readInteger,
  readRow,
  readRows,
  readStagedGift,
  readText,
} from "../issue-2681/postgres-result";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import {
  ADMIN_URL,
  asCaller,
  attempt,
  existingDonor,
  giftIntake,
  giftOf,
  pay,
  paymentIntent,
  pidOf,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { createProviderSession } from "../shared/provider-session";

type Org = Omit<OneEntityOrg, "tenant"> & { tenant: string };

export const DESTINATIONS = "private.accounting_destinations";

export const PREPARATIONS = "private.accounting_native_preparations";

export const DECISIONS = "private.accounting_native_decisions";

export const TABLES = [DESTINATIONS, DECISIONS, PREPARATIONS] as const;

const ARGUMENTS = {
  read_accounting_books: ["p_tenant_id", "p_legal_entity_id"],
  prepare_native_books: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_expected_preparation",
    "p_answers",
    "p_attested",
    "p_attestation_sha256",
    "p_command_id",
    "p_correlation_id",
  ],
  abandon_native_books: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_preparation",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
  approve_native_books: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_preparation",
    "p_content_sha256",
    "p_accepted",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

export type BooksCall = keyof typeof ARGUMENTS;

export const BOOKS_CALLS = [
  "read_accounting_books",
  "prepare_native_books",
  "abandon_native_books",
  "approve_native_books",
] as const satisfies readonly BooksCall[];

const isBooksCall = (name: string): name is BooksCall => name in ARGUMENTS;

export const booksSql = (call: BooksCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((name, index) => `${name} => $${index + 1}`)
    .join(", ")}) AS r`;

export const booksParams = (call: BooksCall, args: JsonObject) =>
  ARGUMENTS[call].map((name) => {
    const value = args[name] ?? null;

    return name === "p_answers" && value !== null
      ? JSON.stringify(value)
      : value;
  });

export async function callBooks(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isBooksCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  if (
    Object.keys(args).toSorted().join(",") !==
    [...ARGUMENTS[name]].toSorted().join(",")
  ) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const answer = await asCaller(
    db,
    who,
    booksSql(name),
    booksParams(name, args),
  );

  return answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: answer.hint ?? null,
          details: null,
        },
      };
}

export function booksServiceFor(db: Client, who: Staff) {
  return createAccountingOperationsService(
    { tenantId: who.tenant, correlationId: randomUUID() },
    createClient<Database>("http://database.test", "fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: {
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
        },
        fetch: rpcFetch(
          callerOf(who, "finance"),
          async (name, args) => await callBooks(db, who, name, args),
        ),
      },
    }),
  );
}

const YEAR = new Date().getUTCFullYear();

export const OPENING = `${YEAR}-01-01`;

export const NEXT_OPENING = `${YEAR + 1}-01-01`;

export const CHART = [
  { account_role: "bank", number: "1000", name: "Bank account" },
  {
    account_role: "undeposited_funds",
    number: "1050",
    name: "Undeposited funds",
  },
  {
    account_role: "processor_clearing",
    number: "1100",
    name: "Money at the payment processor",
  },
  {
    account_role: "payout_in_transit",
    number: "1110",
    name: "Payouts on their way",
  },
  {
    account_role: "processor_dispute_receivable",
    number: "1120",
    name: "Disputed gifts held by the processor",
  },
  {
    account_role: "promise_receivable",
    number: "1200",
    name: "Promises to give",
  },
  {
    account_role: "due_from_other_funds",
    number: "1300",
    name: "Due from other Funds",
  },
  { account_role: "other_asset", number: "1400", name: "Other assets" },
  {
    account_role: "property_and_equipment",
    number: "1500",
    name: "Property and equipment",
  },
  {
    account_role: "accumulated_depreciation",
    number: "1590",
    name: "Accumulated depreciation",
  },
  { account_role: "payable", number: "2000", name: "Accounts payable" },
  { account_role: "accrued_expense", number: "2100", name: "Accrued expenses" },
  {
    account_role: "organization_card",
    number: "2200",
    name: "Organization cards",
  },
  {
    account_role: "conditional_gift_liability",
    number: "2300",
    name: "Gifts with a condition not yet met",
  },
  {
    account_role: "agent_gift_liability",
    number: "2400",
    name: "Money held for others",
  },
  {
    account_role: "due_to_other_funds",
    number: "2500",
    name: "Due to other Funds",
  },
  {
    account_role: "other_liability",
    number: "2600",
    name: "Other liabilities",
  },
  {
    account_role: "net_assets_without_donor_restrictions",
    number: "3000",
    name: "Net assets without donor restrictions",
  },
  {
    account_role: "net_assets_with_donor_restrictions",
    number: "3100",
    name: "Net assets with donor restrictions",
  },
  {
    account_role: "contribution_income",
    number: "4000",
    name: "Contributions",
  },
  { account_role: "refund", number: "4050", name: "Refunds of contributions" },
  {
    account_role: "dispute",
    number: "4060",
    name: "Contributions lost to disputes",
  },
  {
    account_role: "gift_in_kind_income",
    number: "4100",
    name: "Gifts in kind",
  },
  { account_role: "other_income", number: "4200", name: "Other income" },
  {
    account_role: "release_from_restriction",
    number: "4900",
    name: "Net assets released from restrictions",
  },
  { account_role: "expense", number: "5000", name: "Expenses" },
  {
    account_role: "processor_fee",
    number: "6000",
    name: "Payment processing fees",
  },
  { account_role: "dispute_fee", number: "6010", name: "Dispute fees" },
];

export const NATIVE = {
  opening_restriction_evidence: "not_decided",
  processor_fee_fund: "not_decided",
  shared_cash: "by_fund_balance",
  loans_between_funds: "each_authorized",
  donor_preference: "accepted_terms_decide",
  earlier_expense: "not_decided",
  gifts_held_as_agent: "not_decided",
  support_deficits_and_refunds: "not_decided",
  promise_discount_rate: "not_decided",
  wire_fee: "not_decided",
  partial_return: "not_decided",
  control_over_foreign_grants: "not_decided",
  operations_in_usd: "not_decided",
  field_and_partner_advances: "not_decided",
  foreign_items: "held_until_known_in_usd",
  foreign_activity_location: "not_decided",
  cash_definition: "accepted",
  liquidity_order: "not_decided",
  part_year_statements: "not_decided",
  year_end_exception: "none",
  uncorrected_differences_referral: "not_decided",
};

export const NATIVE_POLICY = {
  ...START,
  native_books: { ...NATIVE, operations_in_usd: "confirmed" },
};

export const LAST_OPENING = `${YEAR - 1}-01-01`;

export const AFTER_NEXT_OPENING = `${YEAR + 2}-01-01`;

export const ANSWERS = {
  outside_books: "none",
  basis: "accrual",
  currency: "usd",
  foreign_items: "none",
  field_offices: "none",
  fiscal_year_first_month: 1,
  opening_date: OPENING,
  chart: CHART,
};

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

export async function readBooks(
  db: Client,
  org: Org,
  who = org.finance,
  extra: JsonObject = {},
) {
  return await callBooks(db, who, "read_accounting_books", {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    ...extra,
  });
}

export const booksOf = async (db: Client, org: Org, who = org.finance) =>
  readRow((await readBooks(db, org, who)).data);

function latestPreparation({ preparations }: ReturnType<typeof readRow>) {
  if (!Array.isArray(preparations)) {
    throw new TypeError("Expected the preparations of the books");
  }

  return readRows(preparations)[0];
}

export async function preparation(
  db: Client,
  org: Org,
  answers: JsonObject = {},
  extra: JsonObject = {},
) {
  const books = await booksOf(db, org);
  const last = latestPreparation(books);

  return {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_expected_preparation: last ? readInteger(last.preparation) : 0,
    p_answers: { ...ANSWERS, ...answers },
    p_attested: true,
    p_attestation_sha256: readText(readRow(books.attestation).sha256),
    p_command_id: randomUUID(),
    p_correlation_id: randomUUID(),
    ...extra,
  } satisfies JsonObject;
}

export async function prepare(
  db: Client,
  org: Org,
  answers: JsonObject = {},
  extra: JsonObject = {},
  who = org.finance,
) {
  return await callBooks(
    db,
    who,
    "prepare_native_books",
    await preparation(db, org, answers, extra),
  );
}

export const abandonment = (org: Org, extra: JsonObject = {}): JsonObject => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_preparation: 1,
  p_reason: "We chose the wrong year.",
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...extra,
});

export const abandon = async (
  db: Client,
  org: Org,
  extra: JsonObject = {},
  who = org.finance,
) => await callBooks(db, who, "abandon_native_books", abandonment(org, extra));

export async function approval(db: Client, org: Org, extra: JsonObject = {}) {
  const last = latestPreparation(await booksOf(db, org));

  return {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_preparation: last ? readInteger(last.preparation) : 1,
    p_content_sha256: last ? readText(last.content_sha256) : "0".repeat(64),
    p_accepted: true,
    p_reason: "We start our books here.",
    p_command_id: randomUUID(),
    p_correlation_id: randomUUID(),
    ...extra,
  } satisfies JsonObject;
}

export const approve = async (
  db: Client,
  org: Org,
  extra: JsonObject = {},
  who = org.finance,
) =>
  await callBooks(
    db,
    who,
    "approve_native_books",
    await approval(db, org, extra),
  );

export async function whileBooksCanStart<Answer>(
  db: Client,
  run: () => Promise<Answer>,
) {
  await role(db, null);

  const { source } = readRow(
    (
      await db.query(
        "SELECT pg_get_functiondef('private.native_books_can_start(uuid, uuid)'::regprocedure) AS source",
      )
    ).rows[0],
  );

  const original = readText(source);
  const open = original.replace("SELECT FALSE", "SELECT TRUE");

  if (open === original) {
    throw new Error("Expected the start to be refused today");
  }

  await db.query(open);
  const answer = await run();
  await role(db, null);
  await db.query(original);

  return answer;
}

export const start = async (
  db: Client,
  org: Org,
  extra: JsonObject = {},
  who = org.finance,
) =>
  await whileBooksCanStart(db, async () => await approve(db, org, extra, who));

export async function confirmNativePolicy(
  db: Client,
  org: Org,
  choices: JsonObject = {},
) {
  const { data } = await confirm(db, org, {
    ...START,
    native_books: { ...NATIVE_POLICY.native_books, ...choices },
  });

  if (readRow(data).outcome !== "applied") {
    throw new Error("Expected the policy for Native books to be confirmed");
  }
}

export async function preparedOrg(db: Client) {
  const org = await startedOrg(db);

  if (readRow((await prepare(db, org)).data).outcome !== "applied") {
    throw new Error("Expected the preparation to be kept");
  }

  await confirmNativePolicy(db, org);

  return org;
}

export async function rowsOf(db: Client, table: string, tenants: string[]) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT to_jsonb(t) - 'tenant_id' AS r FROM ${table} AS t
          WHERE tenant_id = ANY($1::uuid[]) ORDER BY to_jsonb(t)::text`,
        [tenants],
      )
    ).rows,
  ).map(({ r }) => readRow(r));
}

export async function bookEffects(db: Client, tenants: string[]) {
  await role(db, null);
  const counts: number[] = [];

  for (const table of TABLES) {
    counts.push((await rowsOf(db, table, tenants)).length);
  }

  const { audits } = readRow(
    (
      await db.query(
        `SELECT count(*)::int AS audits FROM public.audit_logs
          WHERE tenant_id = ANY($1::uuid[]) AND action LIKE 'native_books_%'`,
        [tenants],
      )
    ).rows[0],
  );

  const [destinations, decisions, preparations] = counts;

  return {
    destinations,
    decisions,
    preparations,
    audits: readInteger(audits),
  };
}

export const NOTHING = {
  destinations: 0,
  decisions: 0,
  preparations: 0,
  audits: 0,
};

export async function insertOutsideBooks(
  db: Client,
  org: Org,
  kind: string,
  sequence = 1,
) {
  await role(db, null);

  return await attempt(
    db,
    `INSERT INTO ${DESTINATIONS}
       (tenant_id, legal_entity_id, sequence, kind, effective_from, replaces_sequence, replaces_effective_from)
     SELECT $1, $2, $3::bigint, $4, clock_timestamp(), p.sequence, p.effective_from
       FROM (SELECT 1) AS one
       LEFT JOIN ${DESTINATIONS} AS p
         ON p.tenant_id = $1 AND p.legal_entity_id = $2 AND p.sequence = $3::bigint - 1`,
    [org.tenant, org.entity, sequence, kind],
  );
}

export async function postGift(
  db: Client,
  org: Pick<Org, "tenant" | "entity">,
  donor: string,
  date = OPENING,
) {
  await role(db, null);
  const gift = randomUUID();
  await db.query(
    `INSERT INTO public.posted_gifts
       (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
        amount, fee_cover_amount_cents, currency, gift_date, receipt_eligibility, posted_by_mode)
     VALUES ($1, $2, $3, 'manual', $4, $5, 5000, 0, 'usd', $6, 'eligible', 'human')`,
    [gift, org.tenant, `manual:${gift}`, donor, org.entity, date],
  );
}

export async function addDonor(db: Client, tenant: string) {
  await role(db, null);
  const party = randomUUID();
  const donor = randomUUID();
  await db.query(
    "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Fixture donor')",
    [party, tenant],
  );
  await db.query(
    "INSERT INTO public.donors (id, tenant_id, party_id, name) VALUES ($1, $2, $3, 'Fixture donor')",
    [donor, tenant, party],
  );

  return donor;
}

async function withTwoSessions(run: (s1: Client, s2: Client) => Promise<void>) {
  const s1 = new Client({ connectionString: ADMIN_URL });
  const s2 = new Client({ connectionString: ADMIN_URL });
  await Promise.all([s1.connect(), s2.connect()]);

  try {
    await run(s1, s2);
  } finally {
    await Promise.all([s1.end(), s2.end()]);
  }
}

export async function withTwoBookSessions(
  db: Client,
  committed: CommittedFixtures,
  { prepared }: { prepared: boolean },
  run: (sessions: {
    org: Org;
    s1: Client;
    s2: Client;
    pid: number;
  }) => Promise<void>,
) {
  await withTwoSessions(async (s1, s2) => {
    await db.query("BEGIN");
    const org = prepared ? await preparedOrg(db) : await startedOrg(db);
    await role(db, null);
    await db.query("COMMIT");
    committed.tenants.push(org.tenant);
    committed.users.push(org.finance.user);
    await s1.query("BEGIN");
    await s2.query("BEGIN");
    await run({ org, s1, s2, pid: await pidOf(s2) });
  });
}

export async function startSetup(
  db: Client,
  tenant: string,
  entity: string,
  who: Staff,
) {
  await role(db, null);
  await db.query(
    `INSERT INTO public.accounting_roots
       (tenant_id, legal_entity_id, start_command_id, started_by, started_by_assignment_id)
     VALUES ($1, $2, gen_random_uuid(), $3, $4)`,
    [tenant, entity, who.user, who.assignment],
  );
}

export async function startedSide(
  db: Client,
): Promise<{ org: Org; side: Side; other: Side }> {
  const { A, B } = await seedTwoTenants(db);
  const finance = await staff(db, A, "finance");
  await grantAllEntities(db, finance);
  await startSetup(db, A.tenant, A.entity, finance);

  return {
    org: { tenant: A.tenant, entity: A.entity, finance },
    side: A,
    other: B,
  };
}

export async function payOnline(
  db: Client,
  side: Side,
  at: string,
  contact?: { email: string; first: string; last: string },
) {
  const intake = await giftIntake(db, side, { contact });

  const { pi, outcome } = await pay(
    db,
    intake,
    paymentIntent(),
    Date.parse(at) / 1000,
  );

  expect(outcome).toMatchObject({ outcome: "applied" });

  return { donation: intake.donationId, pi };
}

export async function postOnline(db: Client, side: Side, at: string) {
  const poster = await staff(db, side, "admin");
  await role(db, null);
  await db.query(
    "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
    [side.entity],
  );
  const email = `${randomUUID()}@example.test`;
  const donor = await existingDonor(db, side, { name: "Ada Giver", email });

  const { donation, pi } = await payOnline(db, side, at, {
    email,
    first: "Ada",
    last: "Giver",
  });

  const staged = readStagedGift(await giftOf(db, donation));
  await postingKit(db).approve({
    side,
    who: poster,
    giver: { id: donor, email, last: "Giver" },
    pi,
    donation,
    stageId: staged.id,
  });
  await role(db, null);
}

export async function setTaxTimeZone(db: Client, entity: string, zone: string) {
  await role(db, null);
  await db.query(
    "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE id = $1",
    [entity, zone],
  );
}

export async function withGiftOnItsWay(
  db: Client,
  committed: CommittedFixtures,
  run: (sessions: {
    org: Org;
    books: Client;
    giving: Client;
    postTheGift: () => Promise<void>;
  }) => Promise<void>,
) {
  await withTwoSessions(async (books, giving) => {
    await db.query("BEGIN");
    const { org, side: A, other: B } = await startedSide(db);
    const poster = await staff(db, A, "admin");
    await role(db, null);
    await db.query(
      "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
      [A.entity],
    );
    const email = `${randomUUID()}@example.test`;
    const donor = await existingDonor(db, A, { name: "Ada Giver", email });

    const intake = await giftIntake(db, A, {
      contact: { email, first: "Ada", last: "Giver" },
    });

    expect((await prepare(db, org)).data).toMatchObject({ outcome: "applied" });
    await confirmNativePolicy(db, org);
    await role(db, null);
    await db.query("COMMIT");
    committed.tenants.push(A.tenant, B.tenant);
    committed.users.push(org.finance.user, poster.user);
    await books.query("BEGIN");
    await giving.query("BEGIN");
    const kit = postingKit(giving);
    await run({
      org,
      books,
      giving,
      postTheGift: async () => {
        const { pi } = await pay(
          giving,
          intake,
          paymentIntent(),
          Math.floor(Date.now() / 1000),
        );

        const staged = readStagedGift(await giftOf(giving, intake.donationId));

        const posted = await kit.approve({
          side: A,
          who: poster,
          giver: { id: donor, email, last: "Giver" },
          pi,
          donation: intake.donationId,
          stageId: staged.id,
        });

        expect(posted.duplicate).toBe(false);
        await role(giving, null);
      },
    });
  });
}

const PROOF = {
  missing: "DELETE FROM private.staff_session_proofs WHERE session_id = $1",
  old: "UPDATE private.staff_session_proofs SET proved_at = clock_timestamp() - interval '1 day' WHERE session_id = $1",
} as const;

export async function callWithProof(
  db: Client,
  who: Staff,
  proof: keyof typeof PROOF,
  call: BooksCall,
  args: JsonObject,
) {
  await role(db, null);
  const session = await createProviderSession(db, who.user, who.tenant);
  await db.query(PROOF[proof], [session]);
  await db.query(
    `SELECT set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', $2, true),
            set_config('app.current_tenant_id', '', true)`,
    [
      JSON.stringify({
        session_id: session,
        sub: who.user,
        role: "authenticated",
      }),
      JSON.stringify({
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      }),
    ],
  );
  await role(db, "authenticated");
  const answer = await attempt(db, booksSql(call), booksParams(call, args));
  await role(db, null);
  await db.query(
    "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
  );

  return answer;
}
