import type {
  SupportAutomationRule,
  SupportBusinessHours,
  SupportCannedResponse,
  SupportConversation,
  SupportConversationStatus,
  SupportInbox,
  SupportInboxSettings,
  SupportLabel,
  SupportLabelTone,
  SupportMacro,
  SupportMacroAction,
  SupportMessage,
  SupportNotificationPreferences,
  SupportPriority,
  SupportSavedView,
  SupportSavedViewFilter,
  SupportSignature,
  SupportSlaPolicy,
  SupportTeam,
  SupportAssignee,
} from "@asym/database/collections/support-hub.schema";

export type SupportAgent = SupportAssignee & {
  userId?: string | null;
};

/**
 * Server-side adapter contract for the Donor Care Support Hub.
 *
 * `./supabase.ts` is the live implementation, selected in `./index.ts`;
 * `./in-memory.ts` implements the same contract as a test fixture. Reads
 * and mutations reach it through `supportHubAdapter`, scoped to the tenant
 * bound by `runWithSupportHubTenant` (`../request-context.ts`).
 *
 * Conventions:
 * - Reads return cloned rows so callers cannot mutate the store by reference.
 * - Mutation inputs mirror the admin client's `supportStore.inputs` shapes,
 *   so UI payloads reach the API layer without being rewritten; the route
 *   schemas in `../schemas.ts` validate the same shapes.
 * - Every method returns a Promise, so both implementations satisfy the
 *   same signatures.
 */
export interface SupportConversationFilter {
  inboxId?: string | null;
  /** When set, restricts the result to a single status. */
  status?: SupportConversationStatus | "all";
  assigneeAgentId?: string | null;
  /** Free-text query against subject + donor name + donor email. */
  q?: string;
  /** Slugs that must all be present on the conversation. */
  labelSlugs?: string[];
}

export const SUPPORT_CONVERSATION_WINDOW_LIMIT = 2000;

export interface SupportConversationWindow {
  conversations: SupportConversation[];
  restOfMine?: SupportConversation[];
  truncated: boolean;
  limit: number;
}

export const UNASSIGNED_CONVERSATION_PAGE_SIZE = 100;

export interface SupportConversationPosition {
  updatedAt: string;
  id: string;
}

export interface UnassignedSupportConversationFilter {
  inboxId: string | null;
  status: SupportConversationStatus | null;
  labelSlugs: string[] | null;
  term: string | null;
  after: SupportConversationPosition | null;
}

export interface UnassignedSupportConversationPage {
  conversations: SupportConversation[];
  total: number;
  byStatus: Record<Exclude<SupportConversationStatus, "resolved">, number>;
  next: SupportConversationPosition | null;
}

export interface SupportConversationCounts {
  total: number;
  open: number;
  pending: number;
  snoozed: number;
  resolved: number;
  escalated: number;
  unassigned: number;
}

export interface AssignConversationInput {
  requestId: string;
  conversationId: string;
  assigneeAgentId: string | null;
  expectedAssigneeAgentId: string | null;
  reason?: "manual" | "round_robin";
}

export interface SetConversationStatusInput {
  conversationId: string;
  status: SupportConversationStatus;
  snoozedUntil?: string | null;
}

export interface SnoozeConversationInput {
  conversationId: string;
  snoozedUntil: string;
}

export interface UnsnoozeConversationInput {
  conversationId: string;
}

export interface ToggleConversationLabelInput {
  conversationId: string;
  labelId: string;
  mode: "add" | "remove" | "toggle";
}

export interface SetConversationPriorityInput {
  conversationId: string;
  priority: SupportPriority;
}

export interface AddPrivateNoteInput {
  conversationId: string;
  authorAgentId?: string;
  bodyText: string;
  bodyHtml?: string;
}

