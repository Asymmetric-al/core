"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ownApiFetch } from "@asym/database/own-api";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { KeyRound, Mail } from "lucide-react";
import * as React from "react";

import { hasCodeText, hasErrorText, hasMessageText } from "../../lib/api-body";
import { runDetached } from "../../lib/detached";
import {
  AuthButton,
  AuthCard,
  AuthCardContent,
  AuthCardDescription,
  AuthCardHeader,
  AuthCardTitle,
  AuthInput,
  AuthLabel,
  AuthMark,
  AuthMessage,
  AuthShell,
} from "./auth-primitives";

export interface ForgotPasswordScreenProps {
  title?: string;
  subtitle?: string;
  loginHref?: string;
}

const REQUEST_FAILED_MESSAGE =
  "The reset link couldn’t be sent. Try again in a moment.";

export function ForgotPasswordScreen({
  title = "Reset your password",
  subtitle = "Enter the email address you sign in with. We’ll email you a link to choose a new password.",
  loginHref = "/login",
}: ForgotPasswordScreenProps) {
  const [email, setEmail] = React.useState("");

  const [sent, setSent] = React.useState<{
    address: string;
    message: string;
  } | null>(null);

  const [error, setError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const submissionInFlight = React.useRef(false);
  // Generated, not "email": Next keeps the sign-in screen mounted but hidden
  // after navigating here, and a repeated id would label its field instead.
  const emailId = React.useId();
  const errorId = React.useId();
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const submitRef = React.useRef<HTMLButtonElement>(null);
  const previousReceipt = React.useRef<typeof sent>(null);

  React.useLayoutEffect(() => {
    if (sent && document.activeElement === document.body) {
      headingRef.current?.focus();
    } else if (!sent && previousReceipt.current) {
      inputRef.current?.focus();
    }

    previousReceipt.current = sent;
  }, [sent]);

  const handleSubmit = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (submissionInFlight.current) {
      return;
    }

    submissionInFlight.current = true;

    if (document.activeElement === submitRef.current) {
      inputRef.current?.focus({ preventScroll: true });
    }

    setIsSubmitting(true);
    setError(null);
    setSent(null);

    try {
      const address = email.trim().toLowerCase();

      const response = await ownApiFetch("/api/auth/recovery", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: address }),
      });

      const { body } = await readJsonBody(response);

      if (response.ok && hasMessageText(body)) {
        setSent({ address, message: body.message });

        return;
      }

      setError(
        hasCodeText(body) &&
          body.code === "RECOVERY_UNAVAILABLE" &&
          hasErrorText(body)
          ? body.error
          : REQUEST_FAILED_MESSAGE,
      );
    } catch {
      setError(REQUEST_FAILED_MESSAGE);
    } finally {
      submissionInFlight.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell>
      <AuthCard>
        <AuthCardHeader>
          <AuthMark icon={sent ? <Mail /> : <KeyRound />} />
          <AuthCardTitle
            ref={headingRef}
            tabIndex={sent ? -1 : undefined}
            className="max-w-full self-center rounded-sm"
          >
            {sent ? "Check your email" : title}
          </AuthCardTitle>
          {sent ? null : <AuthCardDescription>{subtitle}</AuthCardDescription>}
        </AuthCardHeader>
        <AuthCardContent>
          {sent ? (
            <>
              <AuthMessage tone="success">
                <p>{sent.message}</p>
                <p>
                  Any link goes to {sent.address}. It works once, in whichever
                  browser you open it in.
                </p>
              </AuthMessage>
              <AuthButton variant="secondary" onClick={() => setSent(null)}>
                Request another link
              </AuthButton>
            </>
          ) : (
            <form
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                runDetached(handleSubmit(event));
              }}
            >
              <div className="flex flex-col gap-2">
                <AuthLabel htmlFor={emailId}>Email</AuthLabel>
                <AuthInput
                  ref={inputRef}
                  id={emailId}
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  readOnly={isSubmitting}
                  aria-describedby={error ? errorId : undefined}
                  required
                />
              </div>

              {error ? (
                <AuthMessage id={errorId} tone="error">
                  {error}
                </AuthMessage>
              ) : null}

              <AuthButton ref={submitRef} type="submit" loading={isSubmitting}>
                Send reset link
              </AuthButton>
            </form>
          )}

          <p className="text-center text-sm text-muted-foreground">
            <Link
              href={loginHref}
              className="inline-flex items-center font-medium text-foreground underline-offset-4 hover:underline"
            >
              Back to sign in
            </Link>
          </p>
        </AuthCardContent>
      </AuthCard>
    </AuthShell>
  );
}
