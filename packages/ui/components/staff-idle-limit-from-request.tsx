import { readStaffDeadlines } from "@asym/database/session-activity";
import { headers } from "next/headers";

import { StaffIdleLimit } from "./staff-idle-limit";

export async function StaffIdleLimitFromRequest({
  appName,
  holdTypedWork = false,
}: {
  appName: string | null;
  holdTypedWork?: boolean;
}) {
  const deadlines = readStaffDeadlines(await headers());

  return deadlines || holdTypedWork ? (
    <StaffIdleLimit
      key={deadlines ? "limited" : "unlimited"}
      deadlines={deadlines}
      appName={appName}
      holdTypedWork={holdTypedWork}
    />
  ) : null;
}
