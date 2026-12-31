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
import { useConfig, useFormModified } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";

import { formatAdminURL } from "payload/shared";
import { useState } from "react";
import { z } from "zod";

import { runDetached } from "../../../../../lib/detached";
import { omittedSections } from "../../../../cms/page-family";
import { normalizeWebAddressSegment } from "../../../../cms/web-address";
import { WEB_STUDIO_COLLECTION_CONFIGS } from "../../collections/config";
import {
  useDocumentReleaseHead,
  documentReferenceId,
} from "../../collections/shared/document-workspace/use-document-release-head";
import { buildWebStudioCreateFromTemplateUrl } from "../../flows/web-studio-create-api";
import { useRouter } from "../../routing";
import { useTemplateRetry } from "../../shell/web-studio-document-create";

const savedPage = z.object({
  id: z.string(),
  updatedAt: z.string(),
  site: documentReferenceId,
  layout: z
    .array(z.object({ blockType: z.string(), body: z.json().optional() }))
    .nullish(),
});

const copyResult = z.object({
  id: z.string().optional(),
  error: z.string().optional(),
});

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
    setError(result?.error ?? "We couldn’t create the draft. Try again.");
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
          <Field>
            <FieldLabel htmlFor="copy-address">Web address</FieldLabel>
            <Input
              id="copy-address"
              required
              autoComplete="off"
              value={address}
              readOnly={saving || Boolean(retry)}
              onChange={(event) => setAddress(event.target.value)}
              aria-describedby="copy-path"
            />
            <FieldDescription id="copy-path">
              {slug ? (
                <span className="wrap-anywhere">/{slug}</span>
              ) : (
                "Choose a different address for this draft."
              )}
            </FieldDescription>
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
