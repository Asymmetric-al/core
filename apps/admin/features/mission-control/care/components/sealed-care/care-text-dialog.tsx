"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { sealedCareFailure } from "./run-change";

export function CareTextDialog({
  title,
  children,
  fields,
  ready,
  label,
  hint,
  problemWith,
  failure,
  submit,
  submitting,
  submitDisabled = false,
  destructive = false,
  oneLine = false,
  onSubmit,
  onClose,
}: {
  title: string;
  children: ReactNode;
  fields?: ReactNode;
  ready?: () => boolean;
  label: string;
  hint?: string;
  problemWith: (text: string) => string | null;
  failure: string;
  submit: string;
  submitting: string;
  submitDisabled?: boolean;
  destructive?: boolean;
  oneLine?: boolean;
  onSubmit: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const send = async () => {
    if (sending.current || submitDisabled) {
      return;
    }

    const found = problemWith(text);
    setProblem(found);
    setRefusal(null);

    if (ready?.() === false) {
      return;
    }

    if (found !== null) {
      field.current?.focus();

      return;
    }

    sending.current = true;
    setPending(true);

    try {
      await onSubmit(text);

      if (field.current) {
        onClose();
      }
    } catch (error) {
      setRefusal(
        error instanceof Error ? sealedCareFailure(error, failure) : failure,
      );
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  const control = {
    id,
    ref: field,
    value: text,
    disabled: pending,
    "aria-invalid": problem !== null,
    "aria-describedby": `${id}-hint ${id}-problem`,
    onChange: (event: { target: { value: string } }) => {
      setText(event.target.value);
      setProblem(null);
    },
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) {
          onClose();
        }
      }}
    >
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription render={<div />}>{children}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            send().catch(globalThis.reportError);
          }}
        >
          {refusal === null ? null : (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{refusal}</AlertDescription>
            </Alert>
          )}
          {fields}
          <Field data-invalid={problem !== null}>
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            {oneLine ? (
              <Input {...control} />
            ) : (
              <Textarea {...control} rows={4} />
            )}
            <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription>
            <FieldError id={`${id}-problem`}>{problem}</FieldError>
          </Field>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant={destructive ? "destructive" : "default"}
              disabled={pending || submitDisabled}
            >
              {pending ? submitting : submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
