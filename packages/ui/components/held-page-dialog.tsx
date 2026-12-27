"use client";

import { appPathname, withAppBasePath } from "@asym/database/document-reload";
import { retireDocumentScope } from "@asym/database/document-scope";
import { useRef } from "react";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./shadcn/alert-dialog";
import { Button, ButtonLink } from "./shadcn/button";
import { UnconfirmedChangeNote } from "./unconfirmed-change";

export const UNVERIFIED = "Unable to verify your session. Trying again.";

function signInHref(): string {
  const { pathname, search } = window.location;

  const params = new URLSearchParams({
    reason: "expired",
    next: `${appPathname(pathname)}${search}`,
  });

  return `${withAppBasePath("/login")}?${params}`;
}

export function HeldPageDialog({ unverified }: { unverified: boolean }) {
  const signIn = useRef<HTMLAnchorElement>(null);

  return (
    <AlertDialog open>
      <AlertDialogContent
        initialFocus={signIn}
        finalFocus={false}
        portalProps={{
          container: document.body,
          className: "staff-session-status-portal",
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Your session has ended</AlertDialogTitle>
          <AlertDialogDescription render={<div />}>
            <p>
              What you were typing is still on this page. Sign in again in a new
              tab, as yourself, and it comes back here. It is discarded after 12
              hours, or if someone else signs in.
            </p>
            <UnconfirmedChangeNote />
          </AlertDialogDescription>
        </AlertDialogHeader>
        <p role="status" className="text-sm text-muted-foreground">
          {unverified ? UNVERIFIED : ""}
        </p>
        <AlertDialogFooter>
          <Button variant="outline" onClick={retireDocumentScope}>
            Discard this page
          </Button>
          <ButtonLink
            ref={signIn}
            href={signInHref()}
            target="_blank"
            rel="noopener"
          >
            Sign in again
          </ButtonLink>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
