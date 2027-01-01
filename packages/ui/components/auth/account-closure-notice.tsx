"use client";

import * as React from "react";

import {
  readClosureOutcome,
  subscribeClosureOutcome,
} from "../../lib/account-closure-outcome";
import { Alert, AlertDescription, AlertTitle } from "../shadcn/alert";

export const CLOSED_TITLE = "Your account is closed";

export const closedDescription = (stopsGifts: boolean): string =>
  stopsGifts
    ? "We’re now removing your sign-in and your stored photos. Each monthly gift you set up is being stopped. That can take a little while to finish."
    : "We’re now removing your sign-in and your stored photos.";

export const MAYBE_CLOSED =
  "You’re signed out, and your account may already be closed. To check, try to sign in again.";

const readNothing = () => null;

export function AccountClosureNotice() {
  const outcome = React.useSyncExternalStore(
    subscribeClosureOutcome,
    readClosureOutcome,
    readNothing,
  );

  const noticeRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (outcome !== null) {
      noticeRef.current?.focus();
    }
  }, [outcome]);

  if (outcome === null) {
    return null;
  }

  const isUncertain = outcome === "uncertain";

  return (
    <Alert
      ref={noticeRef}
      role="status"
      tabIndex={-1}
      variant={isUncertain ? "warning" : "success"}
      className="mb-4"
    >
      <AlertTitle>
        {isUncertain ? "We couldn’t confirm the result" : CLOSED_TITLE}
      </AlertTitle>
      <AlertDescription>
        {isUncertain
          ? MAYBE_CLOSED
          : closedDescription(outcome === "closed_stopping_gifts")}
      </AlertDescription>
    </Alert>
  );
}
