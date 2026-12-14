"use client";

import { runSessionChangeCleanups } from "@asym/auth/client-session";
import { getDefaultPostLoginPathForApp } from "@asym/auth/demo-login";
import type { AppId } from "@asym/auth/demo-login";
import { PASSWORD_RECOVERY_PATHS } from "@asym/auth/password-recovery";
import {
  TenantLink as Link,
  useTenantRouter,
} from "@asym/auth/tenant-navigation";
import { ownApiFetch } from "@asym/database/own-api";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { CloudOff, KeyRound, LinkIcon } from "lucide-react";
import * as React from "react";

import { hasCodeText, hasErrorText, isOkBody } from "../../lib/api-body";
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
import { Button, ButtonLink } from "../shadcn/button";

/** Matches registration and the change-password form. */
const MIN_PASSWORD_LENGTH = 8;

export interface ResetPasswordScreenProps {
  appId: AppId;
  /**
   * The recovery the server read from the session (`readPasswordRecovery`),
   * or null when the session was not created by a recent recovery link.
   * `secondsLeft` is the time left in the recovery window when the page was
   * read; the form refuses to save after it.
   */
  recovery:
    | { email: string | null; secondsLeft: number }
    | null
    | "unavailable";
  requestHref?: string;
  loginHref?: string;
}

type Field = "password" | "confirmation";

/** What stops the save, and the field at fault when there is one. */
type Problem =
  | { kind: "field"; field: Field; message: string }
  | { kind: "save"; message: string }
  | { kind: "expired" };

