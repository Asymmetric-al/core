"use client";

import type { SupportAddressPath } from "@asym/api/admin/support-hub/address-setup-answers";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@asym/ui/components/shadcn/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { useId, useRef, useState } from "react";

import { Disclosure } from "./Disclosure";

const WAYS: { value: SupportAddressPath; title: string; about: string }[] = [
  {
    value: "existing",
    title: "Use an existing Support address",
    about:
      "Keep the address people already use. We'll guide you through connecting incoming mail.",
  },
  {
    value: "new",
    title: "Create a new Support address",
    about: "Set up a dedicated address for this team's Support requests.",
  },
];

export function WayChoice({
  onChosen,
}: {
  onChosen: (way: SupportAddressPath) => void;
}) {
  const id = useId();
  const first = useRef<HTMLSpanElement>(null);
  const [way, setWay] = useState<SupportAddressPath | null>(null);
  const [isAsked, setIsAsked] = useState(false);
  const isMissing = isAsked && way === null;

  return (
    <form
      noValidate
      className="@container flex max-w-3xl flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();

        if (way === null) {
          setIsAsked(true);
          first.current?.focus();
        } else {
          onChosen(way);
        }
      }}
    >
      <h2 id={`${id}-name`} className="text-lg font-semibold">
        Which address do you want to use?
      </h2>
      <RadioGroup
        aria-labelledby={`${id}-name`}
        aria-describedby={isMissing ? `${id}-error` : undefined}
        value={way}
        onValueChange={(chosen) => {
          setWay(WAYS.find(({ value }) => value === chosen)?.value ?? null);
        }}
      >
        <div className="grid gap-3 @xl:grid-cols-2">
          {WAYS.map(({ value, title, about }, index) => (
            <FieldLabel key={value}>
              <Field orientation="horizontal">
                <RadioGroupItem
                  ref={index === 0 ? first : undefined}
                  value={value}
                  aria-labelledby={`${id}-${value}`}
                  aria-describedby={`${id}-${value}-about`}
                  aria-invalid={isMissing}
                />
                <FieldContent>
                  <FieldTitle id={`${id}-${value}`}>{title}</FieldTitle>
                  <FieldDescription id={`${id}-${value}-about`}>
                    {about}
                  </FieldDescription>
                </FieldContent>
              </Field>
            </FieldLabel>
          ))}
        </div>
      </RadioGroup>
      {isMissing ? (
        <FieldError id={`${id}-error`}>Choose one of the two first.</FieldError>
      ) : null}
      <Disclosure title="Which should I use?">
        <p>
          Keep the existing address when people already write to it, and
          everyone on your staff may read all the mail it gets. The mailbox
          stays where it is, and its mail service sends new mail on to Asym.
        </p>
        <p>
          Create a new address when there is none yet, or when the existing
          mailbox also gets private mail, such as mail about staff or Member
          Care. Then only mail to the new address comes here.
        </p>
      </Disclosure>
      <Button type="submit" className="self-start">
        Continue
      </Button>
    </form>
  );
}
