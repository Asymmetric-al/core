"use client";

import { readJsonBody } from "@asym/lib/http/fetch-result";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldLabel,
  FieldDescription,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useLoadRetry } from "@asym/ui/hooks";
import { useConfig, useFormModified } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";

import { formatAdminURL } from "payload/shared";
import { useMemo, useRef, useState } from "react";
import { z } from "zod";

import { runDetached } from "../../../../../lib/detached";
import {
  buildPageAddressMap,
  pageAddressFromParts,
} from "../../../../cms/page-address";
import { omittedSections } from "../../../../cms/page-family";
import { normalizeWebAddressSegment } from "../../../../cms/web-address";
import { WEB_STUDIO_COLLECTION_CONFIGS } from "../../collections/config";
import {
  useDocumentReleaseHead,
  documentReferenceId,
} from "../../collections/shared/document-workspace/use-document-release-head";
import { usePagePublication } from "../../collections/shared/list-workspace/page-publication";
import { buildWebStudioCreateFromTemplateUrl } from "../../flows/web-studio-create-api";
import { useRouter } from "../../routing";
import { useTemplateRetry } from "../../shell/web-studio-document-create";
import { recheckParentAddress, useSitePages } from "../shared/use-site-pages";

import type { SitePageSummary } from "../shared/page-tree-model";

const savedPage = z.object({
  id: z.string(),
  updatedAt: z.string(),
  site: documentReferenceId,
  parentPage: documentReferenceId.optional().catch(null),
  layout: z
    .array(z.object({ blockType: z.string(), body: z.json().optional() }))
    .nullish(),
});

const copyResult = z.object({
  id: z.string().optional(),
  error: z.string().optional(),
  errors: z.array(z.object({ message: z.string().optional() })).optional(),
});

export function describeCopyPlacement({
  parentPage,
  slug,
  pages,
  parentLivePath,
  parentPublicationStatus,
}: {
  parentPage: string | null;
  slug: string;
  pages: readonly SitePageSummary[];
  parentLivePath?: string | null;
  parentPublicationStatus?: "idle" | "loading" | "ready" | "unavailable";
}) {
  const parentId = parentPage?.trim().toLowerCase() || null;

  if (!parentId) {
    return {
      parentTitle: null,
      parentAddress: null,
      fullAddress: slug ? pageAddressFromParts(slug) : null,
      locationNote: null,
      parentNeedsPublishing: false,
    };
  }

  const parentDoc = pages.find(
    (page) => page.id.trim().toLowerCase() === parentId,
  );

  const parentTitle = parentDoc?.title.trim() || parentDoc?.slug || null;

  let parentAddress: string | null = null;
  let parentNeedsPublishing = false;

  if (parentPublicationStatus === "ready") {
    if (parentLivePath) {
      parentAddress = parentLivePath;
    } else {
      parentNeedsPublishing = true;
    }
  } else if (
    parentPublicationStatus === "loading" ||
    parentPublicationStatus === "unavailable"
  ) {
    parentAddress = null;
  } else if (parentLivePath === undefined) {
    const addresses = buildPageAddressMap(pages);
    parentAddress = addresses.get(parentId) ?? null;
  } else {
    parentAddress = parentLivePath;
    parentNeedsPublishing = parentLivePath === null;
  }

  let locationNote: string | null = null;

  if (parentNeedsPublishing) {
    const label = parentTitle ? `“${parentTitle}”` : "the parent page";
    locationNote = `The copy stays below ${label}. Publish ${label} first before publishing this copy.`;
  } else if (parentTitle && parentAddress) {
    locationNote = `The copy stays below “${parentTitle}” (${parentAddress}).`;
  } else if (parentTitle) {
    locationNote = `The copy stays below “${parentTitle}”.`;
  }

  return {
    parentTitle,
    parentAddress,
    fullAddress:
      slug && parentAddress ? pageAddressFromParts(slug, parentAddress) : null,
    locationNote,
    parentNeedsPublishing,
  };
}

