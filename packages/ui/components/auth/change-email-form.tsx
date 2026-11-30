"use client";

import { isServeUnderPathsEnabled } from "@asym/database/app-base-path";
import { ownApiFetch } from "@asym/database/own-api";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import * as React from "react";

import { cn } from "../../lib/utils";
import { LabeledField } from "../primitives/labeled-field";
import { Button } from "../shadcn/button";
import { Input } from "../shadcn/input";

type Field = "email" | "current";
type Errors = Partial<Record<Field, string>>;

const FIELD_NAMES: Record<Field, string> = {
  email: "newEmail",
  current: "currentPassword",
};

const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const NOT_SENT = "We couldn’t send the links. Reload the page and try again.";

const FIELD_REFUSALS: Record<string, Field> = {
  CURRENT_PASSWORD_REFUSED: "current",
  CURRENT_PASSWORD_REQUIRED: "current",
  EMAIL_CHANGE_SAME: "email",
};

type Outcome =
  | { kind: "sent"; message: string }
  | { kind: "field"; field: Field; message: string }
  | { kind: "form"; message: string };

function validate(values: Record<Field, string>): Errors {
  const errors: Errors = {};
  const email = values.email.trim();
  if (!email) errors.email = "Enter the new address.";
  else if (!ADDRESS.test(email)) errors.email = "Enter a full e-mail address.";
  if (!values.current) errors.current = "Enter your current password.";
  return errors;
}

async function askForLinks(
  newEmail: string,
  currentPassword: string,
): Promise<Outcome> {
  try {
    const response = await ownApiFetch("/api/auth/email-change", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newEmail, currentPassword }),
    });
    const { ok, body } = await readJsonBody<{
      ok?: boolean;
      code?: unknown;
      error?: unknown;
      message?: unknown;
    }>(response);
    if (ok && body?.ok === true && typeof body.message === "string")
      return { kind: "sent", message: body.message };
    if (
      typeof body?.code !== "string" ||
      typeof body.error !== "string" ||
      !body.error.trim()
    )
      return { kind: "form", message: NOT_SENT };
    const field = FIELD_REFUSALS[body.code];
    return field
      ? { kind: "field", field, message: body.error }
      : { kind: "form", message: body.error };
  } catch {
    return { kind: "form", message: NOT_SENT };
  }
}

export function ChangeEmailForm({ className }: { className?: string }) {
  const [values, setValues] = React.useState<Record<Field, string>>({
    email: "",
    current: "",
  });
  const [errors, setErrors] = React.useState<Errors>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState("");
  const [isSending, setIsSending] = React.useState(false);
  const formRef = React.useRef<HTMLFormElement>(null);
  const submitRef = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    if (isSending) return;
    if (document.activeElement === formRef.current) submitRef.current?.focus();
  }, [isSending]);

  if (!isServeUnderPathsEnabled()) return null;

  const focusField = (field: Field) => {
    const control = formRef.current?.elements.namedItem(FIELD_NAMES[field]);
    if (control instanceof HTMLElement) control.focus();
  };

  const update = (field: Field, value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
    setSent("");
    if (errors[field]) setErrors((current) => ({ ...current, [field]: "" }));
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSending) return;
    setFormError(null);
    setSent("");
    const nextErrors = validate(values);
    setErrors(nextErrors);
    const firstInvalid = (["email", "current"] as const).find(
      (field) => nextErrors[field],
    );
    if (firstInvalid) {
      focusField(firstInvalid);
      return;
    }
    if (document.activeElement === submitRef.current)
      formRef.current?.focus({ preventScroll: true });
    setIsSending(true);
    try {
      const outcome = await askForLinks(values.email.trim(), values.current);
      if (outcome.kind === "field") {
        setErrors({ [outcome.field]: outcome.message });
        focusField(outcome.field);
        return;
      }
      if (outcome.kind === "form") {
        setFormError(outcome.message);
        return;
      }
      setValues({ email: "", current: "" });
      setSent(outcome.message);
    } finally {
      setIsSending(false);
    }
  };

  return (
    <form
      ref={formRef}
      noValidate
      tabIndex={-1}
      aria-label="Change sign-in e-mail"
      onSubmit={handleSubmit}
      className={cn("outline-none", className)}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <LabeledField
          label="New sign-in e-mail"
          error={errors.email}
          description="We send a link to it and one to your current address."
        >
          <Input
            name={FIELD_NAMES.email}
            type="email"
            autoComplete="email"
            value={values.email}
            onChange={(event) => update("email", event.target.value)}
          />
        </LabeledField>
        <LabeledField label="Current password" error={errors.current}>
          <Input
            name={FIELD_NAMES.current}
            type="password"
            autoComplete="current-password"
            value={values.current}
            onChange={(event) => update("current", event.target.value)}
          />
        </LabeledField>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button ref={submitRef} type="submit" disabled={isSending}>
          {isSending ? "Sending links…" : "Send confirmation links"}
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {sent}
        </p>
      </div>
      {formError ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {formError}
        </p>
      ) : null}
    </form>
  );
}
