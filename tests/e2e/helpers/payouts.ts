import { createHash, randomUUID } from "node:crypto";

import type { Client } from "pg";

import type { AuthMailEnv } from "./auth-mail";
import { DEMO, withOwner } from "./request-scope-reads";
import type { Person } from "./request-scope-reads";

const ACCOUNT = "acct_payoutsjourney";

const SETTLEMENT_ACCOUNT = "d26bc97b-3dba-4e2a-97b1-0e2ba9fd9023";
const BANK_ACCOUNT = "d0f59718-8e66-4ee8-a258-db4bb3383486";

const FUNDS = [
  ["Clean water", "c35c0d09-2801-4565-901d-28d1bb9c17f9"],
  ["School meals", "ba56368e-cae4-4c18-9c69-13949fa0e596"],
  ["Teacher training", "59f3351d-5270-4e0a-94c1-e18fe5bbf45b"],
] as const;

type FundName = (typeof FUNDS)[number][0];

type Share = readonly [FundName, number];

interface Gift {
  intent: string;
  lines: readonly Share[];
  refund?: { id: string; takes: readonly Share[] };
  dispute?: { id: string; takes: readonly Share[] };
}

const GIFTS: readonly Gift[] = [
  {
    intent: "pi_journey1",
    lines: [
      ["Clean water", 6000],
      ["School meals", 4000],
    ],
    refund: {
      id: "re_journey1",
      takes: [
        ["Clean water", 600],
        ["School meals", 400],
      ],
    },
  },
  { intent: "pi_journey2", lines: [["Teacher training", 5000]] },
  { intent: "pi_journey3", lines: [["School meals", 4000]] },
  {
    intent: "pi_journey4",
    lines: [["Clean water", 2500]],
    dispute: { id: "dp_journey4", takes: [["Clean water", 2500]] },
  },
  {
    intent: "pi_journey5",
    lines: [
      ["Teacher training", 5501],
      ["Clean water", 2499],
    ],
  },
];

type Kind = "charge" | "refund" | "dispute" | "fee" | "payout";

type Movement = readonly [
  kind: Kind,
  amount: number,
  fee: number,
  intent: string | null,
  source?: string,
];

interface StoryPayout {
  id: string;
  automatic?: boolean;
  amount: number;
  created: string;
  arrives: string;
  problems: readonly string[];
  movements: readonly Movement[];
}

export const PAYOUTS = {
  manual: {
    id: "po_journey_manual",
    automatic: false,
    amount: 3800,
    created: "2026-03-04T10:00:00Z",
    arrives: "2026-03-06",
    problems: [],
    movements: [["charge", 5000, 175, "pi_journey_unlisted"]],
  },
  first: {
    id: "po_journey_first",
    amount: 16_702,
    created: "2026-03-10T10:00:00Z",
    arrives: "2026-03-12",
    problems: [],
    movements: [
      ["charge", 10_000, 320, "pi_journey1"],
      ["charge", 5000, 175, "pi_journey2"],
      ["charge", 2500, 103, "pi_journey4"],
      ["fee", -200, 0, null],
    ],
  },
  second: {
    id: "po_journey_second",
    amount: 6592,
    created: "2026-03-17T10:00:00Z",
    arrives: "2026-03-19",
    problems: [],
    movements: [
      ["charge", 4000, 146, "pi_journey3"],
      ["charge", 8000, 262, "pi_journey5"],
      ["refund", -1000, 0, "pi_journey1", "re_journey1"],
      ["dispute", -2500, 1500, "pi_journey4", "dp_journey4"],
    ],
  },
  wrong: {
    id: "po_journey_wrong",
    amount: 5000,
    created: "2026-03-24T10:00:00Z",
    arrives: "2026-03-26",
    problems: ["sum_differs"],
    movements: [["charge", 5147, 148, "pi_journey_outside"]],
  },
} as const satisfies Readonly<Record<string, StoryPayout>>;

const BANK_ROWS = [
  ["2026-03-12", 16_702],
  ["2026-03-19", 6593],
] as const;

const TYPES: Record<Kind, readonly [type: string, category: string]> = {
  charge: ["charge", "charge"],
  refund: ["refund", "refund"],
  dispute: ["adjustment", "dispute"],
  fee: ["stripe_fee", "fee"],
  payout: ["payout", "payout"],
};

