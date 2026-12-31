"use client";

import {
  FORM_PRIVACY,
  validatePublicFormAnswers,
} from "@asym/lib/cms/public-form";
import type {
  FormAnswers,
  FormErrors,
  FormQuestion,
  PublicFormDefinition,
} from "@asym/lib/cms/public-form";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../../shadcn/button";
import { Input } from "../../shadcn/input";
import { Textarea } from "../../shadcn/textarea";

function readAnswers(form: HTMLFormElement, questions: FormQuestion[]) {
  const data = new FormData(form);
  const answers: FormAnswers = {};

  for (const item of questions) {
    if (item.type === "checkbox") {
      answers[item.id] = data.has(item.id);
    } else if (item.type === "multiple") {
      answers[item.id] = data.getAll(item.id).map(String);
    } else {
      const value = data.get(item.id);
      answers[item.id] = value instanceof File ? "" : (value ?? "");
    }
  }

  return answers;
}

function Question({
  item,
  id,
  error,
}: {
  item: FormQuestion;
  id: string;
  error: string | undefined;
}) {
  const describedBy =
    [item.help && `${id}-help`, error && `${id}-error`]
      .filter(Boolean)
      .join(" ") || undefined;

  const props = {
    id,
    name: item.id,
    required: item.required,
    "aria-invalid": Boolean(error),
    "aria-describedby": describedBy,
  };

  const label = `${item.label}${item.required ? "" : " (optional)"}`;

  const description = (
    <>
      {item.help && (
        <p className="text-sm text-muted-foreground" id={`${id}-help`}>
          {item.help}
        </p>
      )}
      {error && (
        <p className="text-sm text-destructive" id={`${id}-error`}>
          {error}
        </p>
      )}
    </>
  );

  if (item.choices) {
    return (
      <fieldset className="grid min-w-0 gap-2">
        <legend className="font-medium">{label}</legend>
        {description}
        {item.choices.map((option, index) => (
          <label key={option.id} className="flex min-h-11 items-center gap-3">
            <input
              {...props}
              id={index === 0 ? id : `${id}-${option.id}`}
              required={item.type === "single" && item.required}
              className="size-5 shrink-0 accent-primary"
              type={item.type === "single" ? "radio" : "checkbox"}
              value={option.id}
            />
            {option.label}
          </label>
        ))}
      </fieldset>
    );
  }

  if (item.type === "checkbox") {
    return (
      <div className="grid gap-2">
        <label className="flex min-h-11 items-center gap-3 font-medium">
          <input
            {...props}
            className="size-5 shrink-0 accent-primary"
            type="checkbox"
          />
          {label}
        </label>
        {description}
      </div>
    );
  }

  const email = item.type === "email";

  return (
    <div className="grid min-w-0 gap-2">
      <label className="font-medium" htmlFor={id}>
        {label}
      </label>
      {description}
      {item.type === "long" ? (
        <Textarea {...props} rows={5} />
      ) : (
        <Input
          {...props}
          touchSize="comfortable"
          type={item.type === "date" ? "date" : "text"}
          autoComplete={email || item.id === "name" ? item.id : "off"}
          autoCapitalize={email ? "none" : undefined}
          inputMode={email ? "email" : undefined}
          spellCheck={email ? false : undefined}
        />
      )}
    </div>
  );
}

export function PublicFormPreview({
  title,
  definition,
}: {
  title: string;
  definition: PublicFormDefinition;
}) {
  const prefix = useId().replaceAll(/[^a-zA-Z0-9_-]/g, "");
  const summary = useRef<HTMLDivElement>(null);
  const [errors, setErrors] = useState<FormErrors | null>(null);
  const problems = definition.questions.filter((item) => errors?.[item.id]);

  useLayoutEffect(() => {
    if (errors) {
      summary.current?.focus();
    }
  }, [errors]);

  return (
    <form
      method="dialog"
      aria-labelledby={`${prefix}-title`}
      noValidate
      className="mx-auto grid min-w-0 max-w-2xl gap-5 rounded-lg border bg-card p-4 text-card-foreground wrap-anywhere sm:p-6"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setErrors(
          validatePublicFormAnswers(
            definition,
            readAnswers(event.currentTarget, definition.questions),
          ),
        );
      }}
    >
      <h2 id={`${prefix}-title`} className="text-xl font-semibold">
        {title}
      </h2>
      {definition.introduction && <p>{definition.introduction}</p>}
      <p className="text-sm text-muted-foreground">{FORM_PRIVACY}</p>
      {problems.length > 0 && (
        <div
          ref={summary}
          tabIndex={-1}
          role="alert"
          className="grid gap-1 rounded-md border border-destructive p-3"
        >
          <h3 className="font-semibold">Check these answers</h3>
          {problems.map((item) => (
            <a
              key={item.id}
              className="flex min-h-11 items-center underline"
              href={`#${prefix}-${item.id}`}
            >
              {item.label} — {errors?.[item.id]}
            </a>
          ))}
        </div>
      )}
      {definition.questions.map((item) => (
        <Question
          key={item.id}
          item={item}
          id={`${prefix}-${item.id}`}
          error={errors?.[item.id]}
        />
      ))}
      <Button size="multiline" type="submit">
        {definition.submitLabel}
      </Button>
      <p role="status">
        {errors && problems.length === 0
          ? "Preview only. Nothing was sent."
          : null}
      </p>
    </form>
  );
}
