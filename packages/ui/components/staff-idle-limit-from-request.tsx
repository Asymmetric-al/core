import { readStaffDeadlines } from "@asym/database/session-activity";
import { headers } from "next/headers";

import { StaffIdleLimit } from "./staff-idle-limit";

export async function StaffIdleLimitFromRequest({
  appName,
  holdTypedWork = false,
}: {
  appName: string;
  holdTypedWork?: boolean;
}) {
  const deadlines = readStaffDeadlines(await headers());

  return deadlines ? (
    <StaffIdleLimit
      deadlines={deadlines}
      appName={appName}
      holdTypedWork={holdTypedWork}
    />
  ) : null;
}
