import { z } from "zod";

import {
  INVITATION_MAIL_REASONS,
  INVITATION_REFUSAL_CODES,
} from "../../auth/invitation-delivery";
import { STAFF_REFUSAL_CODES } from "../../identity/staff-refusal-codes";
import { SECURITY_LEVELS } from "../../projection/security-level";

export {
  SECURITY_LEVELS,
  isIdentityProtected,
} from "../../projection/security-level";

export type { SecurityLevel } from "../../projection/security-level";

export const LEVEL_SOURCES = [
  "manual",
  "country_default",
  "unreviewed_default",
] as const;

export const NOT_PERMITTED_TEXT =
  "Only staff with the Restrict publication permission can change these settings.";

export const FAILURE_TEXT = "Something went wrong. Nothing was changed.";

export const OUTCOME_UNKNOWN_TEXT =
  "The change may have been saved. Reload this worker before trying again.";

export const WORKER_ERROR_CODES = [
  "NOT_PERMITTED",
  "NOT_FOUND",
  "NO_IDENTITY",
  "REASON_REQUIRED",
  "NOTHING_TO_CHANGE",
  "LEVEL_CHANGED",
  "INVALID_CHANGE",
  "ALIAS_REQUIRED",
  "ALIAS_IS_LEGAL_NAME",
  "ALIAS_ALREADY_KNOWN",
  "PSEUDONYM_NOT_CONFIRMABLE",
  "RETRY",
  "INVALID_INPUT",
  "DISPLAY_NAME_REQUIRED",
  "LEGAL_NAME_REQUIRED",
  "LEGAL_ENTITY_REQUIRED",
  "LEGAL_ENTITY_NOT_FOUND",
  "NO_LEGAL_ENTITY",
  "HAS_LOGIN",
  "EMAIL_REQUIRED",
  "PHOTO_REQUIRED",
  "PHOTO_TYPE",
  "PHOTO_TOO_LARGE",
  "PHOTO_NOT_STORED",
] as const;

export type WorkerErrorCode = (typeof WORKER_ERROR_CODES)[number];

export const workerRefusalSchema = z.union([
  z.object({
    error: z.string().min(1),
    code: z.enum([
      ...WORKER_ERROR_CODES,
      ...INVITATION_REFUSAL_CODES,
      ...STAFF_REFUSAL_CODES,
    ]),
    requestId: z.string().optional(),
  }),
  z.object({
    error: z.literal(FAILURE_TEXT),
    requestId: z.string().optional(),
  }),
]);

export type WorkerRefusal = z.infer<typeof workerRefusalSchema>;

export type WorkerOutcomeUnknown = {
  error: typeof OUTCOME_UNKNOWN_TEXT;
  code: "OUTCOME_UNKNOWN";
};

export const workerSchema = z.strictObject({
  assignmentId: z.guid(),
  partyId: z.guid(),
  displayName: z.string(),
  publicAlias: z.string().nullable(),
  securityLevel: z.enum(SECURITY_LEVELS),
  securityLevelSource: z.enum(LEVEL_SOURCES),
  doNotPublish: z.boolean(),
  hasLegalIdentity: z.boolean().nullable(),
  hasLogin: z.boolean(),
  createdAt: z.string(),
});

export type Worker = z.infer<typeof workerSchema>;

export const workerRowSchema = z.strictObject({
  assignment_id: z.guid(),
  party_id: z.guid(),
  display_name: z.string(),
  public_alias: z.string().nullable(),
  security_level: z.enum(SECURITY_LEVELS),
  security_level_source: z.enum(LEVEL_SOURCES),
  do_not_publish: z.boolean(),
  has_legal_identity: z.boolean().nullable(),
  has_login: z.boolean(),
  created_at: z.string(),
});

export const workerRowsSchema = z.array(workerRowSchema);

export const workerListEnvelopeSchema = z.strictObject({
  workers: z.array(workerSchema),
});

export const ALIAS_SOURCES = [
  "display_name",
  "legal_name",
  "profile",
  "profile_revision",
  "fund",
] as const;

export type AliasSource = (typeof ALIAS_SOURCES)[number];

const aliasSourcesSchema = z.array(z.enum(ALIAS_SOURCES)).min(1);

export const aliasWarningRowsSchema = z.array(
  z.strictObject({ assignment_id: z.guid(), sources: aliasSourcesSchema }),
);

