"use client";

import type { ReplyDestinations } from "@asym/api/email/reply-destination-answers";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import { useEffect, useRef, useState } from "react";

import {
  useIsTestBusy,
  useReplyDestinations,
} from "../../hooks/use-reply-destinations";
import { obstacleWords } from "../../lib/address-obstacles";
import { testInUse } from "../../lib/address-review";
import type { OpenReview } from "../../lib/address-review";
import type { AddressStep, OpenAddressDetails } from "../../lib/address-steps";
import {
  isLost,
  lastTestWords,
  proofWords,
  RUNNING,
  testView,
} from "../../lib/route-test";
import type { TestView } from "../../lib/route-test";
import { SettingsListState } from "../settings/SettingsListState";
import { AcceptTest } from "./AcceptTest";
import { NeedsReplyRight } from "./NeedsReplyRight";
import { PassedTest } from "./PassedTest";
import { RunningTest } from "./RunningTest";
import { StartTest } from "./StartTest";
import { Task } from "./Task";
import { TestPlace } from "./TestPlace";
import type { LiveReview } from "./TestPlace";

const STILL_COUNTS =
  "The test that passed counts until a new one has passed too.";

const STILL_TESTED =
  "This address still counts as tested, also while a new test runs.";

const REPLACES = "A new test replaces the one that is running now.";

const viewWords = (view: TestView, last: string | null) => {
  if (view === "start") {
    return last ?? "The last test doesn’t count any more.";
  }

  return view === "running" ? RUNNING : "The test passed";
};

function useSpokenView(view: TestView, words: string) {
  const announce = useStatusAnnouncer();
  const place = useRef<HTMLDivElement>(null);
  const shown = useRef(view);

  useEffect(() => {
    if (shown.current === view) {
      return;
    }

    shown.current = view;

    if (!place.current?.contains(document.activeElement)) {
      announce(words);
    }
  }, [announce, view, words]);

  return place;
}

function useSettled<Value>(value: Value, isMoving: boolean): Value {
  const [settled, setSettled] = useState(value);

  if (!isMoving && settled !== value) {
    setSettled(value);
  }

  return isMoving ? settled : value;
}

interface Step {
  readonly details: OpenAddressDetails;
  readonly live: LiveReview | null;
  readonly onStep: (step: AddressStep) => void;
}

function standingOf({ route }: OpenAddressDetails, live: OpenReview | null) {
  if (live === null) {
    const hasPassed = route?.state === "proved";

    return { counts: hasPassed ? STILL_COUNTS : null, hasPassed, last: route };
  }

  const { isUnused, lost } = testInUse(live);
  const hasPassed = lost === null;

  return {
    counts: hasPassed && !isUnused ? STILL_TESTED : null,
    hasPassed,
    last: lost,
  };
}

function RouteTests({
  destinations: latestDestinations,
  details: latestDetails,
  live: latestReview,
  onStep,
}: Step & { destinations: ReplyDestinations }) {
  const { setup } = latestDetails;
  const [replaced, setReplaced] = useState<string | null>(null);

  const isBusy = useIsTestBusy(setup.id);
  const destinations = useSettled(latestDestinations, isBusy);
  const details = useSettled(latestDetails, isBusy);
  const live = useSettled(latestReview, isBusy);
  const { route: test } = destinations;
  const { route } = details;

  const {
    counts,
    hasPassed,
    last: lost,
  } = standingOf(details, live?.review ?? null);

  const view = testView(test, {
    generation: details.setup.generation,
    hasPassed,
    replaced,
  });

  const last = lastTestWords(test, lost, live !== null);
  const place = useSpokenView(view, viewWords(view, last));

  const toNextView = useFocusHandoff((from) =>
    focusOn(from.querySelector("h3")),
  );

  const isReplacing = replaced !== null;
  const isRunning = test?.state === "open" && !isLost(test);

  const whileReplacing = counts ?? (isRunning ? REPLACES : null);

  return (
    <TestPlace ref={place} live={live} route={route}>
      <div key={view} ref={toNextView}>
        {view === "start" ? (
          <StartTest
            about={isReplacing && test?.id === replaced ? whileReplacing : last}
            destinations={destinations}
            details={details}
            onBack={isReplacing ? () => setReplaced(null) : null}
          />
        ) : null}
        {view === "running" && test ? (
          <RunningTest
            isBusy={isBusy}
            test={test}
            onNew={() => setReplaced(test.id)}
            onStep={onStep}
          >
            {test.unmet.length === 0 ? (
              <AcceptTest key={test.id} checkId={test.id} setupId={setup.id} />
            ) : null}
            {counts === null ? null : (
              <p className="text-sm leading-relaxed">{counts}</p>
            )}
            {hasPassed && live === null ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => onStep("review")}
              >
                Continue
              </Button>
            ) : null}
          </RunningTest>
        ) : null}
        {view === "passed" && route ? (
          <PassedTest
            route={route}
            test={test}
            onContinue={live === null ? () => onStep("review") : null}
            onNew={test ? () => setReplaced(test.id) : null}
          />
        ) : null}
      </div>
    </TestPlace>
  );
}

function WithoutRight({ details, live, onStep }: Step) {
  const { route, setup } = details;
  const { hasPassed, last } = standingOf(details, live?.review ?? null);

  return (
    <TestPlace live={live} route={route}>
      {route && hasPassed ? (
        <PassedTest
          route={route}
          test={null}
          onContinue={live === null ? () => onStep("review") : null}
          onNew={null}
        />
      ) : (
        <Task title={`Test ${setup.publicAddress}`}>
          <p className="text-sm leading-relaxed">
            {proofWords(last, live !== null)}
          </p>
          <NeedsReplyRight />
        </Task>
      )}
    </TestPlace>
  );
}

function OpenTests({ details, live, onStep }: Step) {
  const { data, isError, isForbidden, isLoading, refetch } =
    useReplyDestinations(details.setup.id);

  if (isForbidden) {
    return <WithoutRight details={details} live={live} onStep={onStep} />;
  }

  return (
    <SettingsListState
      noun="the last test"
      isLoading={isLoading}
      isError={isError}
      itemCount={data ? 1 : 0}
      onRetry={refetch}
    >
      {data ? (
        <RouteTests
          destinations={data}
          details={details}
          live={live}
          onStep={onStep}
        />
      ) : null}
    </SettingsListState>
  );
}

export function VerifyStep({ details, live, onStep }: Step) {
  const { route, setup } = details;

  if (route?.state !== "unavailable") {
    return <OpenTests details={details} live={live} onStep={onStep} />;
  }

  const { text, title } = obstacleWords({ outcome: "not_available" }, setup);

  return (
    <Task title={title}>
      <p className="text-sm leading-relaxed">{text}</p>
    </Task>
  );
}
