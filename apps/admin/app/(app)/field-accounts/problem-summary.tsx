import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { AlertCircle } from "lucide-react";
import type { RefObject } from "react";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export type Problem<Name extends string> = { field: Name; text: string };

export function ProblemSummary<Name extends string>({
  problems,
  failure,
  titles,
  onChoose,
  ref,
}: {
  problems: readonly Problem<Name>[];
  failure: Error | null;
  titles: { refused: string; unknown: string };
  onChoose: (field: Name) => void;
  ref: RefObject<HTMLDivElement | null>;
}) {
  const missing = problems.length > 0;

  if (!missing && !failure) {
    return null;
  }

  return (
    <Alert ref={ref} tabIndex={-1} variant="destructive">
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
                    onChoose(field);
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
      </AlertDescription>
    </Alert>
  );
}
