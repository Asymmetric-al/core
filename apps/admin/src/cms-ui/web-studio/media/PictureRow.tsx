"use client";

import { pictureAdvice, pictureAnswer } from "@asym/api/cms/media/picture-use";
import type {
  PictureUse,
  PictureAnswer,
} from "@asym/api/cms/media/picture-use";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { focusIsLost } from "@asym/ui/hooks";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { useForm, useSelector } from "@tanstack/react-form";
import { useEffect, useId, useRef, useState } from "react";

import { isString } from "../../../../lib/value-guards";
import { runDetached } from "../../../../lib/detached";

const status = {
  allowed: "Allowed",
  needs_review: "Needs review",
  blocked: "Blocked",
};

function protectionSteps(canPublish: boolean) {
  const words = canPublish
    ? "change them and publish the page again, or withdraw the page."
    : "ask a publisher to change them or withdraw the page.";

  const everywhere = canPublish
    ? "Use Contain image in the media library to remove it everywhere."
    : "Ask a publisher to use Contain image in the media library to remove it everywhere.";

  return `The picture’s description and caption stay on every page that uses it. If they name somebody, ${words} Other websites may still show this picture. ${everywhere}`;
}

function permissionAdvice(use: PictureUse, canPublish: boolean) {
  const advice =
    use.reason === "unanswered"
      ? "Answer the questions about this picture first."
      : pictureAdvice[use.reason];

  if (!use.safetyWithdrawal) {
    return advice;
  }

  const warning = "Permission was withdrawn because somebody needs protection.";

  if (use.reason === "withdrawn") {
    return `${warning} ${protectionSteps(canPublish)}`;
  }

  return use.reason === "confirmation" && canPublish
    ? `${warning} Make sure that has changed before you confirm.`
    : `${warning} ${advice}`;
}

type RowProps = {
  use: PictureUse;
  website: string;
  canPublish: boolean;
  save: (answer: PictureAnswer) => Promise<PictureUse>;
  choose?: () => void;
};

