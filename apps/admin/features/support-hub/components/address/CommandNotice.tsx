"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import type { ReactNode } from "react";

import type { CommandState } from "../../hooks/use-repeatable-command";
import { refusedWords } from "../../lib/address-refusal";

const FAILED = "Nothing was changed. Try again.";

export function CommandNotice({
  command: { error, isUnconfirmed },
  title = "Nothing was changed",
  words,
  children,
}: {
  command: Pick<CommandState, "error" | "isUnconfirmed">;
  title?: string;
  words?: string;
  children?: ReactNode;
}) {
  const refusal = refusedWords(error);

  if (isUnconfirmed) {
    return (
      <Alert variant="warning" role="status">
        <AlertTitle>Your change isn’t confirmed</AlertTitle>
        <AlertDescription>
          {refusal === null ? null : <p>{refusal}</p>}
          <p>
            It may have been made already. Send it again to find out: it only
            counts once.
          </p>
        </AlertDescription>
      </Alert>
    );
  }

  return error ? (
    <Alert variant="destructive">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{words ?? refusal ?? FAILED}</p>
        {children}
      </AlertDescription>
    </Alert>
  ) : null;
}
