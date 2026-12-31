import { z } from "zod";

import { staffWorkerName } from "../../../../../packages/api/src/shared/staff-worker-name";
import { ledgerGifts } from "./staff-report-document";

import type { Json, JsonObject } from "@asym/database/types";

type Tables = Readonly<Record<string, readonly JsonObject[] | undefined>>;

type Viewer = {
  seesGivers?: boolean;
  seesDisputes?: boolean;
  seesProviderIds?: boolean;
};

const requestSchema = z.strictObject({
  p_donor_id: z.string(),
  p_limit: z.int().min(1).max(100),
});

const text = z.string().nullish();

const intakeSchema = z.looseObject({
  id: z.string(),
  donor_id: text,
  created_at: text,
  gift_date: text,
  is_anonymous: z.boolean().nullish(),
  stripe_charge_id: text,
  stripe_payment_intent_id: text,
});

const headerSchema = z.looseObject({
  id: z.string(),
  amount: z.coerce.number(),
  fee_cover_amount_cents: z.coerce.number().nullish(),
  posted_at: z.string(),
});

const lineSchema = z.looseObject({
  posted_gift_id: z.string(),
  currency: z.string(),
  recorded_outside_asym: z.boolean(),
});

const pledgeSchema = z.looseObject({
  donor_id: text,
  giver_withheld: z.boolean().optional(),
  next_payment_date: text,
  status: text,
});

const commitmentSchema = z.looseObject({
  commitment_status: z.string(),
  donor_id: text,
  giver_withheld: z.boolean().optional(),
});

const workerSchema = z.looseObject({
  id: z.string(),
  party: z
    .looseObject({
      display_name: z.string().nullable(),
      public_alias: z.string().nullable(),
      security_level: z.string().nullable(),
    })
    .nullish(),
});

const DONOR = [
  "id",
  "profile_id",
  "ministry_assignment_id",
  "name",
  "email",
  "phone",
  "avatar_url",
  "location",
  "organization",
  "title",
  "type",
  "status",
  "tags",
  "notes",
  "created_at",
  "updated_at",
];

const DONATION = [
  "id",
  "donor_id",
  "missionary_id",
  "fund_id",
  "amount",
  "currency",
  "status",
  "intake_format",
  "is_recurring",
  "recurring_interval",
  "pledge_id",
  "gift_date",
  "refund_amount",
  "refunded_at",
  "created_at",
  "updated_at",
];

const STAGED = [
  "id",
  "donation_id",
  "fund_id",
  "missionary_id",
  "status",
  "receipt_status",
  "crm_post_status",
  "twenty_record_id",
  "gift_date",
  "paid_at",
];

const ALLOCATION = [
  "id",
  "staged_gift_id",
  "amount",
  "fund_id",
  "missionary_id",
  "memo",
  "is_fee_cover",
];

const ADJUSTMENT = [
  "id",
  "donation_id",
  "status",
  "effective_values",
  "created_at",
];

const DISPUTE = [
  "donation_id",
  "status",
  "amount_cents",
  "gift_cents",
  "reserved_cents",
  "currency",
];

const FUND = [
  "id",
  "name",
  "missionary_id",
  "goal_amount",
  "start_date",
  "end_date",
  "system_purpose",
  "fund_kind",
  "restriction_class",
];

const POLICY = [
  "ownership_mode",
  "suppressed_gates",
  "stronger_approval_categories",
];

const pick = (row: JsonObject, columns: readonly string[]): JsonObject =>
  Object.fromEntries(columns.map((column) => [column, row[column] ?? null]));

const textOf = (value: Json | undefined) =>
  z
    .string()
    .catch("")
    .parse(value ?? "");

const byId = (rows: readonly JsonObject[]) =>
  rows.toSorted((left, right) =>
    textOf(left.id).localeCompare(textOf(right.id)),
  );

