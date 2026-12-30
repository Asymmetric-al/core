"use client";

import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { FieldTitle } from "@asym/ui/components/shadcn/field";
import { LayoutTemplate } from "lucide-react";
import { createContext, useContext, useId } from "react";

import { StudioSelectField } from "./studio-flow-frame";
import { STARTER_SEEDS } from "../../../cms/starters/catalog";
import { isPageFamily } from "../../../cms/page-family";
import type { PageFamily } from "../../../cms/page-family";
import { Link } from "../routing";

export type StudioPageFamily = PageFamily;

export type StudioTemplateDoc = {
  id: string;
  name: string;
  templateKey: string;
  family: StudioPageFamily;
  description: string;
};

export const STUDIO_PAGE_FAMILIES: Record<
  StudioPageFamily,
  { label: string; description: string }
> = {
  standard: {
    label: "Page",
    description: "About, events and campaign pages.",
  },
  article: { label: "Article", description: "A dated story or news item." },
  missionary: {
    label: "Giving page",
    description: "A support page for one missionary.",
  },
  project: {
    label: "Project page",
    description: "A landing page for one fund.",
  },
};

const StarterFamilies = createContext<readonly PageFamily[]>([
  "standard",
  "article",
]);

export function StudioStarterFamilies({
  families,
  children,
}: {
  families: readonly PageFamily[];
  children: React.ReactNode;
}) {
  return <StarterFamilies value={families}>{children}</StarterFamilies>;
}

export function useStudioTemplates() {
  const families = useContext(StarterFamilies);

  return STUDIO_TEMPLATES.filter((template) =>
    families.includes(template.family),
  );
}

export function pageFamilyLabel(family: string | undefined): string | null {
  if (!family) {
    return null;
  }

  return isPageFamily(family) ? STUDIO_PAGE_FAMILIES[family].label : null;
}

export const STUDIO_TEMPLATES: readonly StudioTemplateDoc[] = STARTER_SEEDS.map(
  (starter) => ({
    id: starter.key,
    name: starter.name,
    templateKey: starter.key,
    family: starter.family,
    description: starter.description,
  }),
);

export function StudioTemplateField({
  id,
  preselectedTemplateId,
  value,
  onValueChange,
  galleryHref,
  disabled,
  error,
}: {
  id?: string;
  preselectedTemplateId: string;
  value: string;
  onValueChange: (value: string) => void;
  galleryHref: string;
  disabled?: boolean;
  error?: string;
}) {
  const titleId = useId();
  const templates = useStudioTemplates();
  const chosen = templates.find((item) => item.id === preselectedTemplateId);

  if (chosen) {
    return (
      <div
        role="group"
        aria-labelledby={titleId}
        className="flex flex-col gap-2"
      >
        <FieldTitle id={titleId}>Template</FieldTitle>
        <div
          data-chosen-template=""
          className="flex items-center justify-between gap-3 rounded-lg border bg-muted/40 py-2 pr-2 pl-3"
        >
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <LayoutTemplate
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
            />
            <p className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{chosen.name}</span>
              <span className="text-xs text-muted-foreground">
                {STUDIO_PAGE_FAMILIES[chosen.family].label} template
              </span>
            </p>
          </div>
          {disabled ? null : (
            <Link
              href={galleryHref}
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              Change
            </Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <StudioSelectField
      id={id}
      label="Template"
      disabled={disabled}
      items={templates.flatMap((template) =>
        template.family === "article"
          ? []
          : [
              {
                value: template.id,
                label: template.name,
              },
            ],
      )}
      value={value}
      onValueChange={onValueChange}
      required
      error={error}
      placeholder="Select template"
    />
  );
}
