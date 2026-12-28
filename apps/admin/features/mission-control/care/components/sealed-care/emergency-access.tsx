"use client";

import { readErrorStatus, readKeptLoad } from "@asym/database/load-failure";
import {
  EMERGENCY_REASON_LIMIT,
  emergencyReasonSchema,
  emergencyReviewSchema,
} from "@asym/database/sealed-care";
import type {
  EmergencyAccess,
  EmergencyReview,
} from "@asym/database/sealed-care";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  focusIsLost,
  focusOn,
  pageHeading,
  useFocusHandoff,
  useLoadRetry,
} from "@asym/ui/hooks";
import { AlertCircle, RotateCw, ShieldAlert } from "lucide-react";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode, RefObject } from "react";
import { toast } from "sonner";

import {
  useEmergencyReviews,
  useEndEmergencyAccess,
  useReviewEmergencyAccess,
  useSealedCareCases,
  useStartEmergencyAccess,
} from "../../hooks/use-care";
import { CareTextDialog } from "./care-text-dialog";
import { runChange } from "./run-change";
import { problemIn, sealedCaseHref } from "./sealed-care-words";
import { useEmergencyClock } from "./use-emergency-clock";

export function EmergencyAccessDialog({
  personnelId,
  onClose,
}: {
  personnelId: string;
  onClose: () => void;
}) {
  const start = useStartEmergencyAccess(personnelId);

  return (
    <CareTextDialog
      title="Emergency access"
      label="Why do you need this now?"
      hint={`Write a full sentence, up to ${EMERGENCY_REASON_LIMIT.toLocaleString("en-US")} characters. Leave out names and health details: people who review this may not know them.`}
      problemWith={(reason) =>
        problemIn(emergencyReasonSchema.pick({ reason: true }), { reason })
      }
      failure="Emergency access may not have started. Your reason is kept; try again."
      submit="Start emergency access"
      submitting="Starting…"
      destructive
      onSubmit={async (reason) => {
        const { opened } = await start.mutateAsync({ reason });

        if (opened === 0) {
          toast.info(
            "There are no sealed cases to open for this person. Your use of emergency access is on record.",
          );
        } else {
          toast.success(
            `Emergency access started. It opened ${opened === 1 ? "1 sealed case" : `${opened} sealed cases`}.`,
          );
        }
      }}
      onClose={onClose}
    >
      <div className="flex flex-col gap-2">
        <p>
          Use this only when this person needs help now and nobody who already
          cares for them can be reached. Never use it for your own record.
        </p>
        <ul className="list-disc ps-5 text-start">
          <li>You can read this person’s sealed cases for 24 hours.</li>
          <li>
            Colleagues who can review this see a notice on their Mission Control
            pages, except in Web Studio, usually within a minute if they are
            using it. In Member Care they see your name, the time and your
            reason, and one of them has to review it. If nobody else with Member
            Care access can review it, nobody is told and the review waits.
          </li>
          <li>Everything you open is on record.</li>
        </ul>
      </div>
    </CareTextDialog>
  );
}

