import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import { effectsKit } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { storedFile } from "../issue-1086/bank-evidence-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  claimEvent,
  outcomeOf,
  role,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { addFund } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import {
  addDonor,
  approve,
  booksOf,
  confirmNativePolicy,
  prepare,
  sha256,
  whileBooksCanStart,
} from "./native-books-harness";

export const FILES = "private.accounting_opening_files";

export const SETTLE_ALL = "SET CONSTRAINTS ALL IMMEDIATE";

const ARGUMENTS = {
  read_opening_package: ["p_tenant_id", "p_legal_entity_id", "p_preparation"],
  keep_opening_file: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_file_id",
    "p_shows",
    "p_label",
    "p_correlation_id",
  ],
  start_opening_file: ["p_file_name", "p_content_type", "p_byte_size"],
  pending_opening_file: ["p_file_id"],
  open_opening_file: ["p_file_id"],
} as const;

type OpeningCall = keyof typeof ARGUMENTS;

export const OPENING_CALLS = [
  "read_opening_package",
  "keep_opening_file",
  "start_opening_file",
  "pending_opening_file",
  "open_opening_file",
] as const satisfies readonly OpeningCall[];

const isOpeningCall = (name: string): name is OpeningCall => name in ARGUMENTS;

export async function callOpenings(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isOpeningCall(name)) {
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
    `SELECT public.${name}(${ARGUMENTS[name]
      .map((argument, index) => `${argument} => $${index + 1}`)
      .join(", ")}) AS r`,
    ARGUMENTS[name].map((argument) => args[argument] ?? null),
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

export type Shows =
  | "donor_terms"
  | "accountant_schedule"
  | "unpaid_bills"
  | "other_record";

export const keeping = (
  org: Org,
  file: string,
  extra: JsonObject = {},
): JsonObject => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_file_id: file,
  p_shows: "accountant_schedule",
  p_label: "Schedule of restrictions",
  p_correlation_id: randomUUID(),
  ...extra,
});

export const uploaded = async (db: Client, who: Staff) =>
  await storedFile(db, who, {
    sha: sha256(randomUUID()),
    kind: "opening_evidence",
  });

export const keep = async (
  db: Client,
  org: Org,
  file: string,
  extra: JsonObject = {},
  who = org.finance,
) =>
  await callOpenings(db, who, "keep_opening_file", keeping(org, file, extra));

export async function kept(
  db: Client,
  org: Org,
  shows: Shows = "accountant_schedule",
) {
  const file = await uploaded(db, org.finance);
  const { data, error } = await keep(db, org, file, { p_shows: shows });

  if (error || readRow(data).outcome !== "applied") {
    throw new Error(`The file was not kept: ${JSON.stringify(error ?? data)}`);
  }

  return file;
}

export type Line = JsonObject & { account: string; balance: number };

export type Package = {
  old_books_after_opening: "none" | "exist" | null;
  lines: JsonObject[];
};

export const packageOf = (
  lines: JsonObject[],
  after: Package["old_books_after_opening"] = "none",
): Package => ({ old_books_after_opening: after, lines });

type Saving = {
  outside?: "none" | "exist";
  after?: Package["old_books_after_opening"];
  attested?: boolean;
  answers?: JsonObject;
  extra?: JsonObject;
  who?: Staff;
};

export async function attestationOf(
  db: Client,
  org: Org,
  outside: "none" | "exist",
) {
  const books = await booksOf(db, org);

  return readText(readRow(readRow(books.package_attestations)[outside]).sha256);
}

export const save = async (
  db: Client,
  org: Org,
  lines: JsonObject[],
  {
    outside = "exist",
    after = outside === "exist" ? "none" : null,
    attested = false,
    answers = {},
    extra = {},
    who = org.finance,
  }: Saving = {},
) =>
  await prepare(
    db,
    org,
    { outside_books: outside, package: packageOf(lines, after), ...answers },
    {
      p_attested: attested,
      p_attestation_sha256: await attestationOf(db, org, outside),
      ...extra,
    },
    who,
  );

