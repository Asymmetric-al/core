"use client";

import {
  POLICY_ANSWERS,
  POLICY_BLOCKED,
  POLICY_REASON_LIMIT,
  policyChoicesSchema,
} from "@asym/api/admin/accounting/answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  ACCOUNTING_QUERY_KEY,
  loadPostingSetup,
  policyQueryKey,
} from "./accounting-api";
import { ProblemSummary, TickBox, focusSoon } from "./books-form";
import {
  COST_RULE_TITLE,
  costRuleChanged,
  costRuleInWords,
} from "./cost-rule-words";
import {
  ANSWERS,
  CHOICES,
  CHOICE_WORDS,
  changesBetween,
  newerRulesInWords,
} from "./gift-rules-words";
import {
  NativeFields,
  nativeChoicesOf,
  nativeDraftOf,
  nativeProblems,
} from "./native-fields";
import { NATIVE_WORDS, nativeAnswer, nativeChanges } from "./native-words";
import { NotCovered, RuleList } from "./rule-list";
import { TextField } from "./text-field";

import type { ConfirmPolicy } from "./accounting-api";
import type { Answer, Choice } from "./gift-rules-words";
import type {
  CostFund,
  PolicyChoices,
  PolicyRules,
  PostingSetup,
} from "@asym/api/admin/accounting/answer";

export interface Confirmation {
  command: Omit<ConfirmPolicy, "commandId">;
  rules: PolicyRules;
}

