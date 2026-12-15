"use client";

import { createCollection } from "@tanstack/db";
import { queryCollectionOptions } from "@tanstack/query-db-collection";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { readErrorBody } from "../http/parse-json-response";
import { getQueryClient } from "../providers/query-client";
import {
  supportHubCollectionQueryKey,
  supportHubQueryKeys,
} from "../query-keys";
import {
  supportAssigneeSchema,
  supportAutomationRuleSchema,
  supportBusinessHoursSchema,
  supportCannedResponseSchema,
  supportConversationSchema,
  supportInboxSchema,
  supportInboxSettingsSchema,
  supportLabelSchema,
  supportMacroSchema,
  supportNotificationPreferencesSchema,
  supportSavedViewSchema,
  supportSignatureSchema,
  supportSlaPolicySchema,
  supportTeamSchema,
} from "./support-hub.schema";

export * from "./support-hub.schema";

const SUPPORT_HUB_REQUEST_TIMEOUT_MS = 15_000;

const SUPPORT_HUB_FETCH_INIT = {
  cache: "no-store",
  credentials: "same-origin",
  headers: { Accept: "application/json" },
} as const;

const rowIdSchema = z.object({ id: z.string() });

async function fetchSupportHubRows<T>(
  path: string,
  key: string,
  schema: z.ZodType<T>,
): Promise<T[]> {
  const response = await ownApiFetch(path, {
    ...SUPPORT_HUB_FETCH_INIT,
    signal: AbortSignal.timeout(SUPPORT_HUB_REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const { error } = await readErrorBody(response);

    throw new Error(
      error === undefined || error === ""
        ? `Request failed with status ${response.status}`
        : error,
    );
  }

  const payload: unknown = await response.json().catch(() => null);

  if (
    payload === null ||
    payload === false ||
    payload === 0 ||
    payload === ""
  ) {
    throw new Error("Request returned an empty response.");
  }

  const envelope = z.object({ [key]: z.array(z.unknown()) }).safeParse(payload);
  const rows = envelope.success ? envelope.data[key] : undefined;

  if (rows === undefined) {
    throw new Error(`Support Hub response was missing ${key}`);
  }

  const kept: T[] = [];

  const invalidRows: {
    rowId: string | null;
    issues: z.ZodError["issues"];
  }[] = [];

  for (const row of rows) {
    const parsed = schema.safeParse(row);

    if (parsed.success) {
      kept.push(parsed.data);
      continue;
    }

    const identified = rowIdSchema.safeParse(row);

    invalidRows.push({
      rowId: identified.success ? identified.data.id : null,
      issues: parsed.error.issues,
    });
  }

  if (invalidRows.length > 0) {
    console.warn("Support Hub dropped invalid collection rows", {
      path,
      key,
      droppedCount: invalidRows.length,
      invalidRows,
    });
  }

  return kept;
}

export async function fetchSupportConversations() {
  return await fetchSupportHubRows(
    "/api/admin/support/conversations",
    "conversations",
    supportConversationSchema,
  );
}

export async function fetchSupportLabels() {
  return await fetchSupportHubRows(
    "/api/admin/support/labels",
    "labels",
    supportLabelSchema,
  );
}

export async function fetchSupportMacros() {
  return await fetchSupportHubRows(
    "/api/admin/support/macros",
    "macros",
    supportMacroSchema,
  );
}

export async function fetchSupportCannedResponses() {
  return await fetchSupportHubRows(
    "/api/admin/support/canned-responses",
    "cannedResponses",
    supportCannedResponseSchema,
  );
}

export async function fetchSupportSavedViews() {
  return await fetchSupportHubRows(
    "/api/admin/support/saved-views",
    "savedViews",
    supportSavedViewSchema,
  );
}

export async function fetchSupportInboxes() {
  return await fetchSupportHubRows(
    "/api/admin/support/inboxes",
    "inboxes",
    supportInboxSchema,
  );
}

export async function fetchSupportInboxSettings() {
  return await fetchSupportHubRows(
    "/api/admin/support/inbox-settings?list=true",
    "settings",
    supportInboxSettingsSchema,
  );
}

export async function fetchSupportTeams() {
  return await fetchSupportHubRows(
    "/api/admin/support/teams",
    "teams",
    supportTeamSchema,
  );
}

export async function fetchSupportAgents() {
  return await fetchSupportHubRows(
    "/api/admin/support/agents",
    "agents",
    supportAssigneeSchema,
  );
}

export async function fetchSupportBusinessHours() {
  return await fetchSupportHubRows(
    "/api/admin/support/business-hours",
    "businessHours",
    supportBusinessHoursSchema,
  );
}

export async function fetchSupportSlaPolicies() {
  return await fetchSupportHubRows(
    "/api/admin/support/sla-policies",
    "slaPolicies",
    supportSlaPolicySchema,
  );
}

export async function fetchSupportSignatures() {
  return await fetchSupportHubRows(
    "/api/admin/support/signatures",
    "signatures",
    supportSignatureSchema,
  );
}

export async function fetchSupportAutomationRules() {
  return await fetchSupportHubRows(
    "/api/admin/support/automation-rules",
    "automationRules",
    supportAutomationRuleSchema,
  );
}

export async function fetchSupportNotificationPreferences() {
  return await fetchSupportHubRows(
    "/api/admin/support/notification-preferences",
    "preferences",
    supportNotificationPreferencesSchema,
  );
}

export const supportConversationsCollection = createCollection(
  queryCollectionOptions({
    id: "support_conversations",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.conversations),
    queryClient: getQueryClient(),
    schema: supportConversationSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportConversations,
    startSync: false,
  }),
);

export const supportLabelsCollection = createCollection(
  queryCollectionOptions({
    id: "support_labels",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.labels),
    queryClient: getQueryClient(),
    schema: supportLabelSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportLabels,
    startSync: false,
  }),
);