const byAge = (rows: readonly JsonObject[]) =>
  byId(rows).toSorted((left, right) =>
    textOf(left.created_at).localeCompare(textOf(right.created_at)),
  );

function idsNamed(value: Json, names: ReadonlySet<string>): string[] {
  const found: string[] = [];

  JSON.stringify(value, (name, item: Json) => {
    if (names.has(name) && textOf(item) !== "") {
      found.push(textOf(item));
    }

    return item;
  });

  return found;
}

type Gift = {
  anonymous: boolean;
  posted: boolean;
  id: string;
  donation: string | null;
  day: string;
  seq: string;
  currency: string | null;
  lines: { cents: number; fund: string | null; missionary: string | null }[];
};

const newestFirst = (left: Gift, right: Gift) =>
  right.day.localeCompare(left.day) ||
  right.seq.localeCompare(left.seq) ||
  right.id.localeCompare(left.id);

function giftsOf(tables: Tables, donorId: string, seesGivers: boolean): Gift[] {
  const headers = new Map(
    headerSchema
      .array()
      .parse(tables.posted_gifts ?? [])
      .map((header) => [header.id, header]),
  );

  const inLineOrder = tables.posted_gift_effective_lines?.toSorted(
    (left, right) =>
      Number(left.line_number ?? 0) - Number(right.line_number ?? 0),
  );

  const own = ledgerGifts({
    ...tables,
    posted_gift_effective_lines: inLineOrder ?? [],
  }).filter(
    (gift) => gift.donor === donorId && (seesGivers || !gift.anonymous),
  );

  const posted = own.flatMap((gift) =>
    gift.posted
      ? [{ ...gift, seq: headers.get(gift.id)?.posted_at ?? "" }]
      : [],
  );

  const linked = new Set(
    (tables.posted_gifts ?? []).map((header) => header.donation_id),
  );

  const legacy = new Map(own.map((gift) => [gift.id, gift]));

  const intake = intakeSchema
    .array()
    .parse(tables.donations ?? [])
    .filter(
      (row) =>
        row.donor_id === donorId &&
        !linked.has(row.id) &&
        (seesGivers || row.is_anonymous !== true),
    )
    .map((row) => ({
      posted: false,
      anonymous: row.is_anonymous === true,
      id: row.id,
      donation: row.id,
      day: (row.gift_date ?? row.created_at ?? "").slice(0, 10),
      seq: row.created_at ?? "",
      currency: legacy.get(row.id)?.currency ?? null,
      lines: legacy.get(row.id)?.lines ?? [],
    }));

  return [...posted, ...intake].toSorted(newestFirst);
}

type Target = { id: string | null; currency: string | null; cents: number };

const nullsLast = (left: string | null, right: string | null) =>
  Number(left === null) - Number(right === null) ||
  (left ?? "").localeCompare(right ?? "");

function groupCents(entries: (Target & { day: string })[], key: string) {
  const groups = new Map<string, Target & { day: string }>();

  for (const entry of entries) {
    const name = JSON.stringify([entry.id, entry.currency]);
    const group = groups.get(name);
    groups.set(
      name,
      group ? { ...group, cents: group.cents + entry.cents } : entry,
    );
  }

  return [...groups.values()]
    .toSorted(
      (left, right) =>
        right.day.localeCompare(left.day) ||
        nullsLast(left.id, right.id) ||
        nullsLast(left.currency, right.currency),
    )
    .map(({ id, currency, cents }) => ({ [key]: id, currency, cents }));
}