export async function saved(
  db: Client,
  org: Org,
  lines: JsonObject[],
  saving: Saving = {},
) {
  const { data, error } = await save(db, org, lines, saving);

  if (error || readRow(data).outcome !== "applied") {
    throw new Error(
      `The package was not saved: ${JSON.stringify(error ?? data)}`,
    );
  }

  return readInteger(readRow(data).preparation);
}

export async function packageAt(
  db: Client,
  org: Org,
  preparation: number,
  who = org.finance,
) {
  const { data, error } = await callOpenings(db, who, "read_opening_package", {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_preparation: preparation,
  });

  if (error) {
    throw new Error(`${error.code} ${error.message}`);
  }

  return readRow(data);
}

export function rowsIn(value: unknown) {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected a list");
  }

  return readRows(value);
}

export async function findingsOf(
  db: Client,
  org: Org,
  lines: JsonObject[],
  saving: Saving = {},
) {
  const preparation = await saved(db, org, lines, saving);

  return rowsIn((await packageAt(db, org, preparation)).findings);
}

export const open = async (
  db: Client,
  org: Org,
  extra: JsonObject = {},
  who = org.finance,
) =>
  await whileBooksCanStart(db, async () => {
    const answer = await approve(db, org, extra, who);

    if (answer.error === null) {
      await role(db, null);
      await db.query(SETTLE_ALL);
      await db.query("SET CONSTRAINTS ALL DEFERRED");
    }

    return answer;
  });

export async function opened(db: Client, org: Org) {
  const { data, error } = await open(db, org);

  if (error || readRow(data).outcome !== "applied") {
    throw new Error(`The books did not open: ${JSON.stringify(error ?? data)}`);
  }

  return readText(readRow(data).entry_id);
}

export async function openingOrg(
  db: Client,
  choices: JsonObject = {},
  started?: Org,
) {
  const org = started ?? (await startedOrg(db));
  await saved(db, org, []);
  await confirmNativePolicy(db, org, {
    opening_restriction_evidence: "accountant_schedule",
    ...choices,
  });
  const fund = await addFund(db, org);

  return { org, fund };
}

export async function giftToFund(
  db: Client,
  org: Org,
  fund: string,
  date: string,
  amount = 5000,
  second: { fund: string; amount: number } | null = null,
) {
  const donor = await addDonor(db, org.tenant);
  const gift = randomUUID();
  await db.query(
    `INSERT INTO public.posted_gifts
       (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
        amount, fee_cover_amount_cents, currency, gift_date, receipt_eligibility, posted_by_mode)
     VALUES ($1, $2, $3, 'manual', $4, $5, $7, 0, 'usd', $6, 'eligible', 'human')`,
    [
      gift,
      org.tenant,
      `manual:${gift}`,
      donor,
      org.entity,
      date,
      amount + (second?.amount ?? 0),
    ],
  );
  await db.query(
    `INSERT INTO public.posted_gift_lines
       (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount)
     SELECT $1, $2, $3, 'usd', line, target, cents
       FROM (VALUES (1, $4::uuid, $5::bigint), (2, $6::uuid, $7::bigint)) AS given (line, target, cents)
      WHERE target IS NOT NULL`,
    [
      org.tenant,
      gift,
      org.entity,
      fund,
      amount,
      second?.fund ?? null,
      second?.amount ?? null,
    ],
  );

  return gift;
}

export async function workerFund(db: Client, org: Org) {
  await role(db, null);
  const fund = randomUUID();
  await db.query("SET LOCAL session_replication_role = replica");
  await db.query(
    `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, currency, fund_kind,
       missionary_id, restriction_class, fund_code)
     VALUES ($1, $2, $3, 'Worker of the north', 'usd', 'missionary', gen_random_uuid(), 'unrestricted', 'workers-own')`,
    [fund, org.tenant, org.entity],
  );
  await db.query("SET LOCAL session_replication_role = origin");

  return fund;
}

