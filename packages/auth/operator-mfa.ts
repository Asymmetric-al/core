import type { Database, Json, JsonObject } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

import { isNumeric, isObjectValue, isText } from "./guards";
import { providerDidNotAnswer } from "./provider-answer";

export interface OperatorMfaError {
  code?: string;
  status?: number;
  message?: string;
}

interface FactorRecord {
  id: string;
  friendly_name?: string;
  factor_type: string;
  status: string;
  created_at: string;
}

type Answer<T> = { data: T | null; error: OperatorMfaError | null };

export interface OperatorMfaClient {
  auth: {
    getUser: () => Promise<{
      data: { user: { id: string } | null };
      error: OperatorMfaError | null;
    }>;
    refreshSession: () => Promise<{ error: OperatorMfaError | null }>;
    mfa: {
      listFactors: () => Promise<Answer<{ all: FactorRecord[] }>>;
      getAuthenticatorAssuranceLevel: () => Promise<
        Answer<{ currentLevel: string | null }>
      >;
      enroll: (params: {
        factorType: "totp";
        friendlyName: string;
        issuer: string;
      }) => Promise<
        Answer<{ id: string; totp: { qr_code: string; secret: string } }>
      >;
      challengeAndVerify: (params: {
        factorId: string;
        code: string;
      }) => Promise<{ error: OperatorMfaError | null }>;
      unenroll: (params: {
        factorId: string;
      }) => Promise<{ error: OperatorMfaError | null }>;
    };
  };
  rpc: {
    (fn: "platform_operator_session"): PromiseLike<Answer<Json>>;
    (
      fn: "platform_eve_history",
      args: { p_limit: number },
    ): PromiseLike<Answer<Json>>;
  };
}

export const OPERATOR_MFA_MESSAGES = {
  mismatch:
    "That code did not match. Check that your device's clock is right and enter the current code.",
  expired: "Enter a new code.",
  network: "Your network changed during verification. Enter a new code.",
  rateLimited:
    "Too many attempts from this network. Wait a minute, then enter a new code.",
  switchedOff:
    "Two-step sign-in is switched off for this project. Ask the release owner to switch on TOTP.",
  tooMany:
    "This account has the most authenticators allowed. Remove one first.",
  nameConflict: "Try again in a minute.",
  rejected:
    "A security check refused this code. Wait a few minutes, then enter a new code. If it happens again, ask the release owner.",
  generic: "Something went wrong. Try again.",
} as const;

type MessageKey = keyof typeof OPERATOR_MFA_MESSAGES;

const MESSAGE_FOR_CODE = new Map<string, MessageKey>([
  ["mfa_verification_failed", "mismatch"],
  ["mfa_verification_rejected", "rejected"],
  ["mfa_challenge_expired", "expired"],
  ["mfa_ip_address_mismatch", "network"],
  ["over_request_rate_limit", "rateLimited"],
  ["mfa_totp_enroll_not_enabled", "switchedOff"],
  ["mfa_totp_verify_not_enabled", "switchedOff"],
  ["too_many_enrolled_mfa_factors", "tooMany"],
  ["mfa_factor_name_conflict", "nameConflict"],
]);

const ENROLMENT_ISSUER = "Asym operations";

export interface OperatorMfaFailure {
  ok: false;
  message: string;
  reread: boolean;
  mismatch: boolean;
}

export interface VerifiedFactor {
  id: string;
  friendlyName: string;
  createdAt: string;
}

export type FactorState =
  | { kind: "enrol" }
  | { kind: "challenge"; factorIds: string[] }
  | { kind: "area"; factors: VerifiedFactor[] }
  | { kind: "refused" }
  | { kind: "failed"; message: string };

export interface Enrolment {
  ok: true;
  factorId: string;
  qrCode: string;
  secret: string;
}

export function operatorMfaFailure(
  error: OperatorMfaError | null | undefined,
): OperatorMfaFailure {
  if (error?.code === "insufficient_aal") {
    return { ok: false, message: "", reread: true, mismatch: false };
  }

  const key = error?.code ? MESSAGE_FOR_CODE.get(error.code) : undefined;

  if (key) {
    return {
      ok: false,
      message: OPERATOR_MFA_MESSAGES[key],
      reread: false,
      mismatch: key === "mismatch",
    };
  }

  if (error?.status === 429) {
    return {
      ok: false,
      message: OPERATOR_MFA_MESSAGES.rateLimited,
      reread: false,
      mismatch: false,
    };
  }

  return {
    ok: false,
    message: OPERATOR_MFA_MESSAGES.generic,
    reread: false,
    mismatch: false,
  };
}

function failedState(error: OperatorMfaError | null): FactorState {
  return {
    kind: "failed",
    message: operatorMfaFailure(error).message || OPERATOR_MFA_MESSAGES.generic,
  };
}

