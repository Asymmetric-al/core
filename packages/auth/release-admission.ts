import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

import { hasValidStampKey } from "./front-stamp";
import { isNumeric, isObjectValue, isText, isTruthValue } from "./guards";
import { VERIFIED_NAME_TIMEOUT_MS } from "./verified-name";

import { rpcArgs } from "@asym/database/types";
import type { Database, SiteFunctions } from "@asym/database/types";

type AdmissionFunction = SiteFunctions["admit_public_request_v2"];

export const PUBLIC_ADMISSION_FIELDS = [
  "tenant_id",
  "release_id",
  "listed",
  "site_id",
  "generation",
] as const satisfies readonly (keyof AdmissionFunction["Returns"][number])[];

export type PublicSiteStanding = {
  readonly siteId: string;
  readonly generation: number;
};

export type PublicAdmission =
  | {
      readonly kind: "admitted";
      readonly tenantId: string;
      readonly releaseId: string | null;
      readonly listed: boolean | null;
      readonly siteId: string | null;
      readonly generation: number | null;
    }
  | { readonly kind: "refused"; readonly site?: PublicSiteStanding }
  | { readonly kind: "unavailable" };

type Answer = { data: unknown; error: unknown };

export interface PublicAdmissionClient {
  rpc: (
    fn: "admit_public_request_v2",
    args: AdmissionFunction["Args"],
  ) => { abortSignal: (signal: AbortSignal) => PromiseLike<Answer> };
}

type AdmissionRow = {
  readonly tenant_id?: unknown;
  readonly release_id?: unknown;
  readonly listed?: unknown;
  readonly site_id?: unknown;
  readonly generation?: unknown;
};

function isAdmissionRow(value: unknown): value is AdmissionRow {
  return isObjectValue(value);
}

const UNAVAILABLE = { kind: "unavailable" } as const;
const REFUSED = { kind: "refused" } as const;

const CANONICAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const SITE_CHROME_VERSION = "v1";
const siteChromeEncoder = new TextEncoder();

function toBase64Url(bytes: ArrayBuffer): string {
  let binary = "";

  for (const byte of new Uint8Array(bytes)) {
    binary += String.fromCodePoint(byte);
  }

  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) {
    return null;
  }

  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));

  for (let index = 0; index < binary.length; index += 1) {
    const code = binary.codePointAt(index);

    if (code !== undefined) {
      bytes[index] = code;
    }
  }

  return bytes;
}

function validSiteChromeKey(value: string | undefined): string | null {
  const trimmed = value?.trim();

  return trimmed && hasValidStampKey(trimmed) ? trimmed : null;
}

function siteChromeSigningKey(): string | null {
  return (
    validSiteChromeKey(process.env.FRONT_STAMP_KEY_ADMIN) ??
    validSiteChromeKey(process.env.FRONT_STAMP_KEY) ??
    validSiteChromeKey(process.env.RESEND_ENCRYPTION_KEY) ??
    validSiteChromeKey(process.env.INNGEST_SIGNING_KEY)
  );
}

function siteChromeVerifyKeys(): string[] {
  const primary = siteChromeSigningKey();

  if (!primary) {
    return [];
  }

  const keys = [primary];

  const usesFrontStamp =
    primary === validSiteChromeKey(process.env.FRONT_STAMP_KEY_ADMIN) ||
    primary === validSiteChromeKey(process.env.FRONT_STAMP_KEY);

  const previous = usesFrontStamp
    ? validSiteChromeKey(process.env.FRONT_STAMP_KEY_PREVIOUS)
    : null;

  if (previous && !keys.includes(previous)) {
    keys.push(previous);
  }

  return keys;
}

