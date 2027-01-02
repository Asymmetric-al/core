import { reversalUntil } from "@asym/api/admin/imports-migration/import-words";
import type { ReversalAnswer } from "@asym/api/admin/imports-migration/reversal-answers";
import {
  itemsIn,
  REVERSAL_WORDS,
} from "@asym/api/admin/imports-migration/reversal-words";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Progress } from "@asym/ui/components/shadcn/progress";
import { useId } from "react";

import { Notice } from "./parts";
import { REVERSAL_LOOKS } from "./status-badge";

type State = ReversalAnswer["state"];

const ENDINGS = {
  finished: { title: REVERSAL_WORDS.finished, look: REVERSAL_LOOKS.reversed },
  finished_left: {
    title: REVERSAL_WORDS.finishedLeft,
    look: REVERSAL_LOOKS.partly_reversed,
  },
} as const;

const isFinished = (state: State): state is keyof typeof ENDINGS =>
  Object.hasOwn(ENDINGS, state);

const countWords = ({ label, count }: ReversalAnswer["results"][number]) =>
  `${label}: ${count.toLocaleString("en-US")}`;

export const isAtWork = ({ state }: ReversalAnswer) =>
  state === "running" || state === "stopping";

export const runOf = ({ state, reversalId }: ReversalAnswer): string | null =>
  state === "running" ? reversalId : null;

export const standsAs = (shown: ReversalAnswer): string => {
  const { state, reversalId, version, stopVersion } = shown;

  return `${state}/${reversalId}/${isAtWork(shown) ? stopVersion : version}`;
};

export const preparationOf = ({
  state,
  reversalId,
}: ReversalAnswer): string | null => (state === "prepared" ? reversalId : null);

export const hasNothingToReverse = ({
  groups,
}: NonNullable<ReversalAnswer["counts"]>) =>
  groups.every(({ bucket, count }) => bucket === "stays" || count === 0);

export function ReversalDeadline({
  deadline,
  hint,
}: {
  deadline: string | null | undefined;
  hint: string | null | undefined;
}) {
  return deadline && hint ? (
    <p className="max-w-2xl text-sm">{reversalUntil(deadline, hint)}</p>
  ) : null;
}

function Results({ results }: Pick<ReversalAnswer, "results">) {
  return results.length === 0 ? null : (
    <ul aria-label={REVERSAL_WORDS.results}>
      {results.map((result) => (
        <li key={result.code}>{countWords(result)}</li>
      ))}
    </ul>
  );
}

function Finished({
  state,
  results,
}: {
  state: keyof typeof ENDINGS;
  results: ReversalAnswer["results"];
}) {
  const id = useId();
  const { title, look } = ENDINGS[state];
  const { variant, icon: Icon } = look;

  return (
    <Alert role="group" aria-labelledby={id} variant={variant}>
      <Icon aria-hidden="true" />
      <AlertDescription>
        <strong id={id}>{title}</strong>
        <Results results={results} />
      </AlertDescription>
    </Alert>
  );
}

function RunProgress({
  shown: { state, waiting, progress },
}: {
  shown: ReversalAnswer;
}) {
  const now = state === "stopping" ? REVERSAL_WORDS.stopping : waiting;

  return (
    <div className="flex flex-col gap-2 text-sm">
      {now === null ? null : <p className="font-medium">{now}</p>}
      {progress === null ? null : (
        <>
          <Progress
            aria-label={REVERSAL_WORDS.progress}
            value={(progress.checked / progress.total) * 100}
          />
          <p>{progress.text}</p>
        </>
      )}
      <p className="text-muted-foreground">{REVERSAL_WORDS.canLeave}</p>
    </div>
  );
}

export function ReversalStanding({ shown }: { shown: ReversalAnswer }) {
  const { state, problem, waiting, results, progress, offers } = shown;

  if (problem !== null) {
    return (
      <div className="max-w-2xl">
        <Notice title={problem.happened} nextStep={problem.nextStep}>
          {progress === null ? null : <p>{progress.text}</p>}
          <Results results={results} />
        </Notice>
      </div>
    );
  }

  if (isFinished(state)) {
    return (
      <div className="max-w-2xl">
        <Finished state={state} results={results} />
      </div>
    );
  }

  if (isAtWork(shown)) {
    return (
      <div className="max-w-2xl">
        <RunProgress shown={shown} />
      </div>
    );
  }

  if (state === "preparing") {
    return (
      <p className="text-sm">
        {REVERSAL_WORDS.preparing} {REVERSAL_WORDS.canLeave}
      </p>
    );
  }

  const isMissing = state === "none" && !offers.prepare;
  const stands = waiting ?? (isMissing ? REVERSAL_WORDS.notPrepared : null);

  return stands === null ? null : <p className="text-sm">{stands}</p>;
}

export function sayingOf({
  state,
  label: second,
  problem,
  waiting,
  progress,
  results,
  counts,
}: ReversalAnswer): string {
  if (problem !== null) {
    return [
      problem.happened,
      ...results.map((result) => `${countWords(result)}.`),
      problem.nextStep,
    ].join(" ");
  }

  switch (state) {
    case "preparing": {
      return `${REVERSAL_WORDS.preparing} ${REVERSAL_WORDS.canLeave}`;
    }

    case "prepared": {
      if (waiting !== null) {
        return waiting;
      }

      return counts === null
        ? ""
        : [
            `${REVERSAL_WORDS.prepared}.`,
            ...(hasNothingToReverse(counts) ? [REVERSAL_WORDS.nothing] : []),
            ...counts.groups.map(
              ({ label, count }) => `${label}: ${itemsIn(count)}.`,
            ),
          ].join(" ");
    }

    case "running": {
      return [second && `${second.label}.`, waiting ?? progress?.text]
        .filter(Boolean)
        .join(" ");
    }

    case "stopping": {
      return REVERSAL_WORDS.stopping;
    }

    case "finished":
    case "finished_left": {
      return [
        `${ENDINGS[state].title}.`,
        ...results.map((result) => `${countWords(result)}.`),
      ].join(" ");
    }

    case "none": {
      return waiting ?? "";
    }

    case "closed":
    case "stopped":
    case "failed": {
      return "";
    }

    default: {
      return state satisfies never;
    }
  }
}

const PARTS_SAID = 4;

export function momentOf(shown: ReversalAnswer): string {
  const { state, waiting, progress } = shown;

  if (state !== "running") {
    return `${preparationOf(shown) ?? ""}/${sayingOf(shown)}`;
  }

  const part =
    progress === null
      ? 0
      : Math.floor((progress.checked * PARTS_SAID) / progress.total);

  return `${state}/${waiting ?? part}`;
}
