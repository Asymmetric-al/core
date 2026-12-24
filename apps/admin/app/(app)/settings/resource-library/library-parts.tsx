"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { pageHeading, useLoadRetry } from "@asym/ui/hooks";
import { AlertCircle } from "lucide-react";
import { useRef } from "react";

import type { ResourceStanding } from "@asym/api/resource-library/answer";

const STATES: Record<ResourceStanding["state"], string> = {
  unpublished: "Not published",
  published: "Published",
  withdrawn: "Withdrawn",
};

export function StandingBadges({ standing }: { standing: ResourceStanding }) {
  const waiting =
    standing.state !== "unpublished" && standing.unpublishedChanges;

  return (
    <span className="flex flex-wrap items-center gap-2">
      <Badge variant={standing.state === "published" ? "default" : "outline"}>
        {STATES[standing.state]}
      </Badge>
      {waiting ? <Badge variant="outline">Unpublished changes</Badge> : null}
    </span>
  );
}

export function NoAccess() {
  return (
    <PageShell title="Resource library" density="compact">
      <div className="max-w-3xl">
        <Alert role="note">
          <AlertTitle>No access to the resource library</AlertTitle>
          <AlertDescription>
            <p>
              Ask an administrator of this organization to change the library.
            </p>
            <div className="pt-2">
              <ButtonLink variant="outline" render={<Link href="/settings" />}>
                Go to Administration
              </ButtonLink>
            </div>
          </AlertDescription>
        </Alert>
      </div>
    </PageShell>
  );
}

interface Load {
  readonly error: Error | null;
  readonly isFetching: boolean;
  readonly refetch: () => Promise<{ readonly isError: boolean }>;
}

export function LoadProblem({ load, title }: { load: Load; title: string }) {
  const retryButton = useRef<HTMLButtonElement>(null);

  const { failureView, ...loadRetry } = useLoadRetry({
    retryRef: retryButton,
    error: load.error,
    loading: load.isFetching,
    onRetry: load.refetch,
    landing: pageHeading,
  });

  return loadRetry.error ? (
    <div ref={failureView}>
      <Alert key={loadRetry.failedRetries} variant="destructive">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>{title}</AlertTitle>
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
  ) : null;
}