export interface SendReplyInput {
  conversationId: string;
  authorAgentId?: string;
  /** Mode controls whether the message is queued for delivery or saved as a draft. */
  mode: "send" | "draft";
  payload: {
    json: unknown;
    html: string;
    text: string;
    attachments?: {
      filename: string;
      contentType: string;
      sizeBytes: number;
    }[];
  };
}

export interface SupportMacroRunOutcome {
  index: number;
  action: SupportMacroAction;
  status: "ok" | "skipped" | "failed";
  message: string;
}

export interface SupportMacroRunResult {
  macroId: string;
  conversationId: string;
  outcomes: SupportMacroRunOutcome[];
  ok: boolean;
}

export interface SaveLabelInput {
  id?: string;
  name: string;
  slug: string;
  tone: SupportLabelTone;
  description: string | null;
}

export interface SaveMacroInput {
  id?: string;
  name: string;
  description: string | null;
  ownerAgentId: string | null;
  actions: SupportMacroAction[];
}

export interface SaveCannedResponseInput {
  id?: string;
  shortCode: string;
  title: string;
  ownerAgentId: string | null;
  bodyText: string;
  bodyHtml?: string | null;
}

export interface SaveSavedViewInput {
  id?: string;
  name: string;
  slug: string;
  ownerAgentId: string | null;
  scope: "personal" | "workspace";
  filter: SupportSavedViewFilter;
}

export interface SaveTeamInput {
  id?: string;
  name: string;
  slug: string;
  description: string | null;
  initials: string;
}

export interface SaveBusinessHoursInput {
  id?: string;
  name: string;
  timezone: string;
  weeklySchedule: SupportBusinessHours["weeklySchedule"];
  holidays: SupportBusinessHours["holidays"];
  isDefault: boolean;
}

export interface SaveSlaPolicyInput {
  id?: string;
  name: string;
  description: string | null;
  firstResponseMinutes: number;
  nextResponseMinutes: number;
  resolutionMinutes: number;
  businessHoursId: string | null;
  isDefault: boolean;
}

export interface SaveSignatureInput {
  id?: string;
  ownerAgentId: string | null;
  name: string;
  bodyText: string;
  bodyHtml?: string | null;
  isDefault: boolean;
}

export interface SaveAutomationRuleInput {
  id?: string;
  name: string;
  description: string | null;
  enabled: boolean;
  trigger: SupportAutomationRule["trigger"];
  conditions: SupportAutomationRule["conditions"];
  actions: SupportAutomationRule["actions"];
}

export interface SaveInboxSettingsInput {
  id: string;
  inboxId: string;
  defaultSignatureId: string | null;
  defaultSlaPolicyId: string | null;
  defaultBusinessHoursId: string | null;
  roundRobinEnabled: boolean;
  autoResolveAfterDays: number | null;
  showContactSidecar: boolean;
}

export interface SaveNotificationPreferencesInput {
  agentId: string;
  emailMentions: boolean;
  emailAssignments: boolean;
  emailDailyDigest: boolean;
  inAppMentions: boolean;
  inAppAssignments: boolean;
  inAppSlaWarnings: boolean;
}

