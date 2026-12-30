import { getAuthContext, hasContextRoleClass } from "@asym/auth/context";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { givingSummaryAnswer, summaryMonthParam } from "./giving-summary";
import {
  commonMoneyCurrency,
  knownCurrency,
} from "../missionary-portal/currency";
import { isAnonymousToRecipient } from "../missionary-portal/redaction";
import { SETTLED_DONATION_STATUS_SET } from "../reads/settled-donation-statuses";
import {
  holdsLegacyGift,
  loadAppliedLegacyAdjustments,
  ownLegacyGiftNet,
  toWorkerLegacyGift,
} from "../shared/effective-legacy-gifts";
import { ApiHttpError, toApiHttpError } from "../shared/http-errors";
import {
  loadMissionaryPostedGiftHistory,
  loadPostedEffectiveLinesForStaff,
  loadPostedGiftAnonymityForStaff,
} from "../shared/line-based-gifts";
import { resolveWorkspaceWorker } from "../shared/missionary-authority";
import { readAllPages } from "../shared/read-all-pages";
import type { OperationContext } from "../shared/with-operation";
import { withOperation } from "../shared/with-operation";

import type { RequestSessionClient } from "../shared/request-session-client";

export function projectMetricsMoney<
  T extends {
    amount: number;
    refund_amount?: number | null;
    currency?: string | null;
    status?: string | null;
  },
>(gifts: T[]) {
  const donations = gifts.map((gift) => {
    const currency = knownCurrency(gift.currency);

    const settled = SETTLED_DONATION_STATUS_SET.has(
      (gift.status ?? "").trim().toLowerCase(),
    );

    if (!settled) {
      return { ...gift, currency };
    }

    const net = Math.max(0, gift.amount - Math.max(0, gift.refund_amount ?? 0));

    return {
      ...gift,
      amount: net,
      status: net > 0 ? "completed" : "refunded",
      currency,
    };
  });

  return {
    donations,
    currency: commonMoneyCurrency(
      donations.filter((gift) => gift.status === "completed"),
    ),
  };
}

const PERMISSION_STATUS_CODES = new Set([401, 403]);

const PERMISSION_ERROR_CODES = new Set([
  "42501",
  "PGRST301",
  "PGRST302",
  "PGRST303",
]);

const permissionErrorSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  status: z.number().optional(),
  response: z.object({ status: z.number().optional() }).optional(),
});

type PermissionErrorLike = z.infer<typeof permissionErrorSchema>;

const DEFAULT_HISTORY_MONTHS = 13;
const MAX_HISTORY_MONTHS = 25;

export function redactAnonymousGiftDonors<
  T extends { donor_id: string | null },
>(gifts: T[], donors: GiftDonorRow[]): T[] {
  const byId = new Map(donors.map((donor) => [donor.id, donor]));

  return gifts.map((gift) => {
    if (!gift.donor_id) {
      return gift;
    }

    const donor = byId.get(gift.donor_id);

    const named =
      donor !== undefined &&
      !isAnonymousToRecipient({
        namedToWorker: donor.named_to_worker,
        restrictedParty: donor.donor_is_restricted_party,
      });

    return named ? gift : { ...gift, donor_id: null };
  });
}

type GiftDonorRow = {
  id: string;
  named_to_worker?: unknown;
  donor_is_restricted_party?: unknown;
  giving_preferences?: unknown;
};

type MetricsGiftRow = {
  id: string;
  amount: number;
  refund_amount: number | null;
  currency: string | null;
  donation_type: string | null;
  created_at: string | null;
  gift_date: string | null;
  status: string | null;
  donor_id: string | null;
  fund_id?: string | null;
  missionary_id?: string | null;
};

class AdjustmentReadError extends Error {
  readonly code?: string;

  constructor(error: { code?: string; message: string }) {
    super(error.message);
    this.name = "AdjustmentReadError";
    this.code = error.code;
  }
}

function isNumber(value: number | undefined): value is number {
  return typeof value === "number";
}

function isString(value: string | null | undefined): value is string {
  return typeof value === "string";
}

function isExplicitlyFalse(value: boolean | null | undefined): boolean {
  return value === false;
}

function isPermissionErrorLike(value: unknown): value is PermissionErrorLike {
  return permissionErrorSchema.safeParse(value).success;
}

