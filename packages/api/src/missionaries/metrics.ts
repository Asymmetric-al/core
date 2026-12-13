import { hasContextRoleClass } from "@asym/auth/context";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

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
  loadPostedEffectiveLinesForMissionary,
  loadPostedEffectiveLinesForStaff,
  loadPostedEffectiveLinesForTenant,
  loadPostedGiftAnonymityForStaff,
} from "../shared/line-based-gifts";
import { resolveWorkspaceWorker } from "../shared/missionary-authority";
import { readAllPages } from "../shared/read-all-pages";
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

type PermissionErrorLike = {
  code?: string;
  message?: string;
  status?: number;
  response?: {
    status?: number;
  };
};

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
} & Record<string, unknown>;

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

  if (
    typeof error.status === "number" &&
    PERMISSION_STATUS_CODES.has(error.status)
  ) {
    return true;
  }

  if (
    typeof error.response?.status === "number" &&
    PERMISSION_STATUS_CODES.has(error.response.status)
  ) {
    return true;
  }

  if (error.code && PERMISSION_ERROR_CODES.has(error.code)) {
    return true;
  }

  const message = error.message?.toLowerCase() ?? "";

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
      data: byWorker.data as StaffWorkerRow | null,
      error: byWorker.error,
    };
  }

  const byRpc = await (
    sessionClient as unknown as {
      rpc(
        fn: "staff_resolve_metrics_worker",
        args: { p_identifier: string },
      ): {
        maybeSingle(): PromiseLike<{
          data: unknown;
          error: PermissionErrorLike | null;
        }>;
      };
    }
  )
    .rpc("staff_resolve_metrics_worker", { p_identifier: id })
    .maybeSingle();

  const raw = Array.isArray(byRpc.data) ? byRpc.data[0] : byRpc.data;

  const resolved =
    raw &&
    typeof raw === "object" &&
    typeof (raw as { id?: unknown }).id === "string"
      ? (raw as StaffWorkerRow)
      : null;

  return {
    data: resolved,
    error: byRpc.error,
  };
}

const GIFT_HISTORY_PAGE_SIZE = 1000;
const POSTED_TIMESTAMP_CHUNK_SIZE = 150;
const MOVED_GIFT_CHUNK_SIZE = 500;

async function readMovedInLegacyGifts(
  reader: Pick<RequestSessionClient, "from">,
  missionaryId: string,
  windowStartIso: string,
  columns: string,
  storedIds: Set<string>,
  tenantId?: string,
): Promise<unknown[]> {
  const naming = [
    (query: AdjustmentQuery) =>
      query.eq("effective_values->>missionaryId", missionaryId),
    (query: AdjustmentQuery) =>
      query.contains(
        "effective_values->designationLines",
        JSON.stringify([{ missionaryId }]),
      ),
  ];

  const ids = new Set<string>();

  for (const names of naming) {
    const rows = await readAllPages<{ donation_id?: unknown }>(
      async (from, to) => {
        let query = names(
          reader
            .from("contribution_adjustments")
            .select("id, donation_id")
            .eq("status", "applied") as AdjustmentQuery,
        );

        if (tenantId) {
          query = query.eq("tenant_id", tenantId);
        }

        const { data, error } = await query
          .order("id", { ascending: true })
          .range(from, to);

        return {
          data: Array.isArray(data)
            ? (data as Array<{ donation_id?: unknown }>)
            : [],
          error: error ? { message: error.message } : null,
        };
      },
    );

    for (const row of rows) {
      if (
        typeof row.donation_id === "string" &&
        !storedIds.has(row.donation_id)
      ) {
        ids.add(row.donation_id);
      }
    }
  }

  const unique = [...ids];
  const gifts: unknown[] = [];

  for (let start = 0; start < unique.length; start += MOVED_GIFT_CHUNK_SIZE) {
    let query = reader
      .from("donations")
      .select(columns)
      .in("id", unique.slice(start, start + MOVED_GIFT_CHUNK_SIZE))
      .neq("intake_format", "line_based")
      .gte("created_at", windowStartIso);

    if (tenantId) {
      query = query.eq("tenant_id", tenantId);
    }

    const { data, error } = await query;

    if (error) {
      throw error;
    }

    gifts.push(...(Array.isArray(data) ? data : []));
  }

  return gifts;
}

type AdjustmentQuery = ReturnType<
  ReturnType<Pick<RequestSessionClient, "from">["from"]>["select"]
>;

async function loadPostedGiftTimestampsForStaff(
  reader: Pick<RequestSessionClient, "from" | "rpc">,
  postedGiftIds: string[],
  tenantId?: string,
): Promise<Map<string, string>> {
  const timestamps = new Map<string, string>();
  const uniqueIds = Array.from(new Set(postedGiftIds.filter(Boolean)));

  if (uniqueIds.length === 0 || typeof reader.from !== "function") {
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

    for (const row of (Array.isArray(data) ? data : []) as Array<{
      id?: unknown;
      posted_at?: unknown;
    }>) {
      if (
        typeof row.id === "string" &&
        typeof row.posted_at === "string" &&
        row.posted_at.length > 0
      ) {
        timestamps.set(row.id, row.posted_at);
      }
    }
  }

  return timestamps;
}

