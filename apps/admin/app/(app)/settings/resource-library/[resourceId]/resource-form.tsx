"use client";

import { RESOURCE_LIMITS } from "@asym/api/resource-library/answer";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { useId } from "react";
import type { ReactNode } from "react";

import { TextField } from "../../editor-parts";

import type { ResourceDraft } from "@asym/api/resource-library/answer";

export function CheckedStatement({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();

  return (
    <Field orientation="horizontal">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        expandTouchTarget
      />
      <FieldLabel htmlFor={id} className="leading-normal font-normal">
        {children}
      </FieldLabel>
    </Field>
  );
}

const FIELDS = [
  { word: "title", label: "Title" },
  {
    word: "description",
    label: "Description",
    hint: "Say what it helps with and when to use it.",
    multiline: true,
  },
  {
    word: "link",
    label: "Web address",
    hint: "The full address of a public page, starting with https://.",
  },
  {
    word: "category",
    label: "Category (optional)",
    hint: "Missionaries can filter by it.",
  },
  { word: "language", label: "Language (optional)" },
  {
    word: "format",
    label: "Format (optional)",
    hint: "For example, web page, video or PDF.",
  },
  {
    word: "size",
    label: "Length or size (optional)",
    hint: "Only if you know it.",
  },
] as const;

export function ResourceForm({
  resource,
  linkProblem,
  onChange,
}: {
  resource: ResourceDraft;
  linkProblem: string | undefined;
  onChange: (resource: ResourceDraft) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      {FIELDS.map(({ word, ...field }) => (
        <TextField
          key={word}
          {...field}
          value={resource[word]}
          limit={RESOURCE_LIMITS[word]}
          problem={word === "link" ? linkProblem : undefined}
          onChange={(value) => onChange({ ...resource, [word]: value })}
        />
      ))}
      <FieldSet>
        <FieldLegend>Who can see it</FieldLegend>
        <FieldDescription>
          Nobody sees a resource until you choose and publish.
        </FieldDescription>
        <CheckedStatement
          checked={resource.audience.length > 0}
          onChange={(checked) =>
            onChange({ ...resource, audience: checked ? ["missionaries"] : [] })
          }
        >
          Missionaries
        </CheckedStatement>
      </FieldSet>
    </div>
  );
}
