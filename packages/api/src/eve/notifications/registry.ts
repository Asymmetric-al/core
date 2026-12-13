import { z } from "zod";

import { EVE_NOTIFICATION_CHANNELS } from "./types";
import type { EveNotificationChannelConfig } from "./types";

export function createEveNotificationChannelDefaults(input: {
  policyVersion: number;
  tenantId: string;
}): EveNotificationChannelConfig[] {
  const tenantId = z.guid().parse(input.tenantId);
  const policyVersion = z.number().int().positive().parse(input.policyVersion);

  return EVE_NOTIFICATION_CHANNELS.map((channel) => ({
    tenantId,
    channel,
    enabled: false,
    paused: true,
    minimumSeverity: channel === "discord" ? "high" : "medium",
    richDetailEnabled: false,
    destinationKey:
      channel === "discord" ? "discord:ops-primary" : "platform-owners",
    dedupeWindowSeconds: channel === "discord" ? 3_600 : 21_600,
    maxAttempts: 3,
    retryBaseSeconds: 60,
    policyVersion,
  }));
}

export function fillEveNotificationChannelDefaults(input: {
  channels: EveNotificationChannelConfig[];
  policyVersion: number;
  tenantId: string;
}): EveNotificationChannelConfig[] {
  const stored = new Map(
    input.channels.map((config) => [config.channel, config]),
  );

  return createEveNotificationChannelDefaults(input)
    .map((fallback) => stored.get(fallback.channel) ?? fallback)
    .sort((left, right) => left.channel.localeCompare(right.channel));
}
