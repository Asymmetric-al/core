import type { CrmDonorDetailResponse, CrmGridRow } from "@asym/database/types";
export type { CrmGridRow };

export type ActivityType =
  "note" | "call" | "email" | "meeting" | "stage_change" | "gift";

export interface Activity {
  id: string;
  type: ActivityType;
  date: string;
  title: string;
  description?: string;
  amount?: number;
}

/** Drawer model: grid row plus timeline (loaded incrementally later). */
export type CrmRecord = CrmGridRow & {
  activities: Activity[];
  /**
   * The owner's worker key (`donors.ministry_assignment_id`) on records
   * loaded from detail. Grid rows leave this field unset.
   */
  assignedMissionaryId?: string | null;
};

export function toCrmRecord(row: CrmGridRow): CrmRecord {
  return { ...row, activities: [] };
}

export function toCrmRecordFromDetail(
  detail: CrmDonorDetailResponse,
): CrmRecord {
  const donor = detail.donor;
  const createdAt = donor.createdAt ?? new Date(0).toISOString();
  const updatedAt = donor.updatedAt ?? createdAt;

  return {
    id: donor.id,
    recordType: donor.type,
    displayName: donor.name,
    title: donor.title,
    primaryOrganization: donor.organization,
    primaryContactLine: donor.email ?? donor.phone,
    location: donor.location,
    lifecycleStatus: donor.status,
    lastGiftAt: detail.support.lastGiftAt,
    lifetimeGiving: detail.support.lifetimeGivingCents,
    fundsGivenToSummary: detail.support.byFund[0]?.fundName ?? null,
    lastTouchAt: updatedAt,
    nextTaskSummary: null,
    portalAccessLabel:
      donor.profileId != null && donor.profileId.length > 0 ? "linked" : "none",
    linkedAuthUserId: donor.profileId,
    tags: donor.tags,
    // The detail read resolves the owner and name together. Gift totals
    // in `support.byMissionary` also use worker keys, but a recipient's
    // label cannot fill in a name missing from the owner read, even for
    // a gift to the same worker.
    assignedMissionaryName: donor.missionaryName ?? null,
    assignedMissionaryId: donor.ownerAssignmentId,
    avatarUrl: donor.avatarUrl,
    email: donor.email,
    phone: donor.phone,
    notesPreview: donor.notesPreview,
    createdAt,
    updatedAt,
    activities: [],
  };
}
