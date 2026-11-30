"use client";

import { custodyImageSource } from "@asym/database/media-address";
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
import { useState } from "react";

import {
  PublicationPolicyDialog,
  ReasonDialog,
} from "./update-review-controls";
import {
  useModerationActions,
  useProfileReviews,
  type ModerationProfile,
  type PublicationPolicy,
} from "./use-moderation-feed";

const states = {
  submitted: "Waiting for review",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
} as const;

function ProfileCard({
  revision,
  policy,
  canSetPolicy,
}: {
  revision: ModerationProfile;
  policy: PublicationPolicy["mode"] | undefined;
  canSetPolicy: boolean;
}) {
  const { decideProfile } = useModerationActions();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = revision.display_name || "Unnamed profile";
  const image = custodyImageSource(`/api/media/${revision.photo_asset_id}`);
  const approve = async () => {
    setPending(true);
    try {
      setError(await decideProfile(revision, "approve"));
    } finally {
      setPending(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          {name}
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          {states[revision.review_state]}
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {image && (
          <Avatar className="size-16">
            <AvatarImage src={image} alt={`Profile photo for ${name}`} />
            <AvatarFallback>{name.slice(0, 1)}</AvatarFallback>
          </Avatar>
        )}
        {revision.tagline && <p>{revision.tagline}</p>}
        {revision.story && (
          <p className="whitespace-pre-wrap">{revision.story}</p>
        )}
        <div className="flex flex-wrap gap-2">
          {revision.review_state === "submitted" && (
            <>
              <Button
                size="sm"
                disabled={pending}
                aria-label={`Approve ${name}`}
                onClick={() => void approve()}
              >
                Approve
              </Button>
              <ReasonDialog
                trigger="Reject"
                triggerLabel={`Reject ${name}`}
                title={`Reject ${name}`}
                description="Give a reason for rejecting this revision."
                submitLabel="Reject revision"
                onSubmit={(reason) => decideProfile(revision, "reject", reason)}
              />
            </>
          )}
          {(revision.review_state === "submitted" ||
            revision.review_state === "approved") && (
            <ReasonDialog
              trigger="Withdraw"
              triggerLabel={`Withdraw ${name}`}
              title={`Withdraw ${name}`}
              description="Withdrawing this revision removes it from public profile reads."
              submitLabel="Withdraw revision"
              onSubmit={(reason) => decideProfile(revision, "withdraw", reason)}
            />
          )}
          {canSetPolicy && policy && (
            <PublicationPolicyDialog
              path="profile"
              ministryAssignmentId={revision.ministry_assignment_id}
              author={name}
              mode={policy}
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
  canSetPolicy,
}: {
  policies: PublicationPolicy[] | undefined;
  canSetPolicy: boolean;
}) {
  const [offset, setOffset] = useState(0);
  const query = useProfileReviews(offset);
  return (
    <section aria-label="Profile revisions" className="space-y-3">
      {query.isPending ? (
        <p role="status">Loading profile revisions…</p>
      ) : query.isError ? (
        <>
          <p role="alert">Couldn’t load profile revisions.</p>
          <Button variant="outline" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </>
      ) : query.data.revisions.length === 0 ? (
        <p>No profile revisions on this page.</p>
      ) : (
        query.data.revisions.map((revision) => (
          <ProfileCard
            key={revision.id}
            revision={revision}
            canSetPolicy={canSetPolicy}
            policy={
              policies
                ? (policies.find(
                    (row) =>
                      row.path === "profile" &&
                      row.ministry_assignment_id ===
                        revision.ministry_assignment_id,
                  )?.mode ?? "review")
                : undefined
            }
          />
        ))
      )}
      <div className="flex gap-2">
        {offset > 0 && (
          <Button variant="outline" onClick={() => setOffset(offset - 20)}>
            Previous revisions
          </Button>
        )}
        {query.data?.hasMore && (
          <Button variant="outline" onClick={() => setOffset(offset + 20)}>
            More revisions
          </Button>
        )}
      </div>
    </section>
  );
}
