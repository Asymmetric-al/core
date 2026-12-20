/**
 * Outbound email consent gate.
 *
 * Resend does NOT manage suppression for transactional email, so the
 * application must enforce its own consent list before every outbound send.
 * This module is the single, reusable, fail-closed check the send paths in
 * `packages/api` consult before calling Resend.
 *
 * ## Enforcement model (non-profit email compliance)
 *
 * Enforcement depends on the message type, matching CAN-SPAM's "transactional
 * or relationship" carve-out and the schema's own transactional/marketing +
 * `bypassListManagement` design:
 *
 * | Signal                                   | Blocks marketing | Blocks transactional |
 * | ---------------------------------------- | :--------------: | :------------------: |
 * | donor `do_not_contact` (all channels)    |        ✔         |          ✔           |
 * | suppression `bounce` (dead address)      |        ✔         |          ✔           |
 * | suppression `spam` (complaint)           |        ✔         |          ✔           |
 * | suppression `manual` (admin/provider)    |        ✔         |          ✔           |
 * | donor `do_not_email` (email opt-out)     |        ✔         |          ✘           |
 * | suppression `unsubscribe` (list opt-out) |        ✔         |          ✘           |
 *
 * A donation receipt or a correction notice is transactional: the donor opting
 * out of *marketing* (`do_not_email` / `unsubscribe`) does not stop it, but a
 * global `do_not_contact`, a hard bounce, or a spam complaint always does — the
 * last two also protect sender reputation and honor the ESP's terms.
 *
 * ## Fail-closed posture
 *
 * If consent cannot be determined because a lookup fails, this function THROWS
 * rather than returning `allowed`. Callers must not send when they cannot
 * verify consent; a thrown error keeps the send retryable instead of
 * permanently marking a recipient as suppressed. An unrecognized message type
 * is treated as marketing (the stricter policy).
 */

import { z } from "zod";

import { withoutAddress } from "./address";
import { asString, isText } from "../shared/json-coerce";
import { findOwnDonor } from "../shared/queries";

import type { getAdminClient } from "@asym/database/supabase/admin";
import type { EmailMessageType, SuppressionType } from "@asym/email/types";

type SupabaseAdminClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

/** Why an outbound email was blocked. */
export type EmailConsentBlockReason =
  | "do_not_contact"
  | "do_not_email"
  | "suppressed";

export type EmailConsentDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: EmailConsentBlockReason;
      /** Present when `reason === "suppressed"`; e.g. "bounce" | "spam". */
      suppressionType?: string | null;
    };

export interface EvaluateEmailConsentInput {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  /** Recipient address for the send. */
  email: string;
  /** Donor id when known; lets us read consent flags without an email lookup. */
  donorId?: string | null;
  everyDonorAtAddress?: boolean;
  hardSuppressionsOnly?: boolean;
  /**
   * Transactional messages (receipts, correction notices) bypass marketing
   * opt-outs; marketing messages honor every opt-out. Required so each call
   * site classifies its content explicitly.
   */
  messageType: EmailMessageType;
}

/**
 * Suppression types that block ALL mail (deliverability failure, spam
 * complaint, or an explicit admin/provider block). Everything not listed here
 * (i.e. `unsubscribe`) is a marketing-list opt-out that transactional mail may
 * bypass.
 */
const HARD_SUPPRESSION_TYPES: readonly SuppressionType[] = [
  "bounce",
  "spam",
  "manual",
];

interface DonorConsentFlags {
  doNotEmail: boolean;
  doNotContact: boolean;
}

const donorConsentFlagRowSchema = z.object({
  do_not_email: z.boolean().nullish().catch(undefined),
  do_not_contact: z.boolean().nullish().catch(undefined),
});

type DonorConsentFlagRow = z.infer<typeof donorConsentFlagRowSchema>;

const nonEmptyStringSchema = z.string().min(1);

const suppressionRowSchema = z.object({
  id: z.unknown().optional(),
  suppression_type: z.string(),
});

function asBooleanFlag(value: boolean | null | undefined): boolean {
  return value === true;
}

function isHardSuppressionType(type: string): boolean {
  return HARD_SUPPRESSION_TYPES.some((hard) => hard === type);
}

/**
 * Escape SQL `LIKE` metacharacters so an address is matched literally by the
 * case-insensitive `ilike` filter (email local parts may contain `_`).
 */
function escapeLikePattern(value: string): string {
  return value.replaceAll(/[\\%_]/g, (character) => `\\${character}`);
}

const SUPPRESSION_CANDIDATES = 50;