function hasFromMethod(
  reader: Partial<Pick<RequestSessionClient, "from">>,
): reader is Pick<RequestSessionClient, "from"> {
  return typeof reader.from === "function";
}

function isStaffWorkerRowList(
  value: StaffWorkerRow | readonly StaffWorkerRow[] | null | undefined,
): value is readonly StaffWorkerRow[] {
  return Array.isArray(value);
}

function resolveStaffWorkerRow(
  data: StaffWorkerRow | readonly StaffWorkerRow[] | null | undefined,
): StaffWorkerRow | null {
  const row = isStaffWorkerRowList(data) ? data[0] : data;

  return row && isString(row.id) ? row : null;
}

export function historyMonthsParam(request: { url: string }): number {
  const raw = new URL(request.url).searchParams.get("months");
  const months = raw === null ? Number.NaN : Number(raw);

  return Number.isInteger(months) && months >= 1 && months <= MAX_HISTORY_MONTHS
    ? months
    : DEFAULT_HISTORY_MONTHS;
}

function isPermissionError(error: PermissionErrorLike | null) {
  if (!error) {
    return false;
  }

  if (isNumber(error.status) && PERMISSION_STATUS_CODES.has(error.status)) {
    return true;
  }

  if (
    isNumber(error.response?.status) &&
    PERMISSION_STATUS_CODES.has(error.response.status)
  ) {
    return true;
  }

  if (error.code && PERMISSION_ERROR_CODES.has(error.code)) {
    return true;
  }

  const message = isString(error.message) ? error.message.toLowerCase() : "";

  return (
    message.includes("permission") ||
    message.includes("not authorized") ||
    message.includes("not allowed")
  );
}

type StaffWorkerRow = {
  id: string;
  tenant_id: string | null;
};

async function staffWorkerFor(
  sessionClient: RequestSessionClient,
  tenantId: string,
  id: string,
): Promise<{
  data: StaffWorkerRow | null;
  error: PermissionErrorLike | null;
}> {
  const byWorker = await sessionClient
    .from("missionaries")
    .select("id, tenant_id")
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .maybeSingle();

  if (byWorker.error || byWorker.data) {
    return {
      data: byWorker.data,
      error: byWorker.error,
    };
  }

  const byRpc = await sessionClient
    .rpc("staff_resolve_metrics_worker", { p_identifier: id })
    .maybeSingle();

  return {
    data: resolveStaffWorkerRow(byRpc.data),
    error: byRpc.error,
  };
}

const GIFT_HISTORY_PAGE_SIZE = 1000;
const POSTED_TIMESTAMP_CHUNK_SIZE = 150;
const MOVED_GIFT_CHUNK_SIZE = 500;

const GIFT_COLUMNS =
  "id, amount, refund_amount, currency, donation_type, created_at, gift_date, status, donor_id, fund_id, missionary_id" as const;

async function readStaffLegacyGifts(
  reader: Pick<RequestSessionClient, "rpc">,
  missionaryId: string,
  windowStartIso: string,
  donationIds?: string[],
): Promise<MetricsGiftRow[]> {
  const gifts: MetricsGiftRow[] = [];

  for (;;) {
    const last = gifts.at(-1);

    const { data, error } = await reader.rpc("staff_worker_legacy_gifts", {
      p_worker_id: missionaryId,
      p_since: windowStartIso,
      p_donation_ids: donationIds,
      p_after_created_at: last?.created_at,
      p_after_id: last?.id,
      p_limit: GIFT_HISTORY_PAGE_SIZE,
    });

    if (error) {
      throw error;
    }

    if (data.length === 0) {
      return gifts;
    }

    gifts.push(...data);
  }
}

