"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { ResourceContent } from "@asym/missionary/components/resource-content";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { FieldLegend, FieldSet } from "@asym/ui/components/shadcn/field";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@asym/ui/components/shadcn/tabs";
import { focusOn, pageHeading, useFocusHandoff } from "@asym/ui/hooks";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ArrowLeft } from "lucide-react";
import { useParams } from "next/navigation";
import { useId, useState } from "react";

import { runDetached } from "../../../_lib/route-guards";
import { Moment, useWarnBeforeUnload } from "../../editor-parts";
import { isNoAccess } from "../../starting-guide/guide-api";
import {
  RESOURCES_QUERY_KEY,
  isLinkRefused,
  loadResource,
  standingElsewhere,
} from "../library-api";
import { LoadProblem, NoAccess, StandingBadges } from "../library-parts";
import { isTooLong, publishBlock, sameResource } from "../resource-draft";
import { CheckedStatement, ResourceForm } from "./resource-form";
import { useResourceCommands } from "./use-resource-commands";
import type { ResourceRequest } from "./use-resource-commands";

import { useStudioDirtyState } from "@/components/studio/shell-navigation-guard";
import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import type {
  ResourceDraft,
  ResourceStanding,
  StaffResourceAnswer,
} from "@asym/api/resource-library/answer";

const PUBLISH: Record<ResourceStanding["state"], string> = {
  unpublished: "Publish",
  published: "Publish changes",
  withdrawn: "Publish again",
};

const MEANING: Record<ResourceStanding["state"], string> = {
  unpublished: "Missionaries don’t see it yet.",
  published: "Missionaries can find it under Resources.",
  withdrawn: "Missionaries can’t find or open it. Your text is kept here.",
};

const FAILED: Record<ResourceRequest["kind"], string> = {
  save: "The draft wasn’t saved",
  publish: "The resource wasn’t published",
  withdraw: "The resource wasn’t withdrawn",
};

function Standing({ standing }: { standing: ResourceStanding }) {
  return (
    <div className="flex flex-col gap-2">
      <StandingBadges standing={standing} />
      <p className="text-sm text-muted-foreground">
        {MEANING[standing.state]}
        {standing.publishedAt ? (
          <>
            {" "}
            Published <Moment at={standing.publishedAt} />.
          </>
        ) : null}
        {standing.withdrawnAt ? (
          <>
            {" "}
            Withdrawn <Moment at={standing.withdrawnAt} />.
          </>
        ) : null}
      </p>
    </div>
  );
}

const linkHint = (typed: string, saved: string) => {
  if (!typed.trim()) {
    return "";
  }

  return typed === saved
    ? " Open the link to check where it goes."
    : " Save the draft to check where its link goes.";
};

function Preview({
  resource,
  savedLink,
}: {
  resource: ResourceDraft;
  savedLink: string;
}) {
  const link = resource.link === savedLink ? savedLink : "";

  return (
    <section
      aria-label="Preview"
      className="flex flex-col gap-5 rounded-lg border border-border p-4 sm:p-6"
    >
      <div className="flex flex-col gap-1">
        <Badge variant="outline">Preview</Badge>
        <p className="text-sm text-muted-foreground">
          This is how it will read.{linkHint(resource.link, savedLink)}
        </p>
      </div>
      <h2 className="text-2xl font-semibold tracking-tight wrap-anywhere">
        {resource.title.trim() || "No title yet"}
      </h2>
      <ResourceContent resource={{ ...resource, link }} />
    </section>
  );
}