export function EmergencyAccessBanner({
  emergency,
}: {
  emergency: EmergencyAccess & { opened?: number };
}) {
  const end = useEndEmergencyAccess();
  const clock = useEmergencyClock(emergency.expires_at);

  if (clock.over) {
    return null;
  }

  return (
    <Alert variant="warning" role="note">
      <ShieldAlert aria-hidden="true" />
      <AlertTitle>Emergency access is on</AlertTitle>
      <AlertDescription>
        <p>{clock.label}</p>
        <p>
          {emergency.opened === 0
            ? "There were no sealed cases to open for this person."
            : "You can read this person’s sealed cases, not write in them. Everything you open is on record."}
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={end.isPending}
          onClick={() => {
            runChange(() => end.mutateAsync(emergency.id), {
              done: "Emergency access ended",
              failure: "Emergency access could not be ended. Try again.",
            }).catch(globalThis.reportError);
          }}
        >
          {end.isPending ? "Ending…" : "End now"}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

export function WorkerEmergencyBanner({
  personnelId,
}: {
  personnelId: string;
}) {
  const emergency = useSealedCareCases(personnelId).data?.emergency;

  return emergency ? <EmergencyAccessBanner emergency={emergency} /> : null;
}

const TOOK_OVER = "They also took over this case, because it had no lead.";

function ReviewDialog({
  review,
  notice,
  onClose,
}: {
  review: EmergencyReview;
  notice: ReactElement | null;
  onClose: () => void;
}) {
  const save = useReviewEmergencyAccess(review.id);
  const [read, setRead] = useState(review);

  const submit = async (note: string) => {
    try {
      await save.mutateAsync(
        read.taken_over === null
          ? { note }
          : { note, sawTakeOver: read.taken_over },
      );
    } catch (error) {
      if (readErrorStatus(error) === 409) {
        setRead(save.newest() ?? read);
      }

      throw error;
    }

    toast.success("Review saved");
  };

  return (
    <CareTextDialog
      title={
        notice
          ? "Review emergency access"
          : `Review emergency access by ${read.person_name}`
      }
      label="What did you find or do?"
      hint="Your note is kept with your name and the time."
      problemWith={(note) => problemIn(emergencyReviewSchema, { note })}
      failure="Your review may not be saved. Your note is kept; try again."
      submit="Mark as reviewed"
      submitting="Saving…"
      submitDisabled={notice !== null}
      onSubmit={submit}
      onClose={onClose}
    >
      <div className="flex flex-col gap-2">
        <p>
          Check that the access was needed. One review is enough, and then this
          item goes away for everybody.
        </p>
        {notice}
        {!notice && read.taken_over ? <p>{TOOK_OVER}</p> : null}
      </div>
    </CareTextDialog>
  );
}

function ReviewDetails({ review }: { review: EmergencyReview }) {
  const { formatDateTime } = useLocaleFormat();

  const moment = (value: string) =>
    formatDateTime(value, { dateStyle: "medium", timeStyle: "short" });

  return (
    <>
      <p className="font-medium wrap-anywhere">{review.person_name}</p>
      <p className="text-muted-foreground">
        {moment(review.started_at)} – {moment(review.ends_at)}
      </p>
      <p className="whitespace-pre-line wrap-anywhere">{review.reason}</p>
      {review.taken_over ? <p>{TOOK_OVER}</p> : null}
    </>
  );
}

function ReviewItem({
  review,
  onReview,
}: {
  review: EmergencyReview | null;
  onReview: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const returnToLink = useRef(false);

  const leavingLink = useFocusHandoff(() => {
    returnToLink.current = focusOn(trigger.current);

    return true;
  });

  useLayoutEffect(() => {
    if (review && returnToLink.current) {
      returnToLink.current = false;

      if (document.activeElement === trigger.current) {
        link.current?.focus();
      }
    }
  }, [review]);

  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
      {review ? <ReviewDetails review={review} /> : null}
      {review?.case_id ? (
        <p ref={leavingLink}>
          <Link
            ref={link}
            className="underline wrap-anywhere"
            href={sealedCaseHref(review.case_id)}
          >
            {review.case_purpose}
          </Link>
        </p>
      ) : null}
      <div>
        <Button
          ref={trigger}
          variant="outline"
          size="sm"
          disabled={!review}
          focusableWhenDisabled
          onBlur={() => {
            returnToLink.current = false;
          }}
          onClick={onReview}
        >
          Review{" "}
          {review ? (
            <span className="sr-only">access by {review.person_name}</span>
          ) : null}
        </Button>
      </div>
    </li>
  );
}

const reviewKey = (review: EmergencyReview) => `${review.id}:${review.case_id}`;

function ReviewList({
  children,
  hidden,
  sectionRef,
  onFocusState,
}: {
  children: ReactNode;
  hidden: boolean;
  sectionRef: RefObject<HTMLElement | null>;
  onFocusState: (focused: boolean) => void;
}) {
  const headingId = useId();

  return (
    <section
      ref={sectionRef}
      aria-labelledby={headingId}
      hidden={hidden}
      onFocusCapture={() => onFocusState(true)}
      onBlurCapture={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          onFocusState(false);
        }
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 id={headingId}>Emergency access to review</h2>
          </CardTitle>
          <CardDescription>
            Somebody used emergency access to sealed cases. Read why, and ask
            them if you need to.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col gap-3">{children}</ul>
        </CardContent>
      </Card>
    </section>
  );
}

export function EmergencyReviews({ caseId }: { caseId?: string }) {
  const [editing, setEditing] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const listHadFocus = useRef(false);
  const wasHidden = useRef(false);
  const wasEditing = useRef(false);
  const query = useEmergencyReviews({ polled: caseId === undefined });

  const findVisibleRetry = useCallback(
    () => (retryRef.current?.isConnected ? retryRef.current : null),
    [],
  );

  const isFetchingReviews = query.fetchStatus !== "idle";

  const landInReviews = useCallback(
    (from: HTMLElement | null) => {
      const dialog = from?.closest<HTMLElement>('[role="dialog"]');

      if (dialog?.isConnected) {
        return dialog.querySelector<HTMLElement>("textarea");
      }

      const visibleRetry = findVisibleRetry();

      if (visibleRetry) {
        return visibleRetry;
      }

      if (isFetchingReviews) {
        return null;
      }

      return (
        rootRef.current?.querySelector<HTMLElement>(
          "section:not([hidden]) button",
        ) ?? pageHeading(from ?? rootRef.current)
      );
    },
    [findVisibleRetry, isFetchingReviews],
  );

  const {
    error: retryError,
    retrying,
    retry,
    failureView,
  } = useLoadRetry({
    error: query.error,
    loading: query.isFetching,
    onRetry: () => query.refetch({ cancelRefetch: false }),
    landing: landInReviews,
    retryRef,
    resetKey: caseId ?? "",
  });

  const { data, loadError, refreshError } = readKeptLoad({
    data: query.data,
    error: query.isPending ? retryError : query.error,
  });

  const reviews = (data?.reviews ?? []).filter(
    (review) => caseId === undefined || review.case_id === caseId,
  );

  const current = reviews.find((review) => reviewKey(review) === editing);
  const listHidden = refreshError !== null;

  if (editing !== null && !current) {
    setEditing(null);
  }

  useLayoutEffect(() => {
    const becameHidden = !wasHidden.current && listHidden;
    wasHidden.current = listHidden;

    if (
      becameHidden &&
      !current &&
      (listRef.current?.contains(document.activeElement) ||
        (listHadFocus.current && focusIsLost()))
    ) {
      listHadFocus.current = false;
      focusOn(findVisibleRetry() ?? pageHeading(rootRef.current));
    }
  }, [current, findVisibleRetry, listHidden]);

  useLayoutEffect(() => {
    const closed = wasEditing.current && !current;
    wasEditing.current = current !== undefined;

    if (
      closed &&
      (listHidden || loadError !== null) &&
      (focusIsLost() ||
        Boolean(listRef.current?.contains(document.activeElement)))
    ) {
      focusOn(
        findVisibleRetry() ??
          rootRef.current?.querySelector<HTMLElement>(
            "section:not([hidden]) button",
          ) ??
          pageHeading(rootRef.current),
      );
    }
  }, [current, findVisibleRetry, listHidden, loadError]);

  if (loadError) {
    return (
      <div ref={rootRef} className="flex flex-col gap-6 empty:hidden">
        <Alert
          key="emergency-reviews-load-error"
          ref={failureView}
          variant="destructive"
        >
          <AlertTitle>Couldn’t load the reviews</AlertTitle>
          <AlertDescription>
            <p>
              There may be emergency access to sealed cases for you to review.
            </p>
            <Button
              ref={retryRef}
              variant="outline"
              size="sm"
              disabled={retrying || isFetchingReviews}
              focusableWhenDisabled
              onClick={retry}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  let notice: ReactElement | null = null;

  if (current && data && isFetchingReviews) {
    notice = <p role="status">Checking for updated reviews…</p>;
  } else if (refreshError) {
    notice = (
      <Alert
        key="emergency-reviews-refresh-notice"
        ref={failureView}
        data-slot="emergency-reviews-refresh-notice"
        variant="destructive"
      >
        <AlertCircle aria-hidden="true" />
        <AlertTitle>Couldn’t refresh the reviews</AlertTitle>
        <AlertDescription>
          <p>
            The reviews may be out of date. Retry before marking one as
            reviewed.
          </p>
          <Button
            ref={current ? undefined : retryRef}
            variant="outline"
            size="sm"
            disabled={retrying || isFetchingReviews}
            aria-busy={retrying || isFetchingReviews || undefined}
            focusableWhenDisabled
            onClick={retry}
          >
            <RotateCw aria-hidden="true" />
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  } else if (reviews.length > 0 && data && isFetchingReviews) {
    notice = <p role="status">Checking for updated reviews…</p>;
  }

  return (
    <div ref={rootRef} className="flex flex-col gap-6 empty:hidden">
      {current ? (
        <ReviewDialog
          review={current}
          notice={notice}
          onClose={() => setEditing(null)}
        />
      ) : (
        notice
      )}
      {reviews.length > 0 ? (
        <ReviewList
          hidden={listHidden}
          sectionRef={listRef}
          onFocusState={(focused) => {
            listHadFocus.current = focused;
          }}
        >
          {reviews.map((review) => (
            <ReviewItem
              key={reviewKey(review)}
              review={notice ? null : review}
              onReview={() => setEditing(reviewKey(review))}
            />
          ))}
        </ReviewList>
      ) : null}
    </div>
  );
}
