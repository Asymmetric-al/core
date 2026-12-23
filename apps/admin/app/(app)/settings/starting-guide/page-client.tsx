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
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";
import {
  STARTING_GUIDE_QUERY_KEY,
  isChangedElsewhere,
  isNoAccess,
  loadStartingGuide,
  sendGuideCommand,
} from "./guide-api";
import type { GuideCommand } from "./guide-api";
import {
  EMPTY_GUIDE,
  contentOf,
  isTooLong,
  missingToOffer,
  sameContent,
  startEditing,
} from "./guide-draft";
import { GuideForm } from "./guide-form";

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

const DONE: Record<GuideCommand["kind"], string> = {
  save: "Draft saved.",
  publish: "Published. Missionaries can read it now.",
  disable: "Disabled. Missionaries no longer see it.",
};

const FAILED: Record<GuideCommand["kind"], string> = {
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
      description="Write one short guide for your missionaries. They find it under Resources, as Getting started."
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

function useGuideCommand(onDone: (command: GuideCommand) => void) {
  const attempt = useRef<{ request: string; id: string } | null>(null);

  return useMutation({
    mutationFn: async (command: GuideCommand) => {
      const request = JSON.stringify(command);

      if (attempt.current?.request !== request) {
        attempt.current = { request, id: crypto.randomUUID() };
      }

      return await sendGuideCommand(command, attempt.current.id);
    },
    onSuccess: (_, command) => {
      attempt.current = null;
      onDone(command);
    },
    onError: (error) => {
      if (!isUnknownOutcome(error)) {
        attempt.current = null;
      }
    },
  });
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
  dirty: boolean,
) {
  if (dirty) {
    return "Save your draft before you publish.";
  }

  if (standing.state === "available" && !standing.unpublishedChanges) {
    return "Missionaries already see this version.";
  }

  return missingToOffer(saved);
}

function CommandProblem({
  error,
  kind,
  onLoadLatest,
}: {
  error: Error;
  kind: GuideCommand["kind"];
  onLoadLatest: () => void;
}) {
  if (isChangedElsewhere(error)) {
    return (
      <Alert variant="warning">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>The guide was changed somewhere else</AlertTitle>
        <AlertDescription>
          <p>
            Nothing here was saved over it. What you typed is still on this
            page: copy anything you want to keep, because loading the newer
            version replaces it.
          </p>
          <Button variant="outline" size="multiline" onClick={onLoadLatest}>
            Load the newer version
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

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
  const [standing, setStanding] = useState(answer.standing);
  const [saved, setSaved] = useState(answer.draft ?? EMPTY_GUIDE);
  const [guide, setGuide] = useState(() => startEditing(saved));
  const [said, setSaid] = useState("");
  const content = contentOf(guide);
  const dirty = !sameContent(content, saved);
  const blocked = publishBlock(standing, saved, dirty);

  const command = useGuideCommand((done) => {
    setSaid(DONE[done.kind]);

    if (done.kind === "save") {
      setSaved(done.draft);
    }
  });

  useWarnBeforeUnload(dirty);

  const send = (next: GuideCommand) => {
    if (command.isPending) {
      return;
    }

    setSaid("");
    command.mutate(next, {
      onSuccess: (changed) => setStanding(changed.standing),
    });
  };

  const { releaseNumber } = standing;
  const pending = command.isPending ? command.variables.kind : null;

  return (
    <>
      <UnsavedChangesGuard when={dirty} />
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
        {command.error ? (
          <CommandProblem
            error={command.error}
            kind={command.variables.kind}
            onLoadLatest={onLoadLatest}
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            size="multiline"
            variant={dirty ? "default" : "outline"}
            disabled={!dirty || isTooLong(content) || pending !== null}
            focusableWhenDisabled
            onClick={() =>
              send({
                kind: "save",
                draft: content,
                expectedRevision: standing.revision,
              })
            }
          >
            {pending === "save" ? "Saving…" : "Save draft"}
          </Button>
          <Button
            size="multiline"
            variant={dirty ? "outline" : "default"}
            aria-describedby={blocked ? reasonId : undefined}
            disabled={blocked !== null || pending !== null}
            focusableWhenDisabled
            onClick={() =>
              send({ kind: "publish", expectedRevision: standing.revision })
            }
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
