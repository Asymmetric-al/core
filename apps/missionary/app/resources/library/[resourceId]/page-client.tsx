"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ResourceContent } from "@asym/missionary/components/resource-content";
import { PageHeader } from "@asym/ui/components/page-header";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { ArrowLeft } from "lucide-react";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect } from "react";

import { ReadProblem } from "../../resource-states";

import {
  addressOf,
  placeIn,
  rememberOpened,
  useOfferedResource,
} from "@/components/resource-library-data";

export default function ResourcePage() {
  const { resourceId } = useParams<{ resourceId: string }>();
  const place = placeIn(useSearchParams());
  const answer = useOfferedResource(resourceId);

  const resource =
    answer.data?.state === "offered" ? answer.data.resource : null;

  useEffect(() => {
    const goingBack = () => rememberOpened(resourceId);
    window.addEventListener("popstate", goingBack, { capture: true });

    return () =>
      window.removeEventListener("popstate", goingBack, { capture: true });
  }, [resourceId]);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 pb-20">
      <ButtonLink
        variant="ghost"
        size="multiline"
        className="self-start"
        render={
          <Link
            href={addressOf("/resources", place)}
            onClick={() => rememberOpened(resourceId)}
          />
        }
      >
        <ArrowLeft aria-hidden="true" />
        Resources
      </ButtonLink>
      <PageHeader title={resource?.title ?? "Resource"} />
      <ReadProblem load={answer} />
      {resource ? <ResourceContent resource={resource} /> : null}
      {answer.data?.state === "not_available" ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>This resource isn’t available</EmptyTitle>
            <EmptyDescription>
              Your organization may have changed what it offers.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      {answer.isPending ? (
        <Skeleton aria-busy="true" className="h-64 max-w-prose rounded-lg" />
      ) : null}
    </div>
  );
}
