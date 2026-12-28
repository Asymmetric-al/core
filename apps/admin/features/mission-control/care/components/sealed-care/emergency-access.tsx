"use client";

import { readErrorStatus } from "@asym/database/load-failure";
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
import { ShieldAlert } from "lucide-react";
import { useId, useState } from "react";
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
  onClose,
}: {
  review: EmergencyReview;
  onClose: () => void;
}) {
  const save = useReviewEmergencyAccess(review.id);
  const [read, setRead] = useState<EmergencyReview | null>(review);

  const submit = async (note: string) => {
    const seen = read ?? review;
    setRead(seen);

    try {
      await save.mutateAsync(
        seen.taken_over === null
          ? { note }
          : { note, sawTakeOver: seen.taken_over },
      );
    } catch (error) {
      if (readErrorStatus(error) === 409) {
        setRead(null);
      }

      throw error;
    }

    toast.success("Review saved");
  };

  return (
    <CareTextDialog
      title={`Review emergency access by ${review.person_name}`}
      label="What did you find or do?"
      hint="Your note is kept with your name and the time."
      problemWith={(note) => problemIn(emergencyReviewSchema, { note })}
      failure="Your review may not be saved. Your note is kept; try again."
      submit="Mark as reviewed"
      submitting="Saving…"
      onSubmit={submit}
      onClose={onClose}
    >
      <div className="flex flex-col gap-2">
        <p>
          Check that the access was needed. One review is enough, and then this
          item goes away for everybody.
        </p>
        {review.taken_over ? <p>{TOOK_OVER}</p> : null}
      </div>
    </CareTextDialog>
  );
}

function ReviewItem({ review }: { review: EmergencyReview }) {
  const { formatDateTime } = useLocaleFormat();
  const [open, setOpen] = useState(false);

  const moment = (value: string) =>
    formatDateTime(value, { dateStyle: "medium", timeStyle: "short" });

  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <p className="font-medium wrap-anywhere">{review.person_name}</p>
      <p className="text-muted-foreground">
        {moment(review.started_at)} – {moment(review.ends_at)}
      </p>
      <p className="whitespace-pre-line wrap-anywhere">{review.reason}</p>
      {review.taken_over ? <p>{TOOK_OVER}</p> : null}
      {review.case_id === null ? null : (
        <p>
          <Link
            className="underline wrap-anywhere"
            href={sealedCaseHref(review.case_id)}
          >
            {review.case_purpose}
          </Link>
        </p>
      )}
      <div>
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          Review <span className="sr-only">access by {review.person_name}</span>
        </Button>
      </div>
      {open ? (
        <ReviewDialog review={review} onClose={() => setOpen(false)} />
      ) : null}
    </li>
  );
}

export function EmergencyReviews({ caseId }: { caseId?: string }) {
  const headingId = useId();
  const query = useEmergencyReviews({ polled: caseId === undefined });

  const reviews = (query.data?.reviews ?? []).filter(
    (review) => caseId === undefined || review.case_id === caseId,
  );

  return (
    <>
      {query.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn’t load the reviews</AlertTitle>
          <AlertDescription>
            <p>
              There may be emergency access to sealed cases for you to review.
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                query.refetch().catch(globalThis.reportError);
              }}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {reviews.length > 0 ? (
        <section aria-labelledby={headingId}>
          <Card>
            <CardHeader>
              <CardTitle>
                <h2 id={headingId}>Emergency access to review</h2>
              </CardTitle>
              <CardDescription>
                Somebody used emergency access to sealed cases. Read why, and
                ask them if you need to.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="flex flex-col gap-3">
                {reviews.map((review) => (
                  <ReviewItem key={review.id} review={review} />
                ))}
              </ul>
            </CardContent>
          </Card>
        </section>
      ) : null}
    </>
  );
}