async function readMovedInLegacyGifts(
  reader: Pick<RequestSessionClient, "from" | "rpc">,
  missionaryId: string,
  windowStartIso: string,
  storedIds: Set<string>,
  tenantId?: string,
): Promise<MetricsGiftRow[]> {
  const ids = new Set<string>();

  for (const mode of ["missionaryId", "designationLines"] as const) {
    const rows = await readAllPages<{ donation_id: string | null }>(
      async (from, to) => {
        const baseQuery = reader
          .from("contribution_adjustments")
          .select("id, donation_id")
          .eq("status", "applied");

        let query =
          mode === "missionaryId"
            ? baseQuery.eq("effective_values->>missionaryId", missionaryId)
            : baseQuery.contains(
                "effective_values->designationLines",
                JSON.stringify([{ missionaryId }]),
              );

        if (tenantId) {
          query = query.eq("tenant_id", tenantId);
        }

        const { data, error } = await query
          .order("id", { ascending: true })
          .range(from, to);

        return {
          data: Array.isArray(data) ? data : [],
          error: error ? { message: error.message } : null,
        };
      },
    );

    for (const row of rows) {
      if (isString(row.donation_id) && !storedIds.has(row.donation_id)) {
        ids.add(row.donation_id);
      }
    }
  }

  const unique = [...ids];
  const gifts: MetricsGiftRow[] = [];

  for (let start = 0; start < unique.length; start += MOVED_GIFT_CHUNK_SIZE) {
    gifts.push(
      ...(await readStaffLegacyGifts(
        reader,
        missionaryId,
        windowStartIso,
        unique.slice(start, start + MOVED_GIFT_CHUNK_SIZE),
      )),
    );
  }

  return gifts;
}

async function loadPostedGiftTimestampsForStaff(
  reader: Pick<RequestSessionClient, "from" | "rpc">,
  postedGiftIds: string[],
  tenantId?: string,
): Promise<Map<string, string>> {
  const timestamps = new Map<string, string>();
  const uniqueIds = [...new Set(postedGiftIds.filter(Boolean))];

  if (uniqueIds.length === 0 || !hasFromMethod(reader)) {
    return timestamps;
  }

  for (
    let start = 0;
    start < uniqueIds.length;
    start += POSTED_TIMESTAMP_CHUNK_SIZE
  ) {
    const chunk = uniqueIds.slice(start, start + POSTED_TIMESTAMP_CHUNK_SIZE);

    let query = reader
      .from("posted_gifts")
      .select("id, posted_at")
      .in("id", chunk);

    if (tenantId) {
      query = query.eq("tenant_id", tenantId);
    }

    const { data, error } = await query;

    if (error) {
      return timestamps;
    }

    for (const row of Array.isArray(data) ? data : []) {
      if (
        isString(row.id) &&
        isString(row.posted_at) &&
        row.posted_at.length > 0
      ) {
        timestamps.set(row.id, row.posted_at);
      }
    }
  }

  return timestamps;
}

function sortMetricsGifts(gifts: MetricsGiftRow[]): void {
  gifts.sort((left, right) => {
    const byDate = (left.created_at ?? "").localeCompare(
      right.created_at ?? "",
    );

    return byDate === 0 ? left.id.localeCompare(right.id) : byDate;
  });
}

function postedLineIsAnonymous(
  line: { posted_gift_id: string; is_anonymous?: boolean | null },
  useStaffReader: boolean,
  postedAnonymity: Map<string, boolean> | null,
): boolean {
  if (useStaffReader) {
    return postedAnonymity?.get(line.posted_gift_id) !== false;
  }

  if ("is_anonymous" in line) {
    return line.is_anonymous !== false;
  }

  return true;
}

