import { z } from "zod";

import { EVE_NOTIFICATION_CHANNELS, EVE_NOTIFICATION_STATUSES } from "./types";
import {
  EVE_ENGINEERING_FINDING_SEVERITIES,
  EVE_ENGINEERING_MONITOR_TYPES,
} from "../engineering-monitors/types";

const channel = z.enum(EVE_NOTIFICATION_CHANNELS);
const severity = z.enum(EVE_ENGINEERING_FINDING_SEVERITIES);

const channelConfig = z.object({
  tenantId: z.string(),
  channel,
  enabled: z.boolean(),
  paused: z.boolean(),
  minimumSeverity: severity,
  richDetailEnabled: z.boolean(),
  destinationKey: z.string(),
  dedupeWindowSeconds: z.number(),
  maxAttempts: z.number(),
  retryBaseSeconds: z.number(),
  policyVersion: z.number(),
});

const recipient = z.object({
  tenantId: z.string(),
  profileId: z.string(),
  email: z.string(),
  displayName: z.string().optional(),
  role: z.literal("tenant_admin"),
  enabled: z.boolean(),
  optedOut: z.boolean(),
});

const envelope = z.object({
  version: z.literal("eve-notification-v1"),
  eventId: z.string(),
  eventType: z.enum(EVE_ENGINEERING_MONITOR_TYPES),
  severity,
  sourceKind: z.literal("engineering_monitor"),
  sourceId: z.string(),
  targetId: z.string(),
  occurredAt: z.string(),
  decisionSummary: z.string(),
  safeReference: z.string().optional(),
  allowedDetails: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.array(z.string())]),
  ),
  policyVersion: z.number(),
  redactionVersion: z.literal("eve-notification-redaction-v1"),
  expiresAt: z.string(),
});

const record = z.object({
  id: z.string(),
  tenantId: z.string(),
  channel,
  destinationClass: z.string(),
  recipientProfileId: z.string().optional(),
  envelope,
  dedupeKey: z.string(),
  idempotencyKey: z.string(),
  status: z.enum(EVE_NOTIFICATION_STATUSES),
  attemptCount: z.number(),
  nextAttemptAt: z.string(),
  deliveryExpiresAt: z.string(),
  providerMessageId: z.string().optional(),
  providerResponseClass: z.string().optional(),
  lastErrorCode: z.string().optional(),
  leaseToken: z.string().optional(),
});

export const eveNotificationsAnswerSchema = z.object({
  channels: z.array(channelConfig),
  recipients: z.array(recipient),
  recentNotifications: z.array(record),
  requestId: z.string(),
});

export type EveNotificationsAnswer = z.infer<
  typeof eveNotificationsAnswerSchema
>;
