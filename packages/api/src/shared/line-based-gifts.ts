import { z } from "zod";

import { toApiHttpError } from "./http-errors";

import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

export const COUNTED_INTAKE_FILTER =
  "intake_format.eq.legacy_header,status.in.(processing,completed,failed,refunded)";

const COUNTED_LINE_BASED_STATUSES = new Set([
  "processing",
  "completed",
  "failed",
  "refunded",
]);

export function isCountedIntake(row: {
  intake_format?: string | null;
  status?: string | null;
}): boolean {
  return (
    row.intake_format !== "line_based" ||
    COUNTED_LINE_BASED_STATUSES.has(row.status ?? "")
  );
}

export type LineBasedGiftLine = {
  donation_id: string;
  line_number: number;
  fund_id: string | null;
  fund_name: string | null;
  missionary_id: string | null;
  worker_public_name: string | null;
  is_fee_cover: boolean;
  amount: number;
};

export type GiftHold = {
  id: string;
  reason: string;
  label: string | null;
  createdAt: string | null;
  resolvedAt: string | null;
  resolutionReason: string | null;
};

export type LineBasedGiftRpcClient = Pick<SupabaseClient<Database>, "rpc">;

export type LineBasedGiftTableClient = Pick<SupabaseClient<Database>, "from">;

type StaffPostedLinesArgs =
  Database["public"]["Functions"]["posted_gift_effective_lines_for_staff"]["Args"];

type MissionaryPostedLinesArgs =
  Database["public"]["Functions"]["missionary_posted_effective_lines"]["Args"];

type StaffPostedLineRow =
  Database["public"]["Functions"]["posted_gift_effective_lines_for_staff"]["Returns"][number];

interface GiftHoldRow {
  id: string;
  reason: string;
  created_at: string | null;
  resolved_at: string | null;
  resolution_reason: string | null;
}

const bigintCentsSchema = z.union([
  z.number(),
  z
    .string()
    .trim()
    .regex(/^-?\d+$/)
    .transform(Number),
]);

function parseCents(value: number | string): number {
  const parsed = bigintCentsSchema.safeParse(value);

  if (!parsed.success) {
    throw new TypeError("Gift read returned a malformed cent amount");
  }

  return parsed.data;
}

function parseFeeCoverCents(value: number | string | null | undefined): number {
  return value === undefined || value === null ? 0 : parseCents(value);
}

const optionalText = z.string().nullable().catch(null);
const anonymityFlag = z.boolean().nullable().catch(null);

function nullableText(value: string | null | undefined): string | null {
  return optionalText.parse(value);
}

function textOrEmpty(value: string | null | undefined): string {
  return nullableText(value) ?? "";
}

function failClosedAnonymous(value: boolean | null | undefined): boolean {
  return value !== false;
}

export const GIFT_LINES_PAGE = 500;

export async function loadLineBasedGiftLines(
  client: LineBasedGiftRpcClient,
  tenantId: string,
  donationIds: string[],
): Promise<Map<string, LineBasedGiftLine[]>> {
  const byIntake = new Map<string, LineBasedGiftLine[]>();

  if (donationIds.length === 0) {
    return byIntake;
  }

  for (let from = 0; ; from += GIFT_LINES_PAGE) {
    const { data, error } = await client
      .rpc("line_based_gift_lines", {
        p_tenant_id: tenantId,
        p_donation_ids: donationIds,
      })
      .order("donation_id")
      .order("line_number")
      .range(from, from + GIFT_LINES_PAGE - 1);

    if (error) {
      throw new Error(error.message || "Unable to load gift lines");
    }

    const rows = Array.isArray(data) ? data : [];

    for (const row of rows) {
      const lines = byIntake.get(row.donation_id) ?? [];
      lines.push({ ...row, amount: parseCents(row.amount) });
      byIntake.set(row.donation_id, lines);
    }

    if (rows.length < GIFT_LINES_PAGE) {
      return byIntake;
    }
  }
}

export type PostedEffectiveLineForStaff = {
  tenant_id: string;
  posted_gift_id: string;
  fund_id: string | null;
  missionary_id: string | null;
  legal_entity_id: string;
  donor_id: string | null;
  gift_date: string;
  currency: string;
  effective_amount_cents: number;
  recorded_outside_asym: boolean;
  posted_at?: string | null;
};

export type PostedEffectiveLineForTenant = PostedEffectiveLineForStaff & {
  donation_id: string | null;
  is_anonymous: boolean;
  fee_cover_amount_cents?: number;
  reversed_amount_cents?: number;
  posted_at: string;
};