const KEPT = [
  "private.settlement_balance_windows",
  "private.settlement_balance_pages",
  "private.settlement_snapshot_members",
  "private.settlement_snapshots",
  "private.processor_payouts",
  "private.settlement_components",
] as const;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

async function insert(
  db: Client,
  table: string,
  row: Readonly<Record<string, string | number | boolean | null>>,
) {
  const names = Object.keys(row);
  await db.query(
    `insert into ${table} (${names.join(", ")})
     values (${names.map((_, place) => `$${place + 1}`).join(", ")})`,
    Object.values(row),
  );
}

async function placeGift(
  db: Client,
  entity: string,
  funds: ReadonlyMap<FundName, string>,
  { intent, lines, refund, dispute }: Gift,
) {
  const donation = randomUUID();
  const gift = randomUUID();
  const amount = lines.reduce((sum, [, share]) => sum + share, 0);
  const common = { tenant_id: DEMO, legal_entity_id: entity, currency: "usd" };
  await insert(db, "public.donations", {
    ...common,
    id: donation,
    amount,
    status: "completed",
    intake_format: "line_based",
    is_anonymous: false,
    payment_method: "card",
    payment_account_binding_id: randomUUID(),
    provider_account_ref: ACCOUNT,
    livemode: false,
    stripe_payment_intent_id: intent,
    gift_date: "2026-03-07",
  });
  await insert(db, "public.posted_gifts", {
    ...common,
    id: gift,
    donation_id: donation,
    staged_gift_id: randomUUID(),
    payment_account_binding_id: randomUUID(),
    source_occurrence_key: gift,
    posting_kind: "online_intake",
    donor_id: randomUUID(),
    amount,
    fee_cover_amount_cents: 0,
    gift_date: "2026-03-07",
    receipt_eligibility: "eligible",
    posted_by_mode: "human",
  });
  const lineOf = new Map<FundName, string>();

  for (const [place, [name, share]] of lines.entries()) {
    const line = randomUUID();
    lineOf.set(name, line);
    await insert(db, "public.posted_gift_lines", {
      ...common,
      id: line,
      posted_gift_id: gift,
      line_number: place + 1,
      fund_id: funds.get(name) ?? null,
      amount: share,
    });
  }

  let number = 0;

  for (const [taken, kind] of [
    [refund, "refund_reversal"],
    [dispute, "dispute_reversal"],
  ] as const) {
    for (const [name, share] of taken?.takes ?? []) {
      number += 1;
      await insert(db, "public.posted_gift_entries", {
        ...common,
        posted_gift_id: gift,
        posted_gift_line_id: lineOf.get(name) ?? null,
        entry_kind: kind,
        amount_delta_cents: -share,
        source_key: `${taken?.id}/${lineOf.get(name)}`,
        entry_number: number,
      });
    }
  }

  if (refund) {
    await insert(db, "private.gift_refunds", {
      tenant_id: DEMO,
      donation_id: donation,
      account: ACCOUNT,
      livemode: false,
      refund_id: refund.id,
      amount: 1000,
      currency: "usd",
      state: "confirmed",
      posted: true,
    });
  }

  if (dispute) {
    await insert(db, "public.gift_disputes", {
      tenant_id: DEMO,
      donation_id: donation,
      provider_account_ref: ACCOUNT,
      livemode: false,
      payment_intent_id: intent,
      dispute_id: dispute.id,
      amount_cents: 2500,
      gift_cents: 2500,
      currency: "usd",
      status: "lost",
      loss_posted: true,
      last_event_id: randomUUID(),
      observed_at: "2026-03-16T10:00:00Z",
    });
  }
}

function balanceTransaction(
  id: string,
  created: string,
  [kind, amount, fee, intent, source]: Movement,
  availableOn = created,
) {
  const [type, category] = TYPES[kind];

  return {
    id,
    amount,
    fee,
    net: amount - fee,
    currency: "usd",
    balance_type: "payments",
    type,
    reporting_category: category,
    status: "available",
    created: Date.parse(created) / 1000,
    available_on: Date.parse(availableOn) / 1000,
    exchange_rate: null,
    source_id: source ?? (kind === "charge" ? `ch_${id.slice(4)}` : null),
    source_kind: kind === "fee" ? null : kind,
    source_livemode: kind === "fee" ? null : false,
    payment_intent: intent,
    fee_parts:
      fee === 0 ? [] : [{ amount: fee, currency: "usd", type: "stripe_fee" }],
    sha256: sha(id),
  };
}

