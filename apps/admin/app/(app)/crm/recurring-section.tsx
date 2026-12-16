"use client";

import { RecurringCommitmentsPanel } from "../contributions/recurring-commitments-panel";

export function RecurringSection({ donorId }: { donorId: string }) {
  return <RecurringCommitmentsPanel donorId={donorId} title="Monthly gifts" />;
}
