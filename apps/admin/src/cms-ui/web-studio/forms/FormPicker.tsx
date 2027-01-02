"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { MISSING_FORM } from "@asym/lib/cms/public-form";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useConfig, useField, useFormFields } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { z } from "zod";

import { useOwnField } from "../collections/shared/document-workspace/held-document";
import { documentReferenceId } from "../collections/shared/document-workspace/use-document-release-head";
import type { RelationshipFieldClientProps } from "payload";

const CHOOSE_ANOTHER_PAGE = "Choose another page or stay on this page.";

const LIST_ROWS = budgetLimit("studio.listRows");

const list = z.array(z.object({ id: z.string(), title: z.string() }));

const answer = z.object({ docs: list, hasNextPage: z.boolean().optional() });

function useDocuments(path: string | null, paged = false) {
  const {
    config: { serverURL, routes },
  } = useConfig();

  const url = `${serverURL}${routes.api}/${path}`;

  return useQuery({
    queryKey: ["web-studio", "form-choices", url, paged],
    enabled: Boolean(path),
    queryFn: async ({ signal }) => {
      const documents: z.infer<typeof list> = [];

      for (let page = 1; ; page += 1) {
        const response = await fetch(
          paged ? `${url}&limit=${LIST_ROWS}&page=${page}` : url,
          { signal, credentials: "include", cache: "no-store" },
        );

        if (!response.ok) {
          throw new Error("Couldn’t load the list.");
        }

        const data: unknown = await response.json();
        const { docs, hasNextPage } = answer.parse(data);

        documents.push(...docs);

        if (!paged || !hasNextPage) {
          return documents;
        }
      }
    },
  });
}

export function FormPlacements({
  id,
}: {
  id: string | number | null | undefined;
}) {
  const unsaved = id === null || id === undefined;
  const pages = useDocuments(unsaved ? null : `forms/${id}/placements`);

  if (unsaved || pages.data?.length === 0) {
    return "This form isn’t on a page yet.";
  }

  if (!pages.data) {
    return pages.isError
      ? "Couldn’t check the pages. Reload to try again."
      : "Checking pages…";
  }

  return <>On {pages.data.map((page) => page.title).join(", ")}.</>;
}

function useSiteDocuments(collection: "forms" | "pages") {
  const site = useFormFields(([state]) =>
    documentReferenceId.parse(state.site?.value),
  );

  const documents = useDocuments(
    site
      ? `${collection}?where[site][equals]=${encodeURIComponent(site)}&depth=0&sort=-createdAt,id&select[title]=true&draft=true`
      : null,
    true,
  );

  return { site, documents };
}

export function PageAfterSending() {
  const { value } = useField<string | null>({ path: "confirmationPage" });
  const { documents } = useSiteDocuments("pages");
  const id = documentReferenceId.parse(value);

  if (id === null) {
    return null;
  }

  if (!documents.data) {
    return documents.isError
      ? ". Then they go to another page, which couldn’t be checked. Reload to try again."
      : null;
  }

  const page = documents.data.find((doc) => doc.id === id);

  return page
    ? `. Then they go to the page “${page.title}”.`
    : `. ${CHOOSE_ANOTHER_PAGE}`;
}

export function SiteDocumentPicker({
  confirmation = false,
  path,
  readOnly,
}: {
  confirmation?: boolean;
  path?: string;
  readOnly?: boolean;
}) {
  const { site, documents } = useSiteDocuments(
    confirmation ? "pages" : "forms",
  );

  const field = useOwnField<string | null>(
    confirmation
      ? { path: "confirmationPage" }
      : { potentiallyStalePath: path },
  );

  const id = useId();
  const value = documentReferenceId.parse(field.value);

  const items = (documents.data ?? []).map((doc) => ({
    label: doc.title,
    value: doc.id,
  }));

  const missing =
    value !== null &&
    documents.data !== undefined &&
    !items.some((item) => item.value === value);

  const label = confirmation ? "Page after sending (optional)" : "Form";

  if (confirmation) {
    items.unshift({ label: "Stay on this page", value: "none" });
  }

  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Select
        items={items}
        disabled={
          readOnly ||
          field.disabled ||
          field.isHeld ||
          !documents.data ||
          !items.length
        }
        value={value ?? (confirmation ? "none" : null)}
        onValueChange={(next) => field.setValue(next === "none" ? null : next)}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue
            placeholder={site ? "Choose a form" : "Choose a website first"}
          />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {documents.isError && (
        <p role="alert">Couldn’t load the list. Reload to try again.</p>
      )}
      {missing && (
        <p role="alert">{confirmation ? CHOOSE_ANOTHER_PAGE : MISSING_FORM}</p>
      )}
      {!confirmation && documents.data?.length === 0 && (
        <p>Save a form in Forms first, then return to this page.</p>
      )}
      {field.showError && <p role="alert">{field.errorMessage}</p>}
    </div>
  );
}

export function FormPicker({ path, readOnly }: RelationshipFieldClientProps) {
  return (
    <div className="grid gap-2">
      <p className="text-sm text-muted-foreground">
        You can preview this form, but this page can’t go live until messages
        have a place to arrive.
      </p>
      <SiteDocumentPicker path={path} readOnly={readOnly} />
    </div>
  );
}