export const supportMacrosCollection = createCollection(
  queryCollectionOptions({
    id: "support_macros",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.macros),
    queryClient: getQueryClient(),
    schema: supportMacroSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportMacros,
    startSync: false,
  }),
);

export const supportCannedResponsesCollection = createCollection(
  queryCollectionOptions({
    id: "support_canned_responses",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.cannedResponses),
    queryClient: getQueryClient(),
    schema: supportCannedResponseSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportCannedResponses,
    startSync: false,
  }),
);

export const supportSavedViewsCollection = createCollection(
  queryCollectionOptions({
    id: "support_saved_views",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.savedViews),
    queryClient: getQueryClient(),
    schema: supportSavedViewSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportSavedViews,
    startSync: false,
  }),
);

export const supportInboxesCollection = createCollection(
  queryCollectionOptions({
    id: "support_inboxes",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.inboxes),
    queryClient: getQueryClient(),
    schema: supportInboxSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportInboxes,
    startSync: false,
  }),
);

export const supportInboxSettingsCollection = createCollection(
  queryCollectionOptions({
    id: "support_inbox_settings",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.inboxSettings),
    queryClient: getQueryClient(),
    schema: supportInboxSettingsSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportInboxSettings,
    startSync: false,
  }),
);

export const supportTeamsCollection = createCollection(
  queryCollectionOptions({
    id: "support_teams",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.teams),
    queryClient: getQueryClient(),
    schema: supportTeamSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportTeams,
    startSync: false,
  }),
);

export const supportAgentsCollection = createCollection(
  queryCollectionOptions({
    id: "support_agents",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.agents),
    queryClient: getQueryClient(),
    schema: supportAssigneeSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportAgents,
    startSync: false,
  }),
);

export const supportBusinessHoursCollection = createCollection(
  queryCollectionOptions({
    id: "support_business_hours",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.businessHours),
    queryClient: getQueryClient(),
    schema: supportBusinessHoursSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportBusinessHours,
    startSync: false,
  }),
);

export const supportSlaPoliciesCollection = createCollection(
  queryCollectionOptions({
    id: "support_sla_policies",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.slaPolicies),
    queryClient: getQueryClient(),
    schema: supportSlaPolicySchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportSlaPolicies,
    startSync: false,
  }),
);

export const supportSignaturesCollection = createCollection(
  queryCollectionOptions({
    id: "support_signatures",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.signatures),
    queryClient: getQueryClient(),
    schema: supportSignatureSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportSignatures,
    startSync: false,
  }),
);

export const supportAutomationRulesCollection = createCollection(
  queryCollectionOptions({
    id: "support_automation_rules",
    queryKey: supportHubCollectionQueryKey(supportHubQueryKeys.automationRules),
    queryClient: getQueryClient(),
    schema: supportAutomationRuleSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportAutomationRules,
    startSync: false,
  }),
);

export const supportNotificationPreferencesCollection = createCollection(
  queryCollectionOptions({
    id: "support_notification_preferences",
    queryKey: supportHubCollectionQueryKey(
      supportHubQueryKeys.notificationPreferences,
    ),
    queryClient: getQueryClient(),
    schema: supportNotificationPreferencesSchema,
    getKey: (item) => item.id,
    queryFn: fetchSupportNotificationPreferences,
    startSync: false,
  }),
);
