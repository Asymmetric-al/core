import type { BookChanges } from "@asym/api/admin/accounting/book-changes-answer";
import { CONNECTION_REFUSED } from "@asym/api/admin/accounting/connection-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { CircleCheck } from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { MOVE_TITLE, booksName, plannedIn } from "./book-changes-words";
import { Day } from "./moment";

function Offer({
  changes,
  saved,
  canConnect,
  canManage,
  reviewing,
  children,
}: {
  changes: BookChanges;
  saved: boolean;
  canConnect: boolean;
  canManage: boolean;
  reviewing: boolean;
  children: ReactNode;
}) {
  const planned = plannedIn(changes);

  if (planned) {
    return (
      <p className="text-sm wrap-anywhere">
        These books move to {booksName(planned)}
        {planned.firstDay ? (
          <>
            {" "}
            on <Day on={planned.firstDay} />
          </>
        ) : null}
        . Until then, everything stays as it is. The next change can be planned
        once that day has come.
      </p>
    );
  }

  if (saved) {
    return (
      <Alert role="note">
        <CircleCheck aria-hidden="true" />
        <AlertTitle>The change was saved</AlertTitle>
        <AlertDescription>
          This page couldn’t refresh, so it doesn’t show the change yet.
        </AlertDescription>
      </Alert>
    );
  }

  if (changes.refusal && changes.refusal !== "not_managed") {
    return <p className="text-sm">{CONNECTION_REFUSED[changes.refusal]}</p>;
  }

  if (!canConnect) {
    return (
      <p className="text-sm">
        Moving to another company isn’t available yet, and there’s nothing for
        your team to turn on.
      </p>
    );
  }

  if (!canManage) {
    return (
      <p className="text-sm text-muted-foreground">
        Finance staff and administrators of this organization can plan this.
      </p>
    );
  }

  return (
    <>
      {reviewing ? null : (
        <p className="text-sm">
          Sign in to the company that keeps the books next. Then you choose the
          first day of the new books. Nothing changes before you confirm it
          here.
        </p>
      )}
      {children}
    </>
  );
}

export function ChangeOfBooks({
  heading,
  problems,
  ...offer
}: Parameters<typeof Offer>[0] & {
  heading: RefObject<HTMLHeadingElement | null>;
  problems: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 border-t pt-6">
      <h3 ref={heading} tabIndex={-1} className="font-medium outline-none">
        {MOVE_TITLE}
      </h3>
      {problems}
      <Offer {...offer} />
    </div>
  );
}