async function siteChromeHmacKey(secret: string) {
  const derived = await crypto.subtle.digest(
    "SHA-256",
    siteChromeEncoder.encode(`asym-site-chrome-key-v1\0${secret}`),
  );

  return await crypto.subtle.importKey(
    "raw",
    derived,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function siteChromePayload(
  host: string,
  pathname: string,
): Uint8Array<ArrayBuffer> {
  return siteChromeEncoder.encode(
    `${SITE_CHROME_VERSION}\n${host.trim().toLowerCase()}\n${pathname}`,
  );
}

export async function signSiteChromeProof(
  host: string,
  pathname: string,
): Promise<string | null> {
  const secret = siteChromeSigningKey();

  if (!secret || !host.trim() || !pathname.startsWith("/")) {
    return null;
  }

  const signature = await crypto.subtle.sign(
    "HMAC",
    await siteChromeHmacKey(secret),
    siteChromePayload(host, pathname),
  );

  return `${SITE_CHROME_VERSION}.${toBase64Url(signature)}`;
}

export async function verifySiteChromeProof(
  host: string,
  pathname: string | null,
  stamp: string | null,
): Promise<boolean> {
  if (!host.trim() || !pathname || !pathname.startsWith("/") || !stamp) {
    return false;
  }

  const secrets = siteChromeVerifyKeys();

  if (secrets.length === 0) {
    return false;
  }

  const parts = stamp.split(".");

  if (parts.length !== 2 || parts[0] !== SITE_CHROME_VERSION) {
    return false;
  }

  const bytes = fromBase64Url(parts[1] ?? "");

  if (!bytes) {
    return false;
  }

  const payload = siteChromePayload(host, pathname);

  for (const secret of secrets) {
    if (
      await crypto.subtle.verify(
        "HMAC",
        await siteChromeHmacKey(secret),
        bytes,
        payload,
      )
    ) {
      return true;
    }
  }

  return false;
}

export function isPublicReleaseAdmissionOn(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.PUBLIC_RELEASES_ENABLED === "true";
}

function createPublicAdmissionClient(): SupabaseClient<Database> | null {
  const { url, key } = getSupabasePublicConfig();

  if (!url || !key) {
    return null;
  }

  return createClient<Database>(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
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

function admittedRow(row: AdmissionRow, path: string | null): PublicAdmission {
  const {
    tenant_id: tenantId,
    release_id: releaseId,
    listed,
    site_id: siteId,
    generation,
  } = row;

  const validSiteId =
    isText(siteId) && CANONICAL_ID.test(siteId) ? siteId : null;

  const validGeneration =
    isNumeric(generation) && Number.isSafeInteger(generation) && generation > 0
      ? generation
      : null;

  if (
    path !== null &&
    tenantId === null &&
    releaseId === null &&
    listed === null
  ) {
    return validSiteId !== null && validGeneration !== null
      ? {
          kind: "refused",
          site: { siteId: validSiteId, generation: validGeneration },
        }
      : UNAVAILABLE;
  }

  if (!isText(tenantId) || !CANONICAL_ID.test(tenantId)) {
    return UNAVAILABLE;
  }

  if (path === null) {
    return releaseId === null && listed === null
      ? {
          kind: "admitted",
          tenantId,
          releaseId: null,
          listed: null,
          siteId: validSiteId,
          generation: validGeneration,
        }
      : UNAVAILABLE;
  }

  if (
    !isText(releaseId) ||
    !CANONICAL_ID.test(releaseId) ||
    !isTruthValue(listed)
  ) {
    return UNAVAILABLE;
  }

  if (validSiteId === null || validGeneration === null) {
    return REFUSED;
  }

  return {
    kind: "admitted",
    tenantId,
    releaseId,
    listed,
    siteId: validSiteId,
    generation: validGeneration,
  };
}

export async function admitPublicRequest(
  host: string,
  path: string | null,
  client?: SupabaseClient<Database> | PublicAdmissionClient,
): Promise<PublicAdmission> {
  let answer: Answer | null;

  try {
    const admissionClient = client ?? createPublicAdmissionClient();

    if (!admissionClient) {
      return UNAVAILABLE;
    }

    answer = await withinPublicReadDeadline((signal) =>
      ("from" in admissionClient
        ? admissionClient
            .rpc(
              "admit_public_request_v2",
              rpcArgs("admit_public_request_v2", {
                p_host: host,
                p_path: path,
              }),
            )
            .setHeader("x-asym-live-fund-links", "1")
        : admissionClient.rpc("admit_public_request_v2", {
            p_host: host,
            p_path: path,
          })
      ).abortSignal(signal),
    );
  } catch {
    return UNAVAILABLE;
  }

  if (!answer || Boolean(answer.error) || !Array.isArray(answer.data)) {
    return UNAVAILABLE;
  }

  if (answer.data.length === 0) {
    return REFUSED;
  }

  if (answer.data.length > 1) {
    return UNAVAILABLE;
  }

  const row: unknown = answer.data[0];

  return isAdmissionRow(row) ? admittedRow(row, path) : UNAVAILABLE;
}
