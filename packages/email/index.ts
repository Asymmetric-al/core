export {
  getFirstBlockingDeliverabilityWarning,
  toTestSendBlockingErrorCode,
} from "./deliverability-warnings";

export {
  validateResendApiKey,
  createResendValidationSnapshot,
  parseResendValidationSnapshot,
  isResendValidationSendReady,
  automaticMail,
  isAutomaticMail,
  prepareEmail,
  preparedEmailSchema,
  sendEmail,
  sendPreparedEmail,
  sendTestEmail,
  testEmailContent,
  verifyResendWebhookSignature,
  getReceivedEmail,
  listReceivedEmailAttachments,
  listReceivedEmails,
  createResendClient,
  type AuthoredHeaders,
  type PreparedEmail,
  type PreparedSendAnswer,
  type PrepareEmailInput,
  type ResendValidationResult,
  type SendEmailOptions,
} from "./resend";

export type { ResendValidationSnapshot, TestSendEmailResponse } from "./types";

export {
  EMAIL_BUILDER_KINDS,
  EMPTY_REACT_EMAIL_DESIGN,
  isEmailBuilderKind,
  isReactEmailDesignJSON,
  normalizeEmailBuilderKind,
  type EmailBuilderKind,
  type EmailStudioDesignDocument,
  type EmailStudioEditorHandle,
  type EmailStudioExportOptions,
  type EmailStudioExportResult,
  type EmailStudioTemplateStatus,
  type ReactEmailDesignJSON,
} from "./email-builder-types";

export {
  DEFAULT_MERGE_TAG_REGISTRY,
  getMergeTagDefinition,
  getMergeTagDefinitions,
  getMergeTagSamples,
  toLegacyUnlayerMergeTags,
  type MergeTagCategory,
  type MergeTagDefinition,
  type MergeTagRegistry,
  type MergeTagValueType,
} from "./merge-tags";

export {
  CONTRIBUTION_CORRECTION_MERGE_TAG_CATEGORY,
  CONTRIBUTION_CORRECTION_TEMPLATE_FAMILIES,
  getContributionCorrectionRequiredTags,
  type ContributionCorrectionTemplateFamily,
  type ContributionCorrectionTemplateVariant,
} from "./contribution-correction-tags";

export {
  parseMergeTags,
  renderMergeTags,
  renderTemplateForRecipient,
  validateMergeTags,
  type MergeTagValidation,
  type MergeTagValidationOptions,
  type RenderMergeTagsOptions,
  type RenderedTemplate,
} from "./merge-tag-render";

export {
  RESEND_ERROR_CODES,
  HTTP_STATUS,
  RETRY_CONFIG,
  DELIVERABILITY_HELP_URLS,
  type ResendErrorCode,
} from "./constants";
