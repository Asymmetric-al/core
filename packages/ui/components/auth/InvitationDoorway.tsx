"use client";

import {
  appPathname,
  isServeUnderPathsEnabled,
  loadDocument,
  withAppBasePath,
} from "@asym/database/document-reload";
import { ownApiFetch } from "@asym/database/own-api";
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
  AuthCardDescription,
  AuthCardHeader,
  AuthCardTitle,
  AuthMark,
  AuthMessage,
  AuthShell,
} from "./auth-primitives";
import { hasCodeText, hasErrorText } from "../../lib/api-body";
import { isObjectValue, isText } from "../../lib/guards";
import { ButtonLink } from "../shadcn/button";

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

  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = React.useState(false);
  const submissionRef = React.useRef(false);

  const signInTarget = `${withAppBasePath(loginHref)}?next=${encodeURIComponent(`/invite/${selector}`)}`;

  const accept = React.useCallback(
    async (acceptedVerifier: string) => {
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

  const feedback =
    checkedHash && !verifier
      ? "This invitation link is incomplete. Open the full link you received to accept it."
      : errorMessage;

  return (
    <AuthShell>
      <AuthCard>
        <AuthCardHeader>
          <AuthMark icon={<MailCheck />} />
          <AuthCardTitle>Accept organization invitation</AuthCardTitle>
          <AuthCardDescription>
            Confirm below to join {surfaceName} with your signed-in account.
          </AuthCardDescription>
        </AuthCardHeader>
        <AuthCardContent>
          <p className="text-center text-sm text-muted-foreground">
            This link works only if you’ve verified the invited email address on
            your account. If you’re signed out, sign in and reopen your full
            invitation link. If you need an account, ask the person who invited
            you for a new invitation by email.
          </p>

          <div className="min-h-27 sm:min-h-22">
            {feedback ? (
              <AuthMessage tone="error">{feedback}</AuthMessage>
            ) : null}
          </div>

          <AuthButton
            type="button"
            loading={isSubmitting}
            disabled={!checkedHash || !verifier || isSubmitting}
            onClick={handleAccept}
          >
            Accept invitation
          </AuthButton>

          {needsSignIn ? (
            <ButtonLink
              variant="outline"
              className="w-full"
              render={<a href={signInTarget}>Sign in</a>}
            />
          ) : (
            <div className="text-center">
              <ButtonLink
                variant="link"
                render={<a href={signInTarget}>Need to sign in first?</a>}
              />
            </div>
          )}
        </AuthCardContent>
      </AuthCard>
    </AuthShell>
  );
}