export async function readMissionaryGiftHistory(
  reader: Pick<RequestSessionClient, "from" | "rpc">,
  missionaryId: string,
  windowStartIso: string,
  options: { tenantId?: string } & (
    | { useStaffReader: true }
    | { useMissionaryReader: true }
  ),
) {
  const useStaffReader = "useStaffReader" in options;
  const gifts: MetricsGiftRow[] = [];

  if (useStaffReader) {
    const raise = (error: { code?: string; message: string }): never => {
      throw new AdjustmentReadError(error);
    };

    try {
      gifts.push(
        ...(await readStaffLegacyGifts(reader, missionaryId, windowStartIso)),
      );

      const movedIn = await readMovedInLegacyGifts(
        reader,
        missionaryId,
        windowStartIso,
        new Set(gifts.map((gift) => gift.id)),
        options.tenantId,
      );

      gifts.push(...movedIn);
      sortMetricsGifts(gifts);

      const adjustments =
        gifts.length > 0
          ? await loadAppliedLegacyAdjustments(
              reader,
              gifts.map((gift) => gift.id),
              options.tenantId,
              raise,
            )
          : new Map<string, Parameters<typeof holdsLegacyGift>[1]>();

      const effectiveGifts = gifts.flatMap((gift) => {
        const corrections = adjustments.get(gift.id) ?? [];

        if (!holdsLegacyGift(gift, corrections, missionaryId)) {
          return [];
        }

        const worker = toWorkerLegacyGift(gift, corrections, missionaryId);

        return worker ? [worker] : [];
      });

      gifts.splice(0, gifts.length, ...effectiveGifts);
    } catch (legacyError) {
      return {
        data: null,
        error: isPermissionErrorLike(legacyError)
          ? legacyError
          : { message: "Failed to load the missionary's legacy gifts" },
      };
    }
  } else {
    for (let from = 0; ;) {
      let query = reader
        .rpc("missionary_own_legacy_gifts")
        .select(GIFT_COLUMNS)
        .gte("created_at", windowStartIso)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + GIFT_HISTORY_PAGE_SIZE - 1);

      if (options.tenantId) {
        query = query.eq("tenant_id", options.tenantId);
      }

      const { data, error } = await query;

      if (error) {
        return { data: null, error };
      }

      if (data.length === 0) {
        break;
      }

      gifts.push(...data.map(ownLegacyGiftNet));
      from += data.length;
    }
  }

  try {
    const dateFrom = windowStartIso.slice(0, 10);

    const postedLines = useStaffReader
      ? await loadPostedEffectiveLinesForStaff(reader, {
          missionaryId,
          dateFrom,
        })
      : await loadMissionaryPostedGiftHistory(reader, dateFrom);

    const [postedAnonymity, postedAtByGift] =
      useStaffReader && postedLines.length > 0
        ? await Promise.all([
            loadPostedGiftAnonymityForStaff(
              reader,
              postedLines.map((line) => line.posted_gift_id),
            ),
            loadPostedGiftTimestampsForStaff(
              reader,
              postedLines.map((line) => line.posted_gift_id),
              options.tenantId,
            ),
          ])
        : [null, null];

    const byGift = new Map<string, MetricsGiftRow>();

    for (const line of postedLines) {
      const isAnonymous = postedLineIsAnonymous(
        line,
        useStaffReader,
        postedAnonymity,
      );

      const linePostedAt =
        "posted_at" in line &&
        isString(line.posted_at) &&
        line.posted_at.length > 0
          ? line.posted_at
          : null;

      const postedAt =
        postedAtByGift?.get(line.posted_gift_id) ||
        linePostedAt ||
        `${line.gift_date}T00:00:00.000Z`;

      const lineDonorId = isAnonymous ? null : line.donor_id || null;
      const existing = byGift.get(line.posted_gift_id);

      if (existing) {
        existing.amount += Math.max(0, line.effective_amount_cents);

        if (isAnonymous) {
          existing.donor_id = null;
        }
      } else {
        byGift.set(line.posted_gift_id, {
          id: line.posted_gift_id,
          amount: Math.max(0, line.effective_amount_cents),
          refund_amount: 0,
          currency: line.currency,
          donation_type:
            "is_recurring" in line && line.is_recurring
              ? "recurring"
              : "one_time",
          created_at: postedAt,
          gift_date: line.gift_date,
          status: "completed",
          donor_id: lineDonorId,
        });
      }
    }

    const postedGifts = [...byGift.values()].filter((gift) => gift.amount > 0);

    if (postedGifts.length > 0) {
      gifts.push(...postedGifts);
      sortMetricsGifts(gifts);
    }
  } catch (postedError) {
    return {
      data: null,
      error: isPermissionErrorLike(postedError)
        ? postedError
        : { message: "Failed to load posted missionary gifts" },
    };
  }

  return { data: gifts, error: null };
}

type MetricsParams = { params: Promise<{ id: string }> };

function throwReadFailure(error: PermissionErrorLike): never {
  throw isPermissionError(error)
    ? new ApiHttpError(403, "Forbidden")
    : toApiHttpError(error, "Internal server error");
}

