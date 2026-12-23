"use client";

import {
  POLICY_ANSWERS,
  POLICY_REASON_LIMIT,
  policyChoicesSchema,
} from "@asym/api/admin/accounting/answer";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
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
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { runDetached } from "../_lib/route-guards";
import { loadPostingSetup, policyQueryKey } from "./accounting-api";
import {
  ANSWERS,
  CHOICES,
  CHOICE_WORDS,
  changesBetween,
} from "./gift-rules-words";
import { NotCovered, RuleList } from "./rule-list";

import type { ConfirmPolicy } from "./accounting-api";
import type { Answer, Choice } from "./gift-rules-words";
import type {
  PolicyChoices,
  PolicyRules,
  PostingSetup,
} from "@asym/api/admin/accounting/answer";

export interface Confirmation {
  command: Omit<ConfirmPolicy, "commandId">;
  rules: PolicyRules;
}

interface Problem {
  field: "reason" | "accepted";
  message: string;
}

const NOT_ACCEPTED = "Tick the box to confirm the rules.";

function problemsOf(replacing: boolean, reason: string, accepted: boolean) {
  const problems: Problem[] = [];

  if (replacing && !reason) {
    problems.push({ field: "reason", message: "Say why the rules change." });
  } else if ((reason.match(/./gsu) ?? []).length > POLICY_REASON_LIMIT) {
    problems.push({
      field: "reason",
      message: `Keep the reason to ${POLICY_REASON_LIMIT} characters or fewer.`,
    });
  }

  if (!accepted) {
    problems.push({ field: "accepted", message: NOT_ACCEPTED });
  }

  return problems;
}

