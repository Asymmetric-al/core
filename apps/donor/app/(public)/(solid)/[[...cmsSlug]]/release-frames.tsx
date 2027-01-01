import {
  readPublicProjectFrame,
  readPublicWorkerFrame,
} from "@asym/api/cms/public";
import { acceptedGivingTargets } from "@asym/api/donate/guest/giving-accepted";
import { TenantLink } from "@asym/auth/tenant-navigation";
import { renderReleaseImage } from "@asym/lib/cms/public-page-renderer";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { cn } from "@asym/ui/lib/utils";

import { RELEASE_SECTION_ID } from "./release-landmarks";

import type { PublicWorkerUpdate } from "@asym/api/cms/public";
import type { ReactNode } from "react";

const publicReaders = {
  readPublicWorkerFrame,
  readPublicProjectFrame,
  acceptedGivingTargets,
};

type FrameProps = {
  readers?: typeof publicReaders;
  host: string;
  path: string;
  releaseId: string;
  pageTitle: string;
};

const HEADING_ID = "release-frame-heading";

function formatUpdateDate(when: Date, timeZone: string | null): string {
  try {
    return new Intl.DateTimeFormat("en", {
      dateStyle: "long",
      timeZone: timeZone ?? "UTC",
    }).format(when);
  } catch {
    return new Intl.DateTimeFormat("en", {
      dateStyle: "long",
      timeZone: "UTC",
    }).format(when);
  }
}

function GiveLink({ href, to }: { href: string; to: string }) {
  return (
    <TenantLink
      href={href}
      aria-label={`Give to ${to}`}
      className={cn(buttonVariants({ variant: "default" }), "self-start")}
    >
      Give
    </TenantLink>
  );
}

function FrameShell({
  heading,
  children,
}: {
  heading: string;
  children: ReactNode;
}) {
  return (
    <section
      id={RELEASE_SECTION_ID}
      aria-labelledby={HEADING_ID}
      className="mt-10"
    >
      <Card>
        <CardContent className="flex flex-col gap-4 p-6">
          <h2
            id={HEADING_ID}
            className="text-balance text-2xl font-semibold text-foreground break-words"
          >
            {heading}
          </h2>
          {children}
        </CardContent>
      </Card>
    </section>
  );
}

function UpdateDate({
  createdAt,
  timeZone,
}: {
  createdAt: string | null;
  timeZone: string | null;
}) {
  if (createdAt === null) {
    return null;
  }

  const when = new Date(createdAt);

  if (Number.isNaN(when.getTime())) {
    return null;
  }

  return (
    <time dateTime={createdAt} className="text-sm text-muted-foreground">
      {formatUpdateDate(when, timeZone)}
    </time>
  );
}

function WorkerUpdates({
  updates,
}: {
  updates: readonly PublicWorkerUpdate[];
}) {
  if (updates.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-4 border-t border-border pt-4">
      <h3 className="text-lg font-semibold text-foreground">Updates</h3>
      <ol className="flex flex-col gap-6">
        {updates.map((update) => (
          <li key={update.position} className="flex min-w-0 flex-col gap-2">
            {update.title ? (
              <h4 className="font-semibold text-foreground break-words">
                {update.title}
              </h4>
            ) : null}
            <UpdateDate
              createdAt={update.createdAt}
              timeZone={update.timeZone}
            />
            {update.paragraphs.map((paragraph, index) => (
              <p
                key={index}
                className="text-pretty text-muted-foreground break-words"
              >
                {paragraph}
              </p>
            ))}
            {update.images.map((image, index) => (
              <figure key={index}>
                {renderReleaseImage(image, "feature")}
              </figure>
            ))}
          </li>
        ))}
      </ol>
    </div>
  );
}

export async function WorkerFrame({
  host,
  path,
  releaseId,
  pageTitle,
  readers = publicReaders,
}: FrameProps) {
  const frame = await readers.readPublicWorkerFrame(host, path, releaseId);

  if (!frame) {
    return null;
  }

  const accepted = await readers.acceptedGivingTargets(host, [
    { missionary_id: frame.workerId },
  ]);

  return (
    <FrameShell heading={frame.name ?? "Support this work"}>
      {frame.photoAssetId
        ? renderReleaseImage({ assetId: frame.photoAssetId, alt: "" }, "photo")
        : null}
      {frame.tagline ? (
        <p className="text-pretty text-lg text-muted-foreground break-words">
          {frame.tagline}
        </p>
      ) : null}
      {frame.story.map((paragraph, index) => (
        <p key={index} className="text-pretty text-foreground break-words">
          {paragraph}
        </p>
      ))}
      {accepted.has(frame.workerId) ? (
        <GiveLink
          href={`/checkout?missionary_id=${encodeURIComponent(frame.workerId)}`}
          to={frame.name ?? pageTitle}
        />
      ) : null}
      <WorkerUpdates updates={frame.updates} />
    </FrameShell>
  );
}

export async function ProjectFrame({
  host,
  path,
  releaseId,
  readers = publicReaders,
}: FrameProps) {
  const frame = await readers.readPublicProjectFrame(host, path, releaseId);

  if (!frame) {
    return null;
  }

  const accepted = await readers.acceptedGivingTargets(host, [
    { fund_id: frame.fundId },
  ]);

  return (
    <FrameShell heading={frame.name}>
      {frame.publicNote ? (
        <p className="text-pretty text-muted-foreground break-words">
          {frame.publicNote}
        </p>
      ) : null}
      {accepted.has(frame.fundId) ? (
        <GiveLink
          href={`/checkout?fund_id=${encodeURIComponent(frame.fundId)}`}
          to={frame.name}
        />
      ) : null}
    </FrameShell>
  );
}
