import type { PartyListRow } from "@asym/database/types";

export const partyRow: PartyListRow = {
  id: "party-1",
  donorId: "donor-1",
  displayName: "Ada",
  kind: "person",
  orgType: null,
  lifecycleStatus: "active",
  tags: ["volunteer"],
  email: null,
  phone: null,
  location: null,
  hasLogin: false,
  isWorker: false,
  workerId: null,
  householdPartyId: null,
  householdName: null,
  memberCount: null,
  contactCount: null,
  lastTouchAt: "2026-01-01T12:00:00Z",
  createdAt: "2026-01-01T12:00:00Z",
  nextTaskSummary: null,
};

export const partyQuery = {
  scope: "all",
  search: "",
  sort: { field: "name", dir: "asc" },
  after: null,
  filters: { and: [] },
} satisfies import("../../../../packages/database/hooks/admin-crm-parties").PartyListQuery;