function rowsOrThrow(result: {
  data: unknown;
  error: { message: string } | null;
}): DonorConsentFlagRow[] {
  if (result.error) {
    throw new Error(
      `Failed to load donor consent flags: ${withoutAddress(result.error.message)}`,
    );
  }

  if (!Array.isArray(result.data)) {
    throw new TypeError(
      "Failed to load donor consent flags: the read answered no list.",
    );
  }

  const rows: DonorConsentFlagRow[] = [];

  for (const item of result.data) {
    const parsed = donorConsentFlagRowSchema.safeParse(item);

    if (parsed.success) {
      rows.push(parsed.data);
    }
  }

  return rows;
}

const DONOR_FLAGS = "id, do_not_email, do_not_contact";

async function addressKey(
  input: EvaluateEmailConsentInput,
  typed: string,
): Promise<string | null> {
  const { data, error } = await input.supabaseAdmin.rpc("normalize_email", {
    raw: typed,
  });

  if (error) {
    throw new Error(
      `Failed to load donor consent flags: ${withoutAddress(error.message)}`,
    );
  }

  const parsed = nonEmptyStringSchema.safeParse(data);

  return parsed.success ? parsed.data : null;
}

async function ownDonorOf(
  input: EvaluateEmailConsentInput,
  loginId: string,
): Promise<DonorConsentFlagRow[]> {
  const own = await findOwnDonor(
    input.supabaseAdmin,
    { userId: loginId, tenantId: input.tenantId },
    DONOR_FLAGS,
  );

  if (own.status === "multiple") {
    throw new Error(
      "Failed to load donor consent flags: a login names more than one donor.",
    );
  }

  return own.status === "found" ? [own.donor] : [];
}

async function loginIdsAt(
  input: EvaluateEmailConsentInput,
  key: string,
): Promise<string[]> {
  const { data, error } = await input.supabaseAdmin.rpc(
    "login_ids_at_address",
    { p_email: key },
  );

  if (error) {
    throw new Error(
      `Failed to load donor consent flags: ${withoutAddress(error.message)}`,
    );
  }

  if (!Array.isArray(data)) {
    throw new TypeError(
      "Failed to load donor consent flags: the logins at the address are unreadable.",
    );
  }

  return data.map(asString).filter((id): id is string => Boolean(id));
}

async function loadEveryDonorAtAddress(
  input: EvaluateEmailConsentInput,
  typed: string,
): Promise<DonorConsentFlags | null> {
  const key = await addressKey(input, typed);

  if (!key) {
    return null;
  }

  const loginIds = await loginIdsAt(input, key);

  const donorsOfTenant = () =>
    input.supabaseAdmin
      .from("donors")
      .select(DONOR_FLAGS)
      .eq("tenant_id", input.tenantId);

  const reads = await Promise.all([
    donorsOfTenant().eq("email_normalized", key).then(rowsOrThrow),
    ...loginIds.map((loginId) => ownDonorOf(input, loginId)),
  ]);

  const rows = reads.flat();

  if (rows.length === 0) {
    return null;
  }

  return {
    doNotEmail: rows.some((row) => asBooleanFlag(row.do_not_email)),
    doNotContact: rows.some((row) => asBooleanFlag(row.do_not_contact)),
  };
}

async function loadDonorConsentFlags(
  input: EvaluateEmailConsentInput,
  normalizedEmail: string,
): Promise<DonorConsentFlags | null> {
  if (!input.donorId && input.everyDonorAtAddress === true) {
    return await loadEveryDonorAtAddress(input, normalizedEmail);
  }

  const baseQuery = input.supabaseAdmin
    .from("donors")
    .select("do_not_email, do_not_contact");

  const filteredQuery = input.donorId
    ? baseQuery.eq("id", input.donorId).eq("tenant_id", input.tenantId)
    : baseQuery
        .eq("tenant_id", input.tenantId)
        .ilike("email", escapeLikePattern(normalizedEmail));

  const { data, error } = await filteredQuery.limit(1).maybeSingle();

  if (error) {
    throw new Error(
      `Failed to load donor consent flags: ${withoutAddress(error.message)}`,
    );
  }

  const parsed = donorConsentFlagRowSchema.safeParse(data);

  if (!parsed.success) {
    return null;
  }

  return {
    doNotEmail: asBooleanFlag(parsed.data.do_not_email),
    doNotContact: asBooleanFlag(parsed.data.do_not_contact),
  };
}

export async function suppressionKey(
  supabaseAdmin: SupabaseAdminClient,
  email: string,
): Promise<string> {
  const { data, error } = await supabaseAdmin.rpc("mail_suppression_key", {
    raw: email,
  });

  if (error) {
    throw new Error(
      `Failed to load email suppression: ${withoutAddress(error.message)}`,
    );
  }

  const parsed = nonEmptyStringSchema.safeParse(data);

  if (!parsed.success) {
    throw new Error(
      "Failed to load email suppression: the address has no key.",
    );
  }

  return parsed.data;
}

/**
 * Load every suppression recorded for this address. All rows are needed
 * (not just one) because an address can carry both a marketing `unsubscribe`
 * and a hard `bounce` — a transactional send must still be blocked by the
 * bounce. The read asks for the one key every writer stores: the normal form
 * of the bare address. Past fifty rows the read throws.
 */
