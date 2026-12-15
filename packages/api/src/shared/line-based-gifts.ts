import { toApiHttpError } from "./http-errors";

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

type LinesPage = {
  order(column: string): LinesPage;
  range(
    from: number,
    to: number,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

type RpcClient = {
  rpc(
    fn: "line_based_gift_lines",
    args: { p_tenant_id: string; p_donation_ids: string[] },
  ): LinesPage;
};

export const GIFT_LINES_PAGE = 500;

export async function loadLineBasedGiftLines(
  client: unknown,
  tenantId: string,
  donationIds: string[],
): Promise<Map<string, LineBasedGiftLine[]>> {
  const byIntake = new Map<string, LineBasedGiftLine[]>();

  if (donationIds.length === 0) {
    return byIntake;
  }

  for (let from = 0; ; from += GIFT_LINES_PAGE) {
    const { data, error } = await (client as RpcClient)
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

    const rows = (Array.isArray(data) ? data : []) as LineBasedGiftLine[];

    for (const row of rows) {
      const lines = byIntake.get(row.donation_id) ?? [];
      lines.push({ ...row, amount: Number(row.amount) });
      byIntake.set(row.donation_id, lines);
    }

    if (rows.length < GIFT_LINES_PAGE) {
      return byIntake;
    }
  }
}

type SelectClient = {
  from(table: "staged_gift_holds"): {
    select(columns: string): {
      eq(
        column: string,
        value: string,
      ): {
        eq(
          column: string,
          value: string,
        ): {
          order(
            column: string,
            options: { ascending: boolean },
          ): PromiseLike<{
            data: unknown;
            error: { message: string } | null;
          }>;
        };
      };
    };
  };
};

export type PostedEffectiveLineForStaff = {
  tenant_id: string;
  posted_gift_id: string;
  fund_id: string | null;
  missionary_id: string | null;
  legal_entity_id: string;
  donor_id: string;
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

type PostedLinesQuery = {
  range(
    from: number,
    to: number,
  ): PromiseLike<{
    data: unknown;
    error: {
      code?: string;
      message?: string;
      hint?: string | null;
      details?: string | null;
    } | null;
  }>;
};

type PostedLinesRpcClient = {
  rpc(
    fn:
      | "posted_gift_effective_lines_for_tenant"
      | "posted_gift_effective_lines_for_staff"
      | "missionary_posted_effective_lines",
    args: Record<string, unknown>,
  ): PostedLinesQuery;
};

export const POSTED_LINES_PAGE = 1000;

function postedFilterArgs(
  filter: PostedEffectiveLinesFilter,
): Record<string, unknown> {
  const args: Record<string, unknown> = {};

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
  row: Record<string, unknown>,
): PostedEffectiveLineForStaff {
  return {
    tenant_id: String(row.tenant_id),
    posted_gift_id: String(row.posted_gift_id),
    fund_id: typeof row.fund_id === "string" ? row.fund_id : null,
    missionary_id:
      typeof row.missionary_id === "string" ? row.missionary_id : null,
    legal_entity_id: String(row.legal_entity_id),
    donor_id: String(row.donor_id),
    gift_date: String(row.gift_date),
    currency: String(row.currency),
    effective_amount_cents: Number(row.effective_amount_cents),
    recorded_outside_asym: Boolean(row.recorded_outside_asym),
    ...(typeof row.posted_at === "string" ? { posted_at: row.posted_at } : {}),
  };
}

export async function loadPostedEffectiveLinesForStaff(
  client: unknown,
  filter: PostedEffectiveLinesFilter = {},
): Promise<PostedEffectiveLineForStaff[]> {
  const rows: PostedEffectiveLineForStaff[] = [];
  const args = postedFilterArgs(filter);

  for (let from = 0; ;) {
    const { data, error } = await (client as PostedLinesRpcClient)
      .rpc("posted_gift_effective_lines_for_staff", args)
      .range(from, from + POSTED_LINES_PAGE - 1);

    if (error) {
      throw toApiHttpError(error, "Unable to load posted gift effective lines");
    }

    const page = (Array.isArray(data) ? data : []) as Record<string, unknown>[];

    for (const row of page) {
      rows.push(mapStaffPostedLine(row));
    }

    if (page.length < POSTED_LINES_PAGE) {
      return rows;
    }

    from += page.length;
  }
}

export async function loadPostedEffectiveLinesForMissionary(
  client: unknown,
  input: { dateFrom?: string | null } = {},
): Promise<PostedEffectiveLineForTenant[]> {
  const rows: PostedEffectiveLineForTenant[] = [];

  const args: Record<string, unknown> = input.dateFrom
    ? { p_date_from: input.dateFrom }
    : {};

  for (let from = 0; ;) {
    const { data, error } = await (client as PostedLinesRpcClient)
      .rpc("missionary_posted_effective_lines", args)
      .range(from, from + POSTED_LINES_PAGE - 1);

    if (error) {
      throw toApiHttpError(error, "Unable to load posted gift effective lines");
    }

    const page = (Array.isArray(data) ? data : []) as Record<string, unknown>[];

    for (const row of page) {
      rows.push({
        ...mapStaffPostedLine(row),
        donor_id: typeof row.donor_id === "string" ? row.donor_id : "",
        donation_id:
          typeof row.donation_id === "string" ? row.donation_id : null,
        is_anonymous: row.is_anonymous !== false,
        fee_cover_amount_cents: Number(row.fee_cover_amount_cents ?? 0),
        posted_at: typeof row.posted_at === "string" ? row.posted_at : "",
      });
    }

    if (page.length < POSTED_LINES_PAGE) {
      return rows;
    }

    from += page.length;
  }
}

export async function loadPostedEffectiveLinesForTenant(
  client: unknown,
  input: PostedEffectiveLinesFilter & { tenantId: string },
): Promise<PostedEffectiveLineForTenant[]> {
  const rows: PostedEffectiveLineForTenant[] = [];

  const args: Record<string, unknown> = {
    p_tenant_id: input.tenantId,
    ...postedFilterArgs(input),
  };

  for (let from = 0; ;) {
    const { data, error } = await (client as PostedLinesRpcClient)
      .rpc("posted_gift_effective_lines_for_tenant", args)
      .range(from, from + POSTED_LINES_PAGE - 1);

    if (error) {
      throw new Error(
        error.message || "Unable to load posted gift effective lines",
      );
    }

    const page = (Array.isArray(data) ? data : []) as Record<string, unknown>[];

    for (const row of page) {
      rows.push({
        ...mapStaffPostedLine(row),
        donation_id:
          typeof row.donation_id === "string" ? row.donation_id : null,
        is_anonymous: row.is_anonymous !== false,
        fee_cover_amount_cents: Number(row.fee_cover_amount_cents ?? 0),
        posted_at: typeof row.posted_at === "string" ? row.posted_at : "",
      });
    }

    if (page.length < POSTED_LINES_PAGE) {
      return rows;
    }

    from += page.length;
  }
}

type PostedAnonymityRpcClient = {
  rpc(
    fn: "posted_gift_anonymity_for_staff",
    args: { p_posted_gift_ids: string[] },
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};

const POSTED_ANONYMITY_CHUNK_SIZE = 150;

export async function loadPostedGiftAnonymityForStaff(
  client: unknown,
  postedGiftIds: string[],
): Promise<Map<string, boolean>> {
  const uniqueIds = Array.from(new Set(postedGiftIds.filter(Boolean)));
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

    const { data, error } = await (client as PostedAnonymityRpcClient).rpc(
      "posted_gift_anonymity_for_staff",
      { p_posted_gift_ids: chunk },
    );

    if (error) {
      throw new Error(error.message || "Unable to load posted gift anonymity");
    }

    for (const row of (Array.isArray(data) ? data : []) as {
      posted_gift_id?: unknown;
      is_anonymous?: unknown;
    }[]) {
      if (typeof row.posted_gift_id === "string") {
        result.set(row.posted_gift_id, row.is_anonymous !== false);
      }
    }
  }

  return result;
}

export const ATTRIBUTION_REVIEW_HOLD_REASONS = [
  "name_mismatch",
  "possible_duplicate",
] as const;

type AttributionHoldQueryClient = {
  from(table: "staged_gift_holds"): {
    select(columns: string): {
      eq(
        column: string,
        value: string,
      ): {
        in(
          column: string,
          values: string[],
        ): {
          in(
            column: string,
            values: string[],
          ): {
            is(
              column: string,
              value: null,
            ): PromiseLike<{
              data: unknown;
              error: { message: string } | null;
            }>;
          };
        };
      };
    };
  };
};

export async function loadOpenAttributionHeldDonationIds(
  client: unknown,
  tenantId: string,
  donationIds: string[],
): Promise<Set<string>> {
  const held = new Set<string>();

  if (donationIds.length === 0) {
    return held;
  }

  const { data, error } = await (client as AttributionHoldQueryClient)
    .from("staged_gift_holds")
    .select("donation_id")
    .eq("tenant_id", tenantId)
    .in("donation_id", donationIds)
    .in("reason", [...ATTRIBUTION_REVIEW_HOLD_REASONS])
    .is("resolved_at", null);

  if (error) {
    throw new Error(error.message || "Unable to load gift attribution holds");
  }

  for (const row of (Array.isArray(data) ? data : []) as {
    donation_id?: unknown;
  }[]) {
    if (typeof row.donation_id === "string") {
      held.add(row.donation_id);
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

function giftHoldsOf(data: unknown): GiftHold[] {
  return ((Array.isArray(data) ? data : []) as Record<string, unknown>[]).map(
    (row) => ({
      id: String(row.id),
      reason: String(row.reason),
      label: GIFT_HOLD_LABELS.get(String(row.reason)) ?? null,
      createdAt: typeof row.created_at === "string" ? row.created_at : null,
      resolvedAt: typeof row.resolved_at === "string" ? row.resolved_at : null,
      resolutionReason:
        typeof row.resolution_reason === "string"
          ? row.resolution_reason
          : null,
    }),
  );
}

export async function loadGiftHolds(
  client: unknown,
  tenantId: string,
  stagedGiftId: string,
): Promise<GiftHold[]> {
  const { data, error } = await (client as SelectClient)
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
  client: {
    rpc(
      fn: "staff_staged_gift_holds",
      args: { p_staged_gift_id: string },
    ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
  },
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