function ChangedElsewhere({
  saveUnconfirmed,
  busy,
  onLoadLatest,
}: {
  saveUnconfirmed: boolean;
  busy: boolean;
  onLoadLatest: () => void;
}) {
  return (
    <Alert variant="warning">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {saveUnconfirmed
          ? "Your last save isn’t confirmed"
          : "The resource was changed somewhere else"}
      </AlertTitle>
      <AlertDescription>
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

const NOT_CONFIRMED = { revision: -1, accessible: false, sharing: false };

function ResourceEditor({
  resourceId,
  answer,
  onLoadLatest,
}: {
  resourceId: string;
  answer: StaffResourceAnswer;
  onLoadLatest: () => void;
}) {
  const reasonId = useId();
  const withdrawId = useId();

  const {
    standing,
    saved,
    content,
    setContent,
    said,
    changedElsewhere,
    saveUnconfirmed,
    failed,
    pending,
    send,
  } = useResourceCommands(resourceId, answer);

  const [ticked, setTicked] = useState(NOT_CONFIRMED);
  const [refusedLink, setRefusedLink] = useState(content.link);

  const confirmed =
    ticked.revision === standing.revision ? ticked : NOT_CONFIRMED;

  const unsaved = saveUnconfirmed || !sameResource(content, saved);
  const outdated = changedElsewhere && !saveUnconfirmed;

  const unready = outdated
    ? "Load the newer version before you save or publish."
    : publishBlock(standing, saved, unsaved);

  const blocked =
    unready ??
    (confirmed.accessible && confirmed.sharing
      ? null
      : "Confirm both statements before you publish.");

  const refusedAsStale = standingElsewhere(failed?.error ?? null) !== null;

  const linkProblem =
    isLinkRefused(failed?.error ?? null) && content.link === refusedLink
      ? failed?.error.message
      : undefined;

  const tick = (statement: Partial<typeof NOT_CONFIRMED>) =>
    setTicked({ ...confirmed, ...statement, revision: standing.revision });

  useWarnBeforeUnload(unsaved);
  useStudioDirtyState(unsaved);

  return (
    <>
      <Standing standing={standing} />
      <Tabs defaultValue="write">
        <TabsList>
          <TabsTrigger value="write">Write</TabsTrigger>
          <TabsTrigger value="preview">Preview</TabsTrigger>
        </TabsList>
        <TabsContent value="write">
          <ResourceForm
            resource={content}
            linkProblem={linkProblem}
            onChange={setContent}
          />
        </TabsContent>
        <TabsContent value="preview">
          <Preview resource={content} savedLink={saved.link} />
        </TabsContent>
      </Tabs>
      <div className="flex flex-col gap-4 border-t border-border pt-6">
        {changedElsewhere ? (
          <ChangedElsewhere
            saveUnconfirmed={saveUnconfirmed}
            busy={pending !== null}
            onLoadLatest={onLoadLatest}
          />
        ) : null}
        {failed && !refusedAsStale ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertTitle>
              {isUnknownOutcome(failed.error)
                ? "The change isn’t confirmed"
                : FAILED[failed.kind]}
            </AlertTitle>
            <AlertDescription>{failed.error.message}</AlertDescription>
          </Alert>
        ) : null}
        {unready ? null : (
          <FieldSet>
            <FieldLegend>Before you publish</FieldLegend>
            <CheckedStatement
              checked={confirmed.accessible}
              onChange={(accessible) => tick({ accessible })}
            >
              I opened this link. It can be used with a keyboard and a screen
              reader, and any video or audio has captions or a transcript.
            </CheckedStatement>
            <CheckedStatement
              checked={confirmed.sharing}
              onChange={(sharing) => tick({ sharing })}
            >
              Our organization may share this with missionaries.
            </CheckedStatement>
          </FieldSet>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            size="multiline"
            variant={unsaved ? "default" : "outline"}
            aria-describedby={outdated ? reasonId : undefined}
            disabled={
              !unsaved || outdated || isTooLong(content) || pending !== null
            }
            focusableWhenDisabled
            onClick={() => {
              setRefusedLink(content.link);
              send("save");
            }}
          >
            {pending === "save" ? "Saving…" : "Save draft"}
          </Button>
          <Button
            size="multiline"
            variant={unsaved ? "outline" : "default"}
            aria-describedby={blocked ? reasonId : undefined}
            disabled={blocked !== null || pending !== null}
            focusableWhenDisabled
            onClick={() => send("publish")}
          >
            {pending === "publish" ? "Publishing…" : PUBLISH[standing.state]}
          </Button>
          {standing.state === "unpublished" ? null : (
            <Button
              size="multiline"
              variant="outline"
              aria-describedby={withdrawId}
              disabled={standing.state !== "published" || pending !== null}
              focusableWhenDisabled
              onClick={() => send("withdraw")}
            >
              {pending === "withdraw" ? "Withdrawing…" : "Withdraw"}
            </Button>
          )}
        </div>
        {blocked ? (
          <p id={reasonId} className="text-sm text-muted-foreground">
            {blocked}
          </p>
        ) : null}
        {standing.state === "unpublished" ? null : (
          <p id={withdrawId} className="text-sm text-muted-foreground">
            Withdraw takes a resource out of missionaries’ Resources. Core can’t
            remove the page from the other site or take back an address somebody
            already has.
          </p>
        )}
        <p role="status" className="min-h-5 text-sm font-medium">
          {said}
        </p>
      </div>
    </>
  );
}

function Resource() {
  const { resourceId } = useParams<{ resourceId: string }>();
  const replacedEditor = useFocusHandoff((from) => focusOn(pageHeading(from)));

  const resource = useQuery({
    queryKey: [...RESOURCES_QUERY_KEY, "one", resourceId],
    queryFn: ({ signal }) => loadResource(resourceId, signal),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  if (isNoAccess(resource.error)) {
    return <NoAccess />;
  }

  return (
    <PageShell
      title="Resource"
      description="Write what it helps with, check the link and publish it. Core keeps the address only: it never opens or copies the page."
      density="compact"
      breadcrumbs={
        <ButtonLink
          variant="ghost"
          size="multiline"
          render={<Link href="/settings/resource-library" />}
        >
          <ArrowLeft aria-hidden="true" />
          Resource library
        </ButtonLink>
      }
    >
      <div className="flex max-w-3xl flex-col gap-6">
        <LoadProblem load={resource} title="The resource couldn’t load" />
        {resource.data ? (
          <div
            key={resource.dataUpdatedAt}
            ref={replacedEditor}
            className="flex flex-col gap-6"
          >
            <ResourceEditor
              resourceId={resourceId}
              answer={resource.data}
              onLoadLatest={() => runDetached(resource.refetch())}
            />
          </div>
        ) : null}
        {resource.isPending ? (
          <Skeleton aria-busy="true" className="h-96 rounded-lg" />
        ) : null}
      </div>
    </PageShell>
  );
}

export default function ResourcePage() {
  const { capabilities } = useMC();

  return capabilities.includes("workspace_resources.manage") ? (
    <Resource />
  ) : (
    <NoAccess />
  );
}
