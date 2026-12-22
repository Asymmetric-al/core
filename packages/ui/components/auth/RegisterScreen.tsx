"use client";

import type { AppId } from "@asym/auth/demo-login";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ownApiFetch } from "@asym/database/own-api";
import { readJsonBody } from "@asym/lib/http/fetch-result";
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

export interface RegisterScreenProps {
  appId: AppId;
  enabled: boolean;
  title?: string;
  subtitle?: string;
  loginHref?: string;
}

const CLOSED_REGISTRATION_NOTICE: Record<AppId, string> = {
  admin: "Ask your administrator for an invitation to Mission Control.",
  missionary:
    "Ask your administrator for an invitation to the missionary workspace.",
  donor:
    "Self-service registration is not available for this portal. Please contact your administrator for access.",
};

const REGISTRATION_FAILED_MESSAGE =
  "Your account couldn’t be created. Try again in a moment.";

async function askCoreToRegister(address: string): Promise<string | null> {
  const response = await ownApiFetch("/api/auth/registration", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: address }),
  });

  if (response.ok) {
    return null;
  }

  const { body } = await readJsonBody(response);

  return hasCodeText(body) &&
    body.code === "REGISTRATION_MAIL_UNAVAILABLE" &&
    hasErrorText(body)
    ? body.error
    : REGISTRATION_FAILED_MESSAGE;
}

export function RegisterScreen({
  appId,
  enabled,
  title = "Create account",
  subtitle = enabled ? "Create your account to continue" : undefined,
  loginHref = "/login",
}: RegisterScreenProps) {
  const [email, setEmail] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const submissionInFlight = React.useRef(false);
  const emailId = React.useId();

  const handleSubmit = React.useCallback(
    async (event: React.SubmitEvent<HTMLFormElement>) => {
      event.preventDefault();

      if (!enabled || submissionInFlight.current) {
        return;
      }

      submissionInFlight.current = true;
      setIsSubmitting(true);

      try {
        setError(null);
        setNotice(null);
        const address = email.trim().toLowerCase();
        const refusal = await askCoreToRegister(address);

        if (refusal) {
          setError(refusal);

          return;
        }

        setNotice(
          `If ${address} can register here, we’ve sent it a link to choose your password and finish creating your account. It works once, in whichever browser you open it in. If nothing arrives in a few minutes, you may already have an account: sign in, or reset your password.`,
        );
      } catch {
        setError(REGISTRATION_FAILED_MESSAGE);
      } finally {
        submissionInFlight.current = false;
        setIsSubmitting(false);
      }
    },
    [email, enabled],
  );

  return (
    <AuthShell>
      <AuthCard>
        <AuthCardHeader>
          <AuthMark />
          <AuthCardTitle>{title}</AuthCardTitle>
          {subtitle ? (
            <AuthCardDescription>{subtitle}</AuthCardDescription>
          ) : null}
        </AuthCardHeader>
        <AuthCardContent>
          {enabled ? (
            <form
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                runDetached(handleSubmit(event));
              }}
            >
              <div className="flex flex-col gap-2">
                <AuthLabel htmlFor={emailId}>Email</AuthLabel>
                <AuthInput
                  id={emailId}
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </div>

              <AuthButton type="submit" loading={isSubmitting}>
                Create account
              </AuthButton>
            </form>
          ) : (
            <AuthMessage tone="info">
              {CLOSED_REGISTRATION_NOTICE[appId]}
            </AuthMessage>
          )}

          {error ? <AuthMessage tone="error">{error}</AuthMessage> : null}
          {notice ? <AuthMessage tone="success">{notice}</AuthMessage> : null}

          <p className="text-center text-sm text-muted-foreground">
            Already have an account?{" "}
            <Link
              href={loginHref}
              className="inline-flex items-center font-medium text-foreground underline-offset-4 hover:underline"
            >
              Sign in
            </Link>
          </p>
        </AuthCardContent>
      </AuthCard>
    </AuthShell>
  );
}