function ChoiceField({
  choice,
  value,
  onChange,
}: {
  choice: Choice;
  value: Answer;
  onChange: (answer: Answer) => void;
}) {
  const id = useId();
  const { question } = CHOICE_WORDS[choice];

  return (
    <FieldSet>
      <FieldLegend id={`${id}-legend`} variant="label">
        {question}
      </FieldLegend>
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        value={value}
        onValueChange={(given) => {
          const answer = policyChoicesSchema.shape[choice].safeParse(given);

          if (answer.success) {
            onChange(answer.data);
          }
        }}
      >
        {POLICY_ANSWERS.map((answer) => (
          <Field key={answer} orientation="horizontal">
            <RadioGroupItem
              id={`${id}-${answer}`}
              value={answer}
              aria-describedby={`${id}-${answer}-description`}
            />
            <FieldContent>
              <FieldLabel htmlFor={`${id}-${answer}`}>
                {ANSWERS[answer].title}
              </FieldLabel>
              <FieldDescription id={`${id}-${answer}-description`}>
                {ANSWERS[answer].description}
              </FieldDescription>
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
    </FieldSet>
  );
}

function Changes({ from, to }: { from: PolicyChoices; to: PolicyChoices }) {
  const headingId = useId();
  const changed = changesBetween(from, to);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h4 id={headingId} className="text-sm font-medium">
        What changes
      </h4>
      {changed.length > 0 ? (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
          {changed.map((choice) => (
            <li key={choice}>
              {CHOICE_WORDS[choice].title}: from “{ANSWERS[from[choice]].title}”
              to “{ANSWERS[to[choice]].title}”.
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm">
          Nothing changes. Confirming again keeps the same rules under a new
          version.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        The new version applies from the moment you confirm it. Earlier versions
        stay as they were.
      </p>
    </section>
  );
}

function RulesNotShown({
  failed,
  onRetry,
}: {
  failed: boolean;
  onRetry: () => void;
}) {
  if (!failed) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading the rules…
      </p>
    );
  }

  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>These rules couldn’t load</AlertTitle>
      <AlertDescription>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

export function GiftRulesForm({
  setup,
  pending,
  onConfirm,
  onCancel,
  children,
}: {
  setup: PostingSetup;
  pending: boolean;
  onConfirm: (confirmation: Confirmation) => void;
  onCancel: (() => void) | null;
  children?: ReactNode;
}) {
  const id = useId();
  const summary = useRef<HTMLDivElement>(null);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  const acceptedField = useRef<HTMLElement>(null);
  const [choices, setChoices] = useState(setup.proposed.choices);
  const [reason, setReason] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [checked, setChecked] = useState(false);
  const [inForce] = setup.versions;
  const asShown = changesBetween(setup.proposed.choices, choices).length === 0;

  const other = useQuery({
    queryKey: policyQueryKey(choices),
    queryFn: ({ signal }) => loadPostingSetup(choices, signal),
    enabled: !asShown,
    retry: false,
  });

  const loaded = other.data?.state === "found" ? other.data.setup : null;
  const shown = asShown ? setup : loaded;

  const problems = checked
    ? problemsOf(inForce !== undefined, reason.trim(), accepted)
    : [];

  const messageOf = (field: Problem["field"]) =>
    problems.find((problem) => problem.field === field)?.message;

  const acceptedProblem = messageOf("accepted");

  const choose = (choice: Choice, answer: Answer) => {
    setChoices((current) => ({ ...current, [choice]: answer }));
    setAccepted(false);
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending || !shown) {
      return;
    }

    if (problemsOf(inForce !== undefined, reason.trim(), accepted).length > 0) {
      setChecked(true);
      requestAnimationFrame(() => summary.current?.focus());

      return;
    }

    onConfirm({
      command: {
        legalEntityId: shown.legalEntityId,
        choices,
        expectedVersion: setup.version,
        contentSha256: shown.proposed.contentSha256,
        accepted: true,
        reason: inForce ? reason.trim() : null,
      },
      rules: shown.proposed,
    });
  };

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-6">
      {problems.length > 0 ? (
        <Alert ref={summary} tabIndex={-1} variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>The rules aren’t confirmed yet</AlertTitle>
          <AlertDescription>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {problems.map(({ field, message }) => (
                <li key={field}>
                  <a
                    href={`#${id}-${field}`}
                    className="underline underline-offset-4"
                    onClick={(event) => {
                      event.preventDefault();
                      (field === "reason"
                        ? reasonField
                        : acceptedField
                      ).current?.focus();
                    }}
                  >
                    {message}
                  </a>
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      {children}
      {CHOICES.map((choice) => (
        <ChoiceField
          key={choice}
          choice={choice}
          value={choices[choice]}
          onChange={(answer) => choose(choice, answer)}
        />
      ))}
      {shown ? (
        <>
          <RuleList
            rules={shown.proposed}
            title="The rules you’re confirming"
          />
          <NotCovered rules={shown.proposed} />
        </>
      ) : (
        <RulesNotShown
          failed={other.isError}
          onRetry={() => runDetached(other.refetch())}
        />
      )}
      {inForce ? (
        <>
          <Changes from={inForce.choices} to={choices} />
          <LabeledField
            label="Why are the rules changing?"
            description="Your team and your accountant will see this."
            error={messageOf("reason")}
          >
            <Textarea
              ref={reasonField}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={3}
            />
          </LabeledField>
        </>
      ) : null}
      <Field
        orientation="horizontal"
        data-invalid={acceptedProblem !== undefined}
      >
        <Checkbox
          ref={acceptedField}
          id={`${id}-accepted`}
          checked={accepted}
          onCheckedChange={setAccepted}
          aria-invalid={acceptedProblem !== undefined}
          aria-describedby={
            acceptedProblem ? `${id}-accepted-problem` : undefined
          }
          expandTouchTarget
        />
        <FieldContent>
          <FieldLabel htmlFor={`${id}-accepted`} className="font-normal">
            {setup.proposed.acceptance}
          </FieldLabel>
          {acceptedProblem ? (
            <FieldError id={`${id}-accepted-problem`}>
              {acceptedProblem}
            </FieldError>
          ) : null}
        </FieldContent>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={pending || !shown}
          focusableWhenDisabled
        >
          {pending ? "Confirming…" : "Confirm rules"}
        </Button>
        {onCancel ? (
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            disabled={pending}
          >
            Keep current rules
          </Button>
        ) : null}
      </div>
    </form>
  );
}
