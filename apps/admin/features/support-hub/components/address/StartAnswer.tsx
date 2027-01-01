"use client";

import type {
  CheckStarted,
  RouteStarted,
} from "@asym/api/email/reply-destination-answers";

import { Moment } from "@/app/(app)/settings/editor-parts";

type Started = CheckStarted | RouteStarted;

export interface StartWords {
  readonly later: string;
  readonly notNow: string;
}

export function startRefusal(answer: Started | null, { notNow }: StartWords) {
  if (answer === null || answer.outcome === "started") {
    return null;
  }

  return answer.outcome === "refused" ? answer.message : notNow;
}

export function StartAnswer({
  answer,
  words,
}: {
  answer: Started | null;
  words: StartWords;
}) {
  const refusal = startRefusal(answer, words);

  if (refusal === null) {
    return null;
  }

  return answer?.outcome === "wait" && answer.until !== null ? (
    <p className="text-sm leading-relaxed">
      {words.later} <Moment at={answer.until} />.
    </p>
  ) : (
    <p className="text-sm leading-relaxed">{refusal}</p>
  );
}
