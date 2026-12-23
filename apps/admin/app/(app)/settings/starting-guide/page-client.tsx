"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { useMC } from "@asym/lib/mission-control/context";
import { StartingGuideContent } from "@asym/missionary/components/starting-guide-content";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { UnsavedChangesGuard } from "@asym/ui/components/primitives/unsaved-changes-guard";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@asym/ui/components/shadcn/tabs";
import {
  focusOn,
  pageHeading,
  useFocusHandoff,
  useLoadRetry,
} from "@asym/ui/hooks";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";
import {
  STARTING_GUIDE_QUERY_KEY,
  isNoAccess,
  loadStartingGuide,
  staleStanding,
} from "./guide-api";
import {
  contentOf,
  isTooLong,
  missingToOffer,
  sameContent,
  startEditing,
} from "./guide-draft";
import { GuideForm } from "./guide-form";
import { useGuideCommands } from "./use-guide-commands";
import type { GuideRequest } from "./use-guide-commands";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import type {
  GuideContent,
  GuideStanding,
  StaffGuideAnswer,
} from "@asym/api/starting-guide/answer";

const STATES: Record<
  GuideStanding["state"],
  { label: string; meaning: string; publish: string }
> = {
  not_offered: {
    label: "Not offered",
    meaning: "Missionaries don’t see a guide yet.",
    publish: "Publish",
  },
  available: {
    label: "Available",
    meaning: "Missionaries can read it under Resources.",
    publish: "Publish changes",
  },
  disabled: {
    label: "Disabled",
    meaning: "Missionaries can’t see it. Your text is kept here.",
    publish: "Offer again",
  },
};

const FAILED: Record<GuideRequest["kind"], string> = {
  save: "The draft wasn’t saved",
  publish: "The guide wasn’t published",
  disable: "The guide wasn’t disabled",
};

const TIME_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
};

function Moment({ at }: { at: string }) {
  const { formatDateTime } = useLocaleFormat();

  return <time dateTime={at}>{formatDateTime(at, TIME_FORMAT)}</time>;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <PageShell
      title="Starting guide"
      description="Write one short guide for your missionaries. They find it under Resources, as Getting started. Leave out private details and material you may not share."
      density="compact"
    >
      <div className="flex max-w-3xl flex-col gap-6">{children}</div>
    </PageShell>
  );
}

function NoAccess() {
  return (
    <Shell>
      <Alert role="note">
        <AlertTitle>No access to the starting guide</AlertTitle>
        <AlertDescription>
          <p>Ask an administrator of this organization to change the guide.</p>
          <div className="pt-2">
            <ButtonLink variant="outline" render={<Link href="/settings" />}>
              Go to Administration
            </ButtonLink>
          </div>
        </AlertDescription>
      </Alert>
    </Shell>
  );
}

function useWarnBeforeUnload(when: boolean) {
  useEffect(() => {
    if (!when) {
      return () => undefined;
    }

    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);

    return () => window.removeEventListener("beforeunload", warn);
  }, [when]);
}

function Standing({ standing }: { standing: GuideStanding }) {
  const { label, meaning } = STATES[standing.state];
  const waiting = standing.unpublishedChanges && standing.draftSavedAt !== null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={standing.state === "available" ? "default" : "outline"}>
          {label}
        </Badge>
        {waiting ? <Badge variant="outline">Unpublished changes</Badge> : null}
      </div>
      <p className="text-sm text-muted-foreground">
        {meaning}
        {standing.publishedAt ? (
          <>
            {" "}
            Published <Moment at={standing.publishedAt} />.
          </>
        ) : null}
        {standing.disabledAt ? (
          <>
            {" "}
            Disabled <Moment at={standing.disabledAt} />.
          </>
        ) : null}
      </p>
    </div>
  );
}