type Snapshot =
  | { verified: VerifiedFactor[]; level: string | null }
  | { error: OperatorMfaError | null };

async function readSnapshot(client: OperatorMfaClient): Promise<Snapshot> {
  const listed = await client.auth.mfa.listFactors();

  if (listed.error || !listed.data) {
    return { error: listed.error };
  }

  const level = await client.auth.mfa.getAuthenticatorAssuranceLevel();

  if (level.error || !level.data) {
    return { error: level.error };
  }

  const verified = listed.data.all
    .filter(
      (factor) => factor.factor_type === "totp" && factor.status === "verified",
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((factor) => ({
      id: factor.id,
      friendlyName: factor.friendly_name ?? "Authenticator",
      createdAt: factor.created_at,
    }));

  return { verified, level: level.data.currentLevel };
}

export interface OperatorSessionClient {
  auth: Pick<OperatorMfaClient["auth"], "getUser">;
  rpc: (fn: "platform_operator_session") => PromiseLike<Answer<Json>>;
}

function isJsonObject(value: Json): value is JsonObject {
  return isObjectValue(value) && !Array.isArray(value);
}

export function parseOperatorSessionResponse(
  value: Json,
): { operatorId: string } | null {
  if (!isJsonObject(value)) {
    return null;
  }

  const operatorId = value.operator_id;

  return isText(operatorId) ? { operatorId } : null;
}

export async function confirmOperatorSession(
  client: SupabaseClient<Database> | OperatorSessionClient,
): Promise<boolean> {
  const {
    data: { user },
    error: userError,
  } = await client.auth.getUser();

  if (userError) {
    if (!providerDidNotAnswer(userError)) {
      return false;
    }

    throw new Error(
      `The signed-in user could not be read (status ${userError.status ?? "none"}, code ${userError.code ?? "none"}).`,
    );
  }

  if (!user) {
    return false;
  }

  const { data, error } =
    "from" in client
      ? await client.rpc("platform_operator_session")
      : await client.rpc("platform_operator_session");

  if (error) {
    if (error.code === "42501") {
      return false;
    }

    throw new Error(
      `The platform operator check failed: ${error.message ?? error.code ?? "no detail"}`,
    );
  }

  const parsed = parseOperatorSessionResponse(data);

  return parsed?.operatorId === user.id;
}

export interface PlatformHistoryRow {
  id: string;
  createdAt: string;
  action: string;
  result: string;
  identityMode: string;
  actorId: string;
  policyId: string;
  changeSummary: string;
  decisionSummary: string;
}

export type PlatformHistory =
  | { kind: "rows"; rows: PlatformHistoryRow[] }
  | { kind: "refused" }
  | { kind: "failed" };

export const PLATFORM_HISTORY_COLUMNS = {
  id: "id",
  createdAt: "created_at",
  action: "action",
  result: "result",
  identityMode: "identity_mode",
  actorId: "actor_id",
  policyId: "policy_id",
  changeSummary: "change_summary",
  decisionSummary: "decision_summary",
} as const satisfies Record<keyof PlatformHistoryRow, string>;

function readStringField(value: JsonObject, key: string): string | null {
  if (!(key in value)) {
    return null;
  }

  const candidate = value[key];

  return isText(candidate) ? candidate : null;
}

export function parsePlatformHistoryRow(
  value: Json,
): PlatformHistoryRow | null {
  if (!isJsonObject(value)) {
    return null;
  }

  if (!("tenant_id" in value) || value.tenant_id !== null) {
    return null;
  }

  const id = readStringField(value, PLATFORM_HISTORY_COLUMNS.id);
  const createdAt = readStringField(value, PLATFORM_HISTORY_COLUMNS.createdAt);
  const action = readStringField(value, PLATFORM_HISTORY_COLUMNS.action);
  const result = readStringField(value, PLATFORM_HISTORY_COLUMNS.result);

  const identityMode = readStringField(
    value,
    PLATFORM_HISTORY_COLUMNS.identityMode,
  );

  const actorId = readStringField(value, PLATFORM_HISTORY_COLUMNS.actorId);
  const policyId = readStringField(value, PLATFORM_HISTORY_COLUMNS.policyId);

  const changeSummary = readStringField(
    value,
    PLATFORM_HISTORY_COLUMNS.changeSummary,
  );

  const decisionSummary = readStringField(
    value,
    PLATFORM_HISTORY_COLUMNS.decisionSummary,
  );

  if (
    id === null ||
    createdAt === null ||
    action === null ||
    result === null ||
    identityMode === null ||
    actorId === null ||
    policyId === null ||
    changeSummary === null ||
    decisionSummary === null
  ) {
    return null;
  }

  return {
    id,
    createdAt,
    action,
    result,
    identityMode,
    actorId,
    policyId,
    changeSummary,
    decisionSummary,
  };
}

export async function readPlatformHistory(
  client: SupabaseClient<Database> | Pick<OperatorMfaClient, "rpc">,
  limit = 50,
): Promise<PlatformHistory> {
  try {
    const { data, error } =
      "from" in client
        ? await client.rpc("platform_eve_history", { p_limit: limit })
        : await client.rpc("platform_eve_history", { p_limit: limit });

    if (error) {
      return error.code === "42501" ? { kind: "refused" } : { kind: "failed" };
    }

    if (!Array.isArray(data)) {
      return { kind: "failed" };
    }

    const rows: PlatformHistoryRow[] = [];

    for (const value of data) {
      const row = parsePlatformHistoryRow(value);

      if (!row) {
        return { kind: "failed" };
      }

      rows.push(row);
    }

    return { kind: "rows", rows };
  } catch {
    return { kind: "failed" };
  }
}

export async function readFactorState(
  client: OperatorMfaClient,
): Promise<FactorState> {
  try {
    let current = await readSnapshot(client);

    if ("error" in current) {
      return failedState(current.error);
    }

    if (current.verified.length === 0 && current.level === "aal2") {
      const refreshed = await client.auth.refreshSession();

      if (refreshed.error) {
        return failedState(refreshed.error);
      }

      current = await readSnapshot(client);

      if ("error" in current) {
        return failedState(current.error);
      }
    }

    if (current.verified.length === 0) {
      return { kind: "enrol" };
    }

    if (current.level !== "aal2") {
      return {
        kind: "challenge",
        factorIds: current.verified.map((factor) => factor.id),
      };
    }

    return (await confirmOperatorSession(client))
      ? { kind: "area", factors: current.verified }
      : { kind: "refused" };
  } catch {
    return { kind: "failed", message: OPERATOR_MFA_MESSAGES.generic };
  }
}

function utcStamp(now: Date): string {
  const iso = now.toISOString();

  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

function enrol(client: OperatorMfaClient, friendlyName: string) {
  return client.auth.mfa.enroll({
    factorType: "totp",
    friendlyName,
    issuer: ENROLMENT_ISSUER,
  });
}

export async function enrolFactor(
  client: OperatorMfaClient,
  now: Date = new Date(),
): Promise<Enrolment | OperatorMfaFailure> {
  try {
    const friendlyName = `Authenticator ${utcStamp(now)} UTC`;
    let enrolled = await enrol(client, friendlyName);

    if (enrolled.error?.code === "mfa_factor_name_conflict") {
      enrolled = await enrol(client, `${friendlyName} (2)`);
    }

    if (enrolled.error || !enrolled.data) {
      return operatorMfaFailure(enrolled.error);
    }

    return {
      ok: true,
      factorId: enrolled.data.id,
      qrCode: enrolled.data.totp.qr_code,
      secret: enrolled.data.totp.secret,
    };
  } catch {
    return operatorMfaFailure(null);
  }
}

export interface JudgedCode {
  outcome: { ok: true } | OperatorMfaFailure;
  judged: boolean;
}

export async function judgeCode(
  factorId: string,
  code: string,
  client: OperatorMfaClient,
): Promise<JudgedCode> {
  try {
    const { error } = await client.auth.mfa.challengeAndVerify({
      factorId,
      code,
    });

    if (!error) {
      return { outcome: { ok: true }, judged: true };
    }

    const status = error.status;

    const unjudged = isNumeric(status) && (status === 0 || status >= 500);

    return { outcome: operatorMfaFailure(error), judged: !unjudged };
  } catch {
    return { outcome: operatorMfaFailure(null), judged: false };
  }
}

export async function verifyCode(
  factorId: string,
  code: string,
  client: OperatorMfaClient,
): Promise<{ ok: true } | OperatorMfaFailure> {
  return (await judgeCode(factorId, code, client)).outcome;
}

const REMOVED_BUT_NOT_REFRESHED: OperatorMfaFailure = {
  ok: false,
  message: OPERATOR_MFA_MESSAGES.generic,
  reread: true,
  mismatch: false,
};

export async function removeFactor(
  factorId: string,
  client: OperatorMfaClient,
): Promise<{ ok: true } | OperatorMfaFailure> {
  let deleted = false;

  try {
    const removed = await client.auth.mfa.unenroll({ factorId });

    if (removed.error) {
      return operatorMfaFailure(removed.error);
    }

    deleted = true;
    const refreshed = await client.auth.refreshSession();

    if (refreshed.error) {
      return { ...REMOVED_BUT_NOT_REFRESHED };
    }

    return { ok: true };
  } catch {
    return deleted
      ? { ...REMOVED_BUT_NOT_REFRESHED }
      : operatorMfaFailure(null);
  }
}