function staffStoredGift<
  T extends {
    donor_id: string | null;
    is_anonymous?: boolean | null;
    naming_donor?: { id: string } | null;
  },
>({ is_anonymous, naming_donor, ...gift }: T) {
  return {
    ...gift,
    donor_id: is_anonymous === true ? null : (naming_donor?.id ?? null),
  };
}

export async function readMissionaryGiftHistory(
  reader: Pick<RequestSessionClient, "from" | "rpc">,
  missionaryId: string,
  windowStartIso: string,
  options?: {
    tenantId?: string;
    useStaffReader?: boolean;
    useMissionaryReader?: boolean;
  },
) {
  const gifts = [];

  const columns =
    "id, amount, refund_amount, currency, donation_type, created_at, gift_date, status, donor_id, fund_id, missionary_id";

  const legacyGiftQuery = () => {
    if (options?.useMissionaryReader) {
      return reader.rpc("missionary_own_legacy_gifts").select(columns);
    }

    const donations = reader.from("donations");

    const selected = options?.useStaffReader
      ? donations
          .select(
            `${columns}, is_anonymous, naming_donor:donors!donations_donor_same_tenant_fk(id)`,
          )
          .eq("naming_donor.ministry_assignment_id", missionaryId)
      : donations.select(columns);

    return selected
      .eq("missionary_id", missionaryId)
      .neq("intake_format", "line_based");
  };

  for (let from = 0; ;) {
    let query = legacyGiftQuery()
      .gte("created_at", windowStartIso)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + GIFT_HISTORY_PAGE_SIZE - 1);

    if (options?.tenantId) {
      query = query.eq("tenant_id", options.tenantId);
    }

    const { data, error } = await query;

    if (error) {
      return { data: null, error };
    }

    const page = Array.isArray(data) ? data : [];

    if (page.length === 0) {
      break;
    }

    if (options?.useStaffReader) {
      gifts.push(...page.map(staffStoredGift));
    } else {
      gifts.push(...page);
    }

    from += page.length;
  }

  if (options?.useMissionaryReader) {
    gifts.splice(0, gifts.length, ...gifts.map(ownLegacyGiftNet));
  } else {
    const raise = (error: { code?: string; message: string }): never => {
      throw error;
    };

    try {
      gifts.push(
        ...((await readMovedInLegacyGifts(
          reader,
          missionaryId,
          windowStartIso,
          columns,
          new Set(gifts.map((gift) => gift.id)),
          options?.tenantId,
        )) as typeof gifts),
      );
      gifts.sort((left, right) => {
        const byDate = String(left.created_at ?? "").localeCompare(
          String(right.created_at ?? ""),
        );

        return byDate !== 0
          ? byDate
          : String(left.id).localeCompare(String(right.id));
      });

      const adjustments =
        gifts.length > 0
          ? await loadAppliedLegacyAdjustments(
              reader,
              gifts.map((gift) => gift.id),
              options?.tenantId,
              raise,
            )
          : new Map();

      const effectiveGifts = gifts.flatMap((gift) => {
        const corrections = adjustments.get(gift.id) ?? [];

        if (!holdsLegacyGift(gift, corrections, missionaryId)) {
          return [];
        }

        const worker = toWorkerLegacyGift(gift, corrections, missionaryId);

        if (!worker) {
          return [];
        }

        return [
          gift.missionary_id === missionaryId
            ? worker
            : { ...worker, donor_id: null },
        ];
      });

      gifts.splice(0, gifts.length, ...effectiveGifts);
    } catch (adjustmentError) {
      return {
        data: null,
        error: adjustmentError as PermissionErrorLike,
      };
    }
  }

  let tenantId = options?.tenantId;

  if (
    !options?.useStaffReader &&
    !options?.useMissionaryReader &&
    !tenantId &&
    typeof (reader as { rpc?: unknown }).rpc === "function"
  ) {
    const workerRow = await reader
      .from("missionaries")
      .select("tenant_id")
      .eq("id", missionaryId)
      .maybeSingle();

    if (workerRow.error) {
      return { data: null, error: workerRow.error };
    }

    const row = workerRow.data as { tenant_id?: string | null } | null;

    if (row?.tenant_id) {
      tenantId = row.tenant_id;
    }
  }

  if (
    options?.useStaffReader ||
    options?.useMissionaryReader ||
    (tenantId && typeof (reader as { rpc?: unknown }).rpc === "function")
  ) {
    try {
      const dateFrom = windowStartIso.slice(0, 10);

      const postedLines = options?.useStaffReader
        ? await loadPostedEffectiveLinesForStaff(reader, {
            missionaryId,
            dateFrom,
          })
        : options?.useMissionaryReader
          ? await loadPostedEffectiveLinesForMissionary(reader, { dateFrom })
          : await loadPostedEffectiveLinesForTenant(reader, {
              tenantId: tenantId!,
              missionaryId,
              dateFrom,
            });

      const [postedAnonymity, postedAtByGift] =
        options?.useStaffReader && postedLines.length > 0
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

      const byGift = new Map<
        string,
        {
          id: string;
          amount: number;
          refund_amount: number;
          currency: string;
          donation_type: string;
          created_at: string;
          gift_date: string;
          status: string;
          donor_id: string | null;
        }
      >();

      for (const line of postedLines) {
        const isAnonymous = options?.useStaffReader
          ? postedAnonymity?.get(line.posted_gift_id) !== false
          : "is_anonymous" in line
            ? line.is_anonymous !== false
            : true;

        const postedAt =
          postedAtByGift?.get(line.posted_gift_id) ||
          ("posted_at" in line &&
          typeof line.posted_at === "string" &&
          line.posted_at.length > 0
            ? line.posted_at
            : `${line.gift_date}T00:00:00.000Z`);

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
            donation_type: "one_time",
            created_at: postedAt,
            gift_date: line.gift_date,
            status: "completed",
            donor_id: lineDonorId,
          });
        }
      }

      const postedGifts = [...byGift.values()].filter(
        (gift) => gift.amount > 0,
      );

      if (postedGifts.length > 0) {
        gifts.push(...(postedGifts as typeof gifts));
        gifts.sort((left, right) => {
          const byDate = String(left.created_at ?? "").localeCompare(
            String(right.created_at ?? ""),
          );

          return byDate !== 0
            ? byDate
            : String(left.id).localeCompare(String(right.id));
        });
      }
    } catch (postedError) {
      return {
        data: null,
        error:
          typeof postedError === "object" && postedError !== null
            ? (postedError as PermissionErrorLike)
            : { message: "Failed to load posted missionary gifts" },
      };
    }
  }

  return { data: gifts, error: null };
}

