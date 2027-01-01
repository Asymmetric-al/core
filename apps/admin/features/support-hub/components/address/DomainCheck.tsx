"use client";

import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { useDomainCheck } from "../../hooks/use-support-address";
import { domainAnswerWords } from "../../lib/address-obstacles";

import { RefusedWrite } from "@/features/mission-control/route-answer";

const UNANSWERED =
  "The check didn’t finish. Nothing was changed by it. Check again.";

const failureWords = (error: Error) =>
  error instanceof RefusedWrite ? error.message : UNANSWERED;

function useSpokenCheck() {
  const check = useDomainCheck();
  const announce = useStatusAnnouncer();

  const run = (domain: string) => {
    if (check.isPending) {
      return;
    }

    announce("");
    check.mutate(domain, {
      onSuccess: (answer) =>
        announce(`${domain}: ${domainAnswerWords(answer)}`),
      onError: (failure) => announce(failureWords(failure)),
    });
  };

  return { ...check, run };
}

export function CheckDomain({
  about,
  action,
  children,
  domain,
}: {
  about?: string;
  action?: string;
  children?: ReactNode;
  domain: string;
}) {
  const { data, error, isPending, run } = useSpokenCheck();
  const answer = data ? domainAnswerWords(data) : about;
  const words = error ? failureWords(error) : answer;

  return (
    <div className="flex flex-col items-start gap-2">
      {words ? <p className="text-sm leading-relaxed">{words}</p> : null}
      {children}
      <Button
        type="button"
        variant="outline"
        size="multiline"
        disabled={isPending}
        focusableWhenDisabled
        onClick={() => run(domain)}
      >
        {isPending ? "Checking…" : (action ?? `Check ${domain}`)}
      </Button>
    </div>
  );
}

export function CheckNamedDomain() {
  const { data, error, isPending, reset, run } = useSpokenCheck();
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const [isMissing, setIsMissing] = useState(false);
  const refusal = error instanceof RefusedWrite ? error.message : undefined;

  return (
    <form
      noValidate
      className="flex flex-col items-start gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const domain = typed.trim();
        setIsMissing(domain === "");

        if (domain === "") {
          field.current?.focus();
        } else {
          run(domain);
        }
      }}
    >
      <LabeledField
        className="w-full sm:max-w-sm"
        label="Domain for forwarded mail"
        description="For example, in.example.org"
        error={isMissing ? "Enter the domain." : refusal}
      >
        <Input
          ref={field}
          type="text"
          inputMode="url"
          dir="ltr"
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={typed}
          readOnly={isPending}
          onChange={(event) => {
            setTyped(event.target.value);
            setIsMissing(false);
            reset();
          }}
        />
      </LabeledField>
      {data ? (
        <p className="text-sm leading-relaxed">{domainAnswerWords(data)}</p>
      ) : null}
      {error && refusal === undefined ? (
        <p className="text-sm leading-relaxed">{UNANSWERED}</p>
      ) : null}
      <Button
        type="submit"
        variant="outline"
        disabled={isPending}
        focusableWhenDisabled
      >
        {isPending ? "Checking…" : "Check this domain"}
      </Button>
    </form>
  );
}