export type PostedEffectiveLinesFilter = {
  donorId?: string | null;
  fundId?: string | null;
  missionaryId?: string | null;
  dateFrom?: string | null;
  dateTo?: string | null;
};

export const POSTED_LINES_PAGE = 1000;

function postedFilterArgs(
  filter: PostedEffectiveLinesFilter,
): StaffPostedLinesArgs {
  const args: StaffPostedLinesArgs = {};

  if (filter.donorId) {
    args.p_donor_id = filter.donorId;
  }

  if (filter.fundId) {
    args.p_fund_id = filter.fundId;
  }

  if (filter.missionaryId) {
    args.p_missionary_id = filter.missionaryId;
  }

  if (filter.dateFrom) {
    args.p_date_from = filter.dateFrom;
  }

  if (filter.dateTo) {
    args.p_date_to = filter.dateTo;
  }

  return args;
}

function mapStaffPostedLine(
  row: StaffPostedLineRow & { posted_at?: string | null },
): PostedEffectiveLineForStaff {
  const line: PostedEffectiveLineForStaff = {
    tenant_id: row.tenant_id,
    posted_gift_id: row.posted_gift_id,
    fund_id: nullableText(row.fund_id),
    missionary_id: nullableText(row.missionary_id),
    legal_entity_id: row.legal_entity_id,
    donor_id: nullableText(row.donor_id),
    gift_date: row.gift_date,
    currency: row.currency,
    effective_amount_cents: parseCents(row.effective_amount_cents),
    recorded_outside_asym: row.recorded_outside_asym,
  };

  if (row.posted_at !== undefined && row.posted_at !== null) {
    line.posted_at = row.posted_at;
  }

  return line;
}

type StaffPostedPageArgs =
  Database["public"]["Functions"]["staff_posted_lines_page"]["Args"];

type StaffPostedPageRow =
  Database["public"]["Functions"]["staff_posted_lines_page"]["Returns"][number];

export type PostedStaffLineRead = {
  line: PostedEffectiveLineForStaff;
  lineNumber: number;
  isVoid: boolean;
  isAnonymous: boolean | null;
};

