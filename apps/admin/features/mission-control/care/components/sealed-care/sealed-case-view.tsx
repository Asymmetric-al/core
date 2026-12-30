"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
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
import type { SealedCareCase } from "@asym/database/sealed-care";
import { UnsavedNote } from "@/features/mission-control/unsaved-note";
import { LockKeyhole } from "lucide-react";
import { useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import {
  isSealedCareRefused,
  useAddSealedCareEntry,
  useMemberCareDetailQuery,
  useSealedCareCase,
  useSetSealedCaseClosed,
  useTakeOverSealedCase,
} from "../../hooks/use-care";
import { careProfileHref } from "../care-display";
import {
  CareNoAccessState,
  isCareAccessDeniedError,
} from "../care-no-access-state";
import { CaseFiles } from "./case-files";
import { CaseIntakes } from "./case-intakes";
import { CaseLog } from "./case-log";
import { CaseNotes, EMPTY_DRAFT } from "./case-notes";
import type { NoteDraft } from "./case-notes";
import { CasePeople } from "./case-people";
import { EmergencyAccessBanner, EmergencyReviews } from "./emergency-access";
import { runChange } from "./run-change";
import { useEmergencyClock } from "./use-emergency-clock";

const TITLE = "Sealed case";

function CaseUnavailable() {
  return (
    <PageShell title={TITLE} density="compact">
      <div className="rounded-xl border">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LockKeyhole aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>This case is not available</EmptyTitle>
            <EmptyDescription>
              The link may be wrong, or you can’t open this case now.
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

function CaseActions({ sealed }: { sealed: SealedCareCase }) {
  const close = useSetSealedCaseClosed(sealed.id);
  const closed = sealed.closed_at !== null;

  return sealed.standing === "lead" && (closed || !sealed.awaits_review) ? (
    <Button
      variant="outline"
      size="sm"
      disabled={close.isPending}
      onClick={() => {
        runChange(() => close.mutateAsync(!closed), {
          done: closed ? "Case reopened" : "Case closed",
          failure: "The case may not have changed. Try again.",
        }).catch(globalThis.reportError);
      }}
    >
      {closed ? "Reopen case" : "Close case"}
    </Button>
  ) : null;
}

function TakeOver({ caseId }: { caseId: string }) {
  const takeOver = useTakeOverSealedCase();

  return (
    <Alert>
      <AlertTitle>Nobody leads this case now</AlertTitle>
      <AlertDescription>
        <p>
          You can become its lead, so that care goes on. You then stay on the
          case after your emergency access ends. Before you can change who is on
          the case or close it, somebody else reviews your access.
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={takeOver.isPending}
          onClick={() => {
            runChange(() => takeOver.mutateAsync(caseId), {
              done: "You now lead this case",
              failure: "You may not have taken over the case. Try again.",
            }).catch(globalThis.reportError);
          }}
        >
          {takeOver.isPending ? "Taking over…" : "Take over this case"}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function CaseFacts({ sealed }: { sealed: SealedCareCase }) {
  const { formatDateTime } = useLocaleFormat();
  const worker = useMemberCareDetailQuery(sealed.personnel_id).data?.personnel;

  const date = (value: string) =>
    formatDateTime(value, { dateStyle: "medium" });

  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-base font-medium wrap-anywhere">
          {sealed.purpose}
        </span>
        {sealed.closed_at ? (
          <Badge variant="outline">Closed {date(sealed.closed_at)}</Badge>
        ) : null}
      </p>
      <p className="text-muted-foreground">
        About{" "}
        <Link
          className="text-foreground underline"
          href={careProfileHref(sealed.personnel_id)}
        >
          {worker && !worker.nameMissing ? worker.name : "this worker"}
        </Link>{" "}
        · Started {date(sealed.created_at)}
      </p>
    </div>
  );
}

const canWriteIn = (sealed: SealedCareCase) =>
  sealed.standing !== "emergency" && sealed.closed_at === null;

function CaseContent({
  query,
  add,
  draft,
  onDraft,
}: {
  query: ReturnType<typeof useSealedCareCase>;
  add: ReturnType<typeof useAddSealedCareEntry>;
  draft: NoteDraft;
  onDraft: Dispatch<SetStateAction<NoteDraft>>;
}) {
  const pages = query.data?.pages ?? [];
  const sealed = pages[0];

  const clock = useEmergencyClock(
    sealed?.standing === "emergency"
      ? (sealed.emergency?.expires_at ?? null)
      : null,
    sealed?.id,
  );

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

  if (isSealedCareRefused(query.error) || clock.over) {
    return <CaseUnavailable />;
  }

  if (!sealed) {
    return (
      <PageShell title={TITLE} density="compact">
        <Alert variant="destructive">
          <AlertTitle>Couldn’t load this case</AlertTitle>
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

  const emergencyOnly = sealed.standing === "emergency";

  return (
    <PageShell
      title={TITLE}
      density="compact"
      actions={<CaseActions sealed={sealed} />}
    >
      <div className="flex flex-col gap-6">
        {emergencyOnly && sealed.emergency ? (
          <EmergencyAccessBanner emergency={sealed.emergency} />
        ) : null}
        {sealed.can_take_over ? <TakeOver caseId={sealed.id} /> : null}
        <CaseFacts sealed={sealed} />
        {emergencyOnly ? null : <EmergencyReviews caseId={sealed.id} />}
        <div className="grid items-start gap-6 xl:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-6 xl:col-start-3 xl:row-start-1">
            <CasePeople sealed={sealed} />
            {sealed.standing === "lead" ? <CaseLog caseId={sealed.id} /> : null}
          </div>
          <div className="flex min-w-0 flex-col gap-6 xl:col-span-2 xl:col-start-1 xl:row-start-1">
            <CaseIntakes caseId={sealed.id} />
            <CaseFiles caseId={sealed.id} canAdd={canWriteIn(sealed)} />
            <CaseNotes
              add={add}
              entries={pages.flatMap((page) => page.entries)}
              canWrite={canWriteIn(sealed)}
              draft={draft}
              onDraft={onDraft}
              more={{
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
      </div>
    </PageShell>
  );
}

export function SealedCaseView({ caseId }: { caseId: string }) {
  const query = useSealedCareCase(caseId);
  const sealed = query.data?.pages[0];
  const add = useAddSealedCareEntry(caseId);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const kept = draft.content.trim() !== "" && !(sealed && canWriteIn(sealed));

  return (
    <>
      {kept ? (
        <div className="px-4 pt-4 sm:px-6 sm:pt-6 lg:px-7">
          <UnsavedNote
            text={draft.content}
            reason={
              sealed?.closed_at
                ? "This case is closed, so your text can’t be saved here."
                : "You can’t write in this case now, so your text can’t be saved here."
            }
            onDismiss={() => {
              add.forget();
              setDraft(EMPTY_DRAFT);
            }}
          />
        </div>
      ) : null}
      <CaseContent query={query} add={add} draft={draft} onDraft={setDraft} />
    </>
  );
}