async function giftHistoryAnswer(
  request: NextRequest,
  sessionClient: RequestSessionClient,
  workerId: string,
  tenantId: string,
  useStaffReader: boolean,
) {
  const months = historyMonthsParam(request);
  const windowStart = new Date();
  windowStart.setUTCMonth(windowStart.getUTCMonth() - months);

  const summaryMonth = useStaffReader ? null : summaryMonthParam(request);

  if (summaryMonth) {
    const summary = await sessionClient.rpc("missionary_supporter_summary", {
      p_since: windowStart.toISOString(),
      p_month: summaryMonth,
    });

    if (summary.error) {
      throwReadFailure(summary.error);
    }

    return NextResponse.json(givingSummaryAnswer(summary.data));
  }

  const { data, error } = await readMissionaryGiftHistory(
    sessionClient,
    workerId,
    windowStart.toISOString(),
    useStaffReader
      ? { tenantId, useStaffReader: true }
      : { tenantId, useMissionaryReader: true },
  );

  if (error) {
    throwReadFailure(error);
  }

  const gifts = data ?? [];

  const donorIds = [
    ...new Set(gifts.flatMap((gift) => (gift.donor_id ? [gift.donor_id] : []))),
  ];

  const donors: GiftDonorRow[] = [];

  for (
    let start = 0;
    start < donorIds.length;
    start += GIFT_HISTORY_PAGE_SIZE
  ) {
    const batch = donorIds.slice(start, start + GIFT_HISTORY_PAGE_SIZE);

    if (useStaffReader) {
      const donorRead = await sessionClient.rpc(
        "staff_donor_recipient_anonymity",
        { p_donor_ids: batch },
      );

      if (donorRead.error) {
        throwReadFailure(donorRead.error);
      }

      for (const row of donorRead.data) {
        if (isString(row.id)) {
          donors.push({
            id: row.id,
            named_to_worker: isExplicitlyFalse(row.is_anonymous_to_recipient),
            donor_is_restricted_party: false,
          });
        }
      }
    } else {
      const donorRead = await sessionClient
        .rpc("missionary_supporter_names", { p_donor_ids: batch })
        .select("id");

      if (donorRead.error) {
        throwReadFailure(donorRead.error);
      }

      donors.push(
        ...donorRead.data.map(({ id }) => ({
          id,
          named_to_worker: true,
          donor_is_restricted_party: false,
        })),
      );
    }
  }

  return NextResponse.json(
    projectMetricsMoney(redactAnonymousGiftDonors(gifts, donors)),
  );
}

async function getMetrics(
  { sessionClient, auth, request }: OperationContext,
  routeContext?: MetricsParams,
) {
  if (!routeContext) {
    return NextResponse.json(
      { error: "Missing missionary ID" },
      { status: 400 },
    );
  }

  const { id: missionaryId } = await routeContext.params;

  if (!missionaryId) {
    return NextResponse.json(
      { error: "Missing missionary ID" },
      { status: 400 },
    );
  }

  const isMissionaryOnly =
    hasContextRoleClass(auth, "missionary") &&
    !hasContextRoleClass(auth, "staff");

  if (isMissionaryOnly) {
    if (!auth.assignment) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const workerId = await resolveWorkspaceWorker(sessionClient, {
      tenantId: auth.tenantId,
      assignmentId: auth.assignment.assignmentId,
    });

    if (missionaryId !== workerId && missionaryId !== auth.profileId) {
      return NextResponse.json(
        { error: "Missionary not found" },
        { status: 404 },
      );
    }

    return await giftHistoryAnswer(
      request,
      sessionClient,
      workerId,
      auth.tenantId,
      false,
    );
  }

  const { data: missionary, error: missionaryError } = await staffWorkerFor(
    sessionClient,
    auth.tenantId,
    missionaryId,
  );

  if (missionaryError) {
    if (isPermissionError(missionaryError)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    throw toApiHttpError(missionaryError, "Internal server error");
  }

  if (
    !missionary ||
    (missionary.tenant_id && missionary.tenant_id !== auth.tenantId)
  ) {
    return NextResponse.json(
      { error: "Missionary not found" },
      { status: 404 },
    );
  }

  return await giftHistoryAnswer(
    request,
    sessionClient,
    missionary.id,
    auth.tenantId,
    true,
  );
}

export function createMetricsGet(readAuth = getAuthContext) {
  return withOperation<MetricsParams>(
    getMetrics,
    { roleClasses: ["staff", "missionary"] },
    { readAuth },
  );
}

const getMetricsHandler = createMetricsGet();

export function GET(request: NextRequest, context: MetricsParams) {
  return getMetricsHandler(request, context);
}