function staffPageFilterArgs(
  filter: PostedEffectiveLinesFilter,
): StaffPostedPageArgs {
  const args: StaffPostedPageArgs = {};

  if (filter.donorId) {
    args.p_donor_id = filter.donorId;
  }

  if (filter.fundId) {
    args.p_fund_id = filter.fundId;
  }

  if (filter.missionaryId) {
    args.p_worker_id = filter.missionaryId;
  }

  if (filter.dateFrom) {
    args.p_from = filter.dateFrom;
  }

  if (filter.dateTo) {
    args.p_to = filter.dateTo;
  }

  return args;
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

function compareNullsLast(left: string | null, right: string | null): number {
  if (left === right) {
    return 0;
  }

  if (left === null) {
    return 1;
  }

  if (right === null) {
    return -1;
  }

  return compareText(left, right);
}

function compareWithinGift(
  left: PostedStaffLineRead,
  right: PostedStaffLineRead,
) {
  return (
    compareNullsLast(left.line.fund_id, right.line.fund_id) ||
    compareNullsLast(left.line.missionary_id, right.line.missionary_id) ||
    left.lineNumber - right.lineNumber
  );
}

function compareGiftsNewestFirst(
  left: { gift_date: string; posted_gift_id: string },
  right: { gift_date: string; posted_gift_id: string },
): number {
  return (
    compareText(right.gift_date, left.gift_date) ||
    compareText(left.posted_gift_id, right.posted_gift_id)
  );
}

function completeStaffGift(lines: PostedStaffLineRead[]) {
  return lines.sort(compareWithinGift);
}

export async function* readPostedStaffGiftsNewestFirst(
  client: LineBasedGiftRpcClient,
  filter: PostedEffectiveLinesFilter = {},
): AsyncGenerator<PostedStaffLineRead[]> {
  const args = staffPageFilterArgs(filter);
  let after: StaffPostedPageArgs = {};
  let pending: PostedStaffLineRead[] = [];

  for (;;) {
    const { data, error } = await client.rpc("staff_posted_lines_page", {
      ...args,
      ...after,
      p_take: POSTED_LINES_PAGE,
    });

    if (error) {
      throw toApiHttpError(error, "Unable to load posted gift effective lines");
    }

    const page: StaffPostedPageRow[] = Array.isArray(data) ? data : [];

    for (const row of page) {
      const giftOpen = pending[0]?.line.posted_gift_id;

      if (giftOpen !== undefined && giftOpen !== row.posted_gift_id) {
        yield completeStaffGift(pending);
        pending = [];
      }

      pending.push({
        line: mapStaffPostedLine(row),
        lineNumber: row.line_number,
        isVoid: row.is_void,
        isAnonymous: anonymityFlag.parse(row.is_anonymous),
      });
    }

    const last = page.at(-1);

    if (page.length < POSTED_LINES_PAGE || last === undefined) {
      if (pending.length > 0) {
        yield completeStaffGift(pending);
      }

      return;
    }

    after = {
      p_after_date: last.gift_date,
      p_after_gift_id: last.posted_gift_id,
      p_after_line: last.line_number,
    };
  }
}

export async function loadPostedEffectiveLinesForStaff(
  client: LineBasedGiftRpcClient,
  filter: PostedEffectiveLinesFilter = {},
): Promise<PostedEffectiveLineForStaff[]> {
  const lines: PostedEffectiveLineForStaff[] = [];

  for await (const gift of readPostedStaffGiftsNewestFirst(client, filter)) {
    lines.push(...gift.map((read) => read.line));
  }

  return lines.sort(compareGiftsNewestFirst);
}

async function readPostedGiftPages<Row extends PostedGiftPageRow>(
  readPage: (after: string | null) => PromiseLike<{
    data: Row[] | null;
    error: { message: string } | null;
  }>,
  onError: (error: { message: string }) => Error,
): Promise<Row[]> {
  const rows: Row[] = [];
  let after: string | null = null;

  for (;;) {
    const { data, error } = await readPage(after);

    if (error) {
      throw onError(error);
    }

    const page = Array.isArray(data) ? data : [];

    if (page.length < POSTED_LINES_PAGE) {
      rows.push(...page);

      return rows;
    }

    const lastGiftId = page.at(-1)?.posted_gift_id;

    const firstOfLastGift = page.findIndex(
      (row) => row.posted_gift_id === lastGiftId,
    );

    const whole = page.slice(0, firstOfLastGift);
    const lastWhole = whole.at(-1);

    if (lastWhole === undefined) {
      throw new Error(
        "A posted gift has more lines than one page of the gift reader holds",
      );
    }

    rows.push(...whole);
    after = `gift_date.lt.${lastWhole.gift_date},and(gift_date.eq.${lastWhole.gift_date},posted_gift_id.gt.${lastWhole.posted_gift_id})`;
  }
}

type PostedGiftPageRow = { gift_date: string; posted_gift_id: string };

function giftPageOf<
  Query extends {
    order: (
      column: string,
      options?: { ascending?: boolean; nullsFirst?: boolean },
    ) => Query;
    or: (filters: string) => Query;
    limit: (count: number) => Query;
  },
>(query: Query, after: string | null): Query {
  const ordered = query
    .order("gift_date", { ascending: false })
    .order("posted_gift_id", { ascending: true })
    .order("fund_id", { ascending: true, nullsFirst: false })
    .order("missionary_id", { ascending: true, nullsFirst: false })
    .limit(POSTED_LINES_PAGE);

  return after === null ? ordered : ordered.or(after);
}

export async function loadPostedEffectiveLinesForMissionary(
  client: LineBasedGiftRpcClient,
  input: { dateFrom?: string | null } = {},
): Promise<PostedEffectiveLineForTenant[]> {
  const args: MissionaryPostedLinesArgs = input.dateFrom
    ? { p_date_from: input.dateFrom }
    : {};

  const rows = await readPostedGiftPages(
    (after) =>
      giftPageOf(client.rpc("missionary_posted_effective_lines", args), after),
    (error) =>
      toApiHttpError(error, "Unable to load posted gift effective lines"),
  );

  return rows.map((row) => ({
    ...mapStaffPostedLine(row),
    donor_id: textOrEmpty(row.donor_id),
    donation_id: nullableText(row.donation_id),
    is_anonymous: failClosedAnonymous(row.is_anonymous),
    fee_cover_amount_cents: parseFeeCoverCents(row.fee_cover_amount_cents),
    posted_at: textOrEmpty(row.posted_at),
  }));
}

export async function loadPostedEffectiveLinesForTenant(
  client: LineBasedGiftRpcClient,
  input: PostedEffectiveLinesFilter & { tenantId: string },
): Promise<PostedEffectiveLineForTenant[]> {
  const args: StaffPostedLinesArgs & { p_tenant_id: string } = {
    p_tenant_id: input.tenantId,
    ...postedFilterArgs(input),
  };

  const rows = await readPostedGiftPages(
    (after) =>
      giftPageOf(
        client.rpc("posted_gift_effective_lines_for_tenant", args),
        after,
      ),
    (error) =>
      new Error(error.message || "Unable to load posted gift effective lines"),
  );

  return rows.map((row) => ({
    ...mapStaffPostedLine(row),
    donation_id: nullableText(row.donation_id),
    is_anonymous: failClosedAnonymous(row.is_anonymous),
    fee_cover_amount_cents: parseFeeCoverCents(row.fee_cover_amount_cents),
    posted_at: textOrEmpty(row.posted_at),
  }));
}

const POSTED_ANONYMITY_CHUNK_SIZE = 150;

export async function loadPostedGiftAnonymityForStaff(
  client: LineBasedGiftRpcClient,
  postedGiftIds: string[],
): Promise<Map<string, boolean>> {
  const uniqueIds = [...new Set(postedGiftIds.filter(Boolean))];
  const result = new Map<string, boolean>();

  if (uniqueIds.length === 0) {
    return result;
  }

  for (
    let start = 0;
    start < uniqueIds.length;
    start += POSTED_ANONYMITY_CHUNK_SIZE
  ) {
    const chunk = uniqueIds.slice(start, start + POSTED_ANONYMITY_CHUNK_SIZE);

    const { data, error } = await client.rpc(
      "posted_gift_anonymity_for_staff",
      { p_posted_gift_ids: chunk },
    );

    if (error) {
      throw new Error(error.message || "Unable to load posted gift anonymity");
    }

    for (const row of Array.isArray(data) ? data : []) {
      const id = nullableText(row.posted_gift_id);

      if (id !== null) {
        result.set(id, failClosedAnonymous(row.is_anonymous));
      }
    }
  }

  return result;
}

export const ATTRIBUTION_REVIEW_HOLD_REASONS = [
  "name_mismatch",
  "possible_duplicate",
] as const;

export async function loadOpenAttributionHeldDonationIds(
  client: LineBasedGiftTableClient,
  tenantId: string,
  donationIds: string[],
): Promise<Set<string>> {
  const held = new Set<string>();

  if (donationIds.length === 0) {
    return held;
  }

  const { data, error } = await client
    .from("staged_gift_holds")
    .select("donation_id")
    .eq("tenant_id", tenantId)
    .in("donation_id", donationIds)
    .in("reason", [...ATTRIBUTION_REVIEW_HOLD_REASONS])
    .is("resolved_at", null);

  if (error) {
    throw new Error(error.message || "Unable to load gift attribution holds");
  }

  for (const row of Array.isArray(data) ? data : []) {
    const id = nullableText(row.donation_id);

    if (id !== null) {
      held.add(id);
    }
  }

  return held;
}

const GIFT_HOLD_LABELS = new Map<string, string>([
  ["auto_post_failed", "Automatic posting failed. Review and post by hand."],
  [
    "donor_legal_name_missing",
    "Donor legal name is missing. Add the donor's legal name before posting.",
  ],
]);

function giftHoldsOf(data: GiftHoldRow[] | null): GiftHold[] {
  return (Array.isArray(data) ? data : []).map((row) => ({
    id: row.id,
    reason: row.reason,
    label: GIFT_HOLD_LABELS.get(row.reason) ?? null,
    createdAt: nullableText(row.created_at),
    resolvedAt: nullableText(row.resolved_at),
    resolutionReason: nullableText(row.resolution_reason),
  }));
}

export async function loadGiftHolds(
  client: LineBasedGiftTableClient,
  tenantId: string,
  stagedGiftId: string,
): Promise<GiftHold[]> {
  const { data, error } = await client
    .from("staged_gift_holds")
    .select("id, reason, created_at, resolved_at, resolution_reason")
    .eq("tenant_id", tenantId)
    .eq("staged_gift_id", stagedGiftId)
    .order("created_at", { ascending: true });

  if (error) {
    throw new Error(error.message || "Unable to load gift holds");
  }

  return giftHoldsOf(data);
}

export async function loadStaffGiftHolds(
  client: LineBasedGiftRpcClient,
  stagedGiftId: string,
): Promise<GiftHold[]> {
  const { data, error } = await client.rpc("staff_staged_gift_holds", {
    p_staged_gift_id: stagedGiftId,
  });

  if (error) {
    throw new Error(error.message || "Unable to load gift holds");
  }

  return giftHoldsOf(data);
}