type MetricsParams = { params: Promise<{ id: string }> };

async function giftHistoryAnswer(
  request: NextRequest,
  sessionClient: RequestSessionClient,
  workerId: string,
  tenantId: string,
  useStaffReader: boolean,
) {
  const months = historyMonthsParam(request);
  const windowStart = new Date();
  windowStart.setMonth(windowStart.getMonth() - months);

  const { data, error } = await readMissionaryGiftHistory(
    sessionClient,
    workerId,
    windowStart.toISOString(),
    { tenantId, useStaffReader, useMissionaryReader: !useStaffReader },
  );

  if (error) {
    if (isPermissionError(error)) {
      throw new ApiHttpError(403, "Forbidden");
    }

    throw toApiHttpError(error, "Internal server error");
  }

  const gifts = data ?? [];

  const donorIds = [
    ...new Set(gifts.flatMap((gift) => (gift.donor_id ? [gift.donor_id] : []))),
  ];

  let donors: GiftDonorRow[] = [];

  if (donorIds.length > 0) {
    if (useStaffReader) {
      const donorRead = await (
        sessionClient as unknown as {
          rpc(
            fn: "staff_donor_recipient_anonymity",
            args: { p_donor_ids: string[] },
          ): PromiseLike<{
            data: unknown;
            error: PermissionErrorLike | null;
          }>;
        }
      ).rpc("staff_donor_recipient_anonymity", { p_donor_ids: donorIds });

      if (donorRead.error && isPermissionError(donorRead.error)) {
        throw new ApiHttpError(403, "Forbidden");
      }

      const rows = Array.isArray(donorRead.data)
        ? (donorRead.data as Array<{
            id?: unknown;
            is_anonymous_to_recipient?: unknown;
          }>)
        : [];

      donors = rows.flatMap((row) =>
        typeof row.id === "string"
          ? [
              {
                id: row.id,
                named_to_worker: row.is_anonymous_to_recipient === false,
                donor_is_restricted_party: false,
              },
            ]
          : [],
      );
    } else {
      const donorRead = await sessionClient
        .rpc("missionary_own_partners", { p_donor_ids: donorIds })
        .select("id, named_to_worker, donor_is_restricted_party");

      if (donorRead.error && isPermissionError(donorRead.error)) {
        throw new ApiHttpError(403, "Forbidden");
      }

      donors = (donorRead.data ?? []) as unknown as GiftDonorRow[];
    }
  }

  return NextResponse.json(
    projectMetricsMoney(redactAnonymousGiftDonors(gifts, donors)),
  );
}

const getMetricsHandler = withOperation<MetricsParams>(
  async ({ sessionClient, auth, request }, routeContext) => {
    const { id: missionaryId } = await routeContext!.params;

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

      return giftHistoryAnswer(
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

    return giftHistoryAnswer(
      request,
      sessionClient,
      missionary.id,
      auth.tenantId,
      true,
    );
  },
  { roleClasses: ["staff", "missionary"] },
);

export function GET(request: NextRequest, context: MetricsParams) {
  return getMetricsHandler(request, context);
}
