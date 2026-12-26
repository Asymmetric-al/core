"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldContent,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { AlertTriangle } from "lucide-react";
import { useState } from "react";

import { RereadFailed } from "./worker-display";
import { workersHref } from "./worker-view";
import type {
  AliasSource,
  AliasWarning,
  SecurityLevel,
  WorkerRequestError,
} from "./workers-api";

const PSEUDONYM_LABEL =
  "This name is already a pseudonym. It is not the worker's real name.";

const SOURCE_NAMES: Record<AliasSource, string> = {
  display_name: "the display name",
  legal_name: "the legal name",
  profile: "a name on their login profile",
  profile_revision: "a name on their public profile",
  fund: "a fund's name",
};

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

type Asked = { alias: string; level: SecurityLevel | null; confirmed: boolean };

export function useAliasConfirmation(
  alias: string | undefined,
  level: SecurityLevel | null,
) {
  const [asked, setAsked] = useState<Asked | null>(null);

  const shown =
    asked !== null && asked.alias === alias && asked.level === level
      ? asked
      : null;

  return {
    asked: shown !== null,
    confirmed: shown?.confirmed === true,
    confirm: (confirmed: boolean) =>
      setAsked((current) => current && { ...current, confirmed }),
    clear: () => setAsked(null),
    refused: ({ code }: WorkerRequestError) => {
      if (code === "ALIAS_ALREADY_KNOWN" && alias !== undefined) {
        setAsked({ alias, level, confirmed: false });

        return true;
      }

      if (code === "PSEUDONYM_NOT_CONFIRMABLE") {
        setAsked(null);

        return true;
      }

      return false;
    },
  };
}

export function PseudonymConfirmation({
  id,
  confirmation,
  disabled,
}: {
  id: string;
  confirmation: ReturnType<typeof useAliasConfirmation>;
  disabled: boolean;
}) {
  if (!confirmation.asked) {
    return null;
  }

  return (
    <Field orientation="horizontal">
      <Checkbox
        id={id}
        checked={confirmation.confirmed}
        disabled={disabled}
        onCheckedChange={(checked) => confirmation.confirm(checked)}
      />
      <FieldContent>
        <FieldLabel htmlFor={id}>{PSEUDONYM_LABEL}</FieldLabel>
      </FieldContent>
    </Field>
  );
}

export function StoredAliasChoice({
  id,
  alias,
  value,
  onChange,
  disabled,
  error,
}: {
  id: string;
  alias: string;
  value: "keep" | "other" | null;
  onChange: (value: "keep" | "other") => void;
  disabled: boolean;
  error?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p id={`${id}-legend`} className="text-sm font-medium">
        Public alias
      </p>
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        aria-required="true"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        disabled={disabled}
        value={value ?? ""}
        onValueChange={(next) => onChange(next === "keep" ? "keep" : "other")}
      >
        <Field orientation="horizontal">
          <RadioGroupItem id={`${id}-keep`} value="keep" />
          <FieldContent>
            <FieldLabel htmlFor={`${id}-keep`}>
              <span className="wrap-anywhere">{`Keep ${alias}`}</span>
            </FieldLabel>
          </FieldContent>
        </Field>
        <Field orientation="horizontal">
          <RadioGroupItem id={`${id}-other`} value="other" />
          <FieldContent>
            <FieldLabel htmlFor={`${id}-other`}>
              Use a different public alias
            </FieldLabel>
          </FieldContent>
        </Field>
      </RadioGroup>
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </div>
  );
}

export function AliasCheckFailed({
  stale,
  onRetry,
}: {
  stale: boolean;
  onRetry: () => void;
}) {
  if (stale) {
    return (
      <RereadFailed
        title="Couldn’t check the public aliases again"
        onRetry={onRetry}
      />
    );
  }

  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      <span>Public aliases could not be checked.</span>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function AliasWarningsSummary({ count }: { count: number }) {
  const one = count === 1;

  return (
    <Alert variant="warning" role="status">
      <AlertTriangle aria-hidden="true" />
      <AlertTitle>
        {one ? "1 public alias to change" : `${count} public aliases to change`}
      </AlertTitle>
      <AlertDescription>
        <Link
          href={workersHref("alias")}
          className="rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
        >
          {one ? "Show this worker" : "Show these workers"}
        </Link>
      </AlertDescription>
    </Alert>
  );
}

export function AliasWarningNotice({ warning }: { warning: AliasWarning }) {
  const repeated = LIST.format(
    warning.sources.map((source) => SOURCE_NAMES[source]),
  );

  return (
    <Alert variant="warning" role="status">
      <AlertTriangle aria-hidden="true" />
      <AlertTitle>Public alias to change</AlertTitle>
      <AlertDescription>
        <p>{`The public alias repeats ${repeated}, so people may know it.`}</p>
        <p>
          {warning.sources.includes("legal_name")
            ? "Choose a different alias with Restrict."
            : "Choose a different alias with Restrict, or enter the same alias there to confirm that it is a pseudonym."}
        </p>
      </AlertDescription>
    </Alert>
  );
}
