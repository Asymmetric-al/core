"use client";

import {
  forgetUnconfirmedChange,
  hasUnconfirmedChange,
  subscribeUnconfirmedChange,
} from "@asym/database/session-hold";
import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";

const MAY_BE_LOST = "Your last change may not have been saved";
const WHY = "Your session ended before it was confirmed.";

const noChange = () => false;

function useUnconfirmedChange(): boolean {
  return useSyncExternalStore(
    subscribeUnconfirmedChange,
    hasUnconfirmedChange,
    noChange,
  );
}

export function UnconfirmedChangeNote() {
  return useUnconfirmedChange() ? (
    <p role="alert" className="mt-2 font-medium text-foreground">
      {MAY_BE_LOST}. {WHY} After you sign in, check it, then save it again.
    </p>
  ) : null;
}

export function useUnconfirmedChangeToast(pageIsShown: boolean): void {
  const unconfirmed = useUnconfirmedChange();

  useEffect(() => {
    if (!unconfirmed || !pageIsShown) {
      return;
    }

    toast.warning(MAY_BE_LOST, {
      id: "session-unconfirmed-change",
      description: `${WHY} Check it, then save it again.`,
      duration: Infinity,
      action: { label: "Dismiss", onClick: () => undefined },
    });
    forgetUnconfirmedChange();
  }, [pageIsShown, unconfirmed]);
}