export function CopyDialog({
  id,
  article,
  close,
}: {
  id: string;
  article: boolean;
  close: () => void;
}) {
  const {
    config: { routes },
  } = useConfig();

  const router = useRouter();
  const [address, setAddress] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const retry = useTemplateRetry();

  const { confirmedHead } = useDocumentReleaseHead(
    WEB_STUDIO_COLLECTION_CONFIGS.pages,
  );

  const slug = normalizeWebAddressSegment(address);

  const source = useQuery({
    queryKey: ["web-studio", "copy-source", routes.api, id],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      const url = formatAdminURL({
        apiRoute: routes.api,
        path: `/pages/${id}?draft=true&depth=0`,
      });

      const { body } = await readJsonBody(
        await fetch(url, { signal, cache: "no-store" }),
      );

      return savedPage.parse(body);
    },
  });

  const original = source.data;
  const family = article ? "article" : "standard";
  const omitted = omittedSections(original?.layout, family);

  const sitePages = useSitePages(original?.site ?? null);

  const parentDoc = useMemo(() => {
    const parentId = original?.parentPage?.trim().toLowerCase();

    if (!parentId) {
      return null;
    }

    return (
      sitePages.data?.find((page) => page.id.toLowerCase() === parentId) ?? null
    );
  }, [original?.parentPage, sitePages.data]);

  const parentPublicationRows = useMemo(
    () =>
      original?.parentPage
        ? [{ id: original.parentPage, updatedAt: parentDoc?.updatedAt ?? null }]
        : [],
    [original, parentDoc],
  );

  const parentPublication = usePagePublication(parentPublicationRows);

  const parentLivePath =
    original?.parentPage && parentPublication.status === "ready"
      ? (parentPublication.paths?.[original.parentPage.toLowerCase()] ?? null)
      : undefined;

  const hasChildPages = useMemo(() => {
    const target = id.trim().toLowerCase();

    return (sitePages.data ?? []).some(
      (page) => page.parentPage?.trim().toLowerCase() === target,
    );
  }, [id, sitePages.data]);

  const placement = useMemo(
    () =>
      describeCopyPlacement({
        parentPage: original?.parentPage ?? null,
        slug,
        pages: sitePages.data ?? [],
        parentLivePath,
        parentPublicationStatus: original?.parentPage
          ? parentPublication.status
          : "idle",
      }),
    [
      original?.parentPage,
      parentLivePath,
      parentPublication.status,
      sitePages.data,
      slug,
    ],
  );

  const addressUnavailable = Boolean(
    original?.parentPage &&
    (sitePages.isError || parentPublication.status === "unavailable"),
  );

  const addressInput = useRef<HTMLInputElement>(null);

  const { failureView, ...addressCheck } = useLoadRetry({
    error: addressUnavailable,
    loading: sitePages.isFetching || parentPublication.status === "loading",
    onRetry: () => recheckParentAddress(sitePages, parentPublication),
    landing: () => addressInput.current,
  });

  let copyAddressNote = "Choose a different address for this draft.";

  if (placement.fullAddress) {
    copyAddressNote = placement.fullAddress;
  } else if (placement.parentNeedsPublishing) {
    const label = placement.parentTitle
      ? `“${placement.parentTitle}”`
      : "the parent page";

    copyAddressNote = `Publish ${label} first before publishing this copy.`;
  } else if (original?.parentPage && addressUnavailable) {
    copyAddressNote = "Couldn’t load the full address.";
  } else if (
    original?.parentPage &&
    (sitePages.isPending || parentPublication.status === "loading")
  ) {
    copyAddressNote = "Checking the full address…";
  } else if (slug && !original?.parentPage) {
    copyAddressNote = `/${slug}`;
  }

  const [today] = useState(() =>
    new Intl.DateTimeFormat("sv-SE").format(new Date()),
  );

  async function copy() {
    if (!original?.site || saving || !slug) {
      return;
    }

    setSaving(true);
    setError(null);

    const response = await fetch(
      buildWebStudioCreateFromTemplateUrl({ apiRoute: routes.api }),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          starterKey: family,
          articleDate: article ? today : undefined,
          family,
          site: original.site,
          slug,
          source: { id, updatedAt: original.updatedAt },
        }),
      },
    ).catch(() => null);

    const result = response
      ? copyResult.safeParse((await readJsonBody(response)).body).data
      : undefined;

    if (response?.ok && result?.id) {
      router.push(`/web-studio/collections/pages/${result.id}`);

      return;
    }

    setSaving(false);
    setError(
      result?.error ??
        result?.errors?.at(0)?.message ??
        "We couldn’t create the draft. Try again.",
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) {
          close();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {article ? "Copy as article" : "Copy as page"}
          </DialogTitle>
          <DialogDescription>
            Start a new draft from the last saved version. The original won’t
            change.{" "}
            {article
              ? "The article gets today’s date. You can change it in the draft."
              : "The article date won’t be copied."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            runDetached(copy());
          }}
        >
          {source.isPending ? (
            <p role="status">Checking the saved version…</p>
          ) : null}
          {source.isError || (original && !original.site) ? (
            <p role="alert">
              We couldn’t read the saved version. Close this window and try
              again.
            </p>
          ) : null}
          {omitted.length ? (
            <div>
              <p>These sections won’t be copied</p>
              <ul className="list-disc pl-5">
                {omitted.map(({ index, name }) => (
                  <li key={index}>{name}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <p>
            {confirmedHead?.status === "live" && confirmedHead.path ? (
              <>
                The original stays live at{" "}
                <strong className="break-all">{confirmedHead.path}</strong>{" "}
                until someone takes it offline.
              </>
            ) : (
              "If the original is live, it stays at its address until someone takes it offline."
            )}{" "}
            Links to it won’t move.
          </p>
          {placement.locationNote ? (
            <p className="text-muted-foreground wrap-anywhere">
              {placement.locationNote}
            </p>
          ) : null}
          {hasChildPages ? (
            <p className="text-muted-foreground">
              Pages below the original won’t be copied.
            </p>
          ) : null}
          <Field>
            <FieldLabel htmlFor="copy-address">Web address</FieldLabel>
            <Input
              ref={addressInput}
              id="copy-address"
              required
              autoComplete="off"
              value={address}
              readOnly={saving || Boolean(retry)}
              onChange={(event) => setAddress(event.target.value)}
              aria-describedby="copy-path"
            />
            <FieldDescription id="copy-path">
              <span className="wrap-anywhere">{copyAddressNote}</span>
            </FieldDescription>
            {addressCheck.error ? (
              <div ref={failureView}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={addressCheck.retrying}
                  focusableWhenDisabled
                  onClick={addressCheck.retry}
                >
                  {addressCheck.retrying ? "Checking…" : "Try again"}
                </Button>
              </div>
            ) : null}
          </Field>
          {retry || error ? <p role="alert">{retry ?? error}</p> : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={close}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !slug || !original?.site}>
              {retry ? "Try again" : "Create draft"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CopyMenuItem({
  article,
  open,
}: {
  article: boolean;
  open: () => void;
}) {
  const modified = useFormModified();

  return (
    <Button
      role="menuitem"
      tabIndex={-1}
      type="button"
      variant="ghost"
      size="sm"
      className="w-full"
      disabled={modified}
      onClick={open}
    >
      <span className="me-auto">
        {article ? "Copy as article" : "Copy as page"}
      </span>
    </Button>
  );
}
