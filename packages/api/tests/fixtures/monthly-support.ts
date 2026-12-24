import type { MonthlySupport } from "../../src/missionary-portal/monthly-support";

export const NO_MONTHLY_SUPPORT: MonthlySupport = {
  current: { giver_count: 0, monthly: [] },
  paused: { giver_count: 0, monthly: [] },
  uncollected: { giver_count: 0, monthly: [] },
  named_donor_ids: [],
};