export async function giftMovedTo(
  db: Client,
  who: Staff,
  gift: string,
  fund: string,
) {
  await role(db, null);
  await db.query(
    `INSERT INTO public.posted_gift_successors
       (tenant_id, posted_gift_id, revision, command_id, command_digest, action, reason,
        actor_user_id, actor_assignment_id, posted_gift_line_id, previous_fund_id, fund_id,
        created_at)
     SELECT l.tenant_id, l.posted_gift_id, 1, gen_random_uuid(),
            decode(repeat('00', 32), 'hex'), 'fund_correction', 'fixture', $2, $3,
            l.id, l.fund_id, $4, '2025-09-01T12:00:00Z'
       FROM public.posted_gift_lines AS l
      WHERE l.posted_gift_id = $1 AND l.line_number = 1`,
    [gift, who.user, who.assignment, fund],
  );
}

export async function changeOfGift(
  db: Client,
  gift: string,
  kind: string,
  amount: number,
  at: string,
  line: 1 | null = 1,
) {
  await role(db, null);
  await db.query(
    `INSERT INTO public.posted_gift_entries
       (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
        entry_kind, amount_delta_cents, source_key, effective_at)
     SELECT tenant_id, posted_gift_id, CASE WHEN $5::int IS NOT NULL THEN id END,
            legal_entity_id, currency, $2, $3, gen_random_uuid()::text, $4
       FROM public.posted_gift_lines WHERE posted_gift_id = $1 AND line_number = 1`,
    [gift, kind, amount, at, line],
  );
}

export const secondsAt = (at: string) => Math.floor(Date.parse(at) / 1000);

export type Told = {
  status: string;
  cents: number;
  at: string;
  created?: string;
  currency?: string;
  id?: string;
  taken?: boolean;
  worked?: boolean;
};

type GiftLine = {
  amount: number;
  fund?: string;
  missionary?: string;
  fee?: true;
};

export function givingKit(db: Client) {
  let now = "2025-06-30T12:00:00Z";
  const kit = effectsKit(db, () => secondsAt(now));

  async function given(
    org: Books,
    at: string,
    lines: GiftLine[] = [{ amount: 10_000, fund: org.fund }],
  ) {
    now = at;
    const stage = await kit.stage(org, org.admin, { lines });
    await kit.clearHolds(org.admin, stage.stageId);

    return stage;
  }

  type Stage = Awaited<ReturnType<typeof given>>;

  async function postedAt(org: Books, at: string, lines?: GiftLine[]) {
    const stage = await given(org, at, lines);

    return { stage, gift: (await kit.approve(stage)).posted_gift_id };
  }

  async function workedOff(kind: "refund" | "dispute", event: string) {
    const claimed = await claimEvent(db, event);
    await kit.machine("select public.defer_payment_event($1,$2) r", [
      event,
      claimed.attempt,
    ]);

    const job = await kit.machine(
      `select public.claim_deferred_${kind}($1) r`,
      [event],
    );

    const { outcome } = await kit.machine(
      `select public.reduce_deferred_${kind}($1,$2) r`,
      [event, job.attempt],
    );

    return outcome;
  }

  async function heard(
    side: Side,
    kind: "refund" | "dispute",
    pi: string,
    {
      status,
      cents,
      at,
      created,
      currency = "usd",
      id,
      taken = false,
      worked = true,
    }: Told,
  ) {
    const object: JsonObject & { id: string } = {
      id:
        id ??
        `${kind === "refund" ? "re" : "dp"}_${randomUUID().replaceAll("-", "")}`,
      object: kind,
      status,
      amount: cents,
      currency,
      livemode: false,
      payment_intent: pi,
    };

    if (created) {
      object.created = secondsAt(created);
    }

    if (taken) {
      object.balance_transaction = "txn_taken";
    }

    const refundType = status === "failed" ? "refund.failed" : "refund.updated";

    const event = await storeEvent(db, side, {
      type: kind === "dispute" ? "charge.dispute.updated" : refundType,
      created: secondsAt(at),
      payload: (base) => ({ ...base, data: { object } }),
    });

    const outcome = worked ? await workedOff(kind, event.id) : null;

    return { id: object.id, event: event.id, outcome };
  }

  async function chargeRefunded(
    side: Side,
    { pi }: Pick<Stage, "pi">,
    cents: number,
    at: string,
  ) {
    const event = await storeEvent(db, side, {
      type: "charge.refunded",
      created: secondsAt(at),
      payload: (base) => ({
        ...base,
        data: {
          object: {
            id: `ch_${randomUUID().replaceAll("-", "")}`,
            object: "charge",
            amount_refunded: cents,
            currency: "usd",
            livemode: false,
            payment_intent: pi,
          },
        },
      }),
    });

    return await workedOff("refund", event.id);
  }

  const refund = (org: Side, { pi }: Pick<Stage, "pi">, told: Told) =>
    heard(org, "refund", pi, told);

  const dispute = (org: Side, { pi }: Pick<Stage, "pi">, told: Told) =>
    heard(org, "dispute", pi, told);

  async function refundByStaff(org: Books, gift: string, cents: number) {
    await kit.rows(
      "insert into private.staff_refund_activation(tenant_id) values($1)",
      [org.tenant],
    );
    outcomeOf(
      await asCaller(
        db,
        org.admin,
        "select public.set_contribution_approval_policy('no_approval_required','{}','{}','Reviewed',true) r",
      ),
    );

    return outcomeOf(
      await asCaller(
        db,
        org.admin,
        "select public.request_gift_refund($1,$2,null,$3,'Asked by the donor',true) r",
        [gift, cents, randomUUID()],
      ),
    );
  }

  return {
    ...kit,
    given,
    posted: postedAt,
    chargeRefunded,
    refund,
    dispute,
    workedOff,
    refundByStaff,
  };
}

