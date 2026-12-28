"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { readErrorText } from "../http/parse-json-response";
import { readRefusalKind, useListLoadOptions } from "../load-failure";

const DESTINATIONS = [
  "payment_settings",
  "monthly_gifts",
  "stopping_monthly_gifts",
  "parked_payments",
] as const;

export type MissionControlAttentionDestination = (typeof DESTINATIONS)[number];

const ANSWERS = ["in_place", "not_in_place", "dismissed"] as const;

export type MissionControlFollowUpAnswer = (typeof ANSWERS)[number];

export interface MissionControlNeedsAttentionItem {
  id: string;
  taskId: string | null;
  issueType: string;
  issueLabel: string;
  urgency: "normal" | "high" | "critical";
  status: string;
  summary: string;
  contributionId: string | null;
  donorId: string | null;
  destination?: MissionControlAttentionDestination | null;
  answers?: MissionControlFollowUpAnswer[];
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface MissionControlNeedsAttentionGroup {
  key: string;
  title: string;
  urgency: "normal" | "high" | "critical";
  count: number;
  items: MissionControlNeedsAttentionItem[];
}

const urgencySchema = z.enum(["normal", "high", "critical"]);

const attentionItemsSchema = z.array(
  z.looseObject({
    id: z.string(),
    taskId: z.string().nullable(),
    issueType: z.string(),
    issueLabel: z.string(),
    urgency: urgencySchema,
    status: z.string(),
    summary: z.string(),
    contributionId: z.string().nullable(),
    donorId: z.string().nullable(),
    destination: z.enum(DESTINATIONS).nullish().catch(null),
    answers: z.array(z.enum(ANSWERS)).optional(),
    firstSeenAt: z.string(),
    lastSeenAt: z.string(),
  }),
);

export const attentionSchema: z.ZodType<{
  groups: MissionControlNeedsAttentionGroup[];
  items: MissionControlNeedsAttentionItem[];
  hasMore?: boolean | undefined;
}> = z.looseObject({
  groups: z.array(
    z.looseObject({
      key: z.string(),
      title: z.string(),
      urgency: urgencySchema,
      count: z.number(),
      items: attentionItemsSchema,
    }),
  ),
  items: attentionItemsSchema,
  hasMore: z.boolean().optional(),
});

export const MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY = [
  "admin",
  "mission-control",
  "needs-attention",
] as const;

async function loadNeedsAttention() {
  const response = await ownApiFetch(
    "/api/admin/mission-control/needs-attention",
    {
      credentials: "same-origin",
      headers: {
        accept: "application/json",
      },
    },
  );

  if (!response.ok) {
    const failure = Object.assign(
      new Error("Could not load Needs Attention."),
      { status: response.status },
    );

    if (readRefusalKind(failure) === null) {
      failure.message = await readErrorText(response, failure.message);
    }

    throw failure;
  }

  return attentionSchema.parse(await response.json().catch(() => null));
}

export function useMissionControlNeedsAttention() {
  return useQuery({
    gcTime: 5 * 60_000,
    queryFn: loadNeedsAttention,
    queryKey: MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
    refetchOnWindowFocus: false,
    ...useListLoadOptions(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, 0),
    staleTime: 30_000,
  });
}
