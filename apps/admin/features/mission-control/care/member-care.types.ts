import type { ActivityLogEntry, ActivityType, CarePersonnel } from "./types";

export type CareRequirement = {
  id: string;
  personnelId: string;
  activityType: ActivityType;
  intervalDays?: number;
  neverMet?: boolean;
  label?: string;
};

export type AttentionReasonKind =
  | "manual_attention"
  | "status"
  | "never_contacted"
  | "routine_checkin"
  | "requirement_gap"
  | "never_met_requirement";

export type AttentionGap = {
  personnelId: string;
  personnelName: string;
  status: CarePersonnel["status"];
  reason: AttentionReasonKind;
  reasonLabel: string;
  daysSinceLastContact?: number;
  daysOverdue: number;
  severity: "moderate" | "high" | "critical";
};

export type MemberCareDerivationInput = {
  personnel: CarePersonnel[];
  activities: ActivityLogEntry[];
  requirements?: CareRequirement[];
  lastContacts?: Record<string, Partial<Record<ActivityType, string>>>;
  now?: Date;
};
