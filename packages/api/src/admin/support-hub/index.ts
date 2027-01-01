export {
  requireSupportHubAccess,
  resolveCurrentSupportAgentId,
  withSupportHubAccess,
  readJsonBody,
  toApiErrorResponse,
} from "./route-helpers";

export type { SupportHubContext } from "./route-helpers";

export {
  SupportHubForbiddenError,
  createSupportOwnershipService,
  supportHubOwnership,
  type SupportSettingsAccess,
} from "./ownership";

export { supportHubAdapter, __resetInMemorySupportHubStore } from "./adapter";

export type {
  SupportHubAdapter,
  AddPrivateNoteInput,
  AssignConversationInput,
  SaveAutomationRuleInput,
  SaveBusinessHoursInput,
  SaveCannedResponseInput,
  SaveInboxSettingsInput,
  SaveLabelInput,
  SaveMacroInput,
  SaveNotificationPreferencesInput,
  SaveSavedViewInput,
  SaveSignatureInput,
  SaveSlaPolicyInput,
  SaveTeamInput,
  SendReplyInput,
  SetConversationPriorityInput,
  SetConversationStatusInput,
  SnoozeConversationInput,
  SupportConversationFilter,
  ToggleConversationLabelInput,
  UnsnoozeConversationInput,
} from "./adapter";

export * from "./reads/conversations";

export * from "./reads/unassigned";

export * from "./reads/registry";

export { missingSupportConversation } from "./transfer";

export * from "./mutations/conversations";

export * from "./mutations/registry";

export * from "./mutations/run-macro";

export {
  routeInboundToSupportHub,
  inboundEmailEnvelopeSchema,
  type InboundEmailEnvelope,
  type InboundRouterResult,
} from "./inbound-router";
