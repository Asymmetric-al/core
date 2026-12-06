import { readPublicRelease } from "@asym/api/cms/public";
import { isPublicReleaseAdmissionOn } from "@asym/auth/release-admission";
import { RELEASE_ID_HEADER } from "@asym/auth/request-headers";
import { isReservedPublicPageSlug } from "@asym/lib/cms/public-page";
import { renderPublicCmsPageContent } from "@asym/lib/cms/public-page-renderer";
import { renderPublicBlocks } from "@asym/ui/components/public/blocks";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import type { PublicReleasePage } from "@asym/api/cms/public";
import type { PublicBlockSurface } from "@asym/ui/components/public/blocks";
import type { Metadata } from "next";

import {
  publicPagePath,
  publicRequestHost,
} from "@/lib/public-release-request";

type PageProps = {
  params: Promise<{ cmsSlug?: string[] }>;
};

const CANONICAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const releaseSurface: PublicBlockSurface = {
  renderMedia: () => null,
  renderAction: ({ label, href, emphasis, openInNewTab }) => (
    <Link
      href={href}
      className={buttonVariants({
        variant: emphasis === "secondary" ? "outline" : "default",
      })}
      {...(openInNewTab
        ? { target: "_blank", rel: "noopener noreferrer" }
        : {})}
    >
      {label}
    </Link>
  ),
};

async function requestedRelease(
  params: PageProps["params"],
): Promise<PublicReleasePage | null> {
  if (!isPublicReleaseAdmissionOn()) return null;
  const { cmsSlug } = await params;
  const path = publicPagePath(cmsSlug);
  if (path === null) return null;
  if (path !== "/" && isReservedPublicPageSlug(path.slice(1))) return null;
  const requestHeaders = await headers();
  const host = publicRequestHost(requestHeaders);
  const releaseId = requestHeaders.get(RELEASE_ID_HEADER);
  if (!host || !releaseId || !CANONICAL_ID.test(releaseId)) return null;
  return readPublicRelease(host, path, releaseId);
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const page = await requestedRelease(params);
  if (!page) return { title: "Page not found" };
  return { title: page.title, description: page.description ?? undefined };
}

export default async function PublicReleasePageView({ params }: PageProps) {
  const page = await requestedRelease(params);
  if (!page) notFound();

  const blocks = renderPublicBlocks(page.blocks, {
    keyPrefix: "release",
    surface: releaseSurface,
  });
  const content = renderPublicCmsPageContent(page.content, "release-content");

  return (
    <article className="mx-auto w-full max-w-5xl px-4 py-16 sm:px-6 lg:px-8">
      <header className="mb-8 space-y-3">
        <h1 className="text-balance text-4xl font-semibold text-foreground sm:text-5xl">
          {page.title}
        </h1>
        {page.summary ? (
          <p className="max-w-3xl text-lg text-muted-foreground">
            {page.summary}
          </p>
        ) : null}
      </header>

      <div className="space-y-6">
        {blocks}
        {content ? (
          <section className="prose prose-zinc max-w-none rounded-lg border border-border bg-card p-6">
            {content}
          </section>
        ) : null}
      </div>
    </article>
  );
}
