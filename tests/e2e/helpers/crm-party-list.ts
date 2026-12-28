import type { CrmGridRow, PartyListResponse } from "@asym/database/types";

export const emptyFacets = {
  tags: [],
  kinds: [],
  lifecycleStatuses: [],
  orgTypes: [],
};

export function partyList(records: readonly CrmGridRow[]): PartyListResponse {
  return {
    limit: 50,
    nextCursor: null,
    hasMore: false,
    rows: records.map((record) => ({
      id: `party-${record.id}`,
      donorId: record.id,
      kind: "person",
      orgType: null,
      displayName: record.displayName ?? "Name withheld",
      email: record.email,
      phone: record.phone,
      location: record.location,
      lifecycleStatus: "active",
      tags: record.tags,
      hasLogin: record.portalAccessLabel === "linked",
      isWorker: false,
      workerAssignmentId: null,
      householdPartyId: null,
      householdName: null,
      memberCount: null,
      contactCount: null,
      lastTouchAt: record.lastTouchAt ?? record.updatedAt,
      createdAt: record.createdAt,
      nextTaskSummary: null,
    })),
  };
}
