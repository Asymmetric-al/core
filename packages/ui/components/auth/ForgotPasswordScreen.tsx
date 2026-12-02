"use client";

import { answerReadsAsSent } from "@asym/auth/auth-email-request";
import { passwordRecoveryRedirectUrl } from "@asym/auth/password-recovery";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { isServeUnderPathsEnabled } from "@asym/database/app-base-path";
import { ownApiFetch } from "@asym/database/own-api";
import { createBrowserClient } from "@asym/database/supabase";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { KeyRound, Mail } from "lucide-react";
import * as React from "react";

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

/** Auth's own wording is never shown: it can differ for a known address. */
const REQUEST_FAILED_MESSAGE =
  "The reset link couldn’t be sent. Try again in a moment.";

/**
 * Asks Supabase Auth to email a password reset link, which returns to this
 * app on the host the screen was opened on; with the serve-under-paths switch
 * on, asks Core's recovery route instead, which mails a link to the
 * protected-action doorway on the organization's name. Success, a rate limit and
 * every other answer that only an address with an account can get read the
 * same (`answerReadsAsSent`), so the screen does not show who has an account.
 */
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

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submissionInFlight.current) return;
    submissionInFlight.current = true;
    if (document.activeElement === submitRef.current) {
      inputRef.current?.focus({ preventScroll: true });
    }
    setIsSubmitting(true);
    setError(null);
    setSentTo(null);

    try {
      const address = email.trim().toLowerCase();
      if (isServeUnderPathsEnabled()) {
        const response = await ownApiFetch("/api/auth/recovery", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: address }),
        });
        if (response.ok) {
          setSentTo(address);
          return;
        }
        const { body } = await readJsonBody<{
          code?: unknown;
          error?: unknown;
        }>(response);
        setError(
          body?.code === "RECOVERY_MAIL_UNAVAILABLE" &&
            typeof body.error === "string"
            ? body.error
            : REQUEST_FAILED_MESSAGE,
        );
        return;
      }
      const supabase = createBrowserClient();
      const { error: requestError } = await supabase.auth.resetPasswordForEmail(
        address,
        {
          redirectTo: passwordRecoveryRedirectUrl(window.location.origin),
        },
      );
      if (answerReadsAsSent(requestError)) {
        setSentTo(address);
      } else {
        setError(REQUEST_FAILED_MESSAGE);
      }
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
                  {isServeUnderPathsEnabled()
                    ? "It works once, in whichever browser you open it in."
                    : "Open the link in this browser. It works once."}{" "}
                  If nothing arrives, ask for a new link in a few minutes.
                </p>
              </AuthMessage>
              <AuthButton variant="secondary" onClick={() => setSentTo(null)}>
                Request another link
              </AuthButton>
            </>
          ) : (
            <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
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
              className="font-medium text-foreground underline-offset-4 hover:underline"
            >
              Back to sign in
            </Link>
          </p>
        </AuthCardContent>
      </AuthCard>
    </AuthShell>
  );
}
