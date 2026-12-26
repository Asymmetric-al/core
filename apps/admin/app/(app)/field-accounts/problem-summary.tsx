import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ReactNode, RefObject } from "react";

import { asksForIdentity } from "./field-accounts-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export type Problem<Name extends string> = { field: Name; text: string };

const SAVE_TITLES = {
  refused: "It wasn’t saved",
  unknown: "It may have been saved",
};

export function ProblemSummary<Name extends string>({
  problems,
  failure,
  titles = SAVE_TITLES,
  onChoose,
  children,
  ref,
}: {
  problems?: readonly Problem<Name>[];
  failure: Error | null;
  titles?: { refused: string; unknown: string };
  onChoose?: (field: Name) => void;
  children?: ReactNode;
  ref?: RefObject<HTMLDivElement | null>;
}) {
  const own = useRef<HTMLDivElement>(null);
  const summary = ref ?? own;

  useEffect(() => {
    if (failure && !asksForIdentity(failure)) {
      summary.current?.focus();
    }
  }, [failure, summary]);

  const missing = problems !== undefined && problems.length > 0;

  if (!missing && !failure) {
    return null;
  }

  return (
    <Alert ref={summary} tabIndex={-1} variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {!missing && isUnknownOutcome(failure)
          ? titles.unknown
          : titles.refused}
      </AlertTitle>
      <AlertDescription>
        {missing ? (
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {problems.map(({ field, text }) => (
              <li key={field}>
                <a
                  href={`#${field}`}
                  className="underline underline-offset-4"
                  onClick={(event) => {
                    event.preventDefault();
                    onChoose?.(field);
                  }}
                >
                  {text}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p>{failure?.message}</p>
        )}
        {children}
      </AlertDescription>
    </Alert>
  );
}