function Preview({ guide }: { guide: GuideContent }) {
  return (
    <section
      aria-label="Preview"
      className="flex flex-col gap-5 rounded-lg border border-border p-4 sm:p-6"
    >
      <div className="flex flex-col gap-1">
        <Badge variant="outline">Preview</Badge>
        <p className="text-sm text-muted-foreground">
          This is how it will read. Missionaries see it only after you publish.
        </p>
      </div>
      <h3 className="text-2xl font-semibold tracking-tight wrap-anywhere">
        {guide.title.trim() || "No title yet"}
      </h3>
      <StartingGuideContent
        headings="h4"
        guide={{
          introduction: guide.introduction,
          suggestions: guide.suggestions.map(({ heading, advice }) => ({
            heading: heading.trim() ? heading : "No heading yet",
            advice: advice.trim() ? advice : "No advice yet",
          })),
        }}
      />
    </section>
  );
}

function publishBlock(
  standing: GuideStanding,
  saved: GuideContent,
  unsaved: boolean,
) {
  if (unsaved) {
    return "Save your draft before you publish.";
  }

  if (standing.state === "available" && !standing.unpublishedChanges) {
    return "Missionaries already see this version.";
  }

  return missingToOffer(saved);
}

function ChangedElsewhere({
  disableRefused,
  offered,
  saveUnconfirmed,
  busy,
  onLoadLatest,
}: {
  disableRefused: boolean;
  offered: boolean;
  saveUnconfirmed: boolean;
  busy: boolean;
  onLoadLatest: () => void;
}) {
  const refusedDisable = offered
    ? "A newer version was published since. Press Disable again to stop offering it."
    : "The guide is already disabled.";

  return (
    <Alert variant="warning">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {saveUnconfirmed
          ? "Your last save isn’t confirmed"
          : "The guide was changed somewhere else"}
      </AlertTitle>
      <AlertDescription>
        {disableRefused ? <p>{refusedDisable}</p> : null}
        {saveUnconfirmed ? (
          <p>
            What you typed is still on this page. Press Save draft to find out
            whether it was saved.
          </p>
        ) : (
          <>
            <p>
              Nothing here was saved over it. What you typed is still on this
              page: copy anything you want to keep, because loading the newer
              version replaces it.
            </p>
            <Button
              variant="outline"
              size="multiline"
              disabled={busy}
              focusableWhenDisabled
              onClick={onLoadLatest}
            >
              Load the newer version
            </Button>
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}

function CommandProblem({
  error,
  kind,
}: {
  error: Error;
  kind: GuideRequest["kind"];
}) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {isUnknownOutcome(error) ? "The change isn’t confirmed" : FAILED[kind]}
      </AlertTitle>
      <AlertDescription>{error.message}</AlertDescription>
    </Alert>
  );
}

function GuideEditor({
  answer,
  onLoadLatest,
}: {
  answer: StaffGuideAnswer;
  onLoadLatest: () => void;
}) {
  const reasonId = useId();

  const {
    standing,
    saved,
    said,
    changedElsewhere,
    saveUnconfirmed,
    failed,
    pending,
    send,
  } = useGuideCommands(answer);

  const [guide, setGuide] = useState(() => startEditing(saved));
  const content = contentOf(guide);
  const unsaved = saveUnconfirmed || !sameContent(content, saved);
  const outdated = changedElsewhere && !saveUnconfirmed;

  const blocked = outdated
    ? "Load the newer version before you save or publish."
    : publishBlock(standing, saved, unsaved);

  const refusedAsStale = staleStanding(failed?.error ?? null) !== null;
  const { releaseNumber } = standing;

  useWarnBeforeUnload(unsaved);

  return (
    <>
      <UnsavedChangesGuard when={unsaved} />
      <Standing standing={standing} />
      <Tabs defaultValue="write">
        <TabsList>
          <TabsTrigger value="write">Write</TabsTrigger>
          <TabsTrigger value="preview">Preview</TabsTrigger>
        </TabsList>
        <TabsContent value="write">
          <GuideForm guide={guide} onChange={setGuide} />
        </TabsContent>
        <TabsContent value="preview">
          <Preview guide={content} />
        </TabsContent>
      </Tabs>
      <div className="flex flex-col gap-3 border-t border-border pt-6">
        {changedElsewhere ? (
          <ChangedElsewhere
            disableRefused={refusedAsStale && failed?.kind === "disable"}
            offered={releaseNumber !== null}
            saveUnconfirmed={saveUnconfirmed}
            busy={pending !== null}
            onLoadLatest={onLoadLatest}
          />
        ) : null}
        {failed && !refusedAsStale ? <CommandProblem {...failed} /> : null}
        <div className="flex flex-wrap gap-2">
          <Button
            size="multiline"
            variant={unsaved ? "default" : "outline"}
            aria-describedby={outdated ? reasonId : undefined}
            disabled={
              !unsaved || outdated || isTooLong(content) || pending !== null
            }
            focusableWhenDisabled
            onClick={() => send({ kind: "save", draft: content })}
          >
            {pending === "save" ? "Saving…" : "Save draft"}
          </Button>
          <Button
            size="multiline"
            variant={unsaved ? "outline" : "default"}
            aria-describedby={blocked ? reasonId : undefined}
            disabled={blocked !== null || pending !== null}
            focusableWhenDisabled
            onClick={() => send({ kind: "publish" })}
          >
            {pending === "publish"
              ? "Publishing…"
              : STATES[standing.state].publish}
          </Button>
          {releaseNumber === null ? null : (
            <Button
              size="multiline"
              variant="outline"
              disabled={pending !== null}
              focusableWhenDisabled
              onClick={() => send({ kind: "disable", releaseNumber })}
            >
              {pending === "disable" ? "Disabling…" : "Disable"}
            </Button>
          )}
        </div>
        {blocked ? (
          <p id={reasonId} className="text-sm text-muted-foreground">
            {blocked}
          </p>
        ) : null}
        <p role="status" className="min-h-5 text-sm font-medium">
          {said}
        </p>
      </div>
    </>
  );
}

function StartingGuide() {
  const retryButton = useRef<HTMLButtonElement>(null);

  const replacedEditor = useFocusHandoff((from) => focusOn(pageHeading(from)));

  const guide = useQuery({
    queryKey: STARTING_GUIDE_QUERY_KEY,
    queryFn: ({ signal }) => loadStartingGuide(signal),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const { failureView, ...loadRetry } = useLoadRetry({
    retryRef: retryButton,
    error: guide.error,
    loading: guide.isFetching,
    onRetry: guide.refetch,
    landing: pageHeading,
  });

  if (isNoAccess(guide.error)) {
    return <NoAccess />;
  }

  return (
    <Shell>
      {loadRetry.error ? (
        <div ref={failureView}>
          <Alert key={loadRetry.failedRetries} variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertTitle>The starting guide couldn’t load</AlertTitle>
            <AlertDescription>
              <p>Check your connection and try again.</p>
              <Button
                ref={retryButton}
                variant="outline"
                size="multiline"
                disabled={loadRetry.retrying}
                focusableWhenDisabled
                onClick={loadRetry.retry}
              >
                {loadRetry.retrying ? "Trying again…" : "Try again"}
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      {guide.data ? (
        <div
          key={guide.dataUpdatedAt}
          ref={replacedEditor}
          className="flex flex-col gap-6"
        >
          <GuideEditor
            answer={guide.data}
            onLoadLatest={() => runDetached(guide.refetch())}
          />
        </div>
      ) : null}
      {guide.isPending && !loadRetry.error ? (
        <div className="flex flex-col gap-6" aria-busy="true">
          <Skeleton className="h-12 rounded-lg" />
          <Skeleton className="h-96 rounded-lg" />
        </div>
      ) : null}
    </Shell>
  );
}

export default function StartingGuidePage() {
  const { capabilities } = useMC();

  return capabilities.includes("workspace_guide.manage") ? (
    <StartingGuide />
  ) : (
    <NoAccess />
  );
}
