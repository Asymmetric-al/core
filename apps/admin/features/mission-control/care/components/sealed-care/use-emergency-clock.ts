import { useEffect, useState } from "react";

import { useRefreshSealedCare } from "../../hooks/use-care";
import { timeLeft } from "./sealed-care-words";

export function useEmergencyClock(expiresAt: string | null) {
  const refresh = useRefreshSealedCare();
  const [now, setNow] = useState(Date.now);
  const over = expiresAt !== null && Date.parse(expiresAt) <= now;

  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];

    if (expiresAt !== null && !over) {
      const end = Date.parse(expiresAt);

      const tick = () => {
        setNow(Date.now());

        if (end <= Date.now()) {
          refresh().catch(globalThis.reportError);
        }
      };

      timers.push(
        setInterval(tick, 30_000),
        setTimeout(tick, Math.max(end - Date.now(), 0)),
      );
    }

    return () => {
      timers.forEach(clearTimeout);
    };
  }, [expiresAt, over, refresh]);

  return {
    over,
    label: expiresAt === null ? "" : timeLeft(expiresAt, now),
  };
}