async function placePayout(
  db: Client,
  account: string,
  {
    id,
    amount,
    created,
    arrives,
    problems,
    movements,
    automatic = true,
  }: StoryPayout,
) {
  const arrival = `${arrives}T00:00:00Z`;

  const debit = balanceTransaction(
    `txn_${id}`,
    created,
    ["payout", -amount, 0, null, id],
    arrival,
  );

  const activity = movements.map((movement, place) =>
    balanceTransaction(`${debit.id}_${place + 1}`, created, movement),
  );

  const balance = [debit, ...activity];

  await db.query("select private.keep_settlement_components($1, $2, $3, $4)", [
    DEMO,
    account,
    JSON.stringify(balance),
    `req_balance_${id}`,
  ]);
  await insert(db, "private.processor_payouts", {
    tenant_id: DEMO,
    settlement_account_id: account,
    payout_id: id,
    revision: 1,
    amount,
    currency: "usd",
    status: "paid",
    automatic,
    method: "standard",
    type: "bank_account",
    source_type: "card",
    reconciliation_status: automatic ? "completed" : "not_applicable",
    provider_created_at: created,
    arrival_date: arrival,
    balance_transaction_id: debit.id,
    evidence_sha256: sha(id),
    recorded_at: created,
  });

  if (!automatic) {
    return balance;
  }

  await db.query(
    "select private.keep_settlement_snapshot($1, $2, $3, $4, 1, clock_timestamp())",
    [DEMO, account, id, activity.map((member) => member.id)],
  );

  const { rowCount } = await db.query(
    `select 1 from private.settlement_snapshots
      where tenant_id = $1 and settlement_account_id = $2 and payout_id = $3
        and problems = $4::text[] and not private.settlement_snapshot_stale($2, $3)`,
    [DEMO, account, id, problems],
  );

  if (rowCount !== 1) {
    throw new Error(
      `Expected a current snapshot for ${id} with problems [${problems.join(", ")}]`,
    );
  }

  return balance;
}

async function placeBankRows(db: Client, entity: string, person: Person) {
  const assignment = person.rows[`${DEMO}:staff`];

  if (!assignment) {
    throw new Error("Expected the person's staff assignment");
  }

  const account = BANK_ACCOUNT;

  const common = {
    tenant_id: DEMO,
    legal_entity_id: entity,
    currency: "usd",
  };

  await insert(db, "private.tenant_bank_accounts", {
    ...common,
    id: account,
    label: "Operating",
    last4: "4821",
    created_at: "2026-03-01T10:00:00Z",
    created_by: person.userId,
    created_by_assignment_id: assignment,
  });

  for (const [date, amount] of BANK_ROWS) {
    await insert(db, "private.bank_evidence_observations", {
      ...common,
      bank_account_id: account,
      observation_id: randomUUID(),
      source_lane: "staff_confirmed",
      standing: "observed",
      booking_status: "posted",
      bank_date: date,
      direction: "money_in",
      amount_minor: amount,
      explanation: "Seen at the bank.",
      recorded_at: "2026-03-27T10:00:00Z",
      recorded_by: person.userId,
      recorded_by_assignment_id: assignment,
    });
  }
}

async function takeAway(
  db: Client,
  table: string,
  where: string,
  ids: [string, string],
) {
  const name = table.split(".")[1];
  await db.query(`alter table ${table} disable trigger ${name}_no_mutate`);
  await db.query(`delete from ${table} where tenant_id = $1 and ${where}`, ids);
  await db.query(
    `alter table ${table} enable always trigger ${name}_no_mutate`,
  );
}

