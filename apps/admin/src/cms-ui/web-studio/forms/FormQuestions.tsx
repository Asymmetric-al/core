"use client";

import {
  FORM_PRIVACY,
  MAX_EXTRA_QUESTIONS,
  MAX_FORM_CHOICES,
  formPurposes,
  questionTypes,
} from "@asym/lib/cms/public-form";
import type {
  ExtraQuestionType,
  FormQuestion,
  PublicFormDefinition,
} from "@asym/lib/cms/public-form";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { ArrowDown, ArrowUp, LockKeyhole } from "lucide-react";
import { useId } from "react";

import {
  EditButton,
  useIsHeld,
} from "../collections/shared/document-workspace/held-document";

export function Words({
  label,
  value,
  change,
  long = false,
}: {
  label: string;
  value: string;
  change: (text: string) => void;
  long?: boolean;
}) {
  const id = useId();
  const isHeld = useIsHeld();

  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={id}>{label}</Label>
      {long ? (
        <Textarea
          id={id}
          value={value}
          readOnly={isHeld}
          onChange={(event) => change(event.target.value)}
        />
      ) : (
        <Input
          id={id}
          value={value}
          readOnly={isHeld}
          onChange={(event) => change(event.target.value)}
        />
      )}
    </div>
  );
}

function newChoice(index: number) {
  return { id: crypto.randomUUID(), label: `Choice ${index + 1}` };
}

function choicesFor(type: ExtraQuestionType) {
  return type === "single" || type === "multiple"
    ? [newChoice(0), newChoice(1)]
    : undefined;
}

function move<T>(items: T[], index: number, to: number) {
  const next = [...items];
  const [item] = next.splice(index, 1);

  if (item !== undefined) {
    next.splice(to, 0, item);
  }

  return next;
}

function Order({
  index,
  total,
  onMove,
  label,
}: {
  index: number;
  total: number;
  onMove: (to: number) => void;
  label: string;
}) {
  return (
    <>
      <EditButton
        variant="outline"
        size="icon"
        aria-label={`Move ${label} up`}
        disabled={index === 0}
        onClick={() => onMove(index - 1)}
      >
        <ArrowUp aria-hidden="true" />
      </EditButton>
      <EditButton
        variant="outline"
        size="icon"
        aria-label={`Move ${label} down`}
        disabled={index === total - 1}
        onClick={() => onMove(index + 1)}
      >
        <ArrowDown aria-hidden="true" />
      </EditButton>
    </>
  );
}

function Choices({
  choices,
  change,
}: {
  choices: NonNullable<FormQuestion["choices"]>;
  change: (items: FormQuestion["choices"]) => void;
}) {
  return (
    <div className="grid gap-3">
      {choices.map((choice, index) => (
        <div key={choice.id} className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 grow">
            <Words
              label={`Choice ${index + 1}`}
              value={choice.label}
              change={(label) =>
                change(
                  choices.map((option) =>
                    option.id === choice.id ? { ...choice, label } : option,
                  ),
                )
              }
            />
          </div>
          <div className="flex gap-2">
            <Order
              index={index}
              total={choices.length}
              label={choice.label}
              onMove={(to) => change(move(choices, index, to))}
            />
            <EditButton
              variant="outline"
              disabled={choices.length <= 2}
              onClick={() =>
                change(choices.filter((option) => option.id !== choice.id))
              }
            >
              Remove choice
            </EditButton>
          </div>
        </div>
      ))}
      <EditButton
        variant="outline"
        disabled={choices.length >= MAX_FORM_CHOICES}
        onClick={() => change([...choices, newChoice(choices.length)])}
      >
        Add choice
      </EditButton>
    </div>
  );
}

function isExtraType(key: string): key is ExtraQuestionType {
  return Object.hasOwn(questionTypes, key);
}

export function FormQuestions({
  value,
  change,
  disabled,
}: {
  value: PublicFormDefinition;
  change: (next: PublicFormDefinition) => void;
  disabled: boolean;
}) {
  const { questions } = value;
  const fixed = formPurposes[value.purpose].questions;

  const replace = (items: FormQuestion[]) =>
    change({ ...value, questions: items });

  function add(type: ExtraQuestionType) {
    replace([
      ...questions,
      {
        id: crypto.randomUUID(),
        type,
        label: "New question",
        help: "",
        required: false,
        choices: choicesFor(type),
      },
    ]);
  }

  return (
    <div className="grid min-w-0 gap-5">
      <Words
        label="Introduction (optional)"
        long
        value={value.introduction}
        change={(introduction) => change({ ...value, introduction })}
      />
      <p className="text-sm text-muted-foreground">{FORM_PRIVACY}</p>
      {questions.map((item, index) => {
        const original = fixed.find((question) => question.id === item.id);

        const update = (patch: Partial<FormQuestion>) =>
          replace(
            questions.map((question) =>
              question.id === item.id ? { ...item, ...patch } : question,
            ),
          );

        return (
          <fieldset
            key={item.id}
            className="grid min-w-0 gap-4 rounded-lg border p-4"
          >
            <legend className="px-1 font-medium">
              {index + 1}.{" "}
              {original?.label ??
                (item.type === "email" ? "Email" : questionTypes[item.type])}
            </legend>
            <div className="flex flex-wrap items-center gap-2">
              <Order
                index={index}
                total={questions.length}
                label={item.label}
                onMove={(to) => replace(move(questions, index, to))}
              />
              {!original && (
                <EditButton
                  variant="outline"
                  onClick={() =>
                    replace(questions.filter((other) => other.id !== item.id))
                  }
                >
                  Remove question
                </EditButton>
              )}
            </div>
            <Words
              label="Question"
              value={item.label}
              change={(label) => update({ label })}
            />
            <Words
              label="Help (optional)"
              value={item.help}
              change={(help) => update({ help })}
            />
            {original ? (
              <p className="flex gap-2 text-sm text-muted-foreground">
                <LockKeyhole aria-hidden="true" className="size-4 shrink-0" />
                {item.required
                  ? "This purpose needs an answer to this question."
                  : "People can leave their name out of an inquiry."}
              </p>
            ) : (
              <Label>
                <Checkbox
                  checked={item.required}
                  disabled={disabled}
                  onCheckedChange={(required) => update({ required })}
                />
                Answer required
              </Label>
            )}
            {item.id === "resource" && (
              <Label>
                <Checkbox
                  checked={item.type === "single"}
                  disabled={disabled}
                  onCheckedChange={(select) =>
                    update({
                      type: select ? "single" : "short",
                      choices: select ? choicesFor("single") : undefined,
                    })
                  }
                />
                Offer a list of resources
              </Label>
            )}
            {item.choices && (
              <Choices
                choices={item.choices}
                change={(choices) => update({ choices })}
              />
            )}
          </fieldset>
        );
      })}
      <div className="grid gap-2">
        <h3 className="font-medium">Add a question</h3>
        <p className="text-sm text-muted-foreground">
          Up to {MAX_EXTRA_QUESTIONS} extra questions.
        </p>
        <div className="flex flex-wrap gap-2">
          {Object.entries(questionTypes).map(([type, label]) => (
            <EditButton
              key={type}
              variant="outline"
              disabled={questions.length >= fixed.length + MAX_EXTRA_QUESTIONS}
              onClick={() => {
                if (isExtraType(type)) {
                  add(type);
                }
              }}
            >
              {label}
            </EditButton>
          ))}
        </div>
      </div>
      <Words
        label="Send button"
        value={value.submitLabel}
        change={(submitLabel) => change({ ...value, submitLabel })}
      />
    </div>
  );
}
