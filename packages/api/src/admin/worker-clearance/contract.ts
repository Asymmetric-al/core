import {
  EMERGENCY_REASON_LETTERS,
  emergencyReasonLetters,
} from "@asym/database/sealed-care";
import { z } from "zod";

import { normalizesToNothing } from "../workers/safety-text";

export const CLEARANCE_ROLES = [
  "tenant_admin",
  "staff:finance",
  "staff:mobilizer",
  "staff:development",
  "staff:hr",
  "staff:member_care",
] as const;

export const IDENTITY_TEXT_LIMIT = 1000;
export const IDENTITY_ACCESS_DAYS_LIMIT = 365;

const moment = z.iso.datetime({ offset: true });
const requestId = z.guid("Send this again from the page.");

const days = z
  .int("Choose from 1 to 365 days.")
  .min(1, "Choose from 1 to 365 days.")
  .max(IDENTITY_ACCESS_DAYS_LIMIT, "Choose from 1 to 365 days.");

function writtenText(missing: string) {
  return z
    .string(missing)
    .refine((value) => !normalizesToNothing(value), missing)
    .refine(
      (value) => (value.match(/./gsu)?.length ?? 0) <= IDENTITY_TEXT_LIMIT,
      `Use at most ${IDENTITY_TEXT_LIMIT.toLocaleString("en-US")} characters.`,
    );
}

const reason = writtenText("Give a reason.");

export const clearanceRoleBodySchema = z.strictObject({
  role: z.enum(CLEARANCE_ROLES),
  holds: z.boolean(),
  reason,
});

export const revealBodySchema = z.strictObject({ reason });

export const accessRequestBodySchema = z.strictObject({
  requestId,
  reason,
  days: days.nullable(),
});

export const emergencyBodySchema = z.strictObject({
  requestId,
  reason: writtenText("Say why you need this name now.").refine(
    (value) => emergencyReasonLetters(value) >= EMERGENCY_REASON_LETTERS,
    "Write a full sentence, so that the people who review this understand why.",
  ),
});

export const decisionBodySchema = z.discriminatedUnion("allow", [
  z.strictObject({ allow: z.literal(true), days: days.nullable() }),
  z.strictObject({ allow: z.literal(false) }),
]);

export const reviewBodySchema = z.strictObject({
  note: writtenText("Write what you found or did."),
});

export const sensitiveReadsQuerySchema = z
  .strictObject({
    category: z.enum(["security", "care"]),
    grantId: z.guid().nullable(),
    beforeAt: moment.nullable(),
    beforeId: z.guid().nullable(),
  })
  .refine(
    ({ beforeAt, beforeId }) => (beforeAt === null) === (beforeId === null),
    "Send both parts of the page mark.",
  )
  .refine(
    ({ category, grantId }) => grantId === null || category === "security",
    "Only security reads belong to an identity grant.",
  );

export const clearanceRoleAnswerSchema = z.strictObject({
  role: z.enum(CLEARANCE_ROLES),
  holds: z.boolean(),
  changed: z.boolean(),
  people: z.int().nonnegative(),
});

export const clearanceAnswerSchema = z.strictObject({
  people: z.int().nonnegative(),
  roles: z.array(
    z.strictObject({
      role: z.enum(CLEARANCE_ROLES),
      holds: z.boolean(),
      changed_at: moment.nullable(),
      members: z.int().nonnegative(),
    }),
  ),
});

export const identityAnswerSchema = z.strictObject({
  party_id: z.guid(),
  legal_name: z.string(),
  real_country: z.string().nullable(),
  precise_location: z.string().nullable(),
});

export const identityWithPhotoAnswerSchema = z.strictObject({
  party_id: z.guid(),
  legal_name: z.string(),
  real_country: z.string().nullable(),
  precise_location: z.string().nullable(),
  real_photo_asset_id: z.guid().nullable(),
});

export const startedRequestSchema = z.strictObject({ id: z.guid() });

export const startedEmergencySchema = z.strictObject({
  id: z.guid(),
  expires_at: moment,
});

export const changedSchema = z.strictObject({ changed: z.boolean() });

const grantType = z.enum(["requested", "break_glass"]);

const queueItemSchema = z.strictObject({
  assignment_id: z.guid().nullable(),
  worker_label: z.string().nullable(),
  id: z.guid(),
  party_id: z.guid(),
  user_id: z.guid(),
  person_name: z.string().nullable(),
  own: z.boolean(),
  grant_type: grantType,
  reason: z.string(),
  requested_days: z.int().nullable(),
  requested_at: moment,
  granted_at: moment.nullable(),
  expires_at: moment.nullable(),
  ended_at: moment.nullable(),
  live: z.boolean(),
  reads: z.int().nonnegative(),
});

export const identityAccessAnswerSchema = z.strictObject({
  clearance: z.boolean(),
  own: z.array(
    z.strictObject({
      id: z.guid(),
      party_id: z.guid(),
      grant_type: grantType,
      state: z.enum(["requested", "granted", "denied", "revoked", "expired"]),
      requested_at: moment,
      expires_at: moment.nullable(),
    }),
  ),
  queue: z
    .strictObject({
      counts: z.strictObject({
        requests: z.int().nonnegative(),
        live: z.int().nonnegative(),
        reviews: z.int().nonnegative(),
      }),
      requests: z.array(queueItemSchema),
      live: z.array(queueItemSchema),
      reviews: z.array(queueItemSchema),
    })
    .nullable(),
});

export const sensitiveReadsAnswerSchema = z.strictObject({
  has_more: z.boolean(),
  reads: z.array(
    z.strictObject({
      id: z.guid(),
      read_at: moment,
      user_id: z.guid(),
      person_name: z.string().nullable(),
      party_id: z.guid(),
      action: z.enum(["view", "export", "print"]),
      access_basis: z.enum([
        "clearance",
        "requested",
        "break_glass",
        "care_access",
      ]),
      grant_id: z.guid().nullable(),
      reason: z.string().nullable(),
      origin: z.string(),
    }),
  ),
});

export type IdentityAccess = z.infer<typeof identityAccessAnswerSchema>;

export type SecurityClearance = z.infer<typeof clearanceAnswerSchema>;

export type SensitiveReads = z.infer<typeof sensitiveReadsAnswerSchema>;
