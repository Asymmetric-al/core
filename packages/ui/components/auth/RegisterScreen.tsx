"use client";

import type { AppId } from "@asym/auth/demo-login";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ownApiFetch } from "@asym/database/own-api";
import { readJsonBody } from "@asym/lib/http/fetch-result";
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

export interface RegisterScreenProps {
  appId: AppId;
  enabled: boolean;
  title?: string;
  subtitle?: string;
  loginHref?: string;
  nextPath?: string | null;
  disabledNote?: string;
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

type RegistrationAnswer = { sent: string } | { refused: string };

async function askCoreToRegister(
  address: string,
  nextPath: string | null,
): Promise<RegistrationAnswer> {
  const response = await ownApiFetch("/api/auth/registration", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(
      nextPath ? { email: address, next: nextPath } : { email: address },
    ),
  });

  const { body } = await readJsonBody(response);

  if (response.ok && hasMessageText(body)) {
    return { sent: body.message };
  }

  return {
    refused:
      hasCodeText(body) &&
      body.code === "REGISTRATION_UNAVAILABLE" &&
      hasErrorText(body)
        ? body.error
        : REGISTRATION_FAILED_MESSAGE,
  };
}

export function RegisterScreen({
  appId,
  enabled,
  title = "Create account",
  subtitle = enabled ? "Create your account to continue" : undefined,
  loginHref = "/login",
  nextPath = null,
  disabledNote = CLOSED_REGISTRATION_NOTICE[appId],
}: RegisterScreenProps) {
  const [email, setEmail] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);

  const [sent, setSent] = React.useState<{
    address: string;
    message: string;
  } | null>(null);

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
        setSent(null);
        const address = email.trim().toLowerCase();
        const answer = await askCoreToRegister(address, nextPath);

        if ("refused" in answer) {
          setError(answer.refused);

          return;
        }

        setSent({ address, message: answer.sent });
      } catch {
        setError(REGISTRATION_FAILED_MESSAGE);
      } finally {
        submissionInFlight.current = false;
        setIsSubmitting(false);
      }
    },
    [email, enabled, nextPath],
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
            <AuthMessage tone="info">{disabledNote}</AuthMessage>
          )}

          {error ? <AuthMessage tone="error">{error}</AuthMessage> : null}
          {sent ? (
            <AuthMessage tone="success">
              <p>{sent.message}</p>
              <p>
                Any link goes to {sent.address} and lets you choose your
                password. It works once, in whichever browser you open it in.
              </p>
            </AuthMessage>
          ) : null}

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
