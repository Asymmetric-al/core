"use client";

import { POLICY_BLOCKED } from "@asym/api/admin/accounting/answer";
import { correctionChoicesSchema } from "@asym/api/admin/accounting/corrections-answer";
import type {
  CorrectionChoices,
  CorrectionSetup,
} from "@asym/api/admin/accounting/corrections-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  ACCOUNTING_QUERY_KEY,
  correctionsQueryKey,
  loadCorrectionRules,
} from "./accounting-api";
import type { CorrectionRulesAsked } from "./accounting-api";
import {
  ProblemSummary,
  RadioQuestion,
  TickBox,
  focusSoon,
} from "./books-form";
import { CorrectionPreview } from "./correction-rules-preview";
import { QUESTIONS, changesInWords } from "./correction-rules-words";
import { RulesNotShown, reasonFor } from "./gift-rules-form";
import { TextField } from "./text-field";
import type { Sending } from "./use-change";
import { useFocusBack } from "./use-focus-back";

const {
  hardClosedMonth: hardClosedAnswer,
  beforeOpening: beforeOpeningAnswer,
} = correctionChoicesSchema.shape;

const NOT_ANSWERED = "Choose what should happen.";

function Changes({
  from,
  to,
}: {
  from: CorrectionChoices;
  to: CorrectionChoices;
}) {
  const headingId = useId();
  const changed = changesInWords(from, to);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        What changes
      </h3>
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
    </section>
  );
}

export function CorrectionRulesForm({
  setup,
  sending: { pending, send, stored, onStored },
  onCancel,
  children,
}: {
  setup: CorrectionSetup;
  sending: Sending<CorrectionRulesAsked>;
  onCancel: (() => void) | null;
  children?: ReactNode;
}) {
  const id = useId();
  const summary = useRef<HTMLDivElement>(null);
  const submitButton = useFocusBack(pending);
  const queryClient = useQueryClient();

  const [given, setGiven] = useState<Partial<CorrectionChoices>>(
    () => setup.proposed?.choices ?? {},
  );

  const [reason, setReason] = useState("");
  const [ticked, setTicked] = useState("");
  const [checked, setChecked] = useState(false);

  const [{ expectedVersion, inForce }] = useState({
    expectedVersion: setup.version,
    inForce: setup.versions[0],
  });

  const choices = correctionChoicesSchema.safeParse(given).data ?? null;

  const asked = useQuery({
    queryKey: correctionsQueryKey(choices),
    queryFn: ({ signal }) => loadCorrectionRules(choices, signal),
    enabled: choices !== null,
    retry: false,
  });

  const shown =
    choices && asked.data?.state === "found" ? asked.data.setup : null;

  const rules = shown?.proposed ?? null;
  const waitsForRules = choices !== null && rules === null;
  const accepted = rules !== null && ticked === rules.contentSha256;

  const notLoaded =
    asked.data?.state === "blocked"
      ? POLICY_BLOCKED[asked.data.reason]
      : asked.error?.message;

  const now = [
    {
      id: `${id}-hard-closed`,
      title: QUESTIONS.hardClosedMonth.title,
      message: given.hardClosedMonth ? undefined : NOT_ANSWERED,
    },
    {
      id: `${id}-before-opening`,
      title: QUESTIONS.beforeOpening.title,
      message: given.beforeOpening ? undefined : NOT_ANSWERED,
    },
    {
      id: `${id}-reason`,
      message: reasonFor(inForce !== undefined, reason.trim()),
    },
    {
      id: `${id}-accepted`,
      message:
        rules && !accepted ? "Tick the box to confirm the rules." : undefined,
    },
  ];

  const problems = now.flatMap(({ id: field, title, message }) =>
    checked && message !== undefined
      ? [{ id: field, message: title ? `${title}: ${message}` : message }]
      : [],
  );

  const messageOf = (field: string) =>
    checked ? now.find((problem) => problem.id === field)?.message : undefined;

  const choose = (answer: Partial<CorrectionChoices>) => {
    setGiven((current) => ({ ...current, ...answer }));
    setTicked("");
  };

  const written: CorrectionRulesAsked | null =
    shown && rules
      ? {
          legalEntityId: shown.legalEntityId,
          choices: rules.choices,
          expectedVersion,
          contentSha256: ticked,
          accepted: true,
          reason: inForce ? reason.trim() : null,
        }
      : null;

  const compare = useEffectEvent((content: string) =>
    onStored(JSON.stringify(written) === content),
  );

  useEffect(() => {
    if (stored !== null) {
      compare(stored);
    }
  }, [stored]);

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending || waitsForRules) {
      return;
    }

    if (now.some(({ message }) => message !== undefined) || !written) {
      setChecked(true);
      focusSoon(summary);

      return;
    }

    send(written);
  };

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-6">
      {problems.length > 0 ? (
        <ProblemSummary
          ref={summary}
          title="Can’t be confirmed yet"
          problems={problems}
        />
      ) : null}
      {children}
      <RadioQuestion
        id={`${id}-hard-closed`}
        question={QUESTIONS.hardClosedMonth.question}
        options={QUESTIONS.hardClosedMonth.options}
        value={given.hardClosedMonth}
        onChange={(value) =>
          choose({ hardClosedMonth: hardClosedAnswer.parse(value) })
        }
        problem={messageOf(`${id}-hard-closed`)}
      />
      <RadioQuestion
        id={`${id}-before-opening`}
        question={QUESTIONS.beforeOpening.question}
        options={QUESTIONS.beforeOpening.options}
        value={given.beforeOpening}
        onChange={(value) =>
          choose({ beforeOpening: beforeOpeningAnswer.parse(value) })
        }
        problem={messageOf(`${id}-before-opening`)}
      />
      {choices === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          Answer both questions to see examples in your own months.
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
      {shown && rules ? (
        <CorrectionPreview examples={shown.preview} proposed />
      ) : null}
      {inForce ? (
        <>
          {choices ? <Changes from={inForce.choices} to={choices} /> : null}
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
      {rules ? (
        <TickBox
          id={`${id}-accepted`}
          checked={accepted}
          onChange={(tick) => setTicked(tick ? rules.contentSha256 : "")}
          problem={messageOf(`${id}-accepted`)}
        >
          {rules.acceptance}
        </TickBox>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          ref={submitButton}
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