function validate(password: string, confirmation: string): Problem | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      kind: "field",
      field: "password",
      message: `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }

  if (confirmation !== password) {
    return {
      kind: "field",
      field: "confirmation",
      message: "The passwords don’t match.",
    };
  }

  return null;
}

const SAVE_FALLBACK =
  "We couldn’t confirm whether your new password was saved. Sign in with it; if that doesn’t work, ask for a new link.";

const NOT_SAVED =
  "Your new password wasn’t saved. Reload the page and try again.";

const RECOVERY_ENDED = new Set([
  "CURRENT_PASSWORD_REQUIRED",
  "PASSWORD_SIGNED_OUT",
]);

async function saveRecoveredPassword(
  newPassword: string,
): Promise<Problem | null> {
  try {
    const response = await ownApiFetch("/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newPassword }),
    });

    const { ok, status, body } = await readJsonBody<unknown>(response);

    if (ok && isOkBody(body)) {
      return null;
    }

    if (hasCodeText(body) && RECOVERY_ENDED.has(body.code)) {
      return { kind: "expired" };
    }

    if (!hasCodeText(body) || !hasErrorText(body) || !body.error.trim()) {
      return {
        kind: "save",
        message: status >= 400 && status < 500 ? NOT_SAVED : SAVE_FALLBACK,
      };
    }

    return { kind: "save", message: body.error };
  } catch {
    return { kind: "save", message: SAVE_FALLBACK };
  }
}

function RecoveryUnavailable({ loginHref }: { loginHref: string }) {
  return (
    <AuthShell>
      <AuthCard>
        <AuthCardHeader>
          <AuthMark icon={<CloudOff />} />
          <AuthCardTitle>We can’t check your link right now</AuthCardTitle>
          <AuthCardDescription>
            Your reset link may still work. Try again in a few minutes.
          </AuthCardDescription>
        </AuthCardHeader>
        <AuthCardContent>
          <div className="flex flex-col gap-3">
            <Button type="button" onClick={() => window.location.reload()}>
              Try again
            </Button>
            <ButtonLink variant="ghost" render={<Link href={loginHref} />}>
              Back to sign in
            </ButtonLink>
          </div>
        </AuthCardContent>
      </AuthCard>
    </AuthShell>
  );
}

function ExpiredRecoveryLink({
  requestHref,
  loginHref,
}: {
  requestHref: string;
  loginHref: string;
}) {
  return (
    <AuthShell>
      <AuthCard>
        <AuthCardHeader>
          <AuthMark icon={<LinkIcon />} />
          <AuthCardTitle>This link has expired</AuthCardTitle>
          <AuthCardDescription>
            A reset link works once, for a limited time, and only in the browser
            that asked for it. This one has expired, was already used, or was
            opened in a different browser.
          </AuthCardDescription>
        </AuthCardHeader>
        <AuthCardContent>
          <div className="flex flex-col gap-3">
            <ButtonLink render={<Link href={requestHref} />}>
              Send a new link
            </ButtonLink>
            <ButtonLink variant="ghost" render={<Link href={loginHref} />}>
              Back to sign in
            </ButtonLink>
          </div>
        </AuthCardContent>
      </AuthCard>
    </AuthShell>
  );
}

function ProblemMessage({
  problem,
  errorId,
  requestHref,
}: {
  problem: Problem;
  errorId: string;
  requestHref: string;
}) {
  if (problem.kind !== "expired") {
    return (
      <AuthMessage id={errorId} tone="error">
        {problem.message}
      </AuthMessage>
    );
  }

  return (
    <AuthMessage id={errorId} tone="error">
      This link has expired: a new password can be chosen only for a limited
      time after the link is opened.{" "}
      <Link
        href={requestHref}
        className="font-medium underline underline-offset-4"
      >
        Send a new link
      </Link>
    </AuthMessage>
  );
}

function NewPasswordForm({
  appId,
  email,
  secondsLeft,
  requestHref,
}: {
  appId: AppId;
  email: string | null;
  secondsLeft: number;
  requestHref: string;
}) {
  const router = useTenantRouter();
  const [password, setPassword] = React.useState("");
  const [confirmation, setConfirmation] = React.useState("");
  const [problem, setProblem] = React.useState<Problem | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const submissionInFlight = React.useRef(false);
  const passwordRef = React.useRef<HTMLInputElement>(null);
  const confirmationRef = React.useRef<HTMLInputElement>(null);
  // When the recovery window ends, on this browser's clock, counted from the
  // time left the server gave. The server checks the window only when the
  // page renders, so a form left open past it stops here.
  const deadline = React.useRef<number | null>(null);
  // The time left that the deadline was counted from. React runs this Effect
  // again when a page that Next kept hidden is shown again (back and forward,
  // a soft navigation away and back), with the same time left as before.
  // Counting again from then would start the window over, so the deadline is
  // set once for each value the server gives.
  const countedFrom = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (countedFrom.current === secondsLeft) {
      return;
    }

    countedFrom.current = secondsLeft;
    deadline.current = Date.now() + secondsLeft * 1000;
  }, [secondsLeft]);
  // Generated ids: a hidden, still-mounted earlier screen may use the same names.
  const passwordId = React.useId();
  const confirmationId = React.useId();
  const hintId = React.useId();
  const errorId = React.useId();

  const handleSubmit = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (submissionInFlight.current) {
      return;
    }

    if (deadline.current !== null && Date.now() > deadline.current) {
      setProblem({ kind: "expired" });

      return;
    }

    const invalid = validate(password, confirmation);
    setProblem(invalid);

    if (invalid?.kind === "field") {
      const field =
        invalid.field === "password" ? passwordRef : confirmationRef;

      field.current?.focus();

      return;
    }

    submissionInFlight.current = true;
    setIsSaving(true);

    try {
      const refusal = await saveRecoveredPassword(password);

      if (refusal === null) {
        runSessionChangeCleanups();
        router.replace(getDefaultPostLoginPathForApp(appId));
        router.refresh();
      } else {
        setProblem(refusal);
      }
    } finally {
      submissionInFlight.current = false;
      setIsSaving(false);
    }
  };

  // Only the field at fault is marked invalid and points at the message.
  const fieldAtFault = problem?.kind === "field" ? problem.field : null;

  const describedBy = (field: Field, hint?: string) =>
    [hint, fieldAtFault === field ? errorId : null].filter(Boolean).join(" ") ||
    undefined;

  return (
    <AuthShell>
      <AuthCard>
        <AuthCardHeader>
          <AuthMark icon={<KeyRound />} />
          <AuthCardTitle>Choose a new password</AuthCardTitle>
          <AuthCardDescription>
            {email
              ? `For ${email}. You’ll stay signed in here, and your other devices will be signed out.`
              : "You’ll stay signed in here, and your other devices will be signed out."}
          </AuthCardDescription>
        </AuthCardHeader>
        <AuthCardContent>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              runDetached(handleSubmit(event));
            }}
          >
            <div className="flex flex-col gap-2">
              <AuthLabel htmlFor={passwordId}>New password</AuthLabel>
              <AuthInput
                ref={passwordRef}
                id={passwordId}
                type="password"
                autoComplete="new-password"
                minLength={MIN_PASSWORD_LENGTH}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                aria-invalid={fieldAtFault === "password" ? true : undefined}
                aria-describedby={describedBy("password", hintId)}
                required
              />
              <p id={hintId} className="text-sm text-muted-foreground">
                At least {MIN_PASSWORD_LENGTH} characters. A short phrase works
                well.
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <AuthLabel htmlFor={confirmationId}>
                Confirm new password
              </AuthLabel>
              <AuthInput
                ref={confirmationRef}
                id={confirmationId}
                type="password"
                autoComplete="new-password"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                aria-invalid={
                  fieldAtFault === "confirmation" ? true : undefined
                }
                aria-describedby={describedBy("confirmation")}
                required
              />
            </div>

            {problem === null ? null : (
              <ProblemMessage
                problem={problem}
                errorId={errorId}
                requestHref={requestHref}
              />
            )}

            <AuthButton type="submit" loading={isSaving}>
              Save new password
            </AuthButton>
          </form>
        </AuthCardContent>
      </AuthCard>
    </AuthShell>
  );
}

/**
 * The last step of password recovery: the person chooses a new password and
 * continues to the app signed in. Offered only to a session that a recovery
 * link created; anything else gets an explanation and a way to ask for a new
 * link.
 */
export function ResetPasswordScreen({
  appId,
  recovery,
  requestHref = PASSWORD_RECOVERY_PATHS.request,
  loginHref = "/login",
}: ResetPasswordScreenProps) {
  if (recovery === "unavailable") {
    return <RecoveryUnavailable loginHref={loginHref} />;
  }

  if (!recovery) {
    return (
      <ExpiredRecoveryLink requestHref={requestHref} loginHref={loginHref} />
    );
  }

  return (
    <NewPasswordForm
      appId={appId}
      email={recovery.email}
      secondsLeft={recovery.secondsLeft}
      requestHref={requestHref}
    />
  );
}
