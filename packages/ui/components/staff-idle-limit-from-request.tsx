import { readStaffDeadlines } from "@asym/database/session-activity";
import { headers } from "next/headers";

import { StaffIdleLimit } from "./staff-idle-limit";

export async function StaffIdleLimitFromRequest({
  appName,
}: {
  appName: string;
}) {
  const deadlines = readStaffDeadlines(await headers());

  return deadlines ? (
    <StaffIdleLimit deadlines={deadlines} appName={appName} />
  ) : null;
}
