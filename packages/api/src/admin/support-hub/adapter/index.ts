/**
 * Single swap point for the Support Hub server-side data layer.
 *
 * `supabaseSupportHubAdapter` is the live implementation. The in-memory
 * adapter and its reset helper remain exported only as test fixtures for
 * the Support Hub unit tests.
 */

export { supabaseSupportHubAdapter as supportHubAdapter } from "./supabase";

export type { SupportHubAdapter } from "./types";

export type {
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
  SupportConversationCounts,
  SupportConversationFilter,
  ToggleAutomationRuleInput,
  ToggleConversationLabelInput,
  UnsnoozeConversationInput,
} from "./types";

export { __resetInMemorySupportHubStore } from "./in-memory";

export { inMemorySupportHubAdapter } from "./in-memory";

export { supabaseSupportHubAdapter } from "./supabase";
