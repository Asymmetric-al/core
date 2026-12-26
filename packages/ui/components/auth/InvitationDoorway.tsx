"use client";

import { signOutClientSession } from "@asym/auth/client-session";
import {
  appPathname,
  isServeUnderPathsEnabled,
  loadDocument,
  withAppBasePath,
} from "@asym/database/document-reload";
import { readBrowserSessionSignal } from "@asym/database/document-session";
import { ownApiFetch } from "@asym/database/own-api";
import { signInPathAfter } from "@asym/database/session-end";
import {
  captureAndStripInviteFragment,
  consumeInviteFragment,
} from "@asym/lib/monitoring/sentry-policy";
import { MailCheck } from "lucide-react";
import * as React from "react";

import {
  AuthButton,
  AuthCard,
  AuthCardContent,
  AuthCardHeader,
  AuthCardTitle,
  AuthMark,
  AuthMessage,
  AuthShell,
} from "./auth-primitives";
import { hasCodeText, hasErrorText } from "../../lib/api-body";
import { isObjectValue, isText } from "../../lib/guards";
import { ButtonLink } from "../shadcn/button";

const SIGN_OUT_FAILED =
  "We couldn’t sign you out. You may still be signed in. Try again in a few minutes.";

export interface InvitationDoorwayProps {
  selector: string;
  surfaceName: "Mission Control" | "Missionary Workspace";
  loginHref?: string;
  onNavigate?: (path: string) => void;
}

type AcceptResponse = {
  error?: string;
  code?: string;
  tenant_id?: string;
  redirectPath?: string;
};

function hasTenantIdText(body: unknown): body is { tenant_id: string } {
  return isObjectValue(body) && "tenant_id" in body && isText(body.tenant_id);
}

function hasRedirectPathText(body: unknown): body is { redirectPath: string } {
  return (
    isObjectValue(body) && "redirectPath" in body && isText(body.redirectPath)
  );
}

async function readAcceptResponse(response: Response): Promise<AcceptResponse> {
  const raw: unknown = await response.json().catch(() => null);

  return {
    error: hasErrorText(raw) ? raw.error : undefined,
    code: hasCodeText(raw) ? raw.code : undefined,
    tenant_id: hasTenantIdText(raw) ? raw.tenant_id : undefined,
    redirectPath: hasRedirectPathText(raw) ? raw.redirectPath : undefined,
  };
}

function subscribeToReturn(notify: () => void) {
  window.addEventListener("focus", notify);
  window.addEventListener("pageshow", notify);
  document.addEventListener("visibilitychange", notify);

  return () => {
    window.removeEventListener("focus", notify);
    window.removeEventListener("pageshow", notify);
    document.removeEventListener("visibilitychange", notify);
  };
}

const readSession = () => readBrowserSessionSignal() ?? null;

const readServerSession = () => null;

function createInviteFragmentStore() {
  let current: { selector: string; verifier: string | null } | null = null;

  return {
    read: () => current,
    subscribe(selector: string, notify: () => void) {
      const readHash = () => {
        captureAndStripInviteFragment();

        const verifier = consumeInviteFragment(
          appPathname(window.location.pathname),
        );

        if (current?.selector !== selector || verifier) {
          current = { selector, verifier: verifier || null };
          notify();
        }
      };

      readHash();
      window.addEventListener("hashchange", readHash);

      return () => window.removeEventListener("hashchange", readHash);
    },
  };
}