function Choices({
  question,
  options,
  value,
  disabled,
  onChange,
}: {
  question: string;
  options: Record<string, string>;
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const id = useId();

  return (
    <div className="grid min-w-0 gap-2">
      <p id={id} className="font-medium">
        {question}
      </p>
      <RadioGroup
        aria-labelledby={id}
        disabled={disabled}
        value={value}
        onValueChange={(next) => {
          if (isString(next)) {
            onChange(next);
          }
        }}
      >
        {Object.entries(options).map(([key, label]) => (
          <Label key={key}>
            <RadioGroupItem className="mt-1.5 self-start" value={key} />
            <span className="py-1 font-normal leading-snug">{label}</span>
          </Label>
        ))}
      </RadioGroup>
    </div>
  );
}

function Questions({
  use: initial,
  website,
  canPublish,
  save,
  withdraw,
  close,
}: RowProps & {
  withdraw: boolean;
  close: (saved: PictureUse | null) => void;
}) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const [today] = useState(() => new Date().toISOString().slice(0, 10));

  const defaults = {
    source: initial.source ?? "",
    safety: initial.safety ?? "",
    lastDay: initial.lastDay ?? "",
    confirmed: false,
    reason: "",
  };

  function toAnswer(values: typeof defaults) {
    const identity = {
      siteId: initial.siteId,
      assetId: initial.assetId,
      revision: initial.revision,
    };

    return pictureAnswer.safeParse(
      withdraw
        ? { ...identity, action: "withdraw", reason: values.reason }
        : {
            ...identity,
            source: values.source,
            safety: values.safety,
            lastDay: values.lastDay || null,
            action: values.confirmed ? "confirm" : "save",
          },
    );
  }

  const form = useForm({
    defaultValues: defaults,
    onSubmit: async ({ value }) => {
      const answer = toAnswer(value);

      if (!answer.success) {
        return;
      }

      setError(null);

      try {
        close(await save(answer.data));
      } catch (error_) {
        setError(
          error_ instanceof Error
            ? error_.message
            : "We couldn’t save these answers. Try again.",
        );
      }
    },
  });

  const values = useSelector(form.store, (s) => s.values);
  const busy = useSelector(form.store, (s) => s.isSubmitting);
  const refusal = useRef<HTMLParagraphElement>(null);
  const submit = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (
      error &&
      !busy &&
      (focusIsLost() || document.activeElement === submit.current)
    ) {
      refusal.current?.focus();
    }
  }, [busy, error]);

  const expired = values.lastDay !== "" && values.lastDay < today;

  const eligible =
    values.safety === "no" &&
    !!values.source &&
    values.source !== "unsure" &&
    !expired;

  const changed =
    values.source !== defaults.source ||
    values.safety !== defaults.safety ||
    values.lastDay !== defaults.lastDay;

  const needsConfirmation = changed || initial.state !== "allowed";

  const afterLapse = canPublish
    ? "To show it again, confirm it and publish each affected page again."
    : "Check permission with a publisher. If permission lapses, each affected page has to be published again.";

  const mayHide =
    (initial.state === "allowed" || initial.reason === "unanswered") &&
    changed &&
    !!values.source &&
    !!values.safety &&
    !values.confirmed;

  return (
    <div className="grid min-w-0 gap-5">
      {withdraw ? (
        <Choices
          question="Why are you withdrawing permission?"
          options={{
            rights: "Permission has ended",
            safety: "Somebody needs protection",
            other: "Another reason",
          }}
          value={values.reason}
          disabled={busy}
          onChange={(next) => form.setFieldValue("reason", next)}
        />
      ) : (
        <>
          <Choices
            question="Where does this picture come from?"
            options={{
              own: "We made it",
              licensed: "We have a licence for the web",
              given: "We were given permission to use it",
              unsure: "Not sure",
            }}
            value={values.source}
            disabled={busy}
            onChange={(next) => {
              form.setFieldValue("confirmed", false);
              form.setFieldValue("source", next);
            }}
          />
          <div className="grid min-w-0 gap-2">
            <Label htmlFor={id}>Last day of use (optional)</Label>
            <Input
              id={id}
              aria-describedby={`${id}-hint`}
              type="date"
              className="max-w-full"
              max="9999-12-31"
              disabled={busy}
              value={values.lastDay}
              onChange={(event) => {
                form.setFieldValue("confirmed", false);
                form.setFieldValue("lastDay", event.target.value);
              }}
            />
            <p id={`${id}-hint`} className="text-sm text-muted-foreground">
              Leave this empty if there is no end date. If a credit is needed,
              write it in the caption. The day ends at midnight UTC.
            </p>
          </div>
          <Choices
            question="Could somebody recognise a person, a child, a worker or a place that must be protected? Think of faces, name tags, documents, screens and signs."
            options={{ no: "No", yes: "Yes", unsure: "Not sure" }}
            value={values.safety}
            disabled={busy}
            onChange={(next) => {
              form.setFieldValue("confirmed", false);
              form.setFieldValue("safety", next);
            }}
          />
          {values.safety === "yes" && (
            <p role="status">{pictureAdvice.consent}</p>
          )}
          {expired && <p role="status">{pictureAdvice.expired}</p>}
          {!canPublish && eligible && needsConfirmation && (
            <p>{pictureAdvice.confirmation}</p>
          )}
          {canPublish && eligible && (
            <Label>
              <Checkbox
                className="mt-0.5 self-start"
                checked={values.confirmed}
                disabled={busy}
                onCheckedChange={(next) =>
                  form.setFieldValue("confirmed", next)
                }
              />
              <span className="leading-snug">
                I confirm that this picture may be shown to everyone on{" "}
                {website}.
              </span>
            </Label>
          )}
        </>
      )}
      {withdraw && (
        <p role="status">
          Withdrawing permission hides this picture on {initial.website}.{" "}
          {values.reason === "safety"
            ? protectionSteps(canPublish)
            : "Choose another picture for each page that uses it."}
        </p>
      )}
      {mayHide && (
        <p role="status">
          Saving without confirmation hides this picture on {initial.website} if
          it is live.{" "}
          {canPublish && eligible
            ? "Confirm before saving to keep it visible."
            : afterLapse}
        </p>
      )}
      {error && (
        <p
          ref={refusal}
          tabIndex={-1}
          role="alert"
          className="text-destructive"
        >
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          ref={submit}
          type="button"
          variant={withdraw ? "destructive" : "default"}
          disabled={busy || !toAnswer(values).success}
          onClick={() => runDetached(form.handleSubmit())}
        >
          {withdraw ? "Withdraw permission" : "Save answers"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => close(null)}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function PictureRow({
  use: decision,
  website,
  canPublish,
  save,
  choose,
}: RowProps) {
  const announce = useStatusAnnouncer();

  const [editing, setEditing] = useState<{
    initial: PictureUse;
    withdraw: boolean;
  } | null>(null);

  const opener = useRef<HTMLButtonElement>(null);
  const withdrawal = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  function open(withdraw: boolean) {
    setEditing({ initial: decision, withdraw });
    announce("");
    heading.current?.focus();
  }

  function close(saved: PictureUse | null) {
    const removed = editing?.withdraw;
    setEditing(null);

    if (saved) {
      const result = removed ? "Permission withdrawn." : "Answers saved.";
      announce(`${result} ${status[saved.state]}.`);
    }

    requestAnimationFrame(() =>
      (
        (removed && !saved ? withdrawal : opener).current ?? heading.current
      )?.focus(),
    );
  }

  return (
    <div className="grid min-w-0 gap-4 text-sm wrap-anywhere">
      <div className="grid gap-1">
        <h4
          ref={heading}
          tabIndex={-1}
          className="font-medium first-letter:uppercase"
        >
          {website} · {status[decision.state]}
        </h4>
        {(!editing || decision.safetyWithdrawal) && (
          <p className="text-muted-foreground">
            {permissionAdvice(decision, canPublish)}
          </p>
        )}
        {decision.lastDay && <p>Last day of use (UTC) · {decision.lastDay}</p>}
      </div>
      {editing ? (
        <Questions
          use={editing.initial}
          website={website}
          save={save}
          canPublish={canPublish}
          withdraw={editing.withdraw}
          close={close}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          {choose && decision.state === "allowed" && (
            <Button type="button" onClick={choose}>
              Use this picture
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            ref={opener}
            onClick={() => open(false)}
          >
            Answer the questions
          </Button>
          {canPublish && decision.reason !== "withdrawn" && (
            <Button
              type="button"
              variant="ghost"
              ref={withdrawal}
              onClick={() => open(true)}
            >
              Withdraw permission
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