export const aliasWarningsEnvelopeSchema = z.strictObject({
  warnings: z.array(
    z.strictObject({ assignmentId: z.guid(), sources: aliasSourcesSchema }),
  ),
});

const fundVisibilitySchema = z.enum(["listed", "direct_link_only", "hidden"]);

export const fundNameRowsSchema = z.array(
  z.strictObject({
    fund_id: z.guid(),
    fund_name: z.string(),
    fund_code: z.string(),
    public_visibility: fundVisibilitySchema,
    is_active: z.boolean(),
    in_name: z.boolean(),
    in_public_note: z.boolean(),
    assignment_ids: z.array(z.guid()).min(1),
  }),
);

const fundNameSchema = z.strictObject({
  id: z.guid(),
  name: z.string(),
  code: z.string(),
  visibility: fundVisibilitySchema,
  isActive: z.boolean(),
  inName: z.boolean(),
  inPublicNote: z.boolean(),
  assignmentIds: z.array(z.guid()).min(1),
});

export type FundName = z.infer<typeof fundNameSchema>;

export const fundNamesEnvelopeSchema = z.strictObject({
  funds: z.array(fundNameSchema),
});

export const RESTRICTION_BASES = ["worker", "name", "unreadable"] as const;

export type RestrictionBasis = (typeof RESTRICTION_BASES)[number];

const restrictionPageSchema = z.strictObject({
  docKind: z.enum(["page", "navigation"]),
  docId: z.guid(),
  locale: z.string(),
  title: z.string().nullable(),
  path: z.string().nullable(),
  basis: z.enum(RESTRICTION_BASES),
});

export type RestrictionPage = z.infer<typeof restrictionPageSchema>;

export const restrictPreviewEnvelopeSchema = z.strictObject({
  count: z.int().min(0),
  pages: z.array(restrictionPageSchema),
});

const withdrawnPageSchema = restrictionPageSchema.extend({
  withdrawnAt: z.string(),
});

export type WithdrawnPage = z.infer<typeof withdrawnPageSchema>;

export const withdrawnPagesEnvelopeSchema = z.strictObject({
  count: z.int().min(0),
  pages: z.array(withdrawnPageSchema),
});

export type AliasWarning = z.infer<
  typeof aliasWarningsEnvelopeSchema
>["warnings"][number];

export const workerEnvelopeSchema = z.strictObject({ worker: workerSchema });

export const revealEnvelopeSchema = z.strictObject({
  legalName: z.string(),
  realCountry: z.string().nullable(),
  preciseLocation: z.string().nullable(),
});

export type RevealedIdentity = z.infer<typeof revealEnvelopeSchema>;

export const realPhotoEnvelopeSchema = z.strictObject({
  hasRealPhoto: z.boolean(),
  changed: z.boolean(),
});

export type RealPhotoChange = z.infer<typeof realPhotoEnvelopeSchema>;

const workerInvitationSchema = z.strictObject({
  invitationId: z.guid(),
  email: z.string(),
  expiresAt: z.string(),
});

export const inviteEnvelopeSchema = z.strictObject({
  invitation: workerInvitationSchema,
  delivery: z.enum(["mailed", "not-mailed"]),
  reason: z.enum(INVITATION_MAIL_REASONS).optional(),
});

export type WorkerInvitation = z.infer<typeof inviteEnvelopeSchema>;

export const legalEntitySchema = z.strictObject({
  id: z.guid(),
  name: z.string(),
});

export const legalEntitiesEnvelopeSchema = z.strictObject({
  legalEntities: z.array(legalEntitySchema),
});

export type WorkerLegalEntity = z.infer<typeof legalEntitySchema>;

export const UPDATE_READER_STATES = ["reads", "removed"] as const;

const updateReaderSchema = z.strictObject({
  donorId: z.guid(),
  name: z.string(),
  state: z.enum(UPDATE_READER_STATES),
  hasSignIn: z.boolean(),
});

export type UpdateReader = z.infer<typeof updateReaderSchema>;

export const updateReadersSchema = z.strictObject({
  readers: z.array(updateReaderSchema),
  next: z.string().nullable(),
});

export type UpdateReaders = z.infer<typeof updateReadersSchema>;

export const updateReaderChangeSchema = z.strictObject({
  donorId: z.guid(),
  removed: z.boolean(),
});

export type UpdateReaderChange = z.infer<typeof updateReaderChangeSchema>;
