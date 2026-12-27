"use client";

import { readRefusalKind } from "@asym/database/load-failure";
import { useSessionReadFailure } from "@asym/missionary/components/session-read-failure";
import { PageHeader } from "@asym/ui/components/page-header";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  focusIsLost,
  useRetainedDraftSessionPending,
  useRetainedDraftSessionReadFailed,
} from "@asym/ui/hooks";
import { useEffect, useLayoutEffect, useRef } from "react";

import { ReadProblem } from "../resources/resource-states";
import { CheckInEditor } from "./check-in-editor";
import { useCheckInDraft } from "./use-check-in-writing";

import { useCheckIn } from "@/components/check-in-data";

function BeforeYouWrite({ keptDays }: { keptDays: number | null }) {
  return (
    <section
      aria-labelledby="before-you-write"
      className="flex flex-col gap-2 text-sm"
    >
      <h2 id="before-you-write" className="font-medium">
        Before you write
      </h2>
      <ul className="flex list-disc flex-col gap-1 pl-5 leading-relaxed text-muted-foreground">
        <li>
          Only you can open your check-in in Core. It isn’t shared with a coach,
          with staff or with partners.
        </li>
        <li>
          Private doesn’t mean secret. It’s stored with your organization’s
          records, and the law can require those records to be released.
        </li>
        {keptDays === null ? null : (
          <li>
            Core deletes a check-in {keptDays} {keptDays === 1 ? "day" : "days"}{" "}
            after you last change it.
          </li>
        )}
        <li>
          Leave out medical and counseling matters, what partners gave or told
          you, and exact places in sensitive areas. Core doesn’t check your text
          for these.
        </li>
      </ul>
    </section>
  );
}

function AccessEnded() {
  const notice = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (focusIsLost()) {
      notice.current?.focus();
    }
  }, []);

  return (
    <p ref={notice} role="alert" tabIndex={-1} className="text-sm">
      You can’t open check-ins with this account. Any text on this page was
      cleared.
    </p>
  );
}

function NotOffered() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>Check-ins aren’t available</EmptyTitle>
        <EmptyDescription>
          You can’t write a check-in in Core right now.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function Loading() {
  return (
    <div role="status" aria-label="Loading your check-in">
      <Skeleton className="h-64 rounded-lg" />
    </div>
  );
}

function CheckIn() {
  const checkIn = useCheckIn();
  const retained = useCheckInDraft();
  const sessionPending = useRetainedDraftSessionPending();
  const sessionReadFailed = useRetainedDraftSessionReadFailed();
  const { revokeRead } = retained;

  const sessionFailure = useSessionReadFailure(
    !retained.active && sessionReadFailed,
    "your check-in",
  );

  const refused = readRefusalKind(checkIn.error) !== null;

  useLayoutEffect(() => {
    if (refused) {
      revokeRead();
    }
  }, [refused, revokeRead]);

  if (sessionFailure) {
    return sessionFailure;
  }

  if (!retained.active) {
    return sessionPending ? <Loading /> : null;
  }

  if (refused || !retained.canRead) {
    return <AccessEnded />;
  }

  const { error, isFetching, refetch } = checkIn;
  const data = error ? undefined : checkIn.data;
  const isWriting = retained.value !== null;

  if (data?.state === "not_offered" && !isWriting) {
    return <NotOffered />;
  }

  const offered = data?.state === "offered" ? data : null;

  return (
    <>
      <ReadProblem load={{ data, error, isFetching, refetch }} />
      {data || isWriting ? (
        <>
          <BeforeYouWrite keptDays={offered?.keptDays ?? null} />
          <CheckInEditor saved={offered} readFailed={error !== null} />
        </>
      ) : null}
      {checkIn.isPending && !isWriting ? <Loading /> : null}
    </>
  );
}

export default function CheckInPage() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 pb-20">
      <PageHeader
        title="Check-in"
        description="A private place to write down how things are going. It’s optional, and nobody is told when you write."
      />
      <CheckIn />
    </div>
  );
}
