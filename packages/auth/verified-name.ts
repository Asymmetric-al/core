import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

import { coreHostText, isCoreName } from "./core-names";
import {
  isNumeric,
  isObjectValue,
  isText,
  isTextList,
  isTruthValue,
} from "./guards";

import type { Database, SiteFunctions } from "@asym/database/types";
import type { NextRequest } from "next/server";

type VerifiedHostRow =
  SiteFunctions["resolve_verified_host"]["Returns"][number];

export const VERIFIED_HOST_FIELDS = [
  "tenant_id",
  "site_id",
  "generation",
  "surfaces",
  "state",
  "is_home",
] as const satisfies readonly (keyof VerifiedHostRow)[];

export type VerifiedNameSurface =
  | "staff"
  | "missionary"
  | "website"
  | "donor_account";

export const SURFACE_ADMISSION = {
  staff: { states: ["ready", "active"], home: true },
  missionary: { states: ["active"], home: true },
  donor_account: { states: ["active"], home: true },
  website: { states: ["active"], home: false },
} as const satisfies Record<
  VerifiedNameSurface,
  { states: readonly VerifiedHostRow["state"][]; home: boolean }
>;

export const VERIFIED_NAME_TIMEOUT_MS = 3000;

export type VerifiedNameRefusal =
  | "unknown"
  | "not_ready"
  | "not_home"
  | "not_for_surface";

export type VerifiedNameDecision =
  | {
      readonly kind: "admitted";
      readonly tenantId: string;
      readonly generation: number;
    }
  | { readonly kind: "refused"; readonly reason: VerifiedNameRefusal };

export type VerifiedNameLookup =
  | VerifiedNameDecision
  | { readonly kind: "unavailable" };

export type VerifiedNameSurfacesLookup<
  S extends VerifiedNameSurface = VerifiedNameSurface,
> =
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "resolved";
      readonly decisions: Readonly<Record<S, VerifiedNameDecision>>;
    };

type LookupAnswer = { data: unknown; error: unknown };

export interface VerifiedNameClient {
  rpc: (
    fn: "resolve_verified_host",
    args: SiteFunctions["resolve_verified_host"]["Args"],
  ) => { abortSignal: (signal: AbortSignal) => PromiseLike<LookupAnswer> };
}

const UNAVAILABLE = { kind: "unavailable" } as const;

const CANONICAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function createVerifiedNameClient(): SupabaseClient<Database> | null {
  const { url, key } = getSupabasePublicConfig();

  if (!url || !key) {
    return null;
  }

  return createClient<Database>(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

interface WellFormedRow {
  tenantId: string;
  generation: number;
  surfaces: readonly string[];
  state: string;
  isHome: boolean;
}

type VerifiedHostAnswerRow = {
  readonly tenant_id?: unknown;
  readonly generation?: unknown;
  readonly surfaces?: unknown;
  readonly state?: unknown;
  readonly is_home?: unknown;
};

function isVerifiedHostAnswerRow(
  value: unknown,
): value is VerifiedHostAnswerRow {
  return isObjectValue(value);
}

function wellFormed(row: VerifiedHostAnswerRow): WellFormedRow | null {
  const {
    tenant_id: tenantId,
    generation,
    surfaces,
    state,
    is_home: isHome,
  } = row;

  if (!isText(tenantId) || !CANONICAL_ID.test(tenantId)) {
    return null;
  }

  if (
    !isNumeric(generation) ||
    !Number.isSafeInteger(generation) ||
    generation <= 0
  ) {
    return null;
  }

  if (!isTruthValue(isHome)) {
    return null;
  }

  if (!isTextList(surfaces)) {
    return null;
  }

  if (!isText(state)) {
    return null;
  }

  return { tenantId, generation, surfaces, state, isHome };
}

function decide(
  row: WellFormedRow,
  surface: VerifiedNameSurface,
): VerifiedNameDecision {
  const rule = SURFACE_ADMISSION[surface];

  const admittedStates: readonly string[] = rule.states;

  if (!admittedStates.includes(row.state)) {
    return { kind: "refused", reason: "not_ready" };
  }

  if (rule.home && !row.isHome) {
    return { kind: "refused", reason: "not_home" };
  }

  if (!row.surfaces.includes(surface)) {
    return { kind: "refused", reason: "not_for_surface" };
  }

  return {
    kind: "admitted",
    tenantId: row.tenantId,
    generation: row.generation,
  };
}

async function askWithin(
  client: VerifiedNameClient,
  host: string,
): Promise<LookupAnswer | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, VERIFIED_NAME_TIMEOUT_MS);
  });

  try {
    const call = Promise.resolve(
      client
        .rpc("resolve_verified_host", { p_host: host })
        .abortSignal(controller.signal),
    );

    return await Promise.race([call, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

async function resolveVerifiedHostRow(
  host: string,
  client?: VerifiedNameClient,
): Promise<
  | { readonly kind: "unavailable" }
  | { readonly kind: "empty" }
  | { readonly kind: "row"; readonly row: WellFormedRow }
> {
  let answer: LookupAnswer | null;

  try {
    const lookupClient = client ?? createVerifiedNameClient();

    if (!lookupClient) {
      return UNAVAILABLE;
    }

    answer = await askWithin(lookupClient, host);
  } catch {
    return UNAVAILABLE;
  }

  if (!answer || Boolean(answer.error) || !Array.isArray(answer.data)) {
    return UNAVAILABLE;
  }

  if (answer.data.length === 0) {
    return { kind: "empty" };
  }

  if (answer.data.length > 1) {
    return UNAVAILABLE;
  }

  const candidate: unknown = answer.data[0];
  const row = isVerifiedHostAnswerRow(candidate) ? wellFormed(candidate) : null;

  if (!row) {
    return UNAVAILABLE;
  }

  return { kind: "row", row };
}

type DecisionTable = { readonly [surface: string]: VerifiedNameDecision };

function decidesEvery<S extends VerifiedNameSurface>(
  table: DecisionTable,
  surfaces: readonly S[],
): table is DecisionTable & Readonly<Record<S, VerifiedNameDecision>> {
  return surfaces.every((surface) => Object.hasOwn(table, surface));
}

export async function lookUpVerifiedNameSurfaces<
  const S extends VerifiedNameSurface,
>(
  host: string,
  surfaces: readonly S[],
  client?: VerifiedNameClient,
): Promise<VerifiedNameSurfacesLookup<S>> {
  const resolved = await resolveVerifiedHostRow(host, client);

  if (resolved.kind === "unavailable") {
    return UNAVAILABLE;
  }

  const decisions: DecisionTable = Object.fromEntries(
    surfaces.map((surface): [S, VerifiedNameDecision] => [
      surface,
      resolved.kind === "empty"
        ? { kind: "refused", reason: "unknown" }
        : decide(resolved.row, surface),
    ]),
  );

  return decidesEvery(decisions, surfaces)
    ? { kind: "resolved", decisions }
    : UNAVAILABLE;
}

export async function lookUpVerifiedName(
  host: string,
  surface: VerifiedNameSurface,
  client?: VerifiedNameClient,
): Promise<VerifiedNameLookup> {
  const result = await lookUpVerifiedNameSurfaces(host, [surface], client);

  return result.kind === "unavailable"
    ? UNAVAILABLE
    : result.decisions[surface];
}

export const LEGACY_PLATFORM_SUFFIXES = [
  "localhost",
  "asymmetric.al",
  "asymmetrical.org",
  "vercel.app",
  "test",
  "example",
  "invalid",
  "local",
  "internal",
  "arpa",
] as const;

function stripHostPort(raw: string): string {
  return coreHostText(raw);
}

export function isLegacyPlatformHost(
  rawHost: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return isCoreName(rawHost, env);
}

export function verifiedNameUnavailable(): NextResponse {
  return new NextResponse(null, {
    status: 503,
    headers: { "cache-control": "no-store" },
  });
}

export async function refuseInactiveCustomHost(
  request: NextRequest,
  env: Record<string, string | undefined> = process.env,
  client?: VerifiedNameClient,
): Promise<NextResponse | null> {
  const rawHost =
    request.headers.get("host")?.trim() || request.nextUrl.host?.trim() || "";

  if (!rawHost) {
    return new NextResponse(null, {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }

  if (isLegacyPlatformHost(rawHost, env)) {
    return null;
  }

  const bareHost = stripHostPort(rawHost);

  if (!bareHost) {
    return new NextResponse(null, {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }

  const resolved = await resolveVerifiedHostRow(bareHost, client);

  if (resolved.kind === "unavailable") {
    return verifiedNameUnavailable();
  }

  if (resolved.kind === "row" && resolved.row.state === "active") {
    return null;
  }

  return new NextResponse(null, {
    status: 404,
    headers: { "cache-control": "no-store" },
  });
}