function givingOf(gifts: Gift[], limit: number) {
  const listed = new Set(gifts.slice(0, limit));

  const money = gifts.flatMap((gift) =>
    gift.lines
      .filter((line) => line.cents > 0)
      .map((line) => ({
        ...line,
        gift,
        day: gift.day,
        currency: gift.currency,
      })),
  );

  const currencies = [...new Set(money.map((line) => line.currency))].toSorted(
    nullsLast,
  );

  const total = (lines: typeof money) =>
    lines.reduce((sum, line) => sum + line.cents, 0);

  return {
    gifts_truncated: gifts.length > limit,
    last_gift_on: money[0]?.gift.day ?? null,
    by_currency: currencies.map((currency) => {
      const own = money.filter((line) => line.currency === currency);

      return {
        currency,
        lifetime_cents: total(own),
        unlisted_cents: total(own.filter((line) => !listed.has(line.gift))),
      };
    }),
    by_fund: groupCents(
      money.flatMap((line) =>
        line.fund !== null || line.missionary === null
          ? [{ ...line, id: line.fund }]
          : [],
      ),
      "fund_id",
    ),
    by_worker: groupCents(
      money.flatMap((line) =>
        line.missionary === null ? [] : [{ ...line, id: line.missionary }],
      ),
      "missionary_id",
    ),
  };
}

function postedOnlyGift(tables: Tables, gift: Gift) {
  const header = headerSchema
    .array()
    .parse(tables.posted_gifts ?? [])
    .find((row) => row.id === gift.id);

  const line = lineSchema
    .array()
    .parse(tables.posted_gift_effective_lines ?? [])
    .find((row) => row.posted_gift_id === gift.id);

  return {
    donation_id: null,
    is_anonymous: gift.anonymous,
    id: gift.id,
    gift_date: gift.day,
    posted_at: gift.seq,
    currency: line?.currency ?? null,
    posted_cents: (header?.amount ?? 0) - (header?.fee_cover_amount_cents ?? 0),
    current_cents: gift.lines.reduce((sum, { cents }) => sum + cents, 0),
    recorded_outside_asym: line?.recorded_outside_asym ?? null,
    lines: gift.lines
      .toSorted(
        (left, right) =>
          nullsLast(left.fund, right.fund) ||
          nullsLast(left.missionary, right.missionary),
      )
      .map(({ cents, fund, missionary }) => ({
        fund_id: fund,
        missionary_id: missionary,
        cents,
      })),
  };
}

function importedRow(tables: Tables, gift: Gift): JsonObject {
  const known = tables.staff_posted_contribution_rows?.find(
    (row) => row.donation_id === gift.id,
  );

  const nameOf = (fund: string | null) =>
    textOf(tables.funds?.find((row) => row.id === fund)?.name) || null;

  const workers = workerSchema.array().parse(tables.missionaries ?? []);

  return (
    known ?? {
      donation_id: gift.id,
      correction_state: "none",
      line_count: gift.lines.length,
      lines: gift.lines.map(({ cents, fund, missionary }, index) => ({
        line_number: index + 1,
        fund_id: fund,
        fund_name: nameOf(fund),
        missionary_id: missionary,
        worker_public_name:
          missionary === null
            ? null
            : staffWorkerName(
                workers.find((worker) => worker.id === missionary)?.party,
              ),
        is_fee_cover: false,
        amount: cents,
      })),
    }
  );
}

function commitmentsOf(tables: Tables, donorId: string) {
  const pledges = pledgeSchema
    .array()
    .parse(tables.donor_pledges ?? [])
    .filter((row) => row.donor_id === donorId && !row.giver_withheld);

  const monthly = commitmentSchema
    .array()
    .parse(tables.recurring_groups ?? [])
    .filter((row) => row.donor_id === donorId && !row.giver_withheld)
    .map((row) => row.commitment_status);

  const countOf = (statuses: string[]) =>
    pledges.filter((row) => statuses.includes(row.status ?? "")).length;

  const monthlyOf = (statuses: string[]) =>
    monthly.filter((status) => statuses.includes(status)).length;

  return {
    active:
      countOf(["active"]) + monthlyOf(["active", "past_due", "stop_pending"]),
    at_risk:
      pledges.filter(
        (row) =>
          row.status === "active" &&
          Date.parse(row.next_payment_date ?? "") < Date.now(),
      ).length + monthlyOf(["past_due"]),
    lapsed: countOf(["lapsed", "cancelled"]) + monthlyOf(["cancelled"]),
  };
}

