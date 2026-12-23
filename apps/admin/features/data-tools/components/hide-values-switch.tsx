"use client";

import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Switch } from "@asym/ui/components/shadcn/switch";
import { unstable_rethrow } from "next/navigation";
import { useId, useOptimistic, useState, useTransition } from "react";

import { setHideValues } from "../actions";

export function HideValuesSwitch({ hidden }: { hidden: boolean }) {
  const id = useId();
  const announceStatus = useStatusAnnouncer();
  const [shown, setShown] = useOptimistic(hidden);
  const [notSaved, setNotSaved] = useState(false);
  const [saving, startSaving] = useTransition();

  const words = shown
    ? DATA_TOOLS_WORDS.valuesHidden
    : DATA_TOOLS_WORDS.valuesShown;

  const change = (hide: boolean) => {
    if (saving) {
      return;
    }

    startSaving(async () => {
      setShown(hide);
      setNotSaved(false);

      try {
        await setHideValues(hide);
        announceStatus(
          hide ? DATA_TOOLS_WORDS.valuesHidden : DATA_TOOLS_WORDS.valuesShown,
        );
      } catch (error) {
        unstable_rethrow(error);
        setNotSaved(true);
        announceStatus(DATA_TOOLS_WORDS.hideValuesNotSaved);
      }
    });
  };

  return (
    <Field orientation="horizontal" className="w-auto">
      <Switch
        id={id}
        checked={shown}
        onCheckedChange={change}
        aria-describedby={`${id}-state`}
      />
      <FieldContent>
        <FieldLabel htmlFor={id}>{DATA_TOOLS_WORDS.hideValues}</FieldLabel>
        <FieldDescription id={`${id}-state`}>
          {notSaved ? DATA_TOOLS_WORDS.hideValuesNotSaved : words}
        </FieldDescription>
      </FieldContent>
    </Field>
  );
}
