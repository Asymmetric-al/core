"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useId, useRef, useState } from "react";

import { runDetached } from "../../_lib/route-guards";
import { isNoAccess } from "../field-accounts-api";
import {
  LaterGifts,
  OutOfDate,
  Problem,
  Reading,
  Standing,
} from "./comparison-notes";
import { ComparisonResult } from "./comparison-result";
import { useOpeningShadow } from "./opening-shadow-api";
import { useComparison } from "./use-comparison";

import type { Shadow } from "./comparison-words";
import type { OpeningScope } from "./opening-shadow-api";

const READ_ONLY =
  "Read-only comparison - no balances, reservations, obligations, statements, messages, accounting releases, payroll drafts, reimbursements, provider writes, or external feeds will be created.";

type Running = ReturnType<typeof useComparison>;

function changesOf(shadow: Shadow | null, ended: Running["ended"]) {
  if (!shadow || shadow.changes.length > 0) {
    return shadow?.changes ?? [];
  }

  return ended?.outcome === "out_of_date" && ended.shadowId === shadow.id
    ? ended.causes
    : [];
}

function actionInWords(
  { running, pausing }: Running,
  shadow: Shadow | null,
  unfinished: Shadow | null,
) {
  if (pausing) {
    return "Pausing…";
  }

  if (running) {
    return "Pause";
  }

  if (!shadow) {
    return "Compare now";
  }

  return unfinished ? "Continue the comparison" : "Compare again";
}

function Comparison({
  scope,
  onAccessEnded,
}: {
  scope: OpeningScope;
  onAccessEnded: () => void;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const query = useOpeningShadow(scope);
  const comparison = useComparison(scope);
  const latest = query.data?.pages[0];
  const opening = latest?.opening ?? null;
  const shadow = latest?.shadow ?? null;
  const { running, pausing } = comparison;
  const changes = changesOf(shadow, comparison.ended);
  const isOld = changes.length > 0;
  const hasStarted = changes.includes("already_started");
  const unfinished = shadow && !shadow.result && !isOld ? shadow : null;
  const result = running ? null : (shadow?.result ?? null);
  const stands = result !== null && !isOld;
  const isHidden = isNoAccess(query.error);
  const accessEnded = isHidden && latest !== undefined;

  useEffect(() => {
    if (accessEnded) {
      onAccessEnded();
    }
  }, [accessEnded, onAccessEnded]);

  if (isHidden) {
    return null;
  }

  const act = () => {
    if (running) {
      comparison.pause();
    } else if (unfinished) {
      comparison.go({
        shadowId: unfinished.id,
        version: unfinished.version,
        giftsDone: unfinished.giftsDone,
        giftsExpected: unfinished.giftsExpected,
      });
    } else if (opening) {
      comparison.go({
        manifestId: opening.manifestId,
        expectedVersion: shadow?.version ?? 0,
      });
    }
  };

  return (
    <section
      id="try-and-compare"
      aria-labelledby={headingId}
      className="flex w-full scroll-mt-4 flex-col items-start gap-4"
    >
      <h2
        ref={heading}
        id={headingId}
        tabIndex={-1}
        className="text-lg font-semibold tracking-tight"
      >
        Try and compare
      </h2>
      <h3 className="font-medium">Compare against your real records</h3>
      <p className="max-w-prose text-sm">{READ_ONLY}</p>
      <Reading
        query={query}
        onAgain={() => {
          heading.current?.focus();
          runDetached(query.refetch());
        }}
      />
      {latest && !opening ? (
        <p className="max-w-prose text-sm">
          No opening is prepared. Prepare one under Your setup first.
        </p>
      ) : null}
      {latest ? (
        <Standing
          comparison={comparison}
          shadow={shadow}
          unfinished={unfinished}
        />
      ) : null}
      <Problem
        comparison={comparison}
        shadow={shadow}
        unfinished={unfinished}
      />
      {hasStarted ? (
        <p className="max-w-prose text-sm">
          Field Accounts have started, so there’s nothing left to compare here.
        </p>
      ) : null}
      {isOld && !hasStarted && !running ? (
        <OutOfDate
          changes={changes}
          hasResult={result !== null}
          canCompare={opening !== null}
        />
      ) : null}
      {stands && result.gifts.since > 0 ? (
        <LaterGifts since={result.gifts.since} />
      ) : null}
      {opening && !hasStarted ? (
        <Button
          variant={running || stands ? "outline" : "default"}
          disabled={pausing}
          focusableWhenDisabled
          onClick={(event) => {
            if (event.detail <= 1) {
              act();
            }
          }}
        >
          {actionInWords(comparison, shadow, unfinished)}
        </Button>
      ) : null}
      {shadow && result ? (
        <ComparisonResult
          query={query}
          shadow={shadow}
          result={result}
          currency={scope.currency}
        />
      ) : null}
    </section>
  );
}

function ComparisonOrNote({ scope }: { scope: OpeningScope }) {
  const [accessEnded, setAccessEnded] = useState(false);

  return accessEnded ? (
    <p role="alert" className="max-w-prose text-sm">
      You can’t see this comparison any more. Ask an administrator of your
      organization if you still need it.
    </p>
  ) : (
    <Comparison scope={scope} onAccessEnded={() => setAccessEnded(true)} />
  );
}

export function TryAndCompare(scope: OpeningScope) {
  return (
    <ComparisonOrNote
      key={`${scope.legalEntityId} ${scope.currency}`}
      scope={scope}
    />
  );
}