export async function removePayoutRows(db: Client, tenant: string) {
  const ours =
    "select id from public.donations where tenant_id = $1 and provider_account_ref = $2";

  const gifts = `select id from public.posted_gifts where tenant_id = $1 and donation_id in (${ours})`;
  await db.query("set local session_replication_role = replica");

  for (const table of KEPT) {
    await takeAway(db, table, "settlement_account_id = $2", [
      tenant,
      SETTLEMENT_ACCOUNT,
    ]);
  }

  await db.query(
    "delete from private.settlement_accounts where tenant_id = $1 and id = $2 and provider_account_id = $3",
    [tenant, SETTLEMENT_ACCOUNT, ACCOUNT],
  );

  await takeAway(
    db,
    "private.bank_evidence_observations",
    "bank_account_id = $2",
    [tenant, BANK_ACCOUNT],
  );
  await takeAway(db, "private.tenant_bank_accounts", "id = $2", [
    tenant,
    BANK_ACCOUNT,
  ]);

  for (const table of [
    "public.posted_gift_entries",
    "public.posted_gift_lines",
  ]) {
    await takeAway(db, table, `posted_gift_id in (${gifts})`, [
      tenant,
      ACCOUNT,
    ]);
  }

  await takeAway(db, "public.posted_gifts", `id in (${gifts})`, [
    tenant,
    ACCOUNT,
  ]);
  await db.query(
    "delete from private.gift_refunds where tenant_id = $1 and account = $2",
    [tenant, ACCOUNT],
  );
  await db.query(
    "delete from public.gift_disputes where tenant_id = $1 and provider_account_ref = $2",
    [tenant, ACCOUNT],
  );
  await db.query(`delete from public.donations where id in (${ours})`, [
    tenant,
    ACCOUNT,
  ]);
  await db.query(
    "delete from public.funds where tenant_id = $1 and id = any($2::uuid[])",
    [tenant, FUNDS.map(([, id]) => id)],
  );
}

export async function removePayouts(env: AuthMailEnv) {
  await withOwner(env, async (db) => {
    await db.query("begin");
    await removePayoutRows(db, DEMO);
    await db.query("commit");
  });
}

export async function placePayouts(env: AuthMailEnv, person: Person) {
  await withOwner(env, async (db) => {
    const { rows } = await db.query<{ id: string }>(
      "select id from public.legal_entities where tenant_id = $1",
      [DEMO],
    );

    const [entity] = rows;

    if (!entity || rows.length > 1) {
      throw new Error("Expected one legal entity in the demo organization");
    }

    await db.query("begin");
    const funds = new Map<FundName, string>(FUNDS);

    for (const [name, fund] of funds) {
      await insert(db, "public.funds", {
        id: fund,
        tenant_id: DEMO,
        legal_entity_id: entity.id,
        name,
        public_visibility: "hidden",
      });
    }

    await db.query("set constraints all immediate");
    await db.query("set local session_replication_role = replica");
    const account = SETTLEMENT_ACCOUNT;
    await insert(db, "private.settlement_accounts", {
      tenant_id: DEMO,
      legal_entity_id: entity.id,
      id: account,
      provider_account_id: ACCOUNT,
      livemode: false,
      pass_stage: "balance",
      pass_started_at: new Date().toISOString(),
      pass_until: "2026-03-27T09:00:00Z",
    });

    for (const gift of GIFTS) {
      await placeGift(db, entity.id, funds, gift);
    }

    const items = [];

    for (const payout of Object.values(PAYOUTS)) {
      items.push(...(await placePayout(db, account, payout)));
    }

    await db.query(
      `select private.keep_settlement_balance_page(a, $2::jsonb, clock_timestamp())
         from private.settlement_accounts as a where a.id = $1`,
      [
        account,
        JSON.stringify({
          has_more: false,
          items: items.toSorted((a, b) => b.created - a.created),
        }),
      ],
    );

    await db.query(
      `select private.keep_settlement_balance_windows(a)
         from private.settlement_accounts as a where a.id = $1`,
      [account],
    );

    await db.query(
      `update private.settlement_accounts
          set complete_until = pass_until, payouts_complete_until = pass_until,
              last_complete_pass_at = clock_timestamp(), last_read_at = pass_started_at,
              pass_stage = null, pass_started_at = null, pass_until = null
        where tenant_id = $1 and id = $2`,
      [DEMO, account],
    );
    await placeBankRows(db, entity.id, person);
    await db.query("commit");
  });
}
