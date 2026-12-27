"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { StartingGuideContent } from "@asym/missionary/components/starting-guide-content";
import { PageHeader } from "@asym/ui/components/page-header";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { ArrowLeft } from "lucide-react";

import { NothingOffered, ReadProblem } from "../resource-states";

import { useStartingGuide } from "@/components/starting-guide-data";
import { StartingGuideHomeChoice } from "@/components/starting-guide-invitation";

export default function GettingStartedPage() {
  const guide = useStartingGuide();
  const offered = guide.data?.state === "offered" ? guide.data.guide : null;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 pb-20">
      <ButtonLink
        variant="ghost"
        size="multiline"
        className="self-start"
        render={<Link href="/resources" />}
      >
        <ArrowLeft aria-hidden="true" />
        Resources
      </ButtonLink>
      <PageHeader title={offered?.title ?? "Getting started"} />
      <ReadProblem load={guide} />
      {offered ? (
        <>
          <StartingGuideContent guide={offered} headings="h2" />
          <StartingGuideHomeChoice />
        </>
      ) : null}
      {guide.data?.state === "not_offered" ? <NothingOffered /> : null}
      {guide.isPending ? (
        <Skeleton aria-busy="true" className="h-64 max-w-prose rounded-lg" />
      ) : null}
    </div>
  );
}
