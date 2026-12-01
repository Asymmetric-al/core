import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { parseOperationsNames } from "@asym/env/operations-names";
import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

import type { SiteFunctions } from "@asym/database/types";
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
  "staff" | "missionary" | "website" | "donor_account";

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
  "unknown" | "not_ready" | "not_home" | "not_for_surface";

export type VerifiedNameDecision =
  | {
      readonly kind: "admitted";
      readonly tenantId: string;
      readonly generation: number;
    }
  | { readonly kind: "refused"; readonly reason: VerifiedNameRefusal };

export type VerifiedNameLookup =
  VerifiedNameDecision | { readonly kind: "unavailable" };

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
  rpc(
    fn: "resolve_verified_host",
    args: SiteFunctions["resolve_verified_host"]["Args"],
  ): { abortSignal(signal: AbortSignal): PromiseLike<LookupAnswer> };
}

const UNAVAILABLE = { kind: "unavailable" } as const;

const CANONICAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function createVerifiedNameClient(): VerifiedNameClient | null {
  const { url, key } = getSupabasePublicConfig();
  if (!url || !key) return null;
  const client: VerifiedNameClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return client;
}

interface WellFormedRow {
  tenantId: string;
  generation: number;
  surfaces: readonly string[];
  state: string;
  isHome: boolean;
}

function wellFormed(raw: unknown): WellFormedRow | null {
  if (raw === null || typeof raw !== "object") return null;
  const {
    tenant_id: tenantId,
    generation,
    surfaces,
    state,
    is_home: isHome,
  } = raw as Record<string, unknown>;
  if (typeof tenantId !== "string" || !CANONICAL_ID.test(tenantId)) return null;
  if (
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation <= 0
  ) {
    return null;
  }
  if (typeof isHome !== "boolean") return null;
  if (
    !Array.isArray(surfaces) ||
    !surfaces.every((surface) => typeof surface === "string")
  ) {
    return null;
  }
  if (typeof state !== "string") return null;
  return { tenantId, generation, surfaces, state, isHome };
}

function decide(
  row: WellFormedRow,
  surface: VerifiedNameSurface,
): VerifiedNameDecision {
  const rule = SURFACE_ADMISSION[surface];
  if (!(rule.states as readonly string[]).includes(row.state)) {
    return { kind: "refused", reason: "not_ready" };
  }
  if (rule.home && !row.isHome) return { kind: "refused", reason: "not_home" };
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
    if (!lookupClient) return UNAVAILABLE;
    answer = await askWithin(lookupClient, host);
  } catch {
    return UNAVAILABLE;
  }
  if (!answer || answer.error || !Array.isArray(answer.data)) {
    return UNAVAILABLE;
  }
  if (answer.data.length === 0) {
    return { kind: "empty" };
  }
  if (answer.data.length > 1) return UNAVAILABLE;
  const row = wellFormed(answer.data[0]);
  if (!row) return UNAVAILABLE;
  return { kind: "row", row };
}

export async function lookUpVerifiedNameSurfaces<
  const S extends VerifiedNameSurface,
>(
  host: string,
  surfaces: readonly S[],
  client?: VerifiedNameClient,
): Promise<VerifiedNameSurfacesLookup<S>> {
  const resolved = await resolveVerifiedHostRow(host, client);
  if (resolved.kind === "unavailable") return UNAVAILABLE;
  if (resolved.kind === "empty") {
    const decisions = Object.fromEntries(
      surfaces.map((surface) => [
        surface,
        { kind: "refused", reason: "unknown" } as const,
      ]),
    ) as Record<S, VerifiedNameDecision>;
    return { kind: "resolved", decisions };
  }
  const decisions = Object.fromEntries(
    surfaces.map((surface) => [surface, decide(resolved.row, surface)]),
  ) as Record<S, VerifiedNameDecision>;
  return { kind: "resolved", decisions };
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

const LEGACY_PLATFORM_SUFFIXES = [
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
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 1 ? trimmed.slice(1, end) : trimmed;
  }
  const withoutPort = trimmed.replace(/:\d+$/, "");
  return withoutPort.endsWith(".") ? withoutPort.slice(0, -1) : withoutPort;
}

function normalizeEnvHost(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withoutScheme =
    trimmed.replace(/^https?:\/\//i, "").split("/")[0] ?? "";
  const host = stripHostPort(withoutScheme);
  return host || null;
}

export function isLegacyPlatformHost(
  rawHost: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const host = stripHostPort(rawHost);
  if (!host) return false;
  if (host === "::1" || host === "0.0.0.0" || /^127\./.test(host)) {
    return true;
  }
  for (const suffix of LEGACY_PLATFORM_SUFFIXES) {
    if (host === suffix || host.endsWith(`.${suffix}`)) {
      return true;
    }
  }
  for (const opsEntry of parseOperationsNames(env.OPERATIONS_NAMES).names) {
    const opsHost = stripHostPort(opsEntry);
    if (opsHost && host === opsHost) {
      return true;
    }
  }
  for (const candidate of [
    env.VERCEL_URL,
    env.VERCEL_BRANCH_URL,
    env.VERCEL_PROJECT_PRODUCTION_URL,
  ]) {
    const envHost = normalizeEnvHost(candidate);
    if (envHost && host === envHost) {
      return true;
    }
  }
  return false;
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

export function verifiedNameUnavailable(): NextResponse {
  return new NextResponse(null, {
    status: 503,
    headers: { "cache-control": "no-store" },
  });
}
