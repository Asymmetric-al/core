import { formPreview, MISSING_FORM } from "@asym/lib/cms/public-form";
import { PublicFormPreview } from "@asym/ui/components/public/blocks/public-form-preview";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { redirectInTenant } from "@asym/auth/tenant-server";
import { videoUrls } from "@asym/database/cms-video";
import { formatArticleDate } from "@asym/lib/cms/public-page";
import { renderPublicBlocks } from "@asym/ui/components/public/blocks";
import { PageTrail } from "@asym/ui/components/public/page-trail";
import type { PublicBlockSurface } from "@asym/ui/components/public/blocks";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { headers } from "next/headers";
import Image from "next/image";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { createPayloadRequest, executeAuthStrategies } from "payload";
import { z } from "zod";

import type { Metadata } from "next";
import type { PayloadRequest } from "payload";

import { MenuDocument } from "./MenuDocument";
import { PreviewDocument } from "./PreviewDocument";
import { LinkedWebsite } from "../../../../../(auth)/web-studio/organization/linked-website";
import { findLinkedWebsite } from "@/src/cms/website-directory";
import {
  actorFind,
  actorPreviewMenu,
  actorPreviewPage,
} from "@/src/cms/ports/actor-port";
import { getPayloadClient } from "@/src/cms/get-payload";
import { resolvePageTrail } from "@/src/cms/page-address";
import { readPagePublication } from "@/src/cms/page-publication";
import {
  buildWebStudioPreviewModel,
  getWebStudioPreviewCollectionLabel,
  isWebStudioPreviewCollection,
} from "@/src/cms/preview/authenticated-preview";
import { hideClosedFundButtons } from "@/src/cms/preview/closed-fund-buttons";
import { previewSavedMenu } from "@/src/cms/preview/saved-menu";
import { openCoreSession } from "@/src/cms/tenancy/core-session";
import { idOf } from "@/src/cms/tenancy/reference-id";

import type { PageAddressNode } from "@/src/cms/page-address";
import type { WebStudioPreviewCollection } from "@/src/cms/preview/authenticated-preview";
import type { WebStudioAccess } from "@/src/cms/web-studio-access";
import { requireWebStudioAccess } from "@/src/cms/web-studio-access";
import { PagePublicationStateBadge } from "@/src/cms-ui/web-studio/collections/shared/page-publication-badge";
import { StudioOrganizationName } from "@/src/cms-ui/web-studio/shell/studio-organization-name";
import { WebStudioPageScope } from "@/src/cms-ui/web-studio/shell/web-studio-document";

type PageProps = {
  params: Promise<{
    collection: string;
    id: string;
  }>;
};

const relationSchema = z
  .union([
    z.string(),
    z.number(),
    z.object({ id: z.union([z.string(), z.number()]) }),
  ])
  .nullable()
  .optional()
  .catch(null);

const sitePageRowSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  slug: z.string().nullable().optional().catch(null),
  title: z.string().nullable().optional().catch(null),
  parentPage: relationSchema,
  site: relationSchema,
});

const optionalNonEmptyString = z
  .string()
  .transform((value) => (value.trim() ? value : null))
  .catch(null);

const previewMediaSchema = z.object({
  alt: optionalNonEmptyString,
  cardURL: optionalNonEmptyString,
  thumbnailURL: optionalNonEmptyString,
  url: optionalNonEmptyString,
});

function readPreviewMedia(
  value: PublicBlockSurface["renderMedia"] extends (
    input: infer Input,
  ) => React.ReactNode
    ? Input extends { media: infer Media }
      ? Media
      : never
    : never,
) {
  const parsed = previewMediaSchema.safeParse(value);

  if (!parsed.success) {
    return null;
  }

  const url =
    parsed.data.cardURL ?? parsed.data.thumbnailURL ?? parsed.data.url;

  if (!url) {
    return null;
  }

  return {
    alt: parsed.data.alt ?? "",
    url,
  };
}

async function readPreviewPublication(req: PayloadRequest, id: string) {
  try {
    const session = await openCoreSession(req);

    const publication =
      session &&
      (await readPagePublication(req, session, {
        tenantId: session.tenantId,
        ids: [id],
        locale: "en",
      }));

    return {
      state: publication?.states[id.toLowerCase()],
      visibility: publication?.visibility[id.toLowerCase()],
    };
  } catch {
    return { state: undefined, visibility: undefined };
  }
}

