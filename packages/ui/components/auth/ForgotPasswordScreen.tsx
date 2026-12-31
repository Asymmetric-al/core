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

export interface MailRequestScreenProps {
  title: string;
  subtitle: string;
  loginHref: string;
  endpoint: string;
  unavailableCode: string;
  failedMessage: string;
  sentNote: (address: string) => string;
  submitLabel: string;
  againLabel: string;
}

export function MailRequestScreen({
  title,
  subtitle,
  loginHref,
  endpoint,
  unavailableCode,
  failedMessage,
  sentNote,
  submitLabel,
  againLabel,
}: MailRequestScreenProps) {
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

      const response = await ownApiFetch(endpoint, {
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
        hasCodeText(body) && body.code === unavailableCode && hasErrorText(body)
          ? body.error
          : failedMessage,
      );
    } catch {
      setError(failedMessage);
    } finally {
      submissionInFlight.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell>
      <div className="@container/mail-request">
        <AuthCard>
          <AuthCardHeader className="wrap-anywhere @max-2xs/mail-request:px-2">
            <AuthMark icon={sent ? <Mail /> : <KeyRound />} />
            <AuthCardTitle
              ref={headingRef}
              tabIndex={sent ? -1 : undefined}
              className="max-w-full self-center outline-none focus-visible:ring-0 focus-visible:ring-offset-0"
            >
              {sent ? "Check your email" : title}
            </AuthCardTitle>
            {sent ? null : (
              <AuthCardDescription>{subtitle}</AuthCardDescription>
            )}
          </AuthCardHeader>
          <AuthCardContent className="@max-2xs/mail-request:px-2">
            {sent ? (
              <>
                <AuthMessage tone="success">
                  <p>{sent.message}</p>
                  <p>{sentNote(sent.address)}</p>
                </AuthMessage>
                <AuthButton
                  size="multiline"
                  variant="secondary"
                  onClick={() => setSent(null)}
                >
                  {againLabel}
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

                <AuthButton
                  ref={submitRef}
                  type="submit"
                  size="multiline"
                  loading={isSubmitting}
                >
                  {submitLabel}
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
      </div>
    </AuthShell>
  );
}

export function ForgotPasswordScreen({
  title = "Reset your password",
  subtitle = "Enter the email address you sign in with. We’ll email you a link to choose a new password.",
  loginHref = "/login",
}: ForgotPasswordScreenProps) {
  return (
    <MailRequestScreen
      title={title}
      subtitle={subtitle}
      loginHref={loginHref}
      endpoint="/api/auth/recovery"
      unavailableCode="RECOVERY_UNAVAILABLE"
      failedMessage="The reset link couldn’t be sent. Try again in a moment."
      sentNote={(address) =>
        `Any link goes to ${address}. It works once, in whichever browser you open it in.`
      }
      submitLabel="Send reset link"
      againLabel="Request another link"
    />
  );
}
