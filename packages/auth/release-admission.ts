import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { createClient } from "@supabase/supabase-js";

import { VERIFIED_NAME_TIMEOUT_MS } from "./verified-name";

import type { SiteFunctions } from "@asym/database/types";

type AdmissionFunction = SiteFunctions["admit_public_request"];

export const PUBLIC_ADMISSION_FIELDS = [
  "tenant_id",
  "release_id",
  "listed",
] as const satisfies readonly (keyof AdmissionFunction["Returns"][number])[];

export type PublicAdmission =
  | {
      readonly kind: "admitted";
      readonly tenantId: string;
      readonly releaseId: string | null;
      readonly listed: boolean | null;
    }
  | { readonly kind: "refused" }
  | { readonly kind: "unavailable" };

type Answer = { data: unknown; error: unknown };

export interface PublicAdmissionClient {
  rpc(
    fn: "admit_public_request",
    args: AdmissionFunction["Args"],
  ): { abortSignal(signal: AbortSignal): PromiseLike<Answer> };
}

const UNAVAILABLE = { kind: "unavailable" } as const;
const REFUSED = { kind: "refused" } as const;

const CANONICAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isPublicReleaseAdmissionOn(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.PUBLIC_RELEASES_ENABLED === "true";
}

function createPublicAdmissionClient(): PublicAdmissionClient | null {
  const { url, key } = getSupabasePublicConfig();
  if (!url || !key) return null;
  const client: PublicAdmissionClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return client;
}

export async function withinPublicReadDeadline<T>(
  read: (signal: AbortSignal) => PromiseLike<T>,
): Promise<T | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, VERIFIED_NAME_TIMEOUT_MS);
  });
  try {
    return await Promise.race([read(controller.signal), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

function admittedRow(raw: unknown, path: string | null): PublicAdmission {
  if (raw === null || typeof raw !== "object") return UNAVAILABLE;
  const {
    tenant_id: tenantId,
    release_id: releaseId,
    listed,
  } = raw as Record<string, unknown>;
  if (typeof tenantId !== "string" || !CANONICAL_ID.test(tenantId)) {
    return UNAVAILABLE;
  }
  if (path === null) {
    return releaseId === null && listed === null
      ? { kind: "admitted", tenantId, releaseId: null, listed: null }
      : UNAVAILABLE;
  }
  if (
    typeof releaseId !== "string" ||
    !CANONICAL_ID.test(releaseId) ||
    typeof listed !== "boolean"
  ) {
    return UNAVAILABLE;
  }
  return { kind: "admitted", tenantId, releaseId, listed };
}

export async function admitPublicRequest(
  host: string,
  path: string | null,
  client?: PublicAdmissionClient,
): Promise<PublicAdmission> {
  let answer: Answer | null;
  try {
    const admissionClient = client ?? createPublicAdmissionClient();
    if (!admissionClient) return UNAVAILABLE;
    answer = await withinPublicReadDeadline((signal) =>
      admissionClient
        .rpc("admit_public_request", { p_host: host, p_path: path })
        .abortSignal(signal),
    );
  } catch {
    return UNAVAILABLE;
  }
  if (!answer || answer.error || !Array.isArray(answer.data)) {
    return UNAVAILABLE;
  }
  if (answer.data.length === 0) return REFUSED;
  if (answer.data.length > 1) return UNAVAILABLE;
  return admittedRow(answer.data[0], path);
}
