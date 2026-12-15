"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ownApiFetch } from "@asym/database/own-api";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { KeyRound, Mail } from "lucide-react";
import * as React from "react";

import { hasCodeText, hasErrorText } from "../../lib/api-body";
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
  const [sentTo, setSentTo] = React.useState<string | null>(null);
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
  const previousReceipt = React.useRef<string | null>(null);

  React.useLayoutEffect(() => {
    if (sentTo && document.activeElement === document.body) {
      headingRef.current?.focus();
    } else if (!sentTo && previousReceipt.current) {
      inputRef.current?.focus();
    }

    previousReceipt.current = sentTo;
  }, [sentTo]);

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
    setSentTo(null);

    try {
      const address = email.trim().toLowerCase();

      const response = await ownApiFetch("/api/auth/recovery", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: address }),
      });

      if (response.ok) {
        setSentTo(address);

        return;
      }

      const { body } = await readJsonBody<unknown>(response);

      setError(
        hasCodeText(body) &&
          body.code === "RECOVERY_MAIL_UNAVAILABLE" &&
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
          <AuthMark icon={sentTo ? <Mail /> : <KeyRound />} />
          <AuthCardTitle
            ref={headingRef}
            tabIndex={sentTo ? -1 : undefined}
            className="max-w-full self-center rounded-sm"
          >
            {sentTo ? "Check your email" : title}
          </AuthCardTitle>
          {sentTo ? null : (
            <AuthCardDescription>{subtitle}</AuthCardDescription>
          )}
        </AuthCardHeader>
        <AuthCardContent>
          {sentTo ? (
            <>
              <AuthMessage tone="success">
                <p>
                  If an account uses {sentTo}, we’ve sent it a link to reset the
                  password.
                </p>
                <p>
                  It works once, in whichever browser you open it in. If nothing
                  arrives, ask for a new link in a few minutes.
                </p>
              </AuthMessage>
              <AuthButton variant="secondary" onClick={() => setSentTo(null)}>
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
