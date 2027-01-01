"use client";

import type { SupportCover } from "@asym/api/admin/support-hub/answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import * as React from "react";

export type StaffMember = NonNullable<SupportCover["staff"]>[number];

export const NO_NAME = "Name not set";

export function NobodyToChoose() {
  return (
    <div className="flex flex-col items-start gap-2 text-sm text-foreground">
      <p>Only a support agent can cover an inbox, and nobody is one yet.</p>
      <Link
        href="/support/settings/collaborators"
        className={buttonVariants({ variant: "link" })}
      >
        Choose who can answer
      </Link>
    </div>
  );
}

export function PeopleChoice({
  legend,
  showLegend = false,
  agents,
  chosen,
  isEmpty,
  readOnly,
  onChange,
}: {
  legend: string;
  showLegend?: boolean;
  agents: StaffMember[];
  chosen: string[];
  isEmpty: boolean;
  readOnly: boolean;
  onChange: (chosen: string[]) => void;
}) {
  const formId = React.useId();
  const errorId = `${formId}-error`;

  return (
    <FieldSet aria-describedby={isEmpty ? errorId : undefined}>
      <FieldLegend variant="label" className={showLegend ? "" : "sr-only"}>
        {legend}
      </FieldLegend>
      <FieldGroup
        data-slot="checkbox-group"
        className="max-h-96 overflow-y-auto p-1"
      >
        {agents.map((person) => {
          const id = `${formId}-${person.id}`;

          return (
            <Field key={person.id} orientation="horizontal">
              <Checkbox
                id={id}
                expandTouchTarget
                readOnly={readOnly}
                checked={chosen.includes(person.id)}
                onCheckedChange={(checked) =>
                  onChange(
                    checked
                      ? [...chosen, person.id]
                      : chosen.filter((other) => other !== person.id),
                  )
                }
                aria-describedby={person.email ? `${id}-email` : undefined}
              />
              <FieldContent className="min-w-0">
                <FieldLabel htmlFor={id}>{person.name ?? NO_NAME}</FieldLabel>
                {person.email ? (
                  <FieldDescription id={`${id}-email`}>
                    {person.email}
                  </FieldDescription>
                ) : null}
              </FieldContent>
            </Field>
          );
        })}
      </FieldGroup>
      {isEmpty ? (
        <FieldError id={errorId}>Choose at least one person.</FieldError>
      ) : null}
    </FieldSet>
  );
}