async function loadSuppressions(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  email: string;
}): Promise<{ id: string | null; type: string }[]> {
  const key = await suppressionKey(input.supabaseAdmin, input.email);

  const { data, error } = await input.supabaseAdmin
    .from("email_suppressions")
    .select("id, suppression_type")
    .eq("tenant_id", input.tenantId)
    .eq("email", key)
    .limit(SUPPRESSION_CANDIDATES + 1);

  if (error) {
    throw new Error(
      `Failed to load email suppression: ${withoutAddress(error.message)}`,
    );
  }

  if (!Array.isArray(data)) {
    throw new TypeError(
      "Failed to load email suppression: the read answered no list.",
    );
  }

  if (data.length > SUPPRESSION_CANDIDATES) {
    throw new Error(
      "Failed to load email suppression: more rows carry the address than the read takes.",
    );
  }

  const parsedRows = z.array(suppressionRowSchema).safeParse(data);

  if (!parsedRows.success) {
    throw new Error(
      "Failed to load email suppression: a row has no readable type.",
    );
  }

  return parsedRows.data
    .map((row) => ({
      id: isText(row.id) ? asString(row.id) : null,
      type: row.suppression_type,
    }))
    .filter((row) => row.type.length > 0);
}

export const EMAIL_CONSENT_RULE_VERSION = "2026-12-03";

export const HARD_SUPPRESSIONS_RULE_VERSION = "2026-12-05.hard-suppressions";

export interface EmailConsentRecord {
  allowed: boolean;
  reason: EmailConsentBlockReason | null;
  suppression_type: string | null;
  flags: {
    donor_found: boolean;
    do_not_contact: boolean;
    do_not_email: boolean;
  };
  suppressions: { id: string | null; type: string }[];
  message_type: EmailMessageType;
  rule_version: string;
}

export async function evaluateEmailConsentRecord(
  input: EvaluateEmailConsentInput,
): Promise<EmailConsentRecord> {
  const normalizedEmail = input.email.trim();

  if (!normalizedEmail) {
    throw new Error(
      "Cannot evaluate email consent without a recipient address.",
    );
  }

  // Unknown/unspecified message types are treated as marketing (stricter).
  const isMarketing = input.messageType !== "transactional";

  const hardOnly = input.hardSuppressionsOnly === true;

  const [donorConsent, suppressions] = await Promise.all([
    hardOnly ? null : loadDonorConsentFlags(input, normalizedEmail),
    loadSuppressions({
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
      email: input.email,
    }),
  ]);

  const record = (
    reason: EmailConsentBlockReason | null,
    suppressionType: string | null = null,
  ): EmailConsentRecord => ({
    allowed: reason === null,
    reason,
    suppression_type: suppressionType,
    flags: {
      donor_found: donorConsent !== null,
      do_not_contact: donorConsent?.doNotContact ?? false,
      do_not_email: donorConsent?.doNotEmail ?? false,
    },
    suppressions,
    message_type: input.messageType,
    rule_version: hardOnly
      ? HARD_SUPPRESSIONS_RULE_VERSION
      : EMAIL_CONSENT_RULE_VERSION,
  });

  // 1. Global opt-out: the donor asked for no contact on any channel.
  if (donorConsent?.doNotContact) {
    return record("do_not_contact");
  }

  // 2. Hard suppression (dead address, complaint, explicit block): never send,
  //    transactional included — protects deliverability and sender reputation.
  const hardSuppression = suppressions.find((s) =>
    isHardSuppressionType(s.type),
  );

  if (hardSuppression) {
    return record("suppressed", hardSuppression.type);
  }

  // 3. Marketing-only opt-outs. Transactional mail bypasses these.
  if (isMarketing && !hardOnly) {
    if (donorConsent?.doNotEmail) {
      return record("do_not_email");
    }

    const [firstSuppression] = suppressions;

    if (firstSuppression) {
      return record("suppressed", firstSuppression.type);
    }
  }

  return record(null);
}

export function consentDecisionOf(
  record: EmailConsentRecord,
): EmailConsentDecision {
  if (record.allowed || record.reason === null) {
    return { allowed: true };
  }

  return record.reason === "suppressed"
    ? {
        allowed: false,
        reason: "suppressed",
        suppressionType: record.suppression_type,
      }
    : { allowed: false, reason: record.reason };
}

/**
 * Evaluate whether an outbound email may be sent to `email`.
 *
 * Reads only — never mutates. Throws if consent cannot be determined so the
 * caller fails closed (does not send) while keeping the send retryable.
 */
export async function evaluateEmailConsent(
  input: EvaluateEmailConsentInput,
): Promise<EmailConsentDecision> {
  return consentDecisionOf(await evaluateEmailConsentRecord(input));
}
