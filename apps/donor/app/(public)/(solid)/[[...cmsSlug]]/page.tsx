import { readPublicRelease } from "@asym/api/cms/public";
import { isPublicReleaseAdmissionOn } from "@asym/auth/release-admission";
import {
  NAME_GENERATION_HEADER,
  RELEASE_ID_HEADER,
  SITE_ID_HEADER,
} from "@asym/auth/request-headers";
import {
  formatArticleDate,
  isReservedPublicPageSlug,
  publicPageAncestorPaths,
} from "@asym/lib/cms/public-page";
import { isLexicalObject } from "@asym/lib/cms/public-page-renderer";
import {
  renderPublicBlocks,
  renderPageProse,
} from "@asym/ui/components/public/blocks";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { PublicPageTrail } from "./public-page-trail";
import { ProjectFrame, WorkerFrame } from "./release-frames";
import { RELEASE_ARTICLE_ID } from "./release-landmarks";
import { releaseSurface } from "./release-surface";
import {
  SupportOurMinistry,
  SupportOurMinistryLoading,
} from "./support-our-ministry";
import { servedSite, SiteChromeSync } from "../../site-chrome";

import type { PublicReleasePage } from "@asym/api/cms/public";
import type { Metadata } from "next";

import {
  publicPagePath,
  CANONICAL_ID,
  parsePositiveInteger,
  publicRequestHost,
} from "@/lib/public-release-request";

type PageProps = {
  params: Promise<{ cmsSlug?: string[] }>;
};

const SUPPORT_ANCHOR = "support-our-ministry";

type RequestedRelease = {
  page: PublicReleasePage;
  host: string;
  path: string;
  releaseId: string;
};

async function requestedRelease(
  params: PageProps["params"],
): Promise<RequestedRelease | null> {
  if (!isPublicReleaseAdmissionOn()) {
    return null;
  }

  const { cmsSlug } = await params;
  const path = publicPagePath(cmsSlug);

  if (path === null) {
    return null;
  }

  if (path !== "/" && isReservedPublicPageSlug(path.slice(1))) {
    return null;
  }

  const requestHeaders = await headers();
  const host = publicRequestHost(requestHeaders);
  const releaseId = requestHeaders.get(RELEASE_ID_HEADER);
  const siteId = requestHeaders.get(SITE_ID_HEADER);

  const generation = parsePositiveInteger(
    requestHeaders.get(NAME_GENERATION_HEADER),
  );

  if (
    !host ||
    !releaseId ||
    !CANONICAL_ID.test(releaseId) ||
    !siteId ||
    !CANONICAL_ID.test(siteId) ||
    generation === null
  ) {
    return null;
  }

  const page = await readPublicRelease(
    host,
    path,
    releaseId,
    siteId,
    generation,
  );

  return page ? { page, host, path, releaseId } : null;
}

function normalizedPublicAuthority(rawHost: string): string | null {
  const trimmed = rawHost.trim().toLowerCase();

  if (!trimmed || trimmed.includes("@") || trimmed.includes("/")) {
    return null;
  }

  const match = /^([a-z0-9.-]+?)\.?(:([0-9]{1,5}))?$/.exec(trimmed);

  if (!match) {
    return null;
  }

  const hostname = match[1];
  const port = match[3];

  if (!hostname || hostname.endsWith(".")) {
    return null;
  }

  const isLocalDev =
    hostname === "localhost" || hostname.endsWith(".localhost");

  return isLocalDev && port && port !== "443"
    ? `${hostname}:${port}`
    : hostname;
}

function pageAddress(host: string, path: string): string | null {
  const authority = normalizedPublicAuthority(host);

  if (!authority) {
    return null;
  }

  try {
    return new URL(path, `https://${authority}`).href;
  } catch {
    return null;
  }
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const requested = await requestedRelease(params);

  if (!requested) {
    return { title: "Page not found" };
  }

  const { page, host, path } = requested;
  const served = await servedSite();

  const siteName =
    served.kind === "organization" ? (served.site?.name ?? null) : null;

  const title = siteName ? `${page.title} | ${siteName}` : page.title;
  const description = page.description ?? undefined;
  const url = pageAddress(host, path);

  const openGraph: NonNullable<Metadata["openGraph"]> = {
    ...(page.family === "article"
      ? { type: "article", publishedTime: page.articleDate }
      : { type: "website" }),
    title,
    description,
  };

  if (url) {
    openGraph.url = url;
  }

  if (siteName) {
    openGraph.siteName = siteName;
  }

  const metadata: Metadata = {
    title: { absolute: title },
    description,
    openGraph,
    twitter: { card: "summary", title, description },
  };

  if (siteName) {
    metadata.applicationName = siteName;
  }

  if (url) {
    metadata.alternates = { canonical: url };
  }

  return metadata;
}

export default async function PublicReleasePageView({ params }: PageProps) {
  const requested = await requestedRelease(params);

  if (!requested) {
    notFound();
  }

  const { page, host, path, releaseId } = requested;

  const blocks = renderPublicBlocks(page.blocks, {
    keyPrefix: "release",
    surface: releaseSurface,
  });

  const pageContent = page.content;

  const content = isLexicalObject(pageContent)
    ? renderPageProse(pageContent, "release-content")
    : null;

  const frameProps = { host, path, releaseId, pageTitle: page.title };

  let Frame: typeof WorkerFrame | typeof ProjectFrame | null = null;

  if (page.family === "missionary") {
    Frame = WorkerFrame;
  } else if (page.family === "project") {
    Frame = ProjectFrame;
  }

  const hasAncestors = publicPageAncestorPaths(path).length > 0;

  return (
    <>
      <Suspense fallback={null}>
        <SiteChromeSync />
      </Suspense>
      <article
        id={RELEASE_ARTICLE_ID}
        className="mx-auto w-full max-w-5xl px-4 pt-24 pb-16 wrap-anywhere sm:px-6 sm:pt-28 lg:px-8"
      >
        {hasAncestors ? (
          <Suspense fallback={<div aria-hidden="true" className="mb-4 h-5" />}>
            <PublicPageTrail
              host={host}
              path={path}
              currentTitle={page.title}
            />
          </Suspense>
        ) : null}
        <header className="mb-8 space-y-3">
          {page.articleDate ? (
            <time
              className="text-sm text-muted-foreground"
              dateTime={page.articleDate}
            >
              {formatArticleDate(page.articleDate)}
            </time>
          ) : null}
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

        {Frame ? (
          <Suspense fallback={null}>
            <Frame {...frameProps} />
          </Suspense>
        ) : null}
      </article>
      {path === "/" ? (
        <div id={SUPPORT_ANCHOR} className="group scroll-mt-20">
          <Suspense fallback={<SupportOurMinistryLoading />}>
            <SupportOurMinistry host={host} />
          </Suspense>
        </div>
      ) : null}
    </>
  );
}