export interface SupportHubAdapter {
  conversations: {
    list: (filter: SupportConversationFilter) => Promise<SupportConversation[]>;
    listWindow: (
      filter: SupportConversationFilter,
      readOwnAgentId?: () => Promise<string | null>,
    ) => Promise<SupportConversationWindow>;
    count: () => Promise<SupportConversationCounts>;
    listUnassigned: (
      filter: UnassignedSupportConversationFilter,
    ) => Promise<UnassignedSupportConversationPage>;
    get: (id: string) => Promise<SupportConversation | null>;
    listMessages: (conversationId: string) => Promise<SupportMessage[]>;
    assign: (input: AssignConversationInput) => Promise<SupportConversation>;
    setStatus: (
      input: SetConversationStatusInput,
    ) => Promise<SupportConversation>;
    setPriority: (
      input: SetConversationPriorityInput,
    ) => Promise<SupportConversation>;
    snooze: (input: SnoozeConversationInput) => Promise<SupportConversation>;
    unsnooze: (
      input: UnsnoozeConversationInput,
    ) => Promise<SupportConversation>;
    toggleLabel: (
      input: ToggleConversationLabelInput,
    ) => Promise<SupportConversation>;
  };
  messages: {
    sendReply: (input: SendReplyInput) => Promise<SupportMessage>;
    addPrivateNote: (input: AddPrivateNoteInput) => Promise<SupportMessage>;
  };
  labels: {
    list: () => Promise<SupportLabel[]>;
    save: (input: SaveLabelInput) => Promise<SupportLabel>;
    delete: (id: string) => Promise<void>;
  };
  macros: {
    list: () => Promise<SupportMacro[]>;
    save: (input: SaveMacroInput) => Promise<SupportMacro>;
    delete: (id: string) => Promise<void>;
    run?: (input: {
      conversationId: string;
      macroId: string;
    }) => Promise<SupportMacroRunResult>;
  };
  cannedResponses: {
    list: () => Promise<SupportCannedResponse[]>;
    save: (input: SaveCannedResponseInput) => Promise<SupportCannedResponse>;
    delete: (id: string) => Promise<void>;
  };
  savedViews: {
    list: () => Promise<SupportSavedView[]>;
    save: (input: SaveSavedViewInput) => Promise<SupportSavedView>;
    delete: (id: string) => Promise<void>;
    /**
     * Updates a personal view only while it still belongs to `ownerAgentId`;
     * null when it no longer does. The ownership condition is part of the
     * write, so a transfer after an ownership check can't be overwritten.
     */
    updateIfOwned: (
      input: SaveSavedViewInput & { id: string },
      ownerAgentId: string,
    ) => Promise<SupportSavedView | null>;
    /** Deletes a personal view only while it belongs to `ownerAgentId`. */
    deleteIfOwned: (id: string, ownerAgentId: string) => Promise<boolean>;
  };
  inboxes: {
    list: () => Promise<SupportInbox[]>;
  };
  inboxSettings: {
    list: () => Promise<SupportInboxSettings[]>;
    get: (inboxId?: string | null) => Promise<SupportInboxSettings | null>;
    save: (input: SaveInboxSettingsInput) => Promise<SupportInboxSettings>;
  };
  agents: {
    list: () => Promise<SupportAgent[]>;
  };
  teams: {
    list: () => Promise<SupportTeam[]>;
    save: (input: SaveTeamInput) => Promise<SupportTeam>;
    delete: (id: string) => Promise<void>;
  };
  businessHours: {
    list: () => Promise<SupportBusinessHours[]>;
    save: (input: SaveBusinessHoursInput) => Promise<SupportBusinessHours>;
    delete: (id: string) => Promise<void>;
  };
  slaPolicies: {
    list: () => Promise<SupportSlaPolicy[]>;
    save: (input: SaveSlaPolicyInput) => Promise<SupportSlaPolicy>;
    setDefault: (id: string) => Promise<void>;
    delete: (id: string) => Promise<void>;
  };
  signatures: {
    list: () => Promise<SupportSignature[]>;
    save: (input: SaveSignatureInput) => Promise<SupportSignature>;
    setDefault: (id: string) => Promise<void>;
    delete: (id: string) => Promise<void>;
  };
  automationRules: {
    list: () => Promise<SupportAutomationRule[]>;
    save: (input: SaveAutomationRuleInput) => Promise<SupportAutomationRule>;
    delete: (id: string) => Promise<void>;
  };
  notificationPreferences: {
    list: () => Promise<SupportNotificationPreferences[]>;
    get: (agentId: string) => Promise<SupportNotificationPreferences | null>;
    save: (
      input: SaveNotificationPreferencesInput,
    ) => Promise<SupportNotificationPreferences>;
  };
}