/**
 * How the private preview draws what a block hands its surface. Calls to
 * action are inert: an editor can see and focus them, and the destination is
 * written beside each one.
 */
const previewSurface: PublicBlockSurface = {
  renderFormPreview: (block, key) => {
    const form = formPreview.safeParse(block);

    return form.success ? (
      <PublicFormPreview key={key} {...form.data} />
    ) : (
      <p key={key}>{MISSING_FORM}</p>
    );
  },
  renderVideo: (video, key) => {
    const { name, watch } = videoUrls(video);
    const title = video.children[0].text;

    return (
      <figure
        key={key}
        className="not-prose flex flex-col items-start gap-3 rounded-lg border border-border bg-card p-4 wrap-anywhere"
      >
        <figcaption className="text-lg font-semibold" dir="auto">
          {title}
        </figcaption>
        <Button
          type="button"
          aria-label={`Play video: ${title}`}
          disabled
          focusableWhenDisabled
        >
          Play video
        </Button>
        <p className="text-sm text-muted-foreground">
          Plays from {name}: {watch}
        </p>
      </figure>
    );
  },
  renderAction: ({ label, href, emphasis, openInNewTab }) => (
    <div className="min-w-0 space-y-2">
      <Button
        type="button"
        variant={emphasis === "secondary" ? "outline" : undefined}
        disabled
        focusableWhenDisabled
      >
        {label}
      </Button>
      <p className="break-words text-sm text-muted-foreground">
        Links to {href}
        {openInNewTab ? ", in a new tab" : null}
      </p>
    </div>
  ),
  renderMedia: ({ media, slot }) => {
    const image = readPreviewMedia(media);

    if (!image) {
      return null;
    }

    return slot === "banner" ? (
      <div className="relative h-64 w-full bg-muted">
        <Image
          alt={image.alt}
          className="object-cover"
          fill
          sizes="(min-width: 1024px) 960px, 100vw"
          src={image.url}
          unoptimized
        />
      </div>
    ) : (
      <div className="relative aspect-video overflow-hidden rounded-md bg-muted">
        <Image
          alt={image.alt}
          className="object-cover"
          fill
          sizes="(min-width: 1024px) 384px, 100vw"
          src={image.url}
          unoptimized
        />
      </div>
    );
  },
};

/**
 * Block: a draft preview must show the true current record, and its
 * `redirect()` / `notFound()` have to resolve before the response flushes.
 */
export const instant = false;

export const metadata: Metadata = {
  title: "Draft preview",
  robots: { index: false, follow: false },
};

async function showMissingDocument(
  access: WebStudioAccess,
  collection: WebStudioPreviewCollection,
  id: string,
) {
  const linked = await findLinkedWebsite(access.otherWebsites, collection, id);

  if (!linked) {
    notFound();
  }

  return (
    <WebStudioPageScope scope={access.scope}>
      <LinkedWebsite
        {...linked}
        tenantId={access.scope.tenantId}
        assignmentId={access.scope.assignmentId}
        preview
      />
    </WebStudioPageScope>
  );
}

