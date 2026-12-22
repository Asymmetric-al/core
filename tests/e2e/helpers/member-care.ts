import type { MemberCareDetailResponse } from "../../../packages/database/hooks/member-care";

export const emptyCareHistory = {
  activities: [],
  privateNotes: [],
  goals: [],
  requirements: [],
  openGoalCount: 0,
  next: {
    activities: null,
    thread: null,
    privateNotes: null,
    goals: null,
    requirements: null,
  },
} satisfies Omit<MemberCareDetailResponse, "personnel">;
