"use client";

import { characterCount } from "@asym/api/starting-guide/answer";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useEffect } from "react";

const TIME_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
};

export function Moment({ at }: { at: string }) {
  const { formatDateTime } = useLocaleFormat();

  return <time dateTime={at}>{formatDateTime(at, TIME_FORMAT)}</time>;
}

export function useWarnBeforeUnload(when: boolean) {
  useEffect(() => {
    if (!when) {
      return () => undefined;
    }

    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);

    return () => window.removeEventListener("beforeunload", warn);
  }, [when]);
}

interface TextFieldProps {
  label: string;
  value: string;
  limit: number;
  multiline?: boolean;
  hint?: string;
  problem?: string;
  onChange: (value: string) => void;
}

export function TextField({
  label,
  value,
  limit,
  multiline = false,
  hint,
  problem,
  onChange,
}: TextFieldProps) {
  const used = characterCount(value);
  const count = `${used} of ${limit} characters`;
  const described = hint ? `${hint} ${count}` : count;

  return (
    <LabeledField
      label={label}
      description={described}
      error={
        used > limit
          ? `${count}. Shorten this by ${used - limit} to save.`
          : problem
      }
    >
      {multiline ? (
        <Textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </LabeledField>
  );
}