export function crmPersonRecordDocument(
  tables: Tables,
  body: unknown,
  viewer: Viewer = {},
): JsonObject | null {
  const { p_donor_id: donorId, p_limit: limit } = requestSchema.parse(body);
  const donor = (tables.donors ?? []).find((row) => row.id === donorId);

  if (!donor) {
    return null;
  }

  const gifts = giftsOf(tables, donorId, viewer.seesGivers ?? true);
  const listed = gifts.slice(0, limit);
  const donationIds = new Set(listed.flatMap((gift) => gift.donation ?? []));

  const about = (table: string) =>
    (tables[table] ?? []).filter((row) =>
      donationIds.has(textOf(row.donation_id)),
    );

  const staged = byId(about("staged_gifts")).map((row) =>
    pick(
      (viewer.seesProviderIds ?? true)
        ? row
        : { ...row, twenty_record_id: null },
      STAGED,
    ),
  );

  const stagedIds = new Set(staged.map((row) => row.id));

  const record: JsonObject = {
    ...givingOf(gifts, limit),
    gifts: listed.map((gift) =>
      gift.donation === null
        ? postedOnlyGift(tables, gift)
        : {
            donation_id: gift.donation,
            is_posted: gift.posted,
            is_anonymous: gift.anonymous,
          },
    ),
    donations: byId(
      (tables.donations ?? []).filter((row) => donationIds.has(textOf(row.id))),
    ).map((row) => ({
      ...pick(row, DONATION),
      has_provider_charge:
        textOf(row.stripe_charge_id) !== "" ||
        textOf(row.stripe_payment_intent_id) !== "",
    })),
    staged_gifts: staged,
    allocations: byAge(tables.staged_gift_allocations ?? [])
      .filter((row) => stagedIds.has(row.staged_gift_id ?? null))
      .map((row) => pick(row, ALLOCATION)),
    corrections: byAge(about("contribution_corrections")).map((row) =>
      pick(row, ["donation_id", "status"]),
    ),
    correction_requests: byAge(about("contribution_correction_requests"))
      .filter(
        (row) => row.status === "pending" && textOf(row.posted_gift_id) === "",
      )
      .map((row) => pick(row, ["donation_id", "status"])),
    adjustments: byAge(about("contribution_adjustments")).map((row) =>
      pick(row, ADJUSTMENT),
    ),
    posted_rows: about("staff_posted_contribution_rows").map((row) => ({
      ...row,
    })),
    imported_rows: listed
      .filter((gift) => gift.donation === null)
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map((gift) => importedRow(tables, gift)),
    disputes:
      (viewer.seesDisputes ?? true)
        ? byId(about("gift_disputes"))
            .filter((row) => row.status === "open" || row.status === "lost")
            .map((row) => pick(row, DISPUTE))
        : [],
  };

  const fundIds = new Set(idsNamed(record, new Set(["fund_id", "fundId"])));

  const funds = byId(tables.funds ?? [])
    .filter(
      (row) => fundIds.has(textOf(row.id)) && textOf(row.system_purpose) === "",
    )
    .map((row) => pick(row, FUND));

  const workerIds = new Set([
    donor.ministry_assignment_id,
    ...idsNamed({ record, funds }, new Set(["missionary_id", "missionaryId"])),
  ]);

  const [policy] = tables.contribution_approval_policies ?? [];

  return {
    ...record,
    donor: pick(donor, DONOR),
    commitments: commitmentsOf(tables, donorId),
    funds,
    workers: workerSchema
      .array()
      .parse(byId(tables.missionaries ?? []))
      .filter((worker) => workerIds.has(worker.id))
      .map(({ id, party }) => ({ id, name: staffWorkerName(party) })),
    approval_policy: policy ? pick(policy, POLICY) : null,
  };
}
