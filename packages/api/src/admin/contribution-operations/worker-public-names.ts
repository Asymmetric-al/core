import { resolveSharedFundDisplayName } from "../contribution-shared/row-contract";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function loadWorkerPublicNames(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  ids: ReadonlyArray<string | null | undefined>,
): Promise<ReadonlyMap<string, string | null>> {
  const queryable = [
    ...new Set(
      ids.filter(
        (id): id is string => typeof id === "string" && UUID_PATTERN.test(id),
      ),
    ),
  ];

  const names = new Map<string, string | null>();

  if (queryable.length === 0) {
    return names;
  }

  const { data, error } = await supabaseAdmin
    .from("missionaries")
    .select("id, worker_public_name")
    .eq("tenant_id", tenantId)
    .in("id", queryable);

  if (error) {
    throw new Error(error.message || "Failed to load worker public names.");
  }

  for (const row of (data ?? []) as unknown as Array<Record<string, unknown>>) {
    if (typeof row.id === "string") {
      names.set(
        row.id,
        typeof row.worker_public_name === "string"
          ? row.worker_public_name
          : null,
      );
    }
  }

  return names;
}

const HIDDEN_WORKER_LEVELS = new Set(["restricted", "high_risk"]);

export const HIDDEN_WORKER_FUND_NAME = "Project";

export interface ReceiptFundRow {
  id: string;
  name: string | null;
  systemPurpose: string | null;
  missionaryId: string | null;
}

async function rowsOf(
  query: PromiseLike<{
    data: unknown;
    error: { message?: string } | null;
  }>,
  fallback: string,
): Promise<Array<Record<string, unknown>>> {
  const { data, error } = await query;

  if (error) {
    throw new Error(error.message || fallback);
  }

  return Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
}

export async function loadWorkerReceiptNames(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  ids: ReadonlyArray<string | null | undefined>,
): Promise<(workerId: string) => string> {
  const queryable = [
    ...new Set(
      ids.filter(
        (id): id is string => typeof id === "string" && UUID_PATTERN.test(id),
      ),
    ),
  ];

  const workers =
    queryable.length > 0
      ? await rowsOf(
          supabaseAdmin
            .from("missionaries")
            .select("id, party_id, worker_public_name")
            .eq("tenant_id", tenantId)
            .in("id", queryable),
          "Failed to load worker public names.",
        )
      : [];

  const partyIds = [
    ...new Set(
      workers.flatMap((row) =>
        typeof row.party_id === "string" ? [row.party_id] : [],
      ),
    ),
  ];

  const parties =
    partyIds.length > 0
      ? await rowsOf(
          supabaseAdmin
            .from("parties")
            .select("id, do_not_publish")
            .eq("tenant_id", tenantId)
            .in("id", partyIds),
          "Failed to load whether the workers a receipt names may be published.",
        )
      : [];

  const publishable = new Set(
    parties.flatMap((row) =>
      typeof row.id === "string" && row.do_not_publish === false
        ? [row.id]
        : [],
    ),
  );

  const names = new Map<string, string>();

  for (const row of workers) {
    const name =
      typeof row.worker_public_name === "string"
        ? row.worker_public_name.trim()
        : "";

    if (
      typeof row.id === "string" &&
      typeof row.party_id === "string" &&
      publishable.has(row.party_id) &&
      name
    ) {
      names.set(row.id, name);
    }
  }

  return (workerId) => names.get(workerId) ?? HIDDEN_WORKER_FUND_NAME;
}

export async function loadFundPublicNames(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  funds: ReadonlyArray<ReceiptFundRow>,
  workerNames: ReadonlyMap<string, string | null>,
): Promise<ReadonlyMap<string, string>> {
  const ownerIds = [
    ...new Set(
      funds.flatMap((fund) =>
        fund.missionaryId && UUID_PATTERN.test(fund.missionaryId)
          ? [fund.missionaryId]
          : [],
      ),
    ),
  ];

  const owners =
    ownerIds.length > 0
      ? await rowsOf(
          supabaseAdmin
            .from("missionaries")
            .select("id, party_id")
            .eq("tenant_id", tenantId)
            .in("id", ownerIds),
          "Failed to load the workers whose funds a receipt names.",
        )
      : [];

  const partyOf = new Map(
    owners.flatMap((row) =>
      typeof row.id === "string" && typeof row.party_id === "string"
        ? [[row.id, row.party_id] as const]
        : [],
    ),
  );

  const partyIds = [...new Set(partyOf.values())];

  const parties =
    partyIds.length > 0
      ? await rowsOf(
          supabaseAdmin
            .from("parties")
            .select("id, security_level, do_not_publish")
            .eq("tenant_id", tenantId)
            .in("id", partyIds),
          "Failed to load the safety levels of the workers whose funds a receipt names.",
        )
      : [];

  const partyById = new Map(
    parties.flatMap((row) =>
      typeof row.id === "string" ? [[row.id, row] as const] : [],
    ),
  );

  const names = new Map<string, string>();

  for (const fund of funds) {
    const shown = resolveSharedFundDisplayName({
      name: fund.name,
      system_purpose: fund.systemPurpose,
    });

    if (!fund.missionaryId) {
      names.set(fund.id, shown);
      continue;
    }

    const partyId = partyOf.get(fund.missionaryId);
    const party = partyId ? partyById.get(partyId) : undefined;

    if (
      party &&
      typeof party.security_level === "string" &&
      !HIDDEN_WORKER_LEVELS.has(party.security_level)
    ) {
      names.set(fund.id, shown);
      continue;
    }

    const published =
      party && party.do_not_publish === false
        ? workerNames.get(fund.missionaryId)?.trim()
        : undefined;

    names.set(fund.id, published || HIDDEN_WORKER_FUND_NAME);
  }

  return names;
}