export const BANK = "1000";

export const NET_ASSETS = "3000";

export const RESTRICTED_NET_ASSETS = "3100";

export const carried = (
  account: string,
  fund: string,
  balance: number,
  extra: JsonObject = {},
): Line => ({
  account,
  fund_id: fund,
  balance,
  closing_balance: balance,
  ...extra,
});

export const simple = (fund: string, cents = 100_000) => [
  carried(BANK, fund, cents),
  carried(NET_ASSETS, fund, -cents),
];

export async function sampleOpening(db: Client, started?: Org) {
  const { org, fund: general } = await openingOrg(db, {}, started);
  const relief = await addFund(db, org);
  const endowment = await addFund(db, org);
  const schedule = await kept(db, org);
  const bills = await kept(db, org, "unpaid_bills");
  const gift = await giftToFund(db, org, relief, "2025-11-03", 50_000);

  const lines = [
    carried(BANK, general, 1_250_000),
    carried("1120", general, 5000, { gift_reference: "Dispute DP-17" }),
    carried("1300", general, 100_000),
    carried("1500", general, 800_000, {
      closing_balance: 820_000,
      reason: "A van sold last year was still in the old books.",
    }),
    carried("1590", general, -200_000),
    carried("2100", general, -45_000, { file_id: bills }),
    carried(NET_ASSETS, general, -1_910_000, {
      closing_balance: -1_930_000,
      reason: "A van sold last year was still in the old books.",
    }),
    carried(BANK, relief, 600_000),
    carried("2300", relief, -50_000, { gift_id: gift }),
    carried("2400", relief, -30_000, { gift_reference: "Held gift 2025-88" }),
    carried("2500", relief, -100_000),
    carried(RESTRICTED_NET_ASSETS, relief, -300_000, {
      purpose: "Wells in the northern region",
      ends_on: "2030-12-31",
      date_alone: false,
      perpetual: false,
      file_id: schedule,
    }),
    carried(RESTRICTED_NET_ASSETS, relief, -120_000, {
      purpose: "Emergency food",
      perpetual: false,
      file_id: schedule,
    }),
    carried("1400", endowment, 1_000_000),
    carried(RESTRICTED_NET_ASSETS, endowment, -900_000, {
      purpose: "Capital kept for good; its income pays for training",
      perpetual: true,
      file_id: schedule,
    }),
    carried(NET_ASSETS, endowment, -100_000),
  ];

  return { org, general, relief, endowment, schedule, bills, gift, lines };
}