export function InvitationDoorway({
  selector,
  surfaceName,
  loginHref = "/login",
  onNavigate,
}: InvitationDoorwayProps) {
  const [fragments] = React.useState(createInviteFragmentStore);

  const subscribe = React.useCallback(
    (notify: () => void) => fragments.subscribe(selector, notify),
    [fragments, selector],
  );

  const fragment = React.useSyncExternalStore(
    subscribe,
    fragments.read,
    fragments.read,
  );

  const checkedHash = fragment !== null;
  const verifier = fragment?.verifier;

  const session = React.useSyncExternalStore(
    subscribeToReturn,
    readSession,
    readServerSession,
  );

  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [isSigningOut, startSigningOut] = React.useTransition();
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = React.useState(false);

  const [refusedSession, setRefusedSession] = React.useState<string | null>(
    null,
  );

  const submissionRef = React.useRef(false);

  const next = `next=${encodeURIComponent(`/invite/${selector}`)}`;
  const signInTarget = `${withAppBasePath(loginHref)}?${next}`;
  const offersSignOut = session !== null && session !== refusedSession;

  const accept = React.useCallback(
    async (acceptedVerifier: string) => {
      const askingSession = readSession();

      const response = await ownApiFetch("/api/invitations/accept", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ selector, verifier: acceptedVerifier }),
      });

      const payload = await readAcceptResponse(response);

      if (!response.ok) {
        if (response.status === 401 || payload.code === "UNAUTHENTICATED") {
          setNeedsSignIn(true);
          setRefusedSession(askingSession);
          setErrorMessage(
            "Sign in with the invited email address, then reopen your full invitation link to accept.",
          );

          return;
        }

        setErrorMessage(
          payload.error?.trim() ||
            "Invitation is invalid or no longer available.",
        );

        return;
      }

      const destination =
        payload.redirectPath ||
        (!isServeUnderPathsEnabled() && payload.tenant_id
          ? `/${payload.tenant_id}`
          : "/");

      if (onNavigate) {
        onNavigate(destination);
      } else {
        loadDocument(withAppBasePath(destination));
      }
    },
    [onNavigate, selector],
  );

  const handleAccept = React.useCallback(() => {
    if (!verifier || submissionRef.current) {
      return;
    }

    submissionRef.current = true;
    setIsSubmitting(true);
    setErrorMessage(null);
    setNeedsSignIn(false);

    accept(verifier)
      .finally(() => {
        submissionRef.current = false;
        setIsSubmitting(false);
      })
      .catch(() => {
        setErrorMessage("Could not reach the server. Try again.");
      });
  }, [accept, verifier]);

  const handleSignOut = () => {
    setErrorMessage(null);
    startSigningOut(async () => {
      const { redirected } = await signOutClientSession({
        notify: () => undefined,
        redirectTo: `${signInPathAfter("signed_out")}&${next}`,
      });

      if (!redirected) {
        setErrorMessage(SIGN_OUT_FAILED);
      }
    });
  };

  const feedback = verifier
    ? errorMessage
    : "This invitation link is incomplete. Open the full link you received to accept it.";

  const guidance = (
    <div
      aria-hidden={!checkedHash}
      className={
        verifier
          ? "grid min-h-27 items-center sm:min-h-22"
          : "aria-hidden:invisible"
      }
    >
      {feedback ? (
        <AuthMessage tone="error">{feedback}</AuthMessage>
      ) : (
        verifier && (
          <p className="text-center text-sm text-muted-foreground">
            This link works only if you’ve verified the invited email address on
            your account.{" "}
            {offersSignOut
              ? "You’re signed in. If the invitation is for a different account, sign out, sign in with that account and reopen your full invitation link."
              : "If you’re signed out, sign in and reopen your full invitation link."}{" "}
            If you need an account, ask the person who invited you for a new
            invitation by email.
          </p>
        )
      )}
    </div>
  );

  return (
    <AuthShell>
      <AuthCard>
        <AuthCardHeader>
          <AuthMark icon={<MailCheck />} />
          <AuthCardTitle>{surfaceName} invitation</AuthCardTitle>
        </AuthCardHeader>
        <AuthCardContent>
          {guidance}
          <AuthButton
            type="button"
            loading={isSubmitting}
            disabled={!checkedHash || !verifier || isSubmitting || isSigningOut}
            onClick={handleAccept}
          >
            Accept invitation
          </AuthButton>

          {verifier && offersSignOut && (
            <AuthButton
              variant="secondary"
              loading={isSigningOut}
              disabled={isSubmitting || isSigningOut}
              onClick={handleSignOut}
            >
              Sign out and continue
            </AuthButton>
          )}

          {verifier && !offersSignOut && (
            <ButtonLink
              variant={needsSignIn ? "outline" : "link"}
              className={needsSignIn ? "w-full" : "self-center"}
              render={
                <a href={signInTarget}>
                  {needsSignIn ? "Sign in" : "Need to sign in first?"}
                </a>
              }
            />
          )}
        </AuthCardContent>
      </AuthCard>
    </AuthShell>
  );
}