export default async function WebStudioAuthenticatedPreviewPage({
  params,
}: PageProps) {
  await connection();
  const { collection, id } = await params;

  if (!isWebStudioPreviewCollection(collection)) {
    notFound();
  }

  // Every render asks the gate, a client navigation included: the layout
  // does not render again then. Rendered for another organization than the
  // open document's, the preview shows nothing and reloads (AL-2675, council
  // C1).
  const access = await requireWebStudioAccess(
    `/web-studio/preview/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`,
  );

  const headerStore = await headers();
  const payload = await getPayloadClient();
  const auth = await executeAuthStrategies({ headers: headerStore, payload });

  if (!auth.user) {
    return await redirectInTenant(
      `/login?next=${encodeURIComponent(
        `/web-studio/preview/${collection}/${id}`,
      )}`,
    );
  }

  const authedReq = await createPayloadRequest({
    payload,
    req: { headers: headerStore },
    user: auth.user,
  });

  if (collection === "navigation") {
    const menu = await actorPreviewMenu(authedReq, id);

    if (!menu) {
      return await showMissingDocument(access, collection, id);
    }

    const preview = await previewSavedMenu(authedReq, menu);

    return (
      <WebStudioPageScope scope={access.scope}>
        <MenuDocument id={id} preview={preview} />
      </WebStudioPageScope>
    );
  }

  const doc = await actorPreviewPage(authedReq, id);

  if (!doc) {
    return await showMissingDocument(access, collection, id);
  }

  const page = buildWebStudioPreviewModel({ collection, doc });
  const { slug, title, parentPage, site } = sitePageRowSchema.parse(doc);
  const siteId = idOf(site);
  const docParentId = idOf(parentPage);
  const hasParent = Boolean(docParentId);

  const readDraftTrail = async () => {
    if (!siteId || !hasParent) {
      return [];
    }

    try {
      const sitePages = await actorFind(authedReq, {
        collection: "pages",
        draft: true,
        select: { title: true, slug: true, parentPage: true },
        where: { site: { equals: siteId } },
      });

      const byId = new Map<string, PageAddressNode>();

      for (const rawItem of sitePages) {
        const parsedItem = sitePageRowSchema.safeParse(rawItem);

        if (!parsedItem.success) {
          continue;
        }

        const item = parsedItem.data;

        byId.set(item.id.toLowerCase(), {
          id: item.id,
          slug: item.slug ?? null,
          title: item.title ?? null,
          parentPage: idOf(item.parentPage),
        });
      }

      const trail = resolvePageTrail(
        {
          id: doc.id,
          slug: slug ?? null,
          title: title ?? null,
          parentPage: docParentId,
        },
        byId,
      );

      return trail.map((ancestor) => ({
        path: `/web-studio/preview/pages/${encodeURIComponent(ancestor.id)}`,
        title: ancestor.title,
      }));
    } catch {
      return [];
    }
  };

  const [{ layout, fundsChecked }, publication, draftTrail] = await Promise.all(
    [
      hideClosedFundButtons(page.layout, authedReq),
      readPreviewPublication(authedReq, id),
      readDraftTrail(),
    ],
  );

  const preview = { ...page, layout };

  const label = page.isArticle
    ? "Article"
    : getWebStudioPreviewCollectionLabel(collection);

  return (
    <WebStudioPageScope scope={access.scope}>
      <PreviewDocument
        preview={preview}
        surface={previewSurface}
        renderBlocks={renderPublicBlocks}
      >
        <header className="border-border border-b bg-card px-4 py-4 sm:px-6">
          <div className="mx-auto flex max-w-5xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <StudioOrganizationName className="w-fit max-w-full" />
              {draftTrail.length > 0 ? (
                <PageTrail
                  items={draftTrail}
                  currentTitle={preview.title}
                  className="mb-1"
                  renderLink={({ href, className, children }) => (
                    <Link href={href} className={className}>
                      {children}
                    </Link>
                  )}
                />
              ) : null}
              {preview.articleDate ? (
                <time
                  className="text-sm text-muted-foreground"
                  dateTime={preview.articleDate}
                >
                  {formatArticleDate(preview.articleDate)}
                </time>
              ) : null}
              <h1 className="text-2xl font-semibold tracking-tight">
                {preview.title}
              </h1>
              <div className="flex items-center gap-2">
                <p className="text-muted-foreground text-sm">{label}</p>
                <PagePublicationStateBadge {...publication} />
              </div>
            </div>
            <ButtonLink
              variant="outline"
              render={
                <Link
                  href={`/web-studio/collections/${collection}/${encodeURIComponent(id)}`}
                >
                  Back to editor
                </Link>
              }
            />
          </div>
        </header>

        <div className="mx-auto max-w-5xl space-y-4 px-4 pt-6 sm:px-6">
          <Alert role="note" variant="info">
            <AlertTitle>Private preview</AlertTitle>
            <AlertDescription>
              This preview is not public. It shows what anyone will see if you
              publish the latest saved version. Unsaved changes are not
              included. Preview buttons do not navigate. Their destinations are
              shown below them.
            </AlertDescription>
          </Alert>
          {fundsChecked ? null : (
            <Alert variant="warning">
              <AlertDescription>
                We couldn’t check whether the funds on this page are open. A
                button for a closed fund may show here but not on the live page.
              </AlertDescription>
            </Alert>
          )}
        </div>
      </PreviewDocument>
    </WebStudioPageScope>
  );
}
