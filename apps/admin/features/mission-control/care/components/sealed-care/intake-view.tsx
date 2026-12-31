"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import type { SealedCareIntake } from "@asym/database/sealed-care";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { LockKeyhole, ShieldAlert } from "lucide-react";
import { useState } from "react";

import {
  isSealedCareRefused,
  useSealedCareIntake,
  useSetSealedCareIntakeClosed,
} from "../../hooks/use-care";
import {
  CareNoAccessState,
  isCareAccessDeniedError,
} from "../care-no-access-state";
import { CaseCard } from "./case-card";
import { IntakeMessages } from "./intake-messages";
import { runChange } from "./run-change";
import { sealedCaseHref } from "./sealed-care-words";
import { StartIntakeCaseDialog } from "./start-intake-case";
import { useEmergencyClock } from "./use-emergency-clock";

const TITLE = "Conversation from Support";

function IntakeUnavailable() {
  return (
    <PageShell title={TITLE} density="compact">
      <div className="rounded-xl border">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LockKeyhole aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>This conversation is not available</EmptyTitle>
            <EmptyDescription>
              The link may be wrong, or you can’t open this conversation now.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <ButtonLink variant="outline" render={<Link href="/care" />}>
              Go to Member Care
            </ButtonLink>
          </EmptyContent>
        </Empty>
      </div>
    </PageShell>
  );
}

function IntakeActions({ intake }: { intake: SealedCareIntake }) {
  const close = useSetSealedCareIntakeClosed(intake.id);
  const [starting, setStarting] = useState(false);
  const closed = intake.closed_at !== null;

  if (intake.standing !== "receiver") {
    return null;
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={close.isPending}
        onClick={() => {
          runChange(() => close.mutateAsync(!closed), {
            done: closed ? "Conversation reopened" : "Conversation closed",
            failure: "The conversation may not have changed. Try again.",
          }).catch(globalThis.reportError);
        }}
      >
        {closed ? "Reopen conversation" : "Close conversation"}
      </Button>
      {closed ? null : (
        <Button size="sm" onClick={() => setStarting(true)}>
          Start a sealed case
        </Button>
      )}
      {starting ? (
        <StartIntakeCaseDialog
          intakeId={intake.id}
          onClose={() => setStarting(false)}
        />
      ) : null}
    </>
  );
}

function intakeSender({
  sender_name: name,
  sender_email: email,
}: SealedCareIntake) {
  if (!email) {
    return name ?? "somebody who gave no name";
  }

  return name ? `${name} (${email})` : email;
}

function RequestFacts({
  request,
}: {
  request: NonNullable<SealedCareIntake["request"]>;
}) {
  const { formatDate, formatDateTime } = useLocaleFormat();

  const how =
    request.channel === "phone" ? "Asked by phone" : "Asked in person";

  let when = "";

  if (request.received_at) {
    when = ` on ${formatDateTime(request.received_at, { dateStyle: "medium", timeStyle: "short" })}`;
  } else if (request.received_on) {
    when = ` on ${formatDate(request.received_on, { dateStyle: "medium" })}`;
  }

  return (
    <>
      <p className="text-muted-foreground wrap-anywhere">
        {how}
        {when} · Recorded in Support Hub on{" "}
        {formatDateTime(request.recorded_at, { dateStyle: "medium" })}
      </p>
      <p className="wrap-anywhere">
        How to reach them: {request.callback ?? "not recorded"}
      </p>
    </>
  );
}

function IntakeFacts({ intake }: { intake: SealedCareIntake }) {
  const { formatDateTime } = useLocaleFormat();

  const date = (value: string) =>
    formatDateTime(value, { dateStyle: "medium" });

  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-base font-medium wrap-anywhere">
          {intake.subject || "No subject"}
        </span>
        {intake.closed_at ? (
          <Badge variant="outline">Closed {date(intake.closed_at)}</Badge>
        ) : null}
      </p>
      <p className="text-muted-foreground wrap-anywhere">
        From {intakeSender(intake)} ·{" "}
        {intake.source === "email"
          ? `Received on ${date(intake.transferred_at)}`
          : `Handed over by ${intake.transferred_by_name} on ${date(intake.transferred_at)}`}
      </p>
      {intake.source === "email" ? (
        <p className="text-muted-foreground">
          This email may belong to a sealed conversation, so it went directly to
          Member Care.
        </p>
      ) : null}
      {intake.request ? <RequestFacts request={intake.request} /> : null}
      {intake.case ? (
        <p className="text-muted-foreground wrap-anywhere">
          Part of the sealed case{" "}
          <Link
            className="text-foreground underline"
            href={sealedCaseHref(intake.case.id)}
          >
            {intake.case.purpose}
          </Link>
        </p>
      ) : null}
    </div>
  );
}

