import {
  scopeRefusedHeaders,
  getAuthContext,
  hasContextRoleClass,
  requestScopeOf,
} from "@asym/auth/context";
import {
  type RequestScope,
  requestScopeHeaders,
} from "@asym/database/request-scope-headers";
import {
  sessionCookieClient,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import { getAdminClient } from "@asym/database/supabase/admin";
import { serverEnv } from "@asym/env";
import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

import {
  commonMoneyCurrency,
  knownCurrency,
} from "../missionary-portal/currency";
import { isAnonymousToRecipient } from "../missionary-portal/redaction";
import { SETTLED_DONATION_STATUS_SET } from "../reads/settled-donation-statuses";
import { toApiHttpError } from "../shared/http-errors";
import {
  loadPostedEffectiveLinesForStaff,
  loadPostedEffectiveLinesForTenant,
  loadPostedGiftAnonymityForStaff,
} from "../shared/line-based-gifts";
import { resolveWorkspaceWorker } from "../shared/missionary-authority";
import { createBearerSessionClient } from "../shared/request-session-client";

export function projectMetricsMoney<
  T extends {
    amount: number;
    refund_amount?: number | null;
    currency?: string | null;
    status?: string | null;
  },
>(gifts: T[]) {
  // Charts count only "completed"; legacy writers also stored the other
  // settled spellings (`succeeded`, `success`, any case), so report them as
  // one. A refund leaves a gift settled, so settled giving counts net of it,
  // as the CRM report does: a fully refunded gift reports as refunded and
  // drops out of totals, counts, averages and the giving mix.
  const donations = gifts.map((gift) => {
    const currency = knownCurrency(gift.currency);
    const settled = SETTLED_DONATION_STATUS_SET.has(
      (gift.status ?? "").trim().toLowerCase(),
    );
    if (!settled) return { ...gift, currency };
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

type PendingCookie = {
  name: string;
  value: string;
  options?: {
    domain?: string;
    expires?: Date;
    httpOnly?: boolean;
    maxAge?: number;
    path?: string;
    sameSite?: "lax" | "strict" | "none" | boolean;
    secure?: boolean;
  };
};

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

function normalizeCookieOptions(options?: PendingCookie["options"]) {
  if (!options) return undefined;
  const { sameSite, ...rest } = options;
  if (typeof sameSite === "boolean") {
    return rest;
  }
  return sameSite ? { ...rest, sameSite } : rest;
}

function parseCookieHeader(cookieHeader: string | null) {
  if (!cookieHeader) return [];
  return cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((pair) => {
      const idx = pair.indexOf("=");
      if (idx === -1) return { name: pair, value: "" };
      return {
        name: pair.slice(0, idx),
        value: decodeURIComponent(pair.slice(idx + 1)),
      };
    });
}

const DEFAULT_HISTORY_MONTHS = 13;
const MAX_HISTORY_MONTHS = 25;

/**
 * Spec §7.2, as in the missionary portal: a gift keeps its donor id only when
 * that donor chose to be named to the missionary. Unknown donors fail closed.
 */
export function redactAnonymousGiftDonors<
  T extends { donor_id: string | null },
>(gifts: T[], donors: GiftDonorRow[]): T[] {
  const byId = new Map(donors.map((donor) => [donor.id, donor]));
  return gifts.map((gift) => {
    if (!gift.donor_id) return gift;
    const donor = byId.get(gift.donor_id);
    const named =
      donor !== undefined &&
      !isAnonymousToRecipient({
        givingPreferences: donor.giving_preferences,
        restrictedParty: donor.donor_is_restricted_party,
      });
    return named ? gift : { ...gift, donor_id: null };
  });
}

type GiftDonorRow = {
  id: string;
  giving_preferences: unknown;
  donor_is_restricted_party?: unknown;
};

export function historyMonthsParam(request: { url: string }): number {
  const raw = new URL(request.url).searchParams.get("months");
  const months = raw === null ? Number.NaN : Number(raw);
  return Number.isInteger(months) && months >= 1 && months <= MAX_HISTORY_MONTHS
    ? months
    : DEFAULT_HISTORY_MONTHS;
}

function isPermissionError(error: PermissionErrorLike | null) {
  if (!error) return false;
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
  if (error.code && PERMISSION_ERROR_CODES.has(error.code)) return true;
  const message = error.message?.toLowerCase() ?? "";
  return (
    message.includes("permission") ||
    message.includes("not authorized") ||
    message.includes("not allowed")
  );
}

/**
 * The caller's own session, for an environment with no service-key client.
 * Like every other session client, its Data API requests carry `scope`, the
 * tenant and assignment the resolver selected (`requestScopeOf`), and never
 * the tenant headers the caller sent (WP2b, AL-2675). A session rotated while
 * it reads is handed back through `pendingCookies` and `pendingHeaders`.
 */
function createSessionReader(
  request: NextRequest,
  connection: { url: string; anonKey: string },
  scope: RequestScope | null,
  pendingCookies: PendingCookie[],
  pendingHeaders: Headers,
) {
  const requestCookies = parseCookieHeader(request.headers.get("cookie"));
  const policy = sessionCookiePolicyForRequest(request, {
    url: connection.url,
  });
  if (!policy) {
    throw new Error("Supabase URL names no project.");
  }
  const session = sessionCookieClient(policy, {
    getAll: () => requestCookies,
    setAll(cookiesToSet, cacheHeaders) {
      Object.entries(cacheHeaders).forEach(([name, value]) => {
        pendingHeaders.set(name, value);
      });
      cookiesToSet.forEach((cookie) => {
        pendingCookies.push({
          name: cookie.name,
          value: cookie.value,
          options: cookie.options,
        });
      });
    },
  });

  return createServerClient(connection.url, connection.anonKey, {
    ...session.options,
    global: { headers: requestScopeHeaders(scope) },
  });
}

function jsonWithCookies(
  payload: Record<string, unknown>,
  init: { status?: number } | undefined,
  pendingCookies: PendingCookie[],
  pendingHeaders: Headers,
) {
  const response = NextResponse.json(payload, {
    ...init,
    headers: pendingHeaders,
  });
  pendingCookies.forEach((cookie) => {
    response.cookies.set(
      cookie.name,
      cookie.value,
      normalizeCookieOptions(cookie.options),
    );
  });
  return response;
}

type MetricsReader =
  | NonNullable<ReturnType<typeof getAdminClient>["client"]>
  | ReturnType<typeof createSessionReader>;

type StaffWorkerRow = {
  id: string;
  tenant_id: string | null;
  profile_id: string | null;
};

async function staffWorkerFor(
  dataReader: MetricsReader,
  tenantId: string,
  id: string,
): Promise<{
  data: StaffWorkerRow | null;
  error: PermissionErrorLike | null;
}> {
  const byWorker = await dataReader
    .from("missionaries")
    .select("id, tenant_id, profile_id")
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .maybeSingle();
  if (byWorker.error || byWorker.data)
    return {
      data: byWorker.data as StaffWorkerRow | null,
      error: byWorker.error,
    };
  const byLogin = await dataReader
    .from("missionaries")
    .select("id, tenant_id, profile_id")
    .eq("tenant_id", tenantId)
    .eq("profile_id", id)
    .limit(2);
  if (byLogin.error) return { data: null, error: byLogin.error };
  const rows = (byLogin.data ?? []) as StaffWorkerRow[];
  return { data: rows.length === 1 ? (rows[0] ?? null) : null, error: null };
}

/**
 * PostgREST answers at most `max_rows` (1,000, supabase/config.toml) rows per
 * request, and the analytics window can hold more gifts than that.
 */
const GIFT_HISTORY_PAGE_SIZE = 1000;

/**
 * Every gift to the missionary created since `windowStartIso`, read page by
 * page in a stable order. Only an empty page ends the read, so a server cap
 * below the page size can't pass for the end, and any failed page fails the
 * whole read rather than returning a partial history as complete.
 */
export async function readMissionaryGiftHistory(
  reader: MetricsReader,
  missionaryId: string,
  windowStartIso: string,
  options?: { tenantId?: string; useStaffReader?: boolean },
) {
  const gifts = [];
  for (let from = 0; ;) {
    const { data, error } = await reader
      .from("donations")
      .select(
        "id, amount, refund_amount, currency, donation_type, created_at, gift_date, status, donor_id",
      )
      .eq("missionary_id", missionaryId)
      .neq("intake_format", "line_based")
      .gte("created_at", windowStartIso)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + GIFT_HISTORY_PAGE_SIZE - 1);
    if (error) return { data: null, error };
    const page = data ?? [];
    if (page.length === 0) break;
    gifts.push(...page);
    from += page.length;
  }

  let tenantId = options?.tenantId;
  if (
    !options?.useStaffReader &&
    !tenantId &&
    typeof (reader as { rpc?: unknown }).rpc === "function"
  ) {
    const workerRow = await reader
      .from("missionaries")
      .select("tenant_id")
      .eq("id", missionaryId)
      .maybeSingle();
    if (workerRow.error) return { data: null, error: workerRow.error };
    const row = workerRow.data as { tenant_id?: string | null } | null;
    if (row?.tenant_id) tenantId = row.tenant_id;
  }

  if (options?.useStaffReader || tenantId) {
    try {
      const dateFrom = windowStartIso.slice(0, 10);
      const postedLines = options?.useStaffReader
        ? await loadPostedEffectiveLinesForStaff(reader, {
            missionaryId,
            dateFrom,
          })
        : await loadPostedEffectiveLinesForTenant(reader, {
            tenantId: tenantId!,
            missionaryId,
            dateFrom,
          });
      const postedAnonymity =
        options?.useStaffReader && postedLines.length > 0
          ? await loadPostedGiftAnonymityForStaff(
              reader,
              postedLines.map((line) => line.posted_gift_id),
            )
          : null;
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
          "posted_at" in line &&
          typeof line.posted_at === "string" &&
          line.posted_at.length > 0
            ? line.posted_at
            : `${line.gift_date}T00:00:00.000Z`;
        const existing = byGift.get(line.posted_gift_id);
        if (existing) {
          existing.amount += Math.max(0, line.effective_amount_cents);
          if (isAnonymous) existing.donor_id = null;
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
            donor_id: isAnonymous ? null : line.donor_id,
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
        error: {
          message:
            postedError instanceof Error
              ? postedError.message
              : "Failed to load posted missionary gifts",
        },
      };
    }
  }

  return { data: gifts, error: null };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const pendingCookies: PendingCookie[] = [];
  const pendingHeaders = new Headers();
  const supabaseUrl = serverEnv.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = serverEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    return NextResponse.json(
      { error: "Supabase client unavailable." },
      { status: 503 },
    );
  }

  try {
    const { id: missionaryId } = await params;

    if (!missionaryId) {
      return jsonWithCookies(
        { error: "Missing missionary ID" },
        { status: 400 },
        pendingCookies,
        pendingHeaders,
      );
    }

    const auth = await getAuthContext(request);

    if (!auth.isAuthenticated || !auth.userId) {
      // A refused tenant or assignment is marked for the browser (JB1).
      for (const [name, value] of Object.entries(
        scopeRefusedHeaders(auth) ?? {},
      )) {
        pendingHeaders.set(name, value);
      }
      return jsonWithCookies(
        { error: "Unauthorized" },
        { status: 401 },
        pendingCookies,
        pendingHeaders,
      );
    }

    // AL-2675: staff read any missionary's metrics; a missionary reads only
    // their own (below).
    if (
      !auth.tenantId ||
      !auth.role ||
      (!hasContextRoleClass(auth, "staff") &&
        !hasContextRoleClass(auth, "missionary"))
    ) {
      return jsonWithCookies(
        { error: "Forbidden" },
        { status: 403 },
        pendingCookies,
        pendingHeaders,
      );
    }

    // The service-key client when the environment has one; otherwise the
    // caller's own session, under the row the resolver selected: the bearer
    // token first, as `getAuthContext` authenticated it, otherwise the
    // cookies, which this route refreshes itself (JB13).
    const serviceClient = getAdminClient().client;
    const dataReader =
      serviceClient ??
      createBearerSessionClient(request, requestScopeOf(auth)) ??
      createSessionReader(
        request,
        { url: supabaseUrl, anonKey: supabaseAnonKey },
        requestScopeOf(auth),
        pendingCookies,
        pendingHeaders,
      );

    if (
      hasContextRoleClass(auth, "missionary") &&
      !hasContextRoleClass(auth, "staff")
    ) {
      if (!serviceClient || !auth.assignment) {
        return jsonWithCookies(
          { error: "Supabase client unavailable." },
          { status: 503 },
          pendingCookies,
          pendingHeaders,
        );
      }
      let workerId: string;
      try {
        workerId = await resolveWorkspaceWorker(serviceClient, {
          tenantId: auth.tenantId,
          assignmentId: auth.assignment.assignmentId,
        });
      } catch (refusal) {
        const answer = toApiHttpError(refusal);
        return jsonWithCookies(
          answer.code
            ? { error: answer.message, code: answer.code }
            : {
                error:
                  answer.status >= 500
                    ? "Internal server error"
                    : answer.message,
              },
          { status: answer.status },
          pendingCookies,
          pendingHeaders,
        );
      }
      if (missionaryId !== workerId && missionaryId !== auth.profileId) {
        return jsonWithCookies(
          { error: "Missionary not found" },
          { status: 404 },
          pendingCookies,
          pendingHeaders,
        );
      }
      return giftHistoryAnswer(
        request,
        serviceClient,
        workerId,
        auth.tenantId,
        false,
        pendingCookies,
        pendingHeaders,
      );
    }

    const { data: missionary, error: missionaryError } = await staffWorkerFor(
      dataReader,
      auth.tenantId,
      missionaryId,
    );

    if (missionaryError) {
      const status = isPermissionError(missionaryError) ? 403 : 500;
      return jsonWithCookies(
        { error: status === 403 ? "Forbidden" : "Internal server error" },
        { status },
        pendingCookies,
        pendingHeaders,
      );
    }

    if (!missionary) {
      return jsonWithCookies(
        { error: "Missionary not found" },
        { status: 404 },
        pendingCookies,
        pendingHeaders,
      );
    }

    if (missionary.tenant_id && missionary.tenant_id !== auth.tenantId) {
      return jsonWithCookies(
        { error: "Missionary not found" },
        { status: 404 },
        pendingCookies,
        pendingHeaders,
      );
    }

    return giftHistoryAnswer(
      request,
      dataReader,
      missionary.id,
      auth.tenantId,
      !serviceClient,
      pendingCookies,
      pendingHeaders,
    );
  } catch (e) {
    console.error("API error:", e);
    return jsonWithCookies(
      { error: "Internal server error" },
      { status: 500 },
      pendingCookies,
      pendingHeaders,
    );
  }
}

async function giftHistoryAnswer(
  request: NextRequest,
  dataReader: MetricsReader,
  workerId: string,
  tenantId: string,
  useStaffReader: boolean,
  pendingCookies: PendingCookie[],
  pendingHeaders: Headers,
) {
  try {
    // 13 months feeds the dashboard; analytics asks for 25 so it can
    // compare a full year with the one before. Bounded so the window can't
    // be used to pull an unbounded history.
    const months = historyMonthsParam(request);
    const windowStart = new Date();
    windowStart.setMonth(windowStart.getMonth() - months);

    const { data, error } = await readMissionaryGiftHistory(
      dataReader,
      workerId,
      windowStart.toISOString(),
      { tenantId, useStaffReader },
    );

    if (error) {
      if (isPermissionError(error)) {
        return jsonWithCookies(
          { donations: [], limited: true },
          { status: 200 },
          pendingCookies,
          pendingHeaders,
        );
      }
      console.error("Supabase error:", error);
      return jsonWithCookies(
        { error: "Internal server error" },
        { status: 500 },
        pendingCookies,
        pendingHeaders,
      );
    }

    const gifts = data ?? [];
    const donorIds = [
      ...new Set(
        gifts.flatMap((gift) => (gift.donor_id ? [gift.donor_id] : [])),
      ),
    ];
    let donors: GiftDonorRow[] = [];
    if (donorIds.length > 0) {
      const donorRead = await dataReader
        .from("donors")
        .select("id, giving_preferences, donor_is_restricted_party")
        .in("id", donorIds);
      // Without preferences every gift stays anonymous (fail closed).
      donors = (donorRead.data ?? []) as unknown as GiftDonorRow[];
    }

    return jsonWithCookies(
      projectMetricsMoney(redactAnonymousGiftDonors(gifts, donors)),
      undefined,
      pendingCookies,
      pendingHeaders,
    );
  } catch (e) {
    console.error("API error:", e);
    return jsonWithCookies(
      { error: "Internal server error" },
      { status: 500 },
      pendingCookies,
      pendingHeaders,
    );
  }
}