export function reasonFor(replacing: boolean, reason: string) {
  if (replacing && !reason) {
    return "Say why the rules change.";
  }

  return (reason.match(/./gsu) ?? []).length > POLICY_REASON_LIMIT
    ? `Keep the reason to ${POLICY_REASON_LIMIT} characters or fewer.`
    : undefined;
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

function changesInWords(
  from: PolicyChoices,
  to: PolicyChoices,
  costFunds: readonly CostFund[],
) {
  const gifts = changesBetween(from, to).map((choice) => ({
    title: CHOICE_WORDS[choice].title,
    before: ANSWERS[from[choice]].title,
    after: ANSWERS[to[choice]].title,
  }));

  const { nativeBooks: before } = from;
  const { nativeBooks: after } = to;

  const native =
    before && after
      ? nativeChanges(before, after).map((choice) => ({
          title: NATIVE_WORDS[choice].title,
          before: nativeAnswer(before, choice),
          after: nativeAnswer(after, choice),
        }))
      : [];

  const costs =
    before && after && costRuleChanged(before, after)
      ? [
          {
            title: COST_RULE_TITLE,
            before: costRuleInWords(before.processor_costs, costFunds),
            after: costRuleInWords(after.processor_costs, costFunds),
          },
        ]
      : [];

  return [...gifts, ...native, ...costs].map(
    ({ title, before: was, after: is }) =>
      `${title}: from “${was}” to “${is}”.`,
  );
}

function coverageChange(from: PolicyChoices, to: PolicyChoices) {
  if (!from.nativeBooks && to.nativeBooks) {
    return ["The rules now also hold your answers for books kept in Asym."];
  }

  return from.nativeBooks && !to.nativeBooks
    ? ["The rules no longer hold your answers for books kept in Asym."]
    : [];
}

function Changes({
  from,
  to,
  newer,
  costFunds,
}: {
  from: PolicyChoices;
  to: PolicyChoices;
  newer: readonly string[];
  costFunds: readonly CostFund[];
}) {
  const headingId = useId();

  const changed = [
    ...newer,
    ...changesInWords(from, to, costFunds),
    ...coverageChange(from, to),
  ];

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h4 id={headingId} className="text-sm font-medium">
        What changes
      </h4>
      {changed.length > 0 ? (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
          {changed.map((words) => (
            <li key={words}>{words}</li>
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

export function RulesNotShown({
  problem,
  onRetry,
}: {
  problem: string | undefined;
  onRetry: () => void;
}) {
  if (problem === undefined) {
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
        <p>{problem}</p>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

const sameChoices = (one: PolicyChoices, other: PolicyChoices) =>
  changesInWords(one, other, []).length + coverageChange(one, other).length ===
  0;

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

  const [gifts, setGifts] = useState(() => {
    const { refunds, lostDisputes } = setup.proposed.choices;

    return { refunds, lostDisputes };
  });

  const [native, setNative] = useState(() => {
    const { nativeBooks } = setup.proposed.choices;

    return nativeBooks ? nativeDraftOf(nativeBooks) : null;
  });

  const [reason, setReason] = useState("");
  const [ticked, setTicked] = useState("");
  const [checked, setChecked] = useState(false);

  const [{ expectedVersion, inForce }] = useState({
    expectedVersion: setup.version,
    inForce: setup.versions[0],
  });

  const wrongAmounts = native ? nativeProblems(id, native) : [];
  const nativeBooks = native ? nativeChoicesOf(native) : undefined;
  const choices = nativeBooks === null ? null : { ...gifts, nativeBooks };

  const asShown =
    choices !== null && sameChoices(setup.proposed.choices, choices);

  const queryClient = useQueryClient();

  const other = useQuery({
    queryKey: policyQueryKey(choices ?? setup.proposed.choices),
    queryFn: ({ signal }) => loadPostingSetup(choices, signal),
    enabled: choices !== null && !asShown,
    retry: false,
  });

  const loaded =
    choices && other.data?.state === "found" ? other.data.setup : null;

  const notLoaded =
    other.data?.state === "blocked"
      ? POLICY_BLOCKED[other.data.reason]
      : other.error?.message;

  const shown = asShown ? setup : loaded;
  const waitsForRules = choices !== null && shown === null;
  const { acceptance } = (shown ?? setup).proposed;
  const accepted = shown !== null && ticked === shown.proposed.contentSha256;

  const now = [
    ...wrongAmounts.map(({ id: field, title, message }) => ({
      id: field,
      message,
      shown: `${title}: ${message}`,
    })),
    {
      id: `${id}-reason`,
      message: reasonFor(inForce !== undefined, reason.trim()),
    },
    {
      id: `${id}-accepted`,
      message:
        (shown !== null || (choices !== null && notLoaded === undefined)) &&
        !accepted
          ? "Tick the box to confirm the rules."
          : undefined,
    },
  ];

  const problems = now.flatMap(({ id: field, message, ...words }) =>
    checked && message !== undefined
      ? [{ id: field, message: "shown" in words ? words.shown : message }]
      : [],
  );

  const messageOf = (field: string) =>
    checked ? now.find((problem) => problem.id === field)?.message : undefined;

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending || waitsForRules) {
      return;
    }

    if (
      now.some(({ message }) => message !== undefined) ||
      !choices ||
      !shown
    ) {
      setChecked(true);
      focusSoon(summary);

      return;
    }

    onConfirm({
      command: {
        legalEntityId: shown.legalEntityId,
        choices,
        expectedVersion,
        contentSha256: ticked,
        accepted: true,
        reason: inForce ? reason.trim() : null,
      },
      rules: shown.proposed,
    });
  };

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-6">
      {problems.length > 0 ? (
        <ProblemSummary
          ref={summary}
          title="The rules aren’t confirmed yet"
          problems={problems}
        />
      ) : null}
      {children}
      {CHOICES.map((choice) => (
        <ChoiceField
          key={choice}
          choice={choice}
          value={gifts[choice]}
          onChange={(answer) => {
            setGifts((current) => ({ ...current, [choice]: answer }));
            setTicked("");
          }}
        />
      ))}
      {native ? (
        <NativeFields
          id={id}
          draft={native}
          costFunds={setup.costFunds}
          onChange={(next) => {
            setNative(next);
            setTicked("");
          }}
          messageOf={messageOf}
        />
      ) : null}
      {shown ? (
        <>
          <RuleList
            rules={shown.proposed}
            costFunds={setup.costFunds}
            title="The rules you’re confirming"
          />
          <NotCovered
            rules={shown.proposed}
            inAsym={setup.proposed.choices.nativeBooks !== undefined}
          />
        </>
      ) : null}
      {choices === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          Fill in what’s missing to see the rules you’re confirming.
        </p>
      ) : null}
      {waitsForRules ? (
        <RulesNotShown
          problem={notLoaded}
          onRetry={() =>
            runDetached(
              queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY }),
            )
          }
        />
      ) : null}
      {inForce ? (
        <>
          {choices ? (
            <Changes
              from={inForce.choices}
              to={choices}
              newer={newerRulesInWords(inForce, (shown ?? setup).proposed)}
              costFunds={setup.costFunds}
            />
          ) : null}
          <TextField
            id={`${id}-reason`}
            label="Why are the rules changing?"
            description="Your team and your accountant will see this."
            value={reason}
            onChange={setReason}
            problem={messageOf(`${id}-reason`)}
            multiline
          />
        </>
      ) : null}
      <TickBox
        id={`${id}-accepted`}
        checked={accepted}
        disabled={shown === null}
        onChange={(tick) =>
          setTicked(tick && shown ? shown.proposed.contentSha256 : "")
        }
        problem={messageOf(`${id}-accepted`)}
      >
        {acceptance}
      </TickBox>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={pending || waitsForRules}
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
