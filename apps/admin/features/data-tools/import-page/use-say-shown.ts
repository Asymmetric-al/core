import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useEffect, useRef } from "react";

export function useSayShown(asked: string, shown: string | undefined) {
  const announce = useStatusAnnouncer();
  const spoken = useRef<string>(null);

  useEffect(() => {
    if (shown === undefined || spoken.current === asked) {
      return;
    }

    if (spoken.current !== null) {
      announce("");
      announce(shown);
    }

    spoken.current = asked;
  }, [announce, asked, shown]);
}