function Reader({ person }: { person: SealedCareIntake["people"][number] }) {
  const clock = useEmergencyClock(person.until);

  return clock.over ? null : (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <span className="wrap-anywhere">
        {person.name}
        {person.is_you ? " (you)" : null}
      </span>
      {person.until === null ? null : (
        <Badge variant="warning">Emergency access · {clock.label}</Badge>
      )}
    </li>
  );
}

function IntakePeople({ intake }: { intake: SealedCareIntake }) {
  return (
    <CaseCard
      title="Who can see this"
      description={
        intake.case
          ? "Only the people on its sealed case can open this conversation, unless somebody uses emergency access. Each opening is on record."
          : "The people who receive conversations from Support. Nobody else can open this, administrators included. Each opening is on record."
      }
    >
      <ul className="flex flex-col gap-3 text-sm">
        {intake.people.map((person) => (
          <Reader key={`${person.user_id}-${person.until}`} person={person} />
        ))}
      </ul>
    </CaseCard>
  );
}

export function SealedIntakeView({ intakeId }: { intakeId: string }) {
  const query = useSealedCareIntake(intakeId);
  const pages = query.data?.pages ?? [];
  const intake = pages.at(-1);

  const emergency = intake?.standing === "emergency";

  const until = emergency
    ? (intake.people.find((person) => person.is_you)?.until ?? null)
    : null;

  const clock = useEmergencyClock(until);

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-6 p-4 sm:p-6 lg:p-7" aria-busy="true">
        <Skeleton className="h-12 w-72" />
        <Skeleton className="h-96 rounded-xl" />
      </div>
    );
  }

  if (isCareAccessDeniedError(query.error)) {
    return <CareNoAccessState title={TITLE} />;
  }

  if (
    isSealedCareRefused(query.error) ||
    clock.over ||
    (emergency && until === null)
  ) {
    return <IntakeUnavailable />;
  }

  if (!intake) {
    return (
      <PageShell title={TITLE} density="compact">
        <Alert variant="destructive">
          <AlertTitle>Couldn’t load this conversation</AlertTitle>
          <AlertDescription>
            <p>Check your connection and try again.</p>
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
      </PageShell>
    );
  }

  return (
    <PageShell
      title={TITLE}
      density="compact"
      actions={<IntakeActions intake={intake} />}
    >
      <div className="flex flex-col gap-6">
        {emergency ? (
          <Alert variant="warning" role="note">
            <ShieldAlert aria-hidden="true" />
            <AlertTitle>Emergency access is on</AlertTitle>
            <AlertDescription>
              <p>{clock.label}</p>
              <p>
                You can read this conversation, not change it. Everything you
                open is on record.
              </p>
            </AlertDescription>
          </Alert>
        ) : null}
        <IntakeFacts intake={intake} />
        <div className="grid items-start gap-6 xl:grid-cols-3">
          <div className="min-w-0 xl:col-start-3 xl:row-start-1">
            <IntakePeople intake={intake} />
          </div>
          <div className="min-w-0 xl:col-span-2 xl:col-start-1 xl:row-start-1">
            <IntakeMessages
              messages={[...pages].reverse().flatMap((page) => page.messages)}
              earlier={{
                has: query.hasNextPage,
                loading: query.isFetchingNextPage,
                failed: query.isFetchNextPageError,
                load: () => {
                  query.fetchNextPage().catch(globalThis.reportError);
                },
              }}
            />
          </div>
        </div>
        {query.isRefetchError ? (
          <DataGridRefreshNotice
            className="px-0"
            error={{
              title: "Couldn’t refresh this conversation",
              message: "This conversation may be out of date.",
              onRetry: () => {
                query
                  .refetch({ cancelRefetch: false })
                  .catch(globalThis.reportError);
              },
            }}
          />
        ) : null}
      </div>
    </PageShell>
  );
}
