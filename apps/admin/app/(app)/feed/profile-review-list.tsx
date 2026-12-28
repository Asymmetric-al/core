"use client";

import { custodyImageSource } from "@asym/database/media-address";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  Avatar,
  AvatarImage,
  AvatarFallback,
} from "@asym/ui/components/shadcn/avatar";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { Empty, EmptyTitle } from "@asym/ui/components/shadcn/empty";
import { useContext, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../_lib/route-guards";

import {
  PublicationPolicyDialog,
  ReasonDialog,
} from "./update-review-controls";
import {
  ModerationNotice,
  useModerationActions,
  useProfileReviews,
  workerLabel,
} from "./use-moderation-feed";
import type {
  ModerationProfile,
  PublicationPolicy,
} from "./use-moderation-feed";
import { WorkerBadges } from "../../../features/mission-control/workers/worker-display";

const states = {
  submitted: "Waiting for review",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
} as const;

function ProfileCard({
  revision,
  page,
  policy,
  canSetPolicy,
  policiesOutdated,
  outdated,
}: {
  revision: ModerationProfile;
  page: number;
  policy: PublicationPolicy["mode"] | undefined;
  canSetPolicy: boolean;
  policiesOutdated: boolean;
  outdated: boolean;
}) {
  const { decideProfile, held } = useModerationActions();
  const { acting, settled } = useContext(ModerationNotice);
  const [pending, setPending] = useState(false);
  const decisionHeld = outdated || pending || held.profile(revision.id);
  const [error, setError] = useState<string | null>(null);
  const workerName = workerLabel(revision);
  const revisionTarget = `${revision.review_state === "approved" ? "approved revision" : "waiting revision"} for ${workerName}`;
  const image = custodyImageSource(`/api/media/${revision.photo_asset_id}`);

  const approve = async () => {
    setPending(true);

    try {
      setError(await decideProfile(revision, "approve"));
    } finally {
      setPending(false);
      settled();
    }
  };

  return (
    <Card data-review-card={revision.id} data-review-page={page}>
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-1 break-words">
            <CardTitle role="heading" aria-level={3}>
              {workerName}
            </CardTitle>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span>{states[revision.review_state]}</span>
              {revision.worker?.public_alias ? (
                <span className="break-words">
                  Public alias:{" "}
                  <strong className="font-medium text-foreground">
                    {revision.worker.public_alias}
                  </strong>
                </span>
              ) : null}
            </div>
          </div>
          {revision.worker ? (
            <WorkerBadges
              worker={{
                securityLevel: revision.worker.security_level,
                securityLevelSource: revision.worker.security_level_source,
                doNotPublish: revision.worker.do_not_publish,
              }}
            />
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-3 rounded-md border border-border/70 bg-muted/30 p-3">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Proposed public profile
          </p>
          {image && (
            <Avatar className="size-16 shrink-0">
              <AvatarImage
                src={image}
                alt={`Proposed profile photo for ${workerName}`}
              />
              <AvatarFallback>
                {(revision.display_name || workerName).slice(0, 1)}
              </AvatarFallback>
            </Avatar>
          )}
          <dl className="space-y-2 text-sm">
            <div>
              <dt className="text-xs font-medium text-muted-foreground">
                Proposed public name
              </dt>
              <dd className="break-words text-foreground">
                {revision.display_name || "None proposed"}
              </dd>
            </div>
            {revision.tagline && (
              <div>
                <dt className="text-xs font-medium text-muted-foreground">
                  Proposed tagline
                </dt>
                <dd className="break-words text-foreground">
                  {revision.tagline}
                </dd>
              </div>
            )}
            {revision.story && (
              <div>
                <dt className="text-xs font-medium text-muted-foreground">
                  Proposed story
                </dt>
                <dd className="whitespace-pre-wrap break-words text-foreground">
                  {revision.story}
                </dd>
              </div>
            )}
          </dl>
        </div>
        <div className="flex flex-wrap gap-2">
          {revision.review_state === "submitted" && (
            <>
              <Button
                size="sm"
                disabled={decisionHeld}
                focusableWhenDisabled
                aria-label={`Approve ${revisionTarget}`}
                onClick={(event) => {
                  acting(event.currentTarget);
                  runDetached(approve());
                }}
              >
                Approve
              </Button>
              <ReasonDialog
                trigger="Reject"
                triggerLabel={`Reject ${revisionTarget}`}
                title={`Reject ${revisionTarget}`}
                description="Give a reason for rejecting this revision."
                submitLabel="Reject revision"
                held={decisionHeld}
                onSubmit={(reason) => decideProfile(revision, "reject", reason)}
              />
            </>
          )}
          {(revision.review_state === "submitted" ||
            revision.review_state === "approved") && (
            <ReasonDialog
              trigger="Withdraw"
              triggerLabel={`Withdraw ${revisionTarget}`}
              title={`Withdraw ${revisionTarget}`}
              description={
                revision.review_state === "approved"
                  ? "Withdrawing this approved revision removes it from public profile reads."
                  : "Withdrawing this waiting revision removes it from the review queue."
              }
              submitLabel="Withdraw revision"
              currentValue={revision.review_state}
              held={decisionHeld}
              onSubmit={(reason) => decideProfile(revision, "withdraw", reason)}
            />
          )}
          {canSetPolicy && policy && (
            <PublicationPolicyDialog
              path="profile"
              ministryAssignmentId={revision.ministry_assignment_id}
              author={workerName}
              mode={policy}
              outdated={outdated || policiesOutdated}
            />
          )}
        </div>
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}

export function ProfileReviewList({
  policies,
  policiesOutdated,
  canSetPolicy,
}: {
  policies: PublicationPolicy[] | undefined;
  policiesOutdated: boolean;
  canSetPolicy: boolean;
}) {
  const [offset, setOffset] = useState(0);

  const { data, loadError, refreshError, retry, failureView } =
    useProfileReviews(offset);

  const hasNext = data && data.revisions.length > 0 && data.hasMore;

  let content: ReactNode;

  if (loadError) {
    content = (
      <Alert ref={failureView} variant="destructive">
        <AlertTitle>Couldn’t load profile revisions.</AlertTitle>
        <AlertDescription>
          <Button variant="outline" size="sm" onClick={retry}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  } else if (data === undefined) {
    content = <div role="status">Loading profile revisions…</div>;
  } else if (data.revisions.length === 0) {
    content = (
      <div role="status">
        <Empty>
          <EmptyTitle>
            {offset > 0
              ? "No profile revisions on this page."
              : "No profile revisions yet."}
          </EmptyTitle>
        </Empty>
      </div>
    );
  } else {
    content = data.revisions.map((revision) => {
      const policy = policies?.find(
        (item) =>
          item.ministry_assignment_id === revision.ministry_assignment_id &&
          item.path === "profile",
      );

      return (
        <ProfileCard
          key={revision.id}
          revision={revision}
          page={offset}
          policy={policies ? (policy?.mode ?? "review") : undefined}
          canSetPolicy={canSetPolicy}
          policiesOutdated={policiesOutdated}
          outdated={Boolean(refreshError)}
        />
      );
    });
  }

  return (
    <section aria-label="Profile revisions" className="space-y-3">
      {refreshError ? (
        <div ref={failureView}>
          <DataGridRefreshNotice
            className="px-0"
            error={{
              title: "Couldn’t refresh profile revisions",
              message:
                "These profile revisions may be out of date. Refresh before making decisions.",
              retryLabel: "Retry profile revisions",
              onRetry: retry,
            }}
          />
        </div>
      ) : null}
      {content}
      {(offset > 0 || hasNext) && (
        <div className="flex flex-wrap gap-2">
          {offset > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setOffset(Math.max(0, offset - 20))}
            >
              Previous
            </Button>
          )}
          {hasNext && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setOffset(offset + 20)}
            >
              Next
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
